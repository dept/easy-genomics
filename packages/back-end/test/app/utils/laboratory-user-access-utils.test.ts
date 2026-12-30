import { InvalidRequestError, UnauthorizedAccessError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { OrganizationAccess } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
import { APIGatewayProxyWithCognitoAuthorizerEvent } from 'aws-lambda';
import { LaboratoryUserService } from '../../../src/app/services/easy-genomics/laboratory-user-service';
import { listLaboratoryUsersForCaller } from '../../../src/app/utils/laboratory-user-access-utils';

describe('laboratory-user-access-utils', () => {
  const ORG_ID = 'org-1';
  const OTHER_ORG_ID = 'org-2';
  const LAB_ID = 'lab-1';
  const OTHER_LAB_ID = 'lab-2';

  const memberOfLab = { OrganizationId: ORG_ID, LaboratoryId: LAB_ID, UserId: 'user-1' };
  const memberOfOtherLab = { OrganizationId: ORG_ID, LaboratoryId: OTHER_LAB_ID, UserId: 'user-2' };
  const memberInOtherOrg = { OrganizationId: OTHER_ORG_ID, LaboratoryId: 'lab-3', UserId: 'user-1' };

  type Caller = { userId?: string; cognitoUsername?: string; groups?: string; organizationAccess?: OrganizationAccess };

  const systemAdmin: Caller = { groups: 'SystemAdmin' };
  const orgAdmin: Caller = {
    organizationAccess: { [ORG_ID]: { Status: 'Active', OrganizationAdmin: true, LaboratoryAccess: {} } },
  };
  const labTechnician: Caller = {
    organizationAccess: {
      [ORG_ID]: {
        Status: 'Active',
        OrganizationAdmin: false,
        LaboratoryAccess: { [LAB_ID]: { Status: 'Active', LabTechnician: true } },
      },
    },
  };
  const otherLabTechnician: Caller = {
    organizationAccess: {
      [ORG_ID]: {
        Status: 'Active',
        OrganizationAdmin: false,
        LaboratoryAccess: { [OTHER_LAB_ID]: { Status: 'Active', LabTechnician: true } },
      },
    },
  };
  const otherOrgAdmin: Caller = {
    organizationAccess: { [OTHER_ORG_ID]: { Status: 'Active', OrganizationAdmin: true, LaboratoryAccess: {} } },
  };

  function eventFor(caller: Caller): APIGatewayProxyWithCognitoAuthorizerEvent {
    return {
      requestContext: {
        authorizer: {
          claims: {
            'cognito:username': caller.cognitoUsername ?? 'cognito-caller',
            ...(caller.userId ? { UserId: caller.userId } : {}),
            ...(caller.groups ? { 'cognito:groups': caller.groups } : {}),
            'OrganizationAccess': JSON.stringify(caller.organizationAccess ?? {}),
          },
        },
      },
    } as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;
  }

  const queryUsersByOrganization = jest.fn();
  const queryUsersByLaboratory = jest.fn();
  const queryUsersByUser = jest.fn();
  const laboratoryUserService = {
    queryByOrganizationId: queryUsersByOrganization,
    queryByLaboratoryId: queryUsersByLaboratory,
    queryByUserId: queryUsersByUser,
  } as unknown as LaboratoryUserService;

  const list = (caller: Caller, query: Parameters<typeof listLaboratoryUsersForCaller>[1]) =>
    listLaboratoryUsersForCaller(eventFor(caller), query, laboratoryUserService);

  beforeEach(() => {
    jest.clearAllMocks();
    queryUsersByLaboratory.mockResolvedValue([memberOfLab]);
    queryUsersByOrganization.mockResolvedValue([memberOfLab, memberOfOtherLab]);
    queryUsersByUser.mockResolvedValue([memberOfLab, memberInOtherOrg]);
  });

  describe('by laboratoryId', () => {
    it.each([
      ['an active member of the lab', labTechnician],
      ['an org admin of its organization', orgAdmin],
      ['a system admin', systemAdmin],
    ])('returns the lab members to %s', async (_label, caller) => {
      await expect(list(caller, { laboratoryId: LAB_ID })).resolves.toEqual([memberOfLab]);
      expect(queryUsersByLaboratory).toHaveBeenCalledWith(LAB_ID);
    });

    it('denies a member of the same organization who is outside the lab', async () => {
      await expect(list(otherLabTechnician, { laboratoryId: LAB_ID })).rejects.toThrow(UnauthorizedAccessError);
    });

    it('returns an empty list for a lab with no members, whoever asks', async () => {
      queryUsersByLaboratory.mockResolvedValue([]);

      await expect(list(otherOrgAdmin, { laboratoryId: LAB_ID })).resolves.toEqual([]);
    });
  });

  describe('by organizationId', () => {
    it('returns a member who is not an admin only the rows for their own labs', async () => {
      await expect(list(labTechnician, { organizationId: ORG_ID })).resolves.toEqual([memberOfLab]);
    });

    it.each([
      ['an org admin', orgAdmin],
      ['a system admin', systemAdmin],
    ])('returns every row to %s', async (_label, caller) => {
      await expect(list(caller, { organizationId: ORG_ID })).resolves.toEqual([memberOfLab, memberOfOtherLab]);
    });

    it('denies a caller outside the organization', async () => {
      await expect(list(otherOrgAdmin, { organizationId: ORG_ID })).rejects.toThrow(UnauthorizedAccessError);
      expect(queryUsersByOrganization).not.toHaveBeenCalled();
    });
  });

  describe('by userId', () => {
    it.each([
      ['the user themselves', { ...labTechnician, userId: 'user-1' }],
      ['the user themselves, on a token without a UserId claim', { ...labTechnician, cognitoUsername: 'user-1' }],
      ['a system admin', systemAdmin],
    ])('returns every membership to %s', async (_label, caller) => {
      await expect(list(caller, { userId: 'user-1' })).resolves.toEqual([memberOfLab, memberInOtherOrg]);
    });

    it('returns an org admin only the memberships in organizations they administer', async () => {
      await expect(list(orgAdmin, { userId: 'user-1' })).resolves.toEqual([memberOfLab]);
    });

    it('returns an empty list to an org admin when none of the memberships are in their organizations', async () => {
      queryUsersByUser.mockResolvedValue([memberInOtherOrg]);

      await expect(list(orgAdmin, { userId: 'user-1' })).resolves.toEqual([]);
    });

    it('denies a caller who administers no organization', async () => {
      await expect(list(labTechnician, { userId: 'user-2' })).rejects.toThrow(UnauthorizedAccessError);
      expect(queryUsersByUser).not.toHaveBeenCalled();
    });
  });

  it.each([
    ['no parameter', {}],
    ['organizationId with laboratoryId', { organizationId: ORG_ID, laboratoryId: LAB_ID }],
    ['organizationId with userId', { organizationId: ORG_ID, userId: 'user-1' }],
  ])('rejects %s as an invalid request', async (_label, query) => {
    await expect(list(systemAdmin, query)).rejects.toThrow(InvalidRequestError);
  });
});
