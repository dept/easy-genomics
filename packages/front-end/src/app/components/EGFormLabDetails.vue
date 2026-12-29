<script setup lang="ts">
  import {
    LabDetails,
    LabNameSchema,
    LabDescriptionSchema,
    NextFlowTowerApiBaseUrlSchema,
    NextFlowTowerAccessTokenSchema,
    GitHubAccessTokenSchema,
    RunDetailProgressPollIntervalSecondsSchema,
    RunListStatusPollIntervalSecondsSchema,
    NextFlowTowerWorkspaceIdSchema,
    RunRetentionMonthsSchema,
    NetworkingModeSchema,
    VpcConfigurationNameSchema,
    LlmModelIdSchema,
    LlmApiKeySchema,
    LabDetailsFormModeEnum,
    LabDetailsFormMode,
  } from '@FE/types/labs';
  import { AutoCompleteOptionsEnum } from '@FE/types/forms';
  import { DEFAULT_BEDROCK_MODEL_ID, withCustomModelOption } from '@FE/utils/llm-model-options';
  import { FormError, FormErrorEvent } from '#ui/types';
  import { Laboratory } from '@easy-genomics/shared-lib/src/app/types/easy-genomics/laboratory';
  import { ButtonSizeEnum, ButtonVariantEnum } from '@FE/types/buttons';
  import { useLabsStore, useToastStore, useUiStore } from '@FE/stores';
  import { maybeAddFieldValidationErrors } from '@FE/utils/form-utils';
  import { splitCommaSeparatedList } from '@FE/utils/string-utils';
  import { extractApiErrorMessage, formatValidationIssues } from '@FE/utils/api-utils';
  import {
    CreateLaboratory,
    CreateLaboratorySchema,
    LaboratoryResultsS3UriSchema,
    ReadLaboratorySchema,
    UpdateLaboratory,
    UpdateLaboratorySchema,
  } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory';
  import { UpdateLaboratoryUserNotificationPreferenceSchema } from '@easy-genomics/shared-lib/src/app/schema/easy-genomics/laboratory-user';
  import { ERROR_CODES } from '@easy-genomics/shared-lib/src/app/constants/errorMessages';
  import {
    DEFAULT_RUN_DETAIL_PROGRESS_POLL_INTERVAL_SECONDS,
    DEFAULT_RUN_LIST_STATUS_POLL_INTERVAL_SECONDS,
  } from '@easy-genomics/shared-lib/src/app/utils/laboratory-run-progress-polling';
  import { fetchLabS3BucketOptions } from '@FE/utils/lab-s3-bucket-options';
  import { labSettingsBucketSaveState } from '@FE/utils/lab-settings-bucket-save-state';
  import { createLabFooterMessage } from '@FE/utils/create-lab-footer';
  import { labSettingsFormValues } from '@FE/utils/lab-settings-form-values';
  import {
    buildAiFailureAnalysisBadge,
    showsAiFailureAnalysisProviderHint,
  } from '@FE/utils/lab-settings-ai-failure-analysis';
  import {
    networkingMenuOptions,
    networkingMenuText,
    networkingMenuValue,
    networkingStateFromMenu,
  } from '@FE/utils/lab-networking-selection';

  const props = withDefaults(
    defineProps<{
      formMode?: LabDetailsFormMode;
    }>(),
    {
      formMode: LabDetailsFormModeEnum.enum.Edit,
    },
  );

  const emit = defineEmits<{
    (event: 'updated'): void;
  }>();

  const { $api } = useNuxtApp();
  const $route = useRoute();
  const router = useRouter();

  const orgsStore = useOrgsStore();
  const userStore = useUserStore();

  const labId: string = $route.params.labId as string;

  const settingsHeadingId = 'lab-settings-heading';
  const seqeraToggleLabelId = 'lab-settings-seqera-toggle-label';
  const healthOmicsToggleLabelId = 'lab-settings-healthomics-toggle-label';
  const runsListPollHelpId = 'lab-settings-runs-list-poll-help';
  const runDetailPollHelpId = 'lab-settings-run-detail-poll-help';
  const seqeraSectionId = 'lab-settings-seqera-section';
  const healthOmicsSectionId = 'lab-settings-healthomics-section';
  const networkingHelpId = 'lab-settings-networking-help';
  const notifyOwnRunsToggleLabelId = 'lab-settings-notify-own-runs-toggle-label';
  const notifyLabRunsToggleLabelId = 'lab-settings-notify-lab-runs-toggle-label';
  const notifyLabRunsAdditionalEmailsInputId = 'lab-settings-notify-lab-runs-additional-emails-input';

  const formMode = ref(props.formMode);
  const s3Directories = ref([]);
  const isLoadingBuckets = ref(false);
  const isLoadingFormData = ref(props.formMode !== LabDetailsFormModeEnum.enum.Create);
  const canSubmit = ref(false);

  const isEditing = computed<boolean>(() => formMode.value !== LabDetailsFormModeEnum.enum.ReadOnly);
  const isCreateMode = computed<boolean>(() => formMode.value === LabDetailsFormModeEnum.enum.Create);

  const hasTriedToCreate = ref(false);
  const createValidationErrors = ref<FormError[]>([]);

  const defaultState: LabDetails = {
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
    MicroreactEnabled: false,
    S3DeliveryEnabled: false,
    ResultsBucketUri: '',
    ResultsDestinations: [],
    NextFlowTowerWorkspaceId: '',
    NextFlowTowerApiBaseUrl: orgsStore.orgs[userStore.currentOrgId || '']?.NextFlowTowerApiBaseUrl || '',
    AwsHealthOmicsEnabled: false,
    AwsHealthOmicsNetworkingMode: 'RESTRICTED',
    AwsHealthOmicsVpcConfigurationName: '',
    HealthOmicsLlmProvider: undefined,
    HealthOmicsLlmModelId: '',
    HealthOmicsLlmApiKey: '',
    SeqeraLlmProvider: undefined,
    SeqeraLlmModelId: '',
    SeqeraLlmApiKey: '',
    HealthOmicsLogEnrichmentEnabled: false,
    // Backend kill-switch semantics: absent/undefined means enabled, only `=== false` disables.
    FailureAnalysisEnabled: true,
    NotificationsEnabled: true,
  };

  const state = ref({ ...defaultState } as Laboratory);

  /**
   * Edit Mode and Next Flow Tower Access Token Field
   *
   * Custom logic is required for managing the possible states of the Next Flow Tower Access Token field
   * when in Edit Mode.
   *
   * This is due to the value from the database being the encrypted token. The user should not be able
   * to toggle the password visibility of the field unless they have made a change to the field. This is
   * because they user will not be able to compare the encrypted value with the value previously set.
   */

  // Edit Mode
  // Store the lab details from the server to support the cancel button in Edit mode
  const uneditedLabDetails: Ref<Laboratory | undefined> = ref(undefined);

  // Edit Mode
  // Determine if the NextFlowTowerAccessToken field is being edited to assist with
  // the password field display state
  const isEditingNextFlowTowerAccessToken = ref(false);
  const isEditingGitHubAccessToken = ref(false);
  const isEditingMicroreactAccessToken = ref(false);
  // Replace-token UX: hide the password field until the admin explicitly chooses to replace
  // a saved token (or there is no saved token yet).
  const isReplacingGitHubAccessToken = ref(false);
  const isReplacingNextFlowTowerAccessToken = ref(false);
  const isReplacingMicroreactAccessToken = ref(false);
  /** When true, submit sends MicroreactAccessToken: '' so the back-end deletes the SSM parameter. */
  const shouldClearMicroreactAccessToken = ref(false);

  // Sections start collapsed. Create mode opens General and Storage so the required lab name and
  // S3 bucket stay visible.
  const sectionOpen = reactive({
    general: isCreateMode.value,
    storage: isCreateMode.value,
    connections: false,
    ai: false,
    notifications: false,
  });
  const statusRefreshOpen = ref(false);
  const hasUnsavedChanges = ref(false);

  type ConnectionRow = 's3' | 'microreact';
  const openConnection = ref<ConnectionRow | null>(null);
  function setConnectionOpen(row: ConnectionRow, open: boolean) {
    openConnection.value = open ? row : null;
  }
  const SENT_ON_REQUEST = 'Sent from run results when someone chooses to';

  // Notifications is hidden while creating a lab, so it does not count toward "all expanded" there.
  const allSectionsExpanded = computed(
    () =>
      sectionOpen.general &&
      sectionOpen.storage &&
      sectionOpen.connections &&
      sectionOpen.ai &&
      (isCreateMode.value || sectionOpen.notifications),
  );

  function toggleAllSections() {
    const shouldExpand = !allSectionsExpanded.value;
    sectionOpen.general = shouldExpand;
    sectionOpen.storage = shouldExpand;
    sectionOpen.connections = shouldExpand;
    sectionOpen.ai = shouldExpand;
    sectionOpen.notifications = shouldExpand;
    statusRefreshOpen.value = shouldExpand;
  }

  // BYOK provider dropdown options + per-provider hints/placeholders for the
  // Model ID input. The leading option lets users reset back to "no provider".
  // Its value is '' rather than null: USelect renders a native <select>, whose
  // <option value> can only carry strings, so a null-valued option falls back
  // to the option's label text instead — which then fails the LlmProvider enum
  // on save. '' also collides with the empty-string value USelect's own
  // :placeholder prop injects, so :placeholder is skipped on the USelects below.
  const llmProviderOptions = [
    { value: '', label: 'None — disable AI analysis' },
    { value: 'bedrock', label: 'Amazon Bedrock (uses platform IAM, no key required)' },
    { value: 'openai', label: 'OpenAI' },
    { value: 'anthropic', label: 'Anthropic' },
  ];
  const networkingSelection = computed(() =>
    networkingMenuValue(state.value.AwsHealthOmicsNetworkingMode, state.value.AwsHealthOmicsVpcConfigurationName),
  );
  const networkingSelectOptions = computed(() => networkingMenuOptions(state.value.AwsHealthOmicsVpcConfigurationName));

  function setNetworkingSelection(value: unknown) {
    const next = networkingStateFromMenu(value);
    state.value.AwsHealthOmicsNetworkingMode = next.mode;
    state.value.AwsHealthOmicsVpcConfigurationName = next.name;
  }

  // Seqera is soft-deprecated: only labs that already have it enabled keep seeing the
  // integration section. Based on the server-loaded snapshot (unedited-lab-details), not the
  // live toggle state, so an admin disabling Seqera on an already-enabled lab doesn't lose the
  // section mid-edit. Create mode never loads a snapshot, so this is always false there.
  const isSeqeraAlreadyEnabled = computed(() => uneditedLabDetails.value?.NextFlowTowerEnabled === true);

  // Badge / summary state for collapsible settings cards — reflects whether the section is
  // actually in effect right now, not just whether its fields are populated.
  const storageAndRunsSummary = computed(() => {
    return state.value.S3Bucket?.trim() || 'No bucket set';
  });
  const aiFailureAnalysisBadge = computed(() => buildAiFailureAnalysisBadge(state.value));
  const showAiFailureAnalysisProviderHint = computed(() => showsAiFailureAnalysisProviderHint(state.value));
  // Notifications badge reflects the current user's personal prefs (this section is per-user).
  const runNotificationsBadge = computed(() => {
    const active = notifyOnOwnRunsEnabled.value || notifyOnLabRunsEnabled.value;
    return { label: active ? 'On' : 'Off', tone: active ? 'positive' : 'neutral' } as const;
  });

  const hasSavedGitHubAccessToken = computed(() => uneditedLabDetails.value?.HasGitHubAccessToken === true);
  const showGitHubTokenInput = computed(
    () =>
      formMode.value === LabDetailsFormModeEnum.enum.Create ||
      !hasSavedGitHubAccessToken.value ||
      isReplacingGitHubAccessToken.value,
  );
  const hasSavedNextFlowTowerAccessToken = computed(
    () => uneditedLabDetails.value?.HasNextFlowTowerAccessToken === true,
  );
  const showNextFlowTowerTokenInput = computed(
    () =>
      formMode.value === LabDetailsFormModeEnum.enum.Create ||
      !hasSavedNextFlowTowerAccessToken.value ||
      isReplacingNextFlowTowerAccessToken.value,
  );

  function startReplacingGitHubAccessToken() {
    isReplacingGitHubAccessToken.value = true;
    state.value.GitHubAccessToken = '';
  }

  function startReplacingNextFlowTowerAccessToken() {
    isReplacingNextFlowTowerAccessToken.value = true;
    state.value.NextFlowTowerAccessToken = '';
  }

  const hasSavedMicroreactAccessToken = computed(() => uneditedLabDetails.value?.HasMicroreactAccessToken === true);
  const showMicroreactTokenInput = computed(
    () =>
      formMode.value === LabDetailsFormModeEnum.enum.Create ||
      !hasSavedMicroreactAccessToken.value ||
      isReplacingMicroreactAccessToken.value,
  );

  function startReplacingMicroreactAccessToken() {
    shouldClearMicroreactAccessToken.value = false;
    isReplacingMicroreactAccessToken.value = true;
    state.value.MicroreactAccessToken = '';
  }

  function clearMicroreactAccessToken() {
    shouldClearMicroreactAccessToken.value = true;
    isReplacingMicroreactAccessToken.value = false;
    isEditingMicroreactAccessToken.value = false;
    state.value.MicroreactAccessToken = '';
    validate(state.value);
  }

  const createFooterMessage = computed<string | null>(() => {
    if (!hasTriedToCreate.value) return null;
    const hasName = !!state.value.Name?.trim();
    const hasBucket = !useUserStore().isOrgAdmin() || !!state.value.S3Bucket?.trim();
    const otherErrorCount = createValidationErrors.value.filter(
      (error) => !(error.path === 'Name' && !hasName) && !(error.path === 'S3Bucket' && !hasBucket),
    ).length;
    return createLabFooterMessage({ hasName, hasBucket, otherErrorCount });
  });

  function onFormValidationError(event: FormErrorEvent) {
    if (isCreateMode.value) {
      hasTriedToCreate.value = true;
    }
    // A collapsed section doesn't render its fields, so its errors would be invisible.
    for (const error of event.errors) {
      const section = LAB_DETAILS_FIELD_SECTIONS[error.path];
      if (section) {
        sectionOpen[section] = true;
      }
    }
  }

  /**
   * Notifications section (per-user).
   *
   * Staged locally and only persisted when Save Changes is clicked, same as every other
   * field on this form. These aren't Laboratory fields (they live on User/LaboratoryUser),
   * so they're kept in their own refs rather than `state`, but they share the same
   * dirty-check / Save / Cancel lifecycle via `uneditedNotify*` baselines below.
   *
   * UI maps onto the two boolean prefs as:
   *   - "Email me about runs" off → both prefs false
   *   - on + "Only runs I start" → own=true, lab=false
   *   - on + "Every run in this lab" → own=false, lab=true
   * The lab-wide Laboratory.NotificationsEnabled kill switch is no longer exposed; it stays
   * enabled so personal prefs can take effect.
   */
  type NotificationEventFilter = 'all_terminal' | 'failures_only' | 'successes_only';
  type NotificationWhichRuns = 'own' | 'lab';

  const isLoadingNotificationPrefs = ref(true);
  const notifyOnOwnRunsEnabled = ref(false);
  const notifyOnLabRunsEnabled = ref(false);
  const notificationEventFilter = ref<NotificationEventFilter>('all_terminal');
  // Raw comma-separated text the user is editing; parsed/validated only at Save time.
  const notifyOnLabRunsAdditionalEmailsInput = ref('');
  // Remembers the last "which runs" choice so turning "Email me about runs" back on
  // restores the previous scope instead of always defaulting to "own".
  const lastNotificationWhichRuns = ref<NotificationWhichRuns>('own');

  // Baseline snapshots for the Cancel button / dirty-check, set whenever preferences are
  // (re)loaded or successfully saved.
  const uneditedNotifyOnOwnRunsEnabled = ref(false);
  const uneditedNotifyOnLabRunsEnabled = ref(false);
  const uneditedNotificationEventFilter = ref<NotificationEventFilter>('all_terminal');
  const uneditedNotifyOnLabRunsAdditionalEmailsInput = ref('');

  const runNotificationPreferencesDisabled = computed(() => !isEditing.value || isSubmittingFormData.value);

  const emailMeAboutRunsEnabled = computed({
    get: () => notifyOnOwnRunsEnabled.value || notifyOnLabRunsEnabled.value,
    set: (enabled: boolean) => {
      if (!enabled) {
        if (notifyOnLabRunsEnabled.value) {
          lastNotificationWhichRuns.value = 'lab';
        } else if (notifyOnOwnRunsEnabled.value) {
          lastNotificationWhichRuns.value = 'own';
        }
        notifyOnOwnRunsEnabled.value = false;
        notifyOnLabRunsEnabled.value = false;
        return;
      }
      applyNotificationWhichRuns(lastNotificationWhichRuns.value);
    },
  });

  const notificationWhichRuns = computed<NotificationWhichRuns>({
    get: () => (notifyOnLabRunsEnabled.value ? 'lab' : 'own'),
    set: (value) => applyNotificationWhichRuns(value),
  });

  function applyNotificationWhichRuns(value: NotificationWhichRuns) {
    lastNotificationWhichRuns.value = value;
    if (value === 'lab') {
      notifyOnOwnRunsEnabled.value = false;
      notifyOnLabRunsEnabled.value = true;
    } else {
      notifyOnOwnRunsEnabled.value = true;
      notifyOnLabRunsEnabled.value = false;
    }
  }

  // Detail controls only apply once the user wants any emails.
  const showNotificationDetailControls = computed(() => emailMeAboutRunsEnabled.value);
  // 'all_terminal' means both checked; 'failures_only' / 'successes_only' mean only that one.
  const eventFilterSuccessChecked = computed(() => notificationEventFilter.value !== 'failures_only');
  const eventFilterFailureChecked = computed(() => notificationEventFilter.value !== 'successes_only');

  function parseAdditionalEmailsInput(raw: string): string[] {
    return splitCommaSeparatedList(raw);
  }

  function additionalEmailsEqual(a: string, b: string): boolean {
    const left = parseAdditionalEmailsInput(a);
    const right = parseAdditionalEmailsInput(b);
    return left.length === right.length && left.every((email, i) => email === right[i]);
  }

  const additionalEmailsError = computed<string | null>(() => {
    const parsed = parseAdditionalEmailsInput(notifyOnLabRunsAdditionalEmailsInput.value);
    const result =
      UpdateLaboratoryUserNotificationPreferenceSchema.shape.NotifyOnLabRunsAdditionalEmails.safeParse(parsed);
    if (result.success) return null;
    return parsed.length > 10
      ? 'You can add at most 10 additional email addresses.'
      : 'One or more email addresses are invalid.';
  });

  /**
   * Loads the current user's account-wide notification preferences and their own
   * lab-membership notification preference for this specific lab. These come from two
   * different records (User, LaboratoryUser), so they're fetched separately.
   *
   * There is no single-record "my own membership row in lab X" endpoint today, so this
   * reuses the existing list-laboratory-users-by-lab call (already used by EGLabView.vue)
   * and finds the caller's own row client-side. The endpoint's laboratoryId/userId query
   * parameters are mutually exclusive server-side (see list-laboratory-users.lambda.ts),
   * so they cannot be combined to fetch a single row directly.
   */
  async function loadNotificationPreferences() {
    isLoadingNotificationPrefs.value = true;
    try {
      const [currentUser, labUsers] = await Promise.all([$api.users.getUser(), $api.labs.listLabUsersByLabId(labId)]);
      notifyOnOwnRunsEnabled.value = currentUser.NotifyOnOwnRuns === true;
      notificationEventFilter.value = currentUser.NotificationEventFilter ?? 'all_terminal';

      const myLabUser = labUsers.find((labUser) => labUser.UserId === userStore.currentUserDetails.internalId);
      notifyOnLabRunsEnabled.value = myLabUser?.NotifyOnLabRuns === true;
      notifyOnLabRunsAdditionalEmailsInput.value = (myLabUser?.NotifyOnLabRunsAdditionalEmails ?? []).join(', ');

      // Prefer "every run" when both prefs were previously on; the new UI is mutually exclusive.
      if (notifyOnLabRunsEnabled.value && notifyOnOwnRunsEnabled.value) {
        notifyOnOwnRunsEnabled.value = false;
      }
      lastNotificationWhichRuns.value = notifyOnLabRunsEnabled.value ? 'lab' : 'own';

      uneditedNotifyOnOwnRunsEnabled.value = notifyOnOwnRunsEnabled.value;
      uneditedNotifyOnLabRunsEnabled.value = notifyOnLabRunsEnabled.value;
      uneditedNotificationEventFilter.value = notificationEventFilter.value;
      uneditedNotifyOnLabRunsAdditionalEmailsInput.value = notifyOnLabRunsAdditionalEmailsInput.value;
    } catch (error) {
      console.error('Error loading run notification preferences:', error);
      useToastStore().error('Failed to load run notification preferences');
    } finally {
      isLoadingNotificationPrefs.value = false;
    }
  }

  function notificationPrefsChanged(): boolean {
    if (isLoadingNotificationPrefs.value) return false;
    return (
      notifyOnOwnRunsEnabled.value !== uneditedNotifyOnOwnRunsEnabled.value ||
      notifyOnLabRunsEnabled.value !== uneditedNotifyOnLabRunsEnabled.value ||
      notificationEventFilter.value !== uneditedNotificationEventFilter.value ||
      !additionalEmailsEqual(
        notifyOnLabRunsAdditionalEmailsInput.value,
        uneditedNotifyOnLabRunsAdditionalEmailsInput.value,
      )
    );
  }

  /** Persists whichever of the two notification-preference records actually changed. */
  async function saveNotificationPreferencesIfChanged() {
    const userPrefsChanged =
      notifyOnOwnRunsEnabled.value !== uneditedNotifyOnOwnRunsEnabled.value ||
      notificationEventFilter.value !== uneditedNotificationEventFilter.value;
    if (userPrefsChanged) {
      try {
        await $api.users.updateUser(userStore.currentUserDetails.id!, {
          NotifyOnOwnRuns: notifyOnOwnRunsEnabled.value,
          NotificationEventFilter: notificationEventFilter.value,
        });
        uneditedNotifyOnOwnRunsEnabled.value = notifyOnOwnRunsEnabled.value;
        uneditedNotificationEventFilter.value = notificationEventFilter.value;
      } catch (error) {
        console.error('Error updating run notification preference:', error);
        useToastStore().error('Failed to update your run notification preference');
      }
    }

    const labPrefsChanged =
      notifyOnLabRunsEnabled.value !== uneditedNotifyOnLabRunsEnabled.value ||
      !additionalEmailsEqual(
        notifyOnLabRunsAdditionalEmailsInput.value,
        uneditedNotifyOnLabRunsAdditionalEmailsInput.value,
      );
    if (labPrefsChanged) {
      try {
        const emails = parseAdditionalEmailsInput(notifyOnLabRunsAdditionalEmailsInput.value);
        await $api.labs.updateMyLabNotificationPreference(labId, notifyOnLabRunsEnabled.value, emails);
        notifyOnLabRunsAdditionalEmailsInput.value = emails.join(', ');
        uneditedNotifyOnLabRunsEnabled.value = notifyOnLabRunsEnabled.value;
        uneditedNotifyOnLabRunsAdditionalEmailsInput.value = notifyOnLabRunsAdditionalEmailsInput.value;
      } catch (error) {
        console.error('Error updating lab run notification recipients:', error);
        useToastStore().error('Failed to update lab run notification recipients');
      }
    }
  }

  // The two checkboxes represent three real states (all_terminal / failures_only / successes_only).
  // Unchecking the last remaining checked box is a no-op rather than clamping back to
  // 'all_terminal' or leaving both unchecked — an event filter with nothing selected would
  // silently mean "never notify", which isn't a state either of these toggles should reach.
  function onToggleNotifySuccesses(checked: boolean) {
    const failureChecked = eventFilterFailureChecked.value;
    if (!checked && !failureChecked) return;
    notificationEventFilter.value = checked ? (failureChecked ? 'all_terminal' : 'successes_only') : 'failures_only';
  }

  function onToggleNotifyFailures(checked: boolean) {
    const successChecked = eventFilterSuccessChecked.value;
    if (!checked && !successChecked) return;
    notificationEventFilter.value = checked ? (successChecked ? 'all_terminal' : 'failures_only') : 'successes_only';
  }
  function modelIdPlaceholderFor(provider: string | undefined): string {
    switch (provider) {
      case 'bedrock':
        return `e.g. ${DEFAULT_BEDROCK_MODEL_ID}`;
      case 'openai':
        return 'e.g. gpt-4o-mini';
      case 'anthropic':
        return 'e.g. claude-haiku-4-5-20251001';
      default:
        return '';
    }
  }
  // Maps CreateLaboratorySchema/UpdateLaboratorySchema field names to the section and label
  // shown for them in this form, so a safeParse failure can name which section to fix.
  const LAB_DETAILS_FIELD_LABELS: Record<string, string> = {
    Name: 'General – Lab name',
    Description: 'General – Description',
    S3Bucket: 'Storage and runs – Default S3 bucket',
    Status: 'General – Status',
    RunRetentionMonths: 'Storage and runs – Keep run records for',
    RunListStatusPollIntervalSeconds: 'Storage and runs – Runs list',
    RunDetailProgressPollIntervalSeconds: 'Storage and runs – Run progress',
    NextFlowTowerEnabled: 'Connections – Seqera enabled',
    NextFlowTowerApiBaseUrl: 'Connections – Seqera API base URL',
    NextFlowTowerWorkspaceId: 'Connections – Seqera workspace ID',
    NextFlowTowerAccessToken: 'Connections – Seqera access token',
    GitHubAccessToken: 'Connections – GitHub access token',
    AwsHealthOmicsEnabled: 'Connections – HealthOmics enabled',
    AwsHealthOmicsNetworkingMode: 'Connections – HealthOmics networking mode',
    AwsHealthOmicsVpcConfigurationName: 'Connections – HealthOmics VPC configuration name',
    FailureAnalysisEnabled: 'AI failure analysis – Analyse failed runs with AI',
    HealthOmicsLogEnrichmentEnabled: 'AI failure analysis (HealthOmics) – Include run logs in AI analysis',
    HealthOmicsLlmProvider: 'AI failure analysis (HealthOmics) – LLM provider',
    HealthOmicsLlmModelId: 'AI failure analysis (HealthOmics) – Model ID',
    HealthOmicsLlmApiKey: 'AI failure analysis (HealthOmics) – API key',
    SeqeraLlmProvider: 'AI failure analysis (Seqera) – LLM provider',
    SeqeraLlmModelId: 'AI failure analysis (Seqera) – Model ID',
    SeqeraLlmApiKey: 'AI failure analysis (Seqera) – API key',
    NotificationsEnabled: 'Notifications – Enabled',
    MicroreactAccessToken: 'Connections – Microreact access token',
    MicroreactEnabled: 'Connections – Microreact',
    S3DeliveryEnabled: 'Connections – Copy to S3',
    ResultsBucketUri: 'Connections – Lab results bucket',
    ResultsDestinations: 'Connections – Other destinations',
  };
  // Maps each field `validate` can report to the collapsible section that renders it.
  const LAB_DETAILS_FIELD_SECTIONS: Record<string, keyof typeof sectionOpen> = {
    Name: 'general',
    Description: 'general',
    S3Bucket: 'storage',
    RunRetentionMonths: 'storage',
    RunListStatusPollIntervalSeconds: 'storage',
    RunDetailProgressPollIntervalSeconds: 'storage',
    NextFlowTowerApiBaseUrl: 'connections',
    NextFlowTowerWorkspaceId: 'connections',
    NextFlowTowerAccessToken: 'connections',
    GitHubAccessToken: 'connections',
    AwsHealthOmicsVpcConfigurationName: 'connections',
    ResultsBucketUri: 'connections',
    HealthOmicsLlmModelId: 'ai',
    HealthOmicsLlmApiKey: 'ai',
    SeqeraLlmModelId: 'ai',
    NotifyOnLabRunsAdditionalEmailsInput: 'notifications',
  };

  /**
   * USelect's "reset to none" option uses `null` as the value, but the backend
   * Zod schemas only accept `string | undefined`. Normalize before submitting
   * so the safeParse doesn't reject `LlmProvider: null`. Same applies to model
   * id / api key empties when a provider was unset.
   */
  function withNormalizedLlmFields<T extends Record<string, unknown>>(input: T): T {
    const fields = [
      'HealthOmicsLlmProvider',
      'HealthOmicsLlmModelId',
      'HealthOmicsLlmApiKey',
      'SeqeraLlmProvider',
      'SeqeraLlmModelId',
      'SeqeraLlmApiKey',
      // Empty string must not be sent unless clearing: an older back-end rejects the unknown field.
      'MicroreactAccessToken',
    ] as const;
    const next = { ...input } as Record<string, unknown>;
    for (const key of fields) {
      if (key === 'MicroreactAccessToken' && shouldClearMicroreactAccessToken.value) {
        next[key] = '';
        continue;
      }
      if (next[key] === null || next[key] === '') next[key] = undefined;
    }
    return next as T;
  }

  function modelIdHintFor(provider: string | undefined): string {
    switch (provider) {
      case 'bedrock':
        return 'Bedrock model or inference profile ID. Newer models are only served via a profile (us.* prefix).';
      case 'openai':
        return 'Model name as it appears in the OpenAI dashboard.';
      case 'anthropic':
        return 'Model name from the Anthropic API documentation.';
      default:
        return '';
    }
  }

  /**
   * A saved API key is scoped to whichever provider it was entered for, so it can't cover a
   * provider the admin has since switched to — a fresh key is required in that case even
   * though `hasSavedApiKey` is still true for the (now-stale) key from the original provider.
   */
  function isLlmApiKeyRequired(
    currentProvider: string | undefined,
    originalProvider: string | undefined,
    hasSavedApiKey: boolean | undefined,
  ): boolean {
    if (formMode.value === LabDetailsFormModeEnum.enum.Create) {
      return true;
    }
    if (currentProvider !== originalProvider) {
      return true;
    }
    return !hasSavedApiKey;
  }

  /**
   * Switches the form input fields disabled/hidden states based on the form mode.
   */
  function switchToFormMode(newFormMode: LabDetailsFormMode) {
    formMode.value = newFormMode;
  }

  onMounted(async () => {
    if (formMode.value !== LabDetailsFormModeEnum.enum.Create) {
      await Promise.all([getS3Buckets(), getLabDetails(), loadNotificationPreferences()]);
    } else {
      await getS3Buckets();
      isLoadingNotificationPrefs.value = false;
    }
    switchToFormMode(formMode.value);
  });

  /**
   * Stores the currently selected S3 bucket.
   *
   * - The getter checks if there are any S3 directories available.
   *   - If no directories are available, it returns 'No S3 Buckets found'.
   *   - Otherwise, it returns a matched bucket; if none found, a call to action
   *     is displayed.
   *
   * - The setter updates the application's state with the new S3 bucket value.
   */
  const selectedS3Bucket = computed({
    get() {
      if (isLoadingBuckets.value) {
        return 'Retrieving S3 Buckets...';
      } else if (!s3Directories.value.length && !isLoadingBuckets.value) {
        return 'No S3 Buckets found';
      }
      const matchedBucket = s3Directories.value.find((dir) => dir === state.value.S3Bucket);
      return matchedBucket || undefined;
    },
    set(newValue) {
      state.value.S3Bucket = newValue;
    },
  });

  const bucketSaveState = computed(() =>
    labSettingsBucketSaveState({
      isOrgAdmin: useUserStore().isOrgAdmin(),
      isLoadingBuckets: isLoadingBuckets.value,
      selectedBucket: state.value.S3Bucket,
      grantedBuckets: s3Directories.value,
    }),
  );
  const isS3BucketValidForSubmit = computed(() => bucketSaveState.value === 'ready');

  async function revealDefaultBucketField(): Promise<void> {
    sectionOpen.storage = true;
    await nextTick();
    document.getElementById('lab-settings-default-s3-bucket')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /**
   * True when the lab has a persisted default bucket that is no longer in the granted list
   * (e.g. an admin revoked access). Used to explain why the select is empty and submit is blocked.
   */
  const persistedBucketNoLongerGranted = computed(() => {
    if (isLoadingBuckets.value || !useUserStore().isOrgAdmin()) {
      return false;
    }
    const bucket = uneditedLabDetails.value?.S3Bucket;
    if (!bucket) {
      return false;
    }
    return !s3Directories.value.some((dir) => dir === bucket);
  });

  async function getS3Buckets() {
    try {
      isLoadingBuckets.value = true;
      s3Directories.value = await fetchLabS3BucketOptions({
        isCreateMode: formMode.value === LabDetailsFormModeEnum.enum.Create,
        labId,
        orgId: useUserStore().currentOrgId,
        api: $api.s3Access,
      });
    } catch (error) {
      useToastStore().error('Failed to retrieve S3 buckets');
    } finally {
      isLoadingBuckets.value = false;
    }
  }

  /**
   * Retrieves the lab details from the server and sets the form state.
   */
  async function getLabDetails(options?: { showLoader?: boolean }) {
    const showLoader = options?.showLoader !== false;
    try {
      if (showLoader) {
        isLoadingFormData.value = true;
      }
      const res = await $api.labs.labDetails(labId);
      const parseResult = ReadLaboratorySchema.safeParse(res);

      if (parseResult.success) {
        const labDetails = parseResult.data as Laboratory;
        const loaded = labSettingsFormValues(state.value, labDetails);
        state.value = { ...loaded };
        // Store the unedited lab details to support the cancel button in Edit mode
        uneditedLabDetails.value = { ...loaded };
        // This form keeps its own local copy of the lab rather than reading through
        // the shared store, so a save here would otherwise leave labsStore.labs[labId]
        // holding a stale pre-save record forever — anything elsewhere in the app that
        // reads the lab from the store (e.g. the run detail page's AI-analysis button
        // gating) would never see the update without a full page reload.
        useLabsStore().labs[labDetails.LaboratoryId] = labDetails;
      } else {
        throw new Error('Failed to parse lab details');
      }
    } catch (error) {
      useToastStore().error(`Failed to retrieve lab details for lab: ${state.value.Name}`);
    } finally {
      if (showLoader) {
        isLoadingFormData.value = false;
      }
    }
  }

  /**
   * Cancel current edit operation.
   *
   * It resets the state value to the original unedited lab details, turns off the editing mode for the Nextflow Tower
   * access token, and disables the submit button. Fields remain editable — there is no read-only mode to revert to.
   *
   * @return {void}
   */
  function handleCancelEdit() {
    state.value = { ...uneditedLabDetails.value! };
    notifyOnOwnRunsEnabled.value = uneditedNotifyOnOwnRunsEnabled.value;
    notifyOnLabRunsEnabled.value = uneditedNotifyOnLabRunsEnabled.value;
    notificationEventFilter.value = uneditedNotificationEventFilter.value;
    notifyOnLabRunsAdditionalEmailsInput.value = uneditedNotifyOnLabRunsAdditionalEmailsInput.value;
    lastNotificationWhichRuns.value = notifyOnLabRunsEnabled.value ? 'lab' : 'own';
    isEditingNextFlowTowerAccessToken.value = false;
    isEditingGitHubAccessToken.value = false;
    isEditingMicroreactAccessToken.value = false;
    isReplacingGitHubAccessToken.value = false;
    isReplacingNextFlowTowerAccessToken.value = false;
    isReplacingMicroreactAccessToken.value = false;
    shouldClearMicroreactAccessToken.value = false;
    canSubmit.value = false;
    hasUnsavedChanges.value = false;
    retentionPreviewCacheMonths.value = null;
    retentionPreviewCounts.value = null;
    isSaveRetentionChangeDialogOpen.value = false;
    isRetentionDeleteConfirmDialogOpen.value = false;
  }

  const isSubmittingFormData = computed(
    () => useUiStore().isRequestPending('createLab') || useUiStore().isRequestPending('updateLab'),
  );
  const isLoadingRetentionPreview = ref(false);
  // Save token submits the form too, so it shares the gates on the Save changes button.
  const tokenSaveBlocked = computed(
    () => isSubmittingFormData.value || !isS3BucketValidForSubmit.value || isLoadingRetentionPreview.value,
  );
  const isSaveRetentionChangeDialogOpen = ref(false);
  const isRetentionDeleteConfirmDialogOpen = ref(false);
  const retentionPreviewCacheMonths = ref<number | null>(null);
  const retentionPreviewCounts = ref<{ immediate: number; updated: number } | null>(null);
  const retentionMonthsForDialog = computed<number>(
    () =>
      // ?? only so 0 stays “never delete” for the confirmation modal.
      state.value.RunRetentionMonths ?? 6,
  );
  const retentionPolicyDescription = computed<string>(() =>
    retentionMonthsForDialog.value === 0
      ? 'never delete run records'
      : `${retentionMonthsForDialog.value} month${Number(retentionMonthsForDialog.value) === 1 ? '' : 's'}`,
  );

  const retentionSaveDialogSecondaryMessage = computed(() => {
    const counts = retentionPreviewCounts.value;
    const policyLine = `New run retention policy after save: ${retentionPolicyDescription.value}.`;
    if (!counts) return policyLine;
    return `${policyLine}\n\n${counts.immediate} run${counts.immediate === 1 ? '' : 's'} will be deleted immediately (new expiry is in the past).\n${counts.updated} run${counts.updated === 1 ? '' : 's'} will have their expiration date updated.`;
  });

  // Second-step confirmation agreed with product/design: irreversible deletion + up-to-48h delay.
  const retentionDeleteConfirmSecondaryMessage =
    'This cannot be undone. Data scheduled for deletion under the new retention policy can take up to 48 hours to be permanently removed from the system.';

  function retentionMonthsKey(): number {
    return state.value.RunRetentionMonths ?? 6;
  }

  async function ensureRetentionChangePreviewLoaded(): Promise<boolean> {
    const months = retentionMonthsKey();
    if (retentionPreviewCacheMonths.value === months && retentionPreviewCounts.value != null) {
      return true;
    }
    try {
      isLoadingRetentionPreview.value = true;
      const result = await $api.labs.applyRunRetentionPolicy(labId, months, { dryRun: true });
      retentionPreviewCacheMonths.value = months;
      retentionPreviewCounts.value = {
        immediate: result.RunsExpireImmediately ?? 0,
        updated: result.RunsExpirationDateUpdated ?? 0,
      };
      return true;
    } catch {
      useToastStore().error('Failed to load retention change preview');
      return false;
    } finally {
      isLoadingRetentionPreview.value = false;
    }
  }

  function runRetentionMonthsChanged(): boolean {
    if (formMode.value !== LabDetailsFormModeEnum.enum.Edit || uneditedLabDetails.value == null) {
      return false;
    }
    const prev = uneditedLabDetails.value.RunRetentionMonths;
    const next = state.value.RunRetentionMonths;
    const key = (v: number | undefined) => (v === undefined ? '_unset_' : String(Math.floor(Number(v))));
    return key(prev) !== key(next);
  }

  async function runSubmitAfterValidation() {
    try {
      if (formMode.value === LabDetailsFormModeEnum.enum.Create) {
        await handleCreateLab();
      } else if (formMode.value === LabDetailsFormModeEnum.enum.Edit) {
        await handleUpdateLabDetails();
      }
    } catch (error: any) {
      if (error.message === `Request error: ${ERROR_CODES['EG-304']}`) {
        useToastStore().error('Laboratory name already taken. Please try again.');
      } else if (error.message === `Request error: ${ERROR_CODES['EG-308']}`) {
        useToastStore().error('Invalid Workspace ID or Personal Access Token. Please try again.');
      } else {
        useToastStore().error(
          extractApiErrorMessage(error) ?? 'An unknown error occurred. Please refresh the page and try again.',
        );
      }
    } finally {
      useUiStore().setRequestComplete('createLab');
      useUiStore().setRequestComplete('updateLab');
    }
  }

  /**
   * Handles form submission for various lab detail modes such as Create and Edit.
   *
   * This method will not perform any actions if the form mode is set to ReadOnly.
   * It manages the process state and triggers appropriate form handlers based on the current form mode.
   *
   * @return {Promise<void>} A promise that resolves when the form submission process is complete.
   */
  async function onSubmit() {
    if (formMode.value === LabDetailsFormModeEnum.enum.ReadOnly) return;
    // Enter activates the first submit button. Save token is one, and it sits above Save changes.
    if (!isS3BucketValidForSubmit.value || isLoadingRetentionPreview.value) return;

    await runSubmitAfterValidation();
  }

  async function handleCreateLab() {
    useUiStore().setRequestPending('createLab');

    const lab: CreateLaboratory = withNormalizedLlmFields({
      ...state.value,
      OrganizationId: useUserStore().currentOrgId,
      Status: 'Active',
      // Create has nothing to clear, so an empty field is omitted rather than sent as ''.
      ResultsBucketUri: state.value.ResultsBucketUri?.trim() || undefined,
    });

    const parseResult = CreateLaboratorySchema.safeParse(lab);
    if (!parseResult.success) {
      console.error('Create lab failed to parse lab details; parseResult: ', parseResult);
      throw new Error(
        `Couldn't save — check: ${formatValidationIssues(parseResult.error.issues, LAB_DETAILS_FIELD_LABELS)}`,
      );
    }

    const newLab = parseResult.data as CreateLaboratory;

    const res = await $api.labs.create(newLab);
    if (!res) {
      useToastStore().error(`Failed to verify details for ${state.value.Name}`);
    }

    useToastStore().success(`Successfully created lab: ${newLab.Name}`);
    router.push({ path: '/labs' });
  }

  // Submits the values from state instead of the form event values to align create
  // and edit data types with those expected by and validated in the backend. The
  // types can have more properties than the form fields.
  // e.g, LaboratoryId or CreatedAt
  async function handleUpdateLabDetails() {
    useUiStore().setRequestPending('updateLab');
    const parseResult = UpdateLaboratorySchema.safeParse(withNormalizedLlmFields(state.value));

    if (!parseResult.success) {
      console.error('Update lab failed to parse lab details; parseResult: ', parseResult);
      throw new Error(
        `Couldn't save — check: ${formatValidationIssues(parseResult.error.issues, LAB_DETAILS_FIELD_LABELS)}`,
      );
    }

    const lab: UpdateLaboratory = parseResult.data;
    const res = await $api.labs.update(labId, lab);

    if (!res) {
      useToastStore().error(`Failed to verify details for ${state.value.Name}`);
    }

    await saveNotificationPreferencesIfChanged();

    emit('updated');

    isEditingNextFlowTowerAccessToken.value = false;
    isEditingGitHubAccessToken.value = false;
    isEditingMicroreactAccessToken.value = false;
    isReplacingGitHubAccessToken.value = false;
    isReplacingNextFlowTowerAccessToken.value = false;
    isReplacingMicroreactAccessToken.value = false;
    shouldClearMicroreactAccessToken.value = false;
    await getLabDetails({ showLoader: false });

    useToastStore().success(`${lab.Name} successfully updated`);
  }

  // Turning log enrichment ON widens what leaves the platform — from an AWS error
  // code to (redacted) log text — so it is confirmed explicitly. Turning it off
  // narrows egress and needs no confirmation.
  const isLogEnrichmentDialogOpen = ref(false);

  /** Where a log excerpt would be sent, phrased for the lab admin. */
  const logEnrichmentDestination = computed<string>(() => {
    switch (state.value.HealthOmicsLlmProvider) {
      case 'openai':
        return 'OpenAI';
      case 'anthropic':
        return 'Anthropic';
      default:
        return 'Amazon Bedrock';
    }
  });

  /** Bedrock calls run under the platform's AWS account, so nothing leaves AWS. */
  const logEnrichmentLeavesAws = computed<boolean>(
    () => state.value.HealthOmicsLlmProvider === 'openai' || state.value.HealthOmicsLlmProvider === 'anthropic',
  );

  const logEnrichmentWarning = computed<string>(() =>
    logEnrichmentLeavesAws.value
      ? `A redacted excerpt of the failed run's CloudWatch logs is sent to ${logEnrichmentDestination.value}, outside AWS. Identifiers, paths and secrets are stripped first, but redaction is best-effort.`
      : `A redacted excerpt of the failed run's CloudWatch logs is sent to ${logEnrichmentDestination.value} under the platform's AWS account. It does not leave AWS, but it is not isolated to your own AWS account.`,
  );

  function onLogEnrichmentToggle(enabled: boolean): void {
    if (!enabled) {
      state.value.HealthOmicsLogEnrichmentEnabled = false;
      return;
    }
    // Hold the toggle off until the admin confirms in the dialog.
    isLogEnrichmentDialogOpen.value = true;
  }

  function confirmLogEnrichment(): void {
    state.value.HealthOmicsLogEnrichmentEnabled = true;
    isLogEnrichmentDialogOpen.value = false;
  }

  const validate = (state: LabDetails): FormError[] => {
    const errors: FormError[] = [];

    maybeAddFieldValidationErrors(errors, LabNameSchema, 'Name', state.Name);
    maybeAddFieldValidationErrors(errors, LabDescriptionSchema, 'Description', state.Description);
    maybeAddFieldValidationErrors(errors, RunRetentionMonthsSchema, 'RunRetentionMonths', state.RunRetentionMonths);
    maybeAddFieldValidationErrors(
      errors,
      RunListStatusPollIntervalSecondsSchema,
      'RunListStatusPollIntervalSeconds',
      state.RunListStatusPollIntervalSeconds,
    );
    maybeAddFieldValidationErrors(
      errors,
      RunDetailProgressPollIntervalSecondsSchema,
      'RunDetailProgressPollIntervalSeconds',
      state.RunDetailProgressPollIntervalSeconds,
    );

    // Next Flow fields only required if Next Flow enabled
    if (state.NextFlowTowerEnabled) {
      maybeAddFieldValidationErrors(
        errors,
        NextFlowTowerApiBaseUrlSchema,
        'NextFlowTowerApiBaseUrl',
        state.NextFlowTowerApiBaseUrl,
      );

      maybeAddFieldValidationErrors(
        errors,
        NextFlowTowerWorkspaceIdSchema,
        'NextFlowTowerWorkspaceId',
        state.NextFlowTowerWorkspaceId,
      );

      // Access Token only required if creating lab
      if (formMode.value === LabDetailsFormModeEnum.enum.Create) {
        maybeAddFieldValidationErrors(
          errors,
          NextFlowTowerAccessTokenSchema,
          'NextFlowTowerAccessToken',
          state.NextFlowTowerAccessToken,
        );
      }
    }

    if (state.AwsHealthOmicsEnabled && formMode.value === LabDetailsFormModeEnum.enum.Create) {
      maybeAddFieldValidationErrors(errors, GitHubAccessTokenSchema, 'GitHubAccessToken', state.GitHubAccessToken);
    }

    if (state.AwsHealthOmicsEnabled && state.AwsHealthOmicsNetworkingMode === 'VPC') {
      maybeAddFieldValidationErrors(
        errors,
        VpcConfigurationNameSchema,
        'AwsHealthOmicsVpcConfigurationName',
        state.AwsHealthOmicsVpcConfigurationName,
      );
    }

    // Model ID is only meaningful once a provider is picked for that integration,
    // and only while analysis is switched on — a lab turning the feature off must
    // be able to save without first completing a config it no longer uses.
    if (state.FailureAnalysisEnabled && state.HealthOmicsLlmProvider) {
      maybeAddFieldValidationErrors(errors, LlmModelIdSchema, 'HealthOmicsLlmModelId', state.HealthOmicsLlmModelId);
    }
    if (state.FailureAnalysisEnabled && state.SeqeraLlmProvider) {
      maybeAddFieldValidationErrors(errors, LlmModelIdSchema, 'SeqeraLlmModelId', state.SeqeraLlmModelId);
    }

    // openai/anthropic are BYOK: an API key is required unless one is already saved
    // for the currently-selected provider specifically (see isLlmApiKeyRequired).
    if (
      state.FailureAnalysisEnabled &&
      (state.HealthOmicsLlmProvider === 'openai' || state.HealthOmicsLlmProvider === 'anthropic')
    ) {
      if (
        isLlmApiKeyRequired(
          state.HealthOmicsLlmProvider,
          uneditedLabDetails.value?.HealthOmicsLlmProvider,
          uneditedLabDetails.value?.HasHealthOmicsLlmApiKey,
        )
      ) {
        maybeAddFieldValidationErrors(errors, LlmApiKeySchema, 'HealthOmicsLlmApiKey', state.HealthOmicsLlmApiKey);
      }
    }

    if (state.ResultsBucketUri?.trim()) {
      maybeAddFieldValidationErrors(errors, LaboratoryResultsS3UriSchema, 'ResultsBucketUri', state.ResultsBucketUri);
    }

    if (notifyOnLabRunsEnabled.value && additionalEmailsError.value) {
      errors.push({ path: 'NotifyOnLabRunsAdditionalEmailsInput', message: additionalEmailsError.value });
    }

    // Create lab is always clickable, so a missing bucket has to be a field error for UForm to mark it.
    if (isCreateMode.value && useUserStore().isOrgAdmin() && !state.S3Bucket?.trim()) {
      errors.push({ path: 'S3Bucket', message: 'Choose a bucket.' });
    }
    if (isCreateMode.value) {
      createValidationErrors.value = errors;
    }

    checkCanSubmitFormData(errors.length);

    return errors;
  };

  /**
   * Checks if the form can be submitted based on the number of validation errors.
   * @param validationErrorCount
   */
  function checkCanSubmitFormData(validationErrorCount: number = 0) {
    const noValidationErrors = validationErrorCount === 0;
    if (formMode.value === LabDetailsFormModeEnum.enum.Create) {
      // In Create mode, the form can be submitted if there are no validation errors
      hasUnsavedChanges.value = false;
      canSubmit.value = noValidationErrors;
    } else if (formMode.value === LabDetailsFormModeEnum.enum.Edit) {
      // In Edit mode, the form can be submitted if there are no validation errors and either the
      // lab details or the notification preferences have changed
      const dataChanged = formDataChanged() || notificationPrefsChanged();
      hasUnsavedChanges.value = dataChanged;
      canSubmit.value = noValidationErrors && dataChanged;
    }
  }

  /** Fields users can change on this form; avoids comparing full Laboratory/server-only keys and fixes retention coercion issues. */
  const LAB_DETAILS_EDIT_COMPARE_KEYS = [
    'Name',
    'Description',
    'RunListStatusPollIntervalSeconds',
    'RunDetailProgressPollIntervalSeconds',
    'S3Bucket',
    'AwsHealthOmicsEnabled',
    'NextFlowTowerEnabled',
    'NextFlowTowerApiBaseUrl',
    'NextFlowTowerWorkspaceId',
    'NextFlowTowerAccessToken',
    'GitHubAccessToken',
    'MicroreactAccessToken',
    'HealthOmicsLlmProvider',
    'HealthOmicsLlmModelId',
    'HealthOmicsLlmApiKey',
    'SeqeraLlmProvider',
    'SeqeraLlmModelId',
    'SeqeraLlmApiKey',
    'HealthOmicsLogEnrichmentEnabled',
    'FailureAnalysisEnabled',
    'AwsHealthOmicsNetworkingMode',
    'AwsHealthOmicsVpcConfigurationName',
    'NotificationsEnabled',
    'MicroreactEnabled',
    'S3DeliveryEnabled',
    'ResultsBucketUri',
    'ResultsDestinations',
  ] as const;

  type LabEditCompareKey = (typeof LAB_DETAILS_EDIT_COMPARE_KEYS)[number];

  function valuesDifferForLabEdit(key: LabEditCompareKey, a: unknown, b: unknown): boolean {
    if (key === 'RunListStatusPollIntervalSeconds' || key === 'RunDetailProgressPollIntervalSeconds') {
      const norm = (v: unknown) => {
        if (v === undefined || v === null || v === '') return '_unset_';
        const n = Number(v);
        return Number.isFinite(n) ? String(Math.floor(n)) : '_invalid_';
      };
      return norm(a) !== norm(b);
    }
    if (
      key === 'NextFlowTowerAccessToken' ||
      key === 'GitHubAccessToken' ||
      key === 'MicroreactAccessToken' ||
      key === 'Description' ||
      key === 'HealthOmicsLlmApiKey' ||
      key === 'SeqeraLlmApiKey' ||
      key === 'HealthOmicsLlmModelId' ||
      key === 'SeqeraLlmModelId' ||
      key === 'AwsHealthOmicsVpcConfigurationName' ||
      key === 'ResultsBucketUri'
    ) {
      const norm = (v: unknown) => (v === undefined || v === null || v === '' ? '' : v);
      return norm(a) !== norm(b);
    }
    if (key === 'HealthOmicsLlmProvider' || key === 'SeqeraLlmProvider') {
      // Empty / undefined means "no provider selected"; treat them equivalently.
      const norm = (v: unknown) => (v === undefined || v === null || v === '' ? '_unset_' : v);
      return norm(a) !== norm(b);
    }
    if (key === 'AwsHealthOmicsNetworkingMode') {
      // A server response omitting the field means RESTRICTED (today's default);
      // treat that the same as an explicit 'RESTRICTED' so loading an unconfigured
      // lab into Edit mode doesn't show a false dirty state.
      const norm = (v: unknown) => (v === undefined || v === null || v === '' ? 'RESTRICTED' : v);
      return norm(a) !== norm(b);
    }
    if (key === 'MicroreactEnabled' || key === 'S3DeliveryEnabled') {
      return Boolean(a) !== Boolean(b);
    }
    if (key === 'ResultsDestinations') {
      return JSON.stringify(a ?? []) !== JSON.stringify(b ?? []);
    }
    return a !== b;
  }

  /**
   * Determines if the form data has changed from the original lab details.
   * @returns {boolean} True if the form data has changed, otherwise false.
   */
  function formDataChanged(): boolean {
    if (formMode.value !== LabDetailsFormModeEnum.enum.Edit || uneditedLabDetails.value == null) {
      return false;
    }
    if (shouldClearMicroreactAccessToken.value) return true;
    const baseline = uneditedLabDetails.value as unknown as Record<string, unknown>;
    const current = state.value as unknown as Record<string, unknown>;
    for (const key of LAB_DETAILS_EDIT_COMPARE_KEYS) {
      if (valuesDifferForLabEdit(key, current[key], baseline[key])) {
        if (key === 'NextFlowTowerAccessToken') {
          isEditingNextFlowTowerAccessToken.value = true;
        }
        if (key === 'GitHubAccessToken') {
          isEditingGitHubAccessToken.value = true;
        }
        if (key === 'MicroreactAccessToken') {
          isEditingMicroreactAccessToken.value = true;
        }
        return true;
      }
    }
    return false;
  }

  watch(
    state,
    (newState) => {
      validate(newState);
    },
    { deep: true },
  );

  // Model ID and API Key are provider-specific and must not silently carry over when the
  // admin switches HealthOmics LLM provider. Skipped when the new value matches the
  // originally-saved provider — e.g. the initial load, or Cancel resetting the form —
  // since state.HealthOmicsLlmModelId/ApiKey were just (re)set to the correct saved values.
  watch(
    () => state.value.HealthOmicsLlmProvider,
    (newProvider) => {
      if (newProvider === uneditedLabDetails.value?.HealthOmicsLlmProvider) {
        return;
      }
      state.value.HealthOmicsLlmModelId = newProvider === 'bedrock' ? DEFAULT_BEDROCK_MODEL_ID : '';
      state.value.HealthOmicsLlmApiKey = '';
    },
  );

  // Create mode hides the HealthOmics AI fields while HealthOmics is off, so a provider picked earlier would
  // keep requiring a model and key nobody can see. Reset them to the untouched defaults instead.
  watch(
    () => state.value.AwsHealthOmicsEnabled,
    (enabled) => {
      if (!isCreateMode.value || enabled) {
        return;
      }
      state.value.HealthOmicsLlmProvider = undefined;
      state.value.HealthOmicsLlmModelId = '';
      state.value.HealthOmicsLlmApiKey = '';
      state.value.HealthOmicsLogEnrichmentEnabled = false;
    },
  );

  // The four per-user notification controls aren't part of `state`, so they need their own
  // trigger to re-run validation/dirty-checking when they change.
  watch(
    [notifyOnOwnRunsEnabled, notifyOnLabRunsEnabled, notificationEventFilter, notifyOnLabRunsAdditionalEmailsInput],
    () => validate(state.value),
  );
</script>

<template>
  <p v-if="isLoadingFormData" id="lab-settings-loading-status" class="sr-only" role="status" aria-live="polite">
    Loading lab settings…
  </p>
  <UForm
    :validate="validate"
    :state="state"
    :aria-labelledby="formMode !== LabDetailsFormModeEnum.enum.Create ? settingsHeadingId : undefined"
    :aria-busy="isSubmittingFormData || isLoadingFormData"
    :aria-describedby="isLoadingFormData ? 'lab-settings-loading-status' : undefined"
    @submit="onSubmit"
    @error="onFormValidationError"
  >
    <EGText v-if="formMode !== LabDetailsFormModeEnum.enum.Create" :id="settingsHeadingId" tag="h2" class="sr-only">
      Lab settings
    </EGText>

    <div class="mb-3 flex items-center justify-end text-sm">
      <button
        type="button"
        class="text-primary hover:text-primary-dark appearance-none border-0 bg-transparent p-0 font-medium"
        @click="toggleAllSections"
      >
        {{ allSectionsExpanded ? 'Collapse all' : 'Expand all' }}
      </button>
    </div>

    <div class="flex flex-col gap-6">
      <!-- General: name + description only -->
      <EGCollapsibleSection
        heading-id="lab-settings-general-heading"
        title="General"
        :description="isCreateMode ? 'How this lab appears to its members.' : 'How this lab appears to its members'"
        v-model:open="sectionOpen.general"
      >
        <div v-if="isLoadingFormData" class="flex flex-col" aria-hidden="true">
          <div class="mb-6 space-y-2">
            <USkeleton class="h-4 w-24" />
            <USkeleton class="h-12 w-full" />
          </div>
          <div class="space-y-2">
            <USkeleton class="h-4 w-32" />
            <USkeleton class="h-20 w-full" />
          </div>
        </div>
        <template v-else>
          <EGFormGroup
            label="Lab name"
            name="Name"
            eager-validation
            required
            :help="isCreateMode ? 'Must be unique in this organization.' : undefined"
          >
            <EGInput
              v-model="state.Name"
              :disabled="!isEditing || isSubmittingFormData"
              placeholder="Enter lab name (required and must be unique)"
            />
          </EGFormGroup>

          <EGFormGroup label="Description (optional)" name="Description" eager-validation>
            <EGTextArea
              v-model="state.Description"
              :disabled="!isEditing || isSubmittingFormData"
              placeholder="What this lab is for and which runs members should launch"
            />
          </EGFormGroup>
        </template>
      </EGCollapsibleSection>

      <!-- Storage and runs: S3, retention, poll intervals -->
      <EGCollapsibleSection
        heading-id="lab-settings-storage-heading"
        title="Storage and runs"
        :description="
          isCreateMode
            ? 'Where this lab’s data lives, how long run records are kept and how often pages check for updates.'
            : 'Where this lab’s data lives and how often run status refreshes'
        "
        :summary="isLoadingFormData ? '' : storageAndRunsSummary"
        v-model:open="sectionOpen.storage"
      >
        <div v-if="isLoadingFormData" class="flex flex-col" aria-hidden="true">
          <div v-for="n in 4" :key="n" class="mb-6 space-y-2 last:mb-0">
            <USkeleton class="h-4 w-48" />
            <USkeleton class="h-12 w-full" />
            <USkeleton class="h-3 w-64" />
          </div>
        </div>
        <template v-else>
          <EGFormGroup
            id="lab-settings-default-s3-bucket"
            v-if="useUserStore().isOrgAdmin()"
            label="Default S3 bucket"
            name="S3Bucket"
            required
            :help="
              isCreateMode ? 'Run inputs and results are stored under this lab’s folder in this bucket.' : undefined
            "
          >
            <EGSelect
              :options="s3Directories"
              v-model="selectedS3Bucket"
              :disabled="!isEditing || isSubmittingFormData"
              :placeholder="isCreateMode ? 'Choose a bucket' : 'Please select an S3 bucket from the list below'"
              searchable-placeholder="Search existing S3 buckets..."
            />
            <p v-if="isEditing && persistedBucketNoLongerGranted" class="text-alert-danger-dark mt-1 text-xs">
              This lab’s previous default bucket ({{ uneditedLabDetails?.S3Bucket }}) is no longer accessible, likely
              because access was revoked. Select a currently available S3 bucket to continue.
            </p>
          </EGFormGroup>

          <div v-if="isCreateMode" class="grid grid-cols-1 gap-6 sm:grid-cols-3">
            <EGFormGroup class="!mb-0" label="Keep run records for" name="RunRetentionMonths" eager-validation>
              <EGInput
                v-model.number="state.RunRetentionMonths"
                type="number"
                compact
                suffix="months"
                min="0"
                max="120"
                step="1"
                :disabled="isSubmittingFormData"
                :aria-describedby="retentionHelpId"
              />
              <p :id="retentionHelpId" class="text-muted mt-1 text-xs">0 keeps them forever.</p>
            </EGFormGroup>

            <EGFormGroup
              class="!mb-0"
              label="Runs list refresh"
              name="RunListStatusPollIntervalSeconds"
              eager-validation
            >
              <EGInput
                v-model.number="state.RunListStatusPollIntervalSeconds"
                type="number"
                compact
                suffix="seconds"
                min="30"
                max="1800"
                step="1"
                :disabled="isSubmittingFormData"
                :aria-describedby="runsListPollHelpId"
              />
              <p :id="runsListPollHelpId" class="text-muted mt-1 text-xs">30 to 1,800.</p>
            </EGFormGroup>

            <EGFormGroup
              class="!mb-0"
              label="Run progress refresh"
              name="RunDetailProgressPollIntervalSeconds"
              eager-validation
            >
              <EGInput
                v-model.number="state.RunDetailProgressPollIntervalSeconds"
                type="number"
                compact
                suffix="seconds"
                min="10"
                max="300"
                step="1"
                :disabled="isSubmittingFormData"
                :aria-describedby="runDetailPollHelpId"
              />
              <p :id="runDetailPollHelpId" class="text-muted mt-1 text-xs">10 to 300.</p>
            </EGFormGroup>
          </div>

          <template v-else>
            <EGFormGroup
              label="Keep run records for"
              name="RunRetentionMonths"
              eager-validation
              :class="useUserStore().isOrgAdmin() ? 'border-t border-gray-200 pt-4' : ''"
            >
              <EGInput
                v-model.number="state.RunRetentionMonths"
                type="number"
                compact
                suffix="months"
                class="w-40"
                min="0"
                max="120"
                step="1"
                :disabled="!isEditing || isSubmittingFormData"
                :aria-describedby="retentionHelpId"
              />
              <p :id="retentionHelpId" class="text-muted mt-1 text-xs">Enter 0 to keep them forever.</p>
            </EGFormGroup>

            <div class="border-t border-gray-200 pt-4">
              <button
                type="button"
                class="text-primary flex items-center gap-1 text-sm font-medium"
                :aria-expanded="statusRefreshOpen"
                aria-controls="lab-settings-status-refresh"
                @click="statusRefreshOpen = !statusRefreshOpen"
              >
                <UIcon
                  name="i-heroicons-chevron-down"
                  class="h-4 w-4 shrink-0 transition-transform"
                  :class="statusRefreshOpen ? '' : '-rotate-90'"
                  aria-hidden="true"
                />
                Status refresh rates
              </button>
              <div v-show="statusRefreshOpen" id="lab-settings-status-refresh">
                <p class="text-muted mt-1 text-xs">
                  How often pages check for run updates. The defaults suit most labs.
                </p>
                <div class="mt-4 grid grid-cols-1 gap-6 sm:grid-cols-2">
                  <EGFormGroup class="!mb-0" label="Runs list" name="RunListStatusPollIntervalSeconds" eager-validation>
                    <EGInput
                      v-model.number="state.RunListStatusPollIntervalSeconds"
                      type="number"
                      compact
                      suffix="seconds"
                      class="w-40"
                      min="30"
                      max="1800"
                      step="1"
                      :disabled="!isEditing || isSubmittingFormData"
                      :aria-describedby="runsListPollHelpId"
                    />
                    <p :id="runsListPollHelpId" class="text-muted mt-1 text-xs">30 to 1,800</p>
                  </EGFormGroup>

                  <EGFormGroup
                    class="!mb-0"
                    label="Run progress"
                    name="RunDetailProgressPollIntervalSeconds"
                    eager-validation
                  >
                    <EGInput
                      v-model.number="state.RunDetailProgressPollIntervalSeconds"
                      type="number"
                      compact
                      suffix="seconds"
                      class="w-40"
                      min="10"
                      max="300"
                      step="1"
                      :disabled="!isEditing || isSubmittingFormData"
                      :aria-describedby="runDetailPollHelpId"
                    />
                    <p :id="runDetailPollHelpId" class="text-muted mt-1 text-xs">10 to 300</p>
                  </EGFormGroup>
                </div>
              </div>
            </div>
          </template>
        </template>
      </EGCollapsibleSection>

      <!-- Connections: HealthOmics (+ networking), GitHub, Seqera when already enabled -->
      <EGCollapsibleSection
        heading-id="lab-settings-connections-heading"
        title="Connections"
        :description="
          isCreateMode
            ? 'Services this lab runs on or sends results to. Credentials are stored against the lab. What gets sent is picked on each run.'
            : 'Services this lab runs on or sends results to. What gets sent is picked on each run'
        "
        v-model:open="sectionOpen.connections"
      >
        <div v-if="isLoadingFormData" class="flex flex-col" aria-hidden="true">
          <div class="mb-6 flex items-center justify-between">
            <USkeleton class="h-4 w-48" />
            <USkeleton class="h-6 w-12" />
          </div>
          <div class="flex items-center justify-between">
            <USkeleton class="h-4 w-56" />
            <USkeleton class="h-6 w-12" />
          </div>
        </div>
        <template v-else>
          <section v-if="isSeqeraAlreadyEnabled" :aria-labelledby="seqeraSectionId" class="mb-6">
            <h3 :id="seqeraSectionId" class="sr-only">Seqera integration</h3>

            <EGFormGroup
              label="Seqera"
              name="NextFlowTowerEnable"
              eager-validation
              class="flex items-center justify-between"
            >
              <label :id="seqeraToggleLabelId" :for="`${seqeraToggleLabelId}-input`" class="sr-only">
                Enable Seqera Integration
              </label>
              <UToggle
                :id="`${seqeraToggleLabelId}-input`"
                class="ml-2"
                v-model="state.NextFlowTowerEnabled"
                :disabled="!isEditing || isSubmittingFormData"
                :aria-labelledby="seqeraToggleLabelId"
              />
            </EGFormGroup>

            <EGFormGroup
              v-if="state.NextFlowTowerEnabled"
              label="Seqera Endpoint URL"
              name="NextFlowTowerApiBaseUrl"
              eager-validation
              required
            >
              <EGInput v-model="state.NextFlowTowerApiBaseUrl" :disabled="!isEditing || isSubmittingFormData" />
            </EGFormGroup>

            <EGFormGroup
              v-if="state.NextFlowTowerEnabled"
              label="Workspace ID"
              name="NextFlowTowerWorkspaceId"
              eager-validation
            >
              <EGInput
                v-model="state.NextFlowTowerWorkspaceId"
                placeholder="Defaults to the Next Flow Tower personal workspace if not specified."
                :disabled="!isEditing || isSubmittingFormData"
              />
            </EGFormGroup>

            <div v-if="isEditing && state.NextFlowTowerEnabled" class="mb-4">
              <div class="flex items-start justify-between gap-3">
                <div class="min-w-0">
                  <p class="text-sm text-black">Personal Access Token</p>
                  <p class="text-muted mt-0.5 text-xs">A saved token is never shown again.</p>
                </div>
                <div v-if="!showNextFlowTowerTokenInput" class="flex shrink-0 items-center gap-2">
                  <UBadge size="sm" class="bg-alert-success-muted text-alert-success-text rounded-xl border-0 ring-0">
                    Token saved
                  </UBadge>
                  <EGButton
                    :size="ButtonSizeEnum.enum.sm"
                    :variant="ButtonVariantEnum.enum.secondary"
                    u-button-type="button"
                    label="Replace token"
                    :disabled="isSubmittingFormData"
                    @click="startReplacingNextFlowTowerAccessToken"
                  />
                </div>
              </div>
              <EGFormGroup
                v-if="showNextFlowTowerTokenInput"
                class="mt-3"
                name="NextFlowTowerAccessToken"
                eager-validation
                :required="formMode === LabDetailsFormModeEnum.enum.Create"
              >
                <div class="flex items-end gap-2">
                  <div class="min-w-0 flex-1">
                    <EGPasswordInput
                      v-if="formMode === LabDetailsFormModeEnum.enum.Create"
                      v-model="state.NextFlowTowerAccessToken"
                      :password="true"
                      :autocomplete="AutoCompleteOptionsEnum.enum.NewPassword"
                      :disabled="!isEditing || isSubmittingFormData"
                    />
                    <EGPasswordInput
                      v-else
                      v-model="state.NextFlowTowerAccessToken"
                      :select-on-focus="true"
                      :password="true"
                      placeholder="Personal access token"
                      :show-toggle-password-button="isEditingNextFlowTowerAccessToken"
                      :autocomplete="AutoCompleteOptionsEnum.enum.Off"
                      eager-validation
                      :disabled="!isEditing || isSubmittingFormData"
                    />
                  </div>
                  <EGButton
                    v-if="formMode === LabDetailsFormModeEnum.enum.Edit"
                    class="mb-0.5 shrink-0"
                    :size="ButtonSizeEnum.enum.sm"
                    :variant="ButtonVariantEnum.enum.secondary"
                    u-button-type="submit"
                    label="Save token"
                    :disabled="!state.NextFlowTowerAccessToken?.trim() || tokenSaveBlocked"
                  />
                </div>
              </EGFormGroup>
            </div>
          </section>

          <section
            :aria-labelledby="healthOmicsSectionId"
            :class="isCreateMode ? 'border-stroke-light rounded-xl border px-4 pt-4' : ''"
          >
            <h3 :id="healthOmicsSectionId" class="sr-only">HealthOmics integration</h3>
            <div class="divide-y divide-gray-200">
              <div class="flex items-center gap-3 py-4 first:pt-0">
                <div
                  class="text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100"
                  aria-hidden="true"
                >
                  <UIcon name="i-heroicons-beaker" class="h-5 w-5" />
                </div>
                <div class="flex min-w-0 flex-1 items-center justify-between gap-3">
                  <div class="min-w-0">
                    <p class="text-sm font-medium text-black">AWS HealthOmics</p>
                    <p class="text-muted mt-0.5 text-xs">
                      {{ isCreateMode ? 'Run workflows on HealthOmics.' : 'Run workflows on HealthOmics' }}
                    </p>
                  </div>
                  <div class="flex shrink-0 items-center gap-2">
                    <span
                      v-if="!isCreateMode"
                      class="text-sm font-medium"
                      :class="state.AwsHealthOmicsEnabled ? 'text-alert-success-text' : 'text-muted'"
                    >
                      {{ state.AwsHealthOmicsEnabled ? 'On' : 'Off' }}
                    </span>
                    <label :id="healthOmicsToggleLabelId" :for="`${healthOmicsToggleLabelId}-input`" class="sr-only">
                      Enable HealthOmics Integration
                    </label>
                    <UToggle
                      :id="`${healthOmicsToggleLabelId}-input`"
                      v-model="state.AwsHealthOmicsEnabled"
                      :disabled="!isEditing || isSubmittingFormData"
                      :aria-labelledby="healthOmicsToggleLabelId"
                    />
                  </div>
                </div>
              </div>

              <div v-if="state.AwsHealthOmicsEnabled" class="flex items-start gap-3 py-4">
                <div
                  class="text-primary flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100"
                  aria-hidden="true"
                >
                  <svg viewBox="0 0 24 24" class="h-5 w-5" fill="none" aria-hidden="true">
                    <circle cx="7" cy="7" r="2.2" fill="currentColor" />
                    <circle cx="17" cy="7" r="2.2" fill="currentColor" />
                    <circle cx="7" cy="17" r="2.2" fill="currentColor" />
                    <circle cx="17" cy="17" r="2.2" fill="currentColor" />
                    <path
                      stroke="currentColor"
                      stroke-width="1.5"
                      stroke-linecap="round"
                      d="M9.2 7h5.6M7 9.2v5.6M17 9.2v5.6M9.2 17h5.6"
                    />
                  </svg>
                </div>
                <div class="min-w-0 flex-1">
                  <EGFormGroup
                    label="Networking"
                    name="AwsHealthOmicsVpcConfigurationName"
                    class="!mb-0 [&_label]:font-medium"
                  >
                    <USelectMenu
                      :model-value="networkingSelection"
                      :options="networkingSelectOptions"
                      value-attribute="value"
                      option-attribute="label"
                      searchable
                      creatable
                      show-create-option-when="always"
                      searchable-placeholder="Type a VPC configuration name"
                      :placeholder="
                        state.AwsHealthOmicsNetworkingMode === 'VPC'
                          ? 'Type a VPC configuration name'
                          : 'Restricted (default)'
                      "
                      :disabled="!isEditing || isSubmittingFormData"
                      :aria-describedby="networkingHelpId"
                      class="w-full max-w-xs"
                      @update:model-value="setNetworkingSelection"
                    >
                      <template #option-create="{ option }">
                        <span class="truncate">Use “{{ networkingMenuText(option) }}”</span>
                      </template>
                    </USelectMenu>
                    <div class="mt-1 flex items-start gap-1.5">
                      <p :id="networkingHelpId" class="text-muted text-xs">
                        Custom VPC routes this lab's runs through your own network configuration.
                      </p>
                      <UTooltip
                        :delay-duration="0"
                        :ui="{ base: 'h-auto w-auto max-w-sm whitespace-normal text-left' }"
                      >
                        <template #text>
                          <p>
                            Restricted (default) reaches only S3 and ECR in-region. VPC routes this lab's runs through a
                            saved configuration — for example internet reference datasets, license servers, or private
                            VPC and on-prem data.
                          </p>
                        </template>
                        <UIcon
                          name="i-heroicons-information-circle"
                          class="text-muted h-4 w-4 shrink-0"
                          aria-label="Networking mode guidance"
                        />
                      </UTooltip>
                    </div>
                    <p v-if="state.AwsHealthOmicsNetworkingMode === 'VPC'" class="text-muted mt-1 text-xs">
                      Name of an ACTIVE HealthOmics configuration set up by ops.
                    </p>
                  </EGFormGroup>
                </div>
              </div>

              <div v-if="isEditing && state.AwsHealthOmicsEnabled" class="flex items-start gap-3 py-4">
                <div
                  class="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-neutral-100"
                  aria-hidden="true"
                >
                  <svg viewBox="0 0 16 16" class="h-5 w-5" aria-hidden="true">
                    <path
                      fill="currentColor"
                      d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27s1.36.09 2 .27c1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0 0 16 8c0-4.42-3.58-8-8-8z"
                    />
                  </svg>
                </div>
                <div class="min-w-0 flex-1">
                  <div class="flex items-start justify-between gap-3">
                    <div class="min-w-0">
                      <p class="text-sm font-medium text-black">GitHub</p>
                      <p class="text-muted mt-0.5 text-xs">
                        Personal access token. A saved token is never shown again.
                      </p>
                    </div>
                    <div v-if="!showGitHubTokenInput" class="flex shrink-0 items-center gap-2">
                      <UBadge
                        size="sm"
                        class="bg-alert-success-muted text-alert-success-text rounded-xl border-0 ring-0"
                      >
                        Token saved
                      </UBadge>
                      <EGButton
                        :size="ButtonSizeEnum.enum.sm"
                        :variant="ButtonVariantEnum.enum.secondary"
                        u-button-type="button"
                        label="Replace token"
                        :disabled="isSubmittingFormData"
                        @click="startReplacingGitHubAccessToken"
                      />
                    </div>
                  </div>
                  <EGFormGroup
                    v-if="showGitHubTokenInput"
                    class="mt-3"
                    name="GitHubAccessToken"
                    eager-validation
                    :required="formMode === LabDetailsFormModeEnum.enum.Create"
                  >
                    <div class="flex items-end gap-2">
                      <div class="min-w-0 flex-1">
                        <EGPasswordInput
                          v-if="formMode === LabDetailsFormModeEnum.enum.Create"
                          v-model="state.GitHubAccessToken"
                          :password="true"
                          :autocomplete="AutoCompleteOptionsEnum.enum.NewPassword"
                          :disabled="!isEditing || isSubmittingFormData"
                        />
                        <EGPasswordInput
                          v-else
                          v-model="state.GitHubAccessToken"
                          :select-on-focus="true"
                          :password="true"
                          placeholder="Personal access token"
                          :show-toggle-password-button="isEditingGitHubAccessToken"
                          :autocomplete="AutoCompleteOptionsEnum.enum.Off"
                          eager-validation
                          :disabled="!isEditing || isSubmittingFormData"
                        />
                      </div>
                      <EGButton
                        v-if="formMode === LabDetailsFormModeEnum.enum.Edit"
                        class="mb-0.5 shrink-0"
                        :size="ButtonSizeEnum.enum.sm"
                        :variant="ButtonVariantEnum.enum.secondary"
                        u-button-type="submit"
                        label="Save token"
                        :disabled="!state.GitHubAccessToken?.trim() || tokenSaveBlocked"
                      />
                    </div>
                  </EGFormGroup>
                </div>
              </div>
            </div>
          </section>

          <template v-if="isEditing">
            <h3
              class="text-muted border-y border-gray-200 bg-neutral-50 px-4 py-2 text-xs font-medium uppercase tracking-wide"
            >
              Sends results to
            </h3>
            <div class="divide-y divide-gray-200">
              <EGConnectionRow
                title="Copy to S3"
                icon="i-lucide-database"
                :subtitle="state.S3DeliveryEnabled ? SENT_ON_REQUEST : ''"
                :open="openConnection === 's3'"
                @update:open="setConnectionOpen('s3', $event)"
              >
                <template #actions>
                  <UToggle
                    v-model="state.S3DeliveryEnabled"
                    :disabled="isSubmittingFormData"
                    aria-label="Allow copying run results to S3"
                  />
                </template>
                <EGFormGroup label="Lab results bucket" name="ResultsBucketUri" class="!mb-4 [&_label]:font-medium">
                  <EGInput
                    v-model="state.ResultsBucketUri"
                    compact
                    class="font-mono"
                    placeholder="s3://bucket/prefix/"
                    :disabled="isSubmittingFormData"
                  />
                  <p class="text-muted mt-1 text-xs">
                    Selected results from every completed run are copied here automatically, each run in its own folder.
                  </p>
                </EGFormGroup>
                <EGLabResultsDestinations v-model="state.ResultsDestinations" :disabled="isSubmittingFormData" />
              </EGConnectionRow>

              <EGConnectionRow
                title="Microreact"
                icon="i-lucide-share-2"
                :subtitle="
                  state.MicroreactEnabled
                    ? `${SENT_ON_REQUEST}${hasSavedMicroreactAccessToken ? '' : ' · Not set up'}`
                    : ''
                "
                :open="openConnection === 'microreact'"
                @update:open="setConnectionOpen('microreact', $event)"
              >
                <template #actions>
                  <UToggle
                    v-model="state.MicroreactEnabled"
                    :disabled="isSubmittingFormData"
                    aria-label="Allow sending run results to Microreact"
                  />
                </template>
                <p class="text-sm font-medium text-black">API access token</p>
                <div v-if="!showMicroreactTokenInput" class="mt-2 flex items-center justify-between gap-3">
                  <span class="text-sm text-black">
                    {{ shouldClearMicroreactAccessToken ? 'Will remove on save' : 'Token saved' }}
                  </span>
                  <div v-if="!shouldClearMicroreactAccessToken" class="flex shrink-0 items-center gap-2">
                    <EGButton
                      :size="ButtonSizeEnum.enum.sm"
                      :variant="ButtonVariantEnum.enum.secondary"
                      u-button-type="button"
                      label="Remove token"
                      :disabled="isSubmittingFormData"
                      @click="clearMicroreactAccessToken"
                    />
                    <EGButton
                      :size="ButtonSizeEnum.enum.sm"
                      :variant="ButtonVariantEnum.enum.secondary"
                      u-button-type="button"
                      label="Replace token"
                      :disabled="isSubmittingFormData"
                      @click="startReplacingMicroreactAccessToken"
                    />
                  </div>
                </div>
                <EGFormGroup
                  v-if="showMicroreactTokenInput"
                  class="!mb-0 mt-2"
                  name="MicroreactAccessToken"
                  eager-validation
                >
                  <div class="flex items-end gap-2">
                    <div class="min-w-0 flex-1">
                      <EGPasswordInput
                        v-if="formMode === LabDetailsFormModeEnum.enum.Create"
                        v-model="state.MicroreactAccessToken"
                        :password="true"
                        :autocomplete="AutoCompleteOptionsEnum.enum.NewPassword"
                        :disabled="isSubmittingFormData"
                      />
                      <EGPasswordInput
                        v-else
                        v-model="state.MicroreactAccessToken"
                        :select-on-focus="true"
                        :password="true"
                        placeholder="API access token"
                        :show-toggle-password-button="isEditingMicroreactAccessToken"
                        :autocomplete="AutoCompleteOptionsEnum.enum.Off"
                        eager-validation
                        :disabled="isSubmittingFormData"
                      />
                    </div>
                    <EGButton
                      v-if="formMode === LabDetailsFormModeEnum.enum.Edit"
                      class="mb-0.5 shrink-0"
                      :size="ButtonSizeEnum.enum.sm"
                      :variant="ButtonVariantEnum.enum.secondary"
                      u-button-type="submit"
                      label="Save token"
                      :disabled="!state.MicroreactAccessToken?.trim() || tokenSaveBlocked"
                    />
                  </div>
                </EGFormGroup>
                <p class="text-muted mt-2 text-xs">Find it in Microreact under Account settings, API access token.</p>
                <p class="text-muted mt-3 text-xs">
                  The project and metadata table are picked each time someone sends results from a run.
                </p>
              </EGConnectionRow>
            </div>
          </template>
        </template>
      </EGCollapsibleSection>

      <!-- AI failure analysis -->
      <EGCollapsibleSection
        heading-id="lab-settings-ai-failure-analysis-heading"
        title="AI failure analysis"
        :description="
          isCreateMode
            ? 'When a run fails, suggest whether the cause sits with the lab, the workflow or the platform.'
            : 'When a run fails, suggest whether the cause sits with the lab, the workflow or the platform'
        "
        :badges="isLoadingFormData ? [] : [aiFailureAnalysisBadge]"
        v-model:open="sectionOpen.ai"
      >
        <div v-if="isLoadingFormData" class="flex flex-col gap-6" aria-hidden="true">
          <USkeleton class="h-3 w-3/4" />
          <div v-for="n in 2" :key="n" class="space-y-2">
            <USkeleton class="h-4 w-32" />
            <USkeleton class="h-12 w-full" />
          </div>
        </div>
        <template v-else>
          <p v-if="isCreateMode && !state.AwsHealthOmicsEnabled" class="text-muted mb-3 text-xs">
            Turn on AWS HealthOmics above to use this.
          </p>
          <p
            v-else-if="!isCreateMode && !state.AwsHealthOmicsEnabled && !state.NextFlowTowerEnabled"
            class="text-muted mb-3 text-xs"
          >
            Enable HealthOmics{{ isSeqeraAlreadyEnabled ? ' or Seqera' : '' }} under Connections to configure AI failure
            analysis for that integration.
          </p>

          <EGFormGroup name="FailureAnalysisEnabled">
            <div class="flex items-start justify-between gap-4">
              <div class="min-w-0">
                <p class="text-sm text-black">
                  {{ isCreateMode ? 'Analyse failed runs' : 'Analyse failed runs with AI' }}
                </p>
                <div class="mt-0.5 flex items-start gap-1.5">
                  <p v-if="isCreateMode" class="text-muted text-xs">
                    Known HealthOmics error codes are matched with a built-in lookup. The model is only used for
                    ambiguous or free-text errors.
                  </p>
                  <p v-else class="text-muted text-xs">
                    Documented HealthOmics error codes are matched with a built-in lookup. The LLM is only used for
                    ambiguous or free-text errors.
                  </p>
                  <UTooltip :delay-duration="0" :ui="{ base: 'h-auto w-auto max-w-sm whitespace-normal text-left' }">
                    <template #text>
                      <div class="space-y-1.5 py-1">
                        <p>
                          Each integration can use a different provider — for example a cheaper model for high-volume
                          Seqera traffic, a more accurate model for HealthOmics ambiguous cases.
                        </p>
                        <p class="font-medium text-black">Which provider should I choose?</p>
                        <p>
                          <span class="font-medium text-black">Amazon Bedrock</span>
                          — no API key; calls run under the platform's own AWS account and IAM role, not your lab's.
                          Simplest setup, and the error text stays within AWS, but it isn't isolated to your own AWS
                          account.
                        </p>
                        <p>
                          <span class="font-medium text-black">Anthropic (Claude)</span>
                          — best accuracy on nuanced or ambiguous errors. Requires an Anthropic API key.
                        </p>
                        <p>
                          <span class="font-medium text-black">OpenAI (GPT)</span>
                          — low-cost small models (e.g. gpt-4o-mini) suited to high-volume traffic. Requires an OpenAI
                          API key.
                        </p>
                        <p class="italic">
                          OpenAI and Anthropic send the error text to that provider; Bedrock does not leave AWS.
                        </p>
                      </div>
                    </template>
                    <UIcon
                      name="i-heroicons-information-circle"
                      class="text-muted h-4 w-4 shrink-0"
                      aria-label="LLM provider and data egress guidance"
                    />
                  </UTooltip>
                </div>
                <p v-if="showAiFailureAnalysisProviderHint" class="text-alert-caution-text mt-1 text-xs">
                  Choose an LLM provider below to analyse failed runs.
                </p>
              </div>
              <UToggle
                class="mt-0.5 shrink-0"
                v-model="state.FailureAnalysisEnabled"
                :disabled="!isEditing || isSubmittingFormData || (isCreateMode && !state.AwsHealthOmicsEnabled)"
              />
            </div>
          </EGFormGroup>

          <div v-if="state.AwsHealthOmicsEnabled" class="mb-6">
            <p v-if="state.NextFlowTowerEnabled" class="mb-3 text-sm font-medium text-black">HealthOmics</p>

            <EGFormGroup label="LLM provider" name="HealthOmicsLlmProvider" eager-validation>
              <USelect
                v-model="state.HealthOmicsLlmProvider"
                :options="llmProviderOptions"
                value-attribute="value"
                option-attribute="label"
                :disabled="!isEditing || isSubmittingFormData"
              />
            </EGFormGroup>

            <EGFormGroup
              v-if="state.HealthOmicsLlmProvider"
              label="Model ID"
              name="HealthOmicsLlmModelId"
              eager-validation
              required
              :hint="modelIdHintFor(state.HealthOmicsLlmProvider)"
            >
              <USelectMenu
                v-model="state.HealthOmicsLlmModelId"
                :options="withCustomModelOption(state.HealthOmicsLlmProvider, state.HealthOmicsLlmModelId)"
                :placeholder="modelIdPlaceholderFor(state.HealthOmicsLlmProvider)"
                :disabled="!isEditing || isSubmittingFormData"
                searchable
                searchable-placeholder="Search or type any model ID…"
                creatable
                show-create-option-when="always"
                size="xl"
              />
            </EGFormGroup>

            <EGFormGroup
              v-if="
                isEditing && (state.HealthOmicsLlmProvider === 'openai' || state.HealthOmicsLlmProvider === 'anthropic')
              "
              label="API Key"
              name="HealthOmicsLlmApiKey"
              eager-validation
              :required="
                isLlmApiKeyRequired(
                  state.HealthOmicsLlmProvider,
                  uneditedLabDetails?.HealthOmicsLlmProvider,
                  uneditedLabDetails?.HasHealthOmicsLlmApiKey,
                )
              "
            >
              <div
                v-if="
                  uneditedLabDetails?.HasHealthOmicsLlmApiKey &&
                  state.HealthOmicsLlmProvider === uneditedLabDetails?.HealthOmicsLlmProvider
                "
                class="mb-2 flex items-center gap-2"
              >
                <UBadge size="sm" class="bg-alert-success-muted text-alert-success-text rounded-xl border-0 ring-0">
                  Key saved
                </UBadge>
                <p class="text-muted text-xs">Saving a new value will replace the existing key.</p>
              </div>
              <EGPasswordInput
                v-model="state.HealthOmicsLlmApiKey"
                :select-on-focus="true"
                :password="true"
                placeholder="Paste your provider API key. A previously set key is never shown."
                :autocomplete="AutoCompleteOptionsEnum.enum.NewPassword"
                :disabled="!isEditing || isSubmittingFormData"
              />
            </EGFormGroup>

            <EGFormGroup v-if="state.HealthOmicsLlmProvider" name="HealthOmicsLogEnrichmentEnabled">
              <div class="flex items-center">
                <span class="text-sm text-black">Include run logs in AI analysis</span>
                <UToggle
                  class="ml-2"
                  :model-value="state.HealthOmicsLogEnrichmentEnabled"
                  @update:model-value="onLogEnrichmentToggle"
                  :disabled="!isEditing || isSubmittingFormData"
                />
              </div>
              <p class="text-muted mt-1 text-xs">
                Gives the AI the run's logs instead of just its error code, so it can explain failures the error code
                alone does not describe.
              </p>
              <div
                v-if="state.HealthOmicsLogEnrichmentEnabled"
                class="mt-2 flex items-start gap-1.5"
                :class="logEnrichmentLeavesAws ? 'text-alert-danger-dark' : 'text-muted'"
              >
                <UIcon
                  :name="logEnrichmentLeavesAws ? 'i-heroicons-exclamation-triangle' : 'i-heroicons-information-circle'"
                  class="mt-0.5 h-4 w-4 shrink-0"
                  aria-hidden="true"
                />
                <p class="text-xs">{{ logEnrichmentWarning }}</p>
              </div>
            </EGFormGroup>
          </div>

          <div v-if="state.NextFlowTowerEnabled" class="mb-6">
            <p class="mb-3 text-sm font-medium text-black">Seqera</p>

            <EGFormGroup label="LLM provider" name="SeqeraLlmProvider" eager-validation>
              <USelect
                v-model="state.SeqeraLlmProvider"
                :options="llmProviderOptions"
                value-attribute="value"
                option-attribute="label"
                :disabled="!isEditing || isSubmittingFormData"
              />
            </EGFormGroup>

            <EGFormGroup
              v-if="state.SeqeraLlmProvider"
              label="Model ID"
              name="SeqeraLlmModelId"
              eager-validation
              required
              :hint="modelIdHintFor(state.SeqeraLlmProvider)"
            >
              <USelectMenu
                v-model="state.SeqeraLlmModelId"
                :options="withCustomModelOption(state.SeqeraLlmProvider, state.SeqeraLlmModelId)"
                :placeholder="modelIdPlaceholderFor(state.SeqeraLlmProvider)"
                :disabled="!isEditing || isSubmittingFormData"
                searchable
                searchable-placeholder="Search or type any model ID…"
                creatable
                show-create-option-when="always"
                size="xl"
              />
            </EGFormGroup>

            <EGFormGroup
              v-if="isEditing && (state.SeqeraLlmProvider === 'openai' || state.SeqeraLlmProvider === 'anthropic')"
              label="API Key"
              name="SeqeraLlmApiKey"
              eager-validation
              :required="formMode === LabDetailsFormModeEnum.enum.Create || !uneditedLabDetails?.HasSeqeraLlmApiKey"
            >
              <div v-if="uneditedLabDetails?.HasSeqeraLlmApiKey" class="mb-2 flex items-center gap-2">
                <UBadge size="sm" class="bg-alert-success-muted text-alert-success-text rounded-xl border-0 ring-0">
                  Key saved
                </UBadge>
                <p class="text-muted text-xs">Saving a new value will replace the existing key.</p>
              </div>
              <EGPasswordInput
                v-model="state.SeqeraLlmApiKey"
                :select-on-focus="true"
                :password="true"
                placeholder="Paste your provider API key. A previously set key is never shown."
                :autocomplete="AutoCompleteOptionsEnum.enum.NewPassword"
                :disabled="!isEditing || isSubmittingFormData"
              />
            </EGFormGroup>
          </div>
        </template>
      </EGCollapsibleSection>

      <!-- Notifications: per-user prefs only -->
      <EGCollapsibleSection
        v-if="formMode !== LabDetailsFormModeEnum.enum.Create"
        heading-id="lab-settings-notifications-heading"
        title="Notifications"
        description="Emails you get when runs in this lab finish. Only you see these choices."
        :badges="isLoadingFormData ? [] : [runNotificationsBadge]"
        v-model:open="sectionOpen.notifications"
      >
        <div v-if="isLoadingFormData" class="flex flex-col gap-6" aria-hidden="true">
          <div class="flex items-center justify-between">
            <USkeleton class="h-4 w-64" />
            <USkeleton class="h-6 w-12" />
          </div>
          <USkeleton class="h-24 w-full" />
        </div>
        <template v-else>
          <USkeleton v-if="isLoadingNotificationPrefs" class="mt-1 h-24 w-full" aria-hidden="true" />
          <template v-else>
            <EGFormGroup name="EmailMeAboutRuns" eager-validation>
              <div class="flex items-center justify-between">
                <span :id="notifyOwnRunsToggleLabelId" class="text-sm text-black">Email me about runs</span>
                <UToggle
                  class="ml-2"
                  v-model="emailMeAboutRunsEnabled"
                  :disabled="runNotificationPreferencesDisabled"
                  :aria-labelledby="notifyOwnRunsToggleLabelId"
                />
              </div>
            </EGFormGroup>

            <EGFormGroup v-if="showNotificationDetailControls" name="NotificationWhichRuns" eager-validation>
              <p :id="notifyLabRunsToggleLabelId" class="mb-2 text-sm text-black">Which runs</p>
              <div
                class="grid w-full grid-cols-2 gap-3"
                role="radiogroup"
                :aria-labelledby="notifyLabRunsToggleLabelId"
              >
                <button
                  type="button"
                  role="radio"
                  class="flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors"
                  :class="
                    notificationWhichRuns === 'own'
                      ? 'border-primary bg-primary-muted text-primary-dark'
                      : 'border-gray-200 bg-white text-black hover:bg-gray-50'
                  "
                  :aria-checked="notificationWhichRuns === 'own'"
                  :disabled="runNotificationPreferencesDisabled"
                  @click="notificationWhichRuns = 'own'"
                >
                  <span
                    class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                    :class="notificationWhichRuns === 'own' ? 'border-primary bg-primary' : 'border-gray-300 bg-white'"
                    aria-hidden="true"
                  >
                    <span v-if="notificationWhichRuns === 'own'" class="h-1.5 w-1.5 rounded-full bg-white" />
                  </span>
                  Only runs I start
                </button>
                <button
                  type="button"
                  role="radio"
                  class="flex w-full items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors"
                  :class="
                    notificationWhichRuns === 'lab'
                      ? 'border-primary bg-primary-muted text-primary-dark'
                      : 'border-gray-200 bg-white text-black hover:bg-gray-50'
                  "
                  :aria-checked="notificationWhichRuns === 'lab'"
                  :disabled="runNotificationPreferencesDisabled"
                  @click="notificationWhichRuns = 'lab'"
                >
                  <span
                    class="flex h-4 w-4 shrink-0 items-center justify-center rounded-full border"
                    :class="notificationWhichRuns === 'lab' ? 'border-primary bg-primary' : 'border-gray-300 bg-white'"
                    aria-hidden="true"
                  >
                    <span v-if="notificationWhichRuns === 'lab'" class="h-1.5 w-1.5 rounded-full bg-white" />
                  </span>
                  Every run in this lab
                </button>
              </div>
            </EGFormGroup>

            <EGFormGroup v-if="showNotificationDetailControls" name="NotificationEventFilter" eager-validation>
              <p class="mb-2 text-sm text-black">When a run</p>
              <div class="flex flex-row flex-wrap gap-x-6 gap-y-2">
                <UCheckbox
                  label="Succeeds"
                  :model-value="eventFilterSuccessChecked"
                  :disabled="runNotificationPreferencesDisabled"
                  @update:model-value="onToggleNotifySuccesses"
                />
                <UCheckbox
                  label="Fails"
                  :model-value="eventFilterFailureChecked"
                  :disabled="runNotificationPreferencesDisabled"
                  @update:model-value="onToggleNotifyFailures"
                />
              </div>
            </EGFormGroup>

            <EGFormGroup
              v-if="showNotificationDetailControls && notifyOnLabRunsEnabled"
              name="NotifyOnLabRunsAdditionalEmailsInput"
              eager-validation
            >
              <label :for="notifyLabRunsAdditionalEmailsInputId" class="mb-1 block text-sm text-black">
                Also send to (optional)
              </label>
              <EGInput
                :id="notifyLabRunsAdditionalEmailsInputId"
                v-model="notifyOnLabRunsAdditionalEmailsInput"
                placeholder="team-distro@example.com, oncall@example.com"
                :disabled="runNotificationPreferencesDisabled"
              />
              <p v-if="additionalEmailsError" class="text-alert-danger-dark mt-1 text-xs font-medium">
                {{ additionalEmailsError }}
              </p>
              <p v-else class="text-muted mt-1 text-xs">
                Up to 10 addresses, separated by commas. They get the same emails as you.
              </p>
            </EGFormGroup>
          </template>
        </template>
      </EGCollapsibleSection>
    </div>

    <!-- Form Buttons: Create Mode -->
    <div
      v-if="isCreateMode"
      class="border-stroke-light sticky bottom-0 z-10 mt-6 flex items-center justify-between gap-4 rounded-2xl border bg-white px-6 py-4"
    >
      <p class="text-alert-danger-dark text-sm" role="status" aria-live="polite">{{ createFooterMessage }}</p>
      <div class="flex shrink-0 gap-2">
        <EGButton
          :size="ButtonSizeEnum.enum.sm"
          :variant="ButtonVariantEnum.enum.secondary"
          u-button-type="button"
          :disabled="useUiStore().anyRequestPending(['createLab', 'updateLab'])"
          label="Cancel"
          name="cancel"
          @click="$router.push('/labs')"
        />
        <EGButton
          :loading="isSubmittingFormData"
          :size="ButtonSizeEnum.enum.sm"
          u-button-type="submit"
          label="Create lab"
        />
      </div>
    </div>

    <!-- Form Buttons: Edit Mode -->
    <div
      v-if="formMode === LabDetailsFormModeEnum.enum.Edit"
      class="border-stroke-light sticky bottom-0 z-10 mt-6 flex items-center justify-between gap-4 rounded-2xl border bg-white px-6 py-4"
    >
      <p v-if="hasUnsavedChanges && bucketSaveState === 'blocked'" class="text-alert-caution-text text-sm">
        Save needs a default S3 bucket this lab can access.
        <button type="button" class="font-medium underline" @click="revealDefaultBucketField">Review Storage</button>
      </p>
      <p v-else-if="hasUnsavedChanges" class="text-muted text-sm">You have unsaved changes</p>
      <span v-else />
      <div class="flex shrink-0 gap-2">
        <EGButton
          :size="ButtonSizeEnum.enum.sm"
          :variant="ButtonVariantEnum.enum.secondary"
          u-button-type="button"
          :disabled="isSubmittingFormData"
          label="Cancel"
          name="cancel"
          @click="handleCancelEdit"
        />
        <EGButton
          :disabled="!canSubmit || !isS3BucketValidForSubmit || isLoadingRetentionPreview"
          :loading="isSubmittingFormData || isLoadingRetentionPreview"
          :size="ButtonSizeEnum.enum.sm"
          u-button-type="submit"
          label="Save changes"
        />
      </div>
    </div>
  </UForm>

  <EGDialog
    action-label="Send logs to the AI"
    :action-variant="ButtonVariantEnum.enum.primary"
    @action-triggered="confirmLogEnrichment"
    primary-message="Include run logs?"
    title-tag="h4"
    :secondary-message="logEnrichmentWarning"
    v-model="isLogEnrichmentDialogOpen"
  />
</template>
