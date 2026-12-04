process.env.NAME_PREFIX = 'unit-test';

const mockListByLaboratoryId = jest.fn();

jest.mock('../../../../src/app/services/easy-genomics/laboratory-s3-access-service', () => ({
  LaboratoryS3AccessService: jest.fn().mockImplementation(() => ({
    listByLaboratoryId: mockListByLaboratoryId,
  })),
}));

jest.mock('../../../../src/app/services/easy-genomics/s3-bucket-catalog-service', () => ({
  isDataTaggedS3Bucket: jest.fn().mockResolvedValue(true),
  listDataTaggedS3Buckets: jest.fn().mockResolvedValue([{ name: 'my-bucket' }]),
}));

import { ConditionalCheckFailedException, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import type { LaboratorySample } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/samples';
import {
  NotFoundError,
  InvalidRequestError,
  S3BucketAccessDeniedError,
  S3KeyOutOfPrefixError,
  SampleNotFoundError,
  SequenceCollectionNotFoundError,
  UnauthorizedAccessError,
} from '@easy-genomics/shared-lib/src/app/utils/HttpError';
import { encodeS3ObjectRef } from '../../../../src/app/services/easy-genomics/laboratory-data-tagging-service';
import { LaboratorySampleService } from '../../../../src/app/services/easy-genomics/laboratory-sample-service';

function labFixture(overrides?: Partial<Laboratory>): Laboratory {
  return {
    OrganizationId: 'org-1',
    LaboratoryId: 'lab-1',
    S3Bucket: 'my-bucket',
    ...overrides,
  } as Laboratory;
}

describe('LaboratorySampleService.bulkCreateSamples', () => {
  let svc: LaboratorySampleService;
  let mockCopy: jest.Mock;
  let setBatchForSamplesSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    mockListByLaboratoryId.mockResolvedValue([
      { LaboratoryId: 'lab-1', BucketName: 'my-bucket', OrganizationId: 'org-1' },
    ]);
    svc = new LaboratorySampleService();
    mockCopy = jest.fn().mockResolvedValue(undefined);
    (svc as unknown as { s3Service: { copyBucketObject: typeof mockCopy } }).s3Service = {
      copyBucketObject: mockCopy,
    };
    setBatchForSamplesSpy = jest
      .spyOn(
        (svc as unknown as { taggingService: { setBatchForSamples: jest.Mock } }).taggingService,
        'setBatchForSamples',
      )
      .mockResolvedValue(undefined);
    jest.spyOn(svc, 'createSampleWithImport' as never).mockResolvedValue({ SampleId: 'sample-1' } as never);
  });

  it('rejects copy jobs from a bucket that does not match the laboratory', async () => {
    const lab = labFixture();
    await expect(
      svc.bulkCreateSamples(lab, 'user-1', 'my-bucket', {
        importLabel: 'import',
        samples: [],
        copyJobs: [{ sourceBucket: 'evil-bucket', sourceKey: 'org-1/lab-1/a.fq.gz', destKey: 'org-1/lab-1/b.fq.gz' }],
      }),
    ).rejects.toThrow(S3BucketAccessDeniedError);
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('rejects copy jobs whose source key is outside the laboratory prefix', async () => {
    const lab = labFixture();
    await expect(
      svc.bulkCreateSamples(lab, 'user-1', 'my-bucket', {
        importLabel: 'import',
        samples: [],
        copyJobs: [{ sourceBucket: 'my-bucket', sourceKey: 'other/a.fq.gz', destKey: 'org-1/lab-1/b.fq.gz' }],
      }),
    ).rejects.toThrow(S3KeyOutOfPrefixError);
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('assigns a new batch when samples are created', async () => {
    const lab = labFixture();
    await svc.bulkCreateSamples(lab, 'user-1', 'my-bucket', {
      importLabel: 'import',
      samples: [{ name: 'sample-a', layout: 'single_end', keys: ['org-1/lab-1/a.fq.gz'] }],
      newBatchName: 'Batch A',
    });

    expect(setBatchForSamplesSpy).toHaveBeenCalledWith(lab, 'user-1', ['sample-1'], {
      type: 'new',
      name: 'Batch A',
    });
  });

  it('assigns an existing batch when batchTagId is provided', async () => {
    const lab = labFixture();
    await svc.bulkCreateSamples(lab, 'user-1', 'my-bucket', {
      importLabel: 'import',
      samples: [{ name: 'sample-a', layout: 'single_end', keys: ['org-1/lab-1/a.fq.gz'] }],
      batchTagId: 'batch-tag-1',
    });

    expect(setBatchForSamplesSpy).toHaveBeenCalledWith(lab, 'user-1', ['sample-1'], {
      type: 'existing',
      batchTagId: 'batch-tag-1',
    });
  });

  it('does not assign a batch when no samples were created', async () => {
    jest.spyOn(svc, 'createSampleWithImport' as never).mockRejectedValue(new Error('create failed') as never);
    const lab = labFixture();
    await svc.bulkCreateSamples(lab, 'user-1', 'my-bucket', {
      importLabel: 'import',
      samples: [{ name: 'sample-a', layout: 'single_end', keys: ['org-1/lab-1/a.fq.gz'] }],
      newBatchName: 'Batch A',
    });

    expect(setBatchForSamplesSpy).not.toHaveBeenCalled();
  });

  describe('copy jobs from an allowed folder', () => {
    const accessRows = (bucketName: string) => [
      { LaboratoryId: 'lab-1', BucketName: 'my-bucket', OrganizationId: 'org-1', Effect: 'ALLOW' },
      {
        LaboratoryId: 'lab-1',
        BucketName: bucketName,
        OrganizationId: 'org-1',
        Effect: 'ALLOW',
        AllowedPrefix: 'sample-3-18/',
      },
    ];

    it('copies a source key inside the allowed folder of its own source bucket', async () => {
      mockListByLaboratoryId.mockResolvedValue(accessRows('partner-bucket'));

      await svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
        importLabel: 'sample-3-18',
        samples: [],
        copyJobs: [
          {
            sourceBucket: 'partner-bucket',
            sourceKey: 'sample-3-18/S1_R1.fastq.gz',
            destKey: 'org-1/lab-1/imports/sample-3-18/S1_R1.fastq.gz',
          },
        ],
      });

      expect(mockCopy).toHaveBeenCalledWith({
        Bucket: 'my-bucket',
        Key: 'org-1/lab-1/imports/sample-3-18/S1_R1.fastq.gz',
        CopySource: 'partner-bucket/sample-3-18/S1_R1.fastq.gz',
      });
    });

    it("rejects a source key under another bucket's allowed folder", async () => {
      mockListByLaboratoryId.mockResolvedValue(accessRows('partner-bucket'));

      await expect(
        svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
          importLabel: 'sample-3-18',
          samples: [],
          copyJobs: [
            {
              sourceBucket: 'my-bucket',
              sourceKey: 'sample-3-18/S1_R1.fastq.gz',
              destKey: 'org-1/lab-1/imports/x/S1.fq.gz',
            },
          ],
        }),
      ).rejects.toThrow(S3KeyOutOfPrefixError);
      expect(mockCopy).not.toHaveBeenCalled();
    });

    it('rejects a source folder that only shares the allowed prefix as a string', async () => {
      mockListByLaboratoryId.mockResolvedValue(accessRows('my-bucket'));

      await expect(
        svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
          importLabel: 'x',
          samples: [],
          copyJobs: [
            {
              sourceBucket: 'my-bucket',
              sourceKey: 'sample-3-18-other/S1.fq.gz',
              destKey: 'org-1/lab-1/imports/x/S1.fq.gz',
            },
          ],
        }),
      ).rejects.toThrow(S3KeyOutOfPrefixError);
    });

    it('still rejects a destination key inside the allowed folder', async () => {
      mockListByLaboratoryId.mockResolvedValue(accessRows('my-bucket'));

      await expect(
        svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
          importLabel: 'x',
          samples: [],
          copyJobs: [
            { sourceBucket: 'my-bucket', sourceKey: 'sample-3-18/S1.fq.gz', destKey: 'sample-3-18/copy/S1.fq.gz' },
          ],
        }),
      ).rejects.toThrow(S3KeyOutOfPrefixError);
      expect(mockCopy).not.toHaveBeenCalled();
    });
  });

  describe('copy jobs under a whole-bucket grant', () => {
    beforeEach(() => {
      mockListByLaboratoryId.mockResolvedValue([
        { LaboratoryId: 'lab-1', BucketName: 'my-bucket', OrganizationId: 'org-1', Effect: 'ALLOW' },
        {
          LaboratoryId: 'lab-1',
          BucketName: 'drop-bucket',
          OrganizationId: 'org-1',
          Effect: 'ALLOW',
          AllowsWholeBucket: true,
        },
      ]);
    });

    it('copies a source key outside every organization folder of its source bucket', async () => {
      await svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
        importLabel: 'run-1',
        samples: [],
        copyJobs: [
          {
            sourceBucket: 'drop-bucket',
            sourceKey: 'sequencer-drop/run-1/S1_R1.fastq.gz',
            destKey: 'org-1/lab-1/imports/run-1/S1_R1.fastq.gz',
          },
        ],
      });

      expect(mockCopy).toHaveBeenCalledWith({
        Bucket: 'my-bucket',
        Key: 'org-1/lab-1/imports/run-1/S1_R1.fastq.gz',
        CopySource: 'drop-bucket/sequencer-drop/run-1/S1_R1.fastq.gz',
      });
    });

    it("rejects a source key inside another laboratory's folder", async () => {
      await expect(
        svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
          importLabel: 'run-1',
          samples: [],
          copyJobs: [
            {
              sourceBucket: 'drop-bucket',
              sourceKey: '99999999-8888-4777-8666-555555555555/44444444-5555-4666-8777-888888888888/S1.fq.gz',
              destKey: 'org-1/lab-1/imports/run-1/S1.fq.gz',
            },
          ],
        }),
      ).rejects.toThrow(S3KeyOutOfPrefixError);
      expect(mockCopy).not.toHaveBeenCalled();
    });

    it('still rejects a destination key outside the laboratory root', async () => {
      await expect(
        svc.bulkCreateSamples(labFixture(), 'user-1', 'my-bucket', {
          importLabel: 'run-1',
          samples: [],
          copyJobs: [
            { sourceBucket: 'drop-bucket', sourceKey: 'sequencer-drop/S1.fq.gz', destKey: 'sequencer-drop/S1.fq.gz' },
          ],
        }),
      ).rejects.toThrow(S3KeyOutOfPrefixError);
      expect(mockCopy).not.toHaveBeenCalled();
    });
  });
});

