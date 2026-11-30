import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Input } from '@/components/ui/Input';
import { Button } from '@/components/ui/Button';
import {
  useDeletionSettings,
  useUpdateDeletionSettings,
  type DeletionSettings,
} from '@/hooks/useDeletionSettings';
import { useAuthStore } from '@/stores/authStore';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

/** One editable value: label, explanation, and the server's bounds. */
const FIELDS: Array<{
  key: keyof DeletionSettings;
  label: string;
  hint: string;
  min: number;
  max: number;
}> = [
  {
    key: 'tokenTtlDays',
    label: 'Link valid for (days)',
    hint: 'How long a deletion confirmation, approval, or report link stays clickable.',
    min: 1,
    max: 365,
  },
  {
    key: 'graceDays',
    label: 'Deletion delay after approval (days)',
    hint: 'How long after approval before the account is deleted. The owner can sign in any time before then to cancel.',
    min: 1,
    max: 365,
  },
  {
    key: 'flagThreshold',
    label: 'Flags before suspension',
    hint: 'How many abuse flags against one requester suspend their account.',
    min: 1,
    max: 10,
  },
  {
    key: 'suspensionDays',
    label: 'Suspension length (days)',
    hint: 'How long a flagged requester’s account stays suspended.',
    min: 1,
    max: 365,
  },
  {
    key: 'inactivityDays',
    label: 'Inactivity required (days)',
    hint: 'An account must be inactive this long before it can be asked for deletion. 0 turns the rule off (for testing). Once saved here, the DELETION_INACTIVITY_DAYS value in Render no longer applies.',
    min: 0,
    max: 365,
  },
];

/**
 * Admin-only deletion-policy settings. The saved values are the source of
 * truth for the whole deletion flow (link expiry, deletion delay, flag
 * threshold, suspension length, inactivity window) — the review-page hint,
 * the deletion emails, and the request page all read the live numbers.
 *
 * Guard mirrors the review page: a signed-out visitor goes to sign in,
 * and a signed-in non-admin is told the page needs the admin account.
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

  // Fill the form once the saved values load. Local state after that, so
  // typing never fights a refetch.
  useEffect(() => {
    if (settingsQuery.data && values === null) {
      const initial: Record<string, string> = {};
      for (const f of FIELDS) initial[f.key] = String(settingsQuery.data[f.key]);
      setValues(initial);
    }
  }, [settingsQuery.data, values]);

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
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            You&apos;re signed in, but deletion settings need the admin
            account. Sign in as the admin account.
          </div>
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

  return (
    <div className="mx-auto mt-10 w-full max-w-md">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Admin</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Deletion <span className="italic text-brand-700">settings</span>
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          The deletion-flow policy values. Changes apply to new requests
          right away; accounts already scheduled for deletion keep the date
          they were given.
        </p>

        {settingsQuery.isPending || !values ? (
          <p className="mt-6 text-sm text-ink-soft">Loading settings…</p>
        ) : settingsQuery.isError ? (
          <div
            role="alert"
            className="mt-6 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
          >
            Could not load the settings. Please try again.
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-7 flex flex-col gap-4" noValidate>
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
              <div
                role="alert"
                className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800"
              >
                {formError}
              </div>
            )}
            {saved && (
              <p
                role="status"
                className="rounded-md border border-brand-200 bg-brand-50 px-3.5 py-2.5 text-sm text-brand-800"
              >
                Settings saved.
              </p>
            )}

            <Button
              type="submit"
              loading={updateSettings.isPending}
              className="w-full"
            >
              Save settings
            </Button>
          </form>
        )}
        <Link
          to="/admin/suspensions"
          className="mt-6 block text-center text-sm font-medium text-brand-700 hover:text-brand-800"
        >
          Manage suspended accounts and blocked contacts →
        </Link>
        <Link
          to="/admin/deletion-requests"
          className="mt-2 block text-center text-sm font-medium text-brand-700 hover:text-brand-800"
        >
          See all deletion requests →
        </Link>
      </div>
    </div>
  );
}
