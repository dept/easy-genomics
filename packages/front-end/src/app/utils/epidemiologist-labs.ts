import { OrganizationUserDetails } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization-user-details';

type EpidemiologistAccess = Pick<OrganizationUserDetails, 'Epidemiologist' | 'EpidemiologistLaboratoryIds'>;

/** An epidemiologist without a lab list sees every lab's shares. */
export function isEpidemiologistForLab(user: EpidemiologistAccess | null | undefined, laboratoryId: string): boolean {
  if (user?.Epidemiologist !== true) return false;
  return !user.EpidemiologistLaboratoryIds || user.EpidemiologistLaboratoryIds.includes(laboratoryId);
}

/**
 * Turning off the last lab clears the role, and the back-end removes a member left with no
 * admin or lab role from the organization.
 */
export function revokeLeavesOrganization(
  user: EpidemiologistAccess & Pick<OrganizationUserDetails, 'OrganizationAdmin'>,
  laboratoryId: string,
  organizationLaboratoryIds: string[],
  hasActiveLab: boolean,
): boolean {
  if (user.OrganizationAdmin || hasActiveLab) return false;
  const remaining = (user.EpidemiologistLaboratoryIds ?? organizationLaboratoryIds).filter((id) => id !== laboratoryId);
  return remaining.length === 0;
}
