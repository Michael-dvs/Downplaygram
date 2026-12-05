/**
 * Downplaygram Story Analytics - Data Types & Panel States
 * Blueprint Section 5 compliant.
 */

export type Tri = boolean | null; // null = unknown (NEVER coerce to false)

export interface StoryViewer {
  id: string;
  username: string;
  fullName: string | null;
  avatarUrl: string | null;
  isVerified: boolean | null;
  followedBy: Tri;         // viewer follows me 〔PERLU VERIFIKASI MANUAL〕
  hasLiked: Tri;           // viewer liked story 〔PERLU VERIFIKASI MANUAL〕
  viewedAt: number | null; // epoch ms; null if payload lacks it
}

export interface ViewerSnapshot {
  accountId: string;
  mediaId: string;
  viewers: Record<string, StoryViewer>; // deduped by id
  totalReported: number | null;         // server-reported total, if present
  nextCursor: string | null;
  capturedAt: number;
}

export interface StoryMeta {
  accountId: string;
  mediaId: string;
  takenAt: number | null;    // epoch ms
  slideIndex: number | null;  // 0-based
  slideCount: number | null;
}

export type SidebarState =
  | 'idle'
  | 'loading'
  | 'ready'
  | 'partial'
  | 'unavailable_not_owner'
  | 'error'
  | 'disabled';

export type ViewerTab = 'all' | 'nonFollowers' | 'likers' | 'unviewed';

export type MetricStatus = 'ok' | 'partial' | 'unavailable';

export interface TimingBucket {
  label: string;
  count: number;
}

export interface SlideViewStat {
  slideIndex: number;
  mediaId: string;
  views: number;
}

export interface AnalyticsResult {
  mediaId: string;
  coverage: number;             // loaded / totalReported (or 1)
  coverageStatus: MetricStatus; // 'ok' | 'partial'
  totalViews: {
    value: number | null;
    status: MetricStatus;
    isEstimate: boolean;
  };
  nonFollowers: {
    count: number | null;
    percentage: number | null;
    status: MetricStatus;
  };
  likers: {
    count: number | null;
    percentage: number | null;
    status: MetricStatus;
  };
  dropOff: {
    rate: number | null;        // fraction e.g. 0.15
    status: MetricStatus;
    isEstimate: boolean;
  };
  timingBuckets: TimingBucket[] | null; // null if missing timestamps
  tabs: {
    all: StoryViewer[];
    nonFollowers: StoryViewer[];
    likers: StoryViewer[];
    unviewed: StoryViewer[];
  };
}

export interface SidebarUIPreferences {
  isCollapsed: boolean;
}
