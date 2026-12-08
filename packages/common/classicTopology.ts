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
  backupAvailable: boolean;
  warning?: string;
  canWriteTopology?: boolean;
};

export type ClassicTopologyInspection = {
  target: ClassicTopologySummary;
  warnings: string[];
  canApply?: boolean;
};
