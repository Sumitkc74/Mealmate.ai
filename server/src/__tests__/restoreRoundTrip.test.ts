import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { createGzip, gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { createApp } from '../app';
import {
  connectReplicaSetDB,
  clearDB,
  disconnectReplicaSetDB,
} from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { DAYS_OF_WEEK } from '../models/MealPlan';
import { DeletionRequest } from '../models/DeletionRequest';
import { COMMUNITY_OWNER_ID } from '../models/Recipe';

const app = createApp();

const admin = {
  name: 'Admin',
  email: 'admin@example.com',
  password: 'adminpass123',
  role: 'admin' as const,
};

async function adminCookie(): Promise<string> {
  const res = await request(app)
    .post('/api/auth/login')
    .send({ email: admin.email, password: admin.password });
  expect(res.status).toBe(200);
  return `mealmate_token=${tokenFromCookie(res)}`;
}

/**
 * A backup at the LIVE scale — the counts the real export has (9 users,
 * 13 recipes, 11 deletion requests, 2 meal plans, 2 grocery lists, and
 * the singletons that exist live), not the 2-document drill size. The
 * deletion requests cover every status: scheduled (one for a live user,
 * one for a missing account), deleting, cancelled, completed, and the
 * five legacy statuses from the removed public flow.
 */
function buildLiveScaleBackup(): Record<string, unknown> {
  const now = Date.now();
  const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);
  const userIds = Array.from({ length: 9 }, () => new Types.ObjectId());
  const recipeIds = Array.from({ length: 13 }, () => new Types.ObjectId());
  const missingUserId = new Types.ObjectId();

  const users = userIds.map((id, i) => ({
    _id: id,
    name: i === 0 ? 'Round Trip' : `Live User ${i + 1}`,
    email: `liveuser${i + 1}@example.com`,
    password:
      i === 0
        ? bcrypt.hashSync('roundtrip-pass-123', 10)
        : bcrypt.hashSync(`liveuser${i + 1}pass123`, 10),
    role: i === 1 ? 'admin' : 'user',
    tokenVersion: 0,
    pantry: [],
    dietaryPreferences: [],
    allergies: [],
    dismissedHints: [],
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  }));
  const recipes = recipeIds.map((id, i) => ({
    _id: id,
    title: `Live Recipe ${i + 1}`,
    slug: `live-recipe-${i + 1}`,
    ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }],
    instructions: ['Boil.'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    imageUrl: `https://example.com/images/live-recipe-${i + 1}.jpg`,
    // The first six are community recipes, like the live library.
    createdBy: i < 6 ? COMMUNITY_OWNER_ID : userIds[i % userIds.length]!,
    ...(i === 6 ? { tags: ['needs-review'] } : {}),
    ...(i === 7 ? { aiReviewPending: true } : {}),
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  }));
  const daysFor = (dinnerRecipe: Types.ObjectId, lunchRecipe: Types.ObjectId) =>
    DAYS_OF_WEEK.map((day) => ({
      day,
      breakfast: day === 'Monday' ? recipeIds[0] : undefined,
      lunch: day === 'Tuesday' ? lunchRecipe : undefined,
      dinner: day === 'Monday' ? dinnerRecipe : undefined,
      snacks: day === 'Wednesday' ? [recipeIds[2]] : [],
    }));
  const mealplans = [
    {
      _id: new Types.ObjectId(),
      user: userIds[0]!,
      weekStartDate: new Date('2026-01-05T12:00:00.000Z'),
      days: daysFor(recipeIds[1]!, recipeIds[3]!),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userIds[1]!,
      weekStartDate: new Date('2026-01-12T12:00:00.000Z'),
      days: daysFor(recipeIds[4]!, recipeIds[5]!),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
  ];
  const grocerylists = [
    {
      _id: new Types.ObjectId(),
      user: userIds[0]!,
      mealPlan: mealplans[0]!._id,
      items: [
        {
          ingredient: 'water',
          quantity: 2,
          unit: 'cup',
          category: 'beverages',
          checked: false,
          estimatedPrice: 1.5,
          sources: [
            {
              recipe: recipeIds[0],
              title: 'Live Recipe 1',
              quantity: 1,
              unit: 'cup',
            },
          ],
        },
        {
          ingredient: 'salt',
          quantity: 1,
          unit: 'tsp',
          category: 'spices',
          checked: true,
        },
      ],
      generatedAt: new Date('2026-01-05T12:00:00.000Z'),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
    {
      _id: new Types.ObjectId(),
      user: userIds[1]!,
      mealPlan: mealplans[1]!._id,
      items: [
        {
          ingredient: 'rice',
          quantity: 500,
          unit: 'g',
          category: 'pantry',
          checked: false,
        },
      ],
      generatedAt: new Date('2026-01-12T12:00:00.000Z'),
      createdAt: twoDaysAgo,
      updatedAt: twoDaysAgo,
    },
  ];
  const requestFor = (
    user: Types.ObjectId,
    status: string,
    extra: Record<string, unknown> = {}
  ) => ({
    _id: new Types.ObjectId(),
    user,
    deleteRecipes: false,
    status,
    ...(status === 'scheduled'
      ? {
          deleteAt: new Date(
            status === 'scheduled' && String(user) === String(missingUserId)
              ? now - 1000
              : now + 30 * 24 * 60 * 60 * 1000
          ),
        }
      : {}),
    ...extra,
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  });
  const deletionrequests = [
    requestFor(userIds[0]!, 'scheduled'),
    requestFor(missingUserId, 'scheduled'),
    requestFor(userIds[1]!, 'deleting', {
      deleteAt: new Date(now - 1000),
      claimedAt: new Date(now),
    }),
    requestFor(userIds[2]!, 'cancelled'),
    requestFor(userIds[3]!, 'cancelled'),
    // Completed belongs to a missing account: a completed request for
    // a backed-up user would tombstone-suppress that user on restore.
    requestFor(missingUserId, 'completed'),
    requestFor(userIds[5]!, 'pending-confirmation'),
    requestFor(userIds[6]!, 'pending-approval'),
    requestFor(userIds[7]!, 'pending-approval'),
    requestFor(userIds[8]!, 'rejected'),
    requestFor(userIds[0]!, 'flagged'),
  ];
  const collections = {
    users,
    recipes,
    mealplans,
    grocerylists,
    deletionrequests,
    // Live counts: no deletion-settings or login-security-settings doc
    // exists yet (the defaults apply), and no suggestions or abuse
    // unblocks either — the export lists them empty.
    deletionsettings: [],
    loginsecuritysettings: [],
    linkcheckreports: [
      {
        _id: new Types.ObjectId(),
        key: 'link-check',
        lastCheckedAt: new Date('2026-11-30T12:00:00.000Z'),
        items: [
          {
            kind: 'recipe-image',
            label: 'Live Recipe 1',
            url: 'https://example.com/images/live-recipe-1.jpg',
            status: 200,
            ok: true,
          },
          {
            kind: 'external-link',
            label: 'Broken attribution',
            url: 'https://example.com/broken',
            status: 404,
            ok: false,
          },
        ],
        previousBrokenUrls: [],
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
      },
    ],
    opsrunreports: (['rag-sync', 'image-repair', 'deletion-sweep'] as const).map(
      (key) => ({
        _id: new Types.ObjectId(),
        key,
        lastRanAt: new Date('2026-11-30T12:00:00.000Z'),
        outcome: 'ok',
        synced: 0,
        skipped: 0,
        failed: 0,
        legacyChecked: 0,
        repaired: 0,
        normalizeChecked: 0,
        normalized: 0,
        stillBroken: 0,
        due: 0,
        claimed: 0,
        deleted: 0,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
      })
    ),
    reverifyrunreports: [
      {
        _id: new Types.ObjectId(),
        key: 'reverify-run',
        lastRanAt: new Date('2026-11-30T12:00:00.000Z'),
        checked: 3,
        cleared: 2,
        stillPending: 1,
        failed: 0,
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
      },
    ],
    recipesuggestions: [],
    abuseunblocks: [],
  };
  const counts: Record<string, number> = {};
  for (const [name, docs] of Object.entries(collections)) {
    counts[name] = docs.length;
  }
  // The wire format: ObjectIds and Dates as strings.
  return JSON.parse(
    JSON.stringify({
      success: true,
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      counts,
      collections,
    })
  ) as Record<string, unknown>;
}

/**
 * A backup whose JSON is really over 1 MiB: 500 recipes with long
 * instructions, at the same export shape as the live-scale fixture.
 * The restore route has a scoped 10mb JSON limit (the global limit is
 * 1mb) — this proves a full-sized export restores through the
 * supported POST path instead of failing on the body parser.
 */
const OVERSIZED_RECIPE_COUNT = 500;

function buildOversizedBackup(instructionRepeat = 100): {
  fixture: Record<string, unknown>;
  recipeCount: number;
} {
  const now = Date.now();
  const twoDaysAgo = new Date(now - 2 * 24 * 60 * 60 * 1000);
  const userId = new Types.ObjectId();
  const longStep = `Preheat the oven. ${'Stir slowly until the sauce thickens. '.repeat(instructionRepeat)}`;
  const recipes = Array.from({ length: OVERSIZED_RECIPE_COUNT }, (_, i) => ({
    _id: new Types.ObjectId(),
    title: `Oversized Recipe ${i + 1}`,
    slug: `oversized-recipe-${i + 1}`,
    ingredients: [{ name: 'water', quantity: 1, unit: 'cup' }],
    instructions: [longStep, 'Serve.'],
    prepTime: 5,
    cookTime: 10,
    servings: 2,
    imageUrl: `https://example.com/images/oversized-${i + 1}.jpg`,
    createdBy: userId,
    createdAt: twoDaysAgo,
    updatedAt: twoDaysAgo,
  }));
  const collections = {
    users: [
      {
        _id: userId,
        name: 'Big Export',
        email: 'big@example.com',
        password: bcrypt.hashSync('bigpass123', 10),
        role: 'user',
        tokenVersion: 0,
        pantry: [],
        dietaryPreferences: [],
        allergies: [],
        dismissedHints: [],
        createdAt: twoDaysAgo,
        updatedAt: twoDaysAgo,
      },
    ],
    recipes,
    mealplans: [],
    grocerylists: [],
    deletionrequests: [],
    deletionsettings: [],
    loginsecuritysettings: [],
    linkcheckreports: [],
    opsrunreports: [],
    reverifyrunreports: [],
    recipesuggestions: [],
    abuseunblocks: [],
  };
  const counts: Record<string, number> = {};
  for (const [name, docs] of Object.entries(collections)) {
    counts[name] = docs.length;
  }
  // The wire format: ObjectIds and Dates as strings.
  const fixture = JSON.parse(
    JSON.stringify({
      success: true,
      formatVersion: 1,
      exportedAt: new Date().toISOString(),
      counts,
      collections,
    })
  ) as Record<string, unknown>;
  return { fixture, recipeCount: OVERSIZED_RECIPE_COUNT };
}

const LEGACY_STATUSES = [
  'pending-confirmation',
  'pending-approval',
  'rejected',
  'flagged',
];

/**
 * What a document should look like after the restore: the backup copy,
 * except the reconcile step rewrites deletion-request statuses — a
 * scheduled request for a missing account is completed, and legacy
 * requests are cancelled — and the hold step marks imported
 * `scheduled` / `deleting` requests held for review. Also returns the
 * _ids the reconcile touched: its updateOne bumps `updatedAt` on those
 * rows too, so the comparison normalizes that field for exactly those
 * documents. (The hold uses the native driver, which does not bump
 * `updatedAt`, so held rows need no such normalization.)
 */
function expectedAfterRestore(fixture: Record<string, unknown>): {
  expected: Record<string, Record<string, unknown>[]>;
  statusChangedIds: Set<string>;
} {
  const collections = fixture.collections as Record<
    string,
    Record<string, unknown>[]
  >;
  const userIds = new Set(
    (collections.users as Record<string, unknown>[]).map((u) =>
      String(u._id)
    )
  );
  const statusChangedIds = new Set<string>();
  const expected: Record<string, Record<string, unknown>[]> = {};
  for (const [name, docs] of Object.entries(collections)) {
    expected[name] = docs.map((doc) => {
      if (name !== 'deletionrequests') return doc;
      const copy = { ...doc };
      if (LEGACY_STATUSES.includes(String(copy.status))) {
        copy.status = 'cancelled';
        statusChangedIds.add(String(copy._id));
      } else if (
        copy.status === 'scheduled' &&
        !userIds.has(String(copy.user))
      ) {
        copy.status = 'completed';
        statusChangedIds.add(String(copy._id));
      } else if (copy.status === 'scheduled' || copy.status === 'deleting') {
        // Held for an admin to release (the missing-account request
        // above is completed, not held; legacy requests are cancelled).
        // A historical claimedAt from the source database is cleared:
        // no local worker owns it, and it would block admin cancel.
        copy.heldForReview = true;
        delete copy.claimedAt;
      }
      return copy;
    });
  }
  return { expected, statusChangedIds };
}

/** Gzip `mebibytes` of one repeated byte without holding it all. */
async function gzipRepeatedByte(mebibytes: number): Promise<Buffer> {
  const gzip = createGzip();
  const chunks: Buffer[] = [];
  gzip.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    gzip.on('end', resolve);
    gzip.on('error', reject);
  });
  const chunk = Buffer.alloc(1024 * 1024, 'x');
  for (let i = 0; i < mebibytes; i += 1) {
    if (!gzip.write(chunk)) {
      await new Promise<void>((resolve) => gzip.once('drain', resolve));
    }
  }
  gzip.end();
  await done;
  return Buffer.concat(chunks);
}

