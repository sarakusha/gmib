import type { ClassicCardTarget } from './classicReceivingCard';

export type ClassicTopologyTarget = ClassicCardTarget;

export type ClassicCabinet = ClassicTopologyTarget & {
  x: number;
  y: number;
  width: number;
  height: number;
  input?: number;
};

export type ClassicTopologySummary = {
  screens: {
    width: number;
    height: number;
    offset?: { x: number; y: number };
    cards: number;
    cabinets?: ClassicCabinet[];
    ports: number[];
  }[];
  targets: ClassicTopologyTarget[];
};

export type ClassicTopologyState = {
  current: ClassicTopologySummary;
  /** Opaque identifier of the read layout and its available rollback, since 5.8.1. */
  revision?: string;
  backupAvailable: boolean;
  backup?: { createdAt?: number; layout: ClassicTopologySummary };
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
