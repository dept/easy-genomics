import { Context } from 'aws-lambda';

jest.mock('@aws-crypto/client-node', () => ({
  buildClient: jest.fn(() => ({ decrypt: jest.fn() })),
  CommitmentPolicy: { FORBID_ENCRYPT_ALLOW_DECRYPT: 'FORBID_ENCRYPT_ALLOW_DECRYPT' },
  KmsKeyringNode: jest.fn(),
}));
jest.mock('../../../../../src/app/services/cognito-idp-service', () => ({
  CognitoIdpService: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../../../src/app/services/easy-genomics/organization-user-service', () => ({
  OrganizationUserService: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../../../src/app/services/easy-genomics/platform-user-service', () => ({
  PlatformUserService: jest.fn().mockImplementation(() => ({})),
}));
jest.mock('../../../../../src/app/services/easy-genomics/user-service', () => ({
  UserService: jest.fn().mockImplementation(() => ({})),
}));

const mockVerifyJwt = jest.fn();
jest.mock('../../../../../src/app/utils/jwt-utils', () => ({
  verifyJwt: (...args: unknown[]) => mockVerifyJwt(...args),
}));

import { handler } from '../../../../../src/app/controllers/easy-genomics/user/confirm-user-invitation-request.lambda';

const JWT_SECRET_KEY = 'test-jwt-secret';
const REQUEST_TOKEN = 'invitation-link-token-value';
const REQUEST_PASSWORD = 'chosen-password-value';
const HEADER_TOKEN = 'session-header-token-value';

function createEvent(): any {
  return {
    body: JSON.stringify({ Token: REQUEST_TOKEN, FirstName: 'Ada', LastName: 'Lovelace', Password: REQUEST_PASSWORD }),
    isBase64Encoded: false,
    httpMethod: 'POST',
    path: '/easy-genomics/user/confirm-user-invitation-request',
    headers: { Authorization: `Bearer ${HEADER_TOKEN}` },
    multiValueHeaders: { Authorization: [`Bearer ${HEADER_TOKEN}`] },
    requestContext: {},
    resource: '',
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
  };
}

describe('confirm-user-invitation-request.lambda', () => {
  const consoleSpies: jest.SpyInstance[] = [];

  function loggedText(): string {
    return consoleSpies
      .flatMap((spy) => spy.mock.calls.flat())
      .map((arg) => (typeof arg === 'string' ? arg : (JSON.stringify(arg) ?? String(arg))))
      .join('\n');
  }

  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET_KEY = JWT_SECRET_KEY;
    consoleSpies.push(
      ...(['log', 'info', 'warn', 'error'] as const).map((method) =>
        jest.spyOn(console, method).mockImplementation(() => {}),
      ),
    );
    mockVerifyJwt.mockImplementation(() => {
      throw new Error('invalid signature');
    });
  });

  afterEach(() => {
    consoleSpies.splice(0).forEach((spy) => spy.mockRestore());
  });

  it('logs neither the chosen password, the link token nor the Authorization header', async () => {
    await handler(createEvent(), {} as Context, () => {});

    const logged = loggedText();
    expect(logged).toContain('EVENT:');
    expect(logged).not.toContain(REQUEST_PASSWORD);
    expect(logged).not.toContain(REQUEST_TOKEN);
    expect(logged).not.toContain(HEADER_TOKEN);
  });

  it('checks the link token from the request body', async () => {
    await handler(createEvent(), {} as Context, () => {});

    expect(mockVerifyJwt).toHaveBeenCalledWith(REQUEST_TOKEN, JWT_SECRET_KEY);
  });
});
