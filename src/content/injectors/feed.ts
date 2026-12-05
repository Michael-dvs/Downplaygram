/**
 * Downplaygram Feed & Carousel Post Injector
 * Supports Feed articles, standalone /p/ pages, and post modal dialogs.
 * Prioritizes GraphQL/SSR intercepted media cache, falling back to authenticated API & DOM sniffer.
 */

import {
  extractPostShortcode,
  fetchAllMediaFromPostLink,
  extractDirectActiveMediaFromDOM,
  extractUsernameFromPostElement,
  getPreciseActiveSlideIndex,
  getRealSlideCounts,
  isDashChunk,
} from '../../lib/media-sniffer';
import { getHydratedCache, postMediaCache, storyMediaCache } from '../../lib/media-cache';
import { safeSendMessage } from '../../lib/runtime';
import { sanitizeUsername } from '../../lib/sanitizer';
import { showDownloadToast } from '../../lib/downloader';
import { iconSpinner, iconSuccess, iconError, iconDownload } from '../../ui/icons';
import { SYSTEM_FONT_FAMILY, injectGlobalThemeStyles } from '../../ui/theme';

let activeFeedPopupCloser: (() => void) | null = null;
let isFeedOutsideClickBound = false;

function ensureFeedOutsideClickListener(): void {
  if (isFeedOutsideClickBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return;
  }
  isFeedOutsideClickBound = true;
  document.addEventListener('click', (e) => {
    const target = e.target as Node | null;
    const openPopups = document.querySelectorAll<HTMLElement>('.downplaygram-carousel-popup');
    openPopups.forEach((popup) => {
      if (popup.style.display === 'flex' && popup.parentElement && (!target || !popup.parentElement.contains(target))) {
        popup.style.display = 'none';
      }
    });
  });
}

function findSaveOrActionAnchor(post: HTMLElement): HTMLElement | null {
  // 1. Save/Bookmark icon (both unsaved and already-saved states: Save/Remove/Simpan/Hapus)
  const saveEl = post.querySelector<HTMLElement>(
    [
      'svg[aria-label*="Save"]',
      'svg[aria-label*="Simpan"]',
      'svg[aria-label*="Bookmark"]',
      'svg[aria-label*="Remove"]',
      'svg[aria-label*="Hapus"]',
      'button[aria-label*="Save"]',
      'button[aria-label*="Simpan"]',
      'button[aria-label*="Remove"]',
      'div[role="button"][aria-label*="Save"]',
      'div[role="button"][aria-label*="Remove"]',
    ].join(', ')
  );

  if (saveEl) {
    const wrapper = saveEl.closest<HTMLElement>('div[role="button"], button') || saveEl.parentElement;
    if (wrapper && wrapper.parentElement) {
      return wrapper;
    }
  }

  // 2. Fallback: find Share/Comment action bar and return rightmost button wrapper
  const shareOrComment = post.querySelector<HTMLElement>(
    'svg[aria-label*="Share"], svg[aria-label*="Bagikan"], svg[aria-label*="Comment"], svg[aria-label*="Komentar"]'
  );
  if (shareOrComment) {
    const btn = shareOrComment.closest<HTMLElement>('div[role="button"], button');
    const row = btn?.parentElement?.parentElement || btn?.parentElement;
    if (row && row.lastElementChild instanceof HTMLElement) {
      return row.lastElementChild;
    }
  }

  return null;
}

