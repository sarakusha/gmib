import { isIPv4 } from 'node:net';
import os, { type NetworkInterfaceInfo } from 'node:os';

import type { RemoteService } from './bonjour';

type NetworkInterfaces = NodeJS.Dict<NetworkInterfaceInfo[]>;

type AddressRecord = {
  type: string;
  data: unknown;
};

// Across subnets the packet sender can be an mDNS reflector. Prefer the
// sending interface only if it belongs to the advertised host.
export function getServiceHosts({ addresses, referer }: RemoteService): string[] {
  const advertised = new Set(addresses.filter(isIPv4));
  if (!advertised.size) return [referer.address];
  if (advertised.delete(referer.address)) return [referer.address, ...advertised];
  return [...advertised];
}

export const selectMdnsInterfaces = (
  interfaces: NetworkInterfaces = os.networkInterfaces(),
): string[] =>
  Array.from(
    new Set(
      Object.values(interfaces)
        .flatMap(entries => entries ?? [])
        .filter(info => info.family === 'IPv4' && !info.internal)
        .map(info => info.address),
    ),
  );

export const getBonjourInterfaces = (): string[] =>
  process.platform === 'win32' || process.platform === 'darwin' ? selectMdnsInterfaces() : [];

export const selectBonjourAddressRecords = <Record extends AddressRecord>(
  records: Record[],
  address: string,
): Record[] =>
  records.filter(
    record => record.type !== 'AAAA' && (record.type !== 'A' || String(record.data) === address),
  );
