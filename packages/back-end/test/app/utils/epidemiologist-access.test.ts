import { OrganizationUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user';
import { epidemiologistCanSeeLaboratory } from '../../../src/app/utils/epidemiologist-access';

describe('epidemiologistCanSeeLaboratory', () => {
  const membership = (overrides: Partial<OrganizationUser> = {}): OrganizationUser => ({
    OrganizationId: 'org-1',
    UserId: 'user-1',
    Status: 'Active',
    OrganizationAdmin: false,
    Epidemiologist: true,
    ...overrides,
  });

  it('lets an epidemiologist without a lab list see every lab', () => {
    expect(epidemiologistCanSeeLaboratory(membership(), 'lab-a')).toBe(true);
  });

  it('limits an epidemiologist with a lab list to those labs', () => {
    const listed = membership({ EpidemiologistLaboratoryIds: ['lab-a'] });

    expect(epidemiologistCanSeeLaboratory(listed, 'lab-a')).toBe(true);
    expect(epidemiologistCanSeeLaboratory(listed, 'lab-b')).toBe(false);
  });
});
