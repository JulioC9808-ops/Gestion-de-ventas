import { getAppVersion } from './platform';

export function redactCrashDetails(value: string) {
  return value.slice(0, 16000)
    .replace(/(password|passwordHint|license_key|licenseCode|token|authorization|secret)(["']?\s*[:=]\s*)("[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1$2[OCULTO]')
    .replace(/GVLIC-V1-[A-Z0-9-]+/gi, '[LICENCIA OCULTA]');
}

export function buildCrashReport(type: string, error: unknown, now = new Date()) {
  const details = error instanceof Error ? `${error.name}: ${error.message}\n${error.stack || ''}` : String(error);
  return {
    type: redactCrashDetails(type),
    details: redactCrashDetails(details),
    date: now.toISOString(),
    text: `GEVEN ${getAppVersion()}\nFecha y hora: ${now.toLocaleString('es-ES', { hour12: false })}\nTipo: ${redactCrashDetails(type)}\n${redactCrashDetails(details)}\nReporte este error al +53 51616816 o en la página web del programa.`,
  };
}

export function persistCrash(report: ReturnType<typeof buildCrashReport>) {
  const diagnostics = window.desktopBridge?.diagnostics;
  if (diagnostics) {
    void diagnostics.record(report.type, report.details).catch(() => { /* Evitar bucle de fallos de registro. */ });
    return;
  }
  try {
    const key = 'geven_crash_history';
    const existing = JSON.parse(localStorage.getItem(key) || '[]');
    localStorage.setItem(key, JSON.stringify([...(Array.isArray(existing) ? existing : []), report].slice(-50)));
  } catch { /* Mostrar el error incluso si no queda espacio. */ }
}