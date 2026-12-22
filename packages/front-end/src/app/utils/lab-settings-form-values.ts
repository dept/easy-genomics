import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
import {
  DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
  DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
} from '@easy-genomics/shared-lib/src/app/utils/laboratory-run-progress-polling';

/**
 * The lab Settings form values on load: the current form values, overridden by the stored lab, then the load-time
 * defaults. The form uses the result both as its state and as the unedited baseline, so a default the stored lab
 * lacks never reads as an edit.
 *
 * - Retention uses `??` only: a stored 0 (never delete) must not become 6.
 * - The server never echoes back API keys or tokens, only `Has*` indicators, so the secret inputs start empty.
 * - The lab-wide notifications kill switch is no longer exposed in settings; it stays on so personal notification
 *   preferences can take effect. Absent already means on.
 */
export function labSettingsFormValues(currentFormValues: Laboratory, storedLab: Laboratory): Laboratory {
  const formValues = {
    ...currentFormValues,
    ...storedLab,
    RunRetentionMonths: storedLab.RunRetentionMonths ?? 6,
    RunListStatusPollIntervalSeconds:
      storedLab.RunListStatusPollIntervalSeconds ?? DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
    RunDetailProgressPollIntervalSeconds:
      storedLab.RunDetailProgressPollIntervalSeconds ?? DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
    HealthOmicsLlmApiKey: '',
    SeqeraLlmApiKey: '',
    MicroreactAccessToken: '',
    NotificationsEnabled: true,
  };
  return formValues;
}