describe('LaboratorySampleService.createOrExtendSample expanding from the listing', () => {
  it('lists only the laboratory root, even when the bucket has an allowed folder', async () => {
    mockListByLaboratoryId.mockResolvedValue([
      {
        LaboratoryId: 'lab-1',
        BucketName: 'my-bucket',
        OrganizationId: 'org-1',
        Effect: 'ALLOW',
        AllowedPrefix: 'sample-3-18/',
      },
    ]);
    const svc = new LaboratorySampleService();
    const listTransactionInputs = jest.fn().mockResolvedValue({
      contents: [{ Key: 'org-1/lab-1/run-1/S1_R1.fq.gz' }],
      listingTruncated: false,
    });
    (svc as unknown as { dataCollectionService: { listTransactionInputs: jest.Mock } }).dataCollectionService = {
      listTransactionInputs,
    };
    const createSampleSpy = jest.spyOn(svc, 'createSample').mockResolvedValue({ SampleId: 'sample-1' } as never);

    await svc.createOrExtendSample(labFixture(), 'user-1', 'my-bucket', {
      keys: [],
      layout: 'single_end',
      name: 'S1',
      // Ungrouped on purpose: isFilenameRegexSafe rejects every grouping preset today.
      filenameRegex: 'S1_R1\\.fq\\.gz',
      expandRegexFromListing: true,
    });

    expect(listTransactionInputs).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: 'my-bucket', labPrefix: 'org-1/lab-1/' }),
    );
    expect(createSampleSpy).toHaveBeenCalledWith(
      expect.anything(),
      'user-1',
      'my-bucket',
      expect.objectContaining({ keys: ['org-1/lab-1/run-1/S1_R1.fq.gz'] }),
    );
  });
});

