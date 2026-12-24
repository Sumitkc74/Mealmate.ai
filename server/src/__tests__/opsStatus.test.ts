// SSRF guard resolves hostnames before fetching; tests must not depend
// on real DNS. Every host resolves to a public address here — the
// guard's private-address blocking is covered in ssrfGuard.test.ts.
jest.mock('node:dns/promises', () => ({
  lookup: jest.fn(async () => [{ address: '93.184.216.34', family: 4 }]),
}));
import request from 'supertest';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { env } from '../config/env';
import { User } from '../models/User';
import { Recipe } from '../models/Recipe';
import { DeletionRequest } from '../models/DeletionRequest';
import { tokenFromCookie } from '../test/auth';
import { ragIndex } from '../services/aiClient';
import { repairLegacyRecipeImages, normalizePollinationsImageUrls } from '../services/imageRepair';
import {
  pauseDeletionWorker,
  resumeDeletionWorker,
} from '../services/accountDeletion';
import { OpsRunReport } from '../models/OpsRunReport';
import { retryFailedRagSync, syncRecipesToRag } from '../services/ragSync';

// The AI service is mocked at the aiClient module level: the RAG sync
// calls ragIndex, and a real call would retry for ~25s against a dead
// service. Everything else stays real.
jest.mock('../services/aiClient', () => ({
  ...jest.requireActual('../services/aiClient'),
  ragIndex: jest.fn(),
}));

const mockedRagIndex = ragIndex as unknown as jest.Mock;

const app = createApp();

const admin = { name: 'Admin', email: 'admin@example.com', password: 'adminpass123', role: 'admin' as const };
const regular = { name: 'Regular', email: 'regular@example.com', password: 'regularpass123' };

beforeAll(async () => {
  await connectReplicaSetDB();
});

beforeEach(async () => {
  await User.create(admin);
  await User.create(regular);
});

afterEach(async () => {
  await clearDB();
  env.BACKUP_TOKEN = undefined;
  mockedRagIndex.mockReset();
  jest.restoreAllMocks();
});

afterAll(async () => {
  await disconnectReplicaSetDB();
});

async function loginCookie(email: string, password: string): Promise<string> {
  const res = await request(app).post('/api/auth/login').send({ email, password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

async function adminCookie(): Promise<string> {
  return loginCookie(admin.email, admin.password);
}

async function seedRecipe(title: string, imageUrl: string) {
  return Recipe.create({
    title,
    ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }],
    instructions: ['Boil.'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    imageUrl,
    createdBy: (await User.findOne({ email: regular.email }))!._id,
  });
}

describe('GET /api/admin/ops-status', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).get('/api/admin/ops-status');
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app).get('/api/admin/ops-status').set('Cookie', cookie);
    expect(res.status).toBe(403);
  });

  it('shows every job as never run before any run', async () => {
    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/ops-status').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.status.ragSync).toEqual({ lastRun: null });
    expect(res.body.status.imageRepair).toEqual({ lastRun: null });
    expect(res.body.status.deletionSweep).toEqual({ lastRun: null });
    expect(res.body.status.linkCheck).toEqual({
      lastRun: null,
      href: '/admin/link-health',
    });
    expect(res.body.status.reverify).toEqual({
      lastRun: null,
      href: '/admin/recipe-review',
    });
  });

  it('shows the recorded RAG sync run after a run-now', async () => {
    await seedRecipe('Ops Soup', 'https://example.com/ops-soup.jpg');
    mockedRagIndex.mockResolvedValue({ success: true, indexed: 1 });
    const cookie = await adminCookie();
    const run = await request(app)
      .post('/api/admin/ops/run-rag-sync')
      .set('Cookie', cookie)
      .send({});
    expect(run.status).toBe(200);
    // Full replace, not upsert: deleted recipes must leave the index.
    expect(mockedRagIndex).toHaveBeenCalledWith(
      [expect.objectContaining({ title: 'Ops Soup' })],
      false
    );
    expect(run.body.summary).toMatchObject({
      outcome: 'ok',
      synced: 1,
      skipped: 0,
      failed: 0,
    });
    expect(typeof run.body.summary.ranAt).toBe('string');

    const res = await request(app).get('/api/admin/ops-status').set('Cookie', cookie);
    expect(res.body.status.ragSync.lastRun).toMatchObject({
      outcome: 'ok',
      synced: 1,
      skipped: 0,
      failed: 0,
    });
    expect(typeof res.body.status.ragSync.lastRun.ranAt).toBe('string');
  });

  it('shows the recorded deletion sweep after a run-now', async () => {
    const user = await User.findOne({ email: regular.email });
    await DeletionRequest.create({
      user: user!._id,
      deleteRecipes: false,
      status: 'scheduled',
      deleteAt: new Date(Date.now() - 1000),
    });
    const cookie = await adminCookie();
    const run = await request(app)
      .post('/api/admin/ops/run-deletion-sweep')
      .set('Cookie', cookie)
      .send({});
    expect(run.status).toBe(200);
    expect(run.body.summary).toMatchObject({
      outcome: 'ok',
      due: 1,
      claimed: 1,
      deleted: 1,
      failed: 0,
    });
    expect(await User.findById(user!._id)).toBeNull();

    const res = await request(app).get('/api/admin/ops-status').set('Cookie', cookie);
    expect(res.body.status.deletionSweep.lastRun).toMatchObject({
      outcome: 'ok',
      due: 1,
      claimed: 1,
      deleted: 1,
      failed: 0,
    });
  });

  it('shows the merged image-repair row after both boot passes run', async () => {
    await seedRecipe(
      'Legacy Soup',
      '/static/recipe-images/7cef9ed1c496220b74550505.jpg'
    );
    await seedRecipe(
      'Good Soup',
      'https://image.pollinations.ai/prompt/Good%20Soup?width=600&height=400&nologo=true&seed=123'
    );
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => ({ ok: true, status: 200 }) as Response);

    const repair = await repairLegacyRecipeImages();
    expect(repair).toEqual({ checked: 1, repaired: 1, skipped: 0 });
    const normalize = await normalizePollinationsImageUrls();
    expect(normalize).toEqual({ checked: 1, normalized: 1, stillBroken: 0 });
    fetchSpy.mockRestore();

    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/ops-status').set('Cookie', cookie);
    expect(res.body.status.imageRepair.lastRun).toMatchObject({
      outcome: 'ok',
      legacyChecked: 1,
      repaired: 1,
      skipped: 0,
      normalizeChecked: 1,
      normalized: 1,
      stillBroken: 0,
    });
  });

  it('marks the image-repair row partial while a bare URL still does not load', async () => {
    await seedRecipe(
      'Bad Soup',
      'https://image.pollinations.ai/prompt/Bad%20Soup?width=600&height=400&nologo=true&seed=456'
    );
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async () => ({ ok: false, status: 402 }) as Response);
    const normalize = await normalizePollinationsImageUrls();
    expect(normalize).toEqual({ checked: 1, normalized: 0, stillBroken: 1 });
    fetchSpy.mockRestore();

    const cookie = await adminCookie();
    const res = await request(app).get('/api/admin/ops-status').set('Cookie', cookie);
    expect(res.body.status.imageRepair.lastRun).toMatchObject({
      outcome: 'partial',
      normalizeChecked: 1,
      normalized: 0,
      stillBroken: 1,
    });
  });
});

