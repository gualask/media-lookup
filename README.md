# media-lookup

`media-lookup` is a Cloudflare Worker that provides movie and TV metadata for
a private desktop client without distributing the TMDB token to it.

The public home page is also used as a lazy warmup surface: visiting `/` builds
the daily media snapshot once per day and writes lookup-compatible cache entries.

## Features

- TMDB movie and TV lookup by title, type, optional year, and language.
- Lazy daily home snapshot for recent media discovery and lookup cache warmup.
- Cloudflare KV-backed lookup cache with 30 day TTL for found results and 1
  day TTL for misses.
- Direct TMDB image CDN usage for posters. The Worker does not proxy poster
  bytes.
- Bearer-protected API routes for the desktop client.
- Worker Rate Limit bindings for public and API traffic.
- Inline SVG favicon served by the Worker.
- Console-based structured metrics events.

## Stack

- Cloudflare Workers, Module Worker mode.
- TypeScript strict.
- `pnpm`.
- Biome for format/lint.
- Vitest for core tests.
- `@cloudflare/vitest-plugin` for Worker runtime tests.
- Cloudflare KV through the `DAILY_KV` binding.

## Production URL

```text
https://media-lookup.gualask-dev.workers.dev
```

## HTTP Contract

`GET` is supported for public/read routes. Lookup batch uses `POST`. Other
methods return `405`.

Public routes:

- `GET /`
- `GET /favicon.svg`
- `GET /favicon.ico`

API routes:

- `GET /lookup`
- `POST /lookup/batch`
- `GET /daily`
- `GET /access`

When `API_BEARER_TOKEN` is configured, every API route requires:

```http
Authorization: Bearer <API_BEARER_TOKEN>
```

Rate limiting runs before Bearer authorization. `/` uses the public rate limit
scope, API routes use the API rate limit scope, and favicon routes bypass both
rate limiting and authorization.

Common API error shapes:

```http
401
```

```json
{
  "error": {
    "code": "unauthorized",
    "message": "Missing or invalid bearer token"
  }
}
```

```http
429
```

```json
{
  "error": {
    "code": "rate_limited",
    "message": "Rate limit exceeded"
  }
}
```

## Home

```http
GET /
```

Serves the HTML preview page. The root route is public and does not accept query
parameters. Requests such as `/?type=movie&title=Dune` return `400`.

The home page refreshes the default-language daily snapshot lazily. If the
stored snapshot was generated on the current day in `DAILY_REFRESH_TIME_ZONE`,
it is reused from KV and TMDB is not called. If it is missing or stale, the
Worker calls TMDB, stores `daily:v5:<language>`, and warms lookup cache entries
with the same keys used by `/lookup`.

If the refresh fails (TMDB down, a `429` that persists), the page shows the
previous snapshot and the next visit tries again. Only the very first refresh,
with no snapshot stored yet, answers `502`.

The rendered page:

- Keeps a sticky top bar with the title, when the snapshot was generated (in
  `DAILY_REFRESH_TIME_ZONE`), and two tabs, Film and Serie, with their counts.
  The tabs are radio buttons styled with CSS, so switching needs no script.
- Below the tabs, links jump to each non-empty section of the active tab.
- Shows each item as a card: poster first (direct TMDB URL at size `w185`,
  lazy-loaded with fixed dimensions), then title, year and a YouTube search for
  `<title> <year> trailer italiano`.
- Clamps the localized overview to 8 lines with no inner scroll area, so the
  page scroll never gets caught by a card. Long overviews get "Leggi tutto",
  a `<details>` toggle; a short inline script hides it where the text already
  fits. Without JavaScript the toggle simply stays visible.
- Shows a short notice for empty localized overviews.
- Credits TMDB in the footer, as its attribution rules require: the approved
  logo, unmodified and smaller than the page title, linking to
  themoviedb.org, next to the required notice.

### Daily Sources

The home snapshot uses these TMDB sources in display and dedupe priority order:

1. Streaming e home video:
   `/discover/movie`, `release_date.gte=today-120`,
   `release_date.lte=today`, `with_release_type=4|5`,
   `watch_region=<region>`,
   `with_watch_monetization_types=flatrate|rent|buy`.
2. In tendenza:
   `/trending/movie/day`, then local release-date filtering from `today-180` to
   `today+365`.
