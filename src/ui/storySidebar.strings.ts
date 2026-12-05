/**
 * Downplaygram Story Analytics - Centralized UI Strings (Indonesian)
 */

export const STRINGS = {
  TITLE: 'Statistik Story',
  TITLE_COMPACT: 'Statistik',
  SLIDE_COUNT: (x: number | string, y: number | string) => `Slide ${x}/${y}`,
  TOTAL_VIEWS: 'Total Penonton',
  NON_FOLLOWERS: 'Non-Follower',
  LIKERS: 'Suka',
  DROP_OFF: 'Drop-off',
  TAB_ALL: 'Semua',
  TAB_NON_FOLLOWERS: 'Non-Fol',
  TAB_LIKERS: 'Suka',
  TAB_UNVIEWED: 'Belum',
  SEARCH_PLACEHOLDER: 'Cari username atau nama…',
  COVERAGE_LOADED: (n: number | string, m: number | string) => `${n}/${m} dimuat`,
  BADGE_PARTIAL: 'Sebagian data dimuat',
  BADGE_ESTIMATE: 'Estimasi',
  HINT_OPEN_VIEWERS: 'Buka daftar penonton di kiri bawah story untuk memuat statistik penonton.',
  UNAVAILABLE_NOT_OWNER: 'Data penonton hanya tersedia untuk story milik Anda.',
  UNVIEWED_EMPTY_SYNC: 'Sinkronkan followers untuk melihat pengikut yang belum menonton story ini.',
  UNVIEWED_ALL_WATCHED: 'Semua followers yang tersinkron sudah menonton story ini.',
  SYNC_FOLLOWERS: 'Sinkronkan Followers',
  SYNC_PAUSED: 'Dihentikan sementara',
  ERROR_DISABLED: 'Panel dinonaktifkan sementara karena error berulang.',
  WAITING_DATA: 'Menunggu daftar penonton…',
  LOADING: 'Memuat data penonton…',
  EMPTY_LIST: 'Tidak ada penonton yang cocok.',
  EXPAND_PANEL: 'Buka Statistik',
  COLLAPSE_PANEL: 'Perkecil Statistik',
} as const;
