// Shared by export.ts and score.ts: the cached bars and universe.
import { readFileSync, existsSync } from "node:fs";
import type { Bar } from "../../src/indicators.ts";

export const DIR = "data/ml-entry";
export const bars = (t: string): Bar[] =>
  existsSync(`${DIR}/bars/${t}.json`) ? JSON.parse(readFileSync(`${DIR}/bars/${t}.json`, "utf8")) : [];
export const universe = (): { tickers: string[]; sectors: Record<string, string>; failed: string[] } =>
  JSON.parse(readFileSync(`${DIR}/universe.json`, "utf8"));
