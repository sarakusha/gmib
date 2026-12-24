import type { Aggregations, Health, ScreenHealth } from '/@common/helpers';

type StoredScreenHealth = ScreenHealth & { preciseAggregations?: Aggregations };
export type StoredHealth = Omit<Health, 'screens'> & {
  screens: Record<string, StoredScreenHealth>;
};

const encodeScreen = (screen: ScreenHealth): StoredScreenHealth => {
  if (!screen || typeof screen !== 'object' || Array.isArray(screen)) {
    throw new TypeError('Invalid screen health');
  }
  const { aggregations, maxBrightness } = screen;
  if (
    !Array.isArray(aggregations) ||
    aggregations.length !== 3 ||
    !aggregations.every(Number.isFinite)
  ) {
    throw new TypeError('Invalid temperature aggregations');
  }
  if (aggregations.every(Number.isInteger)) return { aggregations, maxBrightness };
  // Older versions clear the entire local config if any aggregation is fractional.
  const [maximum, average, median] = aggregations;
  return {
    aggregations: [Math.round(maximum), Math.round(average), Math.round(median)],
    preciseAggregations: aggregations,
    maxBrightness,
  };
};

const decodeScreen = ({ preciseAggregations, ...screen }: StoredScreenHealth): ScreenHealth => {
  if (preciseAggregations?.every((value, i) => Math.round(value) === screen.aggregations?.[i])) {
    return { ...screen, aggregations: preciseAggregations };
  }
  return screen;
};

export const encodeStoredHealth = (health: Health): StoredHealth => {
  if (!health.screens || typeof health.screens !== 'object' || Array.isArray(health.screens)) {
    throw new TypeError('Invalid health screens');
  }
  return {
    ...health,
    screens: Object.fromEntries(
      Object.entries(health.screens).map(([id, screen]) => [id, encodeScreen(screen)]),
    ),
  };
};

export const decodeStoredHealth = (health: StoredHealth): Health => ({
  ...health,
  screens: Object.fromEntries(
    Object.entries(health.screens ?? {}).map(([id, screen]) => [id, decodeScreen(screen)]),
  ),
});
