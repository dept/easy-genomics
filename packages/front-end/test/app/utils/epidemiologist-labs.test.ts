import { isEpidemiologistForLab, revokeLeavesOrganization } from '../../../src/app/utils/epidemiologist-labs';

describe('isEpidemiologistForLab', () => {
  it('is false for someone who is not an epidemiologist', () => {
    expect(isEpidemiologistForLab({ Epidemiologist: false }, 'lab-a')).toBe(false);
  });

  it('covers every lab when there is no lab list', () => {
    expect(isEpidemiologistForLab({ Epidemiologist: true }, 'lab-a')).toBe(true);
  });

  it('covers only the listed labs', () => {
    const user = { Epidemiologist: true, EpidemiologistLaboratoryIds: ['lab-a'] };
    expect(isEpidemiologistForLab(user, 'lab-a')).toBe(true);
    expect(isEpidemiologistForLab(user, 'lab-b')).toBe(false);
  });
});

describe('revokeLeavesOrganization', () => {
  const epidemiologist = { OrganizationAdmin: false, Epidemiologist: true, EpidemiologistLaboratoryIds: ['lab-a'] };

  it('is true when the last lab goes and the person has no other role', () => {
    expect(revokeLeavesOrganization(epidemiologist, 'lab-a', ['lab-a', 'lab-b'], false)).toBe(true);
  });

  it('is false while another epidemiologist lab remains', () => {
    expect(
      revokeLeavesOrganization(
        { ...epidemiologist, EpidemiologistLaboratoryIds: ['lab-a', 'lab-b'] },
        'lab-a',
        ['lab-a', 'lab-b'],
        false,
      ),
    ).toBe(false);
  });

  it('is false for an organization admin or a lab member', () => {
    expect(revokeLeavesOrganization({ ...epidemiologist, OrganizationAdmin: true }, 'lab-a', ['lab-a'], false)).toBe(
      false,
    );
    expect(revokeLeavesOrganization(epidemiologist, 'lab-a', ['lab-a'], true)).toBe(false);
  });

  it('treats an all-labs epidemiologist as listed in every lab', () => {
    const allLabs = { OrganizationAdmin: false, Epidemiologist: true };
    expect(revokeLeavesOrganization(allLabs, 'lab-a', ['lab-a', 'lab-b'], false)).toBe(false);
    expect(revokeLeavesOrganization(allLabs, 'lab-a', ['lab-a'], false)).toBe(true);
  });
});
