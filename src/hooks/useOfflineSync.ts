import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { useOnlineStatus } from './useOnlineStatus';
import {
  clearSyncedHistory,
  processSyncQueue,
  resolveConflictDismiss,
  retrySyncItem,
  type SyncProcessSummary,
} from '../offline/syncEngine';
import { listSyncQueueItems, type OfflineSyncItem } from '../offline/db';
import { invalidateWorkspaceCache } from '../services/commercialStore';

export function useOfflineSync(onAfterSync?: () => void) {
  const { organization, configured, session } = useAuth();
  const isOnline = useOnlineStatus();
  const [items, setItems] = useState<OfflineSyncItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [lastSummary, setLastSummary] = useState<SyncProcessSummary | null>(null);

  const orgId = organization?.id;

  const refreshQueue = useCallback(async () => {
    if (!orgId) {
      setItems([]);
      setLoading(false);
      return;
    }
    const list = await listSyncQueueItems(orgId);
    setItems(list);
    setLoading(false);
  }, [orgId]);

  const triggerManualSync = useCallback(async () => {
    if (!orgId || syncing) return null;
    setSyncing(true);
    try {
      const summary = await processSyncQueue(orgId, { isOnline });
      setLastSummary(summary);
      await refreshQueue();
      if (summary.syncedCount > 0) {
        invalidateWorkspaceCache(orgId);
        if (onAfterSync) onAfterSync();
      }
      return summary;
    } finally {
      setSyncing(false);
    }
  }, [orgId, syncing, isOnline, refreshQueue, onAfterSync]);

  const retryItem = useCallback(
    async (itemId: string) => {
      if (!orgId || syncing) return;
      setSyncing(true);
      try {
        const summary = await retrySyncItem(orgId, itemId);
        setLastSummary(summary);
        await refreshQueue();
        if (summary.syncedCount > 0) {
          invalidateWorkspaceCache(orgId);
          if (onAfterSync) onAfterSync();
        }
      } finally {
        setSyncing(false);
      }
    },
    [orgId, syncing, refreshQueue, onAfterSync]
  );

  const dismissConflict = useCallback(
    async (itemId: string) => {
      await resolveConflictDismiss(itemId);
      await refreshQueue();
    },
    [refreshQueue]
  );

  const clearSynced = useCallback(async () => {
    if (!orgId) return;
    await clearSyncedHistory(orgId);
    await refreshQueue();
  }, [orgId, refreshQueue]);

  useEffect(() => {
    void refreshQueue();
    if (typeof window === 'undefined') return;

    const refreshOnQueueChange = (event: Event) => {
      const detail = (event as CustomEvent<{ organizationId?: string }>).detail;
      if (!detail?.organizationId || detail.organizationId === orgId) {
        void refreshQueue();
      }
    };
    const refreshWhenVisible = () => {
      if (document.visibilityState === 'visible') void refreshQueue();
    };

    window.addEventListener('comptoirpro:sync-queue-updated', refreshOnQueueChange);
    window.addEventListener('focus', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshQueue();
    }, 30_000);

    return () => {
      window.removeEventListener('comptoirpro:sync-queue-updated', refreshOnQueueChange);
      window.removeEventListener('focus', refreshWhenVisible);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.clearInterval(poll);
    };
  }, [refreshQueue, orgId]);

  useEffect(() => {
    if (session?.access_token) {
      setLastSummary((current) => current?.sessionExpired ? null : current);
    }
  }, [session?.access_token]);

  // Synchronisation automatique : retour réseau, ouverture de l'app, file modifiée,
  // reprise périodique des échecs temporaires. Jamais de boucle après expiration de session.
  useEffect(() => {
    if (!orgId || !configured || !session || !isOnline || syncing || lastSummary?.sessionExpired) return;
    const now = Date.now();
    const hasRunnable = items.some((item) => {
      if (item.status === 'pending' || item.status === 'local') return true;
      return item.status === 'failed' && (!item.next_retry_at || new Date(item.next_retry_at).getTime() <= now);
    });
    if (hasRunnable) void triggerManualSync();
  }, [isOnline, configured, session, orgId, items, syncing, lastSummary?.sessionExpired, triggerManualSync]);

  const pendingCount = items.filter(
    (i) => i.status === 'local' || i.status === 'pending' || i.status === 'failed'
  ).length;
  const conflictCount = items.filter((i) => i.status === 'conflict').length;

  return {
    items,
    loading,
    syncing,
    isOnline,
    configured,
    pendingCount,
    conflictCount,
    lastSummary,
    refreshQueue,
    triggerManualSync,
    retryItem,
    dismissConflict,
    clearSynced,
  };
}