export function injectFeedButtons(): void {
  if (typeof window !== 'undefined' && window.location?.pathname?.startsWith('/stories/')) {
    return;
  }

  ensureFeedOutsideClickListener();

  const articles = Array.from(document.querySelectorAll<HTMLElement>('article'));
  const standaloneDialogs = Array.from(document.querySelectorAll<HTMLElement>('div[role="dialog"]')).filter(
    (dialog) =>
      !dialog.querySelector('article') &&
      Boolean(dialog.querySelector('a[href*="/p/"], a[href*="/reel/"], time, img, video'))
  );

  const postContainers = [...articles, ...standaloneDialogs];

  postContainers.forEach((post) => {
    if (post.getAttribute('data-downplaygram-done') === 'true') return;

    const actionWrapper = findSaveOrActionAnchor(post);
    if (!actionWrapper || !actionWrapper.parentElement) return;

    if (
      post.querySelector('.downplaygram-feed-container') ||
      actionWrapper.parentElement.querySelector('.downplaygram-feed-container')
    ) {
      post.setAttribute('data-downplaygram-done', 'true');
      return;
    }

    const parentRow = actionWrapper.parentElement;
    parentRow.style.display = 'inline-flex';
    parentRow.style.alignItems = 'center';
    parentRow.style.flexDirection = 'row';

    attachFeedDownloadButton(post, actionWrapper);
    post.setAttribute('data-downplaygram-done', 'true');
  });
}

/**
 * Creates an adaptive feed download button honoring Instagram dark/light modes.
 */
export function createFeedDownloadButton(): HTMLButtonElement {
  injectGlobalThemeStyles();

  const dlBtn = document.createElement('button');
  dlBtn.type = 'button';
  dlBtn.setAttribute('aria-label', 'Unduh Media');
  dlBtn.setAttribute('title', 'Unduh Media (Downplaygram)');
  dlBtn.title = 'Unduh Media (Downplaygram)';

  dlBtn.style.cssText = `
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    background: transparent !important;
    border: none !important;
    cursor: pointer !important;
    padding: 8px !important;
    margin: 0 !important;
    color: inherit !important;
    flex-shrink: 0 !important;
    box-sizing: border-box !important;
    transition: opacity 0.15s ease, transform 0.1s ease !important;
    outline: none !important;
  `;
  dlBtn.style.color = 'inherit';

  dlBtn.innerHTML = iconDownload(24, 'currentColor');

  dlBtn.onmouseenter = () => {
    dlBtn.style.opacity = '0.65';
  };
  dlBtn.onmouseleave = () => {
    dlBtn.style.opacity = '1';
    dlBtn.style.transform = 'scale(1)';
  };
  dlBtn.onmousedown = () => {
    dlBtn.style.transform = 'scale(0.92)';
  };
  dlBtn.onmouseup = () => {
    dlBtn.style.transform = 'scale(1)';
  };

  return dlBtn;
}

function attachFeedDownloadButton(post: HTMLElement, actionWrapper: HTMLElement): void {
  const container = document.createElement('div');
  container.className = 'downplaygram-feed-container downplaygram-feed-btn downplaygram-btn-container';
  container.style.cssText =
    'position: relative; display: inline-flex; align-items: center; justify-content: center; margin-right: 12px;';

  const mainBtn = createFeedDownloadButton();

  const popupMenu = document.createElement('div');
  popupMenu.className = 'downplaygram-carousel-popup';
  popupMenu.style.cssText = `
    position: absolute !important;
    bottom: calc(100% + 8px) !important;
    right: 0 !important;
    background: rgba(17, 17, 19, 0.96) !important;
    border: 1px solid rgba(255, 255, 255, 0.12) !important;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.5) !important;
    border-radius: 12px !important;
    padding: 6px !important;
    display: none;
    flex-direction: column !important;
    gap: 2px !important;
    min-width: 220px !important;
    z-index: 10000 !important;
    font-family: ${SYSTEM_FONT_FAMILY} !important;
    backdrop-filter: blur(8px) !important;
    -webkit-backdrop-filter: blur(8px) !important;
  `;

  const closePopup = () => {
    popupMenu.style.display = 'none';
  };

  mainBtn.onclick = async (e) => {
    e.stopPropagation();

    const isCarousel = checkIfCarousel(post);

    if (!isCarousel) {
      closePopup();
      await handleDownloadSinglePost(post, mainBtn);
    } else {
      if (popupMenu.style.display === 'flex') {
        closePopup();
      } else {
        activeFeedPopupCloser?.();
        activeFeedPopupCloser = closePopup;
        renderFeedPopupOptions(post, popupMenu, closePopup, mainBtn);
        popupMenu.style.display = 'flex';
      }
    }
  };

  container.appendChild(mainBtn);
  container.appendChild(popupMenu);

  actionWrapper.parentElement!.insertBefore(container, actionWrapper);
}

