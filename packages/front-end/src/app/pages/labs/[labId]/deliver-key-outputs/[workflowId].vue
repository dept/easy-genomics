<script setup lang="ts">
  import { isCompletedHealthOmicsWorkflowRun } from '@easy-genomics/shared-lib/src/app/utils/workflow-key-output-delivery';
  import type { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
  import type { WorkflowKeyOutput } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
  import { ButtonSizeEnum, ButtonVariantEnum } from '@FE/types/buttons';
  import { v4 as uuidv4 } from 'uuid';

  const $route = useRoute();
  const $router = useRouter();

  const labId = $route.params.labId as string;
  const workflowId = $route.params.workflowId as string;
  const labsStore = useLabsStore();
  const omicsWorkflowsStore = useOmicsWorkflowsStore();
  const runStore = useRunStore();
  const uiStore = useUiStore();
  const userStore = useUserStore();
  const keyOutputsStore = useWorkflowKeyOutputsStore();
  const { labTab } = useLabBreadcrumbs(labId);

  if (!userStore.canViewLab(labId)) {
    $router.push('/labs');
  }

  const keyOutputs = ref<WorkflowKeyOutput[]>([]);
  const workflowName = ref(typeof $route.query.workflowName === 'string' ? $route.query.workflowName : '');
  /** False until the first lab, run, and definition load finishes. */
  const pageReady = ref(false);

  onBeforeMount(async () => {
    uiStore.setSidebarVisible(true);

    try {
      uiStore.setRequestPending('loadLabData');
      try {
        await labsStore.loadLab(labId);
      } finally {
        uiStore.setRequestComplete('loadLabData');
      }

      if (!omicsWorkflowsStore.workflows[workflowId]) {
        try {
          await omicsWorkflowsStore.loadWorkflowsForLab(labId);
        } catch (error) {
          console.error('Failed to load workflow details for selected results page', error);
        }
      }

      uiStore.setRequestPending('loadLabRuns');
      try {
        await runStore.loadLabRunsForLab(labId);
      } finally {
        uiStore.setRequestComplete('loadLabRuns');
      }

      const definition = await keyOutputsStore.load(labId, workflowId);
      if (!definition) return;
      keyOutputs.value = definition.KeyOutputs;
      workflowName.value = definition.WorkflowName || workflowName.value;
    } finally {
      pageReady.value = true;
    }
  });

  onBeforeUnmount(() => {
    uiStore.setSidebarVisible(false);
  });

  const lab = computed(() => labsStore.labs[labId] ?? null);
  const labName = computed<string>(() => lab.value?.Name || '');
  const workflow = computed(() => omicsWorkflowsStore.workflows[workflowId]);
  const workflowTitle = computed(() => workflowName.value || workflow.value?.name || 'Workflow');
  const workflowSourceLabel = computed(() => (workflow.value?.source === 'SHARED' ? 'Shared' : 'Private'));
  // loadWorkflowKeyOutputs is set again by the output-files editor; following it unmounts that editor and restarts the fetch.
  const isLoading = computed(() => !pageReady.value);

  const completedWorkflowRuns = computed<LaboratoryRun[]>(() =>
    runStore
      .labRunsForLab(labId)
      .filter((run) => run.WorkflowExternalId === workflowId && isCompletedHealthOmicsWorkflowRun(run))
      .sort((a, b) => {
        const aTime = a.TerminalAt ?? a.ModifiedAt ?? a.CreatedAt ?? '';
        const bTime = b.TerminalAt ?? b.ModifiedAt ?? b.CreatedAt ?? '';
        return bTime.localeCompare(aTime);
      }),
  );

  const sidebarItems = computed(() => {
    const dashboardTab = { key: 'dashboard', label: 'Dashboard', icon: 'i-heroicons-squares-2x2' };
    const runsTab = { key: 'runs', label: 'Pipeline Runs', icon: 'i-heroicons-clock' };
    const seqeraPipelinesTab = { key: 'seqeraPipelines', label: 'Seqera Pipelines', icon: 'i-heroicons-command-line' };
    const omicsWorkflowsTab = { key: 'omicsWorkflows', label: 'HealthOmics Workflows', icon: 'i-heroicons-beaker' };
    const dataCollectionsTab = {
      key: 'dataCollections',
      label: 'Data Collections',
      icon: 'i-heroicons-rectangle-stack',
    };
    const usersTab = { key: 'users', label: 'Users', icon: 'i-heroicons-users' };
    const detailsTab = { key: 'details', label: 'Settings', icon: 'i-heroicons-cog-6-tooth' };

    const seqeraAvailable = Boolean(lab.value?.NextFlowTowerEnabled);
    const omicsAvailable = Boolean(lab.value?.AwsHealthOmicsEnabled);
    const items = [];

    if (!userStore.isSuperuser) {
      items.push(dashboardTab);
      if (seqeraAvailable || omicsAvailable) items.push(runsTab);
      if (seqeraAvailable) items.push(seqeraPipelinesTab);
      if (omicsAvailable) items.push(omicsWorkflowsTab);
    }
    items.push(dataCollectionsTab);
    items.push({ ...usersTab, dividerBefore: items.length > 0 });
    if (!userStore.isSuperuser && userStore.canEditLabDetails()) items.push(detailsTab);

    return items;
  });

  const sidebarIndex = computed(() => {
    const index = sidebarItems.value.findIndex((item) => item.key === 'omicsWorkflows');
    return index >= 0 ? index : 0;
  });

  usePageTitle(() => `${workflowTitle.value} — ${labName.value || 'Lab'}`);

  function handleSidebarChange(index: number) {
    const item = sidebarItems.value[index];
    if (!item) return;
    $router.push(labTab(item.label));
  }

  function runWorkflow() {
    $router.push({
      path: `/labs/${labId}/run-workflow/${encodeURIComponent(workflowId)}`,
      query: { omicsRunTempId: uuidv4() },
    });
  }

  function onOutputFilesSaved() {
    const definition = keyOutputsStore.definitionFor(labId, workflowId);
    if (definition) keyOutputs.value = definition.KeyOutputs;
  }

  function markResultsInRun() {
    const run = completedWorkflowRuns.value[0];
    if (!run) {
      useToastStore().error('No completed HealthOmics run of this workflow to mark results from.');
      return;
    }
    void $router.push({
      path: `/labs/${labId}/run/${run.RunId}`,
      query: { tab: 'All files', declareKeyOutputs: '1' },
    });
  }
</script>

<template>
  <EGSidebarNav
    v-if="lab"
    aria-label="Lab sections"
    :items="sidebarItems"
    :model-value="sidebarIndex"
    @update:model-value="handleSidebarChange"
  />

  <EGPageHeader
    :title="workflowTitle"
    :show-back="false"
    show-org-breadcrumb
    show-lab-breadcrumb
    :breadcrumbs="[{ label: 'HealthOmics Workflows', to: labTab('HealthOmics Workflows') }, workflowTitle]"
    :is-loading="isLoading && !workflowTitle"
  >
    <template #titleSuffix>
      <UBadge
        v-if="!isLoading"
        size="sm"
        class="rounded-xl border-0 font-serif ring-0"
        :class="
          workflow?.source === 'SHARED' ? 'bg-alert-blue-muted text-alert-blue' : 'bg-primary-muted text-primary-dark'
        "
      >
        {{ workflowSourceLabel }}
      </UBadge>
    </template>

    <EGButton
      :variant="ButtonVariantEnum.enum.secondary"
      :size="ButtonSizeEnum.enum.sm"
      icon="i-heroicons-play-solid"
      :icon-right="false"
      label="Run workflow"
      @click="runWorkflow"
    />
  </EGPageHeader>

  <template v-if="isLoading">
    <EGLoadingSpinner />
  </template>

  <template v-else>
    <section aria-label="Selected results">
      <EGSelectedResultsEditor
        :lab-id="labId"
        :workflow-id="workflowId"
        :workflow-name="workflowTitle"
        platform="AWS HealthOmics"
        :key-outputs="keyOutputs"
        :source-run-id="keyOutputsStore.definitionFor(labId, workflowId)?.SourceRunId"
        :fallback-run-id="completedWorkflowRuns[0]?.RunId"
        @saved="onOutputFilesSaved"
        @mark-in-run="markResultsInRun"
      />
    </section>
  </template>
</template>
