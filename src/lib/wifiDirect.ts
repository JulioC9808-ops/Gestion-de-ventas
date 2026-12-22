import { registerPlugin } from '@capacitor/core';

interface WiFiDirectPluginInterface {
  startShare(options: { token: string; payload: string }): Promise<{ port: number; ssid?: string; pass?: string; address?: string }>;
  stopShare(): Promise<void>;
  receiveShare(options: { token: string; port: number; ssid?: string; pass?: string; address?: string }): Promise<{ payload: string }>;
  cancelReceive(): Promise<void>;
}

export const WiFiDirect = registerPlugin<WiFiDirectPluginInterface>('WiFiDirect');

export const WD_QR_PREFIX = 'GVWD:';

export interface WDQr {
  token: string;
  port: number;
  ssid?: string;
  pass?: string; address?: string;
}

/** QR estilo Zapya: token|puerto|nombreRed|clave (los dos últimos son opcionales). */
export function buildWDQr(token: string, port: number, ssid = '', pass = '', address = ''): string {
  const parts = [token, String(port)];
  if (ssid && pass) parts.push(encodeURIComponent(ssid), encodeURIComponent(pass), encodeURIComponent(address));
  return `${WD_QR_PREFIX}${parts.join('|')}`;
}

export function parseWDQr(raw: string): WDQr | null {
  if (!raw.startsWith(WD_QR_PREFIX)) return null;
  const [token, portStr, ssid, pass, address] = raw.slice(WD_QR_PREFIX.length).split('|');
  const port = Number(portStr);
  if (!token || !Number.isFinite(port) || !Number.isInteger(port) || port <= 0 || port > 65535) return null;
  const out: WDQr = { token, port };
  try {
    if (ssid && pass) {
      out.ssid = decodeURIComponent(ssid);
      out.pass = decodeURIComponent(pass);
      if (address) out.address = decodeURIComponent(address);
    }
  } catch {
    // QR sin datos de red: se usará búsqueda de dispositivos
  }
  return out;
}

/** Mensaje claro si el Wi-Fi estaba apagado. */
export function isWifiOffError(e: unknown): boolean {
  return e instanceof Error && e.message.includes('WIFI_OFF');
}
