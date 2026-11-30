import { useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { useResetPassword } from '@/hooks/useAuth';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

export function ResetPasswordPage() {
  usePageMetadata({
    title: 'Reset Password | MealMate',
    description: 'Choose a new password for your MealMate account.',
  });

  const [searchParams] = useSearchParams();
  const token = searchParams.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [done, setDone] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const resetPassword = useResetPassword();

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    if (password.length < 8) {
      setFormError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setFormError('The two passwords do not match.');
      return;
    }

    try {
      await resetPassword.mutateAsync({ token, password });
      setDone(true);
    } catch (err) {
      setFormError(
        extractErrorMessage(
          err,
          'This reset link is invalid or has expired. Request a new one.'
        )
      );
    }
  }

  return (
    <div className="mx-auto mt-10 w-full max-w-md">
      <div className="rounded-2xl border border-line bg-card p-8 shadow-soft">
        <p className="mm-eyebrow">Reset your password</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Choose a <span className="italic text-brand-700">new password</span>
        </h1>

        {!token ? (
                    <Alert variant="error" className="mt-6">
            This reset link is missing its token. Request a new reset link below.
          </Alert>
        ) : done ? (
                    <Alert variant="success" className="mt-6">
            Password reset. Sign in with your new password.
          </Alert>
        ) : (
          <form onSubmit={handleSubmit} className="mt-7 flex flex-col gap-4" noValidate>
            <Input
              type="password"
              name="password"
              label="New password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
            <Input
              type="password"
              name="confirmPassword"
              label="Confirm new password"
              autoComplete="new-password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••"
            />

            {formError && (
                            <Alert variant="error">
                {formError}
              </Alert>
            )}

            <Button type="submit" loading={resetPassword.isPending} className="w-full">
              Reset password
            </Button>
          </form>
        )}

        <p className="mt-7 text-center text-sm text-ink-soft">
          {!token ? (
            <>
              <Link to="/forgot-password" className="font-medium text-brand-700 hover:underline">
                Request a new reset link
              </Link>
            </>
          ) : (
            <>
              <Link to="/login" className="font-medium text-brand-700 hover:underline">
                Back to sign in
              </Link>
            </>
          )}
        </p>
      </div>
    </div>
  );
}
