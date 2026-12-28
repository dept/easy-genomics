<script setup lang="ts">
  import {
    SharedLaboratoryRun,
    SharedLaboratoryRunResults,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
  import { saveAs } from 'file-saver';
  import { KeptCaseColumns } from '@FE/utils/case-line-list';
  import { ReviewedIsolate } from '@FE/utils/case-match';
  import { buildReportPdf, pdfColumns, reportPdfFilename } from '@FE/utils/report-pdf';
  import { idsForResultView, layoutNewick, matrixRows, sideBySideRows } from '@FE/utils/side-by-side';

  const props = defineProps<{
    runs: SharedLaboratoryRun[];
    lineList: KeptCaseColumns | null;
    reviewed: ReviewedIsolate[];
    resultsByRun: Record<string, SharedLaboratoryRunResults | null>;
    loading: boolean;
    activeRunKey?: string;
    selectedRowKeys?: string[];
  }>();

  const emit = defineEmits<{
    active: [key: string];
    selection: [keys: string[]];
    exported: [];
  }>();

  const currentKey = ref('');
  const tab = ref<'tree' | 'matrix'>('tree');
  const selected = ref<string[]>([]);
  const showOnly = ref(false);

  function runKey(run: SharedLaboratoryRun): string {
    return `${run.LaboratoryId}:${run.RunId}`;
  }

  const current = computed(() => props.runs.find((run) => runKey(run) === currentKey.value) ?? props.runs[0]);

  watch(
    () => props.runs.map((run) => runKey(run)).join('|'),
    () => {
      const previousKey = currentKey.value;
      const preferred = props.activeRunKey;
      // With no runs the key stays, so an opening project's active run is not replaced while its runs load.
      if (preferred && props.runs.some((run) => runKey(run) === preferred)) currentKey.value = preferred;
      else if (props.runs.length > 0 && !props.runs.some((run) => runKey(run) === currentKey.value)) {
        currentKey.value = props.runs[0] ? runKey(props.runs[0]) : '';
      }
      // The shown run was unticked. Its selection does not belong to the run shown now.
      if (previousKey && currentKey.value !== previousKey && currentKey.value !== preferred) {
        selected.value = [];
        showOnly.value = false;
        tab.value = firstAvailableTab();
        emit('selection', []);
        return;
      }
      selected.value = props.selectedRowKeys ? [...props.selectedRowKeys] : [];
      if (!props.selectedRowKeys?.length) showOnly.value = false;
    },
    { immediate: true },
  );

  watch(
    () => props.activeRunKey,
    (key) => {
      if (key && props.runs.some((run) => runKey(run) === key)) currentKey.value = key;
    },
  );

  watch(
    () => props.selectedRowKeys?.join('\n'),
    () => {
      if (props.selectedRowKeys) selected.value = [...props.selectedRowKeys];
    },
  );

  const loaded = computed(() => (current.value ? props.resultsByRun[runKey(current.value)] : undefined));

  function missingReason(kind: 'tree' | 'matrix'): string {
    if (!current.value || props.loading || loaded.value === undefined) return '';
    if (loaded.value === null)
      return kind === 'tree' ? 'The tree could not be read.' : 'The distance matrix could not be read.';
    if (kind === 'tree' && (loaded.value.TreeMissing || loaded.value.Trees.length === 0)) {
      return 'No tree was found in this run.';
    }
    if (kind === 'matrix' && (loaded.value.DistanceMatrixMissing || loaded.value.DistanceMatrices.length === 0)) {
      return 'No distance matrix was found in this run.';
    }
    return '';
  }

  const treeReason = computed(() => missingReason('tree'));
  const matrixReason = computed(() => missingReason('matrix'));

  function firstAvailableTab(): 'tree' | 'matrix' {
    return treeReason.value ? 'matrix' : 'tree';
  }

  watch(
    [treeReason, matrixReason],
    () => {
      const currentTabMissing = tab.value === 'tree' ? treeReason.value : matrixReason.value;
      if (currentTabMissing) tab.value = firstAvailableTab();
    },
    { immediate: true },
  );

  watch(currentKey, (key) => emit('active', key));

  const treeText = computed(() => (loaded.value ? (loaded.value.Trees[0]?.Contents ?? '') : ''));
  const layout = computed(() => (tab.value === 'tree' && treeText.value ? layoutNewick(treeText.value) : null));
  const matrix = computed(() => (loaded.value ? loaded.value.DistanceMatrices[0] : undefined));
  const matrixRowsInView = computed(() =>
    tab.value === 'matrix' && matrix.value ? matrixRows(matrix.value.RelativePath, matrix.value.Contents) : [],
  );

  const rows = computed(() => {
    if (!current.value || !loaded.value) return [];
    const ids = idsForResultView(tab.value, loaded.value);
    return sideBySideRows(current.value.RunId, ids, props.reviewed, props.lineList);
  });

  const visibleRows = computed(() =>
    showOnly.value ? rows.value.filter((row) => selected.value.includes(row.key)) : rows.value,
  );

  const matchedCount = computed(() => rows.value.filter((row) => row.matched).length);
  const unmatchedCount = computed(() => rows.value.length - matchedCount.value);
  const selectedIds = computed(
    () => new Set(rows.value.filter((row) => selected.value.includes(row.key)).map((row) => row.sampleId)),
  );

  function chooseRun(run: SharedLaboratoryRun) {
    currentKey.value = runKey(run);
    selected.value = [];
    showOnly.value = false;
    tab.value = firstAvailableTab();
    emit('selection', []);
  }

  function chooseTab(next: 'tree' | 'matrix') {
    if (next === 'tree' && treeReason.value) return;
    if (next === 'matrix' && matrixReason.value) return;
    tab.value = next;
    selected.value = [];
    showOnly.value = false;
    emit('selection', []);
  }

  function toggle(key: string) {
    selected.value = selected.value.includes(key)
      ? selected.value.filter((item) => item !== key)
      : [...selected.value, key];
    emit('selection', selected.value);
  }

  function clearSelection() {
    selected.value = [];
    showOnly.value = false;
    emit('selection', []);
  }

  const pdfTicked = ref<string[]>([]);
  const pdfIncluded = computed(() => pdfColumns(props.lineList, pdfTicked.value));
  const pdfLeftOut = computed(() =>
    (props.lineList?.headers ?? []).filter((header) => !pdfIncluded.value.includes(header)),
  );

  // A new file or a changed column use starts again with only the Case ID column in the PDF.
  watch(
    () => props.lineList,
    () => {
      pdfTicked.value = [];
    },
  );

  function isCaseIdColumn(header: string): boolean {
    return props.lineList?.uses[header] === 'caseId';
  }

  function togglePdfColumn(header: string) {
    pdfTicked.value = pdfTicked.value.includes(header)
      ? pdfTicked.value.filter((item) => item !== header)
      : [...pdfTicked.value, header];
  }

  const canExport = computed(() => Boolean(current.value && loaded.value && !props.loading));

  function exportPdf() {
    const run = current.value;
    if (!run || !loaded.value) return;
    const reasons = [
      ...new Set(
        visibleRows.value.flatMap((row) => {
          const reason = props.reviewed.find((item) => item.isolate.key === row.key)?.link?.reason;
          return reason ? [reason] : [];
        }),
      ),
    ];
    const bytes = buildReportPdf({
      runName: run.RunName,
      otherRunNames: props.runs.filter((item) => item.RunId !== run.RunId).map((item) => item.RunName),
      view: tab.value,
      matchedCount: matchedCount.value,
      unmatchedCount: unmatchedCount.value,
      headers: props.lineList?.headers ?? [],
      rows: visibleRows.value.map((row) => ({ sampleId: row.sampleId, cells: row.cells })),
      includedColumns: pdfIncluded.value,
      tree: tab.value === 'tree' ? layout.value : null,
      matrixLines:
        tab.value === 'matrix' && matrix.value
          ? matrix.value.Contents.split(/\r?\n/).filter((line) => line.trim() !== '')
          : [],
      highlightedIds: [...selectedIds.value],
      matchReasons: reasons,
      lineListLoadedAt: props.lineList?.loadedAt ?? null,
    });
    saveAs(new Blob([bytes], { type: 'application/pdf' }), reportPdfFilename(run.RunName));
    emit('exported');
  }
</script>

<template>
  <section aria-labelledby="side-by-side-heading" class="ph-no-capture mt-10">
    <h2 id="side-by-side-heading" class="text-base font-semibold">Side by side</h2>
    <p class="mt-1 max-w-2xl text-sm text-gray-500">
      One run at a time. The table lines up that run’s sample IDs with the case columns you kept.
    </p>

    <p v-if="props.runs.length === 0" class="mt-3 text-sm text-gray-600">
      Select a shared run to see it beside the case columns.
    </p>

    <template v-else-if="current">
      <p class="mt-3 text-sm text-gray-700">
        {{ matchedCount }} of {{ rows.length }} {{ tab === 'tree' ? 'tree tips' : 'matrix rows' }} matched.
        <a href="#case-matches-heading" class="font-medium underline">Check matches</a>
      </p>

      <div v-if="props.runs.length > 1" class="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Run">
        <button
          v-for="run in props.runs"
          :key="runKey(run)"
          type="button"
          role="tab"
          class="rounded-full border px-3 py-1 text-sm"
          :class="runKey(run) === runKey(current) ? 'border-black bg-black text-white' : 'border-gray-300 bg-white'"
          :aria-selected="runKey(run) === runKey(current)"
          @click="chooseRun(run)"
        >
          {{ run.RunName }}
        </button>
      </div>
      <p v-else class="mt-3 text-sm font-medium">{{ current.RunName }}</p>

      <div class="mt-3 flex flex-wrap gap-2" role="tablist" aria-label="Result">
        <button
          type="button"
          role="tab"
          class="rounded-md border px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          :class="tab === 'tree' ? 'border-black bg-black text-white' : 'border-gray-300 bg-white'"
          :aria-selected="tab === 'tree'"
          :disabled="Boolean(treeReason)"
          @click="chooseTab('tree')"
        >
          Tree
        </button>
        <button
          type="button"
          role="tab"
          class="rounded-md border px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          :class="tab === 'matrix' ? 'border-black bg-black text-white' : 'border-gray-300 bg-white'"
          :aria-selected="tab === 'matrix'"
          :disabled="Boolean(matrixReason)"
          @click="chooseTab('matrix')"
        >
          Distance matrix
        </button>
      </div>
      <p v-if="treeReason" class="mt-2 text-sm text-gray-600">Tree: {{ treeReason }}</p>
      <p v-if="matrixReason" class="mt-1 text-sm text-gray-600">Distance matrix: {{ matrixReason }}</p>
      <p v-else-if="props.loading" class="mt-2 text-sm text-gray-600">Reading the tree and distance matrix…</p>

      <div class="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          class="rounded-md border border-gray-300 bg-white px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="selected.length === 0"
          @click="showOnly = true"
        >
          Show only these
        </button>
        <button
          type="button"
          class="rounded-md border border-gray-300 bg-white px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="selected.length === 0 && !showOnly"
          @click="clearSelection"
        >
          Clear selection
        </button>
        <button
          type="button"
          class="rounded-md border border-gray-300 bg-white px-3 py-1 text-sm disabled:cursor-not-allowed disabled:opacity-50"
          :disabled="!canExport"
          @click="exportPdf"
        >
          Export PDF
        </button>
      </div>
      <fieldset v-if="props.lineList && props.lineList.headers.length > 0" class="mt-3">
        <legend class="text-sm font-medium">Columns in the PDF</legend>
        <div class="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          <label v-for="header in props.lineList.headers" :key="header" class="flex items-center gap-1 text-sm">
            <input
              type="checkbox"
              :checked="pdfIncluded.includes(header)"
              :disabled="isCaseIdColumn(header)"
              @change="togglePdfColumn(header)"
            />
            {{ header }}
            <span v-if="isCaseIdColumn(header)" class="text-gray-500">(Case ID, always included)</span>
          </label>
        </div>
        <p class="mt-1 text-sm text-gray-600">
          Case columns in the PDF: {{ pdfIncluded.join(', ') || 'none' }}. Left out:
          {{ pdfLeftOut.join(', ') || 'none' }}.
        </p>
      </fieldset>

      <div class="mt-4 flex flex-col gap-4 lg:flex-row">
        <div class="min-w-0 flex-1 overflow-auto rounded-xl border border-gray-200 bg-white p-3">
          <svg
            v-if="tab === 'tree' && layout"
            :viewBox="`0 0 ${layout.width} ${layout.height}`"
            :width="layout.width"
            :height="layout.height"
            role="img"
            :aria-label="`Tree for ${current.RunName}`"
          >
            <line
              v-for="(segment, index) in layout.segments"
              :key="index"
              :x1="segment.x1"
              :y1="segment.y1"
              :x2="segment.x2"
              :y2="segment.y2"
              stroke="#111827"
              stroke-width="1"
            />
            <g v-for="leaf in layout.leaves" :key="`${leaf.name}-${leaf.y}`">
              <rect
                v-if="selectedIds.has(leaf.name)"
                :x="leaf.x + 4"
                :y="leaf.y - 9"
                :width="Math.max(leaf.name.length * 7 + 8, 16)"
                height="18"
                fill="#fef3c7"
                rx="3"
              />
              <text :x="leaf.x + 8" :y="leaf.y + 4" font-size="12" fill="#111827">{{ leaf.name }}</text>
            </g>
          </svg>
          <p v-else-if="tab === 'tree' && !props.loading && loaded" class="text-sm text-gray-500">
            This tree could not be drawn.
          </p>
          <table v-else-if="tab === 'matrix' && matrix" class="font-mono text-xs">
            <tbody>
              <tr
                v-for="(line, index) in matrixRowsInView"
                :key="index"
                :class="selectedIds.has(line.sampleId) ? 'bg-amber-100' : ''"
              >
                <td
                  v-for="(value, column) in line.cells"
                  :key="column"
                  class="whitespace-nowrap px-2 py-1"
                  :class="column === 0 ? 'text-left' : 'text-right'"
                >
                  {{ value }}
                </td>
              </tr>
            </tbody>
          </table>
          <p v-else-if="tab === 'matrix' && !props.loading && loaded" class="text-sm text-gray-500">
            This distance matrix could not be shown.
          </p>
        </div>

        <div class="min-w-0 flex-1 overflow-auto rounded-xl border border-gray-200 bg-white">
          <table class="w-full text-sm">
            <thead>
              <tr class="bg-[#efefef] text-left text-sm font-semibold text-black">
                <th class="p-3"><span class="sr-only">Select</span></th>
                <th class="p-3">Lab sample ID</th>
                <th v-for="header in props.lineList?.headers ?? []" :key="header" class="p-3">{{ header }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-if="visibleRows.length === 0">
                <td :colspan="2 + (props.lineList?.headers.length ?? 0)" class="p-3 text-gray-500">
                  No sample IDs in this view.
                </td>
              </tr>
              <tr
                v-for="row in visibleRows"
                :key="row.key"
                class="border-t border-gray-100"
                :class="selected.includes(row.key) ? 'bg-amber-100' : ''"
              >
                <td class="p-3">
                  <input
                    type="checkbox"
                    :checked="selected.includes(row.key)"
                    :aria-label="`Select ${row.sampleId}`"
                    @change="toggle(row.key)"
                  />
                </td>
                <td class="p-3 font-medium">{{ row.sampleId }}</td>
                <td v-for="(value, index) in row.cells" :key="index" class="p-3">{{ value }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </template>
  </section>
</template>
