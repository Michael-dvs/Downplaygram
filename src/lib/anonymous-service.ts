/**
 * Downplaygram Anonymous Story Service
 * Network-First story hydration with Incremental Cache Merging.
 * Fetches latest stories from server without firing seen beacons,
 * merges with existing local cache, and falls back gracefully on network/session issues.
 */

import {
  buildIgHeaders,
  getDynamicSessionClaim,
  getInstagramFbDtsgToken,
  getInstagramLsdToken,
} from './ig-headers';
import { extractAllMediaFromPayload } from './interceptor-helpers';
import {
  getCapturedSessionMeta,
  getHydratedCache,
  storyReelsCache,
  type CachedMedia,
} from './media-cache';
import { isExtensionContextValid, safeSendMessage } from './runtime';
import { resolveInstagramUser } from './user-resolver';

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const CACHE_KEY_PREFIX = 'anon_story_';

export interface AnonymousStoryItem {
  id: string;
  url: string;
  ext: 'mp4' | 'jpg';
  takenAt: number;
}

export interface CachedAnonymousData {
  username: string;
  userId: string;
  avatarUrl?: string;
  timestamp: number;
  expiresAt: number;
  items: AnonymousStoryItem[];
}

export type AnonymousErrorCode =
  | 'NOT_FOUND'
  | 'PRIVATE_RESTRICTED'
  | 'NO_STORIES'
  | 'AUTH_FAILED'
  | 'RATE_LIMITED'
  | 'NETWORK_ERROR';

export class AnonymousError extends Error {
  code: AnonymousErrorCode;

  constructor(message: string, code: AnonymousErrorCode) {
    super(message);
    this.name = 'AnonymousError';
    this.code = code;
    Object.setPrototypeOf(this, AnonymousError.prototype);
  }
}

/**
 * Membersihkan cache lama yang sudah kedaluwarsa (> 24 jam)
 */
export async function cleanExpiredAnonymousCache(): Promise<void> {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
    const all = await chrome.storage.local.get(null);
    const now = Date.now();
    const keysToRemove: string[] = [];

    for (const key of Object.keys(all)) {
      if (key.startsWith(CACHE_KEY_PREFIX)) {
        const entry = all[key] as CachedAnonymousData | undefined;
        if (!entry?.expiresAt || now > entry.expiresAt) {
          keysToRemove.push(key);
        }
      }
    }

    if (keysToRemove.length > 0) {
      await chrome.storage.local.remove(keysToRemove);
    }
  } catch {
    // Non-fatal: ignore storage errors silently
  }
}

function extractReelFromPayload(payload: any, userId: string): any | null {
  if (!payload || typeof payload !== 'object') return null;

  if (payload.reels && typeof payload.reels === 'object' && payload.reels[userId]) {
    return payload.reels[userId];
  }

  if (Array.isArray(payload.reels_media) && payload.reels_media.length > 0) {
    return (
      payload.reels_media.find((r: any) => String(r?.id ?? r?.user?.pk ?? '') === userId) ||
      payload.reels_media[0]
    );
  }

  const gqlReels = payload?.data?.xdt_api__v1__feed__reels_media?.reels_media;
  if (Array.isArray(gqlReels) && gqlReels.length > 0) {
    return (
      gqlReels.find((r: any) => String(r?.id ?? r?.user?.pk ?? '') === userId) || gqlReels[0]
    );
  }

  const gqlEdges = payload?.data?.xdt_api__v1__feed__reels_media__connection?.edges;
  if (Array.isArray(gqlEdges) && gqlEdges.length > 0) {
    const matched = gqlEdges.find((e: any) => String(e?.node?.id ?? e?.node?.user?.pk ?? '') === userId);
    return matched?.node || gqlEdges[0]?.node || null;
  }

  return null;
}

