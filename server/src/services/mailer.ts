import { env } from '../config/env';
import { logger } from '../config/logger';

/**
 * Outgoing mail goes through the Resend HTTP API, not SMTP: Gmail's SMTP
 * port is blocked from Render (the connection hung for ~2 min, then 500ed,
 * breaking forgot-password and the deletion-request emails), while an
 * HTTPS POST to api.resend.com works. Only the transport changed — the
 * senders, subjects and bodies are exactly as they were.
 */
const RESEND_API_URL = 'https://api.resend.com/emails';
/** Fail fast: a Resend call that cannot complete in 10s is treated as
 * failed, instead of hanging the request for minutes as SMTP did. */
const RESEND_TIMEOUT_MS = 10_000;

/** True when a Resend API key is configured; otherwise mail is disabled. */
export function isMailConfigured(): boolean {
  return Boolean(env.RESEND_API_KEY);
}

/**
 * Send one email through Resend. Throws on a non-2xx response (so the
 * endpoint still fails, but fast) or on a timeout / network error.
 */
async function sendEmail(args: {
  to: string;
  subject: string;
  text: string;
  html: string;
}): Promise<void> {
  const res = await fetch(RESEND_API_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: env.RESEND_FROM,
      to: args.to,
      subject: args.subject,
      html: args.html,
      text: args.text,
    }),
    signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new Error(`Resend email failed (${res.status}): ${detail.slice(0, 200)}`);
  }
}

/**
 * Base URL of the frontend, used to build links sent in emails.
 * CORS_ORIGIN is a comma-separated list, so it can never be used verbatim:
 * with several origins the reset link would be malformed. Use only the
 * first origin as the fallback, and prefer FRONTEND_URL (required when mail
 * is configured — see isMailConfigured).
 */
export function frontendBaseUrl(): string {
  if (env.FRONTEND_URL) return env.FRONTEND_URL;
  return env.CORS_ORIGIN.split(',')[0]?.trim() || 'http://localhost:3000';
}

/** The inbox the owner reads for deletion-review requests. */
export function ownerInbox(): string {
  return env.OWNER_EMAIL ?? env.SMTP_USER ?? '';
}

