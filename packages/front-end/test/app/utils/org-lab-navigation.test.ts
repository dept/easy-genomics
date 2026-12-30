import type { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import type { Organization } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization';
import type { OrganizationAccess } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
import {
  buildLabPickerRows,
  buildOrgPickerRows,
  contextChipText,
  countActiveUsersByLab,
  countGrantedWorkflowsForLab,
  initialWorkflowAccessLabId,
  labRowsState,
  managedOrgSettingsPath,
  orgSettingsBackLink,
  orgsYouCanOpen,
  orgsYouManage,
  workflowAccessPath,
} from '../../../src/app/utils/org-lab-navigation';

function org(OrganizationId: string, Name: string): Organization {
  return { OrganizationId, Name } as Organization;
}

function lab(LaboratoryId: string, Name: string, Description?: string): Laboratory {
  return { LaboratoryId, Name, Description } as Laboratory;
}

describe('buildOrgPickerRows', () => {
  const wsl = org('o2', 'Wisconsin State Laboratory');
  const demo = org('o1', 'Demonstration Organization');

  it('sorts by name and describes lab count, admin role and current org', () => {
    const rows = buildOrgPickerRows([wsl, demo], {
      currentOrgId: 'o2',
      previewOrgId: 'o1',
      labCountByOrg: { o1: 1, o2: 3 },
      isOrgAdmin: (orgId) => orgId === 'o2',
    });

    expect(rows.map((row) => row.name)).toEqual(['Demonstration Organization', 'Wisconsin State Laboratory']);
    expect(rows[0]).toMatchObject({
      orgId: 'o1',
      detail: '1 lab',
      isPreviewed: true,
      isCurrent: false,
    });
    expect(rows[1]).toMatchObject({
      orgId: 'o2',
      detail: '3 labs · Org admin · Current',
      isPreviewed: false,
      isCurrent: true,
    });
  });

  it('leaves the lab count out while it is unknown', () => {
    const [row] = buildOrgPickerRows([wsl], {
      currentOrgId: 'o2',
      previewOrgId: 'o2',
      labCountByOrg: {},
      isOrgAdmin: () => false,
    });

    expect(row.detail).toBe('Current');
  });

  it('returns a single previewed row for a user in one organization', () => {
    const rows = buildOrgPickerRows([wsl], {
      currentOrgId: 'o2',
      previewOrgId: 'o2',
      labCountByOrg: { o2: 0 },
      isOrgAdmin: () => false,
    });

    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ detail: '0 labs · Current', isPreviewed: true });
  });
});

describe('buildLabPickerRows', () => {
  it('marks the lab you are in as Open and the others as Select lab, sorted by name', () => {
    const rows = buildLabPickerRows([lab('l2', 'EHD'), lab('l1', 'CDD', 'Development space')], {
      orgId: 'o1',
      currentOrgId: 'o1',
      currentLabId: 'l2',
      canOpenSettings: true,
    });

    expect(rows.map((row) => [row.name, row.actionLabel, row.isCurrent])).toEqual([
      ['CDD', 'Select lab', false],
      ['EHD', 'Open', true],
    ]);
    expect(rows[0].description).toBe('Development space');
    expect(rows[1].description).toBe('');
    expect(rows.every((row) => row.showSettings)).toBe(true);
  });

  it('never marks a lab as current in a previewed organization', () => {
    const rows = buildLabPickerRows([lab('l2', 'EHD')], {
      orgId: 'o2',
      currentOrgId: 'o1',
      currentLabId: 'l2',
      canOpenSettings: false,
    });

    expect(rows[0]).toMatchObject({ actionLabel: 'Select lab', isCurrent: false, showSettings: false });
  });
});

describe('countActiveUsersByLab', () => {
  it('counts active memberships and ignores inactive ones', () => {
    expect(
      countActiveUsersByLab([
        { LaboratoryId: 'l1', Status: 'Active' },
        { LaboratoryId: 'l1', Status: 'Inactive' },
        { LaboratoryId: 'l2', Status: 'Active' },
      ]),
    ).toEqual({ l1: 1, l2: 1 });
  });
});

describe('countGrantedWorkflowsForLab', () => {
  const catalog = [
    { platform: 'HealthOmics', workflowId: 'w1' },
    { platform: 'Seqera', workflowId: 'p1' },
  ];

  it('counts explicit allows when new workflows are off', () => {
    expect(
      countGrantedWorkflowsForLab({ LaboratoryId: 'l1' }, catalog, [
        { LaboratoryId: 'l1', WorkflowKey: 'HEALTH_OMICS#w1', Effect: 'ALLOW' },
        { LaboratoryId: 'l2', WorkflowKey: 'SEQERA#p1', Effect: 'ALLOW' },
      ]),
    ).toBe(1);
  });

  it('counts the catalog minus denies when new workflows are on', () => {
    expect(
      countGrantedWorkflowsForLab({ LaboratoryId: 'l1', EnableNewWorkflowsByDefault: true }, catalog, [
        { LaboratoryId: 'l1', WorkflowKey: 'SEQERA#p1', Effect: 'DENY' },
        { LaboratoryId: 'l1', WorkflowKey: 'not-a-key' },
      ]),
    ).toBe(1);
  });
});

