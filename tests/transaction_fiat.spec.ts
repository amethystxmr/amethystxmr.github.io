import { expect, test, type Page } from "@playwright/test";
import { createServer, type ViteDevServer } from "vite";

const OLD_TIMESTAMP = Date.parse("2017-08-31T12:00:00Z") / 1000;
const TODAY_TIMESTAMP = Date.parse("2026-12-09T08:00:00Z") / 1000;
const PRICE_API = "https://api.kraken.com/0/public/Trades?*";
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

test("shows both values, deduplicates dates and reuses the persistent cache", async ({
  page,
}) => {
  const requests: string[] = [];
  await page.route(PRICE_API, async (route) => {
    const url = new URL(route.request().url());
    const since = url.searchParams.get("since") ?? "0";
    requests.push(since);
    expect(url.searchParams.get("pair")).toBe("XMREUR");
    expect(url.searchParams.get("count")).toBe("1");
    await route.fulfill({ json: priceResponse(since) });
  });

  await showTransactions(page, [OLD_TIMESTAMP, OLD_TIMESTAMP + 3600]);
  const historical = page.getByRole("button", {
    name: "Value on transaction date: ~200.00 EUR",
    exact: true,
  });
  await expect(historical).toHaveCount(2);
  await expect(
    page.getByRole("button", {
      name: "Current value: ~400.00 EUR",
      exact: true,
    }),
  ).toHaveCount(2);
  expect(requests).toEqual(["1504126800000000000"]);

  await historical.first().hover();
  await expect(historical.first()).toHaveCSS("cursor", "pointer");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await historical.first().click();
  await expect(page.getByRole("tooltip")).toContainText(
    "Kraken's first XMR/EUR trade",
  );
  await expect(page.getByRole("tooltip")).toContainText("Europe/Helsinki");
  await expect(page.getByText("Tx hash:", { exact: true })).toHaveCount(0);
  await historical.first().click();
  await expect(page.getByRole("tooltip")).toHaveCount(0);

  await showTransactions(page, [OLD_TIMESTAMP]);
  await expect(historical).toHaveCount(1);
  expect(requests).toHaveLength(1);
});

test("today, future and missing dates show only the current value", async ({
  page,
}) => {
  let requests = 0;
  await page.route(PRICE_API, async (route) => {
    requests += 1;
    await route.fulfill({ status: 500 });
  });
  await showTransactions(page, [TODAY_TIMESTAMP, TODAY_TIMESTAMP + 86400, 0]);
  await expect(
    page.getByRole("button", { name: /^Current value:/ }),
  ).toHaveCount(3);
  await expect(
    page.getByRole("button", { name: /^Value on transaction date:/ }),
  ).toHaveCount(0);
  expect(requests).toBe(0);
});

test("a local yesterday still gets its own value near UTC midnight", async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date("2026-12-08T22:30:00Z"));
  const requests: string[] = [];
  await page.route(PRICE_API, async (route) => {
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    requests.push(since);
    await route.fulfill({ json: priceResponse(since) });
  });
  await showTransactions(page, [Date.parse("2026-12-08T21:30:00Z") / 1000]);
  await expect(
    page.getByRole("button", {
      name: "Value on transaction date: ~200.00 EUR",
    }),
  ).toBeVisible();
  expect(requests).toEqual(["1796680800000000000"]);
});

test("an unavailable historical rate is retried after reopening and never replaces the current value", async ({
  page,
}) => {
  let requests = 0;
  await page.route(PRICE_API, async (route) => {
    requests += 1;
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    await route.fulfill(
      requests === 1
        ? { status: 429, json: { error: ["EAPI:Rate limit exceeded"] } }
        : { json: priceResponse(since) },
    );
  });
  await showTransactions(page, [OLD_TIMESTAMP]);
  await expect(
    page.getByRole("button", {
      name: "Value on transaction date: Unavailable",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Current value: ~400.00 EUR" }),
  ).toBeVisible();
  await showTransactions(page, [OLD_TIMESTAMP]);
  await expect(
    page.getByRole("button", {
      name: "Value on transaction date: ~200.00 EUR",
    }),
  ).toBeVisible();
  expect(requests).toBe(2);
});

test("rejects a trade from another day instead of caching an incorrect historical rate", async ({
  page,
}) => {
  await page.route(PRICE_API, async (route) => {
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    await route.fulfill({ json: priceResponse(since, "100.00", 86400) });
  });
  await showTransactions(page, [OLD_TIMESTAMP], null);
  await expect(
    page.getByRole("button", {
      name: "Value on transaction date: Unavailable",
    }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Current value: Fiat unavailable" }),
  ).toBeVisible();
});

test("current value hints open on click or keyboard activation and close with Escape", async ({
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

test("offscreen transactions request history only after scrolling into view", async ({
  page,
}) => {
  let requests = 0;
  await page.route(PRICE_API, async (route) => {
    requests += 1;
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    await route.fulfill({ json: priceResponse(since) });
  });
  await showTransactions(page, [
    ...Array.from({ length: 40 }, () => TODAY_TIMESTAMP),
    OLD_TIMESTAMP,
  ]);
  const historical = page.getByRole("button", {
    name: /^Value on transaction date:/,
  });
  await expect(historical).not.toBeInViewport();
  expect(requests).toBe(0);
  await historical.scrollIntoViewIfNeeded();
  await expect(historical).toHaveText("~200.00 EUR");
  expect(requests).toBe(1);
});

test("today's transaction gains a historical value after local midnight", async ({
  page,
}) => {
  const beforeMidnight = new Date("2026-12-09T21:59:59Z");
  await page.clock.install({ time: beforeMidnight });
  await page.clock.pauseAt(beforeMidnight);
  await page.route(PRICE_API, async (route) => {
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    await route.fulfill({ json: priceResponse(since) });
  });
  await showTransactions(page, [TODAY_TIMESTAMP]);
  await expect(
    page.getByRole("button", { name: /^Value on transaction date:/ }),
  ).toHaveCount(0);
  await page.clock.fastForward(2000);
  await expect(
    page.getByRole("button", {
      name: "Value on transaction date: ~200.00 EUR",
    }),
  ).toBeVisible();
});

test("prices still load when persistent storage is full", async ({ page }) => {
  await page.addInitScript(() => {
    Storage.prototype.setItem = () => {
      throw new DOMException("Storage full", "QuotaExceededError");
    };
  });
  await page.route(PRICE_API, async (route) => {
    const since =
      new URL(route.request().url()).searchParams.get("since") ?? "0";
    await route.fulfill({ json: priceResponse(since) });
  });
  await showTransactions(page, [OLD_TIMESTAMP]);
  await expect(
    page.getByRole("button", {
      name: "Value on transaction date: ~200.00 EUR",
    }),
  ).toBeVisible();
});

test.describe("touch hints", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
  });

  test("tap toggles each hint without expanding the transaction, and tapping outside closes it", async ({
    page,
  }) => {
    await page.route(PRICE_API, async (route) => {
      const since =
        new URL(route.request().url()).searchParams.get("since") ?? "0";
      await route.fulfill({ json: priceResponse(since) });
    });
    await showTransactions(page, [OLD_TIMESTAMP]);
    const current = page.getByRole("button", {
      name: "Current value: ~400.00 EUR",
    });
    const historical = page.getByRole("button", {
      name: "Value on transaction date: ~200.00 EUR",
    });
    await historical.tap();
    await expect(page.getByRole("tooltip")).toContainText("Kraken");
    await expect(page.getByText("Tx hash:", { exact: true })).toHaveCount(0);
    await historical.tap();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    await current.tap();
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
