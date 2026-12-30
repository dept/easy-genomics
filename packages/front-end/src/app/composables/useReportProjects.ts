import {
  deleteReportProject,
  listReportProjects,
  parseReportProject,
  reportProjectFilename,
  saveReportProjectSummary,
  serializeReportProject,
  updateReportProjectDetails,
  type ReportProjectDetails,
  type ReportProjectFile,
  type ReportProjectStorageResult,
  type ReportProjectSummary,
} from '@FE/utils/report-project';

const NO_USER_ERROR = 'Sign in again to use the projects saved in this browser.';

/**
 * Report project files and the list this browser keeps of them for the signed-in person.
 * The list holds names, dates, status and runs. The case rows are only in the downloaded file.
 */
export default function useReportProjects(orgId: MaybeRefOrGetter<string>) {
  const userStore = useUserStore();
  const toast = useToastStore();

  function list(): ReportProjectSummary[] {
    const userId = userStore.currentUserDetails.id;
    if (!userId) {
      toast.error(NO_USER_ERROR);
      return [];
    }
    const result = listReportProjects(localStorage, userId, toValue(orgId));
    if (!result.ok) {
      toast.error(result.error);
      return [];
    }
    return result.projects;
  }

  async function readFile(event: Event): Promise<ReportProjectFile | null> {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = '';
    if (!file) return null;
    let text: string;
    try {
      text = await file.text();
    } catch (error) {
      console.error(error);
      toast.error('Could not read that file.');
      return null;
    }
    const parsed = parseReportProject(text);
    if ('error' in parsed) {
      toast.error(parsed.error);
      return null;
    }
    return parsed;
  }

  /** Downloads the file first, so a full or blocked browser storage never costs the person their file. */
  function save(file: ReportProjectFile): boolean {
    try {
      download(file);
    } catch (error) {
      console.error(error);
      toast.error('Could not download the project file.');
      return false;
    }
    const result = forSignedInUser((userId) => saveReportProjectSummary(localStorage, userId, toValue(orgId), file));
    if (!result.ok) toast.error(`The project file was downloaded. ${result.error}`);
    return true;
  }

  /** Changes a listed project. A project that is not listed stays unlisted. */
  function updateDetails(id: string, details: ReportProjectDetails): boolean {
    const result = forSignedInUser((userId) =>
      updateReportProjectDetails(localStorage, userId, toValue(orgId), id, details),
    );
    if (!result.ok) toast.error(result.error);
    return result.ok;
  }

  function remove(id: string): boolean {
    const result = forSignedInUser((userId) => deleteReportProject(localStorage, userId, toValue(orgId), id));
    if (!result.ok) toast.error(result.error);
    return result.ok;
  }

  function forSignedInUser(change: (userId: string) => ReportProjectStorageResult): ReportProjectStorageResult {
    const userId = userStore.currentUserDetails.id;
    return userId ? change(userId) : { ok: false, error: NO_USER_ERROR };
  }

  function download(file: ReportProjectFile) {
    const blob = new Blob([serializeReportProject(file)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = reportProjectFilename(file.name);
    link.click();
    URL.revokeObjectURL(url);
  }

  return { list, readFile, save, updateDetails, remove };
}
