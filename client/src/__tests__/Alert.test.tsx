import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Alert, type AlertVariant } from '@/components/ui/Alert';

const variants: {
  variant: AlertVariant;
  role: 'alert' | 'status';
  colorClass: string;
}[] = [
  { variant: 'error', role: 'alert', colorClass: 'bg-red-50' },
  { variant: 'success', role: 'status', colorClass: 'bg-green-50' },
  { variant: 'info', role: 'status', colorClass: 'bg-blue-50' },
  { variant: 'warning', role: 'status', colorClass: 'bg-amber-50' },
];

describe('Alert', () => {
  it.each(variants)(
    'renders the $variant variant with the right role, colors, and icon',
    ({ variant, role, colorClass }) => {
      const { container } = render(
        <Alert variant={variant}>Something happened.</Alert>
      );
      const box = screen.getByRole(role);
      expect(box).toHaveTextContent('Something happened.');
      expect(box.className).toContain(colorClass);
      expect(box.className).toContain('rounded-xl');
      // One leading icon, decorative only.
      const icon = container.querySelector('svg[aria-hidden="true"]');
      expect(icon).not.toBeNull();
    }
  );

  it('keeps each variant visually distinct', () => {
    const boxes = variants.map(({ variant }) => {
      const { container } = render(
        <Alert variant={variant}>x</Alert>
      );
      return container.firstElementChild?.className ?? '';
    });
    // No two variants share a background class.
    const backgrounds = boxes.map((c) => c.match(/bg-\S+/)?.[0]);
    expect(new Set(backgrounds).size).toBe(variants.length);
  });

  it('passes extra layout classes through', () => {
    render(
      <Alert variant="error" className="mt-6 sm:col-span-2">
        Boom.
      </Alert>
    );
    const box = screen.getByRole('alert');
    expect(box.className).toContain('mt-6');
    expect(box.className).toContain('sm:col-span-2');
  });
});
