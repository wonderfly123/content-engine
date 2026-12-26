import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getPublisher, __resetPublishers } from '../index';
import { TikTokPublisher } from '../tiktok';
import { chunkPlan, TIKTOK_CHUNK_BYTES } from '../tiktok-api';
import { EMPTY_TIKTOK_FORM, tiktokFormResult, tiktokOptionsSchema, type TikTokCreator, type TikTokPostOptions } from '../tiktok-options';
import { PublisherError, type Asset, type ChannelConnection, type Post } from '../types';

beforeEach(() => {
  vi.stubEnv('TIKTOK_CLIENT_KEY', 'key');
  vi.stubEnv('TIKTOK_CLIENT_SECRET', 'secret');
  vi.stubEnv('TIKTOK_VERIFIED_URL_PREFIX', '');
  __resetPublishers();
});
afterEach(() => {
  vi.unstubAllEnvs();
  __resetPublishers();
});

const options: TikTokPostOptions = { privacy: 'SELF_ONLY', allowComment: true, allowDuet: false, allowStitch: true, yourBrand: true, brandedContent: false };
const post: Post = { brand_id: 'b', channel: 'tiktok', format: 'reel', caption: 'hi #there', thumb_offset_ms: 1500, tiktok: options };
const video: Asset = { brand_id: 'b', kind: 'video', storage_url: 'https://media.example.com/cut.mp4', role: 'primary', duration_sec: 30, mime_type: 'video/mp4' };
const connection: ChannelConnection = { brand_id: 'b', channel: 'tiktok', external_account_id: 'open-1', access_token: 'tok', status: 'connected', meta_json: { username: 'coco' } };
const creatorData = { creator_username: 'coco', creator_nickname: 'Coco', privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], comment_disabled: false, duet_disabled: false, stitch_disabled: true, max_video_post_duration_sec: 600 };
const ok = (data: unknown) => new Response(JSON.stringify({ data, error: { code: 'ok', message: '', log_id: 'l' } }), { status: 200 });
const refused = (code: string, status = 200) => new Response(JSON.stringify({ data: {}, error: { code, message: 'no', log_id: 'l' } }), { status });

interface Call { url: string; method: string; headers: Headers; body: BodyInit | null | undefined }

/** TikTok and the video's host, with a file of `size` bytes. `answer` can replace any response. */
function world(size: number, answer: (c: Call) => Response | Error | undefined = () => undefined) {
  const calls: Call[] = [];
  const http = async (input: string | URL, init?: RequestInit): Promise<Response> => {
    const c: Call = { url: String(input), method: init?.method ?? 'GET', headers: new Headers(init?.headers), body: init?.body };
    calls.push(c);
    const given = answer(c);
    if (given instanceof Error) throw given;
    if (given) return given;
    if (c.url.endsWith('/creator_info/query/')) return ok(creatorData);
    if (c.url.endsWith('/video/init/')) return ok({ publish_id: 'v_pub.1', upload_url: 'https://upload.example.com/v?id=1' });
    if (c.url === video.storage_url) {
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec(c.headers.get('range') ?? '')!;
      return new Response(new Uint8Array(Number(b) - Number(a) + 1), { status: 206, headers: { 'content-range': `bytes ${a}-${b}/${size}` } });
    }
    if (c.url.startsWith('https://upload.example.com')) {
      const [, last, total] = /-(\d+)\/(\d+)$/.exec(c.headers.get('content-range') ?? '')!;
      return new Response(null, { status: Number(last) + 1 === Number(total) ? 201 : 206 });
    }
    throw new Error(`unexpected ${c.url}`);
  };
  const loadConnection = vi.fn(async () => ({ ...connection }));
  const to = (part: string) => calls.filter((c) => c.url.includes(part));
  return { calls, to, loadConnection, pub: new TikTokPublisher({ httpClient: http, loadConnection }) };
}

