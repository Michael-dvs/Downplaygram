/**
 * Downplaygram Ghost Viewing Engine (Layer 2: Network DNR)
 * Manages declarativeNetRequest dynamic rules to block REST story seen beacons,
 * working in tandem with Layer 1 (Main World interceptor for GraphQL & sendBeacon).
 */

import { getGhostMode, setGhostMode } from '../storage/settings';

export const GHOST_SEEN_RULE_ID = 1001;
export const GHOST_SEEN_V2_RULE_ID = 1002;
export const GHOST_SEEN_WEB_RULE_ID = 1003;
export const ALL_GHOST_RULE_IDS = [GHOST_SEEN_RULE_ID, GHOST_SEEN_V2_RULE_ID, GHOST_SEEN_WEB_RULE_ID];

function buildGhostRules(): chrome.declarativeNetRequest.Rule[] {
  const blockAction = {
    type: (chrome.declarativeNetRequest?.RuleActionType?.BLOCK ?? 'block') as chrome.declarativeNetRequest.RuleActionType,
  };
  const resourceTypes: chrome.declarativeNetRequest.ResourceType[] = [
    (chrome.declarativeNetRequest?.ResourceType?.XMLHTTPREQUEST ?? 'xmlhttprequest') as chrome.declarativeNetRequest.ResourceType,
    (chrome.declarativeNetRequest?.ResourceType?.PING ?? 'ping') as chrome.declarativeNetRequest.ResourceType,
    (chrome.declarativeNetRequest?.ResourceType?.OTHER ?? 'other') as chrome.declarativeNetRequest.ResourceType,
  ];

  return [
    {
      id: GHOST_SEEN_RULE_ID,
      priority: 1,
      action: blockAction,
      condition: {
        urlFilter: '||instagram.com/api/v1/stories/reel/seen',
        resourceTypes,
      },
    },
    {
      id: GHOST_SEEN_V2_RULE_ID,
      priority: 1,
      action: blockAction,
      condition: {
        urlFilter: '||instagram.com/api/v2/media/seen',
        resourceTypes,
      },
    },
    {
      id: GHOST_SEEN_WEB_RULE_ID,
      priority: 1,
      action: blockAction,
      condition: {
        urlFilter: '||instagram.com/stories/reel/seen',
        resourceTypes,
      },
    },
  ];
}

/**
 * Broadcasts Ghost Mode status updates to all open Instagram tabs for zero-reload synchronization.
 */
export async function broadcastGhostStatus(enabled: boolean): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.tabs?.query && chrome.tabs?.sendMessage) {
      const tabs = await chrome.tabs.query({ url: '*://*.instagram.com/*' });
      for (const tab of tabs) {
        if (tab.id !== undefined) {
          chrome.tabs.sendMessage(tab.id, { action: 'GHOST_STATUS_CHANGED', enabled }).catch(() => {});
        }
      }
    }
  } catch {
    // Non-fatal if tabs API unavailable
  }
}

/**
 * Checks if the Ghost Mode dynamic rules are currently active.
 */
export async function getGhostStatus(): Promise<boolean> {
  try {
    if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest?.getDynamicRules) {
      const rules = await chrome.declarativeNetRequest.getDynamicRules();
      if (rules.some((rule) => ALL_GHOST_RULE_IDS.includes(rule.id))) {
        return true;
      }
    }
  } catch (err) {
    console.error('[Downplaygram] Error getting dynamic rules:', err);
  }
  return getGhostMode();
}

/**
 * Enables Ghost Mode by adding dynamic rules, persisting state, and notifying active tabs.
 */
export async function enableGhostMode(): Promise<boolean> {
  try {
    if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest?.updateDynamicRules) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: ALL_GHOST_RULE_IDS,
        addRules: buildGhostRules(),
      });
      await setGhostMode(true);
      await broadcastGhostStatus(true);
      console.log('[Downplaygram] Ghost Mode ENABLED (DNR + Main World GraphQL blocker).');
      return true;
    }
  } catch (err) {
    console.error('[Downplaygram] Failed to enable Ghost Mode rule:', err);
  }
  return false;
}

/**
 * Disables Ghost Mode by removing dynamic rules, updating state, and notifying active tabs.
 */
export async function disableGhostMode(): Promise<boolean> {
  try {
    if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest?.updateDynamicRules) {
      await chrome.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: ALL_GHOST_RULE_IDS,
      });
      await setGhostMode(false);
      await broadcastGhostStatus(false);
      console.log('[Downplaygram] Ghost Mode DISABLED: Normal story viewing restored.');
      return true;
    }
  } catch (err) {
    console.error('[Downplaygram] Failed to disable Ghost Mode rule:', err);
  }
  return false;
}

/**
 * Initializes the ghost engine during service worker startup.
 * Synchronizes declarativeNetRequest rules with persisted user settings.
 */
export async function initGhostEngine(): Promise<void> {
  const isEnabled = await getGhostMode();
  if (isEnabled) {
    await enableGhostMode();
  } else {
    await disableGhostMode();
  }
}
