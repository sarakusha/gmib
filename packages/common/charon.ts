export type CharonEntry = {
  address: string;
  remember: boolean;
  status: 'waiting' | 'direct' | 'relay' | 'busy';
  owner?: string;
};

export type CharonList = { manual: CharonEntry[]; discovered: CharonEntry[] };
export type CharonChanges = {
  upsert: Pick<CharonEntry, 'address' | 'remember'>[];
  remove: string[];
};

/** Unicast IPv4 literals only. Never resolve a supplied name or accept a custom port. */
export function isCharonAddress(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 15) return false;
  const octets = value.split('.');
  const first = Number(octets[0]);
  return (
    octets.length === 4 &&
    first > 0 &&
    first !== 127 &&
    first < 224 &&
    octets.every(part => /^(0|[1-9]\d{0,2})$/.test(part) && Number(part) < 256)
  );
}
