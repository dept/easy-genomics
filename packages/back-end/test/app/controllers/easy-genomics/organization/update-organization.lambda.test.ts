import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../src/app/controllers/easy-genomics/organization/update-organization.lambda';
import { OrganizationService } from '../../../../../src/app/services/easy-genomics/organization-service';
import { validateOrganizationAdminAccess, validateSystemAdminAccess } from '../../../../../src/app/utils/auth-utils';

jest.mock('../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../src/app/utils/auth-utils');

const organizationService = (OrganizationService as jest.MockedClass<typeof OrganizationService>).mock
  .instances[0] as jest.Mocked<OrganizationService>;

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const ENV_URL = 'https://env.seqera.example';
const CUSTOM_URL = 'https://custom.seqera.example';

describe('update-organization.lambda', () => {
  const previousUrl = process.env.SEQERA_API_BASE_URL;

  beforeEach(() => {
    process.env.SEQERA_API_BASE_URL = ENV_URL;
    (validateOrganizationAdminAccess as jest.Mock).mockReturnValue(true);
    (validateSystemAdminAccess as jest.Mock).mockReturnValue(false);
    organizationService.get = jest.fn() as never;
    organizationService.update = jest.fn(async (next) => next) as never;
  });

  afterAll(() => {
    process.env.SEQERA_API_BASE_URL = previousUrl;
  });

  const event = (body: unknown) =>
    ({
      body: JSON.stringify(body),
      isBase64Encoded: false,
      pathParameters: { id: ORG_ID },
      requestContext: { authorizer: { claims: { 'cognito:username': 'admin-1' } } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = {} as Context;

  it('keeps a custom Seqera URL when Reports is toggled without one', async () => {
    organizationService.get.mockResolvedValue({
      OrganizationId: ORG_ID,
      Name: 'Org',
      NextFlowTowerApiBaseUrl: CUSTOM_URL,
    } as never);

    const result = await handler(event({ Name: 'Org', ReportsEnabled: true }), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(organizationService.update).toHaveBeenCalledWith(
      expect.objectContaining({
        ReportsEnabled: true,
        NextFlowTowerApiBaseUrl: CUSTOM_URL,
      }),
      expect.anything(),
    );
  });

  it('uses the env default only when the org has no Seqera URL', async () => {
    organizationService.get.mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org' } as never);

    await handler(event({ Name: 'Org', ReportsEnabled: false }), context, () => undefined);

    expect(organizationService.update).toHaveBeenCalledWith(
      expect.objectContaining({ NextFlowTowerApiBaseUrl: ENV_URL }),
      expect.anything(),
    );
  });

  it('resets a blank Seqera URL to the env default', async () => {
    organizationService.get.mockResolvedValue({
      OrganizationId: ORG_ID,
      Name: 'Org',
      NextFlowTowerApiBaseUrl: CUSTOM_URL,
    } as never);

    const result = await handler(event({ Name: 'Org', NextFlowTowerApiBaseUrl: '' }), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(organizationService.update).toHaveBeenCalledWith(
      expect.objectContaining({ NextFlowTowerApiBaseUrl: ENV_URL }),
      expect.anything(),
    );
  });
});
