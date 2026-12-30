import { OrganizationUserNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../../src/app/controllers/easy-genomics/organization/user/edit-organization-epidemiologist.lambda';
import { LaboratoryService } from '../../../../../../src/app/services/easy-genomics/laboratory-service';
import { OrganizationService } from '../../../../../../src/app/services/easy-genomics/organization-service';
import { OrganizationUserService } from '../../../../../../src/app/services/easy-genomics/organization-user-service';
import { PlatformUserService } from '../../../../../../src/app/services/easy-genomics/platform-user-service';
import { UserService } from '../../../../../../src/app/services/easy-genomics/user-service';
import {
  validateEpidemiologistManagerAccess,
  validateLaboratoryManagerAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '../../../../../../src/app/utils/auth-utils';

jest.mock('../../../../../../src/app/services/easy-genomics/laboratory-service');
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

const laboratoryService = (LaboratoryService as jest.MockedClass<typeof LaboratoryService>).mock
  .instances[0] as jest.Mocked<LaboratoryService>;

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const LAB_ID = '00000000-0000-0000-0000-000000000003';
const USER_ID = '00000000-0000-0000-0000-000000000002';

describe('edit-organization-epidemiologist.lambda', () => {
  beforeEach(() => {
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org' }) as never;
    organizationUserService.get = jest.fn() as never;
    userService.get = jest.fn() as never;
    userService.queryByEmail = jest.fn() as never;
    platformUserService.setOrganizationEpidemiologist = jest.fn().mockResolvedValue(undefined) as never;
    (validateEpidemiologistManagerAccess as jest.Mock).mockReset();
    (validateOrganizationAdminAccess as jest.Mock).mockReset();
    (validateSystemAdminAccess as jest.Mock).mockReset();
    (validateLaboratoryManagerAccess as jest.Mock).mockReset();
    laboratoryService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, LaboratoryId: LAB_ID }) as never;
    laboratoryService.queryByOrganizationId = jest
      .fn()
      .mockResolvedValue([{ LaboratoryId: LAB_ID }, { LaboratoryId: 'other-lab' }]) as never;
  });

  it('passes the lab and every lab in the organization when one lab is changed', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(true);
    userService.get.mockResolvedValue({ UserId: USER_ID, Email: 'epi@example.com', Status: 'Active' } as never);
    organizationUserService.get.mockResolvedValue({
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
    } as never);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: true, LaboratoryId: LAB_ID }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(200);
    expect(laboratoryService.get).toHaveBeenCalledWith(ORG_ID, LAB_ID);
    expect(platformUserService.setOrganizationEpidemiologist).toHaveBeenCalledWith(
      'manager-1',
      ORG_ID,
      expect.objectContaining({ UserId: USER_ID }),
      expect.objectContaining({ UserId: USER_ID }),
      true,
      true,
      { laboratoryId: LAB_ID, organizationLaboratoryIds: [LAB_ID, 'other-lab'] },
    );
  });

  it("rejects a lab manager changing another lab's epidemiologist access", async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(false);
    (validateSystemAdminAccess as jest.Mock).mockReturnValue(false);
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: true, LaboratoryId: LAB_ID }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(403);
    expect(platformUserService.setOrganizationEpidemiologist).not.toHaveBeenCalled();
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
    expect(platformUserService.setOrganizationEpidemiologist).not.toHaveBeenCalled();
  });

  it('rejects a body that tries to set organization admin', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);

    const result = await handler(
      event({ OrganizationId: ORG_ID, UserId: USER_ID, Epidemiologist: true, OrganizationAdmin: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(400);
    expect(platformUserService.setOrganizationEpidemiologist).not.toHaveBeenCalled();
  });

  it('looks up an email in lowercase and asks the service to grant the role', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    userService.queryByEmail.mockResolvedValue([
      { UserId: USER_ID, Email: 'jane.doe@lab.org', Status: 'Active' },
    ] as never);
    organizationUserService.get.mockRejectedValue(new OrganizationUserNotFoundError(ORG_ID, USER_ID));

    const result = await handler(
      event({ OrganizationId: ORG_ID, Email: 'Jane.Doe@lab.org', Epidemiologist: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(200);
    expect(userService.queryByEmail).toHaveBeenCalledWith('jane.doe@lab.org');
    expect(platformUserService.setOrganizationEpidemiologist).toHaveBeenCalledWith(
      'manager-1',
      ORG_ID,
      expect.objectContaining({ UserId: USER_ID }),
      undefined,
      true,
      false,
      undefined,
    );
  });

  it('lets an organization admin remove a leftover membership', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(true);
    (validateSystemAdminAccess as jest.Mock).mockReturnValue(false);
    userService.get.mockResolvedValue({ UserId: USER_ID, Email: 'epi@example.com', Status: 'Active' } as never);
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
    expect(platformUserService.setOrganizationEpidemiologist).toHaveBeenCalledWith(
      'manager-1',
      ORG_ID,
      expect.objectContaining({ UserId: USER_ID }),
      expect.objectContaining({ Epidemiologist: true }),
      false,
      true,
      undefined,
    );
  });

  it('tells the service a lab manager cannot manage the membership', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(false);
    (validateSystemAdminAccess as jest.Mock).mockReturnValue(false);
    userService.get.mockResolvedValue({ UserId: USER_ID, Email: 'epi@example.com', Status: 'Active' } as never);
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
    expect(platformUserService.setOrganizationEpidemiologist).toHaveBeenCalledWith(
      'manager-1',
      ORG_ID,
      expect.objectContaining({ UserId: USER_ID }),
      expect.objectContaining({ Epidemiologist: true }),
      false,
      false,
      undefined,
    );
  });

  it('returns not found for an unknown email', async () => {
    (validateEpidemiologistManagerAccess as jest.Mock).mockReturnValue(true);
    userService.queryByEmail.mockResolvedValue([] as never);

    const result = await handler(
      event({ OrganizationId: ORG_ID, Email: 'missing@lab.org', Epidemiologist: true }),
      context,
      () => undefined,
    );

    expect(result?.statusCode).toBe(404);
    expect(platformUserService.setOrganizationEpidemiologist).not.toHaveBeenCalled();
  });
});
