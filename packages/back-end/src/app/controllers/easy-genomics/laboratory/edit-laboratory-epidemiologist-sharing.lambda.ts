import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import { InvalidRequestError, UnauthorizedAccessError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { EditLaboratoryEpidemiologistSharingSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/epidemiologist-sharing';
import { EpidemiologistSharing } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { validateLaboratoryManagerAccess } from '@BE/utils/auth-utils';

const laboratoryService = new LaboratoryService();
const organizationService = new OrganizationService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const currentUserId: string = event.requestContext.authorizer.claims['cognito:username'];
    const body = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    const parsed = EditLaboratoryEpidemiologistSharingSchema.safeParse(body);
    if (!parsed.success) throw new InvalidRequestError();
    const request = parsed.data;

    if (!validateLaboratoryManagerAccess(event, request.OrganizationId, request.LaboratoryId)) {
      throw new UnauthorizedAccessError();
    }

    const organization = await organizationService.get(request.OrganizationId);
    if (organization.ReportsEnabled !== true) {
      throw new UnauthorizedAccessError();
    }

    const existing = await laboratoryService.get(request.OrganizationId, request.LaboratoryId);
    const sharing: EpidemiologistSharing = {
      ShareCompletedRuns: request.ShareCompletedRuns,
      WorkflowIds: [...new Set(request.WorkflowIds)],
      RunIds: [...new Set(request.RunIds)],
    };
    const updated = await laboratoryService.update(
      {
        ...existing,
        EpidemiologistSharing: sharing,
        ModifiedAt: new Date().toISOString(),
        ModifiedBy: currentUserId,
      },
      existing,
    );

    return buildResponse(200, JSON.stringify(updated.EpidemiologistSharing), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};
