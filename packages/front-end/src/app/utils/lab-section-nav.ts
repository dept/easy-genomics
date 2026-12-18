export type LabSectionNavItem = {
  key: string;
  label: string;
  icon: string;
  dividerBefore?: boolean;
};

/** Lab sections in sidebar order. Callers decide which platforms and admin items apply. */
export function labSectionNavItems(opts: {
  isSuperuser: boolean;
  seqeraAvailable: boolean;
  omicsAvailable: boolean;
  showStorage: boolean;
  showSettings: boolean;
  showSharing: boolean;
}): LabSectionNavItem[] {
  const items: LabSectionNavItem[] = [];

  if (!opts.isSuperuser) {
    items.push({ key: 'dashboard', label: 'Dashboard', icon: 'i-heroicons-squares-2x2' });
    if (opts.seqeraAvailable || opts.omicsAvailable) {
      items.push({ key: 'runs', label: 'Pipeline Runs', icon: 'i-heroicons-clock' });
    }
    if (opts.seqeraAvailable) {
      items.push({ key: 'seqeraPipelines', label: 'Seqera Pipelines', icon: 'i-heroicons-command-line' });
    }
    if (opts.omicsAvailable) {
      items.push({ key: 'omicsWorkflows', label: 'HealthOmics Workflows', icon: 'i-heroicons-beaker' });
    }
  }

  items.push({
    key: 'dataCollections',
    label: 'Data Collections',
    icon: 'i-heroicons-rectangle-stack',
  });
  items.push({
    key: 'users',
    label: 'Users',
    icon: 'i-heroicons-users',
    dividerBefore: items.length > 0,
  });
  if (opts.showStorage) {
    items.push({ key: 'storage', label: 'Storage', icon: 'i-heroicons-circle-stack' });
  }
  if (opts.showSharing) {
    items.push({ key: 'sharing', label: 'Sharing', icon: 'i-heroicons-share' });
  }
  if (opts.showSettings) {
    items.push({ key: 'details', label: 'Settings', icon: 'i-heroicons-cog-6-tooth' });
  }

  return items;
}

function pathnameOf(path: string): string {
  return path.replace(/\/+$/, '') || '/';
}

/** True for a lab workspace route, including nested run and workflow pages. */
export function isLabWorkspacePath(path: string): boolean {
  const pathname = pathnameOf(path);
  if (/\/labs\/create$/.test(pathname)) return false;
  return /\/labs\/[^/]+/.test(pathname);
}

/** True for an organization page that renders the org sidebar. Lab pages under an org are not included. */
export function isOrgWorkspacePath(path: string): boolean {
  const pathname = pathnameOf(path);
  if (pathname === '/admin/orgs/create') return false;
  return /^\/orgs\/[^/]+$/.test(pathname) || /^\/admin\/orgs\/[^/]+$/.test(pathname);
}
