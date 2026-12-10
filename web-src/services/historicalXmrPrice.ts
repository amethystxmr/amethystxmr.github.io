export type HistoricalPriceDay = {
  start: number;
  end: number;
};

type HistoricalPriceState = Readonly<{
  price: number | null;
  loading: boolean;
}>;

const DAY_SECONDS = 86400;
const HISTORY_DAYS = 720;
const CACHE_PREFIX = "xmr_historical_price_eur_kraken_utc_open_v2_";
const EMPTY_PRICE: HistoricalPriceState = { price: null, loading: false };
const states = new Map<number, HistoricalPriceState>();
const subscribers = new Map<number, Set<() => void>>();
const pending = new Map<number, Promise<number | null>>();
let recentRequest: Promise<void> | null = null;
let recentRequestDay: number | null = null;
let requestQueue = Promise.resolve();
let nextRequestAt = 0;

export function getHistoricalPriceDay(
  timestamp: bigint,
  currentDayTimestamp: number,
): HistoricalPriceDay | null {
  const date = new Date(Number(timestamp) * 1000);
  if (timestamp <= 0n || !Number.isFinite(date.getTime())) {
    return null;
  }
  const localDay = new Date(date);
  localDay.setHours(0, 0, 0, 0);
  const today = new Date(currentDayTimestamp);
  today.setHours(0, 0, 0, 0);
  if (localDay.getTime() >= today.getTime()) {
    return null;
  }
  date.setUTCHours(0, 0, 0, 0);
  const start = date.getTime() / 1000;
  const end = start + DAY_SECONDS;
  // Only completed UTC days have a permanent historical rate.
  return end <= getUtcDayStart(currentDayTimestamp) ? { start, end } : null;
}

function getUtcDayStart(timestamp: number): number {
  return Math.floor(timestamp / 1000 / DAY_SECONDS) * DAY_SECONDS;
}

function isRecentHistoricalPriceDay(
  day: HistoricalPriceDay,
  currentDayTimestamp: number,
): boolean {
  const today = getUtcDayStart(currentDayTimestamp);
  return day.start >= today - HISTORY_DAYS * DAY_SECONDS && day.end <= today;
}

function readStoredPrice(dayStart: number): number | null {
  try {
    const stored = localStorage.getItem(`${CACHE_PREFIX}${dayStart}`);
    const price = stored === null ? NaN : Number(stored);
    if (Number.isFinite(price) && price > 0) {
      return price;
    }
  } catch {
    // Historical prices still work when persistent storage is unavailable.
  }
  return null;
}

function getSnapshot(dayStart: number | undefined): HistoricalPriceState {
  if (dayStart === undefined) {
    return EMPTY_PRICE;
  }
  const inMemory = states.get(dayStart);
  if (inMemory !== undefined) {
    return inMemory;
  }
  const price = readStoredPrice(dayStart);
  const state = price === null ? EMPTY_PRICE : { price, loading: false };
  states.set(dayStart, state);
  return state;
}

function subscribe(dayStart: number | undefined, callback: () => void) {
  if (dayStart === undefined) {
    return () => {};
  }
  let listeners = subscribers.get(dayStart);
  if (!listeners) {
    listeners = new Set();
    subscribers.set(dayStart, listeners);
  }
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
    if (listeners.size === 0) {
      subscribers.delete(dayStart);
    }
  };
}

function setState(dayStart: number, state: HistoricalPriceState) {
  const previous = getSnapshot(dayStart);
  if (previous.price === state.price && previous.loading === state.loading) {
    return;
  }
  states.set(dayStart, state);
  for (const callback of subscribers.get(dayStart) ?? []) {
    callback();
  }
}

function getCachedPrice(dayStart: number): number | null {
  const price = getSnapshot(dayStart).price ?? readStoredPrice(dayStart);
  if (price !== null) {
    setState(dayStart, { price, loading: false });
  }
  return price;
}

function cachePrice(dayStart: number, price: number) {
  try {
    // Completed UTC days are shared by all wallets and tabs, without expiry.
    localStorage.setItem(`${CACHE_PREFIX}${dayStart}`, String(price));
  } catch {
    // Keep the in-memory result if storage is disabled or full.
  }
  setState(dayStart, { price, loading: false });
}

function getKrakenEntries(data: unknown): unknown[] | null {
  if (
    typeof data !== "object" ||
    data === null ||
    !("error" in data) ||
    !Array.isArray(data.error) ||
    data.error.length > 0 ||
    !("result" in data) ||
    typeof data.result !== "object" ||
    data.result === null ||
    !("XXMRZEUR" in data.result) ||
    !Array.isArray(data.result.XXMRZEUR)
  ) {
    return null;
  }
  return data.result.XXMRZEUR;
}

