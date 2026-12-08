import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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

  const orgModulesSignature = useMemo(
    () =>
      `${organization?.id ?? ''}:${organization?.status ?? ''}:${enabledModules
        .slice()
        .sort()
        .join(',')}`,
    [organization?.id, organization?.status, enabledModules]
  );
  const prevSignatureRef = useRef<string>('');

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
    // Au montage/changement d'écran, réutilise le cache warm TTL (20s) sauf si
    // la liste des modules actifs ou le statut de l'entreprise vient de changer.
    const modulesOrStatusChanged =
      Boolean(prevSignatureRef.current) && prevSignatureRef.current !== orgModulesSignature;
    prevSignatureRef.current = orgModulesSignature;
    void reload(modulesOrStatusChanged);
  }, [reload, orgModulesSignature]);

  return {
    snapshot,
    loading,
    error,
    reload,
  };
}