describe('LaboratorySampleService.deleteSequenceCollection', () => {
  let svc: LaboratorySampleService;
  let mockGetItem: jest.Mock;
  let mockQueryItems: jest.Mock;
  let mockDeleteItem: jest.Mock;
  const deleteCalls: string[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    deleteCalls.length = 0;
    svc = new LaboratorySampleService();
    mockGetItem = jest.fn();
    mockQueryItems = jest.fn();
    mockDeleteItem = jest.fn().mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const key = input.Key ? unmarshall(input.Key) : {};
      deleteCalls.push(String(key.Sk));
    });
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
  });

  it('throws when the sequence collection does not exist', async () => {
    mockGetItem.mockResolvedValue({});
    await expect(svc.deleteSequenceCollection('lab-1', 'sc-missing')).rejects.toThrow(SequenceCollectionNotFoundError);
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });

  it('deletes association rows across GSI pages before the root row', async () => {
    mockGetItem.mockResolvedValue({
      Item: marshall({
        LaboratoryId: 'lab-1',
        Sk: 'SEQUENCE_COLLECTION#sc-1',
        SequenceCollectionId: 'sc-1',
      }),
    });
    mockQueryItems
      .mockResolvedValueOnce({
        Items: [marshall({ Sk: 'SCSET#sc-1#sample-1' }), marshall({ Sk: 'SCSET#sc-1#sample-2' })],
        LastEvaluatedKey: { LaboratoryId: { S: 'lab-1' } },
      })
      .mockResolvedValueOnce({
        Items: [marshall({ Sk: 'SCSET#sc-1#sample-3' })],
      });

    await svc.deleteSequenceCollection('lab-1', 'sc-1');

    expect(mockQueryItems).toHaveBeenCalledTimes(2);
    expect(deleteCalls).toEqual([
      'SCSET#sc-1#sample-1',
      'SCSET#sc-1#sample-2',
      'SCSET#sc-1#sample-3',
      'SEQUENCE_COLLECTION#sc-1',
    ]);
  });
});

describe('LaboratorySampleService.deleteSample', () => {
  let svc: LaboratorySampleService;
  let mockGetItem: jest.Mock;
  let mockDeleteItem: jest.Mock;
  let clearMapsSpy: jest.SpyInstance;
  const deleteCalls: string[] = [];

  beforeEach(() => {
    jest.clearAllMocks();
    deleteCalls.length = 0;
    svc = new LaboratorySampleService();
    mockGetItem = jest.fn();
    mockDeleteItem = jest.fn().mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const key = input.Key ? unmarshall(input.Key) : {};
      deleteCalls.push(String(key.Sk));
    });
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
    clearMapsSpy = jest
      .spyOn(
        (svc as unknown as { taggingService: { clearMapsForDeletedSample: jest.Mock } }).taggingService,
        'clearMapsForDeletedSample',
      )
      .mockResolvedValue(undefined);
  });

  it('throws when the sample does not exist', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(null);
    await expect(svc.deleteSample(labFixture(), 'user-1', 'missing')).rejects.toThrow(SampleNotFoundError);
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });

  it('unlinks files, drops collection membership, clears tag maps, then deletes the sample row', async () => {
    const sampleId = '11111111-1111-1111-1111-111111111111';
    const laboratory = labFixture();
    jest.spyOn(svc, 'getSample').mockResolvedValue({
      SampleId: sampleId,
      Name: 'S1',
      Layout: 'paired_end',
      FileCount: 2,
    } as LaboratorySample);
    jest.spyOn(svc, 'listAllSampleFiles' as never).mockResolvedValue([
      { Bucket: 'my-bucket', Key: 'org-1/lab-1/a.fastq.gz' },
      { Bucket: 'my-bucket', Key: 'org-1/lab-1/b.fastq.gz' },
    ] as never);
    const removeFilesSpy = jest.spyOn(svc, 'removeFilesFromSample').mockResolvedValue(undefined);
    jest.spyOn(svc, 'listSequenceCollections').mockResolvedValue({
      SequenceCollections: [
        {
          SequenceCollectionId: 'sc-1',
          Name: 'C1',
          Columns: [],
          SampleCount: 1,
        },
      ],
    } as never);
    const removeFromCollectionSpy = jest
      .spyOn(svc, 'removeSamplesFromSequenceCollectionInternal' as never)
      .mockResolvedValue(undefined as never);
    mockGetItem.mockResolvedValue({
      Item: marshall({
        LaboratoryId: 'lab-1',
        Sk: `SAMPLE#${sampleId}`,
        TagIds: ['tag-1', 'tag-2'],
      }),
    });

    await svc.deleteSample(laboratory, 'user-1', sampleId);

    expect(removeFilesSpy).toHaveBeenCalledWith(laboratory, 'user-1', 'my-bucket', sampleId, [
      'org-1/lab-1/a.fastq.gz',
      'org-1/lab-1/b.fastq.gz',
    ]);
    expect(removeFromCollectionSpy).toHaveBeenCalledWith('lab-1', 'sc-1', [sampleId], 'user-1');
    expect(clearMapsSpy).toHaveBeenCalledWith('lab-1', sampleId, ['tag-1', 'tag-2']);
    expect(deleteCalls).toEqual([`SAMPLE#${sampleId}`]);
  });

  it('rejects a permanent sample before unlinking its files', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue({
      SampleId: 'sample-1',
      Name: 'Kept',
      Layout: 'paired_end',
      FileCount: 1,
      IsPermanent: true,
    } as LaboratorySample);
    const listSpy = jest.spyOn(svc, 'listAllSampleFiles' as never);

    await expect(svc.deleteSample(labFixture(), 'user-1', 'sample-1')).rejects.toThrow(InvalidRequestError);
    expect(listSpy).not.toHaveBeenCalled();
    expect(clearMapsSpy).not.toHaveBeenCalled();
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });

  it('keeps the sample row when unlinking a file fails', async () => {
    const sampleId = '11111111-1111-1111-1111-111111111111';
    jest.spyOn(svc, 'getSample').mockResolvedValue({
      SampleId: sampleId,
      Name: 'S1',
      Layout: 'paired_end',
      FileCount: 1,
    } as LaboratorySample);
    jest.spyOn(svc, 'listAllSampleFiles' as never).mockResolvedValue([
      { Bucket: 'my-bucket', Key: 'org-1/lab-1/a.fastq.gz' },
    ] as never);
    jest.spyOn(svc, 'removeFilesFromSample').mockRejectedValue(new Error('throttle'));

    await expect(svc.deleteSample(labFixture(), 'user-1', sampleId)).rejects.toThrow('throttle');
    expect(clearMapsSpy).not.toHaveBeenCalled();
    expect(deleteCalls).not.toContain(`SAMPLE#${sampleId}`);
  });

  it('keeps the sample row when clearing tag maps fails, so a retry can finish', async () => {
    const sampleId = '11111111-1111-1111-1111-111111111111';
    jest.spyOn(svc, 'getSample').mockResolvedValue({
      SampleId: sampleId,
      Name: 'S1',
      Layout: 'paired_end',
      FileCount: 0,
    } as LaboratorySample);
    jest.spyOn(svc, 'listAllSampleFiles' as never).mockResolvedValue([] as never);
    jest.spyOn(svc, 'listSequenceCollections').mockResolvedValue({ SequenceCollections: [] } as never);
    mockGetItem.mockResolvedValue({
      Item: marshall({ LaboratoryId: 'lab-1', Sk: `SAMPLE#${sampleId}`, TagIds: ['tag-1'] }),
    });
    clearMapsSpy.mockRejectedValueOnce(new Error('throttle'));

    await expect(svc.deleteSample(labFixture(), 'user-1', sampleId)).rejects.toThrow('throttle');
    expect(deleteCalls).not.toContain(`SAMPLE#${sampleId}`);
  });
});

