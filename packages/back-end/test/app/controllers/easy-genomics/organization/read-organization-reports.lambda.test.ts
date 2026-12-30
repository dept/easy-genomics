import { OrganizationUserNotFoundError } from '@easy-genomics/shared-lib/lib/app/utils/HttpError';
import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';

import { handler } from '../../../../../src/app/controllers/easy-genomics/organization/read-organization-reports.lambda';
import { OrganizationService } from '../../../../../src/app/services/easy-genomics/organization-service';
import { OrganizationUserService } from '../../../../../src/app/services/easy-genomics/organization-user-service';
import { validateEpidemiologistAccess } from '../../../../../src/app/utils/auth-utils';

jest.mock('../../../../../src/app/services/easy-genomics/organization-service');
jest.mock('../../../../../src/app/services/easy-genomics/organization-user-service');
jest.mock('../../../../../src/app/utils/auth-utils');

const ORG_ID = '00000000-0000-0000-0000-000000000001';
const USER_ID = '00000000-0000-0000-0000-000000000002';

describe('read-organization-reports.lambda', () => {
  const organizationGet = jest.fn();
  const membershipGet = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    OrganizationService.prototype.get = organizationGet;
    OrganizationUserService.prototype.get = membershipGet;
  });

  const event = () =>
    ({
      pathParameters: { id: ORG_ID },
      requestContext: { authorizer: { claims: { 'UserId': USER_ID, 'cognito:username': USER_ID } } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const context = {} as Context;

  it('rejects a token that is not an active epidemiologist', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(false);

    const result = await handler(event(), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(organizationGet).not.toHaveBeenCalled();
  });

  it('rejects when Reports is off even if the token still says epidemiologist', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    organizationGet.mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org', ReportsEnabled: false });

    const result = await handler(event(), context, () => undefined);

    expect(result?.statusCode).toBe(403);
    expect(membershipGet).not.toHaveBeenCalled();
  });

  it('rejects when the membership row no longer has the role', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    organizationGet.mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org', ReportsEnabled: true });
    membershipGet.mockResolvedValue({
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
      Epidemiologist: false,
    });

    const result = await handler(event(), context, () => undefined);

    expect(result?.statusCode).toBe(403);
  });

  it('rejects a missing membership as unauthorized', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    organizationGet.mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org', ReportsEnabled: true });
    membershipGet.mockRejectedValue(new OrganizationUserNotFoundError(ORG_ID, USER_ID));

    const result = await handler(event(), context, () => undefined);

    expect(result?.statusCode).toBe(403);
  });

  it('allows an active epidemiologist when Reports is on', async () => {
    (validateEpidemiologistAccess as jest.Mock).mockReturnValue(true);
    organizationGet.mockResolvedValue({ OrganizationId: ORG_ID, Name: 'Org', ReportsEnabled: true });
    membershipGet.mockResolvedValue({
      OrganizationId: ORG_ID,
      UserId: USER_ID,
      Status: 'Active',
      OrganizationAdmin: false,
      Epidemiologist: true,
    });

    const result = await handler(event(), context, () => undefined);

    expect(result?.statusCode).toBe(200);
    expect(JSON.parse(result?.body ?? '{}')).toEqual({ OrganizationId: ORG_ID, ReportsEnabled: true });
  });
});
