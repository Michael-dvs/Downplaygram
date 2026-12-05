/**
 * Downplaygram Stories Player Injector
 * Injects a native-styled download button and dynamic pop-up into Instagram Stories & Highlights
 * (supports own stories, other users' stories, and highlights).
 */

import {
  extractActiveStoryMediaStrict,
  getAllStoriesForUser,
  getStoryOrHighlightContext,
  getAllHighlightMedia,
  getActiveStoryCard,
  deduplicateMediaItems,
  type HighlightContext,
} from '../../lib/media-sniffer';
import { isExtensionContextValid, safeSendMessage } from '../../lib/runtime';
import { sanitizeName, sanitizeUsername } from '../../lib/sanitizer';
import { showDownloadToast } from '../../lib/downloader';
import { iconSpinner, iconSuccess, iconError, iconDownload } from '../../ui/icons';
import { SYSTEM_FONT_FAMILY, injectGlobalThemeStyles } from '../../ui/theme';
import { fetchHighlightItems, extractHighlightIdFromUrl } from '../api/instagram';

const STORY_CONTAINER_ID = 'downplaygram-story-container';
const STORY_BOTTOM_BTN_ID = 'downplaygram-story-bottom-btn';

let activePopupCloser: (() => void) | null = null;
let isStoryOutsideClickBound = false;

function ensureStoryOutsideClickListener(): void {
  if (isStoryOutsideClickBound || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
    return;
  }
  isStoryOutsideClickBound = true;
  document.addEventListener('click', (e) => {
    const container = document.getElementById(STORY_CONTAINER_ID);
    if (container && !container.contains(e.target as Node)) {
      activePopupCloser?.();
    }
  });
}

function findStoryControlAnchor(): { wrapper: HTMLElement; isTopHeader: boolean } | null {
  const activeCard = getActiveStoryCard();
  const scope: ParentNode = activeCard || document;

  // Strategy 1: Top-right Story/Highlight control bar (Mute/Pause/More — present on own story, others' stories, and highlights)
  const allSvgs = Array.from(scope.querySelectorAll<SVGElement>('svg'));
  const topControlSvg = allSvgs.find((svg) => {
    const aria = (
      svg.getAttribute('aria-label') ||
      svg.closest('button, div[role="button"]')?.getAttribute('aria-label') ||
      ''
    ).toLowerCase();
    const isControl =
      aria.includes('audio') ||
      aria.includes('mute') ||
      aria.includes('sound') ||
      aria.includes('suara') ||
      aria.includes('bisukan') ||
      aria.includes('pause') ||
      aria.includes('play') ||
      aria.includes('jeda') ||
      aria.includes('putar') ||
      aria.includes('menu') ||
      aria.includes('more') ||
      aria.includes('lainnya');
    if (!isControl) return false;

    const r = svg.getBoundingClientRect();
    return r.top >= 0 && r.top < 170 && r.width >= 12 && r.width <= 40;
  });

  if (topControlSvg) {
    const wrapper =
      topControlSvg.closest<HTMLElement>('div[role="button"], button') ||
      topControlSvg.parentElement;
    if (wrapper && wrapper.parentElement) {
      return { wrapper, isTopHeader: true };
    }
  }

  // Strategy 2: Bottom action bar (explicit Like/Heart or Share/Send icons only — never bare position matching)
  const docSvgs = scope === document ? allSvgs : Array.from(document.querySelectorAll<SVGElement>('svg'));
  const bottomActionSvg = docSvgs.find((svg) => {
    const aria = (
      svg.getAttribute('aria-label') ||
      svg.closest('button, div[role="button"]')?.getAttribute('aria-label') ||
      ''
    ).toLowerCase();
    const isExplicitBottomAction =
      aria === 'like' ||
      aria === 'suka' ||
      aria === 'unlike' ||
      aria === 'batal suka' ||
      aria.includes('share') ||
      aria.includes('bagikan') ||
      aria.includes('send') ||
      aria.includes('kirim');
    if (!isExplicitBottomAction) return false;
    const r = svg.getBoundingClientRect();
    return r.top > window.innerHeight - 180 && r.width > 16 && r.width < 40;
  });

  if (bottomActionSvg) {
    const wrapper =
      bottomActionSvg.closest<HTMLElement>('div[role="button"], button') ||
      bottomActionSvg.parentElement;
    if (wrapper && wrapper.parentElement) {
      return { wrapper, isTopHeader: false };
    }
  }

  return null;
}

