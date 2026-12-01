import bcrypt from 'bcryptjs';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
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
          sources: [{ title: 'Live Recipe 1', quantity: 1, unit: 'cup' }],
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
    requestFor(userIds[4]!, 'completed'),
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
 * requests are cancelled. Also returns the _ids the reconcile touched:
 * its updateOne bumps `updatedAt` on those rows too, so the comparison
 * normalizes that field for exactly those documents.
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
      }
      return copy;
    });
  }
  return { expected, statusChangedIds };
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
  it('restores every collection document-for-document, and the restored user can sign in', async () => {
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
    // target database held no live requests to protect.
    expect(res.body.reconciled).toEqual({
      completed: 1,
      keptScheduled: 1,
      cancelledLegacy: 5,
      preservedCancellations: 0,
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

    // The restored user can sign in: the password hash round-tripped.
    const login = await request(app)
      .post('/api/auth/login')
      .send({ email: 'liveuser1@example.com', password: 'roundtrip-pass-123' });
    expect(login.status).toBe(200);

    // The kept scheduled request is still live for its owner, and the
    // completed one belongs to the missing account.
    const requests = await DeletionRequest.find().lean();
    expect(requests.filter((r) => r.status === 'scheduled')).toHaveLength(1);
    expect(requests.filter((r) => r.status === 'completed')).toHaveLength(2);
    expect(requests.filter((r) => r.status === 'cancelled')).toHaveLength(7);
    expect(requests.filter((r) => r.status === 'deleting')).toHaveLength(1);
  });
});
