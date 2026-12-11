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

  if (!userStore.canViewLab(labId)) {
    $router.push('/labs');
  }

  const keyOutputs = ref<WorkflowKeyOutput[]>([]);
  const workflowName = ref(typeof $route.query.workflowName === 'string' ? $route.query.workflowName : '');
  /** False until the first lab, run, and definition load finishes. */
  const pageReady = ref(false);

  onBeforeMount(async () => {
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

  const lab = computed(() => labsStore.labs[labId] ?? null);
  const labName = computed<string>(() => lab.value?.Name || '');
  const workflow = computed(() => omicsWorkflowsStore.workflows[workflowId]);
  const workflowTitle = computed(() => workflowName.value || workflow.value?.name || 'Workflow');
  const { labTab, sectionCrumbs } = useLabBreadcrumbs(labId);
  const workflowBreadcrumbs = computed(() => sectionCrumbs('HealthOmics Workflows', workflowTitle.value));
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

  usePageTitle(() => `${workflowTitle.value} — ${labName.value || 'Lab'}`);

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
  <EGLabSidebar :lab-id="labId" active-key="omicsWorkflows" />

  <EGPageHeader
    :title="workflowTitle"
    :show-back="true"
    back-button-label="Back to HealthOmics workflows"
    :back-action="() => $router.push(labTab('HealthOmics Workflows'))"
    :breadcrumbs="workflowBreadcrumbs"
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
