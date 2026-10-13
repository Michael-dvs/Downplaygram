/**
 * Downplaygram Story Analytics - Centralized UI Strings (Indonesian)
 * Blueprint Section 9 compliant.
 */

export const STRINGS = {
  TITLE: 'Analytics',
  SLIDE_COUNT: (x: number | string, y: number | string) => `Slide ${x} dari ${y}`,
  TOTAL_VIEWS: 'Total Views',
  NON_FOLLOWERS: 'Non-Followers',
  LIKERS: 'Likers',
  DROP_OFF: 'Drop-off',
  TAB_ALL: 'Semua',
  TAB_NON_FOLLOWERS: 'Non-Followers',
  TAB_LIKERS: 'Likers',
  TAB_UNVIEWED: 'Belum',
  SEARCH_PLACEHOLDER: 'Cari penonton…',
  COVERAGE_LOADED: (n: number | string, m: number | string) => `${n} dari ${m} dimuat`,
  BADGE_PARTIAL: 'Sebagian',
  BADGE_ESTIMATE: 'Estimasi',
  HINT_OPEN_VIEWERS: 'Buka daftar penonton Instagram untuk memuat data',
  UNAVAILABLE_NOT_OWNER: 'Data penonton hanya tersedia untuk story milik Anda',
  DATA_UNAVAILABLE: '[DATA BELUM TERSEDIA]',
  SYNC_FOLLOWERS: 'Sinkronkan followers',
  SYNC_PAUSED: 'Dihentikan sementara',
  ERROR_DISABLED: 'Terjadi kesalahan, panel dinonaktifkan sementara',
  WAITING_DATA: 'Menunggu data…',
  LOADING: 'Memuat data…',
  EMPTY_LIST: 'Tidak ada penonton yang cocok',
  EXPAND_PANEL: 'Buka Analytics',
  COLLAPSE_PANEL: 'Tutup Analytics',
} as const;
