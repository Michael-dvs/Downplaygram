/**
 * Downplaygram Profile Injector
 * Injects:
 * 1. HD Avatar download overlay on Instagram profile avatars.
 * 2. "Unduh Postingan" bulk download trigger on profile pages.
 */

import { extractImageUrl } from '../../lib/media-sniffer';
import { formatAvatarFilename, buildDownloadPath } from '../../lib/sanitizer';
import { downloadFile } from '../../lib/downloader';
import { iconDownload } from '../../ui/icons';
import { SYSTEM_FONT_FAMILY, injectGlobalThemeStyles } from '../../ui/theme';
import { openProfileBatchModal } from './profile-batch-modal';

const INJECT_MARKER = 'data-downplaygram-profile-injected';
const BATCH_BTN_ID = 'downplaygram-profile-batch-btn';

const RESERVED_PATHS = new Set([
  'explore',
  'reels',
  'reel',
  'stories',
  'direct',
  'accounts',
  'emails',
  'p',
  'challenge',
]);

/**
 * Extracts username from profile page URL.
 */
function getProfileUsername(): string | null {
  const parts = location.pathname.split('/').filter(Boolean);
  const candidate = parts[0];
  if (candidate && !RESERVED_PATHS.has(candidate.toLowerCase())) {
    // Allow /username/, /username/reels/, /username/tagged/
    const sub = parts[1];
    if (!sub || sub === 'reels' || sub === 'tagged' || sub === 'channel') {
      return candidate;
    }
  }
  return null;
}

/**
 * Handles avatar download.
 */
async function handleAvatarDownload(avatarImg: HTMLImageElement, button: HTMLElement) {
  try {
    button.style.opacity = '0.5';

    const username = getProfileUsername() || 'instagram_user';
    const avatarUrl = extractImageUrl(avatarImg);

    if (!avatarUrl) {
      console.warn('[Downplaygram] Could not extract avatar image URL');
      return;
    }

    const filename = formatAvatarFilename(username);
    const filepath = buildDownloadPath({
      username,
      type: 'profile',
      filename,
    });

    const res = await downloadFile(avatarUrl, filepath);

    if (res.success) {
      button.style.color = '#22c55e';
      setTimeout(() => {
        button.style.color = '#ffffff';
      }, 1500);
    } else {
      button.style.color = '#ef4444';
      setTimeout(() => {
        button.style.color = '#ffffff';
      }, 1500);
    }
  } catch (err) {
    console.error('[Downplaygram] Error downloading avatar:', err);
  } finally {
    button.style.opacity = '1';
  }
}

/**
 * Creates an avatar download overlay wrapped in Shadow DOM.
 */
function createAvatarOverlay(avatarImg: HTMLImageElement): HTMLElement {
  const container = document.createElement('div');
  container.setAttribute(INJECT_MARKER, 'true');
  container.className = 'downplaygram-avatar-overlay';
  container.style.cssText = `
    position: absolute;
    inset: 0;
    border-radius: 50%;
    display: flex;
    align-items: center;
    justify-content: center;
    background: rgba(0, 0, 0, 0.5);
    z-index: 50;
    opacity: 0;
    transition: opacity 0.2s cubic-bezier(0.16, 1, 0.3, 1);
    cursor: pointer;
    backdrop-filter: blur(2px);
    -webkit-backdrop-filter: blur(2px);
  `;

  const shadow = container.shadowRoot || container.attachShadow({ mode: 'open' });
  const button = document.createElement('button');
  button.type = 'button';
  button.title = 'Unduh Foto Profil HD (Downplaygram)';
  button.setAttribute('aria-label', 'Unduh Foto Profil HD');
  button.style.cssText = `
    background: none;
    border: none;
    padding: 0;
    margin: 0;
    display: flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    color: #ffffff;
    transition: transform 0.2s ease, color 0.2s ease;
    outline: none;
  `;

  button.innerHTML = iconDownload(28, 'currentColor');

  container.addEventListener('mouseenter', () => {
    container.style.opacity = '1';
    button.style.transform = 'scale(1.1)';
  });
  container.addEventListener('mouseleave', () => {
    container.style.opacity = '0';
    button.style.transform = 'scale(1)';
  });

  container.addEventListener('click', (e) => {
    e.stopPropagation();
    e.preventDefault();
    handleAvatarDownload(avatarImg, button);
  });

  shadow.appendChild(button);
  return container;
}

