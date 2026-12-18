import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import {
  EditWorkflowKeyOutputs,
  EditWorkflowKeyOutputsSchema,
} from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/workflow-key-outputs';
import {
  WorkflowKeyOutput,
  WorkflowKeyOutputs,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { v4 as uuidv4 } from 'uuid';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { WorkflowKeyOutputsService } from '@BE/services/easy-genomics/workflow-key-outputs-service';
import {
  validateLaboratoryManagerAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '@BE/utils/auth-utils';
import { authorizeLaboratoryKeyOutputsAccess } from '@BE/utils/workflow-key-output-utils';

const laboratoryService = new LaboratoryService();
const workflowKeyOutputsService = new WorkflowKeyOutputsService();

/**
 * POST /easy-genomics/workflow-key-outputs/edit-workflow-key-outputs
 *
 * Create or replace the lab-wide key-outputs definition for a workflow.
 * An empty KeyOutputs array clears previously declared roles.
 */
export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const currentUserId: string = event.requestContext.authorizer.claims['cognito:username'];

    const request: EditWorkflowKeyOutputs = event.isBase64Encoded
      ? JSON.parse(atob(event.body!))
      : JSON.parse(event.body!);
    if (!EditWorkflowKeyOutputsSchema.safeParse(request).success) {
      throw new InvalidRequestError();
    }

    const laboratory = await authorizeLaboratoryKeyOutputsAccess(event, laboratoryService, request.LaboratoryId);
    const canMarkDistanceMatrix =
      !!validateSystemAdminAccess(event) ||
      !!validateOrganizationAdminAccess(event, laboratory.OrganizationId) ||
      !!validateLaboratoryManagerAccess(event, laboratory.OrganizationId, laboratory.LaboratoryId);
    const existing = await workflowKeyOutputsService.get(request.LaboratoryId, request.WorkflowId);
    const now = new Date().toISOString();
    // Reuse the saved ID when Pattern is unchanged so a re-save that omitted KeyOutputId (older editors) keeps it.
    const existingByPattern = new Map((existing?.KeyOutputs ?? []).map((output) => [output.Pattern, output]));
    const keyOutputs: WorkflowKeyOutput[] = request.KeyOutputs.map((item) => {
      const pattern = item.Pattern.trim();
      const description = item.Description?.trim();
      const stored = existingByPattern.get(pattern);
      // A technician can edit labels. The mark and its example path decide which file epidemiologists see.
      const distanceMatrix = canMarkDistanceMatrix ? item.DistanceMatrix === true : stored?.DistanceMatrix === true;
      const examplePath =
        !canMarkDistanceMatrix && stored?.DistanceMatrix === true ? stored.ExamplePath : item.ExamplePath;
      return {
        KeyOutputId: item.KeyOutputId || stored?.KeyOutputId || uuidv4(),
        Label: item.Label.trim(),
        ...(description ? { Description: description } : {}),
        Pattern: pattern,
        ExamplePath: examplePath,
        ...(distanceMatrix ? { DistanceMatrix: true } : {}),
      };
    });

    const definition: WorkflowKeyOutputs = {
      LaboratoryId: request.LaboratoryId,
      WorkflowId: request.WorkflowId,
      WorkflowName: request.WorkflowName,
      Platform: request.Platform,
      SourceRunId: request.SourceRunId,
      KeyOutputs: keyOutputs,
      CreatedAt: existing?.CreatedAt ?? now,
      CreatedBy: existing?.CreatedBy ?? currentUserId,
      ModifiedAt: now,
      ModifiedBy: currentUserId,
    };

    const saved = await workflowKeyOutputsService.save(definition);
    return buildResponse(200, JSON.stringify(saved), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};
