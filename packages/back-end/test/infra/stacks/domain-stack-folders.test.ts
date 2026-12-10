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

  it('adds no domain to the core stack', () => {
    // The core stack only shrinks: listing a new folder in CORE_DOMAIN_FOLDERS would
    // satisfy the test above while putting the domain in the fullest template. Adding
    // a folder here is a deliberate exception that a reviewer has to approve.
    const coreFoldersAllowed = [
      'data-collections',
      'file',
      'laboratory',
      'organization',
      'upload',
      'user',
      'workflow-key-outputs',
      'workflow-run-preset',
    ];
    const addedToCore = CORE_DOMAIN_FOLDERS.filter((folder) => !coreFoldersAllowed.includes(folder)).map(
      (folder) =>
        `"${folder}" was added to CORE_DOMAIN_FOLDERS. New domains get their own nested stack: move it to ` +
        'DOMAIN_STACK_FOLDERS. See docs/development/architecture.md#domain-stacks.',
    );

    expect(addedToCore).toEqual([]);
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
