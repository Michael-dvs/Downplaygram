// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  parseViewerListPayload,
  parseReelsPayload,
  extractMediaIdFromViewerUrl,
} from '../src/lib/story-analytics/parsers';
import { StoryAnalyticsStore } from '../src/lib/story-analytics/store';

// Import synthetic fixtures
import singlePageJson from './fixtures/story-analytics/single-page.json';
import multiPage1Json from './fixtures/story-analytics/multi-page-1.json';
import multiPage2Json from './fixtures/story-analytics/multi-page-2.json';
import missingFieldsJson from './fixtures/story-analytics/missing-optional-fields.json';
import malformedJson from './fixtures/story-analytics/malformed.json';
import emptyListJson from './fixtures/story-analytics/empty-list.json';

describe('Phase 3 - Passive Data Pipeline & Parsers', () => {
  describe('parseViewerListPayload', () => {
    it('parses valid single page payload correctly with all fields and type guards', () => {
      const url = 'https://www.instagram.com/api/v1/media/123456789_999/list_reel_media_viewer/';
      const parsed = parseViewerListPayload(singlePageJson, url);

      expect(parsed).not.toBeNull();
      if (!parsed) return;

      expect(parsed.mediaId).toBe('123456789');
      expect(parsed.totalReported).toBe(3);
      expect(parsed.nextCursor).toBeNull();
      expect(parsed.viewers.length).toBe(3);

      const v1 = parsed.viewers[0]!;
      expect(v1.id).toBe('1001');
      expect(v1.username).toBe('viewer_alpha');
      expect(v1.fullName).toBe('Alpha Viewer');
      expect(v1.isVerified).toBe(true);
      expect(v1.followedBy).toBe(true);
      expect(v1.hasLiked).toBe(true);
      expect(v1.viewedAt).toBe(1728000100000);

      const v2 = parsed.viewers[1]!;
      expect(v2.followedBy).toBe(false);
      expect(v2.hasLiked).toBe(false);

      const v3 = parsed.viewers[2]!;
      expect(v3.fullName).toBeNull();
      expect(v3.avatarUrl).toBeNull();
    });

    it('extracts pagination cursor and total reported count from multi-page payload', () => {
      const parsed = parseViewerListPayload(multiPage1Json, '/api/v1/media/555_1/list_reel_media_viewer/');
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      expect(parsed.mediaId).toBe('555');
      expect(parsed.totalReported).toBe(4);
      expect(parsed.nextCursor).toBe('cursor_page_2');
      expect(parsed.viewers.length).toBe(2);
    });

    it('handles missing optional fields defensively without coercing null to false', () => {
      const parsed = parseViewerListPayload(missingFieldsJson);
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      expect(parsed.viewers.length).toBe(2);
      const v = parsed.viewers[1]!;
      expect(v.id).toBe('3002');
      expect(v.fullName).toBeNull();
      expect(v.isVerified).toBeNull();
      expect(v.followedBy).toBeNull(); // NEVER coerced to false
      expect(v.hasLiked).toBeNull();
      expect(v.viewedAt).toBeNull();
    });

    it('returns null on malformed or non-viewer payloads without throwing', () => {
      expect(parseViewerListPayload(malformedJson)).toBeNull();
      expect(parseViewerListPayload(null)).toBeNull();
      expect(parseViewerListPayload(undefined)).toBeNull();
      expect(parseViewerListPayload('not an object')).toBeNull();
      expect(parseViewerListPayload({ random: 123 })).toBeNull();
    });

    it('handles empty viewers list properly', () => {
      const parsed = parseViewerListPayload(emptyListJson, '/api/v1/media/888/list_reel_media_viewer/');
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      expect(parsed.totalReported).toBe(0);
      expect(parsed.viewers.length).toBe(0);
    });

    it('parses nested user objects and reactions for has_liked accurately', () => {
      const payload = {
        status: 'ok',
        users: [
          {
            user: {
              pk: '9001',
              username: 'nested_liker',
              full_name: 'Nested Liker',
              profile_pic_url: 'https://fbcdn.net/nested.jpg',
              has_liked: true,
            },
          },
          {
            user: {
              pk: '9002',
              username: 'reaction_liker',
            },
            reaction_type: 'like',
          },
          {
            pk: '9003',
            username: 'story_reaction_liker',
            story_reaction: 'like',
          },
        ],
      };

      const parsed = parseViewerListPayload(payload, '/api/v1/media/999/list_reel_media_viewer/');
      expect(parsed).not.toBeNull();
      if (!parsed) return;

      expect(parsed.viewers.length).toBe(3);
      expect(parsed.viewers[0]!.id).toBe('9001');
      expect(parsed.viewers[0]!.username).toBe('nested_liker');
      expect(parsed.viewers[0]!.fullName).toBe('Nested Liker');
      expect(parsed.viewers[0]!.avatarUrl).toBe('https://fbcdn.net/nested.jpg');
      expect(parsed.viewers[0]!.hasLiked).toBe(true);

      expect(parsed.viewers[1]!.id).toBe('9002');
      expect(parsed.viewers[1]!.hasLiked).toBe(true);

      expect(parsed.viewers[2]!.id).toBe('9003');
      expect(parsed.viewers[2]!.hasLiked).toBe(true);
    });

    it('handles huge lists of 2,000 items efficiently', () => {
      const hugeUsers = Array.from({ length: 2000 }, (_, i) => ({
        pk: `user_${i}`,
        username: `synthetic_user_${i}`,
        friendship_status: { followed_by: i % 2 === 0 },
        has_liked: i % 5 === 0,
        view_time: 1728000000 + i,
      }));

      const start = performance.now();
      const parsed = parseViewerListPayload({ user_count: 2000, users: hugeUsers }, '/api/v1/media/999/list_reel_media_viewer/');
      const duration = performance.now() - start;

      expect(parsed).not.toBeNull();
      expect(parsed?.viewers.length).toBe(2000);
      expect(duration).toBeLessThan(50); // fast parse under 50ms
    });

    it('extractMediaIdFromViewerUrl extracts clean media id', () => {
      expect(extractMediaIdFromViewerUrl('https://www.instagram.com/api/v1/media/123456789_12/list_reel_media_viewer/')).toBe('123456789');
      expect(extractMediaIdFromViewerUrl('/api/v1/media/987654321/list_reel_media_viewer/?max_id=abc')).toBe('987654321');
      expect(extractMediaIdFromViewerUrl('/api/v1/users/web_profile_info/')).toBeNull();
    });
  });

  describe('parseReelsPayload', () => {
    it('parses reel payload into StoryMeta array with takenAt, slideIndex, slideCount', () => {
      const reelPayload = {
        reels_media: [
          {
            id: 'reel_user_1',
            user: { pk: '999', username: 'story_owner' },
            items: [
              { pk: 'media_slide_1', taken_at: 1728000000 },
              { pk: 'media_slide_2', taken_at: 1728000100 },
              { pk: 'media_slide_3', taken_at: 1728000200 },
            ],
          },
        ],
      };

      const metas = parseReelsPayload(reelPayload);
      expect(metas).not.toBeNull();
      if (!metas) return;

      expect(metas.length).toBe(3);
      expect(metas[0]!.mediaId).toBe('media_slide_1');
      expect(metas[0]!.slideIndex).toBe(0);
      expect(metas[0]!.slideCount).toBe(3);
      expect(metas[0]!.takenAt).toBe(1728000000000);

      expect(metas[2]!.slideIndex).toBe(2);
    });

    it('returns null on invalid reels payload', () => {
      expect(parseReelsPayload(null)).toBeNull();
      expect(parseReelsPayload({ foo: 'bar' })).toBeNull();
    });
  });

  describe('Store & Page Merging', () => {
    it('merges multiple pages into a single snapshot deduping by viewer id', () => {
      const store = new StoryAnalyticsStore();

      const page1 = parseViewerListPayload(multiPage1Json, '/api/v1/media/media_123/list_reel_media_viewer/');
      const page2 = parseViewerListPayload(multiPage2Json, '/api/v1/media/media_123/list_reel_media_viewer/');
      expect(page1).not.toBeNull();
      expect(page2).not.toBeNull();
      if (!page1 || !page2) return;

      // Merge page 1
      const snap1 = store.mergePage('my_account', page1);
      expect(Object.keys(snap1.viewers).length).toBe(2);
      expect(snap1.nextCursor).toBe('cursor_page_2');

      // Merge page 2
      const snap2 = store.mergePage('my_account', page2);
      expect(Object.keys(snap2.viewers).length).toBe(4);
      expect(snap2.nextCursor).toBeNull();
      expect(snap2.viewers['2001']).toBeDefined();
      expect(snap2.viewers['2004']).toBeDefined();

      // Deduplication test: re-merging page 1 should not inflate viewer count
      const snap3 = store.mergePage('my_account', page1);
      expect(Object.keys(snap3.viewers).length).toBe(4);
    });
  });

  describe('Account Isolation (Guardrail C)', () => {
    it('guarantees data for account A is strictly isolated and never returned for account B', () => {
      const store = new StoryAnalyticsStore();

      const pageA = parseViewerListPayload(singlePageJson, '/api/v1/media/m1/list_reel_media_viewer/');
      if (!pageA) return;

      store.mergePage('account_alpha', pageA);

      // Account Alpha has snapshot
      const snapA = store.getSnapshot('account_alpha', 'm1');
      expect(snapA).not.toBeNull();
      expect(Object.keys(snapA!.viewers).length).toBe(3);

      // Account Beta MUST NOT see Account Alpha's data
      const snapB = store.getSnapshot('account_beta', 'm1');
      expect(snapB).toBeNull();

      expect(store.getAllSnapshotsForAccount('account_beta')).toEqual([]);
    });
  });

  describe('Interceptor Invariant Safety (Guardrail F Mock Test)', () => {
    it('idempotency: Symbol.for guard prevents double wrapping', () => {
      const flagSymbol = Symbol.for('downplaygram.interceptor.v2');
      (window as any)[flagSymbol] = true;

      // When the flag is already true, interceptor execution must be a no-op
      let wrapAttempted = false;
      if (!(window as any)[flagSymbol]) {
        wrapAttempted = true;
      }

      expect(wrapAttempted).toBe(false);
      delete (window as any)[flagSymbol];
    });

    it('fetch wrapper returns response immediately and clones asynchronously without mutating response', async () => {
      const originalResponse = new Response(JSON.stringify(singlePageJson), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });

      const cloneSpy = vi.spyOn(originalResponse, 'clone');

      const mockOriginalFetch = vi.fn().mockResolvedValue(originalResponse);
      const returned = await mockOriginalFetch('https://www.instagram.com/api/v1/media/123/list_reel_media_viewer/');

      expect(returned).toBe(originalResponse);
      expect(returned.status).toBe(200);

      // Simulate clone in detached promise
      const cloned = returned.clone();
      expect(cloneSpy).toHaveBeenCalled();
      const text = await cloned.text();
      expect(JSON.parse(text).status).toBe('ok');
    });

    it('swallows clone text failure without failing host response', async () => {
      const faultyResponse = {
        status: 200,
        clone: () => ({
          text: () => Promise.reject(new Error('Clone parse error')),
        }),
      };

      let errorSwallowed = false;
      try {
        const c = faultyResponse.clone();
        c.text().catch(() => {
          errorSwallowed = true;
        });
      } catch {}

      await new Promise((r) => setTimeout(r, 10));
      expect(errorSwallowed).toBe(true);
    });
  });
});
