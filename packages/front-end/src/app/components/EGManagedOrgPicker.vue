<script setup lang="ts">
  import { buildOrgPickerRows, managedOrgSettingsPath, orgsYouManage } from '@FE/utils/org-lab-navigation';

  const props = defineProps<{
    orgId: string;
    /** The tab on screen, kept when moving to another org. */
    currentTab: string | null;
  }>();

  const userStore = useUserStore();
  const orgsStore = useOrgsStore();
  const labsStore = useLabsStore();

  const failedOrgIds = ref<Set<string>>(new Set());

  const managedOrgs = computed(() =>
    orgsYouManage(Object.values(orgsStore.orgs), userStore.currentUserPermissions.orgPermissions),
  );

  const rows = computed(() =>
    buildOrgPickerRows(managedOrgs.value, {
      currentOrgId: userStore.currentOrgId,
      previewOrgId: props.orgId,
      // A failed load keeps the persisted list, so its count would be stale
      labCountByOrg: Object.fromEntries(
        managedOrgs.value.map(({ OrganizationId: orgId }) => [
          orgId,
          failedOrgIds.value.has(orgId) ? undefined : labsStore.labIdsByOrg[orgId]?.length,
        ]),
      ),
      isOrgAdmin: (orgId) => userStore.isOrgAdminForOrg(orgId),
    }),
  );

  const managedOrgName = computed<string>(() => orgsStore.orgs[props.orgId]?.Name ?? '');
  const triggerLabel = computed<string>(() => `Organization settings for ${managedOrgName.value}`);

  const menuItems = computed(() => [
    [{ label: 'Organizations you manage', slot: 'header', disabled: true }],
    rows.value.map((row) => ({
      label: row.name,
      detail: row.detail,
      isManaged: row.isPreviewed,
      click: () => openOrg(row.orgId),
    })),
  ]);

  function openOrg(orgId: string): void {
    if (orgId === props.orgId) return;
    navigateTo(managedOrgSettingsPath(orgId, props.currentTab));
  }

  /** Activate via synthetic click so Headless MenuButton's click handler opens the menu. */
  function onTriggerKeydown(event: KeyboardEvent): void {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    (event.currentTarget as HTMLElement).click();
  }

  // The store is persisted, so refresh counts rather than show another session's.
  onMounted(async () => {
    if (managedOrgs.value.length < 2) return;
    await Promise.all(
      managedOrgs.value.map(async ({ OrganizationId: orgId }) => {
        const loaded = await labsStore.loadLabsForOrg(orgId);
        if (!loaded) {
          failedOrgIds.value = new Set(failedOrgIds.value).add(orgId);
        }
      }),
    );
  });
</script>

<template>
  <span v-if="rows.length < 2">{{ triggerLabel }}</span>

  <UDropdown v-else :items="menuItems" :popper="{ placement: 'bottom-start' }" :ui="{ width: 'w-72' }">
    <!-- span + tabindex avoids nested <button> inside Headless MenuButton while remaining keyboard-reachable -->
    <span
      tabindex="0"
      class="focus-visible:ring-primary-500 -mx-2 inline-flex cursor-pointer items-center gap-1 rounded px-2 py-1 hover:bg-gray-100 focus:outline-none focus-visible:ring-2"
      @keydown="onTriggerKeydown"
    >
      {{ triggerLabel }}
      <UIcon name="i-heroicons-chevron-down-20-solid" class="h-4 w-4" aria-hidden="true" />
    </span>

    <template #header="{ item }">
      <span class="text-muted text-xs font-semibold">{{ item.label }}</span>
    </template>

    <template #item="{ item }">
      <span class="flex w-full items-center justify-between gap-3 text-left">
        <span class="flex flex-col">
          <span class="text-body font-medium">{{ item.label }}</span>
          <span v-if="item.detail" class="text-muted text-xs">{{ item.detail }}</span>
        </span>
        <UIcon v-if="item.isManaged" name="i-heroicons-check-20-solid" class="text-primary h-4 w-4 shrink-0" />
      </span>
    </template>
  </UDropdown>
</template>
