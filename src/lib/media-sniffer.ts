/**
 * Downplaygram Media Sniffer
 * Extracts direct CDN URLs from Instagram DOM elements, intercepted GraphQL/REST caches,
 * and authenticated Instagram Web APIs, filtering out adaptive DASH fragments.
 */

import { isExtensionContextValid, safeSendMessage } from './runtime';
import { buildIgHeaders } from './ig-headers';
import { sanitizeUsername } from './sanitizer';
import { resolveInstagramUser } from './user-resolver';
import {
  storyMediaCache,
  postMediaCache,
  storyReelsCache,
  upsertCarouselData,
  getHydratedCache,
  type CachedPostData,
  type CarouselItem,
  type CachedMedia,
} from './media-cache';

export interface MediaResult {
  url: string;
  type: 'video' | 'image';
  width?: number;
  height?: number;
}

const RESERVED_USER_PATHS = new Set([
  'p',
  'reel',
  'reels',
  'stories',
  'highlights',
  'explore',
  'direct',
  'accounts',
  'emails',
  'audio',
  'challenge',
]);

/**
 * Checks if a URL points to a DASH fragment or initialization chunk that cannot
 * be played or downloaded standalone (causes 404 or corrupted file).
 */
export function isDashChunk(url: string): boolean {
  if (!url) return false;
  return (
    url.includes('dashinit') ||
    url.includes('_video_dashinit') ||
    url.includes('_audio_dashinit') ||
    url.includes('.mpd') ||
    url.includes('.m4s') ||
    url.includes('dash-')
  );
}

/**
 * Selects best progressive MP4 video URL from video_versions array or video_url string.
 */
