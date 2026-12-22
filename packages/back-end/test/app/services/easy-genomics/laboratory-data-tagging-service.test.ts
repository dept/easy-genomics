process.env.NAME_PREFIX = 'unit-test';

const mockListByLaboratoryId = jest.fn();
const mockIsDataTaggedS3Bucket = jest.fn();
const mockListRunsForUsageFilter = jest.fn();

jest.mock('../../../../src/app/services/easy-genomics/laboratory-s3-access-service', () => ({
  LaboratoryS3AccessService: jest.fn().mockImplementation(() => ({
    listByLaboratoryId: mockListByLaboratoryId,
  })),
}));

jest.mock('../../../../src/app/services/easy-genomics/laboratory-run-service', () => ({
  LaboratoryRunService: jest.fn().mockImplementation(() => ({
    listAllRunsForLaboratory: (...args: unknown[]) => mockListRunsForUsageFilter(...args),
  })),
}));

jest.mock('../../../../src/app/services/easy-genomics/s3-bucket-catalog-service', () => ({
  isDataTaggedS3Bucket: (...args: unknown[]) => mockIsDataTaggedS3Bucket(...args),
  listDataTaggedS3Buckets: jest.fn(),
}));

import { ConditionalCheckFailedException, type AttributeValue } from '@aws-sdk/client-dynamodb';
import { marshall, unmarshall } from '@aws-sdk/util-dynamodb';
import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import {
  decodeS3ObjectRef,
  encodeS3ObjectRef,
  LaboratoryDataTaggingService,
  permanentTagIdForLaboratory,
} from '../../../../src/app/services/easy-genomics/laboratory-data-tagging-service';

function labFixture(overrides?: Partial<Laboratory>): Laboratory {
  return {
    OrganizationId: 'org-1',
    LaboratoryId: 'lab-1',
    S3Bucket: 'my-bucket',
    ...overrides,
  } as Laboratory;
}

describe('LaboratoryDataTaggingService helpers', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockIsDataTaggedS3Bucket.mockResolvedValue(true);
  });

  it('round-trips S3 refs via base64url encoding', () => {
    const ref = encodeS3ObjectRef('b', 'org-1/lab-1/a/b.txt');
    expect(decodeS3ObjectRef(ref)).toEqual({ bucket: 'b', key: 'org-1/lab-1/a/b.txt' });
  });

  it('assertKeyUnderLabPrefix accepts keys under org/lab root', () => {
    const svc = new LaboratoryDataTaggingService();
    const lab = labFixture();
    expect(() => svc.assertKeyUnderLabPrefix(lab, 'org-1/lab-1/file.txt')).not.toThrow();
  });

  it('assertKeyUnderLabPrefix rejects keys outside the laboratory prefix', () => {
    const svc = new LaboratoryDataTaggingService();
    const lab = labFixture();
    expect(() => svc.assertKeyUnderLabPrefix(lab, 'other-org/lab-1/file.txt')).toThrow(
      'S3 key is outside the laboratory prefix',
    );
  });

  it('assertLaboratoryHasS3BucketAccess rejects ungranted bucket', async () => {
    mockListByLaboratoryId.mockResolvedValue([]);
    const svc = new LaboratoryDataTaggingService();
    const lab = labFixture();
    await expect(svc.assertLaboratoryHasS3BucketAccess(lab, 'wrong-bucket')).rejects.toThrow('S3 bucket access denied');
  });

  it('assertLaboratoryHasS3BucketAccess allows granted bucket', async () => {
    const accessRows = [{ LaboratoryId: 'lab-1', BucketName: 'my-bucket', OrganizationId: 'org-1' }];
    mockListByLaboratoryId.mockResolvedValue(accessRows);
    const svc = new LaboratoryDataTaggingService();
    const lab = labFixture();
    await expect(svc.assertLaboratoryHasS3BucketAccess(lab, 'my-bucket')).resolves.toEqual(accessRows);
  });
});

describe('LaboratoryDataTaggingService.applyTagsToFiles', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockPutItem: jest.Mock;
  let mockDeleteItem: jest.Mock;
  let mockQueryItems: jest.Mock;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockPutItem = jest.fn().mockResolvedValue({});
    mockDeleteItem = jest.fn().mockResolvedValue({});
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  it('does not create duplicate MAP rows when re-applying the same tag to a file', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/sample.txt';
    const tagId = 'tag-uuid-1';
    const ref = encodeS3ObjectRef(bucket, key);

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const k = unmarshall(input.Key as Record<string, AttributeValue>) as { Sk?: string };
      if (k.Sk === `TAG#${tagId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            TagId: tagId,
            Name: 'Alpha',
            ColorHex: '#112233',
            FileCount: 0,
          }),
        };
      }
      if (k.Sk === `FILE#${ref}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            S3Bucket: bucket,
            ObjectKey: key,
            TagIds: [tagId],
          }),
        };
      }
      return {};
    });

    await svc.applyTagsToFiles(lab, 'user-1', bucket, [key], [tagId], []);

    const mapPuts = mockPutItem.mock.calls.filter((c) => {
      const item = c[0]?.Item;
      if (!item) return false;
      const row = unmarshall(item) as { Sk?: string };
      return row.Sk?.startsWith('MAP#');
    });

    expect(mapPuts).toHaveLength(0);
  });

  it('writes FILE and MAP rows when adding a new tag to an untagged file', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/new.txt';
    const tagId = 'tag-uuid-2';
    const ref = encodeS3ObjectRef(bucket, key);

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const k = unmarshall(input.Key as Record<string, AttributeValue>) as { Sk?: string };
      if (k.Sk === `TAG#${tagId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            TagId: tagId,
            Name: 'Beta',
            ColorHex: '#AABBCC',
            FileCount: 0,
          }),
        };
      }
      if (k.Sk === `FILE#${ref}`) {
        return {};
      }
      return {};
    });

    await svc.applyTagsToFiles(lab, 'user-1', bucket, [key], [tagId], []);

    const mapPuts = mockPutItem.mock.calls.filter((c) => {
      const item = c[0]?.Item;
      if (!item) return false;
      const row = unmarshall(item) as { Sk?: string; Gsi1Pk?: string };
      return row.Sk?.startsWith('MAP#');
    });
    const filePuts = mockPutItem.mock.calls.filter((c) => {
      const item = c[0]?.Item;
      if (!item) return false;
      const row = unmarshall(item) as { Sk?: string; TagIds?: string[] };
      return row.Sk?.startsWith('FILE#');
    });

    expect(mapPuts.length).toBeGreaterThanOrEqual(1);
    expect(filePuts.length).toBeGreaterThanOrEqual(1);
    const fileRow = unmarshall(filePuts[0][0].Item) as { TagIds: string[] };
    expect(fileRow.TagIds).toContain(tagId);
  });

  it('keeps SampleIds on a linked file when a tag is added and when the last tag is removed', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/linked.fq.gz';
    const tagId = 'tag-uuid-2';
    const extraId = 'tag-uuid-3';
    const ref = encodeS3ObjectRef(bucket, key);

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const k = unmarshall(input.Key as Record<string, AttributeValue>) as { Sk?: string };
      if (k.Sk === `TAG#${tagId}` || k.Sk === `TAG#${extraId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            TagId: k.Sk?.slice('TAG#'.length),
            Name: 'Beta',
            ColorHex: '#AABBCC',
            FileCount: 1,
          }),
        };
      }
      if (k.Sk === `FILE#${ref}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            S3Bucket: bucket,
            ObjectKey: key,
            TagIds: [tagId],
            SampleIds: ['sample-1'],
          }),
        };
      }
      return {};
    });

    await svc.applyTagsToFiles(lab, 'user-1', bucket, [key], [extraId], []);
    const filePutsAfterAdd = mockPutItem.mock.calls
      .map((c) => (c[0]?.Item ? (unmarshall(c[0].Item) as { Sk?: string }) : undefined))
      .filter((row) => row?.Sk?.startsWith('FILE#'));
    expect(filePutsAfterAdd).toHaveLength(0);
    const addedUpdate = mockUpdateItem.mock.calls
      .map((c) => c[0])
      .find((input) => String(unmarshall(input.Key).Sk).startsWith('FILE#'));
    expect(addedUpdate?.UpdateExpression).toBe('SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb');
    expect(unmarshall(addedUpdate.ExpressionAttributeValues)[':tids']).toEqual([tagId, extraId]);

    mockUpdateItem.mockClear();
    mockDeleteItem.mockClear();
    await svc.applyTagsToFiles(lab, 'user-1', bucket, [key], [], [tagId]);

    expect(mockDeleteItem.mock.calls.some((c) => String(unmarshall(c[0].Key).Sk).startsWith('FILE#'))).toBe(false);
    const removedUpdate = mockUpdateItem.mock.calls
      .map((c) => c[0])
      .find((input) => String(unmarshall(input.Key).Sk).startsWith('FILE#'));
    expect(unmarshall(removedUpdate.ExpressionAttributeValues)[':tids']).toEqual([]);
  });

  it('rejects adding more than one batch tag in a single request', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/a.txt';
    const b1 = 'batch-1';
    const b2 = 'batch-2';

    mockQueryItems.mockResolvedValue({
      Items: [
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${b1}`,
          TagId: b1,
          Name: 'B1',
          ColorHex: '#111111',
          Kind: 'batch',
          FileCount: 0,
        }),
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${b2}`,
          TagId: b2,
          Name: 'B2',
          ColorHex: '#222222',
          Kind: 'batch',
          FileCount: 0,
        }),
      ],
    });

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const k = unmarshall(input.Key as Record<string, AttributeValue>) as { Sk?: string };
      if (k.Sk === `TAG#${b1}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            TagId: b1,
            Name: 'B1',
            ColorHex: '#111111',
            Kind: 'batch',
            FileCount: 0,
          }),
        };
      }
      if (k.Sk === `TAG#${b2}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            TagId: b2,
            Name: 'B2',
            ColorHex: '#222222',
            Kind: 'batch',
            FileCount: 0,
          }),
        };
      }
      return {};
    });

    await expect(svc.applyTagsToFiles(lab, 'user-1', bucket, [key], [b1, b2], [])).rejects.toThrow(
      'Cannot add more than one batch tag at a time',
    );
  });
});

