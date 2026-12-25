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
  const stored: StoredScreenHealth = { aggregations, maxBrightness };
  if (screen.timestamp !== undefined) stored.timestamp = screen.timestamp;
  if (aggregations.every(Number.isInteger)) return stored;
  // Older versions clear the entire local config if any aggregation is fractional.
  const [maximum, average, median] = aggregations;
  return {
    ...stored,
    aggregations: [Math.round(maximum), Math.round(average), Math.round(median)],
    preciseAggregations: aggregations,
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

// NiBUS has one timestamp for the whole message. Never present an older reading as current.
export const getBroadcastHealth = (health: StoredHealth): Health => ({
  timestamp: health.timestamp,
  screens: Object.fromEntries(
    Object.entries(health.screens ?? {})
      .filter(
        ([, screen]) => screen.timestamp === undefined || screen.timestamp === health.timestamp,
      )
      .map(([id, stored]) => {
        const { timestamp, ...screen } = decodeScreen(stored);
        return [id, screen];
      }),
  ),
});