function mapCachedItemsToAnonymous(items: CachedMedia[]): AnonymousStoryItem[] {
  return items
    .filter((item) => Boolean(item?.url))
    .map((item, idx) => ({
      id: String(item.id || `cached_${idx}`),
      url: item.url,
      ext: item.ext,
      takenAt: typeof item.takenAt === 'number'
        ? item.takenAt > 1e11
          ? Math.floor(item.takenAt / 1000)
          : item.takenAt
        : 0,
    }));
}

function extractStoriesFromStoryPageHtml(
  html: string,
  cleanUser: string,
  userId: string
): { items: AnonymousStoryItem[]; avatarUrl?: string } {
  const items: AnonymousStoryItem[] = [];
  let avatarUrl: string | undefined;
  const scriptRegex = /<script[^>]+type=["']application\/json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match: RegExpExecArray | null;

  while ((match = scriptRegex.exec(html)) !== null) {
    const raw = match[1]?.trim();
    if (!raw || raw.length < 20) continue;
    if (
      !raw.includes('reels_media') &&
      !raw.includes('video_versions') &&
      !raw.includes('image_versions2')
    ) {
      continue;
    }

    try {
      const cleaned = raw.startsWith('for (;;);') ? raw.slice(9) : raw;
      const json = JSON.parse(cleaned);
      const { reelsMap, userMap } = extractAllMediaFromPayload(json);

      if (!avatarUrl && userMap[cleanUser]?.avatarUrl) {
        avatarUrl = userMap[cleanUser]?.avatarUrl;
      }

      const targetReel =
        reelsMap[`story:${cleanUser}`] ||
        Object.values(reelsMap).find(
          (r) => r.kind === 'story' && (r.ownerId === userId || r.username === cleanUser)
        );

      if (targetReel?.items?.length) {
        const mapped = mapCachedItemsToAnonymous(targetReel.items);
        for (const item of mapped) {
          if (!items.some((existing) => existing.id === item.id)) {
            items.push(item);
          }
        }
      }
    } catch {
      // Skip unparseable inline JSON blocks safely
    }
  }

  return { items, avatarUrl };
}

async function fetchReelsPayload(
  userId: string,
  cleanUser: string,
  baseHeaders: Record<string, string>
): Promise<{
  payload: any | null;
  extractedItems?: AnonymousStoryItem[];
  extractedAvatar?: string;
  noActiveStories?: boolean;
  authFailed: boolean;
  rateLimited: boolean;
  networkError: boolean;
}> {
  const reelsUrl = `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(userId)}`;
  let authFailed = false;
  let rateLimited = false;
  let networkError = false;
  const tierDiagnostics: string[] = [];

  // 2A: Direct authenticated REST call (GET, never sends seen beacons)
  try {
    const res = await fetch(reelsUrl, {
      method: 'GET',
      headers: baseHeaders,
      credentials: 'include',
    });

    if (res.url && /\/accounts\/login/i.test(res.url)) {
      authFailed = true;
      tierDiagnostics.push('rest:login-redirect');
    } else if (res.status === 401 || res.status === 403) {
      authFailed = true;
      tierDiagnostics.push(`rest:${res.status}`);
    } else if (res.status === 429) {
      rateLimited = true;
      tierDiagnostics.push('rest:429');
    } else if (typeof res.status === 'number' && res.status >= 500) {
      networkError = true;
      tierDiagnostics.push(`rest:${res.status}`);
    } else if (res.ok) {
      const ct = res.headers?.get?.('content-type') || '';
      if (!ct || ct.toLowerCase().includes('json')) {
        const json = await res.json();
        return { payload: json, authFailed: false, rateLimited: false, networkError: false };
      } else if (ct.toLowerCase().includes('html') && typeof res.text === 'function') {
        const html = await res.text();
        if (html.includes('/accounts/login') || html.includes('id="loginForm"')) {
          authFailed = true;
        }
        tierDiagnostics.push('rest:html');
      }
    } else {
      tierDiagnostics.push(`rest:${res.status || 'non-ok'}`);
    }
  } catch {
    networkError = true;
    tierDiagnostics.push('rest:network-error');
  }

  // 2B: Background Service Worker Proxy fallback (accesses HttpOnly session cookies)
  if (isExtensionContextValid()) {
    try {
      const bgRes = await safeSendMessage<{
        success?: boolean;
        status?: number;
        data?: any;
        authFailed?: boolean;
        rateLimited?: boolean;
        serverError?: boolean;
      }>({
        action: 'FETCH_IG_API',
        url: reelsUrl,
        claim: getDynamicSessionClaim(),
      });

      if (bgRes?.success && bgRes.data) {
        return { payload: bgRes.data, authFailed: false, rateLimited: false, networkError: false };
      }
      if (bgRes?.authFailed) authFailed = true;
      if (bgRes?.rateLimited) rateLimited = true;
      if (bgRes?.serverError) networkError = true;
      if (bgRes?.status) tierDiagnostics.push(`bg:${bgRes.status}`);
    } catch {
      networkError = true;
      tierDiagnostics.push('bg:error');
    }
  }

  // 2C: GraphQL Read Query Fallback (only if live doc_id & lsd were captured, never sends seen mutations)
  const sessionMeta = getCapturedSessionMeta();
  const lsd = getInstagramLsdToken();
  const fbDtsg = getInstagramFbDtsgToken();
  const readDocId = sessionMeta.storyDocId || sessionMeta.storyStandaloneDocId;
  if (readDocId && lsd) {
    try {
      const friendly = sessionMeta.storyDocId
        ? 'PolarisStoriesV3ReelPageGalleryQuery'
        : 'PolarisStoriesV3ReelPageStandaloneQuery';
      const body = new URLSearchParams({
        fb_api_caller_class: 'RelayModern',
        fb_api_req_friendly_name: friendly,
        variables: JSON.stringify({ reel_ids_arr: [userId] }),
        server_timestamps: 'true',
        doc_id: readDocId,
        lsd,
      });
      if (fbDtsg) {
        body.set('fb_dtsg', fbDtsg);
      }

      const gqlRes = await fetch('https://www.instagram.com/api/graphql', {
        method: 'POST',
        headers: {
          ...baseHeaders,
          'Content-Type': 'application/x-www-form-urlencoded',
          'X-FB-LSD': lsd,
          'X-FB-Friendly-Name': friendly,
        },
        body: body.toString(),
        credentials: 'include',
      });

      if (gqlRes.ok) {
        const ct = gqlRes.headers?.get?.('content-type') || '';
        if (!ct || ct.toLowerCase().includes('json')) {
          const gqlJson = await gqlRes.json();
          if (gqlJson && typeof gqlJson === 'object') {
            return { payload: gqlJson, authFailed: false, rateLimited: false, networkError: false };
          }
        }
      } else if (gqlRes.status === 401 || gqlRes.status === 403) {
        authFailed = true;
        tierDiagnostics.push(`gql:${gqlRes.status}`);
      } else if (gqlRes.status === 429) {
        rateLimited = true;
        tierDiagnostics.push('gql:429');
      } else {
        if (typeof gqlRes.status === 'number' && gqlRes.status >= 500) {
          networkError = true;
        }
        tierDiagnostics.push(`gql:${gqlRes.status || 'non-ok'}`);
      }
    } catch {
      networkError = true;
      tierDiagnostics.push('gql:network-error');
    }
  }

  // 2D: Zero-Seen-Beacon SSR Story Page Preload (GET /stories/{username}/ HTML without JS execution)
  let ssrHtml: string | undefined;
  let ssrFinalUrl: string | undefined;

  try {
    const storyUrl = `https://www.instagram.com/stories/${encodeURIComponent(cleanUser)}/`;
    const ssrRes = await fetch(storyUrl, {
      method: 'GET',
      headers: {
        Accept: 'text/html,application/xhtml+xml',
      },
      credentials: 'include',
    });

    if (ssrRes.url && /\/accounts\/login/i.test(ssrRes.url)) {
      authFailed = true;
      tierDiagnostics.push('ssr:login-redirect');
    } else if (ssrRes.status === 401 || ssrRes.status === 403) {
      authFailed = true;
      tierDiagnostics.push(`ssr:${ssrRes.status}`);
    } else if (ssrRes.status === 429) {
      rateLimited = true;
      tierDiagnostics.push('ssr:429');
    } else if (typeof ssrRes.status === 'number' && ssrRes.status >= 500) {
      networkError = true;
      tierDiagnostics.push(`ssr:${ssrRes.status}`);
    } else if (ssrRes.ok && typeof ssrRes.text === 'function') {
      ssrHtml = await ssrRes.text();
      ssrFinalUrl = ssrRes.url || storyUrl;
    } else {
      tierDiagnostics.push(`ssr:${ssrRes.status || 'non-ok'}`);
    }
  } catch {
    tierDiagnostics.push('ssr:network-error');
  }

  if (!ssrHtml && isExtensionContextValid()) {
    try {
      const bgSsr = await safeSendMessage<{
        success?: boolean;
        status?: number;
        html?: string;
        finalUrl?: string;
        authFailed?: boolean;
        rateLimited?: boolean;
        serverError?: boolean;
      }>({
        action: 'FETCH_STORY_SSR',
        username: cleanUser,
      });

      if (bgSsr?.success && bgSsr.html) {
        ssrHtml = bgSsr.html;
        ssrFinalUrl = bgSsr.finalUrl;
      } else {
        if (bgSsr?.authFailed) authFailed = true;
        if (bgSsr?.rateLimited) rateLimited = true;
        if (bgSsr?.serverError) networkError = true;
        if (bgSsr?.status) tierDiagnostics.push(`bg-ssr:${bgSsr.status}`);
      }
    } catch {}
  }

  if (ssrHtml) {
    if (
      (ssrFinalUrl && /\/accounts\/login/i.test(ssrFinalUrl)) ||
      (ssrHtml.includes('id="loginForm"') && !ssrHtml.includes('reels_media'))
    ) {
      authFailed = true;
    } else {
      const extracted = extractStoriesFromStoryPageHtml(ssrHtml, cleanUser, userId);
      if (extracted.items.length > 0) {
        return {
          payload: null,
          extractedItems: extracted.items,
          extractedAvatar: extracted.avatarUrl,
          authFailed: false,
          rateLimited: false,
          networkError: false,
        };
      }
      if (
        ssrFinalUrl &&
        !/\/stories\//i.test(ssrFinalUrl) &&
        !/\/accounts\/login/i.test(ssrFinalUrl)
      ) {
        return {
          payload: null,
          noActiveStories: true,
          authFailed: false,
          rateLimited: false,
          networkError: false,
        };
      }
    }
  }

  if (tierDiagnostics.length > 0) {
    console.warn(`[Downplaygram Ghost] Story fetch tiers failed for @${cleanUser}: ${tierDiagnostics.join(', ')}`);
  }

  return { payload: null, authFailed, rateLimited, networkError };
}

/**
 * Mengambil story secara anonim: Selalu fetch data terbaru dari server,
 * lalu lakukan merge dengan cache lokal (Network-First with Cache Fallback).
 */
export async function fetchAnonymousStories(
  targetUsername: string
): Promise<{ username: string; avatarUrl?: string; items: AnonymousStoryItem[]; fromCacheFallback?: boolean }> {
  const cleanUser = targetUsername.trim().toLowerCase().replace(/^@+/, '');
  if (!cleanUser) {
    throw new AnonymousError('Username tidak valid.', 'NOT_FOUND');
  }

  getHydratedCache();
  const cacheKey = `${CACHE_KEY_PREFIX}${cleanUser}`;

  let existingData: CachedAnonymousData | undefined;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage?.local) {
      const cached = await chrome.storage.local.get(cacheKey);
      existingData = cached[cacheKey] as CachedAnonymousData | undefined;
    }
  } catch {}

  const baseHeaders = buildIgHeaders();

  try {
    // 1. Resolve Target User ID via Multi-Tier Resolver (Tray -> route-def -> SSR HTML -> Legacy -> Background)
    const resolved = await resolveInstagramUser(cleanUser, {
      cachedUserId: existingData?.userId,
      headers: baseHeaders,
    });

    if (!resolved.user) {
      switch (resolved.failureReason) {
        case 'AUTH_FAILED':
          throw new AnonymousError(
            'Sesi Instagram Anda terputus. Pastikan Anda telah login di browser.',
            'AUTH_FAILED'
          );
        case 'RATE_LIMITED':
          throw new AnonymousError(
            'Instagram membatasi permintaan sementara (Rate Limit). Tunggu beberapa saat lalu coba lagi.',
            'RATE_LIMITED'
          );
        case 'NETWORK_ERROR':
          throw new AnonymousError(
            'Gagal terhubung ke server Instagram. Periksa koneksi internet Anda lalu coba lagi.',
            'NETWORK_ERROR'
          );
        default:
          throw new AnonymousError(
            `Akun @${cleanUser} tidak ditemukan. Periksa kembali penulisan username.`,
            'NOT_FOUND'
          );
      }
    }

    const { userId, isPrivate, isFollowing, avatarUrl: resolvedAvatar } = resolved.user;

    if (isPrivate === true && isFollowing === false) {
      throw new AnonymousError(
        `Akun @${cleanUser} bersifat privat dan belum Anda ikuti.`,
        'PRIVATE_RESTRICTED'
      );
    }

    // 2. Fetch Live Reels Media dari Server (tanpa seen beacon)
    const fetchOutcome = await fetchReelsPayload(userId, cleanUser, baseHeaders);

    let freshItems: AnonymousStoryItem[] = [];
    let avatarUrl: string | undefined = resolvedAvatar || fetchOutcome.extractedAvatar;

    if (fetchOutcome.extractedItems && fetchOutcome.extractedItems.length > 0) {
      freshItems = fetchOutcome.extractedItems;
    } else if (fetchOutcome.noActiveStories) {
      if (existingData && existingData.items && existingData.items.length > 0 && Date.now() < existingData.expiresAt) {
        return {
          username: cleanUser,
          avatarUrl: avatarUrl || existingData.avatarUrl,
          items: existingData.items,
          fromCacheFallback: true,
        };
      }
      throw new AnonymousError(
        `@${cleanUser} tidak memiliki story aktif dalam 24 jam terakhir.`,
        'NO_STORIES'
      );
    } else {
      if (!fetchOutcome.payload) {
        // Check intercepted in-memory reels cache before failing
        const interceptedReel = storyReelsCache.get(`story:${cleanUser}`);
        if (interceptedReel?.items?.length) {
          const cachedItems = mapCachedItemsToAnonymous(interceptedReel.items);
          if (cachedItems.length > 0) {
            return {
              username: cleanUser,
              avatarUrl: resolvedAvatar || existingData?.avatarUrl,
              items: cachedItems,
              fromCacheFallback: true,
            };
          }
        }

        if (fetchOutcome.authFailed) {
          throw new AnonymousError(
            'Sesi Instagram Anda terputus. Pastikan Anda telah login di browser.',
            'AUTH_FAILED'
          );
        }
        if (fetchOutcome.rateLimited) {
          throw new AnonymousError(
            'Instagram membatasi permintaan sementara (Rate Limit). Tunggu beberapa saat lalu coba lagi.',
            'RATE_LIMITED'
          );
        }
        throw new AnonymousError('Gagal mengambil data story dari server Instagram.', 'NETWORK_ERROR');
      }

      const reelObj = extractReelFromPayload(fetchOutcome.payload, userId);
      const rawItems = reelObj?.items || [];
      avatarUrl =
        resolvedAvatar ||
        (typeof reelObj?.user?.profile_pic_url === 'string' ? reelObj.user.profile_pic_url : undefined);

      if (
        rawItems.length === 0 &&
        reelObj?.user?.is_private === true &&
        reelObj?.user?.friendship_status?.following === false
      ) {
        throw new AnonymousError(
          `Akun @${cleanUser} bersifat privat dan belum Anda ikuti.`,
          'PRIVATE_RESTRICTED'
        );
      }

      if (rawItems.length === 0) {
        if (existingData && existingData.items && existingData.items.length > 0 && Date.now() < existingData.expiresAt) {
          return {
            username: cleanUser,
            avatarUrl: avatarUrl || existingData.avatarUrl,
            items: existingData.items,
            fromCacheFallback: true,
          };
        }
        throw new AnonymousError(
          `@${cleanUser} tidak memiliki story aktif dalam 24 jam terakhir.`,
          'NO_STORIES'
        );
      }

      // 3. Mapping data baru dari server
      freshItems = rawItems
        .map((item: any) => {
          const isVideo =
            item.media_type === 2 || Boolean(item.video_versions && item.video_versions.length > 0);
          let url = '';

          if (isVideo && item.video_versions?.length) {
            const progressiveVids = (item.video_versions as any[]).filter(
              (v: any) =>
                v?.url &&
                !v.url.includes('dashinit') &&
                !v.url.includes('_audio_dashinit') &&
                !v.url.endsWith('.m4s') &&
                !v.url.endsWith('.mpd')
            );
            progressiveVids.sort(
              (a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
            );
            url = progressiveVids[0]?.url || item.video_versions[0].url;
          } else if (item.image_versions2?.candidates?.length) {
            const candidates = [...item.image_versions2.candidates].sort(
              (a: any, b: any) => (b.width || 0) - (a.width || 0)
            );
            url = candidates[0]?.url || '';
          }

          return {
            id: String(item.pk || item.id),
            url,
            ext: (isVideo ? 'mp4' : 'jpg') as 'mp4' | 'jpg',
            takenAt: item.taken_at || 0,
          };
        })
        .filter((item: AnonymousStoryItem) => Boolean(item.url));
    }

    // 4. INCREMENTAL MERGE
    const mergedMap = new Map<string, AnonymousStoryItem>();
    if (existingData && existingData.items && Date.now() < existingData.expiresAt) {
      existingData.items.forEach((it) => mergedMap.set(it.id, it));
    }
    freshItems.forEach((it) => mergedMap.set(it.id, it));

    const finalItems = Array.from(mergedMap.values()).sort((a, b) => a.takenAt - b.takenAt);

    if (finalItems.length === 0) {
      if (existingData && existingData.items && existingData.items.length > 0 && Date.now() < existingData.expiresAt) {
        return {
          username: cleanUser,
          avatarUrl: avatarUrl || existingData.avatarUrl,
          items: existingData.items,
          fromCacheFallback: true,
        };
      }
      throw new AnonymousError(
        `@${cleanUser} tidak memiliki story aktif dalam 24 jam terakhir.`,
        'NO_STORIES'
      );
    }

    const now = Date.now();
    const updatedCacheEntry: CachedAnonymousData = {
      username: cleanUser,
      userId,
      ...(avatarUrl ? { avatarUrl } : {}),
      timestamp: now,
      expiresAt: now + ONE_DAY_MS,
      items: finalItems,
    };

    try {
      if (typeof chrome !== 'undefined' && chrome.storage?.local) {
        await chrome.storage.local.set({ [cacheKey]: updatedCacheEntry });
      }
    } catch {}

    return { username: cleanUser, ...(avatarUrl ? { avatarUrl } : {}), items: finalItems };
  } catch (err: any) {
    if (existingData && existingData.items && existingData.items.length > 0 && Date.now() < existingData.expiresAt) {
      return {
        username: cleanUser,
        avatarUrl: existingData.avatarUrl,
        items: existingData.items,
        fromCacheFallback: true,
      };
    }
    throw err;
  }
}
