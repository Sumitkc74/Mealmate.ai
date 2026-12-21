import { useEffect, useState, useSyncExternalStore } from 'react';
import { Alert } from '@/components/ui/Alert';
import {
  dismissUserNotice,
  getUserNotices,
  subscribeUserNotices,
} from '@/lib/userNotices';
import { api } from '@/lib/api';
import { useAuthStore } from '@/stores/authStore';

interface ServerNotice {
  id: string;
  message: string;
  type: string;
}

/**
 * Dismissible notices: local background-work notices plus server
 * notices for signed-in users (e.g. a saved recipe was archived).
 * Dismissing a server notice marks it read.
 */
export function UserNotices() {
  const notices = useSyncExternalStore(subscribeUserNotices, getUserNotices);
  const userId = useAuthStore((s) => s.user?.id);
  const [server, setServer] = useState<ServerNotice[]>([]);

  useEffect(() => {
    if (!userId) {
      setServer([]);
      return;
    }
    let cancelled = false;
    Promise.resolve(api.get<{ notices: ServerNotice[] }>('/notices'))
      .then(({ data }) => {
        if (!cancelled) setServer(data.notices ?? []);
      })
      .catch(() => {
        if (!cancelled) setServer([]);
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  if (notices.length === 0 && server.length === 0) return null;
  return (
    <div className="mb-4 space-y-2">
      {server.map((notice) => (
        <Alert
          key={notice.id}
          variant={notice.type === 'recipe-deletion-cancelled' ? 'success' : 'warning'}
          onDismiss={() => {
            setServer((prev) => prev.filter((n) => n.id !== notice.id));
            void Promise.resolve(api.post(`/notices/${notice.id}/read`)).catch(() => undefined);
          }}
        >
          {notice.message}
        </Alert>
      ))}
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
