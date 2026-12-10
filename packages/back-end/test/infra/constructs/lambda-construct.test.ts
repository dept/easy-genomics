import { App, Stack } from 'aws-cdk-lib';
import { LambdaConstruct, LambdaConstructProps } from '../../../src/infra/constructs/lambda-construct';

const FIXTURES_DIR = 'test/infra/constructs/fixtures/lambda-construct';
const COLLISION_FIXTURES_DIR = 'test/infra/constructs/fixtures/lambda-construct-collision';

const buildConstruct = (lambdaFunctionsDir: string, lambdaFunctionsNamespace: string, excludeDirs?: string[]) => {
  // Bundling off: these tests only check which handlers are discovered and how they are named.
  const app = new App({ context: { 'aws:cdk:bundling-stacks': [] } });
  const stack = new Stack(app, 'lambda-construct-test-stack', {
    env: { account: '123456789012', region: 'us-west-2' },
  });
  const props = {
    env: { account: '123456789012', region: 'us-west-2' },
    constructNamespace: 'test',
    envName: 'test',
    envType: 'dev',
    appDomainName: 'test.example.com',
    namePrefix: 'test',
    lambdaFunctionsDir,
    lambdaFunctionsNamespace,
    lambdaFunctionsResources: {},
    excludeDirs,
  } as unknown as LambdaConstructProps;
  return new LambdaConstruct(stack, 'test-lambdas', props);
};

describe('LambdaConstruct excludeDirs', () => {
  const buildLambdaConstruct = (excludeDirs?: string[]) => buildConstruct(FIXTURES_DIR, 'test', excludeDirs);

  const routeKeys = (construct: LambdaConstruct) => [...construct.lambdaFunctions.keys()];

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds the handlers of every subfolder when excludeDirs is omitted', () => {
    const keys = routeKeys(buildLambdaConstruct());

    expect(keys).toHaveLength(2);
    expect(keys.some((key) => key.endsWith('/usage/update-fixture-limits'))).toBe(true);
    expect(keys.some((key) => key.endsWith('/laboratory/read-fixture-laboratory'))).toBe(true);
  });

  it('skips the handlers of an excluded folder and keeps its siblings', () => {
    const keys = routeKeys(buildLambdaConstruct(['usage']));

    expect(keys).toHaveLength(1);
    expect(keys[0]).toMatch(/\/laboratory\/read-fixture-laboratory$/);
  });
});

describe('LambdaConstruct function name collisions', () => {
  // 31 characters: '<namespace>-list-fixture-sequence-collection' is then exactly 64,
  // so both fixture handlers truncate to that same function name.
  const LONG_NAMESPACE = 'dev-a-very-long-env-name-quali1';

  beforeEach(() => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('fails synth when two handlers truncate to the same function name', () => {
    expect(LONG_NAMESPACE).toHaveLength(31);
    expect(() => buildConstruct(COLLISION_FIXTURES_DIR, LONG_NAMESPACE)).toThrow(
      new RegExp(
        `Function name "${LONG_NAMESPACE}-list-fixture-sequence-collection" is produced by both ` +
          '\\S*/data-collections/list-fixture-sequence-collection(s|-samples) and ' +
          '\\S*/data-collections/list-fixture-sequence-collection(s|-samples) after truncation to 64 characters ' +
          `\\(namespace "${LONG_NAMESPACE}" is 31 characters\\)`,
      ),
    );
  });

  it('builds both handlers when the namespace is short enough to keep their names distinct', () => {
    const construct = buildConstruct(COLLISION_FIXTURES_DIR, 'test');

    expect(construct.lambdaFunctions.size).toBe(2);
  });
});
