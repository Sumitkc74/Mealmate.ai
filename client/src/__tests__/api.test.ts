import { describe, it, expect, beforeEach } from 'vitest';
import type { AxiosAdapter } from 'axios';
import { AxiosError } from 'axios';
import { api, extractErrorMessage, resolveImageUrl } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';
import type { User } from '@/types';

const testUser: User = {
  id: 'u1',
  name: 'Interceptor Test',
  email: 'interceptor@example.com',
  role: 'user',
  pantry: [],
  dietaryPreferences: [],
  allergies: [],
};

// An adapter that rejects with a 401 shaped like an AxiosError, so the
// response interceptor runs without any real HTTP.
function unauthorizedAdapter(url: string, method: string): AxiosAdapter {
  return async () => {
    throw {
      response: { status: 401, data: { message: 'Unauthorized' } },
      config: { url, method },
      message: 'Request failed with status code 401',
    };
  };
}

describe('api 401 interceptor', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: testUser, authedAt: null });
  });

  it('logs out on a 401 from the session check (GET /auth/me)', async () => {
    await expect(
      api.get('/auth/me', { adapter: unauthorizedAdapter('/auth/me', 'get') })
    ).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('does not log out on a 401 from the session check within the post-auth grace window', async () => {
    // A login/register just proved the session valid (the server set the
    // cookie and returned the user), so a 401 from the immediate post-auth
    // /me validation is transient (cookie/proxy timing, cold Render) —
    // it must not destroy the session that was just established.
    useAuthStore.getState().setAuth({ user: testUser });
    await expect(
      api.get('/auth/me', { adapter: unauthorizedAdapter('/auth/me', 'get') })
    ).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toEqual(testUser);
  });

  it('logs out on a 401 from the session check after the post-auth grace window', async () => {
    useAuthStore.setState({ user: testUser, authedAt: Date.now() - 30_000 });
    await expect(
      api.get('/auth/me', { adapter: unauthorizedAdapter('/auth/me', 'get') })
    ).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('does not log out on a 401 from a non-auth call', async () => {
    await expect(
      api.post('/recipes', { title: 'x' }, { adapter: unauthorizedAdapter('/recipes', 'post') })
    ).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toEqual(testUser);
  });

  it('does not log out on a 401 from PATCH /auth/me (profile update)', async () => {
    await expect(
      api.patch('/auth/me', { pantry: [] }, { adapter: unauthorizedAdapter('/auth/me', 'patch') })
    ).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toEqual(testUser);
  });

  it('does not log out when there is no signed-in user', async () => {
    useAuthStore.setState({ user: null });
    await expect(
      api.get('/auth/me', { adapter: unauthorizedAdapter('/auth/me', 'get') })
    ).rejects.toBeDefined();
    expect(useAuthStore.getState().user).toBeNull();
  });
});

describe('resolveImageUrl', () => {
  it('routes Pollinations images through the server image proxy', () => {
    const url = 'https://image.pollinations.ai/prompt/a%20bowl%20of%20soup';
    const resolved = resolveImageUrl(url);
    expect(resolved).toContain('/api/recipes/image?src=');
    expect(resolved).toContain(encodeURIComponent(url));
    expect(resolved?.startsWith(window.location.origin)).toBe(true);
  });

  it('routes Wikimedia images through the server image proxy', () => {
    const url = 'https://upload.wikimedia.org/wikipedia/commons/1/2/dish.jpg';
    expect(resolveImageUrl(url)).toContain('/api/recipes/image?src=');
  });

  it('passes other https URLs through unchanged', () => {
    const url = 'https://example.com/images/soup.jpg';
    expect(resolveImageUrl(url)).toBe(url);
  });

  it('resolves legacy server-relative paths against the API origin', () => {
    expect(resolveImageUrl('/static/recipe-images/abc123.jpg')).toBe(
      `${window.location.origin}/static/recipe-images/abc123.jpg`
    );
  });

  it('passes data: URLs through unchanged and returns undefined for empty input', () => {
    expect(resolveImageUrl('data:image/png;base64,abc')).toBe('data:image/png;base64,abc');
    expect(resolveImageUrl(undefined)).toBeUndefined();
    expect(resolveImageUrl(null)).toBeUndefined();
  });
});

describe('extractErrorMessage', () => {
  function httpError(status: number, message?: string) {
    return new AxiosError(
      `Request failed with status code ${status}`,
      'ERR_BAD_RESPONSE',
      undefined,
      undefined,
      { status, data: message ? { message } : {}, statusText: '', headers: {}, config: {} as never }
    );
  }

  it('never shows raw status text for 429', () => {
    expect(extractErrorMessage(httpError(429))).toBe(
      'Too many requests right now. Please wait a moment and try again.'
    );
  });

  it('maps common statuses to plain messages', () => {
    expect(extractErrorMessage(httpError(401))).toContain('sign in');
    expect(extractErrorMessage(httpError(403))).toContain('permission');
    expect(extractErrorMessage(httpError(404))).toContain('could not find');
    expect(extractErrorMessage(httpError(500))).toContain('on our side');
  });

  it('keeps plain server validation messages', () => {
    expect(extractErrorMessage(httpError(401, 'Invalid email or password'))).toBe(
      'Invalid email or password'
    );
  });

  it('hides technical server messages', () => {
    expect(extractErrorMessage(httpError(403, 'Cross-site request blocked'))).toContain('permission');
    expect(extractErrorMessage(httpError(500, 'MongoNetworkError: connection timed out'))).toContain('on our side');
  });

  it('explains network failures plainly', () => {
    const err = new AxiosError('Network Error', 'ERR_NETWORK');
    expect(extractErrorMessage(err)).toContain('could not reach MealMate');
  });
});

describe('AI reliability: plain 503 message + AI timeout floor', () => {
  function httpError(status: number, message?: string) {
    return new AxiosError(
      `Request failed with status code ${status}`,
      'ERR_BAD_RESPONSE',
      undefined,
      undefined,
      { status, data: message ? { message } : {}, statusText: '', headers: {}, config: {} as never }
    );
  }

  it('503/502/504 get plain messages, never raw status text', () => {
    for (const status of [502, 503, 504]) {
      const msg = extractErrorMessage(httpError(status, `Request failed with status code ${status}`));
      expect(msg).not.toContain(String(status));
      expect(msg.toLowerCase()).toContain('try again');
    }
    expect(extractErrorMessage(httpError(503))).toContain('unavailable right now');
  });

  it('AI paths get a timeout floor so the client outlasts server wake/retry', async () => {
    let seenTimeout: number | undefined;
    const adapter: AxiosAdapter = async (config) => {
      seenTimeout = config.timeout;
      return { data: {}, status: 200, statusText: 'OK', headers: {}, config };
    };
    await api.post('/ai/recipes/search', { query: 'soup' }, { adapter });
    expect(seenTimeout).toBeGreaterThanOrEqual(70_000);
    await api.get('/recipes', { adapter });
    expect(seenTimeout).toBe(15_000);
  });
});
