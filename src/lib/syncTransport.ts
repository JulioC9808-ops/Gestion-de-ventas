import LZString from 'lz-string';
import type { BackupPayload } from '@/lib/backup';
import type { ShiftReport } from '@/types';
import { WiFiDirect, buildWDQr, parseWDQr, isWifiOffError } from './wifiDirect';
import { Capacitor } from '@capacitor/core';

/**
 * Qué licencia recibe el empleado al escanear:
 * - h24: 24 horas desde que escanea.
 * - admin: la misma expiración que tiene el admin (37 días o permanente).
 * - permanent: permanente (el admin lo autorizó explícitamente).
 */
export interface EmployeeLicenseGrant {
  mode: 'h24' | 'admin' | 'permanent';
  /** Expiración del admin (epoch ms) o null si es permanente. Solo mode 'admin'. */
  expiresAt?: number | null;
  /** Cuándo se generó el QR (para rechazar QR viejos reciclados en modo h24). */
  issuedAt: number;
}

export interface EmployeeSyncPackage {
  v: 3;
  account: {
    u: string;
    p: string;
    n: string;
    r: 'employee';
    s?: number;
    h?: string | null;
  };
  /** Opcional por compatibilidad: QRs v2 no lo traen (se interpreta como 24 h). */
  license?: EmployeeLicenseGrant;
  backup: BackupPayload;
}

export interface AdminSyncPackage {
  v: 1;
  role: 'admin';
  timestamp: string;
  backup: BackupPayload;
}

const DIRECT_PREFIX = 'GVBACKUP:';
const WIFI_PREFIX = 'GVSYNC:';
const SHIFT_DIRECT_PREFIX = 'GVSHIFTBACKUP:';
const SHIFT_WIFI_PREFIX = 'GVSHIFTSYNC:';
const ADMIN_DIRECT_PREFIX = 'GVADMINBACKUP:';
const ADMIN_WIFI_PREFIX = 'GVADMINSYNC:';

function isAndroidNative(): boolean {
  try {
    return Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';
  } catch {
    return false;
  }
}

type LocalSyncPlugin = {
  start: (options: { payload: string }) => Promise<{ url: string }>;
  stop: () => Promise<void>;
};

function getLocalSync(): LocalSyncPlugin | undefined {
  return window.Capacitor?.Plugins?.LocalSync as LocalSyncPlugin | undefined;
}

/** Android: intenta Wi-Fi Direct (estilo Zapya). Devuelve el QR o null si no se pudo. */
async function tryWiFiDirectShare(payload: string): Promise<string | null> {
  try {
    const token = randomToken();
    const { port, ssid, pass, address } = await WiFiDirect.startShare({ token, payload });
    return buildWDQr(token, port, ssid, pass, address);
  } catch (e) {
    if (isWifiOffError(e)) throw new Error('Activa el Wi-Fi y vuelve a tocar el botón.');
    if ((e as { code?: string })?.code === 'UNSUPPORTED' || /not implemented|not available/i.test(String(e))) return null;
    throw e;
  }
}

async function receiveWD(raw: string): Promise<string | null> {
  const wd = parseWDQr(raw);
  if (!wd) return null;
  try {
    const { payload } = await WiFiDirect.receiveShare(wd);
    return payload;
  } catch (e) {
    if (isWifiOffError(e)) throw new Error('Activa el Wi-Fi y vuelve a escanear el código.');
    throw e;
  }
}

/** Cancelar desde el lector libera la conexión nativa pendiente. */
export async function cancelSyncReceive(): Promise<void> {
  if (!isAndroidNative()) return;
  try { await WiFiDirect.cancelReceive(); } catch { /* El lector ya puede haberse cerrado. */ }
}

function randomToken(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch {
    // fallback
  }
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

export function encodeEmployeePackage(data: EmployeeSyncPackage): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify(data));
}