describe('TikTokPublisher', () => {
  it('throws when the TikTok env vars are missing', () => {
    vi.stubEnv('TIKTOK_CLIENT_SECRET', '');
    expect(() => new TikTokPublisher()).toThrowError(PublisherError);
  });

  it('is what getPublisher gives for tiktok', () => {
    expect(getPublisher('tiktok')).toBeInstanceOf(TikTokPublisher);
  });

  it('asks for the creator info, opens the post, saves its id, then uploads', async () => {
    const w = world(1000);
    const uploadsWhenSaved: number[] = [];
    const onContainer = vi.fn(async () => { uploadsWhenSaved.push(w.to('upload.example.com').length); });
    const result = await w.pub.publish(post, [video], { onContainer });

    expect(result).toEqual({ externalId: '', url: '', pending: true, containerId: 'v_pub.1' });
    expect(onContainer).toHaveBeenCalledWith('v_pub.1');
    expect(uploadsWhenSaved).toEqual([0]);
    expect(w.calls[0].url).toMatch(/creator_info\/query\/$/);
    const init = w.to('/video/init/')[0];
    expect(init.headers.get('authorization')).toBe('Bearer tok');
    expect(JSON.parse(String(init.body))).toEqual({
      // Stitch was allowed by the person but is off in the account's own settings.
      post_info: { title: 'hi #there', privacy_level: 'SELF_ONLY', disable_comment: false, disable_duet: true, disable_stitch: true, brand_content_toggle: false, brand_organic_toggle: true, video_cover_timestamp_ms: 1500 },
      source_info: { source: 'FILE_UPLOAD', video_size: 1000, chunk_size: 1000, total_chunk_count: 1 },
    });
    const put = w.to('upload.example.com')[0];
    expect(put.method).toBe('PUT');
    expect(put.headers.get('content-range')).toBe('bytes 0-999/1000');
    expect(put.headers.get('content-type')).toBe('video/mp4');
    expect(put.headers.get('authorization')).toBeNull();
  });

  it('sends a large file in order, the last chunk carrying the remainder', async () => {
    const size = TIKTOK_CHUNK_BYTES * 2 + 10;
    const w = world(size);
    await w.pub.publish(post, [video]);
    expect(w.to('upload.example.com').map((c) => c.headers.get('content-range'))).toEqual([
      `bytes 0-${TIKTOK_CHUNK_BYTES - 1}/${size}`,
      `bytes ${TIKTOK_CHUNK_BYTES}-${size - 1}/${size}`,
    ]);
  });

  it('lets TikTok pull a video that sits under the verified prefix', async () => {
    vi.stubEnv('TIKTOK_VERIFIED_URL_PREFIX', 'https://media.example.com/');
    const w = world(1000);
    await w.pub.publish(post, [video]);
    expect(JSON.parse(String(w.to('/video/init/')[0].body)).source_info).toEqual({ source: 'PULL_FROM_URL', video_url: video.storage_url });
    expect(w.to('upload.example.com')).toHaveLength(0);
  });

  it.each([
    ['the answer is lost', new Error('socket hang up'), 'unconfirmed'],
    ['TikTok has a server error', new Response('oops', { status: 502 }), 'unconfirmed'],
    ['TikTok refuses it', refused('url_ownership_unverified', 403), 'api_error'],
  ])('a pull when %s ends as %s', async (_name, answer, code) => {
    vi.stubEnv('TIKTOK_VERIFIED_URL_PREFIX', 'https://media.example.com/');
    const w = world(1000, (c) => (c.url.endsWith('/video/init/') ? answer : undefined));
    await expect(w.pub.publish(post, [video])).rejects.toMatchObject({ code });
  });

  it('a pull whose id could not be saved is unconfirmed; an upload is not, as nothing was sent', async () => {
    const onContainer = async () => { throw new Error('db down'); };
    const upload = world(1000);
    await expect(upload.pub.publish(post, [video], { onContainer })).rejects.toThrow('db down');
    expect(upload.to('upload.example.com')).toHaveLength(0);
    vi.stubEnv('TIKTOK_VERIFIED_URL_PREFIX', 'https://media.example.com/');
    await expect(world(1000).pub.publish(post, [video], { onContainer })).rejects.toMatchObject({ code: 'unconfirmed' });
  });

  it.each([
    ['a visibility the account does not have', { ...post, tiktok: { ...options, privacy: 'FOLLOWER_OF_CREATOR' as const } }, video, /no longer allows/],
    ['a video longer than the account may post', post, { ...video, duration_sec: 700 }, /up to 600 seconds/],
    ['a post with no TikTok choices', { ...post, tiktok: null }, video, /no TikTok choices/],
    ['a picture', { ...post, format: 'image' as const }, { ...video, kind: 'image' as const }, /Only a video/],
  ])('refuses %s before opening a post', async (_name, p, asset, message) => {
    const w = world(1000);
    await expect(w.pub.publish(p, [asset])).rejects.toThrow(message);
    expect(w.to('/video/init/')).toHaveLength(0);
  });

  it('says in plain words that an unaudited app cannot post publicly', async () => {
    const w = world(1000, (c) => (c.url.endsWith('/video/init/') ? refused('unaudited_client_can_only_post_to_private_accounts', 403) : undefined));
    await expect(w.pub.publish(post, [video])).rejects.toThrow(/has not approved Nekter for public posting/);
  });

  it('treats an error code in a 200 answer as an error', async () => {
    const w = world(1000, (c) => (c.url.endsWith('/creator_info/query/') ? refused('spam_risk_too_many_posts') : undefined));
    await expect(w.pub.publish(post, [video])).rejects.toThrow(/daily limit/);
  });

  it('renews a token TikTok refuses, once', async () => {
    let first = true;
    const w = world(1000, (c) => {
      if (!c.url.endsWith('/creator_info/query/') || !first) return undefined;
      first = false;
      return refused('access_token_invalid', 401);
    });
    await w.pub.publish(post, [video]);
    expect(w.loadConnection).toHaveBeenLastCalledWith('b', { force: true });
  });

  it('refuses an ended connection as token_expired', async () => {
    const w = world(1000);
    w.loadConnection.mockResolvedValue({ ...connection, status: 'expired' });
    await expect(w.pub.publish(post, [video])).rejects.toMatchObject({ code: 'token_expired' });
  });

  it.each([['a lost answer', new Error('socket hang up')], ['a server error', new Response(null, { status: 502 })]])('leaves %s to the last chunk for the status check, so it never posts twice', async (_name, answer) => {
    const w = world(1000, (c) => (c.method === 'PUT' ? answer : undefined));
    await expect(w.pub.publish(post, [video])).resolves.toMatchObject({ pending: true, containerId: 'v_pub.1' });
  });

  it('fails when an earlier chunk is not taken', async () => {
    const w = world(TIKTOK_CHUNK_BYTES * 2, (c) => (c.method === 'PUT' ? new Response(null, { status: 502 }) : undefined));
    await expect(w.pub.publish(post, [video])).rejects.toThrow(/part 1 of 2/);
  });
});

