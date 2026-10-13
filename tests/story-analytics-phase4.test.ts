// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { computeStoryAnalytics } from '../src/analytics/storyAnalytics';
import type { ViewerSnapshot, StoryViewer, StoryMeta } from '../src/ui/storySidebar.types';

describe('Phase 4 - Analytics Engine (Pure Calculations)', () => {
  const baseMeta: StoryMeta = {
    accountId: 'acc_1',
    mediaId: 'media_100',
    takenAt: 1728000000000,
    slideIndex: 0,
    slideCount: 3,
  };

  const createViewer = (id: string, opts: Partial<StoryViewer> = {}): StoryViewer => ({
    id,
    username: `user_${id}`,
    fullName: `User ${id}`,
    avatarUrl: null,
    isVerified: false,
    followedBy: null,
    hasLiked: null,
    viewedAt: null,
    ...opts,
  });

  describe('Coverage & Partial Labeling', () => {
    it('labels coverage as partial when loaded < totalReported', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          v1: createViewer('v1'),
          v2: createViewer('v2'),
        },
        totalReported: 10,
        nextCursor: 'next_page',
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta);
      expect(result.coverage).toBe(0.2);
      expect(result.coverageStatus).toBe('partial');
      expect(result.totalViews.value).toBe(10);
      expect(result.totalViews.status).toBe('partial');
    });

    it('labels coverage as ok when loaded === totalReported', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          v1: createViewer('v1'),
          v2: createViewer('v2'),
        },
        totalReported: 2,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta);
      expect(result.coverage).toBe(1);
      expect(result.coverageStatus).toBe('ok');
      expect(result.totalViews.value).toBe(2);
      expect(result.totalViews.status).toBe('ok');
    });

    it('handles totalReported === null by using loaded count', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          v1: createViewer('v1'),
        },
        totalReported: null,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta);
      expect(result.coverage).toBe(1);
      expect(result.totalViews.value).toBe(1);
    });
  });

  describe('Non-Followers Strict Tri-State Logic (null vs false)', () => {
    it('strictly separates null (unknown) from false (non-follower)', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          // 2 non-followers (false)
          v1: createViewer('v1', { followedBy: false }),
          v2: createViewer('v2', { followedBy: false }),
          // 1 follower (true)
          v3: createViewer('v3', { followedBy: true }),
          // 2 unknown (null)
          v4: createViewer('v4', { followedBy: null }),
          v5: createViewer('v5', { followedBy: null }),
        },
        totalReported: 5,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta);

      // Only v1 and v2 should be in non-followers
      expect(result.nonFollowers.count).toBe(2);
      expect(result.tabs.nonFollowers.length).toBe(2);
      expect(result.tabs.nonFollowers.map((v) => v.id)).toEqual(['v1', 'v2']);

      // Known denominator = 3 (v1, v2, v3). Percentage = 2 / 3 * 100 = 66.666%
      expect(result.nonFollowers.percentage).toBeCloseTo(66.666, 1);
      expect(result.nonFollowers.status).toBe('ok');
    });

    it('marks non-followers as unavailable when all followedBy values are null', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          v1: createViewer('v1', { followedBy: null }),
          v2: createViewer('v2', { followedBy: null }),
        },
        totalReported: 2,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta);
      expect(result.nonFollowers.count).toBe(0);
      expect(result.nonFollowers.percentage).toBeNull();
      expect(result.nonFollowers.status).toBe('unavailable');
    });
  });

  describe('Likers Metric', () => {
    it('computes likers count and percentage over loaded viewers', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          v1: createViewer('v1', { hasLiked: true }),
          v2: createViewer('v2', { hasLiked: true }),
          v3: createViewer('v3', { hasLiked: false }),
          v4: createViewer('v4', { hasLiked: null }),
        },
        totalReported: 4,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta);
      expect(result.likers.count).toBe(2);
      expect(result.tabs.likers.length).toBe(2);
      expect(result.likers.percentage).toBe(50.0);
    });
  });

  describe('Slide Drop-Off Calculation', () => {
    it('computes drop-off rate when previous slide totals are provided', () => {
      const viewers80: Record<string, StoryViewer> = {};
      for (let i = 0; i < 80; i++) {
        viewers80[`v${i}`] = createViewer(`v${i}`);
      }

      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm2',
        viewers: viewers80,
        totalReported: 80,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      // Slide 1 total was 100, current slide 2 total is 80
      const result = computeStoryAnalytics(snapshot, null, baseMeta, [100]);
      // Drop-off = (100 - 80) / 100 = 0.2 (20%)
      expect(result.dropOff.rate).toBeCloseTo(0.2, 2);
      expect(result.dropOff.status).toBe('ok');
    });

    it('guards against division by zero and negative drop-off', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm2',
        viewers: {},
        totalReported: 120, // Viewer count grew on slide 2!
        nextCursor: null,
        capturedAt: Date.now(),
      };

      // V_first is 100, current is 120 -> max(0, 100 - 120) / 100 = 0
      const result = computeStoryAnalytics(snapshot, null, baseMeta, [100]);
      expect(result.dropOff.rate).toBe(0);

      // V_first is 0
      const zeroResult = computeStoryAnalytics(snapshot, null, baseMeta, [0]);
      expect(zeroResult.dropOff.rate).toBeNull();
      expect(zeroResult.dropOff.status).toBe('unavailable');
    });

    it('marks drop-off as unavailable when no previous slide total is available', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: { v1: createViewer('v1') },
        totalReported: 10,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, baseMeta, []);
      expect(result.dropOff.rate).toBeNull();
      expect(result.dropOff.status).toBe('unavailable');
    });
  });

  describe('Timing Buckets Calculation & Boundaries', () => {
    it('accurately categorizes viewers into half-open buckets: [0,15m), [15m,1h), [1h,6h), [6h,12h), [12h,inf)', () => {
      const takenAt = 1728000000000; // base epoch
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          // [0, 15m): 10 minutes after takenAt
          v1: createViewer('v1', { viewedAt: takenAt + 10 * 60 * 1000 }),
          // Boundary exact 15m: goes to [15m, 1h)
          v2: createViewer('v2', { viewedAt: takenAt + 15 * 60 * 1000 }),
          // [15m, 1h): 45 minutes
          v3: createViewer('v3', { viewedAt: takenAt + 45 * 60 * 1000 }),
          // Boundary exact 1h: goes to [1h, 6h)
          v4: createViewer('v4', { viewedAt: takenAt + 60 * 60 * 1000 }),
          // [1h, 6h): 3 hours
          v5: createViewer('v5', { viewedAt: takenAt + 3 * 3600 * 1000 }),
          // Boundary exact 6h: goes to [6h, 12h)
          v6: createViewer('v6', { viewedAt: takenAt + 6 * 3600 * 1000 }),
          // Boundary exact 12h: goes to [12h, inf)
          v7: createViewer('v7', { viewedAt: takenAt + 12 * 3600 * 1000 }),
          // [12h, inf): 20 hours
          v8: createViewer('v8', { viewedAt: takenAt + 20 * 3600 * 1000 }),
        },
        totalReported: 8,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, null, { ...baseMeta, takenAt });
      expect(result.timingBuckets).not.toBeNull();
      if (!result.timingBuckets) return;

      expect(result.timingBuckets[0]!).toEqual({ label: '<15m', count: 1 });
      expect(result.timingBuckets[1]!).toEqual({ label: '15m-1h', count: 2 });
      expect(result.timingBuckets[2]!).toEqual({ label: '1h-6h', count: 2 });
      expect(result.timingBuckets[3]!).toEqual({ label: '6h-12h', count: 1 });
      expect(result.timingBuckets[4]!).toEqual({ label: '>12h', count: 2 });
    });

    it('returns timingBuckets = null when takenAt or viewedAt is absent', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          v1: createViewer('v1', { viewedAt: null }),
        },
        totalReported: 1,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const resultWithoutTakenAt = computeStoryAnalytics(snapshot, null, { ...baseMeta, takenAt: null });
      expect(resultWithoutTakenAt.timingBuckets).toBeNull();

      const resultWithoutViewedAt = computeStoryAnalytics(snapshot, null, baseMeta);
      expect(resultWithoutViewedAt.timingBuckets).toBeNull();
    });
  });

  describe('Unviewed Followers ("Belum")', () => {
    it('computes set-difference only when coverage is 100%', () => {
      const snapshotFull: ViewerSnapshot = {
        accountId: 'acc_1',
        mediaId: 'm1',
        viewers: {
          f1: createViewer('f1'),
          f2: createViewer('f2'),
        },
        totalReported: 2,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const followerCache = {
        ids: new Set(['f1', 'f2', 'f3', 'f4']),
        syncedAt: Date.now(),
      };

      const resultFull = computeStoryAnalytics(snapshotFull, followerCache, baseMeta);
      // f3 and f4 have not viewed
      expect(resultFull.tabs.unviewed.length).toBe(2);
      expect(resultFull.tabs.unviewed.map((v) => v.id)).toEqual(['f3', 'f4']);

      // Unviewed followers calculated against loaded viewers
      const snapshotPartial: ViewerSnapshot = {
        ...snapshotFull,
        totalReported: 10,
      };
      const resultPartial = computeStoryAnalytics(snapshotPartial, followerCache, baseMeta);
      expect(resultPartial.tabs.unviewed.length).toBe(2);
      expect(resultPartial.tabs.unviewed.map((v) => v.id)).toEqual(['f3', 'f4']);
    });

    it('uses followerCache.users for rich user details in unviewed list', () => {
      const snapshot: ViewerSnapshot = {
        accountId: 'acc1',
        mediaId: 'm1',
        viewers: {
          v1: {
            id: 'u1',
            username: 'viewer1',
            fullName: 'Viewer One',
            avatarUrl: null,
            isVerified: false,
            followedBy: null,
            hasLiked: false,
            viewedAt: 1728000000000,
          },
        },
        totalReported: 1,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const richFollowerCache = {
        ids: new Set(['u1', 'u2']),
        users: new Map([
          [
            'u2',
            {
              pk: 'u2',
              username: 'unviewed_friend',
              fullName: 'Friend Two',
              avatarUrl: 'https://instagram.fcgk.fbcdn.net/p.jpg',
            },
          ],
        ]),
        syncedAt: Date.now(),
      };

      const result = computeStoryAnalytics(snapshot, richFollowerCache);
      expect(result.tabs.unviewed.length).toBe(1);
      expect(result.tabs.unviewed[0]?.username).toBe('unviewed_friend');
      expect(result.tabs.unviewed[0]?.fullName).toBe('Friend Two');
      expect(result.tabs.unviewed[0]?.avatarUrl).toBe('https://instagram.fcgk.fbcdn.net/p.jpg');
    });
  });

  describe('Performance Benchmark (10,000 Viewers)', () => {
    it('computes metrics on 10,000 viewers in under 50 ms', () => {
      const viewersRecord: Record<string, StoryViewer> = {};
      const takenAt = 1728000000000;

      for (let i = 0; i < 10000; i++) {
        viewersRecord[`id_${i}`] = {
          id: `id_${i}`,
          username: `user_${i}`,
          fullName: `Full User ${i}`,
          avatarUrl: null,
          isVerified: i % 100 === 0,
          followedBy: i % 3 === 0 ? false : true,
          hasLiked: i % 7 === 0,
          viewedAt: takenAt + (i % 24) * 3600 * 1000,
        };
      }

      const snapshot: ViewerSnapshot = {
        accountId: 'acc_benchmark',
        mediaId: 'media_bench',
        viewers: viewersRecord,
        totalReported: 10000,
        nextCursor: null,
        capturedAt: Date.now(),
      };

      const start = performance.now();
      const result = computeStoryAnalytics(snapshot, null, { ...baseMeta, takenAt });
      const elapsed = performance.now() - start;

      expect(result).toBeDefined();
      expect(result.tabs.all.length).toBe(10000);
      expect(elapsed).toBeLessThan(50); // Benchmark: under 50ms
    });
  });
});
