<script setup lang="ts">
  import axios from 'axios';
  import { v4 as uuidv4 } from 'uuid';
  import type { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import type { LaboratoryDataTag } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/data-collections';
  import type { SampleLayout } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/samples';
  import type {
    FileUploadManifest,
    FileUploadRequest,
  } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/easy-genomics-api';
  import {
    DEFAULT_REGEX_GROUPING_PRESET_KEY,
    FASTA_REGEX_GROUPING_PRESET_KEY,
    findDuplicateSampleNames,
    findSharedFasta,
    folderBelowLabRoot,
    REGEX_GROUPING_PRESETS,
    type RegexGroupingPresetKey,
  } from '@easy-genomics/shared-lib/src/app/utils/sample-regex-grouping';
  import { delimiterForFilename, parseDelimitedText } from '@easy-genomics/shared-lib/src/app/utils/delimited-text';
  import { TAG_PRESET_COLORS } from '@easy-genomics/shared-lib/src/app/constants/data-collections';
  import { useDataCollectionsStore, useToastStore, useUiStore } from '@FE/stores';
  import { buildImportDestKey, buildS3CopyJobs } from '@FE/utils/data-collections-copy-jobs';
  import { basenameFromS3Key } from '@FE/utils/data-collections-file-type';
  import { exceedsBatchNameMaxLength } from '@FE/utils/data-collections-name-validation';
  import {
    describeSourceListing,
    type ImportedFileSource,
    locateSharedFasta,
    skipsGroupingStep,
    type SourceListingNotice,
  } from '@FE/utils/data-collections-source-listing';
  import {
    buildLaboratorySourcePrefix,
    buildSourcePrefix,
    buildSourceRootOptions,
    defaultS3ImportLabel,
    folderSearchScopeNote,
    isSourceFolderMissing,
    type SourceRoot,
  } from '@FE/utils/data-collections-source-prefix';
  import { matchSheetToSamples, type SheetTagMatchResult } from '@FE/utils/sheet-tag-matching';

  type ImportSourceKind = 's3' | 'upload';
  type BatchMode = 'new' | 'existing';

  type PendingUploadFile = {
    file: File;
    name: string;
    size: number;
    progress?: number;
    error?: string;
    s3Key?: string;
  };

  const props = defineProps<{
    labId: string;
    lab: Laboratory | null;
    tags: LaboratoryDataTag[];
  }>();

  const emit = defineEmits<{ back: []; completed: [] }>();

  const { $api } = useNuxtApp();
  const toast = useToastStore();
  const uiStore = useUiStore();
  const dataCollectionsStore = useDataCollectionsStore();

  const IMPORT_STEPS = ['Source', 'Group files', 'Tags', 'Review samples', 'Confirm'] as const;

  const step = ref(1);
  const importSource = ref<ImportSourceKind>('s3');
  const sourceBucket = ref('');
  const sourcePrefix = ref('');
  const grantedBuckets = ref<string[]>([]);

  const allowedPrefixes = ref<Record<string, string>>({});
  const wholeBuckets = ref<string[]>([]);
  const sourceRoot = ref<SourceRoot>('laboratory');
  const allowedPrefixForBucket = computed(() => allowedPrefixes.value[sourceBucket.value] ?? '');
  const allowsWholeBucketForBucket = computed(() => wholeBuckets.value.includes(sourceBucket.value));
  const searchesAllowedFolder = computed(() => sourceRoot.value === 'allowed' && !!allowedPrefixForBucket.value);
  const searchesWholeBucket = computed(() => sourceRoot.value === 'bucket' && allowsWholeBucketForBucket.value);
  /** The allowed folder chosen in "Search in", or '' when the wizard searches this lab's own folder. */
  const selectedAllowedFolder = computed(() => (searchesAllowedFolder.value ? allowedPrefixForBucket.value : ''));
  const sourceFolderMissing = computed(() => isSourceFolderMissing(sourcePrefix.value, selectedAllowedFolder.value));
  const sourceRootOptions = computed(() =>
    buildSourceRootOptions(allowedPrefixForBucket.value, allowsWholeBucketForBucket.value),
  );
  const prefixHint = computed(() => {
    if (searchesWholeBucket.value) return 'from the bucket root';
    return selectedAllowedFolder.value ? `optional, inside ${selectedAllowedFolder.value}` : "inside this lab's folder";
  });

  const folderScopeNote = computed(() => folderSearchScopeNote(searchesWholeBucket.value, selectedAllowedFolder.value));

  const folderInfoOpen = ref(false);

  /**
   * Keyboard toggle for the hover popover. Clicks on the trigger are prevented, so a hover followed by a click (or a
   * tap after touchstart) doesn't toggle the panel straight back shut; that also stops Headless from handling a
   * synthetic click, so the key toggles the open state directly.
   */
  function onFolderInfoKeydown(e: KeyboardEvent): void {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    folderInfoOpen.value = !folderInfoOpen.value;
  }

  watch(sourceBucket, () => {
    sourceRoot.value = 'laboratory';
  });

  /** The one place the wizard turns the typed Prefix into the absolute prefix it lists, and later copies from. */
  function resolveSourcePrefix(lab: Pick<Laboratory, 'OrganizationId' | 'LaboratoryId'>): string {
    if (searchesWholeBucket.value) return buildSourcePrefix('', sourcePrefix.value);
    return searchesAllowedFolder.value
      ? buildSourcePrefix(allowedPrefixForBucket.value, sourcePrefix.value)
      : buildLaboratorySourcePrefix(lab, sourcePrefix.value);
  }
  const presetKey = ref<RegexGroupingPresetKey>(DEFAULT_REGEX_GROUPING_PRESET_KEY);
  const regexPattern = ref(REGEX_GROUPING_PRESETS[DEFAULT_REGEX_GROUPING_PRESET_KEY].pattern);
  const sourceFiles = ref<string[]>([]);
  const sourceListingNotice = ref<SourceListingNotice | null>(null);
  const autoGroupedOnePerFastaFile = ref(false);
  const { proposedSets, unmatchedFiles, patternError, refreshPreview, resetPreview } = useRegexGroupingPreview(
    sourceFiles,
    regexPattern,
  );
  const sharedFastaFiles = computed(() => findSharedFasta(sourceFiles.value, unmatchedFiles.value));
  const skippedFiles = computed(() => unmatchedFiles.value.filter((file) => !sharedFastaFiles.value.includes(file)));
  const excludedSamples = ref<Set<string>>(new Set());
  const tagSheetRows = ref<string[][]>([]);
  const tagSheetError = ref<string>('');
  const nameColumnIndex = ref<number>(-1);
  const tagColumnIndex = ref<number>(-1);
  const submitting = ref(false);
  const batchMode = ref<BatchMode>('new');
  const newBatchName = ref('');
  const selectedExistingBatchId = ref<string | undefined>(undefined);

  const uploadTransactionId = ref(uuidv4());
  const pendingUploadFiles = ref<PendingUploadFile[]>([]);
  const uploadedKeysByName = ref<Record<string, string>>({});
  const sharedFastaLocations = computed(() => {
    const source: ImportedFileSource =
      importSource.value === 'upload'
        ? { kind: 'upload', bucket: props.lab?.S3Bucket ?? '', uploadedKeysByName: uploadedKeysByName.value }
        : { kind: 's3', bucket: sourceBucket.value };
    return locateSharedFasta(sharedFastaFiles.value, source);
  });
  const isDropzoneActive = ref(false);
  const uploading = ref(false);
  const fileInputRef = ref<HTMLInputElement | null>(null);

  const MAX_FILE_SIZE = 5 * 1024 * 1024 * 1024;

  watch(importSource, (kind) => {
    sourceFiles.value = [];
    resetPreview();
    excludedSamples.value = new Set();
    uploadedKeysByName.value = {};
    pendingUploadFiles.value = [];
    step.value = 1;
    if (kind === 'upload') uploadTransactionId.value = uuidv4();
  });

  watch(presetKey, (k) => {
    regexPattern.value = REGEX_GROUPING_PRESETS[k].pattern;
  });

  watch([importSource, sourceBucket, sourcePrefix, sourceRoot], () => {
    sourceListingNotice.value = null;
  });

  watch(step, (n) => {
    if (n === 5 && !newBatchName.value.trim()) {
      newBatchName.value = importLabel.value;
    }
  });

  const batchTags = computed(() => props.tags.filter((t) => t.Kind === 'batch'));

  const newBatchNameInvalid = computed(() => exceedsBatchNameMaxLength(newBatchName.value));

  const confirmBatchLabel = computed(() => {
    if (batchMode.value === 'existing') {
      const tag = batchTags.value.find((t) => t.TagId === selectedExistingBatchId.value);
      return tag?.Name ?? '—';
    }
    return newBatchName.value.trim() || '—';
  });

  const canConfirmImport = computed(() => {
    if (batchMode.value === 'existing') return !!selectedExistingBatchId.value;
    const trimmed = newBatchName.value.trim();
    return trimmed.length > 0 && !newBatchNameInvalid.value;
  });

  const activeSets = computed(() => proposedSets.value.filter((s) => !excludedSamples.value.has(s.groupKey)));

  const stats = computed(() => {
    const paired = activeSets.value.filter((s) => s.status === 'paired').length;
    const single = activeSets.value.filter((s) => s.status === 'single_end').length;
    const review = activeSets.value.filter((s) => s.status === 'needs_review').length;
    const assembled = activeSets.value.filter((s) => s.status === 'assembled').length;
    const pairedWithFasta = activeSets.value.filter(
      (s) => s.status === 'paired' && s.layout === 'paired_end_with_extras',
    ).length;
    return { paired, pairedWithFasta, single, review, assembled, total: activeSets.value.length };
  });
  const duplicateSampleNames = computed(() => findDuplicateSampleNames(activeSets.value));
  const repeatedSampleIds = computed(
    () => new Set(findDuplicateSampleNames(proposedSets.value).map((duplicate) => duplicate.sampleId.toLowerCase())),
  );

  const sheetHeaders = computed<string[]>(() => tagSheetRows.value[0] ?? []);
  const columnOptions = computed(() =>
    sheetHeaders.value.map((header, index) => ({ label: header || `Column ${index + 1}`, value: index })),
  );
  const tagMatch = computed<SheetTagMatchResult | null>(() => {
    if (!tagSheetRows.value.length || nameColumnIndex.value < 0 || tagColumnIndex.value < 0) return null;
    return matchSheetToSamples({
      rows: tagSheetRows.value,
      nameColumnIndex: nameColumnIndex.value,
      tagColumnIndex: tagColumnIndex.value,
      sampleNames: proposedSets.value.map((s) => s.sampleId),
      existingTags: props.tags,
    });
  });

  const importLabel = computed(() => {
    if (importSource.value === 'upload') {
      return `upload-${new Date().toISOString().slice(0, 10)}`;
    }
    return defaultS3ImportLabel(sourcePrefix.value, selectedAllowedFolder.value, sourceBucket.value);
  });

  const confirmSourceLabel = computed(() => {
    if (importSource.value === 'upload') {
      return `Upload from computer (${pendingUploadFiles.value.length} files)`;
    }
    if (!props.lab) return `s3://${sourceBucket.value}/`;
    return `s3://${sourceBucket.value}/${resolveSourcePrefix(props.lab)}`;
  });

  const canContinueStep1 = computed(() => {
    if (importSource.value === 's3') {
      return (
        sourceBucket.value.trim().length > 0 &&
        grantedBuckets.value.includes(sourceBucket.value) &&
        !sourceFolderMissing.value
      );
    }
    return pendingUploadFiles.value.length > 0 && !uploading.value;
  });

  const uploadProgressSummary = computed(() => {
    const total = pendingUploadFiles.value.length;
    if (!total) return '';
    const done = pendingUploadFiles.value.filter((f) => f.progress === 100).length;
    const failed = pendingUploadFiles.value.filter((f) => f.error).length;
    if (uploading.value) return `Uploading ${done}/${total}…`;
    if (failed) return `${failed} failed · ${done}/${total} uploaded`;
    if (done === total) return `${total} files uploaded`;
    return `${total} files selected`;
  });

  function addFilesFromList(fileList: FileList | File[]): void {
    const incoming = Array.from(fileList);
    const existing = new Set(pendingUploadFiles.value.map((f) => f.name));
    for (const file of incoming) {
      if (existing.has(file.name)) continue;
      if (file.size > MAX_FILE_SIZE) {
        toast.error(`${file.name} exceeds the 5 GB upload limit`);
        continue;
      }
      if (file.size < 1) continue;
      pendingUploadFiles.value.push({ file, name: file.name, size: file.size });
      existing.add(file.name);
    }
  }

  function onFileInputChange(e: Event): void {
    const input = e.target as HTMLInputElement;
    if (input.files?.length) addFilesFromList(input.files);
    input.value = '';
  }

  function onDrop(e: DragEvent): void {
    isDropzoneActive.value = false;
    if (e.dataTransfer?.files?.length) addFilesFromList(e.dataTransfer.files);
  }

  function removePendingFile(name: string): void {
    pendingUploadFiles.value = pendingUploadFiles.value.filter((f) => f.name !== name);
  }

  async function uploadPendingFiles(): Promise<boolean> {
    if (!props.lab?.S3Bucket || !pendingUploadFiles.value.length) return false;

    uploading.value = true;
    uiStore.setRequestPending('dataCollectionsMutate');
    uploadedKeysByName.value = {};

    try {
      const request: FileUploadRequest = {
        LaboratoryId: props.labId,
        TransactionId: uploadTransactionId.value,
        Platform: 'AWS HealthOmics',
        Files: pendingUploadFiles.value.map((f) => ({ Name: f.name, Size: f.size })),
      };

      const manifest: FileUploadManifest = await $api.uploads.getFileUploadManifest(request);
      const urlByName = new Map(manifest.Files.map((f) => [f.Name, { url: f.S3Url, key: f.Key }]));

      const results = await Promise.allSettled(
        pendingUploadFiles.value.map(async (entry) => {
          const info = urlByName.get(entry.name);
          if (!info) throw new Error('No upload URL in manifest');
          entry.progress = 0;
          entry.error = undefined;
          await axios.put(info.url, entry.file, {
            onUploadProgress: (ev) => {
              if (ev.total) entry.progress = Math.round((ev.loaded * 100) / ev.total);
            },
          });
          entry.progress = 100;
          entry.s3Key = info.key;
          uploadedKeysByName.value[entry.name] = info.key;
        }),
      );

      const failed = results.filter((r) => r.status === 'rejected').length;
      if (failed > 0) {
        results.forEach((r, i) => {
          if (r.status === 'rejected') {
            pendingUploadFiles.value[i].error = r.reason instanceof Error ? r.reason.message : 'Upload failed';
          }
        });
        toast.error(`${failed} file(s) failed to upload`);
        return false;
      }

      sourceFiles.value = pendingUploadFiles.value.map((f) => f.name);
      refreshPreview();
      return true;
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Upload failed');
      return false;
    } finally {
      uploading.value = false;
      uiStore.setRequestComplete('dataCollectionsMutate');
    }
  }

  onMounted(async () => {
    if (props.lab?.S3Bucket) {
      sourceBucket.value = props.lab.S3Bucket;
    }
    try {
      const res = await $api.s3Access.listGrantedBuckets(props.labId);
      grantedBuckets.value = res.buckets;
      allowedPrefixes.value = res.allowedPrefixes ?? {};
      wholeBuckets.value = res.wholeBuckets ?? [];
      if (!sourceBucket.value && res.buckets.length) {
        sourceBucket.value = res.buckets[0];
      }
    } catch (e) {
      console.error(e);
      toast.error('Failed to load granted S3 buckets');
    }
  });

  function continueAfterListing(): void {
    const presetWasAutomatic = autoGroupedOnePerFastaFile.value;
    autoGroupedOnePerFastaFile.value = skipsGroupingStep(sourceFiles.value, sourceListingNotice.value);
    // Set the pattern as well as the key: the user may have edited the regex while the key stayed the same.
    if (autoGroupedOnePerFastaFile.value) {
      presetKey.value = FASTA_REGEX_GROUPING_PRESET_KEY;
      regexPattern.value = REGEX_GROUPING_PRESETS[FASTA_REGEX_GROUPING_PRESET_KEY].pattern;
      step.value = 3;
      return;
    }
    // The FASTA preset came from the previous listing, not from the user, so this listing starts on the default.
    if (presetWasAutomatic) {
      presetKey.value = DEFAULT_REGEX_GROUPING_PRESET_KEY;
      regexPattern.value = REGEX_GROUPING_PRESETS[DEFAULT_REGEX_GROUPING_PRESET_KEY].pattern;
    }
    step.value = 2;
  }

  async function loadSourceFiles(): Promise<void> {
    if (importSource.value === 'upload') {
      const ok = await uploadPendingFiles();
      if (ok) continueAfterListing();
      return;
    }

    if (!props.lab?.S3Bucket) return;
    if (!grantedBuckets.value.includes(sourceBucket.value)) {
      toast.error('Selected source bucket is not authorized for this laboratory');
      return;
    }
    sourceListingNotice.value = null;
    uiStore.setRequestPending('dataCollectionsList');
    try {
      const listing = await dataCollectionsStore.fetchLaboratoryBucketObjects({
        LaboratoryId: props.labId,
        S3Bucket: sourceBucket.value,
        S3Prefix: resolveSourcePrefix(props.lab),
        MaxTotalKeys: 5000,
      });
      if (!listing) return;

      sourceFiles.value = (listing.Contents || []).map((o) => o.Key!);
      refreshPreview();
      sourceListingNotice.value = describeSourceListing(listing);
      if (sourceListingNotice.value?.kind === 'empty') return;
      continueAfterListing();
    } finally {
      uiStore.setRequestComplete('dataCollectionsList');
    }
  }

  function toggleExclude(groupKey: string): void {
    const next = new Set(excludedSamples.value);
    if (next.has(groupKey)) next.delete(groupKey);
    else next.add(groupKey);
    excludedSamples.value = next;
  }

  function resolveDestKeyForFile(fileName: string, listedSourcePrefix: string, destPrefix: string): string {
    if (importSource.value === 'upload') {
      const base = basenameFromS3Key(fileName);
      const key = uploadedKeysByName.value[base];
      if (!key) throw new Error(`Missing uploaded key for ${base}`);
      return key;
    }
    return buildImportDestKey(fileName, listedSourcePrefix, destPrefix);
  }

  async function handleTagSheetFile(event: Event): Promise<void> {
    const inputEl = event.target as HTMLInputElement;
    const file = inputEl.files?.[0];
    inputEl.value = '';
    nameColumnIndex.value = -1;
    tagColumnIndex.value = -1;
    if (!file) return;
    try {
      const rows = parseDelimitedText(await file.text(), delimiterForFilename(file.name));
      if (rows.length < 2 || (rows[0] ?? []).length === 0) {
        tagSheetRows.value = [];
        tagSheetError.value = 'The sheet needs a header row and at least one data row.';
        return;
      }
      tagSheetRows.value = rows;
      tagSheetError.value = '';
    } catch {
      tagSheetRows.value = [];
      tagSheetError.value = 'Could not read that file. Please upload a CSV or TSV.';
    }
  }

  /** Create any missing tags, then resolve each sample's tag names to tag IDs. */
  async function resolveSampleTagIds(): Promise<Record<string, string[]>> {
    const match = tagMatch.value;
    if (!match) return {};
    const idByName = new Map<string, string>();
    for (const t of props.tags) idByName.set(t.Name.trim().toLowerCase(), t.TagId);

    for (let i = 0; i < match.tagsToCreate.length; i += 1) {
      const created = await $api.dataCollections.createTag({
        LaboratoryId: props.labId,
        Name: match.tagsToCreate[i].name,
        ColorHex: TAG_PRESET_COLORS[i % TAG_PRESET_COLORS.length],
      });
      idByName.set(created.Name.trim().toLowerCase(), created.TagId);
    }

    const resolved: Record<string, string[]> = {};
    for (const [sampleName, tagNames] of Object.entries(match.perSample)) {
      const ids = tagNames
        .map((name) => idByName.get(name.trim().toLowerCase()))
        .filter((id): id is string => Boolean(id));
      if (ids.length) resolved[sampleName] = ids;
    }
    return resolved;
  }

  async function confirmImport(): Promise<void> {
    if (!props.lab?.S3Bucket) return;
    submitting.value = true;
    uiStore.setRequestPending('dataCollectionsMutate');
    try {
      const labRoot = `${props.lab.OrganizationId}/${props.lab.LaboratoryId}/`;
      const destPrefix = `${labRoot}imports/${importLabel.value}/`;
      const listedSourcePrefix = resolveSourcePrefix(props.lab);

      const resolvedTagIds = await resolveSampleTagIds();

      const sequenceSets = activeSets.value.map((s) => ({
        Name: s.sampleId,
        Layout: s.layout as SampleLayout,
        Keys: s.files.map((f) => resolveDestKeyForFile(f.fileName, listedSourcePrefix, destPrefix)),
        TagIds: resolvedTagIds[s.sampleId],
        FilenameRegex: regexPattern.value,
      }));

      const copyJobs =
        importSource.value === 's3'
          ? buildS3CopyJobs(
              activeSets.value.flatMap((s) => s.files),
              sourceBucket.value,
              listedSourcePrefix,
              destPrefix,
            )
          : undefined;

      const res = await $api.dataCollections.bulkCreateSamples({
        LaboratoryId: props.labId,
        S3Bucket: props.lab.S3Bucket,
        ImportLabel: importLabel.value,
        Samples: sequenceSets,
        CopyJobs: copyJobs,
        ...(batchMode.value === 'new'
          ? { NewBatchName: newBatchName.value.trim() }
          : { BatchTagId: selectedExistingBatchId.value! }),
      });

      toast.success(`Created ${res.CreatedCount} samples`);
      emit('completed');
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : 'Import failed');
    } finally {
      submitting.value = false;
      uiStore.setRequestComplete('dataCollectionsMutate');
    }
  }
