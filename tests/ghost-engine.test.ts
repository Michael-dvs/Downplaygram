import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  enableGhostMode,
  disableGhostMode,
  getGhostStatus,
  ALL_GHOST_RULE_IDS,
} from '../src/background/ghost-engine';
import { isStorySeenRequest } from '../src/lib/interceptor-helpers';

describe('Dual-Layer Ghost Engine (DNR + Main World GraphQL/REST Blocker)', () => {
  let updateDynamicRulesSpy: ReturnType<typeof vi.fn>;
  let getDynamicRulesSpy: ReturnType<typeof vi.fn>;
  let storageMock: Record<string, any>;

  beforeEach(() => {
    storageMock = {};
    updateDynamicRulesSpy = vi.fn().mockResolvedValue(undefined);
    getDynamicRulesSpy = vi.fn().mockResolvedValue([]);

    vi.stubGlobal('chrome', {
      declarativeNetRequest: {
        updateDynamicRules: updateDynamicRulesSpy,
        getDynamicRules: getDynamicRulesSpy,
        RuleActionType: { BLOCK: 'block' },
        ResourceType: { XMLHTTPREQUEST: 'xmlhttprequest', PING: 'ping', OTHER: 'other' },
      },
      storage: {
        local: {
          get: vi.fn(async (k: string) => ({ [k]: storageMock[k] })),
          set: vi.fn(async (obj: Record<string, any>) => Object.assign(storageMock, obj)),
        },
      },
      tabs: {
        query: vi.fn().mockResolvedValue([]),
        sendMessage: vi.fn().mockResolvedValue(undefined),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('Background DNR Rules', () => {
    it('adds 3 REST seen-blocking rules without trailing slash requirement', async () => {
      const ok = await enableGhostMode();
      expect(ok).toBe(true);
      expect(updateDynamicRulesSpy).toHaveBeenCalledTimes(1);

      const arg = updateDynamicRulesSpy.mock.calls[0]![0];
      expect(arg.removeRuleIds).toEqual(ALL_GHOST_RULE_IDS);
      expect(arg.addRules).toHaveLength(3);

      const filters = arg.addRules.map((r: any) => r.condition.urlFilter);
      expect(filters).toContain('||instagram.com/api/v1/stories/reel/seen');
      expect(filters).toContain('||instagram.com/api/v2/media/seen');
      expect(filters).toContain('||instagram.com/stories/reel/seen');
      expect(storageMock['ghost_mode_enabled']).toBe(true);
    });

    it('removes all ghost dynamic rules on disableGhostMode', async () => {
      const ok = await disableGhostMode();
      expect(ok).toBe(true);
      expect(updateDynamicRulesSpy).toHaveBeenCalledWith({
        removeRuleIds: ALL_GHOST_RULE_IDS,
      });
      expect(storageMock['ghost_mode_enabled']).toBe(false);
    });

    it('reports enabled when any ghost rule is active', async () => {
      getDynamicRulesSpy.mockResolvedValue([{ id: ALL_GHOST_RULE_IDS[0] }]);
      expect(await getGhostStatus()).toBe(true);
    });
  });

  describe('Main World isStorySeenRequest (GraphQL & REST detection)', () => {
    it('detects REST seen endpoints with or without trailing slash', () => {
      expect(isStorySeenRequest('https://www.instagram.com/api/v1/stories/reel/seen/')).toBe(true);
      expect(isStorySeenRequest('https://www.instagram.com/api/v1/stories/reel/seen')).toBe(true);
      expect(isStorySeenRequest('/api/v2/media/seen/?foo=1')).toBe(true);
    });

    it('detects GraphQL PolarisStoriesV3SeenMutation in URL-encoded form body', () => {
      const params = new URLSearchParams({
        fb_api_req_friendly_name: 'PolarisStoriesV3SeenMutation',
        variables: JSON.stringify({ reelMediaId: '333', viewSeenAt: 1700000000 }),
      });
      expect(isStorySeenRequest('https://www.instagram.com/api/graphql', params)).toBe(true);
    });

    it('detects obfuscated GraphQL seen mutation via viewSeenAt + reelMediaId signature', () => {
      const body = 'doc_id=987654321&variables=' + encodeURIComponent('{"reelMediaId":"123","viewSeenAt":1728000}');
      expect(isStorySeenRequest('/api/graphql', body)).toBe(true);
      expect(isStorySeenRequest('/graphql/query', '{"variables":{"reelId":"555","viewSeenAt":1728000}}')).toBe(true);
    });

    it('detects seen mutations inside FormData body', () => {
      const fd = new FormData();
      fd.append('fb_api_req_friendly_name', 'StoriesUpdateSeenStateMutation');
      fd.append('variables', '{"reelMediaOwnerId":"111","viewSeenAt":1728000}');
      expect(isStorySeenRequest('https://www.instagram.com/api/graphql', fd)).toBe(true);
    });

    it('never blocks normal story fetch or viewer list requests', () => {
      expect(isStorySeenRequest('https://www.instagram.com/api/v1/feed/reels_media/?reel_ids=123')).toBe(false);
      expect(isStorySeenRequest('https://www.instagram.com/api/v1/media/123/list_reel_media_viewer/')).toBe(false);
      expect(
        isStorySeenRequest(
          'https://www.instagram.com/api/graphql',
          'fb_api_req_friendly_name=PolarisStoriesV3ReelPageGalleryQuery&variables={}'
        )
      ).toBe(false);
    });
  });
});
