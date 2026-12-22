import {
  groupFilenamesByRegex,
  REGEX_GROUPING_PRESETS,
} from '@easy-genomics/shared-lib/src/app/utils/sample-regex-grouping';
// vue is provided by Nuxt, not declared in this package's package.json
// eslint-disable-next-line import/no-extraneous-dependencies
import { computed, nextTick, ref, watch } from 'vue';

import useRegexGroupingPreview, {
  INVALID_REGEX_MESSAGE,
  UNSAFE_REGEX_MESSAGE,
} from '../../../src/app/composables/useRegexGroupingPreview';

jest.mock('@easy-genomics/shared-lib/src/app/utils/sample-regex-grouping', () => {
  const actual = jest.requireActual('@easy-genomics/shared-lib/src/app/utils/sample-regex-grouping');
  return { ...actual, groupFilenamesByRegex: jest.fn(actual.groupFilenamesByRegex) };
});

// useRegexGroupingPreview relies on Nuxt auto-imports (no explicit import).
(global as any).ref = ref;
(global as any).computed = computed;
(global as any).watch = watch;

const mockGroupFilenamesByRegex = groupFilenamesByRegex as jest.MockedFunction<typeof groupFilenamesByRegex>;

// The last name is the ticket's reproduction: it makes `(a|a)*$` backtrack for minutes.
const FILES = ['run1/A_R1.fastq.gz', 'run1/A_R2.fastq.gz', `${'a'.repeat(27)}!.fastq.gz`];
const DEFAULT_PATTERN = REGEX_GROUPING_PRESETS.any_separator_r1_r2.pattern;

function setUp(pattern: string) {
  const fileNames = ref<string[]>([...FILES]);
  const regexPattern = ref(pattern);
  const preview = useRegexGroupingPreview(fileNames, regexPattern);
  return { fileNames, regexPattern, ...preview };
}

describe('useRegexGroupingPreview', () => {
  beforeEach(() => {
    mockGroupFilenamesByRegex.mockClear();
  });

  it.each(['(a|a)*$', '(a|a)*ass', '^(a|aa)+$', '(a+)+$'])('rejects %s without running it', (pattern) => {
    const { patternError, proposedSets, unmatchedFiles, refreshPreview } = setUp(pattern);

    refreshPreview();

    expect(patternError.value).toBe(UNSAFE_REGEX_MESSAGE);
    expect(mockGroupFilenamesByRegex).not.toHaveBeenCalled();
    expect(proposedSets.value).toEqual([]);
    expect(unmatchedFiles.value).toEqual([]);
  });

  it.each(Object.entries(REGEX_GROUPING_PRESETS))('groups with the %s preset', (_key, preset) => {
    const { patternError, refreshPreview } = setUp(preset.pattern);

    refreshPreview();

    expect(patternError.value).toBeUndefined();
    expect(mockGroupFilenamesByRegex).toHaveBeenCalled();
  });

  it('pairs both reads of a sample with the default preset', () => {
    const { proposedSets, refreshPreview } = setUp(DEFAULT_PATTERN);

    refreshPreview();

    expect(proposedSets.value).toHaveLength(1);
    expect(proposedSets.value[0].sampleId).toBe('A');
    expect(proposedSets.value[0].files).toHaveLength(2);
  });

  it('reports an incomplete group as invalid, not unsafe', () => {
    const { patternError } = setUp('(?<sample>');

    expect(patternError.value).toBe(INVALID_REGEX_MESSAGE);
  });

  it('shows no message for an empty pattern', () => {
    const { patternError } = setUp('');

    expect(patternError.value).toBeUndefined();
  });

  it('clears an earlier preview when the pattern becomes unsafe', async () => {
    const { regexPattern, proposedSets, refreshPreview } = setUp(DEFAULT_PATTERN);
    refreshPreview();
    expect(proposedSets.value).toHaveLength(1);

    regexPattern.value = '(a+)+$';
    await nextTick();

    expect(proposedSets.value).toEqual([]);
  });

  it('does not run an unsafe pattern when the file list changes', async () => {
    const { fileNames } = setUp('(a|a)*$');

    fileNames.value = [`${'a'.repeat(20)}!.fastq.gz`];
    await nextTick();

    expect(mockGroupFilenamesByRegex).not.toHaveBeenCalled();
  });

  it('groups again once a preset replaces a rejected pattern', async () => {
    const { regexPattern, patternError, proposedSets, refreshPreview } = setUp('(a|a)*$');
    refreshPreview();

    regexPattern.value = DEFAULT_PATTERN;
    await nextTick();

    expect(patternError.value).toBeUndefined();
    expect(proposedSets.value).toHaveLength(1);
  });
});
