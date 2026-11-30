import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AllergiesSection } from '@/components/pantry/AllergiesSection';
import { DietaryPreferencesSection } from '@/components/pantry/DietaryPreferencesSection';

const noop = () => {};

describe('custom allergy and dietary inputs', () => {
  it('shows the full allergy placeholder in a wide, slightly-rounded input', () => {
    render(
      <AllergiesSection allergies={[]} onToggle={noop} onAdd={noop} onRemove={noop} />
    );
    const input = screen.getByLabelText('Custom food allergy');
    expect(input).toHaveAttribute(
      'placeholder',
      'Add custom allergy (e.g. strawberries, kiwi, nightshades)...'
    );
    // Slight rounding like the option chips — not the heavily rounded
    // default — and full width so the examples are not clipped.
    expect(input).toHaveClass('rounded');
    expect(input).not.toHaveClass('rounded-xl');
    expect(input).toHaveClass('w-full');
    expect(input).toHaveClass('h-11');
  });

  it('shows the full dietary placeholder in a wide, slightly-rounded input', () => {
    render(
      <DietaryPreferencesSection
        preferences={[]}
        onToggle={noop}
        onAdd={noop}
        onRemove={noop}
      />
    );
    const input = screen.getByLabelText('Custom dietary preference');
    expect(input).toHaveAttribute(
      'placeholder',
      'Add custom preference (e.g. low-sodium, high-protein)...'
    );
    expect(input).toHaveClass('rounded');
    expect(input).not.toHaveClass('rounded-xl');
    expect(input).toHaveClass('w-full');
    expect(input).toHaveClass('h-11');
  });

  it('adds a custom allergy on submit', () => {
    const onAdd = vi.fn();
    render(
      <AllergiesSection allergies={[]} onToggle={noop} onAdd={onAdd} onRemove={noop} />
    );
    fireEvent.change(screen.getByLabelText('Custom food allergy'), {
      target: { value: 'kiwi' },
    });
    fireEvent.click(screen.getByRole('button', { name: /\+ Add Allergy/i }));
    expect(onAdd).toHaveBeenCalledWith('kiwi');
  });
});
