import { APIGatewayProxyWithCognitoAuthorizerEvent, Context } from 'aws-lambda';
import { handler } from '../../../../../../src/app/controllers/easy-genomics/organization/user/list-organization-users-details.lambda';

jest.mock('../../../../../../src/app/services/easy-genomics/organization-user-service');
jest.mock('../../../../../../src/app/services/easy-genomics/user-service');

import { OrganizationUserService } from '../../../../../../src/app/services/easy-genomics/organization-user-service';
import { UserService } from '../../../../../../src/app/services/easy-genomics/user-service';

describe('list-organization-users-details.lambda (userId mode)', () => {
  const createEvent = (userId: string, claims: Record<string, string>) =>
    ({
      queryStringParameters: { userId },
      requestContext: { authorizer: { claims } },
    }) as unknown as APIGatewayProxyWithCognitoAuthorizerEvent;

  const createContext = (): Context => ({ functionName: 'list-organization-users-details' }) as any;

  const organizationAccessFor = (adminOrganizationIds: string[]): string =>
    JSON.stringify(
      Object.fromEntries(
        adminOrganizationIds.map((organizationId) => [
          organizationId,
          { OrganizationAdmin: true, Status: 'Active', LaboratoryAccess: {} },
        ]),
      ),
    );

  const organizationIdsOf = (body: string): string[] =>
    JSON.parse(body)
      .map((details: { OrganizationId: string }) => details.OrganizationId)
      .sort();

  let mockQueryByUserId: jest.Mock;

  beforeEach(() => {
    jest.clearAllMocks();
    mockQueryByUserId = jest.fn().mockImplementation((userId: string) =>
      Promise.resolve(
        ['org-1', 'org-2'].map((organizationId) => ({
          OrganizationId: organizationId,
          UserId: userId,
          Status: 'Active',
          OrganizationAdmin: false,
        })),
      ),
    );
    (OrganizationUserService as jest.MockedClass<typeof OrganizationUserService>).prototype.queryByUserId =
      mockQueryByUserId;
    (UserService as jest.MockedClass<typeof UserService>).prototype.listUsers = jest
      .fn()
      .mockImplementation((userIds: string[]) =>
        Promise.resolve(
          userIds.map((userId) => ({ UserId: userId, Email: `${userId}@example.com`, Status: 'Active' })),
        ),
      );
  });

  it('returns every membership to a caller whose UserId claim matches the requested user when the Cognito username differs', async () => {
    const event = createEvent('internal-user-1', {
      'UserId': 'internal-user-1',
      'cognito:username': 'cognito-sub-1',
      'OrganizationAccess': organizationAccessFor([]),
    });

    const result = await handler(event, createContext(), () => {});

    expect(result.statusCode).toBe(200);
    expect(mockQueryByUserId).toHaveBeenCalledWith('internal-user-1');
    expect(organizationIdsOf(result.body)).toEqual(['org-1', 'org-2']);
  });

  it('returns every membership to an org admin asking for themselves when the Cognito username differs', async () => {
    const event = createEvent('internal-user-1', {
      'UserId': 'internal-user-1',
      'cognito:username': 'cognito-sub-1',
      'OrganizationAccess': organizationAccessFor(['org-1']),
    });

    const result = await handler(event, createContext(), () => {});

    expect(result.statusCode).toBe(200);
    expect(organizationIdsOf(result.body)).toEqual(['org-1', 'org-2']);
  });

  it('falls back to the Cognito username when the token has no UserId claim', async () => {
    const event = createEvent('user-1', {
      'cognito:username': 'user-1',
      'OrganizationAccess': organizationAccessFor([]),
    });

    const result = await handler(event, createContext(), () => {});

    expect(result.statusCode).toBe(200);
    expect(organizationIdsOf(result.body)).toEqual(['org-1', 'org-2']);
  });

  it('rejects a non-admin whose Cognito username matches the requested user but whose UserId claim does not', async () => {
    const event = createEvent('other-user', {
      'UserId': 'internal-user-1',
      'cognito:username': 'other-user',
      'OrganizationAccess': organizationAccessFor([]),
    });

    const result = await handler(event, createContext(), () => {});

    expect(result.statusCode).toBe(403);
  });

  it('returns an org admin asking for another user only the memberships in organizations they administer', async () => {
    const event = createEvent('internal-user-1', {
      'UserId': 'admin-1',
      'cognito:username': 'admin-cognito-sub',
      'OrganizationAccess': organizationAccessFor(['org-1']),
    });

    const result = await handler(event, createContext(), () => {});

    expect(result.statusCode).toBe(200);
    expect(organizationIdsOf(result.body)).toEqual(['org-1']);
  });

  it('returns a system admin every membership for any user', async () => {
    const event = createEvent('internal-user-1', {
      'UserId': 'sysadmin-1',
      'cognito:username': 'sysadmin-cognito-sub',
      'cognito:groups': 'SystemAdmin',
      'OrganizationAccess': organizationAccessFor([]),
    });

    const result = await handler(event, createContext(), () => {});

    expect(result.statusCode).toBe(200);
    expect(organizationIdsOf(result.body)).toEqual(['org-1', 'org-2']);
  });
});
