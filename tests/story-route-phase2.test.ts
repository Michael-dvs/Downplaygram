// @vitest-environment jsdom
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { matchStoryRoute, StoryRouteLifecycle } from '../src/content/story-analytics/route-manager';
import {
  resolveActiveAccount,
  setActiveAccountFromPayload,
  resetActiveAccount,
  isStoryOwner,
} from '../src/content/story-analytics/account-resolver';
import { STORY_SIDEBAR_TAG } from '../src/lib/story-analytics/utils';
import { getStorySidebar, unmountStorySidebar } from '../src/ui/storySidebar';

describe('Phase 2 - Route Matcher & Lifecycle Engine', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetActiveAccount();
    unmountStorySidebar();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    vi.useRealTimers();
    resetActiveAccount();
    unmountStorySidebar();
    document.body.innerHTML = '';
  });

  describe('matchStoryRoute', () => {
    it('matches story route with username and mediaId with trailing slash', () => {
      const res = matchStoryRoute('/stories/johndoe/123456789/');
      expect(res.isStoryRoute).toBe(true);
      expect(res.username).toBe('johndoe');
      expect(res.mediaId).toBe('123456789');
    });

    it('matches story route with username and mediaId without trailing slash', () => {
      const res = matchStoryRoute('/stories/johndoe/123456789');
      expect(res.isStoryRoute).toBe(true);
      expect(res.username).toBe('johndoe');
      expect(res.mediaId).toBe('123456789');
    });

    it('matches story route without mediaId (only username)', () => {
      const res = matchStoryRoute('/stories/johndoe/');
      expect(res.isStoryRoute).toBe(true);
      expect(res.username).toBe('johndoe');
      expect(res.mediaId).toBeNull();

      const res2 = matchStoryRoute('/stories/johndoe');
      expect(res2.isStoryRoute).toBe(true);
      expect(res2.username).toBe('johndoe');
      expect(res2.mediaId).toBeNull();
    });

    it('matches usernames containing dots and underscores', () => {
      const res = matchStoryRoute('/stories/user.name_official/987654321/');
      expect(res.isStoryRoute).toBe(true);
      expect(res.username).toBe('user.name_official');
      expect(res.mediaId).toBe('987654321');
    });

    it('rejects highlights routes', () => {
      const res = matchStoryRoute('/stories/highlights/1234567890/');
      expect(res.isStoryRoute).toBe(false);
      expect(res.username).toBeNull();
      expect(res.mediaId).toBeNull();
    });

    it('rejects /stories/ alone or non-story paths', () => {
      expect(matchStoryRoute('/stories/').isStoryRoute).toBe(false);
      expect(matchStoryRoute('/stories').isStoryRoute).toBe(false);
      expect(matchStoryRoute('/reels/C78912/').isStoryRoute).toBe(false);
      expect(matchStoryRoute('/p/C123456/').isStoryRoute).toBe(false);
      expect(matchStoryRoute('/explore/').isStoryRoute).toBe(false);
      expect(matchStoryRoute('/').isStoryRoute).toBe(false);
    });
  });

  describe('Account Resolver & Ownership Detection', () => {
    it('resolves account from intercepted payload', () => {
      expect(resolveActiveAccount().username).toBeNull();

      setActiveAccountFromPayload({ id: '9999', username: 'MyAccount' });
      const resolved = resolveActiveAccount();
      expect(resolved.id).toBe('9999');
      expect(resolved.username).toBe('myaccount');
    });

    it('resolves account from navigation DOM identifier (read-only)', () => {
      resetActiveAccount();

      const nav = document.createElement('nav');
      const profileLink = document.createElement('a');
      profileLink.setAttribute('href', '/creator_user/');
      profileLink.setAttribute('role', 'link');
      const avatarImg = document.createElement('img');
      avatarImg.setAttribute('alt', "creator_user's profile picture");
      profileLink.appendChild(avatarImg);
      nav.appendChild(profileLink);
      document.body.appendChild(nav);

      const resolved = resolveActiveAccount();
      expect(resolved.username).toBe('creator_user');
    });

    it('never gets fooled by story author links outside navigation bar', () => {
      resetActiveAccount();

      // Simulate story viewer header containing another user's avatar link (not inside <nav>)
      const section = document.createElement('section');
      const strangerLink = document.createElement('a');
      strangerLink.setAttribute('href', '/stranger_author/');
      strangerLink.setAttribute('role', 'link');
      const strangerImg = document.createElement('img');
      strangerImg.setAttribute('alt', "stranger_author's profile picture");
      strangerLink.appendChild(strangerImg);
      section.appendChild(strangerLink);
      document.body.appendChild(section);

      const resolved = resolveActiveAccount();
      expect(resolved.username).toBeNull();
      expect(isStoryOwner('stranger_author', resolved)).toBe(false);
    });

    it('accurately evaluates isStoryOwner', () => {
      const active = { id: '1', username: 'owner_user' };

      expect(isStoryOwner('owner_user', active)).toBe(true);
      expect(isStoryOwner('OWNER_USER', active)).toBe(true);
      expect(isStoryOwner('other_user', active)).toBe(false);
      // Owner confirmed if captured viewer data exists
      expect(isStoryOwner('other_user', active, true)).toBe(true);
      // Null account without captured data returns false
      expect(isStoryOwner('owner_user', { id: null, username: null })).toBe(false);
    });
  });

  describe('Lifecycle Engine & Transition Sequences', () => {
    it('does NOT mount sidebar when opening another user story (strict owner-only)', () => {
      setActiveAccountFromPayload({ username: 'my_user' });

      const lifecycle = new StoryRouteLifecycle();
      lifecycle.handleRouteChange('/stories/someone_else/12345/');

      const host = document.querySelector(STORY_SIDEBAR_TAG);
      expect(host).toBeNull();
      expect(getStorySidebar()).toBeNull();

      lifecycle.destroy();
    });

    it('immediately unmounts sidebar when transitioning from own story to another user story', () => {
      setActiveAccountFromPayload({ username: 'my_user' });

      const lifecycle = new StoryRouteLifecycle();
      lifecycle.handleRouteChange('/stories/my_user/12345/');
      expect(document.querySelector(STORY_SIDEBAR_TAG)).not.toBeNull();

      // Auto-advance or click into another user's story
      lifecycle.handleRouteChange('/stories/friend_account/99999/');
      expect(document.querySelector(STORY_SIDEBAR_TAG)).toBeNull();
      expect(getStorySidebar()).toBeNull();

      lifecycle.destroy();
    });

    it('sets state to idle when navigating to own story', () => {
      setActiveAccountFromPayload({ username: 'my_user' });

      const lifecycle = new StoryRouteLifecycle();
      lifecycle.handleRouteChange('/stories/my_user/12345/');

      const sidebar = getStorySidebar();
      expect(sidebar?.getState()).toBe('idle');

      lifecycle.destroy();
    });

    it('unmounts after 150ms when navigating away to non-story route', () => {
      setActiveAccountFromPayload({ username: 'my_user' });

      const lifecycle = new StoryRouteLifecycle();
      lifecycle.handleRouteChange('/stories/my_user/12345/');
      expect(document.querySelector(STORY_SIDEBAR_TAG)).not.toBeNull();

      // Navigate to explore
      lifecycle.handleRouteChange('/explore/');
      // Still in DOM during 150ms fade-out
      expect(document.querySelector(STORY_SIDEBAR_TAG)).not.toBeNull();

      // Advance timers by 160ms
      vi.advanceTimersByTime(160);
      expect(document.querySelector(STORY_SIDEBAR_TAG)).toBeNull();

      lifecycle.destroy();
    });

    it('cancels pending unmount on rapid re-entry into a story route', () => {
      setActiveAccountFromPayload({ username: 'my_user' });

      const lifecycle = new StoryRouteLifecycle();
      lifecycle.handleRouteChange('/stories/my_user/12345/');
      expect(document.querySelector(STORY_SIDEBAR_TAG)).not.toBeNull();

      // Navigate away
      lifecycle.handleRouteChange('/explore/');

      // Advance only 50ms (less than 150ms)
      vi.advanceTimersByTime(50);
      expect(document.querySelector(STORY_SIDEBAR_TAG)).not.toBeNull();

      // Rapidly return to story route
      lifecycle.handleRouteChange('/stories/my_user/67890/');

      // Advance past the initial 150ms
      vi.advanceTimersByTime(120);

      // Sidebar should still be mounted!
      expect(document.querySelector(STORY_SIDEBAR_TAG)).not.toBeNull();

      lifecycle.destroy();
    });
  });
});
