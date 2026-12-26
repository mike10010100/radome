import { describe, expect, it } from 'vitest';
import { computeModelSkillWeights } from '../src/providers/aiEnsemble';
import type { EnsembleModelKey } from '../src/types/radar';

const ALL_MODELS: EnsembleModelKey[] = ['wn2', 'euro-ifs', 'euro-aifs', 'gfs', 'icon', 'gem'];

describe('global 6-model ensemble lead-time skill weighting', () => {
  it('normalizes model weights to exactly 1.0 across any subset of present models', () => {
    const full = computeModelSkillWeights(0, 40.7, -74.0, ALL_MODELS);
    const fullSum = Object.values(full).reduce((acc, v) => acc + v, 0);
    expect(fullSum).toBeCloseTo(1.0, 6);

    const subset = computeModelSkillWeights(8, -33.86, 151.2, ['wn2', 'euro-ifs', 'euro-aifs']);
    const subsetSum = Object.values(subset).reduce((acc, v) => acc + v, 0);
    expect(subsetSum).toBeCloseTo(1.0, 6);
    expect(subset.icon).toBe(0);
    expect(subset.gfs).toBe(0);
  });

  it('shifts weight toward AI medium-range leaders (WeatherNext 2 + Euro AIFS) by Days 7–10', () => {
    const day1 = computeModelSkillWeights(0, -33.86, 151.2, ALL_MODELS);
    const day9 = computeModelSkillWeights(8, -33.86, 151.2, ALL_MODELS);

    const aiDay1 = day1.wn2 + day1['euro-aifs'];
    const aiDay9 = day9.wn2 + day9['euro-aifs'];
    expect(aiDay9).toBeGreaterThan(aiDay1 + 0.15);
    expect(day9.wn2).toBeGreaterThan(day9.gfs);
    expect(day9.wn2).toBeGreaterThan(day9.icon);
  });

  it('applies gentle Days 1–2 regional assimilation boosts that fade cleanly by Day 4', () => {
    const euDay1 = computeModelSkillWeights(0, 52.5, 13.4, ALL_MODELS);
    const naDay1 = computeModelSkillWeights(0, 41.8, -87.6, ALL_MODELS);
    const euDay5 = computeModelSkillWeights(4, 52.5, 13.4, ALL_MODELS);
    const naDay5 = computeModelSkillWeights(4, 41.8, -87.6, ALL_MODELS);

    expect(euDay1.icon).toBeGreaterThan(naDay1.icon);
    expect(naDay1.gfs).toBeGreaterThan(euDay1.gfs);
    expect(euDay5.icon).toBeCloseTo(naDay5.icon, 6);
    expect(euDay5.gfs).toBeCloseTo(naDay5.gfs, 6);
  });
});
