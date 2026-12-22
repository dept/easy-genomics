import type {
  LaboratoryRunUsageSummary,
  UnlinkedBucketObjectsResponse,
} from '@easy-genomics/shared-lib/src/app/types/easy-genomics/data-collections';
import { defineStore } from 'pinia';
import useLabsStore from './labs';
import useToastStore from './toast';
import type {
  LaboratoryBucketObjectsResponse,
  RequestLaboratoryBucketObjectsBody,
} from '@FE/repository/modules/data-collections';
import { resolveUnlinkedScanAction } from '@FE/utils/data-collections-unlinked-scan';
import { shouldIgnoreUnlinkedBucketObjectsError } from '@FE/utils/laboratory-s3';

export type UnlinkedFile = NonNullable<UnlinkedBucketObjectsResponse['Contents']>[number];

export interface UnlinkedScan {
  files: UnlinkedFile[];
  s3Bucket: string;
  resolvedPrefix: string;
  scannedAt: number;
}

/**
 * How long a scan is served without contacting the API. Scanning a lab bucket walks every
 * transaction prefix in S3, so results are reused across navigation and only refreshed in the
 * background once stale. Anything that links files (imports, sample creation) invalidates
 * explicitly, and "Rescan bucket" always forces a fresh scan.
 */
export const UNLINKED_SCAN_TTL_MS = 5 * 60 * 1000;

/** Matches the file-tag API limit. Same size as SEQUENCE_SET_IDS_CHUNK on the samples tab. */
export const FILE_KEYS_CHUNK = 100;

/** In-flight promises are kept off Pinia state so they are never serialized. */
const unlinkedScanInFlight = new Map<string, Promise<void>>();

/** Bumped per lab so a late file-tag response cannot overwrite a newer load or a failed write's reload. */
const fileTagLoadGeneration = new Map<string, number>();

export interface FileRetention {
  permanentByKey: Record<string, boolean>;
  runUsagesByKey: Record<string, LaboratoryRunUsageSummary[]>;
}

function bumpFileTagLoad(labId: string): number {
  const next = (fileTagLoadGeneration.get(labId) ?? 0) + 1;
  fileTagLoadGeneration.set(labId, next);
  return next;
}

interface DataCollectionsStoreState {
  /** Indexed by labId. Deliberately not persisted: a scan can hold thousands of keys. */
  unlinkedScans: Record<string, UnlinkedScan>;
  /** Bumped on invalidate so a late response cannot resurrect a cleared scan. */
  unlinkedScanGeneration: Record<string, number>;
  unlinkedScanLoading: Record<string, boolean>;
  fileRetentionByLab: Record<string, FileRetention>;
}

const initialState = (): DataCollectionsStoreState => ({
  unlinkedScans: {},
  unlinkedScanGeneration: {},
  unlinkedScanLoading: {},
  fileRetentionByLab: {},
});

