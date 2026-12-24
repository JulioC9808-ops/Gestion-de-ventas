import { beforeEach, describe, expect, it, vi } from 'vitest';
import LZString from 'lz-string';
import type { ShiftReport } from '@/types';
import type { BackupPayload } from './backup';

const native = vi.hoisted(() => ({
  startShare: vi.fn(), stopShare: vi.fn(), receiveShare: vi.fn(),
  isNativePlatform: vi.fn(), getPlatform: vi.fn(),
}));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: native.isNativePlatform, getPlatform: native.getPlatform },
  registerPlugin: () => native,
}));
import { buildWDQr, parseWDQr } from './wifiDirect';
import {
  startEmployeeShare, receiveEmployeeShare, startAdminShare, receiveAdminShare,
  startShiftShare, receiveShiftShare, stopShiftShare, encodeShiftPackage,
  decodeShiftPackage, encodeEmployeePackage, type EmployeeSyncPackage,
} from './syncTransport';

const backup: BackupPayload = {
  v: 1, createdAt: '2026-11-10T03:24:00Z',
  products: [{ id: 'p1', name: 'Café', price: 20, costPrice: 10, category: 'Bebidas', unit: 'taza', inventoryQty: 100 }],
  stock: [{ productId: 'p1', quantity: 30, addedAt: '2026-11-10', addedBy: 'admin' }],
  movements: [], users: [], settings: { businessName: 'GEVEN Prueba' }, reports: [],
};
const report: ShiftReport = {
  id: 'r1', employeeId: 'e1', employeeName: 'Empleado de prueba', date: '2026-11-10', shift: 'night',
  items: [{ productId: 'p1', productName: 'Café', price: 20, quantitySold: 2, subtotal: 40 }],
  cashTotal: 40, cashBreakdown: { 20: 2 }, transfers: [], vipSales: [], totalSold: 40,
  salary: 0, salaryPercent: 0, status: 'balanced', difference: 0,
};
const employee: EmployeeSyncPackage = {
  v: 3, account: { u: 'prueba', p: 'test-only', n: 'Empleado de prueba', r: 'employee' },
  license: { mode: 'h24', issuedAt: 1794281040000 }, backup: { ...backup, reports: [report] },
};

beforeEach(() => {
  vi.resetAllMocks();
  native.isNativePlatform.mockReturnValue(true);
  native.getPlatform.mockReturnValue('android');
  native.startShare.mockResolvedValue({ port: 32500, ssid: 'DIRECT-GV-Prueba', pass: 'test-pass', address: 'aa:bb:cc:dd:ee:ff' });
  native.stopShare.mockResolvedValue(undefined);
  delete window.desktopBridge;
  delete window.Capacitor;
});

describe('QR de conexión local', () => {
  it('conserva nombre, clave, token, puerto y dirección sin incrustar el respaldo', () => {
    const qr = buildWDQr('token-de-prueba-1234', 32500, 'DIRECT-GV Café', 'clave|&%', 'aa:bb:cc:dd:ee:ff');
    expect(parseWDQr(qr)).toEqual({ token: 'token-de-prueba-1234', port: 32500, ssid: 'DIRECT-GV Café', pass: 'clave|&%', address: 'aa:bb:cc:dd:ee:ff' });
  });
  it('acepta el formato anterior y rechaza puertos y codificación inválidos', () => {
    expect(parseWDQr('GVWD:token|1234')).toEqual({ token: 'token', port: 1234 });
    for (const qr of ['GVWD:t|65536', 'GVWD:t|1.5', 'GVWD:t|0', 'GVWD:t|42|%xx|a', 'otro']) expect(parseWDQr(qr)).toBeNull();
  });
});

describe('transferencia directa Android', () => {
  it('envía cuenta, licencia de empleado, productos, stock y cierres en un único respaldo', async () => {
    const qr = await startEmployeeShare(employee);
    const sent = native.startShare.mock.calls[0][0];
    native.receiveShare.mockResolvedValue({ payload: sent.payload });
    expect(await receiveEmployeeShare(qr)).toEqual(employee);
    expect(native.receiveShare).toHaveBeenCalledWith(parseWDQr(qr));
    expect(qr.length).toBeLessThan(300);
  });
  it('envía y recibe el cierre por el mismo transporte sin requerir red compartida', async () => {
    const qr = await startShiftShare(report);
    const sent = native.startShare.mock.calls[0][0];
    native.receiveShare.mockResolvedValue({ payload: sent.payload });
    expect(await receiveShiftShare(qr)).toEqual(report);
    await stopShiftShare();
    expect(native.stopShare).toHaveBeenCalledOnce();
  });
  it('transfiere el respaldo entre admins conservando su contenido', async () => {
    const admin = { v: 1 as const, role: 'admin' as const, timestamp: '2026-11-10', backup: employee.backup };
    const qr = await startAdminShare(admin);
    native.receiveShare.mockResolvedValue({ payload: native.startShare.mock.calls[0][0].payload });
    expect(await receiveAdminShare(qr)).toEqual(admin);
  });
  it('no oculta una denegación de permisos usando una conexión distinta', async () => {
    native.startShare.mockRejectedValue(Object.assign(new Error('Permiso denegado'), { code: 'PERMISSION_DENIED' }));
    await expect(startShiftShare(report)).rejects.toThrow('Permiso denegado');
  });
  it('mantiene la alternativa local cuando el teléfono no soporta Wi-Fi Direct', async () => {
    native.startShare.mockRejectedValue(Object.assign(new Error('No soportado'), { code: 'UNSUPPORTED' }));
    window.Capacitor = { Plugins: { LocalSync: { start: vi.fn().mockResolvedValue({ url: 'http://192.168.1.2:1234/sync/test-token' }), stop: vi.fn() } } };
    expect(await startShiftShare(report)).toBe('GVSHIFTSYNC:http://192.168.1.2:1234/sync/test-token');
  });
  it('no importa un QR de cuenta como si fuera un cierre de turno', async () => {
    native.receiveShare.mockResolvedValue({ payload: encodeEmployeePackage(employee) });
    expect(await receiveShiftShare(buildWDQr('test-token-123456', 1234))).toBeNull();
    expect(decodeShiftPackage(LZString.compressToEncodedURIComponent(JSON.stringify({ id: 'r1' })))).toBeNull();
  });
});

it('mantiene el servidor local de Electron sin invocar Wi-Fi Direct', async () => {
  native.isNativePlatform.mockReturnValue(false);
  window.desktopBridge = { isElectron: true, startSyncServer: vi.fn().mockResolvedValue('http://192.168.1.3:1234/sync/test-token') };
  expect(await startShiftShare(report)).toBe('GVSHIFTSYNC:http://192.168.1.3:1234/sync/test-token');
  expect(native.startShare).not.toHaveBeenCalled();
  expect(decodeShiftPackage(encodeShiftPackage(report))).toEqual(report);
});

it('permite enviar desde Android a PC por la red compartida sin invocar Wi-Fi Direct', async () => {
  window.Capacitor = { Plugins: { LocalSync: { start: vi.fn().mockResolvedValue({ url: 'http://192.168.1.2:1234/sync/test-token' }), stop: vi.fn() } } };
  expect(await startShiftShare(report, true)).toBe('GVSHIFTSYNC:http://192.168.1.2:1234/sync/test-token');
  expect(native.startShare).not.toHaveBeenCalled();
});
