<script setup lang="ts">
  import { ColumnUse, columnsKeptForLater, parseCaseLineList, ParsedCaseLineList } from '@FE/utils/case-line-list';

  const fileInputId = useId();
  const lineList = ref<(ParsedCaseLineList & { fileName: string; uses: Partial<Record<string, ColumnUse>> }) | null>(
    null,
  );
  const errorMessage = ref('');
  const roleOptions = [
    { label: 'Not shown', value: 'ignore' },
    { label: 'Case ID', value: 'caseId' },
    { label: 'Lab sample ID', value: 'labSampleId' },
    { label: 'Show later', value: 'keep' },
  ];

  const keptColumns = computed(() =>
    lineList.value ? columnsKeptForLater(lineList.value.headers, lineList.value.uses) : [],
  );

  function roleLabel(use: ColumnUse): string {
    if (use === 'caseId') return 'Case ID';
    if (use === 'labSampleId') return 'Lab sample ID';
    return 'Show later';
  }

  function firstValue(index: number): string {
    const value = lineList.value?.rows[0]?.[index] ?? '';
    return value === '' ? '—' : value;
  }

  function roleOf(header: string): string {
    return lineList.value?.uses[header] ?? 'ignore';
  }

  function setRole(header: string, role: string) {
    if (!lineList.value) return;
    const uses: Partial<Record<string, ColumnUse>> = { ...lineList.value.uses };
    if (role === 'caseId' || role === 'labSampleId') {
      for (const key of Object.keys(uses)) {
        if (uses[key] === role) delete uses[key];
      }
    }
    if (role === 'ignore') delete uses[header];
    else uses[header] = role as ColumnUse;
    lineList.value = { ...lineList.value, uses };
  }

  async function onFile(event: Event) {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    lineList.value = null;
    errorMessage.value = '';
    input.value = '';
    if (!file) return;

    try {
      const parsed = parseCaseLineList(file.name, await file.text());
      if ('error' in parsed) {
        errorMessage.value = parsed.error;
        return;
      }
      lineList.value = { ...parsed, fileName: file.name, uses: {} };
    } catch (error) {
      console.error(error);
      useToastStore().error('Could not read that file.');
    }
  }
</script>

<template>
  <section aria-labelledby="case-line-list-heading" class="mt-10">
    <h2 id="case-line-list-heading" class="text-base font-semibold">Case line list</h2>
    <p class="mt-1 max-w-2xl text-sm text-gray-500">
      The file stays in this browser. It is not sent to Easy Genomics. Save it as a CSV file.
    </p>

    <div class="mt-4">
      <label :for="fileInputId" class="mb-1 block text-sm font-medium">CSV file</label>
      <input
        :id="fileInputId"
        type="file"
        accept=".csv,.xlsx,text/csv"
        class="block text-sm"
        @change="onFile"
      />
    </div>

    <p v-if="errorMessage" class="mt-3 text-sm text-red-700" role="alert">{{ errorMessage }}</p>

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
        <span v-if="keptColumns.length === 0">No columns are kept for later steps.</span>
        <span v-else>
          Kept for later steps:
          {{ keptColumns.map((header) => `${roleLabel(lineList!.uses[header]!)} (${header})`).join(', ') }}.
        </span>
      </p>
    </div>
  </section>
</template>
