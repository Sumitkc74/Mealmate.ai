import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../app';
import { connectReplicaSetDB, clearDB, disconnectReplicaSetDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { GroceryList } from '../models/GroceryList';
import { User } from '../models/User';

const app = createApp();

let token: string;
let userId: string;
let listId: string;

beforeAll(async () => {
  await connectReplicaSetDB();
  await GroceryList.syncIndexes();
});
beforeEach(async () => {
  const reg = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Test',
      email: 'grocery@x.com',
      password: 'longpass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
  token = tokenFromCookie(reg);
  userId = reg.body.user.id ?? reg.body.user._id;
  const list = await GroceryList.create({
    user: new mongoose.Types.ObjectId(userId),
    items: [
      { ingredient: 'tomato', category: 'produce', checked: true, quantity: 4 },
      { ingredient: 'milk', category: 'dairy', checked: true, quantity: 1, unit: 'l' },
      { ingredient: 'chicken', category: 'meat', checked: false, quantity: 300, unit: 'g' },
    ],
  });
  listId = list._id.toString();
});
afterEach(async () => {
  await clearDB();
});
afterAll(async () => {
  await disconnectReplicaSetDB();
});

describe('POST /api/grocery/:id/transfer-to-pantry', () => {
  it('requires auth', async () => {
    const res = await request(app).post(`/api/grocery/${listId}/transfer-to-pantry`);
    expect(res.status).toBe(401);
  });

  it('transfers checked items to the pantry and removes them from the list', async () => {
    const res = await request(app)
      .post(`/api/grocery/${listId}/transfer-to-pantry`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);

    const list = await GroceryList.findById(listId);
    expect(list?.items).toHaveLength(1);
    expect(list?.items[0]?.ingredient).toBe('chicken');

    const user = await User.findById(userId);
    expect(user?.pantry.map((p) => p.ingredient).sort()).toEqual(['milk', 'tomato']);
  });

  it('rolls back the pantry when the grocery list write fails', async () => {
    const spy = jest
      .spyOn(GroceryList.prototype, 'save')
      .mockRejectedValueOnce(new Error('injected failure'));
    try {
      const res = await request(app)
        .post(`/api/grocery/${listId}/transfer-to-pantry`)
        .set('Authorization', `Bearer ${token}`);
      expect(res.status).toBe(500);
    } finally {
      spy.mockRestore();
    }
    // Neither write committed: pantry unchanged, checked lines remain.
    const user = await User.findById(userId);
    expect(user?.pantry ?? []).toHaveLength(0);
    const list = await GroceryList.findById(listId);
    expect(list?.items).toHaveLength(3);
    // Retry succeeds and transfers exactly once.
    const retry = await request(app)
      .post(`/api/grocery/${listId}/transfer-to-pantry`)
      .set('Authorization', `Bearer ${token}`);
    expect(retry.status).toBe(200);
    expect(retry.body.count).toBe(2);
    const after = await User.findById(userId);
    expect(after?.pantry.map((x) => x.ingredient).sort()).toEqual(['milk', 'tomato']);
  });

  it('404s for a list the user does not own', async () => {
    const other = await GroceryList.create({
      user: new mongoose.Types.ObjectId(),
      items: [{ ingredient: 'eggs', checked: true }],
    });
    const res = await request(app)
      .post(`/api/grocery/${other._id.toString()}/transfer-to-pantry`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/grocery/:id/items/bulk', () => {
  it('requires auth', async () => {
    const res = await request(app)
      .patch(`/api/grocery/${listId}/items/bulk`)
      .send({ checked: true });
    expect(res.status).toBe(401);
  });

  it('checks all items, then unchecks all items', async () => {
    const all = await request(app)
      .patch(`/api/grocery/${listId}/items/bulk`)
      .set('Authorization', `Bearer ${token}`)
      .send({ checked: true });
    expect(all.status).toBe(200);
    expect(all.body.list.items.every((i: { checked: boolean }) => i.checked)).toBe(true);

    const none = await request(app)
      .patch(`/api/grocery/${listId}/items/bulk`)
      .set('Authorization', `Bearer ${token}`)
      .send({ checked: false });
    expect(none.status).toBe(200);
    expect(none.body.list.items.every((i: { checked: boolean }) => !i.checked)).toBe(true);
  });

  it('rejects a non-boolean checked value', async () => {
    const res = await request(app)
      .patch(`/api/grocery/${listId}/items/bulk`)
      .set('Authorization', `Bearer ${token}`)
      .send({ checked: 'yes' });
    expect(res.status).toBe(400);
  });

  it('select-all skips lines the pantry already covers', async () => {
    await User.findByIdAndUpdate(userId, {
      pantry: [{ ingredient: 'milk', quantity: '2', unit: 'l', addedAt: new Date() }],
    });
    const all = await request(app)
      .patch(`/api/grocery/${listId}/items/bulk`)
      .set('Authorization', `Bearer ${token}`)
      .send({ checked: true });
    expect(all.status).toBe(200);
    const byName = Object.fromEntries(
      all.body.list.items.map((i: { ingredient: string; checked: boolean; inPantry?: boolean }) => [
        i.ingredient,
        i,
      ])
    );
    expect(byName.milk.checked).toBe(false);
    expect(byName.milk.inPantry).toBe(true);
    expect(byName.tomato.checked).toBe(true);
    expect(byName.chicken.checked).toBe(true);
  });
});

describe('grocery manual add / portions / transfer details', () => {
  it('manual duplicate adds a separate line honouring quantity, with pantry badge', async () => {
    await User.findByIdAndUpdate(userId, {
      pantry: [{ ingredient: 'coffee', quantity: '1000', unit: 'g', addedAt: new Date() }],
    });
    const first = await request(app)
      .post(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingredient: 'Coffee', quantity: 200, unit: 'g' });
    expect(first.status).toBe(201);
    const dup = await request(app)
      .post(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingredient: 'coffee', quantity: 350, unit: 'g' });
    expect(dup.status).toBe(201);
    const coffees = dup.body.list.items.filter(
      (i: { ingredient: string }) => i.ingredient === 'coffee'
    );
    expect(coffees.map((i: { quantity: number }) => i.quantity)).toEqual([200, 350]);
    expect(coffees.every((i: { inPantry?: boolean }) => i.inPantry)).toBe(true);
    expect(coffees[0].plannedPortions).toBe(0);
    expect(coffees[0].manualExtraPortions).toBe(1);
  });

  it('portions patch tracks manual extra, unchecks, and never resets below planned', async () => {
    const list = await GroceryList.create({
      user: new mongoose.Types.ObjectId(userId),
      items: [
        {
          ingredient: 'chicken',
          category: 'meat',
          checked: true,
          quantity: 600,
          unit: 'g',
          portions: 2,
          plannedPortions: 2,
          manualExtraPortions: 0,
          portionAmounts: [{ quantity: 300, unit: 'g' }],
          sources: [{ title: 'Thukpa', quantity: 600, unit: 'g' }],
        },
      ],
    });
    const itemId = (list.items[0] as unknown as { _id: mongoose.Types.ObjectId })._id.toString();
    const added = await request(app)
      .patch(`/api/grocery/${list._id.toString()}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId, portions: 3 });
    const afterAdd = added.body.list.items[0];
    expect(afterAdd.portions).toBe(3);
    expect(afterAdd.manualExtraPortions).toBe(1);
    expect(afterAdd.quantity).toBe(900);
    expect(afterAdd.checked).toBe(false);

    const reset = await request(app)
      .patch(`/api/grocery/${list._id.toString()}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId, portions: 1 });
    const afterReset = reset.body.list.items[0];
    // Planned floor: 1 requested, 2 planned -> stays at planned.
    expect(afterReset.portions).toBe(2);
    expect(afterReset.manualExtraPortions).toBe(0);
    expect(afterReset.quantity).toBe(600);
  });

  it('transfer merges into existing pantry, moves secondary units, skips covered', async () => {
    await User.findByIdAndUpdate(userId, {
      pantry: [
        { ingredient: 'garlic', quantity: '2', unit: 'cloves', addedAt: new Date() },
        { ingredient: 'rice', quantity: '1000', unit: 'g', addedAt: new Date() },
      ],
    });
    const list = await GroceryList.create({
      user: new mongoose.Types.ObjectId(userId),
      items: [
        {
          ingredient: 'garlic',
          category: 'produce',
          checked: true,
          quantity: 8,
          unit: 'cloves',
          portions: 2,
          portionAmounts: [
            { quantity: 4, unit: 'cloves' },
            { quantity: 5, unit: 'ml' },
          ],
        },
        {
          ingredient: 'rice',
          category: 'pantry',
          checked: true,
          quantity: 500,
          unit: 'g',
          portions: 1,
          portionAmounts: [{ quantity: 500, unit: 'g' }],
        },
      ],
    });
    const res = await request(app)
      .post(`/api/grocery/${list._id.toString()}/transfer-to-pantry`)
      .set('Authorization', `Bearer ${token}`);
    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    const user = await User.findById(userId);
    const garlic = user?.pantry.filter((p) => p.ingredient === 'garlic') ?? [];
    expect(garlic).toHaveLength(2); // cloves merged + ml secondary
    expect(garlic.find((p) => p.unit === 'cloves')?.quantity).toBe('10');
    expect(garlic.find((p) => p.unit === 'ml')?.quantity).toBe('10');
    expect(user?.pantry.filter((p) => p.ingredient === 'rice')).toHaveLength(1);
    const after = await GroceryList.findById(list._id);
    expect(after?.items.map((i) => i.ingredient)).toEqual(['rice']);
  });
});

describe('grocery item writers bump __v', () => {
  it('add, patch, portions, bulk, and transfer each bump the version', async () => {
    const version = async (): Promise<number> =>
      (await GroceryList.findById(listId))!.__v ?? 0;
    const seen: number[] = [await version()];

    const added = await request(app)
      .post(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ ingredient: 'soap', quantity: 1 });
    expect(added.status).toBe(201);
    seen.push(await version());

    const list = await GroceryList.findById(listId);
    const tomatoId = (
      list!.items.find((i) => i.ingredient === 'tomato') as unknown as {
        _id: mongoose.Types.ObjectId;
      }
    )._id.toString();
    const patched = await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId: tomatoId, checked: false });
    expect(patched.status).toBe(200);
    seen.push(await version());

    const portioned = await request(app)
      .patch(`/api/grocery/${listId}/items`)
      .set('Authorization', `Bearer ${token}`)
      .send({ itemId: tomatoId, portions: 2 });
    expect(portioned.status).toBe(200);
    seen.push(await version());

    const bulk = await request(app)
      .patch(`/api/grocery/${listId}/items/bulk`)
      .set('Authorization', `Bearer ${token}`)
      .send({ checked: true });
    expect(bulk.status).toBe(200);
    seen.push(await version());

    const transferred = await request(app)
      .post(`/api/grocery/${listId}/transfer-to-pantry`)
      .set('Authorization', `Bearer ${token}`);
    expect(transferred.status).toBe(200);
    seen.push(await version());

    for (let i = 1; i < seen.length; i += 1) {
      expect(seen[i]).toBeGreaterThan(seen[i - 1]!);
    }
  });
});

describe('GET /api/grocery pagination', () => {
  it('supports limit/offset with total, default page unchanged', async () => {
    for (let i = 0; i < 2; i += 1) {
      await GroceryList.create({
        user: new mongoose.Types.ObjectId(userId),
        items: [{ ingredient: `extra-${i}`, checked: false }],
      });
    }
    const page = await request(app)
      .get('/api/grocery?limit=2&offset=2')
      .set('Authorization', `Bearer ${token}`);
    expect(page.status).toBe(200);
    expect(page.body.total).toBe(3);
    expect(page.body.limit).toBe(2);
    expect(page.body.offset).toBe(2);
    expect(page.body.items).toHaveLength(1);
    const all = await request(app)
      .get('/api/grocery')
      .set('Authorization', `Bearer ${token}`);
    expect(all.body.items).toHaveLength(3);
    expect(all.body.limit).toBe(20);
  });
});
