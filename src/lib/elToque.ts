/**
 * Módulo de Tasas de cambio elTOQUE para PC y Android.
 * - FUENTE: proxy del dev (Apps Script action=rates) → JSON con NÚMEROS.
 * - El proxy mapea ECU→EUR; aquí se normaliza también la CACHÉ local.
 * - Criptomonedas 100% retiradas por decisión del dev: BTC, TRX, USDT, USDT_TRC20, ETH, etc.
 * - Soporte nativo para divisas fiat y tarjetas: USD, EUR, MLC, ZELLE, CLA (Tarjeta Clásica), CAD, MXN, BRL, CHF, GBP, etc.
 * - Sin tasas inventadas: sin datos → aviso honesto, nunca números falsos.
 */
import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { REMOTE_REGISTRY_URL } from './remoteRegistry';

export const ELTOQUE_CACHE_KEY = 'eltoque_rates_cache_v2';
export const ELTOQUE_PREVIOUS_KEY = 'eltoque_rates_previous_v2';
export const ELTOQUE_SCHEDULE_KEY = 'eltoque_rates_schedule';

const PROXY_URL = REMOTE_REGISTRY_URL;
const FETCH_TIMEOUT_MS = 20000;
export const RATES_REFRESH_MS = 5 * 60 * 1000;

/** Monedas cripto que NO se muestran en ningún lugar de la app */
const HIDDEN_CURRENCIES: string[] = [
  'MLC', 'BTC', 'TRX', 'USDT', 'USDT_TRC20', 'ETH', 'BNB', 'SOL', 'XRP', 'DOGE', 'ADA', 'LTC'
];

export interface CurrencyRate {
  code: string;
  name?: string;
  buy?: number;
  sell?: number;
  value: number;
  change?: number;
}

export interface ElToqueSnapshot {
  data: CurrencyRate[];
  fetchedAt: string;
  lastUpdateDate?: string;
  source?: string;
}

export interface ElToqueFetchResult {
  snapshot: ElToqueSnapshot | null;
  status: 'online' | 'cached' | 'no_key' | 'error';
  message?: string;
}

export interface RateDelta {
  diff: number;
  direction: 'up' | 'down' | 'equal';
}

export const CURRENCY_NAMES: Record<string, string> = {
  USD: 'Dólar estadounidense',
  EUR: 'Euro',
  MLC: 'Moneda Libremente Convertible',
  ZELLE: 'Dólar Zelle',
  CLA: 'Tarjeta Clásica (USD)',
  CAD: 'Dólar canadiense',
  MXN: 'Peso mexicano',
  BRL: 'Real brasileño',
  CHF: 'Franco suizo',
  GBP: 'Libra esterlina',
  COP: 'Peso colombiano',
  CLP: 'Peso chileno',
  ARS: 'Peso argentino',
  VES: 'Bolívar venezolano',
  PEN: 'Sol peruano',
  DOP: 'Peso dominicano',
  PAB: 'Balboa panameño',
  CRC: 'Colón costarricense',
  GTQ: 'Quetzal guatemalteco',
  HNL: 'Lempira hondureña',
  NIO: 'Córdoba nicaragüense',
  PYG: 'Guaraní paraguayo',
  UYU: 'Peso uruguayo',
  BOB: 'Boliviano',
  JPY: 'Yen japonés',
  CNY: 'Yuan chino',
  KRW: 'Won surcoreano',
  RUB: 'Rublo ruso',
  TRY: 'Lira turca',
  INR: 'Rupia india',
  CUP: 'Peso cubano',
};