describe('LaboratoryDataTaggingService.listTags', () => {
  let svc: LaboratoryDataTaggingService;
  let mockQueryItems: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
  });

  it('infers workflow Kind from Gsi1Sk when Kind, Platform, and Gsi1Pk are missing', async () => {
    const lab = labFixture();
    const wfTagId = 'wf111111-1111-4111-8111-111111111111';
    mockQueryItems.mockResolvedValue({
      Items: [
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${wfTagId}`,
          TagId: wfTagId,
          Name: 'nf-core/rnaseq',
          ColorHex: '#5B4FD4',
          FileCount: 3,
          Gsi1Sk: 'AWS HealthOmics#seed-omics-rnaseq#3.14.0',
        }),
      ],
    });

    const { Tags } = await svc.listTags(lab.LaboratoryId);
    expect(Tags).toHaveLength(1);
    expect(Tags[0].Kind).toBe('workflow');
    expect(Tags[0].Platform).toBe('AWS HealthOmics');
    expect(Tags[0].WorkflowExternalId).toBe('seed-omics-rnaseq');
    expect(Tags[0].WorkflowVersionName).toBe('3.14.0');
  });
});

describe('LaboratoryDataTaggingService.listFileTags', () => {
  let svc: LaboratoryDataTaggingService;
  let mockQueryItems: jest.Mock;
  let mockBatchGetItem: jest.Mock;

  const tableName = `${process.env.NAME_PREFIX}-laboratory-data-tagging-table`;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    mockBatchGetItem = jest.fn();
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { batchGetItem: typeof mockBatchGetItem }).batchGetItem = mockBatchGetItem;
    mockListRunsForUsageFilter.mockReset().mockRejectedValue(new Error('runs unavailable'));
  });

  it('classifies workflow tag ids via BatchGetItem when listTags returns no workflow rows yet', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/reads.fq.gz';
    const wfTagId = 'aaaaaaaa-bbbb-4ccc-dddd-eeeeeeeeeeee';
    const stdTagId = 'bbbbbbbb-cccc-4ddd-eeee-ffffffffffff';
    const ref = encodeS3ObjectRef(bucket, key);

    mockQueryItems.mockResolvedValue({ Items: [] });

    mockBatchGetItem.mockImplementation(async (cmd: { RequestItems?: Record<string, { Keys?: unknown[] }> }) => {
      const keys = (cmd.RequestItems?.[tableName]?.Keys || []) as Record<string, AttributeValue>[];
      const rows: Record<string, AttributeValue>[] = [];
      for (const k of keys) {
        const row = unmarshall(k) as { Sk: string; LaboratoryId: string };
        if (row.Sk === `FILE#${ref}`) {
          rows.push(
            marshall({
              LaboratoryId: lab.LaboratoryId,
              Sk: row.Sk,
              S3Bucket: bucket,
              ObjectKey: key,
              TagIds: [wfTagId, stdTagId],
            }),
          );
        } else if (row.Sk === `TAG#${wfTagId}`) {
          rows.push(
            marshall({
              LaboratoryId: lab.LaboratoryId,
              Sk: row.Sk,
              TagId: wfTagId,
              Name: 'nf-core/rnaseq',
              Kind: 'workflow',
              Platform: 'AWS HealthOmics',
              WorkflowExternalId: 'wf-ext',
              ColorHex: '#5B4FD4',
              FileCount: 2,
            }),
          );
        } else if (row.Sk === `TAG#${stdTagId}`) {
          rows.push(
            marshall({
              LaboratoryId: lab.LaboratoryId,
              Sk: row.Sk,
              TagId: stdTagId,
              Name: 'My label',
              ColorHex: '#111111',
              FileCount: 1,
            }),
          );
        }
      }

      return {
        Responses: {
          [tableName]: rows,
        },
      };
    });

    const assignments = await svc.listFileTags(lab.LaboratoryId, bucket, [key]);

    expect(assignments).toHaveLength(1);
    expect(assignments[0].TagIds).toEqual([stdTagId]);
    expect(assignments[0].WorkflowTagIds).toEqual([wfTagId]);
    expect(mockBatchGetItem).toHaveBeenCalledTimes(2);
  });

  it('returns LaboratoryRunUsages sorted newest first by RunCreatedAt', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/sample.fq.gz';
    const ref = encodeS3ObjectRef(bucket, key);

    mockQueryItems.mockResolvedValue({ Items: [] });

    mockBatchGetItem.mockImplementation(async (cmd: { RequestItems?: Record<string, { Keys?: unknown[] }> }) => {
      const keys = (cmd.RequestItems?.[tableName]?.Keys || []) as Record<string, AttributeValue>[];
      const rows: Record<string, AttributeValue>[] = [];
      for (const k of keys) {
        const row = unmarshall(k) as { Sk: string };
        if (row.Sk === `FILE#${ref}`) {
          rows.push(
            marshall({
              LaboratoryId: lab.LaboratoryId,
              Sk: row.Sk,
              S3Bucket: bucket,
              ObjectKey: key,
              TagIds: [],
              LaboratoryRunUsages: {
                'run-older': {
                  RunId: 'run-older',
                  RunName: 'Older run',
                  RunCreatedAt: '2026-01-02T00:00:00.000Z',
                  InputFileCount: 1,
                  InputFileKeys: [key],
                },
                'run-newer': {
                  RunId: 'run-newer',
                  RunName: 'Newer run',
                  WorkflowName: 'nf-core/rnaseq',
                  RunCreatedAt: '2026-02-03T00:00:00.000Z',
                  InputFileCount: 2,
                  InputFileKeys: [key, 'org-1/lab-1/other.fq.gz'],
                },
              },
            }),
          );
        }
      }
      return { Responses: { [tableName]: rows } };
    });

    const assignments = await svc.listFileTags(lab.LaboratoryId, bucket, [key]);

    expect(assignments).toHaveLength(1);
    const usages = assignments[0].LaboratoryRunUsages!;
    expect(usages.map((u) => u.RunId)).toEqual(['run-newer', 'run-older']);
    expect(usages[0].WorkflowName).toBe('nf-core/rnaseq');
    expect(usages[1].InputFileCount).toBe(1);
  });

  it('omits a usage whose run row is gone', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/sample.fq.gz';
    const ref = encodeS3ObjectRef(bucket, key);
    mockQueryItems.mockResolvedValue({ Items: [] });
    mockListRunsForUsageFilter.mockResolvedValue([{ RunId: 'run-newer', LaboratoryId: lab.LaboratoryId }]);
    mockBatchGetItem.mockImplementation(async (cmd: { RequestItems?: Record<string, { Keys?: unknown[] }> }) => {
      const keys = (cmd.RequestItems?.[tableName]?.Keys || []) as Record<string, AttributeValue>[];
      const rows: Record<string, AttributeValue>[] = [];
      for (const k of keys) {
        const row = unmarshall(k) as { Sk: string };
        if (row.Sk === `FILE#${ref}`) {
          rows.push(
            marshall({
              LaboratoryId: lab.LaboratoryId,
              Sk: row.Sk,
              S3Bucket: bucket,
              ObjectKey: key,
              TagIds: [],
              LaboratoryRunUsages: {
                'run-older': { RunId: 'run-older', RunCreatedAt: '2026-01-02T00:00:00.000Z' },
                'run-newer': { RunId: 'run-newer', RunCreatedAt: '2026-02-03T00:00:00.000Z' },
              },
            }),
          );
        }
      }
      return { Responses: { [tableName]: rows } };
    });

    const assignments = await svc.listFileTags(lab.LaboratoryId, bucket, [key]);

    expect(assignments[0].LaboratoryRunUsages?.map((usage) => usage.RunId)).toEqual(['run-newer']);
  });
});

