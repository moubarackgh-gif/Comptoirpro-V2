import React, { useMemo, useState } from 'react';
import { Download, FileText, Share2 } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { FeedbackBanner, LoadingState } from '../../components/ui/StateViews';
import { useAuth } from '../../contexts/AuthContext';
import { useWorkspace } from '../../hooks/useWorkspace';
import { AppShellLayout } from '../../layouts/AppShellLayout';
import { isModuleEnabled } from '../../security/permissions';
import {
  REPORT_TYPE_LABELS,
  type ReportDataset,
  shareOrDownloadReportPdf,
} from '../../services/pdfReportService';
import type { PeriodPreset, ReportType } from '../../types/commercial';
import { BusinessModule } from '../../types/domain';
import { formatDateFR, formatFCFA } from '../../utils/formatters';

function toInputDate(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function resolveRange(preset: PeriodPreset): { start: string; end: string } {
  const now = new Date();
  const end = toInputDate(now);
  if (preset === 'today') return { start: end, end };
  if (preset === '7d') {
    return { start: toInputDate(new Date(now.getTime() - 6 * 86400000)), end };
  }
  if (preset === 'month') {
    return { start: toInputDate(new Date(now.getFullYear(), now.getMonth(), 1)), end };
  }
  return { start: toInputDate(new Date(now.getTime() - 29 * 86400000)), end };
}

const REPORT_DESCRIPTIONS: Record<ReportType, string> = {
  synthese_generale: 'Vue consolidée produits, CA, achats, encaissements, catégories et caisses.',
  bar: 'Activité Bar : casiers/bouteilles, stocks, catégories, tickets et caisse Bar.',
  restaurant: 'Activité Restauration : performance des plats, statuts commandes et caisse Restau.',
  hebergement: 'Activité Hébergement : parc chambres, arrivées, départs, soldes dus et caisse.',
  ventes: 'Détail des ventes Bar et commandes Restauration avec modes de règlement.',
  achats: 'Bons de réception fournisseurs et coûts d’approvisionnement.',
  depenses: 'Sorties de caisse et charges d’exploitation par module et catégorie.',
  stocks: 'Inventaire physique en unités, valorisation et alertes stock bas.',
  recettes: 'Encaissements réels perçus hors ardoises impayées.',
  benefices: 'Estimation du résultat net et trésorerie sur la période choisie.',
  caisses: 'Historique d’ouverture, théorique, comptage réel et écarts de caisse.',
  ardoises: 'Situation des dettes clients en cours et plafonds autorisés.',
  activite_employes: 'Volume d’opérations facturées par collaborateur.',
};

export const RapportsPdfPage: React.FC = () => {
  const { organization, profile, modules } = useAuth();
  const { snapshot, loading, error } = useWorkspace();

  const [preset, setPreset] = useState<PeriodPreset>('30d');
  const [dateStart, setDateStart] = useState(() => resolveRange('30d').start);
  const [dateEnd, setDateEnd] = useState(() => resolveRange('30d').end);
  const [selectedReport, setSelectedReport] = useState<ReportType>('synthese_generale');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const activeModules = useMemo(
    () =>
      (Object.values(BusinessModule) as BusinessModule[]).filter((mod) =>
        isModuleEnabled(organization, modules, mod)
      ),
    [organization, modules]
  );

  const visibleReportTypes = useMemo(() => {
    return (Object.keys(REPORT_TYPE_LABELS) as ReportType[]).filter((type) => {
      if (type === 'bar') return activeModules.includes(BusinessModule.BAR);
      if (type === 'restaurant') return activeModules.includes(BusinessModule.RESTAURANT);
      if (type === 'hebergement') return activeModules.includes(BusinessModule.HEBERGEMENT);
      return true;
    });
  }, [activeModules]);

  const handlePreset = (p: PeriodPreset) => {
    setPreset(p);
    if (p !== 'custom') {
      const r = resolveRange(p);
      setDateStart(r.start);
      setDateEnd(r.end);
    }
  };

  const inRange = (iso: string) => {
    const day = iso.slice(0, 10);
    return day >= dateStart && day <= dateEnd;
  };

  const filteredDataset = useMemo<ReportDataset | null>(() => {
    if (!snapshot || !organization) return null;
    return {
      organizationName: organization.name,
      countryCity: `${organization.city} (${organization.country_code})`,
      periodStart: dateStart,
      periodEnd: dateEnd,
      products: snapshot.products,
      categories: snapshot.categories,
      stockMovements: snapshot.stockMovements.filter((m) => inRange(m.created_at)),
      barSales: snapshot.barSales.filter((s) => inRange(s.created_at)),
      restaurantOrders: snapshot.restaurantOrders.filter((o) => inRange(o.created_at)),
      stays: snapshot.stays.filter((s) => inRange(s.created_at)),
      rooms: snapshot.rooms,
      expenses: snapshot.expenses.filter((e) => inRange(e.created_at)),
      purchaseOrders: snapshot.purchaseOrders.filter((p) => inRange(p.created_at)),
      cashRegisters: snapshot.cashRegisters.filter((c) => inRange(c.opened_at)),
      creditCustomers: snapshot.creditCustomers,
      historicalSummaries: snapshot.historicalSummaries ?? [],
      actorName: profile?.full_name,
      enabledModules: activeModules,
    };
  }, [snapshot, organization, dateStart, dateEnd, profile?.full_name, activeModules]);

  const handleAction = async (type: ReportType, mode: 'download' | 'share') => {
    if (!filteredDataset) return;
    setSelectedReport(type);
    const result = await shareOrDownloadReportPdf(type, filteredDataset, mode);
    if (result === 'shared') {
      setStatusMessage(
        `Le rapport « ${REPORT_TYPE_LABELS[type]} » a été transmis au menu de partage Android.`
      );
    } else if (result === 'downloaded') {
      setStatusMessage(
        `Le document « ${REPORT_TYPE_LABELS[type]} » (${formatDateFR(dateStart)} au ${formatDateFR(dateEnd)}) a été téléchargé.`
      );
    }
  };

  return (
    <AppShellLayout pageTitle="Rapports PDF">
      {loading ? (
        <LoadingState label="Préparation des données PDF..." />
      ) : error ? (
        <FeedbackBanner tone="error" title="Erreur" message={error} />
      ) : (
        <div className="space-y-5">
          {statusMessage && (
            <FeedbackBanner tone="success" title="PDF prêt" message={statusMessage} />
          )}

          {/* Sélection période */}
          <section className="rounded-2xl border border-slate-200 bg-white p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-bold text-slate-900">
                  Période d’exportation
                </h2>
                <p className="text-xs text-slate-500">
                  Choisissez un raccourci ou des dates exactes pour générer ou partager vos PDF A4.
                </p>
              </div>
              <div className="inline-flex rounded-xl bg-slate-100 p-1 gap-1 overflow-x-auto max-w-full">
                {(
                  [
                    { id: 'today', label: 'Auj.' },
                    { id: '7d', label: '7 j' },
                    { id: '30d', label: '30 j' },
                    { id: 'month', label: 'Mois' },
                    { id: 'custom', label: 'Perso' },
                  ] as Array<{ id: PeriodPreset; label: string }>
                ).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handlePreset(p.id)}
                    className={[
                      'px-3 py-2 min-h-[40px] rounded-lg text-xs font-semibold whitespace-nowrap transition-colors',
                      preset === p.id ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600',
                    ].join(' ')}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 min-h-[44px] text-xs text-slate-600">
                <span className="font-medium">Du</span>
                <input
                  type="date"
                  value={dateStart}
                  onChange={(e) => {
                    setPreset('custom');
                    setDateStart(e.target.value);
                  }}
                  className="bg-transparent font-mono text-base text-slate-900 focus:outline-none min-w-0"
                />
              </label>
              <label className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 min-h-[44px] text-xs text-slate-600">
                <span className="font-medium">Au</span>
                <input
                  type="date"
                  value={dateEnd}
                  onChange={(e) => {
                    setPreset('custom');
                    setDateEnd(e.target.value);
                  }}
                  className="bg-transparent font-mono text-base text-slate-900 focus:outline-none min-w-0"
                />
              </label>
            </div>

            {filteredDataset && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 text-xs">
                <div>
                  <span className="text-slate-500">Ventes Bar</span>
                  <p className="font-mono font-bold text-slate-900 tabular-nums">
                    {filteredDataset.barSales.length}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Commandes Restau</span>
                  <p className="font-mono font-bold text-slate-900 tabular-nums">
                    {filteredDataset.restaurantOrders.length}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Séjours Héb.</span>
                  <p className="font-mono font-bold text-slate-900 tabular-nums">
                    {filteredDataset.stays.length}
                  </p>
                </div>
                <div>
                  <span className="text-slate-500">Dépenses</span>
                  <p className="font-mono font-bold text-slate-900 tabular-nums">
                    {formatFCFA(filteredDataset.expenses.reduce((a, b) => a + b.amount_fcfa, 0))}
                  </p>
                </div>
              </div>
            )}
          </section>

          {/* Modèles de rapports PDF adaptés à l'établissement */}
          <section className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {visibleReportTypes.map((type) => {
              const active = selectedReport === type;
              return (
                <div
                  key={type}
                  onClick={() => setSelectedReport(type)}
                  className={[
                    'rounded-2xl border bg-white p-4 flex flex-col justify-between gap-4 cursor-pointer transition-colors',
                    active ? 'border-teal-700 ring-1 ring-teal-700/20' : 'border-slate-200',
                  ].join(' ')}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2 text-teal-800">
                      <FileText className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <h3 className="font-display text-sm font-bold text-slate-900">
                        {REPORT_TYPE_LABELS[type]}
                      </h3>
                    </div>
                    <p className="text-xs text-slate-600 leading-relaxed">
                      {REPORT_DESCRIPTIONS[type]}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant={active ? 'primary' : 'secondary'}
                      className="flex-1"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleAction(type, 'download');
                      }}
                    >
                      <Download className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>Télécharger PDF</span>
                    </Button>
                    <Button
                      variant="secondary"
                      aria-label={`Partager ${REPORT_TYPE_LABELS[type]}`}
                      className="px-3 shrink-0"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleAction(type, 'share');
                      }}
                    >
                      <Share2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </section>
        </div>
      )}
    </AppShellLayout>
  );
};
