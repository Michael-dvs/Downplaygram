/**
 * Downplaygram Unified Instagram User Resolver
 * Multi-tier username -> numeric userId resolution that eliminates dead 404 legacy dependencies:
 *   Tier 0: Zero-network local cache (Story Tray directory + intercepted reels/media + storage hint)
 *   Tier 1: Native Polaris POST /ajax/bulk-route-definitions/ (using active LSD CSRF token)
 *   Tier 2: SSR HTML profile page GET /{username}/ (extracts profile_id, avatar, and LSD token)
 *   Tier 3: Legacy REST web_profile_info & topsearch (compatibility fallback only)
 *   Tier 4: Background Service Worker proxy (RESOLVE_IG_PROFILE)
 */

import {
  buildIgHeaders,
  getCsrfToken,
  getDynamicSessionClaim,
  getInstagramFbDtsgToken,
  getInstagramLsdToken,
} from './ig-headers';
import {
  getHydratedCache,
  setCapturedSessionMeta,
  storyMediaCache,
  storyReelsCache,
  upsertUserDirectoryEntry,
  userDirectoryCache,
} from './media-cache';
import { isExtensionContextValid, safeSendMessage } from './runtime';
import { sanitizeUsername } from './sanitizer';

export type ResolveFailureReason =
  | 'NOT_FOUND'
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR';

export interface ResolvedInstagramUser {
  userId: string;
  username: string;
  isPrivate?: boolean;
  isFollowing?: boolean;
  avatarUrl?: string;
  source: 'cache' | 'route_def' | 'ssr_html' | 'legacy_rest' | 'background_proxy';
}

export interface ResolveUserOptions {
  cachedUserId?: string;
  headers?: Record<string, string>;
  skipCache?: boolean;
  signal?: AbortSignal;
}

export interface ResolveUserResult {
  user: ResolvedInstagramUser | null;
  failureReason?: ResolveFailureReason;
}

