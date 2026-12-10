import { readFileSync } from 'fs';
import { join } from 'path';
import { App, Stack } from 'aws-cdk-lib';
import { IConstruct } from 'constructs';

/**
 * CloudFormation per-template hard limits. Every top-level and nested stack
 * has its own template, so each limit applies to each stack separately.
 * See: https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cloudformation-limits.html
 */
export const CFN_RESOURCE_HARD_LIMIT = 500;
export const CFN_TEMPLATE_SIZE_HARD_LIMIT_BYTES = 1_048_576;
export const CFN_OUTPUT_HARD_LIMIT = 200;

/**
 * Resource thresholds. The warn threshold leaves ~100 resources of headroom
 * for new endpoints; the fail threshold leaves ~50 above it to avoid flapping.
 */
export const DEFAULT_WARN_THRESHOLD = 400;
export const DEFAULT_FAIL_THRESHOLD = 450;

/** Template size thresholds: 80% and 90% of the 1 MB limit. */
export const DEFAULT_SIZE_WARN_BYTES = 838_861;
export const DEFAULT_SIZE_FAIL_BYTES = 943_718;

/** Output thresholds: 80% and 90% of the 200-output limit. */
export const DEFAULT_OUTPUT_WARN = 160;
export const DEFAULT_OUTPUT_FAIL = 180;

const MOVE_DOMAIN_ADVICE =
  'Move a route-heavy domain into its own nested stack (see the CloudFormation stack scaling spec).';
const OPENAPI_BODY_ADVICE =
  'The inlined OpenAPI body in SpecRestApiConstruct is the usual cause; see openapi-spec-enrichment.ts.';

export interface StackBudgetOptions {
  warnThreshold?: number;
  failThreshold?: number;
  sizeWarnBytes?: number;
  sizeFailBytes?: number;
  outputWarn?: number;
  outputFail?: number;
  /**
   * If true, print the per-resource-type breakdown for any stack that trips
   * a warn threshold. Useful when you need to see what exploded.
   */
  verbose?: boolean;
}

interface StackBudgetResult {
  stackName: string;
  resourceCount: number;
  templateBytes: number;
  outputCount: number;
  breakdown: Record<string, number>;
}

interface TemplateLimit {
  name: 'resources' | 'template size' | 'outputs';
  hardLimit: number;
  warn: number;
  fail: number;
  advice: string;
  measure: (result: StackBudgetResult) => number;
  describe: (value: number) => string;
}

interface LimitFailure {
  result: StackBudgetResult;
  limit: TemplateLimit;
}

interface CloudFormationTemplate {
  Resources?: Record<string, { Type?: string }>;
  Outputs?: Record<string, unknown>;
}

/**
 * Synthesizes the CDK App, then checks every Stack's template file, top-level
 * and nested, against CloudFormation's resource, template-size and output
 * limits. It reads the synthesized files rather than the construct tree
 * because CDK only adds cross-stack-reference outputs and parameters during
 * synthesis. `App.synth()` caches its assembly, so a later call is free.
 *
 * Throws if any template crosses a fail threshold, so a broken PR never gets
 * as far as `cdk deploy`. Opt out in emergencies with
 * `SKIP_STACK_RESOURCE_BUDGET=1`.
 */
export function checkStackResourceBudget(app: App, options: StackBudgetOptions = {}): StackBudgetResult[] {
  if (process.env.SKIP_STACK_RESOURCE_BUDGET === '1' || process.env.SKIP_STACK_RESOURCE_BUDGET === 'true') {
    console.warn('[stack-resource-budget] SKIP_STACK_RESOURCE_BUDGET is set, skipping resource budget check.');
    return [];
  }

  const limits = buildLimits(options);
  const assemblyDirectory = app.synth().directory;
  const results: StackBudgetResult[] = [];
  const failures: LimitFailure[] = [];

  for (const stack of collectStacks(app)) {
    const result = measureStack(stack, assemblyDirectory);
    results.push(result);

    for (const limit of limits) {
      const value = limit.measure(result);
      if (value >= limit.fail) {
        failures.push({ result, limit });
      } else if (value >= limit.warn) {
        console.warn(
          `[stack-resource-budget] Stack "${result.stackName}": ${limit.describe(value)} (warn threshold: ${limit.warn}, fail threshold: ${limit.fail}, hard limit: ${limit.hardLimit}).`,
        );
        if (options.verbose) {
          console.warn(`[stack-resource-budget] Breakdown: ${JSON.stringify(result.breakdown, null, 2)}`);
        }
      }
    }
  }

  // Always emit one summary line per stack so CI logs show the check ran and
  // reviewers can see the headroom left on every limit.
  for (const r of results) {
    console.info(
      `[stack-resource-budget] ${r.stackName}: ` +
        `${r.resourceCount}/${CFN_RESOURCE_HARD_LIMIT} resources (${percentOf(r.resourceCount, CFN_RESOURCE_HARD_LIMIT)}%), ` +
        `${r.templateBytes}/${CFN_TEMPLATE_SIZE_HARD_LIMIT_BYTES} bytes (${percentOf(r.templateBytes, CFN_TEMPLATE_SIZE_HARD_LIMIT_BYTES)}%), ` +
        `${r.outputCount}/${CFN_OUTPUT_HARD_LIMIT} outputs (${percentOf(r.outputCount, CFN_OUTPUT_HARD_LIMIT)}%)`,
    );
  }

  if (failures.length > 0) {
    throw new Error(buildFailureMessage(failures));
  }

  return results;
}

