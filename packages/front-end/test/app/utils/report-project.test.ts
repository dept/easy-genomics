import {
  listReportProjects,
  parseReportProject,
  readReportProject,
  reportProjectFilename,
  serializeReportProject,
  updateReportProjectDetails,
  writeReportProject,
  type ReportProjectFile,
} from '../../../src/app/utils/report-project';

const project: ReportProjectFile = {
  kind: 'easy-genomics-report',
  version: 1,
  id: 'project-1',
  name: 'Listeria ward',
  description: 'December cases',
  status: 'in-progress',
  updatedAt: '2026-12-18T18:00:00.000Z',
  lineList: {
    fileName: 'cases.csv',
    headers: ['case_id', 'county'],
    rows: [['S1', 'Dane']],
    uses: { case_id: 'caseId', county: 'keep' },
    loadedAt: '2026-12-18T17:00:00.000Z',
  },
  undoneKeys: ['run-1\nS1'],
  runs: [{ OrganizationId: 'org-1', LaboratoryId: 'lab-1', RunId: 'run-1', RunName: 'Listeria' }],
  activeRunKey: 'lab-1:run-1',
  selectedRowKeys: ['run-1\nS9'],
};

function memoryStorage(): Storage {
  const values = new Map<string, string>();
  return {
    get length() {
      return values.size;
    },
    clear: () => values.clear(),
    getItem: (key) => values.get(key) ?? null,
    key: (index) => [...values.keys()][index] ?? null,
    removeItem: (key) => values.delete(key),
    setItem: (key, value) => values.set(key, value),
  };
}

describe('report project file', () => {
  it('round-trips the line list, mapping, decisions, runs, and selection without tree text', () => {
    const text = serializeReportProject(project);
    expect(text).not.toContain('Contents');
    expect(parseReportProject(text)).toEqual(project);
    expect(reportProjectFilename('Listeria ward')).toBe('Listeria-ward.eg-report.json');
  });

  it('rejects a file that is not a project', () => {
    expect(parseReportProject('{"kind":"other"}')).toEqual({ error: 'That file is not a report project.' });
    expect(parseReportProject('not json')).toEqual({ error: 'That file is not a report project.' });
  });
});

describe('report project list', () => {
  it('keeps projects in the given storage after a description edit and an export', () => {
    const storage = memoryStorage();
    writeReportProject(storage, 'org-1', project);
    writeReportProject(storage, 'org-1', { ...project, id: 'project-2', name: 'Older', updatedAt: '2026-12-01T00:00:00.000Z' });

    updateReportProjectDetails(storage, 'org-1', 'project-1', {
      name: 'Listeria ward',
      description: 'Updated note',
      updatedAt: '2026-12-18T19:00:00.000Z',
    });
    const saved = readReportProject(storage, 'org-1', 'project-1');
    writeReportProject(storage, 'org-1', { ...saved!, status: 'exported', updatedAt: '2026-12-18T20:00:00.000Z' });

    expect(listReportProjects(storage, 'org-1').map((item) => [item.name, item.status, item.description])).toEqual([
      ['Listeria ward', 'exported', 'Updated note'],
      ['Older', 'in-progress', 'December cases'],
    ]);
    expect(listReportProjects(storage, 'org-2')).toEqual([]);
    expect(readReportProject(storage, 'org-1', 'project-1')?.lineList?.rows).toEqual([['S1', 'Dane']]);
  });
});
