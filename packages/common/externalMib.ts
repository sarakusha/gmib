export interface ExternalMib {
  name: string;
  data: unknown;
}

export interface ExternalMibInfo {
  name: string;
  deviceType: number;
  version?: string;
  builtIn: boolean;
}
