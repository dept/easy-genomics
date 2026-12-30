import { laboratoryPrefix } from '@BE/utils/s3-uri-utils';

type LaboratoryFolder = { OrganizationId: string; LaboratoryId: string };

const FOLDER_DOWNLOAD_JOBS_PREFIX = '.downloads/jobs';
const FOLDER_DOWNLOAD_ARCHIVES_PREFIX = '.downloads/archives';

export function folderDownloadJobsPrefix(laboratory: LaboratoryFolder): string {
  return `${laboratoryPrefix(laboratory)}${FOLDER_DOWNLOAD_JOBS_PREFIX}/`;
}

export function folderDownloadStatusKey(laboratory: LaboratoryFolder, jobId: string): string {
  return `${folderDownloadJobsPrefix(laboratory)}${jobId}.json`;
}

export function folderDownloadArchiveKey(laboratory: LaboratoryFolder, jobId: string): string {
  return `${laboratoryPrefix(laboratory)}${FOLDER_DOWNLOAD_ARCHIVES_PREFIX}/${jobId}.zip`;
}
