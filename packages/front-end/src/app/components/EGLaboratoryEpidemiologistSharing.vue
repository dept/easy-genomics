<script setup lang="ts">
  import type { Pipeline as SeqeraPipeline } from '@easy-genomics/shared-lib/src/app/types/nf-tower/nextflow-tower-api';
  import type { EpidemiologistSharing } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
  import type { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
  import { isCompletedRunStatus } from '@easy-genomics/shared-lib/src/app/utils/epidemiologist-sharing';

  const props = defineProps<{
    labId: string;
    runs: LaboratoryRun[];
  }>();

  const { $api } = useNuxtApp();
  const userStore = useUserStore();
  const orgsStore = useOrgsStore();
  const labStore = useLabsStore();
  const omicsStore = useOmicsWorkflowsStore();
  const seqeraStore = useSeqeraPipelinesStore();

  const lab = computed(() => labStore.labs[props.labId]);
  const orgId = computed(() => lab.value?.OrganizationId ?? '');
  const visible = computed(
    () =>
      !!orgId.value &&
      orgsStore.orgs[orgId.value]?.ReportsEnabled === true &&
      (userStore.isOrgAdminForOrg(orgId.value) || userStore.isLabManagerForOrg(orgId.value, props.labId)),
  );

  const sharing = ref<EpidemiologistSharing>({ ShareCompletedRuns: false, WorkflowIds: [], RunIds: [] });
  const runSearch = ref('');

  watch(
    lab,
    (value) => {
      const stored = value?.EpidemiologistSharing;
      sharing.value = {
        ShareCompletedRuns: stored?.ShareCompletedRuns === true,
        WorkflowIds: [...(stored?.WorkflowIds ?? [])],
        RunIds: [...(stored?.RunIds ?? [])],
      };
    },
    { immediate: true },
  );

  const workflows = computed(() => {
    const rows = new Map<string, { id: string; name: string; platform: string }>();
    for (const workflow of omicsStore.workflowsForLab(props.labId)) {
      if (!workflow.id) continue;
      rows.set(workflow.id, { id: workflow.id, name: workflow.name || workflow.id, platform: 'HealthOmics' });
    }
    for (const pipeline of seqeraStore.pipelinesForLab(props.labId)) {
      if (pipeline.pipelineId == null) continue;
      const id = String(pipeline.pipelineId);
      rows.set(id, { id, name: seqeraName(pipeline), platform: 'Seqera' });
    }
    for (const id of sharing.value.WorkflowIds) {
      if (!rows.has(id)) rows.set(id, { id, name: id, platform: 'Workflow' });
    }
    return [...rows.values()];
  });

  const completedRuns = computed(() => props.runs.filter((run) => isCompletedRunStatus(run.Status) && !!run.RunId));
  const visibleRuns = computed(() => {
    const query = runSearch.value.trim().toLowerCase();
    const matched = !query
      ? completedRuns.value
      : completedRuns.value.filter((run) =>
          `${run.RunName} ${run.WorkflowName ?? ''} ${run.RunId}`.toLowerCase().includes(query),
        );
    // shortcut: the sharing page lists at most 100 completed runs. Search narrows that list.
    return matched.slice(0, 100);
  });

  function seqeraName(pipeline: SeqeraPipeline): string {
    const named = pipeline as SeqeraPipeline & { name?: string; Name?: string };
    return named.name || named.Name || `Pipeline ${pipeline.pipelineId}`;
  }

  function includes(ids: string[], id: string): boolean {
    return ids.includes(id);
  }

  async function save(next: EpidemiologistSharing): Promise<void> {
    if (!orgId.value) return;
    try {
      useUiStore().setRequestPending('editEpidemiologistSharing');
      const saved = await $api.labs.editEpidemiologistSharing(orgId.value, props.labId, next);
      if (lab.value) lab.value.EpidemiologistSharing = saved;
      sharing.value = saved;
      useToastStore().success('Sharing with epidemiologists updated');
    } catch (error) {
      console.error(error);
      useToastStore().error('Failed to update sharing with epidemiologists. Please try again.');
    } finally {
      useUiStore().setRequestComplete('editEpidemiologistSharing');
    }
  }

  function toggleAll(): void {
    void save({ ...sharing.value, ShareCompletedRuns: !sharing.value.ShareCompletedRuns });
  }

  function toggleWorkflow(workflowId: string): void {
    const ids = includes(sharing.value.WorkflowIds, workflowId)
      ? sharing.value.WorkflowIds.filter((id) => id !== workflowId)
      : [...sharing.value.WorkflowIds, workflowId];
    void save({ ...sharing.value, WorkflowIds: ids });
  }

  function toggleRun(runId: string): void {
    const ids = includes(sharing.value.RunIds, runId)
      ? sharing.value.RunIds.filter((id) => id !== runId)
      : [...sharing.value.RunIds, runId];
    void save({ ...sharing.value, RunIds: ids });
  }

  function alsoShared(run: LaboratoryRun): string {
    if (sharing.value.ShareCompletedRuns) return 'Also shared by the lab default';
    if (run.WorkflowExternalId && includes(sharing.value.WorkflowIds, run.WorkflowExternalId)) {
      return 'Also shared by its workflow';
    }
    return '';
  }
</script>

<template>
  <section v-if="visible" aria-labelledby="lab-epi-sharing-heading" class="mb-8 max-w-3xl">
    <h2 id="lab-epi-sharing-heading" class="text-heading text-base font-semibold">Sharing with epidemiologists</h2>
    <p class="text-muted mt-1 max-w-2xl text-sm">
      Choose which completed runs epidemiologists in this organization can see. A run is shared when the lab default,
      its workflow, or that run is on. Only the tree and the distance matrix leave the lab.
    </p>

    <div class="border-stroke-light mt-4 flex items-center justify-between gap-4 rounded border bg-white p-4">
      <div>
        <p id="lab-epi-share-all-label" class="text-sm font-medium">Every completed run</p>
        <p class="text-muted text-xs">
          Includes runs that finish later. Turn this off without removing the other grants.
        </p>
      </div>
      <UToggle
        :model-value="sharing.ShareCompletedRuns"
        :disabled="useUiStore().isRequestPending('editEpidemiologistSharing')"
        aria-labelledby="lab-epi-share-all-label"
        @change="toggleAll"
      />
    </div>

    <h3 class="mt-6 text-sm font-medium">Workflows</h3>
    <p class="text-muted text-xs">Every completed run of a workflow, including runs that finish later.</p>
    <p v-if="workflows.length === 0" class="text-muted mt-2 text-sm">No workflows are available for this lab yet.</p>
    <ul v-else class="mt-2 divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white">
      <li v-for="workflow in workflows" :key="workflow.id" class="flex items-center justify-between gap-4 px-4 py-3">
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ workflow.name }}</p>
          <p class="text-muted text-xs">{{ workflow.platform }}</p>
        </div>
        <UToggle
          :model-value="includes(sharing.WorkflowIds, workflow.id)"
          :disabled="useUiStore().isRequestPending('editEpidemiologistSharing')"
          :aria-label="`Share ${workflow.name}`"
          @change="() => toggleWorkflow(workflow.id)"
        />
      </li>
    </ul>

    <h3 class="mt-6 text-sm font-medium">Single runs</h3>
    <p class="text-muted text-xs">This run stays shared if you later turn off its workflow or the lab default.</p>
    <label class="mt-2 block max-w-sm">
      <span class="sr-only">Find a completed run</span>
      <EGInput v-model="runSearch" name="sharedRunSearch" placeholder="Find a completed run" :clearable="true" />
    </label>
    <p v-if="visibleRuns.length === 0" class="text-muted mt-2 text-sm">No completed runs match.</p>
    <ul v-else class="mt-2 divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white">
      <li v-for="run in visibleRuns" :key="run.RunId" class="flex items-center justify-between gap-4 px-4 py-3">
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ run.RunName }}</p>
          <p class="text-muted truncate text-xs">{{ run.WorkflowName || 'Workflow' }}</p>
          <p v-if="alsoShared(run) && !includes(sharing.RunIds, run.RunId)" class="text-muted text-xs">
            {{ alsoShared(run) }}
          </p>
        </div>
        <UToggle
          :model-value="includes(sharing.RunIds, run.RunId)"
          :disabled="useUiStore().isRequestPending('editEpidemiologistSharing')"
          :aria-label="`Share ${run.RunName}`"
          @change="() => toggleRun(run.RunId)"
        />
      </li>
    </ul>
  </section>
</template>
