import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import {
  InvalidRequestError,
  NotFoundError,
  OrganizationUserNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { RequestSharedLaboratoryRunResultsSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/epidemiologist-sharing';
import {
  SharedLaboratoryRunResultFile,
  SharedLaboratoryRunResults,
  SharedResultFileChoice,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
import { OrganizationUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user';
import { WorkflowKeyOutput } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import {
  chooseSharedResultFiles,
  epidemiologistShareThrough,
  isDistanceMatrixKeyOutput,
  isTreeKeyOutput,
} from '@easy-genomics/shared-lib/src/app/utils/epidemiologist-sharing';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryRunService } from '@BE/services/easy-genomics/laboratory-run-service';
import { LaboratoryS3AccessService } from '@BE/services/easy-genomics/laboratory-s3-access-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import { S3Service } from '@BE/services/s3-service';
import { validateEpidemiologistAccess } from '@BE/utils/auth-utils';
import { assertLaboratoryHasS3BucketAccess } from '@BE/utils/laboratory-s3-access-utils';
import { s3BodyToString } from '@BE/utils/s3-object-body';
import { runKeyOutputsRoot, toRunRelativePath } from '@BE/utils/workflow-key-output-utils';

const laboratoryService = new LaboratoryService();
const laboratoryRunService = new LaboratoryRunService();
const organizationService = new OrganizationService();
const organizationUserService = new OrganizationUserService();
const workflowKeyOutputsService = new WorkflowKeyOutputsService();
const s3Service = new S3Service();
const s3AccessService = new LaboratoryS3AccessService();

/** shortcut: a run folder larger than this is read only in part. Upgrade when the match can be queried. */
const MAX_LISTED_FILES = 25000;

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const body = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    const parsed = RequestSharedLaboratoryRunResultsSchema.safeParse(body);
    if (!parsed.success) throw new InvalidRequestError();
    const request = parsed.data;

    // JWT first, then the live organization flag and membership row, so turning
    // Reports off or removing the role takes effect before the token refreshes.
    if (!validateEpidemiologistAccess(event, request.OrganizationId)) {
      throw new UnauthorizedAccessError();
    }

    const organization = await organizationService.get(request.OrganizationId);
    if (organization.ReportsEnabled !== true) {
      throw new UnauthorizedAccessError();
    }

    const claims = event.requestContext.authorizer.claims;
    const userId = claims.UserId || claims['cognito:username'];
    const membership = await loadMembership(request.OrganizationId, userId);
    if (membership.Status !== 'Active' || membership.Epidemiologist !== true) {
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
  laboratory: { LaboratoryId: string; EnableNewBucketsByDefault?: boolean; S3Bucket?: string },
  run: LaboratoryRun,
  outputs: WorkflowKeyOutput[],
): Promise<Pick<SharedLaboratoryRunResults, 'Trees' | 'DistanceMatrices' | 'TreeMissing' | 'DistanceMatrixMissing'>> {
  const wantsFile = outputs.some((output) => isTreeKeyOutput(output) || isDistanceMatrixKeyOutput(output));
  const root = wantsFile ? runKeyOutputsRoot(run) : null;
  const listed = root ? await listRunFiles(laboratory, root.bucket, root.prefix) : [];
  const chosen = chooseSharedResultFiles(outputs, listed);
  const [trees, matrices] = await Promise.all([
    readChoices(root, chosen.Trees),
    readChoices(root, chosen.DistanceMatrices),
  ]);
  return {
    Trees: trees,
    DistanceMatrices: matrices,
    TreeMissing: trees.length === 0,
    DistanceMatrixMissing: matrices.length === 0,
  };
}

async function listRunFiles(
  laboratory: { LaboratoryId: string; EnableNewBucketsByDefault?: boolean; S3Bucket?: string },
  bucket: string,
  prefix: string,
): Promise<{ RelativePath: string; Size: number }[]> {
  await assertLaboratoryHasS3BucketAccess(laboratory, bucket, s3AccessService);
  const objects = (await s3Service.listAllObjectsUnderPrefix(bucket, prefix)).slice(0, MAX_LISTED_FILES);
  return objects.flatMap((object) => {
    const relativePath = toRunRelativePath(object.Key, prefix);
    if (!relativePath) return [];
    return [{ RelativePath: relativePath, Size: object.Size ?? 0 }];
  });
}

async function readChoices(
  root: { bucket: string; prefix: string } | null,
  choices: SharedResultFileChoice[],
): Promise<SharedLaboratoryRunResultFile[]> {
  if (!root || choices.length === 0) return [];
  const files: SharedLaboratoryRunResultFile[] = [];
  for (const choice of choices) {
    const object = await s3Service.getObject({ Bucket: root.bucket, Key: `${root.prefix}${choice.RelativePath}` });
    files.push({ ...choice, Contents: await s3BodyToString(object.Body) });
  }
  return files;
}

async function loadMembership(organizationId: string, userId: string): Promise<OrganizationUser> {
  try {
    return await organizationUserService.get(organizationId, userId);
  } catch (err) {
    if (err instanceof OrganizationUserNotFoundError) {
      throw new UnauthorizedAccessError();
    }
    throw err;
  }
}