describe('LaboratorySampleService.removeFilesFromSample', () => {
  it('rejects a permanent sample before unlinking files', async () => {
    const svc = new LaboratorySampleService();
    const deleteItem = jest.fn();
    (svc as unknown as { deleteItem: typeof deleteItem }).deleteItem = deleteItem;
    jest.spyOn(svc, 'getSample').mockResolvedValue({
      SampleId: 'sample-1',
      Name: 'Kept',
      Layout: 'paired_end',
      FileCount: 1,
      IsPermanent: true,
    } as LaboratorySample);

    await expect(
      svc.removeFilesFromSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', ['org-1/lab-1/a.fastq.gz']),
    ).rejects.toThrow(InvalidRequestError);
    expect(deleteItem).not.toHaveBeenCalled();
  });
});

describe('LaboratorySampleService.generateSequenceCollectionSampleSheet', () => {
  let svc: LaboratorySampleService;
  let mockGetItem: jest.Mock;
  let mockQueryItems: jest.Mock;
  let mockPutObject: jest.Mock;
  let mockUpdateItem: jest.Mock;
  let mockDoesObjectExist: jest.Mock;
  let listSampleFilesSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratorySampleService();
    mockGetItem = jest.fn();
    mockQueryItems = jest.fn();
    mockPutObject = jest.fn().mockResolvedValue(undefined);
    mockUpdateItem = jest.fn().mockResolvedValue(undefined);
    mockDoesObjectExist = jest.fn().mockResolvedValue(true);
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    (
      svc as unknown as { s3Service: { putObject: typeof mockPutObject; doesObjectExist: typeof mockDoesObjectExist } }
    ).s3Service = {
      putObject: mockPutObject,
      doesObjectExist: mockDoesObjectExist,
    };

    listSampleFilesSpy = jest.spyOn(svc, 'listSampleFiles');
  });

  it('paginates sample files when building the sample sheet', async () => {
    const lab = labFixture();
    const collectionId = 'sc-1';
    const setId = 'sample-1';

    jest.spyOn(svc, 'getSequenceCollection').mockResolvedValue({
      SequenceCollectionId: collectionId,
      Name: 'Run collection',
      Columns: [
        { columnName: 'sample', role: 'sample_id', required: true },
        { columnName: 'fastq_1', role: 'read1', required: true },
      ],
      SampleCount: 1,
    });
    jest.spyOn(svc, 'listSequenceCollectionSampleIds' as never).mockResolvedValue([setId] as never);
    jest.spyOn(svc, 'getSample').mockResolvedValue({
      SampleId: setId,
      Name: 'SampleA',
      Layout: 'single_end',
      FileCount: 501,
    });

    const page1Files = Array.from({ length: 500 }, (_, i) => ({
      Bucket: 'my-bucket',
      Key: `org-1/lab-1/sample_${i}.fastq.gz`,
    }));
    const page2Files = [{ Bucket: 'my-bucket', Key: 'org-1/lab-1/sample_extra.fastq.gz' }];

    listSampleFilesSpy
      .mockResolvedValueOnce({ Files: page1Files, NextCursor: 'cursor-1' })
      .mockResolvedValueOnce({ Files: page2Files });

    const result = await svc.generateSequenceCollectionSampleSheet(lab, 'my-bucket', collectionId, {
      platform: 'AWS HealthOmics',
      transactionId: 'txn-1',
      sampleSheetName: 'sheet.csv',
    });

    expect(listSampleFilesSpy).toHaveBeenCalledTimes(2);
    expect(result.InputFileKeys).toHaveLength(501);
    expect(result.InputFileKeys).toContain('org-1/lab-1/sample_extra.fastq.gz');
  });

  describe('with validateS3FilesExist', () => {
    const collectionId = 'sc-1';
    const sheetOpts = {
      platform: 'AWS HealthOmics' as const,
      transactionId: 'txn-1',
      sampleSheetName: 'sheet.csv',
      validateS3FilesExist: true,
    };

    beforeEach(() => {
      mockListByLaboratoryId.mockResolvedValue([
        { LaboratoryId: 'lab-1', BucketName: 'my-bucket', OrganizationId: 'org-1' },
      ]);
    });

    function stubSamples(
      samples: { id: string; name: string; fileKey: string }[],
      {
        layout = 'single_end',
        readRole = 'read1',
      }: { layout?: 'single_end' | 'long_reads'; readRole?: 'read1' | 'reads' } = {},
    ) {
      jest.spyOn(svc, 'getSequenceCollection').mockResolvedValue({
        SequenceCollectionId: collectionId,
        Name: 'Run collection',
        Columns: [
          { columnName: 'sample', role: 'sample_id', required: true },
          { columnName: 'fastq_1', role: readRole, required: true },
        ],
        SampleCount: samples.length,
      });
      jest.spyOn(svc, 'listSequenceCollectionSampleIds' as never).mockResolvedValue(samples.map((s) => s.id) as never);
      jest.spyOn(svc, 'getSample').mockImplementation(async (_labId: string, id: string) => {
        const sample = samples.find((s) => s.id === id)!;
        return { SampleId: id, Name: sample.name, Layout: layout, FileCount: 1 };
      });
      listSampleFilesSpy.mockImplementation((async (_labId: string, id: string) => {
        const sample = samples.find((s) => s.id === id)!;
        return { Files: [{ Bucket: 'my-bucket', Key: sample.fileKey }] };
      }) as never);
    }

    it('names every sample with missing files instead of stopping at the first key', async () => {
      stubSamples([
        { id: 's-a', name: 'SampleA', fileKey: 'org-1/lab-1/a_R1.fastq.gz' },
        { id: 's-b', name: 'SampleB', fileKey: 'org-1/lab-1/b_R1.fastq.gz' },
        { id: 's-c', name: 'SampleC', fileKey: 'org-1/lab-1/c_R1.fastq.gz' },
      ]);
      mockDoesObjectExist.mockImplementation(async ({ Key }: { Key: string }) => Key.includes('c_R1'));

      const failure = await svc
        .generateSequenceCollectionSampleSheet(labFixture(), 'my-bucket', collectionId, sheetOpts)
        .catch((err: unknown) => err);

      expect(failure).toBeInstanceOf(NotFoundError);
      expect((failure as Error).message).toContain(
        '2 samples in this collection reference files that no longer exist: SampleA, SampleB. ' +
          'Remove them from the collection or re-import their files.',
      );
      expect(mockDoesObjectExist).toHaveBeenCalledTimes(3);
      expect(mockPutObject).not.toHaveBeenCalled();
    });

    it('uses singular copy when one sample is affected', async () => {
      stubSamples([{ id: 's-a', name: 'SampleA', fileKey: 'org-1/lab-1/a_R1.fastq.gz' }]);
      mockDoesObjectExist.mockResolvedValue(false);

      await expect(
        svc.generateSequenceCollectionSampleSheet(labFixture(), 'my-bucket', collectionId, sheetOpts),
      ).rejects.toThrow(
        '1 sample in this collection references files that no longer exist: SampleA. ' +
          'Remove it from the collection or re-import its files.',
      );
    });

    it('lists each affected sample once when two samples share a missing file', async () => {
      // single_end derives sample_id from the file name, so a shared file would collide before
      // the existence check; long_reads takes sample_id from the sample name.
      stubSamples(
        [
          { id: 's-a', name: 'SampleA', fileKey: 'org-1/lab-1/shared.fastq.gz' },
          { id: 's-b', name: 'SampleB', fileKey: 'org-1/lab-1/shared.fastq.gz' },
        ],
        { layout: 'long_reads', readRole: 'reads' },
      );
      mockDoesObjectExist.mockResolvedValue(false);

      await expect(
        svc.generateSequenceCollectionSampleSheet(labFixture(), 'my-bucket', collectionId, sheetOpts),
      ).rejects.toThrow(/2 samples in this collection reference .*: SampleA, SampleB\./);
    });

    it('truncates the sample list after 10 names', async () => {
      stubSamples(
        Array.from({ length: 12 }, (_, i) => ({
          id: `s-${i + 1}`,
          name: `Sample${i + 1}`,
          fileKey: `org-1/lab-1/sample${i + 1}_R1.fastq.gz`,
        })),
      );
      mockDoesObjectExist.mockResolvedValue(false);

      await expect(
        svc.generateSequenceCollectionSampleSheet(labFixture(), 'my-bucket', collectionId, sheetOpts),
      ).rejects.toThrow(/12 samples .*Sample10 and 2 more\. Remove them/);
    });

    it('falls back to the sample id when the name is empty', async () => {
      stubSamples([{ id: 's-a', name: '', fileKey: 'org-1/lab-1/a_R1.fastq.gz' }]);
      mockDoesObjectExist.mockResolvedValue(false);

      await expect(
        svc.generateSequenceCollectionSampleSheet(labFixture(), 'my-bucket', collectionId, sheetOpts),
      ).rejects.toThrow(/exist: s-a\./);
    });
  });
});

