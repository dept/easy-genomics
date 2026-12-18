import { InvalidRequestError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { LaboratoryUser } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-user';
import { LaboratoryUserService } from '@BE/services/easy-genomics/laboratory-user-service';

/** Query parameters of the lab user list endpoints; exactly one of them must be set. */
export type LaboratoryUserListQuery = {
  organizationId?: string;
  laboratoryId?: string;
  userId?: string;
};

export function listLaboratoryUsers(
  query: LaboratoryUserListQuery,
  laboratoryUserService: LaboratoryUserService,
): Promise<LaboratoryUser[]> {
  const { organizationId, laboratoryId, userId } = query;
  if (organizationId && !laboratoryId && !userId) {
    return laboratoryUserService.queryByOrganizationId(organizationId);
  } else if (laboratoryId && !organizationId && !userId) {
    return laboratoryUserService.queryByLaboratoryId(laboratoryId);
  } else if (userId && !organizationId && !laboratoryId) {
    return laboratoryUserService.queryByUserId(userId);
  } else {
    throw new InvalidRequestError();
  }
}
