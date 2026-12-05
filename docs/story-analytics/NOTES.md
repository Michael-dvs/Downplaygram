# Downplaygram Story Analytics & Viewer Intelligence Panel — NOTES

## Baseline (Phase 0)
- **Git Branch**: `feat/story-analytics` (branched from `main` at `HEAD`).
- **Test Suite (`npm test`)**: 10 test files passed (146 tests total), duration 3.98s.
  - `tests/anonymous-service.test.ts` (11 tests passed)
  - `tests/feed-injector.test.ts` (7 tests passed)
  - `tests/highlights.test.ts` (16 tests passed)
  - `tests/icons.test.ts` (14 tests passed)
  - `tests/media-sniffer.test.ts` (61 tests passed)
  - `tests/reels-injector.test.ts` (4 tests passed)
  - `tests/sanitizer.test.ts` (13 tests passed)
  - `tests/story-tray.test.ts` (16 tests passed)
  - `tests/theme.test.ts` (2 tests passed)
  - `tests/video-synthesizer.test.ts` (2 tests passed)
- **TypeScript Compilation (`npm run compile` / `tsc --noEmit`)**: Clean, 0 errors, exit code 0.
- **Production Build (`npm run build` / `wxt build`)**: Clean, built in 322ms, total bundle size: 127.83 kB:
  - `.output/chrome-mv3/manifest.json`: 772 B
  - `.output/chrome-mv3/popup.html`: 372 B
  - `.output/chrome-mv3/background.js`: 4.97 kB
  - `.output/chrome-mv3/chunks/popup-CUWptUPg.js`: 9.87 kB
  - `.output/chrome-mv3/content-scripts/content.js`: 95.66 kB
  - `.output/chrome-mv3/content-scripts/interceptor.js`: 4.00 kB
  - `.output/chrome-mv3/assets/popup-o6od89GA.css`: 2.83 kB
  - Icons: ~9.36 kB
- **Framework & Tooling**:
  - WXT version: 0.21.4 (Vite 8.3.0)
  - TypeScript: 5.4.5 (strict mode enabled via `tsconfig.json`)
  - Testing: Vitest 1.6.0
  - Target Manifest: Chrome MV3

---

## Final Verification & Build Metrics (Phases 1-6 + Follower Baseline Sync & Avatar Hardening)
- **Test Suite (`npm test`)**: **18 test files passed (227 tests total — 0 failed, 0 skipped)**:
  - `tests/follower-sync.test.ts` (11 tests passed - includes zero-network user ID resolution waterfall)
  - `tests/guardrails.test.ts` (7 tests passed)
  - `tests/story-sidebar-phase1.test.ts` (14 tests passed)
  - `tests/story-route-phase2.test.ts` (13 tests passed)
  - `tests/story-pipeline-phase3.test.ts` (15 tests passed)
  - `tests/story-analytics-phase4.test.ts` (14 tests passed)
  - `tests/story-dashboard-phase5.test.ts` (5 tests passed)
  - All 11 other suites (148 tests) continue to pass without regression.
- **TypeScript Compilation (`npm run compile` / `tsc --noEmit`)**: Clean, 0 errors, exit code 0.
- **Production Build (`npm run build` / `wxt build`)**: Clean build in 373ms, total bundle size: 186.23 kB:
  - `.output/chrome-mv3/manifest.json`: 782 B
  - `.output/chrome-mv3/popup.html`: 372 B
  - `.output/chrome-mv3/background.js`: 6.75 kB
  - `.output/chrome-mv3/chunks/popup-CUWptUPg.js`: 9.87 kB
  - `.output/chrome-mv3/content-scripts/content.js`: 151.41 kB
  - `.output/chrome-mv3/content-scripts/interceptor.js`: 4.84 kB
  - `.output/chrome-mv3/assets/popup-o6od89GA.css`: 2.83 kB
  - Icons: 9.36 kB

---

## Assumptions & Solution Verification

