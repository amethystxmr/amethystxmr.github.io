import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

const OLD_TIMESTAMP = Date.parse("2017-08-31T12:00:00Z") / 1000;
const TODAY_TIMESTAMP = Date.parse("2026-12-09T08:00:00Z") / 1000;
const PRICE_API = "https://api.kraken.com/0/public/Trades?*";
const BULK_URL =
  "https://api.kraken.com/0/public/OHLC?pair=XMREUR&interval=1440";
const DAY = 86400;
const UTC_DAY = Date.parse("2026-12-09T00:00:00Z") / 1000;
const RECENT_TIMESTAMP = Date.parse("2026-12-01T12:00:00Z") / 1000;
let fixtureServer: ViteDevServer | null = null;
let fixtureUrl = "";

test.use({ timezoneId: "Europe/Helsinki" });

test.beforeAll(async () => {
  // Source component fixtures also work when the app under test is a production preview.
  fixtureServer = await createServer({
    server: { host: "127.0.0.1", port: 0 },
  });
  await fixtureServer.listen();
  const url = fixtureServer.resolvedUrls?.local[0];
  if (!url) {
    throw new Error("Transaction fixture server did not start");
  }
  fixtureUrl = url;
});

test.afterAll(async () => {
  await fixtureServer?.close();
});

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-09T12:00:00Z"));
  await page.route("https://api.kraken.com/0/public/**", (route) =>
    route.fulfill({ status: 503 }),
  );
  // Mount the real transactions UI without booting a wallet or contacting a daemon.
  await page.route("**/App.tsx", (route) =>
    route.fulfill({
      contentType: "text/javascript",
      body: "export function App() { return null; }",
    }),
  );
});

async function showTransactions(
  page: Page,
  timestamps: number[],
  price: number | null = 200,
) {
  await page.goto(fixtureUrl);
  await page.evaluate(
    async ({ timestamps, price }) => {
      const reactPath = "/@id/react";
      const domPath = "/@id/react-dom/client";
      const transactionsPath = "/components/main/main.transactions.tsx";
      const alertsPath = "/components/ui/AlertProvider.tsx";
      const [
        { default: React },
        { default: ReactDOM },
        { TransactionsTab },
        { AlertProvider },
      ] = await Promise.all([
        import(reactPath),
        import(domPath),
        import(transactionsPath),
        import(alertsPath),
      ]);
      const fixture = document.createElement("div");
      fixture.style.cssText = "max-width:900px;margin:auto;padding:16px";
      document.body.append(fixture);
      ReactDOM.createRoot(fixture).render(
        React.createElement(
          AlertProvider,
          null,
          React.createElement("h1", null, "Transactions"),
          React.createElement(TransactionsTab, {
            wallet: {},
            payments: timestamps.map((timestamp, index) => ({
              payment_id: "",
              type: "in",
              is_unlocked: true,
              block_height: 1n,
              unlock_time: 0n,
              timestamp: BigInt(timestamp),
              amount: 2_000_000_000_000n,
              tx_hash: `test-transaction-${index}`,
              fee: 0n,
              destinations: [],
              index_major: 0,
              index_minor: 0,
              note: "",
            })),
            mempoolPayments: [],
            addresses: [],
            price,
            daemonLastBlockHeight: 100n,
            hasUnknownKeyImages: false,
            isMultisigWallet: false,
          }),
        ),
      );
    },
    { timestamps, price },
  );
  await expect(
    page.getByRole("heading", { name: "Transactions" }),
  ).toBeVisible();
}

function priceResponse(since: string, price = "100.00", offset = 60) {
  return {
    error: [],
    result: {
      XXMRZEUR: [
        [price, "1.0", Number(BigInt(since) / 1_000_000_000n) + offset],
      ],
      last: since,
    },
  };
}

function bulkResponse(today = UTC_DAY) {
  return {
    error: [],
    result: {
      XXMRZEUR: Array.from({ length: 721 }, (_, index) => [
        today - (720 - index) * DAY,
        index === 720 ? "999.00" : "100.00",
        "200.00",
        "90.00",
        "150.00",
        "120.00",
        "1.00",
        1,
      ]),
      last: today,
    },
  };
}

function requestsToKraken(page: Page) {
  const requests: string[] = [];
  page.on("request", (request) => {
    if (new URL(request.url()).hostname === "api.kraken.com")
      requests.push(request.url());
  });
  return requests;
}

