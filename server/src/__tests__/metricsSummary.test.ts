import request from 'supertest';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { User } from '../models/User';
import { getMetricsSummary } from '../middleware/metrics';

const app = createApp();
const admin = {
  name: 'Admin',
  email: 'admin@example.com',
  password: 'adminpass123',
  role: 'admin' as const,
};
const regular = {
  name: 'Regular',
  email: 'regular@example.com',
  password: 'regularpass123',
};

beforeAll(async () => {
  await connectInMemoryDB();
});
beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  const cookies = res.headers['set-cookie'] as unknown as string[];
  return cookies.map((c) => c.split(';')[0]).join('; ');
}

describe('GET /api/admin/metrics-summary', () => {
  it('requires an admin session (401 signed out, 403 regular user)', async () => {
    expect((await request(app).get('/api/admin/metrics-summary')).status).toBe(401);
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app).get('/api/admin/metrics-summary').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('returns request counts from the Prometheus registry for admins', async () => {
    await request(app).get('/api/health');
    const cookie = await loginCookie(admin.email, admin.password);
    const res = await request(app).get('/api/admin/metrics-summary').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.metrics.available).toBe(true);
    expect(res.body.metrics.totalRequests).toBeGreaterThan(0);
    expect(Array.isArray(res.body.metrics.slowestRoutes)).toBe(true);
  });

  it('getMetricsSummary aggregates status classes', async () => {
    const summary = await getMetricsSummary();
    const counted = Object.values(summary.byStatusClass).reduce((a, b) => a + b, 0);
    expect(counted).toBe(summary.totalRequests);
  });
});
