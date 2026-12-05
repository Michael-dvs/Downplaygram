/**
 * Downplaygram Popup
 * Ghost Mode global toggle + Quick Anonymous View launcher.
 */

import { sanitizeUsername } from '../lib/sanitizer';
import { cleanExpiredAnonymousCache } from '../lib/anonymous-service';
import { iconGhost, iconSpinner } from '../ui/icons';

cleanExpiredAnonymousCache();

const app = document.getElementById('app')!;

app.innerHTML = `
  <div class="header">
    <div class="brand">
      ${iconGhost(20, '#5b8ec7')}
      <span>Downplaygram</span>
    </div>
    <span class="version">v3.0</span>
  </div>

  <div class="card ghost-card">
    <div class="ghost-row">
      <div class="ghost-text">
        <span class="card-title">GHOST VIEWING</span>
        <span class="card-desc" id="popup-ghost-desc">Memeriksa status...</span>
      </div>
      <label class="switch" aria-label="Aktifkan Ghost Viewing">
        <input type="checkbox" id="popup-ghost-toggle" />
        <span class="slider"></span>
      </label>
    </div>
  </div>

  <div class="card">
    <div class="card-header">
      <span class="card-title">QUICK ANONYMOUS VIEW</span>
    </div>
    <p class="card-desc">Lihat &amp; unduh story tanpa terlihat sebagai viewer.</p>

    <form id="anon-form" class="anon-form" autocomplete="off">
      <div class="input-wrapper">
        <span class="at-sign">@</span>
        <input
          type="text"
          id="anon-username"
          class="anon-input"
          placeholder="username..."
          required
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <button type="submit" id="anon-submit-btn" class="anon-submit-btn">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <span>Lihat</span>
      </button>
    </form>
  </div>

  <button class="btn-secondary" id="btn-open-ig">
    <span>Buka Instagram Web</span>
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <line x1="7" y1="17" x2="17" y2="7"></line>
      <polyline points="7 7 17 7 17 17"></polyline>
    </svg>
  </button>

  <div class="footer">
    <span class="telemetry-badge">
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>
      </svg>
      Zero Telemetry
    </span>
    <span>Local MV3 Engine</span>
  </div>
`;

const ghostToggle = document.getElementById('popup-ghost-toggle') as HTMLInputElement;
const ghostDesc = document.getElementById('popup-ghost-desc') as HTMLElement;
const form = document.getElementById('anon-form') as HTMLFormElement;
const usernameInput = document.getElementById('anon-username') as HTMLInputElement;
const submitBtn = document.getElementById('anon-submit-btn') as HTMLButtonElement;
const openIgBtn = document.getElementById('btn-open-ig') as HTMLButtonElement;

function updatePopupGhostUI(enabled: boolean) {
  ghostToggle.checked = enabled;
  ghostDesc.textContent = enabled
    ? 'Aktif • Seen beacon REST & GraphQL diblokir'
    : 'Nonaktif • Penayangan story normal';
}

(async () => {
  try {
    const res = await chrome.runtime.sendMessage({ action: 'GET_GHOST_STATUS' });
    updatePopupGhostUI(Boolean(res?.enabled));
  } catch {
    updatePopupGhostUI(false);
  }
})();

ghostToggle.addEventListener('change', async () => {
  const next = ghostToggle.checked;
  const action = next ? 'ENABLE_GHOST_MODE' : 'DISABLE_GHOST_MODE';
  try {
    const res = await chrome.runtime.sendMessage({ action, reloadTab: false });
    updatePopupGhostUI(res?.success ? next : !next);
  } catch {
    updatePopupGhostUI(!next);
  }
});

form.addEventListener('submit', async (e) => {
  e.preventDefault();

  const raw = usernameInput.value.trim();
  const username = sanitizeUsername(raw);
  if (!username || username === 'anonymous') return;

  const btnSpan = submitBtn.querySelector('span')!;
  const origText = btnSpan.textContent;
  submitBtn.disabled = true;
  btnSpan.innerHTML = iconSpinner(14, '#000000');

  try {
    const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const isInstagramActive = Boolean(activeTab?.url && activeTab.url.includes('instagram.com'));
    const targetHashUrl = `https://www.instagram.com/#downplaygram-view=${encodeURIComponent(username)}`;

    const sendToTab = async (tabId: number): Promise<boolean> => {
      try {
        await chrome.tabs.sendMessage(tabId, {
          action: 'OPEN_ANONYMOUS_LIGHTBOX',
          payload: { username },
        });
        return true;
      } catch {
        return false;
      }
    };

    if (isInstagramActive && activeTab?.id) {
      const sent = await sendToTab(activeTab.id);
      if (!sent) {
        await chrome.tabs.update(activeTab.id, { url: targetHashUrl });
      }
    } else {
      const igTabs = await chrome.tabs.query({ url: '*://*.instagram.com/*' });
      if (igTabs.length > 0 && igTabs[0]?.id) {
        const targetTabId = igTabs[0].id;
        await chrome.tabs.update(targetTabId, { active: true });
        await new Promise((r) => setTimeout(r, 250));
        const sent = await sendToTab(targetTabId);
        if (!sent) {
          await chrome.tabs.update(targetTabId, { url: targetHashUrl });
        }
      } else {
        await chrome.tabs.create({ url: targetHashUrl });
      }
    }
  } catch {
    btnSpan.textContent = origText ?? 'Lihat';
    submitBtn.disabled = false;
    return;
  }

  window.close();
});

openIgBtn.addEventListener('click', async () => {
  const tabs = await chrome.tabs.query({ url: '*://*.instagram.com/*' });
  if (tabs.length > 0 && tabs[0]?.id) {
    await chrome.tabs.update(tabs[0].id, { active: true });
  } else {
    await chrome.tabs.create({ url: 'https://www.instagram.com/' });
  }
  window.close();
});
