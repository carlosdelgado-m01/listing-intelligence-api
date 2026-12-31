import type { ListingIntent } from '@prisma/client';
import type { ListingRow } from './store.js';

export interface Money {
  amount: number;
  currency: 'USD';
  period: 'month' | null;
  display: string;
}

const dollars = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  maximumFractionDigits: 0,
});

export function toMoney(amount: number, intent: ListingIntent): Money {
  const isRent = intent === 'RENT';
  return {
    amount,
    currency: 'USD',
    period: isRent ? 'month' : null,
    display: `${dollars.format(amount)}${isRent ? '/mo' : ''}`,
  };
}

export function serializeListing(row: ListingRow) {
  return {
    id: row.id,
    mlsId: row.mlsId,
    title: row.title,
    city: row.city,
    community: row.community,
    intent: row.intent,
    type: row.type,
    status: row.status,
    price: toMoney(row.price, row.intent),
    originalPrice: row.originalPrice === null ? null : toMoney(row.originalPrice, row.intent),
    beds: row.beds,
    baths: row.baths,
    sqft: row.sqft,
    daysOnMarket: row.daysOnMarket,
    photoUrl: row.photoPath,
  };
}