export const CURRENCY_COUNTRY_CODES: Record<string, string> = {
  USD: 'US', ZELLE: 'US', EUR: 'EU', MLC: 'CU', CUP: 'CU', MXN: 'MX',
  CAD: 'CA', CHF: 'CH', GBP: 'GB', BRL: 'BR', COP: 'CO', CLP: 'CL',
  ARS: 'AR', VES: 'VE', PEN: 'PE', DOP: 'DO', PAB: 'PA', CRC: 'CR',
  GTQ: 'GT', HNL: 'HN', NIO: 'NI', SVC: 'SV', PYG: 'PY', UYU: 'UY',
  BOB: 'BO', JPY: 'JP', CNY: 'CN', KRW: 'KR', RUB: 'RU', TRY: 'TR',
  INR: 'IN', ILS: 'IL', AED: 'AE', AUD: 'AU', NZD: 'NZ', SEK: 'SE',
  NOK: 'NO', DKK: 'DK', PLN: 'PL',
};

/** Normaliza códigos: elTOQUE llama al Euro "ECU" */
function normalizeCode(code: string): string {
  const c = code.trim().toUpperCase();
  if (c === 'ECU') return 'EUR';
  if (c === 'CLASICA' || c === 'TARJETA_CLASICA' || c === 'TARJETA_USD') return 'CLA';
  return c;
}

/** @deprecated La key ya no se usa en la app (vive en el proxy). Compatibilidad. */
export function getElToqueApiKey(): string {
  return (import.meta.env.VITE_ELTOQUE_API_KEY as string | undefined)?.trim() || '';
}

function readSnapshotFrom(key: string): ElToqueSnapshot | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'data' in parsed &&
      Array.isArray((parsed as ElToqueSnapshot).data) &&
      'fetchedAt' in parsed &&
      typeof (parsed as ElToqueSnapshot).fetchedAt === 'string'
    ) {
      const snap = parsed as ElToqueSnapshot;
      snap.data = snap.data
        .map(r => {
          const code = normalizeCode(r.code);
          return { ...r, code, name: CURRENCY_NAMES[code] || r.name || code };
        })
        .filter(r => !HIDDEN_CURRENCIES.includes(r.code));
      return snap;
    }
    return null;
  } catch {
    return null;
  }
}

export function loadCachedRates(): ElToqueSnapshot | null {
  return readSnapshotFrom(ELTOQUE_CACHE_KEY);
}

export function loadPreviousRates(): ElToqueSnapshot | null {
  return readSnapshotFrom(ELTOQUE_PREVIOUS_KEY);
}

export function saveRatesToCache(snapshot: ElToqueSnapshot): void {
  try {
    if (!snapshot || !Array.isArray(snapshot.data) || typeof snapshot.fetchedAt !== 'string') return;
    const current = loadCachedRates();
    if (
      current &&
      current.fetchedAt !== snapshot.fetchedAt
    ) {
      localStorage.setItem(ELTOQUE_PREVIOUS_KEY, JSON.stringify(current));
    } else if (!localStorage.getItem(ELTOQUE_PREVIOUS_KEY)) {
      // Guardar una referencia inicial para que los deltas no queden indefinidos
      localStorage.setItem(ELTOQUE_PREVIOUS_KEY, JSON.stringify(snapshot));
    }
    localStorage.setItem(ELTOQUE_CACHE_KEY, JSON.stringify(snapshot));
  } catch {
    // Silencioso
  }
}

export function getRateDelta(code: string, current: ElToqueSnapshot): RateDelta {
  const r = current.data.find(x => x.code === code);
  
  // 1. Si la tasa trae directamente el cambio/delta del servidor
  if (r && typeof r.change === 'number' && isFinite(r.change)) {
    const rounded = Math.round(r.change * 100) / 100;
    if (rounded > 0) return { diff: rounded, direction: 'up' };
    if (rounded < 0) return { diff: Math.abs(rounded), direction: 'down' };
    return { diff: 0, direction: 'equal' };
  }

  // 2. Si hay snapshot previo guardado
  const prev = loadPreviousRates();
  if (prev && Array.isArray(prev.data)) {
    const p = prev.data.find(x => x.code === code);
    if (r && p) {
      const a = r.sell ?? r.value;
      const b = p.sell ?? p.value;
      if (typeof a === 'number' && typeof b === 'number' && isFinite(a) && isFinite(b)) {
        const diff = Math.round((a - b) * 100) / 100;
        if (diff > 0) return { diff, direction: 'up' };
        if (diff < 0) return { diff: Math.abs(diff), direction: 'down' };
        return { diff: 0, direction: 'equal' };
      }
    }
  }

  // 3. Si no hay variación registrada, se mantiene igual (0 en gris sin flecha)
  return { diff: 0, direction: 'equal' };
}

