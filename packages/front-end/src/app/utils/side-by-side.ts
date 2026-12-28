import { SharedLaboratoryRunResults } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { parseDelimitedText } from '@easy-genomics/shared-lib/src/app/utils/delimited-text';
import { KeptCaseColumns } from '@FE/utils/case-line-list';
import {
  CaseLink,
  isolateKey,
  isPhylipMatrix,
  matrixDelimiter,
  matrixSampleIds,
  NewickNode,
  newickLeafNames,
  parseNewick,
  ReviewedIsolate,
} from '@FE/utils/case-match';

export type SideBySideRow = {
  key: string;
  sampleId: string;
  matched: boolean;
  cells: string[];
};

export type MatrixRow = {
  cells: string[];
  sampleId: string;
};

const ROW = 22;
const STEP = 28;
const PAD = 8;

export type TreeLayout = {
  width: number;
  height: number;
  leaves: { name: string; x: number; y: number }[];
  segments: { x1: number; y1: number; x2: number; y2: number }[];
};

/** One run, one file. The first tree or the first matrix. Runs are not combined. */
export function idsForResultView(tab: 'tree' | 'matrix', results: SharedLaboratoryRunResults): string[] {
  if (tab === 'matrix') {
    const matrix = results.DistanceMatrices[0];
    return matrix ? matrixSampleIds(matrix.RelativePath, matrix.Contents) : [];
  }
  const tree = results.Trees[0];
  return tree ? newickLeafNames(tree.Contents) : [];
}

/** Each shown matrix line split into cells, read as matrixSampleIds reads the file. The first cell is the sample ID. */
export function matrixRows(relativePath: string, contents: string): MatrixRow[] {
  const lines = contents
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((line) => line.trim() !== '');
  const phylip = isPhylipMatrix(relativePath, lines[0]?.trim() ?? '');
  const delimiter = matrixDelimiter(relativePath, contents);
  return lines.map((text) => {
    const cells = phylip
      ? text.trim().split(/\s+/)
      : (parseDelimitedText(text, delimiter)[0] ?? []).map((value) => value.trim());
    return { cells, sampleId: cells[0] ?? '' };
  });
}

export function layoutNewick(input: string): TreeLayout | null {
  const root = parseNewick(input);
  if (!root) return null;
  const segments: TreeLayout['segments'] = [];
  const leaves: TreeLayout['leaves'] = [];
  let leafIndex = 0;

  function place(node: NewickNode, xStart: number): { y: number } {
    if (node.children.length === 0) {
      const y = PAD + leafIndex * ROW + ROW / 2;
      leafIndex += 1;
      const x = xStart + STEP;
      segments.push({ x1: xStart, y1: y, x2: x, y2: y });
      leaves.push({ name: node.name, x, y });
      return { y };
    }
    const x = xStart + STEP;
    const placed = node.children.map((child) => place(child, x));
    const first = placed[0];
    const last = placed[placed.length - 1];
    if (!first || !last) return { y: PAD };
    const y = (first.y + last.y) / 2;
    segments.push({ x1: xStart, y1: y, x2: x, y2: y });
    if (placed.length > 1) segments.push({ x1: x, y1: first.y, x2: x, y2: last.y });
    return { y };
  }

  place(root, 0);
  const maxX = leaves.reduce((max, leaf) => Math.max(max, leaf.x), STEP);
  return {
    width: maxX + 160,
    height: Math.max(leafIndex, 1) * ROW + PAD * 2,
    leaves,
    segments,
  };
}

/**
 * Case cells follow the link from Check matches. An unmatched isolate keeps blank cells.
 * A repeated sample ID gets one row, the first. The tree still draws every tip.
 */
export function sideBySideRows(
  runId: string,
  sampleIds: readonly string[],
  reviewed: readonly ReviewedIsolate[],
  lineList: KeptCaseColumns | null,
): SideBySideRow[] {
  const byKey = new Map(reviewed.map((item) => [item.isolate.key, item]));
  const headers = lineList?.headers ?? [];
  const uniqueIds = [...new Set(sampleIds.map((sampleId) => sampleId.trim()))];
  return uniqueIds.map((trimmed) => {
    const item = byKey.get(isolateKey(runId, trimmed));
    const row = item?.link && lineList ? rowForLink(lineList, trimmed, item.link) : undefined;
    return {
      key: isolateKey(runId, trimmed),
      sampleId: trimmed,
      matched: Boolean(item?.link && row),
      cells: headers.map((header) => (row ? cell(row, lineList?.headers.indexOf(header) ?? -1) : '')),
    };
  });
}

/**
 * The sample ID sits in the Case ID column or the Lab sample ID column, whichever `via` names.
 * The row must also carry the linked Case ID: matching skips rows with a blank Case ID.
 */
function rowForLink(lineList: KeptCaseColumns, sampleId: string, link: CaseLink): string[] | undefined {
  const index = columnIndexForUse(lineList, link.via);
  const caseIndex = columnIndexForUse(lineList, 'caseId');
  if (index < 0 || caseIndex < 0) return undefined;
  return lineList.rows.find((row) => cell(row, index) === sampleId && cell(row, caseIndex) === link.caseId);
}

function columnIndexForUse(lineList: KeptCaseColumns, use: CaseLink['via']): number {
  return lineList.headers.findIndex((header) => Object.hasOwn(lineList.uses, header) && lineList.uses[header] === use);
}

function cell(row: string[], index: number): string {
  if (index < 0) return '';
  return (row[index] ?? '').trim();
}
