import {
  isMailConfigured,
  ownerInbox,
  frontendBaseUrl,
  sendPasswordResetEmail,
  sendDeletionScheduledToAccountOwner,
  sendDeletionScheduledToAdmin,
  sendDeletionRecoveredToAccountOwner,
  sendDeletionRecoveredToAdmin,
  sendLinkCheckAlert,
  escapeHtml,
} from '../services/mailer';

/**
 * The mailer reads env at call time, so the mocked env object is mutated
 * per test (via the imported handle below) and the mailer sees the change.
 * The factory defines the object inline: referencing an outer variable
 * from a hoisted jest.mock factory throws "Cannot access before
 * initialization".
 */
jest.mock('../config/env', () => ({
  env: {
    NODE_ENV: 'test',
    LOG_LEVEL: 'info',
    RESEND_API_KEY: 're_test_key',
    RESEND_FROM: 'MealMate <onboarding@resend.dev>',
    OWNER_EMAIL: 'owner@example.com',
    SMTP_USER: undefined,
    FRONTEND_URL: undefined,
    CORS_ORIGIN: 'http://localhost:3000',
  },
}));
import { env as mockEnv } from '../config/env';

const mockedFetch = jest.fn();
const originalFetch = global.fetch;

const okResponse = {
  ok: true,
  status: 200,
  text: async () => '',
} as unknown as Response;

function postedUrl(): string {
  return mockedFetch.mock.calls[0]?.[0] as string;
}

function postedInit(): RequestInit {
  return mockedFetch.mock.calls[0]?.[1] as RequestInit;
}

function postedBody(): Record<string, unknown> {
  return JSON.parse(String(postedInit().body));
}

/** Noon UTC, so the formatted date is December 23 in every timezone. */
const DELETE_AT = new Date('2026-12-23T12:00:00.000Z');

beforeEach(() => {
  mockedFetch.mockReset();
  mockedFetch.mockResolvedValue(okResponse);
  global.fetch = mockedFetch as typeof fetch;
  mockEnv.RESEND_API_KEY = 're_test_key';
  mockEnv.RESEND_FROM = 'MealMate <onboarding@resend.dev>';
  mockEnv.OWNER_EMAIL = 'owner@example.com';
  mockEnv.SMTP_USER = undefined;
  mockEnv.FRONTEND_URL = undefined;
  mockEnv.CORS_ORIGIN = 'http://localhost:3000';
});

afterAll(() => {
  global.fetch = originalFetch;
});