3. Al cinema:
   `/discover/movie`, `release_date.gte=today-45`,
   `release_date.lte=today`, `with_release_type=2|3`.
4. In arrivo al cinema:
   `/discover/movie`, `release_date.gte=today+1`,
   `release_date.lte=today+45`, `with_release_type=2|3`.
5. Serie nuove:
   `/discover/tv`, `first_air_date.gte=today-60`, `first_air_date.lte=today`.
6. Nuovi episodi:
   `/discover/tv`, `air_date.gte=today-14`, `air_date.lte=today`,
   `first_air_date.gte=today-10y`.
7. Serie in arrivo:
   `/discover/tv`, `first_air_date.gte=today+1`, `first_air_date.lte=today+60`.

Movie discovery uses `sort_by=popularity.desc`, `include_adult=false`,
`include_video=false`, `page=1`, and the region inferred from the language tag,
for example `it-IT` -> `IT`. The home-video source also sends `watch_region`.

TMDB counts a return to cinemas or a new home release as a release, so the home
video and both theatrical sources drop movies first released more than a year
ago (Harry Potter or Terminator 2 back in theaters are not news). Trending
movies keep their own window from `today-180` to `today+365`.

TV discovery sends `include_adult=false`, `include_null_first_air_dates=false`,
`sort_by=popularity.desc`, `timezone=<DAILY_REFRESH_TIME_ZONE>`,
`with_type=2|4` (miniseries and scripted shows) and `without_genres=10766`, so
daily soaps do not fill the sections. New episodes only count for series that
started within the last 10 years: long-running shows such as The Simpsons or
Law & Order would otherwise top the list, while recent seasons of shows like
Slow Horses or Ted Lasso still appear.

Daily snapshot items whose localized title contains no Latin letters are
excluded from the home and warmup flow.

The Worker accepts up to 20 new unique items per source. Movies are deduped by
TMDB id in this priority order: streaming/home video, trending recent, recent
theatrical, upcoming theatrical. TV items are deduped by TMDB id in the order
new series, new episodes, upcoming series.

## Favicon

```http
GET /favicon.svg
GET /favicon.ico
```

Both routes serve the same inline SVG favicon generated by the Worker. The home
page links `/favicon.svg`; `/favicon.ico` exists as a browser fallback. Both
responses are cacheable for one year.

## Lookup

```http
GET /lookup?type=movie&title=Dune&year=2024&language=it-IT
GET /lookup?type=tv&title=Breaking%20Bad&year=2008&language=it-IT
```

Query parameters:

- `type`: required, `movie` or `tv`.
- `title`: required.
- `year`: optional, four digits.
- `language`: optional, defaults to `DEFAULT_LANGUAGE`.

Unexpected query parameters return `400`. Unsupported languages return `400`.
Missing metadata returns `404`.

For `tv`, `year` is sent to TMDB as `year`, which matches the first air date
and every episode air date. A title parsed from a recent season can still find
a series that started years earlier. For `movie`, `year` is also sent as
`year`, which matches every release date, including the local one a release
name often carries: "Povere creature" with 2024, its Italian release year, is
found, while `primary_release_year` returns nothing or other films that share
words with the title.

Among the results, the Worker prefers an exact title match (localized or
original, after normalization), then an exact year, then TMDB's first result.

TMDB answers about 40 requests per second. On a `429` the Worker waits for
`Retry-After` (at most 3 seconds) and retries once.

Response:

```json
{
  "type": "movie",
  "provider": "tmdb",
  "remoteId": "693134",
  "title": "Dune - Parte due",
  "year": 2024,
  "overview": "Trama localizzata se disponibile",
  "posterPath": "/abc123.jpg",
  "match": "year"
}
```

`posterPath` is a TMDB path, not a proxied media URL.

`match` says how much the result can be trusted:

- `year`: the request had a year, which narrowed the TMDB search, and the
  result has the requested title.
- `title`: no year, and exactly one TMDB result has the requested title; that
  result is chosen.
- `uncertain`: no result has the requested title or, without a year, several
  share it (remakes, US/UK versions). The result is the first one with the
  title, or else TMDB's most relevant one, of the requested year if any: its id
  and year may belong to a different work.

A result has the requested title when its localized or original title has the
same letters and numbers: case, accents, punctuation and spaces do not count,
because release names drop them (`Dont Look Up`).

