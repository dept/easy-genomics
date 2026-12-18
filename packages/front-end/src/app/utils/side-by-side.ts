import { SharedLaboratoryRunResults } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/epidemiologist-sharing';
import { KeptCaseColumns } from '@FE/utils/case-line-list';
import {
  isolateKey,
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

/** Case cells follow the link from Check matches. An unmatched isolate keeps blank cells. */
export function sideBySideRows(
  runId: string,
  sampleIds: readonly string[],
  reviewed: readonly ReviewedIsolate[],
  lineList: KeptCaseColumns | null,
): SideBySideRow[] {
  const byKey = new Map(reviewed.map((item) => [item.isolate.key, item]));
  const headers = lineList?.headers ?? [];
  return sampleIds.map((sampleId) => {
    const trimmed = sampleId.trim();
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

function rowForLink(
  lineList: KeptCaseColumns,
  sampleId: string,
  link: { caseId: string; reason: string },
): string[] | undefined {
  if (link.reason === 'Same ID') {
    const caseHeader = lineList.headers.find(
      (header) => Object.hasOwn(lineList.uses, header) && lineList.uses[header] === 'caseId',
    );
    const index = caseHeader === undefined ? -1 : lineList.headers.indexOf(caseHeader);
    return lineList.rows.find((row) => cell(row, index) === sampleId);
  }
  const index = lineList.headers.indexOf(link.reason);
  if (index < 0) return undefined;
  return lineList.rows.find((row) => cell(row, index) === sampleId);
}

function cell(row: string[], index: number): string {
  if (index < 0) return '';
  return (row[index] ?? '').trim();
}