export function parseApiResponse(json: unknown): CurrencyRate[] {
  if (json && typeof json === 'object' && (json as Record<string, unknown>).ok === false) {
    const errMsg = (json as Record<string, unknown>).error;
    throw new Error(typeof errMsg === 'string' ? errMsg : 'Error del servidor de tasas');
  }
  if (!json || typeof json !== 'object') {
    throw new Error('Formato de respuesta inválido');
  }
  const payload = json as Record<string, unknown>;

  const ratesObj: Record<string, unknown> = {};

  // Unifica todos los posibles contenedores de tasas (automáticas y manuales)
  const candidateKeys = [
    'tasas', 'trmi', 'trm', 'rates', 'data'
  ];
  for (const k of candidateKeys) {
    const sub = payload[k];
    if (Array.isArray(sub)) {
      for (const entry of sub) {
        if (entry && typeof entry.moneda === 'string' && entry.tipo !== 'cripto') {
          ratesObj[entry.moneda] = entry;
        }
      }
    } else if (sub && typeof sub === 'object') {
      Object.assign(ratesObj, sub);
    }
  }

  // Si la respuesta trae campos directos en la raíz
  for (const [key, val] of Object.entries(payload)) {
    if (
      !candidateKeys.includes(key) &&
      !['date', 'fecha', 'timestamp', 'last_update', 'ok', 'status', 'error', 'source', 'calculo', 'manual', 'manual_rates', 'custom', 'custom_rates', 'tasas_manuales'].includes(key)
    ) {
      if (typeof val === 'number' || (val && typeof val === 'object')) {
        ratesObj[key] = val;
      }
    }
  }

  const list: CurrencyRate[] = [];
  for (const [key, val] of Object.entries(ratesObj)) {
    if (['date', 'fecha', 'timestamp', 'last_update', 'ok', 'status'].includes(key)) continue;
    const code = normalizeCode(key);
    if (HIDDEN_CURRENCIES.includes(code)) continue;

    if (typeof val === 'number' || typeof val === 'string') {
      const number = Number(val);
      if (isFinite(number) && number > 0) {
        list.push({ code, name: CURRENCY_NAMES[code] || code, value: number, sell: number });
      }
    } else if (val && typeof val === 'object') {
      const o = val as Record<string, unknown>;
      if (o.tipo === 'cripto') continue;
      const buyRaw = o.buy ?? o.compra ?? o.buy_price ?? o.compra_price;
      const sellRaw = o.sell ?? o.venta ?? o.sell_price ?? o.venta_price ?? o.price ?? o.valor ?? o.value;
      const buy = typeof buyRaw === 'number' ? buyRaw : typeof buyRaw === 'string' ? parseFloat(buyRaw) : undefined;
      const sell = typeof sellRaw === 'number' ? sellRaw : typeof sellRaw === 'string' ? parseFloat(sellRaw) : undefined;
      const validBuy = buy !== undefined && isFinite(buy) && buy > 0 ? buy : undefined;
      const validSell = sell !== undefined && isFinite(sell) && sell > 0 ? sell : undefined;
      const value = validSell ?? validBuy;

      const changeRaw = o.change ?? o.delta ?? o.diff ?? o.var ?? o.variacion ?? o.dif;
      const change = typeof changeRaw === 'number' ? changeRaw : typeof changeRaw === 'string' ? parseFloat(changeRaw) : undefined;
      const validChange = change !== undefined && isFinite(change) ? change : undefined;

      if (value !== undefined) {
        list.push({
          code,
          name: CURRENCY_NAMES[code] || (typeof o.nombre === 'string' ? o.nombre : typeof o.name === 'string' ? o.name : code),
          buy: validBuy,
          sell: validSell,
          value,
          change: validChange,
        });
      }
    }
  }

  if (list.length === 0) {
    throw new Error('No se encontraron tasas de cambio en la respuesta');
  }

  // Orden prioritario: primero fiat y tarjetas populares en Cuba, luego resto de países
  const priority = [
    'USD', 'EUR', 'MLC', 'ZELLE', 'CLA',
    'CAD', 'MXN', 'BRL', 'CHF', 'GBP',
    'COP', 'CLP', 'ARS', 'VES', 'PEN',
    'DOP', 'PAB', 'CRC', 'GTQ', 'HNL',
    'NIO', 'UYU', 'BOB', 'JPY', 'CNY', 'CUP'
  ];

  list.sort((a, b) => {
    const idxA = priority.indexOf(a.code);
    const idxB = priority.indexOf(b.code);
    const rankA = idxA !== -1 ? idxA : 100;
    const rankB = idxB !== -1 ? idxB : 100;
    if (rankA !== rankB) return rankA - rankB;
    return a.code.localeCompare(b.code);
  });
  return list;
}

