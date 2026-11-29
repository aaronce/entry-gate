// Data-integrity rule for index arithmetic on bar series (design.md §9, amendment 2).
//
// A vendor serves one bar series per symbol. A reused ticker (CSRA, APC, FB, PARA, ...) can join an old company's bars
// to a new company's years later, so "60 bars ahead" may cross a gap of years and pick up a fake jump. A decision is
// therefore valid only if the bars it looks back over and forward across are contiguous on the SPY calendar.
import { day, type Bar } from "./indicators.ts";

/** Date -> index on the SPY calendar. */
export function spyIndexOf(spyBars: Bar[]): Map<string, number> {
  return new Map(spyBars.map((b, i) => [day(b), i] as const));
}

/** True when bars i..j are consecutive sessions of the SPY calendar (same date offset as index offset). */
export function contiguous(dates: readonly string[], i: number, j: number, spyIdx: Map<string, number>): boolean {
  const a = spyIdx.get(dates[i]);
  const b = spyIdx.get(dates[j]);
  return a !== undefined && b !== undefined && b - a === j - i;
}

/** Longest lookback checked for gaps (the deepest feature window). */
export const LOOKBACK_CHECK = 252;