function buildLimits(options: StackBudgetOptions): TemplateLimit[] {
  return [
    {
      name: 'resources',
      hardLimit: CFN_RESOURCE_HARD_LIMIT,
      warn: options.warnThreshold ?? DEFAULT_WARN_THRESHOLD,
      fail: options.failThreshold ?? DEFAULT_FAIL_THRESHOLD,
      advice: MOVE_DOMAIN_ADVICE,
      measure: (r) => r.resourceCount,
      describe: (value) => `${value} resources`,
    },
    {
      name: 'template size',
      hardLimit: CFN_TEMPLATE_SIZE_HARD_LIMIT_BYTES,
      warn: options.sizeWarnBytes ?? DEFAULT_SIZE_WARN_BYTES,
      fail: options.sizeFailBytes ?? DEFAULT_SIZE_FAIL_BYTES,
      advice: OPENAPI_BODY_ADVICE,
      measure: (r) => r.templateBytes,
      describe: (value) => `template size ${value} bytes`,
    },
    {
      name: 'outputs',
      hardLimit: CFN_OUTPUT_HARD_LIMIT,
      warn: options.outputWarn ?? DEFAULT_OUTPUT_WARN,
      fail: options.outputFail ?? DEFAULT_OUTPUT_FAIL,
      advice: MOVE_DOMAIN_ADVICE,
      measure: (r) => r.outputCount,
      describe: (value) => `${value} outputs`,
    },
  ];
}

function collectStacks(app: App): Stack[] {
  const stacks: Stack[] = [];
  const visit = (node: IConstruct) => {
    if (node instanceof Stack) stacks.push(node);
    for (const child of node.node.children) visit(child);
  };
  visit(app);
  return stacks;
}

function measureStack(stack: Stack, assemblyDirectory: string): StackBudgetResult {
  const templateJson = readFileSync(join(assemblyDirectory, stack.templateFile), 'utf8');
  const template = JSON.parse(templateJson) as CloudFormationTemplate;
  const resources = template.Resources ?? {};
  const breakdown: Record<string, number> = {};
  for (const r of Object.values(resources)) {
    const type = r.Type ?? 'Unknown';
    breakdown[type] = (breakdown[type] ?? 0) + 1;
  }

  return {
    // A nested stack's name is an unresolved token until deploy time.
    stackName: stack.nested ? stack.node.path : stack.stackName,
    resourceCount: Object.keys(resources).length,
    templateBytes: Buffer.byteLength(templateJson),
    outputCount: Object.keys(template.Outputs ?? {}).length,
    breakdown,
  };
}

function buildFailureMessage(failures: LimitFailure[]): string {
  const summary = failures
    .map(
      ({ result, limit }) =>
        `  - ${result.stackName}: ${limit.describe(limit.measure(result))} (hard limit ${limit.hardLimit}), fail threshold ${limit.fail}`,
    )
    .join('\n');
  const resourceFailures = failures.filter(({ limit }) => limit.name === 'resources');
  const breakdown = resourceFailures
    .map(({ result }) => `${result.stackName}:\n${JSON.stringify(result.breakdown, null, 2)}`)
    .join('\n\n');
  const advice = [...new Set(failures.map(({ limit }) => limit.advice))].join('\n');

  return (
    `Stack resource budget exceeded:\n${summary}\n\n` +
    (breakdown ? `Resource breakdown:\n${breakdown}\n\n` : '') +
    `${advice}\n` +
    'Set SKIP_STACK_RESOURCE_BUDGET=1 to bypass in an emergency.'
  );
}

function percentOf(value: number, hardLimit: number): number {
  return Math.round((value / hardLimit) * 100);
}
