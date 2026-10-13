/**
 * Unit Tests for Follower Baseline Sync Engine
 * Tests pagination, rate-limit cooldown, single-flight locking, and storage caching.
 */

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import {
  syncFollowers,
  getCachedFollowers,
  setCachedFollowers,
  isCooldownActive,
  getFollowerStorageKey,
  getCooldownStorageKey,
} from '../src/services/followerSync';

describe('Follower Sync Engine', () => {
  let mockStorage: Record<string, unknown> = {};

  beforeEach(() => {
    mockStorage = {};
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn((key: string) => Promise.resolve({ [key]: mockStorage[key] })),
          set: vi.fn((obj: Record<string, unknown>) => {
            Object.assign(mockStorage, obj);
            return Promise.resolve();
          }),
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('correctly reads and writes cached followers from chrome.storage.local', async () => {
    const userId = '12345';
    const initial = await getCachedFollowers(userId);
    expect(initial).toBeNull();

    const data = {
      userId,
      followers: [
        {
          pk: '999',
          username: 'friend_a',
          full_name: 'Friend A',
          profile_pic_url: 'https://fbcdn.net/a.jpg',
        },
      ],
      last_synced_at: 1728000000000,
      total_count: 1,
    };

    await setCachedFollowers(userId, data);
    const retrieved = await getCachedFollowers(userId);
    expect(retrieved).toEqual(data);
    expect(mockStorage[getFollowerStorageKey(userId)]).toEqual(data);
  });

  it('paginates across multiple pages and accumulates unique followers', async () => {
    const userId = 'user_100';
    let fetchCallCount = 0;

    vi.stubGlobal('fetch', vi.fn((url: string) => {
      fetchCallCount++;
      if (url.includes('max_id=cursor_page_1')) {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              status: 'ok',
              users: [
                { pk: '3', username: 'follower_3', full_name: 'Three', profile_pic_url: null },
              ],
              next_max_id: null, // End of pagination
            }),
        });
      }

      return Promise.resolve({
        ok: true,
        status: 200,
        json: () =>
          Promise.resolve({
            status: 'ok',
            users: [
              { pk: '1', username: 'follower_1', full_name: 'One', profile_pic_url: null },
              { pk: '2', username: 'follower_2', full_name: 'Two', profile_pic_url: null },
            ],
            next_max_id: 'cursor_page_1',
          }),
      });
    }));

    const progressUpdates: number[] = [];
    const result = await syncFollowers(userId, {
      pageSize: 50,
      onProgress: (loaded) => progressUpdates.push(loaded),
    });

    expect(fetchCallCount).toBe(2);
    expect(result.followers.length).toBe(3);
    expect(result.followers.map((f) => f.username)).toEqual(['follower_1', 'follower_2', 'follower_3']);
    expect(progressUpdates).toEqual([2, 3]);

    // Check persisted storage
    const cached = await getCachedFollowers(userId);
    expect(cached?.followers.length).toBe(3);
  });

  it('immediately halts on HTTP 429 and activates 15-minute cooldown without retrying', async () => {
    const userId = 'rate_limited_user';

    vi.stubGlobal('fetch', vi.fn(() => {
      return Promise.resolve({
        ok: false,
        status: 429,
        statusText: 'Too Many Requests',
      });
    }));

    await expect(syncFollowers(userId)).rejects.toThrow(/Dihentikan sementara \(HTTP 429\)/);

    // Cooldown should now be active
    const cd = await isCooldownActive(userId);
    expect(cd.active).toBe(true);
    expect(cd.remainingMinutes).toBeGreaterThanOrEqual(14);

    // Subsequent call should immediately reject due to cooldown
    await expect(syncFollowers(userId)).rejects.toThrow(/cooldown 429/);
  });

  it('guarantees single-flight concurrency', async () => {
    const userId = 'single_flight_user';

    let resolveFetch: (val: any) => void;
    const pendingFetch = new Promise((res) => {
      resolveFetch = res;
    });

    vi.stubGlobal('fetch', vi.fn(() => pendingFetch));

    const call1 = syncFollowers(userId);
    const call2 = syncFollowers(userId);

    // Both should refer to the exact same promise instance
    expect(call1).toBe(call2);

    resolveFetch!({
      ok: true,
      status: 200,
      json: () =>
        Promise.resolve({
          status: 'ok',
          users: [{ pk: '55', username: 'user_55' }],
          next_max_id: null,
        }),
    });

    const [res1, res2] = await Promise.all([call1, call2]);
    expect(res1).toBe(res2);
    expect(res1.followers.length).toBe(1);
  });
});
