import request from 'supertest';
import { promises as fs } from 'node:fs';
import { createApp } from '../app';
import { connectInMemoryDB, disconnectInMemoryDB } from '../test/db';
import { IMAGE_CACHE_DIR, cacheFilePathForUrl } from '../services/imageCache';

const app = createApp();

const REMOTE_URL = 'https://image.pollinations.ai/prompt/a%20bowl%20of%20soup';
const UNCACHED_URL = 'https://image.pollinations.ai/prompt/never%20cached%20soup';

describe('GET /api/recipes/image', () => {
  beforeAll(async () => {
    await connectInMemoryDB();
    await fs.mkdir(IMAGE_CACHE_DIR, { recursive: true });
  });

  afterAll(async () => {
    await disconnectInMemoryDB();
    // Remove the fixture file this suite wrote into the disk cache.
    const file = cacheFilePathForUrl(REMOTE_URL, '.jpg');
    if (file) await fs.rm(file, { force: true });
  });

  it('serves the cached file on a cache hit', async () => {
    const file = cacheFilePathForUrl(REMOTE_URL, '.jpg');
    expect(file).not.toBeNull();
    await fs.writeFile(file!, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]));

    const res = await request(app).get('/api/recipes/image').query({ src: REMOTE_URL });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/image\/jpeg/);
    expect(res.body.length).toBeGreaterThan(0);
  });

  it('302-redirects to the remote URL on a cache miss', async () => {
    const res = await request(app).get('/api/recipes/image').query({ src: UNCACHED_URL });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(UNCACHED_URL);
    expect(res.headers['cache-control']).toMatch(/no-store/);
  });

  it('rejects a host outside the allow-list', async () => {
    const res = await request(app)
      .get('/api/recipes/image')
      .query({ src: 'https://example.com/images/soup.jpg' });
    expect(res.status).toBe(400);
  });

  it('rejects a missing src', async () => {
    const res = await request(app).get('/api/recipes/image');
    expect(res.status).toBe(400);
  });

  it('rejects an invalid src', async () => {
    const res = await request(app).get('/api/recipes/image').query({ src: 'not-a-url' });
    expect(res.status).toBe(400);
  });

  it('rejects a javascript: src', async () => {
    const res = await request(app)
      .get('/api/recipes/image')
      .query({ src: 'javascript:alert(1)' });
    expect(res.status).toBe(400);
  });
});