describe('labRowsState', () => {
  it.each([
    [{ isLoading: true, hasFailed: false, labCount: 0 }, 'loading'],
    [{ isLoading: false, hasFailed: true, labCount: 0 }, 'failed'],
    [{ isLoading: false, hasFailed: true, labCount: 2 }, 'failed'],
    [{ isLoading: false, hasFailed: false, labCount: 0 }, 'empty'],
    [{ isLoading: false, hasFailed: false, labCount: 2 }, 'ready'],
  ] as const)('%o is %s', (input, expected) => {
    expect(labRowsState(input)).toBe(expected);
  });
});

describe('contextChipText', () => {
  it('shows the org above the lab', () => {
    expect(contextChipText({ orgName: 'WSL', labName: 'CDD', inOrgSettings: false })).toEqual({
      orgLine: 'WSL',
      mainLine: 'CDD',
    });
  });

  it('shows Organization settings inside org settings', () => {
    expect(contextChipText({ orgName: 'WSL', labName: 'CDD', inOrgSettings: true })).toEqual({
      orgLine: 'WSL',
      mainLine: 'Organization settings',
    });
  });

  it('shows Reports above the organization', () => {
    expect(contextChipText({ orgName: 'WSL', labName: 'CDD', inOrgSettings: false, inReports: true })).toEqual({
      orgLine: 'WSL',
      mainLine: 'Reports',
    });
  });

  it('shows just the org when no lab is known', () => {
    expect(contextChipText({ orgName: 'WSL', labName: null, inOrgSettings: false })).toEqual({
      orgLine: null,
      mainLine: 'WSL',
    });
  });
});

describe('orgsYouCanOpen', () => {
  const orgs = [org('active', 'Active'), org('inactive', 'Inactive'), org('invited', 'Invited'), org('admin', 'Admin')];

  it('keeps orgs where your membership is active or you are an org admin', () => {
    const kept = orgsYouCanOpen(orgs, {
      active: { Status: 'Active', OrganizationAdmin: false, LaboratoryAccess: {} },
      inactive: { Status: 'Inactive', OrganizationAdmin: false, LaboratoryAccess: {} },
      invited: { Status: 'Invited', OrganizationAdmin: false, LaboratoryAccess: {} },
      admin: { Status: 'Invited', OrganizationAdmin: true, LaboratoryAccess: {} },
    } as unknown as OrganizationAccess);

    expect(kept.map((o) => o.OrganizationId)).toEqual(['active', 'admin']);
  });

  it('keeps nothing when permissions are not loaded', () => {
    expect(orgsYouCanOpen(orgs, null)).toEqual([]);
  });
});

describe('orgsYouManage', () => {
  it('keeps only the orgs you administer', () => {
    const orgs = [org('a', 'A'), org('b', 'B')];
    const orgPermissions = {
      a: { OrganizationAdmin: true, Status: 'Active' },
      b: { OrganizationAdmin: false, Status: 'Active' },
    } as unknown as OrganizationAccess;

    expect(orgsYouManage(orgs, orgPermissions).map((managedOrg) => managedOrg.OrganizationId)).toEqual(['a']);
    expect(orgsYouManage(orgs, null)).toEqual([]);
  });
});

describe('workflowAccessPath', () => {
  it('opens Workflow access with the lab selected', () => {
    expect(workflowAccessPath('org-1', 'lab-1')).toBe('/orgs/org-1?tab=workflow-access&lab=lab-1');
  });
});

describe('managedOrgSettingsPath', () => {
  it('keeps the tab and never carries a lab', () => {
    expect(managedOrgSettingsPath('org-2', 'workflow-access')).toBe('/orgs/org-2?tab=workflow-access');
    expect(managedOrgSettingsPath('org-2', null)).toBe('/orgs/org-2');
  });
});

describe('orgSettingsBackLink', () => {
  it('names the working lab and goes back to it', () => {
    expect(orgSettingsBackLink('lab-1', 'Test Laboratory')).toEqual({
      label: 'Back to Test Laboratory',
      path: '/labs/lab-1',
    });
  });

  it('still returns to the lab when its name is unknown', () => {
    expect(orgSettingsBackLink('lab-1', undefined)).toEqual({ label: 'Back', path: '/labs/lab-1' });
  });

  it('goes to Organizations and labs when there is no working lab', () => {
    expect(orgSettingsBackLink(null, undefined)).toEqual({ label: 'Back', path: '/labs' });
  });
});

describe('initialWorkflowAccessLabId', () => {
  it('selects the requested lab when the org has it', () => {
    expect(initialWorkflowAccessLabId(['l1', 'l2'], 'l2')).toBe('l2');
  });

  it('falls back to the first lab for an unknown or missing request', () => {
    expect(initialWorkflowAccessLabId(['l1', 'l2'], 'gone')).toBe('l1');
    expect(initialWorkflowAccessLabId(['l1', 'l2'], null)).toBe('l1');
    expect(initialWorkflowAccessLabId([], 'l1')).toBeNull();
  });
});