The desktop client keeps poster and overview for `uncertain` matches, ignores
the year, and keeps the remote id only as a candidate, which is not enough on
its own to merge two media.

Found responses carry `Cache-Control: private, max-age=2592000`: clients may
keep them, shared caches must not store authorized responses.

## Lookup Batch

```http
POST /lookup/batch
Content-Type: application/json
Authorization: Bearer <API_BEARER_TOKEN>
```

Request:

```json
{
  "items": [
    { "type": "movie", "title": "Dune", "year": 2024, "language": "it-IT" },
    { "type": "tv", "title": "Breaking Bad", "year": 2008, "language": "it-IT" }
  ]
}
```

Rules:

- `items` is required and cannot be empty.
- Maximum batch size is 15 items. Larger batches return `400 batch_too_large`.
- Each item uses the same fields as `/lookup`. A missing or blank `language`
  means `DEFAULT_LANGUAGE`; a `language` that is not a string returns `400`.
- In JSON, `year` must be a four digit number, not a string.
- One invalid item, including an unsupported `language`, rejects the whole
  batch with `400`.
- Internal provider concurrency is capped at 3.
- Results are returned item-by-item and keep the original input index.
- A TMDB failure for one item (a `429` that persists after the retry, a `5xx`)
  fails only that item with `status: "error"`; the other items keep their
  results, and the error is not cached.

Response:

```json
{
  "results": [
    {
      "index": 0,
      "status": "found",
      "metadata": {
        "type": "movie",
        "provider": "tmdb",
        "remoteId": "693134",
        "title": "Dune - Parte due",
        "year": 2024,
        "overview": "Trama localizzata se disponibile",
        "posterPath": "/abc123.jpg",
        "match": "year"
      }
    },
    { "index": 1, "status": "not_found" },
    {
      "index": 2,
      "status": "error",
      "error": { "message": "TMDB API request failed (429)" }
    }
  ]
}
```

The batch route exists to reduce Worker request bursts from desktop clients. It
does not merge multiple TMDB searches into one upstream TMDB API call.

## Access Check

```http
GET /access
Authorization: Bearer <API_BEARER_TOKEN>
```

Answers `204` with no body when the bearer value is accepted, and the usual
`401` otherwise. It calls neither TMDB nor KV and records no metrics: the client
uses it to check the passphrase a user has just typed. Query parameters return
`400`.

## Daily Snapshot Diagnostic

```http
GET /daily?language=it-IT
```

Returns the currently stored daily snapshot. This endpoint is read-only: it does
not generate a snapshot by itself.

Query parameters:

- `language`: optional, defaults to `DEFAULT_LANGUAGE`.

Unexpected query parameters return `400`. Unsupported languages return `400`.
If no snapshot exists, the endpoint returns `404`.

## Poster Handling

The Worker returns only `posterPath`. Clients should build TMDB image CDN URLs
directly:

```text
https://image.tmdb.org/t/p/w185/<posterPath-without-leading-slash>
```

Recommended sizes:

- `w185` for lists and compact cards.
- `w342` or `w500` only for larger views.
- Avoid `original` by default.

If the client wants local filesystem caching, it should cache the final CDN size
it actually displays.

## Cache

All application cache lives in Cloudflare KV through `DAILY_KV`.

Lookup metadata:

```text
lookup:v4:<language>:<type>:<normalized-title>:<year-or-none>
```

Title normalization is shared by runtime lookup and daily warmup:

- trim
- lowercase
- accents removed
- punctuation and other non-letter/non-number characters treated as separators
- repeated whitespace collapsed
- normalized title URI-encoded inside the key

Example: `Dune - Parte due` and `Dune Parte Due` produce the same title segment.

Daily snapshot:

```text
daily:v5:<language>
```

The daily snapshot is stored without a KV expiration TTL. Freshness is decided
by comparing `generatedAt` with the current date in `DAILY_REFRESH_TIME_ZONE`.

Lookup cache entries store either a found metadata result, with its `match`
and whether a lookup or the daily warmup wrote it, or a short negative
`not_found` entry. Warmup entries are `year` matches when TMDB has a release
year and `uncertain` otherwise. The key version changes whenever entries or the
way results are chosen change (`v2` added `match`, `v3` moved movie searches to
`year` and to exact-title preference, `v4` made a result with another title
`uncertain` even with a year), so older entries are no longer read and expire on
their own.