describe('mailer (Resend transport)', () => {
  it('isMailConfigured is true only with a Resend key — SMTP vars do not count', () => {
    expect(isMailConfigured()).toBe(true);
    mockEnv.RESEND_API_KEY = undefined;
    // Even with the old SMTP credentials present, mail is not configured.
    mockEnv.SMTP_HOST = 'smtp.gmail.com';
    mockEnv.SMTP_USER = 'smtp@example.com';
    mockEnv.SMTP_PASS = 'app-password';
    expect(isMailConfigured()).toBe(false);
  });

  it('ownerInbox prefers OWNER_EMAIL, falls back to the old SMTP_USER, else empty', () => {
    expect(ownerInbox()).toBe('owner@example.com');
    mockEnv.OWNER_EMAIL = undefined;
    mockEnv.SMTP_USER = 'smtp@example.com';
    expect(ownerInbox()).toBe('smtp@example.com');
    mockEnv.SMTP_USER = undefined;
    expect(ownerInbox()).toBe('');
  });

  it('frontendBaseUrl prefers FRONTEND_URL, then the first CORS origin', () => {
    mockEnv.FRONTEND_URL = 'https://mealmate-ai-three.vercel.app';
    expect(frontendBaseUrl()).toBe('https://mealmate-ai-three.vercel.app');
    mockEnv.FRONTEND_URL = undefined;
    mockEnv.CORS_ORIGIN = 'https://a.example.com, https://b.example.com';
    expect(frontendBaseUrl()).toBe('https://a.example.com');
  });

  it('sendPasswordResetEmail posts to Resend with the Bearer key and the reset link', async () => {
    await sendPasswordResetEmail('reset@example.com', 'https://app.example.com/reset-password?token=abc');
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(postedUrl()).toBe('https://api.resend.com/emails');
    const init = postedInit();
    expect(init.method).toBe('POST');
    expect(init.headers).toMatchObject({
      Authorization: 'Bearer re_test_key',
      'Content-Type': 'application/json',
    });
    // Fail-fast: the call carries an abort signal so a hanging send errors
    // in seconds instead of hanging the request for minutes as SMTP did.
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = postedBody();
    expect(body.from).toBe('MealMate <onboarding@resend.dev>');
    expect(body.to).toBe('reset@example.com');
    expect(body.subject).toBe('Reset your MealMate password');
    expect(body.text).toContain('https://app.example.com/reset-password?token=abc');
    expect(body.html).toContain('https://app.example.com/reset-password?token=abc');
  });

  it('sendDeletionScheduledToAccountOwner names the date, the sign-in link, and the Leave choice', async () => {
    await sendDeletionScheduledToAccountOwner(
      'deleter@example.com',
      DELETE_AT,
      false,
      'https://app.example.com/login'
    );
    const body = postedBody();
    expect(body.to).toBe('deleter@example.com');
    expect(body.subject).toBe('Your MealMate account is scheduled for deletion');
    expect(body.text).toContain('December 23, 2026');
    expect(body.text).toContain('https://app.example.com/login');
    expect(body.html).toContain('https://app.example.com/login');
    expect(body.text).toContain('stay in the shared library as community recipes');
    expect(body.html).toContain('stay in the shared library as community recipes');
  });

  it('sendDeletionScheduledToAccountOwner states the Delete choice', async () => {
    await sendDeletionScheduledToAccountOwner(
      'deleter@example.com',
      DELETE_AT,
      true,
      'https://app.example.com/login'
    );
    const body = postedBody();
    expect(body.text).toContain('Your recipes will be deleted with your account.');
    expect(body.html).toContain('Your recipes will be deleted with your account.');
  });

  it('sendDeletionScheduledToAdmin names the account email and the deletion date', async () => {
    await sendDeletionScheduledToAdmin(
      'owner@example.com',
      'deleter@example.com',
      DELETE_AT,
      false
    );
    const body = postedBody();
    expect(body.to).toBe('owner@example.com');
    expect(body.subject).toBe('MealMate account scheduled for deletion: deleter@example.com');
    expect(body.text).toContain('deleter@example.com');
    expect(body.text).toContain('December 23, 2026');
    expect(body.text).toContain('stay in the shared library as community recipes');
    expect(body.html).toContain('deleter@example.com');
    expect(body.html).toContain('December 23, 2026');
  });

  it('sendDeletionRecoveredToAccountOwner says nothing will be deleted', async () => {
    await sendDeletionRecoveredToAccountOwner('deleter@example.com');
    const body = postedBody();
    expect(body.to).toBe('deleter@example.com');
    expect(body.subject).toBe('Your MealMate account deletion was cancelled');
    expect(body.text).toContain('Nothing will be deleted');
    expect(body.text).toContain('recovered your account');
    expect(body.html).toContain('Nothing will be deleted');
  });

  it('sendDeletionRecoveredToAdmin names the account email and the recovery', async () => {
    await sendDeletionRecoveredToAdmin('owner@example.com', 'deleter@example.com');
    const body = postedBody();
    expect(body.to).toBe('owner@example.com');
    expect(body.subject).toBe('MealMate account deletion cancelled: deleter@example.com');
    expect(body.text).toContain('deleter@example.com');
    expect(body.text).toContain('recovered their MealMate account');
    expect(body.text).toContain('Nothing will be deleted');
    expect(body.html).toContain('deleter@example.com');
  });

  it('throws on a non-2xx Resend response instead of pretending the mail went out', async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 403,
      text: async () => 'You can only send testing emails to your own email address',
    } as unknown as Response);
    await expect(
      sendPasswordResetEmail('reset@example.com', 'https://app.example.com/reset-password?token=abc')
    ).rejects.toThrow(/403/);
  });

  it('propagates a fetch failure (timeout / network error)', async () => {
    mockedFetch.mockRejectedValue(new Error('fetch failed'));
    await expect(
      sendPasswordResetEmail('reset@example.com', 'https://app.example.com/reset-password?token=abc')
    ).rejects.toThrow('fetch failed');
  });

  it('escapes user-controlled recipe titles in the link-check alert HTML', async () => {
    const evilTitle = '<a href="https://evil.example.com">Verify your account</a>';
    await sendLinkCheckAlert('owner@example.com', [
      { label: evilTitle, url: 'https://example.com/x.jpg?a=1&b=2', status: 404 },
    ]);
    const body = postedBody();
    expect(body.html).not.toContain(evilTitle);
    expect(body.html).toContain('&lt;a href=&quot;https://evil.example.com&quot;&gt;');
    expect(body.html).toContain('a=1&amp;b=2');
    // The plain-text body keeps the raw title.
    expect(body.text).toContain(evilTitle);
    expect(escapeHtml(`<b>"'&</b>`)).toBe('&lt;b&gt;&quot;&#39;&amp;&lt;/b&gt;');
  });
});
