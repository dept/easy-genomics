<script setup lang="ts">
  import {
    SharedLaboratoryRun,
    SharedLaboratoryRunResults,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
  import { KeptCaseColumns } from '@FE/utils/case-line-list';
  import { matchSampleIds, ReviewedIsolate, sampleIdsFromSharedResults } from '@FE/utils/case-match';

  const props = defineProps<{
    runs: SharedLaboratoryRun[];
    lineList: KeptCaseColumns | null;
  }>();

  const emit = defineEmits<{
    review: [
      payload: {
        reviewed: ReviewedIsolate[];
        resultsByRun: Record<string, SharedLaboratoryRunResults | null>;
        loading: boolean;
      },
    ];
  }>();

  const { $api } = useNuxtApp();
  const loading = ref(false);
  const failedRunKeys = ref<string[]>([]);
  const sampleIds = ref<Record<string, string[]>>({});
  const resultsByRun = ref<Record<string, SharedLaboratoryRunResults | null>>({});
  const undoneKeys = ref<string[]>([]);
  const loadedByRun = new Map<string, { ids: string[]; results: SharedLaboratoryRunResults | null }>();
  const readsInFlight = new Map<string, Promise<{ ids: string[]; results: SharedLaboratoryRunResults | null }>>();
  let requestId = 0;

  function runKey(run: SharedLaboratoryRun): string {
    return `${run.LaboratoryId}:${run.RunId}`;
  }

  function readRun(run: SharedLaboratoryRun): Promise<{ ids: string[]; results: SharedLaboratoryRunResults | null }> {
    const key = runKey(run);
    const cached = loadedByRun.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = readsInFlight.get(key);
    if (pending) return pending;
    const read = (async () => {
      try {
        const results = await $api.labs.requestSharedLaboratoryRunResults(
          run.OrganizationId,
          run.LaboratoryId,
          run.RunId,
        );
        const loaded = { ids: sampleIdsFromSharedResults(results), results };
        loadedByRun.set(key, loaded);
        failedRunKeys.value = failedRunKeys.value.filter((failed) => failed !== key);
        return loaded;
      } catch (error) {
        console.error(error);
        failedRunKeys.value = [...new Set([...failedRunKeys.value, key])];
        useToastStore().error(`Could not read sample IDs for ${run.RunName}.`);
        return { ids: [], results: null };
      } finally {
        readsInFlight.delete(key);
      }
    })();
    readsInFlight.set(key, read);
    return read;
  }

  watch(
    () => props.runs.map((run) => runKey(run)).join('|'),
    async () => {
      const id = ++requestId;
      const runs = [...props.runs];
      if (runs.some((run) => !loadedByRun.has(runKey(run)))) loading.value = true;
      const entries = await Promise.all(runs.map(async (run) => [runKey(run), await readRun(run)] as const));
      if (id !== requestId) return;
      const ids: Record<string, string[]> = {};
      const results: Record<string, SharedLaboratoryRunResults | null> = {};
      for (const [key, loaded] of entries) {
        ids[key] = loaded.ids;
        results[key] = loaded.results;
      }
      sampleIds.value = ids;
      resultsByRun.value = results;
      loading.value = false;
    },
    { immediate: true },
  );

  watch(
    () => props.lineList?.fileName ?? '',
    () => {
      undoneKeys.value = [];
    },
  );

  const hasCaseId = computed(
    () => props.lineList?.headers.some((header) => props.lineList?.uses[header] === 'caseId') ?? false,
  );

  const linked = computed((): ReviewedIsolate[] => {
    if (!hasCaseId.value || !props.lineList) return [];
    const isolates = props.runs.flatMap((run) =>
      (sampleIds.value[runKey(run)] ?? []).map((sampleId) => ({
        runId: run.RunId,
        runName: run.RunName,
        sampleId,
      })),
    );
    return matchSampleIds(isolates, props.lineList, []);
  });

  const reviewed = computed(() => {
    if (undoneKeys.value.length === 0) return linked.value;
    const undone = new Set(undoneKeys.value);
    return linked.value.map((item) =>
      undone.has(item.isolate.key) ? { isolate: item.isolate, ambiguous: false } : item,
    );
  });

  const matched = computed(() => reviewed.value.filter((item) => item.link));
  const unmatched = computed(() => reviewed.value.filter((item) => !item.link));

  const runsWithoutIds = computed(() =>
    props.runs.filter(
      (run) =>
        !loading.value &&
        (sampleIds.value[runKey(run)] ?? []).length === 0 &&
        !failedRunKeys.value.includes(runKey(run)),
    ),
  );

  function undo(key: string) {
    if (undoneKeys.value.includes(key)) return;
    undoneKeys.value = [...undoneKeys.value, key];
  }

  watch(
    () => ({ reviewed: reviewed.value, resultsByRun: resultsByRun.value, loading: loading.value }),
    (payload) => emit('review', payload),
    { deep: true, immediate: true },
  );
</script>

<template>
  <section aria-labelledby="case-matches-heading" class="ph-no-capture mt-10">
    <h2 id="case-matches-heading" class="text-base font-semibold">Check matches</h2>
    <p class="mt-1 max-w-2xl text-sm text-gray-500">
      A sample ID links when it equals a case ID, or that case's Lab sample ID. This check stays in this browser.
    </p>

    <p v-if="props.runs.length === 0" class="mt-3 text-sm text-gray-600">Select a shared run to match its sample IDs.</p>
    <p v-else-if="!props.lineList" class="mt-3 text-sm text-gray-600">Add a case line list to match sample IDs.</p>
    <p v-else-if="!hasCaseId" class="mt-3 text-sm text-gray-600">Choose a Case ID column before matching.</p>
    <p v-else-if="loading" class="mt-3 text-sm text-gray-600">Reading sample IDs…</p>

    <template v-else>
      <p v-for="run in runsWithoutIds" :key="run.RunId" class="text-alert-danger-dark mt-3 text-sm">
        No sample IDs were found in {{ run.RunName }}'s tree or distance matrix.
      </p>
      <p class="mt-3 text-sm text-gray-700" aria-live="polite">
        {{ matched.length }} matched. {{ unmatched.length }} unmatched.
      </p>

      <h3 class="mb-2 mt-4 text-sm font-semibold">Matched</h3>
      <div class="max-w-3xl overflow-hidden rounded-xl border border-gray-200 bg-white">
        <table class="w-full text-sm">
          <thead>
            <tr class="bg-[#efefef] text-left text-sm font-semibold text-black">
              <th class="p-3">Sample</th>
              <th class="p-3">Run</th>
              <th class="p-3">Case</th>
              <th class="p-3">Linked by</th>
              <th class="p-3"><span class="sr-only">Undo</span></th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="matched.length === 0">
              <td colspan="5" class="p-3 text-gray-500">No isolates matched.</td>
            </tr>
            <tr v-for="item in matched" :key="item.isolate.key" class="border-t border-gray-100">
              <td class="p-3 font-medium">{{ item.isolate.sampleId }}</td>
              <td class="p-3">{{ item.isolate.runName }}</td>
              <td class="p-3">{{ item.link?.caseId || '—' }}</td>
              <td class="p-3">{{ item.link?.reason }}</td>
              <td class="p-3 text-right">
                <button type="button" class="text-sm font-medium underline" @click="undo(item.isolate.key)">
                  Undo
                </button>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <h3 class="mb-2 mt-6 text-sm font-semibold">Unmatched</h3>
      <div class="max-w-3xl overflow-hidden rounded-xl border border-gray-200 bg-white">
        <table class="w-full text-sm">
          <thead>
            <tr class="bg-[#efefef] text-left text-sm font-semibold text-black">
              <th class="p-3">Sample</th>
              <th class="p-3">Run</th>
              <th class="p-3">Note</th>
            </tr>
          </thead>
          <tbody>
            <tr v-if="unmatched.length === 0">
              <td colspan="3" class="p-3 text-gray-500">No unmatched isolates.</td>
            </tr>
            <tr v-for="item in unmatched" :key="item.isolate.key" class="border-t border-gray-100">
              <td class="p-3 font-medium">{{ item.isolate.sampleId }}</td>
              <td class="p-3">{{ item.isolate.runName }}</td>
              <td class="p-3 text-gray-600">{{ item.ambiguous ? 'More than one case' : '' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
