import { describe, expect, it } from 'vitest';
import { parseRoute } from '../../src/core/routes';
import { testConfig } from './helpers';

describe('parseRoute', () => {
  it('routes GET / without query params to the HTML page', () => {
    const parsed = parseRoute(new Request('https://example.com/'), testConfig);

    expect(parsed).toEqual({ ok: true, route: { kind: 'page' } });
  });

  it('routes favicon requests', () => {
    expect(parseRoute(new Request('https://example.com/favicon.svg'), testConfig)).toEqual({
      ok: true,
      route: { kind: 'favicon' },
    });
    expect(parseRoute(new Request('https://example.com/favicon.ico'), testConfig)).toEqual({
      ok: true,
      route: { kind: 'favicon' },
    });
  });

  it('routes lookup requests and applies the default language', () => {
    const parsed = parseRoute(
      new Request('https://example.com/lookup?type=movie&title=Dune&year=2024'),
      testConfig,
    );

    expect(parsed).toEqual({
      ok: true,
      route: {
        kind: 'lookup',
        type: 'movie',
        title: 'Dune',
        year: 2024,
        language: 'it-IT',
      },
    });
  });

  it('routes lookup batch POST requests', () => {
    const parsed = parseRoute(
      new Request('https://example.com/lookup/batch', { method: 'POST' }),
      testConfig,
    );

    expect(parsed).toEqual({
      ok: true,
      route: {
        kind: 'lookup_batch',
      },
    });
  });

  it('rejects lookup batch GET requests', async () => {
    const parsed = parseRoute(new Request('https://example.com/lookup/batch'), testConfig);

    expect(parsed.ok).toBe(false);

    if (!parsed.ok) {
      expect(parsed.response.status).toBe(405);
      expect(parsed.response.headers.get('Allow')).toBe('POST');
    }
  });

  it('routes GET /access without query params', () => {
    expect(parseRoute(new Request('https://example.com/access'), testConfig)).toEqual({
      ok: true,
      route: { kind: 'access' },
    });
  });

  it('rejects /access with query params or another method', async () => {
    const withQuery = parseRoute(new Request('https://example.com/access?check=1'), testConfig);
    const post = parseRoute(
      new Request('https://example.com/access', { method: 'POST' }),
      testConfig,
    );

    expect(withQuery.ok).toBe(false);
    expect(post.ok).toBe(false);

    if (!withQuery.ok && !post.ok) {
      expect(withQuery.response.status).toBe(400);
      await expect(withQuery.response.json()).resolves.toEqual({
        error: { code: 'bad_request', message: 'Access route does not accept query parameters' },
      });
      expect(post.response.status).toBe(405);
      expect(post.response.headers.get('Allow')).toBe('GET');
    }
  });

  it('rejects unsupported languages', async () => {
    const parsed = parseRoute(
      new Request('https://example.com/lookup?type=movie&title=Dune&language=fr-FR'),
      testConfig,
    );

    expect(parsed.ok).toBe(false);

    if (!parsed.ok) {
      expect(parsed.response.status).toBe(400);
      await expect(parsed.response.json()).resolves.toMatchObject({
        error: { code: 'unsupported_language' },
      });
    }
  });

  it('rejects legacy root lookup query params', async () => {
    const parsed = parseRoute(
      new Request('https://example.com/?type=movie&title=Dune&year=2024'),
      testConfig,
    );

    expect(parsed.ok).toBe(false);

    if (!parsed.ok) {
      expect(parsed.response.status).toBe(400);
      await expect(parsed.response.json()).resolves.toMatchObject({
        error: { code: 'bad_request' },
      });
    }
  });

  it('rejects obsolete poster query params', async () => {
    const parsed = parseRoute(
      new Request('https://example.com/?posterPath=%2Fabc123.jpg&size=w185'),
      testConfig,
    );

    expect(parsed.ok).toBe(false);

    if (!parsed.ok) {
      expect(parsed.response.status).toBe(400);
      await expect(parsed.response.json()).resolves.toMatchObject({
        error: { code: 'bad_request' },
      });
    }
  });
});
