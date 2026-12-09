import React from "react";
import { Hint } from "../ui";
import { toFiat } from "../utils";
import {
  getHistoricalPriceDay,
  getHistoricalXmrPrice,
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
  const [visible, setVisible] = React.useState(false);
  const [historical, setHistorical] = React.useState<{
    dayStart: number;
    price: number | null;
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
    void getHistoricalXmrPrice({ start: dayStart, end: dayEnd }).then(
      (historicalPrice) => {
        if (!cancelled) {
          setHistorical({ dayStart, price: historicalPrice });
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [dayEnd, dayStart, visible]);

  const currentValue =
    price !== null
      ? `~${toFiat(amount, price).toFixed(2)} EUR`
      : "Fiat unavailable";
  const loaded = historical?.dayStart === dayStart;
  const historicalPrice = loaded ? historical?.price : null;
  const historicalValue =
    historicalPrice !== null && historicalPrice !== undefined
      ? `~${toFiat(amount, historicalPrice).toFixed(2)} EUR`
      : loaded
        ? "Unavailable"
        : "… EUR";
  const dateText = day
    ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium" }).format(
        new Date(day.start * 1000),
      )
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
            trigger={historicalValue}
            label={`Value on transaction date: ${historicalValue}`}
            className="text-white/45"
          >
            {historicalPrice !== null && historicalPrice !== undefined
              ? `Value on ${dateText}, using Kraken's first XMR/EUR trade of that day (${Intl.DateTimeFormat().resolvedOptions().timeZone}). 1 XMR = ${historicalPrice.toFixed(2)} EUR.`
              : loaded
                ? `The historical XMR/EUR exchange rate for ${dateText} is unavailable.`
                : `Loading the historical XMR/EUR exchange rate for ${dateText}.`}
          </Hint>
        </>
      )}
    </span>
  );
}
