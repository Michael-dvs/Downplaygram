/**
 * Downplaygram Story Analytics & Viewer Intelligence Panel
 * Docked Open Shadow DOM Web Component mounted strictly on the logged-in user's own stories.
 *
 * Guardrails:
 * - CSP compliant: zero external fonts, scripts, CDNs, or stylesheets.
 * - DOM Isolation: mounts strictly on document.body, never touches IG React tree.
 * - XSS Prevention: textContent / setAttribute for all dynamic strings.
 * - Event Isolation: stops propagation of keyboard & wheel events to protect IG story controls.
 */

import { safeRemoveNode, KillSwitch, STORY_SIDEBAR_TAG } from '../lib/story-analytics/utils';
export { STORY_SIDEBAR_TAG };
import { STRINGS } from './storySidebar.strings';
import {
  iconChevronLeft,
  iconChevronRight,
  iconEye,
  iconHeart,
  iconUserMinus,
  iconTrendingDown,
  iconSearch,
  iconAlertTriangle,
  iconInfo,
  iconBadgeCheck,
  iconRefresh,
} from './storySidebar.icons';
import {
  getCachedFollowers,
  syncFollowers,
  getActiveUserId,
  getActiveUserIdAsync,
  type CachedFollowersData,
} from '../services/followerSync';
import {
  resolveActiveUserId,
} from '../content/story-analytics/account-resolver';
import { computeStoryAnalytics, type FollowerCache } from '../analytics/storyAnalytics';
import { SYSTEM_FONT_FAMILY } from './theme';
import type {
  SidebarState,
  ViewerTab,
  AnalyticsResult,
  StoryMeta,
  StoryViewer,
  ViewerSnapshot,
} from './storySidebar.types';

const STORAGE_KEY_PREFS = 'downplaygram_story_analytics_collapsed';

function formatRelativeTime(epochMs: number): { relative: string; absolute: string } {
  const diffSec = Math.max(0, Math.floor((Date.now() - epochMs) / 1000));
  const absolute = new Date(epochMs).toLocaleString();
  if (diffSec < 60) return { relative: 'baru saja', absolute };
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return { relative: `${diffMin}m`, absolute };
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return { relative: `${diffHours}j`, absolute };
  const diffDays = Math.floor(diffHours / 24);
  return { relative: `${diffDays}h`, absolute };
}

export class StorySidebarController {
  private host: HTMLElement;
  private shadow: ShadowRoot;
  private state: SidebarState = 'idle';
  private isCollapsed = false;
  private currentTab: ViewerTab = 'all';
  private searchQuery = '';
  private currentMeta: StoryMeta | null = null;
  private currentAnalytics: AnalyticsResult | null = null;
  private currentSnapshot: ViewerSnapshot | null = null;
  private followerCache: FollowerCache | null = null;
  private isSyncingFollowers = false;
  private syncProgressText = '';
  private previousSlideTotals: number[] = [];
  private killSwitch: KillSwitch;
  private abortController: AbortController | null = null;
  private eventCleanupFns: Array<() => void> = [];
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  private activeScrollContainer: Element | null = null;
  private activeScrollHandler: (() => void) | null = null;
  private currentFilteredList: StoryViewer[] = [];

  constructor(hostElement: HTMLElement) {
    this.host = hostElement;
    this.shadow = this.host.shadowRoot || this.host.attachShadow({ mode: 'open' });
    this.killSwitch = new KillSwitch(5, 60000, () => {
      this.setState('disabled');
    });

    this.init();
  }

  private init(): void {
    try {
      this.abortController = new AbortController();
      this.loadCollapsedPreference();
      this.loadInitialFollowerCache();
      this.render();
      this.attachIsolationListeners();
    } catch (err) {
      if (this.killSwitch.recordError(err)) {
        this.renderDisabledState();
      }
    }
  }

