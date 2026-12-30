import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import { InvalidRequestError, UnauthorizedAccessError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { RequestFolderDownloadJobSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/file/request-folder-download-job';
import {
  FolderDownloadJobResponse,
  RequestFolderDownloadJob,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/easy-genomics-api';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { v4 as uuidv4, validate as isUuid } from 'uuid';
import { LaboratoryS3AccessService } from '@BE/services/easy-genomics/laboratory-s3-access-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { S3Service } from '@BE/services/s3-service';
import { SqsService } from '@BE/services/sqs-service';
import {
  validateLaboratoryManagerAccess,
  validateLaboratoryTechnicianAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '@BE/utils/auth-utils';
import {
  folderDownloadArchiveKey,
  folderDownloadJobsPrefix,
  folderDownloadStatusKey,
} from '@BE/utils/folder-download-utils';
import { assertLaboratoryHasS3BucketAccess } from '@BE/utils/laboratory-s3-access-utils';
import { s3BodyToString } from '@BE/utils/s3-object-body';
import { normalizeS3Prefix, parseS3Uri } from '@BE/utils/s3-uri-utils';

const laboratoryService = new LaboratoryService();
const s3Service = new S3Service();
const sqsService = new SqsService();
const s3AccessService = new LaboratoryS3AccessService();

const MAX_DOWNLOAD_SIZE_BYTES = 3 * 1024 * 1024 * 1024; // 3GB
const FOLDER_SIZE_EXCEEDED_MESSAGE =
  'This folder is too large to download as a single ZIP file. You can download files individually, or contact support for assistance retrieving the full dataset.';
const DOWNLOAD_EXPIRY_MS = 60 * 60 * 1000; // 1 hour

const getRequestedPrefixSize = async (bucket: string, prefix: string): Promise<number> => {
  let totalBytes = 0;
  let continuationToken: string | undefined = undefined;
  let isTruncated = true;

  while (isTruncated) {
    const response = await s3Service.listBucketObjectsV2({
      Bucket: bucket,
      Prefix: prefix,
      MaxKeys: 1000,
      ContinuationToken: continuationToken,
    });

    for (const object of response.Contents || []) {
      const key = object.Key || '';
      if (!key || key.endsWith('/')) continue;
      totalBytes += object.Size || 0;
      if (totalBytes > MAX_DOWNLOAD_SIZE_BYTES) {
        return totalBytes;
      }
    }

    isTruncated = !!response.IsTruncated;
    continuationToken = response.NextContinuationToken;
  }

  return totalBytes;
};

const cleanupExpiredDownloadArtifacts = async (bucket: string, laboratory: Laboratory): Promise<void> => {
  let continuationToken: string | undefined = undefined;
  let isTruncated = true;
  const jobsPrefix = folderDownloadJobsPrefix(laboratory);

  while (isTruncated) {
    const listResponse = await s3Service.listBucketObjectsV2({
      Bucket: bucket,
      Prefix: jobsPrefix,
      MaxKeys: 1000,
      ContinuationToken: continuationToken,
    });

    for (const object of listResponse.Contents || []) {
      const statusKey = object.Key;
      if (!statusKey || statusKey.endsWith('/')) continue;
      // The archive key comes from the job ID in the file name; the file's contents only say when the job expires
      const jobId = statusKey.slice(jobsPrefix.length).replace(/\.json$/, '');
      if (!isUuid(jobId) || statusKey !== folderDownloadStatusKey(laboratory, jobId)) continue;

      try {
        const statusObject = await s3Service.getObject({
          Bucket: bucket,
          Key: statusKey,
        });
        const statusJson = await s3BodyToString(statusObject.Body);
        if (!statusJson) continue;
        const status = JSON.parse(statusJson) as { ExpiresAt?: string };
        if (!status.ExpiresAt) continue;

        if (new Date(status.ExpiresAt).getTime() <= Date.now()) {
          await s3Service.deleteObject({
            Bucket: bucket,
            Key: folderDownloadArchiveKey(laboratory, jobId),
          });
          await s3Service.deleteObject({
            Bucket: bucket,
            Key: statusKey,
          });
        }
      } catch (error) {
        console.warn(`Failed to cleanup download artifact for key '${statusKey}':`, error);
      }
    }

    isTruncated = !!listResponse.IsTruncated;
    continuationToken = listResponse.NextContinuationToken;
  }
};

type FolderDownloadJobMessage = {
  JobId: string;
  LaboratoryId: string;
  OrganizationId: string;
  S3Bucket: string;
  RequestedPrefix: string;
  ArchiveKey: string;
  StatusKey: string;
  ObjectKeys?: string[];
  ArchiveName?: string;
};

const toObjectKey = (value: string, expectedBucket: string): string => {
  const parsed = parseS3Uri(value);
  if (parsed) {
    if (parsed.bucket !== expectedBucket) {
      throw new InvalidRequestError('S3 bucket mismatch between S3Bucket and ObjectKeys');
    }
    return parsed.prefix.replace(/^\/+/, '');
  }
  return value.replace(/^\/+/, '');
};

const HEAD_OBJECT_CONCURRENCY = 25;

const getRequestedObjectKeysSize = async (bucket: string, keys: string[]): Promise<number> => {
  let totalBytes = 0;
  for (let offset = 0; offset < keys.length; offset += HEAD_OBJECT_CONCURRENCY) {
    const chunk = keys.slice(offset, offset + HEAD_OBJECT_CONCURRENCY);
    const sizes = await Promise.all(
      chunk.map(async (key) => {
        try {
          const head = await s3Service.headObject({ Bucket: bucket, Key: key });
          return head.ContentLength || 0;
        } catch {
          throw new InvalidRequestError('One of the selected files could not be read');
        }
      }),
    );
    totalBytes += sizes.reduce((sum, size) => sum + size, 0);
    if (totalBytes > MAX_DOWNLOAD_SIZE_BYTES) {
      return totalBytes;
    }
  }
  return totalBytes;
};

/**
 * Creates an async folder-download job that will package the requested S3 prefix as a zip.
 * The heavy work is delegated to a queue worker so the FE remains responsive for large folders.
 */
export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const request: RequestFolderDownloadJob = event.isBase64Encoded
      ? JSON.parse(atob(event.body!))
      : JSON.parse(event.body!);

    if (!RequestFolderDownloadJobSchema.safeParse(request).success) {
      throw new InvalidRequestError();
    }

    const laboratory: Laboratory = await laboratoryService.queryByLaboratoryId(request.LaboratoryId);

    if (!(
      validateSystemAdminAccess(event) ||
      validateOrganizationAdminAccess(event, laboratory.OrganizationId) ||
      validateLaboratoryManagerAccess(event, laboratory.OrganizationId, laboratory.LaboratoryId) ||
      validateLaboratoryTechnicianAccess(event, laboratory.OrganizationId, laboratory.LaboratoryId)
    )) {
      throw new UnauthorizedAccessError();
    }

    const prefixFromUri = parseS3Uri(request.S3Prefix);
    const providedPrefix = prefixFromUri?.prefix || request.S3Prefix;
    const s3Bucket = request.S3Bucket || prefixFromUri?.bucket || laboratory.S3Bucket || '';
    if (!s3Bucket) {
      throw new InvalidRequestError('Missing S3 bucket');
    }

    if (request.S3Bucket && prefixFromUri?.bucket && request.S3Bucket !== prefixFromUri.bucket) {
      throw new InvalidRequestError('S3 bucket mismatch between S3Bucket and S3Prefix URI');
    }

    await assertLaboratoryHasS3BucketAccess(laboratory, s3Bucket, s3AccessService);

    const requestedPrefix = normalizeS3Prefix(providedPrefix);
    const laboratoryOwnedPrefix = `${laboratory.OrganizationId}/${laboratory.LaboratoryId}/`;
    if (!requestedPrefix.startsWith(laboratoryOwnedPrefix)) {
      throw new UnauthorizedAccessError();
    }
    const keyPathSegments = requestedPrefix.split('/').filter(Boolean);
    if (!keyPathSegments.includes(request.LaboratoryId)) {
      throw new UnauthorizedAccessError();
    }

    const objectKeys = (request.ObjectKeys ?? []).map((key) => toObjectKey(key, s3Bucket));
    if (request.ObjectKeys) {
      if (objectKeys.some((key) => !key || key.endsWith('/') || !key.startsWith(requestedPrefix))) {
        throw new UnauthorizedAccessError();
      }
    }

    await cleanupExpiredDownloadArtifacts(s3Bucket, laboratory);

    const folderSizeBytes = objectKeys.length
      ? await getRequestedObjectKeysSize(s3Bucket, objectKeys)
      : await getRequestedPrefixSize(s3Bucket, requestedPrefix);
    if (folderSizeBytes > MAX_DOWNLOAD_SIZE_BYTES) {
      throw new InvalidRequestError(FOLDER_SIZE_EXCEEDED_MESSAGE);
    }

    const jobId = uuidv4();
    const statusKey = folderDownloadStatusKey(laboratory, jobId);
    const archiveKey = folderDownloadArchiveKey(laboratory, jobId);

    await s3Service.putObject({
      Bucket: s3Bucket,
      Key: statusKey,
      ContentType: 'application/json',
      Body: JSON.stringify({
        JobId: jobId,
        LaboratoryId: laboratory.LaboratoryId,
        Status: 'PENDING',
        RequestedPrefix: requestedPrefix,
        ObjectKeys: objectKeys.length ? objectKeys : undefined,
        ArchiveName: request.ArchiveName,
        ArchiveS3Key: archiveKey,
        CreatedAt: new Date().toISOString(),
        ExpiresAt: new Date(Date.now() + DOWNLOAD_EXPIRY_MS).toISOString(),
      }),
    });

    const queueUrl = process.env.SQS_FOLDER_DOWNLOAD_QUEUE_URL || '';
    if (!queueUrl) {
      throw new Error('Missing SQS_FOLDER_DOWNLOAD_QUEUE_URL environment variable');
    }

    const message: FolderDownloadJobMessage = {
      JobId: jobId,
      LaboratoryId: laboratory.LaboratoryId,
      OrganizationId: laboratory.OrganizationId,
      S3Bucket: s3Bucket,
      RequestedPrefix: requestedPrefix,
      ArchiveKey: archiveKey,
      StatusKey: statusKey,
      ObjectKeys: objectKeys.length ? objectKeys : undefined,
      ArchiveName: request.ArchiveName,
    };

    await sqsService.sendMessage({
      QueueUrl: queueUrl,
      MessageGroupId: laboratory.LaboratoryId,
      MessageDeduplicationId: `${jobId}-${Date.now()}`,
      MessageBody: JSON.stringify(message),
    });

    const response: FolderDownloadJobResponse = {
      JobId: jobId,
      Status: 'PENDING',
    };

    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};
