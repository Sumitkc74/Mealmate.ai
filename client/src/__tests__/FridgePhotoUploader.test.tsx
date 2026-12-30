import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FridgePhotoUploader } from '@/components/pantry/FridgePhotoUploader';

const mutateAsync = vi.fn(async () => ({
  available: true,
  message: null,
  items: [
    { ingredient: 'egg', confidence: 0.9, uncertain: false },
    { ingredient: 'cheese', confidence: 0.4, uncertain: true },
  ],
}));

vi.mock('@/hooks/useAiPlanner', () => ({
  useParsePantryImage: () => ({ mutateAsync }),
}));

describe('FridgePhotoUploader uncertain items', () => {
  it('starts uncertain items unticked and only adds confirmed ones', async () => {
    const onAdd = vi.fn(async (_next: Array<{ ingredient: string }>) => undefined);
    render(<FridgePhotoUploader existing={[]} onAdd={onAdd} />);
    const input = screen.getByLabelText('Fridge photo');
    fireEvent.change(input, {
      target: {
        files: [new File(['fake'], 'fridge.jpg', { type: 'image/jpeg' })],
      },
    });

    const egg = await screen.findByLabelText(/egg/);
    const cheese = await screen.findByLabelText(/cheese.*check this one/);
    expect(egg).toBeChecked();
    expect(cheese).not.toBeChecked();
    expect(screen.getByRole('button', { name: 'Add to pantry (1)' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Add to pantry (1)' }));
    await waitFor(() => expect(onAdd).toHaveBeenCalledTimes(1));
    const merged = onAdd.mock.calls[0]?.[0] ?? [];
    expect(merged.map((item) => item.ingredient)).toEqual(['egg']);
  });
});
