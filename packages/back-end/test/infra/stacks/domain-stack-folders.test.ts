import * as fs from 'fs';
import * as path from 'path';
import { CORE_DOMAIN_FOLDERS, DOMAIN_STACK_FOLDERS } from '../../../src/infra/stacks/domain-stack-folders';

const BACK_END_ROOT = path.join(__dirname, '../../..');
const EASY_GENOMICS_CONTROLLERS_DIR = path.join(BACK_END_ROOT, 'src/app/controllers/easy-genomics');
const STACKS_DIR = path.join(BACK_END_ROOT, 'src/infra/stacks');

const domainFoldersOnDisk = (): string[] =>
  fs
    .readdirSync(EASY_GENOMICS_CONTROLLERS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);

const stackSources = (): string[] =>
  fs
    .readdirSync(STACKS_DIR)
    .filter((file) => file.endsWith('.ts'))
    .map((file) => fs.readFileSync(path.join(STACKS_DIR, file), 'utf-8'));

describe('easy-genomics domain stack folders', () => {
  it('lists every domain folder exactly once, as core or as owning its own nested stack', () => {
    const listed = new Set<string>([...CORE_DOMAIN_FOLDERS, ...DOMAIN_STACK_FOLDERS]);
    const problems = [
      ...domainFoldersOnDisk()
        .filter((folder) => !listed.has(folder))
        .map(
          (folder) =>
            `New domain folder "${folder}": give it its own nested stack (template: usage-nested-stack.ts) and ` +
            'add it to DOMAIN_STACK_FOLDERS. See docs/development/architecture.md#domain-stacks.',
        ),
      ...CORE_DOMAIN_FOLDERS.filter((folder) => DOMAIN_STACK_FOLDERS.includes(folder)).map(
        (folder) => `Domain folder "${folder}" is listed in both CORE_DOMAIN_FOLDERS and DOMAIN_STACK_FOLDERS.`,
      ),
      ...[...listed]
        .filter((folder) => !domainFoldersOnDisk().includes(folder))
        .map((folder) => `Domain folder "${folder}" is listed but does not exist; remove it from the list.`),
    ];

    expect(problems).toEqual([]);
  });

  it('builds every DOMAIN_STACK_FOLDERS entry from a stack whose lambdaFunctionsDir points at it', () => {
    const sources = stackSources();
    const foldersWithoutStack = DOMAIN_STACK_FOLDERS.filter((folder) => {
      const lambdaFunctionsDir = new RegExp(
        `lambdaFunctionsDir:\\s*['"\`]src/app/controllers/easy-genomics/${folder}['"\`]`,
      );
      return !sources.some((source) => lambdaFunctionsDir.test(source));
    });

    expect(foldersWithoutStack).toEqual([]);
  });
});
