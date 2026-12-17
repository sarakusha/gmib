/** Zero-based physical address of a single receiving card. */
export interface ClassicCardTarget {
  sender: number;
  port: number;
  receivingCard: number;
}

export const classicCardKey = ({ sender, port, receivingCard }: ClassicCardTarget) =>
  `${sender}/${port}/${receivingCard}`;

export interface ClassicCardFlashOperation {
  kind: 'store' | 'erase';
  register: string;
  address: number;
  /** Zero-based index of the RCCB record containing the command. */
  record: number;
  /** First byte of the command argument in hexadecimal. */
  value: string;
}

export interface ClassicCardInspection {
  format: 'rcfgx' | 'ncp' | 'oscfg';
  cabinets: {
    index: number;
    name: string;
    model?: string;
    /** OSCFG profiles can only be restored to addresses recorded in the archive. */
    targets?: ClassicCardTarget[];
    /** Numeric receiver model for NCP, or null if the package does not identify it. */
    modelId?: number | null;
    parameterCount: number;
    flashOperations?: ClassicCardFlashOperation[];
  }[];
}

export interface ClassicCardApplyResult {
  message: string;
  saveToken?: string;
}

export type ClassicCardProgress = {
  phase: 'read' | 'check' | 'write' | 'save';
  card: number;
  total: number;
  percent: number;
};
