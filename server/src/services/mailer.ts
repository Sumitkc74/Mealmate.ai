import { env } from '../config/env';
import { logger } from '../config/logger';

/**
 * Outgoing mail goes through the Resend HTTP API, not SMTP: Gmail's SMTP
 * port is blocked from Render (the connection hung for ~2 min, then 500ed,
 * breaking forgot-password and the deletion emails), while an HTTPS POST
 * to api.resend.com works. Only the transport changed — the senders,
 * subjects and bodies are exactly as they were.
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

/** The inbox the owner reads for account notices (including deletions). */
export function ownerInbox(): string {
  return env.OWNER_EMAIL ?? env.SMTP_USER ?? '';
}

/**
 * Escape a value interpolated into an HTML email body. Recipe titles
 * (link-check alert labels) and account emails are user-controlled: a
 * title like `<a href="https://evil.example">verify</a>` must render
 * as text in the owner's inbox, not as live HTML. Applied to every
 * interpolation into `html:` below, URLs included (attribute context).
 * Plain-text bodies and subjects are not escaped.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Plain-English reason a checked link/image is broken (no status codes). */
function describeLinkStatus(status: number | 'error'): string {
  if (status === 'error') return 'failed to load';
  if (status === 404 || status === 410) return 'page or image not found';
  if (status === 401 || status === 403) return 'access was refused';
  if (status >= 500) return 'the other site had a problem';
  return 'the link did not work';
}

