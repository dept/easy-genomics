<script setup lang="ts">
  const props = defineProps<{
    labId: string;
    /** Section key to mark active. Pipeline Runs is `runs`, Settings is `details`. */
    activeKey: string;
  }>();

  const labsStore = useLabsStore();
  const router = useRouter();
  const { labTab } = useLabBreadcrumbs(() => props.labId);

  onBeforeMount(() => {
    if (!labsStore.labs[props.labId]) {
      void labsStore.loadLab(props.labId);
    }
  });

  const { items } = useLabSectionNav(() => props.labId);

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
    manual-activation
    :items="items"
    :model-value="activeIndex"
    @update:model-value="onSectionChange"
  />
</template>