describe('POST /api/admin/ops/run-rag-sync', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post('/api/admin/ops/run-rag-sync').send({});
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/admin/ops/run-rag-sync')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(403);
  });

  it('syncs an empty set when the library is empty so deletions clear the index', async () => {
    mockedRagIndex.mockResolvedValue({ success: true, indexed: 0 });
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/ops/run-rag-sync')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.summary).toMatchObject({
      outcome: 'ok',
      synced: 0,
      skipped: 0,
      failed: 0,
    });
    expect(mockedRagIndex).toHaveBeenCalledWith([], false);
  });

  it('treats HTTP 200 success:false as a failed sync and retries', async () => {
    mockedRagIndex.mockResolvedValue({ success: false, indexed: 0 });
    const cookie = await adminCookie();
    // Five attempts, 5s apart: ~20s of retries.
    const res = await request(app)
      .post('/api/admin/ops/run-rag-sync')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({
      outcome: 'failed',
      synced: 0,
      skipped: 0,
      failed: 1,
    });
    expect(mockedRagIndex).toHaveBeenCalledTimes(5);
  }, 30000);

  it('records a failed run when every retry fails', async () => {
    await seedRecipe('Ops Soup', 'https://example.com/ops-soup.jpg');
    mockedRagIndex.mockRejectedValue(new Error('AI service down'));
    const cookie = await adminCookie();
    // Five attempts, 5s apart: ~20s of retries.
    const res = await request(app)
      .post('/api/admin/ops/run-rag-sync')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({
      outcome: 'failed',
      synced: 0,
      skipped: 0,
      failed: 1,
    });
    expect(mockedRagIndex).toHaveBeenCalledTimes(5);
  }, 30000);
});

