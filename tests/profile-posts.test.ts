import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fetchProfilePostsBatch } from '../src/lib/profile-posts';

describe('Profile Bulk Post Fetcher', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it('paginates profile posts and expands carousel slides into structured filepaths', async () => {
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes('max_id=cursor_2')) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            more_available: false,
            items: [
              {
                code: 'POST_TWO',
                media_type: 2,
                user: { username: 'creator_test' },
                video_versions: [{ width: 1080, height: 1920, url: 'https://cdn.ig/vid2.mp4' }],
              },
            ],
          }),
        } as any;
      }

      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => ({
          more_available: true,
          next_max_id: 'cursor_2',
          items: [
            {
              code: 'POST_ONE',
              user: { username: 'creator_test' },
              carousel_media: [
                {
                  media_type: 1,
                  image_versions2: { candidates: [{ width: 1080, height: 1080, url: 'https://cdn.ig/c1.jpg' }] },
                },
                {
                  media_type: 2,
                  video_versions: [{ width: 720, height: 1280, url: 'https://cdn.ig/c2.mp4' }],
                },
              ],
            },
          ],
        }),
      } as any;
    });

    const result = await fetchProfilePostsBatch('@creator_test', {
      maxPosts: 12,
      pageDelayMs: 0,
    });

    expect(result.username).toBe('creator_test');
    expect(result.postsScanned).toBe(2);
    expect(result.files).toHaveLength(3);
    expect(result.files[0]?.filepath).toBe('Downplaygram/creator_test/posts/post_POST_ONE_1.jpg');
    expect(result.files[1]?.filepath).toBe('Downplaygram/creator_test/posts/post_POST_ONE_2.mp4');
    expect(result.files[2]?.filepath).toBe('Downplaygram/creator_test/posts/post_POST_TWO_0.mp4');
  });

  it('filters media by photo or video cleanly', async () => {
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        more_available: false,
        items: [
          {
            code: 'IMG_POST',
            user: { username: 'creator_test' },
            image_versions2: { candidates: [{ width: 1080, height: 1080, url: 'https://cdn.ig/p.jpg' }] },
          },
          {
            code: 'VID_POST',
            user: { username: 'creator_test' },
            video_versions: [{ width: 720, height: 1280, url: 'https://cdn.ig/v.mp4' }],
          },
        ],
      }),
    })) as any;

    const photosOnly = await fetchProfilePostsBatch('creator_test', {
      mediaFilter: 'photo',
      pageDelayMs: 0,
    });
    expect(photosOnly.files).toHaveLength(1);
    expect(photosOnly.files[0]?.ext).toBe('jpg');
  });

  it('stops gracefully on HTTP 429 when partial files were already collected', async () => {
    let call = 0;
    globalThis.fetch = vi.fn(async () => {
      call++;
      if (call === 1) {
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => ({
            more_available: true,
            next_max_id: 'page2',
            items: [
              {
                code: 'P1',
                user: { username: 'user1' },
                image_versions2: { candidates: [{ url: 'https://cdn.ig/1.jpg' }] },
              },
            ],
          }),
        } as any;
      }
      return { ok: false, status: 429 } as any;
    });

    const result = await fetchProfilePostsBatch('user1', { pageDelayMs: 0 });
    expect(result.stoppedReason).toBe('rate_limited');
    expect(result.files).toHaveLength(1);
  });
});