describe('LaboratorySampleService.addSampleIdToFileRow', () => {
  let svc: LaboratorySampleService;
  let mockUpdateItem: jest.Mock;
  let mockPutItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratorySampleService();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    mockPutItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
  });

  it('returns quietly when the sample id is already on the file row', async () => {
    mockUpdateItem.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'c', $metadata: {} }));
    await (svc as unknown as { addSampleIdToFileRow: (...args: unknown[]) => Promise<void> }).addSampleIdToFileRow(
      'lab-1',
      encodeS3ObjectRef('my-bucket', 'org-1/lab-1/a.fq.gz'),
      'my-bucket',
      'org-1/lab-1/a.fq.gz',
      'sample-1',
    );
    expect(mockPutItem).not.toHaveBeenCalled();
  });

  it('re-throws non-conditional DynamoDB errors instead of overwriting the file row', async () => {
    mockUpdateItem.mockRejectedValueOnce(new Error('ProvisionedThroughputExceededException'));
    await expect(
      (svc as unknown as { addSampleIdToFileRow: (...args: unknown[]) => Promise<void> }).addSampleIdToFileRow(
        'lab-1',
        encodeS3ObjectRef('my-bucket', 'org-1/lab-1/a.fq.gz'),
        'my-bucket',
        'org-1/lab-1/a.fq.gz',
        'sample-1',
      ),
    ).rejects.toThrow('ProvisionedThroughputExceededException');
    expect(mockPutItem).not.toHaveBeenCalled();
  });
});

