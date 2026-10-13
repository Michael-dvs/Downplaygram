/**
 * Downplaygram Story Analytics - Scoped Storage & State Store
 * Guardrail H: extension-origin storage (chrome.storage.local).
 * Scoped by (accountId, mediaId), deduping, debounced persistence, TTL purge, LRU cap.
 */

import type { ViewerSnapshot, StoryViewer } from '../../ui/storySidebar.types';
import type { ParsedViewerPage } from './parsers';

const STORAGE_PREFIX = 'dpg_story_snap_';
const MAX_SNAPSHOTS_PER_ACCOUNT = 50;
const TTL_MS = 72 * 60 * 60 * 1000; // 72 hours
const DEBOUNCE_WRITE_MS = 500;

export type SnapshotListener = (snapshot: ViewerSnapshot) => void;

export class StoryAnalyticsStore {
  // In-memory store: accountId -> mediaId -> ViewerSnapshot
  private memoryStore: Map<string, Map<string, ViewerSnapshot>> = new Map();
  private pendingWriteTimers: Map<string, ReturnType<typeof setTimeout>> = new Map();
  private listeners: Set<SnapshotListener> = new Set();

  constructor() {
    this.purgeStaleSnapshots();
  }

  public subscribe(listener: SnapshotListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify(snapshot: ViewerSnapshot): void {
    for (const listener of this.listeners) {
      try {
        listener(snapshot);
      } catch {}
    }
  }

  public getSnapshot(accountId: string, mediaId: string): ViewerSnapshot | null {
    if (!accountId || !mediaId) return null;
    const accountMap = this.memoryStore.get(accountId.toLowerCase());
    return accountMap?.get(mediaId) || null;
  }

  public getAllSnapshotsForAccount(accountId: string): ViewerSnapshot[] {
    if (!accountId) return [];
    const accountMap = this.memoryStore.get(accountId.toLowerCase());
    return accountMap ? Array.from(accountMap.values()) : [];
  }

  /**
   * Merges a newly parsed page of viewers into the snapshot for (accountId, mediaId).
   * Dedupes viewers by id and preserves earlier loaded viewers across pagination.
   */
  public mergePage(accountId: string, page: ParsedViewerPage): ViewerSnapshot {
    const accKey = (accountId || 'anonymous').toLowerCase();
    let accountMap = this.memoryStore.get(accKey);
    if (!accountMap) {
      accountMap = new Map();
      this.memoryStore.set(accKey, accountMap);
    }

    let snapshot = accountMap.get(page.mediaId);
    const now = Date.now();

    if (!snapshot) {
      const viewerRecord: Record<string, StoryViewer> = {};
      for (const v of page.viewers) {
        viewerRecord[v.id] = v;
      }
      snapshot = {
        accountId: accKey,
        mediaId: page.mediaId,
        viewers: viewerRecord,
        totalReported: page.totalReported,
        nextCursor: page.nextCursor,
        capturedAt: now,
      };
    } else {
      // Merge viewers (deduping by id)
      for (const v of page.viewers) {
        snapshot.viewers[v.id] = {
          ...snapshot.viewers[v.id],
          ...v,
        };
      }
      if (page.totalReported !== null) {
        snapshot.totalReported = page.totalReported;
      }
      snapshot.nextCursor = page.nextCursor;
      snapshot.capturedAt = now;
    }

    accountMap.set(page.mediaId, snapshot);

    // Enforce LRU cap
    if (accountMap.size > MAX_SNAPSHOTS_PER_ACCOUNT) {
      const oldestKey = accountMap.keys().next().value;
      if (oldestKey) accountMap.delete(oldestKey);
    }

    this.scheduleStorageWrite(accKey, page.mediaId, snapshot);
    this.notify(snapshot);

    return snapshot;
  }

  /**
   * Debounces persistent write to chrome.storage.local
   */
  private scheduleStorageWrite(accountId: string, mediaId: string, snapshot: ViewerSnapshot): void {
    const key = `${STORAGE_PREFIX}${accountId}_${mediaId}`;

    const existingTimer = this.pendingWriteTimers.get(key);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(async () => {
      this.pendingWriteTimers.delete(key);
      try {
        if (typeof chrome !== 'undefined' && chrome?.storage?.local?.set) {
          await chrome.storage.local.set({ [key]: snapshot });
        }
      } catch {
        // Fallback to in-memory persistence silently
      }
    }, DEBOUNCE_WRITE_MS);

    this.pendingWriteTimers.set(key, timer);
  }

  /**
   * Purges snapshots older than 72 hours from chrome.storage.local on startup
   */
  private async purgeStaleSnapshots(): Promise<void> {
    try {
      if (typeof chrome !== 'undefined' && chrome?.storage?.local?.get && chrome?.storage?.local?.remove) {
        const all = await chrome.storage.local.get(null);
        const now = Date.now();
        const keysToRemove: string[] = [];

        for (const [key, val] of Object.entries(all)) {
          if (key.startsWith(STORAGE_PREFIX) && val && typeof val === 'object') {
            const snap = val as ViewerSnapshot;
            if (snap.capturedAt && now - snap.capturedAt > TTL_MS) {
              keysToRemove.push(key);
            }
          }
        }

        if (keysToRemove.length > 0) {
          await chrome.storage.local.remove(keysToRemove);
        }
      }
    } catch {
      // Ignore storage errors on cleanup
    }
  }

  public clear(): void {
    for (const timer of this.pendingWriteTimers.values()) {
      clearTimeout(timer);
    }
    this.pendingWriteTimers.clear();
    this.memoryStore.clear();
  }
}

export const storyAnalyticsStore = new StoryAnalyticsStore();
