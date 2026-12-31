# Listing Intelligence API: design

Public portfolio project by Carlos Delgado. It mirrors, with fully synthetic
data, the shape of a production listing platform: read only API over an
internal database, API keys, signed cursor pagination, deal scoring with
numeric reasons, and idempotent feed ingestion. No real MLS data, no code
from any private project.

## Decisions

- Fastify over Hono: schema driven validation and serialization, mature
  plugin ecosystem, and it matches the author's production profile.
- Prisma + PostgreSQL as the single source of truth. Listings, API keys
  and ingestion events live in Postgres. Request counters do not: they are
  in-memory metrics, kept per process and lost on restart. There is no
  persistent audit log of requests.
- Redis only for rate limiting. Fixed window counters per API key and per IP,
  incremented and expired in one atomic script. A fixed window allows a burst
  of up to twice the limit across a window boundary. If Redis is down, the
  limiter fails open and logs: requests are then not limited at all, because
  availability of a read API beats perfect limiting. IPv6 clients are counted
  per /64.
- Client address: `X-Forwarded-For` is ignored unless `TRUST_PROXY` names the
  proxy IPs or a hop count. A hop count cannot verify who is connecting, so it
  is only safe when the API is reachable through the proxy alone.
- Signed cursor: base64url JSON payload plus HMAC-SHA256 signature with a
  server only secret. The cursor binds the filter hash, so a cursor cannot
  be replayed against different filters. Page depth is capped to control
  query cost. The cap is not an anti-scraping measure: a client can still
  walk the data by splitting it with filters, such as price ranges.
- API keys: 256 bit random secret, shown once, stored as SHA-256 hash with a
  visible prefix for identification. Scope `listings:read`. Expiry and
  revocation supported. Unknown, revoked, expired and malformed keys all
  return the identical 401 body. Insufficient scope returns 403.
- Deals: comparable group is city + intent + type + beds. City names are compared ignoring case. Each request loads the matching active
  rows with one query and computes median price and median price per sqft in
  memory, which is fine for a few thousand active rows. To scale, compute the
  medians in Postgres (`percentile_cont` with `GROUP BY`) into a materialized
  view refreshed after each ingest.
  Score from three numeric signals: percent below group median, percent
  drop from originalPrice, daysOnMarket. Every deal returns its reasons in
  numbers. No marketing language.
- Ingestion: idempotent command (`pnpm ingest`) applying a synthetic delta
  feed. Upsert by synthetic MLS id, change detection by content hash, event
  log rows for created, price_changed, status_changed and withdrawn.
  Running it twice changes nothing the second time. The whole feed is
  validated before the first write: repeated ids, ids both listed and
  withdrawn, and out of range numbers reject it. A Postgres advisory lock
  makes a second concurrent run fail with a clear error, and the command
  refuses to run on an empty listings table. BullMQ is roadmap: the
  work is already one function over a store and a feed payload, so moving it
  into a worker later is mechanical. Adding a queue now would add moving
  parts without changing behaviour for a single node demo.
- Synthetic seed: deterministic PRNG with fixed seed, about 2,000 listings
  across generic Florida city names, sale and rent, placeholder photos as
  local paths served by the API itself (no external URLs).
- Observability: `/healthz` checks the database only, not Redis, because the
  API keeps answering without Redis. Its result is cached for 3 seconds and
  concurrent checks share one ping, so a state change can show up late by
  that much. `/metrics` with request counters and latency
  histogram buckets in plain text, structured JSON logs via Fastify logger,
  error bodies without internals.
- OpenAPI: generated from Fastify schemas with @fastify/swagger, served at
  `/docs` and `/openapi.json`.

## First API key with Docker

`CURSOR_SECRET` has no default in `docker-compose.yml` and production rejects
the values published in this repository. Compose reads it from the environment
or from `.env`, so keep the same value for later `docker compose` commands:

```sh
export CURSOR_SECRET="$(openssl rand -hex 32)"
docker compose up -d --build --wait
docker compose exec api node dist/cli/keys.js create --name demo
```

The key is printed once. Use it from the same machine, since the API is
published on 127.0.0.1 only:

```sh
curl -H "Authorization: Bearer <key>" "http://127.0.0.1:3000/v1/listings?limit=5"
```

Outside Docker, after `pnpm build`, the same command is
`pnpm key:create:dist --name demo`.

## Non goals

No write API for listings, no user accounts, no frontend, no real data,
no scraping. This is the read and intelligence layer only.