describe('LaboratoryDataTaggingService.recordLaboratoryRunInputUsage', () => {
  let svc: LaboratoryDataTaggingService;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  it('initialises the LaboratoryRunUsages map then sets the run-keyed entry', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/sample.fq.gz';

    await svc.recordLaboratoryRunInputUsage(lab, 'user-1', bucket, [key], {
      RunId: 'run-1',
      RunName: 'Test run',
      WorkflowName: 'nf-core/rnaseq',
      RunCreatedAt: '2026-05-10T12:00:00.000Z',
      InputFileCount: 1,
      InputFileKeys: [key],
    });

    expect(mockUpdateItem).toHaveBeenCalledTimes(2);
    const initCall = mockUpdateItem.mock.calls[0][0];
    const setCall = mockUpdateItem.mock.calls[1][0];
    expect(initCall.UpdateExpression).toContain('if_not_exists(#lru, :emptyMap)');
    expect(setCall.UpdateExpression).toContain('SET #lru.#rid = :summary');
    expect(setCall.ConditionExpression).toContain('attribute_not_exists(#lru.#rid)');
    expect(setCall.ExpressionAttributeNames['#rid']).toBe('run-1');
  });

  it('is idempotent when the RunId entry already exists', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/sample.fq.gz';

    mockUpdateItem.mockImplementation(async (input: { ConditionExpression?: string }) => {
      if (input.ConditionExpression && input.ConditionExpression.includes('attribute_not_exists(#lru.#rid)')) {
        throw Object.assign(new Error('Conditional check failed'), { name: 'ConditionalCheckFailedException' });
      }
      return {};
    });

    await expect(
      svc.recordLaboratoryRunInputUsage(lab, 'user-1', bucket, [key], {
        RunId: 'run-1',
        RunName: 'Test run',
        RunCreatedAt: '2026-05-10T12:00:00.000Z',
        InputFileCount: 1,
        InputFileKeys: [key],
      }),
    ).resolves.toBeUndefined();
  });

  it('rejects keys outside the laboratory prefix', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    await expect(
      svc.recordLaboratoryRunInputUsage(lab, 'user-1', bucket, ['other-org/lab-1/foo.txt'], {
        RunId: 'run-1',
        RunName: 'Test',
        RunCreatedAt: '2026-05-10T12:00:00.000Z',
        InputFileCount: 1,
        InputFileKeys: ['other-org/lab-1/foo.txt'],
      }),
    ).rejects.toThrow('S3 key is outside the laboratory prefix');
  });
});

describe('LaboratoryDataTaggingService.removeLaboratoryRunUsageForRunIds', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockUpdateItem: jest.Mock;
  let mockDeleteItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    mockDeleteItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
  });

  it('removes the run-keyed entry and deletes the FILE row when no tags or usages remain', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/sample.fq.gz';
    const ref = encodeS3ObjectRef(bucket, key);

    // After the REMOVE has cleared the only usage, the FILE row is now empty (no tags, no usages).
    mockGetItem.mockResolvedValue({
      Item: marshall({
        LaboratoryId: lab.LaboratoryId,
        Sk: `FILE#${ref}`,
        S3Bucket: bucket,
        ObjectKey: key,
        TagIds: [],
        LaboratoryRunUsages: {},
      }),
    });

    await svc.removeLaboratoryRunUsageForRunIds(lab, bucket, { 'run-1': [key] });

    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
    const updateCall = mockUpdateItem.mock.calls[0][0];
    expect(updateCall.UpdateExpression).toBe('REMOVE #lru.#rid');
    expect(updateCall.ExpressionAttributeNames['#rid']).toBe('run-1');
    expect(updateCall.ConditionExpression).toContain('attribute_exists(#lru.#rid)');

    expect(mockDeleteItem).toHaveBeenCalledTimes(1);
    const deletedSk = (unmarshall(mockDeleteItem.mock.calls[0][0].Key) as { Sk?: string }).Sk;
    expect(deletedSk).toBe(`FILE#${ref}`);
  });

  it('preserves the FILE row when other tags remain after removing a run usage', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/keep.fq.gz';
    const ref = encodeS3ObjectRef(bucket, key);

    mockGetItem.mockResolvedValue({
      Item: marshall({
        LaboratoryId: lab.LaboratoryId,
        Sk: `FILE#${ref}`,
        S3Bucket: bucket,
        ObjectKey: key,
        TagIds: ['some-other-tag'],
        LaboratoryRunUsages: {},
      }),
    });

    await svc.removeLaboratoryRunUsageForRunIds(lab, bucket, { 'run-1': [key] });

    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });

  it('preserves the FILE row when other run usages remain after removing one', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/multi.fq.gz';
    const ref = encodeS3ObjectRef(bucket, key);

    mockGetItem.mockResolvedValue({
      Item: marshall({
        LaboratoryId: lab.LaboratoryId,
        Sk: `FILE#${ref}`,
        S3Bucket: bucket,
        ObjectKey: key,
        TagIds: [],
        LaboratoryRunUsages: {
          'run-2': {
            RunId: 'run-2',
            RunName: 'Other run',
            RunCreatedAt: '2026-02-01T00:00:00.000Z',
            InputFileCount: 1,
            InputFileKeys: [key],
          },
        },
      }),
    });

    await svc.removeLaboratoryRunUsageForRunIds(lab, bucket, { 'run-1': [key] });

    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });

  it('is idempotent when the RunId entry is already absent (conditional check failure)', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/absent.fq.gz';

    mockUpdateItem.mockImplementation(async () => {
      throw Object.assign(new Error('Conditional check failed'), { name: 'ConditionalCheckFailedException' });
    });

    await expect(svc.removeLaboratoryRunUsageForRunIds(lab, bucket, { 'run-1': [key] })).resolves.toBeUndefined();

    // Conditional failure short-circuits the read+delete branch.
    expect(mockGetItem).not.toHaveBeenCalled();
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });

  it('skips keys outside the laboratory prefix without throwing', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const outsideKey = 'other-org/lab-1/foo.txt';

    await svc.removeLaboratoryRunUsageForRunIds(lab, bucket, { 'run-1': [outsideKey] });

    expect(mockUpdateItem).not.toHaveBeenCalled();
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });
});

