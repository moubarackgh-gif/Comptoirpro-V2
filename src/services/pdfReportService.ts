import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  MOUBARACK_WATERMARK_DATA_URI,
  MOUBARACK_WATERMARK_HEIGHT,
  MOUBARACK_WATERMARK_WIDTH,
} from '../assets/moubarackWatermarkData.ts';
import { aggregateHistoricalSummariesForPeriod } from '../domain/businessEngines.ts';
import type {
  ArchiveBundle,
  BarSale,
  CashRegister,
  CleanupExecutionReport,
  CreditCustomer,
  Expense,
  HistoricalFinancialSummary,
  PaymentMethod,
  Product,
  ProductCategory,
  PurchaseOrder,
  ReportType,
  RestaurantOrder,
  Stay,
  StockMovement,
} from '../types/commercial.ts';
import { BusinessModule } from '../types/domain.ts';
import { formatDateFR, formatDateTimeFR, formatFCFA } from '../utils/formatters.ts';

export interface ReportDataset {
  organizationName: string;
  countryCity: string;
  periodStart: string;
  periodEnd: string;
  products: Product[];
  categories?: ProductCategory[];
  stockMovements?: StockMovement[];
  barSales: BarSale[];
  restaurantOrders: RestaurantOrder[];
  stays: Stay[];
  rooms?: Array<{
    id: string;
    room_number: string;
    category: string;
    nightly_rate_fcfa: number;
    status: string;
  }>;
  expenses: Expense[];
  purchaseOrders: PurchaseOrder[];
  cashRegisters: CashRegister[];
  creditCustomers: CreditCustomer[];
  historicalSummaries?: HistoricalFinancialSummary[];
  actorName?: string;
  enabledModules?: BusinessModule[];
  isDemoDataset?: boolean;
}

export const REPORT_TYPE_LABELS: Record<ReportType, string> = {
  synthese_generale: 'Synthèse générale d’activité',
  bar: 'Rapport d’activité Bar',
  restaurant: 'Rapport d’activité Restauration',
  hebergement: 'Rapport d’activité Hébergement',
  ventes: 'Rapport détaillé des ventes',
  achats: 'Rapport des achats & approvisionnements',
  depenses: 'Rapport des dépenses',
  stocks: 'État des stocks & alertes',
  recettes: 'Rapport des recettes encaissées',
  benefices: 'Synthèse financière & bénéfices',
  caisses: 'Journal & historique des caisses',
  ardoises: 'Situation des ardoises clients',
  activite_employes: 'Activité par collaborateur',
};

const PAGE_WIDTH = 210;
const PAGE_HEIGHT = 297;
const MARGIN_X = 12;
const CONTENT_WIDTH = PAGE_WIDTH - MARGIN_X * 2; // 186mm
const FOOTER_LIMIT_Y = 276;

const COLORS = {
  bannerBg: [15, 23, 42] as [number, number, number], // Slate 900
  tableHeadDark: [30, 41, 59] as [number, number, number], // Slate 800
  tableHeadAmber: [180, 83, 9] as [number, number, number], // Amber 700
  tableHeadTeal: [15, 118, 110] as [number, number, number], // Teal 700
  zebraBg: [248, 250, 252] as [number, number, number], // Slate 50
  border: [226, 232, 240] as [number, number, number], // Slate 200
  textDark: [15, 23, 42] as [number, number, number],
  textMuted: [100, 116, 139] as [number, number, number],
  emerald: [5, 150, 105] as [number, number, number],
  violet: [109, 40, 217] as [number, number, number],
  blue: [29, 78, 216] as [number, number, number],
  danger: [185, 28, 28] as [number, number, number],
};

// Nettoie les caractères Unicode spéciaux mal gérés par la police Helvetica intégrée de jsPDF
function pdfText(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '-';
  return String(value)
    .replace(/[\u202f\u00a0]/g, ' ')
    .replace(/[’‘]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/→/g, '->')
    .replace(/↔/g, '<->')
    .replace(/—/g, '-')
    .replace(/…/g, '...');
}

function pdfFCFA(amount: number): string {
  return pdfText(formatFCFA(amount));
}

function paymentLabel(method: PaymentMethod): string {
  switch (method) {
    case 'especes':
      return 'Espèces';
    case 'mobile_money':
      return 'Mobile Money';
    case 'carte':
      return 'Carte';
    case 'ardoise':
      return 'Ardoise';
  }
}

function moduleLabel(mod: BusinessModule): string {
  switch (mod) {
    case BusinessModule.BAR:
      return 'BAR';
    case BusinessModule.RESTAURANT:
      return 'RESTAURATION';
    case BusinessModule.HEBERGEMENT:
      return 'HÉBERGEMENT';
  }
}

function stayStatusLabel(status: Stay['status']): string {
  if (status === 'active') return 'En cours';
  if (status === 'checked_out') return 'Clôturé';
  return 'Annulé';
}

function roomStatusLabel(status: string): string {
  const map: Record<string, string> = {
    libre: 'Libre',
    occupee: 'Occupée',
    a_nettoyer: 'À nettoyer',
    a_preparer: 'À préparer',
    indisponible: 'Indisponible',
  };
  return map[status] ?? status;
}

function orderStatusLabel(status: RestaurantOrder['status']): string {
  const map: Record<string, string> = {
    en_attente: 'En attente',
    validee: 'Validée',
    en_preparation: 'En préparation',
    prete: 'Prête',
    en_cours_de_service: 'En service',
    servie: 'Servie',
    partiellement_payee: 'Partiel',
    payee: 'Payée',
    annulee: 'Annulée',
  };
  return map[status] ?? status;
}

function lastTableY(doc: jsPDF, fallback: number): number {
  const withTable = doc as jsPDF & { lastAutoTable?: { finalY?: number } };
  return withTable.lastAutoTable?.finalY ?? fallback;
}

function ensureSpace(doc: jsPDF, currentY: number, neededHeightMm: number): number {
  if (currentY + neededHeightMm > FOOTER_LIMIT_Y) {
    doc.addPage();
    return 16;
  }
  return currentY;
}

function drawSectionHeading(doc: jsPDF, y: number, title: string, subtitle?: string): number {
  const safeY = ensureSpace(doc, y, 24);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(...COLORS.textDark);
  doc.text(pdfText(title), MARGIN_X, safeY);

  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...COLORS.textMuted);
    doc.text(pdfText(subtitle), MARGIN_X, safeY + 4.2);
    return safeY + 7;
  }
  return safeY + 3.8;
}