</script>

<template>
  <div class="flex min-h-0 flex-1 flex-col">
    <button type="button" class="hover:text-primary mb-3 w-fit text-sm text-gray-500" @click="emit('back')">
      ← Back to Data Collections
    </button>
    <h1 class="mb-1 text-2xl font-medium">Import data</h1>
    <p class="mb-4 text-sm text-gray-500">Bring files in and build samples in one flow.</p>

    <div class="flex min-h-0 flex-1 flex-col overflow-hidden rounded-t-xl border border-gray-200 bg-white">
      <div class="flex border-b border-gray-200 bg-gray-50 text-sm">
        <div
          v-for="(title, index) in IMPORT_STEPS"
          :key="title"
          class="flex-1 border-r border-gray-100 px-4 py-3 last:border-r-0"
          :class="{ 'bg-white font-medium': step === index + 1 }"
        >
          {{ title }}
        </div>
      </div>

      <!-- Step 1: Source -->
      <div v-if="step === 1" class="flex-1 overflow-y-auto p-6">
        <h3 class="mb-2 font-medium">Where are the files?</h3>
        <p class="mb-4 text-sm text-gray-500">
          Pick a source. Files are copied or uploaded into the lab bucket on import — external originals are never
          modified.
        </p>

        <div class="mb-6 grid max-w-2xl grid-cols-1 gap-3 sm:grid-cols-2">
          <button
            type="button"
            class="rounded-lg border-2 p-4 text-left transition-colors"
            :class="importSource === 's3' ? 'border-primary bg-primary-50' : 'border-gray-200 hover:border-gray-300'"
            @click="importSource = 's3'"
          >
            <div class="mb-1 text-sm font-medium">Amazon S3</div>
            <div class="mb-2 text-xs text-gray-500">Connected</div>
            <p class="text-xs text-gray-500">
              Import files from this lab's folder, or a folder or whole bucket a system admin allowed for it.
            </p>
          </button>

          <button
            type="button"
            class="rounded-lg border-2 p-4 text-left transition-colors"
            :class="
              importSource === 'upload' ? 'border-primary bg-primary-50' : 'border-gray-200 hover:border-gray-300'
            "
            @click="importSource = 'upload'"
          >
            <div class="mb-1 text-sm font-medium">Upload from computer</div>
            <div class="mb-2 text-xs text-gray-500">Drag &amp; drop</div>
            <p class="text-xs text-gray-500">For local files. Browser upload directly into the lab bucket.</p>
          </button>
        </div>

        <div v-if="importSource === 's3'">
          <UFormGroup label="Source bucket" class="mb-4">
            <USelect
              v-model="sourceBucket"
              :options="grantedBuckets.map((b) => ({ label: b, value: b }))"
              placeholder="Select a bucket"
            />
          </UFormGroup>
          <UFormGroup v-if="sourceRootOptions.length > 1" label="Search in" class="mb-4">
            <USelect v-model="sourceRoot" :options="sourceRootOptions" class="font-mono" />
          </UFormGroup>
          <UFormGroup
            label="Folder"
            :hint="prefixHint"
            :required="!selectedAllowedFolder"
            :help="sourceFolderMissing ? 'Enter a folder to continue.' : undefined"
          >
            <template #label>
              Folder
              <UPopover
                v-model:open="folderInfoOpen"
                mode="hover"
                :popper="{ placement: 'top-start', locked: true }"
                :ui="{ background: 'bg-zinc-900', ring: 'ring-0', rounded: 'rounded-xl', shadow: 'shadow-xl' }"
                class="ml-1 inline-flex align-middle"
              >
                <span
                  tabindex="0"
                  class="focus-visible:ring-primary-500 inline-flex rounded-full focus:outline-none focus-visible:ring-2"
                  aria-label="How the folder search works"
                  @click.prevent
                  @keydown="onFolderInfoKeydown"
                >
                  <UIcon name="i-heroicons-information-circle" class="text-muted h-4 w-4" aria-hidden="true" />
                </span>
                <template #panel>
                  <div class="w-[min(23rem,calc(100vw-2rem))] text-white">
                    <div class="space-y-3 p-4">
                      <h3 class="text-sm font-semibold">Searches sub-folders</h3>
                      <p class="text-[13px] leading-relaxed text-zinc-200">
                        We search this folder, the folders inside it, and the folders inside those. Deeper folders, and
                        any
                        <code class="font-mono">results/</code>
                        ,
                        <code class="font-mono">work/</code>
                        or
                        <code class="font-mono">workflow-definitions/</code>
                        folder, are skipped. Pick the lowest folder that holds all your files to keep unrelated runs
                        out.
                      </p>
                      <pre class="whitespace-pre-wrap rounded-lg bg-white/5 px-3 py-2.5 font-mono text-xs leading-6">
