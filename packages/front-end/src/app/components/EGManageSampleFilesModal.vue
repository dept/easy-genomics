<script setup lang="ts">
  import type { LaboratorySample } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/samples';
  import EGDialog from '@FE/components/EGDialog.vue';
  import { useDataCollectionsStore, useToastStore, useUiStore } from '@FE/stores';
  import { ButtonVariantEnum } from '@FE/types/buttons';

  const props = defineProps<{
    modelValue: boolean;
    labId: string;
    sample: LaboratorySample | null;
  }>();

  const emit = defineEmits<{
    'update:modelValue': [value: boolean];
    saved: [];
  }>();

  const dataCollectionsStore = useDataCollectionsStore();
  const toast = useToastStore();
  const uiStore = useUiStore();

  const files = ref<Array<{ Bucket: string; Key: string }>>([]);
  const selectedKeys = ref<string[]>([]);
  const loading = ref(false);
  const isRemoveDialogOpen = ref(false);

  const busy = computed(() => uiStore.isRequestPending('dataCollectionsMutate') || loading.value);
  const canRemove = computed(() => selectedKeys.value.length > 0 && !busy.value);

  const removePrimaryMessage = computed(() => {
    const n = selectedKeys.value.length;
    return `Remove ${n} file${n === 1 ? '' : 's'} from this sample?`;
  });

  const removeSecondaryMessage =
    'This unlinks the files from the sample. Files that no longer belong to any sample may be deleted by the nightly retention sweep and cannot be recovered (bucket versioning is off). A file stays only when that file itself has the Permanent tag or a run is still using it.';

  watch(
    () => props.modelValue,
    async (open) => {
      if (!open) {
        files.value = [];
        selectedKeys.value = [];
        isRemoveDialogOpen.value = false;
        return;
      }
      await loadFiles();
    },
  );

  function fileName(key: string): string {
    return key.split('/').pop() ?? key;
  }

  function close(): void {
    emit('update:modelValue', false);
  }

  function toggleKey(key: string): void {
    const next = new Set(selectedKeys.value);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    selectedKeys.value = [...next];
  }

  function toggleAll(checked: boolean): void {
    selectedKeys.value = checked ? files.value.map((f) => f.Key) : [];
  }

  async function loadFiles(): Promise<void> {
    if (!props.sample) return;
    loading.value = true;
    try {
      const listed = await dataCollectionsStore.listSampleFiles(props.labId, props.sample.SampleId);
      files.value = listed ?? [];
      selectedKeys.value = [];
    } finally {
      loading.value = false;
    }
  }

  function openRemoveDialog(): void {
    if (!canRemove.value) return;
    isRemoveDialogOpen.value = true;
  }

  async function confirmRemove(): Promise<void> {
    const sample = props.sample;
    if (!sample || !selectedKeys.value.length) return;

    const selected = new Set(selectedKeys.value);
    const keysByBucket = new Map<string, string[]>();
    for (const file of files.value) {
      if (!selected.has(file.Key) || !file.Bucket) continue;
      const keys = keysByBucket.get(file.Bucket) ?? [];
      keys.push(file.Key);
      keysByBucket.set(file.Bucket, keys);
    }

    uiStore.setRequestPending('dataCollectionsMutate');
    let removed = 0;
    try {
      for (const [s3Bucket, keys] of keysByBucket) {
        const ok = await dataCollectionsStore.removeFilesFromSample({
          labId: props.labId,
          s3Bucket,
          sampleId: sample.SampleId,
          keys,
        });
        if (!ok) break;
        removed += keys.length;
      }
      if (removed === 0) return;
      toast.success(`Removed ${removed} file(s) from ${sample.Name}.`);
      isRemoveDialogOpen.value = false;
      emit('saved');
      await loadFiles();
      if (!files.value.length) close();
    } finally {
      uiStore.setRequestComplete('dataCollectionsMutate');
    }
  }
</script>

<template>
  <UModal :model-value="modelValue" @update:model-value="emit('update:modelValue', $event)">
    <UCard>
      <template #header>
        <div class="flex items-center justify-between gap-3">
          <h3 class="text-base font-semibold">
            Manage files{{ sample ? ` — ${sample.Name}` : '' }}
          </h3>
          <UButton color="gray" variant="ghost" icon="i-heroicons-x-mark-20-solid" @click="close" />
        </div>
      </template>

      <div class="space-y-3">
        <p class="text-muted text-sm">
          Removing files unlinks them from this sample. The nightly retention sweep may then delete unprotected files.
        </p>

        <div v-if="loading" class="text-muted py-6 text-center text-sm">Loading files…</div>
        <div v-else-if="!files.length" class="text-muted py-6 text-center text-sm">No files in this sample.</div>
        <div v-else class="max-h-72 space-y-2 overflow-y-auto">
          <label class="flex items-center gap-2 text-sm">
            <UCheckbox
              :model-value="selectedKeys.length > 0 && selectedKeys.length === files.length"
              :indeterminate="selectedKeys.length > 0 && selectedKeys.length < files.length"
              label="Select all"
              @update:model-value="toggleAll(!!$event)"
            />
          </label>
          <label
            v-for="file in files"
            :key="file.Key"
            class="hover:bg-gray-50 flex cursor-pointer items-start gap-2 rounded-md px-1 py-1.5 text-sm"
          >
            <UCheckbox
              :model-value="selectedKeys.includes(file.Key)"
              :label="`Select ${fileName(file.Key)}`"
              :ui="{ label: 'sr-only' }"
              @update:model-value="toggleKey(file.Key)"
            />
            <span class="min-w-0 break-all font-mono text-xs text-gray-700">{{ fileName(file.Key) }}</span>
          </label>
        </div>
      </div>

      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton variant="ghost" @click="close">Close</UButton>
          <UButton
            :disabled="!canRemove"
            :loading="uiStore.isRequestPending('dataCollectionsMutate')"
            @click="openRemoveDialog"
          >
            Remove from sample
          </UButton>
        </div>
      </template>
    </UCard>
  </UModal>

  <EGDialog
    v-model="isRemoveDialogOpen"
    action-label="Remove files"
    :action-variant="ButtonVariantEnum.enum.destructive"
    cancel-label="Cancel"
    :cancel-variant="ButtonVariantEnum.enum.secondary"
    :primary-message="removePrimaryMessage"
    :secondary-message="removeSecondaryMessage"
    :loading="uiStore.isRequestPending('dataCollectionsMutate')"
    :buttons-disabled="uiStore.isRequestPending('dataCollectionsMutate')"
    @action-triggered="confirmRemove"
  />
</template>