function checkIfCarousel(post: HTMLElement): boolean {
  const shortcode = extractPostShortcode(post);
  if (shortcode && postMediaCache.get(shortcode)?.isCarousel) {
    return true;
  }
  return Boolean(
    post.querySelector(
      'button[aria-label*="Next"], button[aria-label*="Selanjutnya"], div[role="tablist"], div._acnb, ul li + li'
    )
  );
}

function renderFeedPopupOptions(
  post: HTMLElement,
  popup: HTMLElement,
  closePopup: () => void,
  btn: HTMLButtonElement
): void {
  popup.innerHTML = '';

  const btnActive = document.createElement('button');
  btnActive.type = 'button';
  btnActive.style.cssText = getOptionStyle();
  btnActive.innerHTML = `
    <div style="display: flex; align-items: center; gap: 10px; width: 100%; color: #fafafa; font-family: ${SYSTEM_FONT_FAMILY};">
      ${iconDownload(18, 'currentColor')}
      <span style="font-size: 13px; font-weight: 500; line-height: 1.2;">Unduh slide yang tampil</span>
    </div>
  `;
  btnActive.onmouseenter = () => {
    btnActive.style.background = 'rgba(91, 142, 199, 0.22)';
  };
  btnActive.onmouseleave = () => {
    btnActive.style.background = 'transparent';
  };
  btnActive.onclick = async (e) => {
    e.stopPropagation();
    closePopup();
    await handleDownloadActiveSlide(post, btn);
  };

  const btnAll = document.createElement('button');
  btnAll.type = 'button';
  btnAll.style.cssText = getOptionStyle();
  btnAll.innerHTML = `
    <div style="display: flex; align-items: center; gap: 10px; width: 100%; color: #fafafa; font-family: ${SYSTEM_FONT_FAMILY};">
      ${iconDownload(18, 'currentColor')}
      <span style="font-size: 13px; font-weight: 500; line-height: 1.2;">Unduh semua media</span>
    </div>
  `;
  btnAll.onmouseenter = () => {
    btnAll.style.background = 'rgba(91, 142, 199, 0.22)';
  };
  btnAll.onmouseleave = () => {
    btnAll.style.background = 'transparent';
  };
  btnAll.onclick = async (e) => {
    e.stopPropagation();
    closePopup();
    await handleDownloadAllViaLink(post, btn);
  };

  popup.appendChild(btnActive);
  popup.appendChild(btnAll);
}

/**
 * Checks cache (GraphQL/SSR) first, then falls back to Instagram media API for a shortcode.
 */
async function resolvePostDataForShortcode(
  shortcode: string | null,
  expectedMinSlides = 1
): Promise<{ username: string; items: Array<{ url: string; ext: 'mp4' | 'jpg'; index: number }> } | null> {
  if (!shortcode) return null;
  getHydratedCache();

  const cachedPost = postMediaCache.get(shortcode);
  if (cachedPost && cachedPost.items.length >= expectedMinSlides) {
    return {
      username: cachedPost.username,
      items: cachedPost.items.map((it, idx) => ({
        url: it.url,
        ext: it.ext,
        index: idx + 1,
      })),
    };
  }

  const apiData = await fetchAllMediaFromPostLink(shortcode);
  if (apiData && apiData.items.length > 0) {
    return apiData;
  }

  if (cachedPost && cachedPost.items.length > 0) {
    return {
      username: cachedPost.username,
      items: cachedPost.items.map((it, idx) => ({
        url: it.url,
        ext: it.ext,
        index: idx + 1,
      })),
    };
  }

  const cachedMedia = storyMediaCache.get(shortcode);
  if (cachedMedia?.url) {
    return {
      username: cachedMedia.username,
      items: [{ url: cachedMedia.url, ext: cachedMedia.ext, index: 1 }],
    };
  }

  return null;
}

