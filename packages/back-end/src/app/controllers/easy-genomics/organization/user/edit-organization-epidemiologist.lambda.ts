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
import { LaboratoryService } from '@BE/services/easy-genomics/laboratory-service';
import { OrganizationService } from '@BE/services/easy-genomics/organization-service';
import { OrganizationUserService } from '@BE/services/easy-genomics/organization-user-service';
import {
  EpidemiologistLaboratoryScope,
  PlatformUserService,
} from '@BE/services/easy-genomics/platform-user-service';
import { UserService } from '@BE/services/easy-genomics/user-service';
import {
  validateEpidemiologistManagerAccess,
  validateLaboratoryManagerAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '@BE/utils/auth-utils';

const laboratoryService = new LaboratoryService();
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
    const canManageMembership =
      !!validateSystemAdminAccess(event) || !!validateOrganizationAdminAccess(event, request.OrganizationId);
    // A lab manager can only change epidemiologist access to their own lab.
    if (
      request.LaboratoryId &&
      !canManageMembership &&
      !validateLaboratoryManagerAccess(event, request.OrganizationId, request.LaboratoryId)
    ) {
      throw new UnauthorizedAccessError();
    }

    await organizationService.get(request.OrganizationId);
    const existingUser = await resolveUser(request.UserId, request.Email);
    const membership = await loadMembership(request.OrganizationId, existingUser.UserId);
    await platformUserService.setOrganizationEpidemiologist(
      currentUserId,
      request.OrganizationId,
      existingUser,
      membership,
      request.Epidemiologist,
      canManageMembership,
      request.LaboratoryId ? await laboratoryScope(request.OrganizationId, request.LaboratoryId) : undefined,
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
  const user = (await userService.queryByEmail(email!.trim().toLowerCase())).shift();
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

async function laboratoryScope(organizationId: string, laboratoryId: string): Promise<EpidemiologistLaboratoryScope> {
  await laboratoryService.get(organizationId, laboratoryId); // Throws if the lab is not in this organization
  const laboratories = await laboratoryService.queryByOrganizationId(organizationId);
  return { laboratoryId, organizationLaboratoryIds: laboratories.map((laboratory) => laboratory.LaboratoryId) };
}