describe('TikTokPublisher.checkPublish', () => {
  const check = (body: string) => world(1, (c) => (c.url.endsWith('/status/fetch/') ? new Response(body) : undefined)).pub.checkPublish('b', 'v_pub.1');
  const data = (d: string) => `{"data":${d},"error":{"code":"ok","message":"","log_id":"l"}}`;

  it('keeps every digit of a 64-bit post id', async () => {
    expect(await check(data('{"status":"PUBLISH_COMPLETE","publicaly_available_post_id":[7512345678901234567]}'))).toEqual({
      state: 'published', externalId: '7512345678901234567', url: 'https://www.tiktok.com/@coco/video/7512345678901234567',
    });
  });
  it('renews a token TikTok refuses, once', async () => {
    let first = true;
    const w = world(1, (c) => {
      if (!c.url.endsWith('/status/fetch/')) return undefined;
      if (!first) return ok({ status: 'PROCESSING_DOWNLOAD' });
      first = false;
      return refused('access_token_invalid', 401);
    });
    expect(await w.pub.checkPublish('b', 'v_pub.1')).toEqual({ state: 'processing' });
    expect(w.loadConnection).toHaveBeenLastCalledWith('b', { force: true });
  });
  it('is published with the profile link when TikTok gives no public id', async () => {
    expect(await check(data('{"status":"PUBLISH_COMPLETE"}'))).toEqual({ state: 'published', externalId: '', url: 'https://www.tiktok.com/@coco' });
  });
  it.each([['internal', true], ['spam_risk', false]])('a %s failure: retry %s', async (reason, retry) => {
    expect(await check(data(`{"status":"FAILED","fail_reason":"${reason}"}`))).toMatchObject({ state: 'failed', retry });
  });
  it.each([['PROCESSING_UPLOAD', 'uploading'], ['PROCESSING_DOWNLOAD', 'processing']])('%s is %s', async (status, state) => {
    expect(await check(data(`{"status":"${status}"}`))).toEqual({ state });
  });
});

