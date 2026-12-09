import { createPinia, setActivePinia } from 'pinia';
import useDataCollectionsStore, { FILE_KEYS_CHUNK, UNLINKED_SCAN_TTL_MS } from '../../../src/app/stores/dataCollections';

const mockRequestUnlinkedBucketObjects = jest.fn();
const mockAddFilesToSample = jest.fn();
const mockRemoveFilesFromSample = jest.fn();
const mockDeleteSample = jest.fn();
const mockListSampleFiles = jest.fn();
const mockRequestLaboratoryBucketObjects = jest.fn();
const mockRequestListFileTags = jest.fn();
const mockAddTagsToFiles = jest.fn();
const mockToastError = jest.fn();

(global as { useNuxtApp?: () => unknown }).useNuxtApp = () => ({
  $api: {
    dataCollections: {
      requestUnlinkedBucketObjects: mockRequestUnlinkedBucketObjects,
      addFilesToSample: mockAddFilesToSample,
      removeFilesFromSample: mockRemoveFilesFromSample,
      deleteSample: mockDeleteSample,
      listSampleFiles: mockListSampleFiles,
      requestLaboratoryBucketObjects: mockRequestLaboratoryBucketObjects,
      requestListFileTags: mockRequestListFileTags,
      addTagsToFiles: mockAddTagsToFiles,
    },
  },
});

jest.mock('../../../src/app/stores/toast', () => ({
  __esModule: true,
  default: () => ({ error: mockToastError }),
}));

jest.mock('../../../src/app/stores/labs', () => ({
  __esModule: true,
  default: () => ({ labs: {} }),
}));

function scanResponse(key: string, bucket = 'bucket') {
  return {
    Contents: [{ Key: key }],
    IsTruncated: false,
    S3Bucket: bucket,
    ResolvedPrefix: 'org/lab/',
  };
}

