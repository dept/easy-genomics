import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import {
  DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
  DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
} from '@easy-genomics/shared-lib/src/app/utils/laboratory-run-progress-polling';
import { labSettingsFormValues } from '../../../src/app/utils/lab-settings-form-values';

type FormValues = Laboratory & Record<string, unknown>;

function currentFormValues(overrides: Record<string, unknown> = {}): FormValues {
  return {
    Name: '',
    Description: '',
    S3Bucket: '',
    RunRetentionMonths: 6,
    RunListStatusPollIntervalSeconds: DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
    RunDetailProgressPollIntervalSeconds: DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
    NextFlowTowerEnabled: false,
    NextFlowTowerAccessToken: '',
    GitHubAccessToken: '',
    MicroreactAccessToken: '',
    AwsHealthOmicsEnabled: false,
    HealthOmicsLlmApiKey: '',
    SeqeraLlmApiKey: '',
    HealthOmicsLogEnrichmentEnabled: false,
    FailureAnalysisEnabled: true,
    NotificationsEnabled: true,
    ...overrides,
  } as unknown as FormValues;
}

function storedLab(overrides: Partial<Laboratory> = {}): Laboratory {
  return {
    OrganizationId: 'org-1',
    LaboratoryId: 'lab-1',
    Name: 'Test Laboratory',
    Status: 'Active',
    S3Bucket: 'lab-bucket',
    ...overrides,
  };
}

describe('labSettingsFormValues', () => {
  it('keeps a form default the stored lab does not have', () => {
    const result = labSettingsFormValues(currentFormValues(), storedLab());

    expect(result.HealthOmicsLogEnrichmentEnabled).toBe(false);
    expect(result.FailureAnalysisEnabled).toBe(true);
  });

  it('stored values override current form values', () => {
    const result = labSettingsFormValues(
      currentFormValues(),
      storedLab({ HealthOmicsLogEnrichmentEnabled: true, NextFlowTowerEnabled: true, Name: 'Stored' }),
    );

    expect(result.HealthOmicsLogEnrichmentEnabled).toBe(true);
    expect(result.NextFlowTowerEnabled).toBe(true);
    expect(result.Name).toBe('Stored');
  });

  it('defaults retention to 6 months when the stored lab has none', () => {
    const result = labSettingsFormValues(currentFormValues({ RunRetentionMonths: 12 }), storedLab());

    expect(result.RunRetentionMonths).toBe(6);
  });

  it('keeps a stored retention of 0', () => {
    const result = labSettingsFormValues(currentFormValues(), storedLab({ RunRetentionMonths: 0 }));

    expect(result.RunRetentionMonths).toBe(0);
  });

  it('defaults the refresh intervals when the stored lab has none', () => {
    const result = labSettingsFormValues(
      currentFormValues({ RunListStatusPollIntervalSeconds: 99, RunDetailProgressPollIntervalSeconds: 99 }),
      storedLab(),
    );

    expect(result.RunListStatusPollIntervalSeconds).toBe(DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS);
    expect(result.RunDetailProgressPollIntervalSeconds).toBe(DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS);
  });

  it('blanks the secret inputs', () => {
    const result = labSettingsFormValues(
      currentFormValues({ HealthOmicsLlmApiKey: 'typed', SeqeraLlmApiKey: 'typed', MicroreactAccessToken: 'typed' }),
      storedLab(),
    ) as FormValues;

    expect(result.HealthOmicsLlmApiKey).toBe('');
    expect(result.SeqeraLlmApiKey).toBe('');
    expect(result.MicroreactAccessToken).toBe('');
  });

  it('turns lab notifications on', () => {
    const result = labSettingsFormValues(currentFormValues(), storedLab({ NotificationsEnabled: false }));

    expect(result.NotificationsEnabled).toBe(true);
  });

  it('does not modify its inputs', () => {
    const current = currentFormValues({ HealthOmicsLlmApiKey: 'typed' });
    const stored = storedLab({ NotificationsEnabled: false });
    const currentCopy = structuredClone(current);
    const storedCopy = structuredClone(stored);

    labSettingsFormValues(current, stored);

    expect(current).toEqual(currentCopy);
    expect(stored).toEqual(storedCopy);
  });
});
