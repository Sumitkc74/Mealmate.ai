import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useAuthStore } from '@/stores/authStore';
import { api, extractErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { DismissibleHint } from '@/components/ui/DismissibleHint';
import { useCancelOwnDeletion, useDeletionPolicy } from '@/hooks/useAuth';
import { useQueryClient } from '@tanstack/react-query';
import { clearAccountQueryCache, clearGroceryCache } from '@/lib/accountScope';
import { disconnectRealtimeSocket } from '@/lib/realtime';

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

export function ProfilePrivacyPage() {
  usePageMetadata({
    title: 'Manage Personal Data & Consent | MealMate',
    description:
      'Export your account data, manage dietary health consent, update privacy preferences, or request permanent account erasure from MealMate self-service portal.',
  });

  const user = useAuthStore((s) => s.user);
  const scheduledDeletion = useAuthStore((s) => s.scheduledDeletion);
  const logout = useAuthStore((s) => s.logout);
  const navigate = useNavigate();
  const { data: deletionPolicy } = useDeletionPolicy();
  const cancelDeletion = useCancelOwnDeletion();
  const queryClient = useQueryClient();

  // The date the modal promises: now + the live grace period. Until the
  // policy loads, fall back to the generic grace-period wording.
  const scheduledDeleteAt = deletionPolicy
    ? formatDate(
        new Date(
          Date.now() + deletionPolicy.graceDays * 24 * 60 * 60 * 1000
        ).toISOString()
      )
    : null;

  const [exportLoading, setExportLoading] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [showDeleteModal, setShowDeleteModal] = useState(false);
  const [deleteRecipes, setDeleteRecipes] = useState(false);
  const [confirmInput, setConfirmInput] = useState('');
  const [exportPassword, setExportPassword] = useState('');
  const [deletePassword, setDeletePassword] = useState('');
  const [feedbackMessage, setFeedbackMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // The confirmation word matches the recipe choice: type LEAVE to keep the
  // recipes in the library, or DELETE to remove them too.
  const confirmWord = deleteRecipes ? 'DELETE' : 'LEAVE';

  async function handleExportData() {
    if (!exportPassword) {
      setErrorMessage('Enter your password to confirm the data export.');
      return;
    }
    setExportLoading(true);
    setFeedbackMessage(null);
    setErrorMessage(null);
    try {
      const response = await api.post(
        '/auth/me/export',
        { password: exportPassword },
        { responseType: 'blob' }
      );
      const blob = new Blob([response.data], { type: 'application/json' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `mealmate-data-export-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
      setExportPassword('');
      setFeedbackMessage('Your data export archive has been downloaded successfully.');
    } catch (err) {
      setErrorMessage(extractErrorMessage(err, 'Failed to export your data archive.'));
    } finally {
      setExportLoading(false);
    }
  }

  async function handleRecoverAccount() {
    setFeedbackMessage(null);
    setErrorMessage(null);
    try {
      await cancelDeletion.mutateAsync();
      setFeedbackMessage(
        'Your account has been recovered — the scheduled deletion was cancelled. Nothing will be deleted.'
      );
    } catch (err) {
      setErrorMessage(
        extractErrorMessage(err, 'Could not recover your account. Please try again.')
      );
    }
  }

  async function handleDeleteAccount() {
    if (confirmInput.trim().toUpperCase() !== confirmWord) {
      setErrorMessage(`Please type ${confirmWord} exactly to confirm account deletion.`);
      return;
    }
    if (!deletePassword) {
      setErrorMessage('Enter your password to confirm account deletion.');
      return;
    }

    setDeleteLoading(true);
    setErrorMessage(null);
    try {
      const { data } = await api.delete<{ deleteAt?: string }>('/auth/me', {
        data: { deleteRecipes, password: deletePassword },
      });
      const deleteOn = data.deleteAt ? formatDate(data.deleteAt) : scheduledDeleteAt;
      // Account delete drops caches/socket exactly like logout: nothing
      // from the deleted account may be served to the next identity.
      clearAccountQueryCache(queryClient);
      clearGroceryCache();
      disconnectRealtimeSocket();
      logout();
      navigate('/login', {
        replace: true,
        state: {
          message:
            `Your account deletion is scheduled` +
            (deleteOn ? ` — it will be permanently deleted on ${deleteOn}.` : '.') +
            ' To cancel, sign in and choose Recover my account; signing in alone does not cancel it.',
        },
      });
    } catch (err) {
      setErrorMessage(extractErrorMessage(err, 'Could not delete your account. Please try again.'));
      setDeleteLoading(false);
    }
  }

  if (!user) {
    return (
      <div className="mx-auto max-w-md py-12 text-center space-y-4">
        <h2 className="font-serif text-2xl font-semibold text-ink">Sign in required</h2>
        <p className="text-sm text-ink-soft">Please sign in to manage your privacy settings and exercise data rights.</p>
        <Link to="/login" className="inline-block rounded-full bg-ink px-6 py-2.5 text-sm font-semibold text-canvas">
          Sign In
        </Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl py-6 space-y-8 text-ink">
      <header className="border-b border-line pb-5 space-y-2">
        <p className="mm-eyebrow">Data Subject Rights &amp; Privacy</p>
        <h1 className="font-serif text-3xl font-semibold tracking-tight text-ink">
          Privacy &amp; Data Management Portal
        </h1>
        <p className="text-sm text-ink-soft leading-relaxed">
          Manage your personal data, exercise your GDPR/CCPA statutory rights, download your portability archive, or permanently erase your account.
        </p>
      </header>

      {feedbackMessage && (
                <Alert variant="success">
          {feedbackMessage}
        </Alert>
      )}

      {errorMessage && (
                <Alert variant="error">
          {errorMessage}
        </Alert>
      )}

      {/* ──────── What & Why Data is Collected ──────── */}
      <section className="space-y-4 rounded-2xl border border-line bg-card p-6 shadow-soft">
        <h2 className="font-serif text-xl font-semibold text-ink">What Data We Currently Hold About You</h2>
        <div className="grid md:grid-cols-2 gap-4 text-xs">
          <div className="border border-line rounded-xl p-3 bg-canvas space-y-1">
            <span className="font-semibold text-ink">Account Profile</span>
            <p className="text-ink-soft">Name: {user.name}</p>
            <p className="text-ink-soft">Email: {user.email}</p>
            <p className="text-ink-mute text-[11px] mt-1">Purpose: Account authentication and transactional notifications.</p>
          </div>

          <div className="border border-line rounded-xl p-3 bg-canvas space-y-1">
            <span className="font-semibold text-ink">Dietary &amp; Allergy Data</span>
            <p className="text-ink-soft">
              Preferences: {user.dietaryPreferences?.length ? user.dietaryPreferences.join(', ') : 'None specified'}
            </p>
            <p className="text-ink-soft">
              Allergies: {user.allergies?.length ? user.allergies.join(', ') : 'None specified'}
            </p>
            <p className="text-ink-mute text-[11px] mt-1">Purpose: Used strictly with your explicit consent to filter safe recipes.</p>
          </div>

          <div className="border border-line rounded-xl p-3 bg-canvas space-y-1">
            <span className="font-semibold text-ink">Pantry Ingredients</span>
            <p className="text-ink-soft">
              {user.pantry?.length ?? 0} tracked item(s) in your digital pantry.
            </p>
            <p className="text-ink-mute text-[11px] mt-1">Purpose: Prevents duplicate grocery purchases and calculates waste reduction.</p>
          </div>

          <div className="border border-line rounded-xl p-3 bg-canvas space-y-1">
            <span className="font-semibold text-ink">Meal Plans &amp; Groceries</span>
            <p className="text-ink-soft">Active weekly schedules and custom lists.</p>
            <p className="text-ink-mute text-[11px] mt-1">Purpose: Powering the interactive meal planner grid and PDF export.</p>
          </div>
        </div>
      </section>

      {/* ──────── Right to Data Portability ──────── */}
      <section className="space-y-4 rounded-2xl border border-line bg-card p-6 shadow-soft">
        <div className="space-y-1">
          <h2 className="font-serif text-xl font-semibold text-ink">Download Your Data Archive (Data Portability)</h2>
          <p className="text-xs text-ink-soft leading-relaxed">
            Download everything MealMate stores about you as a JSON file.
          </p>
          <DismissibleHint hintKey="profile-data-export" className="mt-2">
            Under GDPR Article 20 and CCPA, you have the right to receive
            all personal data you provided to us in a structured, commonly
            used, and machine-readable JSON format.
          </DismissibleHint>
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <label htmlFor="export-password" className="block text-xs font-medium text-ink">
              Password for export
            </label>
            <input
              id="export-password"
              type="password"
              autoComplete="current-password"
              value={exportPassword}
              onChange={(e) => setExportPassword(e.target.value)}
              className="h-11 w-56 rounded-xl border border-line-strong px-3.5 text-base sm:text-sm text-ink focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-200"
            />
          </div>
          <Button
            type="button"
            onClick={handleExportData}
            loading={exportLoading}
            disabled={!exportPassword}
            variant="secondary"
            className="text-xs"
          >
            Export Complete Personal Data (.JSON)
          </Button>
        </div>
      </section>

      {/* ──────── Right to Erasure / Delete Account ──────── */}
      <section className="space-y-4 rounded-2xl border border-red-200 bg-red-50/30 p-6">
        <div className="space-y-1">
          <h2 className="font-serif text-xl font-semibold text-red-950">Delete Account &amp; Personal Data (Right to be Forgotten)</h2>
          <p className="text-xs text-red-900/80 leading-relaxed">
            Permanently deletes your profile, credentials, pantry, and meal
            plans after a grace period. You can recover your account any
            time before then by signing in and choosing Recover my
            account — signing in alone does not cancel the deletion.
          </p>
          <DismissibleHint hintKey="profile-delete-account" className="mt-2">
            Your recipes stay in the shared library as community recipes
            unless you choose to delete them too.
          </DismissibleHint>
        </div>
        {scheduledDeletion ? (
          <Alert variant="warning">
            <div className="space-y-3">
              <p>
                Your account was requested for deletion on{' '}
                {formatDate(scheduledDeletion.requestedAt)} and will be
                permanently deleted on {formatDate(scheduledDeletion.deleteAt)}.
              </p>
              <div>
                <Button
                  type="button"
                  size="sm"
                  loading={cancelDeletion.isPending}
                  onClick={handleRecoverAccount}
                >
                  Recover my account
                </Button>
              </div>
            </div>
          </Alert>
        ) : (
          <div>
            <button
              type="button"
              onClick={() => setShowDeleteModal(true)}
              className="rounded-full bg-red-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-red-700 transition"
            >
              Delete My Account &amp; All Data
            </button>
          </div>
        )}
      </section>

      {/* ──────── Delete Confirmation Modal ──────── */}
      {showDeleteModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="delete-dialog-title"
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-ink/40 backdrop-blur-sm"
        >
          <div className="relative w-full max-w-md rounded-2xl border border-line bg-card p-6 shadow-2xl space-y-5 animate-in fade-in zoom-in-95 duration-200">
            <div>
              <h3 id="delete-dialog-title" className="font-serif text-xl font-semibold text-red-900">
                Confirm Account &amp; Data Deletion
              </h3>
              <p className="mt-2 text-xs text-ink-soft leading-relaxed">
                Your account will be permanently deleted{' '}
                {scheduledDeleteAt ? `on ${scheduledDeleteAt}` : 'after the grace period ends'}. You can
                recover it any time before then by signing in and choosing
                Recover my account — signing in alone does not cancel the
                deletion. Your recipes
                stay in the shared library as community recipes unless you
                choose to delete them below.
              </p>
            </div>

            <fieldset className="space-y-2">
              <legend className="text-xs font-medium text-ink">What should happen to your recipes?</legend>
              <label className="flex items-start gap-2 rounded-xl border border-line bg-canvas px-3 py-2 text-xs cursor-pointer">
                <input
                  type="radio"
                  name="delete-recipes-choice"
                  value="leave"
                  checked={!deleteRecipes}
                  onChange={() => setDeleteRecipes(false)}
                  className="mt-0.5 accent-red-600"
                />
                <span>
                  <span className="block font-medium text-ink">Leave</span>
                  <span className="block text-ink-soft">
                    My recipes stay in the shared library as community recipes, and anyone signed in can edit them.
                  </span>
                </span>
              </label>
              <label className="flex items-start gap-2 rounded-xl border border-line bg-canvas px-3 py-2 text-xs cursor-pointer">
                <input
                  type="radio"
                  name="delete-recipes-choice"
                  value="delete"
                  checked={deleteRecipes}
                  onChange={() => setDeleteRecipes(true)}
                  className="mt-0.5 accent-red-600"
                />
                <span>
                  <span className="block font-medium text-ink">Delete</span>
                  <span className="block text-ink-soft">
                    My recipes are permanently removed from the library.
                  </span>
                </span>
              </label>
            </fieldset>

            <div className="space-y-2">
              <label htmlFor="confirm-delete-input" className="block text-xs font-medium text-ink">
                Type <strong className="font-bold text-red-700">{confirmWord}</strong> to confirm:
              </label>
              <input
                id="confirm-delete-input"
                type="text"
                value={confirmInput}
                onChange={(e) => setConfirmInput(e.target.value)}
                placeholder={confirmWord}
                className="h-11 w-full rounded-xl border border-line-strong px-3.5 text-base sm:text-sm text-ink focus:border-red-600 focus:outline-none focus:ring-2 focus:ring-red-100"
              />
            </div>

            <div className="space-y-2">
              <label htmlFor="delete-password" className="block text-xs font-medium text-ink">
                Confirm your password:
              </label>
              <input
                id="delete-password"
                type="password"
                autoComplete="current-password"
                value={deletePassword}
                onChange={(e) => setDeletePassword(e.target.value)}
                className="h-11 w-full rounded-xl border border-line-strong px-3.5 text-base sm:text-sm text-ink focus:border-red-600 focus:outline-none focus:ring-2 focus:ring-red-100"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-line">
              <button
                type="button"
                onClick={() => {
                  setShowDeleteModal(false);
                  setConfirmInput('');
                  setDeletePassword('');
                  setDeleteRecipes(false);
                }}
                className="px-3 py-2 text-xs font-medium text-ink-soft hover:text-ink"
              >
                Cancel
              </button>
              <Button
                type="button"
                onClick={handleDeleteAccount}
                loading={deleteLoading}
                disabled={confirmInput.trim().toUpperCase() !== confirmWord || !deletePassword}
                className="bg-red-600 hover:bg-red-700 text-white text-xs px-4"
              >
                Schedule deletion
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