describe('LaboratoryDataTaggingService preserves FILE rows when run usage history exists', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockPutItem: jest.Mock;
  let mockDeleteItem: jest.Mock;
  let mockQueryItems: jest.Mock;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockPutItem = jest.fn().mockResolvedValue({});
    mockDeleteItem = jest.fn().mockResolvedValue({});
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  it('keeps the FILE row when all tags are removed but usages remain', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    const key = 'org-1/lab-1/preserved.fq.gz';
    const tagId = 'tag-uuid-keep';
    const ref = encodeS3ObjectRef(bucket, key);

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const k = unmarshall(input.Key as Record<string, AttributeValue>) as { Sk?: string };
      if (k.Sk === `TAG#${tagId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            TagId: tagId,
            Name: 'Standard',
            ColorHex: '#112233',
            FileCount: 1,
          }),
        };
      }
      if (k.Sk === `FILE#${ref}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: k.Sk,
            S3Bucket: bucket,
            ObjectKey: key,
            TagIds: [tagId],
            LaboratoryRunUsages: {
              'run-1': {
                RunId: 'run-1',
                RunName: 'A run',
                RunCreatedAt: '2026-01-01T00:00:00.000Z',
                InputFileCount: 1,
                InputFileKeys: [key],
              },
            },
          }),
        };
      }
      return {};
    });

    await svc.applyTagsToFiles(lab, 'user-1', bucket, [key], [], [tagId]);

    expect(
      mockDeleteItem.mock.calls.some((c) => {
        const sk = (unmarshall(c[0].Key) as { Sk?: string }).Sk;
        return sk === `FILE#${ref}`;
      }),
    ).toBe(false);

    const filePuts = mockPutItem.mock.calls
      .map((c) => (c[0]?.Item ? (unmarshall(c[0].Item) as { Sk?: string }) : undefined))
      .filter((row) => row?.Sk === `FILE#${ref}`);
    expect(filePuts).toHaveLength(0);
    const update = mockUpdateItem.mock.calls
      .map((c) => c[0])
      .find((input) => unmarshall(input.Key).Sk === `FILE#${ref}`);
    expect(update?.UpdateExpression).toBe('SET TagIds = :tids, ModifiedAt = :ma, ModifiedBy = :mb');
    expect(unmarshall(update.ExpressionAttributeValues)[':tids']).toEqual([]);
  });
});

describe('LaboratoryDataTaggingService.ensurePermanentTag', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockPutItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockPutItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
  });

  it('returns the existing row when the singleton permanent tag is already provisioned', async () => {
    const lab = labFixture();
    const existingId = svc.getPermanentTagId(lab.LaboratoryId);
    mockGetItem.mockResolvedValueOnce({
      Item: marshall({
        LaboratoryId: lab.LaboratoryId,
        Sk: `TAG#${existingId}`,
        TagId: existingId,
        Name: 'Permanent',
        ColorHex: '#DC2626',
        Kind: 'permanent',
        FileCount: 3,
      }),
    });
    const tag = await svc.ensurePermanentTag(lab, 'user-1');
    expect(tag.Kind).toBe('permanent');
    expect(tag.TagId).toBe(existingId);
    expect(tag.Name).toBe('Permanent');
    expect(mockPutItem).not.toHaveBeenCalled();
  });

  it('lazy-creates the permanent tag with deterministic id when missing', async () => {
    const lab = labFixture();
    const expectedId = svc.getPermanentTagId(lab.LaboratoryId);
    mockGetItem.mockResolvedValueOnce({});

    const tag = await svc.ensurePermanentTag(lab, 'user-1');
    expect(tag.TagId).toBe(expectedId);
    expect(tag.Kind).toBe('permanent');
    expect(tag.ColorHex).toBe('#DC2626');
    expect(mockPutItem).toHaveBeenCalledTimes(1);
    const item = unmarshall(mockPutItem.mock.calls[0][0].Item) as { Kind: string; Sk: string; Name: string };
    expect(item.Kind).toBe('permanent');
    expect(item.Sk).toBe(`TAG#${expectedId}`);
    expect(item.Name).toBe('Permanent');
  });

  it('returns the winning row when a concurrent creator wins the ConditionalCheckFailed race', async () => {
    const lab = labFixture();
    const expectedId = svc.getPermanentTagId(lab.LaboratoryId);
    mockGetItem
      .mockResolvedValueOnce({}) // initial getTagRow: not found
      .mockResolvedValueOnce({
        // post-conflict re-read: returns the winning row
        Item: marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${expectedId}`,
          TagId: expectedId,
          Name: 'Permanent',
          ColorHex: '#DC2626',
          Kind: 'permanent',
          FileCount: 0,
        }),
      });
    mockPutItem.mockImplementationOnce(async () => {
      throw Object.assign(new Error('Conditional check failed'), {
        name: 'ConditionalCheckFailedException',
      });
    });

    const tag = await svc.ensurePermanentTag(lab, 'user-1');
    expect(tag.TagId).toBe(expectedId);
    expect(tag.Kind).toBe('permanent');
  });
});

describe('LaboratoryDataTaggingService.createTag / deleteTag reject permanent kind', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockQueryItems: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { putItem: jest.Mock }).putItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { deleteItem: jest.Mock }).deleteItem = jest.fn().mockResolvedValue({});
  });

  it('createTag rejects kind="permanent"', async () => {
    const lab = labFixture();
    await expect(svc.createTag(lab, 'user-1', 'Whatever', '#DC2626', 'permanent')).rejects.toThrow(
      /Permanent tags cannot be created directly/,
    );
  });

  it('deleteTag rejects an existing permanent tag', async () => {
    const lab = labFixture();
    const pid = svc.getPermanentTagId(lab.LaboratoryId);
    mockGetItem.mockResolvedValueOnce({
      Item: marshall({
        LaboratoryId: lab.LaboratoryId,
        Sk: `TAG#${pid}`,
        TagId: pid,
        Name: 'Permanent',
        ColorHex: '#DC2626',
        Kind: 'permanent',
        FileCount: 0,
      }),
    });
    await expect(svc.deleteTag(lab.LaboratoryId, pid)).rejects.toThrow(/Permanent tags are system-managed/);
  });
});

describe('LaboratoryDataTaggingService.updateRunUsageExpiresAt', () => {
  let svc: LaboratoryDataTaggingService;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  it('SETs ExpiresAt onto each input file row when a value is supplied', async () => {
    const lab = labFixture();
    const bucket = lab.S3Bucket!;
    await svc.updateRunUsageExpiresAt(
      lab,
      bucket,
      'run-7',
      ['org-1/lab-1/a.fq.gz', 'org-1/lab-1/b.fq.gz'],
      1_900_000_000,
    );
    expect(mockUpdateItem).toHaveBeenCalledTimes(2);
    const update = mockUpdateItem.mock.calls[0][0];
    expect(update.UpdateExpression).toMatch(/SET #lru.#rid.#exp = :exp/);
    const values = unmarshall(update.ExpressionAttributeValues) as { ':exp': number };
    expect(values[':exp']).toBe(1_900_000_000);
  });

  it('REMOVEs the ExpiresAt sub-attribute when value is undefined', async () => {
    const lab = labFixture();
    await svc.updateRunUsageExpiresAt(lab, lab.S3Bucket!, 'run-7', ['org-1/lab-1/a.fq.gz'], undefined);
    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
    expect(mockUpdateItem.mock.calls[0][0].UpdateExpression).toMatch(/REMOVE #lru.#rid.#exp/);
  });

  it('skips keys that fall outside the laboratory prefix', async () => {
    const lab = labFixture();
    await svc.updateRunUsageExpiresAt(lab, lab.S3Bucket!, 'run-7', ['other-org/lab-1/x.fq.gz'], 1_900_000_000);
    expect(mockUpdateItem).not.toHaveBeenCalled();
  });

  it('no-ops when the FILE row has no LaboratoryRunUsages entry for the RunId (conditional failure)', async () => {
    const lab = labFixture();
    mockUpdateItem.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'c', $metadata: {} }));
    await expect(
      svc.updateRunUsageExpiresAt(lab, lab.S3Bucket!, 'run-7', ['org-1/lab-1/a.fq.gz'], 1_900_000_000),
    ).resolves.toBeUndefined();
    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
  });
});