describe('LaboratorySampleService.adjustSequenceCollectionSampleCount', () => {
  let svc: LaboratorySampleService;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratorySampleService();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  it('uses atomic ADD for sample count updates', async () => {
    await (
      svc as unknown as { adjustSequenceCollectionSampleCount: (...args: unknown[]) => Promise<void> }
    ).adjustSequenceCollectionSampleCount('lab-1', 'sc-1', 2, 'user-1');

    expect(mockUpdateItem).toHaveBeenCalledWith(
      expect.objectContaining({
        UpdateExpression: 'ADD SampleCount :delta SET ModifiedAt = :ma, ModifiedBy = :mb',
      }),
    );
  });
});

describe('LaboratorySampleService.listUnlinkedBucketObjects', () => {
  let svc: LaboratorySampleService;
  let mockListTransactionInputs: jest.Mock;
  let mockGetSampleIdsForFileRefs: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratorySampleService();
    mockListTransactionInputs = jest.fn().mockResolvedValue({
      contents: [{ Key: 'org-1/lab-1/unlinked.fq.gz' }, { Key: 'org-1/lab-1/linked.fq.gz' }],
      listingTruncated: false,
    });
    mockGetSampleIdsForFileRefs = jest.fn().mockResolvedValue(
      new Map([
        [encodeS3ObjectRef('my-bucket', 'org-1/lab-1/unlinked.fq.gz'), []],
        [encodeS3ObjectRef('my-bucket', 'org-1/lab-1/linked.fq.gz'), ['sample-1']],
      ]),
    );
    (
      svc as unknown as { dataCollectionService: { listTransactionInputs: typeof mockListTransactionInputs } }
    ).dataCollectionService = {
      listTransactionInputs: mockListTransactionInputs,
    };
    jest.spyOn(svc, 'getSampleIdsForFileRefs').mockImplementation(mockGetSampleIdsForFileRefs);
  });

  it('returns only objects that are not linked to a sample', async () => {
    const res = await svc.listUnlinkedBucketObjects(labFixture(), {});
    expect(res.Contents?.map((o) => o.Key)).toEqual(['org-1/lab-1/unlinked.fq.gz']);
    expect(res.IsTruncated).toBe(false);
    expect(res).not.toHaveProperty('ListingTruncated');
  });

  it('resolves linkage for every listed object in a single batched lookup', async () => {
    await svc.listUnlinkedBucketObjects(labFixture(), {});
    expect(mockGetSampleIdsForFileRefs).toHaveBeenCalledTimes(1);
    expect(mockGetSampleIdsForFileRefs.mock.calls[0][1]).toHaveLength(2);
  });

  it('rejects an s3Prefix outside the laboratory root with UnauthorizedAccessError', async () => {
    await expect(svc.listUnlinkedBucketObjects(labFixture(), { s3Prefix: 'elsewhere/' })).rejects.toThrow(
      UnauthorizedAccessError,
    );
    expect(mockListTransactionInputs).not.toHaveBeenCalled();
  });

  it('lists from the laboratory root when no s3Prefix is given', async () => {
    await svc.listUnlinkedBucketObjects(labFixture(), {});
    expect(mockListTransactionInputs).toHaveBeenCalledWith(expect.objectContaining({ labPrefix: 'org-1/lab-1/' }));
  });
});

