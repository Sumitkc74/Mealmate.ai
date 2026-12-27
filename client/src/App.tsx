import { lazy, Suspense } from 'react';
import { Routes, Route } from 'react-router-dom';
import { AppLayout } from '@/components/layout/AppLayout';
import { ProtectedRoute, PublicOnlyRoute } from '@/components/routing/ProtectedRoute';
import { useMe } from '@/hooks/useAuth';
import { useGuestMigrationOnSignIn } from '@/hooks/useGuestMigration';
import { useCrossTabSync } from '@/hooks/useCrossTabSync';
import { PageSkeleton } from '@/components/ui/Skeleton';
// Landing/legal pages are eager, not lazy: they are the entry points
// (home, footer legal links), and the lazy-chunk waterfall plus
// skeleton-to-page swap cost them LCP (3.5-3.8s) and home CLS
// (0.088) in PageSpeed. Their chunks are small text pages; every
// other route stays code-split.
import { HomePage } from '@/pages/HomePage';
import { PrivacyPolicyPage } from '@/pages/PrivacyPolicyPage';
import { TermsPage } from '@/pages/TermsPage';

// Route-level code splitting for performance and bundle size optimization
const LoginPage = lazy(() => import('@/pages/LoginPage').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('@/pages/RegisterPage').then((m) => ({ default: m.RegisterPage })));
const ForgotPasswordPage = lazy(() =>
  import('@/pages/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage }))
);
const ResetPasswordPage = lazy(() =>
  import('@/pages/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage }))
);
const AdminDeletionSettingsPage = lazy(() =>
  import('@/pages/AdminDeletionSettingsPage').then((m) => ({
    default: m.AdminDeletionSettingsPage,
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
const AdminUsersPage = lazy(() =>
  import('@/pages/AdminUsersPage').then((m) => ({
    default: m.AdminUsersPage,
  }))
);
const AdminRecipeReviewPage = lazy(() =>
  import('@/pages/AdminRecipeReviewPage').then((m) => ({
    default: m.AdminRecipeReviewPage,
  }))
);
const AdminOperationsPage = lazy(() =>
  import('@/pages/AdminOperationsPage').then((m) => ({
    default: m.AdminOperationsPage,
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
const AttributionsPage = lazy(() => import('@/pages/AttributionsPage').then((m) => ({ default: m.AttributionsPage })));
const AboutPage = lazy(() => import('@/pages/AboutPage').then((m) => ({ default: m.AboutPage })));
const EvaluationPage = lazy(() => import('@/pages/EvaluationPage').then((m) => ({ default: m.EvaluationPage })));
const ProfilePrivacyPage = lazy(() => import('@/pages/ProfilePrivacyPage').then((m) => ({ default: m.ProfilePrivacyPage })));
const HealthPage = lazy(() => import('@/pages/HealthPage').then((m) => ({ default: m.HealthPage })));

function RouteFallback() {
  // Outer boundary only; the inner boundary in AppLayout normally catches
  // lazy route chunks with the navbar/tabs still mounted. Same skeleton,
  // same content width, so either path looks identical.
  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 sm:py-10">
      <PageSkeleton />
    </div>
  );
}

export default function App() {
  // Restore the session from the httpOnly cookie on every app load. Without
  // this, a cleared local user (e.g. after a transient 401) never comes
  // back, because useMe previously only ran on protected routes and only
  // when a user was already present.
  useMe();
  // Cross-tab identity sync + cache/socket teardown on any account change.
  useCrossTabSync();
  // If a guest built local data and then signed in, move it to the account.
  useGuestMigrationOnSignIn();
  // Offline grocery sync (flush + visible status) lives in
  // OfflineSyncNotice inside AppLayout, mounted for every route.
  return (
    <Suspense fallback={<RouteFallback />}>
      <Routes>
        <Route element={<AppLayout />}>
          <Route index element={<HomePage />} />
          <Route path="privacy" element={<PrivacyPolicyPage />} />
          <Route path="terms" element={<TermsPage />} />
          <Route path="attributions" element={<AttributionsPage />} />
          <Route path="about" element={<AboutPage />} />
          <Route path="evaluation" element={<EvaluationPage />} />
          <Route path="status" element={<HealthPage />} />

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

          <Route element={<PublicOnlyRoute />}>
            <Route path="login" element={<LoginPage />} />
            <Route path="register" element={<RegisterPage />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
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
            <Route path="admin/users" element={<AdminUsersPage />} />
            <Route
              path="admin/recipe-review"
              element={<AdminRecipeReviewPage />}
            />
            <Route
              path="admin/operations"
              element={<AdminOperationsPage />}
            />
          </Route>

          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Routes>
    </Suspense>
  );
}

