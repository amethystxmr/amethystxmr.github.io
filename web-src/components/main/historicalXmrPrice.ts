export type HistoricalPriceDay = {
  start: number;
  end: number;
};

const DAY_SECONDS = 86400;
const HISTORY_DAYS = 720;
const CACHE_PREFIX = "xmr_historical_price_eur_kraken_utc_open_v2_";
export const HISTORICAL_XMR_PRICE_UPDATED_EVENT =
  "historical-xmr-price-updated";
const prices = new Map<number, number>();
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

export function isRecentHistoricalPriceDay(
  day: HistoricalPriceDay,
  currentDayTimestamp: number,
): boolean {
  const today = getUtcDayStart(currentDayTimestamp);
  return day.start >= today - HISTORY_DAYS * DAY_SECONDS && day.end <= today;
}

export function getCachedHistoricalXmrPrice(
  day: HistoricalPriceDay,
): number | null {
  const inMemory = prices.get(day.start);
  if (inMemory !== undefined) {
    return inMemory;
  }
  try {
    const stored = localStorage.getItem(`${CACHE_PREFIX}${day.start}`);
    const price = stored === null ? NaN : Number(stored);
    if (Number.isFinite(price) && price > 0) {
      prices.set(day.start, price);
      return price;
    }
  } catch {
    // Historical prices still work when persistent storage is unavailable.
  }
  return null;
}

function cachePrice(dayStart: number, price: number) {
  prices.set(dayStart, price);
  try {
    // Completed UTC days are shared by all wallets and tabs, without expiry.
    localStorage.setItem(`${CACHE_PREFIX}${dayStart}`, String(price));
  } catch {
    // Keep the in-memory result if storage is disabled or full.
  }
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
    window.dispatchEvent(new Event(HISTORICAL_XMR_PRICE_UPDATED_EVENT));
  } catch {
    // Missing rates remain available through an explicit single-day request.
  }
}

export async function getHistoricalXmrPrice(
  day: HistoricalPriceDay,
  currentDayTimestamp: number,
): Promise<number | null> {
  const cached = getCachedHistoricalXmrPrice(day);
  if (
    cached !== null ||
    !isRecentHistoricalPriceDay(day, currentDayTimestamp)
  ) {
    return cached;
  }
  const today = getUtcDayStart(currentDayTimestamp);
  if (!recentRequest && recentRequestDay !== today) {
    recentRequestDay = today;
    recentRequest = fetchRecentPrices(currentDayTimestamp).finally(() => {
      recentRequest = null;
    });
  }
  await recentRequest;
  return getCachedHistoricalXmrPrice(day);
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
    window.dispatchEvent(new Event(HISTORICAL_XMR_PRICE_UPDATED_EVENT));
    return price;
  } catch {
    return null;
  }
}

export function requestHistoricalXmrPrice(
  day: HistoricalPriceDay,
): Promise<number | null> {
  const cached = getCachedHistoricalXmrPrice(day);
  if (cached !== null) {
    return Promise.resolve(cached);
  }
  const existing = pending.get(day.start);
  if (existing) {
    return existing;
  }
  const request = requestQueue
    .then(async () => {
      const cached = getCachedHistoricalXmrPrice(day);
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
    .finally(() => pending.delete(day.start));
  pending.set(day.start, request);
  requestQueue = request.then(() => undefined);
  return request;
}