function decodeHtmlEntityUrl(raw: string): string {
  return raw
    .replace(/&amp;/g, '&')
    .replace(/\\u0026/g, '&')
    .replace(/\\\//g, '/');
}

function isLoginWallHtml(html: string, responseUrl?: string): boolean {
  if (responseUrl && (/\/accounts\/login/i.test(responseUrl) || /\/challenge\//i.test(responseUrl))) {
    return true;
  }
  const hasLoginForm =
    html.includes('id="loginForm"') ||
    html.includes('/accounts/login/') && /<title>\s*Login\s*[•·]/i.test(html);
  return Boolean(hasLoginForm && !/"profile_id"\s*:\s*"\d+"/.test(html));
}

function parseProfileFromHtml(
  html: string,
  cleanUser: string
): {
  userId: string | null;
  avatarUrl?: string;
  isPrivate?: boolean;
  isFollowing?: boolean;
  lsd?: string;
  fbDtsg?: string;
  isNotFound: boolean;
} {
  const lsd = html.match(/"LSD"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"\s*\}/)?.[1];
  const fbDtsg = html.match(/"DTSGInit(?:ial)?Data"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"\s*\}/)?.[1];

  const userId =
    html.match(/"profile_id"\s*:\s*"(\d+)"/)?.[1] ||
    html.match(/profilePage_(\d+)/)?.[1] ||
    html.match(/"props"\s*:\s*\{[^}]{0,300}"id"\s*:\s*"(\d+)"/)?.[1] ||
    html.match(
      new RegExp(`"username"\\s*:\\s*"${cleanUser.replace(/\./g, '\\.')}"[^}]{0,250}"(?:pk|id)"\\s*:\\s*"?(\\d+)"?`, 'i')
    )?.[1] ||
    null;

  let avatarUrl: string | undefined;
  const ogImg =
    html.match(/<meta[^>]+property="og:image"[^>]+content="([^"]+)"/i)?.[1] ||
    html.match(/<meta[^>]+content="([^"]+)"[^>]+property="og:image"/i)?.[1];
  if (ogImg) {
    avatarUrl = decodeHtmlEntityUrl(ogImg);
  } else {
    const picMatch = html.match(/"profile_pic_url(?:_hd)?"\s*:\s*"([^"]+)"/)?.[1];
    if (picMatch) {
      avatarUrl = decodeHtmlEntityUrl(picMatch);
    }
  }

  let isPrivate: boolean | undefined;
  let isFollowing: boolean | undefined;
  const userIdx = html.toLowerCase().indexOf(`"username":"${cleanUser}"`);
  if (userIdx !== -1) {
    const windowSlice = html.slice(Math.max(0, userIdx - 250), userIdx + 450);
    const privMatch = windowSlice.match(/"is_private"\s*:\s*(true|false)/i);
    if (privMatch?.[1]) {
      isPrivate = privMatch[1].toLowerCase() === 'true';
    }
    const followMatch =
      windowSlice.match(/"followed_by_viewer"\s*:\s*(true|false)/i) ||
      windowSlice.match(/"following"\s*:\s*(true|false)/i);
    if (followMatch?.[1]) {
      isFollowing = Boolean(followMatch[1].toLowerCase() === 'true' || isPrivate === false);
    }
  }

  const isNotFound =
    !userId &&
    (html.includes("Sorry, this page isn't available") ||
      html.includes('Page Not Found') ||
      html.includes('Halaman ini tidak tersedia'));

  return {
    userId,
    avatarUrl,
    isPrivate,
    isFollowing,
    lsd,
    fbDtsg,
    isNotFound,
  };
}

/**
 * Resolves a target Instagram username to a numeric user ID and metadata
 * without triggering story seen beacons.
 */
export async function resolveInstagramUser(
  rawUsername: string,
  options?: ResolveUserOptions
): Promise<ResolveUserResult> {
  const cleanUser = sanitizeUsername(rawUsername).toLowerCase();
  if (!cleanUser || cleanUser === 'anonymous') {
    return { user: null, failureReason: 'NOT_FOUND' };
  }

  // Tier 0: Zero-network local & intercepted caches
  if (!options?.skipCache) {
    getHydratedCache();

    const dirEntry = userDirectoryCache.get(cleanUser);
    if (dirEntry?.userId && /^\d+$/.test(dirEntry.userId)) {
      return {
        user: {
          userId: dirEntry.userId,
          username: cleanUser,
          isPrivate: dirEntry.isPrivate,
          isFollowing: dirEntry.isFollowing,
          avatarUrl: dirEntry.avatarUrl,
          source: 'cache',
        },
      };
    }

    const cachedReel = storyReelsCache.get(`story:${cleanUser}`);
    if (cachedReel?.ownerId && /^\d+$/.test(cachedReel.ownerId)) {
      return {
        user: {
          userId: cachedReel.ownerId,
          username: cleanUser,
          isFollowing: true,
          source: 'cache',
        },
      };
    }

    for (const item of storyMediaCache.values()) {
      if (item.username?.toLowerCase() === cleanUser && item.ownerId && /^\d+$/.test(item.ownerId)) {
        return {
          user: {
            userId: item.ownerId,
            username: cleanUser,
            isFollowing: true,
            source: 'cache',
          },
        };
      }
    }

    if (options?.cachedUserId && /^\d+$/.test(options.cachedUserId)) {
      return {
        user: {
          userId: options.cachedUserId,
          username: cleanUser,
          source: 'cache',
        },
      };
    }
  }

  const baseHeaders = options?.headers || buildIgHeaders();
  const csrf = getCsrfToken();

  let sawAuthFailed = false;
  let sawRateLimited = false;
  let routeDefNotFound = false;
  let htmlNotFound = false;
  let sawNetworkError = false;

  // Tier 1: Native Polaris POST /ajax/bulk-route-definitions/
  const lsdToken = getInstagramLsdToken();
  const fbDtsgToken = getInstagramFbDtsgToken();
  if (lsdToken) {
    try {
      const formBody = new URLSearchParams();
      formBody.set('route_urls[0]', `/${cleanUser}/`);
      formBody.set('__a', '1');
      formBody.set('__comet_req', '7');
      formBody.set('lsd', lsdToken);
      if (fbDtsgToken) {
        formBody.set('fb_dtsg', fbDtsgToken);
      }

      const routeHeaders: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        'X-FB-LSD': lsdToken,
      };
      if (csrf) {
        routeHeaders['X-CSRFToken'] = csrf;
      }

      const routeRes = await fetch('https://www.instagram.com/ajax/bulk-route-definitions/', {
        method: 'POST',
        headers: routeHeaders,
        body: formBody.toString(),
        credentials: 'include',
        signal: options?.signal,
      });

      if (routeRes.url && /\/accounts\/login/i.test(routeRes.url)) {
        sawAuthFailed = true;
      } else if (routeRes.status === 401 || routeRes.status === 403) {
        sawAuthFailed = true;
      } else if (routeRes.status === 429) {
        sawRateLimited = true;
        console.warn('[Downplaygram Ghost] Tier 1 bulk-route-definitions rate limited (429)');
      } else if (typeof routeRes.status === 'number' && routeRes.status >= 500) {
        sawNetworkError = true;
        console.warn(`[Downplaygram Ghost] Tier 1 bulk-route-definitions failed (${routeRes.status})`);
      } else if (routeRes.ok) {
        let json: any = null;
        if (typeof routeRes.text === 'function') {
          const rawText = await routeRes.text();
          const cleaned = rawText.startsWith('for (;;);') ? rawText.slice(9) : rawText;
          json = JSON.parse(cleaned);
        } else if (typeof routeRes.json === 'function') {
          json = await routeRes.json();
        }

        const payloads = json?.payload?.payloads;
        if (payloads && typeof payloads === 'object') {
          const entry =
            payloads[`/${cleanUser}/`] ||
            payloads[`/${cleanUser}`] ||
            Object.values(payloads)[0];
          const rootProps =
            entry?.result?.exports?.rootView?.props ||
            entry?.result?.exports?.hostableView?.props ||
            {};
          const uid = rootProps.id ?? rootProps.page_logging?.params?.profile_id;
          if (uid && /^\d+$/.test(String(uid))) {
            const userId = String(uid);
            upsertUserDirectoryEntry({ userId, username: cleanUser });
            return {
              user: {
                userId,
                username: cleanUser,
                source: 'route_def',
              },
            };
          }
          if (entry?.error === true) {
            routeDefNotFound = true;
          }
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      sawNetworkError = true;
    }
  }

  // Tier 2: SSR Profile Page HTML (GET /{username}/)
  try {
    const htmlRes = await fetch(`https://www.instagram.com/${encodeURIComponent(cleanUser)}/`, {
      method: 'GET',
      credentials: 'include',
      signal: options?.signal,
    });

    if (htmlRes.url && /\/accounts\/login/i.test(htmlRes.url)) {
      sawAuthFailed = true;
    } else if (htmlRes.status === 401 || htmlRes.status === 403) {
      sawAuthFailed = true;
    } else if (htmlRes.status === 429) {
      sawRateLimited = true;
      console.warn('[Downplaygram Ghost] Tier 2 SSR HTML rate limited (429)');
    } else if (typeof htmlRes.status === 'number' && htmlRes.status >= 500) {
      sawNetworkError = true;
      console.warn(`[Downplaygram Ghost] Tier 2 SSR HTML failed (${htmlRes.status})`);
    } else if (htmlRes.status === 404) {
      htmlNotFound = true;
    } else if (htmlRes.ok && typeof htmlRes.text === 'function') {
      const html = await htmlRes.text();
      if (isLoginWallHtml(html, htmlRes.url)) {
        sawAuthFailed = true;
      } else {
        const parsed = parseProfileFromHtml(html, cleanUser);
        if (parsed.lsd || parsed.fbDtsg) {
          setCapturedSessionMeta({
            ...(parsed.lsd ? { lsd: parsed.lsd } : {}),
            ...(parsed.fbDtsg ? { fbDtsg: parsed.fbDtsg } : {}),
          });
        }
        if (parsed.userId && /^\d+$/.test(parsed.userId)) {
          upsertUserDirectoryEntry({
            userId: parsed.userId,
            username: cleanUser,
            avatarUrl: parsed.avatarUrl,
            isPrivate: parsed.isPrivate,
            isFollowing: parsed.isFollowing,
          });
          return {
            user: {
              userId: parsed.userId,
              username: cleanUser,
              avatarUrl: parsed.avatarUrl,
              isPrivate: parsed.isPrivate,
              isFollowing: parsed.isFollowing,
              source: 'ssr_html',
            },
          };
        }
        if (parsed.isNotFound) {
          htmlNotFound = true;
        }
      }
    }
  } catch (err: any) {
    if (err?.name === 'AbortError') throw err;
    sawNetworkError = true;
  }

  let sawDefinitelyNotFound = routeDefNotFound && htmlNotFound;

  // Tier 3: Legacy REST endpoints (kept for environments/mocks where still enabled)
  if (!sawDefinitelyNotFound) {
    try {
      const profileRes = await fetch(
        `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(cleanUser)}`,
        {
          method: 'GET',
          headers: baseHeaders,
          credentials: 'include',
          signal: options?.signal,
        }
      );

      if (profileRes.status === 401 || profileRes.status === 403) {
        sawAuthFailed = true;
      } else if (profileRes.status === 429) {
        sawRateLimited = true;
      } else if (typeof profileRes.status === 'number' && profileRes.status >= 500) {
        sawNetworkError = true;
      } else if (profileRes.ok) {
        const ct = profileRes.headers?.get?.('content-type') || '';
        if (!ct || ct.toLowerCase().includes('json')) {
          const profileJson = await profileRes.json();
          const u = profileJson?.data?.user;
          if (u?.id) {
            const userId = String(u.id);
            const isPrivate = Boolean(u.is_private);
            const isFollowing = Boolean(u.followed_by_viewer || !isPrivate);
            const avatarUrl =
              typeof u.profile_pic_url_hd === 'string'
                ? u.profile_pic_url_hd
                : typeof u.profile_pic_url === 'string'
                  ? u.profile_pic_url
                  : undefined;

            upsertUserDirectoryEntry({
              userId,
              username: cleanUser,
              avatarUrl,
              isPrivate,
              isFollowing,
            });
            return {
              user: {
                userId,
                username: cleanUser,
                isPrivate,
                isFollowing,
                avatarUrl,
                source: 'legacy_rest',
              },
            };
          }
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      sawNetworkError = true;
    }

    try {
      const searchRes = await fetch(
        `https://www.instagram.com/api/v1/web/search/topsearch/?context=blended&query=${encodeURIComponent(cleanUser)}&include_reel=true`,
        {
          method: 'GET',
          headers: baseHeaders,
          credentials: 'include',
          signal: options?.signal,
        }
      );

      if (searchRes.status === 401 || searchRes.status === 403) {
        sawAuthFailed = true;
      } else if (searchRes.status === 429) {
        sawRateLimited = true;
      } else if (typeof searchRes.status === 'number' && searchRes.status >= 500) {
        sawNetworkError = true;
      } else if (searchRes.ok) {
        const ct = searchRes.headers?.get?.('content-type') || '';
        if (!ct || ct.toLowerCase().includes('json')) {
          const searchJson = await searchRes.json();
          const userObj = searchJson?.users?.find(
            (u: any) => u?.user?.username?.toLowerCase() === cleanUser
          )?.user;
          if (userObj) {
            const rawId = userObj.pk || userObj.pk_id || userObj.id;
            const userId = rawId ? String(rawId) : '';
            if (userId) {
              const isPrivate = Boolean(userObj.is_private);
              const isFollowing = Boolean(
                userObj.friendship_status?.following ||
                  userObj.friendship_status?.followed_by ||
                  !userObj.is_private
              );
              const avatarUrl =
                typeof userObj.profile_pic_url === 'string' ? userObj.profile_pic_url : undefined;

              upsertUserDirectoryEntry({
                userId,
                username: cleanUser,
                avatarUrl,
                isPrivate,
                isFollowing,
              });
              return {
                user: {
                  userId,
                  username: cleanUser,
                  isPrivate,
                  isFollowing,
                  avatarUrl,
                  source: 'legacy_rest',
                },
              };
            }
          } else {
            sawDefinitelyNotFound = true;
          }
        }
      }
    } catch (err: any) {
      if (err?.name === 'AbortError') throw err;
      sawNetworkError = true;
    }
  }

  // Tier 4: Background Service Worker Proxy fallback
  if (!sawDefinitelyNotFound && isExtensionContextValid()) {
    try {
      const bgRes = await safeSendMessage<{
        success?: boolean;
        userId?: string;
        avatarUrl?: string;
        isPrivate?: boolean;
        isFollowing?: boolean;
        notFound?: boolean;
        authFailed?: boolean;
        rateLimited?: boolean;
        serverError?: boolean;
      }>({
        action: 'RESOLVE_IG_PROFILE',
        username: cleanUser,
        lsd: lsdToken,
        fbDtsg: fbDtsgToken,
        claim: getDynamicSessionClaim(),
      });

      if (bgRes?.success && bgRes.userId && /^\d+$/.test(String(bgRes.userId))) {
        const userId = String(bgRes.userId);
        upsertUserDirectoryEntry({
          userId,
          username: cleanUser,
          avatarUrl: bgRes.avatarUrl,
          isPrivate: bgRes.isPrivate,
          isFollowing: bgRes.isFollowing,
        });
        return {
          user: {
            userId,
            username: cleanUser,
            avatarUrl: bgRes.avatarUrl,
            isPrivate: bgRes.isPrivate,
            isFollowing: bgRes.isFollowing,
            source: 'background_proxy',
          },
        };
      }
      if (bgRes?.authFailed) sawAuthFailed = true;
      if (bgRes?.rateLimited) sawRateLimited = true;
      if (bgRes?.serverError) sawNetworkError = true;
      if (bgRes?.notFound) sawDefinitelyNotFound = true;
    } catch {}
  }

  // Classify root failure accurately without confusing 404/5xx/network with AUTH_FAILED or RATE_LIMITED
  if (sawDefinitelyNotFound) {
    return { user: null, failureReason: 'NOT_FOUND' };
  }
  if (sawAuthFailed) {
    return { user: null, failureReason: 'AUTH_FAILED' };
  }
  if (sawRateLimited) {
    return { user: null, failureReason: 'RATE_LIMITED' };
  }
  if (sawNetworkError) {
    return { user: null, failureReason: 'NETWORK_ERROR' };
  }

  return { user: null, failureReason: 'NOT_FOUND' };
}
