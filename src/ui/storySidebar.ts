/**
 * Downplaygram Story Analytics & Viewer Intelligence Panel
 * Docked Open Shadow DOM Web Component on instagram.com/stories/*
 * 
 * Strict Guardrails:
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
  iconClose,
  iconAlertTriangle,
  iconInfo,
  iconBadgeCheck,
  iconRefresh,
} from './storySidebar.icons';
import {
  getCachedFollowers,
  syncFollowers,
  type CachedFollowersData,
} from '../services/followerSync';
import {
  resolveActiveAccount,
  resolveActiveUserId,
  setActiveAccountFromPayload,
} from '../content/story-analytics/account-resolver';
import { computeStoryAnalytics, type FollowerCache } from '../analytics/storyAnalytics';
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
  if (diffMin < 60) return { relative: `${diffMin}m lalu`, absolute };
  const diffHours = Math.floor(diffMin / 60);
  if (diffHours < 24) return { relative: `${diffHours}j lalu`, absolute };
  const diffDays = Math.floor(diffHours / 24);
  return { relative: `${diffDays}h lalu`, absolute };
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
  private killSwitch: KillSwitch;
  private abortController: AbortController | null = null;
  private eventCleanupFns: Array<() => void> = [];
  private searchDebounceTimer: ReturnType<typeof setTimeout> | null = null;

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
    } catch {
      // Degrade to memory preference
    }
  }

  private async saveCollapsedPreference(collapsed: boolean): Promise<void> {
    this.isCollapsed = collapsed;
    this.updateCollapsedClass();
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local?.set) {
        await chrome.storage.local.set({ [STORAGE_KEY_PREFS]: collapsed });
      }
    } catch {
      // In-memory fallback
    }
  }

  /**
   * Guardrail B: Event Isolation
   * Stop propagation of keyboard & wheel events originating within sidebar
   * to prevent Instagram story player hotkeys (space, M, Esc, arrows) from firing.
   */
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

    // Isolate list wheel event to prevent background story scrolling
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
      const iconSpan = toggleBtn.querySelector('.dpg-toggle-icon');
      if (iconSpan) {
        iconSpan.innerHTML = this.isCollapsed
          ? iconChevronLeft(14, '#ffffff')
          : iconChevronRight(14, '#ffffff');
      }
      const labelSpan = toggleBtn.querySelector('.dpg-toggle-label');
      if (labelSpan) {
        labelSpan.textContent = this.isCollapsed ? STRINGS.TITLE : '';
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
    if (this.searchDebounceTimer) {
      clearTimeout(this.searchDebounceTimer);
    }
    this.searchDebounceTimer = setTimeout(() => {
      this.renderViewerList();
    }, 150);
  }

  private async loadInitialFollowerCache(): Promise<void> {
    try {
      const activeUserId = resolveActiveUserId();
      if (activeUserId) {
        const cached = await getCachedFollowers(activeUserId);
        if (cached && Array.isArray(cached.followers)) {
          this.setFollowerCacheFromData(cached);
          if (this.currentSnapshot) {
            this.recomputeAnalytics();
          }
          this.updateSyncButtonDOM();
        }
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
      this.currentMeta
    );
    this.updateAnalytics(analytics);
  }

  public async handleFollowerSync(): Promise<void> {
    if (this.isSyncingFollowers) return;
    const activeAcc = resolveActiveAccount();
    let userId = activeAcc.id;

    if (!userId && activeAcc.username) {
      this.syncProgressText = 'Mendeteksi profil…';
      this.updateSyncButtonDOM();
      try {
        const res = await fetch(
          `https://www.instagram.com/api/v1/users/web_profile_info/?username=${encodeURIComponent(activeAcc.username)}`,
          {
            headers: {
              'X-IG-App-ID': '936619743392459',
              'X-ASBD-ID': '129477',
              'X-Requested-With': 'XMLHttpRequest',
              Accept: 'application/json',
            },
            credentials: 'include',
          }
        );
        if (res.ok) {
          const pData = await res.json();
          const fetchedId = pData?.data?.user?.id;
          if (fetchedId) {
            userId = String(fetchedId);
            setActiveAccountFromPayload({ id: userId, username: activeAcc.username });
          }
        }
      } catch {
        // Fallback
      }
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
          this.syncProgressText = total
            ? `Menyinkronkan: ${loaded}/${total}…`
            : `Menyinkronkan: ${loaded}…`;
          this.updateSyncButtonDOM();
        },
      });

      this.setFollowerCacheFromData(result);
      this.syncProgressText = `Tersinkron (${result.followers.length})`;
      if (this.currentSnapshot) {
        this.recomputeAnalytics();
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
      return `Sinkronkan Followers (${this.followerCache.ids.size})`;
    }
    return 'Sinkronkan Followers';
  }

  private updateSyncButtonDOM(): void {
    const btn = this.shadow.querySelector<HTMLButtonElement>('#dpg-sync-followers-btn');
    const label = this.shadow.querySelector('.dpg-sync-label');
    const icon = this.shadow.querySelector('.dpg-sync-icon');
    const status = this.shadow.querySelector('.dpg-sync-status');

    if (btn) {
      btn.disabled = this.isSyncingFollowers;
    }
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

  /**
   * Main Render Pipeline
   */
  private render(): void {
    try {
      this.shadow.innerHTML = `
        <style>
          ${this.getStyles()}
        </style>
        <div class="dpg-sidebar-root ${this.isCollapsed ? 'collapsed' : ''}" role="region" aria-label="Story Analytics">
          <button class="dpg-toggle-handle" type="button" aria-expanded="${!this.isCollapsed}" aria-label="${
            this.isCollapsed ? STRINGS.EXPAND_PANEL : STRINGS.COLLAPSE_PANEL
          }">
            <span class="dpg-toggle-icon">${
              this.isCollapsed ? iconChevronLeft(14, '#ffffff') : iconChevronRight(14, '#ffffff')
            }</span>
            <span class="dpg-toggle-label">${this.isCollapsed ? STRINGS.TITLE : ''}</span>
          </button>
          
          <div class="dpg-sidebar-card">
            <header class="dpg-header">
              <div class="dpg-header-left">
                <span class="dpg-title">${STRINGS.TITLE}</span>
                <span class="dpg-slide-counter"></span>
                <span class="dpg-story-time"></span>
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
            <div class="dpg-state-icon">${iconInfo(28, '#38bdf8')}</div>
            <p class="dpg-state-text">${STRINGS.HINT_OPEN_VIEWERS}</p>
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
            <div class="dpg-state-icon">${iconAlertTriangle(28, '#f59e0b')}</div>
            <p class="dpg-state-text">${STRINGS.UNAVAILABLE_NOT_OWNER}</p>
          </div>
        `;
      case 'disabled':
      case 'error':
        return `
          <div class="dpg-state-container">
            <div class="dpg-state-icon">${iconAlertTriangle(28, '#ef4444')}</div>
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
        ${
          isPartial
            ? `<div class="dpg-partial-banner" role="status">
                <span class="dpg-banner-icon">${iconInfo(14, '#f59e0b')}</span>
                <span class="dpg-banner-text">${STRINGS.BADGE_PARTIAL}: ${STRINGS.HINT_OPEN_VIEWERS}</span>
               </div>`
            : ''
        }

        <!-- Follower Baseline Sync Action -->
        <div class="dpg-sync-banner">
          <button type="button" class="dpg-sync-btn" id="dpg-sync-followers-btn" title="Sinkronkan daftar followers untuk menghitung penonton dan yang belum melihat" ${this.isSyncingFollowers ? 'disabled' : ''}>
            <span class="dpg-sync-icon ${this.isSyncingFollowers ? 'spinning' : ''}">${iconRefresh(13, '#7dd3fc')}</span>
            <span class="dpg-sync-label">${this.getSyncButtonLabel()}</span>
          </button>
          <span class="dpg-sync-status" id="dpg-sync-status">${this.syncProgressText}</span>
        </div>
        
        <!-- 2x2 Metric Cards Grid -->
        <div class="dpg-metrics-grid">
          <div class="dpg-metric-card" id="card-views">
            <div class="dpg-metric-header">
              <span class="dpg-metric-label">${STRINGS.TOTAL_VIEWS}</span>
              <span class="dpg-metric-icon">${iconEye(14, '#94a3b8')}</span>
            </div>
            <div class="dpg-metric-value" id="val-views">-</div>
            <div class="dpg-metric-sub" id="sub-views"></div>
          </div>

          <div class="dpg-metric-card" id="card-nonfollowers">
            <div class="dpg-metric-header">
              <span class="dpg-metric-label">${STRINGS.NON_FOLLOWERS}</span>
              <span class="dpg-metric-icon">${iconUserMinus(14, '#94a3b8')}</span>
            </div>
            <div class="dpg-metric-value" id="val-nonfollowers">-</div>
            <div class="dpg-metric-sub" id="sub-nonfollowers"></div>
          </div>

          <div class="dpg-metric-card" id="card-likers">
            <div class="dpg-metric-header">
              <span class="dpg-metric-label">${STRINGS.LIKERS}</span>
              <span class="dpg-metric-icon">${iconHeart(14, '#f43f5e')}</span>
            </div>
            <div class="dpg-metric-value" id="val-likers">-</div>
            <div class="dpg-metric-sub" id="sub-likers"></div>
          </div>

          <div class="dpg-metric-card" id="card-dropoff">
            <div class="dpg-metric-header">
              <span class="dpg-metric-label">${STRINGS.DROP_OFF}</span>
              <span class="dpg-metric-icon">${iconTrendingDown(14, '#94a3b8')}</span>
            </div>
            <div class="dpg-metric-value" id="val-dropoff">-</div>
            <div class="dpg-metric-sub" id="sub-dropoff"></div>
          </div>
        </div>

        <!-- Mini Visual Chart Area -->
        <div class="dpg-chart-container" id="dpg-timing-chart" role="img" aria-label="Grafik Distribusi Kecepatan Penonton">
          <!-- Populated in updateMetricDOM -->
        </div>

        <!-- Search Bar -->
        <div class="dpg-search-box">
          <span class="dpg-search-icon">${iconSearch(14, '#64748b')}</span>
          <input
            type="text"
            class="dpg-search-input"
            placeholder="${STRINGS.SEARCH_PLACEHOLDER}"
            aria-label="${STRINGS.SEARCH_PLACEHOLDER}"
            value=""
          />
        </div>

        <!-- Tab Bar -->
        <div class="dpg-tab-bar" role="tablist" aria-label="Kategori Penonton">
          <button class="dpg-tab-btn ${this.currentTab === 'all' ? 'active' : ''}" type="button" role="tab" data-tab="all" aria-selected="${this.currentTab === 'all'}">
            ${STRINGS.TAB_ALL} <span class="dpg-tab-count" id="count-all">0</span>
          </button>
          <button class="dpg-tab-btn ${this.currentTab === 'nonFollowers' ? 'active' : ''}" type="button" role="tab" data-tab="nonFollowers" aria-selected="${this.currentTab === 'nonFollowers'}">
            ${STRINGS.TAB_NON_FOLLOWERS} <span class="dpg-tab-count" id="count-nonfollowers">0</span>
          </button>
          <button class="dpg-tab-btn ${this.currentTab === 'likers' ? 'active' : ''}" type="button" role="tab" data-tab="likers" aria-selected="${this.currentTab === 'likers'}">
            ${STRINGS.TAB_LIKERS} <span class="dpg-tab-count" id="count-likers">0</span>
          </button>
          <button class="dpg-tab-btn ${this.currentTab === 'unviewed' ? 'active' : ''}" type="button" role="tab" data-tab="unviewed" aria-selected="${this.currentTab === 'unviewed'}">
            ${STRINGS.TAB_UNVIEWED} <span class="dpg-tab-count" id="count-unviewed">0</span>
          </button>
        </div>

        <!-- Viewer List Scroll Container -->
        <div class="dpg-viewer-list" role="tabpanel" tabindex="0">
          <div class="dpg-viewer-list-inner"></div>
        </div>
      </div>
    `;
  }

  private bindDOMEvents(): void {
    const toggleBtn = this.shadow.querySelector('.dpg-toggle-handle');
    if (toggleBtn) {
      toggleBtn.addEventListener('click', () => this.toggleCollapse());
    }

    const searchInput = this.shadow.querySelector<HTMLInputElement>('.dpg-search-input');
    if (searchInput) {
      searchInput.value = this.searchQuery;
      searchInput.addEventListener('input', (e) => {
        const val = (e.target as HTMLInputElement).value;
        this.handleSearchInput(val);
      });
    }

    const tabButtons = this.shadow.querySelectorAll<HTMLButtonElement>('.dpg-tab-btn');
    tabButtons.forEach((btn) => {
      btn.addEventListener('click', () => {
        const targetTab = btn.dataset.tab as ViewerTab;
        if (targetTab) {
          this.setTab(targetTab);
        }
      });
    });

    const syncBtn = this.shadow.querySelector<HTMLButtonElement>('#dpg-sync-followers-btn');
    if (syncBtn) {
      syncBtn.addEventListener('click', () => {
        this.handleFollowerSync();
      });
    }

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
        counterEl.textContent = this.currentMeta ? STRINGS.DATA_UNAVAILABLE : '';
      }
    }

    if (timeEl) {
      if (this.currentMeta?.takenAt) {
        const { relative, absolute } = formatRelativeTime(this.currentMeta.takenAt);
        timeEl.textContent = `• ${relative}`;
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

    // 1. Total Views
    const valViews = this.shadow.querySelector('#val-views');
    const subViews = this.shadow.querySelector('#sub-views');
    if (valViews) {
      valViews.textContent = totalViews.value !== null ? totalViews.value.toLocaleString() : STRINGS.DATA_UNAVAILABLE;
    }
    if (subViews) {
      subViews.textContent = totalViews.isEstimate ? STRINGS.BADGE_ESTIMATE : '';
    }

    // 2. Non-Followers
    const valNonFollowers = this.shadow.querySelector('#val-nonfollowers');
    const subNonFollowers = this.shadow.querySelector('#sub-nonfollowers');
    if (valNonFollowers) {
      valNonFollowers.textContent =
        nonFollowers.count !== null ? nonFollowers.count.toLocaleString() : STRINGS.DATA_UNAVAILABLE;
    }
    if (subNonFollowers) {
      subNonFollowers.textContent =
        nonFollowers.percentage !== null ? `${nonFollowers.percentage.toFixed(1)}%` : '';
    }

    // 3. Likers
    const valLikers = this.shadow.querySelector('#val-likers');
    const subLikers = this.shadow.querySelector('#sub-likers');
    if (valLikers) {
      valLikers.textContent =
        likers.count !== null ? likers.count.toLocaleString() : STRINGS.DATA_UNAVAILABLE;
    }
    if (subLikers) {
      subLikers.textContent =
        likers.percentage !== null ? `${likers.percentage.toFixed(1)}%` : '';
    }

    // 4. Drop-off
    const valDropoff = this.shadow.querySelector('#val-dropoff');
    const subDropoff = this.shadow.querySelector('#sub-dropoff');
    if (valDropoff) {
      valDropoff.textContent =
        dropOff.rate !== null ? `${(dropOff.rate * 100).toFixed(1)}%` : STRINGS.DATA_UNAVAILABLE;
    }
    if (subDropoff) {
      subDropoff.textContent = dropOff.isEstimate ? STRINGS.BADGE_ESTIMATE : '';
    }

    // Tab Counts
    const countAll = this.shadow.querySelector('#count-all');
    const countNon = this.shadow.querySelector('#count-nonfollowers');
    const countLik = this.shadow.querySelector('#count-likers');
    const countUnv = this.shadow.querySelector('#count-unviewed');
    if (countAll) countAll.textContent = String(tabs.all.length);
    if (countNon) countNon.textContent = String(tabs.nonFollowers.length);
    if (countLik) countLik.textContent = String(tabs.likers.length);
    if (countUnv) countUnv.textContent = tabs.unviewed.length ? String(tabs.unviewed.length) : '-';

    // Timing Buckets Chart
    this.renderTimingChart(timingBuckets);
  }

  private renderTimingChart(buckets: AnalyticsResult['timingBuckets']): void {
    const container = this.shadow.querySelector('#dpg-timing-chart');
    if (!container) return;

    if (!buckets || buckets.length === 0) {
      container.innerHTML = `
        <div class="dpg-chart-empty">
          <span class="dpg-chart-title">Kecepatan Penonton</span>
          <span class="dpg-chart-unavailable">${STRINGS.DATA_UNAVAILABLE}</span>
        </div>
      `;
      return;
    }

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
        <span class="dpg-chart-title">Waktu Melihat Story</span>
      </div>
      <div class="dpg-chart-bars">
        ${barsHtml}
      </div>
    `;
  }

  /**
   * Safe Viewer List Rendering
   * Uses textContent exclusively for user-supplied data (Guardrail B: XSS prevention).
   */
  private renderViewerList(): void {
    const listInner = this.shadow.querySelector('.dpg-viewer-list-inner');
    if (!listInner) return;

    listInner.innerHTML = '';

    if (!this.currentAnalytics) {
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
      const emptyEl = document.createElement('div');
      emptyEl.className = 'dpg-list-empty';
      emptyEl.textContent = STRINGS.DATA_UNAVAILABLE;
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

    if (filtered.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'dpg-list-empty';
      emptyEl.textContent = STRINGS.EMPTY_LIST;
      listInner.appendChild(emptyEl);
      return;
    }

    // Render items with chunking (windowed incremental rendering) for large lists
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
      scrollContainer.addEventListener('scroll', onScroll, { passive: true });
    }
  }

  private createViewerRowElement(viewer: StoryViewer): HTMLElement {
    const row = document.createElement('a');
    row.className = 'dpg-viewer-row';
    row.href = `https://www.instagram.com/${encodeURIComponent(viewer.username)}/`;
    row.target = '_blank';
    row.rel = 'noopener noreferrer';

    // Avatar container
    const avatarBox = document.createElement('div');
    avatarBox.className = 'dpg-avatar-box';

    const fallbackDiv = this.createInitialsAvatar(viewer.username);
    fallbackDiv.className = 'dpg-initials-avatar avatar-fallback';

    if (viewer.avatarUrl) {
      fallbackDiv.style.display = 'none';

      const img = document.createElement('img');
      img.className = 'dpg-avatar-img';
      // CRITICAL: Set referrerpolicy BEFORE src and remove any crossorigin attributes
      img.referrerPolicy = 'no-referrer';
      img.setAttribute('referrerpolicy', 'no-referrer');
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

    // User info container
    const infoBox = document.createElement('div');
    infoBox.className = 'dpg-info-box';

    const usernameLine = document.createElement('div');
    usernameLine.className = 'dpg-username-line';

    const usernameSpan = document.createElement('span');
    usernameSpan.className = 'dpg-viewer-username';
    usernameSpan.textContent = viewer.username; // XSS safe
    usernameLine.appendChild(usernameSpan);

    if (viewer.isVerified) {
      const verifiedIcon = document.createElement('span');
      verifiedIcon.className = 'dpg-verified-icon';
      verifiedIcon.innerHTML = iconBadgeCheck(12, '#38bdf8');
      usernameLine.appendChild(verifiedIcon);
    }

    infoBox.appendChild(usernameLine);

    if (viewer.fullName) {
      const fullNameSpan = document.createElement('span');
      fullNameSpan.className = 'dpg-viewer-fullname';
      fullNameSpan.textContent = viewer.fullName; // XSS safe
      infoBox.appendChild(fullNameSpan);
    }

    // Badges container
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
      nonFollowerBadge.textContent = 'Non-follower';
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
          <div class="dpg-state-icon">${iconAlertTriangle(28, '#ef4444')}</div>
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
   * CSS Styles (Strict CSP, System Fonts, Pure Inline Dark/Glass Aesthetic)
   */
  private getStyles(): string {
    return `
      :host {
        all: initial;
        display: block !important;
        position: fixed !important;
        right: 28px !important;
        top: 50% !important;
        transform: translateY(-50%) !important;
        width: min(350px, calc(100vw - 32px)) !important;
        max-height: 85vh !important;
        z-index: 999999 !important;
        pointer-events: auto !important;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif !important;
        box-sizing: border-box !important;
      }

      *, *::before, *::after {
        box-sizing: border-box !important;
        font-family: inherit !important;
      }

      .dpg-sidebar-root {
        position: relative;
        width: 100%;
        max-height: 85vh;
        display: flex;
        flex-direction: column;
        transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.2s ease;
      }

      .dpg-sidebar-root.collapsed {
        transform: translateX(calc(100% - 36px));
      }

      .dpg-toggle-handle {
        position: absolute;
        left: -36px;
        top: 16px;
        width: 36px;
        height: 40px;
        background: rgba(18, 24, 38, 0.95);
        border: 1px solid rgba(255, 255, 255, 0.15);
        border-right: none;
        border-radius: 8px 0 0 8px;
        color: #ffffff;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        padding: 0 4px;
        box-shadow: -4px 4px 16px rgba(0, 0, 0, 0.4);
        backdrop-filter: blur(12px);
        -webkit-backdrop-filter: blur(12px);
        z-index: 10;
        outline: none;
      }

      .dpg-toggle-handle:focus-visible {
        outline: 2px solid #38bdf8;
      }

      .dpg-toggle-label {
        writing-mode: vertical-rl;
        text-orientation: mixed;
        font-size: 11px;
        font-weight: 600;
        letter-spacing: 0.5px;
        text-transform: uppercase;
        color: #94a3b8;
      }

      .dpg-sidebar-card {
        width: 100%;
        max-height: 85vh;
        background: rgba(15, 23, 42, 0.94);
        border: 1px solid rgba(255, 255, 255, 0.12);
        border-radius: 16px;
        backdrop-filter: blur(20px);
        -webkit-backdrop-filter: blur(20px);
        box-shadow: 0 20px 40px -10px rgba(0, 0, 0, 0.6), 0 0 0 1px rgba(255, 255, 255, 0.05);
        color: #f1f5f9;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }

      .dpg-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 14px 16px;
        border-bottom: 1px solid rgba(255, 255, 255, 0.08);
        background: rgba(30, 41, 59, 0.5);
      }

      .dpg-header-left {
        display: flex;
        align-items: baseline;
        gap: 8px;
      }

      .dpg-title {
        font-size: 15px;
        font-weight: 700;
        letter-spacing: -0.2px;
        color: #ffffff;
      }

      .dpg-slide-counter {
        font-size: 11px;
        font-weight: 500;
        color: #94a3b8;
      }

      .dpg-coverage-badge {
        font-size: 10px;
        font-weight: 600;
        padding: 3px 7px;
        border-radius: 9999px;
        background: rgba(56, 189, 248, 0.15);
        color: #38bdf8;
        border: 1px solid rgba(56, 189, 248, 0.3);
      }

      .dpg-coverage-badge.partial {
        background: rgba(245, 158, 11, 0.15);
        color: #fbbf24;
        border-color: rgba(245, 158, 11, 0.3);
      }

      .dpg-body {
        padding: 14px;
        display: flex;
        flex-direction: column;
        gap: 12px;
        overflow-y: auto;
        max-height: calc(85vh - 55px);
      }

      /* States */
      .dpg-state-container {
        padding: 32px 16px;
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        text-align: center;
        gap: 12px;
      }

      .dpg-state-icon {
        display: flex;
        align-items: center;
        justify-content: center;
      }

      .dpg-state-text {
        font-size: 13px;
        line-height: 1.5;
        color: #94a3b8;
        margin: 0;
      }

      .dpg-spinner {
        width: 24px;
        height: 24px;
        border: 2px solid rgba(255, 255, 255, 0.15);
        border-top-color: #38bdf8;
        border-radius: 50%;
        animation: dpg-spin 0.8s linear infinite;
      }

      @keyframes dpg-spin {
        to { transform: rotate(360deg); }
      }

      .dpg-partial-banner {
        display: flex;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 8px;
        background: rgba(245, 158, 11, 0.12);
        border: 1px solid rgba(245, 158, 11, 0.25);
        font-size: 11px;
        color: #fbbf24;
      }

      /* Follower Sync Action Banner */
      .dpg-sync-banner {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 6px 10px;
        border-radius: 8px;
        background: rgba(30, 41, 59, 0.45);
        border: 1px solid rgba(255, 255, 255, 0.08);
      }

      .dpg-sync-btn {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        background: rgba(56, 189, 248, 0.12);
        border: 1px solid rgba(56, 189, 248, 0.3);
        border-radius: 6px;
        color: #7dd3fc;
        padding: 5px 9px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        transition: all 0.15s ease;
        outline: none;
      }

      .dpg-sync-btn:hover:not(:disabled) {
        background: rgba(56, 189, 248, 0.22);
        color: #ffffff;
      }

      .dpg-sync-btn:disabled {
        opacity: 0.6;
        cursor: not-allowed;
      }

      .dpg-sync-btn:focus-visible {
        outline: 2px solid #38bdf8;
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
        font-size: 10px;
        color: #94a3b8;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
        max-width: 140px;
      }

      /* 2x2 Metrics Grid */
      .dpg-metrics-grid {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 8px;
      }

      .dpg-metric-card {
        background: rgba(30, 41, 59, 0.6);
        border: 1px solid rgba(255, 255, 255, 0.07);
        border-radius: 10px;
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .dpg-metric-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .dpg-metric-label {
        font-size: 11px;
        font-weight: 500;
        color: #94a3b8;
      }

      .dpg-metric-value {
        font-size: 18px;
        font-weight: 700;
        color: #ffffff;
        letter-spacing: -0.3px;
      }

      .dpg-metric-sub {
        font-size: 10px;
        color: #64748b;
        min-height: 13px;
      }

      /* Chart */
      .dpg-chart-container {
        background: rgba(30, 41, 59, 0.4);
        border: 1px solid rgba(255, 255, 255, 0.06);
        border-radius: 10px;
        padding: 10px;
        display: flex;
        flex-direction: column;
        gap: 8px;
      }

      .dpg-chart-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
      }

      .dpg-chart-title {
        font-size: 11px;
        font-weight: 600;
        color: #94a3b8;
      }

      .dpg-chart-bars {
        display: flex;
        align-items: flex-end;
        justify-content: space-between;
        height: 52px;
        gap: 6px;
        padding-top: 4px;
      }

      .dpg-bar-group {
        flex: 1;
        display: flex;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        height: 100%;
      }

      .dpg-bar-track {
        flex: 1;
        width: 100%;
        max-width: 18px;
        background: rgba(255, 255, 255, 0.05);
        border-radius: 4px;
        display: flex;
        align-items: flex-end;
        overflow: hidden;
      }

      .dpg-bar-fill {
        width: 100%;
        background: linear-gradient(180deg, #38bdf8 0%, #0284c7 100%);
        border-radius: 4px;
        transition: height 0.3s ease;
      }

      .dpg-bar-label {
        font-size: 9px;
        color: #64748b;
      }

      .dpg-chart-empty {
        display: flex;
        flex-direction: column;
        gap: 4px;
      }

      .dpg-chart-unavailable {
        font-size: 11px;
        color: #64748b;
      }

      /* Search Box */
      .dpg-search-box {
        display: flex;
        align-items: center;
        gap: 8px;
        background: rgba(30, 41, 59, 0.8);
        border: 1px solid rgba(255, 255, 255, 0.1);
        border-radius: 8px;
        padding: 6px 10px;
      }

      .dpg-search-box:focus-within {
        border-color: #38bdf8;
      }

      .dpg-search-input {
        flex: 1;
        background: transparent;
        border: none;
        outline: none;
        color: #ffffff;
        font-size: 12px;
      }

      .dpg-search-input::placeholder {
        color: #64748b;
      }

      /* Tabs */
      .dpg-tab-bar {
        display: flex;
        gap: 4px;
        background: rgba(30, 41, 59, 0.5);
        border-radius: 8px;
        padding: 3px;
      }

      .dpg-tab-btn {
        flex: 1;
        background: transparent;
        border: none;
        outline: none;
        border-radius: 6px;
        padding: 6px 4px;
        font-size: 10px;
        font-weight: 600;
        color: #94a3b8;
        cursor: pointer;
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 4px;
        transition: all 0.15s ease;
      }

      .dpg-tab-btn:focus-visible {
        outline: 2px solid #38bdf8;
      }

      .dpg-tab-btn.active {
        background: rgba(255, 255, 255, 0.1);
        color: #ffffff;
      }

      .dpg-tab-count {
        font-size: 9px;
        padding: 1px 4px;
        border-radius: 9999px;
        background: rgba(255, 255, 255, 0.1);
      }

      /* Viewer List */
      .dpg-viewer-list {
        display: flex;
        flex-direction: column;
        max-height: 240px;
        overflow-y: auto;
        overscroll-behavior: contain;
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
        transition: background 0.15s ease;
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
        background: #1e293b;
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
        background: #334155;
        color: #f1f5f9;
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
        font-size: 12px;
        font-weight: 600;
        color: #ffffff;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }

      .dpg-viewer-fullname {
        font-size: 10px;
        color: #94a3b8;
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
        font-size: 9px;
        font-weight: 600;
        padding: 2px 5px;
        border-radius: 4px;
        background: rgba(239, 68, 68, 0.15);
        color: #f87171;
        border: 1px solid rgba(239, 68, 68, 0.25);
      }

      .dpg-list-empty {
        padding: 24px 12px;
        text-align: center;
        font-size: 12px;
        color: #64748b;
      }

      /* Responsive Drawer mode */
      @media (max-width: 1100px) {
        :host {
          right: 12px !important;
          width: min(320px, calc(100vw - 24px)) !important;
        }
      }

      @media (prefers-reduced-motion: reduce) {
        .dpg-sidebar-root, .dpg-spinner, .dpg-bar-fill, .dpg-viewer-row {
          transition: none !important;
          animation: none !important;
        }
      }
    `;
  }
}

/**
 * Custom Element definition wrapper
 * Safe for isolated worlds where customElements might be null or undefined.
 */
let activeSidebarController: StorySidebarController | null = null;

export function mountStorySidebar(): StorySidebarController | null {
  if (typeof document === 'undefined' || !document.body) {
    return null;
  }

  // Idempotent mount: ensure only 1 host element exists
  let host = document.querySelector<HTMLElement>(STORY_SIDEBAR_TAG);
  if (!host) {
    // Register custom element if supported
    if (
      typeof window !== 'undefined' &&
      window.customElements &&
      typeof window.customElements.define === 'function' &&
      !window.customElements.get(STORY_SIDEBAR_TAG)
    ) {
      try {
        window.customElements.define(STORY_SIDEBAR_TAG, class extends HTMLElement {});
      } catch {
        // Ignore race condition definition
      }
    }

    host = document.createElement(STORY_SIDEBAR_TAG);
    document.body.appendChild(host);
    activeSidebarController = new StorySidebarController(host);
  } else if (!activeSidebarController) {
    activeSidebarController = new StorySidebarController(host);
  }

  return activeSidebarController;
}

export function getStorySidebar(): StorySidebarController | null {
  return activeSidebarController;
}

export function unmountStorySidebar(): void {
  if (activeSidebarController) {
    activeSidebarController.destroy();
    activeSidebarController = null;
  }
  const host = document.querySelector(STORY_SIDEBAR_TAG);
  safeRemoveNode(host);
}
