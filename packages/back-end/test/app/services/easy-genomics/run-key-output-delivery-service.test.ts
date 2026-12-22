jest.mock('../../../../src/app/services/easy-genomics/laboratory-run-service');
jest.mock('../../../../src/app/services/easy-genomics/workflow-key-outputs-service');
jest.mock('../../../../src/app/services/easy-genomics/microreact-export-service');
jest.mock('../../../../src/app/services/s3-service');
jest.mock('../../../../src/app/services/sqs-service');

import { LaboratoryRunService } from '../../../../src/app/services/easy-genomics/laboratory-run-service';
import { MicroreactExportService } from '../../../../src/app/services/easy-genomics/microreact-export-service';
import { RunKeyOutputDeliveryService } from '../../../../src/app/services/easy-genomics/run-key-output-delivery-service';
import { WorkflowKeyOutputsService } from '../../../../src/app/services/easy-genomics/workflow-key-outputs-service';
import { SqsService } from '../../../../src/app/services/sqs-service';

const LAB_ID = 'b1e0f6a4-1f2b-4a6d-9f1c-1a2b3c4d5e6f';
const LINEAGE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const TREE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VARIANTS_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const run = {
  LaboratoryId: LAB_ID,
  OrganizationId: 'org-1',
  RunId: 'run-1',
  RunName: 'batch-1',
  Platform: 'AWS HealthOmics',
  Status: 'COMPLETED',
  WorkflowExternalId: 'wf-1',
};

const laboratory = {
  OrganizationId: 'org-1',
  LaboratoryId: LAB_ID,
  Name: 'Lab',
  Status: 'Active',
  S3DeliveryEnabled: true,
  MicroreactEnabled: true,
  ResultsDestinations: [{ Name: 'LIMS dropbox', Uri: 's3://lims-dropbox/eg/' }],
} as any;

describe('RunKeyOutputDeliveryService.requestDelivery', () => {
  let service: RunKeyOutputDeliveryService;
  let mockUpdateRun: jest.Mock;
  let mockSendMessage: jest.Mock;
  let mockRequestExport: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.SQS_KEY_OUTPUT_DELIVERY_QUEUE_URL = 'https://sqs/deliver';
    (LaboratoryRunService as jest.MockedClass<typeof LaboratoryRunService>).prototype.get = jest
      .fn()
      .mockResolvedValue(run);
    mockUpdateRun = jest.fn().mockResolvedValue(undefined);
    (LaboratoryRunService as jest.MockedClass<typeof LaboratoryRunService>).prototype.updateWithAttributeRemoval =
      mockUpdateRun;
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        KeyOutputs: [
          { KeyOutputId: LINEAGE_ID, Label: 'Lineage', Pattern: 'pangolin/{sample}.pangolin.csv' },
          { KeyOutputId: TREE_ID, Label: 'Tree', Pattern: 'tree/tree.nwk' },
          { KeyOutputId: VARIANTS_ID, Label: 'Variants', Pattern: 'variants/long_table.csv' },
        ],
      });
    mockSendMessage = jest.fn().mockResolvedValue({});
    (SqsService as jest.MockedClass<typeof SqsService>).prototype.sendMessage = mockSendMessage;
    mockRequestExport = jest.fn().mockResolvedValue({ RunId: 'run-1', MicroreactStatus: 'Queued' });
    (MicroreactExportService as jest.MockedClass<typeof MicroreactExportService>).prototype.requestExport =
      mockRequestExport;
    service = new RunKeyOutputDeliveryService();
  });

  const request = (overrides: Record<string, unknown> = {}) =>
    ({ LaboratoryId: LAB_ID, RunId: 'run-1', KeyOutputIds: [LINEAGE_ID], ...overrides }) as any;

  it('records a queued copy into the run folder, then queues only the selected results', async () => {
    const response = await service.requestDelivery(
      request({ S3DestinationUri: 's3://lims-dropbox/eg/' }),
      laboratory,
      'user-1',
    );

    expect(response.DeliveryId).toEqual(expect.any(String));
    expect(mockUpdateRun.mock.calls[0][0].Deliveries[0]).toEqual(
      expect.objectContaining({
        DestinationName: 'LIMS dropbox',
        DestinationUri: 's3://lims-dropbox/eg/batch-1-run-1/',
        Status: 'Queued',
        RequestedBy: 'user-1',
      }),
    );
    const message = JSON.parse(mockSendMessage.mock.calls[0][0].MessageBody);
    expect(message).toEqual(
      expect.objectContaining({ Target: 'S3', DestinationUri: 's3://lims-dropbox/eg/', KeyOutputIds: [LINEAGE_ID] }),
    );
  });

  it('sends the chosen metadata table and the selected Newick trees to Microreact', async () => {
    await service.requestDelivery(
      request({ KeyOutputIds: [LINEAGE_ID, TREE_ID, VARIANTS_ID], Microreact: { MetadataKeyOutputId: LINEAGE_ID } }),
      laboratory,
      'user-1',
    );

    expect(mockRequestExport).toHaveBeenCalledWith(
      { LaboratoryId: LAB_ID, RunId: 'run-1' },
      { MetadataKeyOutputId: LINEAGE_ID, TreeKeyOutputIds: [TREE_ID] },
    );
    expect(mockSendMessage).not.toHaveBeenCalled();
  });

  it.each([
    ['a destination the lab has not saved', request({ S3DestinationUri: 's3://elsewhere/' }), laboratory],
    [
      'S3 when Copy to S3 is off',
      request({ S3DestinationUri: 's3://lims-dropbox/eg/' }),
      { ...laboratory, S3DeliveryEnabled: false },
    ],
    [
      'Microreact when it is off',
      request({ Microreact: { MetadataKeyOutputId: LINEAGE_ID } }),
      { ...laboratory, MicroreactEnabled: false },
    ],
    [
      'a result the workflow does not declare',
      request({ KeyOutputIds: ['missing'], S3DestinationUri: 's3://lims-dropbox/eg/' }),
      laboratory,
    ],
  ])('rejects %s', async (_name, body, lab) => {
    await expect(service.requestDelivery(body, lab, 'user-1')).rejects.toThrow();
    expect(mockSendMessage).not.toHaveBeenCalled();
    expect(mockRequestExport).not.toHaveBeenCalled();
  });
});
