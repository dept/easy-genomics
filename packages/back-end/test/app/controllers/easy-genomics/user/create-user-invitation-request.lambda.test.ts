import { APIGatewayProxyWithCognitoAuthorizerEvent } from 'aws-lambda';
import { handler } from '../../../../../src/app/controllers/easy-genomics/user/create-user-invitation-request.lambda';

jest.mock('../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../src/app/services/easy-genomics/user-service');
jest.mock('../../../../../src/app/services/easy-genomics/user-invite-service');
jest.mock('../../../../../src/app/utils/auth-utils');

import { OrganizationService } from '../../../../../src/app/services/easy-genomics/organization-service';
import { UserInviteService } from '../../../../../src/app/services/easy-genomics/user-invite-service';
import { UserService } from '../../../../../src/app/services/easy-genomics/user-service';
import { validateOrganizationAdminAccess, validateSystemAdminAccess } from '../../../../../src/app/utils/auth-utils';

const ORG_ID = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
const INVITEE_EMAIL = 'new.user@example.com';

const ADMIN_CHECKS: Record<string, jest.Mock> = {
  'system admin': validateSystemAdminAccess as jest.Mock,
  'org admin': validateOrganizationAdminAccess as jest.Mock,
};

function buildEvent(): APIGatewayProxyWithCognitoAuthorizerEvent {
  return {
    body: JSON.stringify({ OrganizationId: ORG_ID, Email: INVITEE_EMAIL }),
    isBase64Encoded: false,
    requestContext: { authorizer: { claims: { 'cognito:username': 'test-user-id' } } },
  } as any;
}

describe('create-user-invitation-request Lambda', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    Object.values(ADMIN_CHECKS).forEach((check) => check.mockReturnValue(false));

    // These two are arrow-function fields, so the handler's instances fall through to whatever the prototype holds.
    (OrganizationService as jest.MockedClass<typeof OrganizationService>).prototype.get = jest
      .fn()
      .mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Test Organization' });
    (UserService as jest.MockedClass<typeof UserService>).prototype.queryByEmail = jest.fn().mockResolvedValue([]);
    // UserInviteService methods are left as automocked: its instance forwards to the prototype mocks it was built with,
    // so replacing them here would hide the handler's calls.
  });

  it('returns 403 and invites no one when the caller is not an admin of the organization', async () => {
    const result = await handler(buildEvent(), {} as any, () => {});

    expect(result.statusCode).toBe(403);
    expect(JSON.parse(result.body).ErrorCode).toBe('EG-103');
    expect(OrganizationService.prototype.get).not.toHaveBeenCalled();
    expect(UserService.prototype.queryByEmail).not.toHaveBeenCalled();
    expect(UserInviteService.prototype.inviteNewUserToOrganization).not.toHaveBeenCalled();
    expect(UserInviteService.prototype.reinviteExistingUserToOrganization).not.toHaveBeenCalled();
    expect(UserInviteService.prototype.addExistingUserToOrganization).not.toHaveBeenCalled();
  });

  it('checks the caller against the organization in the request', async () => {
    await handler(buildEvent(), {} as any, () => {});

    expect(validateOrganizationAdminAccess).toHaveBeenCalledWith(expect.anything(), ORG_ID);
  });

  it.each(Object.keys(ADMIN_CHECKS))('invites a new user for a %s', async (role) => {
    ADMIN_CHECKS[role].mockReturnValue(true);

    const result = await handler(buildEvent(), {} as any, () => {});

    expect(result.statusCode).toBe(200);
    expect(UserInviteService.prototype.inviteNewUserToOrganization).toHaveBeenCalledWith(
      expect.objectContaining({ OrganizationId: ORG_ID }),
      INVITEE_EMAIL,
      'test-user-id',
      false,
    );
  });
});
