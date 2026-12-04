<script setup lang="ts">
  import {
    LABORATORY_RESULTS_DESTINATIONS_LIMIT,
    LaboratoryResultsDestinationSchema,
  } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory';
  import { LaboratoryResultsDestination } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import { ButtonSizeEnum, ButtonVariantEnum } from '@FE/types/buttons';

  const props = defineProps<{
    modelValue?: LaboratoryResultsDestination[];
    disabled?: boolean;
  }>();

  const emit = defineEmits<{
    'update:modelValue': [value: LaboratoryResultsDestination[]];
  }>();

  const destinations = computed(() => props.modelValue ?? []);
  /** Row being edited; `destinations.length` while adding a new one. */
  const editingIndex = ref<number | null>(null);
  const draft = reactive({ Name: '', Uri: '' });
  const errors = reactive<{ Name?: string; Uri?: string }>({});
  const nameInputId = useId();
  const uriInputId = useId();

  const isAdding = computed(() => editingIndex.value === destinations.value.length);
  const rowIndexes = computed(() => [...Array(destinations.value.length + (isAdding.value ? 1 : 0)).keys()]);
  const canAdd = computed(
    () =>
      !props.disabled &&
      editingIndex.value === null &&
      destinations.value.length < LABORATORY_RESULTS_DESTINATIONS_LIMIT,
  );

  function startEditing(index: number) {
    draft.Name = destinations.value[index]?.Name ?? '';
    draft.Uri = destinations.value[index]?.Uri ?? '';
    errors.Name = undefined;
    errors.Uri = undefined;
    editingIndex.value = index;
  }

  function saveDraft() {
    const result = LaboratoryResultsDestinationSchema.safeParse(draft);
    errors.Name = undefined;
    errors.Uri = undefined;
    if (!result.success) {
      for (const issue of result.error.issues) {
        const field = issue.path[0] as 'Name' | 'Uri';
        errors[field] ??= field === 'Name' ? 'Enter a name' : issue.message;
      }
      return;
    }
    const next = [...destinations.value];
    next.splice(editingIndex.value!, 1, result.data);
    emit('update:modelValue', next);
    editingIndex.value = null;
  }

  function removeDestination(index: number) {
    emit(
      'update:modelValue',
      destinations.value.filter((_, i) => i !== index),
    );
    editingIndex.value = null;
  }
</script>

<template>
  <div>
    <p class="text-sm font-medium text-black">Other destinations</p>
    <ul v-if="rowIndexes.length" class="mt-2 divide-y divide-gray-200 rounded-lg border border-gray-200">
      <li v-for="index in rowIndexes" :key="index" class="px-3 py-2">
        <div v-if="editingIndex !== index" class="flex items-center justify-between gap-3">
          <div class="min-w-0">
            <p class="truncate text-sm text-black">{{ destinations[index].Name }}</p>
            <p class="text-muted truncate font-mono text-xs">{{ destinations[index].Uri }}</p>
          </div>
          <button
            v-if="!disabled"
            type="button"
            class="text-primary shrink-0 appearance-none border-0 bg-transparent p-0 text-sm font-medium disabled:opacity-50"
            :disabled="editingIndex !== null"
            :aria-label="`Edit ${destinations[index].Name}`"
            @click="startEditing(index)"
          >
            Edit
          </button>
        </div>
        <div v-else class="py-1">
          <div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
            <div>
              <label :for="nameInputId" class="text-muted mb-1 block text-xs">Name</label>
              <EGInput
                :id="nameInputId"
                v-model="draft.Name"
                compact
                placeholder="LIMS dropbox"
                @keydown.enter.prevent="saveDraft"
              />
              <p v-if="errors.Name" class="text-alert-danger mt-1 text-xs">{{ errors.Name }}</p>
            </div>
            <div>
              <label :for="uriInputId" class="text-muted mb-1 block text-xs">S3 location</label>
              <EGInput
                :id="uriInputId"
                v-model="draft.Uri"
                compact
                class="font-mono"
                placeholder="s3://bucket/prefix/"
                @keydown.enter.prevent="saveDraft"
              />
              <p v-if="errors.Uri" class="text-alert-danger mt-1 text-xs">{{ errors.Uri }}</p>
            </div>
          </div>
          <div class="mt-2 flex items-center gap-2">
            <EGButton
              v-if="!isAdding"
              :size="ButtonSizeEnum.enum.sm"
              :variant="ButtonVariantEnum.enum.secondary"
              u-button-type="button"
              label="Remove"
              @click="removeDestination(index)"
            />
            <EGButton
              class="ml-auto"
              :size="ButtonSizeEnum.enum.sm"
              :variant="ButtonVariantEnum.enum.secondary"
              u-button-type="button"
              label="Cancel"
              @click="editingIndex = null"
            />
            <EGButton
              :size="ButtonSizeEnum.enum.sm"
              u-button-type="button"
              :label="isAdding ? 'Add' : 'Done'"
              @click="saveDraft"
            />
          </div>
        </div>
      </li>
    </ul>
    <button
      v-if="canAdd"
      type="button"
      class="text-primary mt-2 appearance-none border-0 bg-transparent p-0 text-sm font-medium"
      @click="startEditing(destinations.length)"
    >
      + Add destination
    </button>
    <p class="text-muted mt-2 text-xs">
      People pick one of these when they send results from a run. Buckets in another AWS account must allow this
      deployment to write.
    </p>
  </div>
</template>