function drawTopBanner(
  doc: jsPDF,
  title: string,
  dataset: ReportDataset,
  periodLabel: string
): number {
  const bannerHeight = dataset.isDemoDataset ? 31 : 27;
  doc.setFillColor(...COLORS.bannerBg);
  doc.rect(0, 0, PAGE_WIDTH, bannerHeight, 'F');

  // Liseré teal COMPTOIRPRO en bas du bandeau
  doc.setFillColor(...COLORS.tableHeadTeal);
  doc.rect(0, bannerHeight - 1.5, PAGE_WIDTH, 1.5, 'F');

  // Pastille logicielle COMPTOIRPRO à droite
  doc.setFillColor(...COLORS.tableHeadTeal);
  doc.roundedRect(PAGE_WIDTH - MARGIN_X - 34, 5.5, 34, 6.2, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.5);
  doc.setTextColor(255, 255, 255);
  doc.text('COMPTOIRPRO', PAGE_WIDTH - MARGIN_X - 17, 9.7, { align: 'center' });

  // Titre principal avec nom établissement et période
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.setTextColor(255, 255, 255);
  const fullTitle = pdfText(`${title} - ${dataset.organizationName}`);
  const titleMaxW = CONTENT_WIDTH - 38;
  const wrappedTitle = doc.splitTextToSize(fullTitle, titleMaxW) as string[];
  doc.text(wrappedTitle[0] ?? fullTitle, MARGIN_X, 10.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(203, 213, 225);
  const modulesStr =
    dataset.enabledModules && dataset.enabledModules.length > 0
      ? dataset.enabledModules.map(moduleLabel).join(' & ')
      : 'Multi-modules';
  const metaLine1 = pdfText(
    `Période : ${periodLabel}  |  Édité le ${formatDateTimeFR(new Date().toISOString())}  |  Devise : FCFA`
  );
  const metaLine2 = pdfText(
    `Établissement : ${dataset.organizationName} (${dataset.countryCity})  |  Activités : ${modulesStr}${dataset.actorName ? `  |  Par : ${dataset.actorName}` : ''}`
  );
  doc.text(metaLine1, MARGIN_X, 16.8);
  doc.text(metaLine2, MARGIN_X, 21.5);

  if (dataset.isDemoDataset) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(253, 224, 71);
    doc.text(
      pdfText('DONNÉES DE DÉMONSTRATION / JEU D’ESSAI FICTIF — EXEMPLE VISUEL'),
      MARGIN_X,
      26.8
    );
  }

  return bannerHeight + 6;
}

interface KpiCardItem {
  label: string;
  value: string;
  subline: string;
  accentColor: [number, number, number];
}

function drawKpiCards(doc: jsPDF, startY: number, cards: KpiCardItem[]): number {
  const safeY = ensureSpace(doc, startY, 27);
  const gap = 3;
  const count = cards.length;
  const cardW = (CONTENT_WIDTH - gap * (count - 1)) / count;
  const cardH = 22.5;

  cards.forEach((card, index) => {
    const x = MARGIN_X + index * (cardW + gap);
    doc.setFillColor(255, 255, 255);
    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.3);
    doc.roundedRect(x, safeY, cardW, cardH, 1.8, 1.8, 'FD');

    // Barre supérieure discrète
    doc.setFillColor(...card.accentColor);
    doc.rect(x, safeY, cardW, 1.2, 'F');

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.4);
    doc.setTextColor(...COLORS.textMuted);
    doc.text(pdfText(card.label), x + 3, safeY + 5.6);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(...card.accentColor);
    doc.text(pdfText(card.value), x + 3, safeY + 11.8);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.7);
    doc.setTextColor(...COLORS.textMuted);
    const rawLines = pdfText(card.subline).split('\n');
    const wrappedSub = rawLines.flatMap(
      (line) => doc.splitTextToSize(line, cardW - 6) as string[]
    );
    doc.text(wrappedSub.slice(0, 2), x + 3, safeY + 16.4);
  });

  return safeY + cardH + 6;
}

function applyWatermarkAndFooters(doc: jsPDF, dataset: { organizationName: string; countryCity: string }) {
  const totalPages = doc.getNumberOfPages();
  const targetWidthMm = 114;
  const targetHeightMm = (targetWidthMm * MOUBARACK_WATERMARK_HEIGHT) / MOUBARACK_WATERMARK_WIDTH;
  const wmX = (PAGE_WIDTH - targetWidthMm) / 2;
  const wmY = (PAGE_HEIGHT - targetHeightMm) / 2;

  for (let page = 1; page <= totalPages; page++) {
    doc.setPage(page);

    // Filigrane officiel MOUBARACK GH centré sur CHAQUE page (opacité ~6.5% intégrée dans le PNG sans fond violet)
    doc.addImage(
      MOUBARACK_WATERMARK_DATA_URI,
      'PNG',
      wmX,
      wmY,
      targetWidthMm,
      targetHeightMm,
      'moubarack_gh_watermark',
      'FAST'
    );

    // Pied de page discret
    doc.setDrawColor(...COLORS.border);
    doc.setLineWidth(0.25);
    doc.line(MARGIN_X, 283, PAGE_WIDTH - MARGIN_X, 283);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...COLORS.textMuted);
    doc.text(
      pdfText(`COMPTOIRPRO · ${dataset.organizationName} (${dataset.countryCity})`),
      MARGIN_X,
      288
    );

    doc.setFont('helvetica', 'italic');
    doc.text('by Moubarack GH', PAGE_WIDTH / 2, 288, { align: 'center' });

    doc.setFont('helvetica', 'normal');
    doc.text(`Page ${page} / ${totalPages}`, PAGE_WIDTH - MARGIN_X, 288, { align: 'right' });
  }
}

function computeProductAnalytics(dataset: ReportDataset, moduleFilter?: BusinessModule) {
  const validBarSales = dataset.barSales.filter((s) => s.status === 'completed');
  const validOrders = dataset.restaurantOrders.filter((o) => o.status !== 'annulee');
  const movements = dataset.stockMovements ?? [];

  const soldByProduct = new Map<string, { qty: number; amount: number; cost: number }>();
  const prodMap = new Map(dataset.products.map((p) => [p.id, p]));

  for (const sale of validBarSales) {
    for (const item of sale.items) {
      const prod = prodMap.get(item.product_id);
      const cur = soldByProduct.get(item.product_id) ?? { qty: 0, amount: 0, cost: 0 };
      cur.qty += item.units_deducted;
      cur.amount += item.line_total_fcfa;
      cur.cost += (prod?.purchase_price_unit_fcfa ?? 0) * item.units_deducted;
      soldByProduct.set(item.product_id, cur);
    }
  }

  for (const order of validOrders) {
    for (const item of order.items) {
      const prod = prodMap.get(item.product_id);
      const cur = soldByProduct.get(item.product_id) ?? { qty: 0, amount: 0, cost: 0 };
      cur.qty += item.quantity;
      cur.amount += item.line_total_fcfa;
      cur.cost += (prod?.purchase_price_unit_fcfa ?? 0) * item.quantity;
      soldByProduct.set(item.product_id, cur);
    }
  }

  const boughtByProduct = new Map<string, number>();
  for (const m of movements) {
    if (m.movement_type === 'purchase_receipt' && m.quantity_delta > 0) {
      boughtByProduct.set(m.product_id, (boughtByProduct.get(m.product_id) ?? 0) + m.quantity_delta);
    }
  }

  const filteredProducts = dataset.products
    .filter((p) => !p.is_archived && (!moduleFilter || p.module === moduleFilter))
    .sort((a, b) => a.name.localeCompare(b.name));

  const matrixRows = filteredProducts.map((p) => {
    const sold = soldByProduct.get(p.id) ?? { qty: 0, amount: 0, cost: 0 };
    const bought = boughtByProduct.get(p.id) ?? 0;
    const isMenuOnly =
      p.module === BusinessModule.RESTAURANT &&
      p.stock_quantity_units === 0 &&
      bought === 0 &&
      !p.has_crate_packaging;

    if (isMenuOnly) {
      return [
        pdfText(p.name),
        'Menu',
        '-',
        '-',
        p.is_out_of_stock ? 'Épuisé' : 'Menu',
        String(sold.qty),
        pdfFCFA(sold.amount),
      ];
    }

    const stockStart = Math.max(0, p.stock_quantity_units + sold.qty - bought);
    const totalAvailable = stockStart + bought;
    return [
      pdfText(p.name),
      String(stockStart),
      String(bought),
      String(totalAvailable),
      String(p.stock_quantity_units),
      String(sold.qty),
      pdfFCFA(sold.amount),
    ];
  });

  const knownCogs = Array.from(soldByProduct.values()).reduce((sum, x) => sum + x.cost, 0);

  return {
    matrixRows,
    soldByProduct,
    knownCogs,
    validBarSales,
    validOrders,
  };
}

