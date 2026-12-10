import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  getHistoricalPriceDay,
  historicalXmrPrices,
} from "../../services/historicalXmrPrice";

export function useHistoricalXmrPrice(
  timestamp: bigint,
  currentDayTimestamp: number,
  enabled: boolean,
) {
  const day = getHistoricalPriceDay(timestamp, currentDayTimestamp);
  const dayStart = day?.start;
  const dayEnd = day?.end;
  const subscribe = useCallback(
    (callback: () => void) => historicalXmrPrices.subscribe(dayStart, callback),
    [dayStart],
  );
  const getSnapshot = useCallback(
    () => historicalXmrPrices.getSnapshot(dayStart),
    [dayStart],
  );
  const state = useSyncExternalStore(subscribe, getSnapshot);

  useEffect(() => {
    if (enabled && dayStart !== undefined && dayEnd !== undefined) {
      void historicalXmrPrices.load(
        { start: dayStart, end: dayEnd },
        currentDayTimestamp,
      );
    }
  }, [currentDayTimestamp, dayEnd, dayStart, enabled]);

  const requestPrice = useCallback(() => {
    if (dayStart !== undefined && dayEnd !== undefined) {
      void historicalXmrPrices.request({ start: dayStart, end: dayEnd });
    }
  }, [dayEnd, dayStart]);

  return { day, ...state, requestPrice };
}
