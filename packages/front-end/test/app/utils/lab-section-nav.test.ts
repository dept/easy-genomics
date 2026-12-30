import { isLabWorkspacePath, isOrgWorkspacePath, labSectionNavItems } from '../../../src/app/utils/lab-section-nav';

const member = {
  isSuperuser: false,
  seqeraAvailable: true,
  omicsAvailable: true,
  showStorage: false,
  showSettings: false,
  showSharing: false,
};

describe('labSectionNavItems', () => {
  it('lists platform sections for a lab member', () => {
    expect(labSectionNavItems(member).map((item) => item.key)).toEqual([
      'dashboard',
      'runs',
      'seqeraPipelines',
      'omicsWorkflows',
      'dataCollections',
      'users',
    ]);
  });

  it('hides run sections from a superuser and adds storage', () => {
    expect(
      labSectionNavItems({
        ...member,
        isSuperuser: true,
        showStorage: true,
      }).map((item) => item.key),
    ).toEqual(['dataCollections', 'users', 'storage']);
  });

  it('adds sharing for a lab manager when Reports is on', () => {
    const keys = labSectionNavItems({ ...member, showSharing: true }).map((item) => item.key);
    expect(keys).toContain('sharing');
    expect(keys).not.toContain('details');
  });

  it('adds settings for someone who can edit the lab', () => {
    const keys = labSectionNavItems({ ...member, showStorage: true, showSettings: true }).map((item) => item.key);
    expect(keys).toContain('storage');
    expect(keys).toContain('details');
  });

  it('lists only the enabled platform', () => {
    expect(labSectionNavItems({ ...member, omicsAvailable: false }).map((item) => item.key)).toEqual([
      'dashboard',
      'runs',
      'seqeraPipelines',
      'dataCollections',
      'users',
    ]);
    expect(labSectionNavItems({ ...member, seqeraAvailable: false }).map((item) => item.key)).toEqual([
      'dashboard',
      'runs',
      'omicsWorkflows',
      'dataCollections',
      'users',
    ]);
  });

  it('omits run sections when neither platform is enabled', () => {
    expect(
      labSectionNavItems({ ...member, seqeraAvailable: false, omicsAvailable: false }).map((item) => item.key),
    ).toEqual(['dashboard', 'dataCollections', 'users']);
  });
});

describe('isLabWorkspacePath', () => {
  it('matches a lab and its nested pages, and skips create and the picker', () => {
    expect(isLabWorkspacePath('/labs/lab-1')).toBe(true);
    expect(isLabWorkspacePath('/labs/lab-1/run/run-1?tab=Run+Details')).toBe(true);
    expect(isLabWorkspacePath('/orgs/org-1/labs/lab-1/run-workflow/wf-1')).toBe(true);
    expect(isLabWorkspacePath('/admin/orgs/org-1/labs/lab-1')).toBe(true);
    expect(isLabWorkspacePath('/labs/create')).toBe(false);
    expect(isLabWorkspacePath('/labs/create/')).toBe(false);
    expect(isLabWorkspacePath('/labs')).toBe(false);
  });
});

describe('isOrgWorkspacePath', () => {
  it('matches an organization page and skips lists, create, and lab pages', () => {
    expect(isOrgWorkspacePath('/orgs/org-1')).toBe(true);
    expect(isOrgWorkspacePath('/orgs/org-1/')).toBe(true);
    expect(isOrgWorkspacePath('/admin/orgs/org-1')).toBe(true);
    expect(isOrgWorkspacePath('/admin/orgs/create')).toBe(false);
    expect(isOrgWorkspacePath('/admin/orgs')).toBe(false);
    expect(isOrgWorkspacePath('/orgs')).toBe(false);
    expect(isOrgWorkspacePath('/labs/lab-1')).toBe(false);
    expect(isOrgWorkspacePath('/admin/orgs/org-1/labs/lab-1')).toBe(false);
  });
});
