/**
 * Downplaygram Main World Interceptor Helpers
 * Pure, testable utilities for GraphQL/REST media extraction, Ghost Mode seen-beacon detection,
 * and authenticated self-identity discovery.
 */

export type ExtractedKind = 'story' | 'highlight' | 'post' | 'reel';

export interface ExtractedMediaEntry {
  id: string;
  url: string;
  ext: 'mp4' | 'jpg';
  username: string;
  shortcode?: string;
  highlightId?: string;
  highlightTitle?: string;
  kind?: ExtractedKind;
  ownerId?: string;
  takenAt?: number;
}

export interface ExtractedPostEntry {
  shortcode: string;
  username: string;
  isCarousel: boolean;
  items: Array<{ url: string; ext: 'mp4' | 'jpg'; index: number }>;
}

export interface ExtractedReelEntry {
  key: string;
  kind: 'story' | 'highlight';
  ownerId?: string;
  username: string;
  highlightId?: string;
  highlightTitle?: string;
  items: ExtractedMediaEntry[];
}

export interface ExtractedUserEntry {
  userId: string;
  username: string;
  avatarUrl?: string;
  isPrivate?: boolean;
  isFollowing?: boolean;
}

export interface ExtractedSelfIdentity {
  id: string | null;
  username: string | null;
}

export interface ExtractedSessionMeta {
  lsd?: string;
  fbDtsg?: string;
}

const MAX_WALK_DEPTH = 28;

