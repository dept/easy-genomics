<script setup lang="ts">
  import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import {
    draftToRunLimits,
    formatRunLimit,
    runLimitsDraftError,
    runLimitsToDraft,
    type RunLimitField,
    type RunLimitsDraft,
  } from '@FE/utils/usage-limits-form';
  import { workflowsWithLimitsText } from '@FE/utils/workflow-limits-form';

  const props = withDefaults(
    defineProps<{
      orgId: string;
      headingId?: string;
    }>(),
    {
      headingId: 'usage-limits-heading',
    },
  );

  const labsStore = useLabsStore();

  const isLoading = ref(true);
  const isSaving = ref(false);
  const editingLabId = ref<string | null>(null);
  const draft = ref<RunLimitsDraft>(runLimitsToDraft(undefined));
  const savedLabId = ref<string | null>(null);
  const expandedLabIds = ref<Set<string>>(new Set());
  const workflowLoadStates = ref<Record<string, 'loading' | 'loaded' | 'failed'>>({});

  const LIMIT_COLUMNS: { field: RunLimitField; kind: 'usd' | 'count'; label: string }[] = [
    { field: 'CostWarnAboveUsd', kind: 'usd', label: 'Cost warn above' },
    { field: 'CostBlockAboveUsd', kind: 'usd', label: 'Cost block above' },
    { field: 'SamplesWarnAbove', kind: 'count', label: 'Samples warn above' },
    { field: 'SamplesBlockAbove', kind: 'count', label: 'Samples block above' },
  ];

  const labs = computed<Laboratory[]>(() =>
    [...labsStore.labsForOrg(props.orgId)].sort((labA, labB) => labA.Name.localeCompare(labB.Name)),
  );
  const draftError = computed(() => (editingLabId.value ? runLimitsDraftError(draft.value) : null));

  // The store is persisted, so always fetch: a stale localStorage copy must not be what the admin edits.
  onMounted(async () => {
    isLoading.value = true;
    await labsStore.loadLabsForOrg(props.orgId);
    isLoading.value = false;
  });

  function startEdit(lab: Laboratory) {
    savedLabId.value = null;
    draft.value = runLimitsToDraft(lab.RunLimits);
    editingLabId.value = lab.LaboratoryId;
  }

  function cancelEdit() {
    editingLabId.value = null;
    draft.value = runLimitsToDraft(undefined);
  }

  async function save() {
    const labId = editingLabId.value;
    if (!labId || draftError.value) return;

    isSaving.value = true;
    const saved = await labsStore.updateRunLimits(labId, draftToRunLimits(draft.value));
    isSaving.value = false;

    if (saved) {
      editingLabId.value = null;
      savedLabId.value = labId;
    }
  }

  async function loadWorkflows(labId: string) {
    workflowLoadStates.value[labId] = 'loading';
    const loaded = await labsStore.loadWorkflowCostRows(labId);
    workflowLoadStates.value[labId] = loaded ? 'loaded' : 'failed';
  }

  // Loading on first expand keeps the page to one request; a failed load is retried on the next expand.
  function toggleWorkflows(labId: string) {
    if (expandedLabIds.value.has(labId)) {
      expandedLabIds.value.delete(labId);
      return;
    }
    expandedLabIds.value.add(labId);
    const loadState = workflowLoadStates.value[labId];
    if (loadState !== 'loaded' && loadState !== 'loading') {
      loadWorkflows(labId);
    }
  }

  function setDraftField(field: RunLimitField, value: unknown) {
    draft.value[field] = String(value ?? '');
  }
</script>

