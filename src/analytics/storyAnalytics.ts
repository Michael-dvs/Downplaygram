/**
 * Downplaygram Story Analytics - Pure Analytics Calculation Engine
 * Blueprint Section 5 compliant.
 * Pure mathematical functions. Zero I/O, zero external requests.
 */

import type {
  ViewerSnapshot,
  StoryMeta,
  AnalyticsResult,
  StoryViewer,
  TimingBucket,
  MetricStatus,
} from '../ui/storySidebar.types';

// Timing bucket boundaries in ms relative to takenAt
const MS_15M = 15 * 60 * 1000;
const MS_1H = 60 * 60 * 1000;
const MS_6H = 6 * 60 * 60 * 1000;
const MS_12H = 12 * 60 * 60 * 1000;

export interface FollowerUser {
  pk: string;
  username: string;
  fullName: string | null;
  avatarUrl: string | null;
}

export interface FollowerCache {
  ids: Set<string>;
  users?: Map<string, FollowerUser>;
  syncedAt: number;
  totalCount?: number;
}

// Simple memoization cache by mediaId + snapshot length + capturedAt
const memoCache = new Map<string, { key: string; result: AnalyticsResult }>();

/**
 * Computes pure analytics metrics for a given viewer snapshot
 */
export function computeStoryAnalytics(
  snapshot: ViewerSnapshot,
  followerCache?: FollowerCache | null,
  meta?: StoryMeta | null,
  previousSlideTotals?: number[]
): AnalyticsResult {
  const viewers = Object.values(snapshot.viewers);
  const loadedCount = viewers.length;
  const reportedTotal = snapshot.totalReported;

  // Memoization check
  const prevTotalsKey = previousSlideTotals ? previousSlideTotals.join(',') : 'none';
  const fcKey = followerCache ? `${followerCache.syncedAt}_${followerCache.ids.size}` : 'none';
  const memoKey = `${snapshot.mediaId}_${loadedCount}_${reportedTotal ?? 'null'}_${snapshot.capturedAt}_${meta?.takenAt ?? 'null'}_${prevTotalsKey}_${fcKey}`;
  const cached = memoCache.get(snapshot.mediaId);
  if (cached && cached.key === memoKey) {
    return cached.result;
  }

  // 1. Coverage
  // Coverage = loaded / (totalReported ?? loaded)
  const effectiveTotal = reportedTotal && reportedTotal > 0 ? reportedTotal : loadedCount;
  const coverage = effectiveTotal > 0 ? Math.min(loadedCount / effectiveTotal, 1) : 1;
  const isPartial = coverage < 1;
  const coverageStatus: MetricStatus = isPartial ? 'partial' : 'ok';

  // 2. Total Views
  // Total Views = totalReported ?? loadedCount (flag partial)
  const totalViewsValue = reportedTotal !== null ? reportedTotal : loadedCount;
  const totalViews = {
    value: totalViewsValue,
    status: isPartial ? ('partial' as MetricStatus) : ('ok' as MetricStatus),
    isEstimate: reportedTotal === null && isPartial,
  };

  // 3. Non-Followers
  // Check payload followedBy, and if null/unknown, cross-reference followerCache baseline
  let knownFollowedCount = 0;
  const nonFollowersList: StoryViewer[] = [];
  const likersList: StoryViewer[] = [];

  for (const v of viewers) {
    let isFollower = v.followedBy;
    if (isFollower === null && followerCache && followerCache.ids.size > 0) {
      isFollower = followerCache.ids.has(v.id);
    }

    if (isFollower !== null) {
      knownFollowedCount++;
      if (isFollower === false) {
        nonFollowersList.push({ ...v, followedBy: false });
      }
    }
    if (v.hasLiked === true) {
      likersList.push(v);
    }
  }

  const nonFollowersCount = nonFollowersList.length;
  const nonFollowersPercentage =
    knownFollowedCount > 0 ? (nonFollowersCount / knownFollowedCount) * 100 : null;

  const nonFollowers = {
    count: nonFollowersCount,
    percentage: nonFollowersPercentage,
    status: (knownFollowedCount > 0 ? (isPartial ? 'partial' : 'ok') : 'unavailable') as MetricStatus,
  };

  // 4. Likers
  // loaded viewers where hasLiked === true
  const likersCount = likersList.length;
  const likersPercentage = loadedCount > 0 ? (likersCount / loadedCount) * 100 : null;
  const likers = {
    count: likersCount,
    percentage: likersPercentage,
    status: (isPartial ? 'partial' : 'ok') as MetricStatus,
  };

  // 5. Slide drop-off
  // drop_i = max(0, V_i - V_{i+1}) / V_i. Overall drop-off = (V_first - V_last) / V_first
  let dropOffRate: number | null = null;
  let isDropoffEstimate = false;

  if (previousSlideTotals && previousSlideTotals.length > 0) {
    const vFirst = previousSlideTotals[0];
    const vCurrent = totalViewsValue;
    if (vFirst && vFirst > 0) {
      dropOffRate = Math.max(0, (vFirst - vCurrent) / vFirst);
      isDropoffEstimate = isPartial;
    }
  }

  const dropOff = {
    rate: dropOffRate,
    status: dropOffRate !== null ? (isPartial ? ('partial' as MetricStatus) : ('ok' as MetricStatus)) : ('unavailable' as MetricStatus),
    isEstimate: isDropoffEstimate,
  };

  // 6. Timing Buckets relative to takenAt
  // Mutually exclusive: [0,15m), [15m,1h), [1h,6h), [6h,12h), [12h,∞)
  let timingBuckets: TimingBucket[] | null = null;
  const takenAt = meta?.takenAt;

  if (takenAt && typeof takenAt === 'number' && takenAt > 0) {
    let bucket0to15m = 0;
    let bucket15mto1h = 0;
    let bucket1hto6h = 0;
    let bucket6hto12h = 0;
    let bucket12hPlus = 0;
    let validTimestampCount = 0;

    for (const v of viewers) {
      if (v.viewedAt && v.viewedAt >= takenAt) {
        validTimestampCount++;
        const delta = v.viewedAt - takenAt;
        if (delta < MS_15M) {
          bucket0to15m++;
        } else if (delta < MS_1H) {
          bucket15mto1h++;
        } else if (delta < MS_6H) {
          bucket1hto6h++;
        } else if (delta < MS_12H) {
          bucket6hto12h++;
        } else {
          bucket12hPlus++;
        }
      }
    }

    if (validTimestampCount > 0) {
      timingBuckets = [
        { label: '<15m', count: bucket0to15m },
        { label: '15m-1h', count: bucket15mto1h },
        { label: '1h-6h', count: bucket1hto6h },
        { label: '6h-12h', count: bucket6hto12h },
        { label: '>12h', count: bucket12hPlus },
      ];
    }
  }

  // 7. Unviewed Followers ("Belum")
  // Computed whenever followerCache is present and non-empty
  const unviewedList: StoryViewer[] = [];
  if (followerCache && followerCache.ids.size > 0) {
    const viewerIdSet = new Set(viewers.map((v) => v.id));
    if (followerCache.users) {
      for (const [pk, user] of followerCache.users) {
        if (!viewerIdSet.has(pk)) {
          unviewedList.push({
            id: pk,
            username: user.username,
            fullName: user.fullName,
            avatarUrl: user.avatarUrl,
            isVerified: null,
            followedBy: true,
            hasLiked: false,
            viewedAt: null,
          });
        }
      }
    } else {
      for (const fid of followerCache.ids) {
        if (!viewerIdSet.has(fid)) {
          unviewedList.push({
            id: fid,
            username: `user_${fid}`,
            fullName: null,
            avatarUrl: null,
            isVerified: null,
            followedBy: true,
            hasLiked: false,
            viewedAt: null,
          });
        }
      }
    }
  }

  const result: AnalyticsResult = {
    mediaId: snapshot.mediaId,
    coverage,
    coverageStatus,
    totalViews,
    nonFollowers,
    likers,
    dropOff,
    timingBuckets,
    tabs: {
      all: viewers,
      nonFollowers: nonFollowersList,
      likers: likersList,
      unviewed: unviewedList,
    },
  };

  memoCache.set(snapshot.mediaId, { key: memoKey, result });
  return result;
}
