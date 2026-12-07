import { useSyncExternalStore } from 'react';
import { Alert } from '@/components/ui/Alert';
import {
  dismissUserNotice,
  getUserNotices,
  subscribeUserNotices,
} from '@/lib/userNotices';

/** Dismissible notices published by background work (see userNotices). */
export function UserNotices() {
  const notices = useSyncExternalStore(subscribeUserNotices, getUserNotices);
  if (notices.length === 0) return null;
  return (
    <div className="mb-4 space-y-2">
      {notices.map((notice) => (
        <Alert
          key={notice.id}
          variant={notice.variant}
          onDismiss={() => dismissUserNotice(notice.id)}
        >
          {notice.message}
        </Alert>
      ))}
    </div>
  );
}
