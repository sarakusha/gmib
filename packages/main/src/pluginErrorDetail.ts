import { sanitizeDiagnostic } from './networkError';

/** Use the failure reason, never an exception's stack, request or response body. */
export const pluginErrorDetail = (error: unknown): string => {
  const reason = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  const detail = sanitizeDiagnostic(
    reason
      .replace(/'(?:[A-Za-z]:[\\/]|\/|\\\\)[^']*'/g, "'…'")
      .replace(/\b(?:authorization|cookie|x-ni-signature):[^\r\n]*/gi, '[скрыто]'),
  ).trim();
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(code) && !detail.includes(code)) {
    return detail ? `${code}: ${detail}` : code;
  }
  return detail || 'Неизвестная ошибка';
};
