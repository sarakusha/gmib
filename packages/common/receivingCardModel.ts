import { getReceivingCardModels } from '@novastar/native/ReceivingCardModels';

const modelCode = (modelId: number) => `0x${modelId.toString(16).toUpperCase().padStart(4, '0')}`;

export function describeReceivingCardModel(modelId: number, hardwareId?: number) {
  const names = getReceivingCardModels(modelId, hardwareId);
  const code = modelCode(modelId);
  const label = names.join(' / ') || code;
  return { label, title: names.length ? `${label} (${code})` : code };
}

export function formatReceivingCardModel(modelId: number, hardwareId?: number): string {
  return describeReceivingCardModel(modelId, hardwareId).title;
}

export function formatNcpCardModel(modelId?: number | null, fileName?: string): string {
  const name = fileName?.trim();
  if (modelId == null) return name || '';
  if (!name) return formatReceivingCardModel(modelId);

  const names = getReceivingCardModels(modelId);
  const normalize = (value: string) => value.replace(/\s/g, '').toUpperCase();
  if (!names.length || names.some(candidate => normalize(candidate) === normalize(name)))
    return `${name} (${modelCode(modelId)})`;
  return `${name} · ${formatReceivingCardModel(modelId)}`;
}
