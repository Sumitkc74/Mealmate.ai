import { NavLink } from 'react-router-dom';
import { cn } from '@/lib/cn';

const SECTIONS = [
  { to: '/admin/users', label: 'Users' },
  { to: '/admin/deletion-requests', label: 'Deletion requests' },
  { to: '/admin/settings', label: 'Settings' },
  { to: '/admin/operations', label: 'Operations' },
  { to: '/admin/link-health', label: 'Link health' },
  { to: '/admin/recipe-review', label: 'Review queue' },
  { to: '/admin/recipe-suggestions', label: 'Recipe suggestions' },
];

/**
 * One-tap movement between admin sections, shown the same way on
 * every admin page so switching never means going back to the
 * navbar menu.
 */
export function AdminNav() {
  return (
    <nav aria-label="Admin sections" className="mb-4">
      <ul className="flex gap-2 overflow-x-auto pb-1">
        {SECTIONS.map((section) => (
          <li key={section.to} className="shrink-0">
            <NavLink
              to={section.to}
              className={({ isActive }) =>
                cn(
                  'flex min-h-[40px] items-center rounded-full border px-4 py-2 text-sm font-medium transition-colors',
                  'focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
                  isActive
                    ? 'border-brand-600 bg-brand-600 text-white'
                    : 'border-line bg-card text-ink-soft hover:border-brand-300 hover:text-ink'
                )
              }
            >
              {section.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
