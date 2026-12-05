/**
 * Downplaygram CDN Header Rewriter
 * Configures declarativeNetRequest session rules to rewrite Cross-Origin-Resource-Policy
 * and Access-Control-Allow-Origin on Instagram CDN assets (fbcdn.net and cdninstagram.com),
 * eliminating ERR_BLOCKED_BY_RESPONSE.NotSameOrigin and CORS errors for avatars, stories, and Lightbox videos.
 */

export const CDN_FBCDN_RULE_ID = 2001;
export const CDN_CDNINSTAGRAM_RULE_ID = 2002;

export async function initCdnHeaderRules(): Promise<void> {
  try {
    if (typeof chrome !== 'undefined' && chrome.declarativeNetRequest?.updateSessionRules) {
      const modifyHeadersType = (chrome.declarativeNetRequest.RuleActionType?.MODIFY_HEADERS ??
        'modifyHeaders') as chrome.declarativeNetRequest.RuleActionType;
      const setOp = (chrome.declarativeNetRequest.HeaderOperation?.SET ??
        'set') as chrome.declarativeNetRequest.HeaderOperation;

      const resourceTypes: chrome.declarativeNetRequest.ResourceType[] = [
        (chrome.declarativeNetRequest.ResourceType?.IMAGE ?? 'image') as chrome.declarativeNetRequest.ResourceType,
        (chrome.declarativeNetRequest.ResourceType?.MEDIA ?? 'media') as chrome.declarativeNetRequest.ResourceType,
        (chrome.declarativeNetRequest.ResourceType?.XMLHTTPREQUEST ??
          'xmlhttprequest') as chrome.declarativeNetRequest.ResourceType,
      ];

      const responseHeaders: chrome.declarativeNetRequest.ModifyHeaderInfo[] = [
        {
          header: 'Cross-Origin-Resource-Policy',
          operation: setOp,
          value: 'cross-origin',
        },
        {
          header: 'Access-Control-Allow-Origin',
          operation: setOp,
          value: '*',
        },
      ];

      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [CDN_FBCDN_RULE_ID, CDN_CDNINSTAGRAM_RULE_ID],
        addRules: [
          {
            id: CDN_FBCDN_RULE_ID,
            priority: 1,
            action: {
              type: modifyHeadersType,
              responseHeaders,
            },
            condition: {
              urlFilter: '||fbcdn.net',
              resourceTypes,
            },
          },
          {
            id: CDN_CDNINSTAGRAM_RULE_ID,
            priority: 1,
            action: {
              type: modifyHeadersType,
              responseHeaders,
            },
            condition: {
              urlFilter: '||cdninstagram.com',
              resourceTypes,
            },
          },
        ],
      });
      console.log('[Downplaygram] CDN CORP/CORS session rules configured successfully.');
    }
  } catch (err) {
    console.error('[Downplaygram] Error updating CDN declarativeNetRequest session rules:', err);
  }
}
