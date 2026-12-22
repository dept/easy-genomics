import { isFilenameRegexSafe } from '@easy-genomics/shared-lib/src/app/utils/filename-regex-safety';
import {
  groupFilenamesByRegex,
  type ProposedSample,
} from '@easy-genomics/shared-lib/src/app/utils/sample-regex-grouping';

export const INVALID_REGEX_MESSAGE = "This isn't a valid regular expression.";
export const UNSAFE_REGEX_MESSAGE =
  "This pattern isn't allowed. Simplify any repeated group, such as (a|b)* or (a+)+, and keep it under 256 characters.";

function describePatternProblem(pattern: string): string | undefined {
  if (!pattern) return undefined;
  try {
    new RegExp(pattern, 'i');
  } catch {
    return INVALID_REGEX_MESSAGE;
  }
  // A pattern the server would reject can also backtrack for minutes and freeze this tab.
  return isFilenameRegexSafe(pattern) ? undefined : UNSAFE_REGEX_MESSAGE;
}

export default function useRegexGroupingPreview(fileNames: Ref<string[]>, regexPattern: Ref<string>) {
  const proposedSets = ref<ProposedSample[]>([]);
  const unmatchedFiles = ref<string[]>([]);
  const patternError = computed(() => describePatternProblem(regexPattern.value));

  function resetPreview(): void {
    proposedSets.value = [];
    unmatchedFiles.value = [];
  }

  function refreshPreview(): void {
    if (patternError.value) {
      resetPreview();
      return;
    }
    const { sets, unmatched } = groupFilenamesByRegex(fileNames.value, regexPattern.value);
    proposedSets.value = sets;
    unmatchedFiles.value = unmatched;
  }

  watch(regexPattern, () => refreshPreview());
  watch(fileNames, () => refreshPreview());

  return { proposedSets, unmatchedFiles, patternError, refreshPreview, resetPreview };
}
