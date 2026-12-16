import { OrganizationUserNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../../src/app/controllers/easy-genomics/organization/user/edit-organization-epidemiologist.lambda';
import { OrganizationService } from '../../../../../../src/app/services/easy-genomics/organization-service';
import { OrganizationUserService } from '../../../../../../src/app/services/easy-genomics/organization-user-service';
import { PlatformUserService } from '../../../../../../src/app/services/easy-genomics/platform-user-service';
import { UserService } from '../../../../../../src/app/services/easy-genomics/user-service';
import { validateEpidemiologistManagerAccess } from '../../../../../../src/app/utils/auth-utils';

jest.mock('../../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../../src/app/services/easy-genomics/organization-user-service');
jest.mock('../../../../../../src/app/services/easy-genomics/platform-user-service');
jest.mock('../../../../../../src/app/services/easy-genomics/user-service');
jest.mock('../../../../../../src/app/utils/auth-utils');

// The handler constructs these once at import. Jest freezes automock methods onto that
// instance, so tests have to replace the instance methods, not the prototype.
const organizationService = (OrganizationService as jest.MockedClass<typeof OrganizationService>).mock
  .instances[0] as jest.Mocked<OrganizationService>;
const organizationUserService = (OrganizationUserService as jest.MockedClass<typeof OrganizationUserService>).mock
  .instances[0] as jest.Mocked<OrganizationUserService>;
const platformUserService = (PlatformUserService as jest.MockedClass<typeof PlatformUserService>).mock
  .instances[0] as jest.Mocked<PlatformUserService>;
const userService = (UserService as jest.MockedClass<typeof UserService>).mock.instances[0] as jest.Mocked<UserService>;

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const USER_ID = '00000000-0000-0000-0000-000000000002';

describe('edit-organization-epidemiologist.lambda', () => {
  beforeEach(() => {
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org' }) as never;
    organizationUserService.get = jest.fn() as never;
    userService.get = jest.fn() as never;
    userService.queryByEmail = jest.fn() as never;
    platformUserService.addExistingUserToOrganization = jest.fn().mockResolvedValue(true) as never;
    platformUserService.editExistingUserAccessToOrganization = jest.fn().mockResolvedValue(true) as never;
    platformUserService.removeExistingUserFromOrganization = jest.fn().mockResolvedValue(true) as never;
    (validateEpidemiologistManagerAccess as jest.Mock).mockReset();
  });

  const event = (body: unknown) =>
    ({
      body: JSON.stringify(body),
      isBase64Encoded: false,
      requestContext: { authorizer: { claims: { 'cognito:username': 'manager-1' } } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = {} as Context;

  it('rejects someone who is not an organization admin or lab manager', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(403);
    expect(platformUserService.addExistingUserToOrganization).not.toHaveBeenCalled();
  });

  it('rejects a body that tries to set organization admin', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: true, OrganizationAdmin: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(400);
    expect(platformUserService.addExistingUserToOrganization).not.toHaveBeenCalled();
    expect(platformUserService.editExistingUserAccessToOrganization).not.toHaveBeenCalled();
  });

  it('adds an existing user as an epidemiologist without organization admin', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    userService.queryByEmail.mockResolvedValue([{ UserId: USER_ID, Email: 'epi@example.com', Status: 'Active' }] as never);
    organizationUserService.get.mockRejectedValue(new OrganizationUserNotFoundError(ORG_ID, USER_ID));

    const result = await handler(
      event({ OrganizationId: ORG_ID, Email: 'epi@example.com', Epidemiologist: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(200);
    expect(platformUserService.addExistingUserToOrganization).toHaveBeenCalledWith(
      expect.objectContaining({ UserId: USER_ID }),
      expect.objectContaining({
        OrganizationId: ORG_ID,
        UserId: USER_ID,
        OrganizationAdmin: false,
        Epidemiologist: true,
        Status: 'Active',
      }),
    );
  });

  it('sets the flag on a lab manager without changing organization admin', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    userService.get.mockResolvedValue({
      UserId: USER_ID,
      Email: 'manager@example.com',
      Status: 'Active',
      OrganizationAccess: {
        [ORG_ID]: {
          Status: 'Active',
          OrganizationAdmin: false,
          LaboratoryAccess: { lab: { Status: 'Active', LabManager: true } },
        },
      },
    } as never);
    organizationUserService.get.mockResolvedValue({
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
    } as never);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(200);
    expect(platformUserService.editExistingUserAccessToOrganization).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ OrganizationAdmin: false, Epidemiologist: true, Status: 'Active' }),
    );
    expect(platformUserService.addExistingUserToOrganization).not.toHaveBeenCalled();
  });

  it('removes an epidemiologist who has no other role', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    userService.get.mockResolvedValue({
      UserId: USER_ID,
      Email: 'epi@example.com',
      Status: 'Active',
      OrganizationAccess: { [ORG_ID]: { Status: 'Active', Epidemiologist: true } },
    } as never);
    organizationUserService.get.mockResolvedValue({
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
      Epidemiologist: true,
    } as never);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: false }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(200);
    expect(platformUserService.removeExistingUserFromOrganization).toHaveBeenCalled();
    expect(platformUserService.editExistingUserAccessToOrganization).not.toHaveBeenCalled();
  });
});
