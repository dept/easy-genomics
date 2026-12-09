import { App, Aws, NestedStack, Stack } from 'aws-cdk-lib';
import { Bucket } from 'aws-cdk-lib/aws-s3';
import { checkBucketNamesAreAccountScoped } from '../../../src/infra/guardrails/account-scoped-bucket-names';

describe('checkBucketNamesAreAccountScoped', () => {
  const env = { account: '123456789012', region: 'us-west-2' };

  it('accepts a fixed name that starts with the configured account', () => {
    const app = new App();
    new Bucket(new Stack(app, 's', { env }), 'b', { bucketName: '123456789012-eg-thing' });
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).not.toThrow();
  });

  it('accepts a bucket with no fixed name', () => {
    const app = new App();
    new Bucket(new Stack(app, 's', { env }), 'b');
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).not.toThrow();
  });

  it('accepts a name built from the AWS::AccountId pseudo-parameter', () => {
    const app = new App();
    new Bucket(new Stack(app, 's'), 'b', { bucketName: `${Aws.ACCOUNT_ID}-eg-thing` });
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).not.toThrow();
  });

  it('checks buckets inside nested stacks', () => {
    const app = new App();
    const nested = new NestedStack(new Stack(app, 's', { env }), 'n');
    new Bucket(nested, 'b', { bucketName: '123456789012-eg-thing' });
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).not.toThrow();
  });

  it('accepts an account-prefixed name in a stack created without env, as the real stacks are', () => {
    // EasyGenomicsApiStack and BackEndStack call super(scope, id) without env, so Stack.account is
    // the AWS::AccountId token and the configured account only exists in their props.
    const app = new App();
    const nested = new NestedStack(new Stack(app, 's'), 'n');
    new Bucket(nested, 'b', { bucketName: '123456789012-eg-thing' });
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).not.toThrow();
  });

  it('rejects a fixed name without the account prefix, naming the bucket', () => {
    const app = new App();
    const nested = new NestedStack(new Stack(app, 's', { env }), 'n');
    new Bucket(nested, 'b', { bucketName: 'prod-easygenomics-org-email-assets-bucket' });
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).toThrow(
      /prod-easygenomics-org-email-assets-bucket/,
    );
  });

  it('rejects a name that only contains the account somewhere other than the front', () => {
    const app = new App();
    new Bucket(new Stack(app, 's', { env }), 'b', { bucketName: 'eg-123456789012-thing' });
    expect(() => checkBucketNamesAreAccountScoped(app, '123456789012')).toThrow(/eg-123456789012-thing/);
  });
});
