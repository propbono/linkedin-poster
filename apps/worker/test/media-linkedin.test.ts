import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { Env } from '../src/env';
import {
  publishImagePost,
  loadImageBinary,
  MediaError,
  MAX_IMAGE_BYTES,
  imageKey,
} from '../src/media';
import { registerImageUpload, uploadImageBinary, createUgcPost } from '../src/linkedin';
import {
  OWNER,
  TOKEN,
  UPLOAD_URL,
  ASSET_URN,
  SHARE_URN,
  PNG_BYTES,
  stubFetch,
  jsonResponse,
  shareResponse,
} from './support/mediaFlow';

describe('linkedin client steps in isolation', () => {
  it('registerImageUpload requires the uploadUrl and asset in the response', async () => {
    stubFetch(() => jsonResponse({ value: { asset: ASSET_URN } }));
    await expect(registerImageUpload(TOKEN, OWNER)).rejects.toThrow(/no uploadUrl\/asset URN/);
  });

  it('uploadImageBinary sends a PUT with the token', async () => {
    const calls = stubFetch(() => new Response('', { status: 201 }));
    await uploadImageBinary(UPLOAD_URL, TOKEN, PNG_BYTES, 'image/png');
    expect(calls[0]!.method).toBe('PUT');
    expect(calls[0]!.headers['authorization']).toBe(`Bearer ${TOKEN}`);
  });

  it('createUgcPost sends one READY media entry per image', async () => {
    const calls = stubFetch(() => shareResponse());
    const result = await createUgcPost(TOKEN, OWNER, 'Text', null, ASSET_URN);
    const content = (
      JSON.parse(calls[0]!.body!) as { specificContent: Record<string, Record<string, unknown>> }
    ).specificContent['com.linkedin.ugc.ShareContent']!;
    expect(content['shareMediaCategory']).toBe('IMAGE');
    expect(content['media']).toEqual([{ status: 'READY', media: ASSET_URN }]);
    expect(result.urn).toBe(SHARE_URN);
  });
});
