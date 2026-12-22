import type { ClassicEthernetCard } from '/@common/classicEthernet';
import type { ClassicCardTarget } from '/@common/classicReceivingCard';

export const addressLabel = (t: ClassicCardTarget) =>
  `Контроллер ${t.sender + 1}, порт ${t.port + 1}, карта ${t.receivingCard + 1}`;

export const statusText = {
  ok: 'На связи',
  timeout: 'Нет ответа',
  'negative-ack': 'Ошибка карты',
  'invalid-response': 'Неверный ответ',
};

export const count = ({ bitErrors }: ClassicEthernetCard) =>
  bitErrors?.outcome === 'ok' ? bitErrors.value : undefined;

export function counterLabel(card: ClassicEthernetCard, previous?: number) {
  const value = count(card);
  if (value === undefined) {
    if (card.status !== 'ok') return '—';
    if (card.bitErrors?.outcome === 'timeout') return 'Нет ответа';
    return 'Нет данных';
  }
  if (value === 65535) return '65 535 (предел)';
  return previous !== undefined && value > previous
    ? `${value} (+${value - previous})`
    : String(value);
}
