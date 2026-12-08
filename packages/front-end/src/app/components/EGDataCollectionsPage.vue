<script setup lang="ts">
  import type { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import type {
    LaboratoryDataTag,
    LaboratoryRunUsageSummary,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/data-collections';
  import type {
    LaboratorySequenceCollection,
    LaboratorySample,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/samples';
  import EGDialog from '@FE/components/EGDialog.vue';
  import { useDataCollectionsStore, useLabsStore, useToastStore, useUiStore } from '@FE/stores';
  import { ButtonVariantEnum } from '@FE/types/buttons';
  import EGAddToSampleModal from '@FE/components/EGAddToSampleModal.vue';
  import EGBuildSampleModal from '@FE/components/EGBuildSampleModal.vue';
  import EGBuildSamplesFromRegexModal from '@FE/components/EGBuildSamplesFromRegexModal.vue';
  import EGDataCollectionBuilder from '@FE/components/EGDataCollectionBuilder.vue';
  import EGManageSampleFilesModal from '@FE/components/EGManageSampleFilesModal.vue';
  import EGSequenceCollectionsListTab from '@FE/components/EGSequenceCollectionsListTab.vue';
  import EGDataCollectionsTabBar, { type DataCollectionsTab } from '@FE/components/EGDataCollectionsTabBar.vue';
  import EGImportDataWizard from '@FE/components/EGImportDataWizard.vue';
  import EGRunFromDataCollectionModal from '@FE/components/EGRunFromDataCollectionModal.vue';
  import EGSamplesTab from '@FE/components/EGSamplesTab.vue';
  import EGUnlinkedFilesTab from '@FE/components/EGUnlinkedFilesTab.vue';
  import { isLaboratoryS3Configured } from '@FE/utils/laboratory-s3';

  const props = defineProps<{ labId: string }>();

  const emit = defineEmits<{
    'update:explorerTab': [tab: DataCollectionsTab];
    'open-settings': [];
  }>();

  const { $api } = useNuxtApp();
  const labsStore = useLabsStore();
  const dataCollectionsStore = useDataCollectionsStore();
  const userStore = useUserStore();
  const uiStore = useUiStore();
  useInitialPendingRequests('dataCollectionsTags', 'dataCollectionsSamples', 'dataCollectionsRunSequenceCollections');
  const toast = useToastStore();

  type View = 'main' | 'import' | 'builder';

  const lab = computed<Laboratory | null>(() => labsStore.labs[props.labId] ?? null);
  const isLabS3Configured = computed(() => isLaboratoryS3Configured(lab.value));
  const canEditLabDetails = computed(() => userStore.canEditLabDetails());
  const view = ref<View>('main');
  const activeTab = ref<DataCollectionsTab>('samples');

  const tags = ref<LaboratoryDataTag[]>([]);
  const samples = ref<LaboratorySample[]>([]);
  const sequenceCollections = ref<LaboratorySequenceCollection[]>([]);
  const sampleIdToTagIds = ref<Record<string, string[]>>({});
  const sampleIdToRunUsages = ref<Record<string, LaboratoryRunUsageSummary[]>>({});
  const unlinkedScan = computed(() => dataCollectionsStore.unlinkedScan(props.labId));
  const unlinkedFiles = computed(() => unlinkedScan.value?.files ?? []);
  const unlinkedMeta = computed(() => ({
    s3Bucket: unlinkedScan.value?.s3Bucket ?? '',
    resolvedPrefix: unlinkedScan.value?.resolvedPrefix ?? '',
    lastScanLabel: unlinkedScan.value ? `Last scan ${new Date(unlinkedScan.value.scannedAt).toLocaleTimeString()}` : '',
  }));

  const collectionSearch = ref('');
  const sampleSearch = ref('');
  const fileSearch = ref('');
  const tagsFilterUntagged = ref(false);
  const tagsFilterTagIds = ref<string[]>([]);

  const selectedSampleIds = ref<string[]>([]);
  const selectedFileKeys = ref<string[]>([]);
  const fileKeyToIsPermanent = computed(
    () => dataCollectionsStore.fileRetentionByLab[props.labId]?.permanentByKey ?? {},
  );
  const fileKeyToRunUsages = computed(
    () => dataCollectionsStore.fileRetentionByLab[props.labId]?.runUsagesByKey ?? {},
  );
  const filePermanentBusy = ref(false);

  const permanentTag = computed(() => tags.value.find((t) => t.Kind === 'permanent'));

  const showBuildSampleModal = ref(false);
  const showAddToSampleModal = ref(false);
  const showRegexGroupModal = ref(false);
  const showRunModal = ref(false);
  const runCollection = ref<LaboratorySequenceCollection | null>(null);
  const builderInitialSampleIds = ref<string[]>([]);
  const builderInitialName = ref('');
  const builderEditingCollection = ref<LaboratorySequenceCollection | null>(null);
  const collectionToDelete = ref<LaboratorySequenceCollection | null>(null);
  const isDeleteCollectionDialogOpen = ref(false);
  const sampleForManageFiles = ref<LaboratorySample | null>(null);
  const isManageSampleFilesOpen = ref(false);
  const samplesToDelete = ref<LaboratorySample[]>([]);
  const isDeleteSamplesDialogOpen = ref(false);

  const loading = computed(() =>
    uiStore.anyRequestPending([
      'dataCollectionsTags',
      'dataCollectionsMutate',
      'dataCollectionsSamples',
      'dataCollectionsRunSequenceCollections',
    ]),
  );
  const filesLoading = computed(() => dataCollectionsStore.isUnlinkedScanLoading(props.labId));
  const fileCount = computed(() => (unlinkedScan.value ? unlinkedFiles.value.length : null));

  async function loadTags(): Promise<void> {
    uiStore.setRequestPending('dataCollectionsTags');
    try {
      const res = await $api.dataCollections.listTags(props.labId);
      tags.value = res.Tags;
    } catch {
      toast.error('Failed to load tags.');
    } finally {
      uiStore.setRequestComplete('dataCollectionsTags');
    }
  }

  async function loadSamples(): Promise<void> {
    uiStore.setRequestPending('dataCollectionsSamples');
    try {
      const res = await $api.dataCollections.listSamples(props.labId);
      samples.value = res.Samples;
      if (res.Samples.length) {
        const CHUNK = 100;
        const tagMap: Record<string, string[]> = {};
        const runUsagesMap: Record<string, LaboratoryRunUsageSummary[]> = {};
        for (let i = 0; i < res.Samples.length; i += CHUNK) {
          const chunk = res.Samples.slice(i, i + CHUNK).map((s) => s.SampleId);
          const tr = await $api.dataCollections.requestListSampleTags({
            LaboratoryId: props.labId,
            SampleIds: chunk,
          });
          for (const a of tr.Samples) {
            tagMap[a.SampleId] = a.TagIds;
            runUsagesMap[a.SampleId] = a.LaboratoryRunUsages ?? [];
          }
        }
        sampleIdToTagIds.value = tagMap;
        sampleIdToRunUsages.value = runUsagesMap;
      } else {
        sampleIdToTagIds.value = {};
        sampleIdToRunUsages.value = {};
      }
    } catch {
      toast.error('Failed to load samples.');
    } finally {
      uiStore.setRequestComplete('dataCollectionsSamples');
    }
  }

  async function loadSequenceCollections(): Promise<void> {
    uiStore.setRequestPending('dataCollectionsRunSequenceCollections');
    try {
      const res = await $api.dataCollections.listSequenceCollections(props.labId);
      sequenceCollections.value = res.SequenceCollections ?? [];
    } catch {
      toast.error('Failed to load sequence collections.');
    } finally {
      uiStore.setRequestComplete('dataCollectionsRunSequenceCollections');
    }
  }

  function clearUnlinkedFiles(labId: string = props.labId): void {
    dataCollectionsStore.clearUnlinkedScan(labId);
  }

  async function setSelectedFilesPermanent(keep: boolean): Promise<void> {
    const tagId = permanentTag.value?.TagId;
    const keys = [...selectedFileKeys.value];
    if (!tagId || !keys.length) return;
    filePermanentBusy.value = true;
    uiStore.setRequestPending('dataCollectionsMutate');
    try {
      const saved = await dataCollectionsStore.setUnlinkedFilesPermanent(props.labId, keys, keep, tagId);
      if (saved) toast.success(keep ? 'Files will be kept permanently' : 'Permanent protection removed');
    } finally {
      filePermanentBusy.value = false;
      uiStore.setRequestComplete('dataCollectionsMutate');
    }
  }

  async function ensureLabDetailsLoaded(labId: string = props.labId): Promise<void> {
    await labsStore.loadLab(labId);
  }

  /**
   * Serves a cached scan immediately. A full S3 walk only runs when there is no cache,
   * the cache is older than the TTL, or the caller forces a rescan. `labId` is captured
   * up front so a late response cannot be written under a different lab.
   */
  async function loadUnlinkedFiles(opts: { force?: boolean } = {}): Promise<void> {
    const labId = props.labId;
    await ensureLabDetailsLoaded(labId);

    if (!isLaboratoryS3Configured(labsStore.labs[labId])) {
      clearUnlinkedFiles(labId);
      return;
    }

    await dataCollectionsStore.loadUnlinkedScan(labId, opts);
    if (labId === props.labId) await dataCollectionsStore.loadUnlinkedFileTags(labId);
  }

  async function refreshAll(): Promise<void> {
    const labId = props.labId;
    await ensureLabDetailsLoaded(labId);
    const tasks = [loadTags(), loadSamples(), loadSequenceCollections()];
    if (!isLaboratoryS3Configured(labsStore.labs[labId])) {
      clearUnlinkedFiles(labId);
    } else if (activeTab.value === 'files') {
      tasks.push(loadUnlinkedFiles());
    }
    await Promise.all(tasks);
  }

  async function onSampleTagsUpdated(): Promise<void> {
    await loadSamples();
  }

  async function onSampleTagCreated(): Promise<void> {
    await loadTags();
  }

  async function onSampleTagDeleted(): Promise<void> {
    await Promise.all([loadTags(), loadSamples()]);
  }

  onMounted(() => void refreshAll());

  watch(
    activeTab,
    (tab) => {
      emit('update:explorerTab', tab);
      if (tab === 'files') void loadUnlinkedFiles();
    },
    { immediate: true },
  );

  watch(
    () => props.labId,
    () => void refreshAll(),
  );

  watch(
    () => lab.value?.S3Bucket,
    (bucket, previous) => {
      if (bucket === previous) return;
      if (!isLabS3Configured.value) {
        clearUnlinkedFiles();
        return;
      }
      if (activeTab.value === 'files') void loadUnlinkedFiles();
    },
  );

  function openLabSettings(): void {
    emit('open-settings');
  }

  function openImport(): void {
    if (!isLabS3Configured.value) return;
    view.value = 'import';
  }

  function openBuilder(setIds: string[] = [], name = ''): void {
    builderEditingCollection.value = null;
    builderInitialSampleIds.value = setIds;
    builderInitialName.value = name;
    view.value = 'builder';
  }

  async function openBuilderForEdit(collection: LaboratorySequenceCollection): Promise<void> {
    uiStore.setRequestPending('dataCollectionsRunSequenceCollections');
    try {
      const res = await $api.dataCollections.listSequenceCollectionSamples(
        props.labId,
        collection.SequenceCollectionId,
      );
      builderEditingCollection.value = collection;
      builderInitialSampleIds.value = res.SampleIds;
      builderInitialName.value = collection.Name;
      view.value = 'builder';
    } finally {
      uiStore.setRequestComplete('dataCollectionsRunSequenceCollections');
    }
  }

  function onImportCompleted(): void {
    view.value = 'main';
    activeTab.value = 'samples';
    clearUnlinkedFiles();
    void refreshAll();
  }

  function onBuilderSaved(): void {
    view.value = 'main';
    builderEditingCollection.value = null;
    activeTab.value = 'collections';
    void refreshAll();
  }

  function closeBuilder(): void {
    view.value = 'main';
    builderEditingCollection.value = null;
  }

  function launchWorkflow(c: LaboratorySequenceCollection): void {
    runCollection.value = c;
    showRunModal.value = true;
  }

  const deleteCollectionPrimaryMessage = computed(() =>
    collectionToDelete.value ? `Delete collection "${collectionToDelete.value.Name}"?` : '',
  );

  const deleteCollectionSecondaryMessage = computed(() => {
    if (!collectionToDelete.value) return '';
    const n = collectionToDelete.value.SampleCount;
    if (n === 0) {
      return 'This will permanently delete the sequence collection. Its samples and files will not be affected.';
    }
    if (n === 1) {
      return 'This will permanently delete the sequence collection. The 1 sample it contains will not be deleted.';
    }
    return `This will permanently delete the sequence collection. The ${n} samples it contains will not be deleted.`;
  });

  const deleteCollectionBusy = computed(() => uiStore.isRequestPending('dataCollectionsMutate'));

  function openDeleteCollectionDialog(collection: LaboratorySequenceCollection): void {
    collectionToDelete.value = collection;
    isDeleteCollectionDialogOpen.value = true;
  }

  function closeDeleteCollectionDialog(): void {
    isDeleteCollectionDialogOpen.value = false;
    collectionToDelete.value = null;
  }

  async function confirmDeleteCollection(): Promise<void> {
    if (!collectionToDelete.value) return;
    const collectionId = collectionToDelete.value.SequenceCollectionId;
    uiStore.setRequestPending('dataCollectionsMutate');
    try {
      await $api.dataCollections.deleteSequenceCollection(props.labId, collectionId);
      toast.success('Sequence collection deleted');
      closeDeleteCollectionDialog();
      await loadSequenceCollections();
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Failed to delete sequence collection');
    } finally {
      uiStore.setRequestComplete('dataCollectionsMutate');
    }
  }

  function openManageSampleFiles(sample: LaboratorySample): void {
    sampleForManageFiles.value = sample;
    isManageSampleFilesOpen.value = true;
  }

  function closeManageSampleFiles(): void {
    isManageSampleFilesOpen.value = false;
    sampleForManageFiles.value = null;
  }

  async function onSampleFilesChanged(): Promise<void> {
    await Promise.all([loadSamples(), loadSequenceCollections()]);
  }

  const deleteSamplesPrimaryMessage = computed(() => {
    const n = samplesToDelete.value.length;
    if (n === 0) return '';
    if (n === 1) return `Delete sample "${samplesToDelete.value[0].Name}"?`;
    return `Delete ${n} samples?`;
  });

  const deleteSamplesSecondaryMessage =
    'This removes the sample and its links from every file and from any sequence collection that contains it. ' +
    'Files that no longer belong to any sample may be deleted by the nightly retention sweep and cannot be recovered ' +
    '(bucket versioning is off). A file stays only when that file itself has the Permanent tag or a run is still using it. ' +
    'S3 objects are not deleted immediately.';

  const deleteSamplesBusy = computed(() => uiStore.isRequestPending('dataCollectionsMutate'));

  function openDeleteSamplesDialog(selected: LaboratorySample[]): void {
    samplesToDelete.value = selected;
    isDeleteSamplesDialogOpen.value = true;
  }

  function closeDeleteSamplesDialog(): void {
    isDeleteSamplesDialogOpen.value = false;
    samplesToDelete.value = [];
  }

  async function confirmDeleteSamples(): Promise<void> {
    if (!samplesToDelete.value.length) return;
    const toDelete = [...samplesToDelete.value];
    uiStore.setRequestPending('dataCollectionsMutate');
    try {
      let deleted = 0;
      for (const sample of toDelete) {
        const ok = await dataCollectionsStore.deleteSample(props.labId, sample.SampleId);
        if (!ok) break;
        deleted += 1;
      }
      if (deleted === 0) return;
      toast.success(
        deleted === 1 ? `Deleted sample "${toDelete[0].Name}"` : `Deleted ${deleted} samples`,
      );
      const deletedIds = new Set(toDelete.slice(0, deleted).map((s) => s.SampleId));
      selectedSampleIds.value = selectedSampleIds.value.filter((id) => !deletedIds.has(id));
      closeDeleteSamplesDialog();
      await Promise.all([loadSamples(), loadSequenceCollections(), loadTags()]);
    } finally {
      uiStore.setRequestComplete('dataCollectionsMutate');
    }
  }
</script>

<template>
  <div class="data-collections-page flex min-h-0 flex-1 flex-col overflow-hidden">
    <EGImportDataWizard
      v-if="view === 'import'"
      class="min-h-0 flex-1"
      :lab-id="labId"
      :lab="lab"
      :tags="tags"
      @back="view = 'main'"
      @completed="onImportCompleted"
    />

    <EGDataCollectionBuilder
      v-else-if="view === 'builder'"
      class="min-h-0 flex-1"
      :lab-id="labId"
      :lab="lab"
      :samples="samples"
      :initial-set-ids="builderInitialSampleIds"
      :initial-name="builderInitialName"
      :editing-collection="builderEditingCollection"
      @back="closeBuilder"
      @saved="onBuilderSaved"
    />

    <template v-else>
      <div class="flex min-h-0 flex-1 flex-col">
        <div
          v-if="!isLabS3Configured"
          class="mb-3 shrink-0 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900"
        >
          <p v-if="canEditLabDetails">
            This lab does not have a
            <strong>default S3 bucket</strong>
            configured. Open
            <strong>Settings</strong>
            and set
            <strong>Default S3 bucket directory</strong>
            to enable data collections features.
          </p>
          <p v-else>
            This lab does not have a default S3 bucket configured. Ask your
            <strong>organization administrator</strong>
            to set
            <strong>Default S3 bucket directory</strong>
            in lab settings to enable data collections features.
          </p>
          <UButton v-if="canEditLabDetails" class="mt-3" size="sm" variant="outline" @click="openLabSettings">
            Open Settings
          </UButton>
        </div>

        <EGDataCollectionsTabBar
          v-model:active-tab="activeTab"
          class="shrink-0"
          :collection-count="sequenceCollections.length"
          :sample-count="loading && samples.length === 0 ? null : samples.length"
          :file-count="fileCount"
        />

        <EGSequenceCollectionsListTab
          v-if="activeTab === 'collections'"
          :collections="sequenceCollections"
          :loading="loading"
          :search="collectionSearch"
          @update:search="collectionSearch = $event"
          @new-collection="openBuilder()"
          @launch-workflow="launchWorkflow"
          @edit-collection="openBuilderForEdit"
          @delete-collection="openDeleteCollectionDialog"
        />

        <EGSamplesTab
          v-else-if="activeTab === 'samples'"
          :lab-id="labId"
          :s3-configured="isLabS3Configured"
          :samples="samples"
          :tags="tags"
          :sample-id-to-tag-ids="sampleIdToTagIds"
          :sample-id-to-run-usages="sampleIdToRunUsages"
          :loading="loading"
          :selected-ids="selectedSampleIds"
          :search="sampleSearch"
          :tags-filter-untagged="tagsFilterUntagged"
          :tags-filter-tag-ids="tagsFilterTagIds"
          @update:selected-ids="selectedSampleIds = $event"
          @update:search="sampleSearch = $event"
          @update:tags-filter-untagged="tagsFilterUntagged = $event"
          @update:tags-filter-tag-ids="tagsFilterTagIds = $event"
          @import="openImport"
          @build-collection="openBuilder(selectedSampleIds)"
          @manage-files="openManageSampleFiles"
          @delete-samples="openDeleteSamplesDialog"
          @tags-updated="onSampleTagsUpdated"
          @tag-created="onSampleTagCreated"
          @tag-deleted="onSampleTagDeleted"
        />

        <EGUnlinkedFilesTab
          v-else
          :files="unlinkedFiles"
          :loading="filesLoading"
          :selected-keys="selectedFileKeys"
          :search="fileSearch"
          :s3-configured="isLabS3Configured"
          :can-edit-lab-details="canEditLabDetails"
          :s3-bucket="unlinkedMeta.s3Bucket"
          :resolved-prefix="unlinkedMeta.resolvedPrefix"
          :last-scan-label="unlinkedMeta.lastScanLabel"
          :has-samples="samples.length > 0"
          :key-to-is-permanent="fileKeyToIsPermanent"
          :key-to-run-usages="fileKeyToRunUsages"
          :can-set-permanent="!!permanentTag"
          :permanent-busy="filePermanentBusy"
          @update:selected-keys="selectedFileKeys = $event"
          @set-permanent="setSelectedFilesPermanent"
          @update:search="fileSearch = $event"
          @rescan="loadUnlinkedFiles({ force: true })"
          @open-settings="openLabSettings"
          @build-sample="showBuildSampleModal = true"
          @group-with-regex="showRegexGroupModal = true"
          @add-to-sample="showAddToSampleModal = true"
        />
      </div>
    </template>

    <EGBuildSampleModal
      v-model="showBuildSampleModal"
      :lab-id="labId"
      :lab="lab"
      :selected-keys="selectedFileKeys"
      @created="
        () => {
          selectedFileKeys = [];
          activeTab = 'samples';
          clearUnlinkedFiles();
          refreshAll();
        }
      "
    />

    <EGAddToSampleModal
      v-model="showAddToSampleModal"
      :lab-id="labId"
      :lab="lab"
      :file-keys="selectedFileKeys"
      :samples="samples"
      @saved="
        () => {
          selectedFileKeys = [];
          refreshAll();
        }
      "
    />

    <EGBuildSamplesFromRegexModal
      v-model="showRegexGroupModal"
      :lab-id="labId"
      :lab="lab"
      :file-keys="selectedFileKeys"
      @created="
        () => {
          selectedFileKeys = [];
          activeTab = 'samples';
          clearUnlinkedFiles();
          refreshAll();
        }
      "
    />

    <EGRunFromDataCollectionModal v-model="showRunModal" :lab-id="labId" :lab="lab" :data-collection="runCollection" />

    <EGDialog
      v-model="isDeleteCollectionDialogOpen"
      action-label="Delete collection"
      :action-variant="ButtonVariantEnum.enum.destructive"
      cancel-label="Cancel"
      :cancel-variant="ButtonVariantEnum.enum.secondary"
      :primary-message="deleteCollectionPrimaryMessage"
      :secondary-message="deleteCollectionSecondaryMessage"
      :loading="deleteCollectionBusy"
      :buttons-disabled="deleteCollectionBusy"
      @action-triggered="confirmDeleteCollection"
      @update:model-value="(open) => !open && closeDeleteCollectionDialog()"
    />

    <EGManageSampleFilesModal
      v-model="isManageSampleFilesOpen"
      :lab-id="labId"
      :sample="sampleForManageFiles"
      @saved="onSampleFilesChanged"
      @update:model-value="(open) => !open && closeManageSampleFiles()"
    />

    <EGDialog
      v-model="isDeleteSamplesDialogOpen"
      :action-label="samplesToDelete.length === 1 ? 'Delete sample' : 'Delete samples'"
      :action-variant="ButtonVariantEnum.enum.destructive"
      cancel-label="Cancel"
      :cancel-variant="ButtonVariantEnum.enum.secondary"
      :primary-message="deleteSamplesPrimaryMessage"
      :secondary-message="deleteSamplesSecondaryMessage"
      :loading="deleteSamplesBusy"
      :buttons-disabled="deleteSamplesBusy"
      @action-triggered="confirmDeleteSamples"
      @update:model-value="(open) => !open && closeDeleteSamplesDialog()"
    />
  </div>
</template>
