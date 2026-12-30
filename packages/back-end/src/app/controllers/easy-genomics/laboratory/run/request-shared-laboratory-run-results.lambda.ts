import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import HttpError, {
  InvalidRequestError,
  NotFoundError,
  S3BucketAccessDeniedError,
  SharedResultReadError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { RequestSharedLaboratoryRunResultsSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/epidemiologist-sharing';
import {
  SharedLaboratoryRunResultFile,
  SharedLaboratoryRunResults,
  SharedResultFileChoice,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
import { WorkflowKeyOutput } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import {
  chooseSharedResultFiles,
  epidemiologistShareThrough,
  isServableDistanceMatrixKeyOutput,
  isTreeKeyOutput,
  SHARED_RESULT_RESPONSE_BYTE_LIMIT,
} from '@easy-genomics/shared-lib/src/app/utils/epidemiologist-sharing';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryRunService } from '@BE/services/easy-genomics/laboratory-run-service';
import { LaboratoryS3AccessService } from '@BE/services/easy-genomics/laboratory-s3-access-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import { S3Service } from '@BE/services/s3-service';
import { assertActiveEpidemiologist, epidemiologistCanSeeLaboratory } from '@BE/utils/epidemiologist-access';
import { assertLaboratoryHasS3BucketAccess } from '@BE/utils/laboratory-s3-access-utils';
import { s3BodyToString } from '@BE/utils/s3-object-body';
import { MAX_LISTED_RUN_FILES, sharedRunOutputRoot, toRunRelativePath } from '@BE/utils/workflow-key-output-utils';

const laboratoryService = new LaboratoryService();
const laboratoryRunService = new LaboratoryRunService();
const organizationService = new OrganizationService();
const organizationUserService = new OrganizationUserService();
const workflowKeyOutputsService = new WorkflowKeyOutputsService();
const s3Service = new S3Service();
const s3AccessService = new LaboratoryS3AccessService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const body = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    const parsed = RequestSharedLaboratoryRunResultsSchema.safeParse(body);
    if (!parsed.success) throw new InvalidRequestError();
    const request = parsed.data;

    const membership = await assertActiveEpidemiologist(
      event,
      request.OrganizationId,
      organizationService,
      organizationUserService,
    );
    if (!epidemiologistCanSeeLaboratory(membership, request.LaboratoryId)) {
      throw new UnauthorizedAccessError();
    }

    const run = await laboratoryRunService.get(request.LaboratoryId, request.RunId);
    if (run.OrganizationId !== request.OrganizationId) {
      throw new NotFoundError('Run not found');
    }

    const laboratory = await laboratoryService.get(request.OrganizationId, request.LaboratoryId);
    if (!epidemiologistShareThrough(laboratory.EpidemiologistSharing, run)) {
      throw new UnauthorizedAccessError();
    }

    const definition = run.WorkflowExternalId
      ? await workflowKeyOutputsService.get(request.LaboratoryId, run.WorkflowExternalId)
      : undefined;
    const outputs = definition?.KeyOutputs ?? [];
    const files = await readSharedFiles(laboratory, run, outputs);
    const response: SharedLaboratoryRunResults = {
      OrganizationId: request.OrganizationId,
      LaboratoryId: request.LaboratoryId,
      RunId: run.RunId,
      ...files,
    };
    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};

async function readSharedFiles(
  laboratory: Laboratory,
  run: LaboratoryRun,
  outputs: WorkflowKeyOutput[],
): Promise<Pick<SharedLaboratoryRunResults, 'Trees' | 'DistanceMatrices' | 'TreeMissing' | 'DistanceMatrixMissing'>> {
  const wantsFile = outputs.some((output) => isTreeKeyOutput(output) || isServableDistanceMatrixKeyOutput(output));
  const root = wantsFile ? sharedRunOutputRoot(run) : null;
  const listed = root ? await listRunFiles(laboratory, root.bucket, root.prefix) : [];
  const chosen = chooseSharedResultFiles(outputs, listed);
  const encoded = { used: 0 };
  const trees = await readChoices(root, chosen.Trees, encoded);
  const matrices = await readChoices(root, chosen.DistanceMatrices, encoded);
  return {
    Trees: trees,
    DistanceMatrices: matrices,
    TreeMissing: trees.length === 0,
    DistanceMatrixMissing: matrices.length === 0,
  };
}

async function listRunFiles(
  laboratory: Laboratory,
  bucket: string,
  prefix: string,
): Promise<{ RelativePath: string; Size: number }[]> {
  try {
    await assertLaboratoryHasS3BucketAccess(laboratory, bucket, s3AccessService);
    const objects = await s3Service.listAllObjectsUnderPrefix(bucket, prefix, MAX_LISTED_RUN_FILES);
    return objects.flatMap((object) => {
      const relativePath = toRunRelativePath(object.Key, prefix);
      if (!relativePath) return [];
      return [{ RelativePath: relativePath, Size: object.Size ?? 0 }];
    });
  } catch (err) {
    throw classifyResultReadError(err);
  }
}

async function readChoices(
  root: { bucket: string; prefix: string } | null,
  choices: SharedResultFileChoice[],
  encoded: { used: number },
): Promise<SharedLaboratoryRunResultFile[]> {
  if (!root || choices.length === 0) return [];
  const files: SharedLaboratoryRunResultFile[] = [];
  for (const choice of choices) {
    const key = `${root.prefix}${choice.RelativePath}`;
    try {
      const object = await s3Service.getObject({ Bucket: root.bucket, Key: key });
      const contents = await s3BodyToString(object.Body);
      const encodedBytes = Buffer.byteLength(JSON.stringify(JSON.stringify(contents)), 'utf8');
      if (encoded.used + encodedBytes > SHARED_RESULT_RESPONSE_BYTE_LIMIT) continue;
      encoded.used += encodedBytes;
      files.push({ ...choice, Contents: contents });
    } catch (err) {
      throw classifyResultReadError(err);
    }
  }
  return files;
}

function classifyResultReadError(err: unknown): HttpError {
  if (err instanceof HttpError) return err;
  const name = err instanceof Error ? err.name : '';
  if (name === 'AccessDenied') return new S3BucketAccessDeniedError();
  if (name === 'NoSuchKey') return new NotFoundError('Result file not found');
  // The handler only logs the classified error, so keep the storage error's own detail here.
  console.error('Shared run result read failed:', err);
  return new SharedResultReadError();
}
