import React from "react";
import { Hint, useIsUnmountedRef } from "../ui";
import { toFiat } from "../utils";
import {
  getHistoricalPriceDay,
  getHistoricalXmrPrice,
  getCachedHistoricalXmrPrice,
  HISTORICAL_XMR_PRICE_UPDATED_EVENT,
  isRecentHistoricalPriceDay,
  requestHistoricalXmrPrice,
} from "./historicalXmrPrice";

export function TransactionFiatAmount({
  amount,
  timestamp,
  price,
  currentDayTimestamp,
}: {
  amount: bigint;
  timestamp: bigint;
  price: number | null;
  currentDayTimestamp: number;
}) {
  const rootRef = React.useRef<HTMLSpanElement | null>(null);
  const isUnmountedRef = useIsUnmountedRef();
  const [visible, setVisible] = React.useState(false);
  const [historical, setHistorical] = React.useState<{
    dayStart: number;
    price: number | null;
    loading: boolean;
  } | null>(null);
  const day = getHistoricalPriceDay(timestamp, currentDayTimestamp);
  const dayStart = day?.start;
  const dayEnd = day?.end;

  React.useEffect(() => {
    const root = rootRef.current;
    if (visible || dayStart === undefined || !root) {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "200px" },
    );
    observer.observe(root);
    return () => observer.disconnect();
  }, [dayStart, visible]);

  React.useEffect(() => {
    if (!visible || dayStart === undefined || dayEnd === undefined) {
      return;
    }
    let cancelled = false;
    const day = { start: dayStart, end: dayEnd };
    const cached = getCachedHistoricalXmrPrice(day);
    setHistorical({
      dayStart,
      price: cached,
      loading:
        cached === null && isRecentHistoricalPriceDay(day, currentDayTimestamp),
    });
    const onCacheUpdated = () => {
      const price = getCachedHistoricalXmrPrice(day);
      if (price !== null) {
        setHistorical({ dayStart, price, loading: false });
      }
    };
    window.addEventListener(HISTORICAL_XMR_PRICE_UPDATED_EVENT, onCacheUpdated);
    void getHistoricalXmrPrice(day, currentDayTimestamp).then(
      (historicalPrice) => {
        if (!cancelled) {
          setHistorical({ dayStart, price: historicalPrice, loading: false });
        }
      },
    );
    return () => {
      cancelled = true;
      window.removeEventListener(
        HISTORICAL_XMR_PRICE_UPDATED_EVENT,
        onCacheUpdated,
      );
    };
  }, [currentDayTimestamp, dayEnd, dayStart, visible]);

  const requestPrice = () => {
    if (!day) {
      return;
    }
    const requestedDayStart = day.start;
    setHistorical({ dayStart: requestedDayStart, price: null, loading: true });
    void requestHistoricalXmrPrice(day).then((price) => {
      if (!isUnmountedRef.current) {
        setHistorical((previous) =>
          previous?.dayStart === requestedDayStart
            ? { dayStart: requestedDayStart, price, loading: false }
            : previous,
        );
      }
    });
  };

  const currentValue =
    price !== null
      ? `~${toFiat(amount, price).toFixed(2)} EUR`
      : "Fiat unavailable";
  const loaded = historical !== null && historical.dayStart === dayStart;
  const historicalPrice = loaded ? historical.price : null;
  const loading = loaded && historical.loading;
  const historicalValue =
    historicalPrice !== null
      ? `~${toFiat(amount, historicalPrice).toFixed(2)} EUR`
      : null;
  const dateText = day
    ? new Intl.DateTimeFormat(undefined, {
        dateStyle: "medium",
        timeZone: "UTC",
      }).format(new Date(day.start * 1000))
    : "";

  return (
    <span
      ref={rootRef}
      className="flex max-w-[55vw] flex-wrap items-center justify-end gap-x-1 text-xs sm:max-w-none"
    >
      <Hint
        openOnHover={false}
        trigger={currentValue}
        label={`Current value: ${currentValue}`}
        className="text-white/75"
      >
        {price !== null
          ? `Value at the current exchange rate. 1 XMR = ${price.toFixed(2)} EUR.`
          : "The current XMR/EUR exchange rate is unavailable."}
      </Hint>
      {day && (
        <>
          <span aria-hidden="true" className="text-white/35">
            /
          </span>
          <Hint
            openOnHover={false}
            openOnClick={loading || historicalPrice !== null}
            onClick={
              !loading && historicalPrice === null ? requestPrice : undefined
            }
            trigger={
              historicalValue ?? (
                <span className="inline-flex min-w-14 items-center justify-center gap-1">
                  {loading ? (
                    <span
                      aria-hidden="true"
                      className="inline-block h-3.5 w-3.5 animate-spin rounded-full border border-current border-r-transparent"
                    />
                  ) : (
                    <svg
                      aria-hidden="true"
                      width="14"
                      height="14"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2"
                      strokeLinecap="round"
                    >
                      <circle cx="10.5" cy="10.5" r="6.5" />
                      <path d="m16 16 5 5" />
                    </svg>
                  )}
                  EUR
                </span>
              )
            }
            label={
              historicalValue !== null
                ? `Value on transaction date: ${historicalValue}`
                : loading
                  ? `Loading historical value for ${dateText} (UTC)`
                  : `Request historical value for ${dateText} (UTC) from Kraken`
            }
            className="text-white/45"
          >
            {historicalPrice !== null
              ? `Value on ${dateText}, using Kraken's opening XMR/EUR rate for that day (UTC). 1 XMR = ${historicalPrice.toFixed(2)} EUR.`
              : `Loading the historical XMR/EUR exchange rate for ${dateText} (UTC) from Kraken.`}
          </Hint>
        </>
      )}
    </span>
  );
}
