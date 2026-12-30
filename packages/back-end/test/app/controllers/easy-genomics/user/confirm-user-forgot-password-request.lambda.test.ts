import { createHmac } from 'crypto';
import { Context } from 'aws-lambda';

const mockDecrypt = jest.fn();
jest.mock('@aws-crypto/client-node', () => ({
  buildClient: jest.fn(() => ({ decrypt: (...args: unknown[]) => mockDecrypt(...args) })),
  CommitmentPolicy: { FORBID_ENCRYPT_ALLOW_DECRYPT: 'FORBID_ENCRYPT_ALLOW_DECRYPT' },
  KmsKeyringNode: jest.fn(),
}));

const mockAdminGetUser = jest.fn();
const mockConfirmForgotPassword = jest.fn();
jest.mock('../../../../../src/app/services/cognito-idp-service', () => ({
  CognitoIdpService: jest.fn().mockImplementation(() => ({
    adminGetUser: mockAdminGetUser,
    confirmForgotPassword: mockConfirmForgotPassword,
  })),
}));

const mockQueryByEmail = jest.fn();
jest.mock('../../../../../src/app/services/easy-genomics/user-service', () => ({
  UserService: jest.fn().mockImplementation(() => ({
    queryByEmail: mockQueryByEmail,
  })),
}));

const mockVerifyJwt = jest.fn();
jest.mock('../../../../../src/app/utils/jwt-utils', () => ({
  verifyJwt: (...args: unknown[]) => mockVerifyJwt(...args),
}));

import { handler } from '../../../../../src/app/controllers/easy-genomics/user/confirm-user-forgot-password-request.lambda';

const JWT_SECRET_KEY = 'test-jwt-secret';
const REQUEST_TOKEN = 'reset-link-token-value';
const REQUEST_PASSWORD = 'chosen-password-value';
const HEADER_TOKEN = 'session-header-token-value';
const USER = { UserId: 'user-123', Email: 'user@example.com', Status: 'Active' };
const ENCRYPTED_CODE = btoa('encrypted-code');
const CREATED_AT = 1766400000;

function createEvent(): any {
  return {
    body: JSON.stringify({ Token: REQUEST_TOKEN, Password: REQUEST_PASSWORD }),
    isBase64Encoded: false,
    httpMethod: 'POST',
    path: '/easy-genomics/user/confirm-user-forgot-password-request',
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

describe('confirm-user-forgot-password-request.lambda', () => {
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

    mockVerifyJwt.mockReturnValue({
      RequestType: 'UserForgotPassword',
      Email: USER.Email,
      CreatedAt: CREATED_AT,
      Code: ENCRYPTED_CODE,
      Verification: createHmac('sha256', JWT_SECRET_KEY + CREATED_AT)
        .update(USER.UserId + ENCRYPTED_CODE)
        .digest('hex'),
    });
    mockQueryByEmail.mockResolvedValue([USER]);
    mockAdminGetUser.mockResolvedValue({ $metadata: { httpStatusCode: 200 }, Enabled: true });
    mockDecrypt.mockResolvedValue({ plaintext: Buffer.from('123456') });
    mockConfirmForgotPassword.mockResolvedValue({});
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

  it('sets the password from the request body', async () => {
    const result = await handler(createEvent(), {} as Context, () => {});

    expect(result.statusCode).toBe(200);
    expect(mockVerifyJwt).toHaveBeenCalledWith(REQUEST_TOKEN, JWT_SECRET_KEY);
    expect(mockConfirmForgotPassword).toHaveBeenCalledWith(
      process.env.COGNITO_USER_POOL_CLIENT_ID,
      USER.UserId,
      REQUEST_PASSWORD,
      '123456',
    );
  });
});
