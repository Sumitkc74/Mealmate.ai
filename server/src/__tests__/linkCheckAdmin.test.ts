// SSRF guard resolves hostnames before fetching; tests must not depend
// on real DNS. Every host resolves to a public address here — the
// guard's private-address blocking is covered in ssrfGuard.test.ts.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));
import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { LinkCheckReport } from '../models/LinkCheckReport';
import { sendLinkCheckAlert } from '../services/mailer';

jest.mock('../services/mailer', () => ({
  isMailConfigured: jest.fn(),
  sendPasswordResetEmail: jest.fn(),
  sendDeletionScheduledToAccountOwner: jest.fn(),
  sendDeletionScheduledToAdmin: jest.fn(),
  sendDeletionRecoveredToAccountOwner: jest.fn(),
  sendDeletionRecoveredToAdmin: jest.fn(),
  sendLinkCheckAlert: jest.fn(),
  frontendBaseUrl: jest.fn(() => 'http://localhost:3000'),
  ownerInbox: jest.fn(() => 'owner@example.com'),
}));

const mockedAlertMail = sendLinkCheckAlert as jest.Mock;

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

beforeAll(async () => {
  await connectInMemoryDB();
  await LinkCheckReport.syncIndexes();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
  mockedAlertMail.mockReset();
});

afterEach(async () => {
  await clearDB();
  jest.restoreAllMocks();
});

afterAll(async () => {
  await disconnectInMemoryDB();
});

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

async function regularCookie(): Promise<string> {
  return loginCookie(regular.email, regular.password);
}

describe('GET /api/admin/link-check', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/link-check');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await regularCookie();
    const res = await request(app)
      .get('/api/admin/link-check')
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns an empty report before the first run', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .get('/api/admin/link-check')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.report).toEqual({ lastCheckedAt: null, items: [] });
  });

  it('returns the stored report after a run', async () => {
    await LinkCheckReport.create({
      key: 'link-check',
      lastCheckedAt: new Date('2026-11-29T12:00:00.000Z'),
      items: [
        {
          kind: 'recipe-image',
          label: 'Gone Soup',
          url: 'https://example.com/gone.jpg',
          status: 404,
          ok: false,
        },
      ],
      previousBrokenUrls: ['https://example.com/gone.jpg'],
    });
    const cookie = await adminCookie();
    const res = await request(app)
      .get('/api/admin/link-check')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.report.lastCheckedAt).toBe('2026-11-29T12:00:00.000Z');
    expect(res.body.report.items).toHaveLength(1);
    expect(res.body.report.items[0]).toMatchObject({
      label: 'Gone Soup',
      status: 404,
      ok: false,
    });
  });
});

describe('POST /api/admin/link-check/run', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post('/api/admin/link-check/run');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await regularCookie();
    const res = await request(app)
      .post('/api/admin/link-check/run')
      .set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('starts a run without blocking, and the report lands after', async () => {
    // Hold every fetch until the test releases it: the endpoint must
    // answer immediately, not after the ~30-60s run.
    let release!: (value: { ok: boolean; status: number }) => void;
    const gate = new Promise<{ ok: boolean; status: number }>((resolve) => {
      release = resolve;
    });
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => gate as unknown as Promise<Response>);

    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/link-check/run')
      .set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.started).toBe(true);
    expect(res.body.report).toEqual({ lastCheckedAt: null, items: [] });

    // The run is still waiting on its fetches — release them, then the
    // stored report appears on the next GET (polled: the background run
    // finishes on its own time).
    release({ ok: true, status: 200 });
    let after: request.Response | undefined;
    for (let i = 0; i < 20; i++) {
      after = await request(app)
        .get('/api/admin/link-check')
        .set('Cookie', cookie);
      if (after.body.report.lastCheckedAt) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(after?.status).toBe(200);
    expect(after?.body.report.lastCheckedAt).not.toBeNull();
    expect(after?.body.report.items.length).toBeGreaterThan(0);
    fetchSpy.mockRestore();
  });
});