/**
 * Menangani pengunduhan postingan tunggal (Video Feed, Reels di Beranda, atau Foto Tunggal)
 */
export async function handleDownloadSinglePost(post: HTMLElement, btn: HTMLButtonElement): Promise<void> {
  const orig = btn.innerHTML;
  btn.innerHTML = iconSpinner(18, '#ffffff');
  btn.disabled = true;

  const shortcode = extractPostShortcode(post);
  const fallbackUsername = extractUsernameFromPostElement(post, 'instagram_user');

  try {
    // 1. Cache / API via Shortcode
    if (shortcode) {
      const postData = await resolvePostDataForShortcode(shortcode, 1);
      const item = postData?.items?.[0];
      if (postData && item?.url) {
        const safeUser = sanitizeUsername(postData.username || fallbackUsername);
        const downloadPath = `Downplaygram/${safeUser}/posts/${shortcode}_${Date.now()}.${item.ext}`;

        const res = await safeSendMessage<{ success?: boolean; error?: string }>({
          action: 'DOWNLOAD_MEDIA',
          payload: {
            url: item.url,
            filename: downloadPath,
            filepath: downloadPath,
          },
        });

        if (res && res.success === false) {
          btn.innerHTML = iconError(18, '#ef4444');
          showDownloadToast(`Gagal mengunduh: ${res.error || 'Error Chrome downloads'}`, 'error');
        } else {
          btn.innerHTML = iconSuccess(18, '#22c55e');
        }
        setTimeout(() => {
          btn.innerHTML = orig;
          btn.disabled = false;
        }, 1500);
        return;
      }
    }

    // 2. Cadangan: Ambil dari DOM
    const domMedia = extractDirectActiveMediaFromDOM(post);
    if (domMedia && domMedia.url) {
      const safeUser = sanitizeUsername(fallbackUsername);
      const downloadPath = `Downplaygram/${safeUser}/posts/post_${Date.now()}.${domMedia.ext}`;
      const res = await safeSendMessage<{ success?: boolean; error?: string }>({
        action: 'DOWNLOAD_MEDIA',
        payload: {
          url: domMedia.url,
          filename: downloadPath,
          filepath: downloadPath,
        },
      });

      if (res && res.success === false) {
        btn.innerHTML = iconError(18, '#ef4444');
        showDownloadToast(`Gagal mengunduh: ${res.error || 'Error Chrome downloads'}`, 'error');
      } else {
        btn.innerHTML = iconSuccess(18, '#22c55e');
      }
      setTimeout(() => {
        btn.innerHTML = orig;
        btn.disabled = false;
      }, 1500);
      return;
    }

    // 3. Cadangan terakhir untuk video blob: background webRequest sniffer
    const hasVideo = Boolean(post.querySelector?.('video'));
    if (hasVideo) {
      const bgMedia = await safeSendMessage<{ url?: string } | null>({
        action: 'GET_BACKGROUND_SNIFFED_MEDIA',
      });
      if (bgMedia?.url && !isDashChunk(bgMedia.url) && !bgMedia.url.startsWith('blob:')) {
        const safeUser = sanitizeUsername(fallbackUsername);
        const downloadPath = `Downplaygram/${safeUser}/posts/${shortcode || 'post'}_${Date.now()}.mp4`;
        const res = await safeSendMessage<{ success?: boolean; error?: string }>({
          action: 'DOWNLOAD_MEDIA',
          payload: { url: bgMedia.url, filename: downloadPath, filepath: downloadPath },
        });
        if (res && res.success === false) {
          btn.innerHTML = iconError(18, '#ef4444');
        } else {
          btn.innerHTML = iconSuccess(18, '#22c55e');
        }
        setTimeout(() => {
          btn.innerHTML = orig;
          btn.disabled = false;
        }, 1500);
        return;
      }
    }

    console.warn('[Downplaygram] Gagal mengekstrak postingan tunggal.');
    btn.innerHTML = iconError(18, '#ef4444');
    showDownloadToast('Media postingan belum siap. Coba putar video atau scroll sedikit.', 'error');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 1500);
  } catch (err) {
    console.error('[Downplaygram] Error downloading single post:', err);
    btn.innerHTML = iconError(18, '#ef4444');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 1500);
  }
}

