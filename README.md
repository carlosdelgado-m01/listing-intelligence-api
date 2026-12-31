# Listing Intelligence API

A read only API for searching real estate listings and ranking them as potential deals, running entirely on synthetic data. It was built to demonstrate production patterns from a real estate platform (API keys, rate limiting, signed cursor pagination, explainable scoring and idempotent feed ingestion) without using any real MLS data.

## Features

- **Listing search** by text, city, type, intent, price, bedrooms and bathrooms. Returns `ACTIVE` listings only.
- **Listing detail** by id or synthetic MLS id. Returns `ACTIVE` and `PENDING` listings; closed and withdrawn ones answer 404.
- **Deal scoring** from 0 to 100 for `ACTIVE` listings, with the reasons stated in numbers.
- **Signed cursor pagination** bound to the filters, with a depth cap to control query cost.
- **API keys** stored as hashes, with scopes, expiry and revocation.
- **Rate limiting** per API key and per IP: fixed window counters in Redis that fail open.
- **Idempotent ingestion** of a synthetic delta feed, with change events stored in Postgres.
- **Deterministic seed** of 2,000 listings across eight Florida cities.
- **Operations**: health check, Prometheus text metrics kept in memory per process, structured JSON logs and request ids.
- **OpenAPI 3.1** document generated from the route schemas, with interactive docs.

Stack: TypeScript, Node 24, Fastify, Prisma, PostgreSQL 16, Redis 7, Vitest.

## Architecture

```mermaid
flowchart LR
  client[Client]

  subgraph api[Fastify API]
    direction LR
    ipLimit[Rate limit per IP] --> auth[API key auth]
    auth --> keyLimit[Rate limit per key]
    keyLimit --> listings[Listings search and detail]
    keyLimit --> deals[Deal scoring in memory]
    listings --- cursor[Signed cursor]
  end

  postgres[(PostgreSQL)]
  redis[(Redis)]
  seed[Seed command]
  ingest[Ingest command]

  client -->|Bearer key| ipLimit
  ipLimit --> redis
  keyLimit --> redis
  auth --> postgres
  listings --> postgres
  deals --> postgres
  seed -->|synthetic listings| postgres
  ingest -->|delta feed under advisory lock| postgres
```

The IP limit runs before authentication, so attempts to guess keys are limited too. Redis is used for nothing except rate limiting.

## Quickstart with Docker

```sh
export CURSOR_SECRET="$(openssl rand -hex 32)"
docker compose up --build -d --wait
```

Compose needs `CURSOR_SECRET` for every command, not only `up`, so export it in the shell you keep using. The API container applies migrations and seeds an empty database when it starts.

Create the first API key. It is printed once:

```sh
docker compose exec api node dist/cli/keys.js create --name demo
export API_KEY="<the key printed above>"
```

Try it:

```sh
# Homes for sale in Miami
curl -H "Authorization: Bearer $API_KEY" \
  "http://127.0.0.1:3000/v1/listings?city=Miami&intent=SALE&limit=5"

# Rentals up to $3,000 per month
curl -H "Authorization: Bearer $API_KEY" \
  "http://127.0.0.1:3000/v1/listings?city=Miami&intent=RENT&maxPrice=3000"

# One listing by its synthetic MLS id
curl -H "Authorization: Bearer $API_KEY" \
  "http://127.0.0.1:3000/v1/listings/mls/SYN-000001"

# Best deals for sale in Miami
curl -H "Authorization: Bearer $API_KEY" \
  "http://127.0.0.1:3000/v1/deals?city=Miami&intent=SALE&limit=5"

# Health check, no key needed
curl "http://127.0.0.1:3000/healthz"
```

Interactive documentation is at <http://127.0.0.1:3000/docs>.

To apply the synthetic feed inside the container, run `docker compose exec api node dist/ingest/run.js`.

> **Local demo only.** The compose file publishes every port on 127.0.0.1 and uses database credentials that are public in this repository. It is not a recipe for a public deployment.

## Local development without Docker

Requires Node 24 or later, pnpm 10, PostgreSQL 16 and Redis 7. Create a role and a database that match `.env.example`, using a Postgres superuser:

```sql
CREATE ROLE listing LOGIN PASSWORD 'listing';
CREATE DATABASE listing_intelligence OWNER listing;
```