describe('chunkPlan', () => {
  const MB = 1024 * 1024;
  it.each([1, 4 * MB, 32 * MB, 63 * MB, 64 * MB, 65 * MB, 500 * MB + 7])('covers %i bytes within TikTok limits', (size) => {
    const { chunkSize, ranges } = chunkPlan(size);
    expect(ranges.length).toBe(Math.max(1, Math.floor(size / chunkSize)));
    expect(ranges[0].first).toBe(0);
    expect(ranges.at(-1)!.last).toBe(size - 1);
    ranges.forEach((r, i) => { if (i) expect(r.first).toBe(ranges[i - 1].last + 1); });
    expect(chunkSize).toBeLessThanOrEqual(64 * MB);
    expect(ranges.at(-1)!.last - ranges.at(-1)!.first + 1).toBeLessThanOrEqual(128 * MB);
  });
});

describe('TikTok choices', () => {
  const creator: TikTokCreator = { username: 'coco', nickname: 'Coco', privacyOptions: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'], commentDisabled: true, duetDisabled: false, stitchDisabled: false, maxSeconds: 60 };
  it('starts with nobody chosen and everything off', () => {
    expect(EMPTY_TIKTOK_FORM).toEqual({ privacy: '', allowComment: false, allowDuet: false, allowStitch: false, promotes: false, yourBrand: false, brandedContent: false });
    expect(tiktokFormResult(EMPTY_TIKTOK_FORM, creator, 30)).toMatchObject({ ok: false });
  });
  it('needs a kind of promotion once the switch is on', () => {
    expect(tiktokFormResult({ ...EMPTY_TIKTOK_FORM, privacy: 'SELF_ONLY', promotes: true }, creator, 30)).toMatchObject({ ok: false });
  });
  it('refuses a private paid partnership', () => {
    expect(tiktokFormResult({ ...EMPTY_TIKTOK_FORM, privacy: 'SELF_ONLY', promotes: true, brandedContent: true }, creator, 30)).toMatchObject({ ok: false });
    expect(tiktokOptionsSchema.safeParse({ ...options, brandedContent: true }).success).toBe(false);
  });
  it('refuses a video too long for the account', () => {
    expect(tiktokFormResult({ ...EMPTY_TIKTOK_FORM, privacy: 'SELF_ONLY' }, creator, 61)).toMatchObject({ ok: false });
  });
  it('sends what was chosen, without what the account has off', () => {
    expect(tiktokFormResult({ ...EMPTY_TIKTOK_FORM, privacy: 'PUBLIC_TO_EVERYONE', allowComment: true, allowDuet: true }, creator, 30)).toEqual({
      ok: true, options: { privacy: 'PUBLIC_TO_EVERYONE', allowComment: false, allowDuet: true, allowStitch: false, yourBrand: false, brandedContent: false },
    });
  });
});
