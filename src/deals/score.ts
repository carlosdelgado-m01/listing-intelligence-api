import type { ListingType } from '@prisma/client';
import { toMoney } from '../listings/serialize.js';
import type { ListingRow } from '../listings/store.js';

export const MIN_GROUP_SIZE = 8;
export const DEFAULT_MIN_SCORE = 25;

/** Each signal earns points linearly until its cap. The points add up to 100. */
export const SCORE_WEIGHTS = {
  pctBelowMedian: { points: 50, cap: 30 },
  pctDropFromOriginal: { points: 30, cap: 25 },
  daysOnMarket: { points: 20, cap: 180 },
} as const;

export interface DealSignals {
  /** Zero when the price is at or above the median. */
  pctBelowMedian: number;
  /** Zero when the price never dropped. */
  pctDropFromOriginal: number;
  daysOnMarket: number;
}

/** Statistics over every active listing in the group, the scored one included. */
export interface ComparableGroup {
  count: number;
  medianPrice: number;
  medianPricePerSqft: number;
}

export interface Deal {
  listing: ListingRow;
  score: number;
  signals: DealSignals;
  comparables: ComparableGroup;
  reasons: string[];
}

const TYPE_LABELS: Record<ListingType, string> = {
  SINGLE_FAMILY: 'single family',
  CONDO: 'condo',
  TOWNHOUSE: 'townhouse',
  APARTMENT: 'apartment',
};

function round(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const upper = sorted[middle];
  if (upper === undefined) throw new Error('Cannot take the median of an empty list');
  return sorted.length % 2 === 1 ? upper : ((sorted[middle - 1] ?? upper) + upper) / 2;
}

function percentBelow(price: number, reference: number): number {
  return reference > price ? ((reference - price) / reference) * 100 : 0;
}

export function dealSignals(
  listing: Pick<ListingRow, 'price' | 'originalPrice' | 'daysOnMarket'>,
  medianPrice: number,
): DealSignals {
  return {
    pctBelowMedian: percentBelow(listing.price, medianPrice),
    pctDropFromOriginal: percentBelow(listing.price, listing.originalPrice ?? 0),
    daysOnMarket: listing.daysOnMarket,
  };
}

/** Returns 0 to 100, rounded to one decimal. */
export function scoreDeal(signals: DealSignals): number {
  let score = 0;
  for (const name of ['pctBelowMedian', 'pctDropFromOriginal', 'daysOnMarket'] as const) {
    const { points, cap } = SCORE_WEIGHTS[name];
    score += (points * Math.min(Math.max(signals[name], 0), cap)) / cap;
  }
  return round(score, 1);
}

/** Signals that would print as zero are left out. */
export function dealReasons(
  listing: ListingRow,
  signals: DealSignals,
  group: Pick<ComparableGroup, 'count' | 'medianPrice'>,
): string[] {
  const reasons: string[] = [];
  const below = signals.pctBelowMedian.toFixed(1);
  if (below !== '0.0') {
    const size = listing.beds === 0 ? 'studio' : `${listing.beds} bed`;
    const place = `${listing.city} ${TYPE_LABELS[listing.type]} ${size}`;
    const reference = toMoney(Math.round(group.medianPrice), listing.intent).display;
    reasons.push(
      `${below}% below the ${place} median of ${reference} across ${group.count} comparable listings`,
    );
  }
  const drop = signals.pctDropFromOriginal.toFixed(1);
  if (drop !== '0.0' && listing.originalPrice !== null) {
    const original = toMoney(listing.originalPrice, listing.intent).display;
    reasons.push(`price dropped ${drop}% from original ${original}`);
  }
  if (signals.daysOnMarket > 0) {
    reasons.push(`listed ${signals.daysOnMarket} ${signals.daysOnMarket === 1 ? 'day' : 'days'}`);
  }
  return reasons;
}

/**
 * Expects active listings only. City names are compared ignoring case. Groups smaller than MIN_GROUP_SIZE are skipped
 * because their median says little. Best score first, ties broken by id.
 */
export function findDeals(
  listings: readonly ListingRow[],
  { limit, minScore = DEFAULT_MIN_SCORE }: { limit: number; minScore?: number | undefined },
): Deal[] {
  const groups = Map.groupBy(listings, (row) =>
    JSON.stringify([row.city.toLowerCase(), row.intent, row.type, row.beds]),
  );

  const deals: Deal[] = [];
  for (const members of groups.values()) {
    if (members.length < MIN_GROUP_SIZE) continue;
    const comparables: ComparableGroup = {
      count: members.length,
      medianPrice: median(members.map((row) => row.price)),
      medianPricePerSqft: median(members.map((row) => row.price / row.sqft)),
    };
    for (const listing of members) {
      const signals = dealSignals(listing, comparables.medianPrice);
      const score = scoreDeal(signals);
      if (score < minScore) continue;
      const reasons = dealReasons(listing, signals, comparables);
      deals.push({ listing, score, signals, comparables, reasons });
    }
  }
  return deals
    .sort((a, b) => b.score - a.score || (a.listing.id < b.listing.id ? -1 : 1))
    .slice(0, limit);
}

export function roundSignals(signals: DealSignals): DealSignals {
  return {
    pctBelowMedian: round(signals.pctBelowMedian, 1),
    pctDropFromOriginal: round(signals.pctDropFromOriginal, 1),
    daysOnMarket: signals.daysOnMarket,
  };
}

export function serializeComparables(group: ComparableGroup, listing: ListingRow) {
  return {
    count: group.count,
    medianPrice: toMoney(Math.round(group.medianPrice), listing.intent),
    medianPricePerSqft: round(group.medianPricePerSqft, 2),
  };
}