<template>
  <div :aria-busy="isLoading || isSaving" class="flex flex-col gap-6">
    <EGText :id="props.headingId" tag="h3" class="sr-only">Usage limits</EGText>

    <section class="border-background-dark-grey rounded-xl border bg-white p-6" aria-label="Limits by lab">
      <div v-if="isLoading" class="flex justify-center py-10">
        <EGLoadingSpinner />
      </div>

      <p v-else-if="labs.length === 0" class="text-muted py-6 text-sm">There are no labs in this organization yet.</p>

      <template v-else>
        <div class="overflow-x-auto">
          <table class="w-full table-fixed text-sm">
            <colgroup>
              <col class="w-[28%]" />
              <col class="w-[12%]" />
              <col class="w-[12%]" />
              <col class="w-[12%]" />
              <col class="w-[12%]" />
              <col class="w-[16%]" />
            </colgroup>
            <thead class="text-muted text-xs">
              <tr>
                <th scope="col" rowspan="2" class="px-3 py-2 text-left font-semibold">Lab</th>
                <th scope="colgroup" colspan="2" class="px-3 pt-2 text-left font-semibold">
                  <span class="inline-flex items-center gap-1">
                    Estimated cost per run
                    <UTooltip :delay-duration="0" :ui="{ base: 'h-auto w-auto max-w-sm whitespace-normal text-left' }">
                      <template #text>
                        <p>
                          Checked against the run's estimate. A workflow needs a few finished runs in a lab before it
                          has one, so until then only sample limits apply.
                        </p>
                      </template>
                      <button type="button" aria-label="About estimated cost" class="inline-flex">
                        <UIcon name="i-heroicons-information-circle" class="text-muted h-4 w-4 shrink-0" />
                      </button>
                    </UTooltip>
                  </span>
                </th>
                <th scope="colgroup" colspan="2" class="px-3 pt-2 text-left font-semibold">Samples per run</th>
                <th scope="col" rowspan="2" class="px-3 py-2"><span class="sr-only">Actions</span></th>
              </tr>
              <tr>
                <th scope="col" class="px-3 pb-2 text-left font-normal">Warn above</th>
                <th scope="col" class="px-3 pb-2 text-left font-normal">Block above</th>
                <th scope="col" class="px-3 pb-2 text-left font-normal">Warn above</th>
                <th scope="col" class="px-3 pb-2 text-left font-normal">Block above</th>
              </tr>
            </thead>

            <tbody>
              <template v-for="lab in labs" :key="lab.LaboratoryId">
                <tr class="border-background-dark-grey border-t">
                  <th scope="row" class="px-3 py-3 text-left font-medium">
                    <span class="inline-flex items-center gap-2">
                      <button
                        type="button"
                        class="inline-flex"
                        :aria-expanded="expandedLabIds.has(lab.LaboratoryId)"
                        :aria-controls="`workflow-limits-${lab.LaboratoryId}`"
                        :aria-label="
                          expandedLabIds.has(lab.LaboratoryId)
                            ? `Hide workflows for ${lab.Name}`
                            : `Show workflows for ${lab.Name}`
                        "
                        @click="toggleWorkflows(lab.LaboratoryId)"
                      >
                        <UIcon
                          name="i-heroicons-chevron-right"
                          class="text-muted h-4 w-4 shrink-0 transition-transform"
                          :class="{ 'rotate-90': expandedLabIds.has(lab.LaboratoryId) }"
                          aria-hidden="true"
                        />
                      </button>
                      {{ lab.Name }}
                      <span
                        v-if="savedLabId === lab.LaboratoryId"
                        class="bg-alert-success-muted text-alert-success-text rounded-full px-2 py-0.5 text-xs"
                      >
                        Saved
                      </span>
                    </span>
                    <span v-if="workflowsWithLimitsText(lab)" class="text-muted mt-0.5 block pl-6 text-xs font-normal">
                      {{ workflowsWithLimitsText(lab) }}
                    </span>
                  </th>

                  <template v-if="editingLabId === lab.LaboratoryId">
                    <td v-for="column in LIMIT_COLUMNS" :key="column.field" class="px-3 py-2">
                      <UInput
                        class="w-full min-w-0"
                        type="text"
                        :inputmode="column.kind === 'usd' ? 'decimal' : 'numeric'"
                        autocomplete="off"
                        placeholder="Not set"
                        :aria-label="column.label"
                        :aria-invalid="draftError?.field === column.field"
                        :aria-describedby="`lab-limit-error-${lab.LaboratoryId}`"
                        :model-value="draft[column.field]"
                        :color="draftError?.field === column.field ? 'red' : undefined"
                        @update:model-value="(value: unknown) => setDraftField(column.field, value)"
                      >
                        <template v-if="column.kind === 'usd'" #leading>
                          <span class="text-muted text-xs">US$</span>
                        </template>
                      </UInput>
                    </td>
                    <td class="whitespace-nowrap px-3 py-2">
                      <div class="flex justify-end gap-2">
                        <EGButton
                          u-button-type="button"
                          size="sm"
                          variant="secondary"
                          label="Cancel"
                          :disabled="isSaving"
                          @click="cancelEdit"
                        />
                        <EGButton
                          u-button-type="button"
                          size="sm"
                          label="Save"
                          :disabled="!!draftError || isSaving"
                          :loading="isSaving"
                          @click="save"
                        />
                      </div>
                    </td>
                  </template>

                  <template v-else>
                    <td
                      v-for="column in LIMIT_COLUMNS"
                      :key="column.field"
                      class="px-3 py-3 text-left"
                      :class="{ 'text-muted': lab.RunLimits?.[column.field] === undefined }"
                    >
                      {{ formatRunLimit(lab.RunLimits?.[column.field], column.kind) }}
                    </td>
                    <td class="px-3 py-3">
                      <div class="flex justify-end">
                        <EGButton
                          u-button-type="button"
                          size="sm"
                          variant="secondary"
                          label="Edit"
                          :aria-label="`Edit limits for ${lab.Name}`"
                          :disabled="editingLabId !== null || isSaving"
                          @click="startEdit(lab)"
                        />
                      </div>
                    </td>
                  </template>
                </tr>
                <!-- Rendered for the whole edit so the live region exists before its message does. -->
                <tr v-if="editingLabId === lab.LaboratoryId">
                  <td colspan="6" class="p-0">
                    <p
                      :id="`lab-limit-error-${lab.LaboratoryId}`"
                      aria-live="polite"
                      class="text-alert-danger px-3 text-sm"
                      :class="{ 'pb-2': draftError }"
                    >
                      {{ draftError?.message ?? '' }}
                    </p>
                  </td>
                </tr>
                <tr v-if="expandedLabIds.has(lab.LaboratoryId)" :id="`workflow-limits-${lab.LaboratoryId}`">
                  <td colspan="6" class="p-0">
                    <EGUsageLimitsWorkflowPanel
                      :lab="lab"
                      :load-state="workflowLoadStates[lab.LaboratoryId] ?? 'loading'"
                      :disabled="editingLabId === lab.LaboratoryId"
                      @retry="loadWorkflows(lab.LaboratoryId)"
                    />
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </template>
    </section>
  </div>
</template>
