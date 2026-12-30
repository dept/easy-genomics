import { APIGatewayProxyEventBase } from 'aws-lambda';

const REDACTED = '[REDACTED]';
const SECRET_BODY_FIELD = /(Token|ApiKey|Password)$/;

/**
 * Logs the API Gateway event with write-only secrets and the caller's bearer token replaced, so CloudWatch never
 * stores them.
 */
export function logApiGatewayEventWithoutSecrets(event: APIGatewayProxyEventBase<unknown>): void {
  const eventWithoutAuthorization = {
    ...event,
    headers: replaceAuthorizationHeader(event.headers, REDACTED),
    multiValueHeaders: replaceAuthorizationHeader(event.multiValueHeaders, [REDACTED]),
  };
  try {
    const raw = event.body ? (event.isBase64Encoded ? atob(event.body) : event.body) : '{}';
    const body = JSON.parse(raw) as Record<string, unknown>;
    const redacted: Record<string, unknown> = { ...body };
    for (const key of Object.keys(redacted)) {
      if (SECRET_BODY_FIELD.test(key) && redacted[key]) {
        redacted[key] = REDACTED;
      }
    }
    console.log(
      'EVENT: \n' + JSON.stringify({ ...eventWithoutAuthorization, body: JSON.stringify(redacted) }, null, 2),
    );
  } catch {
    console.log('EVENT: \n' + JSON.stringify({ ...eventWithoutAuthorization, body: '[unparseable]' }, null, 2));
  }
}

// API Gateway passes header names through in whatever case the client sent them
function replaceAuthorizationHeader<T>(
  headers: Record<string, T> | null | undefined,
  replacement: T,
): Record<string, T> | null | undefined {
  if (!headers) {
    return headers;
  }
  return Object.fromEntries(
    Object.entries(headers).map(([name, value]) => [
      name,
      name.toLowerCase() === 'authorization' ? replacement : value,
    ]),
  );
}