export function injectStoryButton(): void {
  if (!window.location.pathname.startsWith('/stories/')) {
    document.getElementById(STORY_CONTAINER_ID)?.remove();
    document.getElementById(STORY_BOTTOM_BTN_ID)?.remove();
    return;
  }

  injectGlobalThemeStyles();
  ensureStoryOutsideClickListener();

  const anchor = findStoryControlAnchor();
  if (!anchor) return;

  const { wrapper: actionBtnWrapper, isTopHeader } = anchor;
  const actionRow = actionBtnWrapper.parentElement;
  if (!actionRow) return;

  const existingContainer = document.getElementById(STORY_CONTAINER_ID);
  if (existingContainer && actionRow.contains(existingContainer)) {
    return;
  }
  existingContainer?.remove();
  document.getElementById(STORY_BOTTOM_BTN_ID)?.remove();

  actionRow.style.display = 'flex';
  actionRow.style.flexDirection = 'row';
  actionRow.style.alignItems = 'center';
  actionRow.style.flexWrap = 'nowrap';
  actionRow.style.gap = isTopHeader ? '6px' : '8px';

  if (!isTopHeader) {
    const replyInputContainer = Array.from(actionRow.children).find(
      (child) => child !== actionBtnWrapper && child.querySelector('input, textarea, [contenteditable="true"], span')
    ) as HTMLElement | undefined;

    if (replyInputContainer) {
      replyInputContainer.style.flex = '1 1 auto';
      replyInputContainer.style.minWidth = '0';
      replyInputContainer.style.marginRight = '4px';
    }
  }

  const container = document.createElement('div');
  container.id = STORY_CONTAINER_ID;
  container.style.cssText = `
    position: relative !important;
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    z-index: 50 !important;
  `;

  const iconSize = isTopHeader ? 20 : 24;
  const dlBtn = document.createElement('button');
  dlBtn.id = STORY_BOTTOM_BTN_ID;
  dlBtn.type = 'button';
  dlBtn.setAttribute('aria-label', 'Unduh Story');
  dlBtn.title = 'Unduh Story (Downplaygram)';
  dlBtn.style.cssText = `
    display: inline-flex !important;
    align-items: center !important;
    justify-content: center !important;
    background: transparent !important;
    border: none !important;
    cursor: pointer !important;
    padding: ${isTopHeader ? '4px' : '6px'} !important;
    margin: 0 !important;
    color: #ffffff !important;
    flex-shrink: 0 !important;
    z-index: 50 !important;
    transition: transform 0.15s ease, opacity 0.15s ease !important;
  `;

  dlBtn.innerHTML = iconDownload(iconSize, '#ffffff');

  dlBtn.onmouseenter = () => {
    dlBtn.style.transform = 'scale(1.12)';
    dlBtn.style.opacity = '0.85';
  };
  dlBtn.onmouseleave = () => {
    dlBtn.style.transform = 'scale(1)';
    dlBtn.style.opacity = '1';
  };

  const verticalPos = isTopHeader ? 'top: calc(100% + 10px) !important;' : 'bottom: calc(100% + 12px) !important;';
  const popupMenu = document.createElement('div');
  popupMenu.className = 'downplaygram-story-popup';
  popupMenu.style.cssText = `
    position: absolute !important;
    ${verticalPos}
    right: 0 !important;
    background: rgba(17, 17, 19, 0.96) !important;
    border: 1px solid rgba(255, 255, 255, 0.12) !important;
    box-shadow: 0 12px 32px rgba(0, 0, 0, 0.55) !important;
    border-radius: 12px !important;
    padding: 6px !important;
    display: none;
    flex-direction: column !important;
    gap: 2px !important;
    min-width: 224px !important;
    z-index: 100 !important;
    font-family: ${SYSTEM_FONT_FAMILY} !important;
    backdrop-filter: blur(12px) !important;
    -webkit-backdrop-filter: blur(12px) !important;
  `;

  const closePopup = () => {
    popupMenu.style.display = 'none';
  };
  activePopupCloser = closePopup;

  dlBtn.onclick = async (e) => {
    e.stopPropagation();

    if (!isExtensionContextValid()) {
      dlBtn.innerHTML = `<span style="font-size: 11px; padding: 2px 4px; background: rgba(255,0,0,0.8); border-radius: 4px;">Refresh Tab (F5)</span>`;
      return;
    }

    if (popupMenu.style.display === 'flex') {
      closePopup();
      return;
    }

    const card = dlBtn.closest<HTMLElement>('section, div[role="dialog"]') || undefined;
    const context = getStoryOrHighlightContext(card);
    if (context.isHighlight && !context.highlightId) {
      const extractedHlId = extractHighlightIdFromUrl();
      if (extractedHlId) {
        context.highlightId = extractedHlId;
      }
    }

    let items: any[] = [];
    if (context.isHighlight && context.highlightId) {
      items = await getAllHighlightMedia(context.highlightId, context.username);
    } else {
      items = await getAllStoriesForUser(context.username);
    }

    items = deduplicateMediaItems(items);

    if (items.length <= 1) {
      closePopup();
      await handleDownloadCurrentStory(dlBtn);
    } else {
      renderHighlightOrStoryPopup(dlBtn, context, items, popupMenu, closePopup);
      popupMenu.style.display = 'flex';
    }
  };

  container.appendChild(dlBtn);
  container.appendChild(popupMenu);

  actionRow.insertBefore(container, actionBtnWrapper);
}

