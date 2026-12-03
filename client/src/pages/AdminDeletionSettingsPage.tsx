import { useEffect, useState, type FormEvent } from 'react';
import { AdminNav } from '@/components/admin/AdminNav';
import { Link, Navigate } from 'react-router-dom';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import { Alert } from '@/components/ui/Alert';
import {
  useDeletionSettings,
  useUpdateDeletionSettings,
  type DeletionSettings,
} from '@/hooks/useDeletionSettings';
import {
  useSecuritySettings,
  useUpdateSecuritySettings,
  type SecuritySettings,
} from '@/hooks/useSecuritySettings';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage, extractErrorStatus } from '@/lib/api';
import { downloadBackupFile } from '@/lib/backupDownload';
import { usePageMetadata } from '@/hooks/usePageMetadata';
import { DismissibleHint } from '@/components/ui/DismissibleHint';

/** One editable value: label, explanation, and the server's bounds. */
const FIELDS: Array<{
  key: keyof DeletionSettings;
  label: string;
  hint: string;
  min: number;
  max: number;
}> = [
  {
    key: 'graceDays',
    label: 'Deletion delay (days)',
    hint: 'How long after a user deletes their account before it is permanently deleted. The owner can sign in any time before then and choose Recover my account to cancel it; signing in alone does not cancel it.',
    min: 1,
    max: 365,
  },
];

/** The sign-in lockout values: same shape, separate save (separate endpoint). */
const LOCKOUT_FIELDS: Array<{
  key: keyof SecuritySettings;
  label: string;
  hint: string;
  min: number;
  max: number;
}> = [
  {
    key: 'maxFailedLogins',
    label: 'Failed sign-ins before lock',
    hint: 'How many wrong passwords lock an account. The admin can unlock it early from the Users page.',
    min: 1,
    max: 20,
  },
  {
    key: 'lockDurationMinutes',
    label: 'Lock duration (minutes)',
    hint: 'How long a locked account stays locked. A correct sign-in after the lock expires clears it.',
    min: 1,
    max: 1440,
  },
];

/**
 * Admin-only deletion-policy settings. The saved value is the source of
 * truth for the deletion delay — the delete page and the schedule email
 * read the live number.
 *
 * Guard mirrors the requests page: a signed-out visitor goes to sign
 * in, and a signed-in non-admin is told the page needs the admin
 * account.
 */
