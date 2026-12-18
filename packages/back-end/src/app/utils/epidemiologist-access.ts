import {
  OrganizationUserNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent } from 'aws-lambda';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { validateEpidemiologistAccess } from '@BE/utils/auth-utils';

/**
 * JWT first, then the live organization flag and membership row. Turning Reports
 * off or removing the role takes effect before the token refreshes.
 */
export async function assertActiveEpidemiologist(
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
  organizationId: string,
  organizationService: OrganizationService,
  organizationUserService: OrganizationUserService,
): Promise<void> {
  if (!validateEpidemiologistAccess(event, organizationId)) {
    throw new UnauthorizedAccessError();
  }

  const organization = await organizationService.get(organizationId);
  if (organization.ReportsEnabled !== true) {
    throw new UnauthorizedAccessError();
  }

  const claims = event.requestContext.authorizer.claims;
  const userId = claims.UserId || claims['cognito:username'];
  try {
    const membership = await organizationUserService.get(organizationId, userId);
    if (membership.Status !== 'Active' || membership.Epidemiologist !== true) {
      throw new UnauthorizedAccessError();
    }
  } catch (err) {
    if (err instanceof OrganizationUserNotFoundError || err instanceof UnauthorizedAccessError) {
      throw new UnauthorizedAccessError();
    }
    throw err;
  }
}
