<script setup lang="ts">
  import { SharedLaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';

  const props = defineProps<{
    orgId: string;
    initialRunKeys?: string[];
  }>();

  const emit = defineEmits<{
    select: [runs: SharedLaboratoryRun[]];
    loaded: [runs: SharedLaboratoryRun[]];
  }>();

  const { $api } = useNuxtApp();
  const runs = ref<SharedLaboratoryRun[]>([]);
  const isLoading = ref(true);
  const search = ref('');
  const searchInputId = useId();

  type SelectedRun = {
    run: SharedLaboratoryRun;
    treeMissing: boolean;
    distanceMatrixMissing: boolean;
  };

  const selected = ref<SelectedRun[]>([]);

  watch(
    selected,
    () =>
      emit(
        'select',
        selected.value.map((item) => item.run),
      ),
    { deep: true, immediate: true },
  );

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
      // Only a successful load can tell which saved runs are no longer shared.
      emit('loaded', runs.value);
    } catch (error) {
      console.error(error);
      runs.value = [];
      useToastStore().error('Failed to load shared runs. Please refresh.');
    } finally {
      applyInitial();
      isLoading.value = false;
    }
  }

  function applyInitial() {
    if (!props.initialRunKeys) return;
    const wanted = new Set(props.initialRunKeys);
    selected.value = runs.value
      .filter((run) => wanted.has(runKey(run)))
      .map((run) => ({ run, treeMissing: run.TreeMissing, distanceMatrixMissing: run.DistanceMatrixMissing }));
  }

  watch(
    () => props.initialRunKeys?.join('|') ?? '',
    () => applyInitial(),
  );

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

  function toggle(run: SharedLaboratoryRun) {
    if (isSelected(run)) {
      selected.value = selected.value.filter((item) => runKey(item.run) !== runKey(run));
      return;
    }
    selected.value = [
      ...selected.value,
      { run, treeMissing: run.TreeMissing, distanceMatrixMissing: run.DistanceMatrixMissing },
    ];
  }

  function resultLabel(missing: boolean): string {
    return missing ? 'Missing' : 'Included';
  }
</script>

<template>
  <section aria-labelledby="report-run-picker-heading">
    <h2 id="report-run-picker-heading" class="sr-only">Choose shared runs</h2>
    <p class="mb-4 max-w-2xl text-sm text-gray-500">
      Each run keeps its own tree and distance matrix. Putting two runs on one tree is a separate analysis.
    </p>

    <p class="mb-3 text-sm text-gray-700" aria-live="polite">{{ countLabel }}</p>

    <ul
      v-if="selected.length"
      class="mb-4 max-w-3xl divide-y divide-gray-200 rounded-lg border border-gray-200 bg-white"
    >
      <li
        v-for="item in selected"
        :key="runKey(item.run)"
        class="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      >
        <div class="min-w-0">
          <p class="truncate text-sm font-medium">{{ item.run.RunName }}</p>
          <p class="text-xs text-gray-500">{{ item.run.LaboratoryName }}</p>
        </div>
        <p class="text-sm text-gray-600">
          Tree: {{ resultLabel(item.treeMissing) }}. Distance matrix: {{ resultLabel(item.distanceMatrixMissing) }}.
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
