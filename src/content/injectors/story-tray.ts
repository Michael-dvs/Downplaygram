/**
 * Downplaygram Story Tray Injector
 * Detects 2-second long hover on Instagram feed story tray avatars.
 * Shows a circular semi-transparent overlay with a 2-second progress countdown
 * and opens the Quick Anonymous Lightbox automatically without firing seen beacons.
 */

import { iconEyeLowVision, renderStoryProgressRing, injectGlobalAnimations } from '../../ui/icons';
import { injectGlobalThemeStyles } from '../../ui/theme';
import { openAnonymousLightbox } from './lightbox';

const PROCESSED_ATTR = 'data-downplaygram-hover-attached';

/**
 * Ekstrak username dari tombol item story tray
 */
export function extractUsernameFromStoryButton(el: HTMLElement): string | null {
  const aria = el.getAttribute('aria-label') || '';
  const ariaMatch = aria.match(/(?:Story by|Cerita oleh)\s+([^,]+)/i);
  if (ariaMatch && ariaMatch[1]) {
    const raw = ariaMatch[1].trim().toLowerCase();
    if (raw !== 'your story' && raw !== 'cerita anda') {
      return raw;
    }
  }

  const img = el.querySelector<HTMLImageElement>('img');
  const alt = img?.getAttribute('alt') || '';
  const altMatch = alt.match(/^(.+?)'s profile picture/i) || alt.match(/Foto profil (.+)/i);
  if (altMatch && altMatch[1]) {
    const raw = altMatch[1].trim().toLowerCase();
    if (raw !== 'your story' && raw !== 'cerita anda') {
      return raw;
    }
  }

  const link = (el.matches('a[href*="/stories/"]')
    ? el
    : el.querySelector<HTMLAnchorElement>('a[href*="/stories/"]')) as HTMLAnchorElement | null;
  if (link) {
    const href = link.getAttribute('href') || '';
    const match = href.match(/\/stories\/([^\/?#]+)/i);
    if (match && match[1] && match[1].toLowerCase() !== 'highlights') {
      const raw = match[1].trim().toLowerCase();
      if (raw !== 'your story' && raw !== 'cerita anda') {
        return raw;
      }
    }
  }

  const labelEl = el.parentElement?.querySelector('div[dir="auto"], span');
  const labelText = labelEl?.textContent?.trim();
  if (labelText && !labelText.includes(' ')) {
    const raw = labelText.toLowerCase();
    if (raw !== 'your story' && raw !== 'cerita anda' && raw !== 'your_story') {
      return raw;
    }
  }

  if (typeof window !== 'undefined' && window.location && el.closest('header')) {
    const parts = window.location.pathname.split('/').filter(Boolean);
    const firstPart = parts[0];
    if (firstPart) {
      const reserved = ['explore', 'reels', 'stories', 'direct', 'accounts', 'emails', 'developer'];
      if (!reserved.includes(firstPart.toLowerCase())) {
        return firstPart.toLowerCase();
      }
    }
  }

  return null;
}

/**
 * Pasang hover listener 2 detik ke seluruh item story tray
 */
export function setupStoryTrayHoverListeners(): void {
  if (typeof window === 'undefined' || !window.location || window.location.pathname !== '/') {
    if (typeof document !== 'undefined' && typeof document.querySelectorAll === 'function') {
      document.querySelectorAll('.downplaygram-hover-ghost-overlay').forEach((el) => el.remove());
    }
    return;
  }

  injectGlobalAnimations();
  injectGlobalThemeStyles();

  const candidateButtons = Array.from(
    document.querySelectorAll<HTMLElement>(
      [
        'button[aria-label*="Story by"]',
        'button[aria-label*="Cerita oleh"]',
        'div[role="button"][aria-label*="Story by"]',
        'div[role="button"][aria-label*="Cerita oleh"]',
        'div[role="menuitem"]',
      ].join(', ')
    )
  );

  candidateButtons.forEach((btn) => {
    if (btn.closest('article')) return;

    if (
      btn.closest('a[href*="/stories/highlights/"]') ||
      btn.querySelector('a[href*="/stories/highlights/"]') ||
      btn.getAttribute('aria-label')?.toLowerCase().includes('highlight') ||
      (btn.closest('[data-testid="user-avatar"]') === null && Boolean(btn.closest('header')))
    ) {
      return;
    }

    const isInTopFeedTray = Boolean(
      !btn.parentElement ||
        btn.closest('main > div') ||
        btn.closest('div[role="menu"]') ||
        btn.closest('section > main') ||
        btn.closest('main')
    );

    if (!isInTopFeedTray) return;

    // Measure inner avatar circle when available (modern IG button wraps both avatar + username label)
    const innerAvatar = btn.querySelector<HTMLElement>('canvas, img');
    const measureTarget = innerAvatar && typeof innerAvatar.getBoundingClientRect === 'function' ? innerAvatar : btn;
    if (typeof measureTarget.getBoundingClientRect === 'function') {
      const rect = measureTarget.getBoundingClientRect();
      if (rect && (rect.width > 105 || rect.height > 105 || (rect.width > 0 && rect.width < 40))) {
        return;
      }
    }

    if (btn.getAttribute(PROCESSED_ATTR)) return;

    const username = extractUsernameFromStoryButton(btn);
    if (!username || username === 'your story' || username === 'cerita anda') return;

    btn.setAttribute(PROCESSED_ATTR, 'true');

    const avatarCanvas = (btn.querySelector('canvas, img')?.parentElement || btn) as HTMLElement;
    avatarCanvas.style.position = 'relative';

    let hoverTimeout: any = null;
    let overlayEl: HTMLElement | null = null;

    const cleanupHoverState = () => {
      if (hoverTimeout) {
        clearTimeout(hoverTimeout);
        hoverTimeout = null;
      }
      if (overlayEl) {
        overlayEl.remove();
        overlayEl = null;
      }
    };

    btn.addEventListener('click', () => {
      cleanupHoverState();
    });

    btn.addEventListener('mouseenter', () => {
      cleanupHoverState();

      const w = avatarCanvas.clientWidth || 64;
      const h = avatarCanvas.clientHeight || 64;
      const size = Math.min(w, h);

      overlayEl = document.createElement('div');
      overlayEl.className = 'downplaygram-hover-ghost-overlay dpg-ghost-overlay-animate';
      overlayEl.style.cssText = `
        position: absolute !important;
        top: 50% !important;
        left: 50% !important;
        transform: translate(-50%, -50%) !important;
        width: ${size}px !important;
        height: ${size}px !important;
        border-radius: 50% !important;
        background: rgba(27, 38, 51, 0.72) !important;
        backdrop-filter: blur(2.5px) !important;
        -webkit-backdrop-filter: blur(2.5px) !important;
        display: flex !important;
        align-items: center !important;
        justify-content: center !important;
        z-index: 1000 !important;
        pointer-events: none !important;
        box-sizing: border-box !important;
      `;

      overlayEl.innerHTML = `
        ${renderStoryProgressRing()}
        <div style="z-index: 2; pointer-events: none; display: flex; align-items: center; justify-content: center; transform: scale(0.9);">
          ${iconEyeLowVision(22, '#F5EBDD')}
        </div>
      `;

      avatarCanvas.appendChild(overlayEl);

      hoverTimeout = setTimeout(async () => {
        cleanupHoverState();
        await openAnonymousLightbox(username);
      }, 2000);
    });

    btn.addEventListener('mouseleave', () => {
      cleanupHoverState();
    });
  });
}