function formatDate(d: Date): string {
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * The live deletion-policy day values, passed in by the caller (the
 * controller reads the settings document). Emails must never hardcode a
 * day count: the admin can change these in the app, and a stale "30
 * days" in an email would be a false promise.
 */
export interface DeletionTiming {
  tokenTtlDays: number;
  graceDays: number;
}

/** "1 day" / "N days" — the singular matters once the values are editable. */
function daysLabel(days: number): string {
  return `${days} day${days === 1 ? '' : 's'}`;
}

/** Send a contact-email verification link for a deletion request. The
 * requester must prove they control the contact address before a flag on
 * their request can count as a strike (see accountDeletion.ts). Throws on
 * failure — callers treat it as best-effort, like the victim notice. */
export async function sendContactVerifyEmail(
  to: string,
  verifyUrl: string,
  timing: DeletionTiming
): Promise<void> {
  await sendEmail({
    to,
    subject: 'Verify your MealMate contact email',
    text:
      `You submitted a MealMate account deletion request using this email address.\n\n` +
      `Verify it here (the link works for ${daysLabel(timing.tokenTtlDays)}):\n${verifyUrl}\n\n` +
      `Verifying confirms you can be reached at this address. If you did not submit a deletion request, you can ignore this email — nothing will be deleted.`,
    html:
      `<p>You submitted a MealMate account deletion request using this email address.</p>` +
      `<p><a href="${verifyUrl}">Verify this email address</a> (the link works for ${daysLabel(timing.tokenTtlDays)}).</p>` +
      `<p>Verifying confirms you can be reached at this address. If you did not submit a deletion request, you can ignore this email — nothing will be deleted.</p>`,
  });
  logger.info({ to }, 'contact verification email sent');
}

/** Send a deletion-confirmation email with the confirm link. Throws on failure. */
export async function sendDeletionConfirmEmail(
  to: string,
  confirmUrl: string,
  timing: DeletionTiming
): Promise<void> {
  await sendEmail({
    to,
    subject: 'Confirm your MealMate account deletion',
    text:
      `You asked to delete your MealMate account.\n\n` +
      `Confirm it here (the link works for ${daysLabel(timing.tokenTtlDays)}):\n${confirmUrl}\n\n` +
      `Once confirmed, your account will be deleted ${daysLabel(timing.graceDays)} later. Signing in at any point before then cancels the deletion.\n\n` +
      `If you did not ask for this, you can ignore this email — nothing will be deleted.`,
    html:
      `<p>You asked to delete your MealMate account.</p>` +
      `<p><a href="${confirmUrl}">Confirm the deletion</a> (the link works for ${daysLabel(timing.tokenTtlDays)}).</p>` +
      `<p>Once confirmed, your account will be deleted ${daysLabel(timing.graceDays)} later. Signing in at any point before then cancels the deletion.</p>` +
      `<p>If you did not ask for this, you can ignore this email — nothing will be deleted.</p>`,
  });
  logger.info({ to }, 'account deletion confirmation email sent');
}

/** Account details included in the owner's review email, so the request can
 * be judged at a glance without digging in the database. */
export interface DeletionReviewDetails {
  accountEmail: string;
  accountName: string;
  createdAt: Date;
  lastSignInAt?: Date;
  recipeCount: number;
  recipeTitles: string[];
  mealPlanCount: number;
  groceryListCount: number;
  pantryItemCount: number;
  claimedName: string;
  claimedRecipe?: string;
  contactEmail: string;
  /** Whether the requester proved they control the contact email. */
  contactEmailVerified?: boolean;
  deleteRecipes: boolean;
  /**
   * The signed-in account that submitted the request, when the form was
   * submitted with a session — and its email, so the admin can see who
   * submitted it. Both absent for signed-out submissions.
   */
  requesterId?: string;
  requesterEmail?: string;
  /** Abuse flags this requester earned before (review page only). */
  priorFlags?: number;
  /** Deletion requests this contact email submitted before this one. */
  priorRequests?: number;
}

/** One line about the requester's history, shown in the review email and
 * on the review page — always, even when both numbers are zero, so the
 * owner can see at a glance that this requester has no history at all. */
export function requesterHistoryLine(details: DeletionReviewDetails): string {
  const requests = details.priorRequests ?? 0;
  const flags = details.priorFlags ?? 0;
  const requestWord = requests === 1 ? 'deletion request' : 'deletion requests';
  const flagWord = flags === 1 ? 'once' : `${flags} times`;
  return `This requester has submitted ${requests} ${requestWord} before and has been flagged ${flagWord}.`;
}

/**
 * Send the owner a deletion request to review, with the account's real
 * details next to what the requester claimed. Throws on failure.
 */
export async function sendDeletionReviewEmail(
  to: string,
  details: DeletionReviewDetails,
  approveUrl: string,
  timing: DeletionTiming
): Promise<void> {
  const recipeLines =
    details.recipeTitles.length > 0
      ? details.recipeTitles.map((t) => `  - ${t}`).join('\n')
      : '  (none)';
  const historyLine = requesterHistoryLine(details);
  const verifiedLine = `Contact email verified: ${details.contactEmailVerified ? 'yes' : 'no'}.`;
  const text =
    `Someone who cannot sign in asked to delete a MealMate account.\n\n` +
    `ACCOUNT (as it actually is):\n` +
    `  Name: ${details.accountName}\n` +
    `  Email: ${details.accountEmail}\n` +
    `  Created: ${formatDate(details.createdAt)}\n` +
    `  Last sign-in: ${details.lastSignInAt ? formatDate(details.lastSignInAt) : 'never'}\n` +
    `  Recipes (${details.recipeCount}):\n${recipeLines}\n` +
    `  Meal plans: ${details.mealPlanCount}\n` +
    `  Grocery lists: ${details.groceryListCount}\n` +
    `  Pantry items: ${details.pantryItemCount}\n\n` +
    `WHAT THE REQUESTER CLAIMED:\n` +
    `  Name: ${details.claimedName}\n` +
    `  A recipe they created: ${details.claimedRecipe ?? '(not given)'}\n` +
    `  Contact email: ${details.contactEmail}\n` +
    `  ${verifiedLine}\n` +
    `  Recipes on deletion: ${details.deleteRecipes ? 'Delete them' : 'Leave them as community recipes'}\n\n` +
    `${historyLine}\n\n` +
    `Review the request here — sign in as the MealMate admin account, then choose Approve, Disapprove, or Flag as abuse (the link works for ${daysLabel(timing.tokenTtlDays)}):\n${approveUrl}\n\n` +
    `If you approve, the requester and the account owner are both emailed, and the account is deleted ${daysLabel(timing.graceDays)} later unless the owner signs in. If the claim does not match, choose Disapprove — or Flag as abuse if the request looks like a random or abusive one — or ignore this email and nothing happens.`;
  await sendEmail({
    to,
    subject: `Account deletion request to review: ${details.accountEmail}`,
    text,
    html:
      `<p>Someone who cannot sign in asked to delete a MealMate account.</p>` +
      `<p><strong>Account (as it actually is):</strong><br/>` +
      `Name: ${details.accountName}<br/>` +
      `Email: ${details.accountEmail}<br/>` +
      `Created: ${formatDate(details.createdAt)}<br/>` +
      `Last sign-in: ${details.lastSignInAt ? formatDate(details.lastSignInAt) : 'never'}<br/>` +
      `Recipes (${details.recipeCount}): ${details.recipeTitles.join(', ') || '(none)'}<br/>` +
      `Meal plans: ${details.mealPlanCount}<br/>` +
      `Grocery lists: ${details.groceryListCount}<br/>` +
      `Pantry items: ${details.pantryItemCount}</p>` +
      `<p><strong>What the requester claimed:</strong><br/>` +
      `Name: ${details.claimedName}<br/>` +
      `A recipe they created: ${details.claimedRecipe ?? '(not given)'}<br/>` +
      `Contact email: ${details.contactEmail}<br/>` +
      `${verifiedLine}<br/>` +
      `Recipes on deletion: ${details.deleteRecipes ? 'Delete them' : 'Leave them as community recipes'}</p>` +
      `<p>${historyLine}</p>` +
      `<p><a href="${approveUrl}">Review the request here</a> — sign in as the MealMate admin account, then choose Approve, Disapprove, or Flag as abuse (the link works for ${daysLabel(timing.tokenTtlDays)}).</p>` +
      `<p>If you approve, the requester and the account owner are both emailed, and the account is deleted ${daysLabel(timing.graceDays)} later unless the owner signs in. If the claim does not match, choose Disapprove — or Flag as abuse if the request looks like a random or abusive one — or ignore this email and nothing happens.</p>`,
  });
  logger.info({ to }, 'account deletion review email sent');
}

/**
 * Tell the requester their deletion was approved. NO sign-in link: the
 * requester cannot sign in (no password), so a link would be useless.
 * Cancelling is by signing in to the account — a reply to this email
 * does nothing (no inbox reads replies), so the text must not promise it.
 */
export async function sendDeletionApprovedToRequester(
  to: string,
  deleteAt: Date
): Promise<void> {
  await sendEmail({
    to,
    subject: 'Your MealMate account deletion was approved',
    text:
      `Your request to delete your MealMate account was approved.\n\n` +
      `The account will be deleted on ${formatDate(deleteAt)}.\n\n` +
      `If you change your mind, sign in to your MealMate account and the deletion will be cancelled.`,
    html:
      `<p>Your request to delete your MealMate account was approved.</p>` +
      `<p>The account will be deleted on ${formatDate(deleteAt)}.</p>` +
      `<p>If you change your mind, sign in to your MealMate account and the deletion will be cancelled.</p>`,
  });
  logger.info({ to }, 'account deletion approved email sent to requester');
}

/**
 * Warn the account owner that a deletion was approved for their account.
 * WITH a sign-in link: the owner can use it (they have the password, or
 * can reset it through this inbox) to sign in and cancel the deletion.
 */
export async function sendDeletionApprovedToAccountOwner(
  to: string,
  deleteAt: Date,
  signInUrl: string
): Promise<void> {
  await sendEmail({
    to,
    subject: 'A MealMate account deletion was approved for your account',
    text:
      `A deletion was requested and approved for your MealMate account.\n\n` +
      `It will be deleted on ${formatDate(deleteAt)}. If this wasn't you, sign in now to cancel it:\n${signInUrl}\n\n` +
      `Signing in at any point before then cancels the deletion.`,
    html:
      `<p>A deletion was requested and approved for your MealMate account.</p>` +
      `<p>It will be deleted on ${formatDate(deleteAt)}. If this wasn't you, <a href="${signInUrl}">sign in now to cancel it</a>.</p>` +
      `<p>Signing in at any point before then cancels the deletion.</p>`,
  });
  logger.info({ to }, 'account deletion approved email sent to account owner');
}

/**
 * Warn the account owner that someone asked to delete their account, with
 * a link to report it as false. The report kills the request and strikes
 * the requester, like the owner's Flag button — and signing in cancels
 * the request anyway, so the owner is never stuck waiting on the report.
 * Only sent for the lost-email path: on the email-access path the owner
 * is the requester, and the confirmation email already covers it.
 */
export async function sendDeletionReportNoticeToVictim(
  to: string,
  accountName: string,
  reportUrl: string,
  timing: Pick<DeletionTiming, 'tokenTtlDays'>
): Promise<void> {
  const signInUrl = `${frontendBaseUrl()}/login`;
  await sendEmail({
    to,
    subject: 'Someone requested deletion of your MealMate account',
    text:
      `Hi ${accountName},\n\n` +
      `Someone who cannot sign in asked to delete your MealMate account.\n\n` +
      `If this wasn't you, report it here (the link works for ${daysLabel(timing.tokenTtlDays)}):\n${reportUrl}\n\n` +
      `Reporting it cancels the request. Signing in to your MealMate account also cancels it:\n${signInUrl}`,
    html:
      `<p>Hi ${accountName},</p>` +
      `<p>Someone who cannot sign in asked to delete your MealMate account.</p>` +
      `<p>If this wasn't you, <a href="${reportUrl}">report it here</a> (the link works for ${daysLabel(timing.tokenTtlDays)}).</p>` +
      `<p>Reporting it cancels the request. <a href="${signInUrl}">Signing in to your MealMate account</a> also cancels it.</p>`,
  });
  logger.info({ to }, 'account deletion report notice email sent to account owner');
}

/**
 * Tell the requester their deletion request was declined. NO sign-in link:
 * the requester cannot sign in, and nothing will be deleted.
 */
export async function sendDeletionDeclinedToRequester(to: string): Promise<void> {
  await sendEmail({
    to,
    subject: 'Your MealMate account deletion request was declined',
    text:
      `Your request to delete your MealMate account was declined.\n\n` +
      `Nothing will be deleted. If you still need this account deleted, you can submit a new request.`,
    html:
      `<p>Your request to delete your MealMate account was declined.</p>` +
      `<p>Nothing will be deleted. If you still need this account deleted, you can submit a new request.</p>`,
  });
  logger.info({ to }, 'account deletion declined email sent to requester');
}

/** One newly broken link/image for the link-check alert email. */
export interface LinkCheckBreakage {
  label: string;
  url: string;
  status: number | 'error';
}

/**
 * Tell the owner the daily link check found something newly broken.
 * Best-effort from the caller's side: this throws on failure, and the
 * caller catches it so a failed alert never fails the check run.
 */
export async function sendLinkCheckAlert(
  to: string,
  broken: LinkCheckBreakage[]
): Promise<void> {
  const lines = broken
    .map(
      (item) =>
        `  - ${item.label}: ${item.url} (${item.status === 'error' ? 'failed to load' : `HTTP ${item.status}`})`
    )
    .join('\n');
  const reviewUrl = `${frontendBaseUrl()}/admin/link-health`;
  await sendEmail({
    to,
    subject: 'MealMate: broken link/image found',
    text:
      `The MealMate link check found ${broken.length === 1 ? 'a broken link or image' : `${broken.length} broken links or images`}:\n\n${lines}\n\n` +
      `See the full report on the link-health page:\n${reviewUrl}\n\n` +
      `Items that stay broken are not emailed again — only newly broken ones are.`,
    html:
      `<p>The MealMate link check found ${broken.length === 1 ? 'a broken link or image' : `${broken.length} broken links or images`}:</p>` +
      `<ul>${broken
        .map(
          (item) =>
            `<li>${item.label}: <a href="${item.url}">${item.url}</a> (${item.status === 'error' ? 'failed to load' : `HTTP ${item.status}`})</li>`
        )
        .join('')}</ul>` +
      `<p><a href="${reviewUrl}">See the full report on the link-health page</a>.</p>` +
      `<p>Items that stay broken are not emailed again — only newly broken ones are.</p>`,
  });
  logger.info({ to, count: broken.length }, 'link check alert email sent');
}

/** Send a password-reset email with the reset link. Throws on failure. */
export async function sendPasswordResetEmail(to: string, resetUrl: string): Promise<void> {
  await sendEmail({
    to,
    subject: 'Reset your MealMate password',
    text:
      `You asked to reset your MealMate password.\n\n` +
      `Reset it here (the link works for 1 hour):\n${resetUrl}\n\n` +
      `If you did not ask for this, you can ignore this email — your password will not change.`,
    html:
      `<p>You asked to reset your MealMate password.</p>` +
      `<p><a href="${resetUrl}">Reset your password</a> (the link works for 1 hour).</p>` +
      `<p>If you did not ask for this, you can ignore this email — your password will not change.</p>`,
  });
  logger.info({ to }, 'password reset email sent');
}
