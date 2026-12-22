import { mkdtempSync, readFileSync, rmSync, statSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { App, CfnOutput, CfnResource, NestedStack, Stack } from 'aws-cdk-lib';
import { checkStackResourceBudget } from '../../../src/infra/guardrails/stack-resource-budget';

/**
 * Helpers to synthesize a minimal Stack with a known number of trivial
 * resources so we can assert the budget check's pass/warn/fail behaviour
 * without depending on the real application stacks.
 */
function addDummyResources(stack: Stack, count: number) {
  for (let i = 0; i < count; i++) {
    new CfnResource(stack, `Dummy${i}`, {
      type: 'AWS::SQS::Queue',
      properties: {},
    });
  }
}

function addPaddedResource(stack: Stack, bytes: number) {
  new CfnResource(stack, 'Padding', {
    type: 'AWS::SSM::Parameter',
    properties: { Type: 'String', Value: 'x'.repeat(bytes) },
  });
}

function addOutputs(stack: Stack, count: number) {
  for (let i = 0; i < count; i++) {
    new CfnOutput(stack, `Output${i}`, { value: `value-${i}` });
  }
}

describe('checkStackResourceBudget', () => {
  let infoSpy: jest.SpyInstance;
  let warnSpy: jest.SpyInstance;

  beforeEach(() => {
    infoSpy = jest.spyOn(console, 'info').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    delete process.env.SKIP_STACK_RESOURCE_BUDGET;
  });

  afterEach(() => {
    infoSpy.mockRestore();
    warnSpy.mockRestore();
  });

  it('passes silently when every stack is below the warn threshold', () => {
    const app = new App();
    const stack = new Stack(app, 'small-stack');
    addDummyResources(stack, 5);

    expect(() => checkStackResourceBudget(app, { warnThreshold: 50, failThreshold: 80 })).not.toThrow();
    // We still emit an info summary line per stack for CI visibility.
    expect(infoSpy).toHaveBeenCalled();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('warns but does not throw when a stack crosses warn but not fail', () => {
    const app = new App();
    const stack = new Stack(app, 'warn-stack');
    addDummyResources(stack, 12);

    expect(() => checkStackResourceBudget(app, { warnThreshold: 10, failThreshold: 20 })).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('warn-stack'));
  });

  it('throws when a stack crosses the fail threshold', () => {
    const app = new App();
    const stack = new Stack(app, 'fail-stack');
    addDummyResources(stack, 25);

    expect(() => checkStackResourceBudget(app, { warnThreshold: 10, failThreshold: 20 })).toThrow(
      /Stack resource budget exceeded/,
    );
  });

  it('honours SKIP_STACK_RESOURCE_BUDGET=1 to bypass in emergencies', () => {
    const app = new App();
    const stack = new Stack(app, 'skip-stack');
    addDummyResources(stack, 1000);

    process.env.SKIP_STACK_RESOURCE_BUDGET = '1';
    expect(() => checkStackResourceBudget(app, { warnThreshold: 10, failThreshold: 20 })).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('SKIP_STACK_RESOURCE_BUDGET is set'));
  });

  it('throws when a template crosses the size fail threshold', () => {
    const app = new App();
    const stack = new Stack(app, 'big-stack');
    addPaddedResource(stack, 5_000);

    expect(() => checkStackResourceBudget(app, { sizeWarnBytes: 2_000, sizeFailBytes: 4_000 })).toThrow(
      /big-stack: template size \d+ bytes \(hard limit 1048576\)/,
    );
  });

  it('warns but does not throw when a template crosses the size warn threshold only', () => {
    const app = new App();
    const stack = new Stack(app, 'growing-stack');
    addPaddedResource(stack, 3_000);

    expect(() => checkStackResourceBudget(app, { sizeWarnBytes: 2_000, sizeFailBytes: 4_000 })).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/growing-stack.*template size/));
  });

  it('reports the exact size of the template file cdk writes to cdk.out', () => {
    const outdir = mkdtempSync(join(tmpdir(), 'stack-budget-'));
    try {
      const app = new App({ outdir });
      const stack = new Stack(app, 'measured-stack');
      addDummyResources(stack, 20);
      addOutputs(stack, 5);

      const [result] = checkStackResourceBudget(app);
      app.synth();

      const fileBytes = statSync(join(outdir, `${stack.artifactId}.template.json`)).size;
      expect(result.templateBytes).toBe(fileBytes);
      expect(result.outputCount).toBe(5);
      expect(readFileSync(join(outdir, `${stack.artifactId}.template.json`), 'utf8')).toContain('Output4');
    } finally {
      rmSync(outdir, { recursive: true, force: true });
    }
  });

  it('counts the outputs CDK generates for cross-stack references and names nested stacks by path', () => {
    const app = new App();
    const parent = new Stack(app, 'parent-stack');
    const child = new NestedStack(parent, 'child-nested-stack');
    const queue = new CfnResource(child, 'Queue', { type: 'AWS::SQS::Queue' });
    new CfnResource(parent, 'QueueConsumer', {
      type: 'AWS::SSM::Parameter',
      properties: { Type: 'String', Value: queue.ref },
    });

    const results = checkStackResourceBudget(app);

    const childResult = results.find((r) => r.stackName === 'parent-stack/child-nested-stack');
    expect(childResult?.outputCount).toBe(1);
    expect(infoSpy).not.toHaveBeenCalledWith(expect.stringContaining('${Token['));
  });

  it('throws when a template crosses the output fail threshold', () => {
    const app = new App();
    const stack = new Stack(app, 'output-heavy-stack');
    addOutputs(stack, 12);

    expect(() => checkStackResourceBudget(app, { outputWarn: 5, outputFail: 10 })).toThrow(
      /output-heavy-stack: 12 outputs \(hard limit 200\)/,
    );
  });

  it('warns but does not throw when a template crosses the output warn threshold only', () => {
    const app = new App();
    const stack = new Stack(app, 'output-stack');
    addOutputs(stack, 7);

    expect(() => checkStackResourceBudget(app, { outputWarn: 5, outputFail: 10 })).not.toThrow();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/output-stack.*outputs/));
  });

  it('prints one summary line per stack covering resources, bytes and outputs', () => {
    const app = new App();
    const stack = new Stack(app, 'summary-stack');
    addDummyResources(stack, 3);
    addOutputs(stack, 2);

    checkStackResourceBudget(app);

    expect(infoSpy).toHaveBeenCalledWith(
      expect.stringMatching(
        /summary-stack: 3\/500 resources \(\d+%\), \d+\/1048576 bytes \(\d+%\), 2\/200 outputs \(\d+%\)/,
      ),
    );
  });

  it('points a size failure at the inlined OpenAPI body', () => {
    const app = new App();
    const stack = new Stack(app, 'big-stack');
    addPaddedResource(stack, 5_000);

    expect(() => checkStackResourceBudget(app, { sizeWarnBytes: 2_000, sizeFailBytes: 4_000 })).toThrow(
      /openapi-spec-enrichment\.ts/,
    );
  });

  it('points a resource failure at moving a domain into its own nested stack', () => {
    const app = new App();
    const stack = new Stack(app, 'fail-stack');
    addDummyResources(stack, 25);

    let message = '';
    try {
      checkStackResourceBudget(app, { warnThreshold: 10, failThreshold: 20 });
    } catch (err) {
      message = String(err);
    }
    expect(message).toContain('own nested stack');
    expect(message).not.toContain('own API stack');
  });
});
