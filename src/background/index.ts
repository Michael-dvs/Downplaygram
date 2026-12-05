/**
 * Downplaygram Background Service Worker
 * Entry point for lifecycle management, network rule interception, authenticated API proxy, and download execution.
 */

import { defineBackground } from 'wxt/utils/define-background';
import {
  enableGhostMode,
  disableGhostMode,
  getGhostStatus,
  initGhostEngine,
} from './ghost-engine';
import { initCdnHeaderRules } from './cdn-headers';

interface SniffedStreamItem {
  url: string;
  ext: 'mp4' | 'jpg';
  timestamp: number;
}

const MAX_SNIFFED_PER_TAB = 12;

/**
 * Sanitizes every segment of a relative chrome.downloads filepath so OS-illegal chars,
 * newlines, or trailing dots never cause `Invalid filename` rejections.
 */
export function sanitizeDownloadFilepath(rawPath: string): string {
  const segments = String(rawPath || '')
    .split(/[/\\]+/)
    .map((seg) =>
      seg
        .replace(/[\x00-\x1F\r\n:*?"<>|]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^[. ]+|[. ]+$/g, '')
        .trim()
    )
    .filter((seg) => seg.length > 0 && seg !== '.' && seg !== '..');

  if (segments.length === 0) {
    return `Downplaygram/media_${Date.now()}.mp4`;
  }
  return segments.join('/');
}

/**
 * Strips byte-range parameters from intercepted Instagram CDN progressive/chunk video URLs.
 */
function cleanStreamUrl(url: string): string {
  return url
    .replace(/([?&])bytestart=\d+&byteend=\d+&?/g, '$1')
    .replace(/[?&]$/, '');
}

async function getIgCookie(name: string): Promise<string | null> {
  try {
    if (chrome?.cookies?.get) {
      const cookie = await chrome.cookies.get({
        url: 'https://www.instagram.com',
        name,
      });
      return cookie?.value || null;
    }
  } catch {
    // Ignore cookie access errors
  }
  return null;
}

async function buildBackgroundIgHeaders(claim?: string | null): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    'X-IG-App-ID': '936619743392459',
    'X-Requested-With': 'XMLHttpRequest',
    'X-ASBD-ID': '129477',
    Accept: 'application/json, */*',
  };
  const csrf = await getIgCookie('csrftoken');
  if (csrf) {
    headers['X-CSRFToken'] = csrf;
  }
  if (claim && typeof claim === 'string' && claim.trim() && claim.trim() !== '0') {
    headers['X-IG-WWW-Claim'] = claim.trim();
  }
  return headers;
}

function parseProfileHtmlInBg(
  html: string,
  cleanUser: string
): {
  userId: string | null;
  avatarUrl?: string;
  isPrivate?: boolean;
  isFollowing?: boolean;
  isNotFound: boolean;
  isLoginWall: boolean;
} {
  const userId =
    html.match(/"profile_id"\s*:\s*"(\d+)"/)?.[1] ||
    html.match(/profilePage_(\d+)/)?.[1] ||
    html.match(/"props"\s*:\s*\{[^}]{0,300}"id"\s*:\s*"(\d+)"/)?.[1] ||
    html.match(
      new RegExp(`"username"\\s*:\\s*"${cleanUser.replace(/\./g, '\\.')}"[^}]{0,250}"(?:pk|id)"\\s*:\\s*"?(\\d+)"?`, 'i')
    )?.[1] ||
    null;

  const isLoginWall =
    !userId &&
    (html.includes('id="loginForm"') ||
      (html.includes('/accounts/login/') && /<title>\s*Login\s*[•·]/i.test(html)));

  const ogImg =
    html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] ||
    html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/i)?.[1] ||
    html.match(/"profile_pic_url(?:_hd)?"\s*:\s*"([^"]+)"/)?.[1];

  const avatarUrl = ogImg
    ? ogImg.replace(/&amp;/g, '&').replace(/\\u0026/g, '&').replace(/\\\//g, '/')
    : undefined;

  let isPrivate: boolean | undefined;
  let isFollowing: boolean | undefined;
  const idx = html.toLowerCase().indexOf(`"username":"${cleanUser}"`);
  if (idx !== -1) {
    const slice = html.slice(Math.max(0, idx - 250), idx + 450);
    const priv = slice.match(/"is_private"\s*:\s*(true|false)/i)?.[1];
    if (priv) isPrivate = priv.toLowerCase() === 'true';
    const follow =
      slice.match(/"followed_by_viewer"\s*:\s*(true|false)/i)?.[1] ||
      slice.match(/"following"\s*:\s*(true|false)/i)?.[1];
    if (follow) isFollowing = Boolean(follow.toLowerCase() === 'true' || isPrivate === false);
  }

  const isNotFound =
    !userId &&
    (html.includes("Sorry, this page isn't available") ||
      html.includes('Page Not Found') ||
      html.includes('Halaman ini tidak tersedia'));

  return { userId, avatarUrl, isPrivate, isFollowing, isNotFound, isLoginWall };
}

function isValidDownloadableUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  if (url.startsWith('blob:')) return false;
  if (url.includes('dashinit') || url.includes('_audio_dashinit') || url.endsWith('.mpd')) return false;
  return /^https?:\/\//i.test(url) || url.startsWith('data:');
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

async function executeDownload(url: string, rawPath: string): Promise<{ success: boolean; downloadId?: number; error?: string }> {
  if (!isValidDownloadableUrl(url)) {
    return { success: false, error: 'URL media tidak valid atau masih berupa stream fragmen (blob/DASH).' };
  }

  const safePath = sanitizeDownloadFilepath(rawPath);

  try {
    const downloadId = await chrome.downloads.download({
      url,
      filename: safePath,
      conflictAction: 'uniquify',
      saveAs: false,
    });
    console.log('[Downplaygram] Download initiated:', downloadId, safePath);
    return { success: true, downloadId };
  } catch (directErr: any) {
    // Fallback for CDN URLs blocked by direct download manager: fetch in service worker (< 20 MB)
    if (/^https?:\/\//i.test(url)) {
      try {
        const res = await fetch(url, { credentials: 'include' });
        if (res.ok) {
          const contentLength = Number(res.headers.get('content-length') || 0);
          if (!contentLength || contentLength < 20 * 1024 * 1024) {
            const buf = await res.arrayBuffer();
            if (buf.byteLength > 0 && buf.byteLength < 20 * 1024 * 1024) {
              const mime = res.headers.get('content-type') || (safePath.endsWith('.mp4') ? 'video/mp4' : 'image/jpeg');
              const dataUrl = `data:${mime};base64,${arrayBufferToBase64(buf)}`;
              const downloadId = await chrome.downloads.download({
                url: dataUrl,
                filename: safePath,
                conflictAction: 'uniquify',
                saveAs: false,
              });
              return { success: true, downloadId };
            }
          }
        }
      } catch (fallbackErr: any) {
        console.warn('[Downplaygram] Fallback fetch download failed:', fallbackErr?.message);
      }
    }

    return {
      success: false,
      error: directErr?.message || 'Gagal memulai unduhan Chrome.',
    };
  }
}