describe('LaboratoryDataTaggingService.setBatchForSamples', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockUpdateItem: jest.Mock;
  let mockPutItem: jest.Mock;
  let mockDeleteItem: jest.Mock;
  let mockQueryItems: jest.Mock;

  const sampleId = 'sample-uuid-1';
  const batchTagId = 'batch-uuid-1';

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    mockPutItem = jest.fn().mockResolvedValue({});
    mockDeleteItem = jest.fn().mockResolvedValue({});
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
  });

  it('creates a new batch tag and assigns it to samples', async () => {
    const lab = labFixture();
    let createdBatchTagId = '';

    mockPutItem.mockImplementation(async (input: { Item?: Record<string, AttributeValue> }) => {
      if (input.Item) {
        const row = unmarshall(input.Item) as { Sk?: string; TagId?: string };
        if (row.Sk?.startsWith('TAG#')) {
          createdBatchTagId = row.TagId ?? '';
        }
      }
    });

    mockQueryItems.mockResolvedValue({ Items: [] });

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const key = unmarshall(input.Key ?? {}) as { Sk?: string };
      if (key.Sk === `SAMPLE#${sampleId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: `SAMPLE#${sampleId}`,
            SampleId: sampleId,
            TagIds: [],
          }),
        };
      }
      if (createdBatchTagId && key.Sk === `TAG#${createdBatchTagId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: `TAG#${createdBatchTagId}`,
            TagId: createdBatchTagId,
            Name: 'Run 2026-01',
            Kind: 'batch',
            FileCount: 0,
          }),
        };
      }
      return {};
    });

    await svc.setBatchForSamples(lab, 'user-1', [sampleId], { type: 'new', name: 'Run 2026-01' });

    expect(mockPutItem).toHaveBeenCalled();
    expect(mockUpdateItem).toHaveBeenCalled();
    const sampleUpdate = mockUpdateItem.mock.calls.find((call) => unmarshall(call[0].Key).Sk === `SAMPLE#${sampleId}`);
    expect(sampleUpdate).toBeDefined();
    const tagIds = unmarshall(sampleUpdate![0].ExpressionAttributeValues)[':tids'] as string[];
    expect(tagIds).toHaveLength(1);
  });

  it('assigns an existing batch tag without removing standard tags', async () => {
    const lab = labFixture();
    const stdTagId = 'std-tag-1';

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const key = unmarshall(input.Key ?? {}) as { Sk?: string };
      if (key.Sk === `TAG#${batchTagId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: `TAG#${batchTagId}`,
            TagId: batchTagId,
            Name: 'Existing Batch',
            Kind: 'batch',
            FileCount: 0,
          }),
        };
      }
      if (key.Sk === `SAMPLE#${sampleId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: `SAMPLE#${sampleId}`,
            SampleId: sampleId,
            TagIds: [stdTagId],
          }),
        };
      }
      return {};
    });

    mockQueryItems.mockResolvedValueOnce({
      Items: [
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${batchTagId}`,
          TagId: batchTagId,
          Name: 'Existing Batch',
          Kind: 'batch',
          FileCount: 0,
        }),
      ],
    });

    await svc.setBatchForSamples(lab, 'user-1', [sampleId], {
      type: 'existing',
      batchTagId,
    });

    const sampleUpdate = mockUpdateItem.mock.calls.find((call) => unmarshall(call[0].Key).Sk === `SAMPLE#${sampleId}`);
    expect(sampleUpdate).toBeDefined();
    const tagIds = unmarshall(sampleUpdate![0].ExpressionAttributeValues)[':tids'] as string[];
    expect(tagIds).toContain(batchTagId);
    expect(tagIds).toContain(stdTagId);
  });

  it('clears batch assignment from samples', async () => {
    const lab = labFixture();
    const stdTagId = 'std-tag-1';

    mockGetItem.mockImplementation(async (input: { Key?: Record<string, AttributeValue> }) => {
      const key = unmarshall(input.Key ?? {}) as { Sk?: string };
      if (key.Sk === `SAMPLE#${sampleId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: `SAMPLE#${sampleId}`,
            SampleId: sampleId,
            TagIds: [batchTagId, stdTagId],
          }),
        };
      }
      if (key.Sk === `TAG#${batchTagId}`) {
        return {
          Item: marshall({
            LaboratoryId: lab.LaboratoryId,
            Sk: `TAG#${batchTagId}`,
            TagId: batchTagId,
            Name: 'Existing Batch',
            Kind: 'batch',
            FileCount: 1,
          }),
        };
      }
      return {};
    });

    mockQueryItems.mockResolvedValueOnce({
      Items: [
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${batchTagId}`,
          TagId: batchTagId,
          Name: 'Existing Batch',
          Kind: 'batch',
          FileCount: 1,
        }),
      ],
    });

    await svc.setBatchForSamples(lab, 'user-1', [sampleId], { type: 'clear' });

    const sampleUpdate = mockUpdateItem.mock.calls.find((call) => unmarshall(call[0].Key).Sk === `SAMPLE#${sampleId}`);
    expect(sampleUpdate).toBeDefined();
    const tagIds = unmarshall(sampleUpdate![0].ExpressionAttributeValues)[':tids'] as string[];
    expect(tagIds).toEqual([stdTagId]);
  });
});

describe('LaboratoryDataTaggingService.listSampleTagAssignments', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockQueryItems: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
  });

  it('returns BatchTagId separately from standard TagIds', async () => {
    const lab = labFixture();
    const sampleId = 'sample-uuid-1';
    const batchTagId = 'batch-uuid-1';
    const stdTagId = 'std-tag-1';

    mockQueryItems.mockResolvedValueOnce({
      Items: [
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${batchTagId}`,
          TagId: batchTagId,
          Name: 'Batch A',
          Kind: 'batch',
          FileCount: 1,
        }),
        marshall({
          LaboratoryId: lab.LaboratoryId,
          Sk: `TAG#${stdTagId}`,
          TagId: stdTagId,
          Name: 'Standard',
          FileCount: 1,
        }),
      ],
    });

    mockGetItem.mockResolvedValueOnce({
      Item: marshall({
        LaboratoryId: lab.LaboratoryId,
        Sk: `SAMPLE#${sampleId}`,
        SampleId: sampleId,
        TagIds: [batchTagId, stdTagId],
      }),
    });

    const { Samples } = await svc.listSampleTagAssignments(lab.LaboratoryId, [sampleId]);
    expect(Samples).toHaveLength(1);
    expect(Samples[0].BatchTagId).toBe(batchTagId);
    expect(Samples[0].TagIds).toEqual([stdTagId]);
  });
});

describe('LaboratoryDataTaggingService.deleteFileRowAndAssociations', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockDeleteItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn().mockResolvedValue({});
    mockDeleteItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
  });

  it('returns without deleting when the FILE# row is already gone (idempotent)', async () => {
    await svc.deleteFileRowAndAssociations('lab-1', 'ref-1');
    expect(mockGetItem).toHaveBeenCalled();
    expect(mockDeleteItem).not.toHaveBeenCalled();
  });
});

