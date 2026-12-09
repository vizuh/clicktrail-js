# Implementation Plan: Server Sender event_id

Reuse `mintEventId` and `deriveStableEventId` from `@vizuh/clicktrail-core` (already a dependency of each integration). In `integrations/{astro,nuxt,qwik}/src/server.ts` and `integrations/sveltekit/src/server-events.ts`: drop the `new Date().toISOString()` business-key fallback, keep `now` as a caller-owned key, and mint a random id otherwise. Add a small synchronous `defaultRandomBytes()` (globalThis WebCrypto, else `node:crypto` `webcrypto` preloaded at module load via a non-top-level-await dynamic import for Node 18; async track paths await the preload once) per sender plus an optional `randomBytes` setting. The senders' `build` paths are synchronous, so the shared package's async resolver is not reused.

Tests: per integration, a fake-timer same-millisecond test and an injected-randomness test. Checks: `pnpm typecheck`, `pnpm test`, `pnpm verify:workspace`.