/**
 * Menangani pengunduhan slide aktif pada postingan carousel (Foto atau Video)
 */
export async function handleDownloadActiveSlide(post: HTMLElement, btn: HTMLButtonElement): Promise<void> {
  const orig = btn.innerHTML;
  btn.innerHTML = iconSpinner(18, '#ffffff');
  btn.disabled = true;

  try {
    // 1. Coba ambil langsung dari DOM (cepat & akurat untuk foto dan video non-blob)
    const domMedia = extractDirectActiveMediaFromDOM(post);
    if (domMedia && domMedia.url) {
      const safeUser = sanitizeUsername(extractUsernameFromPostElement(post, 'instagram_user'));
      const downloadPath = `Downplaygram/${safeUser}/posts/slide_${Date.now()}.${domMedia.ext}`;

      const res = await safeSendMessage<{ success?: boolean; error?: string }>({
        action: 'DOWNLOAD_MEDIA',
        payload: {
          url: domMedia.url,
          filename: downloadPath,
          filepath: downloadPath,
        },
      });

      if (res && res.success === false) {
        btn.innerHTML = iconError(18, '#ef4444');
        showDownloadToast(`Gagal mengunduh slide: ${res.error || 'Error Chrome downloads'}`, 'error');
      } else {
        btn.innerHTML = iconSuccess(18, '#22c55e');
      }
      setTimeout(() => {
        btn.innerHTML = orig;
        btn.disabled = false;
      }, 1500);
      return;
    }

    // 2. Slide aktif adalah video MSE (blob:) atau di luar DOM sederhana: tarik via cache/API
    const shortcode = extractPostShortcode(post);
    if (shortcode) {
      const postData = await resolvePostDataForShortcode(shortcode, 1);
      if (postData && postData.items.length > 0) {
        const hasDomSlideSignals = Boolean(
          post.querySelectorAll?.('ul li, div._acnb, div[role="tablist"] > *, img, video')?.length
        );
        let chosenItem = postData.items.find((it) => it.ext === 'mp4') || postData.items[0];
        if (hasDomSlideSignals) {
          const idx = getPreciseActiveSlideIndex(
            post,
            postData.items.map((it, i) => ({ url: it.url, ext: it.ext, index: i }))
          );
          if (idx >= 0 && idx < postData.items.length && postData.items[idx]) {
            chosenItem = postData.items[idx];
          }
        }

        if (chosenItem?.url) {
          const safeUser = sanitizeUsername(postData.username || 'instagram_user');
          const downloadPath = `Downplaygram/${safeUser}/posts/${shortcode}_${Date.now()}.${chosenItem.ext}`;
          const res = await safeSendMessage<{ success?: boolean; error?: string }>({
            action: 'DOWNLOAD_MEDIA',
            payload: {
              url: chosenItem.url,
              filename: downloadPath,
              filepath: downloadPath,
            },
          });

          if (res && res.success === false) {
            btn.innerHTML = iconError(18, '#ef4444');
            showDownloadToast(`Gagal mengunduh slide: ${res.error || 'Error Chrome downloads'}`, 'error');
          } else {
            btn.innerHTML = iconSuccess(18, '#22c55e');
          }
          setTimeout(() => {
            btn.innerHTML = orig;
            btn.disabled = false;
          }, 1500);
          return;
        }
      }
    }

    console.warn('[Downplaygram] Gagal mengekstrak slide aktif carousel.');
    btn.innerHTML = iconError(18, '#ef4444');
    showDownloadToast('Slide aktif tidak dapat diekstrak.', 'error');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 1500);
  } catch (err) {
    console.error('[Downplaygram] Download active slide error:', err);
    btn.innerHTML = iconError(18, '#ef4444');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 1500);
  }
}

