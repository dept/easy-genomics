<script setup lang="ts">
  const route = useRoute();
  const router = useRouter();
  const userStore = useUserStore();
  const { $api } = useNuxtApp();

  const orgId = computed(() => route.params.orgId as string);
  const allowed = ref(false);
  const unavailable = ref(false);

  const sections = [
    { key: 'reports', label: 'Reports', icon: 'i-heroicons-document-chart-bar' },
    { key: 'shared-data', label: 'Shared with me', icon: 'i-heroicons-share' },
    { key: 'settings', label: 'Settings', icon: 'i-heroicons-cog-6-tooth' },
  ];
  const sectionIndex = ref(route.query.tab === 'shared-data' ? 1 : 0);
  const activeSection = computed(() => sections[sectionIndex.value].key);

  function onSectionChange(index: number) {
    if (sections[index].key === 'settings') {
      void router.push('/profile');
      return;
    }
    sectionIndex.value = index;
    void router.replace({ query: { ...route.query, tab: sections[index].key } });
  }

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
      // '/' sends an epidemiologist back here, so redirecting would loop.
      if (userStore.isEpidemiologistOnlyForOrg(orgId.value)) {
        unavailable.value = true;
        return;
      }
      useToastStore().error('Reports is not available for your account.');
      await router.push('/');
    }
  });
</script>

<template>
  <EGSidebarNav
    aria-label="Reports sections"
    :items="sections"
    :model-value="sectionIndex"
    manual-activation
    @update:model-value="onSectionChange"
  />
  <EGPageHeader
    :title="activeSection === 'reports' ? 'Reports' : 'Shared with me'"
    :description="
      activeSection === 'reports'
        ? 'Build a report from the runs labs share with you and your case line list.'
        : 'Only trees and distance matrices come across. Raw reads, logs, and workflow settings stay in the lab.'
    "
    :show-back="false"
  />
  <p v-if="unavailable" class="mt-6 max-w-2xl text-sm text-gray-600" role="status">
    Reports isn't turned on for your organization yet. Ask an organization admin to turn it on in Settings.
  </p>
  <template v-if="allowed">
    <div v-if="activeSection === 'reports'" id="panel-reports" aria-labelledby="tab-reports" role="tabpanel">
      <UButton class="mt-6" :to="`/orgs/${orgId}/reports/new`">New report</UButton>
      <EGReportProjects class="mt-10" :org-id="orgId" />
    </div>
    <div v-else id="panel-shared-data" aria-labelledby="tab-shared-data" role="tabpanel">
      <EGSharedLaboratoryRuns class="mt-6" :org-id="orgId" />
    </div>
  </template>
</template>
