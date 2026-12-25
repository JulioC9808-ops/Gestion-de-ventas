import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
const native = vi.hoisted(() => ({ isNativePlatform: vi.fn(() => false), get: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: native, CapacitorHttp: { get: native.get } }));
import { parseApiResponse, snapshotFromResponse, getElToqueRates, isScheduledUpdateDue, initElToqueWatcher, ELTOQUE_SCHEDULE_KEY, RATES_REFRESH_MS } from './elToque';

beforeEach(() => { localStorage.clear(); vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-24T00:25:00Z')); native.isNativePlatform.mockReturnValue(false); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
const body = { tasas: { USD: 970, EUR: 1015 }, last_update: '2026-12-24T00:15:04.232Z', source: 'elTOQUE v2' };
describe('Tasas automáticas elTOQUE', () => {
  it('lee la lista v2 por moneda sin depender de posición y filtra cripto y MLC', () => {
    expect(parseApiResponse({ tasas: [{ moneda: 'ZELLE', valor: 702.32 }, { moneda: 'BTC', valor: 800 }, { moneda: 'ECU', valor: '1015' }, { moneda: 'USD', valor: 970 }, { moneda: 'MLC', valor: 18 }, { moneda: 'NUEVA', valor: 20, tipo: 'cripto' }] }).map(r => r.code)).toEqual(['USD', 'EUR', 'ZELLE']);
  });
  it('acepta el objeto normalizado de Apps Script y nuevas divisas sin lista fija', () => {
    expect(parseApiResponse({ ...body, tasas: { ...body.tasas, XYZ: '25.5', CLASICA: 661.61 }, calculo: { USD: 'mediana' } }).map(r => [r.code, r.value])).toEqual([['USD', 970], ['EUR', 1015], ['CLA', 661.61], ['XYZ', 25.5]]);
  });
  it('no conserva tasas manuales ni inventa tasas cuando falla el servidor', () => {
    expect(() => parseApiResponse({ manual_rates: { USD: 999 } })).toThrow();
    expect(() => parseApiResponse({ ok: false, error: 'Sin tasas' })).toThrow('Sin tasas');
  });
  it('muestra la fecha de la fuente, no la hora de descarga como si fuera actual', () => {
    expect(snapshotFromResponse(body)).toMatchObject({ fetchedAt: body.last_update, source: 'elTOQUE v2' });
  });
  it('vuelve a consultar después de cinco minutos incluso en el mismo período del día', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => body }); vi.stubGlobal('fetch', fetcher);
    await getElToqueRates(); await getElToqueRates(); expect(fetcher).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + RATES_REFRESH_MS); expect(isScheduledUpdateDue()).toBe(true);
    await getElToqueRates(); expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('avisa cuando el respaldo del servidor sigue siendo antiguo', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ...body, last_update: '2026-12-20T00:00:00Z' }) }));
    expect((await getElToqueRates()).message).toContain('tasas anteriores');
  });
  it('Android utiliza el transporte nativo y el mismo formato v2', async () => {
    native.isNativePlatform.mockReturnValue(true); native.get.mockResolvedValue({ status: 200, data: body });
    expect((await getElToqueRates()).snapshot?.fetchedAt).toBe(body.last_update);
  });
  it('al recuperar internet consulta aunque la caché aún esté dentro del intervalo', async () => {
    const fetcher = vi.fn().mockResolvedValue({ ok: true, json: async () => body }); vi.stubGlobal('fetch', fetcher);
    await getElToqueRates(); const updated = vi.fn(); const cleanup = initElToqueWatcher(updated);
    window.dispatchEvent(new Event('online')); await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(2); expect(updated).toHaveBeenCalled(); cleanup();
    expect(vi.getTimerCount()).toBe(0); expect(localStorage.getItem(ELTOQUE_SCHEDULE_KEY)).toBeTruthy();
  });
});
