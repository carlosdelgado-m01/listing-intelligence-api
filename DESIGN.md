# Listing Intelligence API: design

Public portfolio project by Carlos Delgado. It mirrors, with fully synthetic
data, the shape of a production listing platform: read only API over an
internal database, API keys, signed cursor pagination, deal scoring with
numeric reasons, and idempotent feed ingestion. No real MLS data, no code
from any private project.

## Decisions

- Fastify over Hono: schema driven validation and serialization, mature
  plugin ecosystem, and it matches the author's production profile.
- Prisma + PostgreSQL as the single source of truth. Listings, API keys,
  ingestion events and audit counters live in Postgres.
- Redis only for rate limiting. Fixed window counters per API key and per IP
  with atomic INCR + EXPIRE. If Redis is down, the limiter fails open and
  logs, because availability of a read API beats perfect limiting. This is
  documented, not hidden.
- Signed cursor: base64url JSON payload plus HMAC-SHA256 signature with a
  server only secret. The cursor binds the filter hash, so a cursor cannot
  be replayed against different filters. Page depth is capped.
- API keys: 256 bit random secret, shown once, stored as SHA-256 hash with a
  visible prefix for identification. Scope `listings:read`. Expiry and
  revocation supported. Unknown, revoked, expired and malformed keys all
  return the identical 401 body. Insufficient scope returns 403.
- Deals: comparable group is city + intent + type + beds. Median price and
  median price per sqft computed in SQL-friendly batches in the service.
  Score from three numeric signals: percent below group median, percent
  drop from originalPrice, daysOnMarket. Every deal returns its reasons in
  numbers. No marketing language.
- Ingestion: idempotent command (`pnpm ingest`) applying a synthetic delta
  feed. Upsert by synthetic MLS id, change detection by content hash, event
  log rows for created, price_changed, status_changed and withdrawn.
  Running it twice changes nothing the second time. BullMQ is roadmap: the
  command boundary is already a pure function over a feed payload, so moving
  it into a worker later is mechanical. Adding a queue now would add moving
  parts without changing behaviour for a single node demo.
- Synthetic seed: deterministic PRNG with fixed seed, about 2,000 listings
  across generic Florida city names, sale and rent, placeholder photos as
  local paths served by the API itself (no external URLs).
- Observability: `/healthz`, `/metrics` with request counters and latency
  histogram buckets in plain text, structured JSON logs via Fastify logger,
  error bodies without internals.
- OpenAPI: generated from Fastify schemas with @fastify/swagger, served at
  `/docs` and `/openapi.json`.

## Non goals

No write API for listings, no user accounts, no frontend, no real data,
no scraping. This is the read and intelligence layer only.
