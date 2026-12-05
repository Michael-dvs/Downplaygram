/**
 * Downplaygram Story Analytics - Route Observer & Mount Lifecycle Engine
 * Enforces strict Owner-Only mounting: NEVER mounts on other users' stories or highlights.
 * Synchronizes slide-specific snapshots and clean unmount transitions.
 */

import { mountStorySidebar, unmountStorySidebar, getStorySidebar } from '../../ui/storySidebar';
import {
  resolveActiveAccount,
  isStoryOwner,
  hydrateActiveAccountFromStorage,
  persistVerifiedSelfAccount,
} from './account-resolver';
import { capturedReelMetas } from './relay-listener';
import { storyAnalyticsStore } from '../../lib/story-analytics/store';
import { storyReelsCache } from '../../lib/media-cache';
import { computeStoryAnalytics } from '../../analytics/storyAnalytics';
import { isExtensionContextValid } from '../../lib/runtime';

export interface StoryRouteMatch {
  isStoryRoute: boolean;
  username: string | null;
  mediaId: string | null;
}

/**
 * Route Matcher
 * Supports:
 * - /stories/<username>/<media_id>/
 * - /stories/<username>/<media_id>
 * - /stories/<username>/
 * - /stories/<username>
 * Rejects:
 * - /stories/highlights/...
 * - /stories/ alone
 * - other paths
 */
export function matchStoryRoute(pathname: string): StoryRouteMatch {
  const m = /^\/stories\/([A-Za-z0-9._]+)(?:\/(\d+))?\/?$/.exec(pathname);
  if (!m) {
    return { isStoryRoute: false, username: null, mediaId: null };
  }
  const username = m[1];
  if (!username || username === 'highlights') {
    return { isStoryRoute: false, username: null, mediaId: null };
  }
  const mediaId = m[2] || null;
  return {
    isStoryRoute: true,
    username,
    mediaId,
  };
}

export class StoryRouteLifecycle {
  private lastUrl = '';
  private lastPathname = '';
  private pendingUnmountTimer: ReturnType<typeof setTimeout> | null = null;
  private isDestroyed = false;
  private cleanupFns: Array<() => void> = [];

  constructor() {
    this.init();
  }

  private init(): void {
    if (typeof window === 'undefined') return;

    this.lastUrl = window.location.href;
    this.lastPathname = window.location.pathname;
    this.handleRouteChange(window.location.pathname);

    const onPopstate = () => this.checkUrlChange();
    window.addEventListener('popstate', onPopstate);
    window.addEventListener('hashchange', onPopstate);
    this.cleanupFns.push(() => {
      window.removeEventListener('popstate', onPopstate);
      window.removeEventListener('hashchange', onPopstate);
    });

    const navObj = (window as unknown as { navigation?: EventTarget }).navigation;
    if (navObj && typeof navObj.addEventListener === 'function') {
      const onNavigateEvent = () => setTimeout(() => this.checkUrlChange(), 0);
      navObj.addEventListener('navigate', onNavigateEvent);
      this.cleanupFns.push(() => {
        navObj.removeEventListener('navigate', onNavigateEvent);
      });
    }

    const pollInterval = setInterval(() => {
      if (!isExtensionContextValid()) {
        this.destroy();
        return;
      }
      this.checkUrlChange();
    }, 500);
    this.cleanupFns.push(() => clearInterval(pollInterval));
  }

  public checkUrlChange(): void {
    if (this.isDestroyed || typeof window === 'undefined') return;
    const current = window.location.href;
    if (current !== this.lastUrl) {
      this.lastUrl = current;
      this.lastPathname = window.location.pathname;
      this.handleRouteChange(window.location.pathname);
    }
  }

  public recheckCurrentRoute(): void {
    if (this.isDestroyed || typeof window === 'undefined') return;
    this.handleRouteChange(window.location.pathname);
  }

