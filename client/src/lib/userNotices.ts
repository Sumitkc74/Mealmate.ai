export type UserNoticeVariant = 'error' | 'warning' | 'info' | 'success';

export interface UserNotice {
  id: number;
  message: string;
  variant: UserNoticeVariant;
}

let nextId = 1;
let notices: UserNotice[] = [];
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

/**
 * Surface a background failure/result to the user. Background work
 * (guest migration, offline grocery sync) must not fail only in the
 * console: it publishes here and AppLayout renders the notices with a
 * dismiss button. Identical active messages are de-duplicated so a
 * retry loop cannot stack copies of the same warning.
 */
export function publishUserNotice(
  message: string,
  variant: UserNoticeVariant = 'warning'
): void {
  const trimmed = message.trim();
  if (!trimmed) return;
  if (notices.some((n) => n.message === trimmed && n.variant === variant)) return;
  notices = [...notices, { id: nextId++, message: trimmed, variant }];
  emit();
}

export function dismissUserNotice(id: number): void {
  notices = notices.filter((n) => n.id !== id);
  emit();
}

export function clearUserNotices(): void {
  notices = [];
  emit();
}

export function getUserNotices(): UserNotice[] {
  return notices;
}

export function subscribeUserNotices(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