export function snapshotFromResponse(json: Record<string, unknown>): ElToqueSnapshot {
  const serverDate = typeof json.last_update === 'string' ? json.last_update :
    typeof json.date === 'string' ? json.date : undefined;
  const timestamp = serverDate && Number.isFinite(Date.parse(serverDate))
    ? new Date(serverDate).toISOString() : new Date().toISOString();
  return {
    data: parseApiResponse(json), fetchedAt: timestamp,
    lastUpdateDate: serverDate,
    source: typeof json.source === 'string' ? json.source : 'elTOQUE',
  };
}

let inFlightPromise: Promise<ElToqueSnapshot> | null = null;

export async function fetchTasas(): Promise<ElToqueSnapshot> {
  if (inFlightPromise) {
    return inFlightPromise;
  }
  inFlightPromise = (async () => {
    try {
      const requestUrl = `${PROXY_URL}?action=rates&t=${Date.now()}`;

      if (Capacitor.isNativePlatform()) {
        let lastError: Error | null = null;
        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            const res = await CapacitorHttp.get({
              url: requestUrl,
              headers: { Accept: 'application/json, text/plain, */*' },
              connectTimeout: FETCH_TIMEOUT_MS,
              readTimeout: FETCH_TIMEOUT_MS,
            });
            if (res.status !== 200) throw new Error(`Error de servidor (${res.status})`);
            const json = typeof res.data === 'string' ? JSON.parse(res.data) : res.data;
            const snapshot = snapshotFromResponse(json);
            saveRatesToCache(snapshot);
            recordScheduledSync();
            return snapshot;
          } catch (err) {
            lastError = err instanceof Error ? err : new Error(String(err));
            if (attempt === 0) await new Promise(r => setTimeout(r, 1500));
          }
        }
        throw lastError || new Error('No se pudo conectar con el servidor de tasas');
      }

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
      try {
        const response = await fetch(requestUrl, {
          method: 'GET',
          headers: { Accept: 'application/json, text/plain, */*' },
          signal: controller.signal,
          cache: 'no-store',
        });
        if (!response.ok) throw new Error(`Error de conexión (${response.status})`);
        const json = await response.json();
        const snapshot = snapshotFromResponse(json);
        saveRatesToCache(snapshot);
        recordScheduledSync();
        return snapshot;
      } catch (err) {
        if ((err as Error).name === 'AbortError') {
          throw new Error('Tiempo de espera agotado al consultar tasas');
        }
        throw err instanceof Error ? err : new Error('No se pudo conectar con el servidor de tasas');
      } finally {
        clearTimeout(timeoutId);
      }
    } finally {
      inFlightPromise = null;
    }
  })();
  return inFlightPromise;
}

