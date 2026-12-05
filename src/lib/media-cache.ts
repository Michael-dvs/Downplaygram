/**
 * Downplaygram Media Cache
 * In-memory cache bridging Main World network interception events to Isolated World content scripts.
 * Synchronizes with the synchronous DOM Storage Bridge (<script id="__downplaygram_store__">).
 */

export type MediaKind = 'story' | 'highlight' | 'post' | 'reel';

export interface CachedMedia {
  id?: string;
  url: string;
  ext: 'mp4' | 'jpg';
  username: string;
  shortcode?: string;
  highlightId?: string;
  highlightTitle?: string;
  kind?: MediaKind;
  ownerId?: string;
  takenAt?: number;
}

export type CachedMediaInfo = CachedMedia;

export interface CarouselItem {
  url: string;
  ext: 'mp4' | 'jpg';
  index: number;
}

export interface CachedPostData {
  shortcode: string;
  username: string;
  isCarousel: boolean;
  items: CarouselItem[];
}

export interface OrderedReelData {
  key: string;
  kind: 'story' | 'highlight';
  ownerId?: string;
  username: string;
  highlightId?: string;
  highlightTitle?: string;
  items: CachedMedia[];
}

export interface SelfIdentity {
  id: string | null;
  username: string | null;
}

export interface CachedUserEntry {
  userId: string;
  username: string;
  avatarUrl?: string;
  isPrivate?: boolean;
  isFollowing?: boolean;
}

export interface CapturedSessionMeta {
  lsd?: string;
  fbDtsg?: string;
  claim?: string;
  storyDocId?: string;
  storyStandaloneDocId?: string;
}

// Memory caches di Content Script
export const storyMediaCache: Map<string, CachedMedia> = new Map();
export const postMediaCache: Map<string, CachedPostData> = new Map();
export const storyReelsCache: Map<string, OrderedReelData> = new Map();
export const reelOwnerLookup: Map<string, { ownerId?: string; ownerUsername?: string }> = new Map();
export const userDirectoryCache: Map<string, CachedUserEntry> = new Map();

let cachedSelfIdentity: SelfIdentity = { id: null, username: null };
let capturedSessionMeta: CapturedSessionMeta = {};

export function getCachedSelfIdentity(): SelfIdentity {
  return { ...cachedSelfIdentity };
}

export function setCachedSelfIdentity(identity: Partial<SelfIdentity>): void {
  if (identity.id) cachedSelfIdentity.id = String(identity.id);
  if (identity.username) cachedSelfIdentity.username = String(identity.username).toLowerCase();
}

export function getCapturedSessionMeta(): CapturedSessionMeta {
  return { ...capturedSessionMeta };
}

export function setCapturedSessionMeta(meta: Partial<CapturedSessionMeta>): void {
  if (!meta || typeof meta !== 'object') return;
  if (meta.lsd && typeof meta.lsd === 'string') capturedSessionMeta.lsd = meta.lsd;
  if (meta.fbDtsg && typeof meta.fbDtsg === 'string') capturedSessionMeta.fbDtsg = meta.fbDtsg;
  if (meta.claim && typeof meta.claim === 'string') capturedSessionMeta.claim = meta.claim;
  if (meta.storyDocId && typeof meta.storyDocId === 'string') capturedSessionMeta.storyDocId = meta.storyDocId;
  if (meta.storyStandaloneDocId && typeof meta.storyStandaloneDocId === 'string') {
    capturedSessionMeta.storyStandaloneDocId = meta.storyStandaloneDocId;
  }
}

export function clearCapturedSessionMeta(): void {
  capturedSessionMeta = {};
}