const historicalAmount = (page: Page) =>
  page.getByRole("button", {
    name: "Value on transaction date: ~200.00 EUR",
    exact: true,
  });
const requestButton = (page: Page) =>
  page.getByRole("button", { name: /^Request historical value/ });
const loadingButton = (page: Page) =>
  page.getByRole("button", { name: /^Loading historical value/ });

async function mockTrades(page: Page, status = 200) {
  await page.route(PRICE_API, (route) => {
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    return route.fulfill({ status, json: priceResponse(since) });
  });
}

test("one fixed batch covers all recent dates, while old dates stay private", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await page.route(BULK_URL, (route) =>
    route.fulfill({ json: bulkResponse() }),
  );
  await showTransactions(page, [
    RECENT_TIMESTAMP,
    RECENT_TIMESTAMP - 5 * DAY,
    OLD_TIMESTAMP,
  ]);
  await expect(historicalAmount(page)).toHaveCount(2);
  await expect(requestButton(page)).toHaveCount(1);
  expect(requests).toEqual([BULK_URL]);
  const historical = historicalAmount(page).first();
  await historical.hover();
  await expect(historical).toHaveCSS("cursor", "pointer");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await historical.click();
  await expect(page.getByRole("tooltip")).toContainText("opening XMR/EUR rate");
  await expect(page.getByRole("tooltip")).toContainText("UTC");
  await expect(page.getByText("Tx hash:", { exact: true })).toHaveCount(0);

  // A different wallet/date uses a day that the first batch already cached.
  await showTransactions(page, [RECENT_TIMESTAMP - 20 * DAY]);
  await expect(historicalAmount(page)).toHaveCount(1);
  expect(requests).toEqual([BULK_URL]);
});

test("a week-old cache needs no refresh until a required day is missing", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  let batchDay = UTC_DAY;
  await page.route(BULK_URL, (route) =>
    route.fulfill({ json: bulkResponse(batchDay) }),
  );
  await showTransactions(page, [RECENT_TIMESTAMP]);
  await expect(historicalAmount(page)).toHaveCount(1);
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  batchDay += 7 * DAY;
  await showTransactions(page, [RECENT_TIMESTAMP]);
  await expect(historicalAmount(page)).toHaveCount(1);
  expect(requests).toEqual([BULK_URL]);
  await showTransactions(page, [batchDay - DAY + 3600]);
  await expect(historicalAmount(page)).toHaveCount(1);
  expect(requests).toEqual([BULK_URL, BULK_URL]);
});

test("old dates request only on click; spinner shows status and success is shared and cached", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(PRICE_API, async (route) => {
    await pending;
    const url = new URL(route.request().url());
    expect(url.searchParams.get("since")).toBe("1504137600000000000");
    expect(url.searchParams.get("count")).toBe("1");
    await route.fulfill({
      json: priceResponse(url.searchParams.get("since") ?? "0"),
    });
  });
  await showTransactions(page, [OLD_TIMESTAMP, OLD_TIMESTAMP + 3600]);
  await expect(requestButton(page)).toHaveCount(2);
  expect(requests).toEqual([]);
  await requestButton(page).first().hover();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await requestButton(page).first().click();
  await expect(loadingButton(page)).toHaveCount(2);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(page.getByText("Tx hash:", { exact: true })).toHaveCount(0);
  // Both rows read the same in-flight state for this day.
  await expect(requestButton(page)).toHaveCount(0);
  await loadingButton(page).first().click();
  await expect(page.getByRole("tooltip")).toContainText(
    "Loading the historical",
  );
  release();
  await expect(historicalAmount(page)).toHaveCount(2);
  expect(requests).toHaveLength(1);
  await expect(page.getByRole("tooltip")).toContainText("opening XMR/EUR rate");
  await showTransactions(page, [OLD_TIMESTAMP]);
  await expect(historicalAmount(page)).toHaveCount(1);
  expect(requests).toHaveLength(1);
});

test("a successful manual price updates other rows for the same day", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await mockTrades(page);
  await showTransactions(page, [OLD_TIMESTAMP, OLD_TIMESTAMP + 3600]);
  await expect(requestButton(page)).toHaveCount(2);
  await requestButton(page).first().click();
  await expect(historicalAmount(page)).toHaveCount(2);
  expect(requests).toHaveLength(1);
});

