import { marshall } from '@aws-sdk/util-dynamodb';
import { LaboratoryRunNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { Context, SQSEvent } from 'aws-lambda';
import { handler } from '../../../../../src/app/controllers/easy-genomics/workflow-key-outputs/process-deliver-workflow-key-outputs.lambda';

jest.mock('../../../../../src/app/services/easy-genomics/laboratory-run-service');
jest.mock('../../../../../src/app/services/easy-genomics/workflow-key-outputs-service');
jest.mock('../../../../../src/app/services/s3-service');
jest.mock('../../../../../src/app/services/sqs-service');
jest.mock('../../../../../src/app/services/easy-genomics/microreact-export-service');

import { LaboratoryRunService } from '../../../../../src/app/services/easy-genomics/laboratory-run-service';
import { MicroreactExportService } from '../../../../../src/app/services/easy-genomics/microreact-export-service';
import { WorkflowKeyOutputsService } from '../../../../../src/app/services/easy-genomics/workflow-key-outputs-service';
import { S3Service } from '../../../../../src/app/services/s3-service';

const LAB_ID = 'b1e0f6a4-1f2b-4a6d-9f1c-1a2b3c4d5e6f';
const RUN_PREFIX = `org-1/${LAB_ID}/results/1234567/`;
const SUMMARY_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LINEAGE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

function completedRun(overrides?: Record<string, unknown>) {
  return {
    LaboratoryId: LAB_ID,
    OrganizationId: 'org-1',
    RunId: 'run-1',
    RunName: 'batch-1',
    Platform: 'AWS HealthOmics',
    Status: 'COMPLETED',
    WorkflowExternalId: 'wf-1',
    ExternalRunId: '1234567',
    OutputS3Url: `s3://lab-bucket/org-1/${LAB_ID}/results`,
    ...overrides,
  };
}

function definition(overrides?: Record<string, unknown>) {
  return {
    LaboratoryId: LAB_ID,
    WorkflowId: 'wf-1',
    KeyOutputs: [
      { KeyOutputId: SUMMARY_ID, Label: 'Summary', Pattern: 'reports/summary.html' },
      { KeyOutputId: LINEAGE_ID, Label: 'Lineage', Pattern: 'pangolin/lineage.csv' },
    ],
    ...overrides,
  };
}

const automaticCopy = {
  Target: 'S3',
  Automatic: true,
  DeliveryId: 'auto-run-1',
  DestinationUri: 's3://results-bucket/incoming',
  RequestedAt: '2026-11-25T11:54:00.000Z',
};

describe('process-deliver-workflow-key-outputs Lambda', () => {
  let mockGetRun: jest.Mock;
  let mockUpdateRun: jest.Mock;
  let mockGetDefinition: jest.Mock;
  let mockList: jest.Mock;
  let mockCopy: jest.Mock;
  let mockExportRun: jest.Mock;

  const event = (body: Record<string, unknown> = automaticCopy): SQSEvent =>
    ({
      Records: [
        {
          body: JSON.stringify({ LaboratoryId: LAB_ID, RunId: 'run-1', ...body }),
          messageId: '1',
          receiptHandle: 'handle',
          attributes: {},
          messageAttributes: {},
          md5OfBody: '',
          eventSource: 'aws:sqs',
          eventSourceARN: 'arn:aws:sqs:us-east-1:123:deliver.fifo',
          awsRegion: 'us-east-1',
        },
      ],
    }) as SQSEvent;

  const context = {
    getRemainingTimeInMillis: () => 30000,
    done: jest.fn(),
    fail: jest.fn(),
    succeed: jest.fn(),
  } as unknown as Context;

  const recordedDelivery = () => mockUpdateRun.mock.calls.at(-1)?.[0].Deliveries[0];

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetRun = jest.fn().mockResolvedValue(completedRun());
    mockUpdateRun = jest.fn().mockResolvedValue(undefined);
    mockGetDefinition = jest.fn().mockResolvedValue(definition());
    mockList = jest.fn().mockResolvedValue([
      { Key: `${RUN_PREFIX}reports/summary.html`, Size: 12 },
      { Key: `${RUN_PREFIX}pangolin/lineage.csv`, Size: 8 },
      { Key: `${RUN_PREFIX}work/tmp.txt`, Size: 4 },
    ]);
    mockCopy = jest.fn().mockResolvedValue(undefined);

    (LaboratoryRunService as jest.MockedClass<typeof LaboratoryRunService>).prototype.get = mockGetRun;
    (LaboratoryRunService as jest.MockedClass<typeof LaboratoryRunService>).prototype.updateWithAttributeRemoval =
      mockUpdateRun;
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = mockGetDefinition;
    (S3Service as jest.MockedClass<typeof S3Service>).prototype.listAllObjectsUnderPrefix = mockList;
    (S3Service as jest.MockedClass<typeof S3Service>).prototype.copyObjectBySize = mockCopy;
    mockExportRun = jest.fn().mockResolvedValue('Succeeded');
    (MicroreactExportService as jest.MockedClass<typeof MicroreactExportService>).prototype.exportRun = mockExportRun;
  });

  it('never sends to Microreact or copies for a message without a target', async () => {
    await handler(event({}), context, () => {});

    expect(mockExportRun).not.toHaveBeenCalled();
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('skips a legacy Microreact message that has no roles', async () => {
    await handler(event({ Target: 'Microreact' }), context, () => {});

    expect(mockExportRun).not.toHaveBeenCalled();
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('sends to Microreact with the roles picked for the send', async () => {
    const roles = { MetadataKeyOutputId: LINEAGE_ID, TreeKeyOutputIds: [] };

    await handler(event({ Target: 'Microreact', Microreact: roles }), context, () => {});

    expect(mockExportRun).toHaveBeenCalledWith(completedRun(), definition(), roles);
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('copies every declared result into the run folder and records the copy', async () => {
    const result = await handler(event(), context, () => {});

    expect(result.statusCode).toEqual(200);
    expect(mockCopy).toHaveBeenCalledTimes(2);
    expect(mockCopy).toHaveBeenCalledWith({
      sourceBucket: 'lab-bucket',
      sourceKey: `${RUN_PREFIX}reports/summary.html`,
      destBucket: 'results-bucket',
      destKey: 'incoming/batch-1-run-1/reports/summary.html',
      sizeBytes: 12,
    });
    const delivery = recordedDelivery();
    expect(delivery).toEqual(
      expect.objectContaining({
        DeliveryId: 'auto-run-1',
        Automatic: true,
        DestinationUri: 's3://results-bucket/incoming/batch-1-run-1/',
        Status: 'Succeeded',
        FileCount: 2,
      }),
    );
    expect(delivery).not.toHaveProperty('DestinationName');
    expect(delivery).not.toHaveProperty('RequestedBy');
    // Same marshall path DynamoDBService uses for update ExpressionAttributeValues.
    expect(() => marshall({ ':deliveries': [delivery] })).not.toThrow();
  });

  it('copies only the selected results of a manual send and replaces its queued entry', async () => {
    mockGetRun.mockResolvedValue(
      completedRun({
        Deliveries: [
          {
            DeliveryId: 'send-1',
            DestinationUri: 's3://results-bucket/incoming/batch-1-run-1/',
            Status: 'Queued',
            RequestedAt: '2026-11-25T12:00:00.000Z',
          },
        ],
      }),
    );

    await handler(
      event({
        Target: 'S3',
        DeliveryId: 'send-1',
        DestinationName: 'LIMS dropbox',
        DestinationUri: 's3://results-bucket/incoming',
        KeyOutputIds: [LINEAGE_ID],
      }),
      context,
      () => {},
    );

    expect(mockCopy).toHaveBeenCalledTimes(1);
    expect(mockCopy).toHaveBeenCalledWith(
      expect.objectContaining({ destKey: 'incoming/batch-1-run-1/pangolin/lineage.csv' }),
    );
    const deliveries = mockUpdateRun.mock.calls.at(-1)?.[0].Deliveries;
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toEqual(
      expect.objectContaining({ DeliveryId: 'send-1', DestinationName: 'LIMS dropbox', Status: 'Succeeded' }),
    );
    expect(deliveries[0]).not.toHaveProperty('Automatic');
    expect(deliveries[0]).not.toHaveProperty('RequestedBy');
    expect(() => marshall({ ':deliveries': deliveries })).not.toThrow();
  });

  it('records a failure without retrying when nothing is declared', async () => {
    mockGetDefinition.mockResolvedValue(definition({ KeyOutputs: [] }));

    const result = await handler(event(), context, () => {});

    expect(result.statusCode).toEqual(200);
    expect(mockList).not.toHaveBeenCalled();
    expect(recordedDelivery()).toEqual(expect.objectContaining({ Status: 'Failed' }));
  });

  it('does not copy a failed run', async () => {
    mockGetRun.mockResolvedValue(completedRun({ Status: 'FAILED' }));

    await handler(event(), context, () => {});

    expect(mockGetDefinition).not.toHaveBeenCalled();
    expect(mockList).not.toHaveBeenCalled();
  });

  it.each([
    ['an Easy Genomics platform bucket', 's3://eg-test-org-email-assets-bucket/inbox'],
    ['the account-scoped org-email-assets bucket', 's3://123456789012-eg-test-org-email-assets-bucket/inbox'],
    ['the run output', `s3://lab-bucket/org-1/${LAB_ID}/results/1234567/out`],
    [
      'an Easy Genomics laboratory data prefix',
      's3://lab-bucket/b1e0f6a4-1f2b-4a6d-9f1c-1a2b3c4d5e6f/c2f1e7b5-2e3c-5b7e-0a2d-2b3c4d5e6f70/out',
    ],
  ])('does not copy into %s', async (_name, destinationUri) => {
    process.env.NAME_PREFIX = 'eg-test';
    process.env.ACCOUNT_ID = '123456789012';

    const result = await handler(event({ ...automaticCopy, DestinationUri: destinationUri }), context, () => {});

    expect(result.statusCode).toEqual(200);
    expect(mockList).not.toHaveBeenCalled();
    expect(mockCopy).not.toHaveBeenCalled();
    expect(recordedDelivery()).toEqual(expect.objectContaining({ Status: 'Failed' }));
  });

  it('skips a missing run without retrying', async () => {
    mockGetRun.mockRejectedValue(new LaboratoryRunNotFoundError('run-1', LAB_ID));

    const result = await handler(event(), context, () => {});

    expect(result.statusCode).toEqual(200);
    expect(mockCopy).not.toHaveBeenCalled();
  });

  it('records the failure and throws when a copy fails so the queue retries', async () => {
    mockCopy.mockRejectedValue(new Error('copy failed'));

    await expect(handler(event(), context, () => {})).rejects.toThrow('copy failed');
    expect(recordedDelivery()).toEqual(expect.objectContaining({ Status: 'Failed', ErrorMessage: 'The copy failed' }));
  });

  it('does not list a run whose output prefix is outside this laboratory folder', async () => {
    mockGetRun.mockResolvedValue(completedRun({ OutputS3Url: 's3://lab-bucket/other-org/other-lab/results' }));

    await handler(event(), context, () => {});

    expect(mockList).not.toHaveBeenCalled();
    expect(mockCopy).not.toHaveBeenCalled();
  });
});
