import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import {
  listAdminUsers,
  getAdminUserDetail,
  deleteAdminUser,
  changeAdminUserRole,
  sendAdminPasswordReset,
  signOutAdminUser,
  unlockAdminUser,
} from '../services/adminUsers';
import { parsePagination } from '../utils/pagination';
import type { AdminUserRoleInput } from '../validators/adminSchemas';

/**
 * Admin user list: every account, newest first, with lock state. The
 * search box filters by email or name on the server (?search=).
 */
export const getAdminUsers = asyncHandler(async (req, res) => {
  const query = req.query as Record<string, string | undefined>;
  const { items: users, total, limit, offset } = await listAdminUsers(
    query.search,
    parsePagination(query, 100)
  );
  res.json({ success: true, users, total, limit, offset });
});

/** One user with ownership counts and any scheduled deletion. */
export const getAdminUser = asyncHandler<{ id: string }>(async (req, res) => {
  const detail = await getAdminUserDetail(req.params.id);
  if (!detail) throw AppError.notFound('No user with that id.');
  res.json({ success: true, user: detail });
});

/**
 * Delete a user (admin only). Recipes are left as community recipes —
 * there is no delete-recipes option in this version. The guards live
 * in the service (own account, last remaining admin).
 */
export const deleteAdminUserHandler = asyncHandler<{ id: string }>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const deleted = await deleteAdminUser(req.user.sub, req.params.id);
  res.json({
    success: true,
    message: `Account ${deleted.email} deleted. Their recipes were left as community recipes.`,
    user: { id: req.params.id, email: deleted.email },
  });
});

/**
 * Change a user's role. The service bumps tokenVersion, so the user's
 * sessions are invalidated and they sign in again with the new role.
 */
export const changeAdminUserRoleHandler = asyncHandler<
  { id: string },
  unknown,
  AdminUserRoleInput
>(async (req, res) => {
  if (!req.user) throw AppError.unauthorized();
  const user = await changeAdminUserRole(
    req.user.sub,
    req.params.id,
    req.body.role
  );
  res.json({ success: true, user });
});

/**
 * Send a user a password-reset email (admin only). The response is
 * generic by design — it never says whether an email went out.
 */
export const sendAdminPasswordResetHandler = asyncHandler<{ id: string }>(async (req, res) => {
  await sendAdminPasswordReset(req.params.id);
  res.json({
    success: true,
    message:
      'If the account can receive email, a password reset link is on its way.',
  });
});

/** Force sign-out: invalidates every session the user holds. */
export const signOutAdminUserHandler = asyncHandler<{ id: string }>(async (req, res) => {
  const user = await signOutAdminUser(req.params.id);
  res.json({
    success: true,
    message: `Signed out ${user.email} on all devices.`,
    user,
  });
});

/** Clear a login lockout early (audit item #2). */
export const unlockAdminUserHandler = asyncHandler<{ id: string }>(async (req, res) => {
  const user = await unlockAdminUser(req.params.id);
  res.json({
    success: true,
    message: `Account ${user.email} unlocked.`,
    user,
  });
});