describe('dataCollections store unlinked scan cache', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useDataCollectionsStore().reset();
    mockRequestUnlinkedBucketObjects.mockReset();
    mockRequestListFileTags.mockReset();
    mockAddTagsToFiles.mockReset();
    mockToastError.mockReset();
  });

  it('treats a missing scan as stale and a fresh scan as current', () => {
    const store = useDataCollectionsStore();
    expect(store.isUnlinkedScanStale('lab-1')).toBe(true);

    store.setUnlinkedScan(
      'lab-1',
      {
        Contents: [{ Key: 'org-1/lab-1/reads.fq.gz' }],
        IsTruncated: false,
        S3Bucket: 'bucket',
        ResolvedPrefix: 'org-1/lab-1/',
      },
      1_000,
    );

    expect(store.unlinkedScan('lab-1')?.files).toEqual([{ Key: 'org-1/lab-1/reads.fq.gz' }]);
    expect(store.isUnlinkedScanStale('lab-1', 1_000 + UNLINKED_SCAN_TTL_MS - 1)).toBe(false);
    expect(store.isUnlinkedScanStale('lab-1', 1_000 + UNLINKED_SCAN_TTL_MS)).toBe(true);
  });

  it('clearUnlinkedScan drops only the requested lab', () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', {
      Contents: [],
      IsTruncated: false,
      S3Bucket: 'bucket',
      ResolvedPrefix: 'org-1/lab-1/',
    });
    store.setUnlinkedScan('lab-2', {
      Contents: [{ Key: 'b.fq.gz' }],
      IsTruncated: false,
      S3Bucket: 'bucket',
      ResolvedPrefix: 'org-1/lab-2/',
    });

    store.clearUnlinkedScan('lab-1');

    expect(store.unlinkedScan('lab-1')).toBeNull();
    expect(store.unlinkedScan('lab-2')?.files).toEqual([{ Key: 'b.fq.gz' }]);
  });

  it('skips the API when a fresh cache exists', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('cached.fq.gz'));

    await store.loadUnlinkedScan('lab-1');

    expect(mockRequestUnlinkedBucketObjects).not.toHaveBeenCalled();
    expect(store.unlinkedScan('lab-1')?.files).toEqual([{ Key: 'cached.fq.gz' }]);
  });

  it('stores a response under the labId the request was started with', async () => {
    const store = useDataCollectionsStore();
    mockRequestUnlinkedBucketObjects.mockImplementation(({ LaboratoryId }: { LaboratoryId: string }) =>
      Promise.resolve(scanResponse(`${LaboratoryId}.fq.gz`, LaboratoryId)),
    );

    await Promise.all([store.loadUnlinkedScan('lab-a'), store.loadUnlinkedScan('lab-b')]);

    expect(store.unlinkedScan('lab-a')?.files).toEqual([{ Key: 'lab-a.fq.gz' }]);
    expect(store.unlinkedScan('lab-a')?.s3Bucket).toBe('lab-a');
    expect(store.unlinkedScan('lab-b')?.files).toEqual([{ Key: 'lab-b.fq.gz' }]);
  });

  it('joins an in-flight scan instead of starting a second walk', async () => {
    const store = useDataCollectionsStore();
    let resolveScan: (value: ReturnType<typeof scanResponse>) => void = () => undefined;
    mockRequestUnlinkedBucketObjects.mockReturnValue(
      new Promise((resolve) => {
        resolveScan = resolve;
      }),
    );

    const first = store.loadUnlinkedScan('lab-1');
    const second = store.loadUnlinkedScan('lab-1', { force: true });
    expect(mockRequestUnlinkedBucketObjects).toHaveBeenCalledTimes(1);

    resolveScan(scanResponse('only-once.fq.gz'));
    await Promise.all([first, second]);

    expect(mockRequestUnlinkedBucketObjects).toHaveBeenCalledTimes(1);
    expect(store.unlinkedScan('lab-1')?.files).toEqual([{ Key: 'only-once.fq.gz' }]);
  });

  it('discards a late response after the scan was invalidated', async () => {
    const store = useDataCollectionsStore();
    let resolveScan: (value: ReturnType<typeof scanResponse>) => void = () => undefined;
    mockRequestUnlinkedBucketObjects.mockReturnValue(
      new Promise((resolve) => {
        resolveScan = resolve;
      }),
    );

    const pending = store.loadUnlinkedScan('lab-1');
    store.clearUnlinkedScan('lab-1');
    resolveScan(scanResponse('stale-linked.fq.gz'));
    await pending;

    expect(store.unlinkedScan('lab-1')).toBeNull();
  });
});

describe('dataCollections store addFilesToSample', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useDataCollectionsStore().reset();
    mockAddFilesToSample.mockReset();
    mockToastError.mockReset();
  });

  const request = { labId: 'lab-1', s3Bucket: 'bucket', sampleId: 'sample-1', keys: ['org/lab/a_R2.fq.gz'] };

  it('adds the files and drops them from the cached unlinked scan, keeping the rest of the scan', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', {
      ...scanResponse('org/lab/a_R2.fq.gz'),
      Contents: [{ Key: 'org/lab/a_R2.fq.gz' }, { Key: 'org/lab/b_R1.fq.gz' }],
    });
    const scannedBefore = store.unlinkedScan('lab-1');
    mockAddFilesToSample.mockResolvedValueOnce(undefined);

    await expect(store.addFilesToSample(request)).resolves.toBe(true);

    expect(mockAddFilesToSample).toHaveBeenCalledWith({
      LaboratoryId: 'lab-1',
      S3Bucket: 'bucket',
      SampleId: 'sample-1',
      Keys: ['org/lab/a_R2.fq.gz'],
    });
    const scanAfter = store.unlinkedScan('lab-1');
    expect(scanAfter?.files.map((file) => file.Key)).toEqual(['org/lab/b_R1.fq.gz']);
    expect(scanAfter?.s3Bucket).toBe(scannedBefore?.s3Bucket);
    expect(scanAfter?.resolvedPrefix).toBe(scannedBefore?.resolvedPrefix);
  });

  it('shows the API error and keeps the scan when the add fails', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('org/lab/a_R2.fq.gz'));
    mockAddFilesToSample.mockRejectedValueOnce(new Error('Sample not found'));

    await expect(store.addFilesToSample(request)).resolves.toBe(false);

    expect(mockToastError).toHaveBeenCalledWith('Sample not found');
    expect(store.unlinkedScan('lab-1')).not.toBeNull();
  });
});