const useDataCollectionsStore = defineStore('dataCollectionsStore', {
  state: initialState,

  getters: {
    unlinkedScan:
      (state: DataCollectionsStoreState) =>
      (labId: string): UnlinkedScan | null =>
        state.unlinkedScans[labId] ?? null,

    isUnlinkedScanStale:
      (state: DataCollectionsStoreState) =>
      (labId: string, now: number = Date.now()): boolean => {
        const scan = state.unlinkedScans[labId];
        return !scan || now - scan.scannedAt >= UNLINKED_SCAN_TTL_MS;
      },

    isUnlinkedScanLoading:
      (state: DataCollectionsStoreState) =>
      (labId: string): boolean =>
        !!state.unlinkedScanLoading[labId],
  },

  actions: {
    reset() {
      Object.assign(this, initialState());
      unlinkedScanInFlight.clear();
      fileTagLoadGeneration.clear();
    },

    setUnlinkedScan(labId: string, response: UnlinkedBucketObjectsResponse, scannedAt: number = Date.now()): void {
      this.unlinkedScans[labId] = {
        files: response.Contents || [],
        s3Bucket: response.S3Bucket,
        resolvedPrefix: response.ResolvedPrefix,
        scannedAt,
      };
    },

    clearUnlinkedScan(labId: string): void {
      delete this.unlinkedScans[labId];
      delete this.fileRetentionByLab[labId];
      this.unlinkedScanGeneration[labId] = (this.unlinkedScanGeneration[labId] ?? 0) + 1;
      bumpFileTagLoad(labId);
    },

    /**
     * The added files are linked now, so they leave the cached scan in place. Clearing the scan instead
     * would blank the bucket header and force a full rescan. The generation bump discards any scan
     * that was already in flight and would bring them back.
     */
    removeFilesFromUnlinkedScan(labId: string, keys: string[]): void {
      const scan = this.unlinkedScans[labId];
      if (!scan) return;
      const linkedKeys = new Set(keys);
      this.unlinkedScans[labId] = { ...scan, files: scan.files.filter((file) => !linkedKeys.has(file.Key ?? '')) };
      this.unlinkedScanGeneration[labId] = (this.unlinkedScanGeneration[labId] ?? 0) + 1;
    },

    /** Freed files show on the Files tab immediately. Keys already in the scan are left as they are. */
    addFilesToUnlinkedScan(labId: string, keys: string[]): void {
      const scan = this.unlinkedScans[labId];
      if (!scan) return;
      const existing = new Set(scan.files.map((file) => file.Key ?? ''));
      const added = keys.filter((key) => key && !existing.has(key)).map((Key) => ({ Key }));
      if (!added.length) return;
      this.unlinkedScans[labId] = { ...scan, files: [...scan.files, ...added] };
      this.unlinkedScanGeneration[labId] = (this.unlinkedScanGeneration[labId] ?? 0) + 1;
    },

    async addFilesToSample(request: {
      labId: string;
      s3Bucket: string;
      sampleId: string;
      keys: string[];
    }): Promise<boolean> {
      try {
        const { $api } = useNuxtApp();
        await $api.dataCollections.addFilesToSample({
          LaboratoryId: request.labId,
          S3Bucket: request.s3Bucket,
          SampleId: request.sampleId,
          Keys: request.keys,
        });
        this.removeFilesFromUnlinkedScan(request.labId, request.keys);
        return true;
      } catch (e: unknown) {
        useToastStore().error(e instanceof Error && e.message ? e.message : 'Failed to add files to sample.');
        return false;
      }
    },

    async listSampleFiles(
      labId: string,
      sampleId: string,
    ): Promise<Array<{ Bucket: string; Key: string }> | null> {
      try {
        const { $api } = useNuxtApp();
        const all: Array<{ Bucket: string; Key: string }> = [];
        let cursor: string | undefined;
        do {
          const page = await $api.dataCollections.listSampleFiles(labId, sampleId, { limit: 500, cursor });
          all.push(...(page.Files || []));
          cursor = page.NextCursor;
        } while (cursor);
        return all;
      } catch (e: unknown) {
        useToastStore().error(e instanceof Error && e.message ? e.message : 'Failed to list sample files.');
        return null;
      }
    },

    async removeFilesFromSample(request: {
      labId: string;
      s3Bucket: string;
      sampleId: string;
      keys: string[];
    }): Promise<boolean> {
      try {
        const { $api } = useNuxtApp();
        await $api.dataCollections.removeFilesFromSample({
          LaboratoryId: request.labId,
          S3Bucket: request.s3Bucket,
          SampleId: request.sampleId,
          Keys: request.keys,
        });
        this.addFilesToUnlinkedScan(request.labId, request.keys);
        return true;
      } catch (e: unknown) {
        useToastStore().error(e instanceof Error && e.message ? e.message : 'Failed to remove files from sample.');
        return false;
      }
    },

    async deleteSample(labId: string, sampleId: string): Promise<boolean> {
      try {
        const { $api } = useNuxtApp();
        await $api.dataCollections.deleteSample(labId, sampleId);
        // The client does not have the freed keys, so drop the scan and let the Files tab reload them.
        this.clearUnlinkedScan(labId);
        return true;
      } catch (e: unknown) {
        useToastStore().error(e instanceof Error && e.message ? e.message : 'Failed to delete sample.');
        return false;
      }
    },

    /**
     * Load or reuse the unlinked-file scan for a lab. `labId` is captured by the
     * caller so a response is always stored under the lab the request was started for.
     */
    async loadUnlinkedScan(labId: string, opts: { force?: boolean } = {}): Promise<void> {
      const action = resolveUnlinkedScanAction({
        hasCache: !!this.unlinkedScans[labId],
        isStale: this.isUnlinkedScanStale(labId),
        force: !!opts.force,
        requestInFlight: unlinkedScanInFlight.has(labId),
      });

      if (action === 'use-cache') {
        return;
      }

      const existing = unlinkedScanInFlight.get(labId);
      if (action === 'await-in-flight' && existing) {
        await existing;
        return;
      }

      const request: Promise<void> = this.fetchUnlinkedScan(labId).finally(() => {
        if (unlinkedScanInFlight.get(labId) === request) {
          unlinkedScanInFlight.delete(labId);
        }
      });
      unlinkedScanInFlight.set(labId, request);

      if (action === 'fetch-background') {
        return;
      }
      await request;
    },

    async fetchUnlinkedScan(labId: string): Promise<void> {
      const generation = this.unlinkedScanGeneration[labId] ?? 0;
      this.unlinkedScanLoading[labId] = true;
      try {
        const { $api } = useNuxtApp();
        const res = await $api.dataCollections.requestUnlinkedBucketObjects({
          LaboratoryId: labId,
          MaxTotalKeys: 25_000,
        });
        if ((this.unlinkedScanGeneration[labId] ?? 0) !== generation) {
          return;
        }
        this.setUnlinkedScan(labId, res);
      } catch (e: unknown) {
        if ((this.unlinkedScanGeneration[labId] ?? 0) !== generation) {
          return;
        }
        const lab = useLabsStore().labs[labId] ?? null;
        if (shouldIgnoreUnlinkedBucketObjectsError(e, lab)) {
          this.clearUnlinkedScan(labId);
          return;
        }
        useToastStore().error('Failed to load unlinked files.');
      } finally {
        this.unlinkedScanLoading[labId] = false;
      }
    },

    async loadUnlinkedFileTags(labId: string): Promise<void> {
      const scan = this.unlinkedScans[labId];
      const seq = bumpFileTagLoad(labId);
      if (!scan?.s3Bucket || !scan.files.length) {
        if (fileTagLoadGeneration.get(labId) === seq) {
          this.fileRetentionByLab[labId] = { permanentByKey: {}, runUsagesByKey: {} };
        }
        return;
      }
      const permanentByKey: Record<string, boolean> = {};
      const runUsagesByKey: Record<string, LaboratoryRunUsageSummary[]> = {};
      try {
        const { $api } = useNuxtApp();
        for (let i = 0; i < scan.files.length; i += FILE_KEYS_CHUNK) {
          if (fileTagLoadGeneration.get(labId) !== seq) return;
          const keys = scan.files
            .slice(i, i + FILE_KEYS_CHUNK)
            .map((file) => file.Key)
            .filter((key): key is string => !!key);
          if (!keys.length) continue;
          const res = await $api.dataCollections.requestListFileTags({
            LaboratoryId: labId,
            S3Bucket: scan.s3Bucket,
            Keys: keys,
          });
          for (const file of res.Files) {
            if (file.IsPermanent) permanentByKey[file.Key] = true;
            if (file.LaboratoryRunUsages?.length) runUsagesByKey[file.Key] = file.LaboratoryRunUsages;
          }
        }
      } catch {
        if (fileTagLoadGeneration.get(labId) === seq) useToastStore().error('Failed to load file retention.');
        return;
      }
      if (fileTagLoadGeneration.get(labId) !== seq) return;
      this.fileRetentionByLab[labId] = { permanentByKey, runUsagesByKey };
    },

    async setUnlinkedFilesPermanent(labId: string, keys: string[], keep: boolean, tagId: string): Promise<boolean> {
      const scan = this.unlinkedScans[labId];
      if (!scan?.s3Bucket || !tagId || !keys.length) return false;
      bumpFileTagLoad(labId);
      try {
        const { $api } = useNuxtApp();
        for (let i = 0; i < keys.length; i += FILE_KEYS_CHUNK) {
          await $api.dataCollections.addTagsToFiles({
            LaboratoryId: labId,
            S3Bucket: scan.s3Bucket,
            Keys: keys.slice(i, i + FILE_KEYS_CHUNK),
            ...(keep ? { AddTagIds: [tagId] } : { RemoveTagIds: [tagId] }),
          });
        }
        const current = this.fileRetentionByLab[labId] ?? { permanentByKey: {}, runUsagesByKey: {} };
        const permanentByKey = { ...current.permanentByKey };
        for (const key of keys) {
          if (keep) permanentByKey[key] = true;
          else delete permanentByKey[key];
        }
        this.fileRetentionByLab[labId] = { ...current, permanentByKey };
        return true;
      } catch (e: unknown) {
        useToastStore().error(e instanceof Error ? e.message : 'Update failed');
        await this.loadUnlinkedFileTags(labId);
        return false;
      }
    },

    /** Lists the import wizard's source folder. Returns null once the failure has been toasted. */
    async fetchLaboratoryBucketObjects(
      body: RequestLaboratoryBucketObjectsBody,
    ): Promise<LaboratoryBucketObjectsResponse | null> {
      try {
        const { $api } = useNuxtApp();
        return await $api.dataCollections.requestLaboratoryBucketObjects(body);
      } catch (e: unknown) {
        useToastStore().error(e instanceof Error ? e.message : 'Failed to list source files');
        return null;
      }
    },
  },
});

export default useDataCollectionsStore;
