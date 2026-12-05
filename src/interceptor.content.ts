/**
 * Downplaygram Main World Network Interceptor
 * Intercepts Instagram web API responses (/api/v1/, /api/graphql, /graphql/query, SSR data-sjs)
 * in the page's Main World to capture progressive MP4 & HD photo URLs,
 * and enforces Layer-1 Ghost Mode blocking for REST & GraphQL story seen beacons.
 */

import { defineContentScript } from 'wxt/utils/define-content-script';
import {
  extractAllMediaFromPayload,
  extractSelfIdentityFromPayload,
  extractSessionMetaFromPayload,
  isStorySeenRequest,
  isStoryReelResponse,
  isViewerListResponse,
  serializeRequestBody,
  shouldInspectIgUrl,
} from './lib/interceptor-helpers';

export default defineContentScript({
  matches: ['*://*.instagram.com/*'],
  world: 'MAIN',
  runAt: 'document_start',
  main() {
    try {
      const INTERCEPTOR_SYMBOL = Symbol.for('downplaygram.interceptor.v2');
      if ((window as any)[INTERCEPTOR_SYMBOL]) {
        return;
      }
      (window as any)[INTERCEPTOR_SYMBOL] = true;

      const XHR = XMLHttpRequest.prototype;
      const originalOpen = XHR.open;
      const originalSend = XHR.send;
      const originalFetch = window.fetch;
      const originalSendBeacon =
        typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function'
          ? navigator.sendBeacon.bind(navigator)
          : null;

      const storeState: {
        media: Record<string, any>;
        posts: Record<string, any>;
        reels: Record<string, any>;
        users: Record<string, any>;
        session: {
          lsd?: string;
          fbDtsg?: string;
          claim?: string;
          storyDocId?: string;
          storyStandaloneDocId?: string;
        };
        self: { id: string | null; username: string | null };
      } = {
        media: {},
        posts: {},
        reels: {},
        users: {},
        session: {},
        self: { id: null, username: null },
      };

      const MAX_MEDIA_ENTRIES = 600;
      const MAX_POST_ENTRIES = 300;
      const MAX_REEL_ENTRIES = 80;
      const MAX_USER_ENTRIES = 300;

      function trimRecord(record: Record<string, any>, maxSize: number) {
        const keys = Object.keys(record);
        if (keys.length <= maxSize) return;
        const removeCount = keys.length - maxSize;
        for (let i = 0; i < removeCount; i++) {
          const k = keys[i];
          if (k) delete record[k];
        }
      }

      function isGhostModeActive(): boolean {
        try {
          if (document.documentElement?.dataset?.dpgGhost === '1') {
            return true;
          }
          if (document.documentElement?.dataset?.dpgGhost === '0') {
            return false;
          }
          if (typeof localStorage !== 'undefined') {
            return localStorage.getItem('__dpg_ghost_mode__') === '1';
          }
        } catch {
          // Ignore storage read errors
        }
        return false;
      }

      function emitGhostBlocked(url: string) {
        try {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_GHOST_BLOCKED__', {
              detail: { url, timestamp: Date.now() },
            })
          );
        } catch {}
      }

      function syncToDomStore(
        newMedia: Record<string, any>,
        newPosts?: Record<string, any>,
        newReels?: Record<string, any>,
        newSelf?: { id: string | null; username: string | null } | null,
        newUsers?: Record<string, any>,
        newSession?: {
          lsd?: string;
          fbDtsg?: string;
          claim?: string;
          storyDocId?: string;
          storyStandaloneDocId?: string;
        } | null
      ) {
        if (newMedia && Object.keys(newMedia).length > 0) {
          Object.assign(storeState.media, newMedia);
          trimRecord(storeState.media, MAX_MEDIA_ENTRIES);
        }
        if (newPosts && Object.keys(newPosts).length > 0) {
          Object.assign(storeState.posts, newPosts);
          trimRecord(storeState.posts, MAX_POST_ENTRIES);
        }
        if (newReels && Object.keys(newReels).length > 0) {
          Object.assign(storeState.reels, newReels);
          trimRecord(storeState.reels, MAX_REEL_ENTRIES);
        }
        if (newUsers && Object.keys(newUsers).length > 0) {
          Object.assign(storeState.users, newUsers);
          trimRecord(storeState.users, MAX_USER_ENTRIES);
        }
        let sessionUpdated = false;
        if (newSession && typeof newSession === 'object') {
          if (newSession.lsd && storeState.session.lsd !== newSession.lsd) {
            storeState.session.lsd = newSession.lsd;
            sessionUpdated = true;
          }
          if (newSession.fbDtsg && storeState.session.fbDtsg !== newSession.fbDtsg) {
            storeState.session.fbDtsg = newSession.fbDtsg;
            sessionUpdated = true;
          }
          if (newSession.claim && storeState.session.claim !== newSession.claim) {
            storeState.session.claim = newSession.claim;
            sessionUpdated = true;
          }
          if (newSession.storyDocId && storeState.session.storyDocId !== newSession.storyDocId) {
            storeState.session.storyDocId = newSession.storyDocId;
            sessionUpdated = true;
          }
          if (
            newSession.storyStandaloneDocId &&
            storeState.session.storyStandaloneDocId !== newSession.storyStandaloneDocId
          ) {
            storeState.session.storyStandaloneDocId = newSession.storyStandaloneDocId;
            sessionUpdated = true;
          }
        }
        if (newSelf && (newSelf.id || newSelf.username)) {
          if (newSelf.id) storeState.self.id = newSelf.id;
          if (newSelf.username) storeState.self.username = newSelf.username;
        }

        const container = document.head || document.documentElement || document.body;
        if (container) {
          let storeEl = document.getElementById('__downplaygram_store__') as HTMLScriptElement | null;
          if (!storeEl) {
            storeEl = document.createElement('script');
            storeEl.id = '__downplaygram_store__';
            storeEl.setAttribute('type', 'application/json');
            storeEl.textContent = '{}';
            container.appendChild(storeEl);
          }

          try {
            storeEl.textContent = JSON.stringify(storeState);
          } catch {}
        }

        if (newMedia && Object.keys(newMedia).length > 0) {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_MEDIA_DISCOVERED__', { detail: newMedia })
          );
        }
        if (newPosts && Object.keys(newPosts).length > 0) {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_POSTS_DISCOVERED__', { detail: newPosts })
          );
        }
        if (newReels && Object.keys(newReels).length > 0) {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_REELS_DISCOVERED__', { detail: newReels })
          );
        }
        if (newUsers && Object.keys(newUsers).length > 0) {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_USERS_DISCOVERED__', { detail: newUsers })
          );
        }
        if (sessionUpdated) {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_SESSION_DISCOVERED__', { detail: storeState.session })
          );
        }
        if (newSelf && (newSelf.id || newSelf.username)) {
          window.dispatchEvent(
            new CustomEvent('__DOWNPLAYGRAM_SELF_DISCOVERED__', { detail: storeState.self })
          );
          window.postMessage(
            {
              source: 'downplaygram',
              channel: 'story-analytics',
              v: 1,
              type: 'SELF_IDENTITY_PAYLOAD',
              payload: { ...storeState.self },
            },
            window.location.origin
          );
        }
      }

      function captureOutgoingSessionParams(url: string, body: unknown) {
        try {
          if (
            !url.includes('/api/graphql') &&
            !url.includes('/graphql/query') &&
            !url.includes('/ajax/bulk-route-definitions')
          ) {
            return;
          }
          const raw = serializeRequestBody(body);
          if (!raw) return;

          const patch: {
            lsd?: string;
            fbDtsg?: string;
            storyDocId?: string;
            storyStandaloneDocId?: string;
          } = {};
          const params = new URLSearchParams(raw);
          const lsd = params.get('lsd');
          if (lsd && lsd.length >= 6) {
            patch.lsd = lsd;
          }
          const fbDtsg = params.get('fb_dtsg');
          if (fbDtsg && fbDtsg.length >= 6) {
            patch.fbDtsg = fbDtsg;
          }
          const friendly = params.get('fb_api_req_friendly_name');
          const docId = params.get('doc_id');
          if (friendly && docId && /^\d+$/.test(docId)) {
            if (friendly === 'PolarisStoriesV3ReelPageGalleryQuery') {
              patch.storyDocId = docId;
            } else if (friendly === 'PolarisStoriesV3ReelPageStandaloneQuery') {
              patch.storyStandaloneDocId = docId;
            }
          }
          if (patch.lsd || patch.fbDtsg || patch.storyDocId || patch.storyStandaloneDocId) {
            syncToDomStore({}, undefined, undefined, null, undefined, patch);
          }
        } catch {}
      }

      function captureClaimHeader(claimHeader: string | null | undefined) {
        if (!claimHeader || typeof claimHeader !== 'string') return;
        const trimmed = claimHeader.trim();
        if (trimmed && trimmed !== '0') {
          syncToDomStore({}, undefined, undefined, null, undefined, { claim: trimmed });
        }
      }

      function relayStoryAnalytics(url: string, json: any) {
        try {
          if (isViewerListResponse(url, json)) {
            window.postMessage(
              {
                source: 'downplaygram',
                channel: 'story-analytics',
                v: 1,
                type: 'VIEWER_LIST_PAYLOAD',
                payload: { url, data: json },
              },
              window.location.origin
            );
          } else if (isStoryReelResponse(url, json)) {
            window.postMessage(
              {
                source: 'downplaygram',
                channel: 'story-analytics',
                v: 1,
                type: 'STORY_REEL_PAYLOAD',
                payload: { url, data: json },
              },
              window.location.origin
            );
          }
        } catch {}
      }

      function processJsonPayload(url: string, json: any, rawText?: string) {
        if (!json || typeof json !== 'object') return;
        const { mediaMap, postMap, reelsMap, userMap } = extractAllMediaFromPayload(json);
        const selfIdentity = extractSelfIdentityFromPayload(json);
        const sessionMeta = extractSessionMetaFromPayload(json, rawText);

        if (
          Object.keys(mediaMap).length > 0 ||
          Object.keys(postMap).length > 0 ||
          Object.keys(reelsMap).length > 0 ||
          Object.keys(userMap).length > 0 ||
          selfIdentity ||
          sessionMeta
        ) {
          syncToDomStore(mediaMap, postMap, reelsMap, selfIdentity, userMap, sessionMeta);
        }

        if (url && !url.includes('/ajax/bulk-route-definitions')) {
          relayStoryAnalytics(url, json);
        }
      }

      function handleData(url: string, rawText: string) {
        if (!rawText || rawText.length > 8 * 1024 * 1024) return;
        try {
          // Handle Instagram's `for (;;);` or multi-line JSON streaming if present
          const cleaned = rawText.startsWith('for (;;);') ? rawText.slice(9) : rawText;
          if (cleaned.includes('\n{')) {
            const lines = cleaned.split('\n');
            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed.startsWith('{')) continue;
              try {
                processJsonPayload(url, JSON.parse(trimmed), trimmed);
              } catch {}
            }
            return;
          }
          const json = JSON.parse(cleaned);
          processJsonPayload(url, json, cleaned);
        } catch {}
      }

      const scannedScripts = new WeakSet<Element>();
      function scanSsrDataScripts() {
        try {
          const scripts = document.querySelectorAll('script[type="application/json"]');
          for (const script of Array.from(scripts)) {
            if (script.id === '__downplaygram_store__' || scannedScripts.has(script)) continue;
            const text = script.textContent;
            if (!text || text.length < 20) continue;
            if (
              text.includes('video_versions') ||
              text.includes('image_versions2') ||
              text.includes('reels_media') ||
              text.includes('reels_tray') ||
              text.includes('shortcode_media') ||
              text.includes('PolarisViewer') ||
              text.includes('"LSD"') ||
              text.includes('DTSGInitialData') ||
              text.includes('DTSGInitData') ||
              text.includes('carousel_media') ||
              text.includes('edge_sidecar_to_children')
            ) {
              scannedScripts.add(script);
              handleData('ssr://data-sjs', text);
            }
          }
        } catch {}
      }

      if (typeof document !== 'undefined') {
        const onDomReady = () => {
          scanSsrDataScripts();
          if (
            Object.keys(storeState.media).length > 0 ||
            Object.keys(storeState.posts).length > 0 ||
            Object.keys(storeState.reels).length > 0 ||
            Object.keys(storeState.users).length > 0 ||
            storeState.session.lsd
          ) {
            syncToDomStore({});
          }
          setTimeout(scanSsrDataScripts, 900);
        };

        if (document.readyState === 'loading') {
          document.addEventListener('DOMContentLoaded', onDomReady);
        } else {
          onDomReady();
        }
      }

      // Intercept Fetch API (Layer-1 Ghost Blocker + Response Sniffer)
      window.fetch = async function (...args) {
        let url = '';
        let requestBody: unknown = undefined;

        try {
          const input = args[0];
          const init = args[1];
          url =
            typeof input === 'string'
              ? input
              : typeof URL !== 'undefined' && input instanceof URL
                ? input.toString()
                : input && 'url' in input
                  ? String((input as Request).url)
                  : '';
          requestBody = init?.body;

          let inspectBody = requestBody;
          if (
            inspectBody === undefined &&
            typeof Request !== 'undefined' &&
            input instanceof Request &&
            input.method?.toUpperCase() === 'POST' &&
            (url.includes('/api/graphql') ||
              url.includes('/graphql/query') ||
              url.includes('/ajax/bulk-route-definitions') ||
              url.includes('seen'))
          ) {
            inspectBody = await input.clone().text().catch(() => '');
          }

          if (url) {
            captureOutgoingSessionParams(url, inspectBody);
          }

          if (isGhostModeActive() && url && isStorySeenRequest(url, inspectBody)) {
            emitGhostBlocked(url);
            return new Response(
              JSON.stringify({
                status: 'ok',
                data: { xdt_api__v1__stories__reel__seen: { status: 'ok' } },
              }),
              {
                status: 200,
                headers: { 'Content-Type': 'application/json' },
              }
            );
          }
        } catch {}

        const response = await originalFetch.apply(this, args);

        try {
          captureClaimHeader(response.headers?.get?.('x-ig-set-www-claim'));
          if (shouldInspectIgUrl(url)) {
            const clone = response.clone();
            clone
              .text()
              .then((text) => {
                handleData(url, text);
              })
              .catch(() => {});
          }
        } catch {}

        return response;
      };

      // Intercept XMLHttpRequest
      XHR.open = function (_method: string, url: string | URL) {
        (this as any)._downplaygram_url = typeof url === 'string' ? url : url.toString();
        return originalOpen.apply(this, arguments as any);
      };

      XHR.send = function (body?: Document | XMLHttpRequestBodyInit | null) {
        try {
          const reqUrl = (this as any)._downplaygram_url || '';
          if (reqUrl) {
            captureOutgoingSessionParams(reqUrl, body);
          }
          if (isGhostModeActive() && isStorySeenRequest(reqUrl, body)) {
            emitGhostBlocked(reqUrl);
            const xhrSelf = this as any;
            const fakeResponse = JSON.stringify({
              status: 'ok',
              data: { xdt_api__v1__stories__reel__seen: { status: 'ok' } },
            });
            setTimeout(() => {
              try {
                Object.defineProperty(xhrSelf, 'readyState', { value: 4, configurable: true });
                Object.defineProperty(xhrSelf, 'status', { value: 200, configurable: true });
                Object.defineProperty(xhrSelf, 'statusText', { value: 'OK', configurable: true });
                Object.defineProperty(xhrSelf, 'responseText', { value: fakeResponse, configurable: true });
                Object.defineProperty(xhrSelf, 'response', {
                  value: xhrSelf.responseType === 'json' ? JSON.parse(fakeResponse) : fakeResponse,
                  configurable: true,
                });
                xhrSelf.dispatchEvent(new Event('readystatechange'));
                xhrSelf.dispatchEvent(new ProgressEvent('load'));
                xhrSelf.dispatchEvent(new ProgressEvent('loadend'));
              } catch {}
            }, 0);
            return;
          }
        } catch {}

        this.addEventListener('load', function () {
          try {
            captureClaimHeader(this.getResponseHeader?.('x-ig-set-www-claim'));
            const reqUrl = (this as any)._downplaygram_url || '';
            if (reqUrl && shouldInspectIgUrl(reqUrl)) {
              const text =
                this.responseType === '' || this.responseType === 'text'
                  ? this.responseText
                  : this.responseType === 'json'
                    ? JSON.stringify(this.response)
                    : '';
              if (text) {
                handleData(reqUrl, text);
              }
            }
          } catch {}
        });

        return originalSend.apply(this, arguments as any);
      };

      // Intercept navigator.sendBeacon
      if (originalSendBeacon) {
        navigator.sendBeacon = function (url: string | URL, data?: BodyInit | null): boolean {
          try {
            const reqUrl = typeof url === 'string' ? url : url.toString();
            if (isGhostModeActive() && isStorySeenRequest(reqUrl, data)) {
              emitGhostBlocked(reqUrl);
              return true;
            }
          } catch {}
          return originalSendBeacon(url, data);
        };
      }
    } catch {}
  },
});
