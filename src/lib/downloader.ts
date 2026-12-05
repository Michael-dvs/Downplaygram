/**
 * Downplaygram Downloader Library
 * Coordinates media downloading with the background service worker,
 * ensuring accurate success/failure propagation, toast feedback, and throttle delays.
 */

export interface DownloadItem {
  url: string;
  filepath: string;
}

export interface DownloadResponse {
  success: boolean;
  downloadId?: number;
  error?: string;
}

import { isExtensionContextValid, safeSendMessage } from './runtime';

/**
 * Displays a concise non-blocking feedback toast on the page.
 */
export function showDownloadToast(message: string, variant: 'info' | 'error' | 'success' = 'info'): void {
  if (typeof document === 'undefined' || !document.body) return;
  const existing = document.getElementById('downplaygram-dl-toast');
  if (existing) existing.remove();

  const accent =
    variant === 'error' ? '#ef4444' : variant === 'success' ? '#22c55e' : '#5b8ec7';

  const toast = document.createElement('div');
  toast.id = 'downplaygram-dl-toast';
  toast.style.cssText = `
    position: fixed;
    bottom: 24px;
    left: 50%;
    transform: translateX(-50%);
    background: rgba(17, 17, 19, 0.96);
    color: #fafafa;
    border: 1px solid ${accent};
    padding: 9px 16px;
    border-radius: 10px;
    font-size: 12.5px;
    font-weight: 500;
    z-index: 2147483647;
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55);
    max-width: min(420px, calc(100vw - 32px));
    text-align: center;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  `;
  toast.textContent = message;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 3500);
}

/**
 * Triggers download of a single media item via background service worker.
 */
export async function downloadFile(
  url: string,
  filepath: string,
  options?: { silent?: boolean }
): Promise<DownloadResponse> {
  if (!url || !filepath) {
    return { success: false, error: 'Missing URL or filepath' };
  }

  if (!isExtensionContextValid()) {
    console.warn('[Downplaygram] Extension context invalidated. Refresh tab required.');
    return { success: false, error: 'Extension context invalidated' };
  }

  try {
    const response = await safeSendMessage<DownloadResponse>({
      action: 'DOWNLOAD_MEDIA',
      payload: { url, filepath, filename: filepath },
    });

    if (!response) {
      const errMsg = 'Gagal terhubung ke background downloader.';
      if (!options?.silent) showDownloadToast(errMsg, 'error');
      return { success: false, error: errMsg };
    }

    if (response.success === false) {
      const errMsg = response.error || 'Unduhan gagal.';
      if (!options?.silent) showDownloadToast(`Gagal mengunduh: ${errMsg}`, 'error');
      return { success: false, error: errMsg };
    }

    return response;
  } catch (err: any) {
    const errMsg = err?.message || 'Download failed';
    console.error('[Downplaygram] Download message failed:', err);
    if (!options?.silent) showDownloadToast(`Gagal mengunduh: ${errMsg}`, 'error');
    return { success: false, error: errMsg };
  }
}

/**
 * Triggers sequential batch downloading with a throttle interval (default 500ms).
 */
export async function downloadBatch(
  items: DownloadItem[],
  throttleMs = 500,
  onProgress?: (current: number, total: number) => void,
  options?: { signal?: AbortSignal; silent?: boolean }
): Promise<{ successful: number; failed: number }> {
  let successful = 0;
  let failed = 0;

  for (let i = 0; i < items.length; i++) {
    if (options?.signal?.aborted) break;

    const item = items[i];
    if (!item) continue;
    const res = await downloadFile(item.url, item.filepath, { silent: true });
    if (res.success) {
      successful++;
    } else {
      failed++;
    }

    if (onProgress) {
      onProgress(i + 1, items.length);
    }

    if (i < items.length - 1 && throttleMs > 0 && !options?.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, throttleMs));
    }
  }

  if (failed > 0 && !options?.silent) {
    showDownloadToast(
      `Selesai: ${successful} berhasil, ${failed} gagal diunduh.`,
      successful > 0 ? 'info' : 'error'
    );
  }

  return { successful, failed };
}
