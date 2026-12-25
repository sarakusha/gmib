import type { Novastar } from '/@common/novastar';
import { isLocalUsbPath } from '/@common/novastar';
import type { Screen } from '/@common/video';

export function usbBrightnessRoutes(
  screens: Screen[],
  controllers: Novastar[],
  disableNet: boolean,
): Map<string, number[]> {
  const routes = new Map<string, number[]>();
  // Once an operator makes a selection, never fall back to another port,
  // even if all assigned controllers are currently disconnected.
  const bindings = new Map<string, number[]>();
  const automatic = disableNet && !screens.some(screen => screen.usbControllers !== undefined);
  const shared = automatic ? screens.map(screen => screen.id) : undefined;
  for (const { id, usbControllers } of screens) {
    for (const path of usbControllers ?? []) {
      const owners = bindings.get(path);
      if (owners) owners.push(id);
      else bindings.set(path, [id]);
    }
  }
  for (const { path, connected, isSerial, isBusy, screens: outputs } of controllers) {
    if (!isSerial || !isLocalUsbPath(path) || !connected || (isBusy && !outputs)) continue;
    const owners = shared ?? bindings.get(path);
    if (owners?.length) routes.set(path, owners);
  }
  return routes;
}
