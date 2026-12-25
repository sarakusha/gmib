import { nanoid } from 'nanoid';
import type { Schema } from 'electron-store';

import type { LocalConfig } from '/@common/helpers';
import type { StoredHealth } from './healthStorage';

export type StoredLocalConfig = Omit<LocalConfig, 'health'> & { health: StoredHealth };

export const localConfigSchema: Schema<StoredLocalConfig> = {
  charonAddresses: { type: 'array', items: { type: 'string' }, uniqueItems: true },
  hosts: {
    type: 'array',
    items: {
      type: 'object',
      properties: {
        port: { type: 'number' },
        address: { type: 'string' },
        name: { type: 'string' },
      },
      required: ['port', 'address'],
    },
    default: [],
  },
  autostart: { type: 'boolean', default: false },
  exactWindowPlacement: { type: 'boolean', default: false },
  linuxPreferSoftwareDecoding: { type: 'boolean', default: false },
  localGmibHidden: { type: 'boolean', default: false },
  kioskActivated: { type: 'boolean' },
  localPlayerTabs: {
    type: 'array',
    items: { type: 'integer' },
  },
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
              maxItems: 3,
              minItems: 3,
            },
            preciseAggregations: {
              type: 'array',
              items: { type: 'number' },
              maxItems: 3,
              minItems: 3,
            },
            maxBrightness: { type: 'integer' },
            timestamp: { type: 'integer' },
          },
        },
        default: {},
      },
      timestamp: { type: 'integer' },
    },
    default: {},
  },
  salt: { type: 'string' },
  verifier: { type: 'string' },
  remoteAuth: {
    type: 'object',
    properties: {
      salt: { type: 'string' },
      verifier: { type: 'string' },
      revision: { type: 'integer', minimum: 0 },
    },
    required: ['salt', 'verifier', 'revision'],
  },
  identifier: { type: 'string', default: nanoid(), readOnly: true },
  announce: { type: 'string' },
  iv: { type: 'string' },
  pritunlUserId: { type: 'string' },
  knock: { type: 'string' },
  autoUpdate: { type: 'boolean', default: false },
  playbackLogRetentionDays: { type: 'integer', minimum: 1, maximum: 365, default: 7 },
  taurusPasswords: {
    type: 'object',
    additionalProperties: { type: 'string' },
    default: {},
  },
  classicTopologyBackups: {
    type: 'object',
    additionalProperties: { type: 'string' },
    default: {},
  },
  taurusConfigurationBackups: {
    type: 'object',
    default: {},
  },
};
