import { S3BucketAccessDeniedError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../../src/app/controllers/easy-genomics/laboratory/run/request-shared-laboratory-run-results.lambda';
import { LaboratoryRunService } from '../../../../../../src/app/services/easy-genomics/laboratory-run-service';
import { LaboratoryService } from '../../../../../../src/app/services/easy-genomics/laboratory-service';
import { OrganizationService } from '../../../../../../src/app/services/easy-genomics/organization-service';
import { OrganizationUserService } from '../../../../../../src/app/services/easy-genomics/organization-user-service';
import { WorkflowKeyOutputsService } from '../../../../../../src/app/services/easy-genomics/workflow-key-outputs-service';
import { S3Service } from '../../../../../../src/app/services/s3-service';
import { validateEpidemiologistAccess } from '../../../../../../src/app/utils/auth-utils';
import { assertLaboratoryHasS3BucketAccess } from '../../../../../../src/app/utils/laboratory-s3-access-utils';

jest.mock('../../../../../../src/app/services/easy-genomics/laboratory-run-service');
jest.mock('../../../../../../src/app/services/easy-genomics/laboratory-service');
jest.mock('../../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../../src/app/services/easy-genomics/organization-user-service');
jest.mock('../../../../../../src/app/services/easy-genomics/workflow-key-outputs-service');
jest.mock('../../../../../../src/app/services/easy-genomics/laboratory-s3-access-service');
jest.mock('../../../../../../src/app/services/s3-service');
jest.mock('../../../../../../src/app/utils/laboratory-s3-access-utils', () => ({
  assertLaboratoryHasS3BucketAccess: jest.fn().mockResolvedValue([]),
}));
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
const s3Service = (S3Service as jest.MockedClass<typeof S3Service>).mock.instances[0] as jest.Mocked<S3Service>;

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const LAB_ID = '00000000-0000-0000-0000-000000000002';
const RUN_ID = '00000000-0000-0000-0000-000000000010';
const TREE_ID = '00000000-0000-0000-0000-000000000020';
const READS_ID = '00000000-0000-0000-0000-000000000021';
const PREFIX = `${ORG_ID}/${LAB_ID}/seqera/${RUN_ID}/`;

describe('request-shared-laboratory-run-results.lambda', () => {
  const run = {
    OrganizationId: ORG_ID,
    LaboratoryId: LAB_ID,
    RunId: RUN_ID,
    RunName: 'Outbreak',
    Status: 'COMPLETED',
    WorkflowName: 'cgMLST',
    WorkflowExternalId: 'wf-1',
    OutputS3Url: `s3://lab-bucket/${PREFIX}`,
    Platform: 'Seqera Cloud',
  };

  beforeEach(() => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    (assertLaboratoryHasS3BucketAccess as jest.Mock).mockResolvedValue([]);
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
    s3Service.listAllObjectsUnderPrefix = jest.fn().mockResolvedValue([
      { Key: `${PREFIX}results/core.nwk`, Size: 12 },
      { Key: `${PREFIX}reads/sample.fastq.gz`, Size: 99 },
    ]) as never;
    s3Service.getObject = jest.fn().mockResolvedValue({
      Body: { transformToString: async () => '(a:1,b:1);' },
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

  it('rejects someone who is not an epidemiologist before listing files', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('rejects a run that is not shared before listing files', async () => {
    laboratoryService.get = jest.fn().mockResolvedValue({
      OrganizationId: ORG_ID,
      LaboratoryId: LAB_ID,
      Name: 'Lab',
      EpidemiologistSharing: { ShareCompletedRuns: false, WorkflowIds: [], RunIds: [] },
    }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('returns the tree text and leaves the distance matrix missing', async () => {
    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toEqual({
      OrganizationId: ORG_ID,
      LaboratoryId: LAB_ID,
      RunId: RUN_ID,
      Trees: [{ KeyOutputId: TREE_ID, Label: 'Tree', RelativePath: 'results/core.nwk', Contents: '(a:1,b:1);' }],
      DistanceMatrices: [],
      TreeMissing: false,
      DistanceMatrixMissing: true,
    });
    expect(s3Service.getObject).toHaveBeenCalledTimes(1);
    expect(s3Service.getObject).toHaveBeenCalledWith({
      Bucket: 'lab-bucket',
      Key: `${PREFIX}results/core.nwk`,
    });
    expect(s3Service.listAllObjectsUnderPrefix).toHaveBeenCalledWith('lab-bucket', PREFIX, 25000);
    expect(assertLaboratoryHasS3BucketAccess).toHaveBeenCalledWith(
      expect.objectContaining({ OrganizationId: ORG_ID, LaboratoryId: LAB_ID }),
      'lab-bucket',
      expect.anything(),
    );
  });

  it('does not list the run folder when the workflow declares neither result', async () => {
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({
      KeyOutputs: [{ KeyOutputId: READS_ID, Label: 'Reads', Pattern: 'reads/*.fastq.gz' }],
    }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toMatchObject({
      TreeMissing: true,
      DistanceMatrixMissing: true,
      Trees: [],
      DistanceMatrices: [],
    });
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('rejects the read when Reports is off', async () => {
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, ReportsEnabled: false }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(laboratoryRunService.get).not.toHaveBeenCalled();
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
    laboratoryRunService.get = jest
      .fn()
      .mockResolvedValue({ ...run, OrganizationId: '00000000-0000-0000-0000-000000000099' }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(404);
    expect(laboratoryService.get).not.toHaveBeenCalled();
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('rejects the bucket when the lab has no access to it', async () => {
    (assertLaboratoryHasS3BucketAccess as jest.Mock).mockRejectedValue(new S3BucketAccessDeniedError());

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(JSON.parse(result?.body ?? '{}').ErrorCode).toBe('EG-333');
    expect(assertLaboratoryHasS3BucketAccess).toHaveBeenCalledWith(
      expect.objectContaining({ OrganizationId: ORG_ID, LaboratoryId: LAB_ID }),
      'lab-bucket',
      expect.anything(),
    );
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('never reads a csv when the example tree is missing', async () => {
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({
      KeyOutputs: [{ KeyOutputId: TREE_ID, Label: 'Tree', Pattern: 'results/*', ExamplePath: 'results/core.nwk' }],
    }) as never;
    s3Service.listAllObjectsUnderPrefix = jest
      .fn()
      .mockResolvedValue([{ Key: `${PREFIX}results/patients.csv`, Size: 40 }]) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toMatchObject({ Trees: [], TreeMissing: true });
    expect(s3Service.getObject).not.toHaveBeenCalled();
  });

  it('does not read an input folder or another run folder', async () => {
    laboratoryRunService.get = jest.fn().mockResolvedValue({
      ...run,
      OutputS3Url: undefined,
      InputS3Url: `s3://lab-bucket/${PREFIX}`,
    }) as never;

    const inputOnly = await handler(event(body), context, () => undefined);

    expect(JSON.parse(inputOnly?.body ?? '{}')).toMatchObject({ TreeMissing: true });
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();

    laboratoryRunService.get = jest.fn().mockResolvedValue({
      ...run,
      OutputS3Url: `s3://lab-bucket/${ORG_ID}/${LAB_ID}/seqera/00000000-0000-0000-0000-000000000099/`,
    }) as never;

    const otherRun = await handler(event(body), context, () => undefined);

    expect(JSON.parse(otherRun?.body ?? '{}')).toMatchObject({ TreeMissing: true });
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('classifies an S3 access failure instead of leaving it untyped', async () => {
    s3Service.listAllObjectsUnderPrefix = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('denied'), { name: 'AccessDenied' })) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(JSON.parse(result?.body ?? '{}').ErrorCode).toBe('EG-333');
  });

  it('classifies a missing result file instead of leaving it untyped', async () => {
    s3Service.getObject = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('missing'), { name: 'NoSuchKey' })) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(404);
    expect(JSON.parse(result?.body ?? '{}').ErrorCode).toBe('EG-101');
  });

  it('reports a storage outage as a failed read, not a missing file or a bad request', async () => {
    s3Service.listAllObjectsUnderPrefix = jest
      .fn()
      .mockRejectedValue(Object.assign(new Error('slow'), { name: 'SlowDown' })) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(502);
    expect(JSON.parse(result?.body ?? '{}').ErrorCode).toBe('EG-343');
  });

  it('does not list the lab folder when the run id is the laboratory id', async () => {
    laboratoryRunService.get = jest.fn().mockResolvedValue({
      ...run,
      RunId: LAB_ID,
      OutputS3Url: `s3://lab-bucket/${ORG_ID}/${LAB_ID}/`,
    }) as never;

    const result = await handler(event({ ...body, RunId: LAB_ID }), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toMatchObject({ TreeMissing: true, Trees: [] });
    expect(s3Service.listAllObjectsUnderPrefix).not.toHaveBeenCalled();
  });

  it('lists a HealthOmics run under its external run folder', async () => {
    const externalId = '111122223333';
    const omicsPrefix = `${ORG_ID}/${LAB_ID}/aws-healthomics/${RUN_ID}/${externalId}/`;
    laboratoryRunService.get = jest.fn().mockResolvedValue({
      ...run,
      Platform: 'AWS HealthOmics',
      ExternalRunId: externalId,
      OutputS3Url: `s3://lab-bucket/${ORG_ID}/${LAB_ID}/aws-healthomics/${RUN_ID}/`,
    }) as never;
    s3Service.listAllObjectsUnderPrefix = jest
      .fn()
      .mockResolvedValue([{ Key: `${omicsPrefix}results/core.nwk`, Size: 12 }]) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(s3Service.listAllObjectsUnderPrefix).toHaveBeenCalledWith('lab-bucket', omicsPrefix, 25000);
    expect(JSON.parse(result?.body ?? '{}').Trees).toEqual([
      expect.objectContaining({ RelativePath: 'results/core.nwk', Contents: '(a:1,b:1);' }),
    ]);
  });

  it('leaves out a later file once the JSON-encoded text passes the response limit', async () => {
    const tabs = '\t'.repeat(1_500_000);
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({
      KeyOutputs: [
        { KeyOutputId: TREE_ID, Label: 'A', Pattern: 'a.nwk', ExamplePath: 'a.nwk' },
        { KeyOutputId: READS_ID, Label: 'B', Pattern: 'b.nwk', ExamplePath: 'b.nwk' },
      ],
    }) as never;
    s3Service.listAllObjectsUnderPrefix = jest.fn().mockResolvedValue([
      { Key: `${PREFIX}a.nwk`, Size: tabs.length },
      { Key: `${PREFIX}b.nwk`, Size: tabs.length },
    ]) as never;
    s3Service.getObject = jest.fn().mockResolvedValue({
      Body: { transformToString: async () => tabs },
    }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}').Trees).toHaveLength(1);
  });

  it('counts the second escape Lambda adds, so a file of quotes cannot push the payload past its limit', async () => {
    const quotes = '"'.repeat(900_000);
    workflowKeyOutputsService.get = jest.fn().mockResolvedValue({
      KeyOutputs: [
        { KeyOutputId: TREE_ID, Label: 'A', Pattern: 'a.nwk', ExamplePath: 'a.nwk' },
        { KeyOutputId: READS_ID, Label: 'B', Pattern: 'b.nwk', ExamplePath: 'b.nwk' },
      ],
    }) as never;
    s3Service.listAllObjectsUnderPrefix = jest.fn().mockResolvedValue([
      { Key: `${PREFIX}a.nwk`, Size: quotes.length },
      { Key: `${PREFIX}b.nwk`, Size: quotes.length },
    ]) as never;
    s3Service.getObject = jest.fn().mockResolvedValue({
      Body: { transformToString: async () => quotes },
    }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}').Trees.map((tree: { Label: string }) => tree.Label)).toEqual(['A']);
  });
});