async function handleDownloadAllViaLink(post: HTMLElement, btn: HTMLButtonElement): Promise<void> {
  const orig = btn.innerHTML;
  btn.innerHTML = `
    <div style="display: inline-flex; align-items: center; gap: 4px;">
      ${iconSpinner(14, '#ffffff')}
      <span style="font-size: 11px; font-weight: 500;">Membaca data...</span>
    </div>
  `;
  btn.disabled = true;

  const shortcode = extractPostShortcode(post);
  if (!shortcode) {
    console.warn('[Downplaygram] Tidak dapat menemukan shortcode postingan.');
    btn.innerHTML = iconError(18, '#ef4444');
    showDownloadToast('Shortcode postingan tidak ditemukan.', 'error');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 2000);
    return;
  }

  const { totalSlides } = getRealSlideCounts(post, postMediaCache.get(shortcode) || null);
  const postData = await resolvePostDataForShortcode(shortcode, Math.max(2, totalSlides));
  if (!postData || !postData.items || postData.items.length === 0) {
    console.warn('[Downplaygram] Gagal memuat metadata media dari server.');
    btn.innerHTML = iconError(18, '#ef4444');
    showDownloadToast('Gagal memuat semua slide carousel dari server Instagram.', 'error');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 2000);
    return;
  }

  const timestamp = Date.now();
  const total = postData.items.length;
  const safeUser = sanitizeUsername(postData.username || 'instagram_user');
  let successful = 0;
  let failed = 0;

  try {
    for (let i = 0; i < total; i++) {
      const item = postData.items[i];
      if (!item) continue;
      btn.innerHTML = `
        <div style="display: inline-flex; align-items: center; gap: 6px;">
          ${iconSpinner(16, '#ffffff')}
          <span style="font-size: 11px; font-weight: 600; font-family: system-ui;">${i + 1}/${total}</span>
        </div>
      `;

      const filename = `Downplaygram/${safeUser}/posts/${shortcode}_${timestamp}_slide${item.index}.${item.ext}`;
      const res = await safeSendMessage<{ success?: boolean }>({
        action: 'DOWNLOAD_MEDIA',
        payload: {
          url: item.url,
          filename,
          filepath: filename,
        },
      });

      if (res && res.success === false) {
        failed++;
      } else if (res) {
        successful++;
      } else {
        failed++;
      }

      if (i < total - 1) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }

    if (successful === 0 && failed > 0) {
      btn.innerHTML = iconError(18, '#ef4444');
      showDownloadToast(`Gagal mengunduh ${total} media carousel.`, 'error');
    } else {
      btn.innerHTML = iconSuccess(18, '#22c55e');
      if (failed > 0) {
        showDownloadToast(`${successful} berhasil, ${failed} gagal diunduh.`, 'info');
      }
    }

    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 2000);
  } catch (err) {
    console.error('[Downplaygram] Batch download error:', err);
    btn.innerHTML = iconError(18, '#ef4444');
    setTimeout(() => {
      btn.innerHTML = orig;
      btn.disabled = false;
    }, 2000);
  }
}

function getOptionStyle(): string {
  return `
    display: flex !important;
    align-items: center !important;
    gap: 8px !important;
    background: transparent !important;
    border: none !important;
    color: #fafafa !important;
    font-family: ${SYSTEM_FONT_FAMILY} !important;
    font-size: 13px !important;
    font-weight: 500 !important;
    padding: 8px 10px !important;
    border-radius: 8px !important;
    cursor: pointer !important;
    width: 100% !important;
    text-align: left !important;
    white-space: nowrap !important;
    transition: background 0.15s ease !important;
  `;
}
