/**
 * Downplaygram Story Analytics - Route Observer & Mount Lifecycle Engine
 * Detects SPA navigations into and out of /stories/*
 * Manages idempotent mount/unmount and 150ms cancelable fade-out on unmount.
 */

import { mountStorySidebar, unmountStorySidebar, getStorySidebar } from '../../ui/storySidebar';
import { resolveActiveAccount, isStoryOwner } from './account-resolver';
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
  private pendingUnmountTimer: ReturnType<typeof setTimeout> | null = null;
  private isDestroyed = false;
  private cleanupFns: Array<() => void> = [];

  constructor() {
    this.init();
  }

  private init(): void {
    if (typeof window === 'undefined') return;

    this.lastUrl = window.location.href;
    this.handleRouteChange(window.location.pathname);

    // 1. Popstate & Hashchange
    const onPopstate = () => this.checkUrlChange();
    window.addEventListener('popstate', onPopstate);
    window.addEventListener('hashchange', onPopstate);
    this.cleanupFns.push(() => {
      window.removeEventListener('popstate', onPopstate);
      window.removeEventListener('hashchange', onPopstate);
    });

    // 2. Navigation API (Modern Chrome)
    const navObj = (window as unknown as { navigation?: EventTarget }).navigation;
    if (navObj && typeof navObj.addEventListener === 'function') {
      const onNavigateEvent = () => setTimeout(() => this.checkUrlChange(), 0);
      navObj.addEventListener('navigate', onNavigateEvent);
      this.cleanupFns.push(() => {
        navObj.removeEventListener('navigate', onNavigateEvent);
      });
    }

    // 3. Safety-net polling check (500ms)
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
      this.handleRouteChange(window.location.pathname);
    }
  }

  public handleRouteChange(pathname: string): void {
    if (this.isDestroyed) return;

    const match = matchStoryRoute(pathname);

    if (match.isStoryRoute && match.username) {
      // Cancel pending unmount timer on rapid re-entry
      if (this.pendingUnmountTimer) {
        clearTimeout(this.pendingUnmountTimer);
        this.pendingUnmountTimer = null;
      }

      const sidebar = mountStorySidebar();
      if (!sidebar) return;

      const activeAccount = resolveActiveAccount();
      const isOwner = isStoryOwner(match.username, activeAccount);

      sidebar.updateStoryMeta({
        accountId: activeAccount.id || activeAccount.username || '',
        mediaId: match.mediaId || '',
        takenAt: null,
        slideIndex: null,
        slideCount: null,
      });

      if (!isOwner) {
        sidebar.setState('unavailable_not_owner');
      } else if (sidebar.getState() === 'unavailable_not_owner') {
        sidebar.setState('idle');
      }
    } else {
      // Non-story or highlights: fade out and unmount with 150ms timer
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
