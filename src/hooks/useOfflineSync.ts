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
  const { organization, configured } = useAuth();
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
        if (summary.syncedCount > 0 && onAfterSync) {
          onAfterSync();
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
  }, [refreshQueue]);

  // Synchronisation automatique au retour du réseau si Supabase est configuré
  useEffect(() => {
    if (!orgId || !configured || !isOnline) return;
    const hasPending = items.some((i) => i.status === 'pending' || i.status === 'local');
    if (hasPending && !syncing) {
      void triggerManualSync();
    }
  }, [isOnline, configured, orgId, items, syncing, triggerManualSync]);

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