test("the service reuses a rate persisted after the row mounted", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await showTransactions(page, [OLD_TIMESTAMP]);
  await expect(requestButton(page)).toBeVisible();
  await page.evaluate(async () => {
    const servicePath = "/services/historicalXmrPrice.ts";
    const { historicalXmrPrices } = await import(servicePath);
    const start = Date.parse("2017-08-31T00:00:00Z") / 1000;
    // Another consumer has persisted a price after this row first mounted.
    localStorage.setItem(
      `xmr_historical_price_eur_kraken_utc_open_v2_${start}`,
      "100",
    );
    await historicalXmrPrices.load({ start, end: start + 86400 }, Date.now());
  });
  await expect(historicalAmount(page)).toBeVisible();
  expect(requests).toEqual([]);
});

test("today, future and missing dates show only the current value without history requests", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await showTransactions(page, [TODAY_TIMESTAMP, TODAY_TIMESTAMP + DAY, 0]);
  await expect(
    page.getByRole("button", { name: /^Current value:/ }),
  ).toHaveCount(3);
  await expect(requestButton(page)).toHaveCount(0);
  await expect(loadingButton(page)).toHaveCount(0);
  expect(requests).toEqual([]);
});

test("timestamps select UTC days even when the displayed local date differs", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await mockTrades(page);
  await showTransactions(page, [Date.parse("2017-08-31T22:30:00Z") / 1000]);
  await requestButton(page).click();
  await expect(historicalAmount(page)).toBeVisible();
  expect(new URL(requests[0]).searchParams.get("since")).toBe(
    "1504137600000000000",
  );
  await historicalAmount(page).click();
  await expect(page.getByRole("tooltip")).toContainText("UTC");
});

test("batch failure never falls back to individual days automatically", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await page.route(BULK_URL, (route) => route.fulfill({ status: 429 }));
  await showTransactions(page, [RECENT_TIMESTAMP, RECENT_TIMESTAMP - DAY]);
  await expect(requestButton(page)).toHaveCount(2);
  expect(requests).toEqual([BULK_URL]);
  await mockTrades(page);
  await requestButton(page).first().click();
  await expect(historicalAmount(page)).toHaveCount(1);
  expect(requests).toHaveLength(2);
  expect(new URL(requests[1]).pathname).toBe("/0/public/Trades");
});

test("failed manual requests return to the magnifier and retry only on another click", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  let release = () => {};
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(PRICE_API, async (route) => {
    await pending;
    await route.fulfill({ status: 429 });
  });
  await showTransactions(page, [OLD_TIMESTAMP]);
  await requestButton(page).focus();
  await page.keyboard.press("Enter");
  await expect(loadingButton(page)).toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await loadingButton(page).click();
  await expect(page.getByRole("tooltip")).toContainText(
    "Loading the historical",
  );
  release();
  await expect(requestButton(page)).toBeVisible();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  expect(requests).toHaveLength(1);
  await mockTrades(page);
  await requestButton(page).click();
  await expect(historicalAmount(page)).toBeVisible();
  expect(requests).toHaveLength(2);
});

test("rejects a trade from another UTC day and preserves the current value", async ({
  page,
}) => {
  await page.route(PRICE_API, (route) => {
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    return route.fulfill({ json: priceResponse(since, "100.00", DAY) });
  });
  await showTransactions(page, [OLD_TIMESTAMP], null);
  await requestButton(page).click();
  await expect(requestButton(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Current value: Fiat unavailable" }),
  ).toBeVisible();
  const cached = await page.evaluate(() =>
    Object.keys(localStorage).filter((key) =>
      key.startsWith("xmr_historical_price_"),
    ),
  );
  expect(cached).toEqual([]);
});

test("invalid daily rates and the unfinished candle never enter the cache", async ({
  page,
}) => {
  await page.route(BULK_URL, (route) => {
    const response = bulkResponse();
    response.result.XXMRZEUR[719][1] = "NaN";
    response.result.XXMRZEUR[718][1] = "0";
    return route.fulfill({ json: response });
  });
  await showTransactions(page, [
    UTC_DAY - DAY + 3600,
    UTC_DAY - 2 * DAY + 3600,
  ]);
  await expect(requestButton(page)).toHaveCount(2);
  const keys = await page.evaluate(() => Object.keys(localStorage));
  for (const day of [UTC_DAY, UTC_DAY - DAY, UTC_DAY - 2 * DAY]) {
    expect(keys).not.toContain(
      `xmr_historical_price_eur_kraken_utc_open_v2_${day}`,
    );
  }
});

test("current value hints support click, keyboard, Escape and outside dismissal", async ({
  page,
}) => {
  await showTransactions(page, [TODAY_TIMESTAMP]);
  const current = page.getByRole("button", { name: /^Current value:/ });
  await page.keyboard.press("Tab");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tooltip")).toContainText(
    "current exchange rate",
  );
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await current.hover();
  await expect(current).toHaveCSS("cursor", "pointer");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await current.click();
  await expect(page.getByRole("tooltip")).toContainText(
    "current exchange rate",
  );
  await page.getByRole("heading", { name: "Transactions" }).click();
  await expect(page.getByRole("tooltip")).toHaveCount(0);
});

