import { isLabWorkspacePath, labSectionNavItems } from '../../../src/app/utils/lab-section-nav';

const member = {
  isSuperuser: false,
  seqeraAvailable: true,
  omicsAvailable: true,
  showStorage: false,
  showSettings: false,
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

  it('adds settings for someone who can edit the lab', () => {
    const keys = labSectionNavItems({ ...member, showStorage: true, showSettings: true }).map((item) => item.key);
    expect(keys).toContain('storage');
    expect(keys).toContain('details');
  });
});

describe('isLabWorkspacePath', () => {
  it('matches a lab and its nested pages, and skips create and the picker', () => {
    expect(isLabWorkspacePath('/labs/lab-1')).toBe(true);
    expect(isLabWorkspacePath('/labs/lab-1/run/run-1?tab=Run+Details')).toBe(true);
    expect(isLabWorkspacePath('/orgs/org-1/labs/lab-1/run-workflow/wf-1')).toBe(true);
    expect(isLabWorkspacePath('/labs/create')).toBe(false);
    expect(isLabWorkspacePath('/labs')).toBe(false);
  });
});
