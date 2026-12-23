import { describe, expect, it } from 'vitest';
import { MetaPublisher } from '../meta';
import { MAX_USER_TAGS, checkUserTags, positionTags, userTagsMeta, userTagsOf, userTagsParam } from '../user-tags';

describe('checkUserTags', () => {
  it('cleans handles: trims, drops @, lowercases, skips blanks and repeats', () => {
    expect(checkUserTags([' @Nekter ', 'nekter', '', 'a.b_c', '@@Two'])).toEqual({ ok: true, names: ['nekter', 'a.b_c', 'two'] });
    expect(checkUserTags(undefined)).toEqual({ ok: true, names: [] });
  });

  it('refuses a name that is not an Instagram username', () => {
    expect(checkUserTags(['good', 'bad name!'])).toMatchObject({ ok: false, problem: expect.stringMatching(/not an Instagram username/) });
    expect(checkUserTags(['.dot'])).toMatchObject({ ok: false });
  });

  it('allows up to 20 and refuses 21', () => {
    const twenty = Array.from({ length: MAX_USER_TAGS }, (_, i) => `user${i}`);
    expect(checkUserTags(twenty)).toEqual({ ok: true, names: twenty });
    expect(checkUserTags([...twenty, 'one_more'])).toMatchObject({ ok: false, problem: expect.stringMatching(/up to 20/) });
    // Repeats do not count toward the cap.
    expect(checkUserTags([...twenty, 'USER0'])).toMatchObject({ ok: true });
  });

  it('meta field only when there are tags', () => {
    expect(userTagsMeta(['a'])).toEqual({ userTags: ['a'] });
    expect(userTagsMeta([])).toEqual({});
  });

  it('reads saved tags again at publish time', () => {
    expect(userTagsOf(undefined)).toEqual({ userTags: [], userTagsProblem: null });
    expect(userTagsOf(['@A'])).toEqual({ userTags: ['a'], userTagsProblem: null });
    expect(userTagsOf('a')).toMatchObject({ userTagsProblem: expect.any(String) });
    expect(userTagsOf(['bad name'])).toMatchObject({ userTags: [], userTagsProblem: expect.stringMatching(/not an Instagram username/) });
  });
});

describe('userTagsParam', () => {
  it('a video takes usernames only; a picture takes x and y inside 0..1', () => {
    expect(JSON.parse(userTagsParam(['a', 'b'], 'video')!)).toEqual([{ username: 'a' }, { username: 'b' }]);
    expect(JSON.parse(userTagsParam(['a'], 'image')!)).toEqual([{ username: 'a', x: 0.5, y: 0.5 }]);
    expect(userTagsParam([], 'image')).toBeNull();
    expect(userTagsParam(undefined, 'video')).toBeNull();
  });

  it('spreads several tags so none overlap, all inside the picture', () => {
    const tags = positionTags(Array.from({ length: 20 }, (_, i) => `u${i}`));
    expect(new Set(tags.map((t) => `${t.x},${t.y}`)).size).toBe(20);
    for (const t of tags) {
      expect(t.x).toBeGreaterThan(0);
      expect(t.x).toBeLessThan(1);
      expect(t.y).toBeGreaterThan(0);
      expect(t.y).toBeLessThan(1);
    }
  });
});