export function isDashUrl(url: string): boolean {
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
 * Selects the highest resolution progressive MP4 URL from video_versions / video_url.
 */
export function pickBestVideoUrl(obj: any): string {
  if (!obj || typeof obj !== 'object') return '';

  if (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) {
    const progressive = obj.video_versions.filter(
      (v: any) => v && typeof v.url === 'string' && v.url && !isDashUrl(v.url) && !v.url.startsWith('blob:')
    );
    if (progressive.length > 0) {
      progressive.sort(
        (a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
      );
      return progressive[0].url;
    }
  }

  if (typeof obj.video_url === 'string' && obj.video_url && !isDashUrl(obj.video_url) && !obj.video_url.startsWith('blob:')) {
    return obj.video_url;
  }

  if (Array.isArray(obj.video_versions) && obj.video_versions.length > 0) {
    const fallback = obj.video_versions.find((v: any) => typeof v?.url === 'string' && !v.url.startsWith('blob:'));
    if (fallback?.url && !isDashUrl(fallback.url)) {
      return fallback.url;
    }
  }

  return '';
}

/**
 * Selects the highest resolution image URL from image_versions2, display_resources, or display_url.
 */
export function pickBestImageUrl(obj: any): string {
  if (!obj || typeof obj !== 'object') return '';

  const candidates = obj.image_versions2?.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const valid = candidates.filter((c: any) => typeof c?.url === 'string' && c.url);
    if (valid.length > 0) {
      valid.sort(
        (a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
      );
      return valid[0].url;
    }
  }

  if (Array.isArray(obj.display_resources) && obj.display_resources.length > 0) {
    const valid = obj.display_resources.filter((r: any) => typeof r?.src === 'string' && r.src);
    if (valid.length > 0) {
      valid.sort((a: any, b: any) => (b.config_width || 0) - (a.config_width || 0));
      return valid[0].src;
    }
  }

  if (typeof obj.display_url === 'string' && obj.display_url) {
    return obj.display_url;
  }

  if (typeof obj.thumbnail_src === 'string' && obj.thumbnail_src) {
    return obj.thumbnail_src;
  }

  return '';
}

/**
 * Serializes fetch/XHR/sendBeacon request body safely for seen-beacon inspection.
 */
export function serializeRequestBody(body: unknown): string {
  if (!body) return '';
  if (typeof body === 'string') return body;

  try {
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      return body.toString();
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const parts: string[] = [];
      body.forEach((value, key) => {
        if (typeof value === 'string') {
          parts.push(`${key}=${value}`);
        }
      });
      return parts.join('&');
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      const view = body instanceof ArrayBuffer ? new Uint8Array(body) : new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
      if (typeof TextDecoder !== 'undefined') {
        return new TextDecoder().decode(view);
      }
    }
    if (typeof body === 'object') {
      return JSON.stringify(body);
    }
  } catch {
    return '';
  }

  return String(body);
}

/**
 * Detects whether an outgoing Instagram network request is a Story / Reel Seen Beacon.
 * Covers REST v1/v2 seen endpoints AND modern Instagram GraphQL seen mutations.
 */
export function isStorySeenRequest(url: string, body?: unknown): boolean {
  if (!url || typeof url !== 'string') return false;

  // 1. REST seen endpoints (with or without trailing slash, v1 or v2)
  if (/\/(?:api\/v[12]\/)?(?:stories\/reel\/seen|media\/seen)(?:\/|\?|$)/i.test(url)) {
    return true;
  }

  // 2. GraphQL /api/graphql or /graphql/query seen mutations
  if (/\/(?:api\/graphql|graphql\/query)(?:\/|\?|$)/i.test(url)) {
    const serialized = serializeRequestBody(body);
    if (!serialized) return false;

    let decoded = serialized;
    if (serialized.includes('%')) {
      try {
        decoded = decodeURIComponent(serialized.replace(/\+/g, ' '));
      } catch {
        decoded = serialized;
      }
    }

    if (
      /PolarisStories[A-Za-z0-9_]*Seen[A-Za-z0-9_]*Mutation|Stories[A-Za-z0-9_]*Seen[A-Za-z0-9_]*Mutation|Story[A-Za-z0-9_]*Seen[A-Za-z0-9_]*Mutation|usePolarisStoriesSeenMutation|markStorySeen/i.test(
        decoded
      )
    ) {
      return true;
    }

    // Variable signature check for obfuscated GraphQL doc_id mutations
    const hasSeenTimestamp =
      /"viewSeenAt"\s*:/.test(decoded) ||
      /viewSeenAt=/.test(decoded) ||
      /"reelMediaTakenAt"\s*:/.test(decoded);
    const hasReelMedia =
      /"reelMediaId"\s*:/.test(decoded) ||
      /"reelMediaOwnerId"\s*:/.test(decoded) ||
      /"reelId"\s*:/.test(decoded);

    if (hasSeenTimestamp && hasReelMedia) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether a GraphQL or REST URL should be inspected by the interceptor.
 */
export function shouldInspectIgUrl(url: string): boolean {
  if (!url || typeof url !== 'string') return false;
  return (
    url.includes('/api/v1/') ||
    url.includes('/api/graphql') ||
    url.includes('/graphql/query') ||
    url.includes('/ajax/bulk-route-definitions') ||
    url.includes('__a=1')
  );
}

/**
 * Extracts authenticated self-identity (logged-in user only) from SSR / Polaris payloads.
 * Never pulls identity from post/story authors.
 */
export function extractSelfIdentityFromPayload(data: unknown): ExtractedSelfIdentity | null {
  if (!data || typeof data !== 'object') return null;

  let foundId: string | null = null;
  let foundUsername: string | null = null;
  const visited = new WeakSet<object>();

  function scan(obj: any, depth: number) {
    if (!obj || typeof obj !== 'object' || depth > 14 || visited.has(obj)) return;
    visited.add(obj);

    // PolarisViewer / CurrentUserInitialData patterns
    if (obj.viewer && typeof obj.viewer === 'object') {
      const v = obj.viewer;
      const vid = v.pk ?? v.id ?? v.user_id;
      const vuser = typeof v.username === 'string' ? v.username.trim().toLowerCase() : null;
      if (vid && vuser && /^[a-z0-9._]+$/.test(vuser)) {
        foundId = String(vid);
        foundUsername = vuser;
        return;
      }
    }

    if (obj.PolarisViewer && typeof obj.PolarisViewer === 'object') {
      const pv = obj.PolarisViewer.data || obj.PolarisViewer;
      const vid = pv?.id ?? pv?.pk;
      const vuser = typeof pv?.username === 'string' ? pv.username.trim().toLowerCase() : null;
      if (vid && vuser && /^[a-z0-9._]+$/.test(vuser)) {
        foundId = String(vid);
        foundUsername = vuser;
        return;
      }
    }

    if (typeof obj.USER_ID === 'string' && /^\d+$/.test(obj.USER_ID)) {
      foundId = obj.USER_ID;
    }
    if (typeof obj.IG_USER_ID === 'string' && /^\d+$/.test(obj.IG_USER_ID)) {
      foundId = obj.IG_USER_ID;
    }
    if (typeof obj.viewerId === 'string' && /^\d+$/.test(obj.viewerId)) {
      foundId = obj.viewerId;
    }

    if (Array.isArray(obj)) {
      for (let i = 0; i < obj.length && !foundUsername; i++) {
        scan(obj[i], depth + 1);
      }
      return;
    }

    for (const k of Object.keys(obj)) {
      if (foundUsername && foundId) break;
      scan(obj[k], depth + 1);
    }
  }

  scan(data, 0);

  if (foundId || foundUsername) {
    return { id: foundId, username: foundUsername };
  }
  return null;
}

/**
 * Extracts Instagram session metadata (LSD and fb_dtsg tokens) from SSR / GraphQL payloads.
 */
export function extractSessionMetaFromPayload(data: unknown, rawText?: string): ExtractedSessionMeta | null {
  let lsdToken: string | undefined;
  let fbDtsgToken: string | undefined;

  if (rawText) {
    const lsdMatch = rawText.match(/"LSD"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"\s*\}/);
    if (lsdMatch?.[1]) {
      lsdToken = lsdMatch[1];
    }
    const dtsgMatch = rawText.match(/"DTSGInit(?:ial)?Data"\s*,\s*\[\s*\]\s*,\s*\{\s*"token"\s*:\s*"([^"]+)"\s*\}/);
    if (dtsgMatch?.[1]) {
      fbDtsgToken = dtsgMatch[1];
    }
    if (lsdToken && fbDtsgToken) {
      return { lsd: lsdToken, fbDtsg: fbDtsgToken };
    }
  }

  if (data && typeof data === 'object') {
    const visited = new WeakSet<object>();

    function scan(obj: any, depth: number) {
      if (!obj || typeof obj !== 'object' || depth > 12 || visited.has(obj) || (lsdToken && fbDtsgToken)) return;
      visited.add(obj);

      if (
        Array.isArray(obj) &&
        obj.length >= 3 &&
        obj[2] &&
        typeof obj[2] === 'object' &&
        typeof obj[2].token === 'string' &&
        obj[2].token
      ) {
        if (!lsdToken && obj[0] === 'LSD') {
          lsdToken = obj[2].token;
          return;
        }
        if (!fbDtsgToken && (obj[0] === 'DTSGInitialData' || obj[0] === 'DTSGInitData')) {
          fbDtsgToken = obj[2].token;
          return;
        }
      }

      if (!lsdToken && typeof obj.lsd === 'string' && obj.lsd) {
        lsdToken = obj.lsd;
      }
      if (!fbDtsgToken && typeof obj.fb_dtsg === 'string' && obj.fb_dtsg) {
        fbDtsgToken = obj.fb_dtsg;
      }

      if (Array.isArray(obj)) {
        for (let i = 0; i < obj.length && !(lsdToken && fbDtsgToken); i++) {
          scan(obj[i], depth + 1);
        }
        return;
      }

      for (const key of Object.keys(obj)) {
        if (lsdToken && fbDtsgToken) break;
        scan(obj[key], depth + 1);
      }
    }

    scan(data, 0);
  }

  if (!lsdToken && !fbDtsgToken) {
    return null;
  }
  return {
    ...(lsdToken ? { lsd: lsdToken } : {}),
    ...(fbDtsgToken ? { fbDtsg: fbDtsgToken } : {}),
  };
}

const RESERVED_IG_ROUTES = new Set([
  'explore',
  'reels',
  'stories',
  'direct',
  'accounts',
  'emails',
  'developer',
  'legal',
  'about',
  'privacy',
  'terms',
  'directory',
  'api',
  'graphql',
]);

/**
 * Recursively extracts Stories, Highlights, Posts, Carousels, Reels, and User Directory entries
 * from REST, GraphQL, Story Tray, and Polaris route-definition payloads.
 */
export function extractAllMediaFromPayload(data: unknown): {
  mediaMap: Record<string, ExtractedMediaEntry>;
  postMap: Record<string, ExtractedPostEntry>;
  reelsMap: Record<string, ExtractedReelEntry>;
  userMap: Record<string, ExtractedUserEntry>;
} {
  const mediaMap: Record<string, ExtractedMediaEntry> = {};
  const postMap: Record<string, ExtractedPostEntry> = {};
  const reelsMap: Record<string, ExtractedReelEntry> = {};
  const userMap: Record<string, ExtractedUserEntry> = {};

  if (!data || typeof data !== 'object') {
    return { mediaMap, postMap, reelsMap, userMap };
  }

  const visited = new WeakSet<object>();

  function recordUser(userObj: any, fallbackId?: string, fromStoryTray = false) {
    if (!userObj || typeof userObj !== 'object') return;
    const rawUsername = typeof userObj.username === 'string' ? userObj.username.trim().toLowerCase() : '';
    if (!rawUsername || rawUsername === 'instagram_user' || !/^[a-z0-9._]+$/.test(rawUsername)) {
      return;
    }

    const rawId = userObj.pk_id ?? userObj.pk ?? userObj.id ?? fallbackId;
    const userId = rawId !== undefined && rawId !== null ? String(rawId).trim() : '';
    if (!/^\d+$/.test(userId)) {
      return;
    }

    const avatarUrl =
      typeof userObj.profile_pic_url_hd === 'string'
        ? userObj.profile_pic_url_hd
        : typeof userObj.profile_pic_url === 'string'
          ? userObj.profile_pic_url
          : undefined;

    const isPrivate = typeof userObj.is_private === 'boolean' ? userObj.is_private : undefined;

    let isFollowing: boolean | undefined;
    if (userObj.friendship_status && typeof userObj.friendship_status === 'object') {
      if (typeof userObj.friendship_status.following === 'boolean') {
        isFollowing = Boolean(
          userObj.friendship_status.following ||
            userObj.friendship_status.followed_by ||
            userObj.is_private === false
        );
      }
    } else if (typeof userObj.followed_by_viewer === 'boolean') {
      isFollowing = Boolean(userObj.followed_by_viewer || userObj.is_private === false);
    } else if (fromStoryTray) {
      // Accounts appearing in the authenticated Story Tray are either public or already followed
      isFollowing = true;
    }

    const existing = userMap[rawUsername];
    userMap[rawUsername] = {
      userId,
      username: rawUsername,
      avatarUrl: avatarUrl ?? existing?.avatarUrl,
      isPrivate: isPrivate !== undefined ? isPrivate : existing?.isPrivate,
      isFollowing: isFollowing !== undefined ? isFollowing : existing?.isFollowing,
    };
  }

  function extractRouteDefinitionUsers(payloadsObj: Record<string, any>) {
    for (const [routeKey, routeVal] of Object.entries(payloadsObj)) {
      if (!routeVal || routeVal.error || !routeVal.result?.exports) continue;
      const cleanRoute = routeKey.replace(/^\/+|\/+$/g, '').toLowerCase();
      if (!cleanRoute || cleanRoute.includes('/') || RESERVED_IG_ROUTES.has(cleanRoute)) continue;
      if (!/^[a-z0-9._]+$/.test(cleanRoute)) continue;

      const rootProps =
        routeVal.result.exports.rootView?.props ||
        routeVal.result.exports.hostableView?.props ||
        {};
      const rawId = rootProps.id ?? rootProps.page_logging?.params?.profile_id;
      if (rawId && /^\d+$/.test(String(rawId))) {
        const existing = userMap[cleanRoute];
        userMap[cleanRoute] = {
          userId: String(rawId),
          username: cleanRoute,
          avatarUrl: existing?.avatarUrl,
          isPrivate: existing?.isPrivate,
          isFollowing: existing?.isFollowing,
        };
      }
    }
  }

  function processStoryReelObject(reel: any) {
    if (!reel || typeof reel !== 'object' || !Array.isArray(reel.items) || reel.items.length === 0) {
      return;
    }

    const reelIdStr = String(reel.id || '');
    const isHighlight = reelIdStr.startsWith('highlight:') || reel.reel_type === 'highlight_reel';
    const highlightId = isHighlight ? reelIdStr.replace(/^highlight:/, '') : undefined;
    const highlightTitle = isHighlight && typeof reel.title === 'string' ? reel.title : undefined;

    const ownerObj = reel.user || reel.owner || {};
    const ownerUsername =
      typeof ownerObj.username === 'string' ? ownerObj.username.toLowerCase() : 'instagram_user';
    const ownerId = ownerObj.pk || ownerObj.id ? String(ownerObj.pk || ownerObj.id) : (!isHighlight && /^\d+$/.test(reelIdStr) ? reelIdStr : undefined);
    if (!isHighlight) {
      recordUser(ownerObj, ownerId, true);
    }

    const orderedItems: ExtractedMediaEntry[] = [];
    const seenIds = new Set<string>();

    for (const item of reel.items) {
      if (!item || typeof item !== 'object') continue;
      const fullId = String(item.pk || item.id || '');
      const rawId = fullId.match(/^(\d+)_\d+$/)?.[1] || fullId.replace(/_user$/, '');
      if (!rawId || seenIds.has(rawId)) continue;

      const itemOwner = item.user || item.owner || {};
      const itemUsername =
        typeof itemOwner.username === 'string' ? itemOwner.username.toLowerCase() : ownerUsername;
      const itemOwnerId =
        itemOwner.pk || itemOwner.id ? String(itemOwner.pk || itemOwner.id) : ownerId;

      const videoUrl = pickBestVideoUrl(item);
      const imageUrl = videoUrl ? '' : pickBestImageUrl(item);
      const mediaUrl = videoUrl || imageUrl;
      if (!mediaUrl) continue;

      seenIds.add(rawId);

      const takenAt =
        typeof item.taken_at === 'number' && item.taken_at > 0
          ? item.taken_at < 1e11
            ? item.taken_at * 1000
            : item.taken_at
          : undefined;

      const entry: ExtractedMediaEntry = {
        id: rawId,
        url: mediaUrl,
        ext: videoUrl ? 'mp4' : 'jpg',
        username: itemUsername,
        kind: isHighlight ? 'highlight' : 'story',
        highlightId,
        highlightTitle,
        ownerId: itemOwnerId,
        takenAt,
      };

      mediaMap[rawId] = entry;
      if (fullId && fullId !== rawId) {
        mediaMap[fullId] = { ...entry, id: fullId };
      }
      orderedItems.push(entry);
    }

    if (orderedItems.length > 0) {
      const reelKey = isHighlight && highlightId ? `highlight:${highlightId}` : `story:${ownerUsername}`;
      reelsMap[reelKey] = {
        key: reelKey,
        kind: isHighlight ? 'highlight' : 'story',
        ownerId,
        username: ownerUsername,
        highlightId,
        highlightTitle,
        items: orderedItems,
      };
    }
  }

  function walk(
    obj: any,
    depth: number,
    inheritedUsername?: string,
    inheritedOwnerId?: string,
    inheritedHighlightId?: string,
    inheritedKind?: ExtractedKind
  ) {
    if (!obj || typeof obj !== 'object' || depth > MAX_WALK_DEPTH || visited.has(obj)) return;
    visited.add(obj);

    if (Array.isArray(obj)) {
      for (const el of obj) {
        walk(el, depth + 1, inheritedUsername, inheritedOwnerId, inheritedHighlightId, inheritedKind);
      }
      return;
    }

    let currentUsername = inheritedUsername;
    let currentOwnerId = inheritedOwnerId;
    let currentHighlightId = inheritedHighlightId;
    let currentKind = inheritedKind;

    if (obj.user && typeof obj.user === 'object') {
      if (typeof obj.user.username === 'string') {
        currentUsername = obj.user.username.toLowerCase();
      }
      if (obj.user.pk || obj.user.id) {
        currentOwnerId = String(obj.user.pk || obj.user.id);
      }
      recordUser(obj.user, currentOwnerId);
    } else if (obj.owner && typeof obj.owner === 'object') {
      if (typeof obj.owner.username === 'string') {
        currentUsername = obj.owner.username.toLowerCase();
      }
      if (obj.owner.pk || obj.owner.id) {
        currentOwnerId = String(obj.owner.pk || obj.owner.id);
      }
      recordUser(obj.owner, currentOwnerId);
    }

    // Extract Story Tray directory even when items[] have not been prefetched yet
    if (Array.isArray(obj.tray)) {
      for (const trayEntry of obj.tray) {
        if (!trayEntry || typeof trayEntry !== 'object') continue;
        const trayId =
          trayEntry.id !== undefined && !String(trayEntry.id).startsWith('highlight:')
            ? String(trayEntry.id)
            : undefined;
        recordUser(trayEntry.user || trayEntry.owner, trayId, true);
        if (Array.isArray(trayEntry.items) && trayEntry.items.length > 0) {
          processStoryReelObject(trayEntry);
        }
      }
    }

    // Extract Polaris route-definition payloads (/ajax/bulk-route-definitions/)
    if (obj.payloads && typeof obj.payloads === 'object' && !Array.isArray(obj.payloads)) {
      extractRouteDefinitionUsers(obj.payloads);
    }

    // Handle Story / Highlight reel objects explicitly to preserve exact slide order & isolation
    if (Array.isArray(obj.items) && obj.items.length > 0 && (obj.reel_type || obj.expiring_at || String(obj.id || '').startsWith('highlight:') || obj.latest_reel_media !== undefined)) {
      processStoryReelObject(obj);
      return;
    }

    if (typeof obj.id === 'string' && obj.id.startsWith('highlight:')) {
      currentHighlightId = obj.id.replace('highlight:', '');
      currentKind = 'highlight';
    }

    if (obj.product_type === 'clips' || obj.clips_metadata) {
      currentKind = 'reel';
    }

    // Handle reels dictionaries (REST /feed/reels_media/ or GraphQL reels_media)
    if (obj.reels && typeof obj.reels === 'object' && !Array.isArray(obj.reels)) {
      for (const reelVal of Object.values(obj.reels)) {
        processStoryReelObject(reelVal);
      }
    }
    if (Array.isArray(obj.reels_media)) {
      for (const reelVal of obj.reels_media) {
        processStoryReelObject(reelVal);
      }
    }

    // Extract Carousel & Single Post entries keyed by shortcode
    const shortcode = obj.shortcode || obj.code ? String(obj.shortcode || obj.code) : undefined;
    if (shortcode) {
      const username = currentUsername || 'instagram_user';
      const sidecarEdges = obj.edge_sidecar_to_children?.edges;
      const carouselMedia = obj.carousel_media;

      if (Array.isArray(sidecarEdges) && sidecarEdges.length > 0) {
        const items: Array<{ url: string; ext: 'mp4' | 'jpg'; index: number }> = [];
        sidecarEdges.forEach((edge: any, index: number) => {
          const node = edge?.node;
          if (!node) return;
          const vUrl = (node.is_video || node.video_versions || node.video_url) ? pickBestVideoUrl(node) : '';
          if (vUrl) {
            items.push({ url: vUrl, ext: 'mp4', index });
          } else {
            const imgUrl = pickBestImageUrl(node);
            if (imgUrl) items.push({ url: imgUrl, ext: 'jpg', index });
          }
        });
        if (items.length > 0) {
          postMap[shortcode] = { shortcode, username, isCarousel: items.length > 1, items };
        }
      } else if (Array.isArray(carouselMedia) && carouselMedia.length > 0) {
        const items: Array<{ url: string; ext: 'mp4' | 'jpg'; index: number }> = [];
        carouselMedia.forEach((m: any, index: number) => {
          const vUrl = pickBestVideoUrl(m);
          if (vUrl) {
            items.push({ url: vUrl, ext: 'mp4', index });
          } else {
            const imgUrl = pickBestImageUrl(m);
            if (imgUrl) items.push({ url: imgUrl, ext: 'jpg', index });
          }
        });
        if (items.length > 0) {
          postMap[shortcode] = { shortcode, username, isCarousel: items.length > 1, items };
        }
      } else {
        // Single post / reel (support both REST video_versions/image_versions2 AND GraphQL video_url/display_url)
        const vUrl = pickBestVideoUrl(obj);
        const imgUrl = vUrl ? '' : pickBestImageUrl(obj);
        const bestUrl = vUrl || imgUrl;
        if (bestUrl) {
          const ext: 'mp4' | 'jpg' = vUrl ? 'mp4' : 'jpg';
          postMap[shortcode] = {
            shortcode,
            username,
            isCarousel: false,
            items: [{ url: bestUrl, ext, index: 0 }],
          };
        }
      }
    }

    // Extract individual media items (Stories, Reels, Posts)
    const hasMediaProps = Boolean(
      obj.video_versions ||
        obj.image_versions2 ||
        obj.video_url ||
        (obj.display_url && (obj.id || obj.pk || shortcode))
    );

    if (hasMediaProps && (obj.pk || obj.id || shortcode)) {
      const fullId = String(obj.pk || obj.id || shortcode);
      const rawId = fullId.match(/^(\d+)_\d+$/)?.[1] || fullId.replace(/_user$/, '');
      const username = currentUsername || 'instagram_user';
      const vUrl = pickBestVideoUrl(obj);
      const imgUrl = vUrl ? '' : pickBestImageUrl(obj);
      const mediaUrl = vUrl || imgUrl;

      if (mediaUrl && rawId) {
        const resolvedKind: ExtractedKind =
          currentKind ||
          (currentHighlightId ? 'highlight' : obj.product_type === 'clips' ? 'reel' : shortcode ? 'post' : 'story');

        const entry: ExtractedMediaEntry = {
          id: rawId,
          url: mediaUrl,
          ext: vUrl ? 'mp4' : 'jpg',
          username,
          shortcode,
          highlightId: currentHighlightId,
          kind: resolvedKind,
          ownerId: currentOwnerId,
        };

        mediaMap[rawId] = entry;
        if (fullId !== rawId) {
          mediaMap[fullId] = { ...entry, id: fullId };
        }
        if (shortcode) {
          mediaMap[shortcode] = entry;
        }
      }
    }

    for (const k of Object.keys(obj)) {
      walk(obj[k], depth + 1, currentUsername, currentOwnerId, currentHighlightId, currentKind);
    }
  }

  walk(data, 0);
  return { mediaMap, postMap, reelsMap, userMap };
}

/**
 * Checks whether a parsed JSON payload is a story viewer list response (REST or GraphQL).
 */
export function isViewerListResponse(url: string, json: any): boolean {
  if (!json || typeof json !== 'object') return false;
  if (url.includes('list_reel_media_viewer')) return true;

  const data = json.data;
  if (data && typeof data === 'object') {
    if (
      data.xdt_api__v1__media__list_reel_media_viewer ||
      data.story_viewers ||
      data.media?.story_viewers ||
      data.media?.users
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether a parsed JSON payload contains story/highlight reels metadata (REST or GraphQL).
 */
export function isStoryReelResponse(url: string, json: any): boolean {
  if (!json || typeof json !== 'object') return false;

  const isReelUrl =
    url.includes('reels_media') ||
    url.includes('user_story_feed') ||
    url.includes('/api/graphql') ||
    url.includes('/graphql/query');

  if (!isReelUrl) return false;

  if (json.reels || json.reels_media) return true;
  if (json.data && typeof json.data === 'object') {
    const d = json.data;
    if (
      d.xdt_api__v1__feed__reels_media ||
      d.xdt_api__v1__feed__reels_tray ||
      d.reels_media ||
      d.reels
    ) {
      return true;
    }
  }
  return false;
}