function getOptionStyle(): string {
  return `
    display: flex !important;
    align-items: center !important;
    gap: 10px !important;
    width: 100% !important;
    background: transparent !important;
    border: none !important;
    color: #fafafa !important;
    font-family: ${SYSTEM_FONT_FAMILY} !important;
    padding: 9px 11px !important;
    border-radius: 8px !important;
    cursor: pointer !important;
    font-size: 13px !important;
    font-weight: 500 !important;
    text-align: left !important;
    transition: background 0.15s ease !important;
    user-select: none !important;
    white-space: nowrap !important;
  `;
}

/**
 * Eksekusi Unduh Semua Media di dalam Sorotan (Highlight) via Background Service Worker
 */
export async function handleDownloadAllHighlight(highlightId: string): Promise<void> {
  try {
    const items = await fetchHighlightItems(highlightId);
    if (!items || items.length === 0) {
      showDownloadToast('Tidak ada media yang ditemukan dalam highlight ini.', 'error');
      return;
    }

    const mediaUrls: { url: string; filename: string }[] = [];

    items.forEach((item: any, index: number) => {
      const isVideo = Boolean(item.video_versions && item.video_versions.length > 0);
      let directUrl = '';

      if (isVideo && item.video_versions?.length) {
        const validVids = item.video_versions.filter(
          (v: any) => v?.url && !v.url.includes('dashinit') && !v.url.includes('_audio_dashinit')
        );
        validVids.sort(
          (a: any, b: any) => (b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)
        );
        directUrl = validVids[0]?.url || item.video_versions[0]?.url || '';
      } else if (item.image_versions2?.candidates?.length) {
        directUrl = item.image_versions2.candidates[0].url;
      }

      if (!directUrl) return;

      const ext = isVideo ? 'mp4' : 'jpg';
      const safeUser = sanitizeUsername(item.user?.username || 'instagram_user');
      const safeHlId = sanitizeName(highlightId, 'highlight');
      const safePk = sanitizeName(String(item.pk || item.id || index), String(index));
      const filename = `Downplaygram/${safeUser}/Highlights/${safeHlId}_${index + 1}_${safePk}.${ext}`;

      mediaUrls.push({ url: directUrl, filename });
    });

    if (mediaUrls.length === 0) {
      showDownloadToast('Tidak ada media highlight yang dapat diunduh.', 'error');
      return;
    }

    if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
      chrome.runtime.sendMessage({
        action: 'DOWNLOAD_BATCH',
        items: mediaUrls,
      });
    }
  } catch (error: any) {
    console.error('[Downplaygram] Error fetching highlight media:', error);
    showDownloadToast(`Gagal mengunduh sorotan: ${error.message}`, 'error');
  }
}

/**
 * Render Opsi Menu Pop-Up (Mendukung Story & Highlight)
 */