| # | Item | Status | Resolution in Codebase |
|---|---|---|---|
| 1 | Zero-Network User ID Resolution | **IMPLEMENTED** | `getActiveUserId()` & `getActiveUserIdAsync()` resolve the logged-in user numeric ID without any network calls: (1) Cookie `ds_user_id`, (2) Active story payload / DOM store bridge `__downplaygram_store__`, (3) `window._sharedData.config.viewerId`, (4) Background worker `chrome.cookies.get({ name: 'ds_user_id' })`. |
| 2 | Elimination of `web_profile_info` 429 Error | **RESOLVED** | Removed all calls to `GET /api/v1/users/web_profile_info/?username=...` from the follower sync and content scripts. Sync engine queries `/api/v1/friendships/${userId}/followers/?count=100` directly. |
| 3 | Safe Follower Baseline Sync Engine | **IMPLEMENTED** | `src/services/followerSync.ts` fetches `/api/v1/friendships/{userId}/followers/?count=100` with pagination, 1.5s-2.5s jitter, single-flight locking, 15-min cooldown on 429, and caches to `chrome.storage.local` under `followers_${userId}` (raw array) & `cached_followers_${userId}` (metadata). |
| 4 | Unviewed ("Belum") & Non-Followers Calculation | **IMPLEMENTED** | `computeStoryAnalytics` in `src/analytics/storyAnalytics.ts` cross-references `followerCache.ids` and `followerCache.users` to calculate unviewed accounts (`cachedFollowers.filter(f => !viewerPks.has(f.pk))`) and non-followers (`!followerCache.ids.has(viewer.id)`). |
| 5 | Follower Sync UI Action & Labeling | **IMPLEMENTED** | Added `[ 🔄 Sinkronkan Followers ]` button in sidebar dashboard with live progress indicator (`Menyinkronkan followers (200/410)...`), transitions to `${followerCount} Followers Tersinkron` upon completion. |
| 6 | Avatar CORP / CORS Errors & CDN Hotlinking | **RESOLVED** | Removed `referrerpolicy="no-referrer"` (which was stripping Instagram referer and triggering CDN hotlink rejection). Enabled `declarativeNetRequest` session rules (`src/background/cdn-headers.ts`) modifying response headers (`Cross-Origin-Resource-Policy: cross-origin` and `Access-Control-Allow-Origin: *`) for `||fbcdn.net` and `||cdninstagram.com`. Clean `<img>` rendering with initials fallback. |
| 7 | Viewer Payload Mapping (Likers & Reactions) | **RESOLVED** | `parseViewerListPayload` parses `has_liked` across `u.has_liked`, `u.user.has_liked`, `u.reaction_type === 'like'`, and `u.story_reaction === 'like'`. Likers are highlighted with heart badge (❤️). |
| 8 | Drop-Off Rate First Slide Display | **RESOLVED** | Displays `Slide Pertama (0%)` when viewing the first slide (`slideIndex === 0`) or single slide, and calculates `(V_first - V_current) / V_first * 100%` on subsequent slides using previous slide totals. |
| 9 | Complete Google Fonts / Mulish Purge | **VERIFIED** | Scanned all files across `src/` and built outputs. Zero occurrences of `fonts.googleapis.com` or `Mulish`. Strict OS-native system font stack enforced. |

---

## Decisions
1. **Zero-Network User ID Waterfall**: Replaced `web_profile_info` network requests with a 4-tier waterfall: (1) `document.cookie` regex for `ds_user_id`, (2) Intercepted story payload in memory or DOM bridge element, (3) `window._sharedData.config.viewerId`, (4) Background service worker `chrome.cookies.get`. Completely eliminates Instagram WAF 429 rate limits when resolving the active account ID.
2. **Follower Baseline Sync Architecture**: Built `src/services/followerSync.ts` strictly obeying Guardrail 4.D. Single-flight promise caching prevents race conditions; 1500ms–2500ms jitter between pages prevents bursting; immediate abort on HTTP 429/5xx stores a 15-minute cooldown timestamp in `chrome.storage.local`.
3. **Follower Data Scoping**: Stored under both `followers_${userId}` (pure Array of `{ pk, username, full_name, profile_pic_url }`) and `cached_followers_${userId}` (`CachedFollowersData`). Added `findAnyCachedFollowers()` for instant startup hydration.
4. **Avatar CORS/CORP via DeclarativeNetRequest**: Configured DNR session rules 1001 (`||fbcdn.net`) and 1002 (`||cdninstagram.com`) for `image` resource types modifying response headers `Cross-Origin-Resource-Policy: cross-origin` and `Access-Control-Allow-Origin: *`. Removed `referrerpolicy="no-referrer"` and `crossorigin` so the browser sends the proper Instagram referer header while allowing cross-origin image rendering without console errors.
5. **Viewer Payload Mapping (Likers)**: Handled nested `user` object and reaction types in `parseViewerListPayload`, ensuring viewer like status is detected accurately whether at `u.has_liked`, `u.user.has_liked`, `u.reaction_type === 'like'`, or `u.story_reaction === 'like'`.
6. **Drop-Off Calculation**: When viewing the very first slide or a story with 1 slide, displays `Slide Pertama (0%)` instead of `[DATA BELUM TERSEDIA]`. When navigating subsequent slides, retrieves slide 0 totals from `storyAnalyticsStore` to compute drop-off percentage accurately.

---

## Manual QA Checklist (To be executed in live logged-in session)
- [ ] **Load Unpacked Extension**: Reload extension in Chrome `chrome://extensions` (`.output/chrome-mv3`).
- [ ] **Open Own Story**: Open story at `instagram.com/stories/<own_username>/...` → verify sidebar mounts on the right.
- [ ] **Avatar Rendering**: Open viewer sheet → verify all 99+ `ERR_BLOCKED_BY_RESPONSE.NotSameOrigin` and CORS policy console errors are eliminated and avatars render cleanly.
- [ ] **Click "Sinkronkan Followers"**: Click `[ 🔄 Sinkronkan Followers ]` → verify button initiates immediately without `GET .../web_profile_info 429` error or *"ID akun tidak ditemukan"*, shows progress (*"Menyinkronkan followers (200/410)..."*), and finishes with *"410 Followers Tersinkron"*.
- [ ] **"Belum" Tab**: Verify "Belum" tab displays the remaining followers who haven't viewed the story (e.g. `Belum (286)`) with full username, name, and profile pictures.
- [ ] **"Non-Followers" Metric**: Verify "Non-Followers" card and tab show the count of viewers who do not belong to the user's follower list.
- [ ] **Likers Metric**: Verify likers are counted accurately and highlighted with heart badge (❤️).
- [ ] **Drop-Off Rate**: Verify Slide 1 shows `Slide Pertama (0%)` and subsequent slides show accurate drop-off percentage (e.g. `9.2%`).
