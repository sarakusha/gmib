// Ethernet II: destination MAC, source MAC, then the 16-bit EtherType.
export const MAC_LENGTH = 6;
export const ETHER_TYPE_OFFSET = 2 * MAC_LENGTH;
export const ETHERNET_HEADER_BYTES = ETHER_TYPE_OFFSET + 2;
export const EtherType = { IPv4: 0x0800, ARP: 0x0806 } as const;
