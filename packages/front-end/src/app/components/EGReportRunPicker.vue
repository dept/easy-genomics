<script setup lang="ts">
  import { SharedLaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';

  const props = defineProps<{
    orgId: string;
  }>();

  const { $api } = useNuxtApp();
  const runs = ref<SharedLaboratoryRun[]>([]);
  const isLoading = ref(true);
  const search = ref('');
  const searchInputId = useId();

  type LoadedFile = { relativePath: string; contents: string };
  type SelectedRun = {
    run: SharedLaboratoryRun;
    state: 'loading' | 'loaded' | 'failed';
    trees: LoadedFile[];
    matrices: LoadedFile[];
    treeMissing: boolean;
    distanceMatrixMissing: boolean;
  };

  const selected = ref<SelectedRun[]>([]);

  watch(
    () => props.orgId,
    () => {
      selected.value = [];
      void load();
    },
    { immediate: true },
  );

  async function load() {
    isLoading.value = true;
    search.value = '';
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

  const filtered = computed(() => {
    const query = search.value.trim().toLowerCase();
    if (!query) return runs.value;
    return runs.value.filter(
      (run) => run.RunName.toLowerCase().includes(query) || run.LaboratoryName.toLowerCase().includes(query),
    );
  });

  const countLabel = computed(
    () => `${selected.value.length} ${selected.value.length === 1 ? 'run' : 'runs'} selected`,
  );

  function runKey(run: SharedLaboratoryRun): string {
    return `${run.LaboratoryId}:${run.RunId}`;
  }

  function isSelected(run: SharedLaboratoryRun): boolean {
    return selected.value.some((item) => runKey(item.run) === runKey(run));
  }

  async function toggle(run: SharedLaboratoryRun) {
    if (isSelected(run)) {
      selected.value = selected.value.filter((item) => runKey(item.run) !== runKey(run));
      return;
    }

    selected.value = [
      ...selected.value,
      { run, state: 'loading', trees: [], matrices: [], treeMissing: true, distanceMatrixMissing: true },
    ];
    try {
      const results = await $api.labs.requestSharedLaboratoryRunResults(props.orgId, run.LaboratoryId, run.RunId);
      selected.value = selected.value.map((item) =>
        runKey(item.run) === runKey(run)
          ? {
              run,
              state: 'loaded',
              trees: results.Trees.map((file) => ({ relativePath: file.RelativePath, contents: file.Contents })),
              matrices: results.DistanceMatrices.map((file) => ({
                relativePath: file.RelativePath,
                contents: file.Contents,
              })),
              treeMissing: results.TreeMissing,
              distanceMatrixMissing: results.DistanceMatrixMissing,
            }
          : item,
      );
    } catch (error) {
      console.error(error);
      selected.value = selected.value.map((item) =>
        runKey(item.run) === runKey(run) ? { ...item, state: 'failed' } : item,
      );
      useToastStore().error(`Failed to load results for ${run.RunName}.`);
    }
  }

  function resultLabel(item: SelectedRun, missing: boolean): string {
    if (item.state === 'loading') return 'Loading';
    if (item.state === 'failed') return 'Could not load';
    return missing ? 'Missing' : 'Loaded';
  }
</script>

<template>
  <section aria-labelledby="report-run-picker-heading">
    <h2 id="report-run-picker-heading" class="sr-only">Choose shared runs</h2>
    <p class="mb-4 max-w-2xl text-sm text-gray-500">
      Each run keeps its own tree and distance matrix. Putting two runs on one tree is a separate analysis.
    </p>

    <p class="mb-3 text-sm text-gray-700" aria-live="polite">{{ countLabel }}</p>

    <ul v-if="selected.length" class="mb-4 max-w-3xl divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white">
      <li v-for="item in selected" :key="runKey(item.run)" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ item.run.RunName }}</p>
          <p class="text-xs text-gray-500">{{ item.run.LaboratoryName }}</p>
        </div>
        <p class="text-sm text-gray-600">
          Tree: {{ resultLabel(item, item.treeMissing) }}. Distance matrix:
          {{ resultLabel(item, item.distanceMatrixMissing) }}.
        </p>
      </li>
    </ul>

    <div class="mb-3 w-80 max-w-full">
      <label :for="searchInputId" class="sr-only">Search run name or lab name</label>
      <UInput :id="searchInputId" v-model="search" placeholder="Search run name or lab name" />
    </div>

    <div class="overflow-hidden rounded-xl border border-gray-200 bg-white">
      <table class="w-full text-sm">
        <thead>
          <tr class="bg-[#efefef] text-left text-sm font-semibold text-black">
            <th class="p-3">Select</th>
            <th class="p-3">Run</th>
            <th class="p-3">Lab</th>
            <th class="p-3">Workflow</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="isLoading">
            <td colspan="4" class="p-6 text-center text-gray-400">Loading shared runs…</td>
          </tr>
          <tr v-else-if="runs.length === 0">
            <td colspan="4" class="p-6 text-center text-gray-500">
              Lab managers choose what is shared. No completed runs have been shared with you yet.
            </td>
          </tr>
          <tr v-else-if="filtered.length === 0">
            <td colspan="4" class="p-6 text-center text-gray-500">No runs match this search.</td>
          </tr>
          <tr v-for="run in filtered" :key="runKey(run)" class="border-t border-gray-100">
            <td class="p-3">
              <input
                type="checkbox"
                :checked="isSelected(run)"
                :aria-label="`Select ${run.RunName}`"
                @change="toggle(run)"
              />
            </td>
            <td class="p-3 font-medium">{{ run.RunName }}</td>
            <td class="p-3">{{ run.LaboratoryName }}</td>
            <td class="p-3">{{ run.WorkflowName || '—' }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
