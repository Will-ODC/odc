import type { PollTheme } from "./api.js";

/** Keep the poll's own option order; new options go last (never by votes). */
export function keepOrder(prev: PollTheme[], next: PollTheme[]): PollTheme[] {
  const pos = new Map(prev.map((t, i) => [t.optionId, i]));
  const at = (t: PollTheme) => pos.get(t.optionId) ?? prev.length;
  return [...next].sort((a, b) => at(a) - at(b));
}
