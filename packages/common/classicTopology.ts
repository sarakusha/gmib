import type { ClassicCardTarget } from './classicReceivingCard';

export type ClassicTopologyTarget = ClassicCardTarget;

export type ClassicTopologySummary = {
  screens: {
    width: number;
    height: number;
    offset?: { x: number; y: number };
    cards: number;
    ports: number[];
  }[];
  targets: ClassicTopologyTarget[];
};

export type ClassicTopologyState = {
  current: ClassicTopologySummary;
  /** Opaque identifier of the read layout and its available rollback, since 5.8.1. */
  revision?: string;
  backupAvailable: boolean;
  warning?: string;
  canWriteTopology?: boolean;
};

export type ClassicTopologyInspection = {
  target: ClassicTopologySummary;
  /** Revision of the controller against which this SCR was checked. */
  sourceRevision?: string;
  warnings: string[];
  canApply?: boolean;
};
