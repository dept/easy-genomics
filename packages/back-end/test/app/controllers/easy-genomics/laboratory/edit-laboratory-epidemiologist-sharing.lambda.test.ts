import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../src/app/controllers/easy-genomics/laboratory/edit-laboratory-epidemiologist-sharing.lambda';
import { LaboratoryService } from '../../../../../src/app/services/easy-genomics/laboratory-service';
import { OrganizationService } from '../../../../../src/app/services/easy-genomics/organization-service';
import { validateLaboratoryManagerAccess } from '../../../../../src/app/utils/auth-utils';

jest.mock('../../../../../src/app/services/easy-genomics/laboratory-service');
jest.mock('../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../src/app/utils/auth-utils');

const laboratoryService = (LaboratoryService as jest.MockedClass<typeof LaboratoryService>).mock
  .instances[0] as jest.Mocked<LaboratoryService>;
const organizationService = (OrganizationService as jest.MockedClass<typeof OrganizationService>).mock
  .instances[0] as jest.Mocked<OrganizationService>;

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const LAB_ID = '00000000-0000-0000-0000-000000000002';
const RUN_ID = '00000000-0000-0000-0000-000000000010';

describe('edit-laboratory-epidemiologist-sharing.lambda', () => {
  const existing = {
    OrganizationId: ORG_ID,
    LaboratoryId: LAB_ID,
    Name: 'Lab',
    Status: 'Active',
  };

  beforeEach(() => {
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, ReportsEnabled: true }) as never;
    laboratoryService.get = jest.fn().mockResolvedValue(existing) as never;
    laboratoryService.updateEpidemiologistSharing = jest
      .fn()
      .mockImplementation(async (laboratory: object, sharing: unknown) => ({ ...laboratory, EpidemiologistSharing: sharing })) as never;
    (validateLaboratoryManagerAccess as jest.Mock).mockReset();
  });

  const event = (body: unknown) =>
    ({
      body: JSON.stringify(body),
      isBase64Encoded: false,
      requestContext: { authorizer: { claims: { 'cognito:username': 'manager-1' } } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = {} as Context;
  const body = {
    OrganizationId: ORG_ID,
    LaboratoryId: LAB_ID,
    ShareCompletedRuns: false,
    WorkflowIds: ['wf-1', 'wf-1'],
    RunIds: [RUN_ID],
  };

  it('rejects someone who is not a lab manager of this lab', async () => {
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(validateLaboratoryManagerAccess).toHaveBeenCalledWith(expect.anything(), ORG_ID, LAB_ID);
    expect(laboratoryService.updateEpidemiologistSharing).not.toHaveBeenCalled();
  });

  it('rejects the edit when Reports is off and leaves the grants stored', async () => {
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(true);
    organizationService.get = jest.fn().mockResolvedValue({ OrganizationId: ORG_ID, ReportsEnabled: false }) as never;

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(organizationService.get).toHaveBeenCalledWith(ORG_ID);
    expect(laboratoryService.get).not.toHaveBeenCalled();
    expect(laboratoryService.updateEpidemiologistSharing).not.toHaveBeenCalled();
  });

  it('saves the three grants and drops duplicate ids', async () => {
    (validateLaboratoryManagerAccess as jest.Mock).mockReturnValue(true);

    const result = await handler(event(body), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toEqual({
      ShareCompletedRuns: false,
      WorkflowIds: ['wf-1'],
      RunIds: [RUN_ID],
    });
    expect(laboratoryService.get).toHaveBeenCalledWith(ORG_ID, LAB_ID);
    expect(laboratoryService.updateEpidemiologistSharing).toHaveBeenCalledWith(
      existing,
      { ShareCompletedRuns: false, WorkflowIds: ['wf-1'], RunIds: [RUN_ID] },
      'manager-1',
    );
  });
});