Then run these in order:

```sh
pnpm install
cp .env.example .env
pnpm db:migrate
pnpm seed
pnpm ingest                    # optional, must come after the seed
pnpm key:create --name demo
pnpm dev
```

- Seed before you ingest. The feed is a delta over the seeded data, and `pnpm ingest` refuses to run on an empty table.
- A plain `pnpm seed` resets every seeded listing to its original content, which undoes the changes ingestion made to them. Listings created by the feed are kept. The Docker entrypoint seeds only an empty database, so restarting the container keeps ingested changes.
- The `CURSOR_SECRET` in `.env.example` is accepted in development but refused in production. Compose also reads `.env`, so replace that value or export another one before starting the Docker stack.

### Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `HOST` | `0.0.0.0` | Listen address |
| `PORT` | `3000` | Listen port |
| `LOG_LEVEL` | `info` | `fatal`, `error`, `warn`, `info`, `debug`, `trace` or `silent` |
| `DATABASE_URL` | local database | Required in production and by `pnpm db:migrate` |
| `REDIS_URL` | `redis://localhost:6379` | Required in production |
| `CURSOR_SECRET` | insecure local value | At least 16 characters. Required in production |
| `CURSOR_MAX_PAGES` | `10` | Pagination depth cap |
| `RATE_LIMIT_KEY_PER_MIN` | `180` | Requests per minute for each API key |
| `RATE_LIMIT_IP_PER_MIN` | `300` | Requests per minute for each client IP |
| `TRUST_PROXY` | empty | Proxies allowed to set `X-Forwarded-For`, see [Security notes](#security-notes) |

## API reference

| Endpoint | API key | Parameters |
| --- | --- | --- |
| `GET /v1/listings` | Yes | `q`, `city`, `type`, `intent`, `minPrice`, `maxPrice`, `minBeds`, `minBaths`, `limit`, `cursor` |
| `GET /v1/listings/:id` | Yes | `id` |
| `GET /v1/listings/mls/:mlsId` | Yes | `mlsId`, for example `SYN-000001` |
| `GET /v1/deals` | Yes | `city`, `intent`, `limit`, `minScore` |
| `GET /photos/placeholder-:n.svg` | No | `n`, the photo number |
| `GET /healthz` | No | None |
| `GET /metrics` | No | None |
| `GET /docs` | No | None |
| `GET /openapi.json` | No | None |

Send the key as `Authorization: Bearer <key>`.

- `intent` is `SALE` or `RENT`, in uppercase.
- `type` is `SINGLE_FAMILY`, `CONDO`, `TOWNHOUSE` or `APARTMENT`, in uppercase.
- `q` matches text contained in the title, city or community. `city` matches the whole city name. Both ignore case.
- `limit` goes from 1 to 50 and defaults to 20.
- `minScore` goes from 0 to 100 and defaults to 25.
- Prices are whole US dollars, monthly for rentals. `beds: 0` means a studio.
- Unknown parameters are rejected with a 400 instead of being ignored.

### Pagination

Search results are ordered by ascending price, then by id. Each response includes a `page` object:

```json
{ "limit": 20, "nextCursor": "<opaque value>", "hasMore": true }
```

Pass `page.nextCursor` back as `cursor`, with the same filters, to get the next page. The cursor is signed with HMAC-SHA256 and contains a hash of the filters, so an altered cursor, or one sent with different filters, returns `invalid_cursor`.

Depth is capped at `CURSOR_MAX_PAGES`, 10 by default. Going further returns `cursor_depth_exceeded`; narrow the filters instead. The cap exists to control query cost. It does not prevent bulk collection of the data, since a client can split a search by price range.

### Errors

API errors share one shape:

```json
{ "error": { "code": "invalid_cursor", "message": "The cursor is invalid for this request" } }
```

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `bad_request` | Invalid parameters or malformed request |
| 400 | `invalid_cursor` | Malformed, altered or mismatched cursor |
| 400 | `cursor_depth_exceeded` | Pagination went past the depth cap |
| 401 | `unauthorized` | Missing, malformed, unknown, expired or revoked key |
| 403 | `forbidden` | The key lacks the required scope |
| 404 | `not_found` | No such route or visible listing |
| 408 | `request_timeout` | The request took too long to arrive |
| 429 | `rate_limited` | Rate limit exceeded |
| 500 | `internal_error` | Unexpected failure, without internal details |

`/healthz` is the exception: it returns `{"status":"ok"}` with 200, or `{"status":"unavailable"}` with 503. Every response from a route carries an `x-request-id` header.

### Rate limits

The defaults are 180 requests per minute per API key and 300 per minute per IP. IPv6 clients are counted by /64 network.

| Header | Meaning |
| --- | --- |
| `ratelimit-limit` | Requests allowed in the window |
| `ratelimit-remaining` | Requests left in the window |
| `ratelimit-reset` | Seconds until the window resets |
| `retry-after` | Seconds to wait, sent only with a 429 |

When both limits apply, the headers describe the one closest to running out. The window is fixed: it starts with the first request and lasts 60 seconds, so a client can send up to twice the limit in a short burst across a window boundary. If Redis is unavailable the limiter fails open: requests are logged and allowed, not limited.

## API keys

A key looks like `lia_1a2b3c4d.<secret>`, where the secret is 256 random bits.

- **Hashed storage**: only the SHA-256 hash of the full key is stored. The key is shown once, when it is created, and cannot be recovered.
- **Prefix**: the part before the dot is stored in clear text to identify and revoke the key.
- **Scope**: `listings:read` is the only scope, and the default.
- **Expiry**: optional, from 1 to 3650 days. Keys do not expire by default.
- **Revocation**: takes effect on the next request.

```sh
pnpm key:create --name demo
pnpm key:create --name partner --scopes listings:read --expires-in-days 90
pnpm key:list
pnpm key:revoke lia_1a2b3c4d
```

After `pnpm build`, the compiled equivalents are `node dist/cli/keys.js create`, `list` and `revoke`, with the same arguments. In Docker, prefix them with `docker compose exec api`.

## Deal scoring

Each active listing is compared with the active listings that share its **city, intent, type and number of bedrooms**. Groups with fewer than 8 listings are skipped, because their median says little.

| Signal | Maximum points | Full points at |
| --- | --- | --- |
| Percent below the group median price | 50 | 30% |
| Percent dropped from the original price | 30 | 25% |
| Days on market | 20 | 180 days |

Points grow linearly up to each cap and add up to a score from 0 to 100. The group median **includes the listing being scored**, which pulls the median slightly towards its price, most noticeably in small groups. The median price per square foot is reported for context and does not affect the score.

Example item from `GET /v1/deals?city=Miami&intent=SALE&limit=1`, after one ingest run. Ids differ between installations:

```json
{
  "listing": {
    "id": "cmy5j3a1i00s7zsu92xwn33ov",
    "mlsId": "SYN-001016",
    "title": "3 bed single family home in Miami",
    "city": "Miami",
    "community": null,
    "intent": "SALE",
    "type": "SINGLE_FAMILY",
    "status": "ACTIVE",
    "price": { "amount": 786000, "currency": "USD", "period": null, "display": "$786,000" },
    "originalPrice": { "amount": 924000, "currency": "USD", "period": null, "display": "$924,000" },
    "beds": 3,
    "baths": 3,
    "sqft": 1935,
    "daysOnMarket": 138,
    "photoUrl": "/photos/placeholder-1.svg"
  },
  "score": 80.8,
  "reasons": [
    "28.5% below the Miami single family 3 bed median of $1,100,000 across 24 comparable listings",
    "price dropped 14.9% from original $924,000",
    "listed 138 days"
  ],
  "signals": { "pctBelowMedian": 28.5, "pctDropFromOriginal": 14.9, "daysOnMarket": 138 },
  "comparables": {
    "count": 24,
    "medianPrice": { "amount": 1100000, "currency": "USD", "period": null, "display": "$1,100,000" },
    "medianPricePerSqft": 526.74
  }
}
```

The score describes synthetic data and is not investment advice.

## Ingestion

`pnpm ingest` applies a deterministic synthetic feed on top of the seeded data. A first and a second run against a freshly seeded database print:

```json
{"created":30,"updated":85,"withdrawn":15,"unchanged":0,"events":130}
{"created":0,"updated":0,"withdrawn":0,"unchanged":130,"events":0}
```

- **Idempotent**: listings are upserted by MLS id and compared by content hash, so applying the same feed again writes nothing.
- **Safe to retry**: each listing is written in one transaction with its events, so an interrupted run can be repeated without losing or duplicating events.
- **Validated first**: repeated ids, ids both listed and withdrawn, and numbers out of range reject the whole feed before any write.
- **One run at a time**: a Postgres advisory lock makes a second concurrent run fail with a clear error. The lock belongs to a session, so it needs a direct connection, not a transaction pooler.
- **Event kinds**: `CREATED`, `PRICE_CHANGED`, `STATUS_CHANGED`, `WITHDRAWN` and `UPDATED`, stored in the `IngestEvent` table. `UPDATED` covers changes to any other field, which the bundled feed does not produce.

## Measured performance

| Request | p50 | p95 |
| --- | --- | --- |
| `GET /v1/listings`, `SALE`, Miami, limit 20 | 6.0 ms | 9.0 ms |
| `GET /v1/listings`, `RENT`, limit 20 | 4.5 ms | 6.1 ms |
| `GET /v1/deals`, limit 20 | 33.5 ms | 44.5 ms |

**Method**: 200 sequential requests per endpoint after warmup, with 2,000 seeded listings, measured locally on Linux x86_64 with 4 vCPU, Node 24, Postgres 16 and a local Redis 7 equivalent. Client, API and databases shared one machine, so the numbers exclude network latency and say nothing about throughput under concurrent load.

`/v1/deals` loads every matching active row into memory on each request, so its latency grows with the table. See the [roadmap](#roadmap) for the scaling path.

## Tests

```sh
pnpm typecheck
pnpm test
```

Without a test database, 215 tests pass and 5 are skipped. With `TEST_DATABASE_URL` set, all 220 run:

```sh
TEST_DATABASE_URL="postgresql://listing:listing@localhost:5432/listing_intelligence" pnpm test
```

The database tests create a temporary schema and drop it afterwards, so existing data is not touched. Redis is replaced by an in-memory fake. The CI workflow runs the type check, all 220 tests and the build.

## Decisions and tradeoffs

- **Fastify over Hono**: one schema per route drives validation, serialization and the OpenAPI document, and the plugin ecosystem is mature. Hono is lighter and runs on edge runtimes, which this service does not need.
- **Redis only for rate limiting**: listings, keys and events live in Postgres. Losing Redis costs the limits, not the service, and there is no cache to invalidate.
- **Signed cursor over offset**: keyset pagination does not get slower with depth or shift when rows are inserted. The cost is that clients cannot jump to an arbitrary page.
- **Deals in memory over SQL percentiles**: one query and a pure function are easy to read and test, and fast enough for a few thousand active rows. The cost is that every request loads those rows.
- **Ingest command over a BullMQ queue**: a queue would add moving parts without changing behavior in a single node demo. The work is already one function over a store and a feed, so moving it to a worker is mechanical.
- **Deterministic synthetic seed**: a fixed seed gives everyone the same listings, which keeps tests and examples reproducible. The price levels are invented and say nothing about the real market.

More detail is in [DESIGN.md](DESIGN.md).

## Roadmap

None of this is implemented yet:

- BullMQ worker for scheduled ingestion with retries.
- Group medians computed in Postgres with `percentile_cont`, in a materialized view refreshed after each ingest.
- Trigram index for text search.
- Saved search alerts with double opt in.
- Client generation from the OpenAPI document.

## Security notes

- **Cursor secret**: production refuses to start without `CURSOR_SECRET`, or with any of the values published in this repository. Generate one with `openssl rand -hex 32`. Changing it invalidates cursors already issued.
- **Proxies**: `X-Forwarded-For` is ignored unless `TRUST_PROXY` is set. Behind a proxy, set it to the proxy IPs, separated by commas; otherwise all clients share the proxy's rate limit. A hop count such as `1` is safe only when clients cannot reach the API directly, because they could forge their address.
- **Metrics**: `/metrics` has no authentication. Restrict it at the proxy in any public deployment.
- **Health check**: `/healthz` checks the database only, not Redis, because the API keeps answering without it. Results are cached for 3 seconds.
- **TLS**: the API serves plain HTTP. Terminate TLS in front of it so keys are never sent in clear text.

## License

[MIT](LICENSE), copyright 2026 Carlos Delgado.
