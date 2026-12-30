import { OrganizationUserNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../../src/app/controllers/easy-genomics/laboratory/run/request-shared-laboratory-run.lambda';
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
const LAB_ID = '00000000-0000-0000-0000-000000000002';
const RUN_ID = '00000000-0000-0000-0000-000000000010';
const TREE_ID = '00000000-0000-0000-0000-000000000020';
const READS_ID = '00000000-0000-0000-0000-000000000021';

describe('request-shared-laboratory-run.lambda', () => {
  const run = {
    OrganizationId: ORG_ID,
    LaboratoryId: LAB_ID,
    RunId: RUN_ID,
    RunName: 'Outbreak',
    Status: 'COMPLETED',
    WorkflowName: 'cgMLST',
    WorkflowExternalId: 'wf-1',
    TerminalAt: '2026-12-01T00:00:00.000Z',
  };

  beforeEach(() => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, ReportsEnabled: true }) as never;
    organizationUserService.get = jest.fn().mockResolvedValue({ Status: 'Active', Epidemiologist: true }) as never;
    laboratoryRunService.get = jest.fn().mockResolvedValue(run) as never;
    laboratoryService.get = jest.fn().mockResolvedValue({
      OrganizationId: ORG_ID,
      LaboratoryId: LAB_ID,
      Name: 'Lab',
      EpidemiologistSharing: { ShareCompletedRuns: false, WorkflowIds: ['wf-1'], RunIds: [] },
    }) as never;
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({
      KeyOutputs: [
        { KeyOutputId: TREE_ID, Label: 'Tree', Pattern: 'results/*.nwk', ExamplePath: 'results/core.nwk' },
        { KeyOutputId: READS_ID, Label: 'Reads', Pattern: 'reads/*.fastq.gz' },
      ],
    }) as never;
  });

  const event = (body: unknown) =>
    ({
      body: JSON.stringify(body),
      isBase64Encoded: false,
      requestContext: { authorizer: { claims: { 'cognito:username': 'epi-1', 'UserId': 'user-1' } } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = {} as Context;
  const body = { OrganizationId: ORG_ID, LaboratoryId: LAB_ID, RunId: RUN_ID };

  it('rejects someone who is not an epidemiologist', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryRunService.get).not.toHaveBeenCalled();
  });

  it('rejects the read when Reports is off', async () => {
    organizationService.get = jest.fn().mockResolvedValue({ ReportsEnabled: false }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
  });

  it('rejects a membership row that is no longer an epidemiologist', async () => {
    organizationUserService.get = jest.fn().mockRejectedValue(new OrganizationUserNotFoundError(ORG_ID, 'user-1')) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
  });

  it('rejects a completed run that no grant covers', async () => {
    laboratoryService.get = jest.fn().mockResolvedValue({
      Name: 'Lab',
      EpidemiologistSharing: { ShareCompletedRuns: false, WorkflowIds: [], RunIds: [] },
    }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
  });

  it('returns the tree and says the distance matrix is missing', async () => {
    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(organizationService.get).toHaveBeenCalledWith(ORG_ID);
    expect(organizationUserService.get).toHaveBeenCalledWith(ORG_ID, 'user-1');
    expect(laboratoryRunService.get).toHaveBeenCalledWith(LAB_ID, RUN_ID);
    expect(laboratoryService.get).toHaveBeenCalledWith(ORG_ID, LAB_ID);
    expect(workflowKeyOutputsService.get).toHaveBeenCalledWith(LAB_ID, 'wf-1');
    expect(JSON.parse(result?.body ?? '{}')).toEqual(
      expect.objectContaining({
        RunName: 'Outbreak',
        LaboratoryName: 'Lab',
        WorkflowName: 'cgMLST',
        CompletedAt: '2026-12-01T00:00:00.000Z',
        SharedThrough: 'workflow',
        TreeMissing: false,
        DistanceMatrixMissing: true,
        Trees: [{ KeyOutputId: TREE_ID, Label: 'Tree', RelativePath: 'results/core.nwk' }],
        DistanceMatrices: [],
      }),
    );
  });

  it('shares a run with neither result file', async () => {
    laboratoryService.get = jest.fn().mockResolvedValue({
      Name: 'Lab',
      EpidemiologistSharing: { ShareCompletedRuns: false, WorkflowIds: [], RunIds: [RUN_ID] },
    }) as never;
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({ KeyOutputs: [] }) as never;

    const result = await handler(event(body), context, () => undefined);
    const payload = JSON.parse(result?.body ?? '{}');

    expect(result?.statusCode).toBe(200);
    expect(payload.SharedThrough).toBe('run');
    expect(payload.TreeMissing).toBe(true);
    expect(payload.DistanceMatrixMissing).toBe(true);
  });

  it('rejects a membership row whose epidemiologist flag is off while the token still says yes', async () => {
    organizationUserService.get = jest.fn().mockResolvedValue({ Status: 'Active', Epidemiologist: false }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryRunService.get).not.toHaveBeenCalled();
  });

  it('rejects a membership row that is no longer active', async () => {
    organizationUserService.get = jest.fn().mockResolvedValue({ Status: 'Inactive', Epidemiologist: true }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryRunService.get).not.toHaveBeenCalled();
  });

  it('returns not found when the run belongs to another organization', async () => {
    laboratoryRunService.get = jest.fn().mockResolvedValue({ ...run, OrganizationId: '00000000-0000-0000-0000-000000000099' }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(404);
    expect(laboratoryRunService.get).toHaveBeenCalledWith(LAB_ID, RUN_ID);
    expect(laboratoryService.get).not.toHaveBeenCalled();
  });
});