describe('LaboratorySampleService.getSampleIdsForFileRefs', () => {
  const tableName = 'unit-test-laboratory-data-tagging-table';
  const linkedRef = encodeS3ObjectRef('my-bucket', 'org-1/lab-1/linked.fq.gz');
  const unlinkedRef = encodeS3ObjectRef('my-bucket', 'org-1/lab-1/unlinked.fq.gz');

  it('uses BatchGetItem and treats missing FILE rows as unlinked', async () => {
    const svc = new LaboratorySampleService();
    const mockBatchGetItem = jest.fn().mockResolvedValue({
      Responses: {
        [tableName]: [
          marshall({
            LaboratoryId: 'lab-1',
            Sk: `FILE#${linkedRef}`,
            SampleIds: ['sample-1'],
          }),
        ],
      },
    });
    (svc as unknown as { batchGetItem: typeof mockBatchGetItem }).batchGetItem = mockBatchGetItem;

    const result = await svc.getSampleIdsForFileRefs('lab-1', [linkedRef, unlinkedRef]);

    expect(result.get(linkedRef)).toEqual(['sample-1']);
    expect(result.get(unlinkedRef)).toEqual([]);
    expect(mockBatchGetItem).toHaveBeenCalledTimes(1);
  });

  it('chunks more than 100 refs and never sends more than 100 keys per BatchGetItem', async () => {
    const svc = new LaboratorySampleService();
    jest.spyOn(svc as unknown as { sleep: () => Promise<void> }, 'sleep').mockResolvedValue(undefined);
    const refs = Array.from({ length: 250 }, (_, i) => encodeS3ObjectRef('my-bucket', `org-1/lab-1/f${i}.fq.gz`));
    const linked = new Set(refs.filter((_, i) => i % 10 === 0));
    const requestedRefs: string[] = [];
    const mockBatchGetItem = jest
      .fn()
      .mockImplementation(async (input: { RequestItems: Record<string, { Keys: unknown[] }> }) => {
        const keys = input.RequestItems[tableName].Keys;
        expect(keys.length).toBeLessThanOrEqual(100);
        requestedRefs.push(
          ...keys.map((key) => String(unmarshall(key as Record<string, never>).Sk).slice('FILE#'.length)),
        );
        return {
          Responses: {
            [tableName]: keys.map((key) => {
              const row = unmarshall(key as Record<string, never>) as { Sk: string };
              const ref = row.Sk.slice('FILE#'.length);
              return marshall({
                LaboratoryId: 'lab-1',
                Sk: row.Sk,
                ...(linked.has(ref) ? { SampleIds: ['sample-1'] } : {}),
              });
            }),
          },
        };
      });
    (svc as unknown as { batchGetItem: typeof mockBatchGetItem }).batchGetItem = mockBatchGetItem;

    const result = await svc.getSampleIdsForFileRefs('lab-1', refs);

    expect(mockBatchGetItem).toHaveBeenCalledTimes(3);
    expect(requestedRefs.sort()).toEqual([...refs].sort());
    expect(result.get(refs[0])).toEqual(['sample-1']);
    expect(result.get(refs[1])).toEqual([]);
    expect(result.size).toBe(250);
  });

  it('merges items from a partial UnprocessedKeys retry', async () => {
    const svc = new LaboratorySampleService();
    jest.spyOn(svc as unknown as { sleep: () => Promise<void> }, 'sleep').mockResolvedValue(undefined);
    const unlinkedKey = marshall({ LaboratoryId: 'lab-1', Sk: `FILE#${unlinkedRef}` });
    const mockBatchGetItem = jest
      .fn()
      .mockResolvedValueOnce({
        Responses: {
          [tableName]: [marshall({ LaboratoryId: 'lab-1', Sk: `FILE#${linkedRef}`, SampleIds: ['sample-1'] })],
        },
        UnprocessedKeys: { [tableName]: { Keys: [unlinkedKey] } },
      })
      .mockResolvedValueOnce({
        Responses: {
          [tableName]: [marshall({ LaboratoryId: 'lab-1', Sk: `FILE#${unlinkedRef}` })],
        },
      });
    (svc as unknown as { batchGetItem: typeof mockBatchGetItem }).batchGetItem = mockBatchGetItem;

    const result = await svc.getSampleIdsForFileRefs('lab-1', [linkedRef, unlinkedRef]);

    expect(mockBatchGetItem).toHaveBeenCalledTimes(2);
    expect(result.get(linkedRef)).toEqual(['sample-1']);
    expect(result.get(unlinkedRef)).toEqual([]);
  });

  it('falls back to GetItem for keys still unprocessed after retries', async () => {
    const svc = new LaboratorySampleService();
    jest.spyOn(svc as unknown as { sleep: () => Promise<void> }, 'sleep').mockResolvedValue(undefined);
    const unprocessedKey = marshall({ LaboratoryId: 'lab-1', Sk: `FILE#${linkedRef}` });
    const mockBatchGetItem = jest.fn().mockResolvedValue({
      Responses: { [tableName]: [] },
      UnprocessedKeys: { [tableName]: { Keys: [unprocessedKey] } },
    });
    const mockGetItem = jest.fn().mockResolvedValue({
      Item: marshall({
        LaboratoryId: 'lab-1',
        Sk: `FILE#${linkedRef}`,
        SampleIds: ['sample-1'],
      }),
    });
    (svc as unknown as { batchGetItem: typeof mockBatchGetItem }).batchGetItem = mockBatchGetItem;
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;

    const result = await svc.getSampleIdsForFileRefs('lab-1', [linkedRef]);

    expect(mockBatchGetItem).toHaveBeenCalledTimes(3);
    expect(mockGetItem).toHaveBeenCalledTimes(1);
    expect(result.get(linkedRef)).toEqual(['sample-1']);
  });
});

