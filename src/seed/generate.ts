import type { ListingIntent, ListingStatus, ListingType } from '@prisma/client';
import { contentHash, type ListingContent } from '../listings/contentHash.js';
import { PLACEHOLDER_PHOTO_COUNT, placeholderPhotoPath } from '../listings/photos.js';
import { floatBetween, intBetween, mulberry32, pick, pickWeighted, type Random } from './prng.js';

export const SEED = 20_260_101;
export const SEED_COUNT = 2000;

export const PRICE_RANGE = {
  SALE: { min: 150_000, max: 2_500_000, step: 1000 },
  RENT: { min: 900, max: 6500, step: 25 },
} as const;

export type SeedListing = ListingContent & { contentHash: string };

interface CityProfile {
  name: string;
  salePerSqft: number;
  rentPerSqft: number;
  communities: readonly string[];
}

/** Real city names; the communities and price levels are invented. */
const CITIES: readonly CityProfile[] = [
  {
    name: 'Miami',
    salePerSqft: 480,
    rentPerSqft: 2.9,
    communities: ['Lantern Quay', 'Calusa Row', 'Mirador Flats', 'Tidewell'],
  },
  {
    name: 'Orlando',
    salePerSqft: 250,
    rentPerSqft: 1.8,
    communities: ['Cypress Hollow Park', 'Juniper Trace', 'Lake Orrin', 'Fenwick Green'],
  },
  {
    name: 'Tampa',
    salePerSqft: 280,
    rentPerSqft: 2,
    communities: ['Harborline', 'Osprey Fold', 'Bramble Point', 'Old Foundry'],
  },
  {
    name: 'Jacksonville',
    salePerSqft: 235,
    rentPerSqft: 1.7,
    communities: ['Marshgate', 'Pinder Creek', 'Stonewick', 'Ferry Bend'],
  },
  {
    name: 'Fort Lauderdale',
    salePerSqft: 400,
    rentPerSqft: 2.6,
    communities: ['Canal Eleven', 'Pelican Reach', 'Sandbar Terrace', 'Kestrel Isle'],
  },
  {
    name: 'West Palm Beach',
    salePerSqft: 370,
    rentPerSqft: 2.4,
    communities: ['Banyan Loop', 'Merrow Park', 'Saltgrass', 'Orchard Lock'],
  },
  {
    name: 'Naples',
    salePerSqft: 460,
    rentPerSqft: 2.7,
    communities: ['Heronsfield', 'Gulf Hammock Walk', 'Seagrape Court', 'Whitcombe Shores'],
  },
  {
    name: 'Sarasota',
    salePerSqft: 340,
    rentPerSqft: 2.2,
    communities: ['Palmetto Arch', 'Quill Bay', 'Mangrove Landing', 'Alder Key'],
  },
];

export const SEED_CITIES: readonly string[] = CITIES.map((city) => city.name);

interface TypeProfile {
  label: string;
  beds: readonly (readonly [number, number])[];
  baseSqft: number;
  sqftPerBed: number;
  priceFactor: number;
}

const TYPES: Record<ListingType, TypeProfile> = {
  SINGLE_FAMILY: {
    label: 'single family home',
    beds: [[2, 10], [3, 40], [4, 35], [5, 15]],
    baseSqft: 600,
    sqftPerBed: 460,
    priceFactor: 1.05,
  },
  CONDO: {
    label: 'condo',
    beds: [[1, 30], [2, 50], [3, 20]],
    baseSqft: 420,
    sqftPerBed: 360,
    priceFactor: 1.1,
  },
  TOWNHOUSE: {
    label: 'townhouse',
    beds: [[2, 30], [3, 55], [4, 15]],
    baseSqft: 550,
    sqftPerBed: 400,
    priceFactor: 1,
  },
  APARTMENT: {
    label: 'apartment',
    beds: [[0, 10], [1, 40], [2, 40], [3, 10]],
    baseSqft: 430,
    sqftPerBed: 320,
    priceFactor: 0.95,
  },
};

const TYPE_WEIGHTS: Record<ListingIntent, readonly (readonly [ListingType, number])[]> = {
  SALE: [['SINGLE_FAMILY', 45], ['CONDO', 30], ['TOWNHOUSE', 20], ['APARTMENT', 5]],
  RENT: [['SINGLE_FAMILY', 15], ['CONDO', 25], ['TOWNHOUSE', 15], ['APARTMENT', 45]],
};

const STATUS_WEIGHTS: readonly (readonly [ListingStatus, number])[] = [
  ['ACTIVE', 80],
  ['PENDING', 9],
  ['CLOSED', 7],
  ['WITHDRAWN', 4],
];

function roundTo(value: number, step: number): number {
  return Math.round(value / step) * step;
}

function buildTitle(beds: number, label: string, place: string): string {
  return beds === 0 ? `Studio ${label} in ${place}` : `${beds} bed ${label} in ${place}`;
}

function generateListing(random: Random, index: number): SeedListing {
  const city = pick(random, CITIES);
  const intent = pickWeighted<ListingIntent>(random, [['SALE', 60], ['RENT', 40]]);
  const type = pickWeighted(random, TYPE_WEIGHTS[intent]);
  const profile = TYPES[type];
  const community = random() < 0.85 ? pick(random, city.communities) : null;

  const beds = pickWeighted(random, profile.beds);
  const baths = Math.max(1, beds - 1 + intBetween(random, 0, 3) / 2);
  const sqft = roundTo(
    (profile.baseSqft + beds * profile.sqftPerBed) * floatBetween(random, 0.85, 1.2),
    5,
  );

  const range = PRICE_RANGE[intent];
  // Rent per square foot falls as units get larger; rentPerSqft is the 1000 sqft level.
  const perSqft =
    intent === 'SALE' ? city.salePerSqft : city.rentPerSqft * (1000 / sqft) ** 0.3;
  const rawPrice = sqft * perSqft * profile.priceFactor * floatBetween(random, 0.78, 1.25);
  const price = Math.min(range.max, Math.max(range.min, roundTo(rawPrice, range.step)));
  const priceDrop = roundTo(price * floatBetween(random, 0.02, 0.18), range.step);
  const originalPrice = random() < 0.35 ? price + Math.max(range.step, priceDrop) : null;

  const content: ListingContent = {
    mlsId: `SYN-${String(index + 1).padStart(6, '0')}`,
    title: buildTitle(beds, profile.label, community ? `${community}, ${city.name}` : city.name),
    city: city.name,
    community,
    intent,
    type,
    status: pickWeighted(random, STATUS_WEIGHTS),
    price,
    originalPrice,
    beds,
    baths,
    sqft,
    daysOnMarket: intBetween(random, 0, 240),
    photoPath: placeholderPhotoPath(intBetween(random, 1, PLACEHOLDER_PHOTO_COUNT)),
  };
  return { ...content, contentHash: contentHash(content) };
}

/** Pure: the same count and seed always produce the same listings. */
export function generateListings(count: number = SEED_COUNT, seed: number = SEED): SeedListing[] {
  const random = mulberry32(seed);
  return Array.from({ length: count }, (_, index) => generateListing(random, index));
}
