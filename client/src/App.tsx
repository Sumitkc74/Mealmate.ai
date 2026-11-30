import { lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import { AppLayout } from '@/components/layout/AppLayout';
import { ProtectedRoute, PublicOnlyRoute } from '@/components/routing/ProtectedRoute';
import { useMe } from '@/hooks/useAuth';
import { useGuestMigrationOnSignIn } from '@/hooks/useGuestMigration';
import { useNetworkStatus } from '@/lib/offlineSync';

// Route-level code splitting for performance and bundle size optimization
const HomePage = lazy(() => import('@/pages/HomePage').then((m) => ({ default: m.HomePage })));
const LoginPage = lazy(() => import('@/pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('@/pages/RegisterPage').then((m) => ({ default: m.RegisterPage })));
const ForgotPasswordPage = lazy(() =>
  import('@/pages/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazy(() =>
  import('@/pages/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage }))
);
const RequestDeletionPage = lazy(() =>
  import('@/pages/RequestDeletionPage').then((m) => ({ default: m.RequestDeletionPage }))
);
const ConfirmDeletionPage = lazy(() =>
  import('@/pages/ConfirmDeletionPage').then((m) => ({ default: m.ConfirmDeletionPage }))
);
const VerifyContactEmailPage = lazy(() =>
  import('@/pages/VerifyContactEmailPage').then((m) => ({
    default: m.VerifyContactEmailPage,
  }))
);
const ApproveDeletionPage = lazy(() =>
  import('@/pages/ApproveDeletionPage').then((m) => ({ default: m.ApproveDeletionPage }))
);
const ReportDeletionPage = lazy(() =>
  import('@/pages/ReportDeletionPage').then((m) => ({ default: m.ReportDeletionPage }))
);
const AdminDeletionSettingsPage = lazy(() =>
  import('@/pages/AdminDeletionSettingsPage').then((m) => ({
    default: m.AdminDeletionSettingsPage,
  }))
);
const AdminSuspensionsPage = lazy(() =>
  import('@/pages/AdminSuspensionsPage').then((m) => ({
    default: m.AdminSuspensionsPage,
  }))
);
const AdminDeletionRequestsPage = lazy(() =>
  import('@/pages/AdminDeletionRequestsPage').then((m) => ({
    default: m.AdminDeletionRequestsPage,
  }))
);
const AdminLinkHealthPage = lazy(() =>
  import('@/pages/AdminLinkHealthPage').then((m) => ({
    default: m.AdminLinkHealthPage,
  }))
);
const AdminRecipeSuggestionsPage = lazy(() =>
  import('@/pages/AdminRecipeSuggestionsPage').then((m) => ({
    default: m.AdminRecipeSuggestionsPage,
  }))
);
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));
const RecipesPage = lazy(() => import('@/pages/RecipesPage').then((m) => ({ default: m.RecipesPage })));
const RecipeDetailPage = lazy(() => import('@/pages/RecipeDetailPage').then((m) => ({ default: m.RecipeDetailPage })));
const RecipeFormPage = lazy(() => import('@/pages/RecipeFormPage').then((m) => ({ default: m.RecipeFormPage })));
const PlannerPage = lazy(() => import('@/pages/PlannerPage').then((m) => ({ default: m.PlannerPage })));
const PantryPage = lazy(() => import('@/pages/PantryPage').then((m) => ({ default: m.PantryPage })));
const GroceryPage = lazy(() => import('@/pages/GroceryPage').then((m) => ({ default: m.GroceryPage })));
const GroceryDetailPage = lazy(() => import('@/pages/GroceryDetailPage').then((m) => ({ default: m.GroceryDetailPage })));
const NutritionPage = lazy(() => import('@/pages/NutritionPage').then((m) => ({ default: m.NutritionPage })));
const PrivacyPolicyPage = lazy(() => import('@/pages/PrivacyPolicyPage').then((m) => ({ default: m.PrivacyPolicyPage })));
const TermsPage = lazy(() => import('@/pages/TermsPage').then((m) => ({ default: m.TermsPage })));
const AttributionsPage = lazy(() => import('@/pages/AttributionsPage').then((m) => ({ default: m.AttributionsPage })));
const ProfilePrivacyPage = lazy(() => import('@/pages/ProfilePrivacyPage').then((m) => ({ default: m.ProfilePrivacyPage })));

function RouteFallback() {
  return (
    <div className="flex h-64 w-full items-center justify-center" aria-label="Loading page">
      <div className="h-8 w-8 animate-spin rounded-full border-4 border-brand-200 border-t-brand-600" />
    </div>
  );
}

export default function App() {
  // Restore the session from the httpOnly cookie on every app load. Without
  // this, a cleared local user (e.g. after a transient 401) never comes
  // back, because useMe previously only ran on protected routes and only
  // when a user was already present.
  useMe();
  // If a guest built local data and then signed in, move it to the account.
  useGuestMigrationOnSignIn();
  // Flush any grocery edits queued while offline: useNetworkStatus syncs
  // the queue on mount (if online) and again on every reconnect. App stays
  // mounted for the whole session, so this is the one place the listener
  // can live without unmounting before it runs.
  useNetworkStatus();
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="privacy" element={<PrivacyPolicyPage />} />
          <Route path="terms" element={<TermsPage />} />
          <Route path="attributions" element={<AttributionsPage />} />

          {/* Browsing is public: guests can view the recipe library, recipe
              details, and the planner, pantry, grocery, and nutrition pages.
              Guests can also try adding recipes, pantry items, plan slots
              and grocery lists — that data lives in their browser only until
              they sign in, when it is migrated to their account. Only the
              AI features and privacy management still need an account. */}
          <Route path="recipes" element={<RecipesPage />} />
          <Route path="recipes/:id" element={<RecipeDetailPage />} />
          <Route path="recipes/new" element={<RecipeFormPage mode="create" />} />
          <Route path="recipes/:id/edit" element={<RecipeFormPage mode="edit" />} />
          <Route path="planner" element={<PlannerPage />} />
          <Route path="pantry" element={<PantryPage />} />
          <Route path="grocery" element={<GroceryPage />} />
          <Route path="grocery/:id" element={<GroceryDetailPage />} />
          <Route path="nutrition" element={<NutritionPage />} />

          {/* Deletion confirm/approve/report landing pages are plain public
              routes (not PublicOnlyRoute): the confirm link is clicked by a
              user who cannot sign in, the approve link by the owner, and
              the report link by the account owner — any of them may be
              signed in, so none must redirect away. */}
          <Route path="confirm-deletion" element={<ConfirmDeletionPage />} />
          <Route path="verify-contact-email" element={<VerifyContactEmailPage />} />
          <Route path="approve-deletion" element={<ApproveDeletionPage />} />
          <Route path="report-deletion" element={<ReportDeletionPage />} />

          <Route element={<PublicOnlyRoute />}>
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
            <Route path="request-deletion" element={<RequestDeletionPage />} />
          </Route>

          <Route element={<ProtectedRoute />}>
            <Route path="privacy/manage" element={<ProfilePrivacyPage />} />
            {/* Admin-only. The page itself guards by role (signed-out goes
                to sign in, a signed-in non-admin gets the admin-required
                message), so the route sits behind ProtectedRoute rather
                than a role-aware guard. */}
            <Route
              path="admin/settings"
              element={<AdminDeletionSettingsPage />}
            />
            <Route
              path="admin/suspensions"
              element={<AdminSuspensionsPage />}
            />
            <Route
              path="admin/deletion-requests"
              element={<AdminDeletionRequestsPage />}
            />
            <Route
              path="admin/link-health"
              element={<AdminLinkHealthPage />}
            />
            <Route
              path="admin/recipe-suggestions"
              element={<AdminRecipeSuggestionsPage />}
            />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

