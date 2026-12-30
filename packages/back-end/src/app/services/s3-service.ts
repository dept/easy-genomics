import {
  AbortMultipartUploadCommand,
  AbortMultipartUploadCommandInput,
  CompleteMultipartUploadCommand,
  CompleteMultipartUploadCommandInput,
  CopyObjectCommand,
  CopyObjectCommandInput,
  CreateBucketCommand,
  CreateBucketCommandInput,
  CreateBucketCommandOutput,
  CreateMultipartUploadCommand,
  CreateMultipartUploadCommandInput,
  DeleteBucketCommand,
  DeleteBucketCommandInput,
  DeleteBucketCommandOutput,
  DeleteObjectCommand,
  DeleteObjectCommandInput,
  DeleteObjectsCommand,
  DeleteObjectsCommandInput,
  DeleteObjectsCommandOutput,
  ExpirationStatus,
  GetBucketLocationCommand,
  GetBucketLocationCommandInput,
  GetBucketLocationCommandOutput,
  GetBucketTaggingCommand,
  GetBucketTaggingCommandInput,
  GetBucketTaggingCommandOutput,
  GetObjectCommand,
  GetObjectCommandInput,
  GetObjectCommandOutput,
  HeadObjectCommand,
  HeadObjectCommandInput,
  HeadObjectCommandOutput,
  InvalidObjectState,
  ListBucketsCommand,
  ListBucketsCommandInput,
  ListBucketsCommandOutput,
  ListMultipartUploadsCommand,
  ListMultipartUploadsCommandInput,
  UploadPartCommand,
  UploadPartCommandInput,
  UploadPartCommandOutput,
  UploadPartCopyCommand,
  UploadPartCopyCommandInput,
  UploadPartCopyCommandOutput,
  ListObjectsV2Command,
  ListObjectsV2CommandInput,
  ListObjectsV2CommandOutput,
  ListPartsCommand,
  ListPartsCommandInput,
  NoSuchBucket,
  NoSuchKey,
  NoSuchUpload,
  NotFound,
  ObjectNotInActiveTierError,
  PutBucketCorsCommand,
  PutBucketCorsCommandInput,
  PutBucketCorsCommandOutput,
  PutBucketLifecycleConfigurationCommand,
  PutBucketLifecycleConfigurationCommandInput,
  PutBucketLifecycleConfigurationCommandOutput,
  PutObjectCommand,
  PutObjectCommandInput,
  PutObjectCommandOutput,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { encodeS3CopySource } from '@BE/utils/s3-uri-utils';

export enum S3Command {
  // Manage S3 Bucket
  CREATE_BUCKET = 'create-bucket',
  DELETE_BUCKET = 'delete-bucket',
  LIST_BUCKETS = 'list-buckets',
  GET_BUCKET_LOCATION = 'get-bucket-location',
  GET_BUCKET_TAGGING = 'get-bucket-tagging',
  PUT_BUCKET_CORS = 'put-bucket-cors',
  PUT_BUCKET_LIFECYCLE_CONFIGURATION = 'put-bucket-lifecycle-configuration',
  // Manage S3 Bucket objects
  COPY_BUCKET_OBJECT = 'copy-bucket-object',
  DELETE_BUCKET_OBJECT = 'delete-bucket-object',
  DELETE_BUCKET_OBJECTS = 'delete-bucket-objects',
  LIST_BUCKET_OBJECTS_V2 = 'list-bucket-objects-v2',
  HEAD_OBJECT = 'head-object',
  GET_OBJECT = 'get-object',
  PUT_OBJECT = 'put-object',
  // Multi-Part S3 Uploads
  CREATE_MULTI_PART_UPLOAD = 'create-multi-part-upload',
  ABORT_MULTI_PART_UPLOAD = 'abort-multi-part-upload',
  UPLOAD_PART = 'upload-part',
  UPLOAD_PART_COPY = 'upload-part-copy',
  LIST_MULTI_PART_UPLOAD_PARTS = 'list-multi-part-upload-parts',
  LIST_MULTI_PART_UPLOAD_REQUESTS = 'list-multi-part-upload-requests',
  COMPLETE_MULTI_PART_UPLOAD = 'complete-multi-part-upload',
}

export class S3Service {
  private readonly s3Client;

  public constructor() {
    this.s3Client = new S3Client();
  }

  public getClient = (): S3Client => {
    return this.s3Client;
  };

  public createBucket = async (createBucketInput: CreateBucketCommandInput): Promise<CreateBucketCommandOutput> => {
    // Create S3 Bucket
    const createBucketCommandOutput: CreateBucketCommandOutput = await this.s3Request<
      CreateBucketCommandInput,
      CreateBucketCommandOutput
    >(S3Command.CREATE_BUCKET, createBucketInput);

    // Set S3 Bucket CORS configuration
    const putBucketCorsCommandInput: PutBucketCorsCommandInput = {
      Bucket: createBucketInput.Bucket,
      CORSConfiguration: {
        CORSRules: [
          {
            AllowedMethods: ['GET', 'PUT', 'POST', 'HEAD'],
            AllowedOrigins: ['*'], // TODO: Restrict to domain in configuration file
            AllowedHeaders: ['*'],
          },
        ],
      },
    };
    await this.s3Request<PutBucketCorsCommandInput, PutBucketCorsCommandOutput>(
      S3Command.PUT_BUCKET_CORS,
      putBucketCorsCommandInput,
    );

    // Set S3 Bucket Lifecycle Rules
    const putBucketLifecycleConfigurationCommandInput: PutBucketLifecycleConfigurationCommandInput = {
      Bucket: createBucketInput.Bucket,
      LifecycleConfiguration: {
        Rules: [
          {
            Prefix: 'uploads',
            Status: ExpirationStatus.Enabled,
            AbortIncompleteMultipartUpload: {
              DaysAfterInitiation: 2,
            },
          },
        ],
      },
    };
    await this.s3Request<PutBucketLifecycleConfigurationCommandInput, PutBucketLifecycleConfigurationCommandOutput>(
      S3Command.PUT_BUCKET_LIFECYCLE_CONFIGURATION,
      putBucketLifecycleConfigurationCommandInput,
    );

    return createBucketCommandOutput;
  };

  public deleteBucket = async (deleteBucketInput: DeleteBucketCommandInput): Promise<DeleteBucketCommandOutput> => {
    return this.s3Request<DeleteBucketCommandInput, DeleteBucketCommandOutput>(
      S3Command.DELETE_BUCKET,
      deleteBucketInput,
    );
  };

  public listBuckets = async (listBucketsInput: ListBucketsCommandInput): Promise<ListBucketsCommandOutput> => {
    return this.s3Request<ListBucketsCommandInput, ListBucketsCommandOutput>(S3Command.LIST_BUCKETS, listBucketsInput);
  };

  public listBucketObjectsV2 = async (
    listObjectsV2Input: ListObjectsV2CommandInput,
  ): Promise<ListObjectsV2CommandOutput> => {
    return this.s3Request<ListObjectsV2CommandInput, ListObjectsV2CommandOutput>(
      S3Command.LIST_BUCKET_OBJECTS_V2,
      listObjectsV2Input,
    );
  };

  /**
   * Lists every object under a prefix, following `ContinuationToken` to the end. Callers that
   * delete by prefix must see the whole listing — a truncated page would leave objects behind and
   * make "did everything drain?" checks read as success.
   */
  public listAllObjectsUnderPrefix = async (
    bucket: string,
    prefix: string,
    limit?: number,
  ): Promise<Array<{ Key: string; LastModified?: Date; Size?: number }>> => {
    const out: Array<{ Key: string; LastModified?: Date; Size?: number }> = [];
    let continuationToken: string | undefined;
    let isTruncated = true;

    while (isTruncated && (limit === undefined || out.length < limit)) {
      const response = await this.listBucketObjectsV2({
        Bucket: bucket,
        Prefix: prefix,
        MaxKeys: limit === undefined ? 1000 : Math.min(1000, limit - out.length),
        ContinuationToken: continuationToken,
      });
      for (const object of response.Contents || []) {
        if (limit !== undefined && out.length >= limit) break;
        if (object.Key) out.push({ Key: object.Key, LastModified: object.LastModified, Size: object.Size });
      }
      isTruncated = !!response.IsTruncated;
      continuationToken = response.NextContinuationToken;
    }

    return out;
  };

  public listAllObjectKeysUnderPrefix = async (bucket: string, prefix: string, limit?: number): Promise<string[]> => {
    return (await this.listAllObjectsUnderPrefix(bucket, prefix, limit)).map((object) => object.Key);
  };

  /** Lists the immediate "directories" under a prefix (S3 common prefixes), following pagination. */
  public listChildPrefixes = async (bucket: string, prefix: string): Promise<string[]> => {
    const out: string[] = [];
    let continuationToken: string | undefined;
    let isTruncated = true;

    while (isTruncated) {
      const response = await this.listBucketObjectsV2({
        Bucket: bucket,
        Prefix: prefix,
        Delimiter: '/',
        MaxKeys: 1000,
        ContinuationToken: continuationToken,
      });
      for (const common of response.CommonPrefixes || []) {
        if (common.Prefix) out.push(common.Prefix);
      }
      isTruncated = !!response.IsTruncated;
      continuationToken = response.NextContinuationToken;
    }

    return out;
  };

  public copyBucketObject = async (copyObjectInput: CopyObjectCommandInput): Promise<void> => {
    await this.s3Request<CopyObjectCommandInput, void>(S3Command.COPY_BUCKET_OBJECT, copyObjectInput);
  };

  /**
   * Server-side copy that uses multipart UploadPartCopy for objects over 5 GB,
   * which CopyObject cannot move in a single request.
   */
  public copyObjectBySize = async (params: {
    sourceBucket: string;
    sourceKey: string;
    destBucket: string;
    destKey: string;
    sizeBytes: number;
  }): Promise<void> => {
    const copySource = encodeS3CopySource(params.sourceBucket, params.sourceKey);
    const maxSingleCopyBytes = 5 * 1024 * 1024 * 1024;

    if (params.sizeBytes <= maxSingleCopyBytes) {
      await this.copyBucketObject({
        Bucket: params.destBucket,
        Key: params.destKey,
        CopySource: copySource,
      });
      return;
    }

    const partSize = 64 * 1024 * 1024;
    const multipart = await this.createMultipartUpload({
      Bucket: params.destBucket,
      Key: params.destKey,
    });
    const uploadId = multipart.UploadId as string | undefined;
    if (!uploadId) {
      throw new Error('S3 did not return an UploadId for multipart copy');
    }

    try {
      const parts: Array<{ ETag: string; PartNumber: number }> = [];
      let partNumber = 1;
      for (let start = 0; start < params.sizeBytes; start += partSize) {
        const end = Math.min(start + partSize, params.sizeBytes) - 1;
        const copied = await this.uploadPartCopy({
          Bucket: params.destBucket,
          Key: params.destKey,
          UploadId: uploadId,
          PartNumber: partNumber,
          CopySource: copySource,
          CopySourceRange: `bytes=${start}-${end}`,
        });
        if (!copied.CopyPartResult?.ETag) {
          throw new Error(`S3 multipart copy did not return an ETag for part ${partNumber}`);
        }
        parts.push({ ETag: copied.CopyPartResult.ETag, PartNumber: partNumber });
        partNumber += 1;
      }

      await this.completeMultipartUpload({
        Bucket: params.destBucket,
        Key: params.destKey,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      });
    } catch (error) {
      await this.abortMultipartUpload({
        Bucket: params.destBucket,
        Key: params.destKey,
        UploadId: uploadId,
      }).catch(() => undefined); // best-effort abort; surface the original copy failure
      throw error;
    }
  };

  public getBucketLocation = async (
    getBucketLocationInput: GetBucketLocationCommandInput,
  ): Promise<GetBucketLocationCommandOutput> => {
    return this.s3Request<GetBucketLocationCommandInput, GetBucketLocationCommandOutput>(
      S3Command.GET_BUCKET_LOCATION,
      getBucketLocationInput,
    );
  };

  public getBucketTagging = async (
    getBucketTaggingInput: GetBucketTaggingCommandInput,
  ): Promise<GetBucketTaggingCommandOutput> => {
    return this.s3Request<GetBucketTaggingCommandInput, GetBucketTaggingCommandOutput>(
      S3Command.GET_BUCKET_TAGGING,
      getBucketTaggingInput,
      true,
    );
  };

  public getPreSignedUploadUrl = async (putObjectInput: PutObjectCommandInput): Promise<string> => {
    return getSignedUrl(this.s3Client, this.getS3Command(S3Command.PUT_OBJECT, putObjectInput), { expiresIn: 3600 });
  };

  public getPreSignedDownloadUrl = async (getObjectInput: GetObjectCommandInput): Promise<string> => {
    return getSignedUrl(this.s3Client, this.getS3Command(S3Command.GET_OBJECT, getObjectInput), { expiresIn: 60 });
  };

  public doesObjectExist = async (headObjectInput: HeadObjectCommandInput): Promise<boolean> => {
    try {
      const response = await this.s3Request<HeadObjectCommandInput, HeadObjectCommandOutput>(
        S3Command.HEAD_OBJECT,
        headObjectInput,
      );
      return response.$metadata.httpStatusCode === 200;
    } catch (error: any) {
      console.error(error);
      return false;
    }
  };

  public headObject = async (headObjectInput: HeadObjectCommandInput): Promise<HeadObjectCommandOutput> => {
    return this.s3Request<HeadObjectCommandInput, HeadObjectCommandOutput>(S3Command.HEAD_OBJECT, headObjectInput);
  };

  public getObject = async (getObjectInput: GetObjectCommandInput): Promise<GetObjectCommandOutput> => {
    return this.s3Request<GetObjectCommandInput, GetObjectCommandOutput>(S3Command.GET_OBJECT, getObjectInput);
  };

  public putObject = async (putObjectInput: PutObjectCommandInput): Promise<PutObjectCommandOutput> => {
    return this.s3Request<PutObjectCommandInput, PutObjectCommandOutput>(S3Command.PUT_OBJECT, putObjectInput);
  };

  public deleteObject = async (deleteObjectInput: DeleteObjectCommandInput): Promise<any> => {
    return this.s3Request<DeleteObjectCommandInput, any>(S3Command.DELETE_BUCKET_OBJECT, deleteObjectInput);
  };

  /** Batch delete. S3 accepts at most 1000 keys per request; callers must chunk accordingly. */
  public deleteObjects = async (deleteObjectsInput: DeleteObjectsCommandInput): Promise<DeleteObjectsCommandOutput> => {
    return this.s3Request<DeleteObjectsCommandInput, DeleteObjectsCommandOutput>(
      S3Command.DELETE_BUCKET_OBJECTS,
      deleteObjectsInput,
    );
  };

  public createMultipartUpload = async (
    createMultipartUploadInput: CreateMultipartUploadCommandInput,
  ): Promise<any> => {
    return this.s3Request<CreateMultipartUploadCommandInput, any>(
      S3Command.CREATE_MULTI_PART_UPLOAD,
      createMultipartUploadInput,
    );
  };

  public uploadPart = async (uploadPartInput: UploadPartCommandInput): Promise<UploadPartCommandOutput> => {
    return this.s3Request<UploadPartCommandInput, UploadPartCommandOutput>(S3Command.UPLOAD_PART, uploadPartInput);
  };

  public uploadPartCopy = async (
    uploadPartCopyInput: UploadPartCopyCommandInput,
  ): Promise<UploadPartCopyCommandOutput> => {
    return this.s3Request<UploadPartCopyCommandInput, UploadPartCopyCommandOutput>(
      S3Command.UPLOAD_PART_COPY,
      uploadPartCopyInput,
    );
  };

  public completeMultipartUpload = async (
    completeMultipartUploadInput: CompleteMultipartUploadCommandInput,
  ): Promise<any> => {
    return this.s3Request<CompleteMultipartUploadCommandInput, any>(
      S3Command.COMPLETE_MULTI_PART_UPLOAD,
      completeMultipartUploadInput,
    );
  };

  public abortMultipartUpload = async (abortMultipartUploadInput: AbortMultipartUploadCommandInput): Promise<any> => {
    return this.s3Request<AbortMultipartUploadCommandInput, any>(
      S3Command.ABORT_MULTI_PART_UPLOAD,
      abortMultipartUploadInput,
    );
  };

  private s3Request = async <RequestType, ResponseType>(
    command: S3Command,
    data?: RequestType,
    suppressError?: boolean,
  ): Promise<ResponseType> => {
    try {
      return (await this.s3Client.send(this.getS3Command(command, data))) as ResponseType;
    } catch (error: any) {
      if (!(suppressError ? suppressError : false)) {
        console.error(`[s3-service : s3Request] command: ${command} exception encountered:`, error);
        throw this.handleError(error);
      }
      return undefined as ResponseType;
    }
  };

  private handleError = (error: any): S3ServiceException => {
    if (error instanceof NoSuchUpload) {
      return error as NoSuchUpload;
    } else if (error instanceof ObjectNotInActiveTierError) {
      return error as ObjectNotInActiveTierError;
    } else if (error instanceof InvalidObjectState) {
      return error as InvalidObjectState;
    } else if (error instanceof NoSuchKey) {
      return error as NoSuchKey;
    } else if (error instanceof NotFound) {
      return error as NotFound;
    } else if (error instanceof NoSuchBucket) {
      return error as NoSuchBucket;
    } else {
      return error as S3ServiceException; // Base Exception
    }
  };

  /**
   * Helper function returning the appropriate S3 commands.
   *
   * @param command
   * @param data
   */
  private getS3Command = (command: S3Command, data: any): any => {
    switch (command) {
      // S3 Bucket Commands
      case S3Command.CREATE_BUCKET:
        return new CreateBucketCommand(data as CreateBucketCommandInput);
      case S3Command.LIST_BUCKETS:
        return new ListBucketsCommand(data as ListBucketsCommandInput);
      case S3Command.DELETE_BUCKET:
        return new DeleteBucketCommand(data as DeleteBucketCommandInput);
      case S3Command.GET_BUCKET_LOCATION:
        return new GetBucketLocationCommand(data as GetBucketLocationCommandInput);
      case S3Command.GET_BUCKET_TAGGING:
        return new GetBucketTaggingCommand(data as GetBucketTaggingCommandInput);
      case S3Command.PUT_BUCKET_CORS:
        return new PutBucketCorsCommand(data as PutBucketCorsCommandInput);
      case S3Command.PUT_BUCKET_LIFECYCLE_CONFIGURATION:
        return new PutBucketLifecycleConfigurationCommand(data as PutBucketLifecycleConfigurationCommandInput);
      // S3 Bucket Object Commands
      case S3Command.COPY_BUCKET_OBJECT:
        return new CopyObjectCommand(data as CopyObjectCommandInput);
      case S3Command.DELETE_BUCKET_OBJECT:
        return new DeleteObjectCommand(data as DeleteObjectCommandInput);
      case S3Command.DELETE_BUCKET_OBJECTS:
        return new DeleteObjectsCommand(data as DeleteObjectsCommandInput);
      case S3Command.LIST_BUCKET_OBJECTS_V2:
        return new ListObjectsV2Command(data as ListObjectsV2CommandInput);
      case S3Command.HEAD_OBJECT:
        return new HeadObjectCommand(data as HeadObjectCommandInput);
      case S3Command.GET_OBJECT:
        return new GetObjectCommand(data as GetObjectCommandInput);
      case S3Command.PUT_OBJECT:
        return new PutObjectCommand(data as PutObjectCommandInput);
      // Multi-Part S3 Upload Commands
      case S3Command.CREATE_MULTI_PART_UPLOAD:
        return new CreateMultipartUploadCommand(data as CreateMultipartUploadCommandInput);
      case S3Command.ABORT_MULTI_PART_UPLOAD:
        return new AbortMultipartUploadCommand(data as AbortMultipartUploadCommandInput);
      case S3Command.UPLOAD_PART:
        return new UploadPartCommand(data as UploadPartCommandInput);
      case S3Command.UPLOAD_PART_COPY:
        return new UploadPartCopyCommand(data as UploadPartCopyCommandInput);
      case S3Command.LIST_MULTI_PART_UPLOAD_PARTS:
        return new ListPartsCommand(data as ListPartsCommandInput);
      case S3Command.LIST_MULTI_PART_UPLOAD_REQUESTS:
        return new ListMultipartUploadsCommand(data as ListMultipartUploadsCommandInput);
      case S3Command.COMPLETE_MULTI_PART_UPLOAD:
        return new CompleteMultipartUploadCommand(data as CompleteMultipartUploadCommandInput);
      default:
        throw new Error(`Unsupported S3 Management Command '${command}'`);
    }
  };
}
