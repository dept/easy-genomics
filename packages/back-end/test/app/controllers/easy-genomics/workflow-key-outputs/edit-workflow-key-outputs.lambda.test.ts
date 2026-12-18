import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';
import { handler } from '../../../../../src/app/controllers/easy-genomics/workflow-key-outputs/edit-workflow-key-outputs.lambda';

jest.mock('../../../../../src/app/services/easy-genomics/laboratory-service');
jest.mock('../../../../../src/app/services/easy-genomics/workflow-key-outputs-service');
jest.mock('../../../../../src/app/utils/auth-utils');

import { LaboratoryService } from '../../../../../src/app/services/easy-genomics/laboratory-service';
import { WorkflowKeyOutputsService } from '../../../../../src/app/services/easy-genomics/workflow-key-outputs-service';
import {
  validateLaboratoryManagerAccess,
  validateLaboratoryTechnicianAccess,
  validateOrganizationAdminAccess,
  validateSystemAdminAccess,
} from '../../../../../src/app/utils/auth-utils';

const LAB_ID = 'b1e0f6a4-1f2b-4a6d-9f1c-1a2b3c4d5e6f';
const WORKFLOW_ID = 'wf-viralrecon';

describe('edit-workflow-key-outputs Lambda', () => {
  let mockSave: jest.Mock;

  const createMockEvent = (body: unknown): APIGatewayProxyWithCognitoAuthorizerEvent =>
    ({
      body: JSON.stringify(body),
      isBase64Encoded: false,
      httpMethod: 'POST',
      path: '/workflow-key-outputs/edit-workflow-key-outputs',
      headers: {},
      requestContext: {
        requestId: 'request-id',
        authorizer: { claims: { 'cognito:username': 'user-1', 'email': 'test@example.com' } },
      } as any,
      resource: '',
      queryStringParameters: null,
      multiValueQueryStringParameters: null,
      pathParameters: null,
      stageVariables: null,
      multiValueHeaders: {},
    }) as APIGatewayProxyWithCognitoAuthorizerEvent;

  const createMockContext = (): Context =>
    ({
      getRemainingTimeInMillis: () => 30000,
      done: jest.fn(),
      fail: jest.fn(),
      succeed: jest.fn(),
    }) as unknown as Context;

  beforeEach(() => {
    jest.clearAllMocks();
    (validateSystemAdminAccess as jest.Mock).mockReturnValue(false);
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(false);
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(false);
    (validateLaboratoryTechnicianAccess as jest.Mock).mockReturnValue(true);

    (LaboratoryService as jest.MockedClass<typeof LaboratoryService>).prototype.queryByLaboratoryId = jest
      .fn()
      .mockResolvedValue({ OrganizationId: 'org-1', LaboratoryId: LAB_ID });

    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        CreatedAt: '2026-01-01T00:00:00.000Z',
        CreatedBy: 'original-user',
      });
    mockSave = jest.fn(async (definition) => definition);
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.save = mockSave;
  });

  it('keeps the creator when key outputs are saved', async () => {
    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Summary', Pattern: 'reports/summary.html' }],
      }),
      createMockContext(),
      () => {},
    );
    const body = JSON.parse(result.body);

    expect(result.statusCode).toEqual(200);
    expect(body.KeyOutputs[0].Pattern).toEqual('reports/summary.html');
    expect(body.CreatedBy).toEqual('original-user');
  });

  it('persists an optional Description on each key output', async () => {
    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            Label: 'MultiQC report',
            Description: 'Quality summary for the whole run',
            Pattern: 'multiqc/multiqc_report.html',
          },
        ],
      }),
      createMockContext(),
      () => {},
    );
    const body = JSON.parse(result.body);

    expect(result.statusCode).toEqual(200);
    expect(body.KeyOutputs[0].Description).toEqual('Quality summary for the whole run');
  });

  it('omits a whitespace-only Description', async () => {
    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            Label: 'MultiQC report',
            Description: '   ',
            Pattern: 'multiqc/multiqc_report.html',
          },
        ],
      }),
      createMockContext(),
      () => {},
    );
    const body = JSON.parse(result.body);

    expect(result.statusCode).toEqual(200);
    expect(body.KeyOutputs[0].Description).toBeUndefined();
  });

  it('rejects a Description longer than 200 characters', async () => {
    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            Label: 'MultiQC report',
            Description: 'x'.repeat(201),
            Pattern: 'multiqc/multiqc_report.html',
          },
        ],
      }),
      createMockContext(),
      () => {},
    );

    expect(result.statusCode).toEqual(400);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('allows a technician to clear declared key outputs', async () => {
    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [],
      }),
      createMockContext(),
      () => {},
    );
    const body = JSON.parse(result.body);

    expect(result.statusCode).toEqual(200);
    expect(body.KeyOutputs).toEqual([]);
    expect(mockSave).toHaveBeenCalled();
  });

  it('lets a technician save and drops the workflow delivery settings saved before', async () => {
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [],
        Delivery: {
          Enabled: true,
          DestinationUri: 's3://results-bucket/incoming/',
          Microreact: { Enabled: true, MetadataKeyOutputId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
        },
      });

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Summary', Pattern: 'reports/*.html' }],
      }),
      createMockContext(),
      () => {},
    );

    expect(result.statusCode).toEqual(200);
    expect(mockSave.mock.calls[0][0]).not.toHaveProperty('Delivery');
  });

  it('keeps each KeyOutputId when the same patterns are re-saved without it', async () => {
    const metadataId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const treeId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          { KeyOutputId: metadataId, Label: 'Summary', Pattern: 'summary/*.tsv' },
          { KeyOutputId: treeId, Label: 'Tree', Pattern: 'tree/*.nwk' },
        ],
      });

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          { Label: 'Summary', Pattern: 'summary/*.tsv' },
          { Label: 'Tree', Pattern: 'tree/*.nwk' },
        ],
      }),
      createMockContext(),
      () => {},
    );
    const body = JSON.parse(result.body);

    expect(result.statusCode).toEqual(200);
    expect(body.KeyOutputs.map((item: { KeyOutputId: string }) => item.KeyOutputId)).toEqual([metadataId, treeId]);
  });

  it('rejects a caller with no laboratory access', async () => {
    (validateLaboratoryTechnicianAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Summary', Pattern: 'reports/summary.html' }],
      }),
      createMockContext(),
      () => {},
    );

    expect(result.statusCode).toEqual(403);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it('saves the distance-matrix flag for a lab manager', async () => {
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(true);

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Distances', Pattern: 'results/distances.tsv', DistanceMatrix: true }],
      }),
      createMockContext(),
      () => {},
    );

    expect(result.statusCode).toEqual(200);
    expect(JSON.parse(result.body).KeyOutputs[0]).toMatchObject({
      Label: 'Distances',
      Pattern: 'results/distances.tsv',
      DistanceMatrix: true,
    });
  });

  it('keeps a technician from marking a distance matrix', async () => {
    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Distances', Pattern: 'results/distances.tsv', DistanceMatrix: true }],
      }),
      createMockContext(),
      () => {},
    );

    expect(result.statusCode).toEqual(200);
    expect(JSON.parse(result.body).KeyOutputs[0].DistanceMatrix).toBeUndefined();
  });

  it('keeps the stored distance-matrix flag when a technician re-saves the list', async () => {
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ KeyOutputId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', Label: 'Distances', Pattern: 'results/distances.tsv', DistanceMatrix: true }],
      });

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Distances renamed', Pattern: 'results/distances.tsv' }],
      }),
      createMockContext(),
      () => {},
    );

    expect(JSON.parse(result.body).KeyOutputs[0]).toMatchObject({
      Label: 'Distances renamed',
      DistanceMatrix: true,
    });
  });

  it('keeps a technician from changing the example path of a marked output', async () => {
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            KeyOutputId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            Label: 'Distances',
            Pattern: 'results/*.tsv',
            ExamplePath: 'results/distances.tsv',
            DistanceMatrix: true,
          },
        ],
      });

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            Label: 'Distances',
            Pattern: 'results/*.tsv',
            ExamplePath: 'results/other.tsv',
            DistanceMatrix: true,
          },
        ],
      }),
      createMockContext(),
      () => {},
    );

    expect(JSON.parse(result.body).KeyOutputs[0]).toMatchObject({
      ExamplePath: 'results/distances.tsv',
      DistanceMatrix: true,
    });
  });

  it('lets a technician change the example path of an unmarked output', async () => {
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            KeyOutputId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
            Label: 'Report',
            Pattern: 'reports/*.html',
            ExamplePath: 'reports/summary.html',
          },
        ],
      });

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [{ Label: 'Report', Pattern: 'reports/*.html', ExamplePath: 'reports/other.html' }],
      }),
      createMockContext(),
      () => {},
    );

    expect(JSON.parse(result.body).KeyOutputs[0].ExamplePath).toBe('reports/other.html');
  });

  it('lets a lab manager change the example path of a marked output', async () => {
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(true);
    (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).prototype.get = jest
      .fn()
      .mockResolvedValue({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            KeyOutputId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
            Label: 'Distances',
            Pattern: 'results/*.tsv',
            ExamplePath: 'results/distances.tsv',
            DistanceMatrix: true,
          },
        ],
      });

    const result = await handler(
      createMockEvent({
        LaboratoryId: LAB_ID,
        WorkflowId: WORKFLOW_ID,
        KeyOutputs: [
          {
            Label: 'Distances',
            Pattern: 'results/*.tsv',
            ExamplePath: 'results/other.tsv',
            DistanceMatrix: true,
          },
        ],
      }),
      createMockContext(),
      () => {},
    );

    expect(JSON.parse(result.body).KeyOutputs[0]).toMatchObject({
      ExamplePath: 'results/other.tsv',
      DistanceMatrix: true,
    });
  });
});
