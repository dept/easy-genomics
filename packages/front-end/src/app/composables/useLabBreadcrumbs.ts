/**
 * Builds lab-scoped breadcrumb destinations that preserve the current route prefix
 * (e.g. `/labs/:labId` or `/orgs/:orgId/labs/:labId`).
 */
type SectionCrumb = {
  label: string;
  to?: string | { path: string; query: { tab: string } };
};

export function useLabBreadcrumbs(labId: MaybeRefOrGetter<string>) {
  const route = useRoute();
  const labsStore = useLabsStore();

  const labBasePath = computed(() => {
    const id = toValue(labId);
    const match = route.path.match(/^(.*?\/labs\/[^/]+)/);
    return match?.[1] ?? `/labs/${id}`;
  });

  function labPath(subPath = ''): string {
    const suffix = subPath ? (subPath.startsWith('/') ? subPath : `/${subPath}`) : '';
    return `${labBasePath.value}${suffix}`;
  }

  function labTab(tab: string): { path: string; query: { tab: string } } {
    return {
      path: labBasePath.value,
      query: { tab },
    };
  }

  /** String form for `$router.push` / navigation-guard `nextRoute` assignments. */
  function labTabHref(tab: string): string {
    return `${labBasePath.value}?tab=${encodeURIComponent(tab)}`;
  }

  const labName = computed(() => labsStore.labs[toValue(labId)]?.Name ?? '');

  /** Lab / section / current page, matching the run detail trail. The current page is not a link. */
  function sectionCrumbs(section: string, current = ''): SectionCrumb[] {
    const crumbs: SectionCrumb[] = [];
    if (labName.value) crumbs.push({ label: labName.value, to: labBasePath.value });
    crumbs.push({ label: section, to: labTab(section) });
    if (current) crumbs.push({ label: current });
    return crumbs;
  }

  return {
    labBasePath,
    labName,
    labPath,
    labTab,
    labTabHref,
    sectionCrumbs,
  };
}
