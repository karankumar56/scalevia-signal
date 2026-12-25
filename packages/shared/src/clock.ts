export interface Clock {
  now(): Date;
  nowIso(): string;
}

export const systemClock: Clock = {
  now: () => new Date(),
  nowIso: () => new Date().toISOString(),
};

/** Tests get deterministic time without patching Date globally. */
export const fixedClock = (iso: string): Clock => {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) {
    throw new Error(`fixedClock requires a valid ISO timestamp, received: ${iso}`);
  }
  return { now: () => new Date(at.getTime()), nowIso: () => at.toISOString() };
};

const DAY_MS = 86_400_000;

export const daysBetween = (fromIso: string, toIso: string): number =>
  (new Date(toIso).getTime() - new Date(fromIso).getTime()) / DAY_MS;

export const isStale = (
  observedAtIso: string,
  maxAgeDays: number,
  clock: Clock = systemClock,
): boolean => daysBetween(observedAtIso, clock.nowIso()) > maxAgeDays;
