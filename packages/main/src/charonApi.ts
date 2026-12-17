import { isDeepStrictEqual } from 'node:util';
import type { Router } from 'express';

import { type CharonChanges, isCharonAddress } from '/@common/charon';
import { type CharonMaster, localAddresses } from './charonMaster';

function validChanges(body: Partial<CharonChanges> | undefined): body is CharonChanges {
  const local = localAddresses();
  if (
    !Array.isArray(body?.remove) ||
    !Array.isArray(body.upsert) ||
    !body.remove.every(isCharonAddress) ||
    !body.upsert.every(
      item =>
        isCharonAddress(item?.address) &&
        !local.has(item.address) &&
        typeof item.remember === 'boolean',
    )
  )
    return false;
  const addresses = [...body.remove, ...body.upsert.map(item => item.address)];
  return new Set(addresses).size === addresses.length;
}

export function mountCharonApi(
  api: Router,
  charon: CharonMaster,
  saved: readonly string[],
  save: (addresses: string[]) => void,
): void {
  let manual = new Map(saved.filter(isCharonAddress).map(address => [address, true]));
  charon.setManual(manual);

  api.get('/charon', (_req, res) => {
    res.set('Cache-Control', 'no-store').json(charon.list());
  });
  api.put('/charon', (req, res) => {
    const changes: Partial<CharonChanges> | undefined = req.body;
    if (!validChanges(changes)) {
      res.status(400).json({
        message: 'Укажите разные IPv4-адреса шлюзов Charon. Адрес самого GMIB использовать нельзя.',
      });
      return;
    }
    const { upsert, remove } = changes;
    const next = new Map(manual);
    for (const address of remove) next.delete(address);
    for (const { address, remember } of upsert) next.set(address, remember);
    const remembered = (entries: Map<string, boolean>) =>
      [...entries.keys()].filter(address => entries.get(address));
    const persisted = remembered(next);
    if (!isDeepStrictEqual(persisted, remembered(manual))) save(persisted);
    manual = next;
    charon.setManual(manual);
    res.json(charon.list());
  });
}
