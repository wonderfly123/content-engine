import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MetaPublisher } from '../meta';
import { PublisherError } from '../types';
import { getPublisher, __resetPublishers } from '../index';

const ENV_KEYS = ['META_APP_ID', 'META_APP_SECRET', 'META_REDIRECT_URI'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  __resetPublishers();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  __resetPublishers();
});

describe('MetaPublisher', () => {
  it('throws when Meta env vars are missing', () => {
    for (const k of ENV_KEYS) delete process.env[k];
    expect(() => new MetaPublisher({ channel: 'instagram' })).toThrowError(
      PublisherError,
    );
  });

  it('constructs when env vars are present', () => {
    process.env.META_APP_ID = 'app';
    process.env.META_APP_SECRET = 'secret';
    process.env.META_REDIRECT_URI = 'https://example.com/cb';
    const pub = new MetaPublisher({ channel: 'instagram' });
    expect(pub.channel).toBe('instagram');
  });

  it('connect returns a stub ChannelConnection with status=error', async () => {
    const pub = new MetaPublisher({
      channel: 'facebook',
      appId: 'a',
      appSecret: 'b',
      redirectUri: 'c',
    });
    const conn = await pub.connect('brand-1');
    expect(conn.brand_id).toBe('brand-1');
    expect(conn.channel).toBe('facebook');
    expect(conn.status).toBe('error');
  });

  const reelPost = { brand_id: 'b', channel: 'instagram', format: 'reel', caption: 'hi' } as const;
  const videoAsset = {
    brand_id: 'b',
    kind: 'video',
    storage_url: 'https://media.example.com/reels/cut.mp4',
    role: 'primary',
  } as const;
  const connection = {
    brand_id: 'b',
    channel: 'instagram',
    external_account_id: 'ig-1',
    access_token: 'tok',
    status: 'connected',
    meta_json: { igBusinessId: 'ig-1' },
  } as const;

  function reelPublisher(http: (url: string, init?: RequestInit) => Promise<Response>) {
    return new MetaPublisher({
      channel: 'instagram',
      appId: 'a',
      appSecret: 'b',
      redirectUri: 'c',
      httpClient: (input, init) => http(String(input), init),
      loadConnection: async () => ({ ...connection }),
    });
  }

  it('publish creates an unpublished Reel container from the hosted video URL', async () => {
    const calls: Array<{ url: string; body: URLSearchParams }> = [];
    const pub = reelPublisher(async (url, init) => {
      calls.push({ url, body: init?.body as URLSearchParams });
      return new Response(JSON.stringify({ id: 'container-9' }), { status: 200 });
    });
    const result = await pub.publish({ ...reelPost, trial: 'manual' }, [{ ...videoAsset }]);

    expect(result).toEqual({ externalId: '', url: '', pending: true, containerId: 'container-9' });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toMatch(/\/ig-1\/media$/);
    expect(calls[0].body.get('media_type')).toBe('REELS');
    expect(calls[0].body.get('video_url')).toBe(videoAsset.storage_url);
    expect(calls[0].body.get('caption')).toBe('hi');
    expect(JSON.parse(calls[0].body.get('trial_params')!)).toEqual({ graduation_strategy: 'MANUAL' });
  });

  it('publish sends no trial_params for a normal Reel', async () => {
    let body: URLSearchParams | undefined;
    const pub = reelPublisher(async (_url, init) => {
      body = init?.body as URLSearchParams;
      return new Response(JSON.stringify({ id: 'c' }), { status: 200 });
    });
    await pub.publish({ ...reelPost }, [{ ...videoAsset }]);
    expect(body!.has('trial_params')).toBe(false);
  });

  it('publish sends share_to_feed=false for a Reel that stays off the grid, and nothing extra otherwise', async () => {
    const bodies: URLSearchParams[] = [];
    const pub = reelPublisher(async (_url, init) => {
      bodies.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: 'c' }), { status: 200 });
    });
    await pub.publish({ ...reelPost, reels_only: true }, [{ ...videoAsset }]);
    await pub.publish({ ...reelPost }, [{ ...videoAsset }]);
    await pub.publish({ ...reelPost, reels_only: false }, [{ ...videoAsset }]);
    expect(bodies[0].get('share_to_feed')).toBe('false');
    expect(bodies[0].get('media_type')).toBe('REELS');
    expect(bodies[0].has('trial_params')).toBe(false);
    expect(bodies[1].has('share_to_feed')).toBe(false);
    expect(bodies[2].has('share_to_feed')).toBe(false);
  });

  it('a trial Reel sends trial_params and no share_to_feed', async () => {
    let body: URLSearchParams | undefined;
    const pub = reelPublisher(async (_url, init) => {
      body = init?.body as URLSearchParams;
      return new Response(JSON.stringify({ id: 'c' }), { status: 200 });
    });
    await pub.publish({ ...reelPost, trial: 'auto', reels_only: true }, [{ ...videoAsset }]);
    expect(JSON.parse(body!.get('trial_params')!)).toEqual({ graduation_strategy: 'SS_PERFORMANCE' });
    expect(body!.has('share_to_feed')).toBe(false);
  });

  it('a Story sends no share_to_feed and is refused before any call when the video is over 60 seconds', async () => {
    const calls: URLSearchParams[] = [];
    const pub = reelPublisher(async (_url, init) => {
      calls.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: 's' }), { status: 200 });
    });
    await pub.publish({ ...reelPost, format: 'story', reels_only: true }, [{ ...videoAsset, duration_sec: 45 }]);
    expect(calls[0].has('share_to_feed')).toBe(false);
    await expect(pub.publish({ ...reelPost, format: 'story' }, [{ ...videoAsset, duration_sec: 75 }])).rejects.toThrow(/at most 60 seconds/);
    expect(calls).toHaveLength(1);
  });

  it('a Reel sends collaborators as a JSON array, and nothing when there are none', async () => {
    const bodies: URLSearchParams[] = [];
    const pub = reelPublisher(async (_url, init) => {
      bodies.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: 'c' }), { status: 200 });
    });
    await pub.publish({ ...reelPost, collaborators: ['one', 'two', 'three'] }, [{ ...videoAsset }]);
    await pub.publish({ ...reelPost, trial: 'manual', collaborators: ['one'] }, [{ ...videoAsset }]);
    await pub.publish({ ...reelPost, collaborators: [] }, [{ ...videoAsset }]);
    await pub.publish({ ...reelPost }, [{ ...videoAsset }]);
    expect(bodies[0].get('media_type')).toBe('REELS');
    expect(JSON.parse(bodies[0].get('collaborators')!)).toEqual(['one', 'two', 'three']);
    expect(bodies[1].get('collaborators')).toBe('["one"]');
    expect(bodies[2].has('collaborators')).toBe(false);
    expect(bodies[3].has('collaborators')).toBe(false);
  });

  it('a Story never sends collaborators', async () => {
    const calls: URLSearchParams[] = [];
    const pub = reelPublisher(async (_url, init) => {
      calls.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: 's' }), { status: 200 });
    });
    await pub.publish({ ...reelPost, format: 'story', collaborators: ['one'] }, [{ ...videoAsset, duration_sec: 20 }]);
    expect(calls[0].get('media_type')).toBe('STORIES');
    expect(calls[0].has('collaborators')).toBe(false);
  });

  it('publish maps Graph errors: expired token vs other API errors', async () => {
    const expired = reelPublisher(async () =>
      new Response(JSON.stringify({ error: { message: 'expired', code: 190, type: 'OAuthException' } }), { status: 400 }),
    );
    await expect(expired.publish({ ...reelPost }, [{ ...videoAsset }])).rejects.toMatchObject({ code: 'token_expired' });

    const other = reelPublisher(async () =>
      new Response(JSON.stringify({ error: { message: 'bad video', code: 100 } }), { status: 400 }),
    );
    await expect(other.publish({ ...reelPost }, [{ ...videoAsset }])).rejects.toMatchObject({ code: 'api_error' });
  });

  const storyPhoto = { brand_id: 'b', kind: 'image', storage_url: 'https://media.example.com/story/slide-01.jpg', role: 'primary' } as const;

  it('a photo Story sends image_url, media_type STORIES and its mentions, and nothing else', async () => {
    const calls: URLSearchParams[] = [];
    const pub = reelPublisher(async (_url, init) => {
      calls.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: 'photo-story' }), { status: 200 });
    });
    const result = await pub.publish(
      { ...reelPost, format: 'story', collaborators: ['one'], user_tags: ['two'], trial: 'manual', reels_only: true, thumb_offset_ms: 5 },
      [{ ...storyPhoto, size_bytes: 8 * 1024 * 1024 }],
    );
    expect(result).toMatchObject({ pending: true, containerId: 'photo-story' });
    expect(Object.fromEntries(calls[0])).toEqual({ media_type: 'STORIES', image_url: storyPhoto.storage_url, access_token: 'tok', user_tags: '[{"username":"two"}]' });
  });

  it('a photo Story over 8 MB or without an https url is refused before any call', async () => {
    let calls = 0;
    const pub = reelPublisher(async () => { calls++; return new Response('{}', { status: 200 }); });
    await expect(pub.publish({ ...reelPost, format: 'story' }, [{ ...storyPhoto, size_bytes: 8 * 1024 * 1024 + 1 }])).rejects.toThrow(/at most 8 MB/);
    await expect(pub.publish({ ...reelPost, format: 'story' }, [{ ...storyPhoto, storage_url: 'r2://k' }])).rejects.toThrow(/https/);
    expect(calls).toBe(0);
  });

  it('publish creates a Story container for a story: no caption, cover or trial', async () => {
    const calls: Array<{ url: string; body: URLSearchParams }> = [];
    const pub = reelPublisher(async (url, init) => {
      calls.push({ url, body: init?.body as URLSearchParams });
      return new Response(JSON.stringify({ id: 'story-container' }), { status: 200 });
    });
    const result = await pub.publish({ ...reelPost, format: 'story', trial: 'manual', thumb_offset_ms: 1000 }, [{ ...videoAsset }]);
    expect(result).toEqual({ externalId: '', url: '', pending: true, containerId: 'story-container' });
    const body = calls[0].body;
    expect(body.get('media_type')).toBe('STORIES');
    expect(body.get('video_url')).toBe(videoAsset.storage_url);
    expect(body.has('caption')).toBe(false);
    expect(body.has('trial_params')).toBe(false);
    expect(body.has('thumb_offset')).toBe(false);
  });

  it('publish uses thumb_offset for a Reel cover when there is no cover image', async () => {
    const bodies: URLSearchParams[] = [];
    const pub = reelPublisher(async (_url, init) => {
      bodies.push(init?.body as URLSearchParams);
      return new Response(JSON.stringify({ id: 'c' }), { status: 200 });
    });
    await pub.publish({ ...reelPost, thumb_offset_ms: 1500 }, [{ ...videoAsset }]);
    expect(bodies[0].get('thumb_offset')).toBe('1500');
    expect(bodies[0].has('cover_url')).toBe(false);
  });

  it('publish refuses a missing or non-public video, a missing connection, and unsupported formats', async () => {
    const never = async () => { throw new Error('must not call the network'); };
    const pub = reelPublisher(never);
    await expect(pub.publish({ ...reelPost }, [])).rejects.toMatchObject({ code: 'missing_config' });
    await expect(
      pub.publish({ ...reelPost }, [{ ...videoAsset, storage_url: '/Users/me/cut.mp4' }]),
    ).rejects.toMatchObject({ code: 'missing_config' });
    await expect(
      pub.publish({ ...reelPost, format: 'pin' }, [{ ...videoAsset }]),
    ).rejects.toMatchObject({ code: 'not_implemented' });

    const noConn = new MetaPublisher({
      channel: 'instagram', appId: 'a', appSecret: 'b', redirectUri: 'c',
      httpClient: never, loadConnection: async () => null,
    });
    await expect(noConn.publish({ ...reelPost }, [{ ...videoAsset }])).rejects.toMatchObject({ code: 'missing_config' });
  });

  describe('pictures', () => {
    const img = (n: number, extra: Record<string, unknown> = {}) => ({
      brand_id: 'b',
      kind: 'image' as const,
      storage_url: `https://media.example.com/slide-${n}.jpg?sig=secret${n}`,
      slot_index: n - 1,
      role: 'primary' as const,
      ...extra,
    });
    const carouselPost = { ...reelPost, format: 'carousel', caption: 'swipe' } as const;
    const imagePost = { ...reelPost, format: 'image', caption: 'one' } as const;

    function recorder(ids: string[], failAt?: number) {
      const calls: Array<{ url: string; body: URLSearchParams }> = [];
      const pub = reelPublisher(async (url, init) => {
        const n = calls.length;
        calls.push({ url, body: init?.body as URLSearchParams });
        if (n === failAt) return new Response(JSON.stringify({ error: { message: 'bad image', code: 100 } }), { status: 400 });
        return new Response(JSON.stringify({ id: ids[n] }), { status: 200 });
      });
      return { calls, pub };
    }

    it('creates one image container with image_url and caption for an image post', async () => {
      const { calls, pub } = recorder(['img-1']);
      const result = await pub.publish({ ...imagePost }, [img(1)]);
      expect(result).toEqual({ externalId: '', url: '', pending: true, containerId: 'img-1' });
      expect(calls).toHaveLength(1);
      expect(calls[0].url).toMatch(/\/ig-1\/media$/);
      expect(calls[0].body.get('image_url')).toBe(img(1).storage_url);
      expect(calls[0].body.get('caption')).toBe('one');
      expect(calls[0].body.get('access_token')).toBe('tok');
      expect(calls[0].body.has('media_type')).toBe(false);
      expect(calls[0].body.has('is_carousel_item')).toBe(false);
    });

    it('creates a child per image in slot order, then the CAROUSEL parent with children and caption', async () => {
      const { calls, pub } = recorder(['c1', 'c2', 'c3', 'parent']);
      // Handed over out of order: the publisher orders by slot_index.
      const result = await pub.publish({ ...carouselPost }, [img(3), img(1), img(2)]);
      expect(result).toEqual({ externalId: '', url: '', pending: true, containerId: 'parent' });
      expect(calls).toHaveLength(4);
      expect(calls.slice(0, 3).map((c) => c.body.get('image_url'))).toEqual([1, 2, 3].map((n) => img(n).storage_url));
      for (const c of calls.slice(0, 3)) {
        expect(c.body.get('is_carousel_item')).toBe('true');
        expect(c.body.has('caption')).toBe(false);
        expect(c.body.has('media_type')).toBe(false);
      }
      const parent = calls[3].body;
      expect(calls[3].url).toMatch(/\/ig-1\/media$/);
      expect(parent.get('media_type')).toBe('CAROUSEL');
      expect(parent.get('children')).toBe('c1,c2,c3');
      expect(parent.get('caption')).toBe('swipe');
      expect(parent.has('image_url')).toBe(false);
    });

    it('sends collaborators as a JSON array on an image and on the carousel parent, never on the children', async () => {
      const image = recorder(['img-1']);
      await image.pub.publish({ ...imagePost, collaborators: ['a', 'b.c'] }, [img(1)]);
      expect(image.calls[0].body.get('collaborators')).toBe('["a","b.c"]');

      const { calls, pub } = recorder(['c1', 'c2', 'parent']);
      await pub.publish({ ...carouselPost, collaborators: ['a'] }, [img(1), img(2)]);
      expect(calls[0].body.has('collaborators')).toBe(false);
      expect(calls[1].body.has('collaborators')).toBe(false);
      expect(calls[2].body.get('media_type')).toBe('CAROUSEL');
      expect(calls[2].body.get('collaborators')).toBe('["a"]');
    });

    it('sends no collaborators on a picture post when the list is empty or missing', async () => {
      const { calls, pub } = recorder(['x', 'c1', 'c2', 'parent']);
      await pub.publish({ ...imagePost, collaborators: [] }, [img(1)]);
      await pub.publish({ ...carouselPost }, [img(1), img(2)]);
      expect(calls.every((c) => !c.body.has('collaborators'))).toBe(true);
    });

    it('refuses bad picture sets before any HTTP call', async () => {
      const { calls, pub } = recorder([]);
      const eleven = Array.from({ length: 11 }, (_, i) => img(i + 1));
      await expect(pub.publish({ ...carouselPost }, [img(1)])).rejects.toMatchObject({ code: 'missing_config', message: expect.stringMatching(/2 to 10/) });
      await expect(pub.publish({ ...carouselPost }, eleven)).rejects.toMatchObject({ code: 'missing_config' });
      await expect(pub.publish({ ...carouselPost }, [img(1), { ...videoAsset, slot_index: 1 }])).rejects.toMatchObject({ message: expect.stringMatching(/not an image/) });
      await expect(pub.publish({ ...carouselPost }, [img(1), img(2, { storage_url: 'http://media.example.com/x.jpg' })])).rejects.toMatchObject({ message: expect.stringMatching(/Image 2/) });
      await expect(pub.publish({ ...carouselPost }, [img(1), img(2, { storage_url: 'r2://ws/key.jpg' })])).rejects.toMatchObject({ code: 'missing_config' });
      await expect(pub.publish({ ...imagePost }, [])).rejects.toMatchObject({ code: 'missing_config' });
      await expect(pub.publish({ ...imagePost }, [{ ...videoAsset }])).rejects.toMatchObject({ message: expect.stringMatching(/not an image/) });
      expect(calls).toHaveLength(0);
    });

    it('stops at a failing child, names the slide, and never creates the parent', async () => {
      const { calls, pub } = recorder(['c1', 'c2', 'c3', 'parent'], 1);
      await expect(pub.publish({ ...carouselPost }, [img(1), img(2), img(3)])).rejects.toMatchObject({
        code: 'api_error',
        message: expect.stringMatching(/slide 2 of 3.*bad image/),
      });
      expect(calls).toHaveLength(2);
      expect(calls.some((c) => c.body.get('media_type') === 'CAROUSEL')).toBe(false);
    });

    it('never puts the access token or a signed image URL in an error message', async () => {
      const { pub } = recorder(['c1'], 0);
      const err = await pub.publish({ ...carouselPost }, [img(1), img(2)]).catch((e: Error) => e);
      expect(String((err as Error).message)).not.toMatch(/tok|secret1/);
    });

    it('keeps not_implemented for Facebook and for non-picture formats on other channels', async () => {
      const never = async () => { throw new Error('must not call the network'); };
      const fb = new MetaPublisher({
        channel: 'facebook', appId: 'a', appSecret: 'b', redirectUri: 'c',
        httpClient: never, loadConnection: async () => ({ ...connection, channel: 'facebook' }),
      });
      await expect(fb.publish({ ...carouselPost, channel: 'facebook' }, [img(1), img(2)])).rejects.toMatchObject({ code: 'not_implemented' });
      await expect(fb.publish({ ...imagePost, channel: 'facebook' }, [img(1)])).rejects.toMatchObject({ code: 'not_implemented' });
    });
  });

  it('fetchAnalytics / refreshToken require an access_token on the connection', async () => {
    const pub = new MetaPublisher({
      channel: 'instagram',
      appId: 'a',
      appSecret: 'b',
      redirectUri: 'c',
    });
    await expect(
      pub.fetchAnalytics('x', {
        brand_id: 'b',
        channel: 'instagram',
        external_account_id: 'x',
        access_token: '',
        status: 'connected',
      }),
    ).rejects.toMatchObject({ code: 'missing_config' });
    await expect(
      pub.refreshToken({
        brand_id: 'b',
        channel: 'instagram',
        external_account_id: 'x',
        access_token: '',
        status: 'connected',
      }),
    ).rejects.toMatchObject({ code: 'missing_config' });
  });

  it('getPublisher throws on unsupported channels', () => {
    process.env.META_APP_ID = 'a';
    process.env.META_APP_SECRET = 'b';
    process.env.META_REDIRECT_URI = 'c';
    expect(() =>
      getPublisher('tiktok' as unknown as 'instagram'),
    ).toThrowError(PublisherError);
  });
});