describe('LaboratorySampleService.addFilesToSample', () => {
  let svc: LaboratorySampleService;
  let mockPutItem: jest.Mock;
  let mockUpdateItem: jest.Mock;

  function sampleFixture(overrides?: Partial<LaboratorySample>): LaboratorySample {
    return { SampleId: 'sample-1', Name: 'NA12878', Layout: 'single_end', FileCount: 1, ...overrides };
  }

  function sampleRowUpdates(): {
    UpdateExpression: string;
    ExpressionAttributeValues: Record<string, AttributeValue>;
  }[] {
    return mockUpdateItem.mock.calls
      .map(([input]) => input)
      .filter((input) => String(input.UpdateExpression).includes('#layout'));
  }

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratorySampleService();
    mockPutItem = jest.fn().mockResolvedValue({});
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    jest.spyOn(svc as never, 'addSampleIdToFileRow' as never).mockResolvedValue(undefined as never);
  });

  it('upgrades a single-end sample to paired-end when an R2 is added', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_R2_001.fastq.gz',
    ]);

    const [update] = sampleRowUpdates();
    expect(unmarshall(update.ExpressionAttributeValues)[':layout']).toBe('paired_end');
    expect(update.UpdateExpression).toContain('REMOVE ContentsSummary');
  });

  it('leaves the sample row alone when the added files bring no new role', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_L002_R1_001.fastq.gz',
    ]);

    expect(sampleRowUpdates()).toHaveLength(0);
  });

  it('does not upgrade when the R2 was already in the sample', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());
    mockPutItem.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'c', $metadata: {} }));

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_R2_001.fastq.gz',
    ]);

    expect(sampleRowUpdates()).toHaveLength(0);
  });

  it('drops a stored contents summary even when the layout is unchanged', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture({ ContentsSummary: '1 file · R1 (single-end)' }));

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_L002_R1_001.fastq.gz',
    ]);

    const [update] = sampleRowUpdates();
    expect(unmarshall(update.ExpressionAttributeValues)[':layout']).toBe('single_end');
    expect(update.UpdateExpression).toContain('REMOVE ContentsSummary');
  });

  it('does not rewrite file tags when the sample is permanent', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture({ IsPermanent: true }));
    const applyFiles = jest.spyOn(
      (svc as unknown as { taggingService: { applyTagsToFiles: () => Promise<void> } }).taggingService,
      'applyTagsToFiles',
    );

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_R2_001.fastq.gz',
    ]);

    expect(applyFiles).not.toHaveBeenCalled();
  });

  it('rejects the whole request before writing when any key is outside the lab folder', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());

    await expect(
      svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
        'org-1/lab-1/NA12878_R2_001.fastq.gz',
        'org-2/lab-9/other_R1.fastq.gz',
      ]),
    ).rejects.toThrow(S3KeyOutOfPrefixError);
    expect(mockPutItem).not.toHaveBeenCalled();
  });

  it('records the sample on the file before writing the link row', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());
    const addSampleId = jest.spyOn(svc as never, 'addSampleIdToFileRow' as never);

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_R1_001.fastq.gz',
    ]);

    expect(addSampleId.mock.invocationCallOrder[0]).toBeLessThan(mockPutItem.mock.invocationCallOrder[0]);
  });

  it('still records the sample on the file when the link row already exists', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());
    const addSampleId = jest.spyOn(svc as never, 'addSampleIdToFileRow' as never);
    mockPutItem.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'c', $metadata: {} }));

    await svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', [
      'org-1/lab-1/NA12878_R1_001.fastq.gz',
    ]);

    expect(addSampleId).toHaveBeenCalledWith(
      expect.any(String),
      encodeS3ObjectRef('my-bucket', 'org-1/lab-1/NA12878_R1_001.fastq.gz'),
      'my-bucket',
      'org-1/lab-1/NA12878_R1_001.fastq.gz',
      'sample-1',
    );
  });

  it('leaves the file protected when the link-row write fails', async () => {
    jest.spyOn(svc, 'getSample').mockResolvedValue(sampleFixture());
    const addSampleId = jest.spyOn(svc as never, 'addSampleIdToFileRow' as never);
    mockPutItem.mockRejectedValueOnce(new Error('ProvisionedThroughputExceededException'));

    await expect(
      svc.addFilesToSample(labFixture(), 'user-1', 'my-bucket', 'sample-1', ['org-1/lab-1/NA12878_R1_001.fastq.gz']),
    ).rejects.toThrow('ProvisionedThroughputExceededException');
    expect(addSampleId).toHaveBeenCalledTimes(1);
  });
});

describe('LaboratorySampleService.createOrExtendSample regex expansion', () => {
  let svc: LaboratorySampleService;
  let createSampleSpy: jest.SpyInstance;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratorySampleService();
    jest.spyOn(svc, 'assertLaboratoryHasS3BucketAccess').mockResolvedValue([]);
    (svc as unknown as { dataCollectionService: { listTransactionInputs: jest.Mock } }).dataCollectionService = {
      listTransactionInputs: jest.fn().mockResolvedValue({
        contents: [
          { Key: 'org-1/lab-1/run-a/S1_R1_001.FASTQ.GZ' },
          { Key: 'org-1/lab-1/run-a/s1_r2_001.fastq.gz' },
          { Key: 'org-1/lab-1/run-a/S2_R1_001.fastq.gz' },
        ],
        listingTruncated: false,
      }),
    };
    createSampleSpy = jest.spyOn(svc, 'createSample').mockResolvedValue({ SampleId: 'sample-1' } as never);
  });

  it('adds listed keys whose case differs from the typed regex', async () => {
    await svc.createOrExtendSample(labFixture(), 'user-1', 'my-bucket', {
      keys: [],
      layout: 'paired_end',
      name: 'S1',
      filenameRegex: 'S1_R[12]_001\\.fastq\\.gz',
      expandRegexFromListing: true,
    });

    expect(createSampleSpy).toHaveBeenCalledTimes(1);
    expect(createSampleSpy.mock.calls[0][3].keys).toEqual([
      'org-1/lab-1/run-a/S1_R1_001.FASTQ.GZ',
      'org-1/lab-1/run-a/s1_r2_001.fastq.gz',
    ]);
  });

  it('still rejects an unsafe regex before listing', async () => {
    await expect(
      svc.createOrExtendSample(labFixture(), 'user-1', 'my-bucket', {
        keys: [],
        layout: 'paired_end',
        name: 'S1',
        filenameRegex: '(a+)+$',
        expandRegexFromListing: true,
      }),
    ).rejects.toThrow('Filename regex is not allowed');
    expect(createSampleSpy).not.toHaveBeenCalled();
  });
});
