import { SharedLaboratoryRunResults } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { parseDelimitedText } from '@easy-genomics/shared-lib/src/app/utils/delimited-text';
import { ColumnUse, KeptCaseColumns } from '@FE/utils/case-line-list';

export type ReportIsolate = {
  key: string;
  runName: string;
  sampleId: string;
};

/** `reason` is display text. `via` names the column the sample ID was found in. */
export type CaseLink = { caseId: string; reason: string; via: 'caseId' | 'labSampleId' };

export type ReviewedIsolate = {
  isolate: ReportIsolate;
  /** Set when exactly one case matched. Absent means the isolate stays in the report with no case. */
  link?: CaseLink;
  /** More than one case matched. The link is left unset. */
  ambiguous: boolean;
};

export type NewickNode = {
  name: string;
  length: number;
  children: NewickNode[];
};

/** One tree. Internal names stay on their node and are not leaves. */
export function parseNewick(input: string): NewickNode | null {
  const text = input.trim();
  if (!text) return null;
  let index = 0;

  function skip() {
    while (index < text.length) {
      const char = text[index];
      if (char !== undefined && /\s/.test(char)) {
        index += 1;
        continue;
      }
      if (char !== '[') break;
      const close = text.indexOf(']', index + 1);
      index = close === -1 ? text.length : close + 1;
    }
  }

  function readName(): string {
    skip();
    const quote = text[index];
    if (quote === "'" || quote === '"') {
      index += 1;
      let name = '';
      while (index < text.length) {
        if (text[index] === quote && text[index + 1] === quote) {
          name += quote;
          index += 2;
          continue;
        }
        if (text[index] === quote) {
          index += 1;
          break;
        }
        name += text[index];
        index += 1;
      }
      return name;
    }
    let name = '';
    while (index < text.length && !/[(),;:\s[]/.test(text[index] ?? '')) name += text[index++];
    return name;
  }

  function readLength(): number {
    skip();
    if (text[index] !== ':') return 0;
    index += 1;
    const start = index;
    while (index < text.length && !/[(),;[]/.test(text[index] ?? '')) index += 1;
    const value = Number(text.slice(start, index));
    return Number.isFinite(value) ? value : 0;
  }

  function subtree(): NewickNode {
    skip();
    if (text[index] === '(') {
      index += 1;
      const children = [subtree()];
      skip();
      while (text[index] === ',') {
        index += 1;
        children.push(subtree());
        skip();
      }
      if (text[index] === ')') index += 1;
      return { name: readName().trim(), length: readLength(), children };
    }
    return { name: readName().trim(), length: readLength(), children: [] };
  }

  return subtree();
}

/** Leaf names, in order. Internal node labels and branch lengths are not sample IDs. */
export function newickLeafNames(input: string): string[] {
  const root = parseNewick(input);
  if (!root) return [];
  const names: string[] = [];
  const walk = (node: NewickNode) => {
    if (node.children.length === 0) {
      if (node.name) names.push(node.name);
      return;
    }
    node.children.forEach(walk);
  };
  walk(root);
  return names;
}

/**
 * Row labels from a distance matrix.
 * shortcut: phylip is read as a non-interleaved name column. Upgrade when a matrix is interleaved.
 */
export function matrixSampleIds(filename: string, text: string): string[] {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
  if (lines.length === 0) return [];
  const counted = /^\d+$/.test(lines[0] ?? '');
  if (isPhylipMatrix(filename, lines[0] ?? '')) {
    const count = counted ? Number(lines[0]) : lines.length;
    const body = counted ? lines.slice(1) : lines;
    return body
      .slice(0, count)
      .map((line) => line.split(/\s+/)[0] ?? '')
      .map((id) => id.trim())
      .filter((id) => id !== '');
  }

  const delimiter = matrixDelimiter(filename, text);
  const table = parseDelimitedText(text.replace(/^\uFEFF/, ''), delimiter).filter((row) =>
    row.some((value) => value.trim() !== ''),
  );
  const data = firstRowIsHeader(table) || table[0]?.[0]?.trim() === '' ? table.slice(1) : table;
  return data.map((row) => (row[0] ?? '').trim()).filter((id) => id !== '');
}

/** snp-dists writes its version in the corner and repeats the sample IDs across the first row. */
function firstRowIsHeader(table: string[][]): boolean {
  const header = table[0];
  if (table.length < 2 || !header) return false;
  const headerLabels = header.slice(1).map((value) => value.trim());
  const rowLabels = table.slice(1).map((row) => (row[0] ?? '').trim());
  if (headerLabels.length === 0 || headerLabels.length !== rowLabels.length) return false;
  if (headerLabels.every((label) => label === '')) return false;
  return headerLabels.every((label, index) => label === rowLabels[index]);
}

/** A phylip matrix is read as a name column, anything else as delimited text. */
export function isPhylipMatrix(filename: string, firstLine: string): boolean {
  const lower = filename.toLowerCase();
  return lower.endsWith('.phylip') || lower.endsWith('.phy') || (lower.endsWith('.txt') && /^\d+$/.test(firstLine));
}

export function matrixDelimiter(filename: string, text: string): string {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.csv')) return ',';
  if (lower.endsWith('.tsv') || lower.endsWith('.tab')) return '\t';
  const first = text.split(/\r?\n/, 1)[0] ?? '';
  const tabs = first.split('\t').length;
  const commas = first.split(',').length;
  return tabs > commas ? '\t' : ',';
}

/** Tree tips first. A matrix is used when the tree has no leaf names. */
export function sampleIdsFromSharedResults(results: SharedLaboratoryRunResults): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const add = (name: string) => {
    const sampleId = name.trim();
    if (!sampleId || seen.has(sampleId)) return;
    seen.add(sampleId);
    ids.push(sampleId);
  };
  for (const tree of results.Trees) {
    for (const name of newickLeafNames(tree.Contents)) add(name);
  }
  if (ids.length === 0) {
    for (const matrix of results.DistanceMatrices) {
      for (const name of matrixSampleIds(matrix.RelativePath, matrix.Contents)) add(name);
    }
  }
  return ids;
}

export function isolateKey(runId: string, sampleId: string): string {
  return `${runId}\n${sampleId}`;
}

type CaseIndex = {
  caseIds: Set<string>;
  labHeader?: string;
  byLabId: Map<string, Set<string>>;
};

/** One pass over the line list. Rows with a blank Case ID are left out. */
function indexLineList(lineList: KeptCaseColumns): CaseIndex | null {
  const caseHeader = lineList.headers.find((header) => columnUse(lineList.uses, header) === 'caseId');
  if (caseHeader === undefined) return null;
  const caseIndex = lineList.headers.indexOf(caseHeader);
  const labHeader = lineList.headers.find((header) => columnUse(lineList.uses, header) === 'labSampleId');
  const labIndex = labHeader === undefined ? -1 : lineList.headers.indexOf(labHeader);
  const caseIds = new Set<string>();
  const byLabId = new Map<string, Set<string>>();
  for (const row of lineList.rows) {
    const caseId = cell(row, caseIndex);
    if (caseId === '') continue;
    caseIds.add(caseId);
    if (labIndex < 0) continue;
    const labId = cell(row, labIndex);
    if (labId === '') continue;
    const cases = byLabId.get(labId);
    if (cases) cases.add(caseId);
    else byLabId.set(labId, new Set([caseId]));
  }
  return { caseIds, labHeader, byLabId };
}

/**
 * Same ID wins. Several rows with that Case ID are still one case.
 * The only other link is an exact Lab sample ID. Two different Case IDs leave the isolate unmatched.
 */
export function matchSampleIds(
  isolates: { runId: string; runName: string; sampleId: string }[],
  lineList: KeptCaseColumns,
  undoneKeys: readonly string[],
): ReviewedIsolate[] {
  const index = indexLineList(lineList);
  const undone = new Set(undoneKeys);
  return isolates.map((isolate) => {
    const sampleId = isolate.sampleId.trim();
    const reviewed: ReviewedIsolate = {
      isolate: { key: isolateKey(isolate.runId, sampleId), runName: isolate.runName, sampleId },
      ambiguous: false,
    };
    if (!index || undone.has(reviewed.isolate.key) || sampleId === '') return reviewed;
    if (index.caseIds.has(sampleId)) {
      reviewed.link = { caseId: sampleId, reason: 'Same ID', via: 'caseId' };
      return reviewed;
    }
    const labHeader = index.labHeader;
    const hits = labHeader ? index.byLabId.get(sampleId) : undefined;
    if (!hits || hits.size === 0) return reviewed;
    if (hits.size > 1) {
      reviewed.ambiguous = true;
      return reviewed;
    }
    const caseId = hits.values().next().value;
    if (caseId) reviewed.link = { caseId, reason: labHeader, via: 'labSampleId' };
    return reviewed;
  });
}

function columnUse(uses: Partial<Record<string, ColumnUse>>, header: string): ColumnUse | undefined {
  if (!Object.hasOwn(uses, header)) return undefined;
  return uses[header];
}

function cell(row: string[], index: number): string {
  if (index < 0) return '';
  return (row[index] ?? '').trim();
}
