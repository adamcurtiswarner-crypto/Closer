import type { ScaleConfig } from '@/types';

// Locked v1 defaults — mirrors the backend contract for scale_config.
export const DEFAULT_SCALE_CONFIG: ScaleConfig = {
  min: 1,
  max: 10,
  lowThreshold: 4,
  highThreshold: 9,
  divergenceGap: 4,
  minLabel: 'Struggling',
  maxLabel: 'Thriving',
};

/** Firestore snake_case scale_config → app camelCase. */
export function mapScaleConfig(
  raw: Record<string, any> | null | undefined
): ScaleConfig | null {
  if (!raw) return null;
  return {
    min: typeof raw.min === 'number' ? raw.min : DEFAULT_SCALE_CONFIG.min,
    max: typeof raw.max === 'number' ? raw.max : DEFAULT_SCALE_CONFIG.max,
    lowThreshold:
      typeof raw.low_threshold === 'number'
        ? raw.low_threshold
        : DEFAULT_SCALE_CONFIG.lowThreshold,
    highThreshold:
      typeof raw.high_threshold === 'number'
        ? raw.high_threshold
        : DEFAULT_SCALE_CONFIG.highThreshold,
    divergenceGap:
      typeof raw.divergence_gap === 'number'
        ? raw.divergence_gap
        : DEFAULT_SCALE_CONFIG.divergenceGap,
    minLabel: raw.min_label || DEFAULT_SCALE_CONFIG.minLabel,
    maxLabel: raw.max_label || DEFAULT_SCALE_CONFIG.maxLabel,
  };
}

/** A score is valid when it is a whole number within [min, max]. */
export function isValidScore(
  score: number,
  min: number = DEFAULT_SCALE_CONFIG.min,
  max: number = DEFAULT_SCALE_CONFIG.max
): boolean {
  return Number.isInteger(score) && score >= min && score <= max;
}

/**
 * A "middle" outcome triggers no follow-up branch: not both high (deepener),
 * no low score (repair), and no wide gap (divergence). The reveal shows a
 * light optional line instead.
 */
export function isMiddleScaleOutcome(
  scoreA: number | null | undefined,
  scoreB: number | null | undefined,
  config: ScaleConfig | null
): boolean {
  if (scoreA == null || scoreB == null) return false;
  const cfg = config ?? DEFAULT_SCALE_CONFIG;
  const bothHigh = scoreA >= cfg.highThreshold && scoreB >= cfg.highThreshold;
  const anyLow = Math.min(scoreA, scoreB) <= cfg.lowThreshold;
  const divergent = Math.abs(scoreA - scoreB) >= cfg.divergenceGap;
  return !bothHigh && !anyLow && !divergent;
}
