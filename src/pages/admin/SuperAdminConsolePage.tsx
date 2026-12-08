import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Archive,
  CheckCircle2,
  CreditCard,
  Database,
  Download,
  FileCheck2,
  FileJson,
  HardDrive,
  Lock,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Webhook,
} from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { OfflineBanner } from '../../components/pwa/PWAInstallButton';
import { BrandMark } from '../../components/ui/BrandMark';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import {
  EmptyState,
  FeedbackBanner,
  LoadingState,
  SemanticStatusText,
} from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import {
  MIN_RETENTION_DAYS,
  getSubscriptionQuote,
  validateArchiveRelationalIntegrity,
} from '../../domain/businessEngines';
import { isSupabaseConfigured } from '../../lib/supabase';
import {
  SASPAY_OFFICIAL_DOC_CHECKLIST,
  summarizeSasPayDiagnostics,
} from '../../domain/saspayEnv';
import {
  analyzeOldDataForCleanup,
  buildOrganizationArchiveBundle,
  buildRetentionCleanupArchiveBundle,
  executeControlledDataCleanup,
  getStorageStatusAdmin,
  listCleanupReportsAdmin,
  loadSasPayDiagnostics,
  restoreArchiveBundleLocallyOrCheck,
  simulateSasPaySandboxScenario,
  type SasPayDiagnosticSnapshot,
} from '../../services/commercialStore';
import {
  fetchAllOrganizationsAdmin,
  fetchPlatformIncidentsAdmin,
  setOrganizationStatusAdmin,
  updateIncidentStatusAdmin,
  type AdminOrganizationView,
} from '../../services/organizationService';
import {
  generateCleanupExecutionReportPdf,
  generateSuperAdminArchivePdf,
} from '../../services/pdfReportService';
import type {
  ArchiveBundle,
  CleanupExecutionReport,
  OldDataAnalysisReport,
  StorageStatusReport,
} from '../../types/commercial';
import { BusinessModule, OrgStatus, type PlatformIncident } from '../../types/domain';
import {
  MODULE_META,
  ORG_STATUS_LABELS,
  formatDateFR,
  formatDateTimeFR,
  formatFCFA,
  getCountryLabel,
} from '../../utils/formatters';

type StatusFilter = 'all' | OrgStatus;
type AdminSection = 'orgs' | 'cleanup' | 'archives' | 'saspay';

function defaultQuarterDates(): { start: string; end: string } {
  const end = new Date();
  const start = new Date(end.getTime() - 90 * 24 * 60 * 60 * 1000);
  const fmt = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return { start: fmt(start), end: fmt(end) };
}

function formatBytesReadable(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 Ko';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
}

function newIdempotencyUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `cleanup-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

export const SuperAdminConsolePage: React.FC = () => {
  const { profile, organization, modules, isLocalDevMode, logout } = useAuth();
  const navigate = useNavigate();

  const [section, setSection] = useState<AdminSection>('orgs');
  const [loading, setLoading] = useState(true);
  const [orgs, setOrgs] = useState<AdminOrganizationView[]>([]);
  const [incidents, setIncidents] = useState<PlatformIncident[]>([]);
  const [filter, setFilter] = useState<StatusFilter>('all');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const [pendingAction, setPendingAction] = useState<{
    org: AdminOrganizationView;
    newStatus: OrgStatus;
    modules: BusinessModule[];
  } | null>(null);
  const [processing, setProcessing] = useState(false);

  // --------------------------------------------------------------------------
  // État Phase 6 : Nettoyage des données anciennes (Politique 30 jours)
  // --------------------------------------------------------------------------
  const [storageStatus, setStorageStatus] = useState<StorageStatusReport | null>(null);
  const [cleanupOrgId, setCleanupOrgId] = useState<string>('');
  const [retentionDays, setRetentionDays] = useState<number>(MIN_RETENTION_DAYS);
  const [analysis, setAnalysis] = useState<OldDataAnalysisReport | null>(null);
  const [cleanupBundle, setCleanupBundle] = useState<ArchiveBundle | null>(null);
  const [cleanupJsonDownloaded, setCleanupJsonDownloaded] = useState(false);
  const [cleanupPdfDownloaded, setCleanupPdfDownloaded] = useState(false);
  const [cleanupFileVerified, setCleanupFileVerified] = useState<{
    valid: boolean;
    checksum: string;
    errors: string[];
  } | null>(null);
  const [cleanupAck, setCleanupAck] = useState(false);
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [cleanupIdempotencyKey, setCleanupIdempotencyKey] = useState<string>(() =>
    newIdempotencyUuid()
  );
  const [latestCleanupReport, setLatestCleanupReport] = useState<CleanupExecutionReport | null>(
    null
  );
  const [cleanupHistory, setCleanupHistory] = useState<CleanupExecutionReport[]>([]);

  // --------------------------------------------------------------------------
  // État Archivage par période & Restauration JSON
  // --------------------------------------------------------------------------
  const [archiveOrgId, setArchiveOrgId] = useState<string>('');
  const [archiveStart, setArchiveStart] = useState<string>(() => defaultQuarterDates().start);
  const [archiveEnd, setArchiveEnd] = useState<string>(() => defaultQuarterDates().end);
  const [archiveBundle, setArchiveBundle] = useState<ArchiveBundle | null>(null);
  const [downloadedPdf, setDownloadedPdf] = useState(false);
  const [downloadedJson, setDownloadedJson] = useState(false);

  const [uploadedBundle, setUploadedBundle] = useState<ArchiveBundle | null>(null);
  const [uploadedIntegrityValid, setUploadedIntegrityValid] = useState<boolean | null>(null);
  const [uploadedIntegrityErrors, setUploadedIntegrityErrors] = useState<string[]>([]);
  const [uploadedChecksum, setUploadedChecksum] = useState<string>('');

  // Diagnostic SasPay Sandbox / Production (Super Admin uniquement)
  const [saspayOrgId, setSaspayOrgId] = useState<string>('');
  const [saspayDiag, setSaspayDiag] = useState<SasPayDiagnosticSnapshot | null>(null);

  const loadStorageAndHistory = useCallback(
    async (orgList: AdminOrganizationView[], targetOrgId?: string) => {
      try {
        const [storage, reports] = await Promise.all([
          getStorageStatusAdmin(orgList),
          listCleanupReportsAdmin(targetOrgId || orgList[0]?.id),
        ]);
        setStorageStatus(storage);
        setCleanupHistory(reports);
      } catch (err) {
        const msg =
          err instanceof Error ? err.message : 'Chargement de l’état du stockage impossible.';
        setErrorMsg(msg);
      }
    },
    []
  );

  const loadAdminData = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      if (!isSupabaseConfigured && isLocalDevMode && organization) {
        const localView: AdminOrganizationView = {
          ...organization,
          organization_modules: modules,
        };
        setOrgs([localView]);
        setArchiveOrgId((prev) => prev || localView.id);
        setCleanupOrgId((prev) => prev || localView.id);
        setSaspayOrgId((prev) => prev || localView.id);
        setIncidents([]);
        await loadStorageAndHistory([localView], localView.id);
        return;
      }

      const [orgRows, incidentRows] = await Promise.all([
        fetchAllOrganizationsAdmin(),
        fetchPlatformIncidentsAdmin(),
      ]);
      setOrgs(orgRows);
      setIncidents(incidentRows);
      if (orgRows.length > 0) {
        setArchiveOrgId((prev) => prev || orgRows[0].id);
        setCleanupOrgId((prev) => prev || orgRows[0].id);
        setSaspayOrgId((prev) => prev || orgRows[0].id);
        await loadStorageAndHistory(orgRows, orgRows[0].id);
      }
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Chargement Super Admin refusé (vérifiez la session MFA aal2).';
      setErrorMsg(msg);
    } finally {
      setLoading(false);
    }
  }, [isLocalDevMode, organization, modules, loadStorageAndHistory]);

  useEffect(() => {
    void loadAdminData();
  }, [loadAdminData]);

  const handleConfirmOrgChange = async () => {
    if (!pendingAction) return;
    setProcessing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      if (!isSupabaseConfigured && isLocalDevMode) {
        setOrgs((prev) =>
          prev.map((o) =>
            o.id === pendingAction.org.id
              ? {
                  ...o,
                  status: pendingAction.newStatus,
                  organization_modules: (Object.values(BusinessModule) as BusinessModule[]).map(
                    (m) => ({
                      module: m,
                      is_requested: true,
                      is_enabled: pendingAction.modules.includes(m),
                    })
                  ),
                }
              : o
          )
        );
        setSuccessMsg(
          `Simulation locale : « ${pendingAction.org.name} » mis à jour (${ORG_STATUS_LABELS[pendingAction.newStatus]}).`
        );
        setPendingAction(null);
        return;
      }

      await setOrganizationStatusAdmin({
        organizationId: pendingAction.org.id,
        newStatus: pendingAction.newStatus,
        enabledModules: pendingAction.modules,
        reason:
          pendingAction.newStatus === OrgStatus.SUSPENDED
            ? 'Suspendue par le Super Administrateur'
            : undefined,
      });
      setSuccessMsg(
        `Établissement « ${pendingAction.org.name} » mis à jour (${ORG_STATUS_LABELS[pendingAction.newStatus]}) — essai 10 jours activé si première validation.`
      );
      setPendingAction(null);
      await loadAdminData();
    } catch (err) {
      const msg =
        err && typeof err === 'object' && 'message' in err
          ? String((err as { message: unknown }).message)
          : 'Opération refusée.';
      setErrorMsg(msg);
    } finally {
      setProcessing(false);
    }
  };

  const handleToggleModuleDraft = (org: AdminOrganizationView, mod: BusinessModule) => {
    setOrgs((prev) =>
      prev.map((item) => {
        if (item.id !== org.id) return item;
        const exists = item.organization_modules.find((m) => m.module === mod);
        const nextMods = exists
          ? item.organization_modules.map((m) =>
              m.module === mod ? { ...m, is_enabled: !m.is_enabled } : m
            )
          : [...item.organization_modules, { module: mod, is_requested: true, is_enabled: true }];
        return { ...item, organization_modules: nextMods };
      })
    );
  };

  // --------------------------------------------------------------------------
  // Étapes 1 à 7 : Nettoyage des données anciennes (Politique 30j)
  // --------------------------------------------------------------------------
  const resetCleanupFlowForSelection = () => {
    setAnalysis(null);
    setCleanupBundle(null);
    setCleanupJsonDownloaded(false);
    setCleanupPdfDownloaded(false);
    setCleanupFileVerified(null);
    setCleanupAck(false);
    setCleanupIdempotencyKey(newIdempotencyUuid());
  };

  const handleRefreshStorage = async () => {
    setProcessing(true);
    setErrorMsg(null);
    try {
      await loadStorageAndHistory(orgs, cleanupOrgId);
      setSuccessMsg('État du stockage actualisé.');
    } finally {
      setProcessing(false);
    }
  };

  const handleAnalyzeOldData = async () => {
    const targetOrg = orgs.find((o) => o.id === cleanupOrgId);
    if (!targetOrg) {
      setErrorMsg('Sélectionnez un établissement à analyser.');
      return;
    }
    const safeDays = Math.max(MIN_RETENTION_DAYS, Math.floor(Number(retentionDays) || 30));
    setRetentionDays(safeDays);
    setProcessing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    resetCleanupFlowForSelection();
    try {
      const report = await analyzeOldDataForCleanup(targetOrg.id, targetOrg.name, safeDays);
      setAnalysis(report);
      setSuccessMsg(
        `Analyse terminée pour « ${targetOrg.name} » : ${report.eligible_counts.total_eligible_rows} ligne(s) éligible(s) antérieure(s) au ${formatDateFR(report.cutoff_at)}.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Analyse des données anciennes impossible.');
    } finally {
      setProcessing(false);
    }
  };

  const handleDownloadCleanupArchiveJson = async () => {
    const targetOrg = orgs.find((o) => o.id === cleanupOrgId);
    if (!targetOrg || !analysis) return;
    setProcessing(true);
    setErrorMsg(null);
    try {
      const bundle = await buildRetentionCleanupArchiveBundle(
        targetOrg.id,
        targetOrg.name,
        analysis.retention_days,
        analysis.cutoff_at
      );
      setCleanupBundle(bundle);
      setCleanupFileVerified(null);

      const blob = new Blob([JSON.stringify(bundle, null, 2)], {
        type: 'application/json',
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `archive-nettoyage-comptoirpro-${targetOrg.id.slice(0, 8)}-${analysis.cutoff_at.slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);

      setCleanupJsonDownloaded(true);
      setSuccessMsg(
        `Archive relationnelle v${bundle.version} téléchargée (SHA-256 : ${bundle.checksum_sha256.slice(0, 16)}…). Passez à l’étape 5 pour vérifier le fichier.`
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Génération de l’archive complète impossible.'
      );
    } finally {
      setProcessing(false);
    }
  };

  const handleDownloadCleanupArchivePdf = () => {
    if (!cleanupBundle) return;
    generateSuperAdminArchivePdf(cleanupBundle, true);
    setCleanupPdfDownloaded(true);
  };

  const handleVerifyCleanupArchiveFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !cleanupBundle) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as ArchiveBundle;
      const check = await validateArchiveRelationalIntegrity(parsed);
      const errors = [...check.errors];

      if (parsed.organization_id !== cleanupBundle.organization_id) {
        errors.push('Le fichier sélectionné appartient à un autre établissement.');
      }
      if (check.computedChecksum.toLowerCase() !== cleanupBundle.checksum_sha256.toLowerCase()) {
        errors.push('Le fichier sélectionné ne correspond pas à l’archive générée à l’étape 4.');
      }

      const isFullyValid = check.valid && errors.length === 0;
      setCleanupFileVerified({
        valid: isFullyValid,
        checksum: check.computedChecksum,
        errors,
      });

      if (!isFullyValid) {
        setErrorMsg(errors[0] ?? 'Archive invalide ou corrompue.');
      } else {
        setSuccessMsg(
          'Intégrité confirmée : empreinte SHA-256 et relations entre tables vérifiées sur le fichier téléchargé.'
        );
      }
    } catch {
      setCleanupFileVerified({
        valid: false,
        checksum: '',
        errors: ['Fichier JSON illisible.'],
      });
      setErrorMsg('Impossible de lire ce fichier JSON.');
    }
  };

  const handleExecuteControlledCleanup = async () => {
    const targetOrg = orgs.find((o) => o.id === cleanupOrgId);
    if (!targetOrg || !analysis || !cleanupBundle || !cleanupFileVerified?.valid) return;
    setProcessing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const report = await executeControlledDataCleanup({
        orgId: targetOrg.id,
        orgName: targetOrg.name,
        archiveBundle: cleanupBundle,
        retentionDays: analysis.retention_days,
        cutoffAtIso: analysis.cutoff_at,
        idempotencyKey: cleanupIdempotencyKey,
        actorId: profile?.id,
      });
      setLatestCleanupReport(report);
      setConfirmCleanupOpen(false);
      await loadStorageAndHistory(orgs, targetOrg.id);
      resetCleanupFlowForSelection();

      setSuccessMsg(
        report.duplicate
          ? 'Cette opération avait déjà été exécutée (protection anti-doublon idempotente).'
          : `Nettoyage exécuté avec succès pour « ${targetOrg.name} » : ${report.deleted_counts.total_deleted_rows ?? 0} ligne(s) > ${analysis.retention_days}j supprimée(s), synthèses financières et données protégées conservées.`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Nettoyage refusé.');
      setConfirmCleanupOpen(false);
    } finally {
      setProcessing(false);
    }
  };

  // --------------------------------------------------------------------------
  // Archivage ponctuel & Restauration JSON
  // --------------------------------------------------------------------------
  const handlePrepareArchive = async () => {
    const targetOrg = orgs.find((o) => o.id === archiveOrgId);
    if (!targetOrg) {
      setErrorMsg('Sélectionnez un établissement à archiver.');
      return;
    }
    setProcessing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    setDownloadedPdf(false);
    setDownloadedJson(false);
    try {
      const startIso = `${archiveStart}T00:00:00.000Z`;
      const endIso = `${archiveEnd}T23:59:59.999Z`;
      const bundle = await buildOrganizationArchiveBundle(
        targetOrg.id,
        targetOrg.name,
        startIso,
        endIso
      );
      setArchiveBundle(bundle);
      setSuccessMsg(
        `Archive relationnelle v${bundle.version} préparée pour « ${targetOrg.name} » · SHA-256 : ${bundle.checksum_sha256.slice(0, 16)}…`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Préparation de l’archive impossible.');
    } finally {
      setProcessing(false);
    }
  };

  const handleDownloadArchivePdf = () => {
    if (!archiveBundle) return;
    generateSuperAdminArchivePdf(archiveBundle, true);
    setDownloadedPdf(true);
  };

  const handleDownloadArchiveJson = () => {
    if (!archiveBundle) return;
    const blob = new Blob([JSON.stringify(archiveBundle, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `archive-comptoirpro-${archiveBundle.organization_id.slice(0, 8)}-${archiveStart}-${archiveEnd}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    setDownloadedJson(true);
  };

  const handleUploadArchiveJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as ArchiveBundle;
      const check = await validateArchiveRelationalIntegrity(parsed);
      setUploadedBundle(parsed);
      setUploadedIntegrityValid(check.valid);
      setUploadedIntegrityErrors(check.errors);
      setUploadedChecksum(check.computedChecksum);
      if (!check.valid) {
        setErrorMsg(check.errors[0] ?? 'Archive JSON invalide ou corrompue.');
      } else {
        setSuccessMsg(
          `Archive JSON vérifiée pour « ${parsed.organization_name} » (SHA-256 + relations entre tables conformes).`
        );
      }
    } catch {
      setErrorMsg('Fichier JSON d’archive illisible.');
      setUploadedBundle(null);
      setUploadedIntegrityValid(null);
      setUploadedIntegrityErrors([]);
    }
  };

  const handleRestoreUploaded = async () => {
    if (!uploadedBundle || !uploadedIntegrityValid) return;
    setProcessing(true);
    setErrorMsg(null);
    setSuccessMsg(null);
    try {
      const res = await restoreArchiveBundleLocallyOrCheck(uploadedBundle);
      await loadStorageAndHistory(orgs, uploadedBundle.organization_id);
      setSuccessMsg(
        `Restauration relationnelle terminée pour « ${uploadedBundle.organization_name} » (SHA-256 : ${res.verifiedChecksum.slice(0, 14)}…).`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Restauration échouée.');
    } finally {
      setProcessing(false);
    }
  };

  const filteredOrgs = orgs.filter((o) => (filter === 'all' ? true : o.status === filter));

  const handleLogout = async () => {
    await logout();
    navigate('/connexion', { replace: true });
  };

  return (
    <div className="min-h-dvh bg-slate-50 text-slate-900 flex flex-col">
      <OfflineBanner />
      <header className="border-b border-slate-200 bg-white mobile-header-safe">
        <div className="mx-auto max-w-6xl px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark />
            <span className="hidden sm:inline text-xs text-slate-500">
              Console Super Administrateur ·{' '}
              {isLocalDevMode ? 'Atelier local' : 'MFA TOTP vérifié'}
            </span>
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden md:inline text-xs font-medium text-slate-600">
              {profile?.full_name}
            </span>
            <Button variant="secondary" onClick={() => void handleLogout()}>
              <LogOut className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>Déconnexion</span>
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1 mx-auto w-full max-w-6xl px-4 sm:px-6 py-6 sm:py-8 mobile-bottom-nav-safe space-y-6">
        <div className="rounded-2xl border border-slate-200 bg-white p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex items-start gap-3">
            <ShieldCheck className="w-5 h-5 text-teal-800 shrink-0 mt-0.5" aria-hidden="true" />
            <div>
              <h1 className="font-display text-lg font-bold text-slate-900">
                Gouvernance plateforme COMPTOIRPRO
              </h1>
              <p className="text-sm text-slate-600 mt-0.5">
                Validation des établissements, incidents, politique de conservation 30 jours et restauration vérifiée.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap rounded-xl bg-slate-100 p-1 gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setSection('orgs')}
              className={[
                'px-3.5 py-2 min-h-[42px] rounded-lg text-xs font-semibold transition-colors',
                section === 'orgs' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
              ].join(' ')}
            >
              Entreprises &amp; Incidents
            </button>
            <button
              type="button"
              onClick={() => {
                setSection('cleanup');
                void loadStorageAndHistory(orgs, cleanupOrgId);
              }}
              className={[
                'inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] rounded-lg text-xs font-semibold transition-colors',
                section === 'cleanup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
              ].join(' ')}
            >
              <Trash2 className="w-3.5 h-3.5 text-amber-700" aria-hidden="true" />
              <span>Nettoyage des données anciennes</span>
            </button>
            <button
              type="button"
              onClick={() => setSection('archives')}
              className={[
                'inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] rounded-lg text-xs font-semibold transition-colors',
                section === 'archives' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
              ].join(' ')}
            >
              <Archive className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Archivage &amp; Restauration</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSection('saspay');
                const targetId = saspayOrgId || orgs[0]?.id;
                if (targetId) {
                  void loadSasPayDiagnostics(targetId).then(setSaspayDiag).catch(() => {});
                }
              }}
              className={[
                'inline-flex items-center gap-1.5 px-3.5 py-2 min-h-[42px] rounded-lg text-xs font-semibold transition-colors',
                section === 'saspay' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
              ].join(' ')}
            >
              <CreditCard className="w-3.5 h-3.5 text-teal-700" aria-hidden="true" />
              <span>SasPay Sandbox</span>
            </button>
          </div>
        </div>

        {errorMsg && <FeedbackBanner tone="error" title="Erreur" message={errorMsg} />}
        {successMsg && <FeedbackBanner tone="success" title="Mise à jour" message={successMsg} />}

        {/* ================================================================= */}
        {/* ONGLET 1 : ENTREPRISES & INCIDENTS                                */}
        {/* ================================================================= */}
        {section === 'orgs' && (
          <>
            <div className="inline-flex rounded-xl bg-slate-200/70 p-1 gap-1 overflow-x-auto max-w-full">
              {(
                [
                  { id: 'all', label: 'Toutes' },
                  { id: OrgStatus.PENDING_VALIDATION, label: 'En attente' },
                  { id: OrgStatus.ACTIVE, label: 'Actives' },
                  { id: OrgStatus.SUSPENDED, label: 'Suspendues' },
                ] as Array<{ id: StatusFilter; label: string }>
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFilter(tab.id)}
                  className={[
                    'px-3.5 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                    filter === tab.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                  ].join(' ')}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {loading ? (
              <LoadingState label="Chargement des établissements..." />
            ) : filteredOrgs.length === 0 ? (
              <EmptyState
                title="Aucune entreprise dans cette catégorie"
                description="Les nouvelles inscriptions soumises par les patrons apparaîtront ici pour validation."
              />
            ) : (
              <div className="space-y-4">
                {filteredOrgs.map((org) => {
                  const enabledMods = org.organization_modules
                    .filter((m) => m.is_enabled)
                    .map((m) => m.module);
                  const requestedMods = org.organization_modules
                    .filter((m) => m.is_requested)
                    .map((m) => m.module);
                  const quote = getSubscriptionQuote(
                    enabledMods.length > 0 ? enabledMods : requestedMods
                  );

                  const statusTone =
                    org.status === OrgStatus.ACTIVE
                      ? 'success'
                      : org.status === OrgStatus.PENDING_VALIDATION
                        ? 'warning'
                        : 'danger';

                  return (
                    <div
                      key={org.id}
                      className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4"
                    >
                      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2">
                        <div>
                          <h2 className="font-display text-base font-bold text-slate-900">
                            {org.name}
                          </h2>
                          <p className="text-xs text-slate-500">
                            {org.city}, {getCountryLabel(org.country_code)}
                            <span aria-hidden="true"> · </span>
                            <span>{org.phone}</span>
                            <span aria-hidden="true"> · </span>
                            <span className="font-mono tabular-nums">
                              Inscrit le {formatDateFR(org.created_at)}
                            </span>
                            <span aria-hidden="true"> · </span>
                            <span className="font-semibold text-slate-700">
                              Tarif : {formatFCFA(quote.monthlyPriceFcfa)} / mois
                            </span>
                          </p>
                        </div>
                        <SemanticStatusText
                          tone={statusTone}
                          label={ORG_STATUS_LABELS[org.status]}
                        />
                      </div>

                      <div className="border-t border-slate-100 pt-3 space-y-2">
                        <p className="text-xs font-medium text-slate-600">
                          Modules activables (demandés :{' '}
                          {requestedMods.map((m) => MODULE_META[m].title).join(', ') || 'Aucun'})
                        </p>
                        <div className="flex flex-wrap gap-2">
                          {(Object.values(BusinessModule) as BusinessModule[]).map((mod) => {
                            const checked = enabledMods.includes(mod);
                            return (
                              <button
                                key={mod}
                                type="button"
                                onClick={() => handleToggleModuleDraft(org, mod)}
                                className={[
                                  'px-3.5 py-2 rounded-xl border text-xs font-semibold min-h-[42px]',
                                  checked
                                    ? 'border-teal-700 bg-teal-50 text-teal-900'
                                    : 'border-slate-200 text-slate-600 hover:bg-slate-50',
                                ].join(' ')}
                              >
                                {MODULE_META[mod].title}
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-3 pt-1">
                        <Button
                          onClick={() =>
                            setPendingAction({
                              org,
                              newStatus: OrgStatus.ACTIVE,
                              modules: enabledMods.length > 0 ? enabledMods : requestedMods,
                            })
                          }
                        >
                          {org.status === OrgStatus.ACTIVE
                            ? 'Enregistrer les modules'
                            : 'Valider (essai 10j)'}
                        </Button>

                        {org.status !== OrgStatus.SUSPENDED && (
                          <Button
                            variant="danger"
                            onClick={() =>
                              setPendingAction({
                                org,
                                newStatus: OrgStatus.SUSPENDED,
                                modules: enabledMods,
                              })
                            }
                          >
                            Suspendre
                          </Button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <section className="space-y-3 pt-4">
              <h2 className="font-display text-base font-bold text-slate-900">
                Incidents signalés ({incidents.length})
              </h2>
              {incidents.length === 0 ? (
                <div className="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-600">
                  Aucun incident ouvert sur la plateforme.
                </div>
              ) : (
                <div className="rounded-2xl border border-slate-200 bg-white divide-y divide-slate-100">
                  {incidents.map((inc) => (
                    <div
                      key={inc.id}
                      className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
                    >
                      <div>
                        <p className="text-sm font-semibold text-slate-900">{inc.title}</p>
                        <p className="text-xs text-slate-600 mt-0.5">{inc.description}</p>
                      </div>
                      {inc.status !== 'resolved' ? (
                        <Button
                          variant="secondary"
                          onClick={() =>
                            void updateIncidentStatusAdmin(inc.id, 'resolved').then(loadAdminData)
                          }
                        >
                          Marquer résolu
                        </Button>
                      ) : (
                        <SemanticStatusText tone="success" label="Résolu" />
                      )}
                    </div>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {/* ================================================================= */}
        {/* ONGLET 2 : NETTOYAGE DES DONNÉES ANCIENNES (WORKFLOW 7 ÉTAPES)     */}
        {/* ================================================================= */}
        {section === 'cleanup' && (
          <div className="space-y-5">
            {/* Politique officielle rappelée sur mobile */}
            <section className="rounded-2xl border border-teal-200 bg-teal-50/70 p-4 sm:p-5 space-y-2">
              <div className="flex items-start gap-2.5">
                <Lock className="w-5 h-5 text-teal-800 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="font-display text-sm sm:text-base font-bold text-slate-900">
                    Politique officielle de conservation — 30 jours minimum
                  </h2>
                  <p className="text-xs text-slate-700 mt-1 leading-relaxed">
                    Aucune suppression automatique. Avant toute suppression manuelle de lignes détaillées de plus de 30 jours, une archive complète (parents + enfants) est téléchargée et vérifiée (SHA-256 + relations), et les synthèses financières sont conservées en base.
                  </p>
                </div>
              </div>
            </section>

            {/* ÉTAPE 1 : État du stockage */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2.5">
                  <HardDrive className="w-5 h-5 text-teal-800 shrink-0" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      1. État du stockage (Supabase Free 500 Mo)
                    </h2>
                    <p className="text-xs text-slate-500">
                      {storageStatus?.is_local_estimate
                        ? 'Estimation locale (mode hors connexion / atelier sans serveur Supabase configuré)'
                        : 'Mesure réelle de la base PostgreSQL'}
                    </p>
                  </div>
                </div>
                <Button
                  variant="secondary"
                  loading={processing}
                  onClick={() => void handleRefreshStorage()}
                >
                  <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Actualiser</span>
                </Button>
              </div>

              {storageStatus ? (
                <div className="space-y-4">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-2">
                    <div className="flex items-center justify-between text-xs sm:text-sm">
                      <span className="font-medium text-slate-700">Occupation estimée / réelle</span>
                      <span className="font-mono font-bold text-slate-900 tabular-nums">
                        {formatBytesReadable(storageStatus.database_size_bytes)} / 500 Mo ({storageStatus.usage_percent}%)
                      </span>
                    </div>
                    <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                      <div
                        className={[
                          'h-full rounded-full transition-all',
                          storageStatus.usage_percent > 80
                            ? 'bg-red-600'
                            : storageStatus.usage_percent > 50
                              ? 'bg-amber-600'
                              : 'bg-teal-700',
                        ].join(' ')}
                        style={{ width: `${Math.min(100, Math.max(2, storageStatus.usage_percent))}%` }}
                      />
                    </div>
                  </div>

                  {storageStatus.organizations.length > 0 && (
                    <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                      {storageStatus.organizations.map((orgRow) => (
                        <div
                          key={orgRow.organization_id}
                          className="p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs"
                        >
                          <div>
                            <p className="font-semibold text-slate-900 text-sm">
                              {orgRow.organization_name}
                            </p>
                            <p className="text-slate-500">
                              Total opérationnel : {orgRow.total_operational_rows} ligne(s)
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-1 tabular-nums">
                              {orgRow.rows_older_than_30d} ligne(s) &gt; 30 jours
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <LoadingState label="Calcul de l’occupation stockage..." />
              )}
            </section>

            {/* ÉTAPE 2 : Analyser les données anciennes */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center gap-2.5">
                <Search className="w-5 h-5 text-teal-800 shrink-0" aria-hidden="true" />
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    2. Analyser les données anciennes
                  </h2>
                  <p className="text-xs text-slate-500">
                    Conservation minimale obligatoire : 30 jours. Aucune donnée récente ne peut être sélectionnée.
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Établissement ciblé
                  </label>
                  <select
                    value={cleanupOrgId}
                    onChange={(e) => {
                      setCleanupOrgId(e.target.value);
                      resetCleanupFlowForSelection();
                      void listCleanupReportsAdmin(e.target.value).then(setCleanupHistory);
                    }}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    {orgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} ({o.city})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Conserver au minimum (jours ≥ 30)
                  </label>
                  <input
                    type="number"
                    min={MIN_RETENTION_DAYS}
                    value={retentionDays}
                    onChange={(e) => {
                      setRetentionDays(Number(e.target.value));
                      resetCleanupFlowForSelection();
                    }}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base font-mono text-slate-900 tabular-nums"
                  />
                </div>
              </div>

              <Button loading={processing} onClick={() => void handleAnalyzeOldData()}>
                <Search className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span>Analyser les données anciennes</span>
              </Button>
            </section>

            {/* ÉTAPE 3 : Voir précisément les données éligibles vs protégées */}
            {analysis && (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-5">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      3. Détail exact des données éligibles et protégées
                    </h2>
                    <p className="text-xs text-slate-500">
                      Date butoir : {formatDateTimeFR(analysis.cutoff_at)} · Espace libérable estimé :{' '}
                      <strong className="text-slate-900">
                        {formatBytesReadable(analysis.estimated_bytes_freed)}
                      </strong>
                    </p>
                  </div>
                  <SemanticStatusText
                    tone={analysis.eligible_counts.total_eligible_rows > 0 ? 'warning' : 'success'}
                    label={`${analysis.eligible_counts.total_eligible_rows} ligne(s) éligible(s)`}
                  />
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  {/* Données éligibles (>30j soldées) */}
                  <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-4 space-y-3">
                    <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Database className="w-4 h-4 text-amber-700" aria-hidden="true" />
                      <span>Données éligibles (&gt; {analysis.retention_days} jours, soldées)</span>
                    </h3>
                    <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                      <div className="rounded-lg bg-white p-2.5 border border-amber-100">
                        <span className="text-slate-500">Ventes Bar (+ lignes)</span>
                        <p className="font-mono font-bold text-slate-900">
                          {analysis.eligible_counts.bar_sales} (+{analysis.eligible_counts.bar_sale_items})
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-amber-100">
                        <span className="text-slate-500">Commandes Resto (+ lignes)</span>
                        <p className="font-mono font-bold text-slate-900">
                          {analysis.eligible_counts.restaurant_orders} (+{analysis.eligible_counts.restaurant_order_items})
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-amber-100">
                        <span className="text-slate-500">Séjours soldés (+ règlements)</span>
                        <p className="font-mono font-bold text-slate-900">
                          {analysis.eligible_counts.stays} (+{analysis.eligible_counts.stay_payments})
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-amber-100">
                        <span className="text-slate-500">Mouvements stock / Bons</span>
                        <p className="font-mono font-bold text-slate-900">
                          {analysis.eligible_counts.stock_movements} / {analysis.eligible_counts.purchase_orders}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-amber-100">
                        <span className="text-slate-500">Dépenses / Caisses closes</span>
                        <p className="font-mono font-bold text-slate-900">
                          {analysis.eligible_counts.expenses} / {analysis.eligible_counts.cash_registers}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-amber-100">
                        <span className="text-slate-500">Écritures ardoises soldées</span>
                        <p className="font-mono font-bold text-slate-900">
                          {analysis.eligible_counts.credit_ledger_entries}
                        </p>
                      </div>
                    </div>
                    <div className="rounded-lg bg-white p-3 border border-amber-200 text-xs space-y-1 tabular-nums">
                      <p className="font-semibold text-slate-800">
                        Synthèse financière qui sera conservée avant suppression :
                      </p>
                      <p className="text-slate-600">
                        CA Bar : {formatFCFA(analysis.summary_preview.bar_billed_fcfa)} · Resto :{' '}
                        {formatFCFA(analysis.summary_preview.restaurant_billed_fcfa)} · Héb :{' '}
                        {formatFCFA(analysis.summary_preview.stays_billed_fcfa)}
                      </p>
                      <p className="text-slate-600">
                        Dépenses : {formatFCFA(analysis.summary_preview.expenses_fcfa)} · Achats :{' '}
                        {formatFCFA(analysis.summary_preview.purchases_cost_fcfa)}
                      </p>
                    </div>
                  </div>

                  {/* Données protégées (intactes) */}
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                    <h3 className="font-display text-sm font-bold text-slate-900 flex items-center gap-2">
                      <ShieldCheck className="w-4 h-4 text-emerald-700" aria-hidden="true" />
                      <span>Données protégées (jamais supprimées)</span>
                    </h3>
                    <div className="grid grid-cols-2 gap-2 text-xs tabular-nums">
                      <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                        <span className="text-slate-500">Activité récente (&lt; {analysis.retention_days}j)</span>
                        <p className="font-mono font-bold text-emerald-800">
                          {analysis.protected_counts.recent_within_30d_rows} ligne(s)
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                        <span className="text-slate-500">Ardoises ouvertes</span>
                        <p className="font-mono font-bold text-emerald-800">
                          {analysis.protected_counts.open_credit_customers} ({formatFCFA(analysis.protected_counts.open_credit_balance_fcfa)})
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                        <span className="text-slate-500">Commandes non soldées</span>
                        <p className="font-mono font-bold text-emerald-800">
                          {analysis.protected_counts.unpaid_orders}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                        <span className="text-slate-500">Séjours en cours / dus</span>
                        <p className="font-mono font-bold text-emerald-800">
                          {analysis.protected_counts.active_or_unpaid_stays}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                        <span className="text-slate-500">Stocks produits actuels</span>
                        <p className="font-mono font-bold text-emerald-800">
                          {analysis.protected_counts.products_current_stock} réf.
                        </p>
                      </div>
                      <div className="rounded-lg bg-white p-2.5 border border-emerald-100">
                        <span className="text-slate-500">Caisses ouvertes &amp; Synthèses</span>
                        <p className="font-mono font-bold text-emerald-800">
                          {analysis.protected_counts.open_cash_registers} caisse(s) · {analysis.protected_counts.historical_summaries_count} bilan(s)
                        </p>
                      </div>
                    </div>
                    <p className="text-xs text-slate-600">
                      Comptes utilisateurs ({analysis.protected_counts.profiles_count}), abonnements, paiements SasPay et journaux d’audit ({analysis.protected_counts.audit_logs_count}) sont intégralement préservés.
                    </p>
                  </div>
                </div>
              </section>
            )}

            {/* ÉTAPE 4 : Télécharger une archive complète */}
            {analysis && (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                  <FileJson className="w-5 h-5 text-teal-800 shrink-0" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      4. Télécharger l’archive relationnelle complète (JSON + PDF)
                    </h2>
                    <p className="text-xs text-slate-500">
                      L’archive JSON v2.1 inclut toutes les tables parentes (catégories, fournisseurs, produits, tables, chambres, clients) et les lignes détaillées à nettoyer afin de permettre une restauration complète sans perte de relations.
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap gap-3">
                  <Button
                    loading={processing}
                    disabled={analysis.eligible_counts.total_eligible_rows === 0}
                    onClick={() => void handleDownloadCleanupArchiveJson()}
                  >
                    <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>
                      {cleanupJsonDownloaded
                        ? 'Archive JSON complète téléchargée ✓'
                        : 'Télécharger l’archive JSON complète'}
                    </span>
                  </Button>

                  {cleanupBundle && (
                    <Button variant="secondary" onClick={handleDownloadCleanupArchivePdf}>
                      <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        {cleanupPdfDownloaded
                          ? 'Dossier PDF téléchargé ✓'
                          : 'Télécharger le dossier PDF'}
                      </span>
                    </Button>
                  )}
                </div>

                {analysis.eligible_counts.total_eligible_rows === 0 && (
                  <p className="text-xs text-slate-600">
                    Aucune ligne soldée antérieure à {analysis.retention_days} jours n’est actuellement éligible au nettoyage pour cet établissement.
                  </p>
                )}

                {cleanupBundle && (
                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 text-xs space-y-1.5">
                    <p className="font-semibold text-slate-800">
                      Relations préservées : {cleanupBundle.counts.categories ?? 0} catégories ·{' '}
                      {cleanupBundle.counts.suppliers ?? 0} fournisseurs · {cleanupBundle.counts.products} produits ·{' '}
                      {cleanupBundle.counts.rooms ?? 0} chambres · {cleanupBundle.counts.credit_customers} clients ardoises
                    </p>
                    <p className="font-mono text-slate-600 break-all">
                      Empreinte SHA-256 : {cleanupBundle.checksum_sha256}
                    </p>
                  </div>
                )}
              </section>
            )}

            {/* ÉTAPE 5 : Vérifier l'intégrité de l'archive téléchargée */}
            {cleanupBundle && cleanupJsonDownloaded && (
              <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                  <FileCheck2 className="w-5 h-5 text-teal-800 shrink-0" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      5. Vérifier l’intégrité de l’archive téléchargée
                    </h2>
                    <p className="text-xs text-slate-500">
                      Sélectionnez le fichier JSON que vous venez de télécharger sur votre téléphone pour vérifier son empreinte SHA-256 et ses relations avant toute suppression.
                    </p>
                  </div>
                </div>

                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleVerifyCleanupArchiveFile(e)}
                  className="block w-full text-sm text-slate-700 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border file:border-slate-300 file:text-xs file:font-semibold file:bg-white file:text-slate-800 hover:file:bg-slate-50"
                />

                {cleanupFileVerified && (
                  <div
                    className={[
                      'rounded-xl border p-3.5 text-xs space-y-1.5',
                      cleanupFileVerified.valid
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-950'
                        : 'border-red-200 bg-red-50 text-red-900',
                    ].join(' ')}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold">
                        {cleanupFileVerified.valid
                          ? 'Archive vérifiée et restaurable'
                          : 'Vérification échouée'}
                      </span>
                      <SemanticStatusText
                        tone={cleanupFileVerified.valid ? 'success' : 'danger'}
                        label={cleanupFileVerified.valid ? 'SHA-256 + FK OK' : 'Rejetée'}
                      />
                    </div>
                    {cleanupFileVerified.checksum && (
                      <p className="font-mono break-all">
                        Empreinte lue : {cleanupFileVerified.checksum}
                      </p>
                    )}
                    {cleanupFileVerified.errors.map((err, idx) => (
                      <p key={idx} className="font-medium">
                        {err}
                      </p>
                    ))}
                  </div>
                )}
              </section>
            )}

            {/* ÉTAPE 6 : Confirmer le nettoyage */}
            {cleanupBundle && cleanupFileVerified?.valid && (
              <section className="rounded-2xl border border-red-200 bg-white p-5 space-y-4">
                <div className="flex items-center gap-2.5">
                  <ShieldAlert className="w-5 h-5 text-red-700 shrink-0" aria-hidden="true" />
                  <div>
                    <h2 className="font-display text-base font-bold text-slate-900">
                      6. Confirmer le nettoyage contrôlé
                    </h2>
                    <p className="text-xs text-slate-500">
                      Transaction atomique protégée par clé d’idempotence ({cleanupIdempotencyKey.slice(0, 12)}…).
                    </p>
                  </div>
                </div>

                <label className="flex items-start gap-2.5 text-xs sm:text-sm text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cleanupAck}
                    onChange={(e) => setCleanupAck(e.target.checked)}
                    className="mt-1 h-4 w-4 rounded border-slate-300 text-teal-700"
                  />
                  <span>
                    Je confirme que l’archive relationnelle vérifiée a bien été sauvegardée hors base et j’autorise la suppression des données soldées de plus de {analysis?.retention_days ?? 30} jours avec conservation des synthèses historiques.
                  </span>
                </label>

                <Button
                  variant="danger"
                  disabled={!cleanupAck || processing}
                  onClick={() => setConfirmCleanupOpen(true)}
                >
                  <Trash2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Confirmer le nettoyage des données anciennes</span>
                </Button>
              </section>
            )}

            {/* ÉTAPE 7 : Rapport de nettoyage & Historique persistant */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                <h2 className="font-display text-base font-bold text-slate-900">
                  7. Rapports de nettoyage exécutés
                </h2>
                {latestCleanupReport && (
                  <Button
                    variant="secondary"
                    onClick={() => generateCleanupExecutionReportPdf(latestCleanupReport, true)}
                  >
                    <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>Télécharger le dernier rapport PDF</span>
                  </Button>
                )}
              </div>

              {latestCleanupReport && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-4 space-y-2 text-xs">
                  <p className="font-bold text-slate-900 text-sm">
                    Dernier nettoyage confirmé — {latestCleanupReport.organization_name}
                  </p>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 tabular-nums">
                    <div>
                      <span className="text-slate-500">Lignes supprimées</span>
                      <p className="font-mono font-bold text-slate-900">
                        {latestCleanupReport.deleted_counts?.total_deleted_rows ?? 0}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Espace libéré est.</span>
                      <p className="font-mono font-bold text-emerald-800">
                        {formatBytesReadable(latestCleanupReport.estimated_bytes_freed)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">CA synthétisé conservé</span>
                      <p className="font-mono font-bold text-slate-900">
                        {formatFCFA(latestCleanupReport.preserved_summary_totals?.billed_revenue_fcfa ?? 0)}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Charges synthétisées</span>
                      <p className="font-mono font-bold text-slate-900">
                        {formatFCFA(
                          (latestCleanupReport.preserved_summary_totals?.expenses_fcfa ?? 0) +
                            (latestCleanupReport.preserved_summary_totals?.purchases_cost_fcfa ?? 0)
                        )}
                      </p>
                    </div>
                  </div>
                </div>
              )}

              {cleanupHistory.length === 0 ? (
                <p className="text-sm text-slate-500">
                  Aucun nettoyage exécuté pour l’établissement sélectionné.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                  {cleanupHistory.map((rep) => (
                    <div
                      key={rep.id}
                      className="p-3.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <p className="font-semibold text-slate-900 text-sm">
                          {rep.organization_name} · Rétention {rep.retention_days}j (butoir{' '}
                          {formatDateFR(rep.cutoff_at)})
                        </p>
                        <p className="text-slate-500">
                          Exécuté le {formatDateTimeFR(rep.executed_at)} ·{' '}
                          {rep.deleted_counts?.total_deleted_rows ?? 0} ligne(s) supprimée(s) · CA conservé :{' '}
                          {formatFCFA(rep.preserved_summary_totals?.billed_revenue_fcfa ?? 0)}
                        </p>
                      </div>
                      <Button
                        variant="secondary"
                        className="shrink-0"
                        onClick={() => generateCleanupExecutionReportPdf(rep, true)}
                      >
                        <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                        <span>Rapport PDF</span>
                      </Button>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* ONGLET 3 : ARCHIVAGE PONCTUEL & RESTAURATION JSON                 */}
        {/* ================================================================= */}
        {section === 'archives' && (
          <div className="space-y-5">
            {/* Export période personnalisée */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  1. Exporter une archive relationnelle par période (PDF + JSON SHA-256)
                </h2>
                <p className="text-xs text-slate-600 mt-1">
                  Exporte toutes les tables parentes et les opérations sur la période choisie. Pour supprimer en sécurité les données anciennes (&gt; 30 jours), utilisez l’onglet « Nettoyage des données anciennes ».
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Entreprise
                  </label>
                  <select
                    value={archiveOrgId}
                    onChange={(e) => setArchiveOrgId(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    {orgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} ({o.city})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Début période
                  </label>
                  <input
                    type="date"
                    value={archiveStart}
                    onChange={(e) => setArchiveStart(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base font-mono text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Fin période
                  </label>
                  <input
                    type="date"
                    value={archiveEnd}
                    onChange={(e) => setArchiveEnd(e.target.value)}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base font-mono text-slate-900"
                  />
                </div>
              </div>

              <Button loading={processing} onClick={() => void handlePrepareArchive()}>
                Préparer l’archive relationnelle
              </Button>

              {archiveBundle && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-4">
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs tabular-nums">
                    <div>
                      <span className="text-slate-500">Ventes Bar</span>
                      <p className="font-mono font-bold text-slate-900">
                        {archiveBundle.counts.bar_sales}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Commandes Restau</span>
                      <p className="font-mono font-bold text-slate-900">
                        {archiveBundle.counts.restaurant_orders}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Séjours</span>
                      <p className="font-mono font-bold text-slate-900">
                        {archiveBundle.counts.stays}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Mouvements stock</span>
                      <p className="font-mono font-bold text-slate-900">
                        {archiveBundle.counts.stock_movements}
                      </p>
                    </div>
                    <div>
                      <span className="text-slate-500">Dépenses &amp; Caisses</span>
                      <p className="font-mono font-bold text-slate-900">
                        {archiveBundle.counts.expenses + archiveBundle.counts.cash_registers}
                      </p>
                    </div>
                  </div>

                  <p className="text-xs font-mono text-slate-600 break-all">
                    SHA-256 : {archiveBundle.checksum_sha256}
                  </p>

                  <div className="flex flex-wrap gap-3">
                    <Button variant="secondary" onClick={handleDownloadArchivePdf}>
                      <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        {downloadedPdf ? 'PDF téléchargé ✓' : 'Télécharger le dossier PDF'}
                      </span>
                    </Button>
                    <Button variant="secondary" onClick={handleDownloadArchiveJson}>
                      <FileJson className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>
                        {downloadedJson ? 'Archive JSON téléchargée ✓' : 'Télécharger archive JSON'}
                      </span>
                    </Button>
                  </div>
                </div>
              )}
            </section>

            {/* Vérification SHA-256 + Relations & Restauration */}
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex items-center gap-2">
                <RotateCcw className="w-4 h-4 text-teal-800" aria-hidden="true" />
                <h2 className="font-display text-base font-bold text-slate-900">
                  2. Vérifier l’intégrité et restaurer une archive JSON complète
                </h2>
              </div>

              <input
                type="file"
                accept=".json,application/json"
                onChange={(e) => void handleUploadArchiveJson(e)}
                className="block w-full text-sm text-slate-700 file:mr-4 file:py-2.5 file:px-4 file:rounded-xl file:border file:border-slate-300 file:text-xs file:font-semibold file:bg-white file:text-slate-800 hover:file:bg-slate-50"
              />

              {uploadedBundle && (
                <div className="rounded-xl border border-slate-200 p-4 space-y-3 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-900">
                      {uploadedBundle.organization_name} ({formatDateFR(uploadedBundle.period_start)}{' '}
                      au {formatDateFR(uploadedBundle.period_end)})
                    </span>
                    <SemanticStatusText
                      tone={uploadedIntegrityValid ? 'success' : 'danger'}
                      label={
                        uploadedIntegrityValid ? 'SHA-256 + Relations OK' : 'Archive non conforme'
                      }
                    />
                  </div>
                  <p className="font-mono text-slate-500 break-all">
                    Empreinte calculée : {uploadedChecksum}
                  </p>
                  {uploadedIntegrityErrors.map((err, i) => (
                    <p key={i} className="text-red-700 font-medium">
                      {err}
                    </p>
                  ))}
                  {uploadedIntegrityValid && (
                    <Button loading={processing} onClick={() => void handleRestoreUploaded()}>
                      <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Restaurer les données et relations sans écraser les audits</span>
                    </Button>
                  )}
                </div>
              )}
            </section>
          </div>
        )}

        {/* ================================================================= */}
        {/* ONGLET 4 : DIAGNOSTICS SASPAY SANDBOX / PRODUCTION                */}
        {/* ================================================================= */}
        {section === 'saspay' && (
          <div className="space-y-5">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="font-display text-base font-bold text-slate-900">
                    Supervision Paiements SasPay (Sandbox vs Production)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Aucun secret n’est affiché. Un paiement Sandbox ne modifie jamais un abonnement réel.
                  </p>
                </div>
                <Button
                  variant="secondary"
                  loading={processing}
                  onClick={() => {
                    const targetId = saspayOrgId || orgs[0]?.id;
                    if (!targetId) return;
                    setProcessing(true);
                    void loadSasPayDiagnostics(targetId)
                      .then(setSaspayDiag)
                      .catch((e2) =>
                        setErrorMsg(
                          e2 instanceof Error ? e2.message : 'Chargement diagnostics impossible.'
                        )
                      )
                      .finally(() => setProcessing(false));
                  }}
                >
                  <RefreshCw className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>Actualiser</span>
                </Button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-sm font-medium text-slate-800 mb-1.5">
                    Établissement inspecté
                  </label>
                  <select
                    value={saspayOrgId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      setSaspayOrgId(nextId);
                      void loadSasPayDiagnostics(nextId).then(setSaspayDiag).catch(() => {});
                    }}
                    className="w-full min-h-[46px] rounded-xl border border-slate-300 bg-white px-3 text-base text-slate-900"
                  >
                    {orgs.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name} ({o.city})
                      </option>
                    ))}
                  </select>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col justify-center">
                  <span className="text-xs text-slate-500">Environnement actif</span>
                  <p className="font-display text-sm font-bold text-slate-900 mt-0.5">
                    {saspayDiag?.environment === 'production'
                      ? 'PRODUCTION (paiements réels)'
                      : 'SANDBOX (tests isolés, aucun débit réel)'}
                  </p>
                </div>
              </div>

              {saspayDiag && (() => {
                const summary = summarizeSasPayDiagnostics(
                  saspayDiag.transactions,
                  saspayDiag.webhookEvents
                );
                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                      <div className="rounded-xl border border-slate-200 p-3">
                        <span className="text-slate-500">Transactions</span>
                        <p className="font-mono text-lg font-bold text-slate-900 tabular-nums">
                          {summary.totalTransactions}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 p-3">
                        <span className="text-slate-500">En attente</span>
                        <p className="font-mono text-lg font-bold text-amber-700 tabular-nums">
                          {summary.pendingCount}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 p-3">
                        <span className="text-slate-500">Réussis / Échecs</span>
                        <p className="font-mono text-lg font-bold text-slate-900 tabular-nums">
                          {summary.successCount} / {summary.failedOrCancelledCount}
                        </p>
                      </div>
                      <div className="rounded-xl border border-slate-200 p-3">
                        <span className="text-slate-500">Webhooks (rejetés)</span>
                        <p className="font-mono text-lg font-bold text-slate-900 tabular-nums">
                          {summary.webhookReceivedCount} ({summary.webhookRejectedCount})
                        </p>
                      </div>
                    </div>

                    {!isSupabaseConfigured && saspayOrgId && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4 flex flex-wrap items-center gap-2">
                        <span className="text-xs font-semibold text-slate-800 mr-2">
                          Test Sandbox local :
                        </span>
                        {(['pending', 'success', 'failed', 'communication_error'] as const).map(
                          (outcome) => (
                            <Button
                              key={outcome}
                              variant="secondary"
                              onClick={() => {
                                setProcessing(true);
                                void simulateSasPaySandboxScenario({
                                  orgId: saspayOrgId,
                                  countryCode: 'BJ',
                                  networkCode: 'mtn_bj',
                                  customerPhone: '+229 97 00 00 00',
                                  planCode: 'trio',
                                  amountFcfa: 5000,
                                  outcome,
                                })
                                  .then(() => loadSasPayDiagnostics(saspayOrgId))
                                  .then((d) => {
                                    setSaspayDiag(d);
                                    setSuccessMsg(
                                      `Scénario Sandbox « ${outcome} » journalisé sans modifier d’abonnement réel.`
                                    );
                                  })
                                  .finally(() => setProcessing(false));
                              }}
                            >
                              {outcome}
                            </Button>
                          )
                        )}
                      </div>
                    )}

                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                          <Activity className="w-4 h-4 text-teal-800" aria-hidden="true" />
                          <span>Prérequis documentation officielle SasPay</span>
                        </div>
                        <ul className="space-y-1 text-xs text-slate-600 list-disc list-inside">
                          {SASPAY_OFFICIAL_DOC_CHECKLIST.map((item) => (
                            <li key={item}>{item}</li>
                          ))}
                        </ul>
                      </div>

                      <div className="rounded-xl border border-slate-200 p-4 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-bold text-slate-900">
                          <Webhook className="w-4 h-4 text-teal-800" aria-hidden="true" />
                          <span>Webhooks récents ({saspayDiag.webhookEvents.length})</span>
                        </div>
                        {saspayDiag.webhookEvents.length === 0 ? (
                          <p className="text-xs text-slate-500">Aucun événement webhook enregistré.</p>
                        ) : (
                          <div className="divide-y divide-slate-100 max-h-52 overflow-y-auto text-xs">
                            {saspayDiag.webhookEvents.map((ev) => (
                              <div key={ev.id} className="py-2">
                                <p className="font-semibold text-slate-900">
                                  {ev.event_type} · {ev.processing_status}
                                </p>
                                <p className="text-slate-500">{formatDateTimeFR(ev.received_at)}</p>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}
            </section>
          </div>
        )}
      </main>

      <ConfirmDialog
        open={Boolean(pendingAction)}
        title={
          pendingAction?.newStatus === OrgStatus.SUSPENDED
            ? `Suspendre ${pendingAction.org.name} ?`
            : `Activer ${pendingAction?.org.name ?? ''} ?`
        }
        description="Cette décision modifie immédiatement les droits d’accès de l’entreprise et déclenche l’essai gratuit de 10 jours lors de la première validation."
        confirmLabel="Confirmer"
        destructive={pendingAction?.newStatus === OrgStatus.SUSPENDED}
        loading={processing}
        onCancel={() => setPendingAction(null)}
        onConfirm={() => void handleConfirmOrgChange()}
      />

      <ConfirmDialog
        open={confirmCleanupOpen}
        title={`Nettoyer les données de plus de ${analysis?.retention_days ?? 30} jours ?`}
        description="Cette action supprime uniquement les opérations soldées antérieures à la date butoir après archive SHA-256 vérifiée. Les synthèses financières historiques, stocks actuels, ardoises ouvertes, commandes/séjours impayés ou en cours, caisses ouvertes, comptes et audits sont conservés."
        confirmLabel="Exécuter le nettoyage contrôlé"
        destructive
        loading={processing}
        onCancel={() => setConfirmCleanupOpen(false)}
        onConfirm={() => void handleExecuteControlledCleanup()}
      />
    </div>
  );
};
