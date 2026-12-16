import { buildErrorResponse, buildResponse } from '@easy-genomics/shared-lib/lib/app/utils/common';
import {
  InvalidRequestError,
  NotFoundError,
  OrganizationUserNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { EditOrganizationEpidemiologistSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/organization-user';
import { OrganizationUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user';
import { User } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
import { APIGatewayProxyResult, APIGatewayProxyWithCognitoAuthorizerEvent, Handler } from 'aws-lambda';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import { PlatformUserService } from '@BE/services/easy-genomics/platform-user-service';
import { UserService } from '@BE/services/easy-genomics/user-service';
import { validateEpidemiologistManagerAccess } from '@BE/utils/auth-utils';

const organizationService = new OrganizationService();
const organizationUserService = new OrganizationUserService();
const platformUserService = new PlatformUserService();
const userService = new UserService();

export const handler: Handler = async (
  event: APIGatewayProxyWithCognitoAuthorizerEvent,
): Promise<APIGatewayProxyResult> => {
  console.log('EVENT: \n' + JSON.stringify(event, null, 2));
  try {
    const currentUserId: string = event.requestContext.authorizer.claims['cognito:username'];
    const body = event.isBase64Encoded ? JSON.parse(atob(event.body!)) : JSON.parse(event.body!);
    const parsed = EditOrganizationEpidemiologistSchema.safeParse(body);
    if (!parsed.success || (!parsed.data.UserId && !parsed.data.Email)) {
      throw new InvalidRequestError();
    }
    const request = parsed.data;

    if (!validateEpidemiologistManagerAccess(event, request.OrganizationId)) {
      throw new UnauthorizedAccessError();
    }

    await organizationService.get(request.OrganizationId);
    const existingUser = await resolveUser(request.UserId, request.Email);
    const membership = await loadMembership(request.OrganizationId, existingUser.UserId);
    const now = new Date().toISOString();

    if (!membership) {
      if (!request.Epidemiologist) {
        throw new NotFoundError('That user is not an epidemiologist in this organization.');
      }
      await platformUserService.addExistingUserToOrganization(
        { ...existingUser, ModifiedAt: now, ModifiedBy: currentUserId },
        {
          OrganizationId: request.OrganizationId,
          UserId: existingUser.UserId,
          Status: 'Active',
          OrganizationAdmin: false,
          Epidemiologist: true,
          CreatedAt: now,
          CreatedBy: currentUserId,
        },
      );
      return buildResponse(200, JSON.stringify({ Status: 'Success' }), event);
    }

    if (!request.Epidemiologist && isEpidemiologistOnly(existingUser, membership)) {
      await platformUserService.removeExistingUserFromOrganization(
        { ...existingUser, ModifiedAt: now, ModifiedBy: currentUserId },
        { ...membership, ModifiedAt: now, ModifiedBy: currentUserId },
      );
      return buildResponse(200, JSON.stringify({ Status: 'Success' }), event);
    }

    await platformUserService.editExistingUserAccessToOrganization(
      { ...existingUser, ModifiedAt: now, ModifiedBy: currentUserId },
      {
        ...membership,
        Epidemiologist: request.Epidemiologist,
        ModifiedAt: now,
        ModifiedBy: currentUserId,
      },
    );
    return buildResponse(200, JSON.stringify({ Status: 'Success' }), event);
  } catch (err: any) {
    console.error(err);
    return buildErrorResponse(err, event);
  }
};

async function resolveUser(userId?: string, email?: string): Promise<User> {
  if (userId) {
    return userService.get(userId);
  }
  const user = (await userService.queryByEmail(email!.trim())).shift();
  if (!user) {
    throw new NotFoundError('No Easy Genomics user has that email.');
  }
  return user;
}

async function loadMembership(organizationId: string, userId: string): Promise<OrganizationUser | undefined> {
  try {
    return await organizationUserService.get(organizationId, userId);
  } catch (err) {
    if (err instanceof OrganizationUserNotFoundError) {
      return undefined;
    }
    throw err;
  }
}

/** No organization-admin flag and no laboratory memberships to keep. */
function isEpidemiologistOnly(user: User, membership: OrganizationUser): boolean {
  if (membership.OrganizationAdmin) {
    return false;
  }
  const labs = user.OrganizationAccess?.[membership.OrganizationId]?.LaboratoryAccess;
  return !labs || Object.keys(labs).length === 0;
}
