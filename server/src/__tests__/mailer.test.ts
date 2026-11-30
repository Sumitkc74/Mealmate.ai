import {
  isMailConfigured,
  ownerInbox,
  frontendBaseUrl,
  sendPasswordResetEmail,
  sendDeletionConfirmEmail,
  sendDeletionReviewEmail,
  sendDeletionReportNoticeToVictim,
  sendDeletionApprovedToRequester,
  sendDeletionApprovedToAccountOwner,
  sendDeletionDeclinedToRequester,
  sendContactVerifyEmail,
  type DeletionReviewDetails,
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

const reviewDetails: DeletionReviewDetails = {
  accountEmail: 'deleter@example.com',
  accountName: 'Deleter',
  createdAt: new Date('2026-01-15T12:00:00.000Z'),
  lastSignInAt: new Date('2026-11-20T12:00:00.000Z'),
  recipeCount: 1,
  recipeTitles: ['DelReq Test Soup'],
  mealPlanCount: 2,
  groceryListCount: 1,
  pantryItemCount: 3,
  claimedName: 'Deleter',
  claimedRecipe: 'DelReq Test Soup',
  contactEmail: 'requester@example.com',
  deleteRecipes: false,
};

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

  it('sendDeletionConfirmEmail posts the confirm link with the right subject', async () => {
    await sendDeletionConfirmEmail('deleter@example.com', 'https://app.example.com/confirm-deletion?token=abc', {
      tokenTtlDays: 30,
      graceDays: 30,
    });
    const body = postedBody();
    expect(body.to).toBe('deleter@example.com');
    expect(body.subject).toBe('Confirm your MealMate account deletion');
    expect(body.text).toContain('https://app.example.com/confirm-deletion?token=abc');
    expect(body.html).toContain('https://app.example.com/confirm-deletion?token=abc');
    expect(body.text).toContain('the link works for 30 days');
    expect(body.text).toContain('will be deleted 30 days later');
  });

  it('sendDeletionConfirmEmail uses the live timing values, singular at 1 day', async () => {
    await sendDeletionConfirmEmail('deleter@example.com', 'https://app.example.com/confirm-deletion?token=abc', {
      tokenTtlDays: 1,
      graceDays: 7,
    });
    const body = postedBody();
    expect(body.text).toContain('the link works for 1 day');
    expect(body.text).toContain('will be deleted 7 days later');
    expect(body.html).toContain('the link works for 1 day');
    expect(body.html).toContain('will be deleted 7 days later');
  });

  it('sendDeletionReviewEmail posts the real account details next to the claim', async () => {
    await sendDeletionReviewEmail(
      'owner@example.com',
      reviewDetails,
      'https://app.example.com/approve-deletion?token=abc',
      { tokenTtlDays: 30, graceDays: 30 }
    );
    const body = postedBody();
    expect(body.to).toBe('owner@example.com');
    expect(body.subject).toBe('Account deletion request to review: deleter@example.com');
    expect(body.text).toContain('Deleter');
    expect(body.text).toContain('DelReq Test Soup');
    expect(body.text).toContain('requester@example.com');
    expect(body.text).toContain('https://app.example.com/approve-deletion?token=abc');
    expect(body.html).toContain('https://app.example.com/approve-deletion?token=abc');
    // The link leads to a review page with Approve/Disapprove/Flag buttons —
    // it no longer approves on click.
    expect(body.text).toContain('Disapprove');
    expect(body.text).toContain('Flag as abuse');
    expect(body.text).not.toContain('approve it here');
    // Deciding needs the signed-in admin account — the link alone opens
    // nothing. Both the text and HTML versions say so.
    expect(body.text).toContain('sign in as the MealMate admin account');
    expect(body.html).toContain('sign in as the MealMate admin account');
    // The requester's history is always shown, even at zero.
    expect(body.text).toContain(
      'This requester has submitted 0 deletion requests before and has been flagged 0 times.'
    );
    expect(body.html).toContain(
      'This requester has submitted 0 deletion requests before and has been flagged 0 times.'
    );
  });

  it('sendDeletionReviewEmail shows the requester history with real counts', async () => {
    await sendDeletionReviewEmail(
      'owner@example.com',
      { ...reviewDetails, priorFlags: 2, priorRequests: 3 },
      'https://app.example.com/approve-deletion?token=abc',
      { tokenTtlDays: 30, graceDays: 30 }
    );
    const body = postedBody();
    expect(body.text).toContain(
      'This requester has submitted 3 deletion requests before and has been flagged 2 times.'
    );
    expect(body.html).toContain(
      'This requester has submitted 3 deletion requests before and has been flagged 2 times.'
    );
  });

  it('sendDeletionReviewEmail uses the singular for one request and one flag', async () => {
    await sendDeletionReviewEmail(
      'owner@example.com',
      { ...reviewDetails, priorFlags: 1, priorRequests: 1 },
      'https://app.example.com/approve-deletion?token=abc',
      { tokenTtlDays: 30, graceDays: 30 }
    );
    const body = postedBody();
    expect(body.text).toContain(
      'This requester has submitted 1 deletion request before and has been flagged once.'
    );
  });

  it('sendDeletionReviewEmail uses the live timing values', async () => {
    await sendDeletionReviewEmail(
      'owner@example.com',
      reviewDetails,
      'https://app.example.com/approve-deletion?token=abc',
      { tokenTtlDays: 7, graceDays: 1 }
    );
    const body = postedBody();
    expect(body.text).toContain('the link works for 7 days');
    expect(body.text).toContain('the account is deleted 1 day later');
    expect(body.html).toContain('the link works for 7 days');
    expect(body.html).toContain('the account is deleted 1 day later');
  });

  it('sendDeletionReviewEmail says the contact email is unverified when it is not', async () => {
    await sendDeletionReviewEmail(
      'owner@example.com',
      reviewDetails,
      'https://app.example.com/approve-deletion?token=abc',
      { tokenTtlDays: 30, graceDays: 30 }
    );
    const body = postedBody();
    expect(body.text).toContain('Contact email verified: no');
    expect(body.html).toContain('Contact email verified: no');
  });

  it('sendDeletionReviewEmail says the contact email is verified when it is', async () => {
    await sendDeletionReviewEmail(
      'owner@example.com',
      { ...reviewDetails, contactEmailVerified: true },
      'https://app.example.com/approve-deletion?token=abc',
      { tokenTtlDays: 30, graceDays: 30 }
    );
    const body = postedBody();
    expect(body.text).toContain('Contact email verified: yes');
    expect(body.html).toContain('Contact email verified: yes');
  });

  it('sendContactVerifyEmail posts the verify link with the right subject', async () => {
    await sendContactVerifyEmail(
      'requester@example.com',
      'https://app.example.com/verify-contact-email?token=abc',
      { tokenTtlDays: 30, graceDays: 30 }
    );
    const body = postedBody();
    expect(body.to).toBe('requester@example.com');
    expect(body.subject).toBe('Verify your MealMate contact email');
    expect(body.text).toContain('https://app.example.com/verify-contact-email?token=abc');
    expect(body.html).toContain('https://app.example.com/verify-contact-email?token=abc');
    expect(body.text).toContain('30 days');
    expect(body.text).toContain('ignore this email');
  });

  it('sendDeletionReportNoticeToVictim posts the report link and a sign-in link', async () => {
    await sendDeletionReportNoticeToVictim(
      'deleter@example.com',
      'Deleter',
      'https://app.example.com/report-deletion?token=abc',
      { tokenTtlDays: 30 }
    );
    const body = postedBody();
    expect(body.to).toBe('deleter@example.com');
    expect(body.subject).toBe('Someone requested deletion of your MealMate account');
    expect(body.text).toContain('https://app.example.com/report-deletion?token=abc');
    expect(body.html).toContain('https://app.example.com/report-deletion?token=abc');
    // Signing in cancels the request too: the sign-in link is included.
    expect(body.text).toContain('http://localhost:3000/login');
    expect(body.html).toContain('http://localhost:3000/login');
  });

  it('sendDeletionApprovedToRequester has no sign-in link', async () => {
    // Noon UTC so the formatted date is December 23 in every timezone.
    await sendDeletionApprovedToRequester('requester@example.com', new Date('2026-12-23T12:00:00.000Z'));
    const body = postedBody();
    expect(body.to).toBe('requester@example.com');
    expect(body.subject).toBe('Your MealMate account deletion was approved');
    expect(body.text).toContain('December 23, 2026');
    expect(body.text).not.toContain('/login');
    expect(body.html).not.toContain('/login');
    // The cancel path is signing in — a reply does nothing, so the email
    // must not promise that replying cancels the deletion.
    expect(body.text).toContain('sign in to your MealMate account');
    expect(body.text).not.toContain('reply to this email');
    expect(body.html).not.toContain('reply to this email');
  });

  it('sendDeletionApprovedToAccountOwner includes the sign-in link', async () => {
    await sendDeletionApprovedToAccountOwner(
      'deleter@example.com',
      new Date('2026-12-23T12:00:00.000Z'),
      'https://app.example.com/login'
    );
    const body = postedBody();
    expect(body.to).toBe('deleter@example.com');
    expect(body.subject).toBe('A MealMate account deletion was approved for your account');
    expect(body.text).toContain('December 23, 2026');
    expect(body.text).toContain('https://app.example.com/login');
    expect(body.html).toContain('https://app.example.com/login');
  });

  it('sendDeletionDeclinedToRequester says nothing will be deleted', async () => {
    await sendDeletionDeclinedToRequester('requester@example.com');
    const body = postedBody();
    expect(body.to).toBe('requester@example.com');
    expect(body.subject).toBe('Your MealMate account deletion request was declined');
    expect(body.text).toContain('Nothing will be deleted');
    expect(body.text).not.toContain('/login');
    expect(body.html).not.toContain('/login');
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
});
