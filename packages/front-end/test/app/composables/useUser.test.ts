import useUser from '../../../src/app/composables/useUser';

jest.mock('@FE/stores', () => ({
  useAnalyticsStore: jest.fn(),
  useToastStore: jest.fn(),
}));

const noName = { firstName: null, preferredName: null, lastName: null };

describe('useUser().emailRepeatsName', () => {
  it('is true when the shown name is the email', () => {
    expect(useUser().emailRepeatsName('Admin@easygenomics.org', 'admin@easygenomics.org')).toBe(true);
  });

  it('is false when a real name is shown beside the email', () => {
    expect(useUser().emailRepeatsName('Sam Admin', 'admin@easygenomics.org')).toBe(false);
    expect(useUser().emailRepeatsName(null, 'admin@easygenomics.org')).toBe(false);
  });
});

describe('useUser().initials', () => {
  it("uses a superuser's name for initials when they have one", () => {
    expect(useUser().initials({ ...noName, firstName: 'Sam', lastName: 'Admin', email: 'a@x.com' }, true)).toBe('SA');
  });

  it('shows # for a superuser with no name', () => {
    expect(useUser().initials({ ...noName, email: 'a@x.com' }, true)).toBe('#');
  });

  it('is unchanged for everyone else', () => {
    expect(useUser().initials({ ...noName, email: 'a@x.com' })).toBe('a');
  });
});
