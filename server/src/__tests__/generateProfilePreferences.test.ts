import request from 'supertest';

jest.mock('../services/chatActions', () => ({
  generateRecipeWithRetry: jest.fn(),
  saveGeneratedRecipe: jest.fn(),
  applyChatActions: jest.fn(),
}));

import { createApp } from '../app';
import { connectInMemoryDB, clearDB, disconnectInMemoryDB } from '../test/db';
import { tokenFromCookie } from '../test/auth';
import { User } from '../models/User';
import { generateRecipeWithRetry } from '../services/chatActions';

const mockedGenerate = generateRecipeWithRetry as jest.MockedFunction<
  typeof generateRecipeWithRetry
>;
const app = createApp();

beforeAll(async () => {
  await connectInMemoryDB();
});
afterEach(async () => {
  await clearDB();
  jest.clearAllMocks();
});
afterAll(async () => {
  await disconnectInMemoryDB();
});

async function authedToken(): Promise<string> {
  const res = await request(app)
    .post('/api/auth/register')
    .send({
      name: 'Eve',
      email: 'eve@example.com',
      password: 'longpass123',
      termsAccepted: true,
      dietaryConsent: true,
    });
  await User.findOneAndUpdate(
    { email: 'eve@example.com' },
    { $set: { dietaryPreferences: ['vegetarian'], allergies: ['dairy'] } }
  );
  mockedGenerate.mockResolvedValue({
    result: {
      success: true,
      recipe: {
        title: 'Rice Bowl',
        ingredients: [{ name: 'rice' }],
        instructions: ['cook'],
        prep_time: 5,
        cook_time: 10,
        servings: 2,
        difficulty: 'easy',
        image_url: 'https://example.com/images/rice-bowl.jpg',
      },
    },
    usedQuery: 'Rice Bowl',
  } as never);
  return tokenFromCookie(res);
}

describe('POST /api/recipes/generate profile preferences', () => {
  it('loads profile prefs/allergies when fields are omitted', async () => {
    const token = await authedToken();
    const res = await request(app)
      .post('/api/recipes/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ query: 'Rice Bowl', save: false });
    expect(res.status).toBe(200);
    expect(mockedGenerate).toHaveBeenCalledWith('Rice Bowl', {
      dietary_preferences: ['vegetarian'],
      allergies: ['dairy'],
    });
  });

  it('useProfilePreferences false drops dietary prefs but never profile allergies', async () => {
    const token = await authedToken();
    const res = await request(app)
      .post('/api/recipes/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ query: 'Rice Bowl', save: false, useProfilePreferences: false });
    expect(res.status).toBe(200);
    expect(mockedGenerate).toHaveBeenCalledWith('Rice Bowl', {
      dietary_preferences: [],
      allergies: ['dairy'],
    });
  });

  it('empty payload allergies cannot override profile allergies', async () => {
    const token = await authedToken();
    const res = await request(app)
      .post('/api/recipes/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({ query: 'Rice Bowl', save: false, allergies: [] });
    expect(res.status).toBe(200);
    expect(mockedGenerate).toHaveBeenCalledWith('Rice Bowl', {
      dietary_preferences: ['vegetarian'],
      allergies: ['dairy'],
    });
  });

  it('payload allergies union with profile allergies (payload can only add)', async () => {
    const token = await authedToken();
    const res = await request(app)
      .post('/api/recipes/generate')
      .set('Authorization', `Bearer ${token}`)
      .send({
        query: 'Rice Bowl',
        save: false,
        useProfilePreferences: false,
        allergies: ['peanut', 'Dairy'],
      });
    expect(res.status).toBe(200);
    expect(mockedGenerate).toHaveBeenCalledWith('Rice Bowl', {
      dietary_preferences: [],
      allergies: ['dairy', 'peanut'],
    });
  });
});
