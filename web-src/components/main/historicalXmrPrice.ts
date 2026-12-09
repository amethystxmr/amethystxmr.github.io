export type HistoricalPriceDay = {
  start: number;
  end: number;
};

const CACHE_PREFIX = "xmr_historical_price_eur_kraken_open_v1_";
const prices = new Map<number, number>();
const pending = new Map<number, Promise<number | null>>();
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
  date.setHours(0, 0, 0, 0);
  const today = new Date(currentDayTimestamp);
  today.setHours(0, 0, 0, 0);
  if (date.getTime() >= today.getTime()) {
    return null;
  }
  const nextDay = new Date(date);
  nextDay.setDate(nextDay.getDate() + 1);
  return { start: date.getTime() / 1000, end: nextDay.getTime() / 1000 };
}

function getCachedPrice(day: HistoricalPriceDay): number | null {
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
    const trade: unknown = data.result.XXMRZEUR[0];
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
    prices.set(day.start, price);
    try {
      // One entry per local day start, shared by all wallets and tabs, without expiry.
      localStorage.setItem(`${CACHE_PREFIX}${day.start}`, String(price));
    } catch {
      // Keep the in-memory result if storage is disabled or full.
    }
    return price;
  } catch {
    return null;
  }
}

export function getHistoricalXmrPrice(
  day: HistoricalPriceDay,
): Promise<number | null> {
  const cached = getCachedPrice(day);
  if (cached !== null) {
    return Promise.resolve(cached);
  }
  const existing = pending.get(day.start);
  if (existing) {
    return existing;
  }
  const request = requestQueue
    .then(async () => {
      const cached = getCachedPrice(day);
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