/**
 * Injects the "Unduh Postingan" bulk download action button on profile pages.
 */
export function injectProfileBatchDownloadButton(username: string): void {
  const existing = document.getElementById(BATCH_BTN_ID);
  if (existing) {
    if (existing.dataset.username === username.toLowerCase()) {
      return;
    }
    existing.remove();
  }

  const header = document.querySelector('main header') || document.querySelector('header');
  if (!header || !header.parentElement) return;

  const wrapper = document.createElement('div');
  wrapper.id = BATCH_BTN_ID;
  wrapper.dataset.username = username.toLowerCase();
  wrapper.style.cssText = `
    display: flex;
    justify-content: flex-end;
    width: 100%;
    max-width: 935px;
    margin: 0 auto 12px;
    padding: 0 20px;
    box-sizing: border-box;
  `;

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.setAttribute('aria-label', `Unduh Semua Postingan @${username}`);
  btn.style.cssText = `
    display: inline-flex;
    align-items: center;
    gap: 7px;
    background: rgba(49, 91, 140, 0.16);
    color: var(--dpg-text-primary, #f5ebdd);
    border: 1px solid rgba(91, 142, 199, 0.35);
    border-radius: 8px;
    padding: 7px 13px;
    font-size: 12.5px;
    font-weight: 600;
    font-family: ${SYSTEM_FONT_FAMILY};
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease;
  `;

  btn.innerHTML = `${iconDownload(15, 'currentColor')}<span>Unduh Semua Postingan</span>`;

  btn.onmouseenter = () => {
    btn.style.background = 'rgba(49, 91, 140, 0.28)';
    btn.style.borderColor = '#5b8ec7';
  };
  btn.onmouseleave = () => {
    btn.style.background = 'rgba(49, 91, 140, 0.16)';
    btn.style.borderColor = 'rgba(91, 142, 199, 0.35)';
  };

  btn.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    openProfileBatchModal(username);
  });

  wrapper.appendChild(btn);
  header.insertAdjacentElement('afterend', wrapper);
}

/**
 * Scans profile header for avatar and mounts the circular hover overlay + bulk post downloader.
 */
export function injectProfileAvatarButton(): void {
  const username = getProfileUsername();
  if (!username) {
    document.getElementById(BATCH_BTN_ID)?.remove();
    return;
  }

  injectGlobalThemeStyles();
  injectProfileBatchDownloadButton(username);

  const header = document.querySelector('main header') || document.querySelector('header');
  if (!header) return;

  const avatarImg = (header.querySelector('img[alt*="profile picture"]') ||
    header.querySelector('img[alt*="profil"]') ||
    header.querySelector('img[crossorigin="anonymous"]') ||
    header.querySelector('img')) as HTMLImageElement | null;

  if (!avatarImg) return;

  const avatarWrapper =
    avatarImg.closest<HTMLElement>('div[role="button"]') ||
    avatarImg.closest<HTMLElement>('span[role="link"]') ||
    avatarImg.parentElement;

  if (avatarWrapper && !avatarWrapper.querySelector(`[${INJECT_MARKER}]`)) {
    avatarWrapper.style.position = 'relative';
    avatarWrapper.style.overflow = 'hidden';
    avatarWrapper.style.borderRadius = '50%';

    const overlay = createAvatarOverlay(avatarImg);

    avatarWrapper.addEventListener('mouseenter', () => {
      overlay.style.opacity = '1';
    });
    avatarWrapper.addEventListener('mouseleave', () => {
      overlay.style.opacity = '0';
    });

    avatarWrapper.appendChild(overlay);
  }
}