sequencing/run-1/ <span class="text-green-400">✓</span>
  sample_A_R1.fastq.gz <span class="text-green-400">✓</span>
  lane2/sample_B_R1.fastq.gz <span class="text-green-400">✓</span>
sequencing/run-2/ (not searched)</pre>
                    </div>
                    <p class="break-words border-t border-white/10 px-4 py-3 text-xs leading-relaxed text-zinc-400">
                      {{ folderScopeNote }}
                    </p>
                  </div>
                </template>
              </UPopover>
            </template>
            <UInput
              v-model="sourcePrefix"
              placeholder="sequencing/run-1/"
              class="font-mono"
              aria-label="Folder"
              :aria-required="!selectedAllowedFolder"
            />
          </UFormGroup>
          <p v-if="sourceBucket" class="text-text-muted mt-1 break-all font-mono text-xs" role="status">
            Searches {{ confirmSourceLabel }}
          </p>
          <p v-if="sourceListingNotice?.kind === 'empty'" class="mt-2 break-all text-xs text-amber-600" role="status">
            {{ sourceListingNotice.message }}
          </p>
          <p v-if="!grantedBuckets.length" class="text-text-muted mt-2 text-xs" role="status">
            No authorized S3 buckets for this lab. Ask an organization admin to grant bucket access.
          </p>
        </div>

        <div v-else>
          <input
            ref="fileInputRef"
            type="file"
            multiple
            accept=".fastq,.fq,.gz,.fasta,.fa,.fna,.fa.gz"
            class="hidden"
            @change="onFileInputChange"
          />
          <div
            class="rounded-lg border-2 border-dashed p-8 text-center transition-colors"
            :class="isDropzoneActive ? 'border-primary bg-primary-50' : 'border-gray-200'"
            @dragenter.prevent="isDropzoneActive = true"
            @dragleave.prevent="isDropzoneActive = false"
            @dragover.prevent
            @drop.prevent="onDrop"
          >
            <p class="mb-3 text-sm text-gray-600">
              <span v-if="isDropzoneActive" class="text-primary font-medium">Drop files here</span>
              <span v-else>Drag and drop your files here, or</span>
            </p>
            <UButton variant="outline" size="sm" :disabled="uploading" @click="fileInputRef?.click()">
              Choose files
            </UButton>
            <p v-if="uploadProgressSummary" class="mt-3 text-xs text-gray-500">{{ uploadProgressSummary }}</p>
          </div>

          <ul
            v-if="pendingUploadFiles.length"
            class="mt-4 max-h-48 divide-y overflow-y-auto rounded-lg border border-gray-200"
          >
            <li v-for="f in pendingUploadFiles" :key="f.name" class="flex items-center gap-3 px-3 py-2 text-sm">
              <span class="flex-1 truncate font-mono text-xs">{{ f.name }}</span>
              <span class="shrink-0 text-xs text-gray-400">{{ (f.size / (1024 * 1024)).toFixed(1) }} MB</span>
              <span v-if="f.progress != null && f.progress < 100" class="text-primary shrink-0 text-xs">
                {{ f.progress }}%
              </span>
              <span v-else-if="f.progress === 100" class="shrink-0 text-xs text-green-600">done</span>
              <span v-if="f.error" class="shrink-0 text-xs text-red-600">{{ f.error }}</span>
              <button
                v-if="!uploading"
                type="button"
                class="shrink-0 text-xs text-gray-400 hover:text-red-600"
                @click="removePendingFile(f.name)"
              >
                Remove
              </button>
            </li>
          </ul>
        </div>
      </div>

      <!-- Step 2: Pattern -->
      <div v-else-if="step === 2" class="flex-1 overflow-y-auto p-6">
        <h3 class="mb-2 font-medium">How are files grouped?</h3>
        <div class="mb-4 flex flex-wrap gap-2">
          <UButton
            v-for="(preset, key) in REGEX_GROUPING_PRESETS"
            :key="key"
            size="xs"
            :variant="presetKey === key ? 'solid' : 'outline'"
            @click="presetKey = key as RegexGroupingPresetKey"
          >
            {{ preset.label }}
          </UButton>
        </div>
        <UFormGroup label="Regex" :error="patternError">
          <UInput v-model="regexPattern" class="font-mono text-xs" />
        </UFormGroup>
        <p class="mt-4 text-sm text-gray-500">
          From {{ sourceFiles.length }} files →
          <strong>{{ proposedSets.length }} samples</strong>
        </p>
        <p v-if="sourceListingNotice?.kind === 'truncated'" class="mt-2 text-sm text-amber-600" role="status">
          {{ sourceListingNotice.message }}
        </p>
        <EGRegexUnmatchedNotice
          :unmatched-files="skippedFiles"
          :proposed-set-count="proposedSets.length"
          notice-class="mt-4"
        />
        <EGSharedFastaNotice :files="sharedFastaLocations" notice-class="mt-4" />
      </div>

      <!-- Step 3: Tags (optional) -->
      <div v-else-if="step === 3" class="flex-1 overflow-y-auto p-6">
        <h3 class="mb-2 font-medium">Tag samples from a sheet (optional)</h3>
        <p class="mb-4 text-sm text-gray-500">
          Upload a sheet listing your samples and a tag column. Rows are matched to the
          {{ proposedSets.length }} samples above by name; missing tags are created on import.
        </p>

        <input type="file" accept=".csv,.tsv,.txt" class="mb-2 block text-sm" @change="handleTagSheetFile" />
        <p v-if="tagSheetError" class="mb-4 text-sm text-red-600">{{ tagSheetError }}</p>

        <div v-if="tagSheetRows.length" class="mt-4 grid grid-cols-2 gap-4">
          <UFormGroup label="Sample-name column">
            <USelect v-model="nameColumnIndex" :options="columnOptions" placeholder="Select column" />
          </UFormGroup>
          <UFormGroup label="Tag column">
            <USelect v-model="tagColumnIndex" :options="columnOptions" placeholder="Select column" />
          </UFormGroup>
        </div>

        <div v-if="tagMatch" class="mt-6 space-y-2 text-sm">
          <p v-if="tagMatch.existingTagHits.length">
            <strong>Existing tags applied:</strong>
            {{ tagMatch.existingTagHits.map((t) => `${t.name} (${t.sampleCount})`).join(', ') }}
          </p>
          <p v-if="tagMatch.tagsToCreate.length" class="text-primary-600">
            <strong>Tags to create:</strong>
            {{ tagMatch.tagsToCreate.map((t) => `${t.name} (${t.sampleCount})`).join(', ') }}
          </p>
          <p v-for="w in tagMatch.typoWarnings" :key="w.name" class="text-amber-600">
            ⚠ "{{ w.name }}" is {{ w.distance }} edit(s) from existing tag "{{ w.nearest }}" — possible typo?
          </p>
          <p v-if="tagMatch.rejected.length" class="text-red-600">
            <strong>Skipped:</strong>
            {{ tagMatch.rejected.map((r) => `${r.name} — ${r.reason}`).join('; ') }}
          </p>
          <p v-if="tagMatch.unmatchedRows.length" class="text-gray-500">
            {{ tagMatch.unmatchedRows.length }} sheet row(s) matched no sample and were ignored.
          </p>
          <p v-if="tagMatch.unmatchedSampleNames.length" class="text-gray-500">
            {{ tagMatch.unmatchedSampleNames.length }} sample(s) had no sheet row and stay untagged.
          </p>
        </div>
      </div>

      <!-- Step 4: Build -->
      <div v-else-if="step === 4" class="flex min-h-0 flex-1 flex-col">
        <div class="flex gap-2 border-b p-4 text-xs">
          <template v-if="!autoGroupedOnePerFastaFile">
            <span class="rounded-full bg-green-100 px-2 py-1 text-green-800">
              {{ stats.paired }} paired
              <template v-if="stats.pairedWithFasta">· {{ stats.pairedWithFasta }} with FASTA</template>
            </span>
            <span class="rounded-full bg-blue-100 px-2 py-1 text-blue-800">{{ stats.single }} single-end</span>
          </template>
          <span v-if="stats.assembled" class="rounded-full bg-purple-100 px-2 py-1 text-purple-800">
            {{ stats.assembled }} assembled
          </span>
          <span v-if="stats.review" class="rounded-full bg-amber-100 px-2 py-1 text-amber-800">
            {{ stats.review }} needs review
          </span>
        </div>
        <EGRegexUnmatchedNotice
          v-if="autoGroupedOnePerFastaFile"
          :unmatched-files="unmatchedFiles"
          :proposed-set-count="proposedSets.length"
          notice-class="mx-4 mt-4"
        />
        <EGSharedFastaNotice :files="sharedFastaLocations" notice-class="mx-4 mt-4" />
        <EGDuplicateSampleNamesNotice :duplicates="duplicateSampleNames" notice-class="mx-4 mt-4" />
        <div class="flex-1 overflow-y-auto">
          <table class="w-full text-sm">
            <thead class="sticky top-0 bg-gray-50">
              <tr>
                <th class="p-3 text-left">Sample ID</th>
                <th class="p-3 text-left">Files</th>
                <th class="p-3 text-left">Status</th>
                <th class="p-3" />
              </tr>
            </thead>
            <tbody>
              <tr
                v-for="s in proposedSets"
                :key="s.groupKey"
                class="border-t"
                :class="{ 'opacity-40': excludedSamples.has(s.groupKey) }"
              >
                <td class="p-3 font-medium">
                  {{ s.sampleId }}
                  <span
                    v-if="repeatedSampleIds.has(s.sampleId.toLowerCase()) && folderBelowLabRoot(s.folder)"
                    class="block break-all font-mono text-xs font-normal text-gray-400"
                  >
                    {{ folderBelowLabRoot(s.folder) }}
                  </span>
                </td>
                <td class="p-3 font-mono text-xs">
                  {{ s.files.map((f) => basenameFromS3Key(f.fileName)).join(', ') }}
                </td>
                <td class="p-3 text-xs">{{ s.status }}</td>
                <td class="p-3 text-right">
                  <button type="button" class="text-xs text-red-600" @click="toggleExclude(s.groupKey)">
                    {{ excludedSamples.has(s.groupKey) ? 'Include' : 'Exclude' }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <!-- Step 5: Confirm -->
      <div v-else class="flex-1 overflow-y-auto p-6">
        <h3 class="mb-4 font-medium">Confirm &amp; create</h3>
        <dl class="mb-6 max-w-md space-y-2 text-sm">
          <div class="flex justify-between gap-4">
            <dt class="shrink-0 text-gray-500">Source</dt>
            <dd class="break-all text-right font-mono text-xs">{{ confirmSourceLabel }}</dd>
          </div>
          <div class="flex justify-between">
            <dt class="text-gray-500">Samples</dt>
            <dd>{{ stats.total }}</dd>
          </div>
          <div class="flex justify-between">
            <dt class="text-gray-500">Destination</dt>
            <dd class="font-mono">s3://{{ lab?.S3Bucket }}/</dd>
          </div>
          <div class="flex justify-between">
            <dt class="text-gray-500">Batch</dt>
            <dd>{{ confirmBatchLabel }}</dd>
          </div>
        </dl>

        <div class="max-w-md space-y-4">
          <h4 class="text-sm font-medium">Assign batch</h4>
          <p class="text-sm text-gray-500">
            All {{ stats.total }} samples in this import will be grouped under one batch.
          </p>

          <div class="flex flex-wrap gap-2">
            <UButton size="xs" :variant="batchMode === 'new' ? 'solid' : 'outline'" @click="batchMode = 'new'">
              Create new batch
            </UButton>
            <UButton
              size="xs"
              :variant="batchMode === 'existing' ? 'solid' : 'outline'"
              :disabled="!batchTags.length"
              @click="batchMode = 'existing'"
            >
              Use existing batch
            </UButton>
          </div>

          <UFormGroup
            v-if="batchMode === 'new'"
            label="Batch name"
            :error="newBatchNameInvalid ? 'Batch name is too long (max 250 characters)' : undefined"
          >
            <UInput v-model="newBatchName" placeholder="Enter batch name" />
          </UFormGroup>

          <UFormGroup v-else label="Existing batch">
            <USelect
              v-model="selectedExistingBatchId"
              :options="batchTags.map((t) => ({ label: t.Name, value: t.TagId }))"
              placeholder="Select a batch"
            />
          </UFormGroup>
        </div>
      </div>

      <div class="flex justify-between border-t bg-white p-4">
        <UButton v-if="step > 1" variant="ghost" @click="step--">Back</UButton>
        <div v-else />
        <UButton v-if="step === 1" :disabled="!canContinueStep1" :loading="uploading" @click="loadSourceFiles">
          {{ importSource === 'upload' ? 'Upload & continue to pattern' : 'Continue to pattern' }}
        </UButton>
        <UButton v-else-if="step === 2" :disabled="!!patternError" @click="step = 3">Continue to tags</UButton>
        <UButton v-else-if="step === 3" @click="step = 4">Continue to review</UButton>
        <UButton v-else-if="step === 4" @click="step = 5">Continue to confirm</UButton>
        <UButton v-else :loading="submitting" :disabled="!canConfirmImport" @click="confirmImport">
          {{ importSource === 's3' ? `Copy & create ${stats.total} samples` : `Create ${stats.total} samples` }}
        </UButton>
      </div>
    </div>
  </div>
</template>