describe('syncRecipesToRag coordinator', () => {
  it('serializes overlapping triggers, coalesces pending, and publishes a fresh snapshot last', async () => {
    const doomed = await seedRecipe('Doomed Soup', 'https://example.com/doomed.jpg');
    let active = 0;
    let maxActive = 0;
    let releaseFirst!: (v: { success: boolean; indexed: number }) => void;
    mockedRagIndex.mockImplementation((payload: unknown[]) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      const done = (v: { success: boolean; indexed: number }) => {
        active -= 1;
        return v;
      };
      if (mockedRagIndex.mock.calls.length === 1) {
        return new Promise((res) => {
          releaseFirst = (v) => res(done(v));
        });
      }
      return Promise.resolve(done({ success: true, indexed: payload.length }));
    });

    const first = syncRecipesToRag();
    for (let i = 0; i < 100 && mockedRagIndex.mock.calls.length === 0; i++) {
      await new Promise((res) => setTimeout(res, 10));
    }
    expect(mockedRagIndex).toHaveBeenCalledTimes(1);
    expect(mockedRagIndex.mock.calls[0][0]).toEqual([
      expect.objectContaining({ title: 'Doomed Soup' }),
    ]);

    // The recipe is deleted while the first (pre-deletion) snapshot is
    // still publishing; two more triggers arrive during that run.
    await Recipe.findByIdAndDelete(doomed._id);
    const second = syncRecipesToRag();
    const third = syncRecipesToRag();
    // Neither starts a concurrent publish.
    await new Promise((res) => setTimeout(res, 50));
    expect(mockedRagIndex).toHaveBeenCalledTimes(1);

    releaseFirst({ success: true, indexed: 1 });
    const summaries = await Promise.all([first, second, third]);

    // Pending triggers coalesced into exactly one follow-up run, whose
    // fresh snapshot no longer contains the deleted recipe, and every
    // caller resolves with that final run's summary.
    expect(mockedRagIndex).toHaveBeenCalledTimes(2);
    expect(mockedRagIndex.mock.calls[1][0]).toEqual([]);
    expect(maxActive).toBe(1);
    for (const summary of summaries) {
      expect(summary).toMatchObject({ outcome: 'ok', synced: 0, failed: 0 });
    }
    const doc = await OpsRunReport.findOne({ key: 'rag-sync' }).lean();
    expect(doc).toMatchObject({ outcome: 'ok', synced: 0, failed: 0 });

    // The coordinator is reusable after draining.
    await syncRecipesToRag();
    expect(mockedRagIndex).toHaveBeenCalledTimes(3);
  });
});

describe('retryFailedRagSync', () => {
  async function seedLastRun(outcome: 'ok' | 'failed') {
    await OpsRunReport.create({
      key: 'rag-sync',
      lastRanAt: new Date(),
      outcome,
      synced: outcome === 'ok' ? 1 : 0,
      failed: outcome === 'failed' ? 1 : 0,
    });
  }

  it('re-runs the sync when the last recorded outcome is failed', async () => {
    await seedRecipe('Ops Soup', 'https://example.com/ops-soup.jpg');
    await seedLastRun('failed');
    mockedRagIndex.mockResolvedValue({ success: true, indexed: 1 });
    const summary = await retryFailedRagSync();
    expect(summary).toMatchObject({ outcome: 'ok', synced: 1, failed: 0 });
    expect(mockedRagIndex).toHaveBeenCalledTimes(1);
    const doc = await OpsRunReport.findOne({ key: 'rag-sync' }).lean();
    expect(doc?.outcome).toBe('ok');
  });

  it('does not retry when the last recorded outcome is ok', async () => {
    await seedLastRun('ok');
    const summary = await retryFailedRagSync();
    expect(summary).toBeNull();
    expect(mockedRagIndex).not.toHaveBeenCalled();
  });

  it('does not retry before any sync has run', async () => {
    const summary = await retryFailedRagSync();
    expect(summary).toBeNull();
    expect(mockedRagIndex).not.toHaveBeenCalled();
  });

  it('guards against overlapping retries', async () => {
    await seedLastRun('failed');
    let release!: (v: { success: boolean; indexed: number }) => void;
    mockedRagIndex.mockImplementation(
      () => new Promise((res) => { release = res; })
    );
    const first = retryFailedRagSync();
    // Wait until the first retry is inside the (hanging) AI call.
    for (let i = 0; i < 100 && mockedRagIndex.mock.calls.length === 0; i++) {
      await new Promise((res) => setTimeout(res, 10));
    }
    expect(mockedRagIndex).toHaveBeenCalledTimes(1);
    await expect(retryFailedRagSync()).resolves.toBeNull();
    expect(mockedRagIndex).toHaveBeenCalledTimes(1);
    release({ success: true, indexed: 0 });
    await expect(first).resolves.toMatchObject({ outcome: 'ok' });
  });
});

describe('POST /api/admin/ops/run-deletion-sweep', () => {
  it('rejects unauthenticated requests with 401', async () => {
    const res = await request(app).post('/api/admin/ops/run-deletion-sweep').send({});
    expect(res.status).toBe(401);
  });

  it('rejects a non-admin session with 403', async () => {
    const cookie = await loginCookie(regular.email, regular.password);
    const res = await request(app)
      .post('/api/admin/ops/run-deletion-sweep')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(403);
  });

  it('is a no-op with a clean summary when nothing is due', async () => {
    const cookie = await adminCookie();
    const res = await request(app)
      .post('/api/admin/ops/run-deletion-sweep')
      .set('Cookie', cookie)
      .send({});
    expect(res.status).toBe(200);
    expect(res.body.summary).toMatchObject({
      outcome: 'ok',
      due: 0,
      claimed: 0,
      deleted: 0,
      failed: 0,
    });
  });

  it('refuses with 409 while the worker is paused for a restore', async () => {
    pauseDeletionWorker();
    try {
      const cookie = await adminCookie();
      const res = await request(app)
        .post('/api/admin/ops/run-deletion-sweep')
        .set('Cookie', cookie)
        .send({});
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/paused while a backup is being restored/);
    } finally {
      resumeDeletionWorker();
    }
  });
});
