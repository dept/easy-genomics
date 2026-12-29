import {
  buildAiFailureAnalysisBadge,
  showsAiFailureAnalysisProviderHint,
} from '../../../src/app/utils/lab-settings-ai-failure-analysis';

describe('buildAiFailureAnalysisBadge', () => {
  it('reads On when the switch is on and a HealthOmics provider is set', () => {
    expect(buildAiFailureAnalysisBadge({ FailureAnalysisEnabled: true, HealthOmicsLlmProvider: 'bedrock' })).toEqual({
      label: 'On',
      tone: 'positive',
    });
  });

  it('reads On when only a Seqera provider is set', () => {
    expect(buildAiFailureAnalysisBadge({ FailureAnalysisEnabled: true, SeqeraLlmProvider: 'openai' })).toEqual({
      label: 'On',
      tone: 'positive',
    });
  });

  it('reads On for a lab that never set the switch, when a provider is set', () => {
    expect(buildAiFailureAnalysisBadge({ HealthOmicsLlmProvider: 'anthropic' })).toEqual({
      label: 'On',
      tone: 'positive',
    });
  });

  it('reads Off when the switch is off, even with a provider', () => {
    expect(buildAiFailureAnalysisBadge({ FailureAnalysisEnabled: false, HealthOmicsLlmProvider: 'bedrock' })).toEqual({
      label: 'Off',
      tone: 'neutral',
    });
  });

  it('reads Off when the switch is off and no provider is set', () => {
    expect(buildAiFailureAnalysisBadge({ FailureAnalysisEnabled: false })).toEqual({ label: 'Off', tone: 'neutral' });
  });

  it('names the missing provider when the switch is on and no provider is set', () => {
    expect(buildAiFailureAnalysisBadge({ FailureAnalysisEnabled: true })).toEqual({
      label: 'Off — no provider',
      tone: 'neutral',
    });
  });

  it('treats an empty or null provider as no provider', () => {
    expect(
      buildAiFailureAnalysisBadge({ FailureAnalysisEnabled: true, HealthOmicsLlmProvider: '', SeqeraLlmProvider: null })
        .label,
    ).toBe('Off — no provider');
  });
});

describe('showsAiFailureAnalysisProviderHint', () => {
  it('shows the hint when the switch is on, no provider is set and HealthOmics is enabled', () => {
    expect(showsAiFailureAnalysisProviderHint({ FailureAnalysisEnabled: true, AwsHealthOmicsEnabled: true })).toBe(
      true,
    );
  });

  it('shows the hint when only Seqera is enabled', () => {
    expect(showsAiFailureAnalysisProviderHint({ FailureAnalysisEnabled: true, NextFlowTowerEnabled: true })).toBe(true);
  });

  it('hides the hint when no integration is enabled', () => {
    expect(showsAiFailureAnalysisProviderHint({ FailureAnalysisEnabled: true })).toBe(false);
  });

  it('hides the hint when a provider is set', () => {
    expect(
      showsAiFailureAnalysisProviderHint({
        FailureAnalysisEnabled: true,
        AwsHealthOmicsEnabled: true,
        HealthOmicsLlmProvider: 'bedrock',
      }),
    ).toBe(false);
  });

  it('hides the hint when the switch is off', () => {
    expect(showsAiFailureAnalysisProviderHint({ FailureAnalysisEnabled: false, AwsHealthOmicsEnabled: true })).toBe(
      false,
    );
  });
});
