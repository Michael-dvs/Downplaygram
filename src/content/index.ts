/**
 * Downplaygram Content Script Entry Point
 * Orchestrates DOM observation, contextual button injectors, Ghost Mode sync,
 * Story Analytics lifecycle, and the Floating Ghost Hub.
 */

import { defineContentScript } from 'wxt/utils/define-content-script';
import { startObserver, onNavigate, onMutate } from './observer';
import { injectStoryButton } from './injectors/stories';
import { injectFeedButtons } from './injectors/feed';
import { injectReelsButtons } from './injectors/reels';
import { injectProfileAvatarButton } from './injectors/profile';
import { setupStoryTrayHoverListeners } from './injectors/story-tray';
import { mountGhostHub } from './ghost-hub';
import { openGhostLightbox } from './ghost-hub/lightbox';
import { startStoryRouteLifecycle } from './story-analytics/route-manager';
import { setupStoryRelayListener } from './story-analytics/relay-listener';
import { safeSendMessage } from '../lib/runtime';
import '../lib/media-cache';

function isExcludedRoute(): boolean {
  const path = location.pathname;
  return (
    path.startsWith('/accounts/') ||
    path.startsWith('/direct/') ||
    path.startsWith('/onetap/') ||
    path.startsWith('/emails/') ||
    path.startsWith('/challenge/')
  );
}

function syncGhostFlagToPage(enabled: boolean): void {
  try {
    if (document.documentElement) {
      document.documentElement.dataset.dpgGhost = enabled ? '1' : '0';
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('__dpg_ghost_mode__', enabled ? '1' : '0');
    }
  } catch {
    // Ignore storage restriction errors
  }
}

async function initGhostFlagSync(): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local?.get) {
      const stored = await chrome.storage.local.get('ghost_mode_enabled');
      if (typeof stored?.ghost_mode_enabled === 'boolean') {
        syncGhostFlagToPage(stored.ghost_mode_enabled);
      }
    }
    const res = await safeSendMessage<{ enabled?: boolean }>({ action: 'GET_GHOST_STATUS' });
    if (res && typeof res.enabled === 'boolean') {
      syncGhostFlagToPage(res.enabled);
    }
  } catch {}
}

function checkUrlHashForGhostView() {
  const hash = location.hash;
  if (hash && hash.startsWith('#downplaygram-view=')) {
    const user = decodeURIComponent(hash.replace('#downplaygram-view=', '').trim());
    if (user) {
      try {
        history.replaceState(null, '', location.pathname + location.search);
      } catch {}
      setTimeout(() => {
        openGhostLightbox(user);
      }, 250);
    }
  }
}

export default defineContentScript({
  matches: ['*://*.instagram.com/*'],
  runAt: 'document_idle',
  main() {
    console.log('[Downplaygram] Content Script loaded on Instagram Web.');

    // Synchronize Ghost Mode state immediately for Main World GraphQL interceptor
    initGhostFlagSync();

    // Listen for anonymous view & Ghost Mode status messages from popup/background
    if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
      chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        const action = message?.action;
        if (action === 'OPEN_ANONYMOUS_LIGHTBOX' || action === 'ANONYMOUS_VIEW_USER') {
          const username = message?.payload?.username || message?.username;
          if (username) {
            openGhostLightbox(username);
            sendResponse?.({ success: true });
          }
        } else if (action === 'GHOST_STATUS_CHANGED') {
          syncGhostFlagToPage(Boolean(message.enabled));
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_GHOST_STATUS_SYNC__', {
              detail: { enabled: Boolean(message.enabled) },
            })
          );
          sendResponse?.({ success: true });
        }
      });
    }

    checkUrlHashForGhostView();

    function runAllInjectors() {
      if (isExcludedRoute()) {
        return;
      }

      const injectors: Array<{ name: string; fn: () => void }> = [
        { name: 'StoryButton', fn: injectStoryButton },
        { name: 'FeedButtons', fn: injectFeedButtons },
        { name: 'ReelsButtons', fn: injectReelsButtons },
        { name: 'ProfileAvatarButton', fn: injectProfileAvatarButton },
        { name: 'StoryTrayHover', fn: setupStoryTrayHoverListeners },
        { name: 'GhostHub', fn: mountGhostHub },
      ];

      for (const { name, fn } of injectors) {
        try {
          fn();
        } catch (error: unknown) {
          if (error instanceof DOMException || error instanceof Error) {
            console.error(
              `[Downplaygram] Error running injector ${name}: ${error.name} - ${error.message}`,
              error.stack
            );
          } else {
            console.error(`[Downplaygram] Error running injector ${name}:`, error);
          }
        }
      }
    }

    startObserver();

    const routeLifecycle = startStoryRouteLifecycle();
    setupStoryRelayListener();

    runAllInjectors();

    onNavigate(() => {
      checkUrlHashForGhostView();
      runAllInjectors();
      routeLifecycle.checkUrlChange();
    });

    onMutate(() => {
      runAllInjectors();
    });
  },
});