describe('LaboratoryDataTaggingService.applyTagsToSamples', () => {
  let svc: LaboratoryDataTaggingService;
  let mockGetItem: jest.Mock;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockGetItem = jest.fn();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
    (svc as unknown as { getTagRow: jest.Mock }).getTagRow = jest.fn().mockResolvedValue({
      TagId: 'tag-1',
      Kind: 'standard',
      Name: 'Tag 1',
    });
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    (svc as unknown as { adjustTagFileCount: jest.Mock }).adjustTagFileCount = jest.fn().mockResolvedValue(undefined);
    (svc as unknown as { putSequenceSetMapRow: jest.Mock }).putSequenceSetMapRow = jest
      .fn()
      .mockResolvedValue(undefined);
    (svc as unknown as { deleteSequenceSetMapIfExists: jest.Mock }).deleteSequenceSetMapIfExists = jest
      .fn()
      .mockResolvedValue(undefined);
  });

  it('rejects auto-managed workflow tags', async () => {
    (svc as unknown as { getTagRow: jest.Mock }).getTagRow = jest.fn().mockResolvedValue({
      TagId: 'wf-1',
      Kind: 'workflow',
      Name: 'Workflow',
    });
    await expect(svc.applyTagsToSamples(labFixture(), 'user-1', ['set-1'], ['wf-1'], [])).rejects.toThrow(
      'Workflow tags are auto-managed',
    );
  });

  it('stores Permanent on the sample and does not rewrite file rows', async () => {
    const permanentId = svc.getPermanentTagId('lab-1');
    (svc as unknown as { getTagRow: jest.Mock }).getTagRow = jest.fn().mockResolvedValue({
      TagId: permanentId,
      Kind: 'permanent',
      Name: 'Permanent',
    });
    mockGetItem.mockResolvedValue({
      Item: marshall({ LaboratoryId: 'lab-1', Sk: 'SAMPLE#set-1', SampleId: 'set-1', TagIds: [] }),
    });
    const applyFiles = jest.spyOn(svc, 'applyTagsToFiles');

    await svc.applyTagsToSamples(labFixture(), 'user-1', ['set-1'], [permanentId], []);

    expect(applyFiles).not.toHaveBeenCalled();
    expect((svc as unknown as { putSequenceSetMapRow: jest.Mock }).putSequenceSetMapRow).not.toHaveBeenCalled();
    expect((svc as unknown as { adjustTagFileCount: jest.Mock }).adjustTagFileCount).not.toHaveBeenCalled();
    const sampleUpdate = mockUpdateItem.mock.calls
      .map((c) => c[0])
      .find((input) => String(unmarshall(input.Key).Sk) === 'SAMPLE#set-1');
    expect(unmarshall(sampleUpdate.ExpressionAttributeValues)[':tids']).toEqual([permanentId]);
  });

  it('counts a standard tag added alongside Permanent and still skips the permanent tag', async () => {
    const permanentId = svc.getPermanentTagId('lab-1');
    (svc as unknown as { getTagRow: jest.Mock }).getTagRow = jest.fn(async (_labId: string, tagId: string) =>
      tagId === permanentId
        ? { TagId: permanentId, Kind: 'permanent', Name: 'Permanent' }
        : { TagId: tagId, Kind: 'standard', Name: 'Batch note' },
    );
    mockGetItem.mockResolvedValue({
      Item: marshall({ LaboratoryId: 'lab-1', Sk: 'SAMPLE#set-1', SampleId: 'set-1', TagIds: [] }),
    });

    await svc.applyTagsToSamples(labFixture(), 'user-1', ['set-1'], [permanentId, 'tag-1'], []);

    const adjust = (svc as unknown as { adjustTagFileCount: jest.Mock }).adjustTagFileCount;
    const putMap = (svc as unknown as { putSequenceSetMapRow: jest.Mock }).putSequenceSetMapRow;
    expect(adjust).toHaveBeenCalledTimes(1);
    expect(adjust).toHaveBeenCalledWith('lab-1', 'tag-1', 1);
    expect(putMap).toHaveBeenCalledTimes(1);
    expect(putMap).toHaveBeenCalledWith('lab-1', 'tag-1', 'set-1');
  });

  it('removes Permanent from the sample without rewriting file rows', async () => {
    const permanentId = svc.getPermanentTagId('lab-1');
    (svc as unknown as { getTagRow: jest.Mock }).getTagRow = jest.fn().mockResolvedValue({
      TagId: permanentId,
      Kind: 'permanent',
      Name: 'Permanent',
    });
    mockGetItem.mockResolvedValue({
      Item: marshall({
        LaboratoryId: 'lab-1',
        Sk: 'SAMPLE#set-1',
        SampleId: 'set-1',
        TagIds: [permanentId],
      }),
    });
    const applyFiles = jest.spyOn(svc, 'applyTagsToFiles');

    await svc.applyTagsToSamples(labFixture(), 'user-1', ['set-1'], [], [permanentId]);

    expect(applyFiles).not.toHaveBeenCalled();
    expect((svc as unknown as { adjustTagFileCount: jest.Mock }).adjustTagFileCount).not.toHaveBeenCalled();
    expect(
      (svc as unknown as { deleteSequenceSetMapIfExists: jest.Mock }).deleteSequenceSetMapIfExists,
    ).not.toHaveBeenCalled();
    const sampleUpdate = mockUpdateItem.mock.calls
      .map((c) => c[0])
      .find((input) => String(unmarshall(input.Key).Sk) === 'SAMPLE#set-1');
    expect(unmarshall(sampleUpdate.ExpressionAttributeValues)[':tids']).toEqual([]);
  });
});

describe('LaboratoryDataTaggingService.listPermanentSampleIds', () => {
  it('returns only samples whose row carries the permanent tag id', async () => {
    const svc = new LaboratoryDataTaggingService();
    const permanentId = svc.getPermanentTagId('lab-1');
    (svc as unknown as { queryItems: jest.Mock }).queryItems = jest.fn().mockResolvedValue({
      Items: [
        marshall({ Sk: 'SAMPLE#keep', SampleId: 'keep', TagIds: [permanentId] }),
        marshall({ Sk: 'SAMPLE#plain', SampleId: 'plain', TagIds: ['other'] }),
      ],
    });

    const ids = await svc.listPermanentSampleIds('lab-1');

    expect([...ids]).toEqual(['keep']);
  });

  it('follows the page cursor and reads a sample id from the sort key', async () => {
    const svc = new LaboratoryDataTaggingService();
    const permanentId = svc.getPermanentTagId('lab-1');
    const queryItems = jest
      .fn()
      .mockResolvedValueOnce({
        Items: [marshall({ Sk: 'SAMPLE#keep', SampleId: 'keep', TagIds: [permanentId] })],
        LastEvaluatedKey: { LaboratoryId: { S: 'lab-1' }, Sk: { S: 'SAMPLE#keep' } },
      })
      .mockResolvedValueOnce({
        Items: [marshall({ Sk: 'SAMPLE#from-sk', TagIds: [permanentId] })],
      });
    (svc as unknown as { queryItems: jest.Mock }).queryItems = queryItems;

    const ids = await svc.listPermanentSampleIds('lab-1');

    expect([...ids].sort()).toEqual(['from-sk', 'keep']);
    expect(queryItems.mock.calls[1][0].ExclusiveStartKey).toEqual({
      LaboratoryId: { S: 'lab-1' },
      Sk: { S: 'SAMPLE#keep' },
    });
  });
});

describe('LaboratoryDataTaggingService.listAllFileRowsForLab', () => {
  it('returns SampleIds and leaves the field undefined when the row has none', async () => {
    const svc = new LaboratoryDataTaggingService();
    (svc as unknown as { queryItems: jest.Mock }).queryItems = jest.fn().mockResolvedValue({
      Items: [
        marshall({
          Sk: 'FILE#ref-linked',
          S3Bucket: 'my-bucket',
          ObjectKey: 'org-1/lab-1/linked.fq.gz',
          TagIds: [],
          SampleIds: ['sample-1'],
        }),
        marshall({
          Sk: 'FILE#ref-plain',
          S3Bucket: 'my-bucket',
          ObjectKey: 'org-1/lab-1/plain.fq.gz',
          TagIds: [],
        }),
      ],
    });

    const rows = await svc.listAllFileRowsForLab('lab-1');

    expect(rows.find((row) => row.Ref === 'ref-linked')?.SampleIds).toEqual(['sample-1']);
    expect(rows.find((row) => row.Ref === 'ref-plain')?.SampleIds).toBeUndefined();
  });
});