function renderHighlightOrStoryPopup(
  btn: HTMLButtonElement,
  context: HighlightContext,
  items: any[],
  popup: HTMLElement,
  onClose: () => void
): void {
  popup.innerHTML = '';
  const totalCount = Math.max(items.length, 1);
  const typeLabel = context.isHighlight ? 'highlight' : 'story';
  const folder = context.isHighlight ? 'highlights' : 'stories';

  const btnCurrent = document.createElement('button');
  btnCurrent.type = 'button';
  btnCurrent.style.cssText = getOptionStyle();
  btnCurrent.innerHTML = `
    <div style="display: flex; align-items: center; gap: 10px; width: 100%; color: #fafafa; font-family: ${SYSTEM_FONT_FAMILY};">
      ${iconDownload(18, 'currentColor')}
      <span style="font-size: 13px; font-weight: 500; line-height: 1;">Unduh ${typeLabel} ini</span>
    </div>
  `;
  btnCurrent.onmouseenter = () => {
    btnCurrent.style.background = 'rgba(91, 142, 199, 0.22)';
  };
  btnCurrent.onmouseleave = () => {
    btnCurrent.style.background = 'transparent';
  };
  btnCurrent.onclick = async (e) => {
    e.stopPropagation();
    onClose();
    await handleDownloadCurrentStory(btn);
  };

  const btnAll = document.createElement('button');
  btnAll.type = 'button';
  btnAll.style.cssText = getOptionStyle();
  btnAll.innerHTML = `
    <div style="display: flex; align-items: center; gap: 10px; width: 100%; color: #fafafa; font-family: ${SYSTEM_FONT_FAMILY};">
      ${iconDownload(18, 'currentColor')}
      <span style="font-size: 13px; font-weight: 500; line-height: 1;">Unduh semua (${totalCount} ${typeLabel})</span>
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
    onClose();
    const resolvedUsername = items[0]?.username || context.username;
    if (context.isHighlight && items.length === 0) {
      const hlId = context.highlightId || extractHighlightIdFromUrl();
      if (hlId) {
        await handleDownloadAllHighlight(hlId);
        return;
      }
    }
    await handleBatchDownload(btn, resolvedUsername, items, folder);
  };

  popup.appendChild(btnCurrent);
  popup.appendChild(btnAll);
}

// 1. Eksekusi Unduh Story atau Highlight yang Sedang Diputar
export async function handleDownloadCurrentStory(btn: HTMLButtonElement): Promise<void> {
  if (!isExtensionContextValid()) {
    btn.innerHTML = `<span style="font-size: 11px; padding: 2px 4px; background: rgba(255,0,0,0.8); border-radius: 4px;">Refresh Tab (F5)</span>`;
    setTimeout(() => {
      window.location.reload();
    }, 1500);
    return;
  }

  const origHtml = btn.innerHTML;
  btn.innerHTML = iconSpinner(18, '#ffffff');
  btn.disabled = true;

  try {
    let media = await extractActiveStoryMediaStrict(btn);

    if (!media) {
      await new Promise((r) => setTimeout(r, 300));
      media = await extractActiveStoryMediaStrict(btn);
    }

    if (!media || !media.url) {
      btn.innerHTML = iconError(18, '#ef4444');
      showDownloadToast('Media story tidak ditemukan. Tunggu sebentar lalu coba lagi.', 'error');
      setTimeout(() => {
        btn.innerHTML = origHtml;
        btn.disabled = false;
      }, 1500);
      return;
    }

    const card = btn.closest?.<HTMLElement>('section, div[role="dialog"]') || document.body;
    const context = getStoryOrHighlightContext(card);
    const folder = context.isHighlight ? 'highlights' : 'stories';
    const prefix = context.isHighlight ? 'highlight' : 'story';
    const rawUser = media.username || context.username || 'instagram_user';
    const safeUser = sanitizeUsername(rawUser === 'instagram_user' ? 'instagram_user' : rawUser);
    const filename = `Downplaygram/${safeUser}/${folder}/${prefix}_${Date.now()}.${media.ext}`;

    const res = await safeSendMessage<{ success?: boolean; error?: string }>({
      action: 'DOWNLOAD_MEDIA',
      payload: {
        url: media.url,
        filename,
        filepath: filename,
      },
    });

    if (res && res.success === false) {
      btn.innerHTML = iconError(18, '#ef4444');
      showDownloadToast(`Gagal mengunduh story: ${res.error || 'Error Chrome downloads'}`, 'error');
      setTimeout(() => {
        btn.innerHTML = origHtml;
        btn.disabled = false;
      }, 1500);
      return;
    }

    btn.innerHTML = iconSuccess(18, '#22c55e');
    setTimeout(() => {
      btn.innerHTML = origHtml;
      btn.disabled = false;
    }, 1500);
  } catch (error: any) {
    if (error?.message?.includes('Extension context invalidated')) {
      btn.innerHTML = `<span style="font-size: 11px; padding: 2px 4px; background: rgba(255,0,0,0.8); border-radius: 4px;">Refresh Tab</span>`;
    } else {
      btn.innerHTML = iconError(18, '#ef4444');
      setTimeout(() => {
        btn.innerHTML = origHtml;
        btn.disabled = false;
      }, 1500);
    }
  }
}

// 2. Eksekusi Unduh Semua Story/Highlight Milik Akun Tersebut Secara Berurutan
export async function handleBatchDownload(
  btn: HTMLButtonElement,
  username: string,
  items: any[],
  folder: 'stories' | 'highlights' = 'stories'
): Promise<void> {
  if (!isExtensionContextValid()) {
    btn.innerHTML = `<span style="font-size: 11px; padding: 2px 4px; background: rgba(255,0,0,0.8); border-radius: 4px;">Refresh Tab (F5)</span>`;
    setTimeout(() => {
      window.location.reload();
    }, 1500);
    return;
  }

  const origHtml = btn.innerHTML;
  btn.disabled = true;

  let targetItems = items;
  if (!targetItems || targetItems.length === 0) {
    btn.innerHTML = `
      <div style="display: inline-flex; align-items: center; gap: 4px;">
        ${iconSpinner(14, '#ffffff')}
        <span style="font-size: 11px; font-weight: 500;">Menyiapkan...</span>
      </div>
    `;
    const card = btn.closest?.<HTMLElement>('section, div[role="dialog"]') || document.body;
    const context = getStoryOrHighlightContext(card);
    if (context.isHighlight && context.highlightId) {
      targetItems = await getAllHighlightMedia(context.highlightId, username);
    } else {
      targetItems = await getAllStoriesForUser(username);
    }
  }

  targetItems = deduplicateMediaItems(targetItems);

  if (!targetItems || targetItems.length === 0) {
    btn.innerHTML = iconError(18, '#ef4444');
    showDownloadToast('Tidak ada slide yang dapat diunduh.', 'error');
    setTimeout(() => {
      btn.innerHTML = origHtml;
      btn.disabled = false;
    }, 1500);
    return;
  }

  const timestamp = Date.now();
  const total = targetItems.length;
  const safeUser = sanitizeUsername(username || 'instagram_user');
  let successful = 0;
  let failed = 0;

  for (let i = 0; i < total; i++) {
    const item = targetItems[i];
    if (!item?.url) {
      failed++;
      continue;
    }

    btn.innerHTML = `
      <div style="display: inline-flex; align-items: center; gap: 6px;">
        ${iconSpinner(16, '#ffffff')}
        <span style="font-size: 11px; font-weight: 600; font-family: system-ui;">${i + 1}/${total}</span>
      </div>
    `;

    const itemFile = `Downplaygram/${safeUser}/${folder}/batch_${timestamp}_${i + 1}.${item.ext}`;
    const res = await safeSendMessage<{ success?: boolean; error?: string }>({
      action: 'DOWNLOAD_MEDIA',
      payload: {
        url: item.url,
        filename: itemFile,
        filepath: itemFile,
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
    showDownloadToast(`Gagal mengunduh semua ${total} item.`, 'error');
  } else {
    btn.innerHTML = iconSuccess(18, '#22c55e');
    if (failed > 0) {
      showDownloadToast(`${successful} berhasil, ${failed} gagal diunduh.`, 'info');
    }
  }

  setTimeout(() => {
    btn.innerHTML = origHtml;
    btn.disabled = false;
  }, 2000);
}

export const handleDownloadAllUserStories = (btn: HTMLButtonElement, username: string, stories: any[]) =>
  handleBatchDownload(btn, username, stories, 'stories');
