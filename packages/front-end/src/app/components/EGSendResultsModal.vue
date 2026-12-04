<script setup lang="ts">
  import type { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
  import type { RunWorkflowKeyOutput } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/workflow-key-outputs';
  import { ButtonSizeEnum, ButtonVariantEnum } from '@FE/types/buttons';

  const props = defineProps<{
    modelValue: boolean;
    labId: string;
    run: LaboratoryRun;
    results: RunWorkflowKeyOutput[];
  }>();

  const emit = defineEmits<{
    'update:modelValue': [value: boolean];
  }>();

  const labsStore = useLabsStore();
  const runStore = useRunStore();
  const keyOutputsStore = useWorkflowKeyOutputsStore();
  const uiStore = useUiStore();

  const titleId = useId();
  const sendToS3 = ref(false);
  const destinationUri = ref<string | undefined>(undefined);
  const sendToMicroreact = ref(false);
  const metadataKeyOutputId = ref<string | undefined>(undefined);

  const lab = computed(() => labsStore.labs[props.labId]);
  const destinations = computed(() => lab.value?.ResultsDestinations ?? []);
  const s3Available = computed(() => lab.value?.S3DeliveryEnabled === true && destinations.value.length > 0);
  const microreactAvailable = computed(() => lab.value?.MicroreactEnabled === true);
  const hasMicroreactToken = computed(() => lab.value?.HasMicroreactAccessToken === true);
  const isSending = computed(() => uiStore.isRequestPending('requestRunKeyOutputDelivery'));

  const destinationOptions = computed(() =>
    destinations.value.map((destination) => ({
      label: `${destination.Name} · ${destination.Uri}`,
      value: destination.Uri,
    })),
  );
  const projectOptions = computed(() => [{ label: `New private project: ${props.run.RunName}`, value: 'new' }]);
  const metadataOptions = computed(() =>
    props.results
      .filter((result) => /\.(csv|tsv)$/i.test(result.Pattern))
      .map((result) => ({
        label: `${result.Label} (${result.Pattern.split('/').pop()})`,
        value: result.KeyOutputId,
      })),
  );

  const summary = computed(() =>
    [sendToS3.value ? 'S3' : null, sendToMicroreact.value ? 'Microreact' : null].filter(Boolean).join(', '),
  );
  const canSend = computed(
    () =>
      !isSending.value &&
      (sendToS3.value || sendToMicroreact.value) &&
      (!sendToS3.value || !!destinationUri.value) &&
      (!sendToMicroreact.value || !!metadataKeyOutputId.value),
  );

  watch(
    () => props.modelValue,
    (open) => {
      if (!open) return;
      sendToS3.value = false;
      sendToMicroreact.value = false;
      destinationUri.value = destinationOptions.value[0]?.value;
      metadataKeyOutputId.value = metadataOptions.value[0]?.value;
      // The lab list does not carry HasMicroreactAccessToken or the saved destinations.
      void labsStore.loadLab(props.labId).then(() => {
        destinationUri.value ??= destinationOptions.value[0]?.value;
      });
    },
    { immediate: true },
  );

  function close(): void {
    emit('update:modelValue', false);
  }

  async function send(): Promise<void> {
    if (!canSend.value) return;
    const sent = await keyOutputsStore.requestRunKeyOutputDelivery({
      LaboratoryId: props.labId,
      RunId: props.run.RunId,
      KeyOutputIds: props.results.map((result) => result.KeyOutputId),
      ...(sendToS3.value ? { S3DestinationUri: destinationUri.value } : {}),
      ...(sendToMicroreact.value ? { Microreact: { MetadataKeyOutputId: metadataKeyOutputId.value! } } : {}),
    });
    if (!sent) return;
    useToastStore().success(`Sending ${props.results.length} ${props.results.length === 1 ? 'result' : 'results'}`);
    close();
    await runStore.loadSingleLabRun(props.run.RunId);
  }
</script>

<template>
  <UModal
    :model-value="modelValue"
    @update:model-value="(value: boolean) => emit('update:modelValue', value)"
    :ui="{
      overlay: { base: 'fixed inset-0 transition-opacity backdrop-blur-[5px]', background: 'bg-gray-800/30' },
      rounded: 'rounded-3xl',
      width: 'sm:max-w-xl',
    }"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="titleId"
  >
    <UCard :ui="{ base: 'p-8', rounded: 'rounded-3xl' }">
      <div class="flex items-start justify-between gap-2">
        <div>
          <h2 :id="titleId" class="text-heading font-serif text-lg font-semibold">
            Send {{ results.length }} {{ results.length === 1 ? 'result' : 'results' }}
          </h2>
          <p class="text-muted mt-1 text-sm">
            Only services switched on in
            <NuxtLink
              :to="`/labs/${labId}?tab=Settings`"
              class="text-primary hover:text-primary-dark font-medium hover:underline"
            >
              Lab settings › Connections
            </NuxtLink>
            are listed.
          </p>
        </div>
        <UButton
          @click="close"
          icon="i-heroicons-x-mark"
          class="hover:bg-background-dark-grey focus-visible:outline-primary-500 shrink-0"
          color="black"
          variant="ghost"
          :ui="{ rounded: 'rounded-full' }"
          :disabled="isSending"
          aria-label="Close dialog"
        />
      </div>

      <div class="mt-6 space-y-3">
        <div
          v-if="s3Available"
          class="rounded-xl border p-4 transition-colors"
          :class="sendToS3 ? 'border-primary-500' : 'border-neutral-200'"
        >
          <label class="flex cursor-pointer items-start gap-3">
            <input
              v-model="sendToS3"
              type="checkbox"
              class="text-primary focus:ring-primary mt-0.5 h-4 w-4 rounded border-gray-300 focus:ring-2"
            />
            <UIcon name="i-heroicons-cloud" class="text-muted mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <span class="min-w-0">
              <span class="text-heading block text-sm font-medium">Another S3 bucket</span>
              <span class="text-muted block text-xs">Lab credentials</span>
            </span>
          </label>
          <div v-if="sendToS3" class="mt-4 pl-7">
            <UFormGroup label="Destination">
              <USelect
                v-model="destinationUri"
                :options="destinationOptions"
                option-attribute="label"
                value-attribute="value"
              />
            </UFormGroup>
          </div>
        </div>

        <div
          v-if="microreactAvailable"
          class="rounded-xl border p-4 transition-colors"
          :class="sendToMicroreact ? 'border-primary-500' : 'border-neutral-200'"
        >
          <label class="flex items-start gap-3" :class="hasMicroreactToken ? 'cursor-pointer' : 'cursor-not-allowed'">
            <input
              v-model="sendToMicroreact"
              type="checkbox"
              :disabled="!hasMicroreactToken"
              class="text-primary focus:ring-primary mt-0.5 h-4 w-4 rounded border-gray-300 focus:ring-2"
            />
            <img
              src="@/assets/images/microreact-logo.svg"
              alt=""
              class="mt-0.5 h-5 w-5 shrink-0"
              width="20"
              height="20"
            />
            <span class="min-w-0">
              <span class="text-heading block text-sm font-medium">Microreact</span>
              <span class="text-muted block text-xs">
                {{ hasMicroreactToken ? 'Lab token' : 'Add a Microreact token in Lab settings first' }}
              </span>
            </span>
          </label>
          <div v-if="sendToMicroreact" class="mt-4 space-y-4 pl-7">
            <UFormGroup label="Project">
              <USelect model-value="new" :options="projectOptions" option-attribute="label" value-attribute="value" />
            </UFormGroup>
            <UFormGroup
              label="Metadata table"
              :help="
                metadataOptions.length
                  ? 'From the results you ticked. The first column must be the sample ID.'
                  : 'Tick a CSV or TSV result to use as the metadata table.'
              "
            >
              <USelect
                v-model="metadataKeyOutputId"
                :options="metadataOptions"
                option-attribute="label"
                value-attribute="value"
                :disabled="metadataOptions.length === 0"
              />
            </UFormGroup>
          </div>
        </div>

        <p v-if="!s3Available && !microreactAvailable" class="text-muted text-sm">
          No services are switched on for this lab yet.
        </p>
      </div>

      <div class="mt-8 flex items-center justify-between gap-3">
        <p class="text-muted text-sm">{{ summary ? `To ${summary}` : '' }}</p>
        <div class="flex gap-3">
          <EGButton
            :size="ButtonSizeEnum.enum.sm"
            :variant="ButtonVariantEnum.enum.secondary"
            label="Cancel"
            :disabled="isSending"
            @click="close"
          />
          <EGButton
            :size="ButtonSizeEnum.enum.sm"
            label="Send"
            :disabled="!canSend"
            :loading="isSending"
            @click="send"
          />
        </div>
      </div>
    </UCard>
  </UModal>
</template>
