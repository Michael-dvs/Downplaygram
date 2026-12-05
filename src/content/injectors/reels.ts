/**
 * Downplaygram Reels Injector
 * Injects download buttons into Instagram Reels action bars, anchored directly above the Like button.
 */

import { extractCurrentReelMedia } from '../../lib/media-sniffer';
import { safeSendMessage } from '../../lib/runtime';
import { sanitizeName, sanitizeUsername } from '../../lib/sanitizer';
import { showDownloadToast } from '../../lib/downloader';
import { iconSpinner, iconSuccess, iconError, iconDownload } from '../../ui/icons';

const REEL_BTN_CLASS = 'downplaygram-reel-dl-btn';

export function injectReelsButtons(): void {
  if (typeof window === 'undefined' || !window.location || !window.location.pathname.includes('/reel')) {
    return;
  }

  const allSvgs = Array.from(document.querySelectorAll<SVGElement>('svg'));

  const likeSvgs = allSvgs.filter((svg) => {
    // Reject tiny comment-item hearts inside comment drawer lists
    if (typeof svg.closest === 'function' && svg.closest('ul')) {
      return false;
    }
    if (typeof svg.getBoundingClientRect === 'function') {
      const rect = svg.getBoundingClientRect();
      if (rect && rect.width > 0 && rect.width < 18) {
        return false;
      }
    }

    const aria = (
      svg.getAttribute('aria-label') ||
      svg.closest?.('button, div[role="button"]')?.getAttribute('aria-label') ||
      ''
    ).toLowerCase();
    return (
      aria === 'like' ||
      aria === 'suka' ||
      aria === 'unlike' ||
      aria === 'batal suka' ||
      aria.includes('like') ||
      aria.includes('suka')
    );
  });

  likeSvgs.forEach((likeSvg) => {
    const likeBtnWrapper = likeSvg.closest<HTMLElement>('div[role="button"], button');
    if (!likeBtnWrapper) return;

    const actionItemContainer = likeBtnWrapper.parentElement;
    if (!actionItemContainer || !actionItemContainer.parentElement) return;

    const columnContainer = actionItemContainer.parentElement;

    if (columnContainer.querySelector(`.${REEL_BTN_CLASS}`)) {
      return;
    }

    const btnWrapper = document.createElement('div');
    btnWrapper.className = `${REEL_BTN_CLASS} downplaygram-reel-wrapper`;
    btnWrapper.style.cssText = `
      display: flex !important;
      flex-direction: column !important;
      align-items: center !important;
      justify-content: center !important;
      margin-bottom: 16px !important;
      z-index: 50 !important;
    `;

    const dlBtn = document.createElement('button');
    dlBtn.type = 'button';
    dlBtn.setAttribute('aria-label', 'Unduh Reel');
    dlBtn.title = 'Unduh Reel Ini (Downplaygram)';
    dlBtn.style.cssText = `
      display: flex !important;
      align-items: center !important;
      justify-content: center !important;
      background: transparent !important;
      border: none !important;
      cursor: pointer !important;
      padding: 8px !important;
      color: #ffffff !important;
      transition: transform 0.15s ease, opacity 0.15s ease !important;
    `;

    dlBtn.innerHTML = iconDownload(24, '#ffffff');

    dlBtn.onmouseenter = () => {
      dlBtn.style.transform = 'scale(1.15)';
      dlBtn.style.opacity = '0.85';
    };
    dlBtn.onmouseleave = () => {
      dlBtn.style.transform = 'scale(1)';
      dlBtn.style.opacity = '1';
    };

    dlBtn.addEventListener('click', async (e) => {
      e.preventDefault();
      e.stopPropagation();

      const origHtml = dlBtn.innerHTML;
      dlBtn.innerHTML = iconSpinner(18, '#ffffff');
      dlBtn.disabled = true;

      try {
        const media = await extractCurrentReelMedia(dlBtn);
        if (!media || !media.url) {
          console.warn('[Downplaygram] Reels media belum siap.');
          dlBtn.innerHTML = iconError(18, '#ef4444');
          showDownloadToast('Video Reel belum siap. Tunggu video termuat lalu coba lagi.', 'error');
          setTimeout(() => {
            dlBtn.innerHTML = origHtml;
            dlBtn.disabled = false;
          }, 1500);
          return;
        }

        const safeUser = sanitizeUsername(media.username || 'instagram_reel');
        const codePart = media.shortcode ? sanitizeName(media.shortcode, 'reel') : String(Date.now());
        const downloadPath = `Downplaygram/${safeUser}/reels/reel_${codePart}.mp4`;

        const res = await safeSendMessage<{ success?: boolean; error?: string }>({
          action: 'DOWNLOAD_MEDIA',
          payload: {
            url: media.url,
            filename: downloadPath,
            filepath: downloadPath,
          },
        });

        if (res && res.success === false) {
          dlBtn.innerHTML = iconError(18, '#ef4444');
          showDownloadToast(`Gagal mengunduh Reel: ${res.error || 'Error Chrome downloads'}`, 'error');
        } else {
          dlBtn.innerHTML = iconSuccess(18, '#22c55e');
        }
        setTimeout(() => {
          dlBtn.innerHTML = origHtml;
          dlBtn.disabled = false;
        }, 1500);
      } catch (err) {
        console.error('[Downplaygram] Gagal mengunduh reel:', err);
        dlBtn.innerHTML = iconError(18, '#ef4444');
        setTimeout(() => {
          dlBtn.innerHTML = origHtml;
          dlBtn.disabled = false;
        }, 1500);
      }
    });

    btnWrapper.appendChild(dlBtn);
    actionItemContainer.insertAdjacentElement('beforebegin', btnWrapper);
  });
}

export const injectReelButton = injectReelsButtons;
