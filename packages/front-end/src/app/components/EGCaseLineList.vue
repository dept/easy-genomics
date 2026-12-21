<script setup lang="ts">
  import {
    assignColumnUse,
    ColumnUse,
    decodeCaseLineListBytes,
    KeptCaseColumns,
    parseCaseLineList,
    rowsKeptForLater,
  } from '@FE/utils/case-line-list';
  import { SavedLineList } from '@FE/utils/report-project';

  const props = defineProps<{
    saved?: SavedLineList | null;
    /** Changes each time a project is opened, so a project without a line list clears the current one. */
    restoreToken?: number;
  }>();

  const emit = defineEmits<{
    change: [list: KeptCaseColumns | null];
    source: [list: SavedLineList | null];
  }>();

  const fileInputId = useId();
  // Full table so a column's use can still be changed on this screen. Later steps read `kept`.
  const sourceRows = shallowRef<string[][]>([]);
  const lineList = ref<{
    fileName: string;
    headers: string[];
    firstRow: string[];
    uses: Partial<Record<string, ColumnUse>>;
    loadedAt: string;
  } | null>(null);
  const errorMessage = ref('');
  const roleOptions = [
    { label: 'Not shown', value: 'ignore' },
    { label: 'Case ID', value: 'caseId' },
    { label: 'Lab sample ID', value: 'labSampleId' },
    { label: 'Show later', value: 'keep' },
  ];

  const kept = computed(() =>
    lineList.value
      ? rowsKeptForLater(lineList.value.headers, sourceRows.value, lineList.value.uses)
      : { headers: [], rows: [] },
  );

  watch(
    kept,
    () => {
      if (!lineList.value) {
        emit('change', null);
        emit('source', null);
        return;
      }
      emit('change', {
        fileName: lineList.value.fileName,
        headers: kept.value.headers,
        rows: kept.value.rows,
        uses: lineList.value.uses,
        loadedAt: lineList.value.loadedAt,
      });
      emit('source', {
        fileName: lineList.value.fileName,
        headers: lineList.value.headers,
        rows: sourceRows.value.map((row) => [...row]),
        uses: lineList.value.uses,
        loadedAt: lineList.value.loadedAt,
      });
    },
    { immediate: true },
  );

  watch(
    () => props.restoreToken,
    () => {
      const saved = props.saved;
      errorMessage.value = '';
      if (!saved) {
        sourceRows.value = [];
        lineList.value = null;
        return;
      }
      sourceRows.value = saved.rows.map((row) => [...row]);
      lineList.value = {
        fileName: saved.fileName,
        headers: [...saved.headers],
        firstRow: saved.rows[0] ? [...saved.rows[0]] : [],
        uses: { ...saved.uses },
        loadedAt: saved.loadedAt ?? new Date().toISOString(),
      };
    },
    { immediate: true },
  );

  function roleLabel(use: ColumnUse): string {
    if (use === 'caseId') return 'Case ID';
    if (use === 'labSampleId') return 'Lab sample ID';
    return 'Show later';
  }

  function firstValue(index: number): string {
    const value = lineList.value?.firstRow[index] ?? '';
    return value === '' ? '—' : value;
  }

  function roleOf(header: string): string {
    const uses = lineList.value?.uses;
    if (!uses || !Object.hasOwn(uses, header)) return 'ignore';
    return uses[header] ?? 'ignore';
  }

  function setRole(header: string, role: string) {
    if (!lineList.value) return;
    lineList.value = { ...lineList.value, uses: assignColumnUse(lineList.value.uses, header, role) };
  }

  async function onFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    lineList.value = null;
    sourceRows.value = [];
    errorMessage.value = '';
    input.value = '';
    if (!file) return;

    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const parsed = parseCaseLineList(file.name, decodeCaseLineListBytes(bytes));
      if ('error' in parsed) {
        errorMessage.value = parsed.error;
        return;
      }
      sourceRows.value = parsed.rows;
      lineList.value = {
        fileName: file.name,
        headers: parsed.headers,
        firstRow: parsed.rows[0] ?? [],
        uses: {},
        loadedAt: new Date().toISOString(),
      };
    } catch (error) {
      console.error(error);
      useToastStore().error('Could not read that file.');
    }
  }
</script>

<template>
  <section aria-labelledby="case-line-list-heading" class="ph-no-capture mt-10">
    <h2 id="case-line-list-heading" class="text-base font-semibold">Case line list</h2>
    <p class="mt-1 max-w-2xl text-sm text-gray-500">
      The file stays in this browser. It is not sent to Easy Genomics. Save it as a CSV file.
    </p>

    <div class="mt-4">
      <label :for="fileInputId" class="mb-1 block text-sm font-medium">CSV file</label>
      <input :id="fileInputId" type="file" accept=".csv,.xlsx,text/csv" class="block text-sm" @change="onFile" />
    </div>

    <p v-if="errorMessage" class="text-alert-danger-dark mt-3 text-sm" role="alert">{{ errorMessage }}</p>

    <div v-if="lineList" class="mt-4 max-w-3xl">
      <p class="mb-2 text-sm text-gray-600">{{ lineList.fileName }}</p>
      <div class="overflow-hidden rounded-xl border border-gray-200 bg-white">
        <table class="w-full text-sm">
          <thead>
            <tr class="bg-[#efefef] text-left text-sm font-semibold text-black">
              <th class="p-3">Column</th>
              <th class="p-3">First value</th>
              <th class="p-3">Use</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="(header, index) in lineList.headers" :key="header" class="border-t border-gray-100">
              <td class="p-3 font-medium">{{ header }}</td>
              <td class="p-3">{{ firstValue(index) }}</td>
              <td class="p-3">
                <USelect
                  :model-value="roleOf(header)"
                  :options="roleOptions"
                  value-attribute="value"
                  option-attribute="label"
                  :aria-label="`Use for ${header}`"
                  @update:model-value="setRole(header, String($event ?? 'ignore'))"
                />
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p class="mt-3 text-sm text-gray-600">
        <span v-if="kept.headers.length === 0">No columns are kept for later steps.</span>
        <span v-else>
          Kept for later steps:
          {{ kept.headers.map((header) => `${roleLabel(lineList!.uses[header]!)} (${header})`).join(', ') }}.
        </span>
      </p>
    </div>
  </section>
</template>
