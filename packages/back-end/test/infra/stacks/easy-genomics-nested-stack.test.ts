import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { SqsEventSource } from 'aws-cdk-lib/aws-lambda-event-sources';
import { IamConstruct } from '../../../src/infra/constructs/iam-construct';
import { LambdaConstruct } from '../../../src/infra/constructs/lambda-construct';
import { SesConstruct } from '../../../src/infra/constructs/ses-construct';
import { SqsConstruct } from '../../../src/infra/constructs/sqs-construct';
import { EasyGenomicsNestedStack } from '../../../src/infra/stacks/easy-genomics-nested-stack';

jest.mock('aws-cdk-lib/aws-lambda-event-sources', () => ({
  SqsEventSource: jest.fn().mockImplementation(() => ({})),
  SqsDlq: jest.fn().mockImplementation(() => ({})),
  DynamoEventSource: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('../../../src/infra/constructs/iam-construct', () => ({
  IamConstruct: jest.fn().mockImplementation(() => {
    const policyStatements = new Map<string, unknown[]>();
    return {
      policyStatements,
      // Mirror production Map.set semantics so callers that merge via .get() + set are testable.
      addPolicyStatements: jest.fn((name: string, statements: unknown[]) => {
        policyStatements.set(name, statements);
      }),
      getPolicyStatements: jest.fn((name: string) => policyStatements.get(name) ?? []),
    };
  }),
}));

jest.mock('../../../src/infra/constructs/lambda-construct', () => ({
  LambdaConstruct: jest.fn().mockImplementation(() => ({
    lambdaFunctions: new Map<string, unknown>(),
    logGroupNames: [],
  })),
}));

jest.mock('../../../src/infra/constructs/ses-construct', () => ({
  SesConstruct: jest.fn().mockImplementation(() => ({})),
}));

jest.mock('../../../src/infra/constructs/sqs-construct', () => ({
  SqsConstruct: jest.fn().mockImplementation(() => ({
    sqsQueues: new Map<string, any>([
      ['organization-management-queue', { queueUrl: 'https://sqs/org', queueArn: 'arn:aws:sqs:org' }],
      ['laboratory-management-queue', { queueUrl: 'https://sqs/lab', queueArn: 'arn:aws:sqs:lab' }],
      ['user-management-queue', { queueUrl: 'https://sqs/user', queueArn: 'arn:aws:sqs:user' }],
      ['laboratory-run-update-queue', { queueUrl: 'https://sqs/run', queueArn: 'arn:aws:sqs:run' }],
      ['laboratory-run-notification-queue', { queueUrl: 'https://sqs/run-notify', queueArn: 'arn:aws:sqs:run-notify' }],
      ['user-invite-queue', { queueUrl: 'https://sqs/invite', queueArn: 'arn:aws:sqs:invite' }],
      [
        'laboratory-run-failure-classification-queue',
        { queueUrl: 'https://sqs/classify', queueArn: 'arn:aws:sqs:classify' },
      ],
      ['folder-download-queue', { queueUrl: 'https://sqs/folder', queueArn: 'arn:aws:sqs:folder' }],
      ['laboratory-storage-removal-queue', { queueUrl: 'https://sqs/storage-rm', queueArn: 'arn:aws:sqs:storage-rm' }],
      [
        'laboratory-storage-protection-queue',
        { queueUrl: 'https://sqs/storage-protect', queueArn: 'arn:aws:sqs:storage-protect' },
      ],
      ['run-export-queue', { queueUrl: 'https://sqs/export', queueArn: 'arn:aws:sqs:export' }],
      ['key-output-delivery-queue', { queueUrl: 'https://sqs/deliver', queueArn: 'arn:aws:sqs:deliver' }],
    ]),
  })),
}));

describe('EasyGenomicsNestedStack environment wiring', () => {
  // Tables live on the parent `EasyGenomicsApiStack` and are injected via
  // props (see that stack's JSDoc for the rationale tied to `cdk import`).
  // The wiring tests below don't exercise table identity, but the nested stack
  // does require `laboratory-run-table` for the DynamoDB-stream event source it
  // wires up; we inject a minimal fake here that satisfies the surface area used
  // (DynamoEventSource calls `tableStreamArn` / `grantStreamRead`).
  const createProps = () =>
    ({
      env: { account: '123456789012', region: 'us-west-2' },
      constructNamespace: 'eg',
      envName: 'sandbox',
      envType: 'dev',
      appDomainName: 'example.com',
      awsHostedZoneId: 'Z12345',
      namePrefix: 'easy-genomics',
      jwtSecretKey: 'secret',
      sysAdminEmail: 'sysadmin@example.com',
      sysAdminPassword: 'Password!123',
      seqeraApiBaseUrl: 'https://seqera.example.com',
      cognitoIdpKmsKey: { keyArn: 'arn:aws:kms:us-west-2:123456789012:key/abc', keyId: 'abc' } as any,
      userPool: { userPoolId: 'pool-id' } as any,
      userPoolClient: { userPoolClientId: 'client-id' } as any,
      dynamoDBTables: new Map<string, any>([
        [
          'easy-genomics-laboratory-run-table',
          {
            tableName: 'easy-genomics-laboratory-run-table',
            tableArn: 'arn:aws:dynamodb:us-west-2:123456789012:table/easy-genomics-laboratory-run-table',
            tableStreamArn:
              'arn:aws:dynamodb:us-west-2:123456789012:table/easy-genomics-laboratory-run-table/stream/2026-01-01T00:00:00.000',
            grantStreamRead: jest.fn(),
          },
        ],
      ]),
    }) as any;

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('passes ENV_NAME to lambda common environment', () => {
    const app = new App();

    const parentStack = new Stack(app, 'parent-stack');

    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];

    expect(lambdaProps.environment.ENV_TYPE).toBe('dev');
    expect(lambdaProps.environment.ENV_NAME).toBe('sandbox');
  });

  it('leaves the usage controllers to the usage nested stack', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');

    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaProps = (LambdaConstruct as unknown as jest.Mock).mock.calls[0][2];
    expect(lambdaProps.excludeDirs).toEqual(['usage']);
  });

  it('passes the org-email-assets CloudFront domain to lambda common environment', () => {
    // Common, not per-lambda: default-email-branding.ts is reached from four different senders
    // (notification-service, user-invite-service, process-custom-email-sender and
    // request-organization-branding-test-email), so a per-lambda variable would render
    // https://undefined/... in whichever one was missed.
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');

    const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];

    // A bare Token.isUnresolved() check can't tell this value apart from the bucket's own
    // bucketDomainName/bucketRegionalDomainName, which are also unresolved tokens on the same
    // construct and would silently point email images back at the private S3 bucket. Pin the
    // token to the CloudFront distribution's own logical id instead.
    const template = Template.fromStack(nestedStack);
    const distributions = template.findResources('AWS::CloudFront::Distribution');
    const distributionLogicalIds = Object.keys(distributions);
    expect(distributionLogicalIds).toHaveLength(1);
    const [distributionLogicalId] = distributionLogicalIds;

    expect(nestedStack.resolve(lambdaProps.environment.ORG_EMAIL_ASSETS_CDN_DOMAIN)).toEqual({
      'Fn::GetAtt': [distributionLogicalId, 'DomainName'],
    });
    // Guards against the common env being replaced rather than extended.
    expect(lambdaProps.environment.NAME_PREFIX).toBe('easy-genomics');
  });

  it('names the org-email-assets bucket after the account and name prefix', () => {
    // S3 names are global: a name built only from namePrefix collides with any other account that
    // deploys the same envType/envName.
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    Template.fromStack(nestedStack).hasResourceProperties('AWS::S3::Bucket', {
      BucketName: '123456789012-easy-genomics-org-email-assets-bucket',
    });
  });

  it('refuses a name prefix that makes the org-email-assets bucket name longer than 63 characters', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    const namePrefix = 'x'.repeat(30);
    const baseProps = createProps();
    // The stack looks up `${namePrefix}-laboratory-run-table` before it builds the bucket, so re-key
    // the injected table or the test throws on the missing table instead of the bucket name.
    const props = {
      ...baseProps,
      namePrefix,
      dynamoDBTables: new Map([
        [`${namePrefix}-laboratory-run-table`, baseProps.dynamoDBTables.get('easy-genomics-laboratory-run-table')],
      ]),
    };

    expect(() => new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', props)).toThrow(
      `S3 Bucket Name: "123456789012-${namePrefix}-org-email-assets-bucket" is too long`,
    );
  });

  it('wires invitation lambda env with required cognito and jwt values', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const inviteConfig = lambdaProps.lambdaFunctionsResources['/easy-genomics/user/create-user-invitation-request'];

    expect(inviteConfig.environment.COGNITO_USER_POOL_ID).toBe('pool-id');
    expect(inviteConfig.environment.COGNITO_USER_POOL_CLIENT_ID).toBe('client-id');
    expect(inviteConfig.environment.JWT_SECRET_KEY).toBe('secret');
  });

  it('creates SES construct with envType and envName', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const sesConstructMock = SesConstruct as unknown as jest.Mock;
    const sesProps = sesConstructMock.mock.calls[0][2];
    expect(sesProps.envType).toBe('dev');
    expect(sesProps.envName).toBe('sandbox');
  });

  it('wires the notification queue with a dead-letter queue', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const sqsConstructMock = SqsConstruct as unknown as jest.Mock;
    const sqsProps = sqsConstructMock.mock.calls[0][2];
    const notificationQueueConfig = sqsProps.queues['laboratory-run-notification-queue'];

    expect(notificationQueueConfig.fifo).toBe(true);
    expect(notificationQueueConfig.deadLetterQueue).toBeDefined();
    expect(notificationQueueConfig.deadLetterQueue.maxReceiveCount).toBe(3);
  });

  it('gives the run status update queue a FIFO dead-letter queue and reports batch item failures', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const sqsProps = (SqsConstruct as unknown as jest.Mock).mock.calls[0][2];
    const updateQueueConfig = sqsProps.queues['laboratory-run-update-queue'];
    expect(updateQueueConfig.deadLetterQueue.maxReceiveCount).toBe(3);
    expect(updateQueueConfig.deadLetterQueue.queue).toBe(nestedStack.laboratoryRunUpdateDlq);
    Template.fromStack(nestedStack).hasResourceProperties('AWS::SQS::Queue', {
      QueueName: 'easy-genomics-laboratory-run-update-dlq.fifo',
      FifoQueue: true,
      MessageRetentionPeriod: 14 * 24 * 60 * 60,
    });

    const updateQueue = (SqsConstruct as unknown as jest.Mock).mock.results[0].value.sqsQueues.get(
      'laboratory-run-update-queue',
    );
    const updateQueueEventSources = (SqsEventSource as unknown as jest.Mock).mock.calls.filter(
      ([queue]) => queue === updateQueue,
    );
    expect(updateQueueEventSources).toEqual([[updateQueue, { batchSize: 5, reportBatchItemFailures: true }]]);
  });

  it('wires the new notification queue URL into the existing process-update-laboratory-run lambda', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const triggerConfig =
      lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-update-laboratory-run'];

    expect(triggerConfig.environment.SQS_LABORATORY_RUN_NOTIFICATION_QUEUE_URL).toBe('https://sqs/run-notify');
  });

  it.each([
    [undefined, 'true'],
    [{ enabled: true }, 'true'],
    [{ enabled: false }, 'false'],
  ])('tells cost capture whether the rate refresh is on (%j)', (healthomicsRatesRefresh, expected) => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', {
      ...createProps(),
      healthomicsRatesRefresh,
    });

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[lambdaConstructMock.mock.calls.length - 1][2];
    const captureConfig =
      lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-update-laboratory-run'];

    expect(captureConfig.environment.HEALTHOMICS_RATES_REFRESH_ENABLED).toBe(expected);
  });

  it('wires the run-export queue into the request and process lambdas', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const requestConfig = lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/request-run-export-job'];
    const processConfig = lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-run-export-job'];

    expect(requestConfig.environment.SQS_RUN_EXPORT_QUEUE_URL).toBe('https://sqs/export');
    expect(processConfig.timeoutSeconds).toBe(900);
    expect(processConfig.events).toHaveLength(1);

    const sqsConstructMock = SqsConstruct as unknown as jest.Mock;
    const sqsProps = sqsConstructMock.mock.calls[0][2];
    expect(sqsProps.queues['run-export-queue'].deadLetterQueue).toBeDefined();
    expect(sqsProps.queues['run-export-queue'].deadLetterQueue.maxReceiveCount).toBe(3);
  });

  it('wires key-output delivery into the status update and the copy worker', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const updateConfig =
      lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-update-laboratory-run'];
    const processConfig =
      lambdaProps.lambdaFunctionsResources['/easy-genomics/workflow-key-outputs/process-deliver-workflow-key-outputs'];

    expect(updateConfig.environment.SQS_KEY_OUTPUT_DELIVERY_QUEUE_URL).toBe('https://sqs/deliver');
    expect(processConfig.timeoutSeconds).toBe(900);
    expect(processConfig.events).toHaveLength(1);

    const sqsConstructMock = SqsConstruct as unknown as jest.Mock;
    const sqsProps = sqsConstructMock.mock.calls[0][2];
    expect(sqsProps.queues['key-output-delivery-queue'].deadLetterQueue.maxReceiveCount).toBe(3);

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;
    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/workflow-key-outputs/process-deliver-workflow-key-outputs',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:GetObject', 's3:PutObject', 's3:AbortMultipartUpload']),
        }),
      ]),
    );
  });

  it('lets request-run-key-output-delivery record the send on the run and queue it', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const route = '/easy-genomics/workflow-key-outputs/request-run-key-output-delivery';
    const lambdaProps = (LambdaConstruct as unknown as jest.Mock).mock.calls[0][2];
    expect(lambdaProps.lambdaFunctionsResources[route].environment.SQS_KEY_OUTPUT_DELIVERY_QUEUE_URL).toBe(
      'https://sqs/deliver',
    );

    const iamInstance = (IamConstruct as unknown as jest.Mock).mock.results[0].value;
    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      route,
      expect.arrayContaining([
        expect.objectContaining({
          resources: [expect.stringMatching(/-laboratory-run-table$/)],
          actions: ['dynamodb:GetItem', 'dynamodb:UpdateItem'],
        }),
        expect.objectContaining({ actions: ['dynamodb:GetItem'] }),
        expect.objectContaining({ actions: ['sqs:SendMessage'] }),
      ]),
    );
  });

  it('lets the run status update read the stored HealthOmics rates', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamInstance = (IamConstruct as unknown as jest.Mock).mock.results[0].value;
    const statements = iamInstance
      .getPolicyStatements('/easy-genomics/laboratory/run/process-update-laboratory-run')
      .map((statement: any) => statement.toStatementJson());

    expect(statements).toContainEqual({
      Effect: 'Allow',
      Action: 'ssm:GetParameter',
      Resource: 'arn:aws:ssm:us-west-2:123456789012:parameter/easy-genomics/healthomics-rates/current',
    });
  });

  it('lets the status update publish to the run-cost capture queue in the usage stack', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const updateConfig =
      lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-update-laboratory-run'];
    expect(updateConfig.environment.SQS_RUN_COST_CAPTURE_QUEUE_URL).toBe(
      'https://sqs.us-west-2.amazonaws.com/123456789012/easy-genomics-run-cost-capture-queue.fifo',
    );

    const iamInstance = (IamConstruct as unknown as jest.Mock).mock.results[0].value;
    const statements = iamInstance
      .getPolicyStatements('/easy-genomics/laboratory/run/process-update-laboratory-run')
      .map((statement: any) => statement.toStatementJson());
    expect(statements).toContainEqual({
      Effect: 'Allow',
      Action: 'sqs:SendMessage',
      Resource: 'arn:aws:sqs:us-west-2:123456789012:easy-genomics-run-cost-capture-queue.fifo',
    });
  });

  it('adds IAM policy statements for run-export routes', async () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/run/request-run-export-job-status',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:GetObject', 's3:DeleteObject']),
        }),
      ]),
    );
    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/run/request-run-export-job',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:PutObject', 's3:GetObject', 's3:DeleteObject']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['sqs:SendMessage']),
        }),
      ]),
    );
    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/run/process-run-export-job',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:GetObject', 's3:PutObject', 's3:AbortMultipartUpload']),
        }),
      ]),
    );
    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/run/request-run-export-preview',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query']),
        }),
      ]),
    );
  });

  it('adds IAM policy statements for top-level bucket objects endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/file/request-top-level-bucket-objects',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:ListBucket']),
        }),
      ]),
    );
  });

  it('adds IAM policy statements for create-organization-logo-upload-request endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/organization/create-organization-logo-upload-request',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:PutObject']),
        }),
      ]),
    );
  });

  it('adds IAM policy statements for request-organization-branding-test-email endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/organization/request-organization-branding-test-email',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['ses:SendTemplatedEmail']),
        }),
      ]),
    );
  });

  it('adds IAM policy statements for process-notify-laboratory-run-completion endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/run/process-notify-laboratory-run-completion',
      expect.arrayContaining([
        expect.objectContaining({
          resources: expect.arrayContaining([expect.stringContaining('organization-table')]),
          actions: expect.arrayContaining(['dynamodb:GetItem']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['ses:SendTemplatedEmail']),
        }),
      ]),
    );
  });

  it('adds IAM policy statements for request-unlinked-bucket-objects endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/data-collections/request-unlinked-bucket-objects',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:GetItem']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:ListBucket']),
        }),
      ]),
    );
  });

  it('grants create-bulk-samples the IAM actions an S3 CopyObject needs', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/data-collections/create-bulk-samples',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining([
            's3:GetObject',
            's3:GetObjectTagging',
            's3:PutObject',
            's3:PutObjectTagging',
          ]),
        }),
      ]),
    );

    const bulkSamplesActions = iamInstance.addPolicyStatements.mock.calls
      .filter(([route]: [string]) => route === '/easy-genomics/data-collections/create-bulk-samples')
      .flatMap(([, statements]: [string, { actions?: string[] }[]]) => statements.flatMap((s) => s.actions ?? []));
    expect(bulkSamplesActions).not.toContain('s3:CopyObject');
    expect(bulkSamplesActions).not.toContain('s3:HeadObject');
  });

  it('adds IAM policy statements for create-sample endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/data-collections/create-sample',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:GetItem']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:ListBucket']),
        }),
      ]),
    );
  });

  it('grants delete-sample DynamoDB access on the laboratory data tagging table', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/data-collections/delete-sample',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:DeleteItem', 'dynamodb:GetItem', 'dynamodb:Query']),
          resources: expect.arrayContaining([expect.stringContaining('laboratory-data-tagging-table')]),
        }),
      ]),
    );
  });

  // The review step records its blocks: a Get skips a block already recorded, then the event Put and the
  // day's count Update are one transaction.
  it.each([
    ['dynamodb:GetItem', 'arn:aws:dynamodb:us-west-2:123456789012:table/easy-genomics-run-limit-event-table'],
    ['dynamodb:PutItem', 'arn:aws:dynamodb:us-west-2:123456789012:table/easy-genomics-run-limit-event-table'],
    ['dynamodb:UpdateItem', 'arn:aws:dynamodb:us-west-2:123456789012:table/easy-genomics-usage-daily-total-table'],
  ])('grants request-estimate-run-cost %s on %s', (action, resource) => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamInstance = (IamConstruct as unknown as jest.Mock).mock.results[0].value;
    const granted = iamInstance
      .getPolicyStatements('/easy-genomics/laboratory/run/request-estimate-run-cost')
      .filter((statement: any) => statement.actions.includes(action))
      .flatMap((statement: any) => statement.resources);

    expect(granted).toEqual([resource]);
  });

  it('adds omics:GetConfiguration IAM policy for create-laboratory endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/create-laboratory',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['omics:GetConfiguration']),
        }),
      ]),
    );
  });

  it('adds omics:GetConfiguration IAM policy for update-laboratory endpoint', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/update-laboratory',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['omics:GetConfiguration']),
        }),
      ]),
    );
  });

  it('appends laboratory-s3-access IAM without replacing update-laboratory base policies', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;
    const updateLaboratoryPolicies = iamInstance.policyStatements.get('/easy-genomics/laboratory/update-laboratory');

    expect(updateLaboratoryPolicies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query', 'dynamodb:PutItem']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['ssm:GetParameter', 'ssm:PutParameter']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:PutItem', 'dynamodb:DeleteItem', 'dynamodb:Query']),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:ListAllMyBuckets', 's3:GetBucketTagging']),
        }),
      ]),
    );
  });

  it('grants create-laboratory PutItem on laboratory-s3-access-table', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/create-laboratory',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:PutItem']),
          resources: expect.arrayContaining([expect.stringContaining('laboratory-s3-access-table')]),
        }),
      ]),
    );
  });

  it('grants edit-s3-access-batch Query, UpdateItem and Scan on laboratory-table', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;
    const policies = iamInstance.policyStatements.get('/easy-genomics/organization/s3-access/edit-s3-access-batch');

    expect(policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query', 'dynamodb:UpdateItem', 'dynamodb:Scan']),
          resources: expect.arrayContaining([expect.stringContaining('laboratory-table')]),
        }),
      ]),
    );
  });

  // LaboratoryService.update writes attributes in place so it never rewrites RunLimits.
  it('grants update-laboratory UpdateItem, not PutItem, on laboratory-table', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;
    const policies = iamInstance.policyStatements.get('/easy-genomics/laboratory/update-laboratory');
    const laboratoryTableStatement = policies.find((policy: { resources: string[] }) =>
      policy.resources.some((resource) => resource.endsWith('-laboratory-table')),
    );

    expect(laboratoryTableStatement.actions).toEqual(['dynamodb:Query', 'dynamodb:UpdateItem']);
  });

  it('grants edit-s3-access-batch Query on laboratory-s3-access-table, which non-admin saves read', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;
    const policies = iamInstance.policyStatements.get('/easy-genomics/organization/s3-access/edit-s3-access-batch');

    expect(policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query']),
          resources: expect.arrayContaining([expect.stringContaining('laboratory-s3-access-table')]),
        }),
      ]),
    );
  });

  it('appends GetBucketTagging and s3-access Query to enforcement routes', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    for (const route of [
      '/easy-genomics/file/request-list-bucket-objects',
      '/easy-genomics/file/request-file-download-url',
      '/easy-genomics/data-collections/edit-batch',
      '/easy-genomics/upload/create-file-upload-request',
    ]) {
      const policies = iamInstance.policyStatements.get(route);
      expect(policies).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actions: expect.arrayContaining(['dynamodb:Query']),
            resources: expect.arrayContaining([expect.stringContaining('laboratory-s3-access-table')]),
          }),
          expect.objectContaining({
            actions: expect.arrayContaining(['s3:GetBucketTagging']),
          }),
        ]),
      );
    }
  });

  it('grants create-laboratory-run the S3 access check it runs when recording sample run usage', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    const policies = iamInstance.policyStatements.get('/easy-genomics/laboratory/run/create-laboratory-run');
    expect(policies).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['dynamodb:Query']),
          resources: expect.arrayContaining([expect.stringContaining('laboratory-s3-access-table')]),
        }),
        expect.objectContaining({
          actions: expect.arrayContaining(['s3:GetBucketTagging']),
        }),
        expect.objectContaining({
          resources: expect.arrayContaining([expect.stringContaining('data-tagging-table')]),
        }),
      ]),
    );
  });

  it('adds sqs:SendMessage IAM policy for process-poll-active-runs to re-enqueue status checks', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const iamConstructMock = IamConstruct as unknown as jest.Mock;
    const iamInstance = iamConstructMock.mock.results[0].value;

    expect(iamInstance.addPolicyStatements).toHaveBeenCalledWith(
      '/easy-genomics/laboratory/run/process-poll-active-runs',
      expect.arrayContaining([
        expect.objectContaining({
          actions: expect.arrayContaining(['sqs:SendMessage']),
        }),
      ]),
    );
  });

  it('schedules the active-run poller on a 2-minute interval', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const pollerConfig = lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-poll-active-runs'];

    expect(pollerConfig).toBeDefined();
    expect(pollerConfig.environment.SQS_LABORATORY_RUN_UPDATE_QUEUE_URL).toBe('https://sqs/run');
    expect(pollerConfig.callbacks).toHaveLength(1);
  });

  it('wires the notification sender to the notification queue', () => {
    const app = new App();
    const parentStack = new Stack(app, 'parent-stack');
    new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

    const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
    const lambdaProps = lambdaConstructMock.mock.calls[0][2];
    const senderConfig =
      lambdaProps.lambdaFunctionsResources['/easy-genomics/laboratory/run/process-notify-laboratory-run-completion'];

    expect(senderConfig).toBeDefined();
    expect(senderConfig.events).toHaveLength(1);
  });
  describe('expired laboratory data retention sweep', () => {
    const SWEEP_ROUTE = '/easy-genomics/data-collections/process-expired-laboratory-data';

    /** Resolves a policy statement to plain JSON so actions/resources can be asserted directly. */
    const statementsFor = (nestedStack: any, route: string) => {
      const iamMock = IamConstruct as unknown as jest.Mock;
      const iam = iamMock.mock.results[0].value;
      return (iam.getPolicyStatements(route) as any[]).map((statement) =>
        nestedStack.resolve(statement.toStatementJson()),
      );
    };

    const sweepConfig = () => {
      const lambdaConstructMock = LambdaConstruct as unknown as jest.Mock;
      return lambdaConstructMock.mock.calls[0][2].lambdaFunctionsResources[SWEEP_ROUTE];
    };

    it('enables both output deletion and orphan reconciliation on deploy', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      expect(sweepConfig().environment.OUTPUT_DELETION_ENABLED).toBe('true');
      expect(sweepConfig().environment.ORPHAN_RECONCILIATION_ENABLED).toBe('true');
    });

    it('pins the orphan scan budget rather than relying on the code default', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      expect(sweepConfig().environment.MAX_ORPHAN_FOLDERS_PER_LAB_SWEEP).toBe('100');
    });

    it('runs on a daily schedule', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      expect(sweepConfig().callbacks).toHaveLength(1);
    });

    it('grants s3:ListBucket at the bucket ARN, without which the delete path is a silent no-op', () => {
      // Listing failures are caught and counted, not thrown, so a missing grant would look healthy.
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      const statements = statementsFor(nestedStack, SWEEP_ROUTE);
      const listBucket = statements.find(
        (s) => (s.Action as string[])?.includes?.('s3:ListBucket') || s.Action === 's3:ListBucket',
      );

      expect(listBucket).toBeDefined();
      expect(listBucket.Resource).toBe('arn:aws:s3:::*');
    });

    it('grants dynamodb:Query on the run table so the live-run fence can be evaluated', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      const statements = statementsFor(nestedStack, SWEEP_ROUTE);
      const runTableQuery = statements.find((s) =>
        JSON.stringify(s.Resource).includes('easy-genomics-laboratory-run-table'),
      );

      expect(runTableQuery).toBeDefined();
      expect(runTableQuery.Action).toEqual(
        expect.arrayContaining(['dynamodb:Query', 'dynamodb:GetItem', 'dynamodb:UpdateItem']),
      );
    });

    it('grants request-list-file-tags dynamodb:Query on the run table so stale usages can be hidden', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      const statements = statementsFor(nestedStack, '/easy-genomics/data-collections/request-list-file-tags');
      const runTableQuery = statements.find((s) =>
        JSON.stringify(s.Resource).includes('easy-genomics-laboratory-run-table'),
      );

      expect(runTableQuery).toBeDefined();
      expect(runTableQuery.Action).toBe('dynamodb:Query');
    });

    it('grants the stream lambda dynamodb:PutItem so it can record RUNOUTPUT# markers', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      const statements = statementsFor(nestedStack, '/easy-genomics/laboratory/run/process-laboratory-run-stream');
      const taggingWrite = statements.find((s) => (s.Action as string[])?.includes?.('dynamodb:PutItem'));

      expect(taggingWrite).toBeDefined();
      expect(JSON.stringify(taggingWrite.Resource)).toContain('laboratory-data-tagging-table');
    });

    it('grants the sweep GetBucketLocation and pricing:GetProducts for the nightly storage snapshot', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      const statements = statementsFor(nestedStack, SWEEP_ROUTE);

      expect(statements).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: expect.arrayContaining(['s3:ListBucket', 's3:GetBucketLocation']),
            Resource: 'arn:aws:s3:::*',
          }),
          expect.objectContaining({ Action: 'pricing:GetProducts', Resource: '*' }),
        ]),
      );
    });
  });

  describe('lab and organization storage routes', () => {
    const LAB_STORAGE_INVENTORY_ROUTES = [
      '/easy-genomics/laboratory/storage/list-laboratory-storage',
      '/easy-genomics/laboratory/storage/request-laboratory-storage-scan',
      '/easy-genomics/laboratory/storage/process-edit-laboratory-storage-protection',
      '/easy-genomics/laboratory/storage/process-remove-laboratory-storage-items',
    ];

    const statementsFor = (nestedStack: any, route: string) => {
      const iamMock = IamConstruct as unknown as jest.Mock;
      const iam = iamMock.mock.results[0].value;
      return (iam.getPolicyStatements(route) as any[]).map((statement) =>
        nestedStack.resolve(statement.toStatementJson()),
      );
    };

    it('grants every inventory lab storage route what rebuilding the inventory needs', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      for (const route of LAB_STORAGE_INVENTORY_ROUTES) {
        const statements = statementsFor(nestedStack, route);
        expect(statements).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              Action: 'dynamodb:GetItem',
              Resource: expect.stringContaining('easy-genomics-laboratory-table'),
            }),
            expect.objectContaining({
              Action: 'dynamodb:Query',
              Resource: expect.arrayContaining([expect.stringContaining('easy-genomics-laboratory-run-table')]),
            }),
            expect.objectContaining({
              Action: expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:Query']),
              Resource: expect.arrayContaining([expect.stringContaining('laboratory-data-tagging-table')]),
            }),
            expect.objectContaining({
              Action: expect.arrayContaining(['s3:ListBucket', 's3:GetBucketLocation']),
              Resource: 'arn:aws:s3:::*',
            }),
            expect.objectContaining({ Action: 'pricing:GetProducts', Resource: '*' }),
          ]),
        );
      }
    });

    it('grants s3:DeleteObject only to process-remove-laboratory-storage-items', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      for (const route of [
        ...LAB_STORAGE_INVENTORY_ROUTES,
        '/easy-genomics/laboratory/storage/remove-laboratory-storage-items',
      ]) {
        const deleteGrant = statementsFor(nestedStack, route).find((s) => s.Action === 's3:DeleteObject');
        if (route.endsWith('process-remove-laboratory-storage-items')) {
          expect(deleteGrant).toEqual(expect.objectContaining({ Resource: 'arn:aws:s3:::*/*' }));
        } else {
          expect(deleteGrant).toBeUndefined();
        }
      }
    });

    it('grants remove and protect HTTP only laboratory read and SQS send', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      expect(statementsFor(nestedStack, '/easy-genomics/laboratory/storage/remove-laboratory-storage-items')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:Query']),
            Resource: expect.arrayContaining([expect.stringContaining('easy-genomics-laboratory-table')]),
          }),
          expect.objectContaining({
            Action: 'sqs:SendMessage',
            Resource: 'arn:aws:sqs:storage-rm',
          }),
        ]),
      );
      expect(
        statementsFor(nestedStack, '/easy-genomics/laboratory/storage/edit-laboratory-storage-protection'),
      ).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:Query']),
            Resource: expect.arrayContaining([expect.stringContaining('easy-genomics-laboratory-table')]),
          }),
          expect.objectContaining({
            Action: 'sqs:SendMessage',
            Resource: 'arn:aws:sqs:storage-protect',
          }),
        ]),
      );
    });

    it('keeps the inventory grants when appending the S3 access check to process workers', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      for (const route of [
        '/easy-genomics/laboratory/storage/process-edit-laboratory-storage-protection',
        '/easy-genomics/laboratory/storage/process-remove-laboratory-storage-items',
      ]) {
        expect(statementsFor(nestedStack, route)).toEqual(
          expect.arrayContaining([
            expect.objectContaining({ Action: 's3:GetBucketTagging' }),
            expect.objectContaining({
              Action: 'dynamodb:Query',
              Resource: expect.arrayContaining([expect.stringContaining('laboratory-s3-access-table')]),
            }),
            expect.objectContaining({ Action: 'pricing:GetProducts' }),
          ]),
        );
      }
    });

    it('grants the org roll-up laboratory Query and tagging-table GetItem only', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      const statements = statementsFor(nestedStack, '/easy-genomics/organization/storage/list-organization-storage');

      expect(statements).toEqual([
        expect.objectContaining({
          Action: 'dynamodb:Query',
          Resource: expect.arrayContaining([expect.stringContaining('easy-genomics-laboratory-table')]),
        }),
        expect.objectContaining({
          Action: 'dynamodb:GetItem',
          Resource: expect.stringContaining('laboratory-data-tagging-table'),
        }),
      ]);
    });

    it('grants update-laboratory-retention laboratory Query and UpdateItem only', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      expect(statementsFor(nestedStack, '/easy-genomics/laboratory/update-laboratory-retention')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:Query',
            Resource: expect.stringContaining('easy-genomics-laboratory-table/index/'),
          }),
          expect.objectContaining({
            Action: 'dynamodb:UpdateItem',
            Resource: expect.stringContaining('easy-genomics-laboratory-table'),
          }),
        ]),
      );
    });

    it('grants Reports access reads and epidemiologist edits on the membership tables', () => {
      const app = new App();
      const parentStack = new Stack(app, 'parent-stack');
      const nestedStack = new EasyGenomicsNestedStack(parentStack, 'easy-genomics-test-stack', createProps());

      expect(statementsFor(nestedStack, '/easy-genomics/organization/read-organization-reports')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('organization-table'),
          }),
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('organization-user-table'),
          }),
        ]),
      );

      expect(statementsFor(nestedStack, '/easy-genomics/laboratory/edit-laboratory-epidemiologist-sharing')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('organization-table'),
          }),
          expect.objectContaining({
            Action: expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:UpdateItem']),
            Resource: expect.stringContaining('laboratory-table'),
          }),
        ]),
      );
      expect(statementsFor(nestedStack, '/easy-genomics/laboratory/run/list-shared-laboratory-runs')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('organization-user-table'),
          }),
          expect.objectContaining({
            Action: 'dynamodb:Query',
            Resource: expect.stringMatching(/laboratory-table$/),
          }),
          expect.objectContaining({
            Action: 'dynamodb:Query',
            Resource: expect.stringMatching(/laboratory-run-table$/),
          }),
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('workflow-key-outputs-table'),
          }),
        ]),
      );
      expect(statementsFor(nestedStack, '/easy-genomics/laboratory/run/request-shared-laboratory-run-results')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('laboratory-run-table'),
          }),
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('workflow-key-outputs-table'),
          }),
          expect.objectContaining({
            Action: 's3:ListBucket',
            Resource: 'arn:aws:s3:::*',
          }),
          expect.objectContaining({
            Action: 's3:GetObject',
            Resource: 'arn:aws:s3:::*/*',
          }),
          expect.objectContaining({
            Action: 'dynamodb:Query',
            Resource: expect.arrayContaining([expect.stringMatching(/laboratory-s3-access-table$/)]),
          }),
          expect.objectContaining({
            Action: 's3:GetBucketTagging',
          }),
        ]),
      );
      expect(statementsFor(nestedStack, '/easy-genomics/laboratory/run/request-shared-laboratory-run')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('laboratory-run-table'),
          }),
          expect.objectContaining({
            Action: 'dynamodb:GetItem',
            Resource: expect.stringContaining('workflow-key-outputs-table'),
          }),
        ]),
      );

      expect(statementsFor(nestedStack, '/easy-genomics/organization/user/edit-organization-epidemiologist')).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            Action: 'dynamodb:Query',
            Resource: expect.stringContaining('user-table/index/'),
          }),
          expect.objectContaining({
            Action: expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:PutItem', 'dynamodb:DeleteItem']),
            Resource: expect.stringContaining('organization-user-table'),
          }),
          expect.objectContaining({
            Action: expect.arrayContaining(['dynamodb:GetItem', 'dynamodb:Query']),
            Resource: expect.stringMatching(/laboratory-table$/),
          }),
        ]),
      );
    });
  });
});
