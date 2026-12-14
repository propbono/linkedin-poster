import { afterEach, describe, expect, it, vi } from 'vitest';
import { imageUrlRejection, loadImageBinary, MediaError } from '../src/media';

/**
 * Defence in depth for operator-supplied image URLs (F8): only public http(s)
 * hosts may be fetched. No private/loopback/link-local target and no non-HTTP
 * scheme may reach `fetch`.
 */

const POST_ID = 'post-1';
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

function fakeBucket() {
  return {
    async get() {
      return null;
    },
    async put() {
      return {};
    },
  } as unknown as R2Bucket;
}

afterEach(() => vi.unstubAllGlobals());

describe('image URL guard', () => {
  it.each([
    'http://127.0.0.1/image.png',
    'http://localhost:8080/image.png',
    'http://foo.localhost/image.png',
    'http://10.1.2.3/image.png',
    'http://172.16.0.5/image.png',
    'http://192.168.1.10/image.png',
    'http://169.254.169.254/latest/meta-data',
    'http://100.64.0.1/image.png',
    'http://0.0.0.0/image.png',
    'http://[::1]/image.png',
    'http://[fe80::1]/image.png',
    'http://[fd00::1]/image.png',
    'http://metadata.google.internal/computeMetadata/v1/',
    'file:///etc/passwd',
    'ftp://example.com/image.png',
    'data:image/png;base64,AAAA',
  ])('rejects %s before fetching', async (url) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    expect(imageUrlRejection(url)).not.toBeNull();
    await expect(loadImageBinary({ MEDIA: fakeBucket() }, POST_ID, url)).rejects.toMatchObject({
      name: 'MediaError',
      step: 'fetch',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still fetches a public https URL', async () => {
    const url = 'https://cdn.example.com/launch.png';
    expect(imageUrlRejection(url)).toBeNull();

    const fetchSpy = vi.fn(
      async () => new Response(PNG_BYTES, { headers: { 'Content-Type': 'image/png' } }),
    );
    vi.stubGlobal('fetch', fetchSpy);

    const stored = await loadImageBinary({ MEDIA: fakeBucket() }, POST_ID, url);
    expect(fetchSpy).toHaveBeenCalledWith(url);
    expect(stored.contentType).toBe('image/png');
  });

  it('rejects malformed URLs with a clear MediaError', async () => {
    expect(() => imageUrlRejection('not a url')).not.toThrow();
    expect(imageUrlRejection('not a url')).not.toBeNull();
    await expect(
      loadImageBinary({ MEDIA: fakeBucket() }, POST_ID, 'not a url'),
    ).rejects.toBeInstanceOf(MediaError);
  });
});