describe('LaboratoryDataTaggingService.deleteTag and setBatchForFiles keep sample links', () => {
  const lab = labFixture();
  const bucket = lab.S3Bucket!;
  const key = 'org-1/lab-1/linked.fq.gz';
  const ref = encodeS3ObjectRef(bucket, key);

  it('deleteTag updates TagIds in place and keeps a file that is still linked to a sample', async () => {
    const svc = new LaboratoryDataTaggingService();
    const updateItem = jest.fn().mockResolvedValue({});
    const deleteItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { getTagRow: jest.Mock }).getTagRow = jest
      .fn()
      .mockResolvedValue({ TagId: 'tag-1', Kind: 'standard', Name: 'Alpha' });
    (svc as unknown as { queryItems: jest.Mock }).queryItems = jest.fn().mockResolvedValue({
      Items: [marshall({ Sk: `MAP#tag-1#${ref}`, Gsi1Sk: ref })],
    });
    (svc as unknown as { deleteItem: jest.Mock }).deleteItem = deleteItem;
    (svc as unknown as { updateItem: jest.Mock }).updateItem = updateItem;
    (svc as unknown as { getFileRow: jest.Mock }).getFileRow = jest.fn().mockResolvedValue({
      TagIds: ['tag-1'],
      S3Bucket: bucket,
      ObjectKey: key,
      SampleIds: ['sample-1'],
    });

    await svc.deleteTag(lab.LaboratoryId, 'tag-1');

    expect(updateItem).toHaveBeenCalledTimes(1);
    expect(updateItem.mock.calls[0][0].UpdateExpression).toBe('SET TagIds = :tids, ModifiedAt = :ma');
    expect(unmarshall(updateItem.mock.calls[0][0].ExpressionAttributeValues)[':tids']).toEqual([]);
    expect(deleteItem.mock.calls.map((call) => String(unmarshall(call[0].Key).Sk))).not.toContain(`FILE#${ref}`);
  });

  it('setBatchForFiles updates TagIds in place and keeps a file that is still linked to a sample', async () => {
    const svc = new LaboratoryDataTaggingService();
    const updateItem = jest.fn().mockResolvedValue({});
    const deleteItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { assertLaboratoryHasS3BucketAccess: jest.Mock }).assertLaboratoryHasS3BucketAccess = jest
      .fn()
      .mockResolvedValue([]);
    (svc as unknown as { assertKeyUnderLabPrefix: jest.Mock }).assertKeyUnderLabPrefix = jest.fn();
    (svc as unknown as { getBatchTagIdSet: jest.Mock }).getBatchTagIdSet = jest
      .fn()
      .mockResolvedValue(new Set(['batch-1']));
    (svc as unknown as { deleteMapIfExists: jest.Mock }).deleteMapIfExists = jest.fn().mockResolvedValue(undefined);
    (svc as unknown as { adjustTagFileCount: jest.Mock }).adjustTagFileCount = jest.fn().mockResolvedValue(undefined);
    (svc as unknown as { getFileRow: jest.Mock }).getFileRow = jest.fn().mockResolvedValue({
      TagIds: ['batch-1'],
      S3Bucket: bucket,
      ObjectKey: key,
      SampleIds: ['sample-1'],
    });
    (svc as unknown as { updateItem: jest.Mock }).updateItem = updateItem;
    (svc as unknown as { deleteItem: jest.Mock }).deleteItem = deleteItem;

    await svc.setBatchForFiles(lab, 'user-1', bucket, [key], { type: 'clear' });

    expect(deleteItem).not.toHaveBeenCalled();
    expect(updateItem).toHaveBeenCalledTimes(1);
    expect(unmarshall(updateItem.mock.calls[0][0].ExpressionAttributeValues)[':tids']).toEqual([]);
  });
});

describe('LaboratoryDataTaggingService.listSamplesByTag', () => {
  let svc: LaboratoryDataTaggingService;
  let mockQueryItems: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockQueryItems = jest.fn().mockResolvedValue({
      Items: [marshall({ SampleId: 'set-1', Gsi1Pk: 'lab-1#TAG#tag-1', Gsi1Sk: 'SAMPLE#set-1' })],
      LastEvaluatedKey: { LaboratoryId: { S: 'lab-1' } },
    });
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
  });

  it('returns a cursor when more pages are available', async () => {
    const res = await svc.listSamplesByTag('lab-1', 'tag-1', 1);
    expect(res.SampleIds).toEqual(['set-1']);
    expect(res.NextCursor).toBeDefined();
  });
});

describe('LaboratoryDataTaggingService.recordLaboratoryRunUsageForSamples', () => {
  let svc: LaboratoryDataTaggingService;
  let mockUpdateItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  it('initializes LaboratoryRunUsages before writing nested run usage', async () => {
    const summary = {
      RunId: 'run-1',
      RunName: 'Run 1',
      RunCreatedAt: '2026-01-01T00:00:00.000Z',
      InputFileCount: 1,
      InputFileKeys: ['org-1/lab-1/a.fq.gz'],
    };

    await svc.recordLaboratoryRunUsageForSamples(labFixture(), 'user-1', ['set-1'], summary);

    expect(mockUpdateItem).toHaveBeenCalledTimes(2);
    expect(mockUpdateItem.mock.calls[0][0].UpdateExpression).toContain('if_not_exists(#lru, :emptyMap)');
    expect(mockUpdateItem.mock.calls[1][0].UpdateExpression).toContain('LaboratoryRunUsages.#runId');
  });

  it('skips missing sample rows without swallowing unexpected errors', async () => {
    mockUpdateItem.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'c', $metadata: {} }));
    await expect(
      svc.recordLaboratoryRunUsageForSamples(labFixture(), 'user-1', ['missing-set'], {
        RunId: 'run-1',
        RunName: 'Run 1',
        RunCreatedAt: '2026-01-01T00:00:00.000Z',
        InputFileCount: 1,
        InputFileKeys: ['org-1/lab-1/a.fq.gz'],
      }),
    ).resolves.toBeUndefined();
    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
  });
});