function recordScheduledSync(): void {
  try {
    localStorage.setItem(ELTOQUE_SCHEDULE_KEY, JSON.stringify({ time: Date.now() }));
  } catch {
    // Silencioso
  }
}

export function isScheduledUpdateDue(): boolean {
  try {
    const raw = localStorage.getItem(ELTOQUE_SCHEDULE_KEY);
    if (!raw) return true;
    const parsed = JSON.parse(raw) as { time?: number };
    return !parsed.time || Date.now() - parsed.time >= RATES_REFRESH_MS || parsed.time > Date.now();
  } catch {
    return true;
  }
}

export async function getElToqueRates(force = false): Promise<ElToqueFetchResult> {
  const cached = loadCachedRates();
  if (!cached) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      return {
        snapshot: null,
        status: 'error',
        message: 'Sin conexión a internet — las tasas se cargarán al reconectarte',
      };
    }
    try {
      const fresh = await fetchTasas();
      return { snapshot: fresh, status: 'online', message: Date.now() - Date.parse(fresh.fetchedAt) > 60 * 60 * 1000 ? 'La fuente conserva tasas anteriores; consulta la fecha de actualización.' : undefined };
    } catch (err) {
      return {
        snapshot: null,
        status: 'error',
        message: err instanceof Error ? err.message : 'Error al consultar las tasas',
      };
    }
  }
  if (!force && !isScheduledUpdateDue()) {
    return {
      snapshot: cached,
      status: 'cached',
      message: Date.now() - Date.parse(cached.fetchedAt) > 60 * 60 * 1000 ? 'La fuente conserva tasas anteriores; consulta la fecha de actualización.' : undefined,
    };
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      snapshot: cached,
      status: 'cached',
      message: `Sin conexión — datos del ${new Date(cached.fetchedAt).toLocaleDateString()}`,
    };
  }
  try {
    const fresh = await fetchTasas();
    return { snapshot: fresh, status: 'online', message: Date.now() - Date.parse(fresh.fetchedAt) > 60 * 60 * 1000 ? 'La fuente conserva tasas anteriores; consulta la fecha de actualización.' : undefined };
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Error al consultar tasas';
    return { snapshot: cached, status: 'cached', message: `${errorMsg} — datos guardados` };
  }
}

export function initElToqueWatcher(onUpdate?: (result: ElToqueFetchResult) => void): () => void {
  const tryRefresh = async (force = false) => {
    if (typeof navigator !== 'undefined' && !navigator.onLine) return;
    const cached = loadCachedRates();
    if (!force && cached && !isScheduledUpdateDue()) return;
    try {
      const result = await getElToqueRates(force);
      onUpdate?.(result);
    } catch {
      // Silencioso
    }
  };
  const initialId = setTimeout(() => tryRefresh(), 1500);
  const handleOnline = () => tryRefresh(true);
  const handleVisible = () => { if (document.visibilityState === 'visible') void tryRefresh(); };
  document.addEventListener('visibilitychange', handleVisible);
  window.addEventListener('online', handleOnline);
  const intervalId = setInterval(() => tryRefresh(), RATES_REFRESH_MS);
  return () => {
    window.removeEventListener('online', handleOnline);
    document.removeEventListener('visibilitychange', handleVisible);
    clearTimeout(initialId);
    clearInterval(intervalId);
  };
}

export function applyIncomingRatesSnapshot(incoming: ElToqueSnapshot | null | undefined): boolean {
  if (!incoming || !Array.isArray(incoming.data) || !incoming.fetchedAt) {
    return false;
  }
  const local = loadCachedRates();
  if (!local) {
    saveRatesToCache(incoming);
    return true;
  }
  const incomingTime = new Date(incoming.fetchedAt).getTime();
  const localTime = new Date(local.fetchedAt).getTime();
  if (incomingTime > localTime) {
    saveRatesToCache(incoming);
    return true;
  }
  return false;
}
