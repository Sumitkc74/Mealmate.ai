import { useState } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  useAdminUsers,
  useAdminUser,
  useDeleteAdminUser,
  useChangeAdminUserRole,
  useSendAdminPasswordReset,
  useSignOutAdminUser,
  useUnlockAdminUser,
  type AdminUserItem,
} from '@/hooks/useAdminUsers';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { DismissibleHint } from '@/components/ui/DismissibleHint';
import type { Role } from '@/types';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

const ROLE_PILL: Record<string, string> = {
  admin: 'border-brand-200 bg-brand-50 text-brand-800',
  user: 'border-line bg-canvas text-ink-soft',
};

type ConfirmAction = 'delete' | 'signout';

/**
 * Admin-only users list: every account, newest first, with lock state.
 * Expanding a row shows ownership counts, any scheduled deletion, and
 * the actions — delete, role change, password reset, forced sign-out,
 * and lockout unlock. Delete and role changes are the guarded ones:
 * an admin cannot delete their own account or demote the last admin.
 *
 * Guard mirrors the other admin pages: a signed-out visitor goes to
 * sign in, and a signed-in non-admin is told the page needs the admin
 * account.
 */
export function AdminUsersPage() {
  usePageMetadata({
    title: 'Users | MealMate',
    description: 'Admin list of MealMate accounts.',
  });

  const user = useAuthStore((s) => s.user);
  const [search, setSearch] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const usersQuery = useAdminUsers(search);
  const deleteUser = useDeleteAdminUser();
  const changeRole = useChangeAdminUserRole();
  const sendReset = useSendAdminPasswordReset();
  const signOutUser = useSignOutAdminUser();
  const unlockUser = useUnlockAdminUser();
  const [confirming, setConfirming] = useState<{
    action: ConfirmAction;
    userId: string;
  } | null>(null);
  const [confirmingRole, setConfirmingRole] = useState<{
    userId: string;
    role: Role;
  } | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!user) {
    return <Navigate to="/login" replace state={{ from: '/admin/users' }} />;
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Users
          </h1>
          <Alert variant="error" className="mt-6">
            You&apos;re signed in, but the users list needs the admin
            account. Sign in as the admin account.
          </Alert>
          <Link
            to="/login?returnTo=%2Fadmin%2Fusers"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  const users = usersQuery.data ?? [];
  const isSelf = (item: AdminUserItem) => item.id === user.id;

  function clearFeedback() {
    setActionError(null);
    setNotice(null);
  }

  async function confirmDelete(item: AdminUserItem) {
    clearFeedback();
    try {
      const result = await deleteUser.mutateAsync(item.id);
      setConfirming(null);
      if (expandedId === item.id) setExpandedId(null);
      setNotice(result.message);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not delete the account.'));
    }
  }

  async function confirmRoleChange(item: AdminUserItem, role: Role) {
    clearFeedback();
    try {
      await changeRole.mutateAsync({ userId: item.id, role });
      setConfirmingRole(null);
      setNotice(
        `${item.email} is now ${role === 'admin' ? 'an admin' : 'a regular user'}. Their sessions were ended, so they sign in again with the new role.`
      );
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not change the role.')
      );
    }
  }

  async function confirmSignOut(item: AdminUserItem) {
    clearFeedback();
    try {
      const result = await signOutUser.mutateAsync(item.id);
      setConfirming(null);
      setNotice(result.message);
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not sign the user out.')
      );
    }
  }

  async function handleSendReset(item: AdminUserItem) {
    clearFeedback();
    try {
      const result = await sendReset.mutateAsync(item.id);
      setNotice(result.message);
    } catch (err) {
      setActionError(
        extractErrorMessage(err, 'Could not send the password reset.')
      );
    }
  }

  async function handleUnlock(item: AdminUserItem) {
    clearFeedback();
    try {
      const result = await unlockUser.mutateAsync(item.id);
      setNotice(result.message);
    } catch (err) {
      setActionError(extractErrorMessage(err, 'Could not unlock the account.'));
    }
  }

  return (
    <div className="mx-auto mt-6 w-full max-w-4xl">
      <AdminNav />
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Users
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Every account, newest first.
        </p>
        <DismissibleHint hintKey="admin-users-intro" className="mt-3">
          Delete a user here when they ask by email — their recipes stay as
          community recipes. Changing a role or signing someone out ends
          their sessions immediately.
        </DismissibleHint>

        <div className="mt-6">
          <label
            htmlFor="user-search"
            className="block text-sm font-medium text-ink"
          >
            Search
          </label>
          <input
            id="user-search"
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by email or name…"
            className="mt-1 h-11 w-full rounded-md border border-line bg-canvas px-3.5 text-base text-ink sm:text-sm outline-none transition placeholder:text-ink-mute focus:border-brand-500 focus:ring-2 focus:ring-brand-200"
          />
        </div>

        {usersQuery.isPending ? (
          <p className="mt-6 text-sm text-ink-soft">Loading…</p>
        ) : usersQuery.isError ? (
          <Alert variant="error" className="mt-6">
            Could not load users. Please try again.
          </Alert>
        ) : (
          <>
            {notice && (
              <Alert variant="success" className="mt-6">
                {notice}
              </Alert>
            )}
            {actionError && (
              <Alert variant="error" className="mt-6">
                {actionError}
              </Alert>
            )}

            {users.length === 0 ? (
              <p className="mt-6 text-sm text-ink-soft">
                {search.trim()
                  ? 'No users match your search.'
                  : 'No users yet.'}
              </p>
            ) : (
              <ul className="mt-6 flex flex-col gap-4">
                {users.map((item) => (
                  <AdminUserRow
                    key={item.id}
                    item={item}
                    expanded={expandedId === item.id}
                    isSelf={isSelf(item)}
                    onToggle={() =>
                      setExpandedId((current) =>
                        current === item.id ? null : item.id
                      )
                    }
                    confirming={confirming}
                    confirmingRole={confirmingRole}
                    deletePending={deleteUser.isPending}
                    rolePending={changeRole.isPending}
                    signOutPending={signOutUser.isPending}
                    resetPending={sendReset.isPending}
                    unlockPending={unlockUser.isPending}
                    onAskConfirm={(action) => {
                      clearFeedback();
                      setConfirming({ action, userId: item.id });
                    }}
                    onCancelConfirm={() => setConfirming(null)}
                    onAskRoleChange={(role) => {
                      clearFeedback();
                      setConfirmingRole({ userId: item.id, role });
                    }}
                    onCancelRoleChange={() => setConfirmingRole(null)}
                    onConfirmDelete={() => void confirmDelete(item)}
                    onConfirmRoleChange={(role) =>
                      void confirmRoleChange(item, role)
                    }
                    onConfirmSignOut={() => void confirmSignOut(item)}
                    onSendReset={() => void handleSendReset(item)}
                    onUnlock={() => void handleUnlock(item)}
                  />
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </div>
  );
}

interface AdminUserRowProps {
  item: AdminUserItem;
  expanded: boolean;
  isSelf: boolean;
  onToggle: () => void;
  confirming: { action: ConfirmAction; userId: string } | null;
  confirmingRole: { userId: string; role: Role } | null;
  deletePending: boolean;
  rolePending: boolean;
  signOutPending: boolean;
  resetPending: boolean;
  unlockPending: boolean;
  onAskConfirm: (action: ConfirmAction) => void;
  onCancelConfirm: () => void;
  onAskRoleChange: (role: Role) => void;
  onCancelRoleChange: () => void;
  onConfirmDelete: () => void;
  onConfirmRoleChange: (role: Role) => void;
  onConfirmSignOut: () => void;
  onSendReset: () => void;
  onUnlock: () => void;
}

function AdminUserRow({
  item,
  expanded,
  isSelf,
  onToggle,
  confirming,
  confirmingRole,
  deletePending,
  rolePending,
  signOutPending,
  resetPending,
  unlockPending,
  onAskConfirm,
  onCancelConfirm,
  onAskRoleChange,
  onCancelRoleChange,
  onConfirmDelete,
  onConfirmRoleChange,
  onConfirmSignOut,
  onSendReset,
  onUnlock,
}: AdminUserRowProps) {
  const detailQuery = useAdminUser(expanded ? item.id : null);
  const [pendingRole, setPendingRole] = useState<Role>(item.role);
  const confirmingThis =
    confirming?.userId === item.id ? confirming.action : null;
  const confirmingRoleThis =
    confirmingRole?.userId === item.id ? confirmingRole.role : null;

  return (
    <li className="rounded-xl border border-line bg-canvas-soft px-4 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">
            {item.name}
            {isSelf ? ' (you)' : ''}
          </p>
          <p className="text-sm text-ink-soft">{item.email}</p>
        </div>
        <div className="flex items-center gap-2">
          <span
            className={`rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
              ROLE_PILL[item.role] ?? 'border-line bg-canvas text-ink-soft'
            }`}
          >
            {item.role === 'admin' ? 'Admin' : 'User'}
          </span>
          {item.locked && (
            <span className="rounded-full border border-rose-200 bg-rose-50 px-2.5 py-0.5 text-xs font-semibold text-rose-800">
              Locked
            </span>
          )}
          <Button size="sm" variant="secondary" onClick={onToggle}>
            {expanded ? 'Hide details' : 'Details'}
          </Button>
        </div>
      </div>

      {expanded && (
        <div className="mt-4 border-t border-line pt-3">
          {detailQuery.isPending ? (
            <p className="text-sm text-ink-soft">Loading details…</p>
          ) : detailQuery.isError || !detailQuery.data ? (
            <Alert variant="error">
              Could not load this user&apos;s details.
            </Alert>
          ) : (
            <>
              <dl className="space-y-1.5 text-sm">
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Joined</dt>
                  <dd className="text-ink">
                    {formatDate(detailQuery.data.createdAt)}
                  </dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Last sign-in</dt>
                  <dd className="text-ink">
                    {detailQuery.data.lastSignInAt
                      ? formatDate(detailQuery.data.lastSignInAt)
                      : 'Never'}
                  </dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Recipes</dt>
                  <dd className="text-ink">{detailQuery.data.recipeCount}</dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Meal plans</dt>
                  <dd className="text-ink">
                    {detailQuery.data.mealPlanCount}
                  </dd>
                </div>
                <div className="flex gap-3">
                  <dt className="w-24 shrink-0 text-ink-soft">Grocery lists</dt>
                  <dd className="text-ink">
                    {detailQuery.data.groceryListCount}
                  </dd>
                </div>
                {detailQuery.data.scheduledDeletion && (
                  <div className="flex gap-3">
                    <dt className="w-24 shrink-0 text-ink-soft">Deletes on</dt>
                    <dd className="text-ink">
                      {formatDate(detailQuery.data.scheduledDeletion.deleteAt)}
                      {detailQuery.data.scheduledDeletion.heldForReview &&
                        ' (held for review)'}
                    </dd>
                  </div>
                )}
                {detailQuery.data.failedLoginAttempts > 0 && (
                  <div className="flex gap-3">
                    <dt className="w-24 shrink-0 text-ink-soft">
                      Failed sign-ins
                    </dt>
                    <dd className="text-ink">
                      {detailQuery.data.failedLoginAttempts}
                    </dd>
                  </div>
                )}
              </dl>

              <div className="mt-4 flex flex-col gap-3 border-t border-line pt-3">
                <div className="flex flex-wrap items-center gap-2">
                  <label
                    htmlFor={`role-${item.id}`}
                    className="text-sm font-medium text-ink"
                  >
                    Role
                  </label>
                  <select
                    id={`role-${item.id}`}
                    value={pendingRole}
                    onChange={(e) =>
                      setPendingRole(e.target.value as Role)
                    }
                    disabled={isSelf}
                    className="h-11 rounded-xl border border-line bg-canvas px-3 text-base text-ink sm:text-sm disabled:opacity-50"
                  >
                    <option value="user">User</option>
                    <option value="admin">Admin</option>
                  </select>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={isSelf || pendingRole === item.role}
                    onClick={() => onAskRoleChange(pendingRole)}
                  >
                    Change role
                  </Button>
                  {isSelf && (
                    <span className="text-xs text-ink-soft">
                      You cannot change your own role.
                    </span>
                  )}
                </div>
                {confirmingRoleThis && (
                  <div>
                    <p className="text-sm text-ink-soft">
                      Change {item.email}&apos;s role to{' '}
                      {confirmingRoleThis === 'admin' ? 'admin' : 'user'}?
                      Their sessions end immediately.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        loading={rolePending}
                        onClick={() => onConfirmRoleChange(confirmingRoleThis)}
                      >
                        Confirm role change
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={onCancelRoleChange}
                      >
                        Keep role
                      </Button>
                    </div>
                  </div>
                )}

                <div className="flex flex-wrap gap-2">
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={resetPending}
                    onClick={onSendReset}
                  >
                    Send password reset
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={signOutPending}
                    onClick={() => onAskConfirm('signout')}
                  >
                    Sign out everywhere
                  </Button>
                  {item.locked && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={unlockPending}
                      onClick={onUnlock}
                    >
                      Unlock account
                    </Button>
                  )}
                  {!isSelf && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => onAskConfirm('delete')}
                    >
                      Delete account
                    </Button>
                  )}
                </div>
                {confirmingThis === 'signout' && (
                  <div>
                    <p className="text-sm text-ink-soft">
                      Sign out {item.email} on all devices?
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        loading={signOutPending}
                        onClick={onConfirmSignOut}
                      >
                        Confirm sign-out
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={onCancelConfirm}
                      >
                        Keep signed in
                      </Button>
                    </div>
                  </div>
                )}
                {confirmingThis === 'delete' && (
                  <div>
                    <p className="text-sm text-ink-soft">
                      Delete {item.email}? Their meal plans and grocery lists
                      are deleted, their recipes stay as community recipes,
                      and this cannot be undone.
                    </p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        loading={deletePending}
                        onClick={onConfirmDelete}
                      >
                        Confirm delete
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={onCancelConfirm}
                      >
                        Keep account
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}
