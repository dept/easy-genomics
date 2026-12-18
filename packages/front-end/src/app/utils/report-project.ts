import { ColumnUse } from '@FE/utils/case-line-list';

const STORAGE_KEY = 'easy-genomics.report-projects';

export type ReportProjectStatus = 'in-progress' | 'exported';

export type SavedLineList = {
  fileName: string;
  headers: string[];
  rows: string[][];
  uses: Partial<Record<string, ColumnUse>>;
  loadedAt?: string;
};

export type SavedReportRun = {
  OrganizationId: string;
  LaboratoryId: string;
  RunId: string;
  RunName: string;
};

/** Downloaded project. Trees and matrices are loaded again from shared runs. */
export type ReportProjectFile = {
  kind: 'easy-genomics-report';
  version: 1;
  id: string;
  name: string;
  description: string;
  status: ReportProjectStatus;
  updatedAt: string;
  lineList: SavedLineList | null;
  undoneKeys: string[];
  runs: SavedReportRun[];
  activeRunKey: string;
  selectedRowKeys: string[];
};

export type ReportProjectSummary = {
  id: string;
  name: string;
  description: string;
  status: ReportProjectStatus;
  updatedAt: string;
};

type Store = Record<string, ReportProjectFile[]>;

export function reportProjectFilename(name: string): string {
  const safe = name.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return `${safe || 'report'}.eg-report.json`;
}

export function reportStatusLabel(status: ReportProjectStatus): string {
  return status === 'exported' ? 'Exported' : 'In progress';
}

export function serializeReportProject(file: ReportProjectFile): string {
  return JSON.stringify(file);
}

export function parseReportProject(text: string): ReportProjectFile | { error: string } {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { error: 'That file is not a report project.' };
  }
  if (!isProject(value)) return { error: 'That file is not a report project.' };
  return value;
}

export function listReportProjects(storage: Storage, orgId: string): ReportProjectSummary[] {
  return readOrg(storage, orgId)
    .map(summary)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}

export function readReportProject(storage: Storage, orgId: string, id: string): ReportProjectFile | null {
  return readOrg(storage, orgId).find((file) => file.id === id) ?? null;
}

export function writeReportProject(storage: Storage, orgId: string, file: ReportProjectFile): void {
  const all = readAll(storage);
  const projects = readOrg(storage, orgId).filter((item) => item.id !== file.id);
  all[orgId] = [file, ...projects];
  storage.setItem(STORAGE_KEY, JSON.stringify(all));
}

export function updateReportProjectDetails(
  storage: Storage,
  orgId: string,
  id: string,
  details: { name: string; description: string; updatedAt: string },
): void {
  const current = readReportProject(storage, orgId, id);
  if (!current) return;
  writeReportProject(storage, orgId, {
    ...current,
    name: details.name.trim() || 'Report',
    description: details.description,
    updatedAt: details.updatedAt,
  });
}

function summary(file: ReportProjectFile): ReportProjectSummary {
  return {
    id: file.id,
    name: file.name,
    description: file.description,
    status: file.status,
    updatedAt: file.updatedAt,
  };
}

function readOrg(storage: Storage, orgId: string): ReportProjectFile[] {
  const projects = readAll(storage)[orgId];
  if (!Array.isArray(projects)) return [];
  return projects.filter(isProject);
}

function readAll(storage: Storage): Store {
  try {
    const parsed = JSON.parse(storage.getItem(STORAGE_KEY) ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Store;
  } catch {
    return {};
  }
}

function isProject(value: unknown): value is ReportProjectFile {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.kind !== 'easy-genomics-report' || record.version !== 1) return false;
  if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.description !== 'string') return false;
  if (record.status !== 'in-progress' && record.status !== 'exported') return false;
  if (typeof record.updatedAt !== 'string' || typeof record.activeRunKey !== 'string') return false;
  if (!Array.isArray(record.undoneKeys) || !record.undoneKeys.every((key) => typeof key === 'string')) return false;
  if (!Array.isArray(record.selectedRowKeys) || !record.selectedRowKeys.every((key) => typeof key === 'string')) return false;
  if (!Array.isArray(record.runs) || !record.runs.every(isRun)) return false;
  return record.lineList === null || isLineList(record.lineList);
}

function isRun(value: unknown): value is SavedReportRun {
  if (!value || typeof value !== 'object') return false;
  const run = value as Record<string, unknown>;
  return [run.OrganizationId, run.LaboratoryId, run.RunId, run.RunName].every((item) => typeof item === 'string');
}

function isLineList(value: unknown): value is SavedLineList {
  if (!value || typeof value !== 'object') return false;
  const list = value as Record<string, unknown>;
  if (typeof list.fileName !== 'string' || !Array.isArray(list.headers) || !Array.isArray(list.rows)) return false;
  if (!list.uses || typeof list.uses !== 'object') return false;
  return list.headers.every((header) => typeof header === 'string') && list.rows.every(isRow);
}

function isRow(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((cell) => typeof cell === 'string');
}
