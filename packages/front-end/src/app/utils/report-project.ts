import { ColumnUse, rowsKeptForLater } from '@FE/utils/case-line-list';

const STORAGE_KEY_PREFIX = 'easy-genomics.report-projects';
const READ_ERROR = 'Could not read the projects saved in this browser.';
const WRITE_ERROR = 'Could not update the projects saved in this browser. Its storage may be full or turned off.';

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

/** What this browser keeps about a saved project. The case rows are only in the downloaded file. */
export type ReportProjectSummary = {
  id: string;
  name: string;
  description: string;
  status: ReportProjectStatus;
  updatedAt: string;
  runKeys: string[];
};

export type ReportProjectStorageResult = { ok: true } | { ok: false; error: string };

export type ReportProjectDetails = Partial<Pick<ReportProjectSummary, 'name' | 'description' | 'status'>> & {
  updatedAt: string;
};

/** Entries per organization. Entries this version does not recognise are kept as they are. */
type Store = Record<string, unknown[]>;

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

/** The project file keeps only the columns kept for later steps. Not shown columns are left out. */
export function lineListForProjectFile(list: SavedLineList): SavedLineList {
  const kept = rowsKeptForLater(list.headers, list.rows, list.uses);
  const uses: Partial<Record<string, ColumnUse>> = {};
  for (const header of kept.headers) uses[header] = list.uses[header];
  return { fileName: list.fileName, headers: kept.headers, rows: kept.rows, uses, loadedAt: list.loadedAt };
}

export function listReportProjects(
  storage: Storage,
  userId: string,
  orgId: string,
): { ok: true; projects: ReportProjectSummary[] } | { ok: false; error: string } {
  const all = readAll(storage, userId);
  if (!all.ok) return all;
  const projects = orgEntries(all.store, orgId)
    .filter(isSummary)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return { ok: true, projects };
}

export function saveReportProjectSummary(
  storage: Storage,
  userId: string,
  orgId: string,
  file: ReportProjectFile,
): ReportProjectStorageResult {
  const saved: ReportProjectSummary = {
    id: file.id,
    name: file.name,
    description: file.description,
    status: file.status,
    updatedAt: file.updatedAt,
    runKeys: file.runs.map((run) => `${run.LaboratoryId}:${run.RunId}`),
  };
  return changeOrgEntries(storage, userId, orgId, (entries) => [
    saved,
    ...entries.filter((entry) => entryId(entry) !== file.id),
  ]);
}

/** Changes a listed project. A project that is not listed stays unlisted. */
export function updateReportProjectDetails(
  storage: Storage,
  userId: string,
  orgId: string,
  id: string,
  details: ReportProjectDetails,
): ReportProjectStorageResult {
  const name = details.name === undefined ? {} : { name: details.name.trim() || 'Report' };
  return changeOrgEntries(storage, userId, orgId, (entries) =>
    entries.map((entry) => (isSummary(entry) && entry.id === id ? { ...entry, ...details, ...name } : entry)),
  );
}

export function deleteReportProject(
  storage: Storage,
  userId: string,
  orgId: string,
  id: string,
): ReportProjectStorageResult {
  return changeOrgEntries(storage, userId, orgId, (entries) => entries.filter((entry) => entryId(entry) !== id));
}

function storageKey(userId: string): string {
  return `${STORAGE_KEY_PREFIX}.${userId}`;
}

function changeOrgEntries(
  storage: Storage,
  userId: string,
  orgId: string,
  change: (entries: unknown[]) => unknown[],
): ReportProjectStorageResult {
  const all = readAll(storage, userId);
  if (!all.ok) return all;
  try {
    storage.setItem(
      storageKey(userId),
      JSON.stringify({ ...all.store, [orgId]: change(orgEntries(all.store, orgId)) }),
    );
    return { ok: true };
  } catch (error) {
    console.error('Saving the report project list to browser storage failed', error);
    return { ok: false, error: WRITE_ERROR };
  }
}

function orgEntries(store: Store, orgId: string): unknown[] {
  const entries = Object.hasOwn(store, orgId) ? store[orgId] : undefined;
  return Array.isArray(entries) ? entries : [];
}

function readAll(storage: Storage, userId: string): { ok: true; store: Store } | { ok: false; error: string } {
  let text: string | null;
  try {
    text = storage.getItem(storageKey(userId));
  } catch (error) {
    console.error('Reading the report project list from browser storage failed', error);
    return { ok: false, error: READ_ERROR };
  }
  try {
    const parsed = JSON.parse(text ?? '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return { ok: true, store: {} };
    return { ok: true, store: parsed as Store };
  } catch {
    // An unreadable list cannot be recovered, so the next save starts a new one.
    return { ok: true, store: {} };
  }
}

function entryId(entry: unknown): unknown {
  return entry && typeof entry === 'object' ? (entry as Record<string, unknown>).id : undefined;
}

function isSummary(value: unknown): value is ReportProjectSummary {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.description !== 'string') {return false;}
  if (record.status !== 'in-progress' && record.status !== 'exported') return false;
  if (typeof record.updatedAt !== 'string') return false;
  return Array.isArray(record.runKeys) && record.runKeys.every((key) => typeof key === 'string');
}

function isProject(value: unknown): value is ReportProjectFile {
  if (!value || typeof value !== 'object') return false;
  const record = value as Record<string, unknown>;
  if (record.kind !== 'easy-genomics-report' || record.version !== 1) return false;
  if (typeof record.id !== 'string' || typeof record.name !== 'string' || typeof record.description !== 'string') {return false;}
  if (record.status !== 'in-progress' && record.status !== 'exported') return false;
  if (typeof record.updatedAt !== 'string' || typeof record.activeRunKey !== 'string') return false;
  if (!Array.isArray(record.undoneKeys) || !record.undoneKeys.every((key) => typeof key === 'string')) return false;
  if (!Array.isArray(record.selectedRowKeys) || !record.selectedRowKeys.every((key) => typeof key === 'string')) {return false;}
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
