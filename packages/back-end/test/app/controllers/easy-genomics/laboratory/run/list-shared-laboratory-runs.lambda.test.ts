import { OrganizationUserNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../../src/app/controllers/easy-genomics/laboratory/run/list-shared-laboratory-runs.lambda';
import { LaboratoryRunService } from '../../../../../../src/app/services/easy-genomics/laboratory-run-service';
import { LaboratoryService } from '../../../../../../src/app/services/easy-genomics/laboratory-service';
import { OrganizationService } from '../../../../../../src/app/services/easy-genomics/organization-service';
import { OrganizationUserService } from '../../../../../../src/app/services/easy-genomics/organization-user-service';
import { WorkflowKeyOutputsService } from '../../../../../../src/app/services/easy-genomics/workflow-key-outputs-service';
import { validateEpidemiologistAccess } from '../../../../../../src/app/utils/auth-utils';

jest.mock('../../../../../../src/app/services/easy-genomics/laboratory-run-service');
jest.mock('../../../../../../src/app/services/easy-genomics/laboratory-service');
jest.mock('../../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../../src/app/services/easy-genomics/organization-user-service');
jest.mock('../../../../../../src/app/services/easy-genomics/workflow-key-outputs-service');
jest.mock('../../../../../../src/app/utils/auth-utils');

const laboratoryService = (LaboratoryService as jest.MockedClass<typeof LaboratoryService>).mock
  .instances[0] as jest.Mocked<LaboratoryService>;
const laboratoryRunService = (LaboratoryRunService as jest.MockedClass<typeof LaboratoryRunService>).mock
  .instances[0] as jest.Mocked<LaboratoryRunService>;
const organizationService = (OrganizationService as jest.MockedClass<typeof OrganizationService>).mock
  .instances[0] as jest.Mocked<OrganizationService>;
const organizationUserService = (OrganizationUserService as jest.MockedClass<typeof OrganizationUserService>).mock
  .instances[0] as jest.Mocked<OrganizationUserService>;
const workflowKeyOutputsService = (WorkflowKeyOutputsService as jest.MockedClass<typeof WorkflowKeyOutputsService>).mock
  .instances[0] as jest.Mocked<WorkflowKeyOutputsService>;

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const LAB_A = '00000000-0000-0000-0000-000000000002';
const LAB_B = '00000000-0000-0000-0000-000000000003';
const LAB_C = '00000000-0000-0000-0000-000000000004';
const RUN_SHARED = '00000000-0000-0000-0000-000000000010';
const RUN_FAILED = '00000000-0000-0000-0000-000000000011';
const RUN_OTHER_WORKFLOW = '00000000-0000-0000-0000-000000000012';
const RUN_DEFAULT = '00000000-0000-0000-0000-000000000013';
const RUN_IN_PROGRESS = '00000000-0000-0000-0000-000000000014';
const TREE_ID = '00000000-0000-0000-0000-000000000020';
const MATRIX_ID = '00000000-0000-0000-0000-000000000021';

describe('list-shared-laboratory-runs.lambda', () => {
  beforeEach(() => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, ReportsEnabled: true }) as never;
    organizationUserService.get = jest.fn().mockResolvedValue({ Status: 'Active', Epidemiologist: true }) as never;
    laboratoryService.queryByOrganizationId = jest.fn().mockResolvedValue([
      {
        OrganizationId: ORG_ID,
        LaboratoryId: LAB_C,
        Name: 'Private lab',
      },
      {
        OrganizationId: ORG_ID,
        LaboratoryId: LAB_A,
        Name: 'State lab',
        EpidemiologistSharing: { ShareCompletedRuns: false, WorkflowIds: ['wf-1'], RunIds: [] },
      },
      {
        OrganizationId: ORG_ID,
        LaboratoryId: LAB_B,
        Name: 'City lab',
        EpidemiologistSharing: { ShareCompletedRuns: true, WorkflowIds: [], RunIds: [RUN_IN_PROGRESS] },
      },
    ]) as never;
    laboratoryRunService.listAllRunsForLaboratory = jest.fn(async (laboratoryId: string) => {
      if (laboratoryId === LAB_A) {
        return [
          run(LAB_A, RUN_SHARED, 'COMPLETED', 'wf-1', '2026-12-01T00:00:00.000Z', 'Outbreak'),
          run(LAB_A, RUN_FAILED, 'FAILED', 'wf-1', '2026-12-02T00:00:00.000Z', 'Failed'),
          run(LAB_A, RUN_OTHER_WORKFLOW, 'SUCCEEDED', 'wf-2', '2026-12-03T00:00:00.000Z', 'Other workflow'),
        ];
      }
      if (laboratoryId === LAB_B) {
        return [
          run(LAB_B, RUN_DEFAULT, 'SUCCEEDED', 'wf-b', '2026-12-04T00:00:00.000Z', 'City outbreak'),
          run(LAB_B, RUN_IN_PROGRESS, 'RUNNING', 'wf-b', undefined, 'Still going'),
        ];
      }
      return [];
    }) as never;
    workflowKeyOutputsService.get = jest.fn(async (_laboratoryId: string, workflowId: string) => {
      if (workflowId === 'wf-1') {
        return {
          KeyOutputs: [
            { KeyOutputId: TREE_ID, Label: 'Tree', Pattern: 'results/*.nwk', ExamplePath: 'results/core.nwk' },
          ],
        };
      }
      return undefined;
    }) as never;
  });

  const event = (organizationId?: string) =>
    ({
      queryStringParameters: organizationId ? { organizationId } : {},
      requestContext: { authorizer: { claims: { 'cognito:username': 'epi-1', 'UserId': 'user-1' } } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = {} as Context;

  it('rejects someone who is not an epidemiologist', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(event(ORG_ID), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryService.queryByOrganizationId).not.toHaveBeenCalled();
  });

  it('rejects the list when Reports is off', async () => {
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, ReportsEnabled: false }) as never;

    const result = await handler(event(ORG_ID), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryService.queryByOrganizationId).not.toHaveBeenCalled();
  });

  it('rejects a membership that is no longer an epidemiologist', async () => {
    organizationUserService.get = jest
      .fn()
      .mockRejectedValue(new OrganizationUserNotFoundError(ORG_ID, 'user-1')) as never;

    const result = await handler(event(ORG_ID), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryService.queryByOrganizationId).not.toHaveBeenCalled();
  });

  it('rejects a membership row whose epidemiologist flag is off while the token still says yes', async () => {
    organizationUserService.get = jest.fn().mockResolvedValue({ Status: 'Active', Epidemiologist: false }) as never;

    const result = await handler(event(ORG_ID), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryService.queryByOrganizationId).not.toHaveBeenCalled();
  });

  it('rejects a membership row that is no longer active', async () => {
    organizationUserService.get = jest.fn().mockResolvedValue({ Status: 'Inactive', Epidemiologist: true }) as never;

    const result = await handler(event(ORG_ID), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryService.queryByOrganizationId).not.toHaveBeenCalled();
  });

  it('rejects a missing organization id', async () => {
    const result = await handler(event(), context, () => undefined);

    expect(result?.statusCode).toBe(400);
    expect(organizationService.get).not.toHaveBeenCalled();
  });

  it('lists completed runs covered by any grant and says which result is missing', async () => {
    const result = await handler(event(ORG_ID), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toEqual({
      Runs: [
        {
          OrganizationId: ORG_ID,
          LaboratoryId: LAB_B,
          LaboratoryName: 'City lab',
          RunId: RUN_DEFAULT,
          RunName: 'City outbreak',
          WorkflowName: 'cgMLST',
          WorkflowId: 'wf-b',
          CompletedAt: '2026-12-04T00:00:00.000Z',
          SharedThrough: 'everything',
          Trees: [],
          DistanceMatrices: [],
          TreeMissing: true,
          DistanceMatrixMissing: true,
        },
        {
          OrganizationId: ORG_ID,
          LaboratoryId: LAB_A,
          LaboratoryName: 'State lab',
          RunId: RUN_SHARED,
          RunName: 'Outbreak',
          WorkflowName: 'cgMLST',
          WorkflowId: 'wf-1',
          CompletedAt: '2026-12-01T00:00:00.000Z',
          SharedThrough: 'workflow',
          Trees: [{ KeyOutputId: TREE_ID, Label: 'Tree', RelativePath: 'results/core.nwk' }],
          DistanceMatrices: [],
          TreeMissing: false,
          DistanceMatrixMissing: true,
        },
      ],
    });
    expect(laboratoryRunService.listAllRunsForLaboratory).toHaveBeenCalledTimes(2);
    expect(laboratoryRunService.listAllRunsForLaboratory).not.toHaveBeenCalledWith(LAB_C, expect.anything());
    expect(workflowKeyOutputsService.get).toHaveBeenCalledTimes(2);
    expect(workflowKeyOutputsService.get).toHaveBeenCalledWith(LAB_A, 'wf-1');
    expect(workflowKeyOutputsService.get).toHaveBeenCalledWith(LAB_B, 'wf-b');
  });

  it('reports a flagged distance matrix with no example path as missing, as the results read does', async () => {
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({
      KeyOutputs: [{ KeyOutputId: MATRIX_ID, Label: 'Distances', Pattern: 'results/*.tsv', DistanceMatrix: true }],
    }) as never;

    const result = await handler(event(ORG_ID), context, () => undefined);

    const runs = JSON.parse(result?.body ?? '{}').Runs;
    expect(runs).toHaveLength(2);
    for (const sharedRun of runs) {
      expect(sharedRun).toMatchObject({ DistanceMatrices: [], DistanceMatrixMissing: true });
    }
  });
});

function run(
  laboratoryId: string,
  runId: string,
  status: string,
  workflowId: string,
  terminalAt: string | undefined,
  runName: string,
) {
  return {
    OrganizationId: ORG_ID,
    LaboratoryId: laboratoryId,
    RunId: runId,
    RunName: runName,
    Status: status,
    WorkflowName: 'cgMLST',
    WorkflowExternalId: workflowId,
    TerminalAt: terminalAt,
  };
}
