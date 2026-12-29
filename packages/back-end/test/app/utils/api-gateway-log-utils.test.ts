import { logApiGatewayEventWithoutSecrets } from '../../../src/app/utils/api-gateway-log-utils';

type LoggedEvent = {
  body: string;
  headers: Record<string, string>;
  multiValueHeaders: Record<string, string[]>;
};

function createEvent(overrides: Record<string, unknown> = {}): any {
  return {
    body: null,
    isBase64Encoded: false,
    httpMethod: 'POST',
    path: '/easy-genomics/user/confirm-user-forgot-password-request',
    headers: {},
    multiValueHeaders: {},
    requestContext: {},
    resource: '',
    queryStringParameters: null,
    multiValueQueryStringParameters: null,
    pathParameters: null,
    stageVariables: null,
    ...overrides,
  };
}

describe('logApiGatewayEventWithoutSecrets', () => {
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
  });

  afterEach(() => {
    logSpy.mockRestore();
  });

  function loggedOutput(): string {
    expect(logSpy).toHaveBeenCalledTimes(1);
    return String(logSpy.mock.calls[0][0]);
  }

  function loggedEvent(): LoggedEvent {
    return JSON.parse(loggedOutput().replace(/^EVENT: \n/, ''));
  }

  it('replaces Password and Token in the body and keeps the other fields', () => {
    logApiGatewayEventWithoutSecrets(
      createEvent({
        body: JSON.stringify({ Token: 'link-token-value', FirstName: 'Ada', Password: 'new-password-value' }),
      }),
    );

    expect(JSON.parse(loggedEvent().body)).toEqual({
      Token: '[REDACTED]',
      FirstName: 'Ada',
      Password: '[REDACTED]',
    });
  });

  it('replaces the Authorization header in both header maps, whatever its case', () => {
    logApiGatewayEventWithoutSecrets(
      createEvent({
        headers: { 'Authorization': 'Bearer header-token-value', 'Content-Type': 'application/json' },
        multiValueHeaders: { 'authorization': ['Bearer header-token-value'], 'Content-Type': ['application/json'] },
      }),
    );

    const event = loggedEvent();
    expect(event.headers).toEqual({ 'Authorization': '[REDACTED]', 'Content-Type': 'application/json' });
    expect(event.multiValueHeaders).toEqual({ 'authorization': ['[REDACTED]'], 'Content-Type': ['application/json'] });
  });

  it('decodes a base64 body before replacing its secret fields', () => {
    const body = JSON.stringify({ Token: 'link-token-value', Password: 'new-password-value' });

    logApiGatewayEventWithoutSecrets(createEvent({ body: btoa(body), isBase64Encoded: true }));

    expect(loggedOutput()).not.toContain('new-password-value');
    expect(JSON.parse(loggedEvent().body)).toEqual({ Token: '[REDACTED]', Password: '[REDACTED]' });
  });

  it('logs an unparseable body as a placeholder, with the Authorization header still replaced', () => {
    logApiGatewayEventWithoutSecrets(
      createEvent({ body: 'not json', headers: { Authorization: 'Bearer header-token-value' } }),
    );

    const event = loggedEvent();
    expect(event.body).toBe('[unparseable]');
    expect(event.headers).toEqual({ Authorization: '[REDACTED]' });
  });

  it('still replaces the laboratory access tokens and API keys', () => {
    logApiGatewayEventWithoutSecrets(
      createEvent({
        body: JSON.stringify({
          Name: 'Lab',
          NextFlowTowerAccessToken: 'seqera-token-value',
          HealthOmicsLlmApiKey: 'llm-key-value',
        }),
      }),
    );

    expect(JSON.parse(loggedEvent().body)).toEqual({
      Name: 'Lab',
      NextFlowTowerAccessToken: '[REDACTED]',
      HealthOmicsLlmApiKey: '[REDACTED]',
    });
  });

  it('leaves the event it was given unchanged', () => {
    const event = createEvent({
      body: JSON.stringify({ Token: 'link-token-value', Password: 'new-password-value' }),
      headers: { Authorization: 'Bearer header-token-value' },
      multiValueHeaders: { Authorization: ['Bearer header-token-value'] },
    });
    const original = structuredClone(event);

    logApiGatewayEventWithoutSecrets(event);

    expect(event).toEqual(original);
  });
});