TTL:

- lookup metadata: 30 days
- lookup not found: 1 day
- daily snapshot: refreshed lazily by date

## Metrics

Metrics currently use `ConsoleMetricsPort`, which writes one JSON object per
event with:

```text
route, cache, provider, tmdbCalls, status, mediaType, language
```

Lookup routes also add:

```text
items, errors, cacheHits, warmupHits
```

`warmupHits` counts KV hits written by the daily snapshot warmup rather than by
an earlier lookup. Entries written before this field existed count as hits but
not as warmup hits.

Workers Logs is enabled in `wrangler.jsonc` (`observability`), so these events
and the per-request invocation logs, which include CPU time, can be queried in
the Cloudflare dashboard. The Free plan keeps 200,000 events per day for 3 days.

Current route values:

- `page`
- `daily_refresh`
- `lookup`
- `lookup_batch`
- `daily`

Cache values:

- `hit`
- `miss`
- `bypass`

Current behavior:

- `/` records `page` with `cache=hit` when the daily snapshot is reused.
- `/` records `page` with `cache=miss` when it triggered a refresh.
- A refresh also records `daily_refresh`, with `status=error` when it failed and
  the previous snapshot was served.
- `tmdbCalls` counts the requests actually sent to TMDB, retries after a `429`
  included: 7 for a snapshot refresh without retries.
- `/lookup` and `/lookup/batch` record `hit` or `miss`. A batch
  records `miss` when at least one item missed the cache; use `cacheHits` and
  `items` for the hit rate.
- `/daily` records `bypass`.

Parse errors, authorization failures, rate-limit failures, and favicon requests
do not currently emit metrics events.

## Analytics

```sh
pnpm analytics            # last 7 days
pnpm analytics --days=30
```

Prints two tables:

- Lookup cache per route from Workers Logs: events, items, cache hits and hit
  rate, warmup hits, TMDB calls. The Free plan keeps logs for 3 days, so this
  table never covers more than that.
- Invocations per day from the GraphQL Analytics API: requests, errors,
  subrequests, CPU p50, p99 and max. The Free plan allows 10 ms of CPU per
  request; a status other than `success` (for example `exceededResources`)
  means requests failed.

Credentials live in `.env.cloudflare`, ignored by Git:

```text
CLOUDFLARE_ACCOUNT_ID=...
CLOUDFLARE_API_TOKEN=...
```

The token needs Account → Workers Observability → Edit (the telemetry query
endpoint requires it) and Account → Account Analytics → Read.

Keep this file named `.env.cloudflare`, not `.env`: Wrangler loads `.env` on
every command, and its token would replace the `wrangler login` session.
`AGENTS.md` has the details.

## Client Integration

Single lookup:

```text
<WORKER_URL>/lookup?type=movie|tv&title=<title>&language=<language>&year=<optional>
```

For desktop batch hydration, prefer:

```text
<WORKER_URL>/lookup/batch
```

with up to 15 items per request. The desktop client sends batches of 10: a
batch of uncached titles costs about 1 ms of CPU per title, and the Workers Free
plan allows 10 ms per request. Its language setting offers the same languages
as `SUPPORTED_LANGUAGES`: change both sides together.

Protected API routes require:

```http
Authorization: Bearer <API_BEARER_TOKEN>
```

Use the returned `posterPath` to build a direct TMDB CDN image URL.

## Configuration

Cloudflare secrets:

```text
TMDB_TOKEN
API_BEARER_TOKEN
```

Set them with:

```sh
pnpm exec wrangler secret put TMDB_TOKEN
pnpm exec wrangler secret put API_BEARER_TOKEN
```

`TMDB_TOKEN` is only used server-side by this Worker and must never leave it.

`API_BEARER_TOKEN` is a passphrase shared by the people who use the desktop
client. The client does not ship it: each user types it once, the client checks
it with `GET /access` and keeps it locally. Anyone holding the client without
the passphrase gets `401`. Every user knows the same value, so it is a group
password, not per-user authentication: the Worker rate limits and the KV cache
in front of TMDB still bound what one caller can do.

Choose a passphrase of at least three words in plain ASCII, for example words
joined by hyphens. HTTP headers carry ASCII reliably: an accented letter would
not reach the Worker as typed.

### Changing The Passphrase

```sh
pnpm exec wrangler secret put API_BEARER_TOKEN
```