export default defineBackground(() => {
  console.log('[Downplaygram] Service Worker initializing...');

  initGhostEngine().catch((err) => {
    console.error('[Downplaygram] Error initializing Ghost Engine:', err);
  });

  initCdnHeaderRules().catch((err) => {
    console.error('[Downplaygram] Error initializing CDN Header Rules:', err);
  });

  chrome.runtime.onInstalled.addListener(async (details) => {
    console.log('[Downplaygram] Extension installed/updated:', details.reason);
    await initGhostEngine();
    await initCdnHeaderRules();
  });

  // Ring buffer stream media terakhir per tab
  const latestMediaByTab: Record<number, SniffedStreamItem[]> = {};

  chrome.webRequest?.onBeforeRequest.addListener(
    (details) => {
      const url = details.url;
      if (
        (url.includes('.fbcdn.net') || url.includes('.cdninstagram.com')) &&
        (url.includes('.mp4') || url.includes('/v/t50.') || url.includes('bytestart=')) &&
        !url.includes('dashinit') &&
        !url.includes('_audio_dashinit') &&
        !url.includes('.mpd')
      ) {
        const cleanUrl = cleanStreamUrl(url);
        if (details.tabId >= 0) {
          const list = latestMediaByTab[details.tabId] || [];
          const filtered = list.filter((entry) => entry.url !== cleanUrl);
          filtered.unshift({ url: cleanUrl, ext: 'mp4', timestamp: Date.now() });
          if (filtered.length > MAX_SNIFFED_PER_TAB) {
            filtered.length = MAX_SNIFFED_PER_TAB;
          }
          latestMediaByTab[details.tabId] = filtered;
        }
      }
    },
    { urls: ['*://*.fbcdn.net/*', '*://*.cdninstagram.com/*'] }
  );

  chrome.tabs?.onRemoved?.addListener((tabId) => {
    delete latestMediaByTab[tabId];
  });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    (async () => {
      try {
        switch (message.action) {
          case 'GET_BACKGROUND_SNIFFED_MEDIA': {
            const tabId = sender.tab?.id;
            const list = tabId !== undefined ? latestMediaByTab[tabId] || [] : [];
            const newest = list[0] || null;
            sendResponse(newest ? { ...newest, items: list } : null);
            break;
          }

          case 'ENABLE_GHOST_MODE': {
            const success = await enableGhostMode();
            if (message.reloadTab && sender.tab?.id) {
              await chrome.tabs.reload(sender.tab.id);
            }
            sendResponse({ success, enabled: success ? true : await getGhostStatus() });
            break;
          }

          case 'DISABLE_GHOST_MODE': {
            const success = await disableGhostMode();
            if (message.reloadTab && sender.tab?.id) {
              await chrome.tabs.reload(sender.tab.id);
            }
            sendResponse({ success, enabled: success ? false : await getGhostStatus() });
            break;
          }

          case 'GET_GHOST_STATUS': {
            const enabled = await getGhostStatus();
            sendResponse({ success: true, enabled });
            break;
          }

          case 'DOWNLOAD_MEDIA': {
            const { url, filepath, filename } = message.payload || {};
            const targetPath = filepath || filename;
            if (!url || !targetPath) {
              sendResponse({ success: false, error: 'Missing url or filepath' });
              return;
            }
            const result = await executeDownload(url, targetPath);
            sendResponse(result);
            break;
          }

          case 'DOWNLOAD_BATCH': {
            const items = Array.isArray(message.items) ? message.items : [];
            let successful = 0;
            let failed = 0;
            const errors: string[] = [];

            for (let i = 0; i < items.length; i++) {
              const item = items[i];
              const targetPath = item?.filepath || item?.filename;
              if (item?.url && targetPath) {
                const res = await executeDownload(item.url, targetPath);
                if (res.success) {
                  successful++;
                } else {
                  failed++;
                  if (res.error) errors.push(res.error);
                }
                if (i < items.length - 1) {
                  await new Promise((r) => setTimeout(r, 300));
                }
              } else {
                failed++;
              }
            }

            sendResponse({
              success: successful > 0 || items.length === 0,
              successful,
              failed,
              count: items.length,
              error: errors[0],
            });
            break;
          }

          case 'FETCH_HIGHLIGHT_MEDIA': {
            const { highlightId } = message;
            if (!highlightId) {
              sendResponse({ success: false, error: 'Missing highlightId' });
              return;
            }

            const formattedReelId = String(highlightId).startsWith('highlight:')
              ? String(highlightId)
              : `highlight:${highlightId}`;

            const apiUrl = `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(formattedReelId)}`;

            try {
              const headers = await buildBackgroundIgHeaders();
              const res = await fetch(apiUrl, {
                method: 'GET',
                headers,
                credentials: 'include',
              });

              const contentType = res.headers.get('content-type') || '';
              if (!res.ok) {
                throw new Error(`HTTP ${res.status}: ${res.statusText}`);
              }
              if (contentType && !contentType.toLowerCase().includes('json')) {
                throw new Error('Instagram mengembalikan halaman non-JSON (sesi perlu refresh).');
              }

              const data = await res.json();
              sendResponse({ success: true, data });
            } catch (err: any) {
              console.error('[Downplaygram] Error in FETCH_HIGHLIGHT_MEDIA:', err);
              sendResponse({ success: false, error: err?.message || 'Failed to fetch highlight media' });
            }
            break;
          }

          case 'FETCH_IG_API': {
            const targetUrl = String(message.url || '');
            if (!/^https:\/\/(?:www\.)?instagram\.com\/(?:api\/|graphql|ajax\/)/i.test(targetUrl)) {
              sendResponse({ success: false, error: 'Disallowed API URL' });
              return;
            }
            const method = String(message.method || 'GET').toUpperCase() === 'POST' ? 'POST' : 'GET';
            const bodyStr = typeof message.body === 'string' ? message.body : '';
            // Safety invariant: proxy must never dispatch story seen beacons
            if (/\/seen(?:\/|\?|$)/i.test(targetUrl) || /SeenMutation|viewSeenAt/i.test(bodyStr)) {
              sendResponse({ success: false, error: 'Seen beacons are disallowed in background proxy' });
              return;
            }
            if (method === 'POST' && !/\/(?:api\/graphql|graphql\/query|ajax\/bulk-route-definitions)/i.test(targetUrl)) {
              sendResponse({ success: false, error: 'Disallowed POST target' });
              return;
            }

            try {
              const headers = await buildBackgroundIgHeaders(message.claim);
              if (method === 'POST') {
                headers['Content-Type'] = 'application/x-www-form-urlencoded';
                if (typeof message.lsd === 'string' && message.lsd) {
                  headers['X-FB-LSD'] = message.lsd;
                }
              }

              const res = await fetch(targetUrl, {
                method,
                headers,
                body: method === 'POST' ? bodyStr : undefined,
                credentials: 'include',
              });

              const authFailed =
                Boolean(res.url && /\/accounts\/login/i.test(res.url)) ||
                res.status === 401 ||
                res.status === 403;
              const rateLimited = res.status === 429;
              const serverError = res.status >= 500;

              if (authFailed) {
                sendResponse({ success: false, status: res.status, authFailed: true, error: `HTTP ${res.status}` });
                return;
              }
              if (rateLimited) {
                sendResponse({ success: false, status: res.status, rateLimited: true, error: `HTTP ${res.status}` });
                return;
              }
              if (serverError) {
                sendResponse({ success: false, status: res.status, serverError: true, error: `HTTP ${res.status}` });
                return;
              }
              if (!res.ok) {
                sendResponse({ success: false, status: res.status, error: `HTTP ${res.status}` });
                return;
              }

              const contentType = res.headers.get('content-type') || '';
              if (contentType && contentType.toLowerCase().includes('text/html')) {
                sendResponse({ success: false, status: res.status, error: 'Non-JSON HTML response' });
                return;
              }

              const rawText = await res.text();
              const cleaned = rawText.startsWith('for (;;);') ? rawText.slice(9) : rawText;
              const data = JSON.parse(cleaned);
              sendResponse({ success: true, status: res.status, data });
            } catch (err: any) {
              sendResponse({ success: false, error: err?.message || 'API proxy failed' });
            }
            break;
          }

          case 'RESOLVE_IG_PROFILE': {
            const cleanUser = String(message.username || '')
              .trim()
              .toLowerCase()
              .replace(/^@+/, '');
            if (!cleanUser || !/^[a-z0-9._]+$/.test(cleanUser)) {
              sendResponse({ success: false, notFound: true, error: 'Invalid username' });
              return;
            }

            const csrf = await getIgCookie('csrftoken');
            let lsd = typeof message.lsd === 'string' && message.lsd ? message.lsd : '';
            const fbDtsg = typeof message.fbDtsg === 'string' && message.fbDtsg ? message.fbDtsg : '';

            // 1. Try bulk-route-definitions if LSD is available
            if (lsd) {
              try {
                const body = new URLSearchParams();
                body.set('route_urls[0]', `/${cleanUser}/`);
                body.set('__a', '1');
                body.set('__comet_req', '7');
                body.set('lsd', lsd);
                if (fbDtsg) {
                  body.set('fb_dtsg', fbDtsg);
                }

                const routeRes = await fetch('https://www.instagram.com/ajax/bulk-route-definitions/', {
                  method: 'POST',
                  headers: {
                    'Content-Type': 'application/x-www-form-urlencoded',
                    'X-FB-LSD': lsd,
                    ...(csrf ? { 'X-CSRFToken': csrf } : {}),
                  },
                  body: body.toString(),
                  credentials: 'include',
                });

                if (routeRes.ok) {
                  const raw = await routeRes.text();
                  const json = JSON.parse(raw.startsWith('for (;;);') ? raw.slice(9) : raw);
                  const payloads = json?.payload?.payloads;
                  const entry = payloads?.[`/${cleanUser}/`] || payloads?.[`/${cleanUser}`];
                  const uid =
                    entry?.result?.exports?.rootView?.props?.id ??
                    entry?.result?.exports?.rootView?.props?.page_logging?.params?.profile_id;
                  if (uid && /^\d+$/.test(String(uid))) {
                    sendResponse({ success: true, userId: String(uid) });
                    return;
                  }
                  if (entry?.error === true) {
                    sendResponse({ success: false, notFound: true });
                    return;
                  }
                }
              } catch {}
            }

            // 2. Fallback: SSR profile HTML fetch
            try {
              const htmlRes = await fetch(`https://www.instagram.com/${encodeURIComponent(cleanUser)}/`, {
                method: 'GET',
                credentials: 'include',
              });
              if (htmlRes.url && /\/accounts\/login/i.test(htmlRes.url)) {
                sendResponse({ success: false, authFailed: true });
                return;
              }
              if (htmlRes.status === 401 || htmlRes.status === 403) {
                sendResponse({ success: false, authFailed: true });
                return;
              }
              if (htmlRes.status === 429) {
                sendResponse({ success: false, rateLimited: true });
                return;
              }
              if (htmlRes.status >= 500) {
                sendResponse({ success: false, serverError: true });
                return;
              }
              if (htmlRes.status === 404) {
                sendResponse({ success: false, notFound: true });
                return;
              }
              if (htmlRes.ok) {
                const html = await htmlRes.text();
                const parsed = parseProfileHtmlInBg(html, cleanUser);
                if (parsed.isLoginWall) {
                  sendResponse({ success: false, authFailed: true });
                  return;
                }
                if (parsed.userId) {
                  sendResponse({
                    success: true,
                    userId: parsed.userId,
                    avatarUrl: parsed.avatarUrl,
                    isPrivate: parsed.isPrivate,
                    isFollowing: parsed.isFollowing,
                  });
                  return;
                }
                if (parsed.isNotFound) {
                  sendResponse({ success: false, notFound: true });
                  return;
                }
              }
            } catch (err: any) {
              sendResponse({ success: false, error: err?.message || 'Profile resolution failed' });
              return;
            }

            sendResponse({ success: false, notFound: true });
            break;
          }

          case 'FETCH_STORY_SSR': {
            const cleanUser = String(message.username || '')
              .trim()
              .toLowerCase()
              .replace(/^@+/, '');
            if (!cleanUser || !/^[a-z0-9._]+$/.test(cleanUser)) {
              sendResponse({ success: false, error: 'Invalid username' });
              return;
            }
            try {
              const storyUrl = `https://www.instagram.com/stories/${encodeURIComponent(cleanUser)}/`;
              const res = await fetch(storyUrl, {
                method: 'GET',
                headers: {
                  Accept: 'text/html,application/xhtml+xml',
                },
                credentials: 'include',
              });

              if (res.url && /\/accounts\/login/i.test(res.url)) {
                sendResponse({ success: false, status: res.status, authFailed: true });
                return;
              }
              if (res.status === 401 || res.status === 403) {
                sendResponse({ success: false, status: res.status, authFailed: true });
                return;
              }
              if (res.status === 429) {
                sendResponse({ success: false, status: res.status, rateLimited: true });
                return;
              }
              if (res.status >= 500) {
                sendResponse({ success: false, status: res.status, serverError: true });
                return;
              }
              if (!res.ok) {
                sendResponse({ success: false, status: res.status });
                return;
              }
              const html = await res.text();
              sendResponse({ success: true, status: res.status, html, finalUrl: res.url || storyUrl });
            } catch (err: any) {
              sendResponse({ success: false, error: err?.message || 'SSR story fetch failed' });
            }
            break;
          }

          case 'RELOAD_TAB': {
            if (sender.tab?.id) {
              await chrome.tabs.reload(sender.tab.id);
            }
            sendResponse({ success: true });
            break;
          }

          case 'GET_COOKIE_USER_ID': {
            const userId = await getIgCookie('ds_user_id');
            if (userId && /^[0-9]+$/.test(userId)) {
              sendResponse({ success: true, userId });
              return;
            }
            sendResponse({ success: false, userId: null });
            break;
          }

          default:
            sendResponse({ success: false, error: `Unknown action: ${message.action}` });
            break;
        }
      } catch (err: any) {
        console.error('[Downplaygram] Error handling message:', message.action, err);
        sendResponse({ success: false, error: err?.message || 'Internal error' });
      }
    })();

    return true;
  });
});
