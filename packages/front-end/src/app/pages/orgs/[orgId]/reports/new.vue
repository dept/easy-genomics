<script setup lang="ts">
  const route = useRoute();
  const router = useRouter();
  const userStore = useUserStore();
  const { $api } = useNuxtApp();

  const orgId = computed(() => route.params.orgId as string);
  const allowed = ref(false);

  onBeforeMount(async () => {
    if (!userStore.isEpidemiologistForOrg(orgId.value)) {
      await router.push('/');
      return;
    }

    try {
      await $api.orgs.readReports(orgId.value);
      allowed.value = true;
    } catch (error) {
      console.error(error);
      useToastStore().error('Reports is not available for your account.');
      await router.push('/');
    }
  });

  function backToSharedRuns() {
    void router.push(`/orgs/${orgId.value}/reports`);
  }
</script>

<template>
  <EGPageHeader
    title="New report"
    description="Choose the shared runs and a case line list. The line list stays in this browser."
    :show-back="true"
    back-button-label="Shared by labs"
    :back-action="backToSharedRuns"
  />
  <template v-if="allowed">
    <EGReportRunPicker class="mt-6" :org-id="orgId" />
    <EGCaseLineList />
  </template>
</template>
