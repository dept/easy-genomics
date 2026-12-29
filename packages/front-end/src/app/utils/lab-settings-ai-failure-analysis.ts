export interface AiFailureAnalysisSettings {
  FailureAnalysisEnabled?: boolean;
  HealthOmicsLlmProvider?: string | null;
  SeqeraLlmProvider?: string | null;
  AwsHealthOmicsEnabled?: boolean;
  NextFlowTowerEnabled?: boolean;
}

// `!== false` mirrors the back end: an unset field means enabled, no data migration needed.
function isSwitchOnWithoutProvider(settings: AiFailureAnalysisSettings): boolean {
  const switchOn = settings.FailureAnalysisEnabled !== false;
  const providerSet = !!settings.HealthOmicsLlmProvider || !!settings.SeqeraLlmProvider;
  return switchOn && !providerSet;
}

export function buildAiFailureAnalysisBadge(settings: AiFailureAnalysisSettings): {
  label: string;
  tone: 'positive' | 'neutral';
} {
  if (settings.FailureAnalysisEnabled === false) {
    return { label: 'Off', tone: 'neutral' };
  }
  if (isSwitchOnWithoutProvider(settings)) {
    return { label: 'Off — no provider', tone: 'neutral' };
  }
  return { label: 'On', tone: 'positive' };
}

export function showsAiFailureAnalysisProviderHint(settings: AiFailureAnalysisSettings): boolean {
  return isSwitchOnWithoutProvider(settings) && (!!settings.AwsHealthOmicsEnabled || !!settings.NextFlowTowerEnabled);
}