function buildCategoryRows(dataset: ReportDataset, moduleFilter?: BusinessModule): string[][] {
  const catNames = new Map((dataset.categories ?? []).map((c) => [c.id, c.name]));
  const prodMap = new Map(dataset.products.map((p) => [p.id, p]));
  const buckets = new Map<string, { cat: string; mod: string; units: number; total: number }>();

  const addEntry = (productId: string, fallbackMod: BusinessModule, units: number, amount: number) => {
    if (moduleFilter && fallbackMod !== moduleFilter) return;
    const prod = prodMap.get(productId);
    const mod = prod?.module ?? fallbackMod;
    if (moduleFilter && mod !== moduleFilter) return;
    const catName =
      (prod?.category_id ? catNames.get(prod.category_id) : undefined) ??
      (mod === BusinessModule.BAR ? 'Boissons Bar' : 'Plats Restauration');
    const key = `${mod}::${catName}`;
    const cur = buckets.get(key) ?? {
      cat: catName,
      mod: moduleLabel(mod),
      units: 0,
      total: 0,
    };
    cur.units += units;
    cur.total += amount;
    buckets.set(key, cur);
  };

  for (const sale of dataset.barSales.filter((s) => s.status === 'completed')) {
    for (const item of sale.items) {
      addEntry(item.product_id, BusinessModule.BAR, item.units_deducted, item.line_total_fcfa);
    }
  }
  for (const order of dataset.restaurantOrders.filter((o) => o.status !== 'annulee')) {
    for (const item of order.items) {
      addEntry(item.product_id, BusinessModule.RESTAURANT, item.quantity, item.line_total_fcfa);
    }
  }

  return Array.from(buckets.values())
    .sort((a, b) => b.total - a.total)
    .map((b) => [pdfText(b.cat), pdfText(b.mod), String(b.units), pdfFCFA(b.total)]);
}

function drawStyledTable(
  doc: jsPDF,
  startY: number,
  options: {
    head: string[][];
    body: string[][];
    foot?: string[][];
    headColor?: [number, number, number];
    columnStyles?: Record<number, { halign?: 'left' | 'center' | 'right'; cellWidth?: number; fontStyle?: 'normal' | 'bold' }>;
  }
): number {
  autoTable(doc, {
    startY,
    margin: { left: MARGIN_X, right: MARGIN_X, bottom: 22 },
    head: options.head,
    body: options.body,
    foot: options.foot,
    theme: 'grid',
    showHead: 'everyPage',
    showFoot: 'lastPage',
    rowPageBreak: 'avoid',
    styles: {
      font: 'helvetica',
      fontSize: 8.2,
      cellPadding: { top: 2.3, right: 2.4, bottom: 2.3, left: 2.4 },
      textColor: COLORS.textDark,
      lineColor: COLORS.border,
      lineWidth: 0.2,
      overflow: 'linebreak',
    },
    headStyles: {
      fillColor: options.headColor ?? COLORS.tableHeadDark,
      textColor: [255, 255, 255],
      fontStyle: 'bold',
      fontSize: 8.2,
    },
    footStyles: {
      fillColor: [241, 245, 249],
      textColor: COLORS.textDark,
      fontStyle: 'bold',
      fontSize: 8.3,
    },
    alternateRowStyles: {
      fillColor: COLORS.zebraBg,
    },
    columnStyles: options.columnStyles,
  });

  return lastTableY(doc, startY + 20) + 6;
}

function drawRegisterJournalSection(
  doc: jsPDF,
  startY: number,
  dataset: ReportDataset,
  moduleFilter?: BusinessModule
): number {
  const registers = dataset.cashRegisters.filter((r) => !moduleFilter || r.module === moduleFilter);
  let y = drawSectionHeading(
    doc,
    startY,
    moduleFilter ? `Journal des caisses (${moduleLabel(moduleFilter)})` : 'Journal des caisses par activité',
    'Suivi des fonds d’ouverture, montants théoriques, comptages réels et écarts'
  );

  if (registers.length === 0) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(8.2);
    doc.setTextColor(...COLORS.textMuted);
    doc.text('Aucune session de caisse enregistrée sur cette période.', MARGIN_X, y + 3);
    return y + 9;
  }

  y = drawStyledTable(doc, y, {
    head: [['Module', 'Ouverture', 'Statut', 'Théorique', 'Réel compté', 'Écart']],
    body: registers.map((c) => [
      moduleLabel(c.module),
      pdfText(formatDateTimeFR(c.opened_at)),
      c.status === 'open' ? 'Ouverte' : 'Clôturée',
      pdfFCFA(c.theoretical_closing_fcfa),
      c.counted_closing_fcfa !== null ? pdfFCFA(c.counted_closing_fcfa) : '-',
      c.variance_fcfa !== null ? pdfFCFA(c.variance_fcfa) : '-',
    ]),
    columnStyles: {
      3: { halign: 'right' },
      4: { halign: 'right' },
      5: { halign: 'right', fontStyle: 'bold' },
    },
  });

  return y;
}

