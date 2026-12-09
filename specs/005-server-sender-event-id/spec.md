# Feature Specification: Server Senders Mint a Random event_id Without a Business Key

**Status**: Implemented in this PR.

**Input**: GitHub issue [#88](https://github.com/vizuh/clicktrail-js/issues/88). After #79 `@vizuh/clicktrail-server` mints a random `evt_<uuid>` when a conversion has no `eventId`, business key, or caller `now`. The Astro, Nuxt, Qwik and SvelteKit server senders still derived the id from the occurrence wall clock, so two distinct conversions in the same millisecond collapsed to one `event_id` at a collector that de-duplicates on it.

## Requirements

- **FR-001**: With no `eventId`, no business key (`orderId`/`transactionId`/`bookingId`/`leadId`) and, for Astro/Nuxt/Qwik, no caller-supplied `now`, each conversion gets a fresh random `evt_<uuid>` (core `mintEventId`).
- **FR-002**: A caller `eventId` still wins (normalised to `evt_`); a business key (and, for Astro/Nuxt/Qwik, caller `now`) still derives; SvelteKit `trackConversion` has no `now` option and keys on `orderId ?? bookingId ?? leadId` the same stable id on retry.
- **FR-003**: Randomness comes from WebCrypto by default and can be injected with a `randomBytes` option (config on the class senders, option on `trackConversion`), mirroring `@vizuh/clicktrail-server`. No `Math.random`.
- **FR-004**: Public APIs stay source compatible (one new optional field); no package versions, fixtures or `packages/server` change.

## Acceptance

1. Two key-less conversions at a frozen clock yield different `event_id`s in each of the four senders.
2. The injected `randomBytes` is consulted only for key-less conversions; keyed and `now` retries yield identical ids.

## Notes

Node 18 has no global WebCrypto: each sender falls back to `node:crypto` `webcrypto`, preloaded at module load with a plain dynamic import (no top-level await; modules stay synchronous to evaluate, only when the global is missing). `build()` and `defaultRandomBytes()` stay synchronous; the already-async track functions await the preload once before minting, so only the first key-less call in such a host waits; it throws only when neither exists (same message as the shared package; `randomBytes` still overrides). Other integrations were grepped for time-derived ids; none found.
