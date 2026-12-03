import request from 'supertest';
import mongoose from 'mongoose';
import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { GroceryList } from '../models/GroceryList';
import { User } from '../models/User';

const app = createApp();

let token: string;
let userId: string;
let listId: string;

beforeAll(async () => {
  await connectInMemoryDB();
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
  await disconnectInMemoryDB();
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
});
