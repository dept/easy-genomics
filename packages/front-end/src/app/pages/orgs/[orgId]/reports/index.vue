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
</script>

<template>
  <EGPageHeader
    title="Shared by labs"
    description="Only trees and distance matrices come across. Raw reads, logs, and workflow settings stay in the lab."
    :show-back="false"
  />
  <template v-if="allowed">
    <EGReportProjects class="mt-6" :org-id="orgId" />
    <EGSharedLaboratoryRuns class="mt-10" :org-id="orgId" />
  </template>
</template>