The new value applies to the next request. Every client still holding the old
one gets `401`, drops it and asks its user for the new passphrase. Nothing else
needs to change, here or in the client.

If `API_BEARER_TOKEN` is missing, the code intentionally skips API
authorization. Production should configure it.

Local development uses `.dev.vars`, which must not be committed:

```text
TMDB_TOKEN=...
API_BEARER_TOKEN=...
```

Non-sensitive vars are configured in `wrangler.jsonc`:

```text
DEFAULT_LANGUAGE=it-IT
SUPPORTED_LANGUAGES=it-IT,en-US,es-ES,fr-FR,de-DE
DAILY_REFRESH_TIME_ZONE=Europe/Rome
workers_dev=true
preview_urls=true
```

Required bindings:

```text
DAILY_KV
PUBLIC_RATE_LIMITER
API_RATE_LIMITER
```

Configured limits:

- `PUBLIC_RATE_LIMITER`: 30 requests per 60 seconds.
- `API_RATE_LIMITER`: 120 requests per 60 seconds.

These limits run inside the Worker. They do not replace WAF or rate limiting
rules on a Cloudflare zone, but they remain useful as a second layer if a custom
domain is added later.

## Secret Hygiene

This repository is public. Real secret values must exist only in:

- `.dev.vars` for local development.
- Cloudflare Worker secrets.
- The memory, or password manager, of the people who use the passphrase, and
  each client's local storage once typed.

Never commit `.dev.vars`, `.env`, copied tokens, request examples with real
bearer values, or TMDB tokens. If a token is committed publicly, rotate it
immediately with `pnpm exec wrangler secret put`.

## Local Development

Install dependencies:

```sh
pnpm install
```

Create `.dev.vars` from `.dev.vars.example` and set both `TMDB_TOKEN` and
`API_BEARER_TOKEN`.

Start the Worker locally:

```sh
pnpm dev
```

Wrangler prints the actual local URL when it starts.

Useful local URLs:

```text
<WRANGLER_LOCAL_URL>/
<WRANGLER_LOCAL_URL>/lookup?type=movie&title=Dune&year=2024&language=it-IT
<WRANGLER_LOCAL_URL>/daily?language=it-IT
```

For protected API routes, export or paste the local `API_BEARER_TOKEN` value
before using `curl`:

```sh
curl -H "Authorization: Bearer $API_BEARER_TOKEN" \
  "<WRANGLER_LOCAL_URL>/lookup?type=movie&title=Dune&year=2024&language=it-IT"
```

Batch example:

```sh
curl -X POST "<WRANGLER_LOCAL_URL>/lookup/batch" \
  -H "Authorization: Bearer $API_BEARER_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"items":[{"type":"movie","title":"Dune","year":2024,"language":"it-IT"}]}'
```

Check a passphrase:

```sh
curl -i -H "Authorization: Bearer $API_BEARER_TOKEN" "<WRANGLER_LOCAL_URL>/access"
```

Quality checks:

```sh
pnpm check
pnpm type-check
pnpm test
pnpm test:worker
```

## Deployment Notes

The Worker includes in-code fallback protection:

- `/` is public and rate limited by `PUBLIC_RATE_LIMITER`.
- `/lookup`, `/lookup/batch`, `/daily`, and `/access` are rate limited by
  `API_RATE_LIMITER`.
- `/lookup`, `/lookup/batch`, `/daily`, and `/access` require
  `Authorization: Bearer <API_BEARER_TOKEN>` when the secret is configured.
- `/favicon.svg` and `/favicon.ico` bypass rate limiting and authorization.

In-code authorization still counts as a Worker invocation. Abuse protection that
should avoid Worker credit consumption needs to happen before the Worker, for
example with Cloudflare WAF, Access, or rate limiting rules on a Cloudflare zone.

If a custom domain is added later, protect routes at the Cloudflare edge level:

- Home `/`: public with rate limiting.
- `/lookup` and `/lookup/batch`: protected or rate-limited depending on how
  the client calls them.
- `/daily`: diagnostic endpoint, should stay protected.

Deploy:

```sh
pnpm run deploy
```

The Worker is currently deployed to `workers.dev`:

```text
https://media-lookup.gualask-dev.workers.dev
```

## TMDB Attribution

This product uses the TMDB API but is not endorsed or certified by TMDB.
