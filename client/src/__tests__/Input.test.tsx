import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Input } from '@/components/ui/Input';

describe('Input password visibility toggle', () => {
  it('shows and hides the password without submitting the form', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    render(
      <form onSubmit={onSubmit}>
        <Input type="password" name="password" label="Password" defaultValue="secret123" />
      </form>
    );
    const field = screen.getByLabelText('Password');
    expect(field).toHaveAttribute('type', 'password');

    const show = screen.getByRole('button', { name: 'Show password' });
    expect(show).toHaveAttribute('type', 'button');
    expect(show).toHaveAttribute('aria-pressed', 'false');

    await user.click(show);
    expect(field).toHaveAttribute('type', 'text');
    expect(field).toHaveValue('secret123');
    const hide = screen.getByRole('button', { name: 'Hide password' });
    expect(hide).toHaveAttribute('aria-pressed', 'true');
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(hide);
    expect(field).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Show password' })).toHaveAttribute(
      'aria-pressed',
      'false'
    );
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('toggles each password field independently', async () => {
    const user = userEvent.setup();
    render(
      <>
        <Input type="password" name="password" label="New password" />
        <Input type="password" name="confirmPassword" label="Confirm new password" />
      </>
    );
    const toggles = screen.getAllByRole('button', { name: 'Show password' });
    expect(toggles).toHaveLength(2);
    await user.click(toggles[0]!);
    expect(screen.getByLabelText('New password')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Confirm new password')).toHaveAttribute('type', 'password');
  });

  it('renders no toggle for non-password fields', () => {
    render(<Input type="email" name="email" label="Email" />);
    expect(screen.queryByRole('button', { name: /password/i })).not.toBeInTheDocument();
  });
});
