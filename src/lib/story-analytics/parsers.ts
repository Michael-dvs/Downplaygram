/**
 * Downplaygram Story Analytics - Defensive API Parsers
 * Pure functions. Never throws. Treats all incoming network data as untrusted.
 */

import type { StoryViewer, StoryMeta, Tri } from '../../ui/storySidebar.types';

export interface ParsedViewerPage {
  mediaId: string;
  viewers: StoryViewer[];
  totalReported: number | null;
  nextCursor: string | null;
}

export function cleanMediaId(raw: string): string {
  if (!raw) return '';
  const match = /^([A-Za-z0-9]+)(?:_\d+)?$/.exec(raw);
  return match && match[1] ? match[1] : raw;
}

export function extractMediaIdFromViewerUrl(url: string): string | null {
  if (!url || typeof url !== 'string') return null;
  const match = /\/api\/v1\/media\/([A-Za-z0-9]+)(?:_[0-9]+)?\/list_reel_media_viewer\//.exec(url);
  return match && match[1] ? match[1] : null;
}

/**
 * Defensive parser for Instagram Story Viewer list API response:
 * Endpoint: /api/v1/media/{media_id}/list_reel_media_viewer/
 */
export function parseViewerListPayload(payload: unknown, requestUrl = ''): ParsedViewerPage | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  try {
    const root = payload as Record<string, unknown>;

    // Handle standard list_reel_media_viewer responses
    // or wrapped data (GraphQL / xdt_api responses)
    let container = root;
    if (root.data && typeof root.data === 'object') {
      const data = root.data as Record<string, unknown>;
      container = (data.xdt_api__v1__media__list_reel_media_viewer ||
        data.media ||
        data) as Record<string, unknown>;
    }

    const rawUsers = container.users || (container.story_viewers as unknown);
    if (!Array.isArray(rawUsers)) {
      return null;
    }

    // Determine mediaId from URL or container
    let mediaId = extractMediaIdFromViewerUrl(requestUrl);
    if (!mediaId && (container.media_id || container.pk || container.id)) {
      const rawId = String(container.media_id || container.pk || container.id);
      mediaId = cleanMediaId(rawId);
    }
    if (!mediaId) {
      mediaId = 'unknown_media';
    }

    // Determine total reported count
    let totalReported: number | null = null;
    if (typeof container.user_count === 'number') {
      totalReported = container.user_count;
    } else if (typeof container.total_viewer_count === 'number') {
      totalReported = container.total_viewer_count;
    } else if (typeof container.viewer_count === 'number') {
      totalReported = container.viewer_count;
    }

    // Determine pagination cursor
    let nextCursor: string | null = null;
    if (typeof container.next_max_id === 'string' && container.next_max_id.trim()) {
      nextCursor = container.next_max_id.trim();
    } else if (typeof container.next_cursor === 'string' && container.next_cursor.trim()) {
      nextCursor = container.next_cursor.trim();
    }

    const viewers: StoryViewer[] = [];

    for (const item of rawUsers) {
      if (!item || typeof item !== 'object') continue;
      const u = item as Record<string, unknown>;

      const idVal = u.pk || u.id;
      if (idVal === undefined || idVal === null) continue;
      const id = String(idVal);

      if (typeof u.username !== 'string' || !u.username) continue;
      const username = u.username;

      const fullName = typeof u.full_name === 'string' ? u.full_name : null;
      const avatarUrl =
        typeof u.profile_pic_url === 'string' && u.profile_pic_url ? u.profile_pic_url : null;
      const isVerified = typeof u.is_verified === 'boolean' ? u.is_verified : null;

      // Extract followed_by from friendship_status 〔PERLU VERIFIKASI MANUAL〕
      let followedBy: Tri = null;
      if (u.friendship_status && typeof u.friendship_status === 'object') {
        const fs = u.friendship_status as Record<string, unknown>;
        if (typeof fs.followed_by === 'boolean') {
          followedBy = fs.followed_by;
        }
      } else if (typeof u.followed_by === 'boolean') {
        followedBy = u.followed_by;
      }

      // Extract has_liked 〔PERLU VERIFIKASI MANUAL〕
      let hasLiked: Tri = null;
      if (typeof u.has_liked === 'boolean') {
        hasLiked = u.has_liked;
      }

      // Extract view time
      let viewedAt: number | null = null;
      const rawTime = u.view_time || u.timestamp || u.viewed_at;
      if (typeof rawTime === 'number' && !isNaN(rawTime) && rawTime > 0) {
        // If in seconds (10 digits), convert to ms
        viewedAt = rawTime < 1e11 ? rawTime * 1000 : rawTime;
      }

      viewers.push({
        id,
        username,
        fullName,
        avatarUrl,
        isVerified,
        followedBy,
        hasLiked,
        viewedAt,
      });
    }

    return {
      mediaId,
      viewers,
      totalReported,
      nextCursor,
    };
  } catch {
    return null;
  }
}

/**
 * Defensive parser for Instagram Story Reels / Story Tray API response
 * Extracts StoryMeta items (takenAt, mediaId, slideIndex, slideCount).
 */
export function parseReelsPayload(payload: unknown): StoryMeta[] | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  try {
    const root = payload as Record<string, unknown>;
    const metas: StoryMeta[] = [];

    // reels_media can be array or reels object
    let reelsList: Array<Record<string, unknown>> = [];
    if (Array.isArray(root.reels_media)) {
      reelsList = root.reels_media as Array<Record<string, unknown>>;
    } else if (root.reels && typeof root.reels === 'object') {
      reelsList = Object.values(root.reels) as Array<Record<string, unknown>>;
    } else if (Array.isArray(root.items)) {
      // Single reel items array
      reelsList = [root];
    }

    if (reelsList.length === 0) {
      return null;
    }

    for (const reel of reelsList) {
      if (!reel || typeof reel !== 'object') continue;
      const items = reel.items;
      if (!Array.isArray(items)) continue;

      const slideCount = items.length;
      const userObj = (reel.user || {}) as Record<string, unknown>;
      const accountId = String(userObj.pk || userObj.id || reel.id || '');

      items.forEach((item, index) => {
        if (!item || typeof item !== 'object') return;
        const it = item as Record<string, unknown>;
        const rawId = String(it.pk || it.id || '');
        if (!rawId) return;

        const mediaId = cleanMediaId(rawId);
        let takenAt: number | null = null;
        if (typeof it.taken_at === 'number' && it.taken_at > 0) {
          takenAt = it.taken_at < 1e11 ? it.taken_at * 1000 : it.taken_at;
        }

        metas.push({
          accountId,
          mediaId,
          takenAt,
          slideIndex: index,
          slideCount,
        });
      });
    }

    return metas.length > 0 ? metas : null;
  } catch {
    return null;
  }
}