function formatDate(d: Date): string {
  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

/**
 * Tell the account owner their account is scheduled for deletion. WITH a
 * sign-in link: signing in and choosing Recover my account before the
 * date is how the deletion is cancelled (signing in alone does not). The recipes line states the choice made at scheduling, so
 * there is no surprise at the end of the grace period. Throws on failure
 * — callers treat it as best-effort.
 */
export async function sendDeletionScheduledToAccountOwner(
  to: string,
  deleteAt: Date,
  deleteRecipes: boolean,
  signInUrl: string
): Promise<void> {
  const recipesLine = deleteRecipes
    ? 'Your recipes will be deleted with your account.'
    : 'Your recipes will stay in the shared library as community recipes.';
  await sendEmail({
    to,
    subject: 'Your MealMate account is scheduled for deletion',
    text:
      `You asked to delete your MealMate account.\n\n` +
      `It will be permanently deleted on ${formatDate(deleteAt)}. ${recipesLine}\n\n` +
      `If you change your mind, sign in before then and choose Recover my account to cancel it — signing in alone does not cancel the deletion:\n${signInUrl}\n\n` +
      `If this wasn't you, sign in now and choose Recover my account.`,
    html:
      `<p>You asked to delete your MealMate account.</p>` +
      `<p>It will be permanently deleted on ${formatDate(deleteAt)}. ${recipesLine}</p>` +
      `<p>If you change your mind, <a href="${escapeHtml(signInUrl)}">sign in before then</a> and choose Recover my account to cancel it — signing in alone does not cancel the deletion.</p>` +
      `<p>If this wasn't you, sign in now and choose Recover my account.</p>`,
  });
  logger.info({ to }, 'account deletion scheduled email sent to account owner');
}

/**
 * Tell the admin an account was scheduled for deletion: the account
 * email, the deletion date, and the recipe choice. The admin needs no
 * link — a scheduled deletion is visible (and cancellable) in the
 * deletion-requests list. Throws on failure — callers treat it as
 * best-effort.
 */
export async function sendDeletionScheduledToAdmin(
  to: string,
  accountEmail: string,
  deleteAt: Date,
  deleteRecipes: boolean
): Promise<void> {
  const recipesLine = deleteRecipes
    ? 'Their recipes will be deleted with the account.'
    : 'Their recipes will stay in the shared library as community recipes.';
  await sendEmail({
    to,
    subject: `MealMate account scheduled for deletion: ${accountEmail}`,
    text:
      `${accountEmail} scheduled their MealMate account for deletion.\n\n` +
      `It will be permanently deleted on ${formatDate(deleteAt)}. ${recipesLine}\n\n` +
      `The owner can cancel it by signing in before then and choosing Recover my account (signing in alone does not cancel it); you can also cancel it from the admin deletion requests page in the app.`,
    html:
      `<p>${escapeHtml(accountEmail)} scheduled their MealMate account for deletion.</p>` +
      `<p>It will be permanently deleted on ${formatDate(deleteAt)}. ${recipesLine}</p>` +
      `<p>The owner can cancel it by signing in before then and choosing Recover my account (signing in alone does not cancel it); you can also cancel it from the admin deletion requests page in the app.</p>`,
  });
  logger.info({ to, accountEmail }, 'account deletion scheduled email sent to admin');
}

/**
 * Tell the account owner their scheduled deletion was cancelled — they
 * recovered the account. Nothing will be deleted. Throws on failure —
 * callers treat it as best-effort.
 */
export async function sendDeletionRecoveredToAccountOwner(to: string): Promise<void> {
  await sendEmail({
    to,
    subject: 'Your MealMate account deletion was cancelled',
    text:
      `Your MealMate account deletion was cancelled — you recovered your account.\n\n` +
      `Nothing will be deleted. If you still want the account deleted, you can schedule it again from the Privacy page.`,
    html:
      `<p>Your MealMate account deletion was cancelled — you recovered your account.</p>` +
      `<p>Nothing will be deleted. If you still want the account deleted, you can schedule it again from the Privacy page.</p>`,
  });
  logger.info({ to }, 'account deletion recovered email sent to account owner');
}

/**
 * Tell the admin a scheduled deletion was cancelled: the account email
 * and that the owner recovered it. Throws on failure — callers treat it
 * as best-effort.
 */
export async function sendDeletionRecoveredToAdmin(
  to: string,
  accountEmail: string
): Promise<void> {
  await sendEmail({
    to,
    subject: `MealMate account deletion cancelled: ${accountEmail}`,
    text:
      `${accountEmail} recovered their MealMate account — the scheduled deletion was cancelled.\n\n` +
      `Nothing will be deleted.`,
    html:
      `<p>${escapeHtml(accountEmail)} recovered their MealMate account — the scheduled deletion was cancelled.</p>` +
      `<p>Nothing will be deleted.</p>`,
  });
  logger.info({ to, accountEmail }, 'account deletion recovered email sent to admin');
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
    .map((item) => `  - ${item.label}: ${item.url} (${describeLinkStatus(item.status)})`)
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
            `<li>${escapeHtml(item.label)}: <a href="${escapeHtml(item.url)}">${escapeHtml(item.url)}</a> (${describeLinkStatus(item.status)})</li>`
        )
        .join('')}</ul>` +
      `<p><a href="${escapeHtml(reviewUrl)}">See the full report on the link-health page</a>.</p>` +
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
      `Use this link to reset your MealMate password. It works for 1 hour:\n${resetUrl}\n\n` +
      `If you did not ask for this, you can ignore this email — your password will not change.`,
    html:
      `<p>Use this link to reset your MealMate password. It works for 1 hour:</p>` +
      `<p><a href="${escapeHtml(resetUrl)}">Reset your password</a></p>` +
      `<p>If you did not ask for this, you can ignore this email — your password will not change.</p>`,
  });
  logger.info({ to }, 'password reset email sent');
}

/** Tell an affected user a recipe they saved/planned changed. Throws on failure. */
export async function sendRecipeNoticeEmail(
  to: string,
  recipeTitle: string,
  message: string
): Promise<void> {
  await sendEmail({
    to,
    subject: `MealMate recipe update: ${recipeTitle}`,
    text: `${message}\n\nOpen MealMate to see your recipes:\n${frontendBaseUrl()}/recipes`,
    html:
      `<p>${escapeHtml(message)}</p>` +
      `<p><a href="${escapeHtml(`${frontendBaseUrl()}/recipes`)}">Open MealMate</a> to see your recipes.</p>`,
  });
  logger.info({ to }, 'recipe notice email sent');
}
