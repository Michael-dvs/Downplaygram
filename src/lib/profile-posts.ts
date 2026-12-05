/**
 * Downplaygram Profile Bulk Post Fetcher
 * Safely paginates a user's Instagram profile feed with rate-limit protection,
 * abort support, and full carousel media expansion.
 */

import { buildIgHeaders } from './ig-headers';
import { isDashChunk } from './media-sniffer';
import { buildDownloadPath, formatPostFilename, sanitizeUsername } from './sanitizer';
import { resolveInstagramUser } from './user-resolver';

export interface ProfilePostFile {
  shortcode: string;
  url: string;
  ext: 'mp4' | 'jpg';
  slideIndex: number;
  filepath: string;
}

export interface ProfileScanOptions {
  maxPosts?: number | 'all';
  mediaFilter?: 'all' | 'photo' | 'video';
  signal?: AbortSignal;
  pageDelayMs?: number;
  onPageProgress?: (postsScanned: number, filesCollected: number) => void;
}

export interface ProfileScanResult {
  username: string;
  postsScanned: number;
  files: ProfilePostFile[];
  stoppedReason?: 'completed' | 'limit_reached' | 'aborted' | 'rate_limited';
}

function selectBestProgressiveVideo(node: any): string {
  if (!node || typeof node !== 'object') return '';
  if (Array.isArray(node.video_versions) && node.video_versions.length > 0) {
    const valid = node.video_versions.filter(
      (v: any) => v?.url && !isDashChunk(v.url) && !v.url.startsWith('blob:')
    );
    if (valid.length > 0) {
      valid.sort(
        (a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
      );
      return valid[0].url;
    }
  }
  if (typeof node.video_url === 'string' && node.video_url && !isDashChunk(node.video_url) && !node.video_url.startsWith('blob:')) {
    return node.video_url;
  }
  return '';
}

function selectBestImage(node: any): string {
  if (!node || typeof node !== 'object') return '';
  const candidates = node.image_versions2?.candidates;
  if (Array.isArray(candidates) && candidates.length > 0) {
    const sorted = [...candidates]
      .filter((c: any) => c?.url)
      .sort((a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0));
    if (sorted[0]?.url) return sorted[0].url;
  }
  if (Array.isArray(node.display_resources) && node.display_resources.length > 0) {
    const sorted = [...node.display_resources]
      .filter((r: any) => r?.src)
      .sort((a: any, b: any) => (b.config_width || 0) - (a.config_width || 0));
    if (sorted[0]?.src) return sorted[0].src;
  }
  return node.display_url || '';
}

function extractFilesFromPostItem(
  item: any,
  username: string,
  mediaFilter: 'all' | 'photo' | 'video'
): ProfilePostFile[] {
  if (!item || typeof item !== 'object') return [];

  const shortcode = String(item.code || item.shortcode || item.pk || item.id || Date.now());
  const postOwner = sanitizeUsername(item.user?.username || item.owner?.username || username);
  const files: ProfilePostFile[] = [];

  const children = item.carousel_media || item.edge_sidecar_to_children?.edges;
  if (Array.isArray(children) && children.length > 0) {
    children.forEach((rawChild: any, idx: number) => {
      const child = rawChild?.node || rawChild;
      if (!child) return;
      const isVid = child.media_type === 2 || child.is_video === true || Boolean(child.video_versions || child.video_url);
      const url = isVid ? selectBestProgressiveVideo(child) : selectBestImage(child);
      if (!url) return;

      const ext: 'mp4' | 'jpg' = isVid ? 'mp4' : 'jpg';
      if (mediaFilter === 'photo' && ext !== 'jpg') return;
      if (mediaFilter === 'video' && ext !== 'mp4') return;

      const filename = formatPostFilename(shortcode, idx + 1, ext);
      files.push({
        shortcode,
        url,
        ext,
        slideIndex: idx + 1,
        filepath: buildDownloadPath({ username: postOwner, type: 'posts', filename }),
      });
    });
    return files;
  }

  const isVid = item.media_type === 2 || item.is_video === true || Boolean(item.video_versions || item.video_url);
  const url = isVid ? selectBestProgressiveVideo(item) : selectBestImage(item);
  if (!url) return files;

  const ext: 'mp4' | 'jpg' = isVid ? 'mp4' : 'jpg';
  if (mediaFilter === 'photo' && ext !== 'jpg') return files;
  if (mediaFilter === 'video' && ext !== 'mp4') return files;

  const filename = formatPostFilename(shortcode, 0, ext);
  files.push({
    shortcode,
    url,
    ext,
    slideIndex: 0,
    filepath: buildDownloadPath({ username: postOwner, type: 'posts', filename }),
  });

  return files;
}

async function resolveProfileUserId(username: string): Promise<string | null> {
  const result = await resolveInstagramUser(username);
  return result.user?.userId || null;
}

/**
 * Paginates and collects downloadable files for a user's profile posts.
 */
export async function fetchProfilePostsBatch(
  rawUsername: string,
  options?: ProfileScanOptions
): Promise<ProfileScanResult> {
  const username = sanitizeUsername(rawUsername).toLowerCase();
  if (!username || username === 'anonymous') {
    throw new Error('Username profil tidak valid.');
  }

  const maxPosts = options?.maxPosts ?? 24;
  const mediaFilter = options?.mediaFilter ?? 'all';
  const signal = options?.signal;
  const headers = buildIgHeaders();

  const files: ProfilePostFile[] = [];
  const seenShortcodes = new Set<string>();
  let postsScanned = 0;
  let nextMaxId: string | null = null;
  let fallbackUserId: string | null = null;
  let stoppedReason: ProfileScanResult['stoppedReason'] = 'completed';

  while (true) {
    if (signal?.aborted) {
      stoppedReason = 'aborted';
      break;
    }

    const baseUrl = fallbackUserId
      ? `https://www.instagram.com/api/v1/feed/user/${encodeURIComponent(fallbackUserId)}/?count=12`
      : `https://www.instagram.com/api/v1/feed/user/${encodeURIComponent(username)}/username/?count=12`;

    const url = nextMaxId ? `${baseUrl}&max_id=${encodeURIComponent(nextMaxId)}` : baseUrl;

    let res: Response;
    try {
      res = await fetch(url, { method: 'GET', headers, credentials: 'include', signal });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        stoppedReason = 'aborted';
        break;
      }
      throw new Error(`Koneksi gagal saat memindai postingan: ${err?.message || 'Network error'}`);
    }

    if (res.status === 429 || res.status >= 500) {
      if (files.length > 0) {
        stoppedReason = 'rate_limited';
        break;
      }
      throw new Error(`Instagram membatasi permintaan sementara (HTTP ${res.status}). Coba beberapa menit lagi.`);
    }

    // Fallback to numeric userId endpoint if username endpoint fails on page 1
    if (!res.ok && !fallbackUserId && !nextMaxId) {
      const uid = await resolveProfileUserId(username);
      if (uid) {
        fallbackUserId = uid;
        continue;
      }
    }

    if (res.status === 401 || res.status === 403) {
      throw new Error('Akun bersifat privat atau sesi login diperlukan untuk mengunduh postingan ini.');
    }

    if (!res.ok) {
      throw new Error(`Gagal memuat postingan profil (HTTP ${res.status}).`);
    }

    const ct = res.headers?.get?.('content-type') || '';
    if (ct && !ct.toLowerCase().includes('json')) {
      throw new Error('Respons server tidak valid (bukan JSON). Pastikan Anda login di Instagram.');
    }

    const data = await res.json();
    const items = Array.isArray(data?.items) ? data.items : [];

    if (items.length === 0) {
      break;
    }

    for (const item of items) {
      const code = String(item.code || item.shortcode || item.pk || item.id || '');
      if (code && seenShortcodes.has(code)) continue;
      if (code) seenShortcodes.add(code);

      postsScanned++;
      const extracted = extractFilesFromPostItem(item, username, mediaFilter);
      files.push(...extracted);

      if (typeof maxPosts === 'number' && postsScanned >= maxPosts) {
        stoppedReason = 'limit_reached';
        break;
      }
    }

    options?.onPageProgress?.(postsScanned, files.length);

    if (stoppedReason === 'limit_reached') {
      break;
    }

    const moreAvailable = data?.more_available !== false;
    nextMaxId = data?.next_max_id ? String(data.next_max_id) : null;
    if (!moreAvailable || !nextMaxId) {
      break;
    }

    // Rate-limit protection delay between API pages
    const delayMs =
      options?.pageDelayMs !== undefined
        ? options.pageDelayMs
        : 1500 + Math.floor(Math.random() * 1000);
    if (delayMs > 0) {
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }

  return {
    username,
    postsScanned,
    files,
    stoppedReason,
  };
}
