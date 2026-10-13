/**
 * Downplaygram Story Analytics - Active Account Resolver
 * Multi-account dynamic session awareness (Guardrail C).
 * Never hardcodes usernames. Derives identity dynamically without touching cookie regex.
 */

export interface ActiveAccount {
  id: string | null;
  username: string | null;
}

const RESERVED_PATHS = new Set([
  'explore',
  'reels',
  'stories',
  'direct',
  'accounts',
  'emails',
  'challenge',
  'legal',
  'help',
  'privacy',
  'about',
  'archive',
]);

let cachedActiveAccount: ActiveAccount = { id: null, username: null };

export function setActiveAccountFromPayload(account: { id?: string | null; username?: string | null }): void {
  if (account.username) {
    cachedActiveAccount = {
      id: account.id ? String(account.id) : cachedActiveAccount.id,
      username: account.username.toLowerCase(),
    };
  }
}

export function resetActiveAccount(): void {
  cachedActiveAccount = { id: null, username: null };
}

/**
 * Resolves the active logged-in account:
 * Priority 1: Cached identity from intercepted Instagram payloads.
 * Priority 2: Active-page DOM identifier (nav profile link/avatar, read-only).
 * Fallback: unknown (null) - never guess.
 */
export function resolveActiveAccount(): ActiveAccount {
  if (cachedActiveAccount.username) {
    return { ...cachedActiveAccount };
  }

  if (typeof document === 'undefined') {
    return { id: null, username: null };
  }

  // Priority 2: Read-only check on navigation bar profile avatar/link
  try {
    // Modern Instagram desktop nav links
    const profileLinks = Array.from(
      document.querySelectorAll<HTMLAnchorElement>(
        'nav a[href^="/"], div[role="navigation"] a[href^="/"], a[href^="/"][role="link"]'
      )
    );

    for (const link of profileLinks) {
      const href = link.getAttribute('href') || '';
      const candidate = href.replace(/^\/+|\/+$/g, '').split('?')[0]?.toLowerCase();
      if (!candidate || RESERVED_PATHS.has(candidate) || candidate.includes('/')) {
        continue;
      }

      // Check if this link contains a profile image or profile icon
      const hasProfileImg = Boolean(
        link.querySelector('img[alt*="profile"], img[alt*="profil"], img[data-testid*="user-avatar"]')
      );
      const hasProfileSvg = Boolean(
        link.querySelector('svg[aria-label*="Profile"], svg[aria-label*="Profil"]')
      );

      if ((hasProfileImg || hasProfileSvg) && /^[a-z0-9._]+$/.test(candidate)) {
        cachedActiveAccount = { id: null, username: candidate };
        return { ...cachedActiveAccount };
      }
    }
  } catch {
    // Read-only safety
  }

  return { id: null, username: null };
}

/**
 * Checks if the story belongs to the active account.
 * Ownership is confirmed if:
 * 1. Viewer data was captured for this media (only owners can request viewer lists).
 * 2. Or the route username matches the resolved account username (case-insensitive).
 */
export function isStoryOwner(
  routeUsername: string,
  resolvedAccount: ActiveAccount,
  hasCapturedViewerData = false
): boolean {
  if (hasCapturedViewerData) {
    return true;
  }
  if (!resolvedAccount.username || !routeUsername) {
    return false;
  }
  return routeUsername.toLowerCase() === resolvedAccount.username.toLowerCase();
}

/**
 * Resolves the numeric active user ID for friendships API calls.
 */
export function resolveActiveUserId(): string | null {
  const acc = resolveActiveAccount();
  return acc.id;
}
