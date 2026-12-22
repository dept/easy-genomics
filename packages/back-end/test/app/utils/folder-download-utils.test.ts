import {
  folderDownloadArchiveKey,
  folderDownloadJobsPrefix,
  folderDownloadStatusKey,
} from '../../../src/app/utils/folder-download-utils';

describe('folder-download-utils', () => {
  const laboratory = { OrganizationId: 'org-1', LaboratoryId: 'lab-1' };
  const jobId = '61c86013-74f2-4d30-916a-70b03a97ba14';

  it('builds the jobs prefix inside the laboratory folder', () => {
    expect(folderDownloadJobsPrefix(laboratory)).toBe('org-1/lab-1/.downloads/jobs/');
  });

  it('builds the status key for a job', () => {
    expect(folderDownloadStatusKey(laboratory, jobId)).toBe(`org-1/lab-1/.downloads/jobs/${jobId}.json`);
  });

  it('builds the archive key for a job', () => {
    expect(folderDownloadArchiveKey(laboratory, jobId)).toBe(`org-1/lab-1/.downloads/archives/${jobId}.zip`);
  });
});
