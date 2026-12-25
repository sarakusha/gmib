import { NovastarSelector } from '/@common/helpers';

export const initialSelectors = () =>
  new Set([NovastarSelector.Temperature, NovastarSelector.Voltage, NovastarSelector.Model]);

// PropertySelectorDialog uses both directions of the numeric enum.
const labels = [
  [NovastarSelector.Temperature, 'Температура'],
  [NovastarSelector.Voltage, 'Напряжение'],
  [NovastarSelector.MCU_Version, 'Версия MCU'],
  [NovastarSelector.FPGA_Version, 'Версия FPGA'],
  [NovastarSelector.Model, 'Модель'],
] as const;

function properties(includeModel: boolean) {
  const result: Record<string, number | string> = {};
  for (const [key, label] of labels) {
    if (!includeModel && key === NovastarSelector.Model) continue;
    result[key] = label;
    result[label] = key;
  }
  return result;
}

export const telemetryProperties = properties(true);
export const legacyTelemetryProperties = properties(false);