describe('dataCollections store removeFilesFromSample and deleteSample', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useDataCollectionsStore().reset();
    mockRemoveFilesFromSample.mockReset();
    mockDeleteSample.mockReset();
    mockToastError.mockReset();
  });

  it('removes files from a sample and shows them on the cached Files scan', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('org/lab/already.fq.gz'));
    mockRemoveFilesFromSample.mockResolvedValueOnce(undefined);

    await expect(
      store.removeFilesFromSample({
        labId: 'lab-1',
        s3Bucket: 'bucket',
        sampleId: 'sample-1',
        keys: ['org/lab/a_R1.fq.gz'],
      }),
    ).resolves.toBe(true);

    expect(mockRemoveFilesFromSample).toHaveBeenCalledWith({
      LaboratoryId: 'lab-1',
      S3Bucket: 'bucket',
      SampleId: 'sample-1',
      Keys: ['org/lab/a_R1.fq.gz'],
    });
    expect(store.unlinkedScan('lab-1')?.files.map((file) => file.Key)).toEqual([
      'org/lab/already.fq.gz',
      'org/lab/a_R1.fq.gz',
    ]);
  });

  it('toasts when remove-files fails', async () => {
    const store = useDataCollectionsStore();
    mockRemoveFilesFromSample.mockRejectedValueOnce(new Error('Sample not found'));

    await expect(
      store.removeFilesFromSample({
        labId: 'lab-1',
        s3Bucket: 'bucket',
        sampleId: 'sample-1',
        keys: ['org/lab/a_R1.fq.gz'],
      }),
    ).resolves.toBe(false);

    expect(mockToastError).toHaveBeenCalledWith('Sample not found');
  });

  it('deletes a sample and drops the cached Files scan so the next visit reloads it', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('org/lab/a_R1.fq.gz'));
    mockDeleteSample.mockResolvedValueOnce(undefined);

    await expect(store.deleteSample('lab-1', 'sample-1')).resolves.toBe(true);
    expect(mockDeleteSample).toHaveBeenCalledWith('lab-1', 'sample-1');
    expect(store.unlinkedScan('lab-1')).toBeNull();
  });

  it('toasts when delete-sample fails', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('org/lab/a_R1.fq.gz'));
    mockDeleteSample.mockRejectedValueOnce(new Error('Forbidden'));

    await expect(store.deleteSample('lab-1', 'sample-1')).resolves.toBe(false);
    expect(mockToastError).toHaveBeenCalledWith('Forbidden');
    expect(store.unlinkedScan('lab-1')).not.toBeNull();
  });

  it('lists every page of sample files', async () => {
    const store = useDataCollectionsStore();
    mockListSampleFiles
      .mockResolvedValueOnce({ Files: [{ Bucket: 'bucket-a', Key: 'a.fq' }], NextCursor: 'next' })
      .mockResolvedValueOnce({ Files: [{ Bucket: 'bucket-b', Key: 'b.fq' }] });

    await expect(store.listSampleFiles('lab-1', 'sample-1')).resolves.toEqual([
      { Bucket: 'bucket-a', Key: 'a.fq' },
      { Bucket: 'bucket-b', Key: 'b.fq' },
    ]);
    expect(mockListSampleFiles).toHaveBeenNthCalledWith(2, 'lab-1', 'sample-1', { limit: 500, cursor: 'next' });
  });
});

