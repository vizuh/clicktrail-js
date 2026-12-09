import { describe, expect, it, vi } from 'vitest';
import { ClickTrailServer, parseIdentityFromCookies } from '../src/server.js';
import { SHARED_MAP_KEY, identityFromSharedMap } from '../src/qwik-city-middleware.js';

// A visitor controls this cookie: none of the conversion fields may leak out of it.
const PLANTED_COOKIE = `attribution=${encodeURIComponent(JSON.stringify({
  ft_source: 'google',
  order_id: 'X',
  value: 9999,
  currency: 'USD',
  consent: { advertising: true },
  injected: 'nope',
}))}`;

function capture() {
  const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
  const server = new ClickTrailServer({ endpoint: 'https://c.test', siteId: 's1', fetch: fetchImpl });
  const event = (call = 0): Record<string, unknown> => {
    const [, init] = fetchImpl.mock.calls[call] as unknown as [string, RequestInit];
    return (JSON.parse(String(init.body)) as { events: Array<Record<string, unknown>> }).events[0]!;
  };
  return { server, event };
}

describe('qwik server sender: cookie attribution contract', () => {
  it('filters the sharedMap identity (cookie-merged by the middleware)', async () => {
    const sharedMap = new Map<string, unknown>([
      [SHARED_MAP_KEY, { ft_source: 'google', order_id: 'X', currency: 'USD' }],
    ]);
    const { server, event } = capture();
    await server.trackLead({ identity: identityFromSharedMap(sharedMap)! });
    expect(event()['ft_source']).toBe('google');
    expect(event()['order_id']).toBeUndefined();
    expect(event()['currency']).toBeUndefined();
  });

  it('keeps only canonical attribution from the cookie', async () => {
    const identity = parseIdentityFromCookies(PLANTED_COOKIE);
    expect(identity.payload).toEqual({ ft_source: 'google' });

    const { server, event } = capture();
    await server.trackLead({ identity });
    const body = event();
    expect(body['ft_source']).toBe('google');
    for (const key of ['order_id', 'value', 'currency', 'consent', 'injected']) {
      expect(body[key]).toBeUndefined();
    }
    expect((body['marketing_trail'] as { consent: unknown }).consent).toEqual({
      analytics: false,
      advertising: false,
    });
  });

  it('filters a hand-built identity payload too', async () => {
    const { server, event } = capture();
    await server.trackLead({
      identity: { payload: { lt_source: 'x', order_id: 'X', currency: 'USD' } },
    });
    expect(event()['lt_source']).toBe('x');
    expect(event()['order_id']).toBeUndefined();
    expect(event()['currency']).toBeUndefined();
  });

  it('emits an evt_ event_id mirrored into marketing_trail', async () => {
    const { server, event } = capture();
    await server.trackLead({ identity: parseIdentityFromCookies(PLANTED_COOKIE) });
    const body = event();
    expect(body['event_id']).toMatch(/^evt_/);
    expect((body['marketing_trail'] as { event_id: unknown }).event_id).toBe(body['event_id']);
  });

  it('derives a stable event_id from the business key', async () => {
    const { server, event } = capture();
    const input = { identity: { payload: {} }, data: { transactionId: 'T1', value: 1, currency: 'EUR' } };
    await server.trackPurchase(input);
    await server.trackPurchase({ ...input, now: '2026-01-01T00:00:00.000Z' });
    expect(event(0)['event_id']).toMatch(/^evt_s-/);
    expect(event(1)['event_id']).toBe(event(0)['event_id']);
  });

  it('lets an explicit eventId win, adding the evt_ prefix when missing', async () => {
    const { server, event } = capture();
    await server.trackPurchase({
      identity: { payload: {} },
      data: { transactionId: 'T1', value: 1, currency: 'EUR' },
      eventId: 'retry-1',
    });
    await server.trackLead({ identity: { payload: {} }, eventId: 'evt_keep' });
    expect(event(0)['event_id']).toBe('evt_retry-1');
    expect(event(1)['event_id']).toBe('evt_keep');
    await expect(server.trackLead({ identity: { payload: {} }, eventId: ' ' })).rejects.toThrow(TypeError);
  });
});

describe('server sender: event_id without a business key (#88)', () => {
  it('mints distinct random ids for conversions in the same millisecond', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    try {
      const { server, event } = capture();
      await server.trackLead({ identity: { payload: {} } });
      await server.trackLead({ identity: { payload: {} } });
      expect(event(0)['event_id']).toMatch(/^evt_[0-9a-f-]{36}$/);
      expect(event(1)['event_id']).not.toBe(event(0)['event_id']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses the injected random byte source and keeps caller-owned keys stable', async () => {
    const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
    const randomBytes = vi.fn((n: number) => new Uint8Array(n).fill(7));
    const server = new ClickTrailServer({
      endpoint: 'https://c.test', siteId: 's1', fetch: fetchImpl, randomBytes,
    });
    await server.trackLead({ identity: { payload: {} } });
    await server.trackLead({ identity: { payload: {} }, data: { leadId: 'L1' } });
    await server.trackLead({ identity: { payload: {} }, data: { leadId: 'L1' } });
    await server.trackLead({ identity: { payload: {} }, now: '2026-01-01T00:00:00.000Z' });
    await server.trackLead({ identity: { payload: {} }, now: '2026-01-01T00:00:00.000Z' });
    // Only the key-less call consumed randomness; keyed/`now` retries derive the same id.
    expect(randomBytes).toHaveBeenCalledTimes(1);
    const ids = fetchImpl.mock.calls.map((c) => {
      const init = (c as unknown as [string, RequestInit])[1];
      return (JSON.parse(String(init.body)) as { events: Array<Record<string, unknown>> }).events[0]!['event_id'];
    });
    expect(ids[1]).toBe(ids[2]);
    expect(ids[3]).toBe(ids[4]);
    expect(ids[0]).not.toBe(ids[1]);
  });
});

describe('server sender: no global WebCrypto (Node 18)', () => {
  it('still sends a key-less conversion with a random id and does not delay the call', async () => {
    vi.stubGlobal('crypto', undefined);
    vi.resetModules();
    try {
      const { ClickTrailServer: Fresh } = await import('../src/server.js');
      await vi.dynamicImportSettled();
      const fetchImpl = vi.fn(async () => new Response(null, { status: 200 }));
      const server = new Fresh({ endpoint: 'https://c.test', siteId: 's1', fetch: fetchImpl });
      const pending = server.trackLead({ identity: { payload: {} } });
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      await expect(pending).resolves.toMatchObject({ ok: true });
      const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
      const body = JSON.parse(String(init.body)) as { events: Array<Record<string, unknown>> };
      expect(body.events[0]!['event_id']).toMatch(/^evt_[0-9a-f-]{36}$/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