function selectBestProgressiveVideo(item: any): string {
  if (!item || typeof item !== 'object') return '';
  if (Array.isArray(item.video_versions) && item.video_versions.length > 0) {
    const validVideos = item.video_versions.filter(
      (v: any) => v?.url && !isDashChunk(v.url) && !v.url.startsWith('blob:')
    );
    if (validVideos.length > 0) {
      validVideos.sort(
        (a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
      );
      return validVideos[0].url;
    }
  }
  if (typeof item.video_url === 'string' && item.video_url && !isDashChunk(item.video_url) && !item.video_url.startsWith('blob:')) {
    return item.video_url;
  }
  return item.video_versions?.[0]?.url && !isDashChunk(item.video_versions[0].url)
    ? item.video_versions[0].url
    : '';
}

/**
 * Selects highest resolution image candidate from image_versions2 / display_resources / display_url.
 */
function selectBestImageCandidate(item: any): string {
  if (!item || typeof item !== 'object') return '';
  const candidates = item.image_versions2?.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const sorted = [...candidates]
      .filter((c: any) => c?.url)
      .sort((a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  if (Array.isArray(item.display_resources) && item.display_resources.length > 0) {
    const sorted = [...item.display_resources]
      .filter((r: any) => r?.src)
      .sort((a: any, b: any) => (b.config_width || 0) - (a.config_width || 0));
    if (sorted[0]?.src) return sorted[0].src;
  }
  return item.display_url || '';
}

/**
 * Parses an HTML srcset attribute and selects the candidate with the highest resolution width.
 */
export function extractHighestResFromSrcset(srcset: string): string | null {
  if (!srcset) return null;

  const candidates = srcset
    .split(',')
    .map((entry) => {
      const parts = entry.trim().split(/\s+/);
      const url = parts[0];
      let width = 0;
      if (parts[1] && parts[1].endsWith('w')) {
        width = parseInt(parts[1].slice(0, -1), 10) || 0;
      }
      return { url, width };
    })
    .filter((c) => Boolean(c.url));

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => b.width - a.width);
  const best = candidates[0];
  return best?.url ?? null;
}

/**
 * Extracts the best progressive MP4 stream URL from a <video> element.
 */
export function extractVideoUrl(videoEl: HTMLVideoElement): string | null {
  const candidates: string[] = [];

  if (videoEl.currentSrc) candidates.push(videoEl.currentSrc);
  if (videoEl.src) candidates.push(videoEl.src);

  const sources = videoEl.querySelectorAll('source');
  sources.forEach((source) => {
    if (source.src) candidates.push(source.src);
  });

  const validStreams = candidates.filter((url) => url && !isDashChunk(url) && !url.startsWith('blob:'));
  if (validStreams[0]) return validStreams[0];

  if (videoEl.currentSrc && !isDashChunk(videoEl.currentSrc)) {
    return videoEl.currentSrc;
  }

  return null;
}

/**
 * Extracts the highest quality image URL from an <img> element.
 */
export function extractImageUrl(imgEl: HTMLImageElement): string | null {
  const srcset = imgEl.getAttribute?.('srcset') || imgEl.srcset;
  if (srcset) {
    const highestRes = extractHighestResFromSrcset(srcset);
    if (highestRes) return highestRes;
  }
  if (imgEl.currentSrc) return imgEl.currentSrc;
  return imgEl.src || null;
}

/**
 * Traverses an element or container to extract the best media candidate (video preferred if present).
 */
export function extractBestMediaUrl(element: HTMLElement): MediaResult | null {
  if (!element) return null;

  const videoEl =
    element instanceof HTMLVideoElement
      ? element
      : (element.querySelector('video') as HTMLVideoElement | null);

  if (videoEl) {
    const videoUrl = extractVideoUrl(videoEl);
    if (videoUrl) return { url: videoUrl, type: 'video' };
  }

  const imgEl =
    element instanceof HTMLImageElement
      ? element
      : (element.querySelector('img') as HTMLImageElement | null);

  if (imgEl) {
    const imageUrl = extractImageUrl(imgEl);
    if (imageUrl) return { url: imageUrl, type: 'image' };
  }

  const bgImg = element.style?.backgroundImage;
  if (bgImg && bgImg.startsWith('url(')) {
    const match = bgImg.match(/url\(["']?([^"']+)["']?\)/);
    if (match && match[1]) return { url: match[1], type: 'image' };
  }

  return null;
}

/**
 * Finds the story card that is currently active and centered in the viewport.
 */
export function getActiveStoryCard(): HTMLElement | null {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;

  const centerX = window.innerWidth / 2;
  const centerY = window.innerHeight / 2;

  if (typeof document.elementsFromPoint === 'function') {
    const elementsAtCenter = document.elementsFromPoint(centerX, centerY);
    for (const el of elementsAtCenter) {
      if (el instanceof HTMLElement && el.clientWidth > 280 && el.clientHeight > 350) {
        if (el.tagName !== 'BODY' && el.tagName !== 'HTML') {
          const isCard =
            el.tagName === 'SECTION' ||
            el.getAttribute('role') === 'region' ||
            Boolean(el.querySelector('video, img'));
          if (isCard) return el;
        }
      }
    }
  }

  const candidates = Array.from(
    document.querySelectorAll<HTMLElement>(
      'section, div[role="dialog"] section, div[role="dialog"] > div'
    )
  );
  for (const card of candidates) {
    const rect = card.getBoundingClientRect();
    if (
      rect.left <= centerX &&
      rect.right >= centerX &&
      rect.top <= centerY &&
      rect.bottom >= centerY &&
      rect.width > 280
    ) {
      return card;
    }
  }

  const playingVideo = document.querySelector<HTMLVideoElement>('video:not([paused])');
  if (playingVideo) {
    return playingVideo.closest('section') || (playingVideo.parentElement as HTMLElement | null) || null;
  }

  return document.querySelector('section');
}

/**
 * Extracts a clean Instagram username from a post/reel DOM container,
 * preferring link href over textContent (which often includes "Verified" badges or newlines).
 */
export function extractUsernameFromPostElement(postElement: HTMLElement, fallback = 'instagram_user'): string {
  if (!postElement) return fallback;

  if (typeof postElement.querySelectorAll === 'function') {
    const headerLinks = Array.from(
      postElement.querySelectorAll<HTMLAnchorElement>('header a, a[role="link"]')
    );
    for (const link of headerLinks) {
      const href = link.getAttribute?.('href') || '';
      if (href.startsWith('/')) {
        const cleanSeg = href.replace(/^\/+|\/+$/g, '').split(/[/?#]/)[0]?.toLowerCase() || '';
        if (cleanSeg && !RESERVED_USER_PATHS.has(cleanSeg) && /^[a-z0-9._]+$/.test(cleanSeg)) {
          return cleanSeg;
        }
      }
    }
  }

  const userAnchor = postElement.querySelector?.<HTMLElement>('header a, a[role="link"]');
  const rawText = userAnchor?.textContent?.trim() || '';
  if (rawText) {
    const firstToken = rawText
      .split(/[\n·•]/)[0]
      ?.replace(/\bVerified\b/gi, '')
      .trim();
    if (firstToken) {
      const sanitized = sanitizeUsername(firstToken);
      if (sanitized && sanitized !== 'anonymous') {
        return sanitized;
      }
    }
  }

  return fallback;
}

/**
 * Fetches background-sniffed progressive MP4 stream URL for the active tab (MSE blob fallback).
 */
async function getBackgroundSniffedVideoUrl(): Promise<string | null> {
  try {
    const res = await safeSendMessage<{ url?: string; ext?: string } | null>({
      action: 'GET_BACKGROUND_SNIFFED_MEDIA',
    });
    if (res?.url && !isDashChunk(res.url) && !res.url.startsWith('blob:')) {
      return res.url;
    }
  } catch {
    // Ignore messaging errors in tests
  }
  return null;
}

export interface StoryMediaResult {
  url: string;
  ext: 'mp4' | 'jpg';
  username: string;
}

export interface SniffedMedia {
  type?: 'video' | 'photo' | 'photo_with_music';
  url: string;
  ext?: 'mp4' | 'jpg';
  audioUrl?: string;
  username: string;
}

export type ValidStoryMedia = CachedMedia;

/**
 * Mendapatkan indeks slide story aktif (0, 1, 2, ...) berdasarkan progress bar di atas kartu
 */
export function getActiveStorySlideIndex(cardContainer: HTMLElement): number {
  const header = cardContainer.querySelector?.('header');
  if (header && header.parentElement) {
    const topBarsContainer = header.parentElement.querySelector?.('div[style*="display: flex"], div.x78zum5');
    if (topBarsContainer) {
      const segments = Array.from(topBarsContainer.children) as HTMLElement[];
      if (segments.length > 1) {
        for (let i = 0; i < segments.length; i++) {
          const seg = segments[i];
          if (!seg) continue;
          const fillBar = seg.querySelector?.('div');
          if (fillBar) {
            const transform = fillBar.style?.transform || '';
            if (transform.includes('scaleX') && !transform.includes('scaleX(0)')) {
              const nextSegment = segments[i + 1]?.querySelector?.('div');
              const nextTransform = nextSegment?.style?.transform || '';
              if (!nextSegment || nextTransform.includes('scaleX(0)') || nextTransform === '') {
                return i;
              }
            }
          }
        }
      }
    }
  }

  const progressBars =
    typeof cardContainer.querySelectorAll === 'function'
      ? Array.from(
          cardContainer.querySelectorAll<HTMLElement>(
            'header ~ div div[style*="transform"], header div[role="progressbar"], div._acnb'
          )
        )
      : [];
  if (progressBars.length > 0) {
    for (let i = 0; i < progressBars.length; i++) {
      const bar = progressBars[i];
      if (!bar) continue;
      const transform = bar.style?.transform || '';
      if (transform.includes('scaleX') && !transform.includes('scaleX(0)')) {
        const nextBar = progressBars[i + 1];
        const nextTransform = nextBar?.style?.transform || '';
        if (!nextBar || nextTransform.includes('scaleX(0)') || nextTransform === '') {
          return i;
        }
      }
    }
  }

  return 0;
}

/**
 * Resolves numeric userId for a username via unified multi-tier user resolver.
 */
async function resolveUserIdByUsername(username: string): Promise<string | null> {
  const result = await resolveInstagramUser(username);
  return result.user?.userId || null;
}

/**
 * Mengambil seluruh story pengguna secara aktif dari Web API jika cache interceptor kosong (Cold Start)
 */
export async function fetchUserStoriesOnDemand(username: string): Promise<void> {
  const cleanUsername = username.toLowerCase();
  const headers = buildIgHeaders();

  try {
    const userId = await resolveUserIdByUsername(cleanUsername);
    if (!userId) return;

    const reelsUrl = `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(userId)}`;
    let reelsData: any = null;

    try {
      const reelsRes = await fetch(reelsUrl, { headers, credentials: 'include' });
      const ct = reelsRes.headers?.get?.('content-type') || '';
      if (reelsRes.ok && (!ct || ct.toLowerCase().includes('json'))) {
        reelsData = await reelsRes.json();
      }
    } catch {}

    if (!reelsData && isExtensionContextValid()) {
      const bgRes = await safeSendMessage<{ success?: boolean; data?: any }>({
        action: 'FETCH_IG_API',
        url: reelsUrl,
      });
      if (bgRes?.success && bgRes.data) {
        reelsData = bgRes.data;
      }
    }

    if (!reelsData) return;

    const items =
      reelsData?.reels?.[userId]?.items ||
      reelsData?.reels_media?.find((r: any) => String(r.id) === userId)?.items ||
      reelsData?.reels_media?.[0]?.items ||
      [];

    if (!Array.isArray(items) || items.length === 0) return;

    const orderedStories: CachedMedia[] = [];
    items.forEach((item: any) => {
      const rawId = item?.pk || item?.id;
      const id = rawId ? String(rawId) : '';
      if (!id) return;

      const shortId = id.match(/^(\d+)_\d+$/)?.[1] || id.replace(/_user$/, '');
      const bestVideoUrl = selectBestProgressiveVideo(item);
      const bestImageUrl = bestVideoUrl ? '' : selectBestImageCandidate(item);
      const url = bestVideoUrl || bestImageUrl;
      if (!url) return;

      const ext: 'mp4' | 'jpg' = bestVideoUrl ? 'mp4' : 'jpg';
      const entry: CachedMedia = {
        id: shortId,
        url,
        ext,
        username: cleanUsername,
        kind: 'story',
        ownerId: userId,
      };
      storyMediaCache.set(id, { ...entry, id });
      if (shortId !== id) {
        storyMediaCache.set(shortId, entry);
      }
      orderedStories.push(entry);
    });

    if (orderedStories.length > 0) {
      storyReelsCache.set(`story:${cleanUsername}`, {
        key: `story:${cleanUsername}`,
        kind: 'story',
        ownerId: userId,
        username: cleanUsername,
        items: orderedStories,
      });
    }
  } catch {}
}

/**
 * Mengambil seluruh story aktif milik username tertentu secara lengkap (terisolasi dari post & highlight)
 */
export async function getAllStoriesForUser(username: string): Promise<CachedMedia[]> {
  const cleanUsername = username.toLowerCase();
  getHydratedCache();

  // 1. Cek ordered reel cache khusus story terlebih dahulu
  const orderedReel = storyReelsCache.get(`story:${cleanUsername}`);
  if (orderedReel && orderedReel.items.length > 0) {
    return deduplicateMediaItems(orderedReel.items);
  }

  // 2. Filter storyMediaCache khusus item story (tolak post, reel, dan highlight!)
  const isStoryItem = (item: CachedMedia) => {
    if (item.username.toLowerCase() !== cleanUsername) return false;
    if (item.highlightId || item.kind === 'highlight') return false;
    if (item.kind === 'post' || item.kind === 'reel') return false;
    if (item.shortcode && item.kind !== 'story') return false;
    return true;
  };

  let userItems = Array.from(storyMediaCache.values()).filter(isStoryItem);

  // 3. Jika cache masih kosong, hydrate via Web API
  if (userItems.length === 0) {
    await fetchUserStoriesOnDemand(cleanUsername);
    const hydratedReel = storyReelsCache.get(`story:${cleanUsername}`);
    if (hydratedReel && hydratedReel.items.length > 0) {
      return deduplicateMediaItems(hydratedReel.items);
    }
    getHydratedCache();
    userItems = Array.from(storyMediaCache.values()).filter(isStoryItem);
  }

  return deduplicateMediaItems(userItems);
}

/**
 * Helper deduplikasi mutlak berbasis ID unik dan URL file
 */
export function deduplicateMediaItems<T extends { id?: string; url: string }>(items: T[]): T[] {
  const uniqueList: T[] = [];
  const seenIds = new Set<string>();
  const seenUrls = new Set<string>();

  for (const item of items) {
    const rawId = item.id ? String(item.id) : '';
    const cleanId = rawId.match(/^(\d+)_\d+$/)?.[1] || rawId.replace(/_user$/, '');
    const cleanUrl = item.url ? item.url.split('?')[0] : '';

    if ((cleanId && seenIds.has(cleanId)) || (cleanUrl && seenUrls.has(cleanUrl)) || seenUrls.has(item.url)) {
      continue;
    }

    if (cleanId) seenIds.add(cleanId);
    if (cleanUrl) seenUrls.add(cleanUrl);
    if (item.url) seenUrls.add(item.url);
    uniqueList.push(item);
  }

  return uniqueList;
}

export interface HighlightContext {
  isHighlight: boolean;
  highlightId: string | null;
  username: string;
}

/**
 * Mendapatkan konteks Story reguler atau Sorotan (Highlight ID & Username pemilik)
 */
export function getStoryOrHighlightContext(cardContainer?: HTMLElement): HighlightContext {
  const path = typeof window !== 'undefined' && window.location ? window.location.pathname : '';
  const isHighlight = path.includes('/stories/highlights/');

  let highlightId: string | null = null;
  let username = 'instagram_user';

  if (isHighlight) {
    const match = path.match(/\/stories\/highlights\/([A-Za-z0-9_-]+)/);
    highlightId = match && match[1] ? match[1] : null;

    const card =
      cardContainer ||
      (typeof document !== 'undefined' && typeof document.querySelector === 'function'
        ? document.querySelector<HTMLElement>('section, div[role="dialog"]') || undefined
        : undefined);

    const headerAnchor = card?.querySelector?.<HTMLAnchorElement>('header a[role="link"], header a');
    const headerHref = headerAnchor?.getAttribute?.('href') || '';
    const userFromHref = headerHref.replace(/^\/+|\/+$/g, '').split('?')[0];

    if (
      userFromHref &&
      !userFromHref.includes('/') &&
      userFromHref !== 'stories' &&
      userFromHref !== 'highlights'
    ) {
      username = userFromHref;
    } else {
      const input = card?.querySelector?.<HTMLInputElement | HTMLTextAreaElement>(
        'input[placeholder*="Reply to"], input[placeholder*="Balas ke"], textarea[placeholder*="Reply to"], textarea[placeholder*="Balas ke"]'
      );
      const placeholder = input?.getAttribute?.('placeholder') || '';
      const replyMatch = placeholder.match(/(?:Reply to|Balas ke)\s+([A-Za-z0-9._]+)/i);
      if (replyMatch && replyMatch[1]) {
        username = replyMatch[1].replace(/\.+$/, '').trim();
      } else {
        const headerTitle = card?.querySelector?.<HTMLElement>('header span a, header h2, header h1');
        const headerText = headerTitle?.textContent?.trim();
        if (headerText && !headerText.includes(' ') && /^[A-Za-z0-9._]+$/.test(headerText)) {
          username = headerText;
        } else if (highlightId) {
          const orderedHl = storyReelsCache.get(`highlight:${highlightId}`);
          if (orderedHl?.username && orderedHl.username !== 'instagram_user') {
            username = orderedHl.username;
          } else {
            const cache = getHydratedCache();
            for (const item of cache.values()) {
              if (item.highlightId === highlightId && item.username && item.username !== 'instagram_user') {
                username = item.username;
                break;
              }
            }
          }
        }
      }
    }
  } else {
    const pathParts = path.split('/').filter(Boolean);
    const storyIdx = pathParts.indexOf('stories');
    if (storyIdx !== -1 && pathParts[storyIdx + 1]) {
      username = pathParts[storyIdx + 1]!;
    }
  }

  return { isHighlight, highlightId, username: username.toLowerCase() };
}

/**
 * Mengambil seluruh media di dalam Sorotan (Highlight) tertentu secara presisi tanpa duplikasi
 */
export async function getAllHighlightMedia(
  highlightId: string,
  username: string
): Promise<CachedMedia[]> {
  const cache = getHydratedCache();
  const cleanUser = username.toLowerCase();

  // 0. Cek ordered highlight cache
  const orderedReel = storyReelsCache.get(`highlight:${highlightId}`);
  if (orderedReel && orderedReel.items.length > 0) {
    return deduplicateMediaItems(orderedReel.items);
  }

  // 1. Cek cache memori lokal
  const cachedItems = Array.from(cache.values()).filter(
    (item) =>
      item.highlightId === highlightId &&
      (cleanUser !== 'instagram_user' ? item.username.toLowerCase() === cleanUser : true)
  );

  if (cachedItems.length > 0) {
    return deduplicateMediaItems(cachedItems);
  }

  // 2. Fetch On-Demand dari Server Instagram dengan prefix highlight:
  let json: any = null;

  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      const bgRes = await new Promise<any>((resolve) => {
        chrome.runtime.sendMessage(
          { action: 'FETCH_HIGHLIGHT_MEDIA', highlightId },
          (response) => {
            if (chrome.runtime.lastError) {
              resolve(null);
            } else {
              resolve(response);
            }
          }
        );
      });
      if (bgRes?.success && bgRes.data) {
        json = bgRes.data;
      }
    } catch {}
  }

  if (!json) {
    try {
      const res = await fetch(
        `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=highlight%3A${encodeURIComponent(highlightId)}`,
        { method: 'GET', headers: buildIgHeaders(), credentials: 'include' }
      );
      if (!res.ok) return [];
      const ct = res.headers?.get?.('content-type') || '';
      if (ct && !ct.toLowerCase().includes('json')) return [];
      json = await res.json();
    } catch (err) {
      console.error('[Downplaygram] Error fetching highlight media:', err);
      return [];
    }
  }

  try {
    const reelKey = `highlight:${highlightId}`;
    const rawItems =
      json?.reels?.[reelKey]?.items ||
      json?.reels?.[highlightId]?.items ||
      json?.reels_media?.find((r: any) => r.id === reelKey || r.id === highlightId)?.items ||
      json?.reels_media?.[0]?.items ||
      [];

    const reel =
      json?.reels?.[reelKey] ||
      json?.reels?.[highlightId] ||
      json?.reels_media?.find((r: any) => r.id === reelKey || r.id === highlightId) ||
      json?.reels_media?.[0];
    const resolvedUsername = reel?.user?.username ? reel.user.username.toLowerCase() : cleanUser;
    const highlightTitle = typeof reel?.title === 'string' ? reel.title : undefined;

    const collected: CachedMedia[] = [];

    rawItems.forEach((item: any, idx: number) => {
      const fullId = String(item.pk || item.id || `${highlightId}_${idx}`);
      const rawId = fullId.match(/^(\d+)_\d+$/)?.[1] || fullId.replace(/_user$/, '');
      const bestVideo = selectBestProgressiveVideo(item);
      const bestImage = bestVideo ? '' : selectBestImageCandidate(item);
      const url = bestVideo || bestImage;
      const isVideo = Boolean(bestVideo);

      if (url) {
        const mediaObj: CachedMedia = {
          id: rawId,
          url,
          ext: isVideo ? 'mp4' : 'jpg',
          username: resolvedUsername,
          highlightId,
          highlightTitle,
          kind: 'highlight',
        };
        storyMediaCache.set(rawId, mediaObj);
        collected.push(mediaObj);
      }
    });

    const deduped = deduplicateMediaItems(collected);
    if (deduped.length > 0) {
      storyReelsCache.set(reelKey, {
        key: reelKey,
        kind: 'highlight',
        username: resolvedUsername,
        highlightId,
        highlightTitle,
        items: deduped,
      });
    }
    return deduped;
  } catch (err) {
    console.error('[Downplaygram] Error parsing highlight media:', err);
    return [];
  }
}

/**
 * Attempts to match the active centered media element in a story/highlight card
 * against an ordered list of cached items using CDN URL fingerprinting.
 */
function findActiveSlideIndexByMediaFingerprint(
  cardContainer: HTMLElement | undefined,
  items: CachedMedia[]
): number {
  if (!cardContainer || typeof cardContainer.querySelectorAll !== 'function' || items.length <= 1) {
    return -1;
  }

  const innerW = typeof window !== 'undefined' ? window.innerWidth : 1000;
  const centerX = innerW / 2;
  const imgs = Array.from(cardContainer.querySelectorAll<HTMLImageElement>('img')).filter((img) => {
    if (img.closest?.('header') || img.closest?.('button')) return false;
    const r = typeof img.getBoundingClientRect === 'function' ? img.getBoundingClientRect() : null;
    if (!r || !r.width) return true;
    return r.left <= centerX + 100 && r.right >= centerX - 100 && r.width > 180;
  });

  for (const img of imgs) {
    const src = img.currentSrc || img.src || img.getAttribute?.('src') || '';
    if (!src || src.startsWith('blob:')) continue;
    const fp = extractMediaFingerprint(src);
    if (!fp) continue;
    const idx = items.findIndex((it) => {
      const itemFp = extractMediaFingerprint(it.url);
      return (itemFp && itemFp === fp) || it.url.includes(fp);
    });
    if (idx !== -1) return idx;
  }

  return -1;
}

function resolveSlideIndexFromCard(cardContainer: HTMLElement | undefined, items: CachedMedia[]): number {
  // 1. Fingerprint match on visible centered image/poster
  const fpIdx = findActiveSlideIndexByMediaFingerprint(cardContainer, items);
  if (fpIdx !== -1) return fpIdx;

  // 2. Progress bar DOM inspection
  if (cardContainer && typeof cardContainer.querySelectorAll === 'function') {
    const progressSegments = Array.from(
      cardContainer.querySelectorAll(
        'header ~ div div[style*="transform"], header div[role="progressbar"], div._acnb, div[role="tablist"] > *'
      )
    );
    if (progressSegments.length > 1) {
      const foundIdx = progressSegments.findIndex((seg: any) => {
        const tr = seg.style?.transform || '';
        return tr.includes('scaleX') && !tr.includes('scaleX(0)');
      });
      if (foundIdx !== -1) return foundIdx;
    }
    return getActiveStorySlideIndex(cardContainer);
  }

  return 0;
}

/**
 * Ekstraksi media story atau sorotan yang 100% terkunci pada kartu aktif di tengah layar.
 */
export async function extractActiveStoryMediaStrict(
  triggerBtn?: HTMLElement
): Promise<CachedMedia | null> {
  const cache = getHydratedCache();

  const cardContainer = triggerBtn
    ? triggerBtn.closest?.<HTMLElement>('section') ||
      triggerBtn.closest?.<HTMLElement>('div[role="dialog"]') ||
      triggerBtn.closest?.<HTMLElement>('div[tabindex="-1"]') ||
      triggerBtn.parentElement?.closest?.<HTMLElement>('section, div[role="dialog"]')
    : typeof document !== 'undefined' && typeof document.querySelector === 'function'
      ? document.querySelector<HTMLElement>('section, div[role="dialog"]') || undefined
      : undefined;

  const context = getStoryOrHighlightContext(cardContainer || undefined);
  const activeUsername = context.username;

  if (!context.isHighlight) {
    const pathname = typeof window !== 'undefined' && window.location ? window.location.pathname : '';
    const pathParts = pathname.split('/').filter(Boolean);
    const storyIdx = pathParts.indexOf('stories');
    if (storyIdx === -1 || !pathParts[storyIdx + 1]) {
      return null;
    }
  }

  // JIKA SOROTAN (HIGHLIGHTS):
  if (context.isHighlight && context.highlightId) {
    let highlightItems = await getAllHighlightMedia(context.highlightId, activeUsername);

    if (highlightItems.length > 0) {
      const activeIdx = resolveSlideIndexFromCard(cardContainer || undefined, highlightItems);
      const item =
        activeIdx >= 0 && activeIdx < highlightItems.length && highlightItems[activeIdx]
          ? highlightItems[activeIdx]
          : highlightItems[0];
      if (item) return item;
    }
  } else {
    // JIKA STORY REGULER:
    const pathname = typeof window !== 'undefined' && window.location ? window.location.pathname : '';
    const pathParts = pathname.split('/').filter(Boolean);
    const storyIdx = pathParts.indexOf('stories');
    const urlMediaId =
      pathParts[storyIdx + 2] && /^\d+$/.test(pathParts[storyIdx + 2]!) ? pathParts[storyIdx + 2]! : null;

    // PRIORITAS 1: Cocokkan langsung Media ID dari URL
    if (urlMediaId && cache.has(urlMediaId)) {
      const item = cache.get(urlMediaId)!;
      if (item.username.toLowerCase() === activeUsername && item.kind !== 'post' && item.kind !== 'reel') {
        return item;
      }
    }

    // PRIORITAS 2: Ambil seluruh story terurut milik activeUsername
    const userItems = await getAllStoriesForUser(activeUsername);
    if (userItems.length > 0) {
      const activeIdx = resolveSlideIndexFromCard(cardContainer || undefined, userItems);
      const item =
        activeIdx >= 0 && activeIdx < userItems.length && userItems[activeIdx]
          ? userItems[activeIdx]
          : userItems[0];
      if (item) return item;
    }
  }

  // PRIORITAS 3: DOM Sniffing Langsung di tengah layar
  const innerW = typeof window !== 'undefined' ? window.innerWidth : 1000;
  const centerX = innerW / 2;
  const tolerance = 80;

  const searchScope: Document | HTMLElement | null =
    cardContainer && typeof cardContainer.querySelectorAll === 'function'
      ? cardContainer
      : typeof document !== 'undefined' && typeof document.querySelectorAll === 'function'
        ? document
        : null;

  if (searchScope && typeof searchScope.querySelectorAll === 'function') {
    let allVideos = Array.from(searchScope.querySelectorAll<HTMLVideoElement>('video'));
    if (
      allVideos.length === 0 &&
      typeof document !== 'undefined' &&
      typeof document.querySelectorAll === 'function' &&
      searchScope !== document
    ) {
      allVideos = Array.from(document.querySelectorAll<HTMLVideoElement>('video'));
    }

    const activeVideo = allVideos.find((v) => {
      const r =
        typeof v.getBoundingClientRect === 'function'
          ? v.getBoundingClientRect()
          : { left: 0, right: 0, width: 0, height: 0 };
      const left = r.left !== undefined ? r.left : centerX - (r.width || 0) / 2;
      const right = r.right !== undefined ? r.right : centerX + (r.width || 0) / 2;
      return (
        left <= centerX + tolerance &&
        right >= centerX - tolerance &&
        (r.width || 0) > 200 &&
        (r.height || 0) > 200
      );
    });

    if (activeVideo) {
      const src = activeVideo.currentSrc || activeVideo.src || activeVideo.querySelector?.('source')?.src;
      if (src && !src.startsWith('blob:') && !isDashChunk(src)) {
        return { id: 'dom_video', url: src, ext: 'mp4', username: activeUsername };
      }
      // Fallback: video is blob MSE, check background webRequest sniffed progressive stream
      const bgVideoUrl = await getBackgroundSniffedVideoUrl();
      if (bgVideoUrl) {
        return { id: 'bg_video', url: bgVideoUrl, ext: 'mp4', username: activeUsername };
      }
    }

    let allImages = Array.from(searchScope.querySelectorAll<HTMLImageElement>('img'));
    if (
      allImages.length === 0 &&
      typeof document !== 'undefined' &&
      typeof document.querySelectorAll === 'function' &&
      searchScope !== document
    ) {
      allImages = Array.from(document.querySelectorAll<HTMLImageElement>('img'));
    }

    const validImages = allImages.filter((img) => {
      if (img.closest && (img.closest('header') || img.closest('button'))) return false;
      const r =
        typeof img.getBoundingClientRect === 'function'
          ? img.getBoundingClientRect()
          : { left: 0, right: 0, width: 0, height: 0 };
      const left = r.left !== undefined ? r.left : centerX - (r.width || 0) / 2;
      const right = r.right !== undefined ? r.right : centerX + (r.width || 0) / 2;
      const isAtCenter = left <= centerX + tolerance && right >= centerX - tolerance;
      const isStorySize =
        ((r.width || 0) > 200 && (r.height || 0) > 300) ||
        ((img.naturalWidth || 0) > 500 && (img.naturalHeight || 0) > 500);
      return isAtCenter && isStorySize;
    });

    if (validImages.length > 0) {
      validImages.sort((a, b) => {
        const rectA =
          typeof a.getBoundingClientRect === 'function' ? a.getBoundingClientRect() : { width: 0, height: 0 };
        const rectB =
          typeof b.getBoundingClientRect === 'function' ? b.getBoundingClientRect() : { width: 0, height: 0 };
        const areaA = (a.clientWidth || rectA.width || 0) * (a.clientHeight || rectA.height || 0);
        const areaB = (b.clientWidth || rectB.width || 0) * (b.clientHeight || rectB.height || 0);
        return areaB - areaA;
      });
      const activeImg = validImages[0];
      if (activeImg) {
        const imgSrc = extractImageUrl(activeImg);
        if (imgSrc && !imgSrc.startsWith('blob:')) {
          return { id: 'dom_photo', url: imgSrc, ext: 'jpg', username: activeUsername };
        }
      }
    }
  }

  return null;
}

/**
 * Ekstraksi media story aktif (Mendukung pendelegasian ke extractActiveStoryMediaStrict)
 */
export async function extractCurrentStoryMedia(
  triggerBtn?: HTMLElement
): Promise<StoryMediaResult | null> {
  const strictResult = await extractActiveStoryMediaStrict(triggerBtn);
  if (strictResult) {
    return {
      url: strictResult.url,
      ext: strictResult.ext,
      username: strictResult.username,
    };
  }
  return null;
}

/**
 * Mengekstrak shortcode postingan/reel langsung dari DOM kartu postingan (article atau dialog)
 */
export function extractShortcodeFromPostElement(postElement: HTMLElement): string | null {
  if (postElement && typeof postElement.querySelectorAll === 'function') {
    const permalinks = Array.from(
      postElement.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]')
    );

    for (const link of permalinks) {
      const href = link.getAttribute?.('href') || '';
      const match = href.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
      if (match && match[1]) {
        return match[1];
      }
    }
  }

  const pathname = typeof window !== 'undefined' && window.location ? window.location.pathname : '';
  const pathMatch = pathname.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
  return pathMatch && pathMatch[1] ? pathMatch[1] : null;
}

/**
 * Ekstraksi media Feed (Video atau Foto) menggunakan shortcode dari kartu article
 */
export async function extractFeedMedia(
  postElement: HTMLElement
): Promise<{ url: string; ext: 'mp4' | 'jpg'; username: string } | null> {
  getHydratedCache();
  const username = extractUsernameFromPostElement(postElement, 'instagram_user');
  const shortcode = extractShortcodeFromPostElement(postElement);

  if (shortcode && storyMediaCache.has(shortcode)) {
    const cached = storyMediaCache.get(shortcode);
    if (cached?.url) {
      return {
        url: cached.url,
        ext: cached.ext,
        username: cached.username || username,
      };
    }
  }

  if (shortcode && postMediaCache.has(shortcode)) {
    const cachedPost = postMediaCache.get(shortcode);
    const first = cachedPost?.items?.[0];
    if (first?.url) {
      return {
        url: first.url,
        ext: first.ext,
        username: cachedPost?.username || username,
      };
    }
  }

  const video = postElement.querySelector?.<HTMLVideoElement>('video');
  if (video) {
    const directSrc = video.currentSrc || video.src || video.querySelector?.('source')?.src;
    if (directSrc && !directSrc.startsWith('blob:') && !isDashChunk(directSrc)) {
      return { url: directSrc, ext: 'mp4', username };
    }
  }

  const images =
    typeof postElement.querySelectorAll === 'function'
      ? Array.from(postElement.querySelectorAll<HTMLImageElement>('img')).filter((img) => {
          if (img.closest?.('header') || img.closest?.('button')) return false;
          const rect = img.getBoundingClientRect();
          return rect.width > 250 && rect.height > 250;
        })
      : [];

  if (images.length > 0) {
    images.sort((a, b) => b.clientWidth * b.clientHeight - a.clientWidth * a.clientHeight);
    const activeImg = images[0];
    if (activeImg) {
      const imgSrc = extractImageUrl(activeImg);
      if (imgSrc && !imgSrc.startsWith('blob:')) {
        return { url: imgSrc, ext: 'jpg', username };
      }
    }
  }

  return null;
}

/**
 * Ekstraksi media Reels aktif menggunakan cache GraphQL/Clips, API fallback, DOM, dan background stream sniffer.
 */
export async function extractCurrentReelMedia(
  triggerElement?: HTMLElement
): Promise<{ url: string; ext: 'mp4'; username: string; shortcode?: string } | null> {
  getHydratedCache();

  let shortcode = '';
  const container =
    triggerElement?.closest?.<HTMLElement>('article, div[role="dialog"], div[role="presentation"]') ||
    triggerElement;

  if (container) {
    shortcode = extractShortcodeFromPostElement(container) || '';
  }

  if (!shortcode) {
    const pathname = typeof window !== 'undefined' && window.location ? window.location.pathname : '';
    const pathParts = pathname.split('/').filter(Boolean);
    const reelIdx = pathParts.findIndex((p) => p === 'reel' || p === 'reels' || p === 'p');
    const matchedPart = reelIdx !== -1 ? pathParts[reelIdx + 1] : undefined;
    shortcode = matchedPart || '';
  }

  // 1. Check storyMediaCache & postMediaCache by shortcode
  if (shortcode && storyMediaCache.has(shortcode)) {
    const cached = storyMediaCache.get(shortcode);
    if (cached && cached.ext === 'mp4') {
      return { url: cached.url, ext: 'mp4', username: cached.username, shortcode };
    }
  }

  if (shortcode && postMediaCache.has(shortcode)) {
    const postData = postMediaCache.get(shortcode);
    const videoItem = postData?.items?.find((it) => it.ext === 'mp4');
    if (videoItem?.url) {
      return { url: videoItem.url, ext: 'mp4', username: postData!.username, shortcode };
    }
  }

  // 2. Fallback: fetch from Instagram API via shortcode
  if (shortcode) {
    const fetched = await fetchAllMediaFromPostLink(shortcode);
    const videoItem = fetched?.items?.find((it) => it.ext === 'mp4');
    if (videoItem?.url && fetched) {
      return { url: videoItem.url, ext: 'mp4', username: fetched.username, shortcode };
    }
  }

  // 3. Fallback: Direct non-blob <video> element in DOM
  const reelContainer =
    triggerElement?.closest?.<HTMLElement>('article, div[role="dialog"], div[role="presentation"]') ||
    (typeof document !== 'undefined' ? document.body : null);
  const video = reelContainer?.querySelector?.<HTMLVideoElement>('video');
  const cleanUsername = reelContainer
    ? extractUsernameFromPostElement(reelContainer, 'instagram_reel')
    : 'instagram_reel';

  if (video) {
    const directSrc = video.currentSrc || video.src || video.querySelector?.('source')?.src;
    if (directSrc && !directSrc.startsWith('blob:') && !isDashChunk(directSrc)) {
      return { url: directSrc, ext: 'mp4', username: cleanUsername, shortcode: shortcode || undefined };
    }

    // 4. Fallback: Background webRequest sniffed progressive MP4 stream (for MSE blob videos)
    const bgVideoUrl = await getBackgroundSniffedVideoUrl();
    if (bgVideoUrl) {
      return { url: bgVideoUrl, ext: 'mp4', username: cleanUsername, shortcode: shortcode || undefined };
    }
  }

  return null;
}

/**
 * Mengambil data media postingan (mendukung single & carousel)
 */
export function getPostData(postElement: HTMLElement): CachedPostData | null {
  getHydratedCache();
  const shortcode = extractShortcodeFromPostElement(postElement);
  if (shortcode && postMediaCache.has(shortcode)) {
    return postMediaCache.get(shortcode)!;
  }

  const dotsContainer =
    typeof postElement.querySelector === 'function'
      ? postElement.querySelector('div[role="tablist"], div._acnb')
      : null;
  const slideElements =
    typeof postElement.querySelectorAll === 'function'
      ? Array.from(
          postElement.querySelectorAll<HTMLElement>(
            'ul li div._aagv, ul li div[role="presentation"], ul li img, ul li'
          )
        )
      : [];

  if (dotsContainer || slideElements.length > 1) {
    const username = extractUsernameFromPostElement(postElement, 'instagram_user');
    const fallbackCode = shortcode || `post_${Date.now()}`;

    const items: CarouselItem[] = [];
    const seenUrls = new Set<string>();

    slideElements.forEach((el) => {
      const img = el.tagName === 'IMG' ? (el as HTMLImageElement) : el.querySelector?.('img');
      const video = el.tagName === 'VIDEO' ? (el as HTMLVideoElement) : el.querySelector?.('video');

      if (video) {
        const vSrc = video.currentSrc || video.src || video.querySelector?.('source')?.src;
        if (vSrc && !vSrc.startsWith('blob:') && !isDashChunk(vSrc) && !seenUrls.has(vSrc)) {
          seenUrls.add(vSrc);
          items.push({ url: vSrc, ext: 'mp4', index: items.length });
        }
      } else if (img) {
        const iSrc = extractImageUrl(img);
        if (iSrc && !iSrc.startsWith('blob:') && !seenUrls.has(iSrc)) {
          seenUrls.add(iSrc);
          items.push({ url: iSrc, ext: 'jpg', index: items.length });
        }
      }
    });

    if (items.length > 1) {
      return {
        shortcode: fallbackCode,
        username,
        isCarousel: true,
        items,
      };
    }
  }

  return null;
}

/**
 * Menghitung indeks slide aktif dan total slide secara presisi (0-indexed murni)
 */
export function getRealSlideCounts(
  postElement: HTMLElement,
  postData: CachedPostData | null
): { activeIndex: number; totalSlides: number } {
  const uls =
    typeof postElement.querySelectorAll === 'function'
      ? Array.from(postElement.querySelectorAll<HTMLUListElement>('ul'))
      : [];
  const carouselUl = uls.find((ul) => {
    const lis = Array.from(ul.children).filter((c) => c.tagName === 'LI');
    return (
      lis.length > 1 &&
      lis.some(
        (li) =>
          li.querySelector?.('img') ||
          li.querySelector?.('video') ||
          li.querySelector?.('img, video')
      )
    );
  });

  if (carouselUl && typeof postElement.getBoundingClientRect === 'function') {
    const slides = Array.from(carouselUl.children).filter((c) => c.tagName === 'LI') as HTMLElement[];
    const totalSlides = slides.length;
    const postRect = postElement.getBoundingClientRect();
    const centerX = postRect.left + postRect.width / 2;

    for (let i = 0; i < slides.length; i++) {
      const slide = slides[i];
      if (!slide || typeof slide.getBoundingClientRect !== 'function') continue;
      const r = slide.getBoundingClientRect();
      if (r.left <= centerX && r.right >= centerX) {
        return { activeIndex: i, totalSlides };
      }
    }
  } else if (
    typeof postElement.querySelectorAll === 'function' &&
    typeof postElement.getBoundingClientRect === 'function'
  ) {
    const slideItems = Array.from(
      postElement.querySelectorAll<HTMLElement>('ul li, div[role="presentation"] > div > ul > li')
    );
    if (slideItems.length > 1) {
      const postRect = postElement.getBoundingClientRect();
      const centerX = postRect.left + postRect.width / 2;
      for (let i = 0; i < slideItems.length; i++) {
        const item = slideItems[i];
        if (item && typeof item.getBoundingClientRect === 'function') {
          const r = item.getBoundingClientRect();
          if (r.left <= centerX && r.right >= centerX) {
            return { activeIndex: i, totalSlides: slideItems.length };
          }
        }
      }
    }
  }

  const dotsContainer =
    typeof postElement.querySelector === 'function'
      ? postElement.querySelector('div._acnb, div[role="tablist"]')
      : null;

  let dots: HTMLElement[] = [];
  if (dotsContainer && dotsContainer.children) {
    dots = Array.from(dotsContainer.children) as HTMLElement[];
  } else if (typeof postElement.querySelectorAll === 'function') {
    dots = Array.from(
      postElement.querySelectorAll<HTMLElement>('div._acnb, div[role="tablist"] > *')
    );
  }

  if (dots.length > 0) {
    const totalSlides = Math.max(dots.length, postData?.items?.length || 1);

    const activeDotIdx = dots.findIndex((dot) => {
      const target = (dot.firstElementChild as HTMLElement) || dot;
      const style =
        typeof window !== 'undefined' && typeof window.getComputedStyle === 'function'
          ? window.getComputedStyle(target)
          : null;
      const bg = style?.backgroundColor || '';
      const opacity = parseFloat(style?.opacity || '1');
      const className = dot.className || '';

      return (
        dot.getAttribute('aria-selected') === 'true' ||
        dot.getAttribute('aria-current') === 'true' ||
        (typeof className === 'string' && (className.includes('active') || className.includes('_acnc'))) ||
        dot.classList?.contains('active') ||
        bg.includes('0, 149, 246') ||
        (bg.includes('255, 255, 255') && opacity > 0.8)
      );
    });

    if (activeDotIdx !== -1) {
      return { activeIndex: activeDotIdx, totalSlides };
    }
  }

  const fallbackTotal = postData?.items?.length || 1;
  return { activeIndex: 0, totalSlides: fallbackTotal };
}

/**
 * Mendapatkan indeks slide aktif pada carousel berdasarkan kalkulasi track geometri atau dots
 */
export function getActiveCarouselIndex(postElement: HTMLElement): number {
  return getRealSlideCounts(postElement, null).activeIndex;
}

/**
 * Mengekstrak media slide aktif langsung dari DOM jika belum tercatat di memory cache
 */
export function extractActiveSlideFromDOM(postElement: HTMLElement): CarouselItem | null {
  const postRect = postElement.getBoundingClientRect();
  const centerX = postRect.left + postRect.width / 2;

  const uls = Array.from(postElement.querySelectorAll<HTMLUListElement>('ul'));
  const carouselUl = uls.find((ul) => {
    const lis = Array.from(ul.children).filter((c) => c.tagName === 'LI');
    return (
      lis.length > 1 &&
      lis.some(
        (li) =>
          li.querySelector?.('img') ||
          li.querySelector?.('video') ||
          li.querySelector?.('img, video')
      )
    );
  });

  if (carouselUl) {
    const slides = Array.from(carouselUl.children).filter((c) => c.tagName === 'LI') as HTMLElement[];
    for (let i = 0; i < slides.length; i++) {
      const slide = slides[i];
      if (!slide) continue;
      const r = slide.getBoundingClientRect();
      if (r.left <= centerX && r.right >= centerX) {
        const video = slide.querySelector<HTMLVideoElement>('video');
        if (video) {
          const src = video.currentSrc || video.src;
          if (src && !src.startsWith('blob:') && !isDashChunk(src)) {
            return { url: src, ext: 'mp4', index: i };
          }
        }
        const img = slide.querySelector<HTMLImageElement>('img');
        if (img) {
          const src = extractImageUrl(img);
          if (src && !src.startsWith('blob:')) {
            return { url: src, ext: 'jpg', index: i };
          }
        }
      }
    }
  }

  const videos = Array.from(postElement.querySelectorAll<HTMLVideoElement>('video'));
  for (const v of videos) {
    const r = v.getBoundingClientRect();
    if (r.left <= centerX && r.right >= centerX) {
      const src = v.currentSrc || v.src;
      if (src && !src.startsWith('blob:') && !isDashChunk(src)) {
        return { url: src, ext: 'mp4', index: 0 };
      }
    }
  }

  const images = Array.from(postElement.querySelectorAll<HTMLImageElement>('img')).filter((img) => {
    if (img.closest?.('header') || img.closest?.('button')) return false;
    const r = img.getBoundingClientRect();
    return r.width > 250 && r.height > 250;
  });

  for (const img of images) {
    const r = img.getBoundingClientRect();
    if (r.left <= centerX && r.right >= centerX) {
      const src = extractImageUrl(img);
      if (src && !src.startsWith('blob:')) {
        return { url: src, ext: 'jpg', index: 0 };
      }
    }
  }

  return null;
}

/**
 * Mengambil nama file atau hash unik dari URL CDN Instagram untuk pencocokan presisi
 */
export function extractMediaFingerprint(url: string): string {
  try {
    const cleanUrl = url.split('?')[0] || '';
    const segments = cleanUrl.split('/');
    const filename = segments[segments.length - 1] || '';
    const match = filename.match(/([0-9]+_[0-9]+_[0-9]+)/);
    return match && match[1] ? match[1] : filename;
  } catch {
    return url;
  }
}

/**
 * Mengambil data blueprint 100% lengkap dari seluruh slide carousel via shortcode
 */
export async function getOrFetchFullCarouselData(
  postElement: HTMLElement
): Promise<CachedPostData | null> {
  getHydratedCache();
  const shortcode = extractShortcodeFromPostElement(postElement);
  if (!shortcode) return getPostData(postElement);

  const cached = postMediaCache.get(shortcode);
  if (cached && cached.items.length > 0) {
    return cached;
  }

  const apiData = await fetchAllMediaFromPostLink(shortcode);
  if (apiData && apiData.items.length > 0) {
    const mapped: CachedPostData = {
      shortcode,
      username: apiData.username,
      isCarousel: apiData.items.length > 1,
      items: apiData.items.map((it, idx) => ({
        url: it.url,
        ext: it.ext,
        index: idx,
      })),
    };
    postMediaCache.set(shortcode, mapped);
    return mapped;
  }

  // Legacy ?__a=1&__d=dis fallback
  try {
    const res = await fetch(`https://www.instagram.com/p/${shortcode}/?__a=1&__d=dis`, {
      headers: buildIgHeaders(),
      credentials: 'include',
    });

    if (res.ok) {
      const data = await res.json();
      const item = data?.items?.[0] || data?.graphql?.shortcode_media;

      if (item) {
        const username = item.user?.username || item.owner?.username || 'instagram_user';
        const rawChildren = item.carousel_media || item.edge_sidecar_to_children?.edges;

        if (Array.isArray(rawChildren) && rawChildren.length > 0) {
          const items: CarouselItem[] = rawChildren.map((child: any, idx: number) => {
            const node = child.node || child;
            const vUrl = (node.is_video || node.video_versions || node.video_url) ? selectBestProgressiveVideo(node) : '';
            const url = vUrl || selectBestImageCandidate(node);
            return {
              url,
              ext: vUrl ? 'mp4' : 'jpg',
              index: idx,
            };
          });

          const completeData: CachedPostData = {
            shortcode,
            username,
            isCarousel: items.length > 1,
            items,
          };

          postMediaCache.set(shortcode, completeData);
          return completeData;
        } else {
          const vUrl = (item.is_video || item.video_versions || item.video_url) ? selectBestProgressiveVideo(item) : '';
          const url = vUrl || selectBestImageCandidate(item);

          if (url) {
            const singleData: CachedPostData = {
              shortcode,
              username,
              isCarousel: false,
              items: [{ url, ext: vUrl ? 'mp4' : 'jpg', index: 0 }],
            };
            postMediaCache.set(shortcode, singleData);
            return singleData;
          }
        }
      }
    }
  } catch (e) {
    console.warn('[Downplaygram] Gagal hidrasi penuh via shortcode API:', e);
  }

  return cached || getPostData(postElement) || null;
}

/**
 * Menentukan indeks slide yang sedang dilihat user secara presisi (100% akurat)
 */
export function getPreciseActiveSlideIndex(
  postElement: HTMLElement,
  fullItems: CarouselItem[]
): number {
  if (!fullItems || fullItems.length <= 1) return 0;

  if (typeof postElement.getBoundingClientRect === 'function') {
    const postRect = postElement.getBoundingClientRect();
    const centerX = postRect.left + postRect.width / 2;

    const visibleMediaElements = Array.from(
      postElement.querySelectorAll<HTMLImageElement | HTMLVideoElement>('img, video')
    ).filter((el) => {
      if (el.closest?.('header') || el.closest?.('button')) return false;
      const r = el.getBoundingClientRect();
      return r.left <= centerX && r.right >= centerX && (r.width > 200 || r.width === undefined);
    });

    for (const el of visibleMediaElements) {
      const imgEl = el as HTMLImageElement;
      const activeSrc = imgEl.currentSrc || el.src || imgEl.getAttribute?.('src') || '';
      if (!activeSrc) continue;

      const activePrint = extractMediaFingerprint(activeSrc);

      const matchIdx = fullItems.findIndex((item) => {
        const itemPrint = extractMediaFingerprint(item.url);
        return (
          (activePrint && (item.url.includes(activePrint) || activeSrc.includes(itemPrint))) ||
          (itemPrint && activeSrc.includes(itemPrint))
        );
      });

      if (matchIdx !== -1) {
        return matchIdx;
      }
    }
  }

  return getRealSlideCounts(postElement, null).activeIndex || 0;
}

export interface ExtractedMediaItem {
  url: string;
  ext: 'mp4' | 'jpg';
  index: number;
}

/**
 * Mengonversi shortcode Instagram (alfanumerik) menjadi Media ID numerik (BigInt)
 */
export function shortcodeToMediaId(shortcode: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let mediaId = BigInt(0);

  for (let i = 0; i < shortcode.length; i++) {
    const char = shortcode[i];
    if (!char) continue;
    const index = alphabet.indexOf(char);
    if (index === -1) continue;
    mediaId = mediaId * BigInt(64) + BigInt(index);
  }

  return mediaId.toString();
}

/**
 * Ekstraksi shortcode postingan yang 100% akurat via elemen <time> (Permalink Resmi)
 */
export function extractPostShortcode(postElement: HTMLElement): string | null {
  const timeAnchor = postElement.querySelector?.('time')?.closest?.<HTMLAnchorElement>('a');
  if (timeAnchor) {
    const href = timeAnchor.getAttribute?.('href') || '';
    const match = href.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
    if (match && match[1]) return match[1];
  }

  const allLinks =
    typeof postElement.querySelectorAll === 'function'
      ? Array.from(postElement.querySelectorAll<HTMLAnchorElement>('a[href*="/p/"], a[href*="/reel/"], a[href*="/reels/"]'))
      : [];
  for (const link of allLinks) {
    const href = link.getAttribute?.('href') || '';
    const match = href.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
    if (match && match[1]) return match[1];
  }

  const pathname = typeof window !== 'undefined' && window.location ? window.location.pathname : '';
  const urlMatch = pathname.match(/\/(?:p|reel|reels)\/([A-Za-z0-9_-]+)/);
  return urlMatch && urlMatch[1] ? urlMatch[1] : null;
}

function parseMediaInfoItem(item: any): { username: string; items: ExtractedMediaItem[] } | null {
  if (!item || typeof item !== 'object') return null;

  const username = item.user?.username || item.owner?.username || 'instagram_user';
  const rawCarousel = item.carousel_media || item.edge_sidecar_to_children?.edges;

  if (Array.isArray(rawCarousel) && rawCarousel.length > 0) {
    const items: ExtractedMediaItem[] = rawCarousel
      .map((rawChild: any, idx: number) => {
        const child = rawChild.node || rawChild;
        const isVideo = child.media_type === 2 || child.is_video === true || Boolean(child.video_versions || child.video_url);
        const url = isVideo ? selectBestProgressiveVideo(child) : selectBestImageCandidate(child);

        return {
          url,
          ext: (isVideo ? 'mp4' : 'jpg') as 'mp4' | 'jpg',
          index: idx + 1,
        };
      })
      .filter((it) => Boolean(it.url));

    return items.length > 0 ? { username, items } : null;
  }

  const isVideo = item.media_type === 2 || item.is_video === true || Boolean(item.video_versions || item.video_url);
  const singleUrl = isVideo ? selectBestProgressiveVideo(item) : selectBestImageCandidate(item);

  if (!singleUrl) return null;

  return {
    username,
    items: [{ url: singleUrl, ext: isVideo ? 'mp4' : 'jpg', index: 1 }],
  };
}

/**
 * Mengambil seluruh daftar slide media secara lengkap dari API internal resmi Instagram
 */
export async function fetchAllMediaFromPostLink(
  shortcode: string
): Promise<{ username: string; items: ExtractedMediaItem[] } | null> {
  try {
    const mediaId = shortcodeToMediaId(shortcode);
    if (!mediaId || mediaId === '0') {
      console.warn('[Downplaygram] Gagal mengonversi shortcode ke Media ID:', shortcode);
      return null;
    }

    const headers = buildIgHeaders();
    const infoUrl = `https://www.instagram.com/api/v1/media/${mediaId}/info/`;

    // 1. Primary: REST /api/v1/media/{mediaId}/info/ with credentials: 'include'
    try {
      const res = await fetch(infoUrl, {
        method: 'GET',
        headers,
        credentials: 'include',
      });

      const contentType = res.headers?.get?.('content-type') || '';
      if (res.ok && (!contentType || contentType.toLowerCase().includes('json'))) {
        const data = await res.json();
        const parsed = parseMediaInfoItem(data?.items?.[0]);
        if (parsed) return parsed;
      } else {
        console.warn('[Downplaygram] API info merespons dengan status:', res.status, contentType);
      }
    } catch (err) {
      console.warn('[Downplaygram] Primary media info fetch error:', err);
    }

    // 2. Fallback: GraphQL shortcode query (handles private/branded shortcodes or REST 400/404)
    try {
      const gqlUrl = `https://www.instagram.com/graphql/query/?query_hash=b3055c01b4b222b8a47dc12b090e4e64&variables=${encodeURIComponent(
        JSON.stringify({ shortcode })
      )}`;
      const gqlRes = await fetch(gqlUrl, {
        method: 'GET',
        headers,
        credentials: 'include',
      });
      const ct = gqlRes.headers?.get?.('content-type') || '';
      if (gqlRes.ok && (!ct || ct.toLowerCase().includes('json'))) {
        const gqlData = await gqlRes.json();
        const node = gqlData?.data?.shortcode_media || gqlData?.data?.xdt_shortcode_media;
        const parsed = parseMediaInfoItem(node);
        if (parsed) return parsed;
      }
    } catch {}

    // 3. Fallback: Background worker API proxy
    if (isExtensionContextValid()) {
      const bgRes = await safeSendMessage<{ success?: boolean; data?: any }>({
        action: 'FETCH_IG_API',
        url: infoUrl,
      });
      if (bgRes?.success && bgRes.data) {
        const parsed = parseMediaInfoItem(bgRes.data?.items?.[0]);
        if (parsed) return parsed;
      }
    }

    return null;
  } catch (err) {
    console.error('[Downplaygram] Fetch media info API error:', err);
    return null;
  }
}

/**
 * Mengambil URL media dari slide yang saat ini sedang aktif di viewport
 */
export function extractDirectActiveMediaFromDOM(
  postElement: HTMLElement
): { url: string; ext: 'mp4' | 'jpg' } | null {
  if (typeof postElement.getBoundingClientRect !== 'function') return null;

  const postRect = postElement.getBoundingClientRect();
  const centerX = postRect.left + postRect.width / 2;

  const videos =
    typeof postElement.querySelectorAll === 'function'
      ? Array.from(postElement.querySelectorAll<HTMLVideoElement>('video'))
      : [];
  for (const video of videos) {
    const r = video.getBoundingClientRect();
    if (r.left <= centerX && r.right >= centerX) {
      const src = video.currentSrc || video.src;
      if (src && !src.startsWith('blob:') && !isDashChunk(src)) {
        return { url: src, ext: 'mp4' };
      }
    }
  }

  const images =
    typeof postElement.querySelectorAll === 'function'
      ? Array.from(postElement.querySelectorAll<HTMLImageElement>('img')).filter((img) => {
          if (img.closest?.('header') || img.closest?.('button')) return false;
          const r = img.getBoundingClientRect();
          return (r.width > 200 || r.width === undefined) && (r.height > 200 || r.height === undefined);
        })
      : [];

  for (const img of images) {
    const r = img.getBoundingClientRect();
    if (r.left <= centerX && r.right >= centerX) {
      const src = extractImageUrl(img);
      if (src && !src.startsWith('blob:')) {
        return { url: src, ext: 'jpg' };
      }
    }
  }

  return null;
}