export function AdminDeletionSettingsPage() {
  usePageMetadata({
    title: 'Deletion Settings | MealMate',
    description: 'Admin settings for MealMate account deletion policy.',
  });

  const user = useAuthStore((s) => s.user);
  const settingsQuery = useDeletionSettings();
  const updateSettings = useUpdateDeletionSettings();
  const [values, setValues] = useState<Record<string, string> | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // Sign-in lockout: separate endpoint, separate save — same pattern.
  const securityQuery = useSecuritySettings();
  const updateSecurity = useUpdateSecuritySettings();
  const [lockoutValues, setLockoutValues] = useState<Record<string, string> | null>(null);
  const [lockoutError, setLockoutError] = useState<string | null>(null);
  const [lockoutSaved, setLockoutSaved] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [downloadedName, setDownloadedName] = useState<string | null>(null);
  const [downloadTooLarge, setDownloadTooLarge] = useState(false);

  // Fill the form once the saved values load. Local state after that, so
  // typing never fights a refetch.
  useEffect(() => {
    if (settingsQuery.data && values === null) {
      const initial: Record<string, string> = {};
      for (const f of FIELDS) initial[f.key] = String(settingsQuery.data[f.key]);
      setValues(initial);
    }
  }, [settingsQuery.data, values]);

  // Same fill-once for the lockout form.
  useEffect(() => {
    if (securityQuery.data && lockoutValues === null) {
      const initial: Record<string, string> = {};
      for (const f of LOCKOUT_FIELDS)
        initial[f.key] = String(securityQuery.data[f.key]);
      setLockoutValues(initial);
    }
  }, [securityQuery.data, lockoutValues]);

  if (!user) {
    return <Navigate to="/login" replace state={{ from: '/admin/settings' }} />;
  }

  if (user.role !== 'admin') {
    return (
      <div className="mx-auto mt-10 w-full max-w-md">
        <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
          <p className="mm-eyebrow">Admin</p>
          <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
            Deletion <span className="italic text-brand-700">settings</span>
          </h1>
                    <Alert variant="error" className="mt-6">
            You&apos;re signed in, but deletion settings need the admin
            account. Sign in as the admin account.
          </Alert>
          <Link
            to="/login?returnTo=%2Fadmin%2Fsettings"
            className="mt-4 block w-full rounded-xl bg-brand-700 px-4 py-2.5 text-center text-sm font-semibold text-white hover:bg-brand-800"
          >
            Sign in as admin
          </Link>
        </div>
      </div>
    );
  }

  function setField(key: string, value: string) {
    setSaved(false);
    setValues((prev) => ({ ...(prev ?? {}), [key]: value }));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);
    setSaved(false);
    if (!values) return;
    // Client-side check mirrors the server bounds, so a typo is caught
    // before the round trip; the server still validates (never trust it).
    const parsed: Partial<DeletionSettings> = {};
    for (const f of FIELDS) {
      const raw = values[f.key] ?? '';
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isInteger(n)) {
        setFormError(`${f.label} must be a whole number.`);
        return;
      }
      if (n < f.min || n > f.max) {
        setFormError(
          `${f.label} must be between ${f.min} and ${f.max}.`
        );
        return;
      }
      parsed[f.key] = n;
    }
    try {
      await updateSettings.mutateAsync(parsed);
      setSaved(true);
    } catch (err) {
      setFormError(extractErrorMessage(err, 'Could not save the settings.'));
    }
  }

  function setLockoutField(key: string, value: string) {
    setLockoutSaved(false);
    setLockoutValues((prev) => ({ ...(prev ?? {}), [key]: value }));
  }

  async function handleLockoutSubmit(e: FormEvent) {
    e.preventDefault();
    setLockoutError(null);
    setLockoutSaved(false);
    if (!lockoutValues) return;
    // Client-side check mirrors the server bounds, so a typo is caught
    // before the round trip; the server still validates (never trust it).
    const parsed: Partial<SecuritySettings> = {};
    for (const f of LOCKOUT_FIELDS) {
      const raw = lockoutValues[f.key] ?? '';
      const n = Number(raw);
      if (raw.trim() === '' || !Number.isInteger(n)) {
        setLockoutError(`${f.label} must be a whole number.`);
        return;
      }
      if (n < f.min || n > f.max) {
        setLockoutError(
          `${f.label} must be between ${f.min} and ${f.max}.`
        );
        return;
      }
      parsed[f.key] = n;
    }
    try {
      await updateSecurity.mutateAsync(parsed);
      setLockoutSaved(true);
    } catch (err) {
      setLockoutError(extractErrorMessage(err, 'Could not save the settings.'));
    }
  }

  /** Download the full-database backup with the admin session. */
  async function handleDownloadBackup() {
    setDownloadError(null);
    setDownloadedName(null);
    setDownloadTooLarge(false);
    setDownloading(true);
    try {
      const result = await downloadBackupFile();
      setDownloadedName(result.filename);
      setDownloadTooLarge(result.exceedsRestoreLimit);
    } catch (err) {
      setDownloadError(
        extractErrorStatus(err) === 401
          ? 'Your session expired. Sign in again as the admin account, then try the download again.'
          : 'Could not download the backup. Please try again.'
      );
    } finally {
      setDownloading(false);
    }
  }

  return (
    <div className="mx-auto mt-6 w-full max-w-4xl">
      <AdminNav />
      <div className="rounded-2xl border border-line bg-card p-5 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Deletion <span className="italic text-brand-700">settings</span>
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Deletion grace period, sign-in lockout, and backup download.
        </p>
        <DismissibleHint hintKey="deletion-settings-intro" className="mt-3">
          Changes apply to new deletions right away; accounts already
          scheduled for deletion keep the date they were given.
        </DismissibleHint>

        {settingsQuery.isPending || !values ? (
          <p className="mt-6 text-sm text-ink-soft">Loading settings…</p>
        ) : settingsQuery.isError ? (
                    <Alert variant="error" className="mt-6">
            Could not load the settings. Please try again.
          </Alert>
        ) : (
          <form
            onSubmit={handleSubmit}
            className="mt-7 grid gap-4 sm:grid-cols-2"
            noValidate
          >
            {FIELDS.map((f) => (
              <Input
                key={f.key}
                type="number"
                name={f.key}
                label={f.label}
                hint={f.hint}
                min={f.min}
                max={f.max}
                step={1}
                inputMode="numeric"
                value={values[f.key] ?? ''}
                onChange={(e) => setField(f.key, e.target.value)}
              />
            ))}

            {formError && (
                            <Alert variant="error" className="sm:col-span-2">
                {formError}
              </Alert>
            )}
            {saved && (
                            <Alert variant="success" className="sm:col-span-2">
                Settings saved.
              </Alert>
            )}

            <Button
              type="submit"
              loading={updateSettings.isPending}
              className="w-full sm:col-span-2"
            >
              Save settings
            </Button>
          </form>
        )}

        <div className="mt-8 border-t border-line pt-6">
          <h2 className="font-serif text-xl font-semibold tracking-tight text-ink">
            Sign-in lockout
          </h2>
          <p className="mt-1 text-sm text-ink-soft">
            How many wrong passwords lock an account, and for how long.
            Applies to the next failed sign-in after saving.
          </p>

          {securityQuery.isPending || !lockoutValues ? (
            <p className="mt-6 text-sm text-ink-soft">Loading settings…</p>
          ) : securityQuery.isError ? (
            <Alert variant="error" className="mt-6">
              Could not load the settings. Please try again.
            </Alert>
          ) : (
            <form
              onSubmit={handleLockoutSubmit}
              className="mt-7 grid gap-4 sm:grid-cols-2"
              noValidate
            >
              {LOCKOUT_FIELDS.map((f) => (
                <Input
                  key={f.key}
                  type="number"
                  name={f.key}
                  label={f.label}
                  hint={f.hint}
                  min={f.min}
                  max={f.max}
                  step={1}
                  inputMode="numeric"
                  value={lockoutValues[f.key] ?? ''}
                  onChange={(e) => setLockoutField(f.key, e.target.value)}
                />
              ))}

              {lockoutError && (
                <Alert variant="error" className="sm:col-span-2">
                  {lockoutError}
                </Alert>
              )}
              {lockoutSaved && (
                <Alert variant="success" className="sm:col-span-2">
                  Settings saved.
                </Alert>
              )}

              <Button
                type="submit"
                loading={updateSecurity.isPending}
                className="w-full sm:col-span-2"
              >
                Save lockout settings
              </Button>
            </form>
          )}
        </div>

        <div className="mt-8 border-t border-line pt-6">
          <h2 className="font-serif text-xl font-semibold tracking-tight text-ink">
            Backup
          </h2>
          <p className="mt-1 text-sm text-ink-soft">
            Download a full copy of the database as JSON.
          </p>
          <DismissibleHint hintKey="deletion-settings-backup" className="mt-3">
            Keep it somewhere safe — it contains password hashes. The weekly
            encrypted backup still runs on its own schedule.
          </DismissibleHint>

          {downloadError && (
                        <Alert variant="error" className="mt-4">
              {downloadError}
            </Alert>
          )}
          {downloadedName && (
                        <Alert variant="success" className="mt-4">
              Downloaded {downloadedName}.
            </Alert>
          )}
          {downloadTooLarge && (
            <Alert variant="warning" className="mt-4">
              This backup is larger than the restore limit even
              gzipped, so the gzip restore path cannot take it either.
              Keep it anyway, and plan a direct database import if you
              ever need it.
            </Alert>
          )}

          <Button
            type="button"
            variant="secondary"
            loading={downloading}
            onClick={handleDownloadBackup}
            className="mt-4 w-full"
          >
            Download backup
          </Button>
        </div>

        <Link
          to="/admin/deletion-requests"
          className="mt-6 block text-center text-sm font-medium text-brand-700 hover:text-brand-800"
        >
          See all deletion requests →
        </Link>
      </div>
    </div>
  );
}