describe('dataCollections store file retention', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    useDataCollectionsStore().reset();
    mockRequestListFileTags.mockReset();
    mockAddTagsToFiles.mockReset();
    mockToastError.mockReset();
  });

  it('loads file tags in FILE_KEYS_CHUNK batches', async () => {
    const store = useDataCollectionsStore();
    const files = Array.from({ length: FILE_KEYS_CHUNK + 1 }, (_, index) => ({ Key: `k${index}` }));
    store.setUnlinkedScan('lab-1', {
      Contents: files,
      IsTruncated: false,
      S3Bucket: 'bucket',
      ResolvedPrefix: 'org/lab/',
    });
    mockRequestListFileTags.mockImplementation(async ({ Keys }: { Keys: string[] }) => ({
      Files: Keys.map((Key) => ({ Key, IsPermanent: Key === 'k0' })),
    }));

    await store.loadUnlinkedFileTags('lab-1');

    expect(mockRequestListFileTags).toHaveBeenCalledTimes(2);
    expect(mockRequestListFileTags.mock.calls[0][0].Keys).toHaveLength(FILE_KEYS_CHUNK);
    expect(mockRequestListFileTags.mock.calls[1][0].Keys).toEqual(['k100']);
    expect(store.fileRetentionByLab['lab-1']?.permanentByKey.k0).toBe(true);
  });

  it('ignores a file-tag response that arrives after the scan was cleared', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('a.fq.gz'));
    let release: (value: { Files: { Key: string; IsPermanent: boolean }[] }) => void = () => undefined;
    mockRequestListFileTags.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    const pending = store.loadUnlinkedFileTags('lab-1');
    store.clearUnlinkedScan('lab-1');
    release({ Files: [{ Key: 'a.fq.gz', IsPermanent: true }] });
    await pending;

    expect(store.fileRetentionByLab['lab-1']).toBeUndefined();
  });

  it('reloads file tags after a permanent write fails', async () => {
    const store = useDataCollectionsStore();
    store.setUnlinkedScan('lab-1', scanResponse('a.fq.gz'));
    mockAddTagsToFiles.mockRejectedValueOnce(new Error('nope'));
    mockRequestListFileTags.mockResolvedValue({ Files: [] });

    const saved = await store.setUnlinkedFilesPermanent('lab-1', ['a.fq.gz'], true, 'perm-tag');

    expect(saved).toBe(false);
    expect(mockToastError).toHaveBeenCalledWith('nope');
    expect(mockRequestListFileTags).toHaveBeenCalledTimes(1);
    expect(store.fileRetentionByLab['lab-1']?.permanentByKey['a.fq.gz']).toBeUndefined();
  });
});

describe('dataCollections store source listing', () => {
  const body = {
    LaboratoryId: 'lab-1',
    S3Bucket: 'lab-bucket',
    S3Prefix: 'org-1/lab-1/sample-3-18/',
    MaxTotalKeys: 5000,
  };

  beforeEach(() => {
    setActivePinia(createPinia());
    mockRequestLaboratoryBucketObjects.mockReset();
    mockToastError.mockReset();
  });

  it('returns the listing response unchanged', async () => {
    const response = {
      Contents: [],
      IsTruncated: false,
      S3Bucket: 'lab-bucket',
      ResolvedPrefix: 'org-1/lab-1/sample-3-18/',
      ListingTruncated: false,
      ReturnedKeyCount: 0,
    };
    mockRequestLaboratoryBucketObjects.mockResolvedValue(response);

    await expect(useDataCollectionsStore().fetchLaboratoryBucketObjects(body)).resolves.toEqual(response);
    expect(mockRequestLaboratoryBucketObjects).toHaveBeenCalledWith(body);
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it('toasts the error message and returns null when the listing fails', async () => {
    mockRequestLaboratoryBucketObjects.mockRejectedValue(
      new Error("S3 prefix must be inside this laboratory's folder"),
    );

    await expect(useDataCollectionsStore().fetchLaboratoryBucketObjects(body)).resolves.toBeNull();
    expect(mockToastError).toHaveBeenCalledWith("S3 prefix must be inside this laboratory's folder");
  });

  it('toasts a generic message for a non-Error rejection', async () => {
    mockRequestLaboratoryBucketObjects.mockRejectedValue('boom');

    await expect(useDataCollectionsStore().fetchLaboratoryBucketObjects(body)).resolves.toBeNull();
    expect(mockToastError).toHaveBeenCalledWith('Failed to list source files');
  });
});
