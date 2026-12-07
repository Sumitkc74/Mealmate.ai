import { useNetworkStatus } from '@/lib/offlineSync';

/**
 * Visible offline-sync status. This is also the single mount point for
 * useNetworkStatus (flush on mount/reconnect/sign-in), so the status
 * shown is the status of the flush that actually runs.
 */
export function OfflineSyncNotice() {
  const { isOnline, pendingCount, isSyncing, lastSyncCount } =
    useNetworkStatus();

  if (isOnline && pendingCount === 0 && !isSyncing && !lastSyncCount) {
    return null;
  }

  const message = !isOnline
    ? pendingCount > 0
      ? `You're offline. ${pendingCount} grocery edit${pendingCount === 1 ? '' : 's'} saved in this browser will sync when you reconnect.`
      : "You're offline. Grocery edits will be saved in this browser and synced when you reconnect."
    : isSyncing
      ? 'Syncing queued grocery edits…'
      : pendingCount > 0
        ? `${pendingCount} grocery edit${pendingCount === 1 ? '' : 's'} waiting to sync.`
        : `Synced ${lastSyncCount} queued grocery edit${lastSyncCount === 1 ? '' : 's'}.`;

  return (
    <div
      role="status"
      className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-900"
    >
      {message}
    </div>
  );
}
