import {
  deleteReportProject,
  lineListForProjectFile,
  listReportProjects,
  parseReportProject,
  reportProjectFilename,
  saveReportProjectSummary,
  serializeReportProject,
  updateReportProjectDetails,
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

function storedText(storage: Storage): string {
  return [...Array(storage.length).keys()].map((index) => storage.getItem(storage.key(index)!) ?? '').join('\n');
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

  it('keeps only the kept columns of the line list', () => {
    const saved = lineListForProjectFile({
      fileName: 'cases.csv',
      headers: ['case_id', 'patient_name', 'county', 'lab_id'],
      rows: [
        ['C1', 'Ann Smith', 'Dane', 'S1'],
        ['C2', 'Bo Lee', 'Iowa', 'S2'],
      ],
      uses: { case_id: 'caseId', county: 'keep', lab_id: 'labSampleId' },
      loadedAt: '2026-12-18T17:00:00.000Z',
    });

    expect(saved).toEqual({
      fileName: 'cases.csv',
      headers: ['case_id', 'county', 'lab_id'],
      rows: [
        ['C1', 'Dane', 'S1'],
        ['C2', 'Iowa', 'S2'],
      ],
      uses: { case_id: 'caseId', county: 'keep', lab_id: 'labSampleId' },
      loadedAt: '2026-12-18T17:00:00.000Z',
    });
    expect(JSON.stringify(saved)).not.toContain('Ann Smith');
  });
});

describe('report project list', () => {
  it('stores names, dates, status, and run keys but no case rows', () => {
    const storage = memoryStorage();
    expect(saveReportProjectSummary(storage, 'user-1', 'org-1', project)).toEqual({ ok: true });

    expect(listReportProjects(storage, 'user-1', 'org-1')).toEqual({
      ok: true,
      projects: [
        {
          id: 'project-1',
          name: 'Listeria ward',
          description: 'December cases',
          status: 'in-progress',
          updatedAt: '2026-12-18T18:00:00.000Z',
          runKeys: ['lab-1:run-1'],
        },
      ],
    });
    const text = storedText(storage);
    expect(text).not.toContain('Dane');
    expect(text).not.toContain('case_id');
    expect(text).not.toContain('run-1\\nS9');
  });

  it('keeps each person and organization apart', () => {
    const storage = memoryStorage();
    saveReportProjectSummary(storage, 'user-1', 'org-1', project);

    expect(listReportProjects(storage, 'user-2', 'org-1')).toEqual({ ok: true, projects: [] });
    expect(listReportProjects(storage, 'user-1', 'org-2')).toEqual({ ok: true, projects: [] });
  });

  it('updates details and status, sorts by last edit, and deletes', () => {
    const storage = memoryStorage();
    saveReportProjectSummary(storage, 'user-1', 'org-1', project);
    saveReportProjectSummary(storage, 'user-1', 'org-1', {
      ...project,
      id: 'project-2',
      name: 'Older',
      updatedAt: '2026-12-01T00:00:00.000Z',
    });

    updateReportProjectDetails(storage, 'user-1', 'org-1', 'project-1', {
      description: 'Updated note',
      updatedAt: '2026-12-18T19:00:00.000Z',
    });
    updateReportProjectDetails(storage, 'user-1', 'org-1', 'project-1', {
      status: 'exported',
      updatedAt: '2026-12-18T20:00:00.000Z',
    });

    const listed = listReportProjects(storage, 'user-1', 'org-1');
    expect(listed.ok && listed.projects.map((item) => [item.name, item.status, item.description])).toEqual([
      ['Listeria ward', 'exported', 'Updated note'],
      ['Older', 'in-progress', 'December cases'],
    ]);

    expect(deleteReportProject(storage, 'user-1', 'org-1', 'project-1')).toEqual({ ok: true });
    const afterDelete = listReportProjects(storage, 'user-1', 'org-1');
    expect(afterDelete.ok && afterDelete.projects.map((item) => item.id)).toEqual(['project-2']);
  });

  it('keeps entries it does not recognise when it writes', () => {
    const storage = memoryStorage();
    const future = { id: 'project-9', version: 2, name: 'From a newer version' };
    storage.setItem('easy-genomics.report-projects.user-1', JSON.stringify({ 'org-1': [future], 'org-2': ['other'] }));

    saveReportProjectSummary(storage, 'user-1', 'org-1', project);
    deleteReportProject(storage, 'user-1', 'org-1', 'project-1');

    expect(JSON.parse(storage.getItem('easy-genomics.report-projects.user-1')!)).toEqual({
      'org-1': [future],
      'org-2': ['other'],
    });
    expect(listReportProjects(storage, 'user-1', 'org-1')).toEqual({ ok: true, projects: [] });
  });

  it('returns an error instead of throwing when the browser refuses the write', () => {
    const storage = memoryStorage();
    storage.setItem = () => {
      throw new Error('QuotaExceededError');
    };
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(saveReportProjectSummary(storage, 'user-1', 'org-1', project)).toEqual({
      ok: false,
      error: expect.any(String),
    });
    expect(consoleError).toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it('returns an error instead of throwing when the browser refuses the read', () => {
    const storage = memoryStorage();
    storage.getItem = () => {
      throw new Error('SecurityError');
    };
    const consoleError = jest.spyOn(console, 'error').mockImplementation(() => undefined);

    expect(listReportProjects(storage, 'user-1', 'org-1')).toEqual({ ok: false, error: expect.any(String) });
    consoleError.mockRestore();
  });
});
