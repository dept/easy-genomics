import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import {
  OrganizationUserNotFoundError,
  RequiredIdNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { OrganizationReportsAccess } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization';
import { OrganizationUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { validateEpidemiologistAccess } from '@BE/utils/auth-utils';

const organizationService = new OrganizationService();
const organizationUserService = new OrganizationUserService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const id: string = event.pathParameters?.id || '';
    if (id === '') throw new RequiredIdNotFoundError();

    // JWT check first. The organization flag and membership row are checked
    // after, so turning Reports off or removing the role takes effect before
    // the token is refreshed.
    if (!validateEpidemiologistAccess(event, id)) {
      throw new UnauthorizedAccessError();
    }

    const organization = await organizationService.get(id);
    if (organization.ReportsEnabled !== true) {
      throw new UnauthorizedAccessError();
    }

    const claims = event.requestContext.authorizer.claims;
    const userId = claims.UserId || claims['cognito:username'];
    const membership = await loadMembership(id, userId);
    if (membership.Status !== 'Active' || membership.Epidemiologist !== true) {
      throw new UnauthorizedAccessError();
    }

    const response: OrganizationReportsAccess = { OrganizationId: id, ReportsEnabled: true };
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
