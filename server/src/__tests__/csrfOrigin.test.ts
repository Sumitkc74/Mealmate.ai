import request from 'supertest';
import { createApp } from '../app';
import { csrfOriginCheck } from '../middleware/csrfOrigin';
import type { Request } from 'express';

const app = createApp();
const COOKIE = 'mealmate_token=some-session-token';

describe('CSRF Origin check (SameSite=None cookie)', () => {
  it('blocks a mutating cookie request from an unconfigured origin', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', COOKIE)
      .set('Origin', 'https://evil.example.com');
    expect(res.status).toBe(403);
  });

  it('blocks via Referer when Origin is absent', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', COOKIE)
      .set('Referer', 'https://evil.example.com/attack');
    expect(res.status).toBe(403);
  });

  it('allows the configured frontend origin (CORS_ORIGIN default)', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', COOKIE)
      .set('Origin', 'http://localhost:3000');
    expect(res.status).toBe(200);
  });

  it('allows a same-origin request (Origin host equals Host)', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', COOKIE)
      .set('Host', 'api.example.com')
      .set('Origin', 'https://api.example.com');
    expect(res.status).toBe(200);
  });

  it('allows cookie requests with no Origin/Referer (non-browser clients)', async () => {
    const res = await request(app).post('/api/auth/logout').set('Cookie', COOKIE);
    expect(res.status).toBe(200);
  });

  it('allows mutating requests without the auth cookie (Bearer/API clients)', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Origin', 'https://evil.example.com');
    expect(res.status).toBe(200);
  });

  it('rejects an unparseable Origin instead of treating it as absent', async () => {
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Cookie', COOKIE)
      .set('Origin', 'null');
    expect(res.status).toBe(403);
  });

  it('does not block safe methods', () => {
    const req = {
      method: 'GET',
      cookies: { mealmate_token: 'x' },
      headers: { origin: 'https://evil.example.com' },
    } as unknown as Request;
    const next = jest.fn();
    csrfOriginCheck(req, {} as never, next);
    expect(next).toHaveBeenCalledWith();
  });
});
