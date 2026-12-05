// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { safeRemoveNode, KillSwitch, STORY_SIDEBAR_TAG } from '../src/lib/story-analytics/utils';
import {
  mountStorySidebar,
  unmountStorySidebar,
  getStorySidebar,
} from '../src/ui/storySidebar';
import type { AnalyticsResult } from '../src/ui/storySidebar.types';

describe('Phase 1 - Story Sidebar & Foundation Utilities', () => {
  beforeEach(() => {
    unmountStorySidebar();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    unmountStorySidebar();
    document.body.innerHTML = '';
  });

  describe('safeRemoveNode', () => {
    it('handles null and undefined without throwing', () => {
      expect(() => safeRemoveNode(null)).not.toThrow();
      expect(() => safeRemoveNode(undefined)).not.toThrow();
    });

    it('handles detached node without parent without throwing', () => {
      const detached = document.createElement('div');
      expect(() => safeRemoveNode(detached)).not.toThrow();
    });

    it('removes attached node from parent successfully', () => {
      const parent = document.createElement('div');
      const child = document.createElement('span');
      parent.appendChild(child);
      document.body.appendChild(parent);

      expect(parent.contains(child)).toBe(true);
      safeRemoveNode(child);
      expect(parent.contains(child)).toBe(false);
    });

    it('handles already-removed node without throwing', () => {
      const node = document.createElement('div');
      document.body.appendChild(node);
      safeRemoveNode(node);
      expect(() => safeRemoveNode(node)).not.toThrow();
    });

    it('falls back safely to parentNode.removeChild when node.remove is missing', () => {
      const parent = document.createElement('div');
      const child = document.createElement('span');
      parent.appendChild(child);
      document.body.appendChild(parent);

      // Delete child.remove to test parentNode.removeChild branch
      // @ts-expect-error testing fallback
      child.remove = undefined;

      safeRemoveNode(child);
      expect(parent.contains(child)).toBe(false);
    });
  });

  describe('Mount Idempotency & Lifecycle', () => {
    it('mountStorySidebar called multiple times creates exactly 1 host node in document.body', () => {
      const first = mountStorySidebar();
      const second = mountStorySidebar();
      const third = mountStorySidebar();

      expect(first).toBe(second);
      expect(second).toBe(third);

      const hosts = document.querySelectorAll(STORY_SIDEBAR_TAG);
      expect(hosts.length).toBe(1);
      const host = hosts[0];
      expect(host).toBeDefined();
      expect(document.body.contains(host as Node)).toBe(true);
    });

    it('unmountStorySidebar called multiple times does not throw and removes host completely', () => {
      mountStorySidebar();
      expect(document.querySelectorAll(STORY_SIDEBAR_TAG).length).toBe(1);

      expect(() => unmountStorySidebar()).not.toThrow();
      expect(document.querySelectorAll(STORY_SIDEBAR_TAG).length).toBe(0);
      expect(getStorySidebar()).toBeNull();

      expect(() => unmountStorySidebar()).not.toThrow();
      expect(() => unmountStorySidebar()).not.toThrow();
    });
  });

  describe('Panel State Rendering', () => {
    it('renders all defined panel states cleanly without throwing', () => {
      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      if (!controller) return;

      const states = [
        'idle',
        'loading',
        'ready',
        'partial',
        'unavailable_not_owner',
        'error',
        'disabled',
      ] as const;

      for (const st of states) {
        expect(() => controller.setState(st)).not.toThrow();
        expect(controller.getState()).toBe(st);

        const host = document.querySelector(STORY_SIDEBAR_TAG);
        expect(host).not.toBeNull();
        expect(host?.shadowRoot).not.toBeNull();
        expect(host?.shadowRoot?.querySelector('.dpg-sidebar-root')).not.toBeNull();
      }
    });

    it('renders ready and partial states with metrics and viewer list', () => {
      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      if (!controller) return;

      const mockAnalytics: AnalyticsResult = {
        mediaId: '123456789',
        coverage: 0.8,
        coverageStatus: 'partial',
        totalViews: { value: 100, status: 'partial', isEstimate: false },
        nonFollowers: { count: 20, percentage: 25.0, status: 'ok' },
        likers: { count: 15, percentage: 18.7, status: 'ok' },
        dropOff: { rate: 0.12, status: 'ok', isEstimate: false },
        timingBuckets: [
          { label: '<15m', count: 30 },
          { label: '15m-1h', count: 25 },
        ],
        tabs: {
          all: [
            {
              id: '1',
              username: 'user_one',
              fullName: 'User One',
              avatarUrl: null,
              isVerified: true,
              followedBy: true,
              hasLiked: true,
              viewedAt: Date.now(),
            },
            {
              id: '2',
              username: 'user_two',
              fullName: null,
              avatarUrl: 'https://example.com/avatar.jpg',
              isVerified: false,
              followedBy: false,
              hasLiked: false,
              viewedAt: Date.now() - 5000,
            },
          ],
          nonFollowers: [],
          likers: [],
          unviewed: [],
        },
      };

      controller.updateAnalytics(mockAnalytics);
      expect(controller.getState()).toBe('partial');

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      expect(shadow?.querySelector('#val-views')?.textContent).toBe('100');
      expect(shadow?.querySelector('#val-nonfollowers')?.textContent).toBe('20');
      expect(shadow?.querySelector('#val-likers')?.textContent).toBe('15');
      expect(shadow?.querySelector('#val-dropoff')?.textContent).toBe('12.0%');
      expect(shadow?.querySelectorAll('.dpg-viewer-row').length).toBe(2);

      // Verify clean avatar image rendering (no referrerpolicy or crossorigin)
      const avatarImg = shadow?.querySelector<HTMLImageElement>('.dpg-avatar-img');
      expect(avatarImg).not.toBeNull();
      expect(avatarImg?.getAttribute('referrerpolicy')).toBeNull();
      expect(avatarImg?.getAttribute('crossorigin')).toBeNull();
    });

    it('displays "Slide Pertama (0%)" on first slide or single slide', () => {
      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      if (!controller) return;

      controller.updateStoryMeta({
        accountId: 'user_owner',
        mediaId: 'm_first',
        takenAt: Date.now(),
        slideIndex: 0,
        slideCount: 3,
      });

      const mockAnalytics: AnalyticsResult = {
        mediaId: 'm_first',
        coverage: 1,
        coverageStatus: 'ok',
        totalViews: { value: 130, status: 'ok', isEstimate: false },
        nonFollowers: { count: 10, percentage: 7.7, status: 'ok' },
        likers: { count: 25, percentage: 19.2, status: 'ok' },
        dropOff: { rate: null, status: 'unavailable', isEstimate: false },
        timingBuckets: [],
        tabs: {
          all: [],
          nonFollowers: [],
          likers: [],
          unviewed: [],
        },
      };

      controller.updateAnalytics(mockAnalytics);
      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      expect(shadow?.querySelector('#val-dropoff')?.textContent).toBe('Slide Pertama (0%)');
    });

    it('toggles collapse state properly', () => {
      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      if (!controller) return;

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const root = shadow?.querySelector('.dpg-sidebar-root');
      expect(root?.classList.contains('collapsed')).toBe(false);

      controller.toggleCollapse();
      expect(root?.classList.contains('collapsed')).toBe(true);

      controller.toggleCollapse();
      expect(root?.classList.contains('collapsed')).toBe(false);
    });

    it('resolves active user ID via zero-network waterfall and updates button to X Followers Tersinkron without calling web_profile_info', async () => {
      document.cookie = 'ds_user_id=888999; path=/';
      const mockStorage: Record<string, unknown> = {};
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

      const fetchSpy = vi.fn().mockImplementation((url: string) => {
        expect(url).not.toContain('web_profile_info');
        return Promise.resolve({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              status: 'ok',
              users: [
                { pk: '101', username: 'user_101', full_name: 'User 101' },
                { pk: '102', username: 'user_102', full_name: 'User 102' },
              ],
              next_max_id: null,
            }),
        });
      });
      vi.stubGlobal('fetch', fetchSpy);

      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      controller?.setState('ready');

      await controller?.handleFollowerSync();

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const label = shadow?.querySelector('.dpg-sync-label');
      expect(label?.textContent).toBe('2 Followers Tersinkron');

      // Verify fetch called the friendships followers endpoint directly with 888999
      expect(fetchSpy).toHaveBeenCalledWith(
        expect.stringContaining('/api/v1/friendships/888999/followers/'),
        expect.anything()
      );
    });
  });

  describe('Event Isolation', () => {
    it('stops propagation of keyboard events to prevent IG hotkeys from firing', () => {
      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      controller?.setState('ready');

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const searchInput = shadow?.querySelector<HTMLInputElement>('.dpg-search-input');
      expect(searchInput).not.toBeNull();

      let documentEventFired = false;
      const docListener = () => {
        documentEventFired = true;
      };
      document.addEventListener('keydown', docListener);

      const event = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
      const stopSpy = vi.spyOn(event, 'stopPropagation');

      searchInput?.dispatchEvent(event);

      expect(stopSpy).toHaveBeenCalled();
      expect(documentEventFired).toBe(false);

      document.removeEventListener('keydown', docListener);
    });
  });

  describe('KillSwitch', () => {
    it('triggers after 5 errors within 60s and invokes callback', () => {
      const triggerFn = vi.fn();
      const ks = new KillSwitch(5, 60000, triggerFn);

      expect(ks.isDisabled()).toBe(false);
      ks.recordError(new Error('err1'));
      ks.recordError(new Error('err2'));
      ks.recordError(new Error('err3'));
      ks.recordError(new Error('err4'));
      expect(ks.isDisabled()).toBe(false);
      expect(triggerFn).not.toHaveBeenCalled();

      ks.recordError(new Error('err5'));
      expect(ks.isDisabled()).toBe(true);
      expect(triggerFn).toHaveBeenCalledTimes(1);

      // Reset
      ks.reset();
      expect(ks.isDisabled()).toBe(false);
    });
  });
});