describe('LaboratoryDataTaggingService expired run output markers', () => {
  let svc: LaboratoryDataTaggingService;
  let mockPutItem: jest.Mock;
  let mockQueryItems: jest.Mock;
  let mockUpdateItem: jest.Mock;

  const tableName = `${process.env.NAME_PREFIX}-laboratory-data-tagging-table`;
  const runId = '11111111-2222-4333-8444-555555555555';

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockPutItem = jest.fn().mockResolvedValue({});
    mockQueryItems = jest.fn().mockResolvedValue({ Items: [] });
    mockUpdateItem = jest.fn().mockResolvedValue({});
    (svc as unknown as { putItem: typeof mockPutItem }).putItem = mockPutItem;
    (svc as unknown as { queryItems: typeof mockQueryItems }).queryItems = mockQueryItems;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
  });

  describe('recordExpiredRunOutput', () => {
    it('writes a RUNOUTPUT# row keyed by laboratory and run', async () => {
      await svc.recordExpiredRunOutput('lab-1', {
        RunId: runId,
        S3Bucket: 'my-bucket',
        OutputPrefix: `org-1/lab-1/aws-healthomics/${runId}/results/`,
        SampleSheetKeys: [`org-1/lab-1/aws-healthomics/${runId}/samplesheet.csv`],
        RecordedAt: '2026-01-01T00:00:00.000Z',
      });

      expect(mockPutItem).toHaveBeenCalledTimes(1);
      const input = mockPutItem.mock.calls[0][0];
      expect(input.TableName).toBe(tableName);
      expect(unmarshall(input.Item)).toEqual({
        LaboratoryId: 'lab-1',
        Sk: `RUNOUTPUT#${runId}`,
        RunId: runId,
        S3Bucket: 'my-bucket',
        OutputPrefix: `org-1/lab-1/aws-healthomics/${runId}/results/`,
        SampleSheetKeys: [`org-1/lab-1/aws-healthomics/${runId}/samplesheet.csv`],
        RecordedAt: '2026-01-01T00:00:00.000Z',
      });
    });

    it('omits absent optional locations rather than writing nulls', async () => {
      await svc.recordExpiredRunOutput('lab-1', {
        RunId: runId,
        S3Bucket: 'my-bucket',
        OutputPrefix: undefined,
        SampleSheetKeys: undefined,
        RecordedAt: '2026-01-01T00:00:00.000Z',
      });

      const stored = unmarshall(mockPutItem.mock.calls[0][0].Item);
      expect(stored).not.toHaveProperty('OutputPrefix');
      expect(stored).not.toHaveProperty('SampleSheetKeys');
    });
  });

  describe('listExpiredRunOutputsForLab', () => {
    it('queries the lab partition for the RUNOUTPUT# prefix only', async () => {
      await svc.listExpiredRunOutputsForLab('lab-1');

      const input = mockQueryItems.mock.calls[0][0];
      expect(input.TableName).toBe(tableName);
      expect(input.KeyConditionExpression).toBe('#pk = :pk AND begins_with(#sk, :prefix)');
      expect(input.ExpressionAttributeValues).toEqual({
        ':pk': { S: 'lab-1' },
        ':prefix': { S: 'RUNOUTPUT#' },
      });
    });

    it('follows LastEvaluatedKey so a second page is not silently dropped', async () => {
      // A dropped page means those expired outputs are never deleted and never re-discovered,
      // because reconciliation skips folders that already have a marker row.
      mockQueryItems
        .mockResolvedValueOnce({
          Items: [marshall({ RunId: 'run-a', S3Bucket: 'my-bucket', RecordedAt: '2026-01-01T00:00:00.000Z' })],
          LastEvaluatedKey: { LaboratoryId: { S: 'lab-1' }, Sk: { S: 'RUNOUTPUT#run-a' } },
        })
        .mockResolvedValueOnce({
          Items: [marshall({ RunId: 'run-b', S3Bucket: 'my-bucket', RecordedAt: '2026-01-02T00:00:00.000Z' })],
        });

      const rows = await svc.listExpiredRunOutputsForLab('lab-1');

      expect(mockQueryItems).toHaveBeenCalledTimes(2);
      expect(mockQueryItems.mock.calls[1][0].ExclusiveStartKey).toEqual({
        LaboratoryId: { S: 'lab-1' },
        Sk: { S: 'RUNOUTPUT#run-a' },
      });
      expect(rows.map((r) => r.RunId)).toEqual(['run-a', 'run-b']);
    });

    it('drops rows missing the fields the sweep needs to act safely', async () => {
      mockQueryItems.mockResolvedValueOnce({
        Items: [
          marshall({ S3Bucket: 'my-bucket', RecordedAt: '' }),
          marshall({ RunId: 'run-b', RecordedAt: '' }),
          marshall({ RunId: 'run-c', S3Bucket: 'my-bucket', RecordedAt: '2026-01-01T00:00:00.000Z' }),
        ],
      });

      const rows = await svc.listExpiredRunOutputsForLab('lab-1');

      expect(rows.map((r) => r.RunId)).toEqual(['run-c']);
    });

    it('ignores malformed optional fields instead of passing them to the deleter', async () => {
      mockQueryItems.mockResolvedValueOnce({
        Items: [
          marshall({
            RunId: 'run-a',
            S3Bucket: 'my-bucket',
            OutputPrefix: 42,
            SampleSheetKeys: ['good.csv', '', 7],
            RecordedAt: 99,
            CompletedAt: false,
          }),
        ],
      });

      const rows = await svc.listExpiredRunOutputsForLab('lab-1');

      expect(rows[0]).toEqual({
        RunId: 'run-a',
        S3Bucket: 'my-bucket',
        OutputPrefix: undefined,
        SampleSheetKeys: ['good.csv'],
        UntaggedInputKeys: undefined,
        RunFolderPrefix: undefined,
        RecordedAt: '',
        CompletedAt: undefined,
        FolderCleanedAt: undefined,
      });
    });
  });

  describe('markExpiredRunOutputCompleted', () => {
    it('stamps CompletedAt with an update rather than deleting the row', async () => {
      // The row is the reconciliation pass's memory of folders it has handled; deleting it would
      // make the bucket walk re-list every historical run folder every night.
      await svc.markExpiredRunOutputCompleted('lab-1', runId);

      expect(mockUpdateItem).toHaveBeenCalledTimes(1);
      const input = mockUpdateItem.mock.calls[0][0];
      expect(input.UpdateExpression).toBe('SET #completedAt = :completedAt');
      expect(unmarshall(input.Key)).toEqual({ LaboratoryId: 'lab-1', Sk: `RUNOUTPUT#${runId}` });
      expect(unmarshall(input.ExpressionAttributeValues)[':completedAt']).toEqual(expect.any(String));
    });
  });

  describe('markRunFolderCleaned', () => {
    it('stamps FolderCleanedAt without clearing CompletedAt', async () => {
      await svc.markRunFolderCleaned('lab-1', runId);

      expect(mockUpdateItem).toHaveBeenCalledTimes(1);
      const input = mockUpdateItem.mock.calls[0][0];
      expect(input.UpdateExpression).toBe('SET #folderCleanedAt = :folderCleanedAt');
      expect(unmarshall(input.Key)).toEqual({ LaboratoryId: 'lab-1', Sk: `RUNOUTPUT#${runId}` });
      expect(unmarshall(input.ExpressionAttributeValues)[':folderCleanedAt']).toEqual(expect.any(String));
    });
  });
});

describe('LaboratoryDataTaggingService.clearMapsForDeletedSample', () => {
  let svc: LaboratoryDataTaggingService;
  let mockDeleteItem: jest.Mock;
  let mockUpdateItem: jest.Mock;
  let mockGetItem: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    svc = new LaboratoryDataTaggingService();
    mockDeleteItem = jest.fn().mockResolvedValue({});
    mockUpdateItem = jest.fn().mockResolvedValue({});
    mockGetItem = jest.fn().mockResolvedValue({
      Item: marshall({ LaboratoryId: 'lab-1', Sk: 'TAG#tag-1', TagId: 'tag-1', Kind: 'standard', FileCount: 2 }),
    });
    (svc as unknown as { deleteItem: typeof mockDeleteItem }).deleteItem = mockDeleteItem;
    (svc as unknown as { updateItem: typeof mockUpdateItem }).updateItem = mockUpdateItem;
    (svc as unknown as { getItem: typeof mockGetItem }).getItem = mockGetItem;
  });

  it('skips the permanent tag and does not decrement a map row that is already gone', async () => {
    const permanentId = permanentTagIdForLaboratory('lab-1');
    mockDeleteItem.mockImplementation(async (input: { ConditionExpression?: string }) => {
      if (input.ConditionExpression) {
        throw new ConditionalCheckFailedException({ message: 'missing', $metadata: {} });
      }
    });

    await svc.clearMapsForDeletedSample('lab-1', 'sample-1', [permanentId, 'tag-1']);

    expect(mockDeleteItem).toHaveBeenCalledTimes(1);
    expect(mockUpdateItem).not.toHaveBeenCalled();
  });

  it('decrements the tag count only when the map row is deleted', async () => {
    await svc.clearMapsForDeletedSample('lab-1', 'sample-1', ['tag-1']);
    expect(mockUpdateItem).toHaveBeenCalledTimes(1);

    mockDeleteItem.mockRejectedValueOnce(new ConditionalCheckFailedException({ message: 'missing', $metadata: {} }));
    await svc.clearMapsForDeletedSample('lab-1', 'sample-1', ['tag-1']);
    expect(mockUpdateItem).toHaveBeenCalledTimes(1);
  });
});
