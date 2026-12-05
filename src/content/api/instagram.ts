/**
 * Downplaygram Instagram Content API Helper
 * Extracts highlight IDs and fetches highlight items via Background Service Worker to bypass CORS & CSP.
 */

import { buildIgHeaders } from '../../lib/ig-headers';

/**
 * Ekstraksi Highlight ID dari URL saat ini
 * Format URL: /stories/highlights/180234567890/
 */
export function extractHighlightIdFromUrl(): string | null {
  if (typeof window === 'undefined' || !window.location) return null;
  const match = window.location.pathname.match(/\/stories\/highlights\/([A-Za-z0-9_-]+)/i);
  return match?.[1] ?? null;
}

function parseHighlightReelFromData(data: any, highlightId: string): any[] | null {
  const reels = data?.reels || data?.reels_media || data?.data?.xdt_api__v1__feed__reels_media?.reels_media;
  if (!reels) return null;

  const reelKey = highlightId.startsWith('highlight:') ? highlightId : `highlight:${highlightId}`;
  const highlightReel =
    (typeof reels === 'object' && !Array.isArray(reels)
      ? reels[reelKey] || reels[highlightId]
      : null) ||
    (Array.isArray(reels)
      ? reels.find((r: any) => r.id === reelKey || r.id === highlightId) || reels[0]
      : null);

  if (!highlightReel || !highlightReel.items) {
    return null;
  }

  return highlightReel.items;
}

/**
 * Fetch media items di dalam sebuah Highlight
 */
export async function fetchHighlightItems(highlightId: string): Promise<any[]> {
  const formattedReelId = highlightId.startsWith('highlight:') ? highlightId : `highlight:${highlightId}`;

  // 1. Delegasikan request ke Background Service Worker untuk bypass CORS & baca HttpOnly cookies
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    try {
      const items = await new Promise<any[]>((resolve, reject) => {
        chrome.runtime.sendMessage(
          { action: 'FETCH_HIGHLIGHT_MEDIA', highlightId },
          (response) => {
            if (chrome.runtime.lastError) {
              return reject(new Error(chrome.runtime.lastError.message));
            }
            if (!response || !response.success) {
              return reject(new Error(response?.error || 'Failed to fetch highlight data'));
            }

            const parsedItems = parseHighlightReelFromData(response.data, highlightId);
            if (!parsedItems) {
              return reject(new Error('Highlight items not found in response'));
            }
            resolve(parsedItems);
          }
        );
      });
      return items;
    } catch (bgErr) {
      // Fallback to authenticated in-page fetch if background relay failed
      if (typeof fetch !== 'function') {
        throw bgErr;
      }
    }
  }

  // 2. Fallback direct fetch dengan session credentials + CSRF
  const res = await fetch(
    `https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=${encodeURIComponent(formattedReelId)}`,
    {
      method: 'GET',
      headers: buildIgHeaders(),
      credentials: 'include',
    }
  );

  if (!res.ok) {
    throw new Error(`HTTP ${res.status}: Failed to fetch highlight data`);
  }

  const data = await res.json();
  const parsedItems = parseHighlightReelFromData(data, highlightId);
  if (!parsedItems) {
    throw new Error('Highlight items not found in response');
  }
  return parsedItems;
}