async function fetchRecentPrices(currentDayTimestamp: number): Promise<void> {
  try {
    // The URL and range never contain a wallet's transaction dates.
    const response = await fetch(
      "https://api.kraken.com/0/public/OHLC?pair=XMREUR&interval=1440",
      {
        signal: AbortSignal.timeout(15_000),
        credentials: "omit",
        referrerPolicy: "no-referrer",
      },
    );
    if (!response.ok) {
      return;
    }
    const data: unknown = await response.json();
    const entries = getKrakenEntries(data);
    if (!entries) {
      return;
    }
    const today = getUtcDayStart(currentDayTimestamp);
    // Kraken always includes an uncommitted current candle as the final entry.
    for (const entry of entries.slice(0, -1)) {
      if (
        !Array.isArray(entry) ||
        typeof entry[0] !== "number" ||
        !Number.isInteger(entry[0]) ||
        entry[0] % DAY_SECONDS !== 0 ||
        entry[0] < today - HISTORY_DAYS * DAY_SECONDS ||
        entry[0] >= today ||
        typeof entry[1] !== "string"
      ) {
        continue;
      }
      const price = Number(entry[1]);
      if (Number.isFinite(price) && price > 0) {
        cachePrice(entry[0], price);
      }
    }
  } catch {
    // Missing rates remain available through an explicit single-day request.
  }
}

async function load(
  day: HistoricalPriceDay,
  currentDayTimestamp: number,
): Promise<void> {
  const cached = getCachedPrice(day.start);
  if (
    cached !== null ||
    !isRecentHistoricalPriceDay(day, currentDayTimestamp)
  ) {
    return;
  }
  const today = getUtcDayStart(currentDayTimestamp);
  if (recentRequest && recentRequestDay !== today) {
    await recentRequest;
    if (getSnapshot(day.start).price !== null) {
      return;
    }
  }
  if (!recentRequest && recentRequestDay === today) {
    return;
  }
  setState(day.start, { price: null, loading: true });
  if (!recentRequest) {
    recentRequestDay = today;
    recentRequest = fetchRecentPrices(currentDayTimestamp).finally(() => {
      recentRequest = null;
    });
  }
  await recentRequest;
  setState(day.start, { price: getSnapshot(day.start).price, loading: false });
}

async function fetchPrice(day: HistoricalPriceDay): Promise<number | null> {
  try {
    const since = BigInt(day.start) * 1_000_000_000n;
    const response = await fetch(
      `https://api.kraken.com/0/public/Trades?pair=XMREUR&since=${since}&count=1`,
      {
        signal: AbortSignal.timeout(15_000),
        credentials: "omit",
        referrerPolicy: "no-referrer",
      },
    );
    if (!response.ok) {
      return null;
    }
    const data: unknown = await response.json();
    const trade = getKrakenEntries(data)?.[0];
    if (
      !Array.isArray(trade) ||
      typeof trade[0] !== "string" ||
      typeof trade[2] !== "number" ||
      !Number.isFinite(trade[2]) ||
      trade[2] < day.start ||
      trade[2] >= day.end
    ) {
      return null;
    }
    const price = Number(trade[0]);
    if (!Number.isFinite(price) || price <= 0) {
      return null;
    }
    cachePrice(day.start, price);
    return price;
  } catch {
    return null;
  }
}

function request(day: HistoricalPriceDay): Promise<number | null> {
  const cached = getCachedPrice(day.start);
  if (cached !== null) {
    return Promise.resolve(cached);
  }
  const existing = pending.get(day.start);
  if (existing) {
    return existing;
  }
  const request = requestQueue
    .then(async () => {
      const cached = getCachedPrice(day.start);
      if (cached !== null) {
        return cached;
      }
      const delay = nextRequestAt - Date.now();
      if (delay > 0) {
        await new Promise((resolve) => setTimeout(resolve, delay));
      }
      nextRequestAt = Date.now() + 1000;
      return fetchPrice(day);
    })
    .finally(() => {
      pending.delete(day.start);
      setState(day.start, {
        price: getSnapshot(day.start).price,
        loading: false,
      });
    });
  pending.set(day.start, request);
  setState(day.start, { price: null, loading: true });
  requestQueue = request.then(() => undefined);
  return request;
}

export const historicalXmrPrices = { getSnapshot, subscribe, load, request };
