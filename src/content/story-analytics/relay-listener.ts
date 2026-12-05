/**
 * Downplaygram Story Analytics - Relay Listener & Content Script Ingestion
 * Guardrail G: validates origin, envelope, version, and parses payloads defensively.
 */

import { isStoryAnalyticsEnvelope } from '../../lib/story-analytics/utils';
import { parseViewerListPayload, parseReelsPayload } from '../../lib/story-analytics/parsers';
import { storyAnalyticsStore } from '../../lib/story-analytics/store';
import {
  resolveActiveAccount,
  setActiveAccountFromPayload,
  registerReelOwner,
  persistVerifiedSelfAccount,
  isStoryOwner,
} from './account-resolver';
import { matchStoryRoute, startStoryRouteLifecycle } from './route-manager';
import { getStorySidebar, mountStorySidebar } from '../../ui/storySidebar';
import { computeStoryAnalytics } from '../../analytics/storyAnalytics';

let isListening = false;
let messageHandler: ((event: MessageEvent) => void) | null = null;
export const capturedReelMetas: Map<string, { slideIndex: number; slideCount: number; takenAt: number | null }> =
  new Map();

export function setupStoryRelayListener(): () => void {
  if (isListening || typeof window === 'undefined') {
    return () => {};
  }
  isListening = true;

  messageHandler = (event: MessageEvent) => {
    if (event.source !== window || event.origin !== window.location.origin) {
      return;
    }

    if (!isStoryAnalyticsEnvelope(event.data)) {
      return;
    }

    const { type, payload } = event.data;
    if (!payload || typeof payload !== 'object') {
      return;
    }

    if (type === 'SELF_IDENTITY_PAYLOAD') {
      const idObj = payload as { id?: string | null; username?: string | null };
      if (idObj.id || idObj.username) {
        setActiveAccountFromPayload({ id: idObj.id, username: idObj.username });
        if (idObj.id && idObj.username) {
          persistVerifiedSelfAccount(idObj.id, idObj.username);
        }
        startStoryRouteLifecycle().recheckCurrentRoute();
      }
      return;
    }

    const p = payload as { url?: string; data?: unknown };

    if (type === 'VIEWER_LIST_PAYLOAD') {
      const parsedPage = parseViewerListPayload(p.data, p.url || '');
      if (!parsedPage) return;

      const activeAccount = resolveActiveAccount();
      const accountId = activeAccount.id || activeAccount.username || 'unknown';
      const snapshot = storyAnalyticsStore.mergePage(accountId, parsedPage);

      const routeMatch = matchStoryRoute(window.location.pathname);
      if (!routeMatch.isStoryRoute || !routeMatch.username) {
        return;
      }

      // Only mount / confirm ownership when viewing the active story route
      if (activeAccount.id) {
        persistVerifiedSelfAccount(activeAccount.id, routeMatch.username);
      } else {
        setActiveAccountFromPayload({ username: routeMatch.username });
      }

      // If URL specifies a different slide mediaId than this background prefetch, only update store
      if (
        routeMatch.mediaId &&
        parsedPage.mediaId !== 'unknown_media' &&
        routeMatch.mediaId !== parsedPage.mediaId
      ) {
        return;
      }

      const sidebar = getStorySidebar() || mountStorySidebar();
      if (sidebar) {
        sidebar.setSnapshot(snapshot);
        const reelMeta = capturedReelMetas.get(snapshot.mediaId);
        sidebar.updateStoryMeta({
          accountId,
          mediaId: snapshot.mediaId,
          takenAt: reelMeta?.takenAt ?? null,
          slideIndex: reelMeta?.slideIndex ?? null,
          slideCount: reelMeta?.slideCount ?? null,
        });

        const storyMeta = reelMeta
          ? {
              accountId,
              mediaId: snapshot.mediaId,
              takenAt: reelMeta.takenAt,
              slideIndex: reelMeta.slideIndex,
              slideCount: reelMeta.slideCount,
            }
          : null;

        let previousSlideTotals: number[] | undefined;
        if (reelMeta && typeof reelMeta.slideIndex === 'number' && reelMeta.slideIndex > 0) {
          const allSnaps = storyAnalyticsStore.getAllSnapshotsForAccount(accountId);
          for (const s of allSnaps) {
            const m = capturedReelMetas.get(s.mediaId);
            if (m && m.slideIndex === 0) {
              const slide0Views = s.totalReported ?? Object.keys(s.viewers).length;
              if (slide0Views > 0) {
                previousSlideTotals = [slide0Views];
                break;
              }
            }
          }
        }

        if (previousSlideTotals) {
          sidebar.setPreviousSlideTotals(previousSlideTotals);
        }

        const followerCache = sidebar.getFollowerCache();
        const analytics = computeStoryAnalytics(snapshot, followerCache, storyMeta, previousSlideTotals);
        sidebar.updateAnalytics(analytics);
      }
    } else if (type === 'STORY_REEL_PAYLOAD') {
      const metas = parseReelsPayload(p.data);
      if (metas && metas.length > 0) {
        for (const meta of metas) {
          capturedReelMetas.set(meta.mediaId, {
            slideIndex: meta.slideIndex ?? 0,
            slideCount: meta.slideCount ?? 1,
            takenAt: meta.takenAt,
          });
          // Register owner SEPARATELY without poisoning the logged-in active account!
          registerReelOwner(meta.mediaId, meta.accountId, meta.ownerUsername);
        }

        // Re-evaluate current route in case reel owner ID just arrived for own story
        const routeMatch = matchStoryRoute(window.location.pathname);
        if (routeMatch.isStoryRoute && routeMatch.username) {
          const activeAccount = resolveActiveAccount();
          const ownerCheck = isStoryOwner(
            routeMatch.username,
            activeAccount,
            false,
            routeMatch.mediaId
          );
          if (ownerCheck) {
            startStoryRouteLifecycle().recheckCurrentRoute();
          }
        }
      }
    }
  };

  window.addEventListener('message', messageHandler);

  return () => {
    if (messageHandler) {
      window.removeEventListener('message', messageHandler);
      messageHandler = null;
    }
    isListening = false;
  };
}
