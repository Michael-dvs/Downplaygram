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

export interface ParsedReelMeta extends StoryMeta {
  ownerUsername?: string;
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
 * Defensive parser for Instagram Story Viewer list API response (REST & GraphQL):
 * Endpoint: /api/v1/media/{media_id}/list_reel_media_viewer/ or /api/graphql
 */
export function parseViewerListPayload(payload: unknown, requestUrl = ''): ParsedViewerPage | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  try {
    const root = payload as Record<string, unknown>;

    let container = root;
    if (root.data && typeof root.data === 'object') {
      const data = root.data as Record<string, unknown>;
      container = (data.xdt_api__v1__media__list_reel_media_viewer ||
        data.story_viewers ||
        data.media ||
        data) as Record<string, unknown>;
    }

    let rawUsers: unknown = container.users || container.story_viewers;
    if (!Array.isArray(rawUsers) && container.edges && Array.isArray(container.edges)) {
      rawUsers = (container.edges as Array<Record<string, unknown>>)
        .map((e) => e?.node)
        .filter(Boolean);
    }

    if (!Array.isArray(rawUsers)) {
      return null;
    }

    let mediaId = extractMediaIdFromViewerUrl(requestUrl);
    if (!mediaId && (container.media_id || container.pk || container.id)) {
      const rawId = String(container.media_id || container.pk || container.id);
      mediaId = cleanMediaId(rawId);
    }
    if (!mediaId) {
      mediaId = 'unknown_media';
    }

    let totalReported: number | null = null;
    if (typeof container.user_count === 'number') {
      totalReported = container.user_count;
    } else if (typeof container.total_viewer_count === 'number') {
      totalReported = container.total_viewer_count;
    } else if (typeof container.viewer_count === 'number') {
      totalReported = container.viewer_count;
    } else if (typeof container.count === 'number') {
      totalReported = container.count;
    }

    let nextCursor: string | null = null;
    if (typeof container.next_max_id === 'string' && container.next_max_id.trim()) {
      nextCursor = container.next_max_id.trim();
    } else if (typeof container.next_cursor === 'string' && container.next_cursor.trim()) {
      nextCursor = container.next_cursor.trim();
    } else if (
      container.page_info &&
      typeof container.page_info === 'object' &&
      (container.page_info as Record<string, unknown>).has_next_page &&
      typeof (container.page_info as Record<string, unknown>).end_cursor === 'string'
    ) {
      nextCursor = String((container.page_info as Record<string, unknown>).end_cursor).trim();
    }

    const viewers: StoryViewer[] = [];

    for (const item of rawUsers) {
      if (!item || typeof item !== 'object') continue;
      const u = item as Record<string, unknown>;
      const nestedUser =
        u.user && typeof u.user === 'object' ? (u.user as Record<string, unknown>) : null;

      const idVal = u.pk ?? u.id ?? nestedUser?.pk ?? nestedUser?.id;
      if (idVal === undefined || idVal === null) continue;
      const id = String(idVal);

      const usernameVal =
        typeof u.username === 'string' && u.username
          ? u.username
          : nestedUser && typeof nestedUser.username === 'string' && nestedUser.username
            ? nestedUser.username
            : null;
      if (!usernameVal) continue;
      const username = usernameVal;

      const fullName =
        typeof u.full_name === 'string' && u.full_name
          ? u.full_name
          : nestedUser && typeof nestedUser.full_name === 'string'
            ? nestedUser.full_name
            : null;

      const avatarUrl =
        typeof u.profile_pic_url === 'string' && u.profile_pic_url
          ? u.profile_pic_url
          : nestedUser && typeof nestedUser.profile_pic_url === 'string' && nestedUser.profile_pic_url
            ? nestedUser.profile_pic_url
            : null;

      const isVerified =
        typeof u.is_verified === 'boolean'
          ? u.is_verified
          : typeof nestedUser?.is_verified === 'boolean'
            ? nestedUser.is_verified
            : null;

      let followedBy: Tri = null;
      const friendshipStatus =
        u.friendship_status && typeof u.friendship_status === 'object'
          ? (u.friendship_status as Record<string, unknown>)
          : nestedUser?.friendship_status && typeof nestedUser.friendship_status === 'object'
            ? (nestedUser.friendship_status as Record<string, unknown>)
            : null;

      if (friendshipStatus && typeof friendshipStatus.followed_by === 'boolean') {
        followedBy = friendshipStatus.followed_by;
      } else if (typeof u.followed_by === 'boolean') {
        followedBy = u.followed_by;
      } else if (typeof nestedUser?.followed_by === 'boolean') {
        followedBy = nestedUser.followed_by;
      }

      let hasLiked: Tri = null;
      const hasLikeStatus = Boolean(
        u.has_liked === true ||
          nestedUser?.has_liked === true ||
          u.reaction_type === 'like' ||
          u.story_reaction === 'like' ||
          nestedUser?.reaction_type === 'like' ||
          nestedUser?.story_reaction === 'like'
      );

      if (hasLikeStatus) {
        hasLiked = true;
      } else if (u.has_liked === false || nestedUser?.has_liked === false) {
        hasLiked = false;
      } else if (typeof u.has_liked === 'boolean') {
        hasLiked = u.has_liked;
      } else if (typeof nestedUser?.has_liked === 'boolean') {
        hasLiked = nestedUser.has_liked;
      }

      let viewedAt: number | null = null;
      const rawTime =
        u.view_time ?? u.timestamp ?? u.viewed_at ?? nestedUser?.view_time ?? nestedUser?.timestamp;
      if (typeof rawTime === 'number' && !isNaN(rawTime) && rawTime > 0) {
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
 * Defensive parser for Instagram Story Reels / Story Tray API response (REST & GraphQL).
 * Extracts StoryMeta items (takenAt, mediaId, slideIndex, slideCount, ownerUsername).
 */
export function parseReelsPayload(payload: unknown): ParsedReelMeta[] | null {
  if (!payload || typeof payload !== 'object') {
    return null;
  }

  try {
    const root = payload as Record<string, unknown>;
    const metas: ParsedReelMeta[] = [];

    const dataObj = root.data && typeof root.data === 'object' ? (root.data as Record<string, unknown>) : null;
    const gqlMedia = dataObj?.xdt_api__v1__feed__reels_media as Record<string, unknown> | undefined;
    const gqlTray = dataObj?.xdt_api__v1__feed__reels_tray as Record<string, unknown> | undefined;

    let reelsList: Array<Record<string, unknown>> = [];
    if (Array.isArray(root.reels_media)) {
      reelsList = root.reels_media as Array<Record<string, unknown>>;
    } else if (root.reels && typeof root.reels === 'object') {
      reelsList = Object.values(root.reels) as Array<Record<string, unknown>>;
    } else if (gqlMedia && Array.isArray(gqlMedia.reels_media)) {
      reelsList = gqlMedia.reels_media as Array<Record<string, unknown>>;
    } else if (gqlTray && Array.isArray(gqlTray.tray)) {
      reelsList = gqlTray.tray as Array<Record<string, unknown>>;
    } else if (dataObj && Array.isArray(dataObj.reels_media)) {
      reelsList = dataObj.reels_media as Array<Record<string, unknown>>;
    } else if (Array.isArray(root.items)) {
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
      const userObj = (reel.user || reel.owner || {}) as Record<string, unknown>;
      const accountId = String(userObj.pk || userObj.id || reel.id || '');
      const ownerUsername =
        typeof userObj.username === 'string' ? userObj.username.toLowerCase() : undefined;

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
          ownerUsername,
        });
      });
    }

    return metas.length > 0 ? metas : null;
  } catch {
    return null;
  }
}