export function upsertUserDirectoryEntry(entry: CachedUserEntry): void {
  if (!entry?.userId || !entry?.username) return;
  const cleanUser = entry.username.trim().toLowerCase().replace(/^@+/, '');
  const cleanId = String(entry.userId).trim();
  if (!cleanUser || cleanUser === 'instagram_user' || !/^\d+$/.test(cleanId)) return;

  const prev = userDirectoryCache.get(cleanUser);
  userDirectoryCache.set(cleanUser, {
    userId: cleanId,
    username: cleanUser,
    avatarUrl: entry.avatarUrl ?? prev?.avatarUrl,
    isPrivate: entry.isPrivate !== undefined ? entry.isPrivate : prev?.isPrivate,
    isFollowing: entry.isFollowing !== undefined ? entry.isFollowing : prev?.isFollowing,
  });
}

function normalizeMediaKey(raw: string): string {
  return raw.match(/^(\d+)_\d+$/)?.[1] || raw.replace(/_user$/, '');
}

function hydrateEntry(id: string, data: any): void {
  if (!id || !data || !data.url) return;
  storyMediaCache.set(id, data);
  if (data.ownerId || data.username) {
    const cleanId = normalizeMediaKey(id);
    reelOwnerLookup.set(cleanId, {
      ownerId: data.ownerId ? String(data.ownerId) : undefined,
      ownerUsername: data.username ? String(data.username).toLowerCase() : undefined,
    });
    if (data.ownerId && data.username) {
      upsertUserDirectoryEntry({
        userId: String(data.ownerId),
        username: String(data.username),
      });
    }
  }
}

/**
 * Menyinkronkan cache memori dengan script tag DOM bridge
 */
export function getHydratedCache(): Map<string, CachedMedia> {
  if (typeof document !== 'undefined' && typeof document.getElementById === 'function') {
    const storeEl = document.getElementById('__downplaygram_store__');
    if (storeEl && storeEl.textContent) {
      try {
        const parsed = JSON.parse(storeEl.textContent);
        if (parsed && typeof parsed === 'object') {
          // Structured store format (media / posts / reels / users / session / self)
          if (parsed.media && typeof parsed.media === 'object') {
            Object.entries(parsed.media).forEach(([id, data]) => hydrateEntry(id, data));
          }
          if (parsed.posts && typeof parsed.posts === 'object') {
            Object.entries(parsed.posts).forEach(([code, postData]: [string, any]) => {
              if (code && postData && Array.isArray(postData.items)) {
                if (postData.isCarousel) {
                  upsertCarouselData(code, postData.username || 'instagram_user', postData.items);
                } else {
                  postMediaCache.set(code, postData);
                }
              }
            });
          }
          if (parsed.reels && typeof parsed.reels === 'object') {
            Object.entries(parsed.reels).forEach(([key, reel]: [string, any]) => {
              if (key && reel && Array.isArray(reel.items)) {
                storyReelsCache.set(key, reel);
                if (reel.ownerId && reel.username) {
                  upsertUserDirectoryEntry({
                    userId: String(reel.ownerId),
                    username: String(reel.username),
                  });
                }
              }
            });
          }
          if (parsed.users && typeof parsed.users === 'object') {
            Object.values(parsed.users).forEach((entry: any) => {
              if (entry && entry.userId && entry.username) {
                upsertUserDirectoryEntry(entry);
              }
            });
          }
          if (parsed.session && typeof parsed.session === 'object') {
            setCapturedSessionMeta(parsed.session);
          }
          if (parsed.self && typeof parsed.self === 'object') {
            setCachedSelfIdentity(parsed.self);
          }

          // Legacy flat map compatibility ({ [id]: CachedMedia })
          Object.entries(parsed).forEach(([id, data]: [string, any]) => {
            if (
              id !== 'media' &&
              id !== 'posts' &&
              id !== 'reels' &&
              id !== 'users' &&
              id !== 'session' &&
              id !== 'self' &&
              data?.url
            ) {
              hydrateEntry(id, data);
            }
          });
        }
      } catch {
        // Ignore malformed bridge JSON
      }
    }
  }
  return storyMediaCache;
}

