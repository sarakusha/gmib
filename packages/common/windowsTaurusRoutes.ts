export type WindowsTaurusAdapter = {
  /** USB parent identity, never an adapter alias or interface index. */
  deviceId: string;
  serialNumber: string;
  interfaceAlias: string;
  interfaceIndex: number;
  interfaceGuid: string;
  defaultRoutes: Array<{ nextHop: string; metric: number; table?: string }>;
  /** Linux only. Local route lookup for public IPv4 destinations, without sending traffic. */
  selectedForInternet?: boolean;
  dnsServers: string[];
  confirmedTaurus?: boolean;
  protection: 'enabled' | 'missing' | 'unknown';
  autoEnabled?: boolean;
  automaticSupported?: boolean;
};

export type WindowsTaurusRouteStatus = {
  supported: boolean;
  elevated: boolean;
  adapters: WindowsTaurusAdapter[];
  /** Local USB paths, independent of default-route warnings or repair support. */
  usbConnections?: Array<{ serialNumber: string; address: string }>;
  platform: 'win32' | 'linux' | 'unsupported';
  /** Another interface has a usable IPv4 default route, regardless of internet reachability. */
  hasOtherDefaultRoute?: boolean;
  diagnostic?: string;
  routeInspectionComplete?: boolean;
};