export function decodeEmployeePackage(encoded: string): EmployeeSyncPackage | null {
  try {
    const json = LZString.decompressFromEncodedURIComponent(encoded);
    if (!json) return null;
    const parsed = JSON.parse(json) as EmployeeSyncPackage;
    const v = (parsed as { v?: number })?.v;
    const isV2orV3 = v === 2 || v === 3;
    if (!isV2orV3 || parsed.account?.r !== 'employee' || !parsed.backup || !Array.isArray(parsed.backup.products)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function startEmployeeShare(data: EmployeeSyncPackage, useLocalNetwork = false): Promise<string> {
  const payload = encodeEmployeePackage(data);

  // Android: WiFi Direct primero (sin router ni red previa); si falla, Wi-Fi local.
  if (isAndroidNative() && !useLocalNetwork) {
    const qr = await tryWiFiDirectShare(payload);
    if (qr) return qr;
    const localSync = getLocalSync();
    if (localSync) {
      const result = await localSync.start({ payload });
      return `${WIFI_PREFIX}${result.url}`;
    }
    if (payload.length > 2400) {
      throw new Error('Abre la aplicación instalada para compartir respaldos grandes.');
    }
    return `${DIRECT_PREFIX}${payload}`;
  }

  // PC (Electron): servidor local en la misma red.
  if (window.desktopBridge?.startSyncServer) {
    return `${WIFI_PREFIX}${await window.desktopBridge.startSyncServer(payload)}`;
  }
  const localSync = getLocalSync();
  if (localSync) {
    const result = await localSync.start({ payload });
    return `${WIFI_PREFIX}${result.url}`;
  }
  // Navegador de prueba: solo respaldos pequeños.
  if (payload.length > 2400) {
    throw new Error('Abre la aplicación instalada para compartir respaldos grandes por Wi-Fi.');
  }
  return `${DIRECT_PREFIX}${payload}`;
}

export async function stopEmployeeShare(): Promise<void> {
  try {
    await WiFiDirect.stopShare();
  } catch {
    // ignore
  }
  if (window.desktopBridge?.stopSyncServer) {
    await window.desktopBridge.stopSyncServer();
    return;
  }
  try {
    await getLocalSync()?.stop();
  } catch {
    // ignore
  }
}

export async function receiveEmployeeShare(raw: string): Promise<EmployeeSyncPackage | null> {
  if (raw.startsWith(DIRECT_PREFIX)) {
    return decodeEmployeePackage(raw.slice(DIRECT_PREFIX.length));
  }
  // WiFi Direct: el QR trae token|puerto del grupo del admin.
  const wdPayload = await receiveWD(raw);
  if (wdPayload !== null) return decodeEmployeePackage(wdPayload);
  if (!raw.startsWith(WIFI_PREFIX)) return null;
  const url = raw.slice(WIFI_PREFIX.length);
  if (!/^http:\/\/[^/]+\/sync\/[a-zA-Z0-9-]+$/.test(url)) return null;
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error('El dispositivo del jefe no respondió.');
  return decodeEmployeePackage(await response.text());
}

// ===== Cierre de turno: mismo mecanismo (comprimido + Wi-Fi si hace falta) =====
export function encodeShiftPackage(report: ShiftReport): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify(report));
}

export function decodeShiftPackage(encoded: string): ShiftReport | null {
  try {
    const json = LZString.decompressFromEncodedURIComponent(encoded);
    if (!json) return null;
    const report = JSON.parse(json) as ShiftReport;
    if (!report || typeof report.id !== 'string' || !report.id ||
        typeof report.employeeId !== 'string' || typeof report.employeeName !== 'string' ||
        !Array.isArray(report.items) || !Array.isArray(report.transfers) || !Array.isArray(report.vipSales) ||
        typeof report.totalSold !== 'number' || !Number.isFinite(report.totalSold)) return null;
    return report;
  } catch {
    return null;
  }
}

export async function startShiftShare(report: ShiftReport, useLocalNetwork = false): Promise<string> {
  const payload = encodeShiftPackage(report);
  if (isAndroidNative() && !useLocalNetwork) {
    const qr = await tryWiFiDirectShare(payload);
    if (qr) return qr;
  }
  if (window.desktopBridge?.startSyncServer) {
    return `${SHIFT_WIFI_PREFIX}${await window.desktopBridge.startSyncServer(payload)}`;
  }
  const localSync = getLocalSync();
  if (localSync) {
    const result = await localSync.start({ payload });
    return `${SHIFT_WIFI_PREFIX}${result.url}`;
  }
  if (payload.length > 2400) {
    throw new Error('Abre la aplicación instalada para sincronizar turnos grandes por Wi-Fi.');
  }
  return `${SHIFT_DIRECT_PREFIX}${payload}`;
}

export async function stopShiftShare(): Promise<void> {
  try {
    await WiFiDirect.stopShare();
  } catch {
    // ignore
  }
  if (window.desktopBridge?.stopSyncServer) {
    await window.desktopBridge.stopSyncServer();
    return;
  }
  try {
    await getLocalSync()?.stop();
  } catch {
    // ignore
  }
}

export async function receiveShiftShare(raw: string): Promise<ShiftReport | null> {
  if (raw.startsWith(SHIFT_DIRECT_PREFIX)) {
    return decodeShiftPackage(raw.slice(SHIFT_DIRECT_PREFIX.length));
  }
  const wdPayload = await receiveWD(raw);
  if (wdPayload !== null) return decodeShiftPackage(wdPayload);
  if (!raw.startsWith(SHIFT_WIFI_PREFIX)) return null;
  const url = raw.slice(SHIFT_WIFI_PREFIX.length);
  if (!/^http:\/\/[^/]+\/sync\/[a-zA-Z0-9-]+$/.test(url)) return null;
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error('El dispositivo del jefe no respondió.');
  return decodeShiftPackage(await response.text());
}

// ===== Sincronización entre Administradores (Admin ↔ Admin) =====
export function encodeAdminPackage(data: AdminSyncPackage): string {
  return LZString.compressToEncodedURIComponent(JSON.stringify(data));
}

export function decodeAdminPackage(encoded: string): AdminSyncPackage | null {
  try {
    const json = LZString.decompressFromEncodedURIComponent(encoded);
    if (!json) return null;
    const parsed = JSON.parse(json) as AdminSyncPackage;
    if (parsed?.role !== 'admin' || !parsed.backup || !Array.isArray(parsed.backup.products)) return null;
    return parsed;
  } catch {
    return null;
  }
}

export async function startAdminShare(data: AdminSyncPackage, useLocalNetwork = false): Promise<string> {
  const payload = encodeAdminPackage(data);

  if (isAndroidNative() && !useLocalNetwork) {
    const qr = await tryWiFiDirectShare(payload);
    if (qr) return qr;
    const localSync = getLocalSync();
    if (localSync) {
      const result = await localSync.start({ payload });
      return `${ADMIN_WIFI_PREFIX}${result.url}`;
    }
    return `${ADMIN_DIRECT_PREFIX}${payload}`;
  }

  if (window.desktopBridge?.startSyncServer) {
    return `${ADMIN_WIFI_PREFIX}${await window.desktopBridge.startSyncServer(payload)}`;
  }
  const localSync = getLocalSync();
  if (localSync) {
    const result = await localSync.start({ payload });
    return `${ADMIN_WIFI_PREFIX}${result.url}`;
  }
  return `${ADMIN_DIRECT_PREFIX}${payload}`;
}

export async function stopAdminShare(): Promise<void> {
  try {
    await WiFiDirect.stopShare();
  } catch {
    // ignore
  }
  if (window.desktopBridge?.stopSyncServer) {
    await window.desktopBridge.stopSyncServer();
    return;
  }
  try {
    await getLocalSync()?.stop();
  } catch {
    // ignore
  }
}

export async function receiveAdminShare(raw: string): Promise<AdminSyncPackage | null> {
  if (raw.startsWith(ADMIN_DIRECT_PREFIX)) {
    return decodeAdminPackage(raw.slice(ADMIN_DIRECT_PREFIX.length));
  }
  const wdPayload = await receiveWD(raw);
  if (wdPayload !== null) return decodeAdminPackage(wdPayload);
  if (!raw.startsWith(ADMIN_WIFI_PREFIX)) return null;
  const url = raw.slice(ADMIN_WIFI_PREFIX.length);
  if (!/^http:\/\/[^/]+\/sync\/[a-zA-Z0-9-]+$/.test(url)) return null;
  const response = await fetch(url, { cache: 'no-store' });
  if (!response.ok) throw new Error('El dispositivo del otro Administrador no respondió.');
  return decodeAdminPackage(await response.text());
}
