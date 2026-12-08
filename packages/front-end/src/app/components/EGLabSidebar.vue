<script setup lang="ts">
  import { labSectionNavItems } from '@FE/utils/lab-section-nav';

  const props = defineProps<{
    labId: string;
    /** Section key to mark active. Pipeline Runs is `runs`, Settings is `details`. */
    activeKey: string;
  }>();

  const labsStore = useLabsStore();
  const userStore = useUserStore();
  const router = useRouter();
  const { labTab } = useLabBreadcrumbs(() => props.labId);

  onBeforeMount(() => {
    if (!labsStore.labs[props.labId]) {
      void labsStore.loadLab(props.labId);
    }
  });

  const lab = computed(() => labsStore.labs[props.labId] ?? null);

  // shortcut: Seqera stays listed when the lab token is missing; the lab page hides it after that check fails.
  const items = computed(() =>
    labSectionNavItems({
      isSuperuser: userStore.isSuperuser,
      seqeraAvailable: Boolean(lab.value?.NextFlowTowerEnabled),
      omicsAvailable: Boolean(lab.value?.AwsHealthOmicsEnabled),
      showStorage: userStore.isSuperuser || userStore.canEditLabUsers(props.labId),
      showSettings: !userStore.isSuperuser && userStore.canEditLabDetails(),
    }),
  );

  const activeIndex = computed(() => {
    const index = items.value.findIndex((item) => item.key === props.activeKey);
    return index >= 0 ? index : 0;
  });

  function onSectionChange(index: number): void {
    const item = items.value[index];
    if (!item) return;
    void router.push(labTab(item.label));
  }
</script>

<template>
  <EGSidebarNav
    aria-label="Lab sections"
    :items="items"
    :model-value="activeIndex"
    @update:model-value="onSectionChange"
  />
</template>