  private async loadCollapsedPreference(): Promise<void> {
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local?.get) {
        const res = await chrome.storage.local.get(STORAGE_KEY_PREFS);
        if (typeof res?.[STORAGE_KEY_PREFS] === 'boolean') {
          this.isCollapsed = res[STORAGE_KEY_PREFS];
          this.updateCollapsedClass();
        }
      }
    } catch {}
  }

  private async saveCollapsedPreference(collapsed: boolean): Promise<void> {
    this.isCollapsed = collapsed;
    this.updateCollapsedClass();
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local?.set) {
        await chrome.storage.local.set({ [STORAGE_KEY_PREFS]: collapsed });
      }
    } catch {}
  }

  private attachIsolationListeners(): void {
    const isolateEvent = (e: Event) => {
      e.stopPropagation();
    };

    const events = ['keydown', 'keyup', 'keypress'];
    for (const evt of events) {
      this.shadow.addEventListener(evt, isolateEvent, true);
      this.host.addEventListener(evt, isolateEvent, true);
    }
    this.eventCleanupFns.push(() => {
      for (const evt of events) {
        this.shadow.removeEventListener(evt, isolateEvent, true);
        this.host.removeEventListener(evt, isolateEvent, true);
      }
    });

    const onWheel = (e: Event) => {
      e.stopPropagation();
    };
    this.shadow.addEventListener('wheel', onWheel, { capture: true, passive: true });
    this.eventCleanupFns.push(() => {
      this.shadow.removeEventListener('wheel', onWheel, true);
    });
  }

  public setState(newState: SidebarState): void {
    if (this.killSwitch.isDisabled()) {
      this.state = 'disabled';
      this.renderDisabledState();
      return;
    }
    this.state = newState;
    this.render();
  }

  public getState(): SidebarState {
    return this.state;
  }

  public updateStoryMeta(meta: StoryMeta | null): void {
    this.currentMeta = meta;
    this.updateHeaderDOM();
  }

  public resetForSlide(meta: StoryMeta | null): void {
    this.currentMeta = meta;
    this.currentSnapshot = null;
    this.currentAnalytics = null;
    this.previousSlideTotals = [];
    this.searchQuery = '';
    this.currentTab = 'all';
    if (!this.killSwitch.isDisabled()) {
      this.state = 'idle';
    }
    this.render();
  }

  public updateAnalytics(data: AnalyticsResult | null): void {
    this.currentAnalytics = data;
    if (data) {
      this.state = data.coverage < 1 ? 'partial' : 'ready';
    }
    this.render();
  }

  public toggleCollapse(): void {
    this.saveCollapsedPreference(!this.isCollapsed);
  }

  private updateCollapsedClass(): void {
    const root = this.shadow.querySelector('.dpg-sidebar-root');
    const toggleBtn = this.shadow.querySelector<HTMLButtonElement>('.dpg-toggle-handle');
    if (root) {
      root.classList.toggle('collapsed', this.isCollapsed);
    }
    if (toggleBtn) {
      toggleBtn.setAttribute('aria-expanded', String(!this.isCollapsed));
      toggleBtn.setAttribute(
        'aria-label',
        this.isCollapsed ? STRINGS.EXPAND_PANEL : STRINGS.COLLAPSE_PANEL
      );
      const iconSpan = toggleBtn.querySelector('.dpg-toggle-icon');
      if (iconSpan) {
        iconSpan.innerHTML = this.isCollapsed
          ? iconChevronLeft(14, 'currentColor')
          : iconChevronRight(14, 'currentColor');
      }
      const labelSpan = toggleBtn.querySelector('.dpg-toggle-label');
      if (labelSpan) {
        const count = this.currentAnalytics?.totalViews.value;
        labelSpan.textContent = this.isCollapsed
          ? count !== null && count !== undefined
            ? `${STRINGS.TITLE_COMPACT} (${count.toLocaleString()})`
            : STRINGS.TITLE_COMPACT
          : '';
      }
    }
  }

  private setTab(tab: ViewerTab): void {
    this.currentTab = tab;
    const tabButtons = this.shadow.querySelectorAll<HTMLButtonElement>('.dpg-tab-btn');
    tabButtons.forEach((btn) => {
      const active = btn.dataset.tab === tab;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });
    this.renderViewerList();
  }

  private handleSearchInput(query: string): void {
    this.searchQuery = query.trim().toLowerCase();
    const clearBtn = this.shadow.querySelector<HTMLButtonElement>('#dpg-search-clear');
    if (clearBtn) {
      clearBtn.style.display = this.searchQuery ? 'flex' : 'none';
    }
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.renderViewerList();
    }, 150);
  }

  private async loadInitialFollowerCache(): Promise<void> {
    try {
      const activeUserId = resolveActiveUserId() || getActiveUserId() || (await getActiveUserIdAsync());
      if (!activeUserId) return;

      const cached: CachedFollowersData | null = await getCachedFollowers(activeUserId);
      if (cached && Array.isArray(cached.followers)) {
        this.setFollowerCacheFromData(cached);
        if (this.currentSnapshot) {
          this.recomputeAnalytics();
        }
        this.updateSyncButtonDOM();
      }
    } catch (err) {
      console.warn('[Downplaygram] Error loading initial follower cache:', err);
    }
  }

  private setFollowerCacheFromData(cached: CachedFollowersData): void {
    this.followerCache = {
      ids: new Set(cached.followers.map((f) => f.pk)),
      users: new Map(
        cached.followers.map((f) => [
          f.pk,
          {
            pk: f.pk,
            username: f.username,
            fullName: f.full_name,
            avatarUrl: f.profile_pic_url,
          },
        ])
      ),
      syncedAt: cached.last_synced_at,
      totalCount: cached.followers.length,
    };
  }

  public setSnapshot(snapshot: ViewerSnapshot): void {
    this.currentSnapshot = snapshot;
  }

  public getSnapshot(): ViewerSnapshot | null {
    return this.currentSnapshot;
  }

  public setPreviousSlideTotals(totals: number[]): void {
    this.previousSlideTotals = totals;
    if (this.currentSnapshot) {
      this.recomputeAnalytics();
    }
  }

  public getFollowerCache(): FollowerCache | null {
    return this.followerCache;
  }

  public setFollowerCache(cache: FollowerCache | null): void {
    this.followerCache = cache;
    if (this.currentSnapshot) {
      this.recomputeAnalytics();
    }
    this.updateSyncButtonDOM();
  }

  public recomputeAnalytics(): void {
    if (!this.currentSnapshot) return;
    const analytics = computeStoryAnalytics(
      this.currentSnapshot,
      this.followerCache,
      this.currentMeta,
      this.previousSlideTotals
    );
    this.updateAnalytics(analytics);
  }

  public async handleFollowerSync(): Promise<void> {
    if (this.isSyncingFollowers) return;

    let userId = resolveActiveUserId() || getActiveUserId();
    if (!userId) {
      userId = await getActiveUserIdAsync();
    }

    if (!userId) {
      this.syncProgressText = 'ID akun tidak ditemukan';
      this.updateSyncButtonDOM();
      return;
    }

    this.isSyncingFollowers = true;
    this.syncProgressText = 'Menyinkronkan…';
    this.updateSyncButtonDOM();

    try {
      const result = await syncFollowers(userId, {
        onProgress: (loaded, total) => {
          this.syncProgressText = total ? `${loaded}/${total}` : `${loaded} akun`;
          this.updateSyncButtonDOM();
        },
      });

      this.setFollowerCacheFromData(result);
      this.syncProgressText = 'Tersinkron';
      if (this.currentSnapshot) {
        this.recomputeAnalytics();
      } else {
        this.render();
      }
    } catch (err) {
      this.syncProgressText = String((err as Error)?.message || 'Gagal sinkron');
    } finally {
      this.isSyncingFollowers = false;
      this.updateSyncButtonDOM();
    }
  }

  private getSyncButtonLabel(): string {
    if (this.isSyncingFollowers) {
      return 'Menyinkronkan…';
    }
    if (this.followerCache && this.followerCache.ids.size > 0) {
      return `${this.followerCache.ids.size} Followers Tersinkron`;
    }
    return STRINGS.SYNC_FOLLOWERS;
  }

  private updateSyncButtonDOM(): void {
    const btns = this.shadow.querySelectorAll<HTMLButtonElement>('#dpg-sync-followers-btn, #dpg-idle-sync-btn');
    btns.forEach((btn) => {
      btn.disabled = this.isSyncingFollowers;
    });
    const label = this.shadow.querySelector('.dpg-sync-label');
    const icon = this.shadow.querySelector('.dpg-sync-icon');
    const status = this.shadow.querySelector('.dpg-sync-status');

    if (label) {
      label.textContent = this.getSyncButtonLabel();
    }
    if (icon) {
      icon.classList.toggle('spinning', this.isSyncingFollowers);
    }
    if (status) {
      status.textContent = this.syncProgressText;
    }
  }

  private render(): void {
    try {
      const collapsedCount = this.currentAnalytics?.totalViews.value;
      const collapsedLabel = this.isCollapsed
        ? collapsedCount !== null && collapsedCount !== undefined
          ? `${STRINGS.TITLE_COMPACT} (${collapsedCount.toLocaleString()})`
          : STRINGS.TITLE_COMPACT
        : '';

      this.shadow.innerHTML = `
        <style>${this.getStyles()}</style>
        <div class="dpg-sidebar-root ${this.isCollapsed ? 'collapsed' : ''}" role="region" aria-label="Statistik Story">
          <button class="dpg-toggle-handle" type="button" aria-expanded="${!this.isCollapsed}" aria-label="${
            this.isCollapsed ? STRINGS.EXPAND_PANEL : STRINGS.COLLAPSE_PANEL
          }" title="${this.isCollapsed ? STRINGS.EXPAND_PANEL : STRINGS.COLLAPSE_PANEL}">
            <span class="dpg-toggle-icon">${
              this.isCollapsed ? iconChevronLeft(14, 'currentColor') : iconChevronRight(14, 'currentColor')
            }</span>
            <span class="dpg-toggle-label">${collapsedLabel}</span>
          </button>

          <div class="dpg-sidebar-card">
            <header class="dpg-header">
              <div class="dpg-header-left">
                <span class="dpg-title">${STRINGS.TITLE}</span>
                <span class="dpg-meta-row">
                  <span class="dpg-slide-counter"></span>
                  <span class="dpg-story-time"></span>
                </span>
              </div>
              <div class="dpg-header-right">
                <span class="dpg-coverage-badge"></span>
              </div>
            </header>

            <div class="dpg-body">
              ${this.renderBodyStateContent()}
            </div>
          </div>
        </div>
      `;

      this.bindDOMEvents();
      this.updateHeaderDOM();
      if (this.state === 'ready' || this.state === 'partial') {
        this.renderViewerList();
      }
    } catch (err) {
      if (this.killSwitch.recordError(err)) {
        this.renderDisabledState();
      }
    }
  }

  private renderBodyStateContent(): string {
    switch (this.state) {
      case 'idle':
        return `
          <div class="dpg-state-container">
            <div class="dpg-state-icon">${iconEye(24, '#5b8ec7')}</div>
            <p class="dpg-state-title">Siap Memantau Penonton</p>
            <p class="dpg-state-text">${STRINGS.HINT_OPEN_VIEWERS}</p>
            <div class="dpg-idle-sync-wrap">
              <button type="button" class="dpg-sync-btn" id="dpg-idle-sync-btn" ${this.isSyncingFollowers ? 'disabled' : ''}>
                <span class="dpg-sync-icon ${this.isSyncingFollowers ? 'spinning' : ''}">${iconRefresh(13, '#5b8ec7')}</span>
                <span class="dpg-sync-label">${this.getSyncButtonLabel()}</span>
              </button>
              <span class="dpg-sync-status">${this.syncProgressText}</span>
            </div>
          </div>
        `;
      case 'loading':
        return `
          <div class="dpg-state-container">
            <div class="dpg-spinner"></div>
            <p class="dpg-state-text">${STRINGS.LOADING}</p>
          </div>
        `;
      case 'unavailable_not_owner':
        return `
          <div class="dpg-state-container">
            <div class="dpg-state-icon">${iconAlertTriangle(24, '#f59e0b')}</div>
            <p class="dpg-state-text">${STRINGS.UNAVAILABLE_NOT_OWNER}</p>
          </div>
        `;
      case 'disabled':
      case 'error':
        return `
          <div class="dpg-state-container">
            <div class="dpg-state-icon">${iconAlertTriangle(24, '#ef4444')}</div>
            <p class="dpg-state-text">${STRINGS.ERROR_DISABLED}</p>
          </div>
        `;
      case 'ready':
      case 'partial':
        return this.renderActiveDashboardHTML();
    }
  }

  private renderActiveDashboardHTML(): string {
    const isPartial = this.state === 'partial';
    return `
      <div class="dpg-dashboard-content">
        <!-- Hero Metric: Total Views + Coverage Bar -->
        <div class="dpg-hero-card" id="card-views">
          <div class="dpg-hero-top">
            <div>
              <div class="dpg-metric-label">${STRINGS.TOTAL_VIEWS}</div>
              <div class="dpg-hero-value" id="val-views">0</div>
            </div>
            <div class="dpg-hero-right">
              <span class="dpg-metric-sub" id="sub-views"></span>
            </div>
          </div>
          ${
            isPartial
              ? `<div class="dpg-partial-banner" role="status">
                  <span class="dpg-banner-icon">${iconInfo(13, '#f59e0b')}</span>
                  <span class="dpg-banner-text">Gulir daftar penonton Instagram untuk memuat sisa penonton.</span>
                </div>`
              : ''
          }
        </div>

        <!-- Secondary 3-Column Metrics Strip -->
        <div class="dpg-metrics-strip">
          <div class="dpg-mini-card" id="card-likers">
            <div class="dpg-mini-label">
              ${iconHeart(11, '#f43f5e')}
              <span>${STRINGS.LIKERS}</span>
            </div>
            <div class="dpg-mini-val" id="val-likers">0</div>
            <div class="dpg-mini-sub" id="sub-likers"></div>
          </div>

          <div class="dpg-mini-card" id="card-nonfollowers">
            <div class="dpg-mini-label">
              ${iconUserMinus(11, '#a1a1aa')}
              <span>${STRINGS.NON_FOLLOWERS}</span>
            </div>
            <div class="dpg-mini-val" id="val-nonfollowers">—</div>
            <div class="dpg-mini-sub" id="sub-nonfollowers"></div>
          </div>

          <div class="dpg-mini-card" id="card-dropoff">
            <div class="dpg-mini-label">
              ${iconTrendingDown(11, '#a1a1aa')}
              <span>${STRINGS.DROP_OFF}</span>
            </div>
            <div class="dpg-mini-val" id="val-dropoff">—</div>
            <div class="dpg-mini-sub" id="sub-dropoff"></div>
          </div>
        </div>

        <!-- Conditional Timing Chart (hidden when API lacks timestamps) -->
        <div class="dpg-chart-container" id="dpg-timing-chart" style="display: none;" role="img" aria-label="Waktu Melihat Story"></div>

        <!-- Follower Baseline Sync Action -->
        <div class="dpg-sync-banner">
          <button type="button" class="dpg-sync-btn" id="dpg-sync-followers-btn" title="Sinkronkan daftar followers untuk menghitung Non-Follower dan Belum Menonton" ${this.isSyncingFollowers ? 'disabled' : ''}>
            <span class="dpg-sync-icon ${this.isSyncingFollowers ? 'spinning' : ''}">${iconRefresh(12, '#5b8ec7')}</span>
            <span class="dpg-sync-label">${this.getSyncButtonLabel()}</span>
          </button>
          <span class="dpg-sync-status" id="dpg-sync-status">${this.syncProgressText}</span>
        </div>

        <!-- Search + Copy Toolbar -->
        <div class="dpg-search-row">
          <div class="dpg-search-box">
            <span class="dpg-search-icon">${iconSearch(13, '#71717a')}</span>
            <input
              type="text"
              class="dpg-search-input"
              placeholder="${STRINGS.SEARCH_PLACEHOLDER}"
              aria-label="${STRINGS.SEARCH_PLACEHOLDER}"
              value=""
            />
            <button type="button" class="dpg-search-clear" id="dpg-search-clear" title="Bersihkan pencarian" style="display: ${this.searchQuery ? 'flex' : 'none'};">×</button>
          </div>
          <button type="button" class="dpg-copy-btn" id="dpg-copy-list-btn" title="Salin semua username di tab ini">Salin</button>
        </div>

        <!-- Segmented Tab Bar -->
        <div class="dpg-tab-bar" role="tablist" aria-label="Kategori Penonton">
          <button class="dpg-tab-btn ${this.currentTab === 'all' ? 'active' : ''}" type="button" role="tab" data-tab="all" aria-selected="${this.currentTab === 'all'}">
            <span>${STRINGS.TAB_ALL}</span>
            <span class="dpg-tab-count" id="count-all">0</span>
          </button>
          <button class="dpg-tab-btn ${this.currentTab === 'nonFollowers' ? 'active' : ''}" type="button" role="tab" data-tab="nonFollowers" aria-selected="${this.currentTab === 'nonFollowers'}">
            <span>${STRINGS.TAB_NON_FOLLOWERS}</span>
            <span class="dpg-tab-count" id="count-nonfollowers">0</span>
          </button>
          <button class="dpg-tab-btn ${this.currentTab === 'likers' ? 'active' : ''}" type="button" role="tab" data-tab="likers" aria-selected="${this.currentTab === 'likers'}">
            <span>${STRINGS.TAB_LIKERS}</span>
            <span class="dpg-tab-count" id="count-likers">0</span>
          </button>
          <button class="dpg-tab-btn ${this.currentTab === 'unviewed' ? 'active' : ''}" type="button" role="tab" data-tab="unviewed" aria-selected="${this.currentTab === 'unviewed'}">
            <span>${STRINGS.TAB_UNVIEWED}</span>
            <span class="dpg-tab-count" id="count-unviewed">0</span>
          </button>
        </div>

        <!-- Single-Scroll Viewer List Container -->
        <div class="dpg-viewer-list" role="tabpanel" tabindex="0">
          <div class="dpg-viewer-list-inner"></div>
        </div>
      </div>
    `;
  }

  private bindDOMEvents(): void {
    const toggleBtn = this.shadow.querySelector('.dpg-toggle-handle');
    toggleBtn?.addEventListener('click', () => this.toggleCollapse());

    const searchInput = this.shadow.querySelector<HTMLInputElement>('.dpg-search-input');
    if (searchInput) {
      searchInput.value = this.searchQuery;
      searchInput.addEventListener('input', (e) => {
        this.handleSearchInput((e.target as HTMLInputElement).value);
      });
    }

    const clearBtn = this.shadow.querySelector<HTMLButtonElement>('#dpg-search-clear');
    clearBtn?.addEventListener('click', () => {
      if (searchInput) searchInput.value = '';
      this.searchQuery = '';
      clearBtn.style.display = 'none';
      this.renderViewerList();
    });

    const copyBtn = this.shadow.querySelector<HTMLButtonElement>('#dpg-copy-list-btn');
    copyBtn?.addEventListener('click', async () => {
      if (this.currentFilteredList.length === 0) return;
      const text = this.currentFilteredList.map((v) => `@${v.username}`).join('\n');
      try {
        await navigator.clipboard?.writeText(text);
        copyBtn.textContent = 'Tersalin';
        setTimeout(() => {
          copyBtn.textContent = 'Salin';
        }, 1500);
      } catch {}
    });

    const tabButtons = this.shadow.querySelectorAll<HTMLButtonElement>('.dpg-tab-btn');
    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetTab = btn.dataset.tab as ViewerTab;
        if (targetTab) {
          this.setTab(targetTab);
        }
      });
    });

    this.shadow.querySelectorAll<HTMLButtonElement>('#dpg-sync-followers-btn, #dpg-idle-sync-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.handleFollowerSync();
      });
    });

    this.updateMetricsDOM();
    this.updateSyncButtonDOM();
  }

  private updateHeaderDOM(): void {
    const counterEl = this.shadow.querySelector('.dpg-slide-counter');
    const badgeEl = this.shadow.querySelector('.dpg-coverage-badge');
    const timeEl = this.shadow.querySelector('.dpg-story-time');

    if (counterEl) {
      if (this.currentMeta && this.currentMeta.slideIndex !== null && this.currentMeta.slideCount !== null) {
        counterEl.textContent = STRINGS.SLIDE_COUNT(
          this.currentMeta.slideIndex + 1,
          this.currentMeta.slideCount
        );
      } else {
        counterEl.textContent = '';
      }
    }

    if (timeEl) {
      if (this.currentMeta?.takenAt) {
        const { relative, absolute } = formatRelativeTime(this.currentMeta.takenAt);
        timeEl.textContent = counterEl?.textContent ? `• ${relative}` : relative;
        timeEl.setAttribute('title', absolute);
      } else {
        timeEl.textContent = '';
      }
    }

    if (badgeEl) {
      if (this.currentAnalytics) {
        const loaded = this.currentAnalytics.tabs.all.length;
        const total = this.currentAnalytics.totalViews.value ?? loaded;
        badgeEl.textContent = STRINGS.COVERAGE_LOADED(loaded, total);
        badgeEl.classList.toggle('partial', this.currentAnalytics.coverage < 1);
      } else {
        badgeEl.textContent = '';
      }
    }
  }

  private updateMetricsDOM(): void {
    if (!this.currentAnalytics) return;

    const { totalViews, nonFollowers, likers, dropOff, timingBuckets, tabs } = this.currentAnalytics;

    const valViews = this.shadow.querySelector('#val-views');
    const subViews = this.shadow.querySelector('#sub-views');
    if (valViews) {
      valViews.textContent = totalViews.value !== null ? totalViews.value.toLocaleString() : '—';
    }
    if (subViews) {
      subViews.textContent = totalViews.isEstimate ? STRINGS.BADGE_ESTIMATE : '';
    }

    const valNonFollowers = this.shadow.querySelector('#val-nonfollowers');
    const subNonFollowers = this.shadow.querySelector('#sub-nonfollowers');
    if (valNonFollowers) {
      valNonFollowers.textContent =
        nonFollowers.status === 'unavailable'
          ? '—'
          : nonFollowers.count !== null
            ? nonFollowers.count.toLocaleString()
            : '—';
    }
    if (subNonFollowers) {
      subNonFollowers.textContent =
        nonFollowers.percentage !== null
          ? `${nonFollowers.percentage.toFixed(1)}%`
          : nonFollowers.status === 'unavailable'
            ? 'Perlu sinkron'
            : '';
    }

    const valLikers = this.shadow.querySelector('#val-likers');
    const subLikers = this.shadow.querySelector('#sub-likers');
    if (valLikers) {
      valLikers.textContent = likers.count !== null ? likers.count.toLocaleString() : '0';
    }
    if (subLikers) {
      subLikers.textContent = likers.percentage !== null ? `${likers.percentage.toFixed(1)}%` : '';
    }

    const valDropoff = this.shadow.querySelector('#val-dropoff');
    const subDropoff = this.shadow.querySelector('#sub-dropoff');
    const isFirstSlide =
      this.currentMeta !== null &&
      (this.currentMeta.slideIndex === 0 || this.currentMeta.slideCount === 1);

    if (valDropoff) {
      if (isFirstSlide) {
        valDropoff.textContent = 'Slide Pertama (0%)';
      } else if (dropOff.rate !== null) {
        valDropoff.textContent = `${(dropOff.rate * 100).toFixed(1)}%`;
      } else {
        valDropoff.textContent = '—';
      }
    }
    if (subDropoff) {
      subDropoff.textContent = dropOff.isEstimate ? STRINGS.BADGE_ESTIMATE : '';
    }

    const countAll = this.shadow.querySelector('#count-all');
    const countNon = this.shadow.querySelector('#count-nonfollowers');
    const countLik = this.shadow.querySelector('#count-likers');
    const countUnv = this.shadow.querySelector('#count-unviewed');
    if (countAll) countAll.textContent = String(tabs.all.length);
    if (countNon) countNon.textContent = String(tabs.nonFollowers.length);
    if (countLik) countLik.textContent = String(tabs.likers.length);
    if (countUnv) {
      countUnv.textContent =
        this.followerCache && this.followerCache.ids.size > 0 ? String(tabs.unviewed.length) : '—';
    }

    this.renderTimingChart(timingBuckets);
  }

  private renderTimingChart(buckets: AnalyticsResult['timingBuckets']): void {
    const container = this.shadow.querySelector<HTMLElement>('#dpg-timing-chart');
    if (!container) return;

    // Hide timing chart cleanly if timestamps are missing from API payload
    if (!buckets || buckets.length === 0) {
      container.style.display = 'none';
      container.innerHTML = '';
      return;
    }

    container.style.display = 'flex';
    const maxCount = Math.max(...buckets.map((b) => b.count), 1);
    const barsHtml = buckets
      .map((b) => {
        const heightPct = Math.round((b.count / maxCount) * 100);
        return `
          <div class="dpg-bar-group" title="${b.label}: ${b.count} penonton">
            <div class="dpg-bar-track">
              <div class="dpg-bar-fill" style="height: ${Math.max(heightPct, 6)}%;"></div>
            </div>
            <span class="dpg-bar-label">${b.label}</span>
          </div>
        `;
      })
      .join('');

    container.innerHTML = `
      <div class="dpg-chart-header">
        <span class="dpg-chart-title">Distribusi Waktu Penonton</span>
      </div>
      <div class="dpg-chart-bars">
        ${barsHtml}
      </div>
    `;
  }

  private renderViewerList(): void {
    const listInner = this.shadow.querySelector('.dpg-viewer-list-inner');
    if (!listInner) return;

    // Cleanly detach any previous scroll handler before re-rendering
    if (this.activeScrollContainer && this.activeScrollHandler) {
      this.activeScrollContainer.removeEventListener('scroll', this.activeScrollHandler);
      this.activeScrollContainer = null;
      this.activeScrollHandler = null;
    }

    listInner.innerHTML = '';

    if (!this.currentAnalytics) {
      this.currentFilteredList = [];
      const emptyEl = document.createElement('div');
      emptyEl.className = 'dpg-list-empty';
      emptyEl.textContent = STRINGS.WAITING_DATA;
      listInner.appendChild(emptyEl);
      return;
    }

    let sourceList: StoryViewer[] = [];
    switch (this.currentTab) {
      case 'all':
        sourceList = this.currentAnalytics.tabs.all;
        break;
      case 'nonFollowers':
        sourceList = this.currentAnalytics.tabs.nonFollowers;
        break;
      case 'likers':
        sourceList = this.currentAnalytics.tabs.likers;
        break;
      case 'unviewed':
        sourceList = this.currentAnalytics.tabs.unviewed;
        break;
    }

    if (this.currentTab === 'unviewed' && sourceList.length === 0) {
      this.currentFilteredList = [];
      const emptyEl = document.createElement('div');
      emptyEl.className = 'dpg-list-empty';
      const hasFollowers = Boolean(this.followerCache && this.followerCache.ids.size > 0);
      emptyEl.textContent = hasFollowers ? STRINGS.UNVIEWED_ALL_WATCHED : STRINGS.UNVIEWED_EMPTY_SYNC;
      listInner.appendChild(emptyEl);
      return;
    }

    const filtered = this.searchQuery
      ? sourceList.filter((v) => {
          const matchUser = v.username.toLowerCase().includes(this.searchQuery);
          const matchFull = v.fullName ? v.fullName.toLowerCase().includes(this.searchQuery) : false;
          return matchUser || matchFull;
        })
      : sourceList;

    this.currentFilteredList = filtered;

    if (filtered.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'dpg-list-empty';
      emptyEl.textContent = STRINGS.EMPTY_LIST;
      listInner.appendChild(emptyEl);
      return;
    }

    const CHUNK_SIZE = 100;
    const initialLimit = Math.min(filtered.length, CHUNK_SIZE);
    const fragment = document.createDocumentFragment();

    for (let i = 0; i < initialLimit; i++) {
      const viewer = filtered[i]!;
      fragment.appendChild(this.createViewerRowElement(viewer));
    }

    listInner.appendChild(fragment);

    let currentRendered = initialLimit;
    const scrollContainer = this.shadow.querySelector('.dpg-viewer-list');
    if (scrollContainer && filtered.length > initialLimit) {
      const onScroll = () => {
        if (
          scrollContainer.scrollTop + scrollContainer.clientHeight >=
          scrollContainer.scrollHeight - 80
        ) {
          if (currentRendered < filtered.length) {
            const nextLimit = Math.min(currentRendered + CHUNK_SIZE, filtered.length);
            const nextFrag = document.createDocumentFragment();
            for (let i = currentRendered; i < nextLimit; i++) {
              nextFrag.appendChild(this.createViewerRowElement(filtered[i]!));
            }
            listInner.appendChild(nextFrag);
            currentRendered = nextLimit;
          }
        }
      };
      this.activeScrollContainer = scrollContainer;
      this.activeScrollHandler = onScroll;
      scrollContainer.addEventListener('scroll', onScroll, { passive: true });
    }
  }

  private createViewerRowElement(viewer: StoryViewer): HTMLElement {
    const row = document.createElement('a');
    row.className = 'dpg-viewer-row';
    row.href = `https://www.instagram.com/${encodeURIComponent(viewer.username)}/`;
    row.target = '_blank';
    row.rel = 'noopener noreferrer';

    const avatarBox = document.createElement('div');
    avatarBox.className = 'dpg-avatar-box';

    const fallbackDiv = this.createInitialsAvatar(viewer.username);
    fallbackDiv.className = 'dpg-initials-avatar avatar-fallback';

    if (viewer.avatarUrl) {
      fallbackDiv.style.display = 'none';

      const img = document.createElement('img');
      img.className = 'dpg-avatar-img';
      img.loading = 'lazy';
      img.alt = viewer.username;
      img.src = viewer.avatarUrl;
      img.onerror = () => {
        img.style.display = 'none';
        fallbackDiv.style.display = 'flex';
      };

      avatarBox.appendChild(img);
      avatarBox.appendChild(fallbackDiv);
    } else {
      fallbackDiv.style.display = 'flex';
      avatarBox.appendChild(fallbackDiv);
    }

    const infoBox = document.createElement('div');
    infoBox.className = 'dpg-info-box';

    const usernameLine = document.createElement('div');
    usernameLine.className = 'dpg-username-line';

    const usernameSpan = document.createElement('span');
    usernameSpan.className = 'dpg-viewer-username';
    usernameSpan.textContent = viewer.username;
    usernameLine.appendChild(usernameSpan);

    if (viewer.isVerified) {
      const verifiedIcon = document.createElement('span');
      verifiedIcon.className = 'dpg-verified-icon';
      verifiedIcon.innerHTML = iconBadgeCheck(12, '#5b8ec7');
      usernameLine.appendChild(verifiedIcon);
    }

    infoBox.appendChild(usernameLine);

    if (viewer.fullName) {
      const fullNameSpan = document.createElement('span');
      fullNameSpan.className = 'dpg-viewer-fullname';
      fullNameSpan.textContent = viewer.fullName;
      infoBox.appendChild(fullNameSpan);
    }

    const badgesBox = document.createElement('div');
    badgesBox.className = 'dpg-badges-box';

    if (viewer.hasLiked) {
      const heartBadge = document.createElement('span');
      heartBadge.className = 'dpg-badge-heart';
      heartBadge.innerHTML = iconHeart(12, '#f43f5e');
      heartBadge.title = STRINGS.TAB_LIKERS;
      badgesBox.appendChild(heartBadge);
    }

    if (viewer.followedBy === false) {
      const nonFollowerBadge = document.createElement('span');
      nonFollowerBadge.className = 'dpg-badge-nonfollower';
      nonFollowerBadge.textContent = 'Non-fol';
      badgesBox.appendChild(nonFollowerBadge);
    }

    row.appendChild(avatarBox);
    row.appendChild(infoBox);
    row.appendChild(badgesBox);

    return row;
  }

  private createInitialsAvatar(username: string): HTMLElement {
    const div = document.createElement('div');
    div.className = 'dpg-initials-avatar';
    div.textContent = (username.charAt(0) || '?').toUpperCase();
    return div;
  }

  private renderDisabledState(): void {
    const body = this.shadow.querySelector('.dpg-body');
    if (body) {
      body.innerHTML = `
        <div class="dpg-state-container">
          <div class="dpg-state-icon">${iconAlertTriangle(24, '#ef4444')}</div>
          <p class="dpg-state-text">${STRINGS.ERROR_DISABLED}</p>
        </div>
      `;
    }
  }

  public destroy(): void {
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
      this.searchDebounceTimer = null;
    }
    if (this.activeScrollContainer && this.activeScrollHandler) {
      this.activeScrollContainer.removeEventListener('scroll', this.activeScrollHandler);
      this.activeScrollContainer = null;
      this.activeScrollHandler = null;
    }
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = null;
    }
    for (const cleanup of this.eventCleanupFns) {
      try {
        cleanup();
      } catch {}
    }
    this.eventCleanupFns = [];
    safeRemoveNode(this.host);
  }

  /**
   * Obsidian Dark Design System matching Instagram Stories & Downplaygram brand palette (#315B8C / #5b8ec7)
   */
  private getStyles(): string {
    return `
      :host {
        all: initial;
        display: block !important;
        position: fixed !important;
        top: 20px !important;
        right: 20px !important;
        bottom: 84px !important;
        width: min(344px, calc(100vw - 32px)) !important;
        z-index: 999998 !important;
        pointer-events: none !important;
        font-family: ${SYSTEM_FONT_FAMILY} !important;
        box-sizing: border-box !important;
      }

      *, *::before, *::after {
        box-sizing: border-box !important;
        font-family: inherit !important;
      }

      .dpg-sidebar-root {
        position: relative;
        width: 100%;
        height: 100%;
        display: flex;
        flex-direction: column;
        align-items: flex-end;
        pointer-events: none;
      }

      .dpg-sidebar-root.collapsed {
        height: auto;
      }

      /* Toggle button: subtle icon inside header when expanded, clean horizontal pill when collapsed */
      .dpg-toggle-handle {
        pointer-events: auto;
        position: absolute;
        top: 12px;
        right: 12px;
        width: 28px;
        height: 28px;
        background: rgba(255, 255, 255, 0.06);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        color: #d4d4d8;
        cursor: pointer;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 6px;
        z-index: 10;
        outline: none;
        transition: background 0.15s ease, color 0.15s ease;
      }

      .dpg-toggle-handle:hover {
        background: rgba(255, 255, 255, 0.12);
        color: #ffffff;
      }

      .dpg-toggle-handle:focus-visible {
        outline: 2px solid #5b8ec7;
      }

      .dpg-sidebar-root.collapsed .dpg-toggle-handle {
        position: static;
        width: auto;
        height: 36px;
        padding: 0 14px;
        border-radius: 9999px;
        background: rgba(17, 17, 19, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.14);
        color: #fafafa;
        box-shadow: 0 8px 24px rgba(0, 0, 0, 0.55);
      }

      .dpg-toggle-label {
        font-size: 12.5px;
        font-weight: 600;
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .dpg-sidebar-root:not(.collapsed) .dpg-toggle-label {
        display: none;
      }

      .dpg-sidebar-card {
        pointer-events: auto;
        width: 100%;
        height: 100%;
        background: rgba(17, 17, 19, 0.96);
        border: 1px solid rgba(255, 255, 255, 0.09);
        border-radius: 14px;
        box-shadow: 0 20px 44px rgba(0, 0, 0, 0.65);
        color: #fafafa;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .dpg-sidebar-root.collapsed .dpg-sidebar-card {
        display: none;
      }

      .dpg-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 13px 48px 12px 16px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: #141417;
        flex-shrink: 0;
        gap: 8px;
      }

      .dpg-header-left {
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      .dpg-title {
        font-size: 14px;
        font-weight: 700;
        letter-spacing: -0.01em;
        color: #fafafa;
      }

      .dpg-meta-row {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: 11px;
        color: #a1a1aa;
        font-variant-numeric: tabular-nums;
      }

      .dpg-meta-row:empty,
      .dpg-slide-counter:empty + .dpg-story-time:empty {
        display: none;
      }

      .dpg-coverage-badge {
        font-size: 10.5px;
        font-weight: 600;
        padding: 3px 8px;
        border-radius: 6px;
        background: rgba(91, 142, 199, 0.14);
        color: #8bb8eb;
        border: 1px solid rgba(91, 142, 199, 0.28);
        white-space: nowrap;
        font-variant-numeric: tabular-nums;
      }

      .dpg-coverage-badge:empty {
        display: none;
      }

      .dpg-coverage-badge.partial {
        background: rgba(245, 158, 11, 0.14);
        color: #fbbf24;
        border-color: rgba(245, 158, 11, 0.3);
      }

      .dpg-body {
        padding: 12px 14px 14px;
        display: flex;
        flex-direction: column;
        flex: 1;
        min-height: 0;
        overflow: hidden;
      }

      .dpg-dashboard-content {
        display: flex;
        flex-direction: column;
        gap: 10px;
        flex: 1;
        min-height: 0;
      }

      /* States */
      .dpg-state-container {
        flex: 1;
        padding: 28px 16px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 10px;
      }

      .dpg-state-icon {
        width: 44px;
        height: 44px;
        border-radius: 12px;
        background: rgba(91, 142, 199, 0.1);
        border: 1px solid rgba(91, 142, 199, 0.2);
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .dpg-state-title {
        margin: 0;
        font-size: 13.5px;
        font-weight: 600;
        color: #fafafa;
      }

      .dpg-state-text {
        font-size: 12.5px;
        line-height: 1.5;
        color: #a1a1aa;
        margin: 0;
        max-width: 260px;
      }

      .dpg-idle-sync-wrap {
        margin-top: 6px;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 6px;
      }

      .dpg-spinner {
        width: 22px;
        height: 22px;
        border: 2px solid rgba(255, 255, 255, 0.12);
        border-top-color: #5b8ec7;
        border-radius: 50%;
        animation: dpg-spin 0.8s linear infinite;
      }

      @keyframes dpg-spin {
        to { transform: rotate(360deg); }
      }

      /* Hero Metric Card */
      .dpg-hero-card {
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 10px;
        padding: 10px 12px;
        display: flex;
        flex-direction: column;
        gap: 8px;
        flex-shrink: 0;
      }

      .dpg-hero-top {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
      }

      .dpg-metric-label {
        font-size: 11px;
        font-weight: 500;
        color: #a1a1aa;
      }

      .dpg-hero-value {
        font-size: 24px;
        font-weight: 700;
        color: #ffffff;
        letter-spacing: -0.02em;
        line-height: 1.15;
        font-variant-numeric: tabular-nums;
      }

      .dpg-metric-sub {
        font-size: 10.5px;
        color: #a1a1aa;
      }

      .dpg-partial-banner {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 8px;
        border-radius: 7px;
        background: rgba(245, 158, 11, 0.1);
        border: 1px solid rgba(245, 158, 11, 0.22);
        font-size: 11px;
        color: #fbbf24;
      }

      /* Secondary 3-Column Strip */
      .dpg-metrics-strip {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 6px;
        flex-shrink: 0;
      }

      .dpg-mini-card {
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 9px;
        padding: 8px 9px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 0;
      }

      .dpg-mini-label {
        display: flex;
        align-items: center;
        gap: 4px;
        font-size: 10.5px;
        font-weight: 500;
        color: #a1a1aa;
        white-space: nowrap;
      }

      .dpg-mini-val {
        font-size: 15px;
        font-weight: 700;
        color: #fafafa;
        font-variant-numeric: tabular-nums;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      #val-dropoff {
        font-size: 13px;
        line-height: 1.3;
      }

      .dpg-mini-sub {
        font-size: 10px;
        color: #71717a;
        min-height: 12px;
        font-variant-numeric: tabular-nums;
      }

      /* Timing Chart */
      .dpg-chart-container {
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 10px;
        padding: 9px 10px;
        flex-direction: column;
        gap: 6px;
        flex-shrink: 0;
      }

      .dpg-chart-title {
        font-size: 11px;
        font-weight: 600;
        color: #a1a1aa;
      }

      .dpg-chart-bars {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        height: 44px;
        gap: 6px;
      }

      .dpg-bar-group {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 3px;
        height: 100%;
      }

      .dpg-bar-track {
        flex: 1;
        width: 100%;
        max-width: 16px;
        background: rgba(255, 255, 255, 0.05);
        border-radius: 3px;
        display: flex;
        align-items: flex-end;
        overflow: hidden;
      }

      .dpg-bar-fill {
        width: 100%;
        background: #5b8ec7;
        border-radius: 3px;
      }

      .dpg-bar-label {
        font-size: 9px;
        color: #71717a;
      }

      /* Follower Sync Banner */
      .dpg-sync-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 8px;
        border-radius: 8px;
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.07);
        flex-shrink: 0;
      }

      .dpg-sync-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: rgba(49, 91, 140, 0.22);
        border: 1px solid rgba(91, 142, 199, 0.35);
        border-radius: 6px;
        color: #e4e4e7;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: background 0.15s ease;
        outline: none;
        white-space: nowrap;
      }

      .dpg-sync-btn:hover:not(:disabled) {
        background: rgba(49, 91, 140, 0.36);
        color: #ffffff;
      }

      .dpg-sync-btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }

      .dpg-sync-icon {
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .dpg-sync-icon.spinning {
        animation: dpg-spin 0.8s linear infinite;
      }

      .dpg-sync-status {
        font-size: 10.5px;
        color: #a1a1aa;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 120px;
      }

      /* Search + Copy */
      .dpg-search-row {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-shrink: 0;
      }

      .dpg-search-box {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 7px;
        background: #09090b;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        padding: 6px 9px;
        min-width: 0;
      }

      .dpg-search-box:focus-within {
        border-color: #5b8ec7;
      }

      .dpg-search-input {
        flex: 1;
        background: transparent;
        border: none;
        outline: none;
        color: #fafafa;
        font-size: 12px;
        min-width: 0;
      }

      .dpg-search-input::placeholder {
        color: #71717a;
      }

      .dpg-search-clear {
        background: transparent;
        border: none;
        color: #a1a1aa;
        cursor: pointer;
        font-size: 15px;
        line-height: 1;
        padding: 0 2px;
        align-items: center;
        justify-content: center;
      }

      .dpg-copy-btn {
        background: #18181b;
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        color: #d4d4d8;
        font-size: 11px;
        font-weight: 600;
        padding: 6px 10px;
        cursor: pointer;
        white-space: nowrap;
      }

      .dpg-copy-btn:hover {
        background: #27272a;
        color: #ffffff;
      }

      /* Segmented Tabs */
      .dpg-tab-bar {
        display: flex;
        gap: 3px;
        background: #09090b;
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 8px;
        padding: 3px;
        flex-shrink: 0;
      }

      .dpg-tab-btn {
        flex: 1;
        background: transparent;
        border: none;
        outline: none;
        border-radius: 6px;
        padding: 5px 4px;
        font-size: 10.5px;
        font-weight: 600;
        color: #a1a1aa;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        white-space: nowrap;
        transition: all 0.15s ease;
      }

      .dpg-tab-btn:focus-visible {
        outline: 2px solid #5b8ec7;
      }

      .dpg-tab-btn.active {
        background: #27272a;
        color: #ffffff;
      }

      .dpg-tab-count {
        font-size: 9.5px;
        padding: 1px 5px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.08);
        color: #d4d4d8;
        font-variant-numeric: tabular-nums;
      }

      .dpg-tab-btn.active .dpg-tab-count {
        background: rgba(91, 142, 199, 0.25);
        color: #ffffff;
      }

      /* Single-Scroll Viewer List */
      .dpg-viewer-list {
        flex: 1;
        min-height: 120px;
        display: flex;
        flex-direction: column;
        overflow-y: auto;
        overscroll-behavior: contain;
        padding-right: 2px;
      }

      .dpg-viewer-list::-webkit-scrollbar {
        width: 5px;
      }
      .dpg-viewer-list::-webkit-scrollbar-thumb {
        background: rgba(255, 255, 255, 0.14);
        border-radius: 999px;
      }

      .dpg-viewer-list-inner {
        display: flex;
        flex-direction: column;
        gap: 2px;
      }

      .dpg-viewer-row {
        display: flex;
        align-items: center;
        gap: 10px;
        padding: 6px 8px;
        border-radius: 8px;
        text-decoration: none;
        color: inherit;
        transition: background 0.12s ease;
      }

      .dpg-viewer-row:hover, .dpg-viewer-row:focus-visible {
        background: rgba(255, 255, 255, 0.06);
        outline: none;
      }

      .dpg-avatar-box {
        width: 32px;
        height: 32px;
        border-radius: 50%;
        overflow: hidden;
        flex-shrink: 0;
        background: #27272a;
      }

      .dpg-avatar-img {
        width: 100%;
        height: 100%;
        object-fit: cover;
      }

      .dpg-initials-avatar {
        width: 100%;
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        font-size: 12px;
        font-weight: 700;
        background: #27272a;
        color: #f4f4f5;
      }

      .dpg-info-box {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
      }

      .dpg-username-line {
        display: flex;
        align-items: center;
        gap: 4px;
      }

      .dpg-viewer-username {
        font-size: 12.5px;
        font-weight: 600;
        color: #fafafa;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .dpg-viewer-fullname {
        font-size: 10.5px;
        color: #a1a1aa;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .dpg-badges-box {
        display: flex;
        align-items: center;
        gap: 4px;
        flex-shrink: 0;
      }

      .dpg-badge-heart {
        display: flex;
        align-items: center;
      }

      .dpg-badge-nonfollower {
        font-size: 9.5px;
        font-weight: 600;
        padding: 2px 5px;
        border-radius: 4px;
        background: rgba(239, 68, 68, 0.14);
        color: #fca5a5;
        border: 1px solid rgba(239, 68, 68, 0.25);
      }

      .dpg-list-empty {
        padding: 24px 12px;
        text-align: center;
        font-size: 12px;
        color: #a1a1aa;
        line-height: 1.45;
      }

      @media (max-width: 1100px) {
        :host {
          right: 12px !important;
          width: min(316px, calc(100vw - 24px)) !important;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .dpg-sidebar-root, .dpg-spinner, .dpg-viewer-row {
          transition: none !important;
          animation: none !important;
        }
      }
    `;
  }
}

let activeSidebarController: StorySidebarController | null = null;

export function mountStorySidebar(): StorySidebarController | null {
  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  let host = document.querySelector<HTMLElement>(STORY_SIDEBAR_TAG);
  if (!host) {
    if (
      typeof window !== 'undefined' &&
      window.customElements &&
      typeof window.customElements.define === 'function' &&
      !window.customElements.get(STORY_SIDEBAR_TAG)
    ) {
      try {
        window.customElements.define(STORY_SIDEBAR_TAG, class extends HTMLElement {});
      } catch {}
    }

    host = document.createElement(STORY_SIDEBAR_TAG);
    document.body.appendChild(host);
    activeSidebarController = new StorySidebarController(host);
  } else if (!activeSidebarController) {
    activeSidebarController = new StorySidebarController(host);
  }

  return activeSidebarController;
}

export function unmountStorySidebar(): void {
  if (activeSidebarController) {
    activeSidebarController.destroy();
    activeSidebarController = null;
  } else if (typeof document !== 'undefined') {
    const existing = document.querySelector(STORY_SIDEBAR_TAG);
    if (existing) {
      safeRemoveNode(existing);
    }
  }
}

export function getStorySidebar(): StorySidebarController | null {
  return activeSidebarController;
}
