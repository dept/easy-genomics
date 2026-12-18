import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { LaboratoryUserService } from '../../../src/app/services/easy-genomics/laboratory-user-service';
import { listLaboratoryUsers } from '../../../src/app/utils/laboratory-user-access-utils';

describe('laboratory-user-access-utils', () => {
  const laboratoryUserRow = { OrganizationId: 'org-1', LaboratoryId: 'lab-1', UserId: 'user-1' };

  const queryByOrganizationId = jest.fn();
  const queryByLaboratoryId = jest.fn();
  const queryByUserId = jest.fn();
  const laboratoryUserService = {
    queryByOrganizationId,
    queryByLaboratoryId,
    queryByUserId,
  } as unknown as LaboratoryUserService;

  beforeEach(() => {
    jest.clearAllMocks();
    queryByOrganizationId.mockResolvedValue([laboratoryUserRow]);
    queryByLaboratoryId.mockResolvedValue([laboratoryUserRow]);
    queryByUserId.mockResolvedValue([laboratoryUserRow]);
  });

  describe('listLaboratoryUsers', () => {
    it('queries by organizationId only', async () => {
      const result = await listLaboratoryUsers({ organizationId: 'org-1' }, laboratoryUserService);

      expect(result).toEqual([laboratoryUserRow]);
      expect(queryByOrganizationId).toHaveBeenCalledWith('org-1');
    });

    it('queries by laboratoryId only', async () => {
      const result = await listLaboratoryUsers({ laboratoryId: 'lab-1' }, laboratoryUserService);

      expect(result).toEqual([laboratoryUserRow]);
      expect(queryByLaboratoryId).toHaveBeenCalledWith('lab-1');
    });

    it('queries by userId only', async () => {
      const result = await listLaboratoryUsers({ userId: 'user-1' }, laboratoryUserService);

      expect(result).toEqual([laboratoryUserRow]);
      expect(queryByUserId).toHaveBeenCalledWith('user-1');
    });

    it.each([
      ['no parameter', {}],
      ['organizationId with laboratoryId', { organizationId: 'org-1', laboratoryId: 'lab-1' }],
      ['organizationId with userId', { organizationId: 'org-1', userId: 'user-1' }],
    ])('throws InvalidRequestError for %s', (_label, query) => {
      expect(() => listLaboratoryUsers(query, laboratoryUserService)).toThrow(InvalidRequestError);
    });
  });
});
