/**
 * Downplaygram Story Analytics - Relay Listener & Content Script Ingestion
 * Guardrail G: validates origin, envelope, version, and parses payloads defensively.
 */

import { isStoryAnalyticsEnvelope, STORY_ANALYTICS_ENVELOPE_CHANNEL } from '../../lib/story-analytics/utils';
import { parseViewerListPayload, parseReelsPayload } from '../../lib/story-analytics/parsers';
import { storyAnalyticsStore } from '../../lib/story-analytics/store';
import { resolveActiveAccount, setActiveAccountFromPayload } from './account-resolver';
import { getStorySidebar } from '../../ui/storySidebar';
import { computeStoryAnalytics } from '../../analytics/storyAnalytics';

let isListening = false;
let messageHandler: ((event: MessageEvent) => void) | null = null;
const capturedReelMetas: Map<string, { slideIndex: number; slideCount: number; takenAt: number | null }> = new Map();

export function setupStoryRelayListener(): () => void {
  if (isListening || typeof window === 'undefined') {
    return () => {};
  }
  isListening = true;

  messageHandler = (event: MessageEvent) => {
    // Guardrail G: strict origin and source verification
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

    const p = payload as { url?: string; data?: unknown };

    if (type === 'VIEWER_LIST_PAYLOAD') {
      const parsedPage = parseViewerListPayload(p.data, p.url || '');
      if (!parsedPage) return;

      const activeAccount = resolveActiveAccount();
      const accountId = activeAccount.id || activeAccount.username || 'unknown';

      // Merging page dedupes viewers and updates coverage
      const snapshot = storyAnalyticsStore.mergePage(accountId, parsedPage);

      const sidebar = getStorySidebar();
      if (sidebar) {
        sidebar.setSnapshot(snapshot);
        // Since viewer list was captured, this user is confirmed owner
        const reelMeta = capturedReelMetas.get(snapshot.mediaId);
        sidebar.updateStoryMeta({
          accountId,
          mediaId: snapshot.mediaId,
          takenAt: reelMeta?.takenAt ?? null,
          slideIndex: reelMeta?.slideIndex ?? null,
          slideCount: reelMeta?.slideCount ?? null,
        });

        // Compute analytics result and update sidebar UI
        const followerCache = sidebar.getFollowerCache();
        const analytics = computeStoryAnalytics(snapshot, followerCache, reelMeta ? {
          accountId,
          mediaId: snapshot.mediaId,
          takenAt: reelMeta.takenAt,
          slideIndex: reelMeta.slideIndex,
          slideCount: reelMeta.slideCount,
        } : null);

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

          // Check if payload contains owner account id
          if (meta.accountId) {
            setActiveAccountFromPayload({ id: meta.accountId });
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