  public handleRouteChange(pathname: string): void {
    if (this.isDestroyed) return;
    this.lastPathname = pathname;

    const match = matchStoryRoute(pathname);

    if (match.isStoryRoute && match.username) {
      const activeAccount = resolveActiveAccount();
      const isOwner = isStoryOwner(match.username, activeAccount, false, match.mediaId);

      // STRICT OWNER-ONLY GUARD: Never mount on another user's story!
      if (!isOwner) {
        if (this.pendingUnmountTimer) {
          clearTimeout(this.pendingUnmountTimer);
          this.pendingUnmountTimer = null;
        }
        unmountStorySidebar();

        // Try async background cookie + storage hydration once in case ds_user_id wasn't ready synchronously
        const expectedPath = pathname;
        hydrateActiveAccountFromStorage()
          .then((hydrated) => {
            if (this.isDestroyed || this.lastPathname !== expectedPath) return;
            if (isStoryOwner(match.username!, hydrated, false, match.mediaId)) {
              if (hydrated.id && match.username) {
                persistVerifiedSelfAccount(hydrated.id, match.username);
              }
              this.handleRouteChange(expectedPath);
            }
          })
          .catch(() => {});
        return;
      }

      if (this.pendingUnmountTimer) {
        clearTimeout(this.pendingUnmountTimer);
        this.pendingUnmountTimer = null;
      }

      const sidebar = mountStorySidebar();
      if (!sidebar) return;

      if (activeAccount.id && match.username) {
        persistVerifiedSelfAccount(activeAccount.id, match.username);
      }

      const accountId = activeAccount.id || activeAccount.username || '';
      const resolvedMediaId =
        match.mediaId ||
        storyReelsCache.get(`story:${match.username.toLowerCase()}`)?.items?.[0]?.id ||
        '';

      const reelMeta = resolvedMediaId ? capturedReelMetas.get(resolvedMediaId) : undefined;
      const storyMeta = {
        accountId,
        mediaId: resolvedMediaId,
        takenAt: reelMeta?.takenAt ?? null,
        slideIndex: reelMeta?.slideIndex ?? null,
        slideCount: reelMeta?.slideCount ?? null,
      };

      // Check if we already captured a viewer snapshot for this exact slide
      const existingSnap =
        (resolvedMediaId && activeAccount.id
          ? storyAnalyticsStore.getSnapshot(activeAccount.id, resolvedMediaId)
          : null) ||
        (resolvedMediaId && activeAccount.username
          ? storyAnalyticsStore.getSnapshot(activeAccount.username, resolvedMediaId)
          : null);

      if (existingSnap) {
        sidebar.updateStoryMeta(storyMeta);
        sidebar.setSnapshot(existingSnap);
        const followerCache = sidebar.getFollowerCache();
        const analytics = computeStoryAnalytics(existingSnap, followerCache, storyMeta);
        sidebar.updateAnalytics(analytics);
      } else {
        // Reset previous slide analytics cleanly when moving to an uncaptured slide
        sidebar.resetForSlide(storyMeta);
      }
    } else {
      if (!this.pendingUnmountTimer) {
        this.pendingUnmountTimer = setTimeout(() => {
          this.pendingUnmountTimer = null;
          unmountStorySidebar();
        }, 150);
      }
    }
  }

  public destroy(): void {
    this.isDestroyed = true;
    if (this.pendingUnmountTimer) {
      clearTimeout(this.pendingUnmountTimer);
      this.pendingUnmountTimer = null;
    }
    for (const cleanup of this.cleanupFns) {
      try {
        cleanup();
      } catch {}
    }
    this.cleanupFns = [];
    unmountStorySidebar();
  }
}

let activeLifecycle: StoryRouteLifecycle | null = null;

export function startStoryRouteLifecycle(): StoryRouteLifecycle {
  if (!activeLifecycle) {
    activeLifecycle = new StoryRouteLifecycle();
  }
  return activeLifecycle;
}

export function stopStoryRouteLifecycle(): void {
  if (activeLifecycle) {
    activeLifecycle.destroy();
    activeLifecycle = null;
  }
}
