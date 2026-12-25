import type { ReceivingCardDiagnostic } from '@novastar/screen';

type CardModel = { modelId: number; hardwareId?: number };
type Models = Map<string, CardModel>;

// For diagnostics only. Configuration and firmware writers always probe the current hardware.
const caches = new WeakMap<object, { layout: string; connectionId?: string; models: Models }>();

export function diagnosticCardModels(owner: object, layout: string, connectionId?: string): Models {
  const cached = caches.get(owner);
  if (cached?.layout === layout && cached.connectionId === connectionId) return cached.models;
  const models: Models = new Map();
  caches.set(owner, { layout, connectionId, models });
  return models;
}

export function invalidateCardModels(owner: object) {
  caches.delete(owner);
}

export function validModelId(id: number | undefined): id is number {
  return id !== undefined && Number.isInteger(id) && id > 0 && id < 0xffff;
}

export function rememberCardModel(
  models: Models,
  key: string,
  probe: ReceivingCardDiagnostic['model'],
): CardModel | undefined {
  if (probe?.outcome !== 'ok' || !validModelId(probe.value.modelId)) return undefined;
  const { modelId, hardwareId } = probe.value;
  // Show all matching variants for now, but retry a failed hardware-ID read next time.
  if (hardwareId && hardwareId.outcome !== 'ok') return { modelId };
  const model = hardwareId ? { modelId, hardwareId: hardwareId.value } : { modelId };
  models.set(key, model);
  return model;
}
