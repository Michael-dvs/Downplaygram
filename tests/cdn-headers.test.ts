import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  initCdnHeaderRules,
  CDN_FBCDN_RULE_ID,
  CDN_CDNINSTAGRAM_RULE_ID,
} from '../src/background/cdn-headers';

describe('CDN Header Rewriter DNR Rules', () => {
  let updateSessionRulesSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    updateSessionRulesSpy = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('chrome', {
      declarativeNetRequest: {
        updateSessionRules: updateSessionRulesSpy,
        RuleActionType: {
          MODIFY_HEADERS: 'modifyHeaders',
        },
        HeaderOperation: {
          SET: 'set',
        },
        ResourceType: {
          IMAGE: 'image',
        },
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('configures session DNR rules for fbcdn.net and cdninstagram.com modifying CORP and CORS headers', async () => {
    await initCdnHeaderRules();

    expect(updateSessionRulesSpy).toHaveBeenCalledTimes(1);
    const callArg = updateSessionRulesSpy.mock.calls[0]![0];

    expect(callArg.removeRuleIds).toEqual([CDN_FBCDN_RULE_ID, CDN_CDNINSTAGRAM_RULE_ID]);
    expect(callArg.addRules).toHaveLength(2);

    const fbcdnRule = callArg.addRules.find((r: any) => r.id === CDN_FBCDN_RULE_ID);
    expect(fbcdnRule).toBeDefined();
    expect(fbcdnRule.condition.urlFilter).toBe('||fbcdn.net');
    expect(fbcdnRule.condition.resourceTypes).toContain('image');
    expect(fbcdnRule.condition.resourceTypes).toContain('media');
    expect(fbcdnRule.condition.resourceTypes).toContain('xmlhttprequest');
    expect(fbcdnRule.action.type).toBe('modifyHeaders');
    expect(fbcdnRule.action.responseHeaders).toEqual([
      { header: 'Cross-Origin-Resource-Policy', operation: 'set', value: 'cross-origin' },
      { header: 'Access-Control-Allow-Origin', operation: 'set', value: '*' },
    ]);

    const instaRule = callArg.addRules.find((r: any) => r.id === CDN_CDNINSTAGRAM_RULE_ID);
    expect(instaRule).toBeDefined();
    expect(instaRule.condition.urlFilter).toBe('||cdninstagram.com');
    expect(instaRule.condition.resourceTypes).toContain('image');
    expect(instaRule.condition.resourceTypes).toContain('media');
    expect(instaRule.condition.resourceTypes).toContain('xmlhttprequest');
  });

  it('gracefully handles absence of declarativeNetRequest API without throwing', async () => {
    vi.stubGlobal('chrome', {});
    await expect(initCdnHeaderRules()).resolves.not.toThrow();
  });
});
