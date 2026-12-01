import { unmarshall } from '@aws-sdk/util-dynamodb';
import { App, Stack } from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { UserPool } from 'aws-cdk-lib/aws-cognito';
import { AttributeType, Table } from 'aws-cdk-lib/aws-dynamodb';
import { v5 as uuidv5 } from 'uuid';
import { DataProvisioningNestedStack } from '../../../src/infra/stacks/data-provisioning-nested-stack';

const SYS_ADMIN_EMAIL = 'Admin@Example.com';
const EXPECTED_USER_ID = uuidv5('system-admin:admin@example.com', uuidv5.URL);

const synthDataProvisioning = (withTables = true) => {
  const app = new App();
  const parent = new Stack(app, 'parent', { env: { account: '123456789012', region: 'us-east-1' } });
  const userPool = new UserPool(parent, 'user-pool');
  const userTable = new Table(parent, 'user-table', {
    tableName: 'eg-user-table',
    partitionKey: { name: 'UserId', type: AttributeType.STRING },
  });
  const refTable = new Table(parent, 'unique-reference-table', {
    tableName: 'eg-unique-reference-table',
    partitionKey: { name: 'Value', type: AttributeType.STRING },
    sortKey: { name: 'Type', type: AttributeType.STRING },
  });
  const dynamoDBTables = withTables
    ? new Map([
        ['eg-user-table', userTable],
        ['eg-unique-reference-table', refTable],
      ])
    : new Map<string, Table>();

  const nested = new DataProvisioningNestedStack(parent, 'dp', {
    env: { account: '123456789012', region: 'us-east-1' },
    constructNamespace: 'eg-dp',
    envType: 'prod',
    namePrefix: 'eg',
    sysAdminEmail: SYS_ADMIN_EMAIL,
    sysAdminPassword: 'x',
    userPoolSystemAdminGroupName: 'SystemAdmin',
    userPool,
    dynamoDBTables,
  } as any);

  return Template.fromStack(nested);
};

const dynamoDBWrites = (template: Template) =>
  Object.values(template.findResources('Custom::AWS'))
    .map((resource: any) => resource.Properties.Create)
    .filter((create: unknown) => typeof create === 'string' && JSON.parse(create).service === 'DynamoDB')
    .map((create: string) => JSON.parse(create));

const systemAdminTransaction = (template: Template) => {
  const create = dynamoDBWrites(template).find((call) => call.action === 'transactWriteItems');
  expect(create).toBeDefined();
  return create;
};

describe('DataProvisioningNestedStack system admin user record', () => {
  it('writes the system admin record and claims the email in one guarded transaction', () => {
    const create = systemAdminTransaction(synthDataProvisioning());

    expect(create.action).toBe('transactWriteItems');
    expect(create.ignoreErrorCodesMatching).toBe('TransactionCanceledException');

    const [userPut, emailPut] = create.parameters.TransactItems.map((item: any) => item.Put);
    expect(userPut.TableName).toBe('eg-user-table');
    expect(userPut.ConditionExpression).toBe('attribute_not_exists(#UserId)');
    expect(unmarshall(userPut.Item)).toEqual({
      UserId: EXPECTED_USER_ID,
      Email: SYS_ADMIN_EMAIL,
      Status: 'Active',
    });

    expect(emailPut.TableName).toBe('eg-unique-reference-table');
    expect(emailPut.ConditionExpression).toBe('attribute_not_exists(#Value) AND attribute_not_exists(#Type)');
    expect(unmarshall(emailPut.Item)).toEqual({ Value: 'admin@example.com', Type: 'user-email' });
  });

  it('grants PutItem on exactly the user and unique-reference tables', () => {
    const template = synthDataProvisioning();
    const policies = Object.values(template.findResources('AWS::IAM::Policy')).filter((policy: any) =>
      JSON.stringify(policy.Properties.PolicyDocument).includes('dynamodb:'),
    );

    expect(policies).toHaveLength(1);
    const statements = (policies[0] as any).Properties.PolicyDocument.Statement;
    expect(statements).toHaveLength(1);
    expect(statements[0].Action).toBe('dynamodb:PutItem');
    expect(statements[0].Effect).toBe('Allow');
    expect(JSON.stringify(statements[0].Resource)).toMatch(/usertable.*Arn/);
    expect(JSON.stringify(statements[0].Resource)).toMatch(/uniquereferencetable.*Arn/);
    expect(statements[0].Resource).toHaveLength(2);
    expect(JSON.stringify(template.toJSON())).not.toContain('dynamodb:TransactWriteItems');
  });

  it('gives the system admin the same UserId on every synth', () => {
    const firstUserId = unmarshall(
      systemAdminTransaction(synthDataProvisioning()).parameters.TransactItems[0].Put.Item,
    ).UserId;
    const secondUserId = unmarshall(
      systemAdminTransaction(synthDataProvisioning()).parameters.TransactItems[0].Put.Item,
    ).UserId;

    expect(firstUserId).toBe(secondUserId);
  });

  it('seeds nothing else in prod', () => {
    expect(dynamoDBWrites(synthDataProvisioning())).toHaveLength(1);
  });

  it('fails synth when the user table is missing', () => {
    expect(() => synthDataProvisioning(false)).toThrow(
      'System admin user record needs the user and unique-reference tables',
    );
  });
});