/**
 * POST a raw restore body over real HTTP. Supertest JSON-stringifies
 * a Buffer when Content-Type is application/json, which would not
 * exercise the Content-Encoding: gzip path a real client sends.
 */
interface RawRestoreResponseBody {
  imported?: Record<string, number>;
  verified?: Record<
    string,
    { expected: number; landed: number; upserted: number; modified: number }
  >;
  message?: string;
}

async function postRestoreRaw(
  cookie: string,
  body: Buffer,
  headers: Record<string, string>
): Promise<{ status: number; body: RawRestoreResponseBody }> {
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}/api/admin/restore`, {
      method: 'POST',
      headers: { Cookie: cookie, ...headers },
      body: new Uint8Array(body),
    });
    return {
      status: res.status,
      body: (await res.json()) as RawRestoreResponseBody,
    };
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve()))
    );
  }
}

async function readCollection(
  name: string
): Promise<Record<string, unknown>[]> {
  const docs = await mongoose.connection
    .db!.collection(name)
    .find()
    .toArray();
  return JSON.parse(JSON.stringify(docs)) as Record<string, unknown>[];
}

function byId(docs: Record<string, unknown>[]): Record<string, unknown>[] {
  return [...docs].sort((a, b) =>
    String(a._id).localeCompare(String(b._id))
  );
}

beforeAll(async () => {
  await connectReplicaSetDB();
  await User.syncIndexes();
  await DeletionRequest.syncIndexes();
});

beforeEach(async () => {
  await User.create(admin);
});

afterEach(async () => {
  await clearDB();
});

afterAll(async () => {
  await disconnectReplicaSetDB();
});

describe('live-scale restore round-trip', () => {
  it('restores every collection document-for-document; restored users must reset passwords', async () => {
    const cookie = await adminCookie();
    const fixture = buildLiveScaleBackup();
    const { expected, statusChangedIds } = expectedAfterRestore(fixture);

    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(fixture);
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.imported).toMatchObject({
      users: 9,
      recipes: 13,
      mealplans: 2,
      grocerylists: 2,
      deletionrequests: 11,
      deletionsettings: 0,
      loginsecuritysettings: 0,
      linkcheckreports: 1,
      opsrunreports: 3,
      reverifyrunreports: 1,
      recipesuggestions: 0,
      abuseunblocks: 0,
    });
    // One scheduled request reconciled (account gone), one kept, and
    // the five legacy requests cancelled. Nothing was preserved: the
    // target database held no live requests to protect. The kept
    // scheduled request and the `deleting` one are held for an admin
    // to release.
    expect(res.body.reconciled).toEqual({
      completed: 1,
      keptScheduled: 1,
      cancelledLegacy: 5,
      preservedCancellations: 0,
      heldForReview: 2,
      tombstonesApplied: 1,
      suppressedTombstoned: 0,
    });

    // Every document equals the source document (with the reconcile
    // status rewrites above). The live admin from the test setup is
    // not part of the backup, so it is excluded from the user check.
    const fixtureUserIds = new Set(
      (
        expected.users as Record<string, unknown>[]
      ).map((u) => String(u._id))
    );
    for (const [name, expectedDocs] of Object.entries(expected)) {
      const landed = await readCollection(name);
      const scoped =
        name === 'users'
          ? landed.filter((d) => fixtureUserIds.has(String(d._id)))
          : landed;
      expect(scoped).toHaveLength(expectedDocs.length);
      // The reconcile's updateOne bumps updatedAt on the rows it
      // rewrites; those rows match the source except for that stamp,
      // which must be newer than the backup's (the reconcile touched
      // them) rather than equal to it.
      const sourceById = new Map(
        (
          (fixture.collections as Record<string, Record<string, unknown>[]>)[
            name
          ] ?? []
        ).map((d) => [String(d._id), d])
      );
      const normalized = byId(scoped).map((doc) => {
        if (name === 'users') {
          // Restored users are written with tokenVersion bumped past
          // any JWT that could exist (here backup + 1: no live copy),
          // so a restore can never revive a revoked session.
          const source = sourceById.get(String(doc._id))!;
          expect(doc.tokenVersion).toBe(Number(source.tokenVersion ?? 0) + 1);
          expect(doc.profileVersion).toBe(
            Number(source.profileVersion ?? 0) + 1
          );
          // No live copy: the backup hash is replaced with an
          // unusable value and a reset is required (credential
          // policy), so password/flag differ from the source too.
          expect(doc.passwordResetRequired).toBe(true);
          expect(String(doc.password).startsWith('$2')).toBe(false);
          // No live copy: a backup admin restores as a plain user
          // (role policy — admin is re-granted manually), so role
          // differs from the source for that account too.
          expect(doc.role).toBe('user');
          const copy = { ...doc };
          const match = byId(expectedDocs).find(
            (e) => String(e._id) === String(doc._id)
          )!;
          copy.tokenVersion = match.tokenVersion;
          copy.profileVersion = match.profileVersion;
          copy.password = match.password;
          copy.role = match.role;
          delete copy.passwordResetRequired;
          return copy;
        }
        if (name === 'recipes') {
          // Restore recomputes normalizedTitle from the title (the
          // fixture rows predate the field); here slug == slugified
          // title, so it must land equal to the slug.
          expect(doc.normalizedTitle).toBe(doc.slug);
          const copy = { ...doc };
          const match = byId(expectedDocs).find(
            (e) => String(e._id) === String(doc._id)
          )!;
          copy.normalizedTitle = match.normalizedTitle;
          return copy;
        }
        if (
          name === 'deletionrequests' &&
          statusChangedIds.has(String(doc._id))
        ) {
          const source = sourceById.get(String(doc._id))!;
          expect(
            new Date(String(doc.updatedAt)).getTime()
          ).toBeGreaterThan(new Date(String(source.updatedAt)).getTime());
          const copy = { ...doc };
          const match = byId(expectedDocs).find(
            (e) => String(e._id) === String(doc._id)
          )!;
          copy.updatedAt = match.updatedAt;
          return copy;
        }
        return doc;
      });
      expect(normalized).toEqual(byId(expectedDocs));
    }

    // Stored BSON types, not just JSON values: the comparison above
    // round-trips both sides through JSON, where an ObjectId and its
    // 24-hex string look identical. Read the raw documents and assert
    // the reference fields really are ObjectIds — a grocery list whose
    // mealPlan landed as a string would pass the comparison above and
    // still miss every later lookup by ObjectId.
    const raw = async (
      name: string
    ): Promise<Record<string, unknown>[]> =>
      (await mongoose.connection
        .db!.collection(name)
        .find()
        .toArray()) as unknown as Record<string, unknown>[];
    const rawLists = await raw('grocerylists');
    expect(rawLists).toHaveLength(2);
    for (const list of rawLists) {
      expect(list.mealPlan).toBeInstanceOf(Types.ObjectId);
      for (const item of list.items as Array<Record<string, unknown>>) {
        for (const source of (item.sources as
          | Array<Record<string, unknown>>
          | undefined) ?? []) {
          if (source.recipe !== undefined) {
            expect(source.recipe).toBeInstanceOf(Types.ObjectId);
          }
        }
      }
    }
    const rawPlans = await raw('mealplans');
    expect(rawPlans).toHaveLength(2);
    for (const plan of rawPlans) {
      expect(plan.user).toBeInstanceOf(Types.ObjectId);
      for (const day of plan.days as Array<Record<string, unknown>>) {
        for (const key of ['breakfast', 'lunch', 'dinner']) {
          if (day[key] !== undefined) {
            expect(day[key]).toBeInstanceOf(Types.ObjectId);
          }
        }
        for (const snack of (day.snacks as unknown[]) ?? []) {
          expect(snack).toBeInstanceOf(Types.ObjectId);
        }
      }
    }
    const rawUsers = await raw('users');
    for (const user of rawUsers) {
      expect(user._id).toBeInstanceOf(Types.ObjectId);
    }
    const rawRecipes = await raw('recipes');
    expect(rawRecipes).toHaveLength(13);
    for (const recipe of rawRecipes) {
      expect(recipe.createdBy).toBeInstanceOf(Types.ObjectId);
    }
    const rawRequests = await raw('deletionrequests');
    expect(rawRequests).toHaveLength(11);
    for (const req of rawRequests) {
      expect(req.user).toBeInstanceOf(Types.ObjectId);
    }

    // Clean-database credential policy: the backup-era password does
    // not sign the restored user in; a reset is required first.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'liveuser1@example.com', password: 'roundtrip-pass-123' });
    expect(login.status).toBe(401);

    // The kept scheduled request is still live for its owner, and the
    // completed one belongs to the missing account.
    const requests = await DeletionRequest.find().lean();
    expect(requests.filter((r) => r.status === 'scheduled')).toHaveLength(1);
    expect(requests.filter((r) => r.status === 'completed')).toHaveLength(2);
    expect(requests.filter((r) => r.status === 'cancelled')).toHaveLength(7);
    expect(requests.filter((r) => r.status === 'deleting')).toHaveLength(1);
  });

  it('restores a real export over 1 MiB through the supported path', async () => {
    const cookie = await adminCookie();
    const { fixture, recipeCount } = buildOversizedBackup();
    const wireSize = Buffer.byteLength(JSON.stringify(fixture));
    expect(wireSize).toBeGreaterThan(1024 * 1024);

    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(fixture);
    expect(res.status).toBe(200);
    expect(res.body.imported?.recipes).toBe(recipeCount);
    expect(res.body.verified?.recipes).toMatchObject({
      expected: recipeCount,
      landed: recipeCount,
    });

    // A sample of the documents round-tripped exactly, long text included.
    const landed = (await mongoose.connection
      .db!.collection('recipes')
      .find()
      .toArray()) as unknown as Record<string, unknown>[];
    expect(landed).toHaveLength(recipeCount);
    const sourceRecipes = (
      fixture.collections as Record<string, Record<string, unknown>[]>
    ).recipes!;
    for (const title of [
      'Oversized Recipe 1',
      `Oversized Recipe ${recipeCount}`,
    ]) {
      const landedDoc = landed.find((r) => r.title === title)!;
      const sourceDoc = sourceRecipes.find((r) => r.title === title)!;
      expect(landedDoc.instructions).toEqual(sourceDoc.instructions);
      expect(landedDoc.createdBy).toBeInstanceOf(Types.ObjectId);
    }
  });

  it('answers an authorized body over the restore limit with 413, not a generic 500', async () => {
    const cookie = await adminCookie();
    const oversized = `{"collections":{},"padding":"${'x'.repeat(51 * 1024 * 1024)}"}`;
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .set('Content-Type', 'application/json')
      .send(oversized);
    expect(res.status).toBe(413);
    expect(res.body.message).toMatch(/too large/i);
  });

  it('rejects an unauthenticated large restore body at auth, before the large parser', async () => {
    // Invalid JSON over the global 1mb limit: if any body parser ran
    // before auth this would be a 400/413 parse failure; auth-first
    // answers 401 without parsing.
    const invalid = `{"collections":${'x'.repeat(2 * 1024 * 1024)}`;
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Content-Type', 'application/json')
      .send(invalid);
    expect(res.status).toBe(401);
  });

  it('restores a gzipped backup whose JSON is over the plain 50 MiB limit', async () => {
    const cookie = await adminCookie();
    // 500 recipes with ~117 KB instructions: >50 MiB of JSON that
    // compresses to a fraction of the cap.
    const { fixture, recipeCount } = buildOversizedBackup(3000);
    const wire = JSON.stringify(fixture);
    expect(Buffer.byteLength(wire)).toBeGreaterThan(50 * 1024 * 1024);
    const gzipped = gzipSync(wire);
    expect(gzipped.byteLength).toBeLessThan(50 * 1024 * 1024);

    const res = await postRestoreRaw(cookie, gzipped, {
      'Content-Type': 'application/json',
      'Content-Encoding': 'gzip',
    });
    expect(res.status).toBe(200);
    expect(res.body.imported?.recipes).toBe(recipeCount);
    expect(res.body.verified?.recipes).toMatchObject({
      expected: recipeCount,
      landed: recipeCount,
    });
    expect(
      await mongoose.connection.db!.collection('recipes').countDocuments()
    ).toBe(recipeCount);
  });

  it('answers a gzip bomb over the decompressed cap with 413', async () => {
    const cookie = await adminCookie();
    // 501 MiB of one repeated byte: tiny compressed, over the
    // 500 MiB decompressed cap.
    const bomb = await gzipRepeatedByte(501);
    expect(bomb.byteLength).toBeLessThan(50 * 1024 * 1024);
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .set('Content-Type', 'application/gzip')
      .send(bomb);
    expect(res.status).toBe(413);
    expect(res.body.message).toMatch(/too large/i);
  });

  it('answers an invalid gzip body with 400', async () => {
    const cookie = await adminCookie();
    const res = await postRestoreRaw(
      cookie,
      Buffer.from('this is not gzip data'),
      {
        'Content-Type': 'application/json',
        'Content-Encoding': 'gzip',
      }
    );
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/invalid gzip/i);
  });

  it('rejects an unauthenticated gzip restore body at auth, before decompression', async () => {
    // Invalid gzip over the global 1mb limit: if decompression ran
    // before auth this would be a 400; auth-first answers 401.
    const invalid = Buffer.alloc(2 * 1024 * 1024, 'x');
    const res = await request(app)
      .post('/api/admin/restore')
      .set('Content-Type', 'application/gzip')
      .send(invalid);
    expect(res.status).toBe(401);
  });

  it('holds an imported deleting request, clears its historical claimedAt, and lets the admin cancel it', async () => {
    const cookie = await adminCookie();
    const userId = new Types.ObjectId();
    const requestId = new Types.ObjectId();
    const now = new Date();
    const fixture = JSON.parse(
      JSON.stringify({
        success: true,
        formatVersion: 1,
        exportedAt: now.toISOString(),
        counts: { users: 1, deletionrequests: 1 },
        collections: {
          users: [
            {
              _id: userId,
              name: 'Imported User',
              email: 'imported@example.com',
              password: bcrypt.hashSync('imported-pass-123', 10),
              role: 'user',
              tokenVersion: 0,
              pantry: [],
              dietaryPreferences: [],
              allergies: [],
              dismissedHints: [],
              createdAt: now,
              updatedAt: now,
            },
          ],
          deletionrequests: [
            {
              _id: requestId,
              user: userId,
              email: 'imported@example.com',
              status: 'deleting',
              deleteRecipes: false,
              deleteAt: now,
              claimedAt: now,
              createdAt: now,
              updatedAt: now,
            },
          ],
        },
      })
    ) as Record<string, unknown>;

    const res = await request(app)
      .post('/api/admin/restore')
      .set('Cookie', cookie)
      .send(fixture);
    expect(res.status).toBe(200);

    const held = await mongoose.connection
      .db!.collection('deletionrequests')
      .findOne({ _id: requestId });
    expect(held?.heldForReview).toBe(true);
    expect(held?.claimedAt ?? null).toBeNull();

    const cancel = await request(app)
      .post('/api/admin/cancel-deletion')
      .set('Cookie', cookie)
      .send({ requestId: String(requestId) });
    expect(cancel.status).toBe(200);
    const after = await mongoose.connection
      .db!.collection('deletionrequests')
      .findOne({ _id: requestId });
    expect(after?.status).toBe('cancelled');
  });
});
