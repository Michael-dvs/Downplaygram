import { describe, it, expect } from 'vitest';
import {
  extractAllMediaFromPayload,
  extractSelfIdentityFromPayload,
  extractSessionMetaFromPayload,
  isStoryReelResponse,
  isStorySeenRequest,
  isViewerListResponse,
  shouldInspectIgUrl,
} from '../src/lib/interceptor-helpers';

describe('GraphQL & SSR Interceptor Extraction Helpers', () => {
  it('matches modern /api/graphql, bulk-route-definitions, alongside /graphql/query and /api/v1/', () => {
    expect(shouldInspectIgUrl('https://www.instagram.com/api/graphql')).toBe(true);
    expect(shouldInspectIgUrl('https://www.instagram.com/graphql/query/?query_hash=abc')).toBe(true);
    expect(shouldInspectIgUrl('https://www.instagram.com/api/v1/feed/reels_media/')).toBe(true);
    expect(shouldInspectIgUrl('https://www.instagram.com/ajax/bulk-route-definitions/')).toBe(true);
    expect(shouldInspectIgUrl('https://www.instagram.com/static/app.js')).toBe(false);
  });

  it('extracts user directory from Story Tray (even with empty items[]) and bulk-route-definitions', () => {
    const trayPayload = {
      data: {
        xdt_api__v1__feed__reels_tray: {
          tray: [
            {
              id: '5123456',
              user: {
                pk: '5123456',
                username: 'AurraMrsy',
                profile_pic_url: 'https://cdn.ig/aurra.jpg',
                is_private: true,
              },
              items: [],
            },
          ],
        },
      },
    };

    const { userMap } = extractAllMediaFromPayload(trayPayload);
    expect(userMap['aurramrsy']).toEqual({
      userId: '5123456',
      username: 'aurramrsy',
      avatarUrl: 'https://cdn.ig/aurra.jpg',
      isPrivate: true,
      isFollowing: true,
    });

    const routePayload = {
      payload: {
        payloads: {
          '/natgeo/': {
            error: false,
            result: {
              exports: { rootView: { props: { id: '787132' } } },
            },
          },
          '/explore/': {
            error: false,
            result: { exports: { rootView: { props: { id: '999' } } } },
          },
        },
      },
    };
    const routeExtracted = extractAllMediaFromPayload(routePayload);
    expect(routeExtracted.userMap['natgeo']?.userId).toBe('787132');
    expect(routeExtracted.userMap['explore']).toBeUndefined();
  });

  it('extracts LSD + fb_dtsg tokens and detects modern seen mutations', () => {
    const raw = '{"define":[["LSD",[],{"token":"AdSsrLsdToken42"}],["DTSGInitialData",[],{"token":"NAc_DtsgToken99"}]]}';
    expect(extractSessionMetaFromPayload(JSON.parse(raw), raw)).toEqual({
      lsd: 'AdSsrLsdToken42',
      fbDtsg: 'NAc_DtsgToken99',
    });

    expect(
      isStorySeenRequest(
        'https://www.instagram.com/api/graphql',
        'fb_api_req_friendly_name=PolarisStoriesV3SeenMutation&variables=%7B%7D'
      )
    ).toBe(true);
    expect(
      isStorySeenRequest(
        'https://www.instagram.com/api/graphql',
        'doc_id=123&variables={"reelMediaTakenAt":1728000,"reelId":"444"}'
      )
    ).toBe(true);
  });

  it('extracts ordered story items and isolates them from feed posts', () => {
    const payload = {
      data: {
        xdt_api__v1__feed__reels_media: {
          reels_media: [
            {
              id: '101010',
              reel_type: 'user_reel',
              user: { pk: '101010', username: 'creator_a' },
              items: [
                {
                  pk: 'story_1',
                  taken_at: 1728000000,
                  video_versions: [
                    { width: 720, height: 1280, url: 'https://cdn.ig/story1_dashinit.mp4' },
                    { width: 1080, height: 1920, url: 'https://cdn.ig/story1_prog.mp4' },
                  ],
                },
                {
                  pk: 'story_2',
                  taken_at: 1728000100,
                  image_versions2: {
                    candidates: [
                      { width: 320, height: 568, url: 'https://cdn.ig/story2_low.jpg' },
                      { width: 1080, height: 1920, url: 'https://cdn.ig/story2_hd.jpg' },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    };

    const { mediaMap, reelsMap } = extractAllMediaFromPayload(payload);
    expect(reelsMap['story:creator_a']).toBeDefined();
    expect(reelsMap['story:creator_a']?.items).toHaveLength(2);
    expect(reelsMap['story:creator_a']?.items[0]?.url).toBe('https://cdn.ig/story1_prog.mp4');
    expect(reelsMap['story:creator_a']?.items[1]?.url).toBe('https://cdn.ig/story2_hd.jpg');
    expect(mediaMap['story_1']?.kind).toBe('story');
    expect(isStoryReelResponse('https://www.instagram.com/api/graphql', payload)).toBe(true);
  });

  it('extracts GraphQL carousel and single post with display_url / video_url', () => {
    const payload = {
      data: {
        xdt_shortcode_media: {
          shortcode: 'GqlCode99',
          owner: { id: '555', username: 'photo_user' },
          edge_sidecar_to_children: {
            edges: [
              { node: { is_video: false, display_url: 'https://cdn.ig/slide1.jpg' } },
              { node: { is_video: true, video_url: 'https://cdn.ig/slide2.mp4' } },
            ],
          },
        },
      },
    };

    const { postMap } = extractAllMediaFromPayload(payload);
    expect(postMap['GqlCode99']).toBeDefined();
    expect(postMap['GqlCode99']?.isCarousel).toBe(true);
    expect(postMap['GqlCode99']?.username).toBe('photo_user');
    expect(postMap['GqlCode99']?.items).toEqual([
      { url: 'https://cdn.ig/slide1.jpg', ext: 'jpg', index: 0 },
      { url: 'https://cdn.ig/slide2.mp4', ext: 'mp4', index: 1 },
    ]);
  });

  it('detects viewer list responses on /api/graphql', () => {
    const gqlViewerPayload = {
      data: {
        xdt_api__v1__media__list_reel_media_viewer: {
          user_count: 1,
          users: [{ pk: '1', username: 'viewer1' }],
        },
      },
    };
    expect(isViewerListResponse('https://www.instagram.com/api/graphql', gqlViewerPayload)).toBe(true);
  });

  it('extracts self identity only from viewer/PolarisViewer and ignores post authors', () => {
    const strangerPost = {
      data: {
        xdt_shortcode_media: {
          owner: { id: '999', username: 'stranger_user' },
        },
      },
    };
    expect(extractSelfIdentityFromPayload(strangerPost)).toBeNull();

    const ssrSelf = {
      PolarisViewer: {
        data: { id: '12345', username: 'Logged_In_Me' },
      },
    };
    expect(extractSelfIdentityFromPayload(ssrSelf)).toEqual({
      id: '12345',
      username: 'logged_in_me',
    });
  });
});
