import { unmarshall } from '@aws-sdk/util-dynamodb';
import { InvalidRequestError, UnauthorizedAccessError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { OrganizationUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user';
import { OrganizationAccessDetails, User } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';

import { PlatformUserService } from '../../../../src/app/services/easy-genomics/platform-user-service';

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const USER_ID = '00000000-0000-0000-0000-000000000002';

describe('PlatformUserService epidemiologist membership', () => {
  const transactWriteItems = jest.fn();
  let service: PlatformUserService;

  beforeEach(() => {
    transactWriteItems.mockReset();
    transactWriteItems.mockResolvedValue({ $metadata: { httpStatusCode: 200 } });
    service = new PlatformUserService();
    (service as unknown as { transactWriteItems: jest.Mock }).transactWriteItems = transactWriteItems;
  });

  function person(access?: User['OrganizationAccess']): User {
    return {
      UserId: USER_ID,
      Email: 'epi@example.com',
      Status: 'Active',
      OrganizationAccess: access,
    };
  }

  function membership(overrides: Partial<OrganizationUser> = {}): OrganizationUser {
    return {
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
      ...overrides,
    };
  }

  function writtenUser(): User {
    return unmarshall(transactWriteItems.mock.calls[0][0].TransactItems[0].Put.Item) as User;
  }

  function claim(): OrganizationAccessDetails {
    return writtenUser().OrganizationAccess![ORG_ID];
  }

  function writtenMembership(): OrganizationUser {
    return unmarshall(transactWriteItems.mock.calls[0][0].TransactItems[1].Put.Item) as OrganizationUser;
  }

  const LAB_A = 'lab-a';
  const LAB_B = 'lab-b';
  const memberOfLabB = {
    [ORG_ID]: {
      Status: 'Active' as const,
      LaboratoryAccess: { [LAB_B]: { Status: 'Active' as const, LabTechnician: true } },
    },
  };

  describe('per lab', () => {
    const scope = (laboratoryId: string) => ({ laboratoryId, organizationLaboratoryIds: [LAB_A, LAB_B] });

    it('grants one lab to a member who is not an epidemiologist yet', async () => {
      await service.setOrganizationEpidemiologist(
        'admin-1',
        ORG_ID,
        person(memberOfLabB),
        membership(),
        true,
        true,
        scope(LAB_A),
      );

      expect(writtenMembership()).toMatchObject({ Epidemiologist: true, EpidemiologistLaboratoryIds: [LAB_A] });
    });

    it('adds a lab to an epidemiologist who already has one', async () => {
      await service.setOrganizationEpidemiologist(
        'admin-1',
        ORG_ID,
        person(memberOfLabB),
        membership({ Epidemiologist: true, EpidemiologistLaboratoryIds: [LAB_A] }),
        true,
        true,
        scope(LAB_B),
      );

      expect(writtenMembership().EpidemiologistLaboratoryIds).toEqual([LAB_A, LAB_B]);
    });

    it('narrows an all-labs epidemiologist to the other labs when one is turned off', async () => {
      await service.setOrganizationEpidemiologist(
        'admin-1',
        ORG_ID,
        person(memberOfLabB),
        membership({ Epidemiologist: true }),
        false,
        true,
        scope(LAB_A),
      );

      expect(writtenMembership()).toMatchObject({ Epidemiologist: true, EpidemiologistLaboratoryIds: [LAB_B] });
    });

    it('clears the flag and the list when the last lab is turned off, keeping a lab member', async () => {
      await service.setOrganizationEpidemiologist(
        'admin-1',
        ORG_ID,
        person(memberOfLabB),
        membership({ Epidemiologist: true, EpidemiologistLaboratoryIds: [LAB_A] }),
        false,
        true,
        scope(LAB_A),
      );

      expect(wroteDelete()).toBe(false);
      expect(writtenMembership().Epidemiologist).toBe(false);
      expect(writtenMembership()).not.toHaveProperty('EpidemiologistLaboratoryIds');
    });

    it('drops the lab list when the role is granted for every lab', async () => {
      await service.setOrganizationEpidemiologist(
        'admin-1',
        ORG_ID,
        person(memberOfLabB),
        membership({ Epidemiologist: true, EpidemiologistLaboratoryIds: [LAB_A] }),
        true,
        true,
      );

      expect(writtenMembership()).not.toHaveProperty('EpidemiologistLaboratoryIds');
      expect(writtenMembership().Epidemiologist).toBe(true);
    });
  });

  function wroteDelete(): boolean {
    return transactWriteItems.mock.calls[0][0].TransactItems.some(
      (item: Record<string, unknown>) => item.Delete !== undefined,
    );
  }

  it('writes Epidemiologist onto the token when an organization admin adds someone who is not a member', async () => {
    await service.setOrganizationEpidemiologist('admin-1', ORG_ID, person(), undefined, true, true);

    expect(wroteDelete()).toBe(false);
    expect(claim()).toEqual({
      Status: 'Active',
      OrganizationAdmin: false,
      Epidemiologist: true,
      LaboratoryAccess: {},
    });
  });

  it('rejects a lab manager adding someone who is not a member', async () => {
    await expect(
      service.setOrganizationEpidemiologist('manager-1', ORG_ID, person(), undefined, true, false),
    ).rejects.toBeInstanceOf(UnauthorizedAccessError);

    expect(transactWriteItems).not.toHaveBeenCalled();
  });

  it('leaves Epidemiologist off the token when the membership record has no such field', async () => {
    await service.addExistingUserToOrganization(person(), {
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
    });

    expect(claim()).not.toHaveProperty('Epidemiologist');
  });

  it('keeps an organization admin and only clears the flag', async () => {
    await service.setOrganizationEpidemiologist(
      'manager-1',
      ORG_ID,
      person({ [ORG_ID]: { Status: 'Active', OrganizationAdmin: true, Epidemiologist: true } }),
      membership({ OrganizationAdmin: true, Epidemiologist: true }),
      false,
      false,
    );

    expect(wroteDelete()).toBe(false);
    expect(claim()).toMatchObject({ OrganizationAdmin: true, Epidemiologist: false, Status: 'Active' });
  });

  it('keeps a member who has labs and only clears the flag', async () => {
    const labs = { 'lab-1': { Status: 'Active' as const, LabManager: true } };
    await service.setOrganizationEpidemiologist(
      'manager-1',
      ORG_ID,
      person({
        [ORG_ID]: { Status: 'Active', OrganizationAdmin: false, Epidemiologist: true, LaboratoryAccess: labs },
      }),
      membership({ Epidemiologist: true }),
      false,
      false,
    );

    expect(wroteDelete()).toBe(false);
    expect(claim().LaboratoryAccess).toEqual(labs);
    expect(claim().Epidemiologist).toBe(false);
  });

  it('does not remove a pending invitee who was never an epidemiologist', async () => {
    await service.setOrganizationEpidemiologist(
      'manager-1',
      ORG_ID,
      person({ [ORG_ID]: { Status: 'Invited', OrganizationAdmin: false } }),
      membership({ Status: 'Invited' }),
      false,
      false,
    );

    expect(wroteDelete()).toBe(false);
    expect(claim().Status).toBe('Invited');
    expect(writtenUser().OrganizationAccess![ORG_ID].Epidemiologist).toBe(false);
  });

  it('lets an organization admin remove an epidemiologist who has no other role', async () => {
    await service.setOrganizationEpidemiologist(
      'admin-1',
      ORG_ID,
      person({ [ORG_ID]: { Status: 'Active', Epidemiologist: true } }),
      membership({ Epidemiologist: true }),
      false,
      true,
    );

    expect(wroteDelete()).toBe(true);
    expect(writtenUser().OrganizationAccess).not.toHaveProperty(ORG_ID);
  });

  it('keeps a deactivated epidemiologist when an organization admin clears the flag', async () => {
    await service.setOrganizationEpidemiologist(
      'admin-1',
      ORG_ID,
      person({ [ORG_ID]: { Status: 'Inactive', Epidemiologist: true } }),
      membership({ Status: 'Inactive', Epidemiologist: true }),
      false,
      true,
    );

    expect(wroteDelete()).toBe(false);
    expect(claim()).toMatchObject({ Status: 'Inactive', Epidemiologist: false });
  });

  it('never deletes when a lab manager grants the role and then clears it', async () => {
    await service.setOrganizationEpidemiologist('manager-1', ORG_ID, person(), membership(), true, false);
    await service.setOrganizationEpidemiologist(
      'manager-1',
      ORG_ID,
      person({ [ORG_ID]: { Status: 'Active', OrganizationAdmin: false, Epidemiologist: true } }),
      membership({ Epidemiologist: true }),
      false,
      false,
    );

    for (const call of transactWriteItems.mock.calls) {
      expect(call[0].TransactItems.some((item: Record<string, unknown>) => item.Delete !== undefined)).toBe(false);
    }
    const lastWrite = unmarshall(transactWriteItems.mock.calls.at(-1)[0].TransactItems[0].Put.Item) as User;
    expect(lastWrite.OrganizationAccess![ORG_ID].Epidemiologist).toBe(false);
  });

  it('rejects a grant on a membership that is not active', async () => {
    await expect(
      service.setOrganizationEpidemiologist(
        'manager-1',
        ORG_ID,
        person(),
        membership({ Status: 'Invited' }),
        true,
        true,
      ),
    ).rejects.toBeInstanceOf(InvalidRequestError);
    await expect(
      service.setOrganizationEpidemiologist(
        'manager-1',
        ORG_ID,
        person(),
        membership({ Status: 'Inactive' }),
        true,
        false,
      ),
    ).rejects.toBeInstanceOf(InvalidRequestError);

    expect(transactWriteItems).not.toHaveBeenCalled();
  });
});
