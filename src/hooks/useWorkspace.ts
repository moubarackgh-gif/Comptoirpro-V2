import { useCallback, useEffect, useMemo, useState } from 'react';
import { useAuth } from '../contexts/AuthContext';
import { loadWorkspaceSnapshot, type WorkspaceSnapshot } from '../services/commercialStore';

export function useWorkspace() {
  const { organization, modules } = useAuth();
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  const enabledModules = useMemo(
    () => modules.filter((m) => m.is_enabled).map((m) => m.module),
    [modules]
  );

  const reload = useCallback(
    async (forceRefresh = true) => {
      if (!organization?.id) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const data = await loadWorkspaceSnapshot(organization.id, enabledModules, {
          forceRefresh,
        });
        setSnapshot(data);
      } catch (err) {
        const msg =
          err && typeof err === 'object' && 'message' in err
            ? String((err as { message: unknown }).message)
            : 'Erreur de chargement de l’espace.';
        setError(msg);
      } finally {
        setLoading(false);
      }
    },
    [organization?.id, enabledModules]
  );

  useEffect(() => {
    // Au montage/changement d'écran, réutilise le cache warm TTL (20s) si disponible
    // pour éviter les requêtes Supabase redondantes entre onglets.
    void reload(false);
  }, [reload]);

  return {
    snapshot,
    loading,
    error,
    reload,
  };
}
