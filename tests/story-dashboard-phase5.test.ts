// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mountStorySidebar, unmountStorySidebar, getStorySidebar } from '../src/ui/storySidebar';
import { STORY_SIDEBAR_TAG } from '../src/lib/story-analytics/utils';
import type { AnalyticsResult, StoryViewer } from '../src/ui/storySidebar.types';

describe('Phase 5 - Dashboard Visualization & DOM Security', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    unmountStorySidebar();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    unmountStorySidebar();
    document.body.innerHTML = '';
  });

  const createDummyAnalytics = (viewers: StoryViewer[] = []): AnalyticsResult => ({
    mediaId: 'media_test',
    coverage: 1,
    coverageStatus: 'ok',
    totalViews: { value: viewers.length, status: 'ok', isEstimate: false },
    nonFollowers: {
      count: viewers.filter((v) => v.followedBy === false).length,
      percentage: 20.0,
      status: 'ok',
    },
    likers: {
      count: viewers.filter((v) => v.hasLiked === true).length,
      percentage: 10.0,
      status: 'ok',
    },
    dropOff: { rate: 0.05, status: 'ok', isEstimate: false },
    timingBuckets: [
      { label: '<15m', count: 10 },
      { label: '15m-1h', count: 5 },
    ],
    tabs: {
      all: viewers,
      nonFollowers: viewers.filter((v) => v.followedBy === false),
      likers: viewers.filter((v) => v.hasLiked === true),
      unviewed: [],
    },
  });

  describe('Panel State & Tab DOM Rendering', () => {
    it('renders all states and tabs accurately', () => {
      const controller = mountStorySidebar();
      expect(controller).not.toBeNull();
      if (!controller) return;

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;

      // 1. Idle state
      controller.setState('idle');
      expect(shadow?.querySelector('.dpg-state-text')?.textContent).toContain('Buka daftar penonton');

      // 2. Loading state
      controller.setState('loading');
      expect(shadow?.querySelector('.dpg-spinner')).not.toBeNull();

      // 3. Unavailable state
      controller.setState('unavailable_not_owner');
      expect(shadow?.querySelector('.dpg-state-text')?.textContent).toContain('Data penonton hanya tersedia');

      // 4. Ready state with dummy data
      const viewers: StoryViewer[] = [
        {
          id: '1',
          username: 'user_regular',
          fullName: 'Regular User',
          avatarUrl: null,
          isVerified: false,
          followedBy: true,
          hasLiked: false,
          viewedAt: Date.now(),
        },
        {
          id: '2',
          username: 'user_nonfollower',
          fullName: 'Non Follower',
          avatarUrl: null,
          isVerified: false,
          followedBy: false,
          hasLiked: true,
          viewedAt: Date.now(),
        },
      ];

      controller.updateAnalytics(createDummyAnalytics(viewers));
      expect(shadow?.querySelector('#val-views')?.textContent).toBe('2');
      expect(shadow?.querySelectorAll('.dpg-viewer-row').length).toBe(2);

      // Switch to Non-Followers tab
      const nonFollowersTab = shadow?.querySelector<HTMLButtonElement>('.dpg-tab-btn[data-tab="nonFollowers"]');
      nonFollowersTab?.click();
      expect(shadow?.querySelectorAll('.dpg-viewer-row').length).toBe(1);
      expect(shadow?.querySelector('.dpg-viewer-username')?.textContent).toBe('user_nonfollower');

      // Switch to Likers tab
      const likersTab = shadow?.querySelector<HTMLButtonElement>('.dpg-tab-btn[data-tab="likers"]');
      likersTab?.click();
      expect(shadow?.querySelectorAll('.dpg-viewer-row').length).toBe(1);

      // Switch to Belum (unviewed) tab
      const unviewedTab = shadow?.querySelector<HTMLButtonElement>('.dpg-tab-btn[data-tab="unviewed"]');
      unviewedTab?.click();
      expect(shadow?.querySelector('.dpg-list-empty')?.textContent).toContain('[DATA BELUM TERSEDIA]');
    });
  });

  describe('XSS Prevention (Guardrail B)', () => {
    it('renders malicious viewer strings as inert text without executing scripts or injecting HTML', () => {
      const controller = mountStorySidebar();
      if (!controller) return;

      const maliciousViewer: StoryViewer = {
        id: '999',
        username: '<img src="x" onerror="window.__xss_fired=true">',
        fullName: '<script>window.__script_executed=true</script>',
        avatarUrl: null,
        isVerified: false,
        followedBy: true,
        hasLiked: false,
        viewedAt: Date.now(),
      };

      controller.updateAnalytics(createDummyAnalytics([maliciousViewer]));

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const usernameSpan = shadow?.querySelector('.dpg-viewer-username');
      const fullNameSpan = shadow?.querySelector('.dpg-viewer-fullname');

      // Text should match string literally
      expect(usernameSpan?.textContent).toBe('<img src="x" onerror="window.__xss_fired=true">');
      expect(fullNameSpan?.textContent).toBe('<script>window.__script_executed=true</script>');

      // No HTML tags should have been parsed inside the username or fullname spans
      expect(usernameSpan?.querySelector('img')).toBeNull();
      expect(fullNameSpan?.querySelector('script')).toBeNull();
      expect((window as any).__xss_fired).toBeUndefined();
      expect((window as any).__script_executed).toBeUndefined();
    });
  });

  describe('Search & Filter Functionality', () => {
    it('filters viewer list by username or full name with 150ms debounce', () => {
      const controller = mountStorySidebar();
      if (!controller) return;

      const viewers: StoryViewer[] = [
        {
          id: '1',
          username: 'alice_wonder',
          fullName: 'Alice In Wonderland',
          avatarUrl: null,
          isVerified: false,
          followedBy: true,
          hasLiked: false,
          viewedAt: Date.now(),
        },
        {
          id: '2',
          username: 'bob_builder',
          fullName: 'Bob The Builder',
          avatarUrl: null,
          isVerified: false,
          followedBy: true,
          hasLiked: false,
          viewedAt: Date.now(),
        },
      ];

      controller.updateAnalytics(createDummyAnalytics(viewers));
      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const searchInput = shadow?.querySelector<HTMLInputElement>('.dpg-search-input');
      expect(searchInput).not.toBeNull();

      // Type "alice"
      if (searchInput) {
        searchInput.value = 'alice';
        searchInput.dispatchEvent(new Event('input'));
      }

      // Fast-forward 160ms past 150ms debounce
      vi.advanceTimersByTime(160);

      const rows = shadow?.querySelectorAll('.dpg-viewer-row');
      expect(rows?.length).toBe(1);
      expect(shadow?.querySelector('.dpg-viewer-username')?.textContent).toBe('alice_wonder');

      // Search by full name "builder"
      if (searchInput) {
        searchInput.value = 'builder';
        searchInput.dispatchEvent(new Event('input'));
      }
      vi.advanceTimersByTime(160);

      const rowsBob = shadow?.querySelectorAll('.dpg-viewer-row');
      expect(rowsBob?.length).toBe(1);
      expect(shadow?.querySelector('.dpg-viewer-username')?.textContent).toBe('bob_builder');
    });
  });

  describe('Windowed/Chunked Rendering (5,000 Rows)', () => {
    it('renders initial chunk of 100 rows instantly for 5k viewers and appends on scroll', () => {
      const controller = mountStorySidebar();
      if (!controller) return;

      const largeList: StoryViewer[] = Array.from({ length: 5000 }, (_, i) => ({
        id: `viewer_${i}`,
        username: `synthetic_${i}`,
        fullName: `User ${i}`,
        avatarUrl: null,
        isVerified: false,
        followedBy: true,
        hasLiked: false,
        viewedAt: Date.now(),
      }));

      controller.updateAnalytics(createDummyAnalytics(largeList));

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const initialRows = shadow?.querySelectorAll('.dpg-viewer-row');

      // Initial chunk should render exactly 100 rows
      expect(initialRows?.length).toBe(100);

      // Simulate scrolling to trigger next chunk
      const scrollContainer = shadow?.querySelector<HTMLElement>('.dpg-viewer-list');
      if (scrollContainer) {
        // Mock scroll dimensions
        Object.defineProperty(scrollContainer, 'scrollTop', { value: 500, configurable: true });
        Object.defineProperty(scrollContainer, 'clientHeight', { value: 300, configurable: true });
        Object.defineProperty(scrollContainer, 'scrollHeight', { value: 800, configurable: true });

        scrollContainer.dispatchEvent(new Event('scroll'));

        const appendedRows = shadow?.querySelectorAll('.dpg-viewer-row');
        expect(appendedRows?.length).toBe(200);
      }
    });
  });

  describe('Keyboard Event Isolation in Search Box', () => {
    it('isolates typing in search input so Instagram hotkeys never fire', () => {
      const controller = mountStorySidebar();
      if (!controller) return;
      controller.setState('ready');

      const shadow = document.querySelector(STORY_SIDEBAR_TAG)?.shadowRoot;
      const searchInput = shadow?.querySelector<HTMLInputElement>('.dpg-search-input');

      let documentEventReceived = false;
      const onDocKey = () => {
        documentEventReceived = true;
      };
      document.addEventListener('keydown', onDocKey);

      const spaceEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true });
      const stopSpy = vi.spyOn(spaceEvent, 'stopPropagation');
      searchInput?.dispatchEvent(spaceEvent);

      expect(stopSpy).toHaveBeenCalled();
      expect(documentEventReceived).toBe(false);

      document.removeEventListener('keydown', onDocKey);
    });
  });
});
