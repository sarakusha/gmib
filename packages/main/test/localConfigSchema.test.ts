import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import Store from 'electron-store';
import { afterEach, describe, expect, it } from 'vitest';

import type { Health, LocalConfig } from '/@common/helpers';
import { decodeStoredHealth, encodeStoredHealth, getBroadcastHealth } from '../src/healthStorage';
import { localConfigSchema, type StoredLocalConfig } from '../src/localConfigSchema';

const directories: string[] = [];

const createDirectory = () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gmib-local-config-'));
  directories.push(cwd);
  return cwd;
};

afterEach(() => {
  directories
    .splice(0)
    .forEach(directory => fs.rmSync(directory, { recursive: true, force: true }));
});

describe('local configuration schema', () => {
  it.each(['damaged', null, []])(
    'preserves adjacent settings when the signed document is %j',
    signedLicense => {
      const cwd = createDirectory();
      fs.writeFileSync(
        path.join(cwd, 'gmib-local.json'),
        JSON.stringify({
          hosts: [{ address: '192.0.2.10', port: 9001 }],
          signedLicense,
        }),
      );

      const store = new Store<LocalConfig>({
        cwd,
        name: 'gmib-local',
        schema: localConfigSchema,
        clearInvalidConfig: true,
      });

      expect(store.get('hosts')).toEqual([{ address: '192.0.2.10', port: 9001 }]);
      expect(store.get('signedLicense')).toEqual(signedLicense);
    },
  );
});

describe('stored screen temperatures', () => {
  const open = (cwd: string) =>
    new Store<StoredLocalConfig>({ cwd, schema: localConfigSchema, clearInvalidConfig: true });

  // Keep the previous health schema independent of any changes to the current one.
  const openLegacy = (cwd: string) =>
    new Store<LocalConfig>({
      cwd,
      clearInvalidConfig: true,
      schema: {
        ...localConfigSchema,
        health: {
          type: 'object',
          properties: {
            screens: {
              type: 'object',
              additionalProperties: {
                type: 'object',
                properties: {
                  aggregations: {
                    type: 'array',
                    items: { type: 'integer' },
                    minItems: 3,
                    maxItems: 3,
                  },
                  maxBrightness: { type: 'integer' },
                },
              },
              default: {},
            },
            timestamp: { type: 'integer' },
          },
          default: {},
        },
      },
    });

  it('keeps exact readings and adjacent settings across a downgrade and upgrade', () => {
    const cwd = createDirectory();
    const store = open(cwd);
    const health: Health = {
      timestamp: 12345,
      screens: {
        1: { aggregations: [90.5, 90, 90], maxBrightness: 75, timestamp: 12345 },
        2: { aggregations: [90, 85, 85.5], maxBrightness: 0, timestamp: 12300 },
        3: { aggregations: [-3.2, -5, -5.1] },
        4: { aggregations: [80, 77, 75], timestamp: 12345 },
      },
    };
    const hosts = [{ address: '192.0.2.10', port: 9001 }];
    store.set('hosts', hosts);
    store.set('identifier', 'existing-host');
    store.set('health', encodeStoredHealth(health));

    const legacy = openLegacy(cwd);
    expect(legacy.get('hosts')).toEqual(hosts);
    expect(legacy.get('identifier')).toBe('existing-host');
    expect(legacy.get('health')).toMatchObject({
      timestamp: 12345,
      screens: {
        1: { aggregations: [91, 90, 90], maxBrightness: 75 },
        2: { aggregations: [90, 85, 86], maxBrightness: 0 },
        3: { aggregations: [-3, -5, -5] },
      },
    });
    expect(legacy.get('health').screens[4]).not.toHaveProperty('preciseAggregations');
    legacy.set('autostart', true);
    const reopened = open(cwd);
    expect(reopened.get('autostart')).toBe(true);
    expect(decodeStoredHealth(reopened.get('health'))).toStrictEqual(health);
  });

  it('only broadcasts current readings using the original single-timestamp format', () => {
    const stored = encodeStoredHealth({
      timestamp: 12345,
      screens: {
        1: { aggregations: [90.5, 91, 90.5], maxBrightness: 0, timestamp: 12345 },
        2: { aggregations: [80, 77, 75], maxBrightness: 70, timestamp: 12300 },
      },
    });
    expect(getBroadcastHealth(stored)).toStrictEqual({
      timestamp: 12345,
      screens: { 1: { aggregations: [90.5, 91, 90.5], maxBrightness: 0 } },
    });
    expect(stored.screens[2].timestamp).toBe(12300);
  });

  it('reads legacy snapshots and drops stale precision when a reading changes', () => {
    const cwd = createDirectory();
    const health: Health = {
      screens: { 1: { aggregations: [75, 74, 73], maxBrightness: 65 } },
      timestamp: 12345,
    };
    openLegacy(cwd).set('health', health);
    const store = open(cwd);
    expect(decodeStoredHealth(store.get('health'))).toStrictEqual(health);
    expect(getBroadcastHealth(store.get('health'))).toStrictEqual(health);
    const stored = store.get('health');
    stored.screens[1].preciseAggregations = [80.5, 74, 73];
    expect(decodeStoredHealth(stored)).toStrictEqual(health);
    expect(encodeStoredHealth(stored)).toStrictEqual(health);
  });

  it('does not coerce invalid temperature readings into numbers', () => {
    const invalid = { screens: { 1: { aggregations: ['90.5', 90, 90] } } };
    expect(() => encodeStoredHealth(invalid as unknown as Health)).toThrow(TypeError);
  });
});
