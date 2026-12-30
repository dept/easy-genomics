import type { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import type { Organization } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/organization';
import type { OrganizationAccess } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/user';
import { parseWorkflowAccessSortKey } from '@easy-genomics/shared-lib/src/app/utils/laboratory-workflow-access-key';

export type OrgPickerRow = {
  orgId: string;
  name: string;
  detail: string;
  isPreviewed: boolean;
  isCurrent: boolean;
};

export type LabPickerRow = {
  labId: string;
  name: string;
  description: string;
  isCurrent: boolean;
  actionLabel: 'Open' | 'Select lab';
  showSettings: boolean;
};

export type LabRowsState = 'loading' | 'failed' | 'empty' | 'ready';

function labCountText(count: number): string {
  return count === 1 ? '1 lab' : `${count} labs`;
}

export function buildOrgPickerRows(
  orgs: Organization[],
  opts: {
    currentOrgId: string | null;
    previewOrgId: string;
    labCountByOrg: Record<string, number | undefined>;
    isOrgAdmin: (orgId: string) => boolean;
  },
): OrgPickerRow[] {
  return [...orgs]
    .sort((a, b) => a.Name.localeCompare(b.Name))
    .map((org) => {
      const labCount = opts.labCountByOrg[org.OrganizationId];
      const isCurrent = org.OrganizationId === opts.currentOrgId;
      const detailParts = [
        labCount === undefined ? '' : labCountText(labCount),
        opts.isOrgAdmin(org.OrganizationId) ? 'Org admin' : '',
        isCurrent ? 'Current' : '',
      ];

      return {
        orgId: org.OrganizationId,
        name: org.Name,
        detail: detailParts.filter(Boolean).join(' · '),
        isPreviewed: org.OrganizationId === opts.previewOrgId,
        isCurrent,
      };
    });
}

export function buildLabPickerRows(
  labs: Laboratory[],
  opts: { orgId: string; currentOrgId: string | null; currentLabId: string | null; canOpenSettings: boolean },
): LabPickerRow[] {
  const isWorkingOrg = opts.orgId === opts.currentOrgId;

  return [...labs]
    .sort((a, b) => a.Name.localeCompare(b.Name))
    .map((lab) => {
      const isCurrent = isWorkingOrg && lab.LaboratoryId === opts.currentLabId;
      return {
        labId: lab.LaboratoryId,
        name: lab.Name,
        description: lab.Description ?? '',
        isCurrent,
        actionLabel: isCurrent ? 'Open' : 'Select lab',
        showSettings: opts.canOpenSettings,
      };
    });
}

/** Active memberships per lab. Inactive rows are people who no longer have access. */
export function countActiveUsersByLab(users: { LaboratoryId: string; Status: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const user of users) {
    if (user.Status !== 'Active') continue;
    counts[user.LaboratoryId] = (counts[user.LaboratoryId] ?? 0) + 1;
  }
  return counts;
}

/**
 * Workflows this lab can run, matching the org workflow-access page:
 * default-on labs get the catalog minus DENY rows; other labs get explicit ALLOW rows.
 */
export function countGrantedWorkflowsForLab(
  lab: { LaboratoryId: string; EnableNewWorkflowsByDefault?: boolean },
  catalog: { platform: string; workflowId: string }[],
  assignments: { LaboratoryId: string; WorkflowKey: string; Effect?: string }[],
): number {
  const allow = new Set<string>();
  const deny = new Set<string>();
  for (const assignment of assignments) {
    if (assignment.LaboratoryId !== lab.LaboratoryId) continue;
    const parsed = parseWorkflowAccessSortKey(assignment.WorkflowKey);
    if (!parsed) continue;
    const key = `${parsed.platform}::${parsed.workflowId}`;
    if (assignment.Effect === 'DENY') deny.add(key);
    else allow.add(key);
  }

  const defaultOn = lab.EnableNewWorkflowsByDefault === true;
  let count = 0;
  for (const row of catalog) {
    const platform = row.platform === 'HealthOmics' ? 'HEALTH_OMICS' : row.platform === 'Seqera' ? 'SEQERA' : null;
    if (!platform) continue;
    const key = `${platform}::${row.workflowId}`;
    if (defaultOn ? !deny.has(key) : allow.has(key)) count++;
  }
  return count;
}

export function labRowsState(opts: { isLoading: boolean; hasFailed: boolean; labCount: number }): LabRowsState {
  if (opts.isLoading) return 'loading';
  if (opts.hasFailed) return 'failed';
  return opts.labCount === 0 ? 'empty' : 'ready';
}

/**
 * The orgs whose labs you can list: listing labs needs an active membership or org admin rights,
 * while the token's org list also carries inactive and invited memberships.
 */
export function orgsYouCanOpen(orgs: Organization[], orgPermissions: OrganizationAccess | null): Organization[] {
  return orgs.filter((org) => {
    const access = orgPermissions?.[org.OrganizationId];
    return access?.Status === 'Active' || access?.OrganizationAdmin === true;
  });
}

export function contextChipText(opts: {
  orgName: string | null;
  labName: string | null;
  inOrgSettings: boolean;
  inReports?: boolean;
}): {
  orgLine: string | null;
  mainLine: string;
} {
  if (opts.inReports) {
    return { orgLine: opts.orgName, mainLine: 'Reports' };
  }
  if (opts.inOrgSettings) {
    return { orgLine: opts.orgName, mainLine: 'Organization settings' };
  }
  if (opts.labName) {
    return { orgLine: opts.orgName, mainLine: opts.labName };
  }
  return { orgLine: null, mainLine: opts.orgName ?? '' };
}

export function orgsYouManage(orgs: Organization[], orgPermissions: OrganizationAccess | null): Organization[] {
  return orgs.filter((org) => orgPermissions?.[org.OrganizationId]?.OrganizationAdmin === true);
}

export function workflowAccessPath(orgId: string, labId: string): string {
  return `/orgs/${orgId}?tab=workflow-access&lab=${labId}`;
}

/** Leaves out `lab`: a lab from the org you came from would not exist in the next one. */
export function managedOrgSettingsPath(orgId: string, tab: string | null): string {
  return tab ? `/orgs/${orgId}?tab=${tab}` : `/orgs/${orgId}`;
}

export function orgSettingsBackLink(
  workingLabId: string | null,
  workingLabName: string | undefined,
): { label: string; path: string } {
  if (!workingLabId) {
    return { label: 'Back', path: '/labs' };
  }
  return { label: workingLabName ? `Back to ${workingLabName}` : 'Back', path: `/labs/${workingLabId}` };
}

/** A requested lab the org doesn't have (deleted, or another org's) falls back to the first one. */
export function initialWorkflowAccessLabId(labIds: string[], requestedLabId: string | null): string | null {
  if (requestedLabId && labIds.includes(requestedLabId)) {
    return requestedLabId;
  }
  return labIds[0] ?? null;
}
