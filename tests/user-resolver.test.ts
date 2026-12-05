import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { resolveInstagramUser } from '../src/lib/user-resolver';
import {
  clearCapturedSessionMeta,
  getCapturedSessionMeta,
  setCapturedSessionMeta,
  storyMediaCache,
  storyReelsCache,
  upsertUserDirectoryEntry,
  userDirectoryCache,
} from '../src/lib/media-cache';

describe('user-resolver (Multi-Tier Anonymous & Downloader Resolution)', () => {
  const origFetch = globalThis.fetch;
  const origDocument = (globalThis as any).document;
  const origChrome = (globalThis as any).chrome;

  beforeEach(() => {
    userDirectoryCache.clear();
    storyReelsCache.clear();
    storyMediaCache.clear();
    clearCapturedSessionMeta();
    (globalThis as any).document = { cookie: 'csrftoken=test_csrf_123;' };
    (globalThis as any).chrome = undefined;
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    (globalThis as any).document = origDocument;
    (globalThis as any).chrome = origChrome;
  });

  it('Tier 0: resolves from Story Tray userDirectoryCache with zero network calls', async () => {
    upsertUserDirectoryEntry({
      userId: '787132',
      username: 'natgeo',
      avatarUrl: 'https://cdn.ig/natgeo.jpg',
      isPrivate: false,
      isFollowing: true,
    });

    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    const result = await resolveInstagramUser('@NatGeo');
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(result.user).toEqual({
      userId: '787132',
      username: 'natgeo',
      avatarUrl: 'https://cdn.ig/natgeo.jpg',
      isPrivate: false,
      isFollowing: true,
      source: 'cache',
    });
  });

  it('Tier 0: hydrates users and LSD from DOM storage bridge (__downplaygram_store__)', async () => {
    (globalThis as any).document = {
      cookie: 'csrftoken=test_csrf_123;',
      getElementById: (id: string) =>
        id === '__downplaygram_store__'
          ? {
              textContent: JSON.stringify({
                users: {
                  aurramrsy: {
                    userId: '99887766',
                    username: 'aurramrsy',
                    isPrivate: true,
                    isFollowing: true,
                  },
                },
                session: { lsd: 'AdBridgeLsd12345' },
              }),
            }
          : null,
    };

    globalThis.fetch = vi.fn() as any;
    const result = await resolveInstagramUser('aurramrsy');
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(result.user?.userId).toBe('99887766');
    expect(result.user?.source).toBe('cache');
    expect(getCapturedSessionMeta().lsd).toBe('AdBridgeLsd12345');
  });

  it('Tier 1: resolves via Polaris /ajax/bulk-route-definitions/ with LSD & fb_dtsg even when legacy REST 404s', async () => {
    setCapturedSessionMeta({ lsd: 'AdTestLsdToken999', fbDtsg: 'NAc_test_dtsg_777' });

    globalThis.fetch = vi.fn(async (input: any, init?: RequestInit) => {
      const url = String(input);
      if (url.includes('/ajax/bulk-route-definitions/')) {
        expect(init?.method).toBe('POST');
        expect((init?.headers as Record<string, string>)['X-FB-LSD']).toBe('AdTestLsdToken999');
        expect(String(init?.body)).toContain('route_urls%5B0%5D=%2Fnatgeo%2F');
        expect(String(init?.body)).toContain('fb_dtsg=NAc_test_dtsg_777');
        return {
          ok: true,
          status: 200,
          text: async () =>
            'for (;;);' +
            JSON.stringify({
              payload: {
                payloads: {
                  '/natgeo/': {
                    error: false,
                    result: {
                      exports: {
                        rootView: {
                          props: { id: '787132' },
                        },
                      },
                    },
                  },
                },
              },
            }),
        } as any;
      }
      return { ok: false, status: 404 } as any;
    });

    const result = await resolveInstagramUser('natgeo');
    expect(result.user).toEqual({
      userId: '787132',
      username: 'natgeo',
      source: 'route_def',
    });
    expect(userDirectoryCache.get('natgeo')?.userId).toBe('787132');
  });

  it('classifies HTTP 500 as NETWORK_ERROR (not RATE_LIMITED) while HTTP 429 stays RATE_LIMITED', async () => {
    setCapturedSessionMeta({ lsd: 'AdTestLsd500' });

    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 500,
    })) as any;

    const serverErrRes = await resolveInstagramUser('server_err_user');
    expect(serverErrRes.user).toBeNull();
    expect(serverErrRes.failureReason).toBe('NETWORK_ERROR');

    globalThis.fetch = vi.fn(async () => ({
      ok: false,
      status: 429,
    })) as any;

    const rateLimitRes = await resolveInstagramUser('rate_limit_user');
    expect(rateLimitRes.user).toBeNull();
    expect(rateLimitRes.failureReason).toBe('RATE_LIMITED');
  });

  it('Tier 2: resolves via SSR HTML profile page when LSD is missing, decoding og:image and caching LSD', async () => {
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url === 'https://www.instagram.com/instagram/') {
        return {
          ok: true,
          status: 200,
          url: 'https://www.instagram.com/instagram/',
          text: async () => `
            <html>
              <head>
                <meta property="og:image" content="https://scontent.cdninstagram.com/pic.jpg?a=1&amp;b=2" />
              </head>
              <body>
                <script type="application/json">["LSD",[],{"token":"AdExtractedHtmlLsd777"}]</script>
                <script type="application/json">{"profile_id":"25025320"}</script>
              </body>
            </html>
          `,
        } as any;
      }
      return { ok: false, status: 404 } as any;
    });

    const result = await resolveInstagramUser('instagram');
    expect(result.user).toMatchObject({
      userId: '25025320',
      username: 'instagram',
      avatarUrl: 'https://scontent.cdninstagram.com/pic.jpg?a=1&b=2',
      source: 'ssr_html',
    });
    expect(getCapturedSessionMeta().lsd).toBe('AdExtractedHtmlLsd777');
  });

  it('returns NOT_FOUND (never AUTH_FAILED) when all REST endpoints return 404 and user does not exist', async () => {
    setCapturedSessionMeta({ lsd: 'AdLsd123456' });

    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('/ajax/bulk-route-definitions/')) {
        return {
          ok: true,
          status: 200,
          text: async () =>
            'for (;;);' +
            JSON.stringify({
              payload: { payloads: { '/nonexistent_xyz/': { error: true } } },
            }),
        } as any;
      }
      return {
        ok: false,
        status: 404,
        text: async () => '<!DOCTYPE html><title>Page Not Found</title>',
      } as any;
    });

    const result = await resolveInstagramUser('nonexistent_xyz');
    expect(result.user).toBeNull();
    expect(result.failureReason).toBe('NOT_FOUND');
  });

  it('returns AUTH_FAILED when SSR HTML redirects to /accounts/login/', async () => {
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url === 'https://www.instagram.com/secretuser/') {
        return {
          ok: true,
          status: 200,
          url: 'https://www.instagram.com/accounts/login/?next=%2Fsecretuser%2F',
          text: async () => '<form id="loginForm"></form>',
        } as any;
      }
      return { ok: false, status: 401 } as any;
    });

    const result = await resolveInstagramUser('secretuser');
    expect(result.user).toBeNull();
    expect(result.failureReason).toBe('AUTH_FAILED');
  });

  it('Tier 4: falls back to Background Service Worker RESOLVE_IG_PROFILE on content-script network errors', async () => {
    (globalThis as any).chrome = {
      runtime: {
        id: 'mock_ext_id',
        sendMessage: vi.fn((msg: any, cb: (res: any) => void) => {
          expect(msg.action).toBe('RESOLVE_IG_PROFILE');
          expect(msg.username).toBe('bguser');
          cb({
            success: true,
            userId: '44556677',
            avatarUrl: 'https://cdn.ig/bg_avatar.jpg',
          });
        }),
      },
    };

    globalThis.fetch = vi.fn(async () => {
      throw new Error('Content script CORS / network failure');
    });

    const result = await resolveInstagramUser('bguser');
    expect(result.user).toEqual({
      userId: '44556677',
      username: 'bguser',
      avatarUrl: 'https://cdn.ig/bg_avatar.jpg',
      isPrivate: undefined,
      isFollowing: undefined,
      source: 'background_proxy',
    });
  });
});
