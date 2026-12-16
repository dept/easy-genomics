import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import {
  NotFoundError,
  OrganizationUserNotFoundError,
  UnauthorizedAccessError,
  InvalidRequestError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { RequestSharedLaboratoryRunSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/epidemiologist-sharing';
import { SharedLaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { OrganizationUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user';
import { WorkflowKeyOutput } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import {
  epidemiologistShareThrough,
  isSharedResultKeyOutput,
  sharedResultFiles,
} from '@easy-genomics/shared-lib/src/app/utils/epidemiologist-sharing';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryRunService } from '@BE/services/easy-genomics/laboratory-run-service';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import { validateEpidemiologistAccess } from '@BE/utils/auth-utils';

const laboratoryService = new LaboratoryService();
const laboratoryRunService = new LaboratoryRunService();
const organizationService = new OrganizationService();
const organizationUserService = new OrganizationUserService();
const workflowKeyOutputsService = new WorkflowKeyOutputsService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const body = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    const parsed = RequestSharedLaboratoryRunSchema.safeParse(body);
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
    const sharedThrough = epidemiologistShareThrough(laboratory.EpidemiologistSharing, run);
    if (!sharedThrough) {
      throw new UnauthorizedAccessError();
    }

    const definition = run.WorkflowExternalId
      ? await workflowKeyOutputsService.get(request.LaboratoryId, run.WorkflowExternalId)
      : undefined;
    const outputs: WorkflowKeyOutput[] = definition?.KeyOutputs ?? [];
    if (request.KeyOutputId) {
      const requested = outputs.find((output) => output.KeyOutputId === request.KeyOutputId);
      if (!requested || !isSharedResultKeyOutput(requested)) {
        throw new UnauthorizedAccessError();
      }
    }

    const files = sharedResultFiles(outputs);
    const response: SharedLaboratoryRun = {
      OrganizationId: request.OrganizationId,
      LaboratoryId: request.LaboratoryId,
      LaboratoryName: laboratory.Name,
      RunId: run.RunId,
      RunName: run.RunName,
      WorkflowName: run.WorkflowName,
      WorkflowId: run.WorkflowExternalId,
      CompletedAt: run.TerminalAt,
      SharedThrough: sharedThrough,
      Trees: files.Trees,
      DistanceMatrices: files.DistanceMatrices,
      TreeMissing: files.Trees.length === 0,
      DistanceMatrixMissing: files.DistanceMatrices.length === 0,
    };
    return buildResponse(200, JSON.stringify(response), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};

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
