import { InvalidRequestError, UnauthorizedAccessError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { LaboratoryUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-user';
import { APIGatewayProxyWithCognitoAuthorizerEvent } from 'aws-lambda';
import { LaboratoryUserService } from '@BE/services/easy-genomics/laboratory-user-service';
import {
  getLaboratoryAccessLaboratoryIds,
  getOrganizationAccessOrganizationIds,
  validateOrganizationAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '@BE/utils/auth-utils';

/** Query parameters of the lab user list endpoints; exactly one of them must be set. */
export type LaboratoryUserListQuery = {
  organizationId?: string;
  laboratoryId?: string;
  userId?: string;
};

/**
 * The lab memberships the caller may see for one lab user list query. Each mode follows the endpoint its screen
 * already calls: read-laboratory, list-laboratories and list-organization-users-details respectively.
 */
export async function listLaboratoryUsersForCaller(
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
  query: LaboratoryUserListQuery,
  laboratoryUserService: LaboratoryUserService,
): Promise<LaboratoryUser[]> {
  const { organizationId, laboratoryId, userId } = query;
  if (organizationId && !laboratoryId && !userId) {
    return listOrganizationLaboratoryUsers(event, organizationId, laboratoryUserService);
  } else if (laboratoryId && !organizationId && !userId) {
    return listLaboratoryMembers(event, laboratoryId, laboratoryUserService);
  } else if (userId && !organizationId && !laboratoryId) {
    return listUserLaboratoryMemberships(event, userId, laboratoryUserService);
  } else {
    throw new InvalidRequestError();
  }
}

/**
 * Whoever can open the lab can see its members. The lab's organization comes from its membership rows, which all
 * carry it, so these endpoints need no access to the laboratory table; a lab with no members has nothing to show.
 */
async function listLaboratoryMembers(
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
  laboratoryId: string,
  laboratoryUserService: LaboratoryUserService,
): Promise<LaboratoryUser[]> {
  const laboratoryUsers: LaboratoryUser[] = await laboratoryUserService.queryByLaboratoryId(laboratoryId);
  if (laboratoryUsers.length === 0) {
    return laboratoryUsers;
  }

  const organizationId: string = laboratoryUsers[0].OrganizationId;
  const canReadLaboratory =
    validateSystemAdminAccess(event) ||
    validateOrganizationAdminAccess(event, organizationId) ||
    validateOrganizationAccess(event, organizationId, laboratoryId);
  if (!canReadLaboratory) {
    throw new UnauthorizedAccessError();
  }
  return laboratoryUsers;
}

/** Members who aren't admins only see the labs they belong to, the same labs list-laboratories returns them. */
async function listOrganizationLaboratoryUsers(
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
  organizationId: string,
  laboratoryUserService: LaboratoryUserService,
): Promise<LaboratoryUser[]> {
  const isAdmin = !!(validateSystemAdminAccess(event) || validateOrganizationAdminAccess(event, organizationId));
  if (!isAdmin && !validateOrganizationAccess(event, organizationId)) {
    throw new UnauthorizedAccessError();
  }

  const laboratoryUsers: LaboratoryUser[] = await laboratoryUserService.queryByOrganizationId(organizationId);
  if (isAdmin) {
    return laboratoryUsers;
  }
  const ownLaboratoryIds: string[] = getLaboratoryAccessLaboratoryIds(event, organizationId);
  return laboratoryUsers.filter((laboratoryUser) => ownLaboratoryIds.includes(laboratoryUser.LaboratoryId));
}

/**
 * Org admins only see memberships in organizations they administer. Unlike list-organization-users-details, an empty
 * result is not refused: org admins open the user access drawer for organization members who have no lab yet.
 */
async function listUserLaboratoryMemberships(
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
  userId: string,
  laboratoryUserService: LaboratoryUserService,
): Promise<LaboratoryUser[]> {
  // Membership rows are keyed by the internal UserId claim, which can differ from the Cognito username
  const claims = event.requestContext.authorizer.claims;
  const currentUserId: string = claims.UserId || claims['cognito:username'];
  if (validateSystemAdminAccess(event) || currentUserId === userId) {
    return laboratoryUserService.queryByUserId(userId);
  }

  const administeredOrganizationIds: string[] = getOrganizationAccessOrganizationIds(event).filter((organizationId) =>
    validateOrganizationAdminAccess(event, organizationId),
  );
  if (administeredOrganizationIds.length === 0) {
    throw new UnauthorizedAccessError();
  }

  const laboratoryUsers: LaboratoryUser[] = await laboratoryUserService.queryByUserId(userId);
  return laboratoryUsers.filter((laboratoryUser) =>
    administeredOrganizationIds.includes(laboratoryUser.OrganizationId),
  );
}