/**
 * Menyimpan atau memperbarui data carousel secara dinamis (incremental merge)
 */
export function upsertCarouselData(shortcode: string, username: string, newItems: CarouselItem[]): void {
  const existing = postMediaCache.get(shortcode);

  if (!existing) {
    postMediaCache.set(shortcode, {
      shortcode,
      username,
      isCarousel: newItems.length > 1,
      items: newItems,
    });
    return;
  }

  // Gabungkan item lama dengan item baru, buang duplikasi berdasarkan URL
  const combined = [...existing.items];
  newItems.forEach((newItem) => {
    const exists = combined.some((item) => item.url === newItem.url);
    if (!exists) {
      combined.push({
        ...newItem,
        index: combined.length,
      });
    }
  });

  existing.items = combined;
  existing.isCarousel = combined.length > 1;
  postMediaCache.set(shortcode, existing);
}

// Dengarkan event dari Main World Interceptor
if (typeof window !== 'undefined') {
  window.addEventListener('__DOWNPLAYGRAM_MEDIA_DISCOVERED__', ((event: CustomEvent<Record<string, CachedMedia>>) => {
    const mediaMap = event.detail;
    if (!mediaMap || typeof mediaMap !== 'object') return;

    Object.entries(mediaMap).forEach(([id, mediaInfo]) => {
      hydrateEntry(id, mediaInfo);
    });
  }) as EventListener);

  window.addEventListener('__DOWNPLAYGRAM_POSTS_DISCOVERED__', ((event: CustomEvent<Record<string, CachedPostData>>) => {
    const postMap = event.detail;
    if (!postMap || typeof postMap !== 'object') return;

    Object.entries(postMap).forEach(([code, postData]) => {
      if (code && postData && Array.isArray(postData.items)) {
        if (postData.isCarousel) {
          upsertCarouselData(code, postData.username, postData.items);
        } else {
          postMediaCache.set(code, postData);
        }
      }
    });
  }) as EventListener);

  window.addEventListener('__DOWNPLAYGRAM_REELS_DISCOVERED__', ((event: CustomEvent<Record<string, OrderedReelData>>) => {
    const reelsMap = event.detail;
    if (!reelsMap || typeof reelsMap !== 'object') return;

    Object.entries(reelsMap).forEach(([key, reel]) => {
      if (key && reel && Array.isArray(reel.items)) {
        storyReelsCache.set(key, reel);
        if (reel.ownerId && reel.username) {
          upsertUserDirectoryEntry({
            userId: String(reel.ownerId),
            username: String(reel.username),
          });
        }
        for (const item of reel.items) {
          if (item.id) {
            reelOwnerLookup.set(normalizeMediaKey(item.id), {
              ownerId: reel.ownerId,
              ownerUsername: reel.username,
            });
          }
        }
      }
    });
  }) as EventListener);

  window.addEventListener('__DOWNPLAYGRAM_USERS_DISCOVERED__', ((event: CustomEvent<Record<string, CachedUserEntry>>) => {
    const usersMap = event.detail;
    if (!usersMap || typeof usersMap !== 'object') return;

    Object.values(usersMap).forEach((entry) => {
      if (entry && entry.userId && entry.username) {
        upsertUserDirectoryEntry(entry);
      }
    });
  }) as EventListener);

  window.addEventListener('__DOWNPLAYGRAM_SESSION_DISCOVERED__', ((event: CustomEvent<CapturedSessionMeta>) => {
    if (event.detail && typeof event.detail === 'object') {
      setCapturedSessionMeta(event.detail);
    }
  }) as EventListener);

  window.addEventListener('__DOWNPLAYGRAM_SELF_DISCOVERED__', ((event: CustomEvent<SelfIdentity>) => {
    if (event.detail && typeof event.detail === 'object') {
      setCachedSelfIdentity(event.detail);
    }
  }) as EventListener);
}
