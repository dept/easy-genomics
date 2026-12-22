<script setup lang="ts">
  import type { UpdateLaboratory } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory';
  import type { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import {
    type BatchLaboratoryS3AccessAssignment,
    type ClearedLaboratoryDefaultBucket,
    type LaboratoryS3Access,
    type S3BucketCatalogEntry,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory-s3-access';
  import { ButtonVariantEnum } from '@FE/types/buttons';
  import {
    allowedPrefixError,
    allowedPrefixesFromAssignments,
    changedAllowedPrefixKeys,
    changedWholeBucketKeys,
    s3AccessKey,
    wholeBucketKeysFromAssignments,
    withAllowedPrefixChanges,
  } from '@FE/utils/s3-access-allowed-prefixes';

  const props = withDefaults(
    defineProps<{
      orgId: string;
      backPath?: string;
      embedded?: boolean;
      headingId?: string;
    }>(),
    {
      backPath: '',
      embedded: false,
      headingId: 's3-lab-access-heading',
    },
  );

  const labListId = 's3-access-lab-list';
  const bucketTableHeadingId = 's3-access-table-heading';
  const defaultBucketsHelpId = 's3-access-default-buckets-help';
  const saveStatusId = 's3-access-save-status';

  const $router = useRouter();
  const { $api } = useNuxtApp();

  const catalog = ref<S3BucketCatalogEntry[]>([]);
  const laboratories = ref<Laboratory[]>([]);
  const selectedLabId = ref<string | null>(null);
  const isLoading = ref(true);
  const isSaving = ref(false);

  const baselineKeys = ref<Set<string>>(new Set());
  const pendingKeys = ref<Set<string>>(new Set());

  const baselineEnableNewByDefault = ref<Record<string, boolean>>({});
  const pendingEnableNewByDefault = ref<Record<string, boolean>>({});

  const baselineAllowedPrefixes = ref<Record<string, string>>({});
  const pendingAllowedPrefixes = ref<Record<string, string>>({});

  const baselineWholeBuckets = ref<Set<string>>(new Set());
  const pendingWholeBuckets = ref<Set<string>>(new Set());

  // The back-end lets only a system admin set or change an allowed folder; org admins see it read-only.
  const canEditAllowedPrefixes = computed(() => useUserStore().isSuperuser);

  const allowedPrefixChangeKeys = computed(() =>
    changedAllowedPrefixKeys(pendingKeys.value, baselineAllowedPrefixes.value, pendingAllowedPrefixes.value),
  );

  const wholeBucketChangeKeys = computed(() =>
    changedWholeBucketKeys(pendingKeys.value, baselineWholeBuckets.value, pendingWholeBuckets.value),
  );

  const allowedPrefixErrors = computed(() => {
    const errors: Record<string, string> = {};
    for (const key of pendingKeys.value) {
      if (pendingWholeBuckets.value.has(key)) continue;
      const message = allowedPrefixError(pendingAllowedPrefixes.value[key] ?? '');
      if (message) errors[key] = message;
    }
    return errors;
  });

  const hasAllowedPrefixErrors = computed(() => Object.keys(allowedPrefixErrors.value).length > 0);

  function setAllowedPrefix(laboratoryId: string, bucketName: string, value: string) {
    pendingAllowedPrefixes.value = { ...pendingAllowedPrefixes.value, [accessKey(laboratoryId, bucketName)]: value };
  }

  function setWholeBucket(laboratoryId: string, bucketName: string, ticked: boolean) {
    const next = new Set(pendingWholeBuckets.value);
    if (ticked) {
      next.add(accessKey(laboratoryId, bucketName));
    } else {
      next.delete(accessKey(laboratoryId, bucketName));
    }
    pendingWholeBuckets.value = next;
  }

  const isConfirmClearDialogOpen = ref(false);
  const pendingClearDefaults = ref<{ labName: string; bucketName: string }[]>([]);

  function rowIsDeny(a: LaboratoryS3Access): boolean {
    return a.Effect === 'DENY';
  }

  const accessKey = s3AccessKey;

  function assignmentsToGrantedKeys(
    assignments: LaboratoryS3Access[],
    labs: Laboratory[],
    cat: S3BucketCatalogEntry[],
  ): Set<string> {
    const denyByLab = new Map<string, Set<string>>();
    const allowByLab = new Map<string, Set<string>>();

    for (const a of assignments) {
      const k = accessKey(a.LaboratoryId, a.BucketName);
      if (rowIsDeny(a)) {
        if (!denyByLab.has(a.LaboratoryId)) {
          denyByLab.set(a.LaboratoryId, new Set());
        }
        denyByLab.get(a.LaboratoryId)!.add(k);
      } else {
        if (!allowByLab.has(a.LaboratoryId)) {
          allowByLab.set(a.LaboratoryId, new Set());
        }
        allowByLab.get(a.LaboratoryId)!.add(k);
      }
    }

    const granted = new Set<string>();
    for (const lab of labs) {
      const defaultOn = lab.EnableNewBucketsByDefault === true;
      for (const row of cat) {
        const k = accessKey(lab.LaboratoryId, row.name);
        if (defaultOn) {
          if (!denyByLab.get(lab.LaboratoryId)?.has(k)) {
            granted.add(k);
          }
        } else if (allowByLab.get(lab.LaboratoryId)?.has(k)) {
          granted.add(k);
        }
      }
    }
    return granted;
  }

  function initDefaultFlagsFromLabs() {
    const b: Record<string, boolean> = {};
    const p: Record<string, boolean> = {};
    for (const lab of laboratories.value) {
      const v = lab.EnableNewBucketsByDefault === true;
      b[lab.LaboratoryId] = v;
      p[lab.LaboratoryId] = v;
    }
    baselineEnableNewByDefault.value = b;
    pendingEnableNewByDefault.value = { ...p };
  }

  function countForLab(labId: string): { assigned: number; total: number } {
    const total = catalog.value.length;
    let assigned = 0;
    for (const row of catalog.value) {
      if (pendingKeys.value.has(accessKey(labId, row.name))) {
        assigned++;
      }
    }
    return { assigned, total };
  }

  const isDirty = computed(() => {
    if (baselineKeys.value.size !== pendingKeys.value.size) {
      return true;
    }
    for (const k of baselineKeys.value) {
      if (!pendingKeys.value.has(k)) {
        return true;
      }
    }
    for (const k of pendingKeys.value) {
      if (!baselineKeys.value.has(k)) {
        return true;
      }
    }
    for (const lab of laboratories.value) {
      const id = lab.LaboratoryId;
      if (pendingEnableNewByDefault.value[id] !== baselineEnableNewByDefault.value[id]) {
        return true;
      }
    }
    if (allowedPrefixChangeKeys.value.length || wholeBucketChangeKeys.value.length) {
      return true;
    }
    return false;
  });

  function keysForLaboratory(laboratoryId: string, keySet: Set<string>): Set<string> {
    const prefix = `${laboratoryId}::`;
    const out = new Set<string>();
    for (const k of keySet) {
      if (k.startsWith(prefix)) {
        out.add(k);
      }
    }
    return out;
  }

  function isLabDirty(laboratoryId: string): boolean {
    if (pendingEnableNewByDefault.value[laboratoryId] !== baselineEnableNewByDefault.value[laboratoryId]) {
      return true;
    }
    const baselineForLab = keysForLaboratory(laboratoryId, baselineKeys.value);
    const pendingForLab = keysForLaboratory(laboratoryId, pendingKeys.value);
    if (baselineForLab.size !== pendingForLab.size) {
      return true;
    }
    for (const k of baselineForLab) {
      if (!pendingForLab.has(k)) {
        return true;
      }
    }
    for (const k of pendingForLab) {
      if (!baselineForLab.has(k)) {
        return true;
      }
    }
    if (allowedPrefixChangeKeys.value.some((key) => key.startsWith(accessKey(laboratoryId, '')))) {
      return true;
    }
    if (wholeBucketChangeKeys.value.some((key) => key.startsWith(accessKey(laboratoryId, '')))) {
      return true;
    }
    return false;
  }

  const labsWithUnsavedChanges = computed(() => laboratories.value.filter((l) => isLabDirty(l.LaboratoryId)));

  const selectedLab = computed(() => laboratories.value.find((l) => l.LaboratoryId === selectedLabId.value));

  function buildUpdateLaboratoryPayload(lab: Laboratory): UpdateLaboratory {
    return {
      Name: lab.Name,
      Status: lab.Status,
      Description: lab.Description,
      S3Bucket: lab.S3Bucket,
      AwsHealthOmicsEnabled: lab.AwsHealthOmicsEnabled,
      NextFlowTowerEnabled: lab.NextFlowTowerEnabled,
      NextFlowTowerApiBaseUrl: lab.NextFlowTowerApiBaseUrl,
      NextFlowTowerWorkspaceId: lab.NextFlowTowerWorkspaceId,
      RunRetentionMonths: lab.RunRetentionMonths,
      EnableNewWorkflowsByDefault: lab.EnableNewWorkflowsByDefault,
      EnableNewBucketsByDefault: pendingEnableNewByDefault.value[lab.LaboratoryId],
    };
  }

  async function load() {
    isLoading.value = true;
    try {
      const [catalogRes, labsRes, assignRes] = await Promise.all([
        $api.s3Access.listCatalog(props.orgId),
        $api.labs.list(props.orgId),
        $api.s3Access.listAssignments(props.orgId),
      ]);
      catalog.value = catalogRes.buckets;
      laboratories.value = labsRes ?? [];
      initDefaultFlagsFromLabs();
      const base = assignmentsToGrantedKeys(assignRes.assignments, laboratories.value, catalog.value);
      baselineKeys.value = base;
      pendingKeys.value = new Set(base);
      const storedPrefixes = allowedPrefixesFromAssignments(assignRes.assignments);
      baselineAllowedPrefixes.value = storedPrefixes;
      pendingAllowedPrefixes.value = { ...storedPrefixes };
      const storedWholeBuckets = wholeBucketKeysFromAssignments(assignRes.assignments);
      baselineWholeBuckets.value = storedWholeBuckets;
      pendingWholeBuckets.value = new Set(storedWholeBuckets);
      if (laboratories.value.length && !selectedLabId.value) {
        selectedLabId.value = laboratories.value[0].LaboratoryId;
      }
    } catch (e) {
      console.error(e);
      useToastStore().error('Failed to load S3 access data');
    } finally {
      isLoading.value = false;
    }
  }

  onMounted(() => load());

  function selectLab(labId: string) {
    selectedLabId.value = labId;
  }

  function labButtonId(labId: string): string {
    return `s3-access-lab-${labId}`;
  }

  function focusLabButton(labId: string) {
    nextTick(() => {
      document.getElementById(labButtonId(labId))?.focus();
    });
  }

  function labAriaLabel(lab: Laboratory): string {
    const { assigned, total } = countForLab(lab.LaboratoryId);
    const dirty = isLabDirty(lab.LaboratoryId) ? ', unsaved changes' : '';
    return `Select laboratory ${lab.Name}, ${assigned} of ${total} buckets assigned${dirty}`;
  }

  function onLabKeydown(event: KeyboardEvent, index: number) {
    const navigationKeys = ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End'];
    if (!navigationKeys.includes(event.key)) return;

    event.preventDefault();
    const count = laboratories.value.length;
    if (count === 0) return;

    let nextIndex = index;
    if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
      nextIndex = index <= 0 ? count - 1 : index - 1;
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
      nextIndex = index >= count - 1 ? 0 : index + 1;
    } else if (event.key === 'Home') {
      nextIndex = 0;
    } else if (event.key === 'End') {
      nextIndex = count - 1;
    }

    const nextLab = laboratories.value[nextIndex];
    if (!nextLab) return;
    selectLab(nextLab.LaboratoryId);
    focusLabButton(nextLab.LaboratoryId);
  }

  const saveStatusMessage = computed(() => {
    if (isLoading.value) return 'Loading S3 access data…';
    if (isSaving.value) return 'Saving S3 access changes…';
    if (!isDirty.value) return '';
    const count = labsWithUnsavedChanges.value.length;
    if (count === 0) return 'You have unsaved S3 access changes.';
    const noun = count === 1 ? 'laboratory has' : 'laboratories have';
    return `${count} ${noun} unsaved S3 access changes.`;
  });

  function setGranted(labId: string, row: S3BucketCatalogEntry, granted: boolean) {
    const k = accessKey(labId, row.name);
    const next = new Set(pendingKeys.value);
    if (granted) {
      next.add(k);
    } else {
      next.delete(k);
    }
    pendingKeys.value = next;
  }

  function setEnableNewBucketsForSelectedLab(value: boolean) {
    if (!selectedLabId.value) {
      return;
    }
    pendingEnableNewByDefault.value = {
      ...pendingEnableNewByDefault.value,
      [selectedLabId.value]: value,
    };
  }

  function discardAll() {
    pendingKeys.value = new Set(baselineKeys.value);
    pendingEnableNewByDefault.value = { ...baselineEnableNewByDefault.value };
    pendingAllowedPrefixes.value = { ...baselineAllowedPrefixes.value };
    pendingWholeBuckets.value = new Set(baselineWholeBuckets.value);
  }

  function buildAssignments(): BatchLaboratoryS3AccessAssignment[] {
    const prev = baselineKeys.value;
    const next = pendingKeys.value;
    const assignments: BatchLaboratoryS3AccessAssignment[] = [];

    const allKeys = new Set([...prev, ...next]);
    for (const key of allKeys) {
      const sep = key.indexOf('::');
      const laboratoryId = key.slice(0, sep);
      const bucketName = key.slice(sep + 2);
      if (!laboratoryId || !bucketName) {
        continue;
      }
      const inPrev = prev.has(key);
      const inNext = next.has(key);
      if (inPrev === inNext) {
        continue;
      }
      assignments.push({
        laboratoryId,
        bucketName,
        granted: inNext,
      });
    }
    return assignments;
  }

  /** Revokes that target a lab's configured default S3 bucket, which the server will clear. */
  function defaultBucketRevokes(
    assignments: BatchLaboratoryS3AccessAssignment[],
  ): { labName: string; bucketName: string }[] {
    const out: { labName: string; bucketName: string }[] = [];
    for (const a of assignments) {
      if (a.granted) {
        continue;
      }
      const lab = laboratories.value.find((l) => l.LaboratoryId === a.laboratoryId);
      if (lab?.S3Bucket && lab.S3Bucket === a.bucketName) {
        out.push({ labName: lab.Name, bucketName: a.bucketName });
      }
    }
    return out;
  }

  const clearDefaultsPrimaryMessage = computed(() =>
    pendingClearDefaults.value.length === 1
      ? 'Revoke access to a default S3 bucket?'
      : 'Revoke access to default S3 buckets?',
  );

  const clearDefaultsSecondaryMessage = computed(() => {
    const lines = pendingClearDefaults.value.map((c) => `• ${c.labName}: ${c.bucketName}`);
    return `Revoking access will clear the default S3 bucket for the following lab(s), and they will need a new default set in lab settings before importing data:\n\n${lines.join('\n')}`;
  });

  function requestSave() {
    const revokes = defaultBucketRevokes(buildAssignments());
    if (revokes.length) {
      pendingClearDefaults.value = revokes;
      isConfirmClearDialogOpen.value = true;
      return;
    }
    performSave();
  }

  function confirmClearAndSave() {
    isConfirmClearDialogOpen.value = false;
    performSave();
  }

  async function performSave() {
    isSaving.value = true;
    try {
      for (const lab of laboratories.value) {
        const id = lab.LaboratoryId;
        if (pendingEnableNewByDefault.value[id] !== baselineEnableNewByDefault.value[id]) {
          await $api.labs.update(id, buildUpdateLaboratoryPayload(lab));
        }
      }

      const assignments = withAllowedPrefixChanges(
        buildAssignments(),
        pendingKeys.value,
        baselineAllowedPrefixes.value,
        pendingAllowedPrefixes.value,
        { baseline: baselineWholeBuckets.value, pending: pendingWholeBuckets.value },
      );

      let clearedDefaults: ClearedLaboratoryDefaultBucket[] = [];
      if (assignments.length) {
        const res = await $api.s3Access.batchUpdate(props.orgId, { assignments });
        clearedDefaults = res.clearedDefaults;
      }

      // Capture names before reload, since load() refreshes the labs list.
      const labNameById = new Map(laboratories.value.map((l) => [l.LaboratoryId, l.Name]));

      await load();

      if (clearedDefaults.length) {
        const names = clearedDefaults.map((c) => labNameById.get(c.laboratoryId) ?? c.laboratoryId).join(', ');
        useToastStore().success(`S3 access saved. Default bucket cleared for: ${names}`);
      } else {
        useToastStore().success('S3 access saved');
      }
    } catch (e) {
      console.error(e);
      useToastStore().error(e instanceof Error ? e.message : 'Failed to save S3 access');
    } finally {
      isSaving.value = false;
    }
  }
</script>

<template>
  <div :aria-busy="isLoading || isSaving">
    <p :id="saveStatusId" class="sr-only" aria-live="polite" aria-atomic="true">{{ saveStatusMessage }}</p>

    <EGText v-if="embedded" :id="headingId" tag="h2" class="sr-only">S3 access</EGText>

    <EGPageHeader
      v-if="!embedded"
      :title-id="headingId"
      title="S3 lab access"
      description="Grant labs access to organization data S3 buckets. When “new buckets by default” is on, unlisted buckets stay allowed unless you turn them off."
      :back-action="() => $router.push(props.backPath)"
      :show-back="true"
      :is-loading="isLoading"
    />

    <div v-if="isLoading" class="text-text-muted py-10 text-center font-serif text-sm" role="status">
      Loading S3 access…
    </div>

    <div v-else :class="embedded ? 'flex flex-col gap-6' : 'mt-6 flex flex-col gap-6'">
      <div class="flex flex-col gap-4 lg:flex-row lg:items-stretch">
        <EGCard class="block w-full min-w-0 shrink-0 lg:w-72">
          <div class="w-full min-w-0">
            <div :id="labListId" class="text-text-muted mb-3 text-xs font-semibold uppercase tracking-wide">Lab</div>
            <div class="flex w-full flex-col gap-2" role="radiogroup" aria-labelledby="labListId">
              <button
                v-for="(lab, index) in laboratories"
                :key="lab.LaboratoryId"
                :id="labButtonId(lab.LaboratoryId)"
                type="button"
                role="radio"
                class="focus-visible:outline-primary-500 box-border flex w-full min-w-0 max-w-full items-center gap-2 rounded-xl border px-3 py-2 text-left font-serif text-sm transition-colors focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                :aria-checked="selectedLabId === lab.LaboratoryId"
                :aria-label="labAriaLabel(lab)"
                :class="
                  selectedLabId === lab.LaboratoryId
                    ? 'bg-primary-muted text-primary-dark border-transparent'
                    : 'border-background-dark-grey text-body hover:bg-background-light-grey'
                "
                @click="selectLab(lab.LaboratoryId)"
                @keydown="onLabKeydown($event, index)"
              >
                <span
                  class="h-1.5 w-1.5 shrink-0 rounded-full"
                  :class="selectedLabId === lab.LaboratoryId ? 'bg-primary-dark' : 'bg-body'"
                  aria-hidden="true"
                />
                <span class="min-w-0 flex-1 truncate font-medium">{{ lab.Name }}</span>
                <span
                  v-if="isLabDirty(lab.LaboratoryId)"
                  class="bg-alert-caution h-1.5 w-1.5 shrink-0 rounded-full"
                  aria-hidden="true"
                />
                <UBadge
                  size="xs"
                  class="bg-primary-muted text-primary-dark shrink-0 rounded-xl border-0 font-serif ring-0"
                  aria-hidden="true"
                >
                  {{ countForLab(lab.LaboratoryId).assigned }}/{{ countForLab(lab.LaboratoryId).total }}
                </UBadge>
              </button>
            </div>
            <p v-if="!laboratories.length" class="text-text-muted text-sm" role="status">
              No laboratories in this organization.
            </p>
          </div>
        </EGCard>

        <EGCard class="min-w-0 flex-1">
          <template v-if="selectedLabId && selectedLab">
            <div
              class="border-background-dark-grey mb-4 flex flex-col gap-2 border-b pb-4 sm:flex-row sm:items-center sm:justify-between"
            >
              <div>
                <div class="text-text-body font-serif font-medium">Enable new buckets by default</div>
                <p :id="defaultBucketsHelpId" class="text-text-muted mt-1 max-w-xl text-xs">
                  When on, newly added data buckets are allowed for this lab until you turn them off here. When off,
                  only buckets you enable are allowed.
                </p>
              </div>
              <UToggle
                :model-value="pendingEnableNewByDefault[selectedLabId] === true"
                :aria-label="`Enable new buckets by default for ${selectedLab.Name}`"
                :aria-describedby="defaultBucketsHelpId"
                @update:model-value="setEnableNewBucketsForSelectedLab"
              />
            </div>
            <div class="overflow-x-auto">
              <h3 :id="bucketTableHeadingId" class="sr-only">S3 bucket access for {{ selectedLab.Name }}</h3>
              <table class="w-full min-w-[520px] text-left text-sm" :aria-labelledby="bucketTableHeadingId">
                <thead>
                  <tr class="bg-[#efefef] text-sm font-semibold text-black">
                    <th scope="col" class="whitespace-nowrap py-3 pr-4">Bucket</th>
                    <th scope="col" class="whitespace-nowrap py-3 pr-4">Access</th>
                    <th scope="col" class="whitespace-nowrap py-3">
                      Allowed folder
                      <UTooltip
                        text="Optional. A folder in this bucket, outside the lab's own folder, that Data Collections may also import from. Or tick Whole bucket to allow everything in the bucket except organization and lab folders; not allowed on a lab's default bucket. Only a system admin can change either. Revoking access removes both."
                      >
                        <UIcon name="i-heroicons-information-circle" class="ml-1 align-middle" aria-hidden="true" />
                      </UTooltip>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <tr v-for="row in catalog" :key="row.name" class="border-background-dark-grey/60 border-b">
                    <td class="py-3 pr-4">
                      <div class="text-text-body font-mono text-xs font-medium">{{ row.name }}</div>
                    </td>
                    <td class="py-3 pr-4">
                      <UToggle
                        :model-value="pendingKeys.has(accessKey(selectedLabId, row.name))"
                        :aria-label="`${pendingKeys.has(accessKey(selectedLabId, row.name)) ? 'Revoke' : 'Grant'} access to ${row.name} for ${selectedLab.Name}`"
                        @update:model-value="(v: boolean) => setGranted(selectedLabId!, row, v)"
                      />
                    </td>
                    <td class="py-3">
                      <UFormGroup :error="allowedPrefixErrors[accessKey(selectedLabId, row.name)] ?? false">
                        <UInput
                          :model-value="pendingAllowedPrefixes[accessKey(selectedLabId, row.name)] ?? ''"
                          :disabled="
                            !canEditAllowedPrefixes ||
                            !pendingKeys.has(accessKey(selectedLabId, row.name)) ||
                            pendingWholeBuckets.has(accessKey(selectedLabId, row.name))
                          "
                          :aria-label="`Allowed folder in ${row.name} for ${selectedLab.Name}`"
                          placeholder="e.g. sequencing-runs/"
                          class="font-mono"
                          size="xs"
                          @update:model-value="(v: string) => setAllowedPrefix(selectedLabId!, row.name, v)"
                        />
                      </UFormGroup>
                      <UCheckbox
                        class="mt-1"
                        label="Whole bucket"
                        :model-value="pendingWholeBuckets.has(accessKey(selectedLabId, row.name))"
                        :disabled="!canEditAllowedPrefixes || !pendingKeys.has(accessKey(selectedLabId, row.name))"
                        :aria-label="`Allow all of ${row.name} for ${selectedLab.Name}`"
                        @update:model-value="(v: boolean) => setWholeBucket(selectedLabId!, row.name, v)"
                      />
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <p v-if="!catalog.length" class="text-text-muted text-sm" role="status">
              No data buckets found in this deployment.
            </p>
          </template>
          <p v-else class="text-text-muted text-sm" role="status">Select a laboratory.</p>
        </EGCard>
      </div>

      <div class="flex flex-col items-end gap-3" :aria-describedby="isDirty ? saveStatusId : undefined">
        <ul
          v-if="labsWithUnsavedChanges.length"
          class="text-text-body m-0 flex w-full list-none flex-col items-end gap-1 p-0 text-right font-serif text-sm"
          aria-label="Labs with unsaved changes"
        >
          <li
            v-for="lab in labsWithUnsavedChanges"
            :key="lab.LaboratoryId"
            class="flex max-w-full items-center justify-end gap-2"
          >
            <span class="bg-alert-caution h-1.5 w-1.5 shrink-0 rounded-full" aria-hidden="true" />
            <span class="truncate">{{ lab.Name }}</span>
          </li>
        </ul>
        <div class="flex flex-wrap justify-end gap-3">
          <EGButton
            u-button-type="button"
            label="Discard all"
            variant="secondary"
            :disabled="!isDirty || isSaving"
            @click="discardAll"
          />
          <EGButton
            u-button-type="button"
            label="Save all changes"
            :disabled="!isDirty || isSaving || hasAllowedPrefixErrors"
            :loading="isSaving"
            :aria-describedby="saveStatusId"
            @click="requestSave"
          />
        </div>
      </div>
    </div>

    <EGDialog
      v-model="isConfirmClearDialogOpen"
      action-label="Revoke and clear default"
      :action-variant="ButtonVariantEnum.enum.destructive"
      cancel-label="Cancel"
      :cancel-variant="ButtonVariantEnum.enum.secondary"
      :primary-message="clearDefaultsPrimaryMessage"
      :secondary-message="clearDefaultsSecondaryMessage"
      :loading="isSaving"
      :buttons-disabled="isSaving"
      @action-triggered="confirmClearAndSave"
      @update:model-value="(open: boolean) => !open && (isConfirmClearDialogOpen = false)"
    />
  </div>
</template>
