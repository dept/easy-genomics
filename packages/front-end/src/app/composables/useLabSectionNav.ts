import { labSectionNavItems } from '@FE/utils/lab-section-nav';

/**
 * Lab sidebar sections for the current route. The admin lab page is the superuser
 * view; a system admin on `/labs/:labId` sees the same sections as a lab member.
 * Seqera stays listed until the lab record says the token is missing.
 */
export function useLabSectionNav(labId: MaybeRefOrGetter<string>) {
  const labsStore = useLabsStore();
  const orgsStore = useOrgsStore();
  const userStore = useUserStore();
  const route = useRoute();

  const lab = computed(() => labsStore.labs[toValue(labId)] ?? null);
  const superuserView = computed(() => /^\/admin\/orgs\/[^/]+\/labs\/[^/]+/.test(route.path));

  const items = computed(() => {
    const current = lab.value;
    return labSectionNavItems({
      isSuperuser: superuserView.value,
      seqeraAvailable: Boolean(current?.NextFlowTowerEnabled && current.HasNextFlowTowerAccessToken !== false),
      omicsAvailable: Boolean(current?.AwsHealthOmicsEnabled),
      showStorage: superuserView.value || userStore.canEditLabUsers(toValue(labId)),
      showSettings: !userStore.isSuperuser && userStore.canEditLabDetails(),
      showSharing:
        !!current?.OrganizationId &&
        orgsStore.orgs[current.OrganizationId]?.ReportsEnabled === true &&
        (userStore.isOrgAdminForOrg(current.OrganizationId) ||
          userStore.isLabManagerForOrg(current.OrganizationId, toValue(labId))),
    });
  });

  return { lab, items };
}
