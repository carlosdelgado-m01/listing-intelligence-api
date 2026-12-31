import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { ApiError } from '../errors.js';
import { MAX_INT } from '../schemas.js';

export type FilterValue = string | number | undefined;

const payloadSchema = z.strictObject({
  v: z.literal(1),
  lastId: z.string().min(1),
  /** Outside the range of a Postgres integer the query itself would fail. */
  lastPrice: z.number().int().min(-MAX_INT - 1).max(MAX_INT),
  /** One based number of the page this cursor fetches. */
  page: z.number().int().min(2),
  filterHash: z.string(),
});

export type CursorPayload = z.infer<typeof payloadSchema>;

export interface CursorOptions {
  secret: string;
  maxPages: number;
}

/** Key order and undefined values do not change the hash. */
export function hashFilters(filters: Readonly<Record<string, FilterValue>>): string {
  const canonical = JSON.stringify(
    Object.entries(filters)
      .filter(([, value]) => value !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  return createHash('sha256').update(canonical).digest('hex');
}

function sign(encodedPayload: string, secret: string): string {
  return createHmac('sha256', secret).update(encodedPayload).digest('base64url');
}

export function encodeCursor(payload: CursorPayload, secret: string): string {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${encoded}.${sign(encoded, secret)}`;
}

function invalidCursor(): ApiError {
  return new ApiError(400, 'invalid_cursor', 'The cursor is invalid for this request');
}

/** Throws the same error for malformed, tampered and filter mismatched cursors. */
export function decodeCursor(
  cursor: string,
  filterHash: string,
  { secret, maxPages }: CursorOptions,
): CursorPayload {
  const [encoded, signature, ...rest] = cursor.split('.');
  if (!encoded || !signature || rest.length > 0) throw invalidCursor();

  // The encoded text is compared, so non canonical base64url variants also fail.
  const presented = Buffer.from(signature);
  const expected = Buffer.from(sign(encoded, secret));
  if (presented.length !== expected.length || !timingSafeEqual(presented, expected)) {
    throw invalidCursor();
  }

  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw invalidCursor();
  }
  const parsed = payloadSchema.safeParse(json);
  if (!parsed.success || parsed.data.filterHash !== filterHash) throw invalidCursor();

  // The API issues cursors up to one page past the cap, and no further.
  if (parsed.data.page > maxPages + 1) throw invalidCursor();
  if (parsed.data.page > maxPages) {
    throw new ApiError(
      400,
      'cursor_depth_exceeded',
      `Pagination is limited to ${maxPages} pages, narrow the filters instead`,
    );
  }
  return parsed.data;
}
