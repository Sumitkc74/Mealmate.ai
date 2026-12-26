import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Alert } from '@/components/ui/Alert';
import { useLogin } from '@/hooks/useAuth';
import { extractErrorMessage } from '@/lib/api';
import { usePageMetadata } from '@/hooks/usePageMetadata';

interface LocationState {
  from?: string;
  /** Shown when a guest was sent here after trying something that needs an account. */
  message?: string;
}

export function LoginPage() {
  usePageMetadata({
    title: 'Sign In | MealMate',
    description:
      'Sign in to your MealMate account to access your saved recipes, weekly meal planner, live pantry inventory, and automated grocery aisle consolidation.',
  });

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const login = useLogin();
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  // A ?returnTo= path (e.g. from the deletion-review link) takes
  // precedence over location.state. It must be a same-origin path — never
  // an external URL — so a crafted link cannot bounce the user elsewhere.
  const rawReturnTo = searchParams.get('returnTo');
  const returnTo =
    rawReturnTo && rawReturnTo.startsWith('/') && !rawReturnTo.startsWith('//')
      ? rawReturnTo
      : null;
  const from =
    returnTo ?? (location.state as LocationState | null)?.from ?? '/recipes';
  const notice = (location.state as LocationState | null)?.message ?? null;

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFormError(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail) {
      setFormError('Please enter your email address to sign in.');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      setFormError('Please enter a valid email address format (e.g. name@domain.com).');
      return;
    }
    if (!password) {
      setFormError('Please enter your password.');
      return;
    }

    try {
      await login.mutateAsync({ email: trimmedEmail.toLowerCase(), password });
      navigate(from, { replace: true });
    } catch (err) {
      setFormError(
        extractErrorMessage(
          err,
          'That email or password is not correct. Check them and try again, or create an account.'
        )
      );
    }
  }

  return (
    <div className="mx-auto mt-6 w-full max-w-md sm:mt-10">
      <div className="rounded-2xl border border-line bg-card p-6 shadow-soft sm:p-8">
        <p className="mm-eyebrow">Welcome back</p>
        <h1 className="mt-2 font-serif text-3xl font-semibold tracking-tight text-ink">
          Sign in to <span className="italic text-brand-700">MealMate</span>
        </h1>
        <p className="mt-2 text-sm text-ink-soft">
          Continue planning your week with calm, AI-assisted recipes.
        </p>

        {notice && (
                    <Alert variant="info" className="mt-4">
            {notice}
          </Alert>
        )}

        <form onSubmit={handleSubmit} className="mt-7 flex flex-col gap-5" noValidate>
          <Input
            type="email"
            name="email"
            label="Email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="name@domain.com"
          />
          <Input
            type="password"
            name="password"
            label="Password"
            autoComplete="current-password"
            required
            minLength={8}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="••••••••"
          />

          <div className="flex justify-end">
            <Link to="/forgot-password" className="inline-flex min-h-[40px] items-center px-1 py-1 text-sm font-medium text-brand-700 hover:underline">
              Forgot password?
            </Link>
          </div>

          {formError && (
                        <Alert variant="error">
              {formError}
            </Alert>
          )}

          <Button type="submit" loading={login.isPending} className="w-full">
            Sign in
          </Button>
        </form>

        <p className="mt-7 text-center text-sm text-ink-soft">
          New to MealMate?{' '}
          <Link
            to="/register"
            state={{ from, message: notice ?? undefined }}
            className="font-medium text-brand-700 hover:underline"
          >
            Create an account
          </Link>
        </p>
      </div>
    </div>
  );
}
