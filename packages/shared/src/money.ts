/**
 * Money is never a float. Research cost accounting drives real budget limits,
 * so rounding drift becomes a billing dispute.
 */
export interface Money {
  readonly minorUnits: number;
  readonly currency: string;
}

const ISO_CURRENCY = /^[A-Z]{3}$/;

export const money = (minorUnits: number, currency: string): Money => {
  if (!Number.isInteger(minorUnits)) {
    throw new Error(`minorUnits must be an integer, received ${minorUnits}`);
  }
  if (!ISO_CURRENCY.test(currency)) {
    throw new Error(`currency must be a 3-letter ISO code, received ${currency}`);
  }
  return { minorUnits, currency };
};

export const fromMajor = (major: number, currency: string): Money =>
  money(Math.round(major * 100), currency);

export const addMoney = (a: Money, b: Money): Money => {
  assertSameCurrency(a, b);
  return money(a.minorUnits + b.minorUnits, a.currency);
};

export const totalMoney = (entries: readonly Money[], currency: string): Money =>
  entries.reduce<Money>(
    (acc, entry) => {
      assertSameCurrency(acc, entry);
      return money(acc.minorUnits + entry.minorUnits, currency);
    },
    money(0, currency),
  );

export const isWithinBudget = (spent: Money, cap: Money): boolean => {
  assertSameCurrency(spent, cap);
  return spent.minorUnits <= cap.minorUnits;
};

const assertSameCurrency = (a: Money, b: Money): void => {
  if (a.currency !== b.currency) {
    throw new Error(`currency mismatch: ${a.currency} vs ${b.currency}`);
  }
};