test("offscreen recent dates load one batch only after scrolling into view", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await page.route(BULK_URL, (route) =>
    route.fulfill({ json: bulkResponse() }),
  );
  await showTransactions(page, [
    ...Array.from({ length: 40 }, () => TODAY_TIMESTAMP),
    RECENT_TIMESTAMP,
  ]);
  await expect(requestButton(page)).not.toBeInViewport();
  expect(requests).toEqual([]);
  await requestButton(page).scrollIntoViewIfNeeded();
  await expect(historicalAmount(page)).toBeVisible();
  expect(requests).toEqual([BULK_URL]);
});

test("history appears after the local day and the UTC candle have both finished", async ({
  page,
}) => {
  const beforeMidnight = new Date("2026-12-09T21:59:59Z");
  await page.clock.install({ time: beforeMidnight });
  await page.clock.pauseAt(beforeMidnight);
  await page.route(BULK_URL, (route) =>
    route.fulfill({ json: bulkResponse(UTC_DAY + DAY) }),
  );
  await showTransactions(page, [TODAY_TIMESTAMP]);
  await expect(historicalAmount(page)).toHaveCount(0);
  await page.clock.fastForward(2000);
  await expect(loadingButton(page)).toHaveCount(0);
  await expect(requestButton(page)).toHaveCount(0);
  await page.clock.fastForward(2 * 60 * 60 * 1000);
  await expect(historicalAmount(page)).toBeVisible();
});

test("a full persistent store still allows batch and manual prices in memory", async ({
  page,
}) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Storage full", "QuotaExceededError");
    };
  });
  await page.route(BULK_URL, (route) =>
    route.fulfill({ json: bulkResponse() }),
  );
  await mockTrades(page);
  await showTransactions(page, [RECENT_TIMESTAMP, OLD_TIMESTAMP]);
  await expect(historicalAmount(page)).toHaveCount(1);
  await requestButton(page).click();
  await expect(historicalAmount(page)).toHaveCount(2);
});

test.describe("touch hints", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });
  test("tapping a magnifier loads without a popup; tapping the price opens its explanation", async ({
    page,
  }) => {
    await mockTrades(page);
    await showTransactions(page, [OLD_TIMESTAMP]);
    await requestButton(page).tap();
    await expect(historicalAmount(page)).toBeVisible();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await historicalAmount(page).tap();
    await expect(page.getByRole("tooltip")).toContainText("Kraken");
    await expect(page.getByText("Tx hash:", { exact: true })).toHaveCount(0);
    await historicalAmount(page).tap();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Current value: ~400.00 EUR" })
      .tap();
    await expect(page.getByRole("tooltip")).toContainText(
      "current exchange rate",
    );
    await page.getByRole("heading", { name: "Transactions" }).tap();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
  });
});

test("the oldest of 720 completed UTC days is included, but the preceding day needs a click", async ({
  page,
}) => {
  const requests = requestsToKraken(page);
  await page.route(BULK_URL, (route) =>
    route.fulfill({ json: bulkResponse() }),
  );
  await showTransactions(page, [
    UTC_DAY - 720 * DAY + 3600,
    UTC_DAY - 721 * DAY + 3600,
  ]);
  await expect(historicalAmount(page)).toHaveCount(1);
  await expect(requestButton(page)).toHaveCount(1);
  expect(requests).toEqual([BULK_URL]);
});