describe('MetaPublisher user_tags', () => {
  const connection = { brand_id: 'b', channel: 'instagram', external_account_id: 'ig-1', access_token: 'tok', status: 'connected', meta_json: { igBusinessId: 'ig-1' } } as const;
  const reelPost = { brand_id: 'b', channel: 'instagram', format: 'reel', caption: 'hi' } as const;
  const video = { brand_id: 'b', kind: 'video', storage_url: 'https://media.example.com/cut.mp4', role: 'primary', duration_sec: 20 } as const;
  const img = (n: number) => ({ brand_id: 'b', kind: 'image' as const, storage_url: `https://media.example.com/${n}.jpg`, slot_index: n - 1, role: 'primary' as const });

  function recorder(fail?: { at: number; message: string }) {
    const bodies: URLSearchParams[] = [];
    const pub = new MetaPublisher({
      channel: 'instagram', appId: 'a', appSecret: 'b', redirectUri: 'c',
      loadConnection: async () => ({ ...connection }),
      httpClient: async (_url, init) => {
        const n = bodies.length;
        bodies.push(init?.body as URLSearchParams);
        if (fail && n === fail.at) return new Response(JSON.stringify({ error: { message: fail.message, code: 100 } }), { status: 400 });
        return new Response(JSON.stringify({ id: `c${n}` }), { status: 200 });
      },
    });
    return { bodies, pub };
  }

  it('a Reel sends user_tags with usernames and no position', async () => {
    const { bodies, pub } = recorder();
    await pub.publish({ ...reelPost, user_tags: ['one', 'two'] }, [{ ...video }]);
    await pub.publish({ ...reelPost, user_tags: [] }, [{ ...video }]);
    expect(JSON.parse(bodies[0].get('user_tags')!)).toEqual([{ username: 'one' }, { username: 'two' }]);
    expect(bodies[1].has('user_tags')).toBe(false);
  });

  it('a single image sends user_tags with x and y', async () => {
    const { bodies, pub } = recorder();
    await pub.publish({ ...reelPost, format: 'image', user_tags: ['a'] }, [img(1)]);
    expect(JSON.parse(bodies[0].get('user_tags')!)).toEqual([{ username: 'a', x: 0.5, y: 0.5 }]);
  });

  it('a carousel sends user_tags on the first slide only, not on other slides or the parent', async () => {
    const { bodies, pub } = recorder();
    await pub.publish({ ...reelPost, format: 'carousel', user_tags: ['a', 'b'], collaborators: ['c'] }, [img(1), img(2), img(3)]);
    expect(bodies).toHaveLength(4);
    const first = JSON.parse(bodies[0].get('user_tags')!) as Array<{ username: string; x: number; y: number }>;
    expect(first.map((t) => t.username)).toEqual(['a', 'b']);
    expect(first.every((t) => typeof t.x === 'number' && typeof t.y === 'number')).toBe(true);
    expect(bodies[0].get('is_carousel_item')).toBe('true');
    expect(bodies[1].has('user_tags')).toBe(false);
    expect(bodies[2].has('user_tags')).toBe(false);
    expect(bodies[3].get('media_type')).toBe('CAROUSEL');
    expect(bodies[3].has('user_tags')).toBe(false);
  });

  const photo = { brand_id: 'b', kind: 'image' as const, storage_url: 'https://media.example.com/story.jpg', role: 'primary' as const };

  it('a video Story sends exactly its body, with mentions as usernames only when there are any', async () => {
    const { bodies, pub } = recorder();
    await pub.publish({ ...reelPost, format: 'story', user_tags: ['a', 'b'], collaborators: ['c'] }, [{ ...video }]);
    await pub.publish({ ...reelPost, format: 'story', user_tags: [] }, [{ ...video }]);
    const plain = { media_type: 'STORIES', video_url: video.storage_url, access_token: 'tok' };
    expect(Object.fromEntries(bodies[0])).toEqual({ ...plain, user_tags: '[{"username":"a"},{"username":"b"}]' });
    expect(Object.fromEntries(bodies[1])).toEqual(plain);
  });

  it('a photo Story sends exactly its body, with mentions as usernames only when there are any', async () => {
    const { bodies, pub } = recorder();
    await pub.publish({ ...reelPost, format: 'story', user_tags: ['a'], collaborators: ['c'] }, [{ ...photo }]);
    await pub.publish({ ...reelPost, format: 'story' }, [{ ...photo }]);
    const plain = { media_type: 'STORIES', image_url: photo.storage_url, access_token: 'tok' };
    expect(Object.fromEntries(bodies[0])).toEqual({ ...plain, user_tags: '[{"username":"a"}]' });
    expect(Object.fromEntries(bodies[1])).toEqual(plain);
  });

  it('Reel, image and carousel bodies are unchanged, byte for byte', async () => {
    const { bodies, pub } = recorder();
    await pub.publish({ ...reelPost, user_tags: ['a'], collaborators: ['c'] }, [{ ...video }]);
    await pub.publish({ ...reelPost, format: 'image', user_tags: ['a'] }, [img(1)]);
    await pub.publish({ ...reelPost, format: 'carousel', user_tags: ['a'] }, [img(1), img(2)]);
    const enc = encodeURIComponent;
    const url = (n: number) => enc(`https://media.example.com/${n}.jpg`);
    const at = enc('[{"username":"a","x":0.5,"y":0.5}]');
    expect(bodies.map(String)).toEqual([
      `media_type=REELS&video_url=${enc(video.storage_url)}&caption=hi&access_token=tok&collaborators=${enc('["c"]')}&user_tags=${enc('[{"username":"a"}]')}`,
      `image_url=${url(1)}&caption=hi&access_token=tok&user_tags=${at}`,
      `image_url=${url(1)}&is_carousel_item=true&access_token=tok&user_tags=${at}`,
      `image_url=${url(2)}&is_carousel_item=true&access_token=tok`,
      `media_type=CAROUSEL&children=${enc('c2,c3')}&caption=hi&access_token=tok`,
    ]);
  });

  it('says in plain words when Instagram refuses a mention on a photo or video Story', async () => {
    for (const asset of [video, photo]) {
      const { pub } = recorder({ at: 0, message: 'Invalid user_tags: the user is private' });
      await expect(pub.publish({ ...reelPost, format: 'story', user_tags: ['private.one'] }, [{ ...asset }])).rejects.toMatchObject({
        code: 'api_error',
        message: expect.stringMatching(/refused one of the tagged people.*public/),
      });
    }
  });

  it('says in plain words when Instagram refuses a tagged account', async () => {
    const { pub } = recorder({ at: 0, message: 'Invalid user_tags: the user is private' });
    await expect(pub.publish({ ...reelPost, user_tags: ['private.one'] }, [{ ...video }])).rejects.toMatchObject({
      code: 'api_error',
      message: expect.stringMatching(/refused one of the tagged people.*public/),
    });
    const other = recorder({ at: 0, message: 'bad video' });
    await expect(other.pub.publish({ ...reelPost, user_tags: ['a'] }, [{ ...video }])).rejects.toMatchObject({ message: expect.stringMatching(/bad video.*tagged people are public/) });
    const none = recorder({ at: 0, message: 'bad video' });
    await expect(none.pub.publish({ ...reelPost }, [{ ...video }])).rejects.toMatchObject({ message: 'Instagram container creation failed: bad video' });
  });
});
