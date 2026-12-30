<script setup lang="ts">
  import { SharedLaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';

  const props = defineProps<{
    orgId: string;
  }>();

  const { $api } = useNuxtApp();
  const runs = ref<SharedLaboratoryRun[]>([]);
  const isLoading = ref(true);
  const search = ref('');
  const labId = ref('');
  const workflowId = ref('');
  const searchInputId = useId();

  watch(
    () => props.orgId,
    () => {
      void load();
    },
    { immediate: true },
  );

  async function load() {
    isLoading.value = true;
    search.value = '';
    labId.value = '';
    workflowId.value = '';
    try {
      runs.value = await $api.labs.listSharedLaboratoryRuns(props.orgId);
    } catch (error) {
      console.error(error);
      runs.value = [];
      useToastStore().error('Failed to load shared runs. Please refresh.');
    } finally {
      isLoading.value = false;
    }
  }

  const labOptions = computed(() => [
    { label: 'All labs', value: '' },
    ...uniqueOptions(runs.value, (run) => run.LaboratoryId, (run) => run.LaboratoryName),
  ]);

  const workflowOptions = computed(() => [
    { label: 'All workflows', value: '' },
    ...uniqueOptions(runs.value, (run) => run.WorkflowId || run.WorkflowName || '', (run) => run.WorkflowName || 'Workflow'),
  ]);

  const filtered = computed(() => {
    const query = search.value.trim().toLowerCase();
    return runs.value.filter((run) => {
      if (labId.value && run.LaboratoryId !== labId.value) return false;
      if (workflowId.value && (run.WorkflowId || run.WorkflowName || '') !== workflowId.value) return false;
      if (!query) return true;
      return run.RunName.toLowerCase().includes(query) || run.LaboratoryName.toLowerCase().includes(query);
    });
  });

  const countLabel = computed(() => `${filtered.value.length} ${filtered.value.length === 1 ? 'run' : 'runs'}`);

  function uniqueOptions(
    items: SharedLaboratoryRun[],
    valueOf: (run: SharedLaboratoryRun) => string,
    labelOf: (run: SharedLaboratoryRun) => string,
  ): { label: string; value: string }[] {
    const seen = new Map<string, string>();
    for (const item of items) {
      const value = valueOf(item);
      if (!value || seen.has(value)) continue;
      seen.set(value, labelOf(item));
    }
    return [...seen.entries()]
      .map(([value, label]) => ({ value, label }))
      .sort((left, right) => left.label.localeCompare(right.label));
  }

  function sharedBecause(run: SharedLaboratoryRun): string {
    if (run.SharedThrough === 'everything') return 'Lab default';
    if (run.SharedThrough === 'workflow') return run.WorkflowName || 'This workflow';
    return 'This run';
  }

  function included(missing: boolean): string {
    return missing ? 'Missing' : 'Included';
  }
</script>

<template>
  <section aria-labelledby="shared-runs-heading">
    <h2 id="shared-runs-heading" class="sr-only">Shared by labs</h2>

    <div class="mb-3 flex flex-wrap items-end gap-3">
      <UButton class="shrink-0" :to="`/orgs/${orgId}/reports/new`">New report</UButton>
      <div class="w-80 max-w-full">
        <label :for="searchInputId" class="sr-only">Search run name or lab name</label>
        <UInput :id="searchInputId" v-model="search" placeholder="Search run name or lab name" />
      </div>
      <div class="w-56 max-w-full">
        <label class="mb-1 block text-xs text-gray-500" for="shared-runs-lab">Lab</label>
        <USelect
          id="shared-runs-lab"
          v-model="labId"
          :options="labOptions"
          value-attribute="value"
          option-attribute="label"
        />
      </div>
      <div class="w-56 max-w-full">
        <label class="mb-1 block text-xs text-gray-500" for="shared-runs-workflow">Workflow</label>
        <USelect
          id="shared-runs-workflow"
          v-model="workflowId"
          :options="workflowOptions"
          value-attribute="value"
          option-attribute="label"
        />
      </div>
      <p class="pb-2 text-sm text-gray-500" aria-live="polite">{{ countLabel }}</p>
    </div>

    <div class="overflow-hidden rounded-xl border border-gray-200 bg-white">
      <table class="w-full text-sm">
        <thead>
          <tr class="bg-[#efefef] text-left text-sm font-semibold text-black">
            <th class="p-3">Run</th>
            <th class="p-3">Lab</th>
            <th class="p-3">Workflow</th>
            <th class="p-3">Tree</th>
            <th class="p-3">Distance matrix</th>
            <th class="p-3">Shared because</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isLoading">
            <td colspan="6" class="p-6 text-center text-gray-400">Loading shared runs…</td>
          </tr>
          <tr v-else-if="runs.length === 0">
            <td colspan="6" class="p-6 text-center text-gray-500">
              Lab managers choose what is shared. No completed runs have been shared with you yet.
            </td>
          </tr>
          <tr v-else-if="filtered.length === 0">
            <td colspan="6" class="p-6 text-center text-gray-500">No runs match this search.</td>
          </tr>
          <tr v-for="run in filtered" :key="`${run.LaboratoryId}:${run.RunId}`" class="border-t border-gray-100">
            <td class="p-3 font-medium">{{ run.RunName }}</td>
            <td class="p-3">{{ run.LaboratoryName }}</td>
            <td class="p-3">{{ run.WorkflowName || '—' }}</td>
            <td class="p-3">{{ included(run.TreeMissing) }}</td>
            <td class="p-3">{{ included(run.DistanceMatrixMissing) }}</td>
            <td class="p-3">{{ sharedBecause(run) }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