export function generateCommercialReportPdf(
  reportType: ReportType,
  dataset: ReportDataset,
  download = true
): Blob {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const periodLabel = `${formatDateFR(dataset.periodStart)} au ${formatDateFR(dataset.periodEnd)}`;

  let y = drawTopBanner(doc, REPORT_TYPE_LABELS[reportType], dataset, periodLabel);

  // Calculs financiers strictement préservés + synthèses historiques archivées (> 30j)
  const histAll = aggregateHistoricalSummariesForPeriod(
    dataset.historicalSummaries,
    dataset.periodStart,
    dataset.periodEnd
  );
  const histBar = histAll.byModule[BusinessModule.BAR];
  const histResto = histAll.byModule[BusinessModule.RESTAURANT];
  const histHeb = histAll.byModule[BusinessModule.HEBERGEMENT];

  const validBarSales = dataset.barSales.filter((s) => s.status === 'completed');
  const cancelledBarSales = dataset.barSales.filter((s) => s.status !== 'completed');
  const barTotal = validBarSales.reduce((acc, s) => acc + s.total_fcfa, 0) + histBar.billedFcfa;
  const barCashIn =
    validBarSales
      .filter((s) => s.payment_method !== 'ardoise')
      .reduce((acc, s) => acc + s.amount_paid_fcfa, 0) + histBar.collectedFcfa;

  const validOrders = dataset.restaurantOrders.filter((o) => o.status !== 'annulee');
  const cancelledOrders = dataset.restaurantOrders.filter((o) => o.status === 'annulee');
  const restoTotal = validOrders.reduce((acc, o) => acc + o.total_fcfa, 0) + histResto.billedFcfa;
  const restoPaid =
    validOrders.reduce((acc, o) => acc + o.amount_paid_fcfa, 0) + histResto.collectedFcfa;

  const validStays = dataset.stays.filter((s) => s.status !== 'cancelled');
  const stayTotal =
    validStays.reduce((acc, s) => acc + s.total_amount_fcfa, 0) + histHeb.billedFcfa;
  const stayPaid = validStays.reduce((acc, s) => acc + s.amount_paid_fcfa, 0) + histHeb.collectedFcfa;

  const expensesTotal =
    dataset.expenses.reduce((acc, e) => acc + e.amount_fcfa, 0) + histAll.expensesFcfa;
  const receivedPurchases = dataset.purchaseOrders.filter((p) => p.status === 'received');
  const purchasesTotal =
    receivedPurchases.reduce((acc, p) => acc + p.total_cost_fcfa, 0) + histAll.purchasesCostFcfa;
  const debtTotal = dataset.creditCustomers.reduce((acc, c) => acc + c.current_balance_fcfa, 0);

  const caTotal = barTotal + restoTotal + stayTotal;
  const cashInTotal = barCashIn + restoPaid + stayPaid;
  const estimatedProfit = caTotal - expensesTotal - purchasesTotal;

  // --------------------------------------------------------------------------
  // 1. SYNTHÈSE GÉNÉRALE / BÉNÉFICES / RECETTES
  // --------------------------------------------------------------------------
  if (reportType === 'synthese_generale' || reportType === 'benefices' || reportType === 'recettes') {
    const analytics = computeProductAnalytics(dataset);
    const totalKnownCogs = analytics.knownCogs + histAll.cogsFcfa;

    if (reportType === 'synthese_generale' && analytics.matrixRows.length > 0) {
      y = drawSectionHeading(
        doc,
        y,
        'Tableau des produits, mouvements et ventes',
        'Suivi des stocks, entrées fournisseurs, restes disponibles et ventes sur la période'
      );
      y = drawStyledTable(doc, y, {
        head: [['Produit', 'Stock', 'Achat', 'Total', 'Reste', 'Vente', 'Montant']],
        body: analytics.matrixRows,
        columnStyles: {
          1: { halign: 'right' },
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

    const totalOpsAll =
      validBarSales.length + validOrders.length + validStays.length + histAll.operationsCount;

    y = drawKpiCards(doc, y, [
      {
        label: 'Total Ventes (CA)',
        value: pdfFCFA(caTotal),
        subline: `${totalOpsAll} opération(s)${histAll.operationsCount > 0 ? ` (dont ${histAll.operationsCount} archivées)` : ''}`,
        accentColor: COLORS.emerald,
      },
      {
        label: 'Total Achats (Appro.)',
        value: pdfFCFA(purchasesTotal),
        subline: `${receivedPurchases.length} réception(s)`,
        accentColor: COLORS.violet,
      },
      {
        label: 'Encaissements & Dépenses',
        value: pdfFCFA(cashInTotal),
        subline: `Dépenses : ${pdfFCFA(expensesTotal)}\nArdoises : ${pdfFCFA(debtTotal)}`,
        accentColor: COLORS.textDark,
      },
      {
        label: 'Bénéfice Net estimé',
        value: pdfFCFA(estimatedProfit),
        subline: 'CA - Achats - Dépenses',
        accentColor: estimatedProfit >= 0 ? COLORS.blue : COLORS.danger,
      },
    ]);

    y = drawSectionHeading(
      doc,
      y,
      'Synthèse financière & Trésorerie',
      'Distinction stricte entre chiffre d’affaires facturé, encaissements réels, charges et résultat'
    );
    const financeRows: string[][] = [
      ['Chiffre d’affaires Bar', pdfFCFA(barTotal), `${validBarSales.length + histBar.operationsCount} vente(s) validée(s)`],
      ['Chiffre d’affaires Restauration', pdfFCFA(restoTotal), `${validOrders.length + histResto.operationsCount} commande(s) active(s)/payée(s)`],
      ['Chiffre d’affaires Hébergement', pdfFCFA(stayTotal), `${validStays.length + histHeb.operationsCount} séjour(s) actif(s)/clôturé(s)`],
      ['Chiffre d’affaires consolidé (CA)', pdfFCFA(caTotal), 'Total facturé toutes activités confondues'],
      ['Encaissements réels perçus', pdfFCFA(cashInTotal), 'Espèces, Mobile Money et Carte (hors ardoises impayées)'],
      ['Ardoises clients en cours', pdfFCFA(debtTotal), 'Solde total restant dû par les clients à crédit'],
      ['Coût d’achat connu des ventes', pdfFCFA(totalKnownCogs), 'Valorisation informative selon prix d’achat unitaires'],
      ['Achats fournisseurs reçus', pdfFCFA(purchasesTotal), `${receivedPurchases.length} bon(s) réceptionné(s)${histAll.purchasesCostFcfa > 0 ? ' + synthèses >30j' : ''}`],
      ['Dépenses d’exploitation', pdfFCFA(expensesTotal), `${dataset.expenses.length} sortie(s) récente(s)${histAll.expensesFcfa > 0 ? ' + synthèses >30j' : ''}`],
      ['Annulations / Remboursements', `${cancelledBarSales.length} Bar / ${cancelledOrders.length} Restau`, 'Opérations annulées avec justification'],
      ['Résultat estimé (CA - Dépenses - Achats)', pdfFCFA(estimatedProfit), 'Solde net estimé sur la période'],
    ];
    if (histAll.matchedSummariesCount > 0) {
      financeRows.splice(10, 0, [
        'Synthèses historiques (>30j incluses)',
        pdfFCFA(histAll.totalBilledFcfa),
        `${histAll.operationsCount} opération(s) archivée(s) et synthétisée(s)`,
      ]);
    }
    y = drawStyledTable(doc, y, {
      head: [['Indicateur financier', 'Montant / Valeur', 'Détails comptables']],
      body: financeRows,
      columnStyles: {
        0: { fontStyle: 'bold', cellWidth: 66 },
        1: { halign: 'right', fontStyle: 'bold', cellWidth: 42 },
      },
    });

    const catRows = buildCategoryRows(dataset);
    if (catRows.length > 0) {
      y = drawSectionHeading(
        doc,
        y,
        'Répartition des ventes par catégorie',
        'Performance consolidée par famille de produits et module'
      );
      y = drawStyledTable(doc, y, {
        headColor: COLORS.tableHeadAmber,
        head: [['Catégorie', 'Module', 'Unités vendues', 'Total (FCFA)']],
        body: catRows,
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

    y = drawRegisterJournalSection(doc, y, dataset);

  // --------------------------------------------------------------------------
  // 2. RAPPORT BAR
  // --------------------------------------------------------------------------
  } else if (reportType === 'bar') {
    const barAnalytics = computeProductAnalytics(dataset, BusinessModule.BAR);
    const barPurchases =
      receivedPurchases
        .filter((p) => p.module === BusinessModule.BAR)
        .reduce((s, p) => s + p.total_cost_fcfa, 0) + histBar.purchasesFcfa;
    const barExpenses =
      dataset.expenses
        .filter((e) => e.module === BusinessModule.BAR)
        .reduce((s, e) => s + e.amount_fcfa, 0) + histBar.expensesFcfa;
    const barCreditSales = validBarSales
      .filter((s) => s.payment_method === 'ardoise')
      .reduce((s, x) => s + x.total_fcfa, 0);
    const barMargin = barTotal - barPurchases - barExpenses;
    const barCogs = barAnalytics.knownCogs + histBar.cogsFcfa;

    y = drawKpiCards(doc, y, [
      {
        label: 'Total Ventes Bar (CA)',
        value: pdfFCFA(barTotal),
        subline: `${validBarSales.length + histBar.operationsCount} ticket(s) validé(s)`,
        accentColor: COLORS.emerald,
      },
      {
        label: 'Achats Boissons',
        value: pdfFCFA(barPurchases),
        subline: 'Réceptions Bar',
        accentColor: COLORS.violet,
      },
      {
        label: 'Encaissements Bar',
        value: pdfFCFA(barCashIn),
        subline: `Dépenses : ${pdfFCFA(barExpenses)}\nArdoise : ${pdfFCFA(barCreditSales)}`,
        accentColor: COLORS.textDark,
      },
      {
        label: 'Marge Bar estimée',
        value: pdfFCFA(barMargin),
        subline: `Coût ventes connu : ${pdfFCFA(barCogs)}`,
        accentColor: barMargin >= 0 ? COLORS.blue : COLORS.danger,
      },
    ]);

    if (barAnalytics.matrixRows.length > 0) {
      y = drawSectionHeading(doc, y, 'Stock & Ventes Boissons (en unités)', 'Conversion automatique casiers et bouteilles');
      y = drawStyledTable(doc, y, {
        head: [['Produit', 'Stock', 'Achat', 'Total', 'Reste', 'Vente', 'Montant']],
        body: barAnalytics.matrixRows,
        columnStyles: {
          1: { halign: 'right' },
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

    const barCats = buildCategoryRows(dataset, BusinessModule.BAR);
    if (barCats.length > 0) {
      y = drawSectionHeading(doc, y, 'Répartition des ventes Bar par catégorie');
      y = drawStyledTable(doc, y, {
        headColor: COLORS.tableHeadAmber,
        head: [['Catégorie', 'Module', 'Unités vendues', 'Total (FCFA)']],
        body: barCats,
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

    y = drawSectionHeading(doc, y, 'Détail des ventes Bar');
    y = drawStyledTable(doc, y, {
      head: [['Ticket', 'Date', 'Serveur', 'Paiement', 'Statut', 'Montant']],
      body: dataset.barSales.map((s) => [
        s.sale_number,
        pdfText(formatDateTimeFR(s.created_at)),
        pdfText(s.actor_name ?? '-'),
        paymentLabel(s.payment_method),
        s.status === 'completed' ? 'Validée' : s.status === 'refunded' ? 'Remboursée' : 'Annulée',
        pdfFCFA(s.total_fcfa),
      ]),
      foot: [['TOTAL VENTES BAR VALIDÉES', '', '', '', '', pdfFCFA(barTotal)]],
      columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } },
    });

    y = drawRegisterJournalSection(doc, y, dataset, BusinessModule.BAR);

  // --------------------------------------------------------------------------
  // 3. RAPPORT RESTAURATION
  // --------------------------------------------------------------------------
  } else if (reportType === 'restaurant') {
    const restoAnalytics = computeProductAnalytics(dataset, BusinessModule.RESTAURANT);
    const restoPurchases =
      receivedPurchases
        .filter((p) => p.module === BusinessModule.RESTAURANT)
        .reduce((s, p) => s + p.total_cost_fcfa, 0) + histResto.purchasesFcfa;
    const restoExpenses =
      dataset.expenses
        .filter((e) => e.module === BusinessModule.RESTAURANT)
        .reduce((s, e) => s + e.amount_fcfa, 0) + histResto.expensesFcfa;
    const restoPending = Math.max(0, restoTotal - restoPaid);

    y = drawKpiCards(doc, y, [
      {
        label: 'CA Restauration',
        value: pdfFCFA(restoTotal),
        subline: `${validOrders.length + histResto.operationsCount} commande(s)`,
        accentColor: COLORS.emerald,
      },
      {
        label: 'Encaissements Resto',
        value: pdfFCFA(restoPaid),
        subline: `Reste à encaisser : ${pdfFCFA(restoPending)}`,
        accentColor: COLORS.blue,
      },
      {
        label: 'Achats & Dépenses',
        value: pdfFCFA(restoPurchases + restoExpenses),
        subline: `Achats : ${pdfFCFA(restoPurchases)}\nDépenses : ${pdfFCFA(restoExpenses)}`,
        accentColor: COLORS.violet,
      },
      {
        label: 'Résultat Restauration',
        value: pdfFCFA(restoTotal - restoPurchases - restoExpenses),
        subline: `${cancelledOrders.length} commande(s) annulée(s)`,
        accentColor: COLORS.textDark,
      },
    ]);

    const catMap = new Map((dataset.categories ?? []).map((c) => [c.id, c.name]));
    const dishProducts = dataset.products.filter(
      (p) => !p.is_archived && p.module === BusinessModule.RESTAURANT
    );
    if (dishProducts.length > 0) {
      y = drawSectionHeading(doc, y, 'Carte & Performance des plats', 'Quantités servies et disponibilités cuisine');
      y = drawStyledTable(doc, y, {
        head: [['Plat / Article', 'Catégorie', 'Disponibilité', 'Prix unit.', 'Qté vendue', 'Montant']],
        body: dishProducts.map((p) => {
          const sold = restoAnalytics.soldByProduct.get(p.id) ?? { qty: 0, amount: 0, cost: 0 };
          return [
            pdfText(p.name),
            pdfText((p.category_id ? catMap.get(p.category_id) : undefined) ?? 'Cuisine'),
            p.is_out_of_stock ? 'Épuisé' : 'Disponible',
            pdfFCFA(p.sale_price_unit_fcfa),
            String(sold.qty),
            pdfFCFA(sold.amount),
          ];
        }),
        columnStyles: {
          3: { halign: 'right' },
          4: { halign: 'right' },
          5: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

    y = drawSectionHeading(doc, y, 'Journal des commandes Restauration');
    y = drawStyledTable(doc, y, {
      head: [['N° Cmd', 'Date', 'Mode / Table', 'Statut', 'Encaissé', 'Total']],
      body: dataset.restaurantOrders.map((o) => [
        o.order_number,
        pdfText(formatDateTimeFR(o.created_at)),
        pdfText(o.service_mode === 'a_emporter' ? 'À emporter' : o.table_name ?? 'Sur place'),
        pdfText(orderStatusLabel(o.status)),
        pdfFCFA(o.amount_paid_fcfa),
        pdfFCFA(o.total_fcfa),
      ]),
      foot: [['TOTAL RESTAURATION VALIDÉ', '', '', '', pdfFCFA(restoPaid), pdfFCFA(restoTotal)]],
      columnStyles: {
        4: { halign: 'right' },
        5: { halign: 'right', fontStyle: 'bold' },
      },
    });

    y = drawRegisterJournalSection(doc, y, dataset, BusinessModule.RESTAURANT);

  // --------------------------------------------------------------------------
  // 4. RAPPORT HÉBERGEMENT
  // --------------------------------------------------------------------------
  } else if (reportType === 'hebergement') {
    const stayRemaining = Math.max(0, stayTotal - stayPaid);
    const activeStaysCount = validStays.filter((s) => s.status === 'active').length;
    const hebExpenses =
      dataset.expenses
        .filter((e) => e.module === BusinessModule.HEBERGEMENT)
        .reduce((s, e) => s + e.amount_fcfa, 0) + histHeb.expensesFcfa;

    y = drawKpiCards(doc, y, [
      {
        label: 'CA Hébergement',
        value: pdfFCFA(stayTotal),
        subline: `${validStays.length + histHeb.operationsCount} séjour(s) enregistré(s)`,
        accentColor: COLORS.emerald,
      },
      {
        label: 'Encaissements reçus',
        value: pdfFCFA(stayPaid),
        subline: 'Avances et règlements',
        accentColor: COLORS.blue,
      },
      {
        label: 'Solde restant à percevoir',
        value: pdfFCFA(stayRemaining),
        subline: `${activeStaysCount} séjour(s) en cours`,
        accentColor: stayRemaining > 0 ? COLORS.violet : COLORS.textDark,
      },
      {
        label: 'Dépenses Hébergement',
        value: pdfFCFA(hebExpenses),
        subline: `Net : ${pdfFCFA(stayPaid - hebExpenses)}`,
        accentColor: COLORS.textDark,
      },
    ]);

    if (dataset.rooms && dataset.rooms.length > 0) {
      y = drawSectionHeading(doc, y, 'Parc des chambres & Tarifs nuitée');
      y = drawStyledTable(doc, y, {
        headColor: COLORS.tableHeadAmber,
        head: [['Chambre', 'Catégorie', 'Tarif / nuit', 'Statut actuel']],
        body: dataset.rooms.map((r) => [
          pdfText(r.room_number),
          pdfText(r.category),
          pdfFCFA(r.nightly_rate_fcfa),
          pdfText(roomStatusLabel(r.status)),
        ]),
        columnStyles: {
          2: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

    y = drawSectionHeading(doc, y, 'Registre des séjours, arrivées et départs');
    y = drawStyledTable(doc, y, {
      head: [['Client', 'Ch.', 'Arrivée', 'Départ prévu', 'Nuits', 'Total', 'Payé', 'Reste', 'Statut']],
      body: dataset.stays.map((s) => [
        pdfText(s.guest_full_name),
        pdfText(s.room_number ?? s.room_id),
        formatDateFR(s.check_in_at),
        formatDateFR(s.expected_check_out_at),
        String(s.nights_count),
        pdfFCFA(s.total_amount_fcfa),
        pdfFCFA(s.amount_paid_fcfa),
        pdfFCFA(Math.max(0, s.total_amount_fcfa - s.amount_paid_fcfa)),
        stayStatusLabel(s.status),
      ]),
      foot: [
        [
          'TOTAL HÉBERGEMENT',
          '',
          '',
          '',
          '',
          pdfFCFA(stayTotal),
          pdfFCFA(stayPaid),
          pdfFCFA(stayRemaining),
          '',
        ],
      ],
      columnStyles: {
        0: { cellWidth: 29 },
        1: { cellWidth: 15 },
        2: { cellWidth: 20 },
        3: { cellWidth: 20 },
        4: { halign: 'right', cellWidth: 13 },
        5: { halign: 'right', fontStyle: 'bold', cellWidth: 25 },
        6: { halign: 'right', cellWidth: 25 },
        7: { halign: 'right', cellWidth: 23 },
        8: { cellWidth: 16 },
      },
    });

    y = drawRegisterJournalSection(doc, y, dataset, BusinessModule.HEBERGEMENT);

  // --------------------------------------------------------------------------
  // 5. RAPPORT VENTES CONSOLIDÉES
  // --------------------------------------------------------------------------
  } else if (reportType === 'ventes') {
    y = drawKpiCards(doc, y, [
      {
        label: 'Total Ventes Bar',
        value: pdfFCFA(barTotal),
        subline: `${validBarSales.length} ticket(s)`,
        accentColor: COLORS.emerald,
      },
      {
        label: 'Total Restauration',
        value: pdfFCFA(restoTotal),
        subline: `${validOrders.length} commande(s)`,
        accentColor: COLORS.blue,
      },
      {
        label: 'Total Ventes consolidé',
        value: pdfFCFA(barTotal + restoTotal),
        subline: 'Bar + Restauration',
        accentColor: COLORS.textDark,
      },
      {
        label: 'Encaissements immédiats',
        value: pdfFCFA(barCashIn + restoPaid),
        subline: 'Hors ardoises non soldées',
        accentColor: COLORS.violet,
      },
    ]);

    y = drawSectionHeading(doc, y, 'Journal des ventes Bar & Restauration');
    y = drawStyledTable(doc, y, {
      head: [['Date', 'Module', 'Référence', 'Paiement / Détail', 'Statut', 'Montant']],
      body: [
        ...validBarSales.map((s) => [
          pdfText(formatDateTimeFR(s.created_at)),
          'BAR',
          s.sale_number,
          paymentLabel(s.payment_method),
          'Validée',
          pdfFCFA(s.total_fcfa),
        ]),
        ...validOrders.map((o) => [
          pdfText(formatDateTimeFR(o.created_at)),
          'RESTAURATION',
          o.order_number,
          `${pdfFCFA(o.amount_paid_fcfa)} payé`,
          pdfText(orderStatusLabel(o.status)),
          pdfFCFA(o.total_fcfa),
        ]),
      ],
      foot: [['TOTAL VENTES BAR + RESTAURATION', '', '', '', '', pdfFCFA(barTotal + restoTotal)]],
      columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } },
    });

    const catRows = buildCategoryRows(dataset);
    if (catRows.length > 0) {
      y = drawSectionHeading(doc, y, 'Répartition des ventes par catégorie');
      y = drawStyledTable(doc, y, {
        headColor: COLORS.tableHeadAmber,
        head: [['Catégorie', 'Module', 'Unités vendues', 'Total (FCFA)']],
        body: catRows,
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right', fontStyle: 'bold' },
        },
      });
    }

  // --------------------------------------------------------------------------
  // 6. ACHATS / APPROVISIONNEMENTS
  // --------------------------------------------------------------------------
  } else if (reportType === 'achats') {
    y = drawKpiCards(doc, y, [
      {
        label: 'Total Achats reçus',
        value: pdfFCFA(purchasesTotal),
        subline: `${receivedPurchases.length} réception(s)`,
        accentColor: COLORS.violet,
      },
      {
        label: 'Total commandes saisies',
        value: String(dataset.purchaseOrders.length),
        subline: 'Bons d’approvisionnement',
        accentColor: COLORS.textDark,
      },
    ]);

    y = drawSectionHeading(doc, y, 'Bons d’approvisionnement & Réceptions');
    y = drawStyledTable(doc, y, {
      head: [['Date', 'Référence', 'Module', 'Fournisseur', 'Statut', 'Total']],
      body: dataset.purchaseOrders.map((p) => [
        formatDateFR(p.created_at),
        p.reference,
        moduleLabel(p.module),
        pdfText(p.supplier_name ?? 'Fournisseur direct'),
        p.status === 'received' ? 'Reçu' : p.status === 'cancelled' ? 'Annulé' : 'Brouillon',
        pdfFCFA(p.total_cost_fcfa),
      ]),
      foot: [['TOTAL ACHATS REÇUS', '', '', '', '', pdfFCFA(purchasesTotal)]],
      columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } },
    });

  // --------------------------------------------------------------------------
  // 7. DÉPENSES
  // --------------------------------------------------------------------------
  } else if (reportType === 'depenses') {
    const cashExp = dataset.expenses
      .filter((e) => e.payment_method === 'especes')
      .reduce((s, e) => s + e.amount_fcfa, 0);
    y = drawKpiCards(doc, y, [
      {
        label: 'Total Dépenses',
        value: pdfFCFA(expensesTotal),
        subline: `${dataset.expenses.length} opération(s)`,
        accentColor: COLORS.danger,
      },
      {
        label: 'Sorties espèces caisse',
        value: pdfFCFA(cashExp),
        subline: 'Impact direct caisses',
        accentColor: COLORS.textDark,
      },
    ]);

    y = drawSectionHeading(doc, y, 'Journal des dépenses d’exploitation');
    y = drawStyledTable(doc, y, {
      head: [['Date', 'Module', 'Catégorie', 'Description', 'Paiement', 'Montant']],
      body: dataset.expenses.map((e) => [
        pdfText(formatDateTimeFR(e.created_at)),
        moduleLabel(e.module),
        pdfText(e.category),
        pdfText(e.description),
        paymentLabel(e.payment_method),
        pdfFCFA(e.amount_fcfa),
      ]),
      foot: [['TOTAL DÉPENSES', '', '', '', '', pdfFCFA(expensesTotal)]],
      columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } },
    });

  // --------------------------------------------------------------------------
  // 8. STOCKS
  // --------------------------------------------------------------------------
  } else if (reportType === 'stocks') {
    const activeProducts = dataset.products.filter((p) => !p.is_archived);
    const lowCount = activeProducts.filter((p) => p.stock_quantity_units <= p.alert_threshold_units).length;
    const stockBuyValue = activeProducts.reduce(
      (s, p) => s + p.stock_quantity_units * p.purchase_price_unit_fcfa,
      0
    );
    const stockSaleValue = activeProducts.reduce(
      (s, p) => s + p.stock_quantity_units * p.sale_price_unit_fcfa,
      0
    );

    y = drawKpiCards(doc, y, [
      {
        label: 'Références actives',
        value: String(activeProducts.length),
        subline: `${lowCount} alerte(s) stock bas`,
        accentColor: lowCount > 0 ? COLORS.danger : COLORS.emerald,
      },
      {
        label: 'Valorisation achat',
        value: pdfFCFA(stockBuyValue),
        subline: 'Coût immobilisé en stock',
        accentColor: COLORS.violet,
      },
      {
        label: 'Valeur vente potentielle',
        value: pdfFCFA(stockSaleValue),
        subline: 'Prix de vente catalogue',
        accentColor: COLORS.blue,
      },
    ]);

    y = drawSectionHeading(doc, y, 'Inventaire physique des stocks');
    y = drawStyledTable(doc, y, {
      head: [['Produit', 'Module', 'Stock (unités)', 'Seuil', 'Achat unit.', 'Vente unit.', 'État']],
      body: activeProducts.map((p) => [
        pdfText(p.name),
        moduleLabel(p.module),
        String(p.stock_quantity_units),
        String(p.alert_threshold_units),
        pdfFCFA(p.purchase_price_unit_fcfa),
        pdfFCFA(p.sale_price_unit_fcfa),
        p.stock_quantity_units === 0
          ? 'Rupture'
          : p.stock_quantity_units <= p.alert_threshold_units
            ? 'Alerte stock bas'
            : 'Normal',
      ]),
      columnStyles: {
        2: { halign: 'right', fontStyle: 'bold' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right' },
      },
    });

  // --------------------------------------------------------------------------
  // 9. CAISSES
  // --------------------------------------------------------------------------
  } else if (reportType === 'caisses') {
    y = drawRegisterJournalSection(doc, y, dataset);

  // --------------------------------------------------------------------------
  // 10. ARDOISES CLIENTS
  // --------------------------------------------------------------------------
  } else if (reportType === 'ardoises') {
    y = drawSectionHeading(doc, y, 'Situation des ardoises clients');
    y = drawStyledTable(doc, y, {
      head: [['Client', 'Téléphone', 'Plafond crédit', 'Solde dû', 'Disponible']],
      body: dataset.creditCustomers.map((c) => [
        pdfText(c.full_name),
        pdfText(c.phone ?? '-'),
        pdfFCFA(c.credit_limit_fcfa),
        pdfFCFA(c.current_balance_fcfa),
        pdfFCFA(Math.max(0, c.credit_limit_fcfa - c.current_balance_fcfa)),
      ]),
      foot: [['TOTAL ARDOISES DUES', '', '', pdfFCFA(debtTotal), '']],
      columnStyles: {
        2: { halign: 'right' },
        3: { halign: 'right', fontStyle: 'bold' },
        4: { halign: 'right' },
      },
    });

  // --------------------------------------------------------------------------
  // 11. ACTIVITÉ EMPLOYÉS
  // --------------------------------------------------------------------------
  } else if (reportType === 'activite_employes') {
    const byActor = new Map<string, { name: string; barCount: number; restoCount: number; total: number }>();
    for (const s of validBarSales) {
      const cur = byActor.get(s.actor_id) ?? {
        name: s.actor_name ?? s.actor_id.slice(0, 8),
        barCount: 0,
        restoCount: 0,
        total: 0,
      };
      cur.barCount += 1;
      cur.total += s.total_fcfa;
      byActor.set(s.actor_id, cur);
    }
    for (const o of validOrders) {
      const cur = byActor.get(o.actor_id) ?? {
        name: o.actor_name ?? o.actor_id.slice(0, 8),
        barCount: 0,
        restoCount: 0,
        total: 0,
      };
      cur.restoCount += 1;
      cur.total += o.total_fcfa;
      byActor.set(o.actor_id, cur);
    }

    y = drawSectionHeading(doc, y, 'Activité commerciale par collaborateur');
    y = drawStyledTable(doc, y, {
      head: [['Collaborateur', 'Ventes Bar', 'Cmd Restau', 'Total opérations', 'Volume facturé']],
      body: Array.from(byActor.values()).map((row) => [
        pdfText(row.name),
        String(row.barCount),
        String(row.restoCount),
        String(row.barCount + row.restoCount),
        pdfFCFA(row.total),
      ]),
      columnStyles: {
        1: { halign: 'right' },
        2: { halign: 'right' },
        3: { halign: 'right' },
        4: { halign: 'right', fontStyle: 'bold' },
      },
    });
  }

  // Applique le filigrane MOUBARACK GH et le pied de page sur TOUTES les pages générées
  applyWatermarkAndFooters(doc, dataset);

  const blob = doc.output('blob');
  if (download && typeof window !== 'undefined') {
    const slugName = dataset.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    doc.save(`comptoirpro-${reportType}-${slugName}.pdf`);
  }
  return blob;
}

export function generateSuperAdminArchivePdf(bundle: ArchiveBundle, download = true): Blob {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const periodLabel = `${formatDateFR(bundle.period_start)} au ${formatDateFR(bundle.period_end)}`;

  const y = drawTopBanner(
    doc,
    bundle.archive_scope === 'retention_cleanup'
      ? `Archive Relationnelle Complète (${bundle.retention_days ?? 30}j+)`
      : 'Archive Trimestrielle Complète',
    {
      organizationName: bundle.organization_name,
      countryCity: `Archive v${bundle.version} vérifiée SHA-256`,
      periodStart: bundle.period_start,
      periodEnd: bundle.period_end,
      products: [],
      barSales: [],
      restaurantOrders: [],
      stays: [],
      expenses: [],
      purchaseOrders: [],
      cashRegisters: [],
      creditCustomers: [],
    },
    periodLabel
  );

  drawStyledTable(doc, y, {
    head: [['Table / Métadonnée archivée (parents + enfants)', 'Valeur / Effectif']],
    body: [
      ['Version & Portée', `${bundle.version} · ${bundle.archive_scope ?? 'period_export'}`],
      ['Date butoir de conservation', bundle.retention_cutoff_at ? formatDateTimeFR(bundle.retention_cutoff_at) : '-'],
      ['Catégories (parent)', String(bundle.counts.categories ?? bundle.data.categories?.length ?? 0)],
      ['Fournisseurs (parent)', String(bundle.counts.suppliers ?? bundle.data.suppliers?.length ?? 0)],
      ['Produits (parent)', String(bundle.counts.products)],
      ['Tables Restauration (parent)', String(bundle.counts.restaurant_tables ?? bundle.data.restaurant_tables?.length ?? 0)],
      ['Chambres Hébergement (parent)', String(bundle.counts.rooms ?? bundle.data.rooms?.length ?? 0)],
      ['Clients Ardoises (parent)', String(bundle.counts.credit_customers)],
      ['Caisses clôturées', String(bundle.counts.cash_registers)],
      ['Bons d’approvisionnement', String(bundle.counts.purchase_orders ?? bundle.data.purchase_orders.length)],
      ['Mouvements de stock', String(bundle.counts.stock_movements)],
      ['Ventes Bar (+ lignes articles)', String(bundle.counts.bar_sales)],
      ['Commandes Restauration (+ lignes)', String(bundle.counts.restaurant_orders)],
      ['Séjours Hébergement (+ règlements)', String(bundle.counts.stays)],
      ['Dépenses', String(bundle.counts.expenses)],
      ['Écritures Ardoises', String(bundle.counts.credit_ledger_entries)],
      ['Relations FK vérifiées', bundle.relations_manifest?.foreign_keys_verified ? 'Oui (restaurable)' : 'Standard'],
      ['Empreinte SHA-256', bundle.checksum_sha256],
    ],
    columnStyles: {
      1: { halign: 'right' },
    },
  });

  applyWatermarkAndFooters(doc, {
    organizationName: bundle.organization_name,
    countryCity: 'Archive Super Admin',
  });

  const blob = doc.output('blob');
  if (download && typeof window !== 'undefined') {
    const slugName = bundle.organization_name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    doc.save(`archive-comptoirpro-${slugName}.pdf`);
  }
  return blob;
}

export function generateCleanupExecutionReportPdf(
  report: CleanupExecutionReport,
  download = true
): Blob {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const cutoffLabel = formatDateFR(report.cutoff_at);

  let y = drawTopBanner(
    doc,
    'Rapport de Nettoyage des Données Anciennes',
    {
      organizationName: report.organization_name,
      countryCity: `Rétention ${report.retention_days} jours`,
      periodStart: report.cutoff_at,
      periodEnd: report.executed_at,
      products: [],
      barSales: [],
      restaurantOrders: [],
      stays: [],
      expenses: [],
      purchaseOrders: [],
      cashRegisters: [],
      creditCustomers: [],
    },
    `Données antérieures au ${cutoffLabel}`
  );

  y = drawKpiCards(doc, y, [
    {
      label: 'Lignes supprimées (>30j)',
      value: String(report.deleted_counts?.total_deleted_rows ?? 0),
      subline: 'Données soldées uniquement',
      accentColor: COLORS.textDark,
    },
    {
      label: 'Espace estimé libéré',
      value: `${Math.max(1, Math.round((report.estimated_bytes_freed ?? 0) / 1024))} Ko`,
      subline: 'PostgreSQL / Cache local',
      accentColor: COLORS.emerald,
    },
    {
      label: 'CA historique synthétisé',
      value: pdfFCFA(report.preserved_summary_totals?.billed_revenue_fcfa ?? 0),
      subline: `Encaissé : ${pdfFCFA(report.preserved_summary_totals?.collected_fcfa ?? 0)}`,
      accentColor: COLORS.blue,
    },
    {
      label: 'Charges synthétisées',
      value: pdfFCFA(
        (report.preserved_summary_totals?.expenses_fcfa ?? 0) +
          (report.preserved_summary_totals?.purchases_cost_fcfa ?? 0)
      ),
      subline: 'Dépenses + Achats conservés',
      accentColor: COLORS.violet,
    },
  ]);

  y = drawSectionHeading(doc, y, 'Détail des suppressions et données protégées');
  y = drawStyledTable(doc, y, {
    head: [['Catégorie', 'Détail / Volume']],
    body: [
      ['Date d’exécution', formatDateTimeFR(report.executed_at)],
      ['Clé idempotence', report.idempotency_key],
      ['Archive SHA-256 vérifiée', report.archive_checksum_sha256],
      ['Ventes Bar supprimées (>30j soldées)', String(report.deleted_counts?.bar_sales ?? 0)],
      ['Commandes Resto supprimées (>30j payées)', String(report.deleted_counts?.restaurant_orders ?? 0)],
      ['Séjours supprimés (>30j clôturés/soldés)', String(report.deleted_counts?.stays ?? 0)],
      ['Mouvements stock & bons supprimés', `${report.deleted_counts?.stock_movements ?? 0} mvt / ${report.deleted_counts?.purchase_orders ?? 0} bons`],
      ['Dépenses & Caisses clôturées supprimées', `${report.deleted_counts?.expenses ?? 0} dép. / ${report.deleted_counts?.cash_registers ?? 0} caisses`],
      ['Ardoises ouvertes protégées', String(report.protected_counts?.open_credit_customers ?? 0)],
      ['Stocks produits actuels protégés', String(report.protected_counts?.products_current_stock ?? 0)],
    ],
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 74 },
    },
  });

  applyWatermarkAndFooters(doc, {
    organizationName: report.organization_name,
    countryCity: 'Gouvernance Super Admin',
  });

  const blob = doc.output('blob');
  if (download && typeof window !== 'undefined') {
    const slugName = report.organization_name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    doc.save(`rapport-nettoyage-${slugName}.pdf`);
  }
  return blob;
}

export async function shareOrDownloadReportPdf(
  reportType: ReportType,
  dataset: ReportDataset,
  mode: 'download' | 'share'
): Promise<'shared' | 'downloaded' | 'cancelled'> {
  const blob = generateCommercialReportPdf(reportType, dataset, false);
  const slugName = dataset.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'etablissement';
  const filename = `comptoirpro-${reportType}-${slugName}.pdf`;

  if (mode === 'share' && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try {
      const file = new File([blob], filename, { type: 'application/pdf' });
      const canShareFiles =
        typeof navigator.canShare === 'function' ? navigator.canShare({ files: [file] }) : true;
      if (canShareFiles) {
        await navigator.share({
          title: `${REPORT_TYPE_LABELS[reportType]} — ${dataset.organizationName}`,
          text: `Rapport PDF COMPTOIRPRO (${formatDateFR(dataset.periodStart)} au ${formatDateFR(dataset.periodEnd)})`,
          files: [file],
        });
        return 'shared';
      }
    } catch (err) {
      if (err instanceof Error && err.name === 'AbortError') {
        return 'cancelled';
      }
      // Repli propre vers le téléchargement si le partage de fichiers est bloqué par le navigateur
    }
  }

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  document.body.removeChild(anchor);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return 'downloaded';
}
