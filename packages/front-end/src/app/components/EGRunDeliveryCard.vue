<script setup lang="ts">
  import type { RunDelivery } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-run';
  import type { LaboratoryRun } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-run';
  import { format } from 'date-fns';

  const props = defineProps<{
    labId: string;
    run: LaboratoryRun;
  }>();

  const POLL_INTERVAL_MS = 5000;
  /** A send queued longer ago than this is treated as stranded so the page stops polling. */
  const STALE_QUEUED_MS = 20 * 60 * 1000;

  const runStore = useRunStore();

  const deliveries = computed(() => props.run.Deliveries ?? []);
  const automatic = computed(() => deliveries.value.filter((delivery) => delivery.Automatic));
  const manual = computed(() => deliveries.value.filter((delivery) => !delivery.Automatic));
  const hasMicroreact = computed(() => Boolean(props.run.MicroreactStatus));

  function isFresh(requestedAt?: string): boolean {
    const time = Date.parse(requestedAt ?? '');
    return Number.isNaN(time) || Date.now() - time < STALE_QUEUED_MS;
  }

  const isPending = computed(
    () =>
      deliveries.value.some((delivery) => delivery.Status === 'Queued' && isFresh(delivery.RequestedAt)) ||
      (props.run.MicroreactStatus === 'Queued' && isFresh(props.run.MicroreactRequestedAt)),
  );

  function timeLabel(value?: string): string {
    const date = new Date(value ?? '');
    return Number.isNaN(date.getTime()) ? '' : format(date, 'h:mm aaa');
  }

  function deliveryDetail(delivery: RunDelivery): string {
    if (delivery.Status === 'Failed') return delivery.ErrorMessage || 'The copy failed.';
    if (delivery.Status === 'Queued') return isFresh(delivery.RequestedAt) ? 'Copying…' : 'The copy did not finish.';
    const when = timeLabel(delivery.CompletedAt ?? delivery.RequestedAt);
    const prefix = delivery.Automatic ? 'Every run, automatically' : `${delivery.FileCount ?? 0} files`;
    return when ? `${prefix} · ${when}` : prefix;
  }

  const microreactDetail = computed(() => {
    const run = props.run;
    if (run.MicroreactStatus === 'Failed') return run.MicroreactErrorMessage || 'The send failed.';
    if (run.MicroreactStatus === 'Queued') {
      return isFresh(run.MicroreactRequestedAt) ? 'Creating private project…' : 'The send did not finish.';
    }
    const when = timeLabel(run.MicroreactRequestedAt);
    return when ? `Private project · ${when}` : 'Private project';
  });

  const STATUS_BADGE: Record<RunDelivery['Status'], { label: string; class: string }> = {
    Succeeded: { label: 'Copied', class: 'bg-alert-success-muted text-alert-success-text' },
    Queued: { label: 'Sending', class: 'bg-background-light-grey text-muted' },
    Failed: { label: 'Failed', class: 'bg-alert-danger-muted text-alert-danger-dark' },
  };

  let pollTimer: ReturnType<typeof setInterval> | null = null;

  function stopPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;
  }

  watch(
    isPending,
    (pending) => {
      stopPolling();
      if (pending) pollTimer = setInterval(() => void runStore.loadSingleLabRun(props.run.RunId), POLL_INTERVAL_MS);
    },
    { immediate: true },
  );

  onBeforeUnmount(stopPolling);
</script>

<template>
  <section class="stroke-light flex flex-col rounded-2xl border border-solid bg-white p-6 max-md:px-5">
    <h3 class="text-sm font-semibold text-black">Delivery</h3>
    <p class="text-muted mt-1 text-sm">Where results from this run have gone.</p>

    <ul class="mt-5 list-none space-y-5" role="list">
      <li v-for="delivery in [...automatic, ...manual]" :key="delivery.DeliveryId" class="flex items-start gap-3">
        <UIcon name="i-heroicons-cloud" class="text-muted mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-black">
            {{ delivery.Automatic ? 'Lab results bucket' : delivery.DestinationName || 'Amazon S3' }}
          </p>
          <p class="mt-0.5 text-sm" :class="delivery.Status === 'Failed' ? 'text-alert-danger' : 'text-muted'">
            {{ deliveryDetail(delivery) }}
          </p>
          <p class="text-muted mt-0.5 break-all font-mono text-xs">{{ delivery.DestinationUri }}</p>
        </div>
        <UBadge
          size="sm"
          class="mt-0.5 shrink-0 rounded-xl border-0 ring-0"
          :class="STATUS_BADGE[delivery.Status].class"
        >
          {{ STATUS_BADGE[delivery.Status].label }}
        </UBadge>
      </li>

      <li v-if="hasMicroreact" class="flex items-start gap-3">
        <img src="@/assets/images/microreact-logo.svg" alt="" class="mt-0.5 h-5 w-5 shrink-0" width="20" height="20" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-black">Microreact</p>
          <p class="mt-0.5 text-sm" :class="run.MicroreactStatus === 'Failed' ? 'text-alert-danger' : 'text-muted'">
            {{ microreactDetail }}
          </p>
        </div>
        <a
          v-if="run.MicroreactStatus === 'Succeeded' && run.MicroreactProjectUrl"
          :href="run.MicroreactProjectUrl"
          target="_blank"
          rel="noopener noreferrer"
          class="text-primary hover:text-primary-dark shrink-0 text-sm font-medium hover:underline"
        >
          Open project
        </a>
      </li>
    </ul>

    <p v-if="manual.length === 0 && !hasMicroreact" class="text-muted text-sm" :class="{ 'mt-5': automatic.length }">
      Nothing else sent yet.
    </p>
  </section>
</template>
