import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { displayPartyName } from '../utils/textHelpers';
import { loggedInActorLabel } from '../utils/recordedPerson';
import { isDispatchPacking } from '../utils/dispatchPacking';
import { isFinishedGoodsStock } from '../utils/finishedGoods';
import {
  NO_MACHINE_FOR_PROCESS_HINT,
  defaultMachineForProcess,
  machinesForProcess
} from '../utils/machineForProcess';
import SearchableSelect from './SearchableSelect';
import { 
  Layers, 
  Package, 
  Scale, 
  Search, 
  Filter, 
  Plus, 
  ArrowUpRight, 
  ArrowDownLeft, 
  Clock, 
  CheckCircle2, 
  AlertTriangle, 
  FileText, 
  Building2, 
  User, 
  Tag, 
  X, 
  Check, 
  History as HistoryIcon,
  Copy,
  QrCode,
  Zap,
  ChevronRight,
  ChevronDown,
  ShieldCheck,
  ShieldAlert,
  Trash2,
  RotateCcw,
  CheckCircle,
  AlertOctagon,
  ArrowRight,
  Printer,
  RefreshCw
} from 'lucide-react';
import WeighingScaleCaptureButton from './WeighingScaleCaptureButton';
import BarcodePrinterModal from './BarcodePrinterModal';
import { labelRoll } from '../utils/printRunCompletion';
import { prepareStoreStickerRoll } from '../utils/thermalBarcodePrinter';
import SFGFGEntryModal from './SFGFGEntryModal';
import { OutputExtraRolls, Substrate2ExtraRolls } from './ConsumeExtraRolls';
import {
  assignOutputBarcodes,
  buildChildOutputRoll,
  buildLegacyOutputRoll,
  buildLegacySubstrateInfo,
  buildSubstrate2RollList,
  collectKnownBarcodes,
  consumeStickersFromLog,
  consumptionOutputPouchCount,
  nextAdditionalOutputBarcode,
  outputOverReferenceWarning,
  parentMetersForConsume,
  sumOutputNet,
  sumSubstrateConsumed,
  validateAddedConsumeRows
} from '../utils/consumeRollEntries';
import TablePagination, { usePagination } from './TablePagination';
import ScrapStorePanel from './ScrapStorePanel';
import MeasureRangeHint from './MeasureRangeHint';
import { assessConsumeStep } from '../utils/rollLineage';
import {
  BALANCE_REASON_OTHER,
  BALANCE_REASON_QC_HOLD,
  BALANCE_REASONS,
  applyBalanceDisposition,
  balanceSaveError,
  composeConsumeNotes,
  computeConsumeStockBalance,
  consumeMassInputs,
  stageHasOutputSection,
  stageScrapKg
} from '../utils/consumeMassBalance';
import { orderClosedStockLabel } from '../utils/orderAutoClose';
import { finiteRate, scrapValueRs, withoutScrapBarcode } from '../utils/scrapIdentity';
import { isPrintedLotChild, omitPrintedLotChildren } from '../utils/printingSfgLot';
import { assertSfgBatchWritable, commitSfgFgBatch, openingBalanceStoreLabel } from '../utils/sfgFgBatchEntry';
import { pushSlugState } from '../utils/slugRouter';
import { sfgStoreUi } from '../sfgStoreAccess';
import RevertConsumptionModal from './RevertConsumptionModal';
import { isRevertedConsumption, REVERT_WINDOW_CLOSED, revertWindowOpen } from '../utils/revertConsumption';
import {
  acceptNewerBarcodeChoice,
  fifoAgeForBarcode,
  fifoMaterialKey,
  formatConsumedFifoLabel,
  formatFifoAgeLabel,
  getCategoryAgeingThreshold,
  newerBarcodeWarning,
  openBarcodeIsOverAged,
  rollsByBarcode
} from '../utils/fifoUtils';
import { getInventoryAgeingSettings } from '../services/settingsService';
import { supabase } from '../services/supabaseClient';
import { fetchInventoryRollsByBarcodes } from '../services/supabaseDataService';
import { fetchPayloadRecords, fetchScrapStoreItems, replacePayloadRecords, upsertPayloadRecords, describeSaveError } from '../services/businessRecords';
import {
  applyScrapFilters,
  buildScrapFilterContext,
  patchScrapFilters,
  scrapFiltersFromQuery,
  scrapFiltersToQuery
} from '../utils/scrapStoreFilters';
import {
  SFG_STORE_GROUP_PAGE_SIZE,
  exactSfgStoreOrder,
  filterSfgStoreItems,
  groupSfgStoreItems,
  sfgStoreOrderId,
  sortSfgStoreItems
} from '../utils/sfgStoreList';

const SFG_MONO = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';

const sfgTagButtonStyle = {
  flex: '0 0 auto',
  width: 26,
  height: 26,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  border: '1px solid #bfdbfe',
  background: '#eff6ff',
  color: '#1d4ed8',
  borderRadius: 6,
  cursor: 'pointer',
  padding: 0
};

const sfgStickyCell = {
  position: 'sticky',
  right: 0,
  zIndex: 2,
  background: '#ffffff',
  borderLeft: '1px solid #e2e8f0',
  boxShadow: '-8px 0 8px -8px rgba(15, 23, 42, 0.18)'
};

function SfgCopyButton({ value }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      title={copied ? 'Copied' : 'Copy barcode'}
      aria-label={copied ? 'Copied barcode' : 'Copy barcode'}
      onClick={(event) => {
        event.stopPropagation();
        const text = String(value || '');
        const mark = () => {
          setCopied(true);
          window.setTimeout(() => setCopied(false), 1200);
        };
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
          navigator.clipboard.writeText(text).then(mark).catch(mark);
        } else {
          mark();
        }
      }}
      style={sfgTagButtonStyle}
    >
      {copied ? <Check size={13} /> : <Copy size={13} />}
    </button>
  );
}

function SfgRollLine({ roll, kind, onPrint }) {
  const kg = Number(roll.netWeightKg) > 0 ? `${Number(roll.netWeightKg).toFixed(2)} kg` : '';
  const meters = Number(roll.lengthMeters) > 0 ? `${Number(roll.lengthMeters).toLocaleString()} m` : '';
  const code = roll.barcodeId || '';
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(160px, 360px) 92px 76px 26px', columnGap: 10, alignItems: 'center' }}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
        {kind === 'balance' && (
          <span style={{ flex: '0 0 auto', fontSize: '0.62rem', fontWeight: 800, letterSpacing: '0.04em', textTransform: 'uppercase', color: '#0369a1', background: '#e0f2fe', border: '1px solid #bae6fd', borderRadius: 4, padding: '1px 5px' }}>
            Balance
          </span>
        )}
        <span title={code} style={{ fontFamily: SFG_MONO, fontWeight: 700, fontSize: '0.75rem', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', minWidth: 0 }}>
          {code}
        </span>
      </span>
      <span style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums', fontWeight: 700, fontSize: '0.75rem', color: '#334155', whiteSpace: 'nowrap' }}>{kg}</span>
      <span style={{ textAlign: 'right', fontSize: '0.72rem', color: '#64748b', whiteSpace: 'nowrap' }}>{meters}</span>
      <button
        type="button"
        data-testid={kind === 'balance' ? 'sfg-balance-print-tag' : 'sfg-child-print-tag'}
        title="Print Tag"
        aria-label={`Print Tag ${code}`}
        onClick={(event) => {
          event.stopPropagation();
          onPrint(roll);
        }}
        style={sfgTagButtonStyle}
      >
        <QrCode size={13} />
      </button>
    </div>
  );
}

export default function SFGStoreManagement({
  sfgGoods = [],
  inventory = [],
  inventoryRolls = [],
  orders = [],
  jobMasters = [],
  productionRecords = [],
  machines = [],
  deliveryChallans = [],
  dispatchShipments = [],
  currentUser,
  urlParams = {},
  onSaveSFGGood,
  onSaveProductionRecord,
  onAddRoll,
  onConsumeSFG,
  onDeleteSFGGood,
  onConsumptionReverted,
  canEditStore = true,
  canRevertConsumption = false,
  previewScrapItems = null
}) {
  const storeUi = sfgStoreUi(canEditStore);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all'); // 'all', 'In Stock (WIP)', 'Partially Consumed', 'Fully Consumed'
  const [typeFilter, setTypeFilter] = useState('all');

  // Sub-tab Navigation: 'available' | 'qchold' | 'scrap'
  const [activeStoreTab, setActiveStoreTab] = useState(urlParams?.tab || 'available');
  useEffect(() => {
    if (urlParams?.tab === 'available' || urlParams?.tab === 'qchold' || urlParams?.tab === 'scrap') {
      setActiveStoreTab(urlParams.tab);
    }
  }, [urlParams?.tab]);
  const chooseStoreTab = (tab) => {
    setActiveStoreTab(tab);
    if (tab === 'scrap') {
      pushSlugState('sfg_store', { section: 'scrap', ...scrapFiltersToQuery(scrapFiltersFromQuery(urlParams)) }, true);
      return;
    }
    pushSlugState('sfg_store', { section: tab });
  };

  // QC Hold Store & Scrap Store Persisted State
  const [qcHoldItems, setQcHoldItems] = useState([]);
  const [scrapItems, setScrapItems] = useState(Array.isArray(previewScrapItems) ? previewScrapItems : []);
  const [scrapSummary, setScrapSummary] = useState(null);
  const [scrapTotalCount, setScrapTotalCount] = useState(Array.isArray(previewScrapItems) ? previewScrapItems.length : 0);
  const [scrapLoading, setScrapLoading] = useState(!Array.isArray(previewScrapItems));
  const [scrapReloadKey, setScrapReloadKey] = useState(0);
  const scrapFilters = useMemo(() => scrapFiltersFromQuery(urlParams), [urlParams]);
  const scrapFilterKey = useMemo(() => JSON.stringify(scrapFiltersToQuery(scrapFilters)), [scrapFilters]);

  const writeScrapFilters = useCallback((patch) => {
    const next = patchScrapFilters(scrapFiltersFromQuery(urlParams), patch);
    pushSlugState('sfg_store', { section: 'scrap', ...scrapFiltersToQuery(next) }, true);
  }, [urlParams]);

  useEffect(() => {
    if (Array.isArray(previewScrapItems)) return undefined;
    let active = true;
    fetchPayloadRecords(supabase, 'sfg_qc_hold_items')
      .then((hold) => { if (active) setQcHoldItems(hold || []); })
      .catch((err) => alert(`QC hold records could not be loaded: ${describeSaveError(err)}`));
    return () => { active = false; };
  }, [previewScrapItems]);

  useEffect(() => {
    if (Array.isArray(previewScrapItems)) return undefined;
    let active = true;
    setScrapLoading(true);
    (async () => {
      let registryRows = [];
      try {
        registryRows = await fetchPayloadRecords(supabase, 'high_scrap_registry');
      } catch {
        registryRows = [];
      }
      if (!active) return;
      const context = buildScrapFilterContext({
        orders,
        jobMasters,
        productionRecords,
        machines,
        registryRows,
        deliveryChallans,
        dispatchShipments
      });
      try {
        const result = await fetchScrapStoreItems(supabase, scrapFilters, context);
        if (!active) return;
        setScrapItems(result.rows || []);
        setScrapSummary(result.summary);
        setScrapTotalCount(result.totalCount ?? (result.rows || []).length);
      } catch (err) {
        if (active) alert(`Scrap store records could not be loaded: ${describeSaveError(err)}`);
      } finally {
        if (active) setScrapLoading(false);
      }
    })();
    return () => { active = false; };
  }, [previewScrapItems, scrapFilterKey, scrapFilters, orders, jobMasters, productionRecords, machines, deliveryChallans, dispatchShipments, scrapReloadKey]);

  const persistQcHold = async (next) => {
    await replacePayloadRecords(supabase, 'sfg_qc_hold_items', next);
    setQcHoldItems(next);
  };

  const persistScrap = async (entry) => {
    await upsertPayloadRecords(supabase, 'sfg_scrap_items', [entry]);
    setScrapReloadKey((key) => key + 1);
  };

  // Inventory Ageing Settings Configuration
  const ageingSettings = useMemo(() => getInventoryAgeingSettings(), []);

  // Modals
  const [newGoodModalMode, setNewGoodModalMode] = useState(null); // 'SFG' | 'FG' | null
  const [selectedItemForConsume, setSelectedItemForConsume] = useState(null);
  const [selectedRollForBarcodeModal, setSelectedRollForBarcodeModal] = useState(null);
  const [viewHistoryItem, setViewHistoryItem] = useState(null);
  const [revertTarget, setRevertTarget] = useState(null);
  const [revertWindowTip, setRevertWindowTip] = useState(null);
  useEffect(() => {
    if (!viewHistoryItem) return;
    const fresh = (sfgGoods || []).find((item) => item.id === viewHistoryItem.id || item.sfgBatchCode === viewHistoryItem.sfgBatchCode);
    if (fresh && fresh !== viewHistoryItem) setViewHistoryItem(fresh);
  }, [sfgGoods, viewHistoryItem]);

  // Consume SFG Form State — Starts clean & empty
  const [consumedWeightKg, setConsumedWeightKg] = useState('');
  const [targetProcess, setTargetProcess] = useState('Lamination (Pass 1)');
  const [targetMachine, setTargetMachine] = useState('');
  const processMachines = useMemo(
    () => machinesForProcess(machines, targetProcess),
    [machines, targetProcess]
  );
  const [operatorName, setOperatorName] = useState(currentUser?.fullName || currentUser?.username || '');
  const [shift, setShift] = useState('Day Shift');
  const [notes, setNotes] = useState('');
  const [balanceReason, setBalanceReason] = useState('');
  const [balanceNote, setBalanceNote] = useState('');
  const [formError, setFormError] = useState('');
  const [isSubmittingConsume, setIsSubmittingConsume] = useState(false);

  // QC Hold Form Fields inside Consume Modal
  const [holdReason, setHoldReason] = useState('');
  const [holdRollCount, setHoldRollCount] = useState(1);
  const [rollWeights, setRollWeights] = useState(['']);

  // Dynamic Process Consumption Fields (Lamination Pass 1 & 2, Printing Pass 2, Pouching)
  const [subBarcode, setSubBarcode] = useState('');
  const [subFilmType, setSubFilmType] = useState('');
  const [subInitialKg, setSubInitialKg] = useState('');
  const [subConsumedKg, setSubConsumedKg] = useState('');
  const [selectedSubRollId, setSelectedSubRollId] = useState('');

  // Scrap breakdown fields (in kg)
  const [laminationPlainSubstrateWastageKg, setLaminationPlainSubstrateWastageKg] = useState('');
  const [laminationPlainSubstrateWastageL2Kg, setLaminationPlainSubstrateWastageL2Kg] = useState('');
  const [laminateWastageKg, setLaminateWastageKg] = useState('');
  const [adhesiveConsumedL1Kg, setAdhesiveConsumedL1Kg] = useState('');
  const [adhesiveConsumedL2Kg, setAdhesiveConsumedL2Kg] = useState('');
  const [printingPlainSettingWastageKg, setPrintingPlainSettingWastageKg] = useState('');
  const [printingWastageKg, setPrintingWastageKg] = useState('');
  const [inkSolidsKg, setInkSolidsKg] = useState('');
  const [slittingTrimScrapKg, setSlittingTrimScrapKg] = useState('');
  const [slittingSettingWastageKg, setSlittingSettingWastageKg] = useState('');
  const [pouchingScrapKg, setPouchingScrapKg] = useState('');
  const [zipperConsumedKg, setZipperConsumedKg] = useState('');
  const [pouchCount, setPouchCount] = useState('');
  const [stageMeters, setStageMeters] = useState('');
  const [stageWasteMeters, setStageWasteMeters] = useState('');
  const [outputLengthMeters, setOutputLengthMeters] = useState('');
  const [outputLengthManual, setOutputLengthManual] = useState(false);

  // Made SFG / FG Output Roll Details
  const [isOutputMade, setIsOutputMade] = useState(true);
  const [outputType, setOutputType] = useState('SFG'); // 'SFG' | 'FG'
  const [outputBarcode, setOutputBarcode] = useState('');
  const [outputGrossKg, setOutputGrossKg] = useState('');
  const [outputTareKg, setOutputTareKg] = useState('0.8');
  const [tarePreset, setTarePreset] = useState('0.8');
  const [outputStorageBay, setOutputStorageBay] = useState('Bay A');
  const [extraSubstrate2, setExtraSubstrate2] = useState([]);
  const [extraSubstrate3, setExtraSubstrate3] = useState([]);
  const [extraOutputs, setExtraOutputs] = useState([]);
  const [barcodePrintRolls, setBarcodePrintRolls] = useState(null);
  const extraRollSeq = useRef(1);

  // Modals for QC Hold Actions
  const [selectedQcItemForApprove, setSelectedQcItemForApprove] = useState(null);
  const [approveQtyKg, setApproveQtyKg] = useState('');
  const [approveReason, setApproveReason] = useState('');
  const [approveFormError, setApproveFormError] = useState('');

  const [selectedQcItemForScrap, setSelectedQcItemForScrap] = useState(null);
  const [scrapQtyKg, setScrapQtyKg] = useState('');
  const [defectCategory, setDefectCategory] = useState('Delamination / Bonding Failure');
  const [scrapReason, setScrapReason] = useState('');
  const [scrapFormError, setScrapFormError] = useState('');

  // Combined store rows. Newest created or modified batch first.
  const allSfgItems = useMemo(() => {
    const list = Array.isArray(sfgGoods) ? [...sfgGoods] : [];

    // Helper map for order specs lookup
    const orderMap = new Map((orders || []).map(o => [o.id, o]));
    const ordersList = orders || [];

    const resolveItemSpecs = (item) => {
      const cleanOrdId = sfgStoreOrderId(item);
      const matchedOrder = exactSfgStoreOrder(item, ordersList) || orderMap.get(item.orderId) || orderMap.get(cleanOrdId) || null;

      const topLayer = Array.isArray(matchedOrder?.layers) && matchedOrder.layers.length > 0 ? matchedOrder.layers[0] : null;

      const rawFilm = item.filmType && item.filmType !== '-' && item.filmType !== 'Film Substrate' 
        ? item.filmType 
        : (matchedOrder?.printFilmType || matchedOrder?.filmType || topLayer?.filmType || 'PET');

      const rawMicron = Number(item.micron) > 0 
        ? Number(item.micron) 
        : (Number(matchedOrder?.micron) || Number(matchedOrder?.printFilmMicron) || Number(topLayer?.micron) || 12);

      const rawWidth = Number(item.widthMm) > 0 
        ? Number(item.widthMm) 
        : (Number(matchedOrder?.widthMm) || Number(matchedOrder?.printWidthMm) || Number(topLayer?.widthMm) || 460);

      const rawClient = item.clientName && item.clientName !== 'Client' && item.clientName !== 'General Client' && item.clientName !== 'In-House Printing Press'
        ? item.clientName
        : (matchedOrder?.clientName || matchedOrder?.customerName || item.clientName || 'In-House Printing Press');

      const resolvedOrderId = cleanOrdId;

      const rawOrderQty = item.orderQty || item.orderQuantity || matchedOrder?.totalOrderQty || matchedOrder?.quantityKg || matchedOrder?.orderQtyKg || matchedOrder?.quantity || matchedOrder?.orderQty || matchedOrder?.targetQtyKg || matchedOrder?.plannedQtyKg || null;
      
      const rawOrderQtyUnit = item.orderQtyUnit || item.quantityUnit || matchedOrder?.quantityUnit || matchedOrder?.orderQtyUnit || matchedOrder?.unit || 'Kg';
      
      const rawOrderDate = item.orderDate || matchedOrder?.orderDate || matchedOrder?.date || matchedOrder?.order_date || matchedOrder?.created_at || item.createdDate || null;

      const formattedOrderDate = rawOrderDate ? String(rawOrderDate).split('T')[0] : null;

      return { 
        ...item, 
        filmType: rawFilm, 
        micron: rawMicron, 
        widthMm: rawWidth, 
        clientName: rawClient, 
        orderId: resolvedOrderId,
        orderQty: rawOrderQty,
        orderQtyUnit: rawOrderQtyUnit,
        orderDate: formattedOrderDate
      };
    };

    // Merge SFG / FG items from central inventory table so all shopfloor output is accessible in SFG & FG Store
    const invList = Array.isArray(inventory) ? inventory : [];
    invList.forEach(item => {
      const cat = String(item.category || '').toLowerCase().trim();
      const code = String(item.itemCode || item.id || '').toLowerCase().trim();
      const rollType = String(item.rollType || '').toUpperCase().trim();
      
      const isSFGorFG = 
        cat.includes('semi-finished') || 
        cat.includes('finished goods') || 
        cat === 'sfg' || 
        cat === 'fg' || 
        code.startsWith('sfg-') || 
        code.startsWith('fg-') ||
        rollType === 'SEMI_FINISHED_GOODS' ||
        rollType === 'FINISHED_GOODS';

      if (isSFGorFG) {
        // If this item is a synthetic aggregate (starts with sfg-item-), check if we already have individual rolls or sfgGoods for this order
        const extractedOrd = item.orderId || (item.id.includes('ORD-') ? item.id.replace('SFG-ITEM-', '') : null);
        if (code.startsWith('sfg-item-')) {
          const hasIndividualRolls = (list.some(s => s.orderId && extractedOrd && s.orderId === extractedOrd)) ||
            ((inventoryRolls || []).some(r => r.orderId && extractedOrd && r.orderId === extractedOrd));
          if (hasIndividualRolls) {
            // Omit synthetic duplicate since real individual rolls exist for this order
            return;
          }
        }

        const exists = list.some(s => s.id === item.id || s.sfgBatchCode === item.id || s.sfgBatchCode === item.itemCode);
        if (!exists) {
          const isFgCategory = (cat.includes('finished goods') && !cat.includes('semi-finished')) || code.startsWith('fg-');
          list.push({
            id: item.id,
            sfgBatchCode: item.itemCode || item.id,
            orderId: item.orderId || (item.id.includes('ORD-') ? item.id.replace('SFG-ITEM-', '') : 'N/A'),
            jobName: item.itemName || 'SFG Stock Item',
            jobCode: item.jobCode || item.itemCode || item.id,
            clientName: item.clientName || item.lastVendor || 'Factory Store',
            sfgType: isFgCategory ? 'Finished Goods (FG)' : 'Printed Rolls',
            filmType: item.filmType || 'PET',
            widthMm: item.widthMm || 460,
            micron: item.micron || 12,
            barcodeId: item.barcodeId || item.itemCode || item.id,
            rollType: item.rollType || (isFgCategory ? 'FG' : 'SFG'),
            category: item.category || (isFgCategory ? 'Finished Goods (FG)' : 'Semi-Finished Goods (SFG)'),
            netWeightKg: Number(item.netWeightKg || item.availableQtyKg || 0),
            grossWeightKg: Number(item.grossWeightKg) > 0 ? Number(item.grossWeightKg) : undefined,
            lengthMeters: Number(item.lengthMeters || item.totalMeters) > 0 ? Number(item.lengthMeters || item.totalMeters) : null,
            unit: 'Kg',
            totalNetKg: Number(item.availableQtyKg || item.netWeightKg || 0),
            availableKg: Number(item.availableQtyKg || item.availableWeightKg || 0),
            consumedKg: Number(item.allocatedQtyKg || 0),
            status: Number(item.availableQtyKg || 0) > 0 ? 'In Stock' : 'Consumed',
            location: item.location || 'SFG Store',
            createdAt: item.createdAt || item.created_at || null,
            updatedAt: item.updatedAt || item.updated_at || null,
            createdDate: item.inwardDatetime || item.created_at || new Date().toISOString().split('T')[0]
          });
        }
      }
    });

    // Merge individual roll barcodes from inventoryRolls (Printed SFG rolls generated by active print runs)
    const rollsList = Array.isArray(inventoryRolls) ? inventoryRolls : [];
    rollsList.forEach(roll => {
      const rollType = String(roll.rollType || '').toUpperCase().trim();
      const cat = String(roll.category || '').toLowerCase().trim();
      const isSfgRoll = rollType === 'SEMI_FINISHED_GOODS' || rollType === 'FINISHED_GOODS' || cat.includes('semi-finished') || cat.includes('finished');

      if (isSfgRoll && !isPrintedLotChild(roll, list)) {
        const barcodeId = roll.barcodeId || roll.id;
        const exists = list.some(s => s.id === barcodeId || s.sfgBatchCode === barcodeId);
        if (!exists) {
          const netW = Number(roll.availableWeightKg || roll.netWeightKg || 0);
          const storedMeters = Number(roll.lengthMeters || roll.totalMeters);
          list.push({
            id: barcodeId,
            barcodeId,
            sfgBatchCode: barcodeId,
            rollType: roll.rollType || (rollType === 'FINISHED_GOODS' ? 'FINISHED_GOODS' : 'SEMI_FINISHED_GOODS'),
            category: roll.category || (rollType === 'FINISHED_GOODS' ? 'Finished Goods (FG)' : 'Semi-Finished Goods (SFG)'),
            netWeightKg: Number(roll.netWeightKg) > 0 ? Number(roll.netWeightKg) : netW,
            grossWeightKg: Number(roll.grossWeightKg) > 0 ? Number(roll.grossWeightKg) : undefined,
            lengthMeters: storedMeters > 0 ? storedMeters : null,
            unit: 'Kg',
            orderId: roll.orderId || 'N/A',
            jobName: roll.jobName || roll.itemName || 'SFG Printed Roll',
            jobCode: roll.jobCode || roll.orderId || 'N/A',
            clientName: roll.customerName || roll.clientName || '',
            sfgType: roll.sfgType || (rollType === 'FINISHED_GOODS' ? 'Finished Goods (FG)' : 'Printed Rolls'),
            parentSfgBatchCode: roll.parentSfgBatchCode || '',
            filmType: roll.filmType || 'PET',
            widthMm: roll.widthMm || 460,
            micron: roll.micron || 12,
            totalNetKg: Number(roll.netWeightKg || netW),
            availableKg: netW,
            consumedKg: Math.max(0, Number(roll.netWeightKg || netW) - netW),
            status: netW > 0 ? (roll.status || 'In Stock') : 'Consumed',
            location: roll.locationBay || roll.location || 'SFG Store',
            createdAt: roll.createdAt || roll.inwardDatetime || null,
            updatedAt: roll.updatedAt || roll.updated_at || null,
            createdDate: roll.inwardDatetime || new Date().toISOString().split('T')[0]
          });
        }
      }
    });

    // Resolve specs (film, micron, width, client, orderId) for all items
    const resolvedList = list.map(resolveItemSpecs);

    // Filter out dummy 0-kg placeholders
    const cleanList = resolvedList.filter(item => {
      const isUntitledOrBlank = (item.jobName === 'Untitled Job' || item.jobName === 'SFG Stock Item' || !item.jobName) && (!item.orderId || item.orderId === 'N/A' || item.orderId === '#N/A');
      const isZeroKg = Number(item.totalNetKg || 0) <= 0 && Number(item.availableKg || 0) <= 0;
      return !(isUntitledOrBlank && isZeroKg);
    });

    return sortSfgStoreItems(omitPrintedLotChildren(cleanList));
  }, [sfgGoods, inventory, inventoryRolls, orders]);


  // Search and filters run on the full assembled store, the same rows the summary cards count.
  const filteredItems = useMemo(
    () => filterSfgStoreItems(allSfgItems, { searchTerm, statusFilter, typeFilter }),
    [allSfgItems, searchTerm, statusFilter, typeFilter]
  );

  // KPI Calculations
  const metrics = useMemo(() => {
    let totalBatches = allSfgItems.length;
    let totalInitialNetKg = 0;
    let totalConsumedKg = 0;
    let totalAvailableBalanceKg = 0;

    allSfgItems.forEach(item => {
      const net = Number(item.totalNetKg) || 0;
      const consumed = Number(item.consumedKg) || 0;
      const available = item.availableKg !== undefined ? Number(item.availableKg) : Math.max(0, net - consumed);

      totalInitialNetKg += net;
      totalConsumedKg += consumed;
      totalAvailableBalanceKg += available;
    });

    return {
      totalBatches,
      totalInitialNetKg: totalInitialNetKg.toFixed(2),
      totalConsumedKg: totalConsumedKg.toFixed(2),
      totalAvailableBalanceKg: totalAvailableBalanceKg.toFixed(2)
    };
  }, [allSfgItems]);

  // Group the filtered batches. Paging happens after this, so a group keeps every roll.
  const groupedOrders = useMemo(
    () => groupSfgStoreItems(filteredItems, orders),
    [filteredItems, orders]
  );

  // Collapsible state for order accordions ({ [orderKey]: boolean })
  const [expandedOrders, setExpandedOrders] = useState({});

  const isOrderExpanded = (orderKey) => {
    // Default to true (expanded) if key not in expandedOrders
    return expandedOrders[orderKey] !== false;
  };

  const toggleOrderExpand = (orderKey) => {
    setExpandedOrders(prev => ({
      ...prev,
      [orderKey]: prev[orderKey] === undefined ? false : !prev[orderKey]
    }));
  };

  const expandAllOrders = () => {
    const newMap = {};
    groupedOrders.forEach(g => {
      newMap[g.orderKey] = true;
    });
    setExpandedOrders(newMap);
  };

  const collapseAllOrders = () => {
    const newMap = {};
    groupedOrders.forEach(g => {
      newMap[g.orderKey] = false;
    });
    setExpandedOrders(newMap);
  };

  // Pagination by order group. The footer reads this same total and page size.
  const groupPagination = usePagination(groupedOrders, SFG_STORE_GROUP_PAGE_SIZE);
  const paginatedGroups = groupPagination.paginatedItems;
  const setGroupPage = groupPagination.setCurrentPage;
  useEffect(() => {
    setGroupPage(1);
  }, [searchTerm, statusFilter, typeFilter, setGroupPage]);

  // Available raw material substrate rolls from inventory for Lamination Pass 1 & 2
  const availableSubstrateRolls = useMemo(() => {
    if (!Array.isArray(inventoryRolls)) return [];
    return inventoryRolls.filter(r => {
      const avail = Number(r.availableWeightKg ?? r.netWeightKg ?? 0);
      const status = String(r.status || '').toLowerCase();
      const retired = status === 'written off' || status === 'deleted' || status === 'void' || status === 'consumed';
      const item = (inventory || []).find((row) => String(row.id) === String(r.itemId || ''));
      const archived = item && (item.isActive === false || item.is_active === false);
      const isNotCurrentRoll = (r.barcodeId || r.id) !== (selectedItemForConsume?.sfgBatchCode || selectedItemForConsume?.id);
      return avail > 0 && !retired && !archived && isNotCurrentRoll;
    }).sort((a, b) => {
      const map = rollsByBarcode(inventoryRolls);
      const ao = fifoAgeForBarcode(a, { rollsByCode: map }).origin;
      const bo = fifoAgeForBarcode(b, { rollsByCode: map }).origin;
      const am = ao ? ao.getTime() : Number.MAX_SAFE_INTEGER;
      const bm = bo ? bo.getTime() : Number.MAX_SAFE_INTEGER;
      return am - bm;
    });
  }, [inventoryRolls, inventory, selectedItemForConsume]);

  // Handle Consume Modal Open
  const handleOpenConsumeModal = (item) => {
    if (!storeUi.canConsume) return;
    setSelectedItemForConsume(item);
    setConsumedWeightKg('');
    setTargetProcess('Lamination (Pass 1)');
    setTargetMachine(defaultMachineForProcess(machines, 'Lamination (Pass 1)')?.name || '');
    setOperatorName(currentUser?.fullName || currentUser?.username || '');
    setShift('Day Shift');
    setNotes('');
    setBalanceReason('');
    setBalanceNote('');
    setHoldReason('');
    setHoldRollCount(1);
    setRollWeights(['']);
    setFormError('');

    // Reset Substrate 2/3 fields
    setSubBarcode('');
    setSubFilmType('');
    setSubInitialKg('');
    setSubConsumedKg('');
    setSelectedSubRollId('');

    // Reset Scrap fields
    setLaminationPlainSubstrateWastageKg('');
    setLaminationPlainSubstrateWastageL2Kg('');
    setLaminateWastageKg('');
    setAdhesiveConsumedL1Kg('');
    setAdhesiveConsumedL2Kg('');
    setPrintingPlainSettingWastageKg('');
    setPrintingWastageKg('');
    setInkSolidsKg('');
    setSlittingTrimScrapKg('');
    setSlittingSettingWastageKg('');
    setPouchingScrapKg('');
    setZipperConsumedKg('');
    setPouchCount('');
    setStageMeters('');
    setStageWasteMeters('');
    setOutputLengthMeters('');
    setOutputLengthManual(false);

    // Reset Output Roll fields
    setIsOutputMade(true);
    setOutputType('SFG');
    const cleanOrd = String(item.orderId || 'ORD').replace(/[^a-zA-Z0-9]/g, '');
    setOutputBarcode(`SFG-BC-${cleanOrd}-${Date.now().toString().slice(-4)}`);
    setOutputGrossKg('');
    setOutputTareKg('0.8');
    setTarePreset('0.8');
    setOutputStorageBay(item.storageBay || 'Bay A');
    setExtraSubstrate2([]);
    setExtraSubstrate3([]);
    setExtraOutputs([]);
    setBarcodePrintRolls(null);
  };

  const handleSelectSubRoll = (rollId) => {
    if (!rollId) {
      setSelectedSubRollId('');
      setSubBarcode('');
      setSubFilmType('');
      setSubInitialKg('');
      return;
    }
    const match = availableSubstrateRolls.find(r => (r.barcodeId || r.id) === rollId);
    if (match) {
      const choice = acceptNewerBarcodeChoice(match, availableSubstrateRolls, {
        rollsByCode: rollsByBarcode(inventoryRolls),
        enforce: ageingSettings.enforceFifoStrictly !== false
      });
      if (!choice.ok) return;
    }
    setSelectedSubRollId(rollId);
    if (match) {
      setSubBarcode(match.barcodeId || match.id);
      const filmDesc = `${match.filmType || match.itemName || 'Substrate Film'}${match.micron ? ` (${match.micron}µm` : ''}${match.widthMm ? ` × ${match.widthMm}mm)` : (match.micron ? ')' : '')}`;
      setSubFilmType(filmDesc);
      const availKg = Number(match.availableWeightKg ?? match.netWeightKg ?? 0);
      setSubInitialKg(availKg.toFixed(2));
      setSubConsumedKg(availKg.toFixed(2));
    }
  };

  const slitParentMeters = useMemo(() => {
    if (targetProcess !== 'Slitting & Rewinding' || !selectedItemForConsume) return null;
    return parentMetersForConsume(selectedItemForConsume, inventoryRolls, {
      consumedKg: consumedWeightKg,
      fallbackStageMeters: stageMeters
    });
  }, [targetProcess, selectedItemForConsume, inventoryRolls, consumedWeightKg, stageMeters]);

  useEffect(() => {
    if (targetProcess !== 'Slitting & Rewinding' || !(slitParentMeters > 0)) return;
    const nextMetersStr = String(slitParentMeters);
    if (!outputLengthManual) {
      setOutputLengthMeters(nextMetersStr);
    }
    setExtraOutputs((prev) => {
      if (!prev.length) return prev;
      let changed = false;
      const next = prev.map((row) => {
        if (row.lengthMetersManual || row.lengthMeters === nextMetersStr) return row;
        changed = true;
        return { ...row, lengthMeters: nextMetersStr };
      });
      return changed ? next : prev;
    });
  }, [targetProcess, slitParentMeters, outputLengthManual]);

  const handleTargetProcessChange = (proc) => {
    setTargetProcess(proc);
    setTargetMachine(defaultMachineForProcess(machines, proc)?.name || '');
    setOutputLengthManual(false);
    const cleanOrd = String(selectedItemForConsume?.orderId || 'ORD').replace(/[^a-zA-Z0-9]/g, '');
    if (proc === 'Slitting & Rewinding' || proc === 'Pouching / Bag Making') {
      setOutputType('FG');
      setOutputBarcode(`FG-BC-${cleanOrd}-${Date.now().toString().slice(-4)}`);
      setOutputStorageBay('FG Warehouse');
    } else if (proc === 'Lamination (Pass 1)' || proc === 'Lamination (Pass 2)' || proc === 'Printing (Pass 2)') {
      setOutputType('SFG');
      setOutputBarcode(`SFG-BC-${cleanOrd}-${Date.now().toString().slice(-4)}`);
      setOutputStorageBay('Bay A');
    }
    const nextSlitMeters = proc === 'Slitting & Rewinding'
      ? parentMetersForConsume(selectedItemForConsume, inventoryRolls, {
          consumedKg: consumedWeightKg,
          fallbackStageMeters: stageMeters
        })
      : null;
    if (proc === 'Slitting & Rewinding') {
      setOutputLengthMeters(nextSlitMeters > 0 ? String(nextSlitMeters) : '');
    } else {
      setOutputLengthMeters('');
    }
    const forcedFg = proc === 'Slitting & Rewinding' || proc === 'Pouching / Bag Making';
    const nextType = forcedFg ? 'FG' : 'SFG';
    const nowMs = Date.now();
    const firstBarcode = `${nextType}-BC-${cleanOrd}-${String(nowMs).slice(-4)}`;
    setExtraOutputs((prev) => {
      if (!prev.length) return prev;
      const taken = new Set([firstBarcode.toLowerCase()]);
      return prev.map((row) => {
        const barcode = nextAdditionalOutputBarcode({
          outputType: nextType,
          orderId: cleanOrd,
          nowMs,
          takenCodes: [...taken]
        });
        taken.add(barcode.toLowerCase());
        return {
          ...row,
          outputType: nextType,
          storageBay: forcedFg ? 'FG Warehouse' : (row.storageBay || 'Bay A'),
          lengthMeters: proc === 'Slitting & Rewinding' && nextSlitMeters > 0 ? String(nextSlitMeters) : '',
          lengthMetersManual: false,
          barcode
        };
      });
    });
  };

  const nextExtraKey = (prefix) => {
    extraRollSeq.current += 1;
    return `${prefix}-${extraRollSeq.current}`;
  };

  const stockBarcodes = () => collectKnownBarcodes([sfgGoods, inventoryRolls]);

  const addExtraSubstrate2 = () => {
    setExtraSubstrate2((prev) => [...prev, {
      key: nextExtraKey('sub2'),
      rollId: '',
      barcode: '',
      filmType: '',
      initialKg: '',
      consumedKg: ''
    }]);
  };

  const updateExtraSubstrate2 = (key, patch) => {
    setExtraSubstrate2((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const selectExtraSubstrateRoll = (key, rollId) => {
    if (!rollId) {
      updateExtraSubstrate2(key, { rollId: '', barcode: '', filmType: '', initialKg: '' });
      return;
    }
    const match = availableSubstrateRolls.find((roll) => (roll.barcodeId || roll.id) === rollId);
    if (!match) {
      updateExtraSubstrate2(key, { rollId });
      return;
    }
    const availKg = Number(match.availableWeightKg ?? match.netWeightKg ?? 0);
    const filmDesc = `${match.filmType || match.itemName || 'Substrate Film'}${match.micron ? ` (${match.micron}µm` : ''}${match.widthMm ? ` × ${match.widthMm}mm)` : (match.micron ? ')' : '')}`;
    updateExtraSubstrate2(key, {
      rollId,
      barcode: match.barcodeId || match.id,
      filmType: filmDesc,
      micron: match.micron,
      widthMm: match.widthMm,
      itemId: match.itemId || '',
      initialKg: availKg.toFixed(2),
      consumedKg: availKg.toFixed(2)
    });
  };

  const addExtraSubstrate3 = () => {
    setExtraSubstrate3((prev) => [...prev, {
      key: nextExtraKey('sub3'),
      rollId: '',
      barcode: '',
      filmType: '',
      initialKg: '',
      consumedKg: ''
    }]);
  };

  const updateExtraSubstrate3 = (key, patch) => {
    setExtraSubstrate3((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  };

  const selectExtraSubstrate3Roll = (key, rollId) => {
    if (!rollId) {
      updateExtraSubstrate3(key, { rollId: '', barcode: '', filmType: '', initialKg: '' });
      return;
    }
    const match = availableSubstrateRolls.find((roll) => (roll.barcodeId || roll.id) === rollId);
    if (!match) {
      updateExtraSubstrate3(key, { rollId });
      return;
    }
    const availKg = Number(match.availableWeightKg ?? match.netWeightKg ?? 0);
    const filmDesc = `${match.filmType || match.itemName || 'Substrate Film'}${match.micron ? ` (${match.micron}µm` : ''}${match.widthMm ? ` × ${match.widthMm}mm)` : (match.micron ? ')' : '')}`;
    updateExtraSubstrate3(key, {
      rollId,
      barcode: match.barcodeId || match.id,
      filmType: filmDesc,
      micron: match.micron,
      widthMm: match.widthMm,
      itemId: match.itemId || '',
      initialKg: availKg.toFixed(2),
      consumedKg: availKg.toFixed(2)
    });
  };

  const addExtraOutput = () => {
    const forcedFg = targetProcess === 'Slitting & Rewinding' || targetProcess === 'Pouching / Bag Making';
    const type = forcedFg ? 'FG' : (outputType || 'SFG');
    const cleanOrd = String(selectedItemForConsume?.orderId || 'ORD').replace(/[^a-zA-Z0-9]/g, '');
    const nowMs = Date.now();
    const taken = [outputBarcode, ...extraOutputs.map((row) => row.barcode), ...stockBarcodes()];
    const barcode = nextAdditionalOutputBarcode({
      outputType: type,
      orderId: cleanOrd,
      nowMs,
      takenCodes: taken
    });
    const defaultSlitLength = targetProcess === 'Slitting & Rewinding' && (outputLengthMeters || slitParentMeters)
      ? String(outputLengthMeters || slitParentMeters)
      : '';
    setExtraOutputs((prev) => [...prev, {
      key: nextExtraKey('out'),
      outputType: type,
      barcode,
      grossKg: '',
      tareKg: outputTareKg || '0.8',
      tarePreset: tarePreset || '0.8',
      lengthMeters: defaultSlitLength,
      lengthMetersManual: false,
      pouchCount: '',
      storageBay: type === 'FG' ? 'FG Warehouse' : (outputStorageBay || 'Bay A')
    }]);
  };

  const updateExtraOutput = (key, patch) => {
    setExtraOutputs((prev) => prev.map((row) => {
      if (row.key !== key) return row;
      const next = { ...row, ...patch };
      if (patch.outputType && patch.outputType !== row.outputType) {
        const cleanOrd = String(selectedItemForConsume?.orderId || 'ORD').replace(/[^a-zA-Z0-9]/g, '');
        const taken = [outputBarcode, ...prev.filter((item) => item.key !== key).map((item) => item.barcode), ...stockBarcodes()];
        next.barcode = nextAdditionalOutputBarcode({
          outputType: patch.outputType,
          orderId: cleanOrd,
          nowMs: Date.now(),
          takenCodes: taken
        });
        if (patch.outputType === 'FG' && row.storageBay === 'Bay A') next.storageBay = 'FG Warehouse';
      }
      return next;
    }));
  };

  const handleOutputTypeToggle = (type) => {
    setOutputType(type);
    const cleanOrd = String(selectedItemForConsume?.orderId || 'ORD').replace(/[^a-zA-Z0-9]/g, '');
    setOutputBarcode(`${type}-BC-${cleanOrd}-${Date.now().toString().slice(-4)}`);
  };

  const handleTarePresetChange = (preset) => {
    setTarePreset(preset);
    if (preset !== 'custom') {
      setOutputTareKg(preset);
    }
  };

  const handleRollCountChange = (count) => {
    const num = Math.max(1, parseInt(count) || 1);
    setHoldRollCount(num);
    setRollWeights(prev => {
      const updated = [...prev];
      if (updated.length < num) {
        while (updated.length < num) updated.push('');
      } else if (updated.length > num) {
        updated.length = num;
      }
      return updated;
    });
  };

  const handleRollWeightChange = (index, val) => {
    setRollWeights(prev => {
      const updated = [...prev];
      updated[index] = val;
      const sum = updated.reduce((acc, curr) => acc + (parseFloat(curr) || 0), 0);
      if (sum > 0) {
        setConsumedWeightKg(sum.toFixed(2));
      }
      return updated;
    });
  };

  const consumeBalance = useMemo(() => {
    const available = selectedItemForConsume
      ? (selectedItemForConsume.availableKg !== undefined
        ? Number(selectedItemForConsume.availableKg)
        : Number(selectedItemForConsume.totalNetKg || 0) - Number(selectedItemForConsume.consumedKg || 0))
      : 0;
    const scrapKg = stageScrapKg(targetProcess, {
      laminationPlainSubstrateWastageKg,
      laminationPlainSubstrateWastageL2Kg,
      laminateWastageKg,
      printingPlainSettingWastageKg,
      printingWastageKg,
      slittingTrimScrapKg,
      slittingSettingWastageKg,
      pouchingScrapKg
    });
    const outputNetKg = stageHasOutputSection(targetProcess) && isOutputMade
      ? sumOutputNet(outputGrossKg, outputTareKg, extraOutputs)
      : 0;
    const substrateKg = targetProcess === 'Lamination (Pass 1)'
      ? sumSubstrateConsumed(subConsumedKg, extraSubstrate2)
      : targetProcess === 'Lamination (Pass 2)'
        ? sumSubstrateConsumed(subConsumedKg, extraSubstrate3)
        : 0;
    const adhesiveKg = targetProcess === 'Lamination (Pass 1)'
      ? (parseFloat(adhesiveConsumedL1Kg) || 0)
      : targetProcess === 'Lamination (Pass 2)'
        ? (parseFloat(adhesiveConsumedL2Kg) || 0)
        : 0;
    const massInputs = consumeMassInputs({
      processName: targetProcess,
      primaryKg: parseFloat(consumedWeightKg) || 0,
      substrateKg,
      adhesiveKg,
      inkSolidsKg,
      zipperKg: zipperConsumedKg
    });
    const balance = applyBalanceDisposition(computeConsumeStockBalance({
      processName: targetProcess,
      consumedKg: massInputs.primaryKg,
      addedInputKg: massInputs.addedInputKg,
      availableKg: available,
      scrapKg,
      outputNetKg
    }), balanceReason);
    return { ...balance, inputLines: massInputs.lines };
  }, [
    selectedItemForConsume,
    targetProcess,
    consumedWeightKg,
    subConsumedKg,
    extraSubstrate2,
    extraSubstrate3,
    adhesiveConsumedL1Kg,
    adhesiveConsumedL2Kg,
    inkSolidsKg,
    zipperConsumedKg,
    laminationPlainSubstrateWastageKg,
    laminationPlainSubstrateWastageL2Kg,
    laminateWastageKg,
    printingPlainSettingWastageKg,
    printingWastageKg,
    slittingTrimScrapKg,
    slittingSettingWastageKg,
    pouchingScrapKg,
    isOutputMade,
    outputGrossKg,
    outputTareKg,
    extraOutputs,
    balanceReason
  ]);
  const balanceBlocksSave = Boolean(balanceSaveError(consumeBalance, { reason: balanceReason, note: balanceNote }));

  // Submit Consume / QC Hold SFG
  const handleConfirmConsumeSFG = async (e) => {
    e.preventDefault();
    if (!storeUi.canConsume) return;
    if (!selectedItemForConsume || isSubmittingConsume) return;

    const qtyVal = parseFloat(consumedWeightKg);
    if (isNaN(qtyVal) || qtyVal <= 0) {
      setFormError('Please enter a valid weight consumed greater than 0 kg.');
      return;
    }

    const currentNet = Number(selectedItemForConsume.totalNetKg) || 0;
    const currentConsumed = Number(selectedItemForConsume.consumedKg) || 0;
    const currentAvailable = selectedItemForConsume.availableKg !== undefined 
      ? Number(selectedItemForConsume.availableKg) 
      : Math.max(0, currentNet - currentConsumed);

    if (qtyVal > currentAvailable) {
      setFormError(`Consumed weight (${qtyVal} kg) cannot exceed current available balance (${currentAvailable.toFixed(2)} kg).`);
      return;
    }

    const olderSfg = acceptNewerBarcodeChoice(selectedItemForConsume, allSfgItems, {
      enforce: ageingSettings.enforceFifoStrictly !== false
    });
    if (!olderSfg.ok) return;

    const balanceError = balanceSaveError(consumeBalance, { reason: balanceReason, note: balanceNote });
    if (balanceError) {
      setFormError(balanceError);
      return;
    }

    if (targetProcess === 'QC Hold Store') {
      if (!holdReason || !holdReason.trim()) {
        setFormError('Please specify the QC Hold Reason before sending material to quarantine.');
        return;
      }
    }

    const isLaminationPass1 = targetProcess === 'Lamination (Pass 1)';
    const isLaminationPass2 = targetProcess === 'Lamination (Pass 2)';
    const isPrintingPass2 = targetProcess === 'Printing (Pass 2)';
    const isSlitting = targetProcess === 'Slitting & Rewinding';
    const isPouching = targetProcess === 'Pouching / Bag Making';
    const isSpecialProcess = isLaminationPass1 || isLaminationPass2 || isPrintingPass2 || isSlitting || isPouching;

    // Validation for Substrate consumption
    if (isLaminationPass1 && subBarcode && (parseFloat(subConsumedKg) > parseFloat(subInitialKg || 0))) {
      setFormError(`Substrate 2 consumed weight (${subConsumedKg} kg) cannot exceed initial roll balance (${subInitialKg} kg).`);
      return;
    }
    if (isLaminationPass2 && subBarcode && (parseFloat(subConsumedKg) > parseFloat(subInitialKg || 0))) {
      setFormError(`Substrate 3 consumed weight (${subConsumedKg} kg) cannot exceed initial roll balance (${subInitialKg} kg).`);
      return;
    }

    if (isLaminationPass1 && extraSubstrate2.length > 0) {
      const substrateCheck = validateAddedConsumeRows({
        substrateExtras: extraSubstrate2,
        firstSubstrateBarcode: subBarcode,
        parentBatchCode: selectedItemForConsume.sfgBatchCode || selectedItemForConsume.id
      });
      if (!substrateCheck.ok) {
        setFormError(substrateCheck.error);
        return;
      }
    }
    if (isLaminationPass2 && extraSubstrate3.length > 0) {
      const substrateCheck = validateAddedConsumeRows({
        substrateExtras: extraSubstrate3,
        firstSubstrateBarcode: subBarcode,
        parentBatchCode: selectedItemForConsume.sfgBatchCode || selectedItemForConsume.id
      });
      if (!substrateCheck.ok) {
        setFormError(substrateCheck.error);
        return;
      }
    }

    const outGrossNum = parseFloat(outputGrossKg) || 0;
    const outTareNum = parseFloat(outputTareKg) || 0;
    const outNetNum = Math.max(0, outGrossNum - outTareNum);

    const optionalNonNegative = (raw, label) => {
      if (raw === '' || raw === null || raw === undefined) return { ok: true, value: null };
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return { ok: false, error: `${label} must be 0 or greater.` };
      }
      return { ok: true, value: parsed };
    };
    const requiredPositive = (raw, label) => {
      if (raw === '' || raw === null || raw === undefined) {
        return { ok: false, error: `${label} is required.` };
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return { ok: false, error: `${label} must be greater than 0.` };
      }
      return { ok: true, value: parsed };
    };
    const requiredNonNegative = (raw, label) => {
      if (raw === '' || raw === null || raw === undefined) {
        return { ok: false, error: `${label} is required (enter 0 if none).` };
      }
      const parsed = Number(raw);
      if (!Number.isFinite(parsed) || parsed < 0) {
        return { ok: false, error: `${label} must be 0 or greater.` };
      }
      return { ok: true, value: parsed };
    };

    const stageMetersCheck = isSpecialProcess
      ? requiredPositive(stageMeters, `${targetProcess} meters run`)
      : optionalNonNegative(stageMeters, `${targetProcess} meters run`);
    if (!stageMetersCheck.ok) {
      setFormError(stageMetersCheck.error);
      return;
    }
    const wasteMetersCheck = isSpecialProcess
      ? requiredNonNegative(stageWasteMeters, `${targetProcess} waste meters`)
      : optionalNonNegative(stageWasteMeters, `${targetProcess} waste meters`);
    if (!wasteMetersCheck.ok) {
      setFormError(wasteMetersCheck.error);
      return;
    }
    const multiRollLengthRequired = isSpecialProcess && isOutputMade && !isPouching && !isSlitting && extraOutputs.length > 0;
    const outputLengthCheck = multiRollLengthRequired
      ? requiredPositive(outputLengthMeters, 'Roll 1 length (m)')
      : optionalNonNegative(outputLengthMeters, 'Roll 1 length (m)');
    if (!outputLengthCheck.ok) {
      setFormError(outputLengthCheck.error);
      return;
    }
    const firstPouchCheck = optionalNonNegative(pouchCount, 'Pouch count');
    if (!firstPouchCheck.ok) {
      setFormError(firstPouchCheck.error);
      return;
    }
    for (let i = 0; i < extraOutputs.length; i += 1) {
      const row = extraOutputs[i] || {};
      const rowMetersCheck = multiRollLengthRequired
        ? requiredPositive(row.lengthMeters, `Child roll ${i + 2} length (m)`)
        : optionalNonNegative(row.lengthMeters, `Child roll ${i + 2} length (m)`);
      if (!rowMetersCheck.ok) {
        setFormError(rowMetersCheck.error);
        return;
      }
      if (isPouching) {
        const rowPouchCheck = optionalNonNegative(row.pouchCount, `Child roll ${i + 2} pouch count`);
        if (!rowPouchCheck.ok) {
          setFormError(rowPouchCheck.error);
          return;
        }
      }
    }

    if (isSpecialProcess && isOutputMade && outputGrossKg !== '') {
      if (outGrossNum < outTareNum) {
        setFormError('Produced roll Gross weight cannot be less than Tare weight.');
        return;
      }
    }

    if (extraOutputs.length > 0 && isSpecialProcess && isOutputMade) {
      const outputCheck = validateAddedConsumeRows({
        outputExtras: extraOutputs,
        firstOutputGross: outputGrossKg,
        firstOutputTare: outputTareKg,
        isSpecialProcess,
        isOutputMade
      });
      if (!outputCheck.ok) {
        setFormError(outputCheck.error);
        return;
      }
    }

    setIsSubmittingConsume(true);
    setFormError('');

    try {
      const outputStage = consumeBalance.mode === 'output';
      const stockDeductedKg = outputStage ? Number(consumeBalance.stockDeductedKg) : qtyVal;
      const newConsumedKg = (currentConsumed + stockDeductedKg).toFixed(2);
      const newAvailableKg = outputStage
        ? Number(consumeBalance.lotAvailableKg).toFixed(2)
        : Math.max(0, currentNet - newConsumedKg).toFixed(2);

      let newStatus = 'In Stock (WIP)';
      if (parseFloat(newConsumedKg) > 0) {
        newStatus = parseFloat(newAvailableKg) <= 0 ? 'Fully Consumed' : 'Partially Consumed';
      }

      const subInfo = buildLegacySubstrateInfo(subBarcode, subFilmType, subInitialKg, subConsumedKg);

      const scrapBreakdown = {
        laminationPlainSubstrateWastageKg: parseFloat(laminationPlainSubstrateWastageKg) || 0,
        laminationPlainSubstrateWastageL2Kg: parseFloat(laminationPlainSubstrateWastageL2Kg) || 0,
        laminateWastageKg: parseFloat(laminateWastageKg) || 0,
        adhesiveConsumedL1Kg: parseFloat(adhesiveConsumedL1Kg) || 0,
        adhesiveConsumedL2Kg: parseFloat(adhesiveConsumedL2Kg) || 0,
        printingPlainSettingWastageKg: parseFloat(printingPlainSettingWastageKg) || 0,
        printingWastageKg: parseFloat(printingWastageKg) || 0,
        inkSolidsKg: parseFloat(inkSolidsKg) || 0,
        slittingTrimScrapKg: parseFloat(slittingTrimScrapKg) || 0,
        slittingSettingWastageKg: parseFloat(slittingSettingWastageKg) || 0,
        slittingScrapKg: (parseFloat(slittingTrimScrapKg) || 0) + (parseFloat(slittingSettingWastageKg) || 0),
        pouchingScrapKg: parseFloat(pouchingScrapKg) || 0,
        zipperConsumedKg: parseFloat(zipperConsumedKg) || 0
      };

      const finalOutputType = (isSlitting || isPouching) ? 'FG' : outputType;
      const outputTimestamp = new Date().toISOString();
      const outputNowMs = Date.now();
      const parsedStageMeters = stageMetersCheck.value;
      const parsedWasteMeters = wasteMetersCheck.value;
      const slittingMeters = isSlitting
        ? (parentMetersForConsume(selectedItemForConsume, inventoryRolls, {
            consumedKg: qtyVal,
            fallbackStageMeters: parsedStageMeters
          }) || parsedStageMeters)
        : null;
      const parsedFirstLengthMeters = outputLengthCheck.value
        ?? (isSlitting ? slittingMeters : (extraOutputs.length === 0 ? parsedStageMeters : null));
      const parsedFirstPouchCount = isPouching ? (firstPouchCheck.value !== null ? Math.round(firstPouchCheck.value) : 0) : 0;

      let outputRollInfo = (isSpecialProcess && isOutputMade && outNetNum > 0) ? buildLegacyOutputRoll({
        barcode: outputBarcode,
        outputType: finalOutputType,
        orderId: selectedItemForConsume.orderId,
        nowMs: outputNowMs,
        grossWeightKg: outGrossNum,
        tareWeightKg: outTareNum,
        netWeightKg: parseFloat(outNetNum.toFixed(2)),
        storageBay: outputStorageBay,
        stage: targetProcess,
        pouchCount: parsedFirstPouchCount,
        lengthMeters: parsedFirstLengthMeters,
        timestamp: outputTimestamp
      }) : null;

      let multiOutputRolls = null;
      if (extraOutputs.length > 0 && isSpecialProcess && isOutputMade && outputRollInfo) {
        const parentBatch = selectedItemForConsume.sfgBatchCode || '';
        const cleanOrd = String(selectedItemForConsume.orderId || 'ORD').replace(/[^a-zA-Z0-9]/g, '');
        const barcodeRows = [
          { barcode: outputRollInfo.barcode, outputType: outputRollInfo.outputType },
          ...extraOutputs.map((row) => ({
            barcode: row.barcode,
            outputType: (isSlitting || isPouching) ? 'FG' : (row.outputType || 'SFG')
          }))
        ];
        const barcodes = assignOutputBarcodes(barcodeRows, {
          orderId: cleanOrd,
          nowMs: outputNowMs,
          takenCodes: stockBarcodes()
        });
        multiOutputRolls = [
          {
            ...outputRollInfo,
            barcode: barcodes[0],
            parentSfgBatchCode: parentBatch,
            parentBarcode: parentBatch
          },
          ...extraOutputs.map((row, index) => buildChildOutputRoll({
            barcode: barcodes[index + 1],
            outputType: (isSlitting || isPouching) ? 'FG' : (row.outputType || 'SFG'),
            grossWeightKg: parseFloat(row.grossKg) || 0,
            tareWeightKg: parseFloat(row.tareKg) || 0,
            storageBay: row.storageBay,
            stage: targetProcess,
            pouchCount: isPouching ? Math.round(Number(row.pouchCount) || 0) : 0,
            lengthMeters: isSlitting && !(Number(row.lengthMeters) > 0) ? parsedFirstLengthMeters : row.lengthMeters,
            timestamp: outputTimestamp,
            parentSfgBatchCode: parentBatch
          }))
        ];
        outputRollInfo = null;
      }

      const logEntry = {
        id: `SFG-LOG-${Date.now()}`,
        timestamp: new Date().toISOString(),
        date: new Date().toISOString().split('T')[0],
        sfgBatchCode: selectedItemForConsume.sfgBatchCode,
        jobName: selectedItemForConsume.jobName,
        jobCode: selectedItemForConsume.jobCode,
        orderId: selectedItemForConsume.orderId,
        consumedKg: parseFloat(qtyVal.toFixed(2)),
        remainingBalanceKg: parseFloat(newAvailableKg),
        ...(outputStage ? {
          balanceKeptKg: Number(consumeBalance.lotKeptKg) || 0,
          massBalanceKg: consumeBalance.balanceKeptKg,
          massConsumedKg: consumeBalance.consumedKg,
          addedInputKg: consumeBalance.addedInputKg,
          unallocatedKg: consumeBalance.unallocatedKg || 0,
          scrapKg: consumeBalance.scrapKg,
          outputNetKg: consumeBalance.outputNetKg,
          stockDeductedKg: parseFloat(stockDeductedKg.toFixed(2)),
          balanceReason: consumeBalance.balanceKeptKg > 0 ? balanceReason : '',
          balanceNote: balanceReason === BALANCE_REASON_OTHER ? balanceNote.trim() : ''
        } : {}),
        targetProcess,
        targetMachine,
        operatorName,
        shift,
        stageMeters: parsedStageMeters,
        wasteMeters: parsedWasteMeters,
        pouchCount: isPouching ? consumptionOutputPouchCount({
          pouchCount: parsedFirstPouchCount,
          outputRoll: outputRollInfo,
          outputRolls: multiOutputRolls
        }) : 0,
        notes: composeConsumeNotes({
          targetProcess,
          holdReason,
          notes,
          balance: consumeBalance,
          balanceReason,
          balanceNote
        }),
        substrate2: isLaminationPass1 ? subInfo : null,
        substrate3: isLaminationPass2 ? subInfo : null,
        scrapBreakdown,
        outputRoll: outputRollInfo
      };

      if (isLaminationPass1) {
        const substrate2Rolls = buildSubstrate2RollList(subInfo, extraSubstrate2);
        if (substrate2Rolls.length > 0) logEntry.substrate2Rolls = substrate2Rolls;
      }
      if (isLaminationPass2) {
        const substrate3Rolls = buildSubstrate2RollList(subInfo, extraSubstrate3);
        if (substrate3Rolls.length > 0) logEntry.substrate3Rolls = substrate3Rolls;
      }
      if (multiOutputRolls && multiOutputRolls.length > 1) {
        logEntry.outputRoll = null;
        logEntry.outputRolls = multiOutputRolls;
      }

      const substrateExtras = isLaminationPass2 ? extraSubstrate3 : extraSubstrate2;
      const substrateKg = (parseFloat(subConsumedKg) || 0) + substrateExtras.reduce((sum, row) => sum + (parseFloat(row.consumedKg) || 0), 0);
      const adhesiveKg = isLaminationPass1
        ? (parseFloat(adhesiveConsumedL1Kg) || 0)
        : (isLaminationPass2 ? (parseFloat(adhesiveConsumedL2Kg) || 0) : 0);
      const outputKg = multiOutputRolls && multiOutputRolls.length > 1
        ? multiOutputRolls.reduce((sum, roll) => sum + (parseFloat(roll.netWeightKg) || 0), 0)
        : (outputRollInfo ? parseFloat(outputRollInfo.netWeightKg) : null);
      if (outputKg !== null && !Number.isNaN(outputKg)) {
        const consumeCheck = assessConsumeStep({
          stage: targetProcess,
          inputKg: qtyVal,
          substrateKg,
          adhesiveKg,
          outputKg,
          barcode: selectedItemForConsume.sfgBatchCode,
          availableKg: currentAvailable
        });
        if (consumeCheck.blocks.length) {
          setFormError(consumeCheck.blocks.join(' '));
          setIsSubmittingConsume(false);
          return;
        }
      }

      const updatedConsumptionHistory = [
        logEntry,
        ...(selectedItemForConsume.consumptionHistory || [])
      ];

      const lotKeptKg = outputStage && !consumeBalance.negative ? (Number(consumeBalance.lotKeptKg) || 0) : 0;
      const keptOnLot = outputStage && lotKeptKg > 0 && !consumeBalance.toQcHold;
      const updatedItem = {
        ...selectedItemForConsume,
        consumedKg: parseFloat(newConsumedKg),
        availableKg: parseFloat(newAvailableKg),
        status: newStatus,
        consumptionHistory: updatedConsumptionHistory,
        balanceReason: keptOnLot ? balanceReason : (outputStage && consumeBalance.toQcHold ? BALANCE_REASON_QC_HOLD : ''),
        balanceNote: keptOnLot && balanceReason === BALANCE_REASON_OTHER ? balanceNote.trim() : '',
        balanceKeptKg: keptOnLot ? lotKeptKg : 0,
        balanceQcHoldKg: outputStage && consumeBalance.toQcHold ? lotKeptKg : 0
      };

      let consumeWarning = null;
      let consumeResult = null;
      try {
        if (onConsumeSFG) {
          consumeResult = await onConsumeSFG(updatedItem, logEntry);
        } else if (onSaveSFGGood) {
          await onSaveSFGGood(updatedItem);
        }
      } catch (consumeErr) {
        if (consumeErr?.name !== 'PartialSaveError') throw consumeErr;
        consumeWarning = consumeErr;
      }

      if (outputStage && consumeBalance.toQcHold && consumeBalance.balanceKeptKg > 0) {
        const holdTagId = `QCHOLD-${Date.now().toString().slice(-6)}`;
        const heldKg = parseFloat(Number(consumeBalance.lotKeptKg).toFixed(2));
        const holdDetail = balanceReason === BALANCE_REASON_OTHER ? balanceNote.trim() : balanceReason;
        await persistQcHold([{
          id: holdTagId,
          barcodeId: holdTagId,
          sfgBatchCode: holdTagId,
          parentSfgBatchCode: selectedItemForConsume.sfgBatchCode,
          parentSfgId: selectedItemForConsume.id,
          orderId: selectedItemForConsume.orderId || 'N/A',
          jobName: selectedItemForConsume.jobName,
          jobCode: selectedItemForConsume.jobCode,
          clientName: selectedItemForConsume.clientName,
          filmType: selectedItemForConsume.filmType,
          micron: selectedItemForConsume.micron,
          widthMm: selectedItemForConsume.widthMm,
          totalHoldKg: heldKg,
          remainingHoldKg: heldKg,
          approvedKg: 0,
          scrappedKg: 0,
          numberOfRolls: 1,
          rollWeights: [heldKg],
          holdReason: `Balance from ${targetProcess}: ${holdDetail}`,
          targetProcess: 'QC Hold Store',
          operatorName: operatorName || currentUser?.fullName || currentUser?.username || 'QC Inspector',
          shift,
          date: new Date().toISOString().split('T')[0],
          timestamp: new Date().toISOString(),
          status: 'QC_HOLD',
          isQCHold: true,
          approvalLogs: [],
          scrapLogs: []
        }, ...qcHoldItems]);
      }

      // Special logic when targetProcess is 'QC Hold Store'
      if (targetProcess === 'QC Hold Store') {
        const holdTagId = `QCHOLD-${Date.now().toString().slice(-6)}`;
        const parsedRollWeights = rollWeights.map(w => parseFloat(w) || 0).filter(w => w > 0);
        const finalRollCount = Math.max(1, parseInt(holdRollCount) || 1);

        const newQcHoldEntry = {
          id: holdTagId,
          barcodeId: holdTagId,
          sfgBatchCode: holdTagId,
          parentSfgBatchCode: selectedItemForConsume.sfgBatchCode,
          parentSfgId: selectedItemForConsume.id,
          orderId: selectedItemForConsume.orderId || 'N/A',
          jobName: selectedItemForConsume.jobName,
          jobCode: selectedItemForConsume.jobCode,
          clientName: selectedItemForConsume.clientName,
          filmType: selectedItemForConsume.filmType,
          micron: selectedItemForConsume.micron,
          widthMm: selectedItemForConsume.widthMm,
          totalHoldKg: parseFloat(qtyVal.toFixed(2)),
          remainingHoldKg: parseFloat(qtyVal.toFixed(2)),
          approvedKg: 0,
          scrappedKg: 0,
          numberOfRolls: finalRollCount,
          rollWeights: parsedRollWeights.length > 0 ? parsedRollWeights : [parseFloat(qtyVal.toFixed(2))],
          holdReason: holdReason.trim(),
          targetProcess: 'QC Hold Store',
          operatorName: operatorName || currentUser?.fullName || currentUser?.username || 'QC Inspector',
          shift,
          date: new Date().toISOString().split('T')[0],
          timestamp: new Date().toISOString(),
          status: 'QC_HOLD',
          isQCHold: true,
          approvalLogs: [],
          scrapLogs: []
        };

        await persistQcHold([newQcHoldEntry, ...qcHoldItems]);

        // Open Barcode sticker modal immediately for the new QC Hold tag
        setBarcodePrintRolls(null);
        setSelectedRollForBarcodeModal(newQcHoldEntry);
      }

      const childrenFailed = consumeWarning && String(consumeWarning.message || '').includes('child output rolls');
      let stickers = childrenFailed ? null : consumeStickersFromLog({
        logEntry,
        parentItem: selectedItemForConsume
      });
      if (stickers && !stickers.length) stickers = null;
      const balanceStickers = Array.isArray(consumeResult?.balanceRolls) ? consumeResult.balanceRolls.filter((roll) => roll?.barcodeId) : [];
      if (balanceStickers.length && targetProcess !== 'QC Hold Store') {
        stickers = [...balanceStickers, ...(stickers || [])];
      }
      if (stickers && stickers.length && targetProcess !== 'QC Hold Store') {
        setBarcodePrintRolls(stickers);
        setSelectedRollForBarcodeModal(stickers[0]);
      }

      setSelectedItemForConsume(null);
      if (consumeWarning) alert(consumeWarning.message);
      else if (consumeResult?.packingListId && isDispatchPacking(targetProcess)) {
        const listId = consumeResult.packingListId;
        if (consumeResult.idempotent) {
          alert(`This consumption is already on packing list ${listId}.`);
        } else if (consumeResult.created) {
          alert(`Opened packing list ${listId} and recorded ${qtyVal.toFixed(2)} kg on it.`);
        } else {
          alert(`Added ${qtyVal.toFixed(2)} kg to open packing list ${listId}.`);
        }
      }
    } catch (err) {
      console.error("Error confirming SFG consumption:", err);
      setFormError(err.message || 'Failed to record consumption');
    } finally {
      setIsSubmittingConsume(false);
    }
  };

  // Submit Option 1: Approve & Move to Store
  const handleConfirmApproveMove = async (e) => {
    e.preventDefault();
    if (!storeUi.canMove) return;
    if (!selectedQcItemForApprove) return;

    const approveVal = parseFloat(approveQtyKg);
    const currentRemaining = Number(selectedQcItemForApprove.remainingHoldKg || 0);

    if (isNaN(approveVal) || approveVal <= 0) {
      setApproveFormError('Please enter a valid quantity to approve greater than 0 kg.');
      return;
    }

    if (approveVal > currentRemaining) {
      setApproveFormError(`Approve quantity (${approveVal} kg) cannot exceed current pending QC hold balance (${currentRemaining.toFixed(2)} kg).`);
      return;
    }

    if (!approveReason || !approveReason.trim()) {
      setApproveFormError('Please specify the approval reason/justification.');
      return;
    }

    const newRemainingKg = Math.max(0, currentRemaining - approveVal);
    const newApprovedKg = Number(selectedQcItemForApprove.approvedKg || 0) + approveVal;

    const approvalLog = {
      id: `APP-LOG-${Date.now()}`,
      timestamp: new Date().toISOString(),
      approvedKg: approveVal,
      remainingHoldKg: newRemainingKg,
      reason: approveReason.trim(),
      approvedBy: loggedInActorLabel(currentUser)
    };

    // 1. Restore approved quantity back to parent SFG/FG store item
    const parentId = selectedQcItemForApprove.parentSfgId || selectedQcItemForApprove.parentSfgBatchCode;
    const parentItem = allSfgItems.find(s => s.id === parentId || s.sfgBatchCode === parentId);

    if (parentItem) {
      const parentNet = Number(parentItem.totalNetKg) || 0;
      const parentConsumed = Math.max(0, Number(parentItem.consumedKg) - approveVal);
      const parentAvail = parentItem.availableKg !== undefined ? Number(parentItem.availableKg) + approveVal : Math.max(0, parentNet - parentConsumed);

      const updatedParent = {
        ...parentItem,
        consumedKg: parseFloat(parentConsumed.toFixed(2)),
        availableKg: parseFloat(parentAvail.toFixed(2)),
        status: parentAvail > 0 ? (parentConsumed > 0 ? 'Partially Consumed' : 'In Stock (WIP)') : 'Fully Consumed',
        consumptionHistory: [
          {
            id: `RESTORE-LOG-${Date.now()}`,
            timestamp: new Date().toISOString(),
            date: new Date().toISOString().split('T')[0],
            sfgBatchCode: parentItem.sfgBatchCode,
            jobName: parentItem.jobName,
            consumedKg: -parseFloat(approveVal.toFixed(2)), // negative consumed = restored
            remainingBalanceKg: parseFloat(parentAvail.toFixed(2)),
            targetProcess: 'Restored from QC Hold Store',
            operatorName: loggedInActorLabel(currentUser),
            shift: 'Day Shift',
            notes: `Approved from QC Hold Tag #${selectedQcItemForApprove.barcodeId}. Reason: ${approveReason.trim()}`
          },
          ...(parentItem.consumptionHistory || [])
        ]
      };

      if (onSaveSFGGood) {
        onSaveSFGGood(updatedParent);
      }
    }

    // 2. Update or automatically remove from QC Hold Store if remaining is 0 kg!
    const nextHold = newRemainingKg <= 0
      ? qcHoldItems.filter(item => item.id !== selectedQcItemForApprove.id)
      : qcHoldItems.map(item => {
        if (item.id !== selectedQcItemForApprove.id) return item;
        return {
          ...item,
          remainingHoldKg: parseFloat(newRemainingKg.toFixed(2)),
          approvedKg: parseFloat(newApprovedKg.toFixed(2)),
          approvalLogs: [approvalLog, ...(item.approvalLogs || [])]
        };
      });
    try {
      await persistQcHold(nextHold);
    } catch (err) {
      alert(`The QC hold update was not saved: ${describeSaveError(err)}`);
      return;
    }

    setSelectedQcItemForApprove(null);
  };

  // Submit Option 2: Send to Scrap
  const handleConfirmSendToScrap = async (e) => {
    e.preventDefault();
    if (!storeUi.canScrap) return;
    if (!selectedQcItemForScrap) return;

    const scrapVal = parseFloat(scrapQtyKg);
    const currentRemaining = Number(selectedQcItemForScrap.remainingHoldKg || 0);

    if (isNaN(scrapVal) || scrapVal <= 0) {
      setScrapFormError('Please enter a valid quantity to send to scrap greater than 0 kg.');
      return;
    }

    if (scrapVal > currentRemaining) {
      setScrapFormError(`Scrap quantity (${scrapVal} kg) cannot exceed current pending QC hold balance (${currentRemaining.toFixed(2)} kg).`);
      return;
    }

    if (!scrapReason || !scrapReason.trim()) {
      setScrapFormError('Please specify the scrap reason/notes.');
      return;
    }

    const newRemainingKg = Math.max(0, currentRemaining - scrapVal);
    const newScrappedKg = Number(selectedQcItemForScrap.scrappedKg || 0) + scrapVal;

    const scrapLog = {
      id: `SCRAP-LOG-${Date.now()}`,
      timestamp: new Date().toISOString(),
      scrappedKg: scrapVal,
      remainingHoldKg: newRemainingKg,
      defectCategory,
      reason: scrapReason.trim(),
      scrappedBy: currentUser?.fullName || currentUser?.username || 'QC Inspector'
    };

    // Scrap is stored with weight, rate, defect, and the source record.
    // The QC hold tag keeps its own barcode. This row does not get one, and nothing is printed.
    const parentId = selectedQcItemForScrap.parentSfgId || selectedQcItemForScrap.parentSfgBatchCode;
    const parentItem = allSfgItems.find((item) => item.id === parentId || item.sfgBatchCode === parentId);
    const sourceOrder = (orders || []).find((order) => String(order.id) === String(selectedQcItemForScrap.orderId));
    const rate = finiteRate(
      selectedQcItemForScrap.ratePerKg,
      selectedQcItemForScrap.unitPrice,
      selectedQcItemForScrap.purchaseRatePerKg,
      parentItem?.ratePerKg,
      parentItem?.unitPrice,
      parentItem?.purchaseRatePerKg,
      sourceOrder?.ratePerKg,
      sourceOrder?.unitPrice,
      sourceOrder?.rate
    );
    const scrapKg = parseFloat(scrapVal.toFixed(2));
    const scrapStoreEntry = withoutScrapBarcode({
      id: `scrapref:${Date.now()}`,
      sourceRecordId: selectedQcItemForScrap.id,
      sourceRollBarcode: selectedQcItemForScrap.barcodeId || selectedQcItemForScrap.sfgBatchCode || '',
      parentSfgId: selectedQcItemForScrap.parentSfgId || '',
      parentSfgBatchCode: selectedQcItemForScrap.parentSfgBatchCode || '',
      orderId: selectedQcItemForScrap.orderId,
      jobName: selectedQcItemForScrap.jobName,
      jobCode: selectedQcItemForScrap.jobCode,
      clientName: selectedQcItemForScrap.clientName,
      filmType: selectedQcItemForScrap.filmType,
      micron: selectedQcItemForScrap.micron,
      widthMm: selectedQcItemForScrap.widthMm,
      scrapQtyKg: scrapKg,
      defectCategory,
      type: defectCategory,
      source: 'qc',
      scrapReason: scrapReason.trim(),
      scrappedBy: currentUser?.fullName || currentUser?.username || 'QC Inspector',
      ratePerKg: rate,
      valueRs: scrapValueRs(scrapKg, rate),
      date: new Date().toISOString().split('T')[0],
      timestamp: new Date().toISOString()
    });

    const nextHold = newRemainingKg <= 0
      ? qcHoldItems.filter(item => item.id !== selectedQcItemForScrap.id)
      : qcHoldItems.map(item => {
        if (item.id !== selectedQcItemForScrap.id) return item;
        return {
          ...item,
          remainingHoldKg: parseFloat(newRemainingKg.toFixed(2)),
          scrappedKg: parseFloat(newScrappedKg.toFixed(2)),
          scrapLogs: [scrapLog, ...(item.scrapLogs || [])]
        };
      });
    try {
      await persistScrap(scrapStoreEntry);
      await persistQcHold(nextHold);
    } catch (err) {
      alert(`The scrap movement was not saved: ${describeSaveError(err)}`);
      return;
    }

    setSelectedQcItemForScrap(null);
  };

  const scrapContext = useMemo(
    () => buildScrapFilterContext({ orders, jobMasters, productionRecords, machines, deliveryChallans, dispatchShipments }),
    [orders, jobMasters, productionRecords, machines, deliveryChallans, dispatchShipments]
  );
  const previewScrap = useMemo(() => {
    if (!Array.isArray(previewScrapItems)) return null;
    return applyScrapFilters(previewScrapItems, scrapFilters, scrapContext);
  }, [previewScrapItems, scrapFilters, scrapContext]);
  const scrapRows = previewScrap ? previewScrap.rows : scrapItems;
  const scrapViewSummary = previewScrap ? previewScrap.summary : (scrapSummary || { totalKg: 0, rowCount: 0, jobCount: 0, byStage: [] });
  const scrapStoreTotal = Array.isArray(previewScrapItems) ? previewScrapItems.length : scrapTotalCount;

  return (
    <div style={{ padding: '24px', maxWidth: '1600px', margin: '0 auto', fontFamily: 'Inter, system-ui, sans-serif' }}>
      
      {/* Header Banner */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: '16px',
        background: 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)',
        padding: '24px 32px',
        borderRadius: '16px',
        color: '#fff',
        marginBottom: '24px',
        boxShadow: '0 10px 25px -5px rgba(15, 23, 42, 0.3)'
      }}>
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '6px' }}>
            <div style={{
              width: '42px',
              height: '42px',
              borderRadius: '10px',
              background: 'rgba(59, 130, 246, 0.2)',
              border: '1px solid rgba(59, 130, 246, 0.4)',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: '#60a5fa'
            }}>
              <Layers size={24} />
            </div>
            <div>
              <h1 style={{ fontSize: '1.6rem', fontWeight: '800', margin: 0, letterSpacing: '-0.02em', color: '#ffffff' }}>
                SFG and FG Store
              </h1>
              <p style={{ fontSize: '0.88rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                Centralized Semi-Finished Goods (SFG) & Finished Goods (FG) store for managing stock job-wise and order-wise with real-time process consumption tracking.
              </p>
            </div>
          </div>
        </div>

        {storeUi.canAddBatch ? (
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <button
            data-testid="sfg-add-batch"
            onClick={() => setNewGoodModalMode('SFG')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              background: 'linear-gradient(135deg, #7c3aed 0%, #6d28d9 100%)',
              color: '#ffffff',
              fontWeight: '700',
              fontSize: '0.9rem',
              padding: '12px 20px',
              borderRadius: '10px',
              border: 'none',
              cursor: 'pointer',
              boxShadow: '0 4px 14px rgba(124, 58, 237, 0.4)',
              transition: 'all 0.2s ease'
            }}
          >
            <Plus size={18} />
            + Add SFG Batch
          </button>
          <button
            onClick={() => setNewGoodModalMode('FG')}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '8px',
              background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
              color: '#ffffff',
              fontWeight: '700',
              fontSize: '0.9rem',
              padding: '12px 20px',
              borderRadius: '10px',
              border: 'none',
              cursor: 'pointer',
              boxShadow: '0 4px 14px rgba(16, 185, 129, 0.4)',
              transition: 'all 0.2s ease'
            }}
          >
            <Plus size={18} />
            + Add FG Batch
          </button>
        </div>
        ) : (
          <div data-testid="sfg-store-view-only" style={{ maxWidth: '360px', background: 'rgba(251, 191, 36, 0.12)', border: '1px solid rgba(251, 191, 36, 0.45)', color: '#fde68a', borderRadius: '10px', padding: '10px 14px', fontSize: '0.82rem', fontWeight: '700', lineHeight: 1.45 }}>
            View only. Search, filter, and look up stock. Creating, editing, moving, dispatching, adjusting, and deleting stock stays with roles that have full SFG access.
          </div>
        )}
      </div>

      {/* Sub-Tab Navigation Bar */}
      <div style={{
        display: 'flex',
        gap: '8px',
        marginBottom: '24px',
        borderBottom: '2px solid #e2e8f0',
        paddingBottom: '2px'
      }}>
        <button
          type="button"
          onClick={() => chooseStoreTab('available')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 18px',
            fontSize: '0.92rem',
            fontWeight: '800',
            border: 'none',
            borderBottom: activeStoreTab === 'available' ? '3px solid #2563eb' : '3px solid transparent',
            color: activeStoreTab === 'available' ? '#2563eb' : '#64748b',
            background: activeStoreTab === 'available' ? '#eff6ff' : 'transparent',
            borderRadius: '8px 8px 0 0',
            cursor: 'pointer',
            transition: 'all 0.15s ease'
          }}
        >
          <Layers size={18} />
          SFG & FG Store
        </button>

        <button
          type="button"
          onClick={() => chooseStoreTab('qchold')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 18px',
            fontSize: '0.92rem',
            fontWeight: '800',
            border: 'none',
            borderBottom: activeStoreTab === 'qchold' ? '3px solid #dc2626' : '3px solid transparent',
            color: activeStoreTab === 'qchold' ? '#dc2626' : '#64748b',
            background: activeStoreTab === 'qchold' ? '#fff5f5' : 'transparent',
            borderRadius: '8px 8px 0 0',
            cursor: 'pointer',
            transition: 'all 0.15s ease'
          }}
        >
          <ShieldAlert size={18} />
          QC Hold Store
          {qcHoldItems.length > 0 && (
            <span style={{
              background: '#dc2626',
              color: '#ffffff',
              fontSize: '0.74rem',
              fontWeight: '900',
              padding: '2px 8px',
              borderRadius: '10px',
              marginLeft: '4px'
            }}>
              {qcHoldItems.length}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={() => chooseStoreTab('scrap')}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            padding: '10px 18px',
            fontSize: '0.92rem',
            fontWeight: '800',
            border: 'none',
            borderBottom: activeStoreTab === 'scrap' ? '3px solid #475569' : '3px solid transparent',
            color: activeStoreTab === 'scrap' ? '#0f172a' : '#64748b',
            background: activeStoreTab === 'scrap' ? '#f1f5f9' : 'transparent',
            borderRadius: '8px 8px 0 0',
            cursor: 'pointer',
            transition: 'all 0.15s ease'
          }}
        >
          <Trash2 size={18} />
          Scrap Store
          {scrapStoreTotal > 0 && (
            <span style={{
              background: '#64748b',
              color: '#ffffff',
              fontSize: '0.74rem',
              fontWeight: '900',
              padding: '2px 8px',
              borderRadius: '10px',
              marginLeft: '4px'
            }}>
              {scrapStoreTotal}
            </span>
          )}
        </button>
      </div>

      {/* VIEW 1: SFG & FG AVAILABLE STORE */}
      {activeStoreTab === 'available' && (
        <>
      <div style={{
        display: 'grid',
        gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
        gap: '16px',
        marginBottom: '24px'
      }}>
        {/* Total SFG & FG Batches */}
        <div style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '20px',
          boxShadow: '0 2px 4px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#64748b', fontSize: '0.85rem', fontWeight: '600' }}>
            <span>Total SFG & FG Batches</span>
            <Package size={18} color="#3b82f6" />
          </div>
          <div style={{ fontSize: '1.8rem', fontWeight: '800', color: '#0f172a', marginTop: '10px' }}>
            {metrics.totalBatches} <span style={{ fontSize: '0.9rem', fontWeight: '500', color: '#64748b' }}>Batches</span>
          </div>
          <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '4px' }}>
            Stored job-wise & order-wise
          </div>
        </div>

        {/* Initial Net Weight */}
        <div style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '20px',
          boxShadow: '0 2px 4px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#64748b', fontSize: '0.85rem', fontWeight: '600' }}>
            <span>Total Initial Weight</span>
            <Scale size={18} color="#8b5cf6" />
          </div>
          <div style={{ fontSize: '1.8rem', fontWeight: '800', color: '#0f172a', marginTop: '10px' }}>
            {metrics.totalInitialNetKg} <span style={{ fontSize: '0.9rem', fontWeight: '500', color: '#64748b' }}>kg</span>
          </div>
          <div style={{ fontSize: '0.78rem', color: '#64748b', marginTop: '4px' }}>
            Total net production stored
          </div>
        </div>

        {/* Consumed Weight */}
        <div style={{
          background: '#ffffff',
          border: '1px solid #fed7aa',
          borderRadius: '14px',
          padding: '20px',
          boxShadow: '0 2px 4px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ea580c', fontSize: '0.85rem', fontWeight: '600' }}>
            <span>Total Consumed Weight</span>
            <ArrowUpRight size={18} color="#ea580c" />
          </div>
          <div style={{ fontSize: '1.8rem', fontWeight: '800', color: '#c2410c', marginTop: '10px' }}>
            {metrics.totalConsumedKg} <span style={{ fontSize: '0.9rem', fontWeight: '500', color: '#ea580c' }}>kg</span>
          </div>
          <div style={{ fontSize: '0.78rem', color: '#9a3412', marginTop: '4px' }}>
            Consumed in downstream processing
          </div>
        </div>

        {/* Available Stock Balance */}
        <div style={{
          background: 'linear-gradient(135deg, #f0fdf4 0%, #dcfce7 100%)',
          border: '1px solid #86efac',
          borderRadius: '14px',
          padding: '20px',
          boxShadow: '0 2px 4px rgba(0,0,0,0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#166534', fontSize: '0.85rem', fontWeight: '700' }}>
            <span>Available Balance Stock</span>
            <Zap size={18} color="#15803d" />
          </div>
          <div style={{ fontSize: '1.8rem', fontWeight: '900', color: '#14532d', marginTop: '10px' }}>
            {metrics.totalAvailableBalanceKg} <span style={{ fontSize: '0.9rem', fontWeight: '600', color: '#166534' }}>kg</span>
          </div>
          <div style={{ fontSize: '0.78rem', color: '#166534', marginTop: '4px', fontWeight: '600' }}>
            Ready for Processing / Dispatch
          </div>
        </div>
      </div>

      {/* Search & Filter Toolbar */}
      <div style={{
        background: '#ffffff',
        border: '1px solid #e2e8f0',
        borderRadius: '14px',
        padding: '16px 20px',
        marginBottom: '20px',
        display: 'flex',
        flexWrap: 'wrap',
        gap: '16px',
        alignItems: 'center',
        justifyContent: 'space-between'
      }}>
        {/* Search Input */}
        <div style={{ flex: '1', minWidth: '280px', position: 'relative' }}>
          <Search size={18} style={{ position: 'absolute', left: '14px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
          <input
            type="text"
            data-testid="sfg-store-search"
            placeholder="Search by Job Name, Job Code, Order ID, Client, Batch Barcode, Substrate..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            style={{
              width: '100%',
              paddingLeft: '42px',
              paddingRight: '16px',
              paddingTop: '10px',
              paddingBottom: '10px',
              borderRadius: '8px',
              border: '1px solid #cbd5e1',
              fontSize: '0.88rem',
              outline: 'none'
            }}
          />
        </div>

        {/* Filters */}
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: '180px' }}>
            <Filter size={16} color="#64748b" />
            <SearchableSelect
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              style={{ minWidth: '160px' }}
            >
              <option value="all">All Statuses</option>
              <option value="In Stock (WIP)">In Stock (WIP)</option>
              <option value="Ready for Dispatch">Ready for Dispatch (FG)</option>
              <option value="Partially Consumed">Partially Consumed</option>
              <option value="Partially Dispatched">Partially Dispatched (FG)</option>
              <option value="Dispatched">Dispatched (FG)</option>
              <option value="Fully Consumed">Fully Consumed</option>
            </SearchableSelect>
          </div>

          <div style={{ minWidth: '220px' }}>
            <SearchableSelect
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value)}
              placeholder="All Stock Types..."
              style={{ minWidth: '220px' }}
            >
              <option value="all">All Stock Types (SFG & FG)</option>
              <optgroup label="Semi-Finished Goods (SFG)">
                <option value="Printed Rolls">Printed Rolls (SFG)</option>
                <option value="Laminated / Processed Rolls">Laminated / Processed Rolls</option>
                <option value="Laminated Rolls (First Pass) for Roll Form">Laminated Rolls (First Pass) - Roll</option>
                <option value="Laminated Rolls (First Pass) for Pouch Form">Laminated Rolls (First Pass) - Pouch</option>
                <option value="Laminated Rolls (Second Pass) for Pouch Form">Laminated Rolls (Second Pass) - Pouch</option>
              </optgroup>
              <optgroup label="Finished Goods (FG)">
                <option value="Slit Finished Reels">Slit Finished Reels (FG)</option>
                <option value="Finished Pouches">Finished Pouches (FG)</option>
                <option value="Finished Goods">Finished Goods (FG)</option>
              </optgroup>
            </SearchableSelect>
          </div>
        </div>
      </div>

      {/* SFG & FG Grouped Inventory View */}
      <div style={{
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: '14px',
        padding: '0 4px'
      }}>
        <div style={{ fontSize: '0.92rem', fontWeight: '700', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '8px' }}>
          <Layers size={18} color="#2563eb" />
          Job Order Groups ({groupedOrders.length} {groupedOrders.length === 1 ? 'Order' : 'Orders'}, {filteredItems.length} Total Rolls/Batches)
        </div>
        {groupedOrders.length > 0 && (
          <div style={{ display: 'flex', gap: '8px' }}>
            <button
              type="button"
              onClick={expandAllOrders}
              style={{
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                color: '#334155',
                borderRadius: '8px',
                padding: '6px 14px',
                fontSize: '0.8rem',
                fontWeight: '600',
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                transition: 'all 0.15s ease'
              }}
            >
              Expand All
            </button>
            <button
              type="button"
              onClick={collapseAllOrders}
              style={{
                background: '#ffffff',
                border: '1px solid #cbd5e1',
                color: '#334155',
                borderRadius: '8px',
                padding: '6px 14px',
                fontSize: '0.8rem',
                fontWeight: '600',
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(0,0,0,0.05)',
                transition: 'all 0.15s ease'
              }}
            >
              Collapse All
            </button>
          </div>
        )}
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: '16px', marginBottom: '24px' }}>
        {paginatedGroups.length === 0 ? (
          <div style={{
            background: '#ffffff',
            border: '1px solid #e2e8f0',
            borderRadius: '14px',
            padding: '48px',
            textAlign: 'center',
            color: '#94a3b8'
          }}>
            <Layers size={36} style={{ margin: '0 auto 12px', display: 'block', opacity: 0.5 }} />
            <div style={{ fontSize: '1rem', fontWeight: '600', color: '#475569' }}>No SFG or FG inventory batches found</div>
            <div style={{ fontSize: '0.82rem', marginTop: '4px' }}>Click "+ Add SFG Batch" or "+ Add FG Batch" to record stock job-wise & order-wise.</div>
          </div>
        ) : (
          paginatedGroups.map((group) => {
            const expanded = isOrderExpanded(group.orderKey);

            return (
              <div
                key={group.orderKey}
                data-testid="sfg-order-group"
                style={{
                  background: '#ffffff',
                  border: expanded ? '1px solid #93c5fd' : '1px solid #e2e8f0',
                  borderRadius: '14px',
                  overflow: 'hidden',
                  boxShadow: expanded ? '0 4px 12px -2px rgba(37, 99, 235, 0.08)' : '0 2px 4px rgba(0, 0, 0, 0.02)',
                  transition: 'all 0.2s ease'
                }}
              >
                {/* Collapsible Header */}
                <div
                  onClick={() => toggleOrderExpand(group.orderKey)}
                  style={{
                    background: expanded ? 'linear-gradient(90deg, #eff6ff 0%, #f8fafc 100%)' : '#f8fafc',
                    padding: '16px 20px',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: '12px 16px',
                    cursor: 'pointer',
                    userSelect: 'none',
                    borderBottom: expanded ? '1px solid #cbd5e1' : 'none',
                    transition: 'background 0.15s ease'
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap', flex: 1 }}>
                    <div style={{
                      width: '32px',
                      height: '32px',
                      borderRadius: '8px',
                      background: expanded ? '#dbeafe' : '#e2e8f0',
                      color: expanded ? '#1d4ed8' : '#64748b',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      transition: 'all 0.2s ease'
                    }}>
                      {expanded ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                    </div>

                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                        <span style={{
                          fontFamily: 'monospace',
                          fontWeight: '800',
                          fontSize: '0.88rem',
                          background: '#1e293b',
                          color: '#60a5fa',
                          padding: '3px 10px',
                          borderRadius: '6px'
                        }}>
                          {group.orderId ? `Order #${group.orderId}` : `Job Ref: ${group.orderKey}`}
                        </span>
                        {group.orderDeleted && (
                          <span data-testid="sfg-order-deleted" style={{ fontSize: '0.75rem', fontWeight: 800, color: '#9a3412', background: '#ffedd5', border: '1px solid #fdba74', padding: '3px 8px', borderRadius: '6px' }}>
                            Order deleted
                          </span>
                        )}

                        {group.orderQty && (
                          <span style={{
                            fontSize: '0.78rem',
                            fontWeight: '700',
                            color: '#047857',
                            background: '#d1fae5',
                            border: '1px solid #a7f3d0',
                            padding: '3px 9px',
                            borderRadius: '6px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            Order Qty: {group.orderQty} {group.orderQtyUnit && !String(group.orderQty).toLowerCase().includes(String(group.orderQtyUnit).toLowerCase()) ? group.orderQtyUnit : ''}
                          </span>
                        )}

                        {group.orderDate && (
                          <span style={{
                            fontSize: '0.78rem',
                            fontWeight: '600',
                            color: '#0284c7',
                            background: '#e0f2fe',
                            border: '1px solid #bae6fd',
                            padding: '3px 9px',
                            borderRadius: '6px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px'
                          }}>
                            <Clock size={12} /> Date: {group.orderDate}
                          </span>
                        )}

                        <h3 style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                          {group.jobName}
                        </h3>

                        {group.jobCode && group.jobCode !== group.orderId && (
                          <span style={{ fontSize: '0.76rem', color: '#475569', background: '#e2e8f0', padding: '2px 8px', borderRadius: '4px', fontWeight: '600' }}>
                            {group.jobCode}
                          </span>
                        )}
                      </div>

                      <div style={{ fontSize: '0.82rem', color: '#64748b', marginTop: '4px', display: 'flex', gap: '16px', flexWrap: 'wrap', alignItems: 'center' }}>
                        <span>Client: <strong style={{ color: '#1e293b' }}>{displayPartyName(group.clientName)}</strong></span>
                        <span>Substrate: <strong style={{ color: '#1e293b' }}>{group.filmType} ({group.micron}µm × {group.widthMm}mm)</strong></span>
                        {group.orderQty && (
                          <span>Order Qty: <strong style={{ color: '#047857' }}>{group.orderQty} {group.orderQtyUnit && !String(group.orderQty).toLowerCase().includes(String(group.orderQtyUnit).toLowerCase()) ? group.orderQtyUnit : ''}</strong></span>
                        )}
                        {group.orderDate && (
                          <span>Order Date: <strong style={{ color: '#0284c7' }}>{group.orderDate}</strong></span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Summary Badges on Header */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
                    <div style={{
                      background: '#f1f5f9',
                      border: '1px solid #cbd5e1',
                      borderRadius: '8px',
                      padding: '6px 12px',
                      fontSize: '0.82rem',
                      fontWeight: '700',
                      color: '#475569',
                      whiteSpace: 'nowrap'
                    }}>
                      📦 {group.items.length} {group.items.length === 1 ? 'Roll / Batch' : 'Rolls / Batches'}
                    </div>

                    <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                      <div style={{ fontSize: '0.74rem', color: '#64748b', fontWeight: '600' }}>INITIAL / CONSUMED</div>
                      <div style={{ fontSize: '0.86rem', fontWeight: '700', color: '#334155' }}>
                        {group.totalNetKg.toFixed(2)} kg / <span style={{ color: group.consumedKg > 0 ? '#c2410c' : '#64748b' }}>{group.consumedKg.toFixed(2)} kg</span>
                      </div>
                    </div>

                    <div style={{
                      background: group.availableKg > 0 ? '#f0fdf4' : '#f8fafc',
                      border: group.availableKg > 0 ? '1px solid #bbf7d0' : '1px solid #cbd5e1',
                      borderRadius: '10px',
                      padding: '6px 14px',
                      textAlign: 'right',
                      whiteSpace: 'nowrap'
                    }}>
                      <div style={{ fontSize: '0.72rem', color: group.availableKg > 0 ? '#166534' : '#64748b', fontWeight: '700' }}>AVAILABLE BALANCE</div>
                      <div style={{ fontSize: '1.05rem', fontWeight: '900', color: group.availableKg > 0 ? '#15803d' : '#64748b' }}>
                        {group.availableKg.toFixed(2)} kg
                      </div>
                    </div>
                  </div>
                </div>

                {/* Collapsible Content Body */}
                {expanded && (
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', minWidth: 1088, borderCollapse: 'separate', borderSpacing: 0, textAlign: 'left', fontSize: '0.84rem', tableLayout: 'fixed' }}>
                      <colgroup>
                        <col style={{ width: 188 }} />
                        <col style={{ width: 150 }} />
                        <col style={{ width: 84 }} />
                        <col style={{ width: 104 }} />
                        <col style={{ width: 72 }} />
                        <col style={{ width: 72 }} />
                        <col style={{ width: 82 }} />
                        <col style={{ width: 100 }} />
                        <col style={{ width: 104 }} />
                        <col style={{ width: 132 }} />
                      </colgroup>
                      <thead>
                        <tr style={{ background: '#f8fafc', color: '#64748b', fontSize: '0.68rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                          {[
                            ['Barcode', 'SFG / FG Barcode', 'left'],
                            ['Title', 'Roll / Batch Code & Title', 'left'],
                            ['Substrate', 'Substrate & Size', 'left'],
                            ['Type', 'Stock Type', 'left'],
                            ['Initial', 'Initial Net (kg)', 'right'],
                            ['Consumed', 'Consumed (kg)', 'right'],
                            ['Balance', 'Available Balance (kg)', 'right'],
                            ['Bay', 'Storage bay', 'left'],
                            ['Status', 'Status', 'left']
                          ].map(([label, hint, align]) => (
                            <th key={label} title={hint} scope="col" style={{ padding: '10px 12px', textAlign: align, fontWeight: 700, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0', background: '#f8fafc' }}>
                              {label}
                            </th>
                          ))}
                          <th scope="col" title="Actions" style={{ ...sfgStickyCell, padding: '10px 8px', textAlign: 'center', fontWeight: 700, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0', background: '#f8fafc', zIndex: 3 }}>
                            Actions
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {group.items.map((item) => {
                          const net = Number(item.totalNetKg) || 0;
                          const consumed = Number(item.consumedKg) || 0;
                          const available = item.availableKg !== undefined ? Number(item.availableKg) : Math.max(0, net - consumed);

                          let statusBg = '#eff6ff';
                          let statusColor = '#1d4ed8';
                          let statusBorder = '#bfdbfe';

                          if (item.status === 'Dispatched') {
                            statusBg = '#ecfdf5';
                            statusColor = '#047857';
                            statusBorder = '#a7f3d0';
                          } else if (item.status === 'Partially Dispatched') {
                            statusBg = '#f0fdf4';
                            statusColor = '#15803d';
                            statusBorder = '#86efac';
                          } else if (item.status === 'Ready for Dispatch') {
                            statusBg = '#f0fdf4';
                            statusColor = '#059669';
                            statusBorder = '#6ee7b7';
                          } else if (item.status === 'Partially Consumed') {
                            statusBg = '#fff7ed';
                            statusColor = '#c2410c';
                            statusBorder = '#fed7aa';
                          } else if (item.status === 'Fully Consumed' || available <= 0) {
                            statusBg = '#f1f5f9';
                            statusColor = '#64748b';
                            statusBorder = '#cbd5e1';
                          }

                          const isFgType = isFinishedGoodsStock(item);

                          const hasRunRolls = (Array.isArray(item.childRolls) && item.childRolls.length > 0)
                            || (Array.isArray(item.runBalanceRolls) && item.runBalanceRolls.length > 0);
                          const bayLabel = item.storageBay || item.location || 'Bay A';

                          return (
                            <React.Fragment key={item.id || item.sfgBatchCode}>
                            <tr data-testid="sfg-order-roll" style={{ borderBottom: hasRunRolls ? 'none' : '1px solid #f1f5f9' }}>
                              
                              {/* Barcode */}
                              <td style={{ padding: '10px 8px', minWidth: 0, verticalAlign: 'middle' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', gap: 4, minWidth: 0 }}>
                                  <span
                                    title={item.sfgBatchCode}
                                    style={{
                                      fontFamily: SFG_MONO,
                                      fontWeight: 800,
                                      color: '#0f172a',
                                      fontSize: '0.78rem',
                                      background: '#f8fafc',
                                      padding: '3px 6px',
                                      borderRadius: 5,
                                      border: '1px solid #e2e8f0',
                                      whiteSpace: 'nowrap',
                                      overflow: 'hidden',
                                      textOverflow: 'ellipsis',
                                      maxWidth: '100%',
                                      display: 'inline-block'
                                    }}
                                  >
                                    {item.sfgBatchCode}
                                  </span>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                                    <SfgCopyButton value={item.sfgBatchCode} />
                                    <button
                                      type="button"
                                      data-testid="sfg-print-tag"
                                      title="Print Tag"
                                      aria-label="Print Tag"
                                      onClick={(e) => { e.stopPropagation(); setSelectedRollForBarcodeModal(prepareStoreStickerRoll(item, inventoryRolls)); }}
                                      style={sfgTagButtonStyle}
                                    >
                                      <QrCode size={13} />
                                    </button>
                                  </div>
                                </div>
                              </td>

                              {/* Roll / Batch Code & Title */}
                              <td style={{ padding: '10px 8px', minWidth: 0, verticalAlign: 'middle' }}>
                                <div
                                  title={item.jobName || 'Untitled Item'}
                                  style={{
                                    fontWeight: 700,
                                    color: '#0f172a',
                                    fontSize: '0.84rem',
                                    lineHeight: 1.35,
                                    display: '-webkit-box',
                                    WebkitLineClamp: 2,
                                    WebkitBoxOrient: 'vertical',
                                    overflow: 'hidden'
                                  }}
                                >
                                  {item.jobName || 'Untitled Item'}
                                </div>
                                {item.jobCode && item.jobCode !== 'N/A' && (
                                  <div title={item.jobCode} style={{ marginTop: 3, fontFamily: SFG_MONO, fontSize: '0.7rem', fontWeight: 600, color: '#64748b', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                    {item.jobCode}
                                  </div>
                                )}
                              </td>

                              {/* Substrate & Size */}
                              <td style={{ padding: '10px 8px', verticalAlign: 'middle' }}>
                                <div style={{ color: '#0f172a', fontWeight: '700', fontSize: '0.82rem' }}>
                                  {item.filmType || 'Film Substrate'}
                                </div>
                                <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '600', marginTop: 2, lineHeight: 1.35 }}>
                                  {item.micron ? `${item.micron} Mic` : '12 Mic'}
                                  <span style={{ color: '#cbd5e1' }}> · </span>
                                  {item.widthMm ? `${item.widthMm} mm` : '460 mm'}
                                </div>
                              </td>

                              {/* SFG / FG Type */}
                              <td style={{ padding: '10px 8px', verticalAlign: 'middle', minWidth: 0 }}>
                                <span
                                  title={item.sfgType || (isFgType ? 'Finished Goods' : 'Printed Rolls')}
                                  style={{
                                    fontSize: '0.7rem',
                                    fontWeight: '800',
                                    padding: '3px 7px',
                                    borderRadius: '6px',
                                    background: isFgType ? '#ecfdf5' : '#f5f3ff',
                                    color: isFgType ? '#047857' : '#6d28d9',
                                    border: `1px solid ${isFgType ? '#a7f3d0' : '#ddd6fe'}`,
                                    whiteSpace: 'nowrap',
                                    overflow: 'hidden',
                                    textOverflow: 'ellipsis',
                                    maxWidth: '100%',
                                    display: 'inline-block',
                                    verticalAlign: 'middle',
                                    boxSizing: 'border-box'
                                  }}
                                >
                                  {item.sfgType || (isFgType ? 'Finished Goods' : 'Printed Rolls')}
                                </span>
                              </td>

                              {/* Initial Net Weight */}
                              <td style={{ padding: '10px 6px', textAlign: 'right', fontWeight: '600', color: '#334155', whiteSpace: 'nowrap', verticalAlign: 'middle', fontVariantNumeric: 'tabular-nums', fontSize: '0.8rem' }}>
                                {net.toFixed(2)} kg
                              </td>

                              {/* Consumed / Dispatched Weight */}
                              <td style={{ padding: '10px 6px', textAlign: 'right', fontWeight: '700', whiteSpace: 'nowrap', verticalAlign: 'middle', fontVariantNumeric: 'tabular-nums', fontSize: '0.8rem' }}>
                                <div style={{ color: consumed > 0 ? '#c2410c' : '#94a3b8' }}>
                                  {consumed.toFixed(2)} kg
                                </div>
                                {Number(item.dispatchedKg || 0) > 0 && (
                                  <div style={{ fontSize: '0.72rem', color: '#047857', fontWeight: '800', marginTop: '2px' }}>
                                    🚚 {Number(item.dispatchedKg).toFixed(2)} kg disp.
                                  </div>
                                )}
                              </td>

                              {/* Available Balance */}
                              <td style={{ padding: '10px 6px', textAlign: 'right', verticalAlign: 'middle' }}>
                                <span style={{
                                  fontSize: '0.82rem',
                                  fontWeight: '800',
                                  fontVariantNumeric: 'tabular-nums',
                                  color: item.status === 'Dispatched' ? '#047857' : (available > 0 ? '#15803d' : '#94a3b8'),
                                  background: item.status === 'Dispatched' ? '#ecfdf5' : (available > 0 ? '#f0fdf4' : '#f8fafc'),
                                  padding: '3px 8px',
                                  borderRadius: '6px',
                                  border: item.status === 'Dispatched' ? '1px solid #a7f3d0' : (available > 0 ? '1px solid #bbf7d0' : '1px solid #e2e8f0'),
                                  display: 'inline-block',
                                  whiteSpace: 'nowrap'
                                }}>
                                  {item.status === 'Dispatched' ? '0.00 kg (Dispatched)' : `${available.toFixed(2)} kg`}
                                </span>
                                {Number(item.balanceKeptKg) > 0 && (
                                  <div style={{ fontSize: '0.68rem', color: '#166534', fontWeight: '800', marginTop: '4px', whiteSpace: 'normal' }}>
                                    Kept {Number(item.balanceKeptKg).toFixed(2)} kg · {item.balanceReason || 'in stock'}
                                  </div>
                                )}
                                {Number(item.balanceQcHoldKg) > 0 && (
                                  <div style={{ fontSize: '0.68rem', color: '#991b1b', fontWeight: '800', marginTop: '4px', whiteSpace: 'normal' }}>
                                    QC Hold {Number(item.balanceQcHoldKg).toFixed(2)} kg
                                  </div>
                                )}
                              </td>

                              {/* Storage Bay */}
                              <td style={{ padding: '10px 8px', verticalAlign: 'middle', minWidth: 0 }}>
                                <div title={bayLabel} style={{ color: '#475569', fontSize: '0.74rem', fontWeight: '600', lineHeight: 1.35, display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                                  {bayLabel}
                                </div>
                              </td>

                              {/* Status Badge */}
                              <td style={{ padding: '10px 8px', verticalAlign: 'middle', overflow: 'hidden' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                                  <span style={{
                                    padding: '2px 8px',
                                    borderRadius: '12px',
                                    fontSize: '0.7rem',
                                    fontWeight: '800',
                                    background: statusBg,
                                    color: statusColor,
                                    border: `1px solid ${statusBorder}`,
                                    lineHeight: 1.3,
                                    maxWidth: '100%',
                                    display: 'inline-block'
                                  }}>
                                    {item.status || 'In Stock (WIP)'}
                                  </span>
                                  {openingBalanceStoreLabel(item) && (
                                    <span data-testid="sfg-opening-balance-badge" style={{ background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d', fontSize: '0.66rem', fontWeight: '800', padding: '2px 6px', borderRadius: '4px' }}>
                                      {openingBalanceStoreLabel(item)}
                                    </span>
                                  )}
                                  {orderClosedStockLabel((orders || []).find((order) => String(order.id) === String(item.orderId))) && (
                                    <span style={{ background: '#fff7ed', color: '#9a3412', border: '1px solid #fdba74', fontSize: '0.66rem', fontWeight: '800', padding: '2px 6px', borderRadius: '4px' }}>
                                      Order closed
                                    </span>
                                  )}

                                  {(() => {
                                    const catName = isFgType ? "Finished Goods (FG)" : "Semi-Finished Goods (SFG)";
                                    const fifo = fifoAgeForBarcode(item);
                                    const threshold = getCategoryAgeingThreshold(catName, ageingSettings);
                                    const isOverAged = openBarcodeIsOverAged(fifo, catName, ageingSettings);
                                    const fifoLabel = formatFifoAgeLabel(fifo);
                                    const earlierSlices = fifo.display?.frozen && fifo.consumed.length > 1
                                      ? fifo.consumed.slice(0, -1)
                                      : (fifo.balanceQty > 0 ? fifo.consumed : []);

                                    return (
                                      <>
                                        {fifoLabel && (
                                          <span data-testid="sfg-fifo-age" style={{ background: fifo.display?.frozen ? '#f8fafc' : '#f0f9ff', color: fifo.display?.frozen ? '#475569' : '#0369a1', border: `1px solid ${fifo.display?.frozen ? '#cbd5e1' : '#bae6fd'}`, fontSize: '0.66rem', fontWeight: '700', padding: '2px 6px', borderRadius: '4px', lineHeight: 1.3, whiteSpace: 'nowrap', display: 'inline-block' }}>
                                            📜 {fifoLabel}
                                          </span>
                                        )}
                                        {earlierSlices.map((slice) => (
                                          <span key={slice.id || slice.consumedAt?.toISOString()} data-testid="sfg-fifo-consumed" style={{ background: '#fff7ed', color: '#9a3412', border: '1px solid #fed7aa', fontSize: '0.64rem', fontWeight: '700', padding: '2px 6px', borderRadius: '4px', lineHeight: 1.3, display: 'inline-block' }}>
                                            {formatConsumedFifoLabel(slice)}
                                          </span>
                                        ))}
                                        {isOverAged && (
                                          <span style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fca5a5', fontSize: '0.66rem', fontWeight: '800', padding: '2px 6px', borderRadius: '4px', lineHeight: 1.3, maxWidth: '100%', display: 'inline-block' }}>
                                            ⚠️ OVER-AGED ({fifo.display.ageDays}d &gt; {threshold}d)
                                          </span>
                                        )}
                                      </>
                                    );
                                  })()}
                                </div>
                              </td>

                              {/* Actions */}
                              <td style={{ ...sfgStickyCell, padding: '8px', textAlign: 'center', verticalAlign: 'middle', borderBottom: hasRunRolls ? 'none' : '1px solid #f1f5f9' }}>
                                <div style={{ display: 'flex', gap: '4px', justifyContent: 'center', flexWrap: 'nowrap' }}>
                                  {storeUi.canConsume && (
                                  <button
                                    type="button"
                                    data-testid="sfg-consume"
                                    onClick={(e) => { e.stopPropagation(); handleOpenConsumeModal(item); }}
                                    disabled={available <= 0}
                                    style={{
                                      background: available > 0 ? 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)' : '#e2e8f0',
                                      color: available > 0 ? '#ffffff' : '#94a3b8',
                                      border: 'none',
                                      borderRadius: '8px',
                                      padding: '6px 10px',
                                      fontSize: '0.76rem',
                                      fontWeight: '700',
                                      cursor: available > 0 ? 'pointer' : 'not-allowed',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px',
                                      whiteSpace: 'nowrap',
                                      boxShadow: available > 0 ? '0 2px 4px rgba(37, 99, 235, 0.2)' : 'none',
                                      transition: 'all 0.15s ease'
                                    }}
                                  >
                                    <Zap size={13} /> Consume
                                  </button>
                                  )}

                                  {Array.isArray(item.consumptionHistory) && item.consumptionHistory.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setViewHistoryItem(item); }}
                                      title="View Stock Consumption Log History"
                                      aria-label="View Stock Consumption Log History"
                                      style={{
                                        background: '#f1f5f9',
                                        color: '#475569',
                                        border: '1px solid #cbd5e1',
                                        borderRadius: '8px',
                                        padding: '6px 8px',
                                        fontSize: '0.78rem',
                                        cursor: 'pointer',
                                        display: 'inline-flex',
                                        alignItems: 'center'
                                      }}
                                    >
                                      <HistoryIcon size={13} />
                                    </button>
                                  )}
                                </div>
                              </td>

                            </tr>
                            {hasRunRolls && (
                              <tr>
                                <td colSpan={10} style={{ padding: '0 12px 10px 16px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0' }}>
                                  <div data-testid="sfg-run-output" style={{ display: 'flex', flexDirection: 'column', gap: 4, marginLeft: 2, padding: '6px 0 2px 12px', borderLeft: '2px solid #cbd5e1' }}>
                                    {Array.isArray(item.childRolls) && item.childRolls.length > 0 && (
                                      <div style={{ fontSize: '0.64rem', fontWeight: 800, letterSpacing: '0.05em', textTransform: 'uppercase', color: '#64748b' }}>Output rolls</div>
                                    )}
                                    {Array.isArray(item.childRolls) && item.childRolls.map((roll) => (
                                      <SfgRollLine
                                        key={roll.barcodeId || roll.rollNo}
                                        roll={roll}
                                        kind="child"
                                        onPrint={(child) => {
                                          setSelectedRollForBarcodeModal(labelRoll(prepareStoreStickerRoll(child, inventoryRolls), {
                                            jobName: item.jobName,
                                            jobCode: item.jobCode,
                                            orderId: item.orderId,
                                            clientName: item.clientName,
                                            filmType: item.filmType,
                                            micron: item.micron,
                                            widthMm: item.widthMm
                                          }));
                                        }}
                                      />
                                    ))}
                                    {Array.isArray(item.runBalanceRolls) && item.runBalanceRolls.map((roll) => (
                                      <SfgRollLine
                                        key={roll.barcodeId}
                                        roll={roll}
                                        kind="balance"
                                        onPrint={(balanceRoll) => {
                                          setSelectedRollForBarcodeModal(labelRoll(prepareStoreStickerRoll({ ...balanceRoll, rollType: 'RAW_MATERIAL' }, inventoryRolls), {
                                            jobName: item.jobName,
                                            jobCode: item.jobCode,
                                            orderId: item.orderId,
                                            clientName: item.clientName,
                                            filmType: balanceRoll.filmType || item.filmType,
                                            micron: balanceRoll.micron ?? item.micron,
                                            widthMm: balanceRoll.widthMm ?? item.widthMm,
                                            inventoryRolls,
                                            inventory
                                          }));
                                        }}
                                      />
                                    ))}
                                  </div>
                                </td>
                              </tr>
                            )}
                            </React.Fragment>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {/* Pagination Footer — counts the filtered order groups, including an empty search. */}
      <div
        data-testid="sfg-store-pagination"
        style={{
          background: '#ffffff',
          border: '1px solid #e2e8f0',
          borderRadius: '14px',
          padding: '16px 20px',
          marginBottom: '24px'
        }}
      >
        <TablePagination pagination={groupPagination} />
      </div>
      </>
      )}

      {/* ==================================================================== */}
      {/* VIEW 2: QC HOLD STORE SECTION                                        */}
      {/* ==================================================================== */}
      {activeStoreTab === 'qchold' && (
        <div>
          {/* QC Hold KPIs */}
          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
            gap: '16px',
            marginBottom: '24px'
          }}>
            <div style={{ background: '#fff', border: '1px solid #fca5a5', borderRadius: '14px', padding: '18px', boxShadow: '0 2px 4px rgba(0,0,0,0.02)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#991b1b', fontSize: '0.85rem', fontWeight: '700' }}>
                <span>Active Quarantine Hold Batches</span>
                <ShieldAlert size={18} color="#dc2626" />
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: '900', color: '#7f1d1d', marginTop: '8px' }}>
                {qcHoldItems.length} <span style={{ fontSize: '0.88rem', color: '#991b1b', fontWeight: '600' }}>Batches</span>
              </div>
            </div>

            <div style={{ background: '#fff5f5', border: '1px solid #fca5a5', borderRadius: '14px', padding: '18px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#991b1b', fontSize: '0.85rem', fontWeight: '700' }}>
                <span>Total Pending Hold Weight</span>
                <Scale size={18} color="#dc2626" />
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: '900', color: '#991b1b', marginTop: '8px' }}>
                {qcHoldItems.reduce((acc, item) => acc + Number(item.remainingHoldKg || 0), 0).toFixed(2)} <span style={{ fontSize: '0.88rem', color: '#991b1b' }}>kg</span>
              </div>
            </div>

            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '14px', padding: '18px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#047857', fontSize: '0.85rem', fontWeight: '700' }}>
                <span>Approved & Released</span>
                <CheckCircle size={18} color="#059669" />
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: '900', color: '#047857', marginTop: '8px' }}>
                {qcHoldItems.reduce((acc, item) => acc + Number(item.approvedKg || 0), 0).toFixed(2)} <span style={{ fontSize: '0.88rem', color: '#047857' }}>kg</span>
              </div>
            </div>

            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '14px', padding: '18px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', color: '#475569', fontSize: '0.85rem', fontWeight: '700' }}>
                <span>Scrapped from Hold</span>
                <Trash2 size={18} color="#64748b" />
              </div>
              <div style={{ fontSize: '1.75rem', fontWeight: '900', color: '#334155', marginTop: '8px' }}>
                {qcHoldItems.reduce((acc, item) => acc + Number(item.scrappedKg || 0), 0).toFixed(2)} <span style={{ fontSize: '0.88rem', color: '#475569' }}>kg</span>
              </div>
            </div>
          </div>

          {/* QC Hold Table */}
          <div style={{ background: '#fff', border: '1px solid #fca5a5', borderRadius: '14px', overflow: 'hidden', boxShadow: '0 4px 12px rgba(220,38,38,0.06)' }}>
            <div style={{ background: 'linear-gradient(90deg, #fef2f2 0%, #fff 100%)', padding: '16px 20px', borderBottom: '1px solid #fca5a5', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <ShieldAlert size={20} color="#dc2626" />
                <h3 style={{ fontSize: '1.05rem', fontWeight: '800', color: '#7f1d1d', margin: 0 }}>
                  QC Hold Store — Quarantine Items ({qcHoldItems.length})
                </h3>
              </div>
              <span style={{ fontSize: '0.78rem', color: '#991b1b', background: '#fee2e2', padding: '4px 10px', borderRadius: '6px', fontWeight: '700', border: '1px solid #fca5a5' }}>
                🚨 EXPLICIT 'QC HOLD MATERIAL' STICKERS APPLIED
              </span>
            </div>

            {qcHoldItems.length === 0 ? (
              <div style={{ padding: '48px', textAlign: 'center', color: '#94a3b8' }}>
                <ShieldCheck size={40} style={{ margin: '0 auto 12px', display: 'block', color: '#10b981' }} />
                <div style={{ fontSize: '1.05rem', fontWeight: '700', color: '#334155' }}>No active materials in QC Hold Quarantine</div>
                <div style={{ fontSize: '0.85rem', color: '#64748b', marginTop: '4px' }}>
                  When consuming SFG or FG goods, select "QC Hold Store" in Target Process / Stage to send items here.
                </div>
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.88rem' }}>
                  <thead>
                    <tr style={{ background: '#fff5f5', borderBottom: '1px solid #fca5a5', color: '#7f1d1d', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      <th style={{ padding: '12px 16px' }}>QC Tag / Barcode</th>
                      <th style={{ padding: '12px 16px' }}>Job Name & Order</th>
                      <th style={{ padding: '12px 16px' }}>Substrate & Size</th>
                      <th style={{ padding: '12px 16px', textAlign: 'right' }}>Total Hold (kg)</th>
                      <th style={{ padding: '12px 16px', textAlign: 'right' }}>Pending Hold (kg)</th>
                      <th style={{ padding: '12px 16px' }}>Rolls / Weights</th>
                      <th style={{ padding: '12px 16px' }}>Hold Reason</th>
                      <th style={{ padding: '12px 16px' }}>Inspector & Date</th>
                      <th style={{ padding: '12px 16px', textAlign: 'center' }}>QC Action Options</th>
                    </tr>
                  </thead>
                  <tbody>
                    {qcHoldItems.map((item) => (
                      <tr key={item.id} style={{ borderBottom: '1px solid #fee2e2' }}>
                        
                        {/* Tag Barcode */}
                        <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                          <div style={{ fontFamily: 'monospace', fontWeight: '900', color: '#991b1b', background: '#fee2e2', padding: '3px 8px', borderRadius: '5px', border: '1px solid #fca5a5', display: 'inline-block' }}>
                            {item.barcodeId}
                          </div>
                          <div style={{ marginTop: '4px' }}>
                            <button
                              type="button"
                              onClick={() => setSelectedRollForBarcodeModal(item)}
                              style={{ background: 'none', border: 'none', color: '#dc2626', fontSize: '0.74rem', fontWeight: '800', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '3px', padding: 0 }}
                            >
                              <QrCode size={12} /> Print Sticker
                            </button>
                          </div>
                        </td>

                        {/* Job & Order */}
                        <td style={{ padding: '12px 16px' }}>
                          <div style={{ fontWeight: '800', color: '#0f172a', fontSize: '0.88rem' }}>{item.jobName}</div>
                          <div style={{ fontSize: '0.76rem', color: '#475569', marginTop: '2px' }}>
                            {item.orderId ? `Order #${item.orderId}` : item.jobCode} | Client: <strong>{displayPartyName(item.clientName)}</strong>
                          </div>
                        </td>

                        {/* Substrate */}
                        <td style={{ padding: '12px 16px', whiteSpace: 'nowrap' }}>
                          <div style={{ fontWeight: '700', color: '#334155', fontSize: '0.84rem' }}>{item.filmType}</div>
                          <div style={{ fontSize: '0.76rem', color: '#64748b' }}>{item.micron}µm × {item.widthMm}mm</div>
                        </td>

                        {/* Total Hold */}
                        <td style={{ padding: '12px 16px', textAlign: 'right', fontWeight: '700', color: '#64748b', whiteSpace: 'nowrap' }}>
                          {item.totalHoldKg.toFixed(2)} kg
                        </td>

                        {/* Pending Hold Balance */}
                        <td style={{ padding: '12px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <span style={{ fontSize: '0.95rem', fontWeight: '900', color: '#991b1b', background: '#fee2e2', padding: '4px 10px', borderRadius: '6px', border: '1px solid #fca5a5', display: 'inline-block' }}>
                            {item.remainingHoldKg.toFixed(2)} kg
                          </span>
                        </td>

                        {/* Rolls */}
                        <td style={{ padding: '12px 16px', fontSize: '0.82rem', color: '#334155' }}>
                          <div style={{ fontWeight: '700' }}>{item.numberOfRolls} Roll(s)</div>
                          {Array.isArray(item.rollWeights) && item.rollWeights.length > 0 && (
                            <div style={{ fontSize: '0.72rem', color: '#64748b' }}>
                              ({item.rollWeights.join(', ')} kg)
                            </div>
                          )}
                        </td>

                        {/* Hold Reason */}
                        <td style={{ padding: '12px 16px', fontSize: '0.82rem', color: '#991b1b', fontWeight: '700', maxWidth: '200px' }}>
                          {item.holdReason}
                        </td>

                        {/* Inspector & Date */}
                        <td style={{ padding: '12px 16px', fontSize: '0.78rem', color: '#475569', whiteSpace: 'nowrap' }}>
                          <div>Inspector: <strong>{item.operatorName}</strong></div>
                          <div style={{ color: '#64748b', marginTop: '2px' }}>Date: {item.date} ({item.shift})</div>
                        </td>

                        {/* Action Options: Approve & Move to Store vs Send to Scrap */}
                        <td style={{ padding: '12px 16px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                          {storeUi.canMove ? (
                          <div style={{ display: 'flex', gap: '8px', justifyContent: 'center' }}>
                            
                            {/* Option 1: Approve & Move to Store */}
                            <button
                              data-testid="sfg-approve-move"
                              type="button"
                              onClick={() => {
                                setSelectedQcItemForApprove(item);
                                setApproveQtyKg(item.remainingHoldKg.toString());
                                setApproveReason('');
                                setApproveFormError('');
                              }}
                              style={{
                                background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)',
                                color: '#ffffff',
                                border: 'none',
                                borderRadius: '8px',
                                padding: '7px 12px',
                                fontSize: '0.78rem',
                                fontWeight: '800',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                boxShadow: '0 2px 6px rgba(16, 185, 129, 0.3)'
                              }}
                            >
                              <ShieldCheck size={14} /> Approve & Move to Store
                            </button>

                            {/* Option 2: Send to Scrap */}
                            <button
                              type="button"
                              onClick={() => {
                                setSelectedQcItemForScrap(item);
                                setScrapQtyKg(item.remainingHoldKg.toString());
                                setDefectCategory('Delamination / Bonding Failure');
                                setScrapReason('');
                                setScrapFormError('');
                              }}
                              style={{
                                background: 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)',
                                color: '#ffffff',
                                border: 'none',
                                borderRadius: '8px',
                                padding: '7px 12px',
                                fontSize: '0.78rem',
                                fontWeight: '800',
                                cursor: 'pointer',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px',
                                boxShadow: '0 2px 6px rgba(239, 68, 68, 0.3)'
                              }}
                            >
                              <Trash2 size={14} /> Send to Scrap
                            </button>

                          </div>
                          ) : (
                            <span data-testid="sfg-hold-view-only" style={{ fontSize: '0.75rem', fontWeight: '800', color: '#92400e' }}>View only</span>
                          )}
                        </td>

                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* VIEW 3: SCRAP STORE SECTION                                          */}
      {/* ==================================================================== */}
      {activeStoreTab === 'scrap' && (
        <ScrapStorePanel
          rows={scrapRows}
          summary={scrapViewSummary}
          totalCount={scrapStoreTotal}
          loading={scrapLoading && !Array.isArray(previewScrapItems)}
          filters={scrapFilters}
          onChange={writeScrapFilters}
          context={scrapContext}
        />
      )}

      {/* ==================================================================== */}
      {/* MODAL: APPROVE & MOVE TO STORE                                       */}
      {/* ==================================================================== */}
      {storeUi.canMove && selectedQcItemForApprove && (
        <div data-modal-root="" data-modal-backdrop="" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '16px'
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '540px',
            boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
            border: '1px solid #e2e8f0',
            overflow: 'hidden'
          }}>
            <div style={{
              background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
              color: '#ffffff',
              padding: '20px 24px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: '800', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <ShieldCheck size={20} /> Approve & Move to Store
                </h3>
                <div style={{ fontSize: '0.8rem', color: '#a7f3d0', marginTop: '2px' }}>
                  Release QC Hold material back to SFG/FG store for production consumption
                </div>
              </div>
              <button
                type="button"
                data-modal-dismiss=""
                onClick={() => setSelectedQcItemForApprove(null)}
                style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '50%', width: '32px', height: '32px', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmApproveMove} style={{ padding: '24px' }}>
              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '14px', marginBottom: '16px', fontSize: '0.85rem' }}>
                <div style={{ fontWeight: '700', color: '#047857' }}>{selectedQcItemForApprove.jobName} ({selectedQcItemForApprove.barcodeId})</div>
                <div style={{ color: '#065f46', marginTop: '2px' }}>
                  Pending Hold Weight: <strong>{Number(selectedQcItemForApprove.remainingHoldKg).toFixed(2)} kg</strong> | Rolls: {selectedQcItemForApprove.numberOfRolls}
                </div>
                <div style={{ color: '#047857', fontSize: '0.78rem', marginTop: '4px' }}>
                  Initial Hold Reason: <em>{selectedQcItemForApprove.holdReason}</em>
                </div>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#0f172a', marginBottom: '6px' }}>
                  Quantity to Approve & Move to Store (kg) <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={selectedQcItemForApprove.remainingHoldKg}
                    value={approveQtyKg}
                    onChange={(e) => setApproveQtyKg(e.target.value)}
                    placeholder={`Max ${selectedQcItemForApprove.remainingHoldKg} kg`}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: '8px',
                      border: '2px solid #10b981',
                      fontSize: '1rem',
                      fontWeight: '800',
                      outline: 'none'
                    }}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setApproveQtyKg(selectedQcItemForApprove.remainingHoldKg.toString())}
                    style={{
                      padding: '10px 14px',
                      background: '#d1fae5',
                      color: '#047857',
                      border: '1px solid #a7f3d0',
                      borderRadius: '8px',
                      fontWeight: '700',
                      fontSize: '0.8rem',
                      cursor: 'pointer'
                    }}
                  >
                    Select All ({selectedQcItemForApprove.remainingHoldKg} kg)
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#0f172a', marginBottom: '6px' }}>
                  Approval Reason / Release Justification <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <textarea
                  rows="3"
                  value={approveReason}
                  onChange={(e) => setApproveReason(e.target.value)}
                  placeholder="Mention why this material is cleared (e.g. Visual re-inspection passed, Client approval obtained, Minor defect within tolerance)..."
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.88rem',
                    fontFamily: 'inherit'
                  }}
                  required
                />
              </div>

              {approveFormError && (
                <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', padding: '10px', borderRadius: '8px', fontSize: '0.84rem', marginBottom: '16px' }}>
                  ⚠️ {approveFormError}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  onClick={() => setSelectedQcItemForApprove(null)}
                  style={{ padding: '9px 16px', background: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px', fontSize: '0.88rem', color: '#475569', fontWeight: '600', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ padding: '9px 20px', background: 'linear-gradient(135deg, #10b981 0%, #059669 100%)', border: 'none', borderRadius: '8px', fontSize: '0.88rem', color: '#fff', fontWeight: '800', cursor: 'pointer', boxShadow: '0 4px 12px rgba(16,185,129,0.3)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <Check size={18} /> Confirm Approval & Move to Store
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL: SEND TO SCRAP                                                 */}
      {/* ==================================================================== */}
      {storeUi.canScrap && selectedQcItemForScrap && (
        <div data-modal-root="" data-modal-backdrop="" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 1000,
          padding: '16px'
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '540px',
            boxShadow: '0 25px 50px -12px rgba(0,0,0,0.25)',
            border: '1px solid #e2e8f0',
            overflow: 'hidden'
          }}>
            <div style={{
              background: 'linear-gradient(135deg, #dc2626 0%, #991b1b 100%)',
              color: '#ffffff',
              padding: '20px 24px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: '800', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Trash2 size={20} /> Send to Scrap Store
                </h3>
                <div style={{ fontSize: '0.8rem', color: '#fca5a5', marginTop: '2px' }}>
                  Move defective QC Hold material to scrap storage. Pending balance remains in QC Hold.
                </div>
              </div>
              <button
                type="button"
                data-modal-dismiss=""
                onClick={() => setSelectedQcItemForScrap(null)}
                style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '50%', width: '32px', height: '32px', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmSendToScrap} style={{ padding: '24px' }}>
              <div style={{ background: '#fff5f5', border: '1px solid #fca5a5', borderRadius: '10px', padding: '14px', marginBottom: '16px', fontSize: '0.85rem' }}>
                <div style={{ fontWeight: '700', color: '#991b1b' }}>{selectedQcItemForScrap.jobName} ({selectedQcItemForScrap.barcodeId})</div>
                <div style={{ color: '#7f1d1d', marginTop: '2px' }}>
                  Pending Hold Weight: <strong>{Number(selectedQcItemForScrap.remainingHoldKg).toFixed(2)} kg</strong> | Rolls: {selectedQcItemForScrap.numberOfRolls}
                </div>
                <div style={{ color: '#991b1b', fontSize: '0.78rem', marginTop: '4px' }}>
                  Initial Hold Reason: <em>{selectedQcItemForScrap.holdReason}</em>
                </div>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#0f172a', marginBottom: '6px' }}>
                  Quantity to Scrap (kg) <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    max={selectedQcItemForScrap.remainingHoldKg}
                    value={scrapQtyKg}
                    onChange={(e) => setScrapQtyKg(e.target.value)}
                    placeholder={`Max ${selectedQcItemForScrap.remainingHoldKg} kg`}
                    style={{
                      flex: 1,
                      padding: '10px 14px',
                      borderRadius: '8px',
                      border: '2px solid #ef4444',
                      fontSize: '1rem',
                      fontWeight: '800',
                      outline: 'none'
                    }}
                    required
                  />
                  <button
                    type="button"
                    onClick={() => setScrapQtyKg(selectedQcItemForScrap.remainingHoldKg.toString())}
                    style={{
                      padding: '10px 14px',
                      background: '#fee2e2',
                      color: '#991b1b',
                      border: '1px solid #fca5a5',
                      borderRadius: '8px',
                      fontWeight: '700',
                      fontSize: '0.8rem',
                      cursor: 'pointer'
                    }}
                  >
                    Select All ({selectedQcItemForScrap.remainingHoldKg} kg)
                  </button>
                </div>
              </div>

              <div style={{ marginBottom: '16px' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#0f172a', marginBottom: '6px' }}>
                  Defect Category <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <SearchableSelect
                  value={defectCategory}
                  onChange={(e) => setDefectCategory(e.target.value)}
                  style={{ width: '100%' }}
                >
                  <option value="Delamination / Bonding Failure">Delamination / Bonding Failure</option>
                  <option value="Shade / Color Variation">Shade / Color Variation</option>
                  <option value="Wrinkles / Creases / Telescoping">Wrinkles / Creases / Telescoping</option>
                  <option value="Misregistration / Print Shift">Misregistration / Print Shift</option>
                  <option value="Scuffing / Scratches / Ink Flaking">Scuffing / Scratches / Ink Flaking</option>
                  <option value="Pinholes / Contamination / Spots">Pinholes / Contamination / Spots</option>
                  <option value="Substrate Defects / Gauge Variation">Substrate Defects / Gauge Variation</option>
                  <option value="Other Rejection Defect">Other Rejection Defect</option>
                </SearchableSelect>
              </div>

              <div style={{ marginBottom: '20px' }}>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#0f172a', marginBottom: '6px' }}>
                  Scrap Reason / Defect Remarks <span style={{ color: '#ef4444' }}>*</span>
                </label>
                <textarea
                  rows="3"
                  value={scrapReason}
                  onChange={(e) => setScrapReason(e.target.value)}
                  placeholder="Detail the exact defect or rejection notes triggering scrap..."
                  style={{
                    width: '100%',
                    padding: '10px 12px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    fontSize: '0.88rem',
                    fontFamily: 'inherit'
                  }}
                  required
                />
              </div>

              {scrapFormError && (
                <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', color: '#991b1b', padding: '10px', borderRadius: '8px', fontSize: '0.84rem', marginBottom: '16px' }}>
                  ⚠️ {scrapFormError}
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  onClick={() => setSelectedQcItemForScrap(null)}
                  style={{ padding: '9px 16px', background: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px', fontSize: '0.88rem', color: '#475569', fontWeight: '600', cursor: 'pointer' }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  style={{ padding: '9px 20px', background: 'linear-gradient(135deg, #dc2626 0%, #991b1b 100%)', border: 'none', borderRadius: '8px', fontSize: '0.88rem', color: '#fff', fontWeight: '800', cursor: 'pointer', boxShadow: '0 4px 12px rgba(220,38,38,0.3)', display: 'inline-flex', alignItems: 'center', gap: '6px' }}
                >
                  <Trash2 size={18} /> Confirm Move to Scrap
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL: CONSUME SFG FOR DOWNSTREAM PROCESSING                         */}
      {/* ==================================================================== */}
      {storeUi.canConsume && selectedItemForConsume && (
        <div data-modal-root="" data-modal-backdrop="" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 999,
          padding: '16px'
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '780px',
            maxHeight: '92vh',
            overflowY: 'auto',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
            border: '1px solid #e2e8f0',
            animation: 'fadeIn 0.2s ease-out'
          }}>
            {/* Modal Header */}
            <div style={{
              background: 'linear-gradient(135deg, #1e293b 0%, #0f172a 100%)',
              color: '#ffffff',
              padding: '20px 24px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Zap size={20} color="#60a5fa" />
                  <h3 style={{ fontSize: '1.2rem', fontWeight: '800', margin: 0 }}>
                    Consume Material for Process
                  </h3>
                </div>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: '2px' }}>
                  Record actual SFG / FG material consumed for downstream lamination, slitting, pouching or dispatch
                </div>
              </div>
              <button
                type="button"
                data-modal-dismiss=""
                onClick={() => setSelectedItemForConsume(null)}
                style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '50%', width: '32px', height: '32px', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmConsumeSFG} style={{ padding: '24px' }}>
              
              {/* SFG Target Details Summary */}
              <div style={{
                background: '#f8fafc',
                border: '1px solid #e2e8f0',
                borderRadius: '12px',
                padding: '16px',
                marginBottom: '20px'
              }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', fontSize: '0.85rem' }}>
                  <div>
                    <span style={{ color: '#64748b', fontSize: '0.75rem' }}>JOB NAME:</span>
                    <div style={{ fontWeight: '700', color: '#0f172a' }}>{selectedItemForConsume.jobName}</div>
                  </div>
                  <div>
                    <span style={{ color: '#64748b', fontSize: '0.75rem' }}>BATCH BARCODE:</span>
                    <div style={{ fontFamily: 'monospace', fontWeight: '700', color: '#2563eb' }}>{selectedItemForConsume.sfgBatchCode}</div>
                    <div data-testid="sfg-consume-fifo" style={{ marginTop: '4px', fontSize: '0.75rem', fontWeight: '800', color: '#0369a1' }}>
                      {formatFifoAgeLabel(fifoAgeForBarcode(selectedItemForConsume))}
                    </div>
                  </div>
                  <div>
                    <span style={{ color: '#64748b', fontSize: '0.75rem' }}>SUBSTRATE & SIZE:</span>
                    <div style={{ fontWeight: '600', color: '#334155' }}>
                      {selectedItemForConsume.filmType} ({selectedItemForConsume.micron}µm × {selectedItemForConsume.widthMm}mm)
                    </div>
                  </div>
                  <div>
                    <span style={{ color: '#64748b', fontSize: '0.75rem' }}>STORAGE LOCATION:</span>
                    <div style={{ fontWeight: '600', color: '#334155' }}>{selectedItemForConsume.storageBay || 'Bay A'}</div>
                  </div>
                </div>
                {(() => {
                  const older = newerBarcodeWarning(selectedItemForConsume, allSfgItems);
                  if (!older) return null;
                  return (
                    <div data-testid="sfg-fifo-warning" style={{ marginTop: '12px', background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', borderRadius: '8px', padding: '8px 10px', fontSize: '0.78rem', fontWeight: '700' }}>
                      {older.message} You can still consume this newer barcode.
                    </div>
                  );
                })()}
              </div>

              {/* Live Weight Balance Calculation Card */}
              <div style={{
                background: 'linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%)',
                border: '1px solid #bfdbfe',
                borderRadius: '12px',
                padding: '16px',
                marginBottom: '20px'
              }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px', textAlign: 'center' }}>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: '#1e40af', fontWeight: '600' }}>INITIAL NET WT</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#1e3a8a' }}>
                      {Number(selectedItemForConsume.totalNetKg || 0).toFixed(2)} kg
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: '#1e40af', fontWeight: '600' }}>PREVIOUSLY CONSUMED</div>
                    <div style={{ fontSize: '1.2rem', fontWeight: '800', color: '#c2410c' }}>
                      {Number(selectedItemForConsume.consumedKg || 0).toFixed(2)} kg
                    </div>
                  </div>
                  <div>
                    <div style={{ fontSize: '0.75rem', color: '#166534', fontWeight: '700' }}>CURRENT AVAILABLE</div>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#15803d' }}>
                      {(selectedItemForConsume.availableKg !== undefined 
                        ? Number(selectedItemForConsume.availableKg) 
                        : Math.max(0, Number(selectedItemForConsume.totalNetKg || 0) - Number(selectedItemForConsume.consumedKg || 0))
                      ).toFixed(2)} kg
                    </div>
                  </div>
                </div>
              </div>

              {/* Input Fields */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', marginBottom: '16px' }}>
                
                {/* Consumed Weight Input with Weighing Scale button */}
                <div style={{ gridColumn: 'span 2' }}>
                  <label style={{ display: 'block', fontSize: '0.85rem', fontWeight: '700', color: '#0f172a', marginBottom: '6px' }}>
                    Actual Consumed Weight (kg) <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      placeholder="e.g. 45.50"
                      value={consumedWeightKg}
                      onChange={(e) => setConsumedWeightKg(e.target.value)}
                      style={{
                        flex: 1,
                        padding: '12px 16px',
                        fontSize: '1.1rem',
                        fontWeight: '800',
                        borderRadius: '8px',
                        border: '2px solid #3b82f6',
                        color: '#0f172a',
                        background: '#ffffff',
                        outline: 'none'
                      }}
                      required
                    />
                    <WeighingScaleCaptureButton
                      onWeightCaptured={(weight) => setConsumedWeightKg(weight.toString())}
                    />
                  </div>
                  <MeasureRangeHint field="rollKg" value={consumedWeightKg} />
                  <div style={{ fontSize: '0.76rem', color: '#64748b', marginTop: '4px' }}>
                    Enter exact weight removed from stock for processing or capture directly from weighing scale.
                  </div>
                </div>

                {/* Target Process */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Target Process / Stage <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <SearchableSelect
                    id="consume-target-process"
                    value={targetProcess}
                    onChange={(e) => handleTargetProcessChange(e.target.value)}
                    style={{ width: '100%' }}
                  >
                    <option value="Lamination (Pass 1)">Lamination (Pass 1)</option>
                    <option value="Lamination (Pass 2)">Lamination (Pass 2)</option>
                    <option value="Slitting & Rewinding">Slitting & Rewinding</option>
                    <option value="Pouching / Bag Making">Pouching / Bag Making</option>
                    <option value="Dispatch Packing">Dispatch Packing</option>
                    <option value="Printing (Pass 2)">Printing (Pass 2)</option>
                    <option value="QC Inspection & Rewinding">QC Inspection & Rewinding</option>
                    <option value="QC Hold Store">🚨 QC Hold Store (Quarantine)</option>
                    <option value="Custom Stage">Other Process Stage</option>
                  </SearchableSelect>
                  {targetProcess === 'Dispatch Packing' && (
                    <div data-testid="dispatch-packing-consume-banner" style={{ marginTop: '8px', background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e3a8a', borderRadius: '8px', padding: '8px 10px', fontSize: '0.78rem', lineHeight: 1.45 }}>
                      This weight is recorded on the order’s open packing list. A new list is opened when none is open. The same consumption is saved once. Weigh and label each package on that packing list.
                    </div>
                  )}
                </div>

                {/* Conditional QC Hold Quarantine Controls */}
                {targetProcess === 'QC Hold Store' && (
                  <div style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: '12px' }}>
                    <div style={{ background: '#fff5f5', border: '2px solid #dc2626', borderRadius: '10px', padding: '14px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#991b1b', fontWeight: '900', fontSize: '0.92rem' }}>
                        <ShieldAlert size={20} color="#dc2626" />
                        QC HOLD QUARANTINE MOVEMENT
                      </div>
                      <div style={{ fontSize: '0.8rem', color: '#7f1d1d', marginTop: '4px' }}>
                        Selected quantity will be moved to <strong>QC Hold Store</strong>. A quarantine barcode sticker explicitly stating <strong>'QC HOLD MATERIAL'</strong> will be printed.
                      </div>
                    </div>

                    <div>
                      <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: '800', color: '#991b1b', marginBottom: '6px' }}>
                        QC Hold Reason / Defect Justification <span style={{ color: '#ef4444' }}>*</span>
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. Failed QC inspection - Delamination / Wrinkles / Shade variation"
                        value={holdReason}
                        onChange={(e) => setHoldReason(e.target.value)}
                        style={{
                          width: '100%',
                          padding: '10px 14px',
                          borderRadius: '8px',
                          border: '2px solid #dc2626',
                          fontSize: '0.88rem',
                          fontWeight: '700',
                          color: '#991b1b',
                          background: '#fff'
                        }}
                        required
                      />
                    </div>

                    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', padding: '14px', borderRadius: '10px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                        <label style={{ fontSize: '0.84rem', fontWeight: '800', color: '#0f172a' }}>
                          Number of Rolls on QC Hold:
                        </label>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          {[1, 2, 3, 4, 5].map(num => (
                            <button
                              key={num}
                              type="button"
                              onClick={() => handleRollCountChange(num)}
                              style={{
                                padding: '4px 10px',
                                borderRadius: '6px',
                                fontSize: '0.8rem',
                                fontWeight: '800',
                                border: holdRollCount === num ? '2px solid #dc2626' : '1px solid #cbd5e1',
                                background: holdRollCount === num ? '#fee2e2' : '#ffffff',
                                color: holdRollCount === num ? '#991b1b' : '#334155',
                                cursor: 'pointer'
                              }}
                            >
                              {num} {num === 1 ? 'Roll' : 'Rolls'}
                            </button>
                          ))}
                          <input
                            type="number"
                            min="1"
                            max="50"
                            value={holdRollCount}
                            onChange={(e) => handleRollCountChange(e.target.value)}
                            style={{ width: '60px', padding: '4px 8px', borderRadius: '6px', border: '1px solid #cbd5e1', fontSize: '0.84rem', fontWeight: '700' }}
                          />
                        </div>
                      </div>

                      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '8px' }}>
                        <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: '600' }}>
                          Roll Weights (Capture via weighing scale or direct numeric input):
                        </div>
                        {rollWeights.map((w, idx) => (
                          <div key={idx} style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{ fontSize: '0.8rem', fontWeight: '700', color: '#475569', width: '70px' }}>
                              Roll #{idx + 1}:
                            </span>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              placeholder="Direct weight input (kg)"
                              value={w}
                              onChange={(e) => handleRollWeightChange(idx, e.target.value)}
                              style={{
                                flex: 1,
                                padding: '8px 12px',
                                borderRadius: '6px',
                                border: '1px solid #cbd5e1',
                                fontSize: '0.88rem',
                                fontWeight: '700'
                              }}
                            />
                            <WeighingScaleCaptureButton
                              onWeightCaptured={(capturedWeight) => handleRollWeightChange(idx, capturedWeight.toString())}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}

                {/* Target Machine */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Target Machine / Line
                  </label>
                  <SearchableSelect
                    id="consume-target-machine"
                    value={targetMachine}
                    onChange={(e) => setTargetMachine(e.target.value)}
                    placeholder="Search or Select Machine..."
                    style={{ width: '100%' }}
                  >
                    <option value="">Select Machine...</option>
                    {processMachines.map(m => (
                      <option key={m.id || m.name} value={m.name}>{m.name}</option>
                    ))}
                  </SearchableSelect>
                  {processMachines.length === 0 && (
                    <div data-testid="consume-machine-hint" style={{ fontSize: '0.76rem', color: '#b45309', marginTop: '6px', lineHeight: 1.4 }}>
                      {NO_MACHINE_FOR_PROCESS_HINT}
                    </div>
                  )}
                </div>

                {/* Operator Name */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Operator Name
                  </label>
                  <input
                    type="text"
                    placeholder="Enter operator name"
                    value={operatorName}
                    onChange={(e) => setOperatorName(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.88rem'
                    }}
                  />
                </div>

                {/* Shift */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Shift
                  </label>
                  <SearchableSelect
                    value={shift}
                    onChange={(e) => setShift(e.target.value)}
                    style={{ width: '100%' }}
                  >
                    <option value="Day Shift">Day Shift</option>
                    <option value="Night Shift">Night Shift</option>
                  </SearchableSelect>
                </div>

                {/* Special Process Sections for Lamination Pass 1, Lamination Pass 2, Printing Pass 2, Slitting, Pouching */}
                {(() => {
                  const isLaminationPass1 = targetProcess === 'Lamination (Pass 1)';
                  const isLaminationPass2 = targetProcess === 'Lamination (Pass 2)';
                  const isPrintingPass2 = targetProcess === 'Printing (Pass 2)';
                  const isSlitting = targetProcess === 'Slitting & Rewinding';
                  const isPouching = targetProcess === 'Pouching / Bag Making';
                  const isSpecial = isLaminationPass1 || isLaminationPass2 || isPrintingPass2 || isSlitting || isPouching;

                  if (!isSpecial) return null;

                  const outGrossVal = parseFloat(outputGrossKg) || 0;
                  const outTareVal = parseFloat(outputTareKg) || 0;
                  const outNetVal = Math.max(0, outGrossVal - outTareVal);

                  return (
                    <div style={{ gridColumn: 'span 2', display: 'flex', flexDirection: 'column', gap: '16px', marginTop: '4px' }}>
                      
                      {/* Direct FG Conversion Stage Banner */}
                      {(isSlitting || isPouching) && (
                        <div style={{
                          background: 'linear-gradient(135deg, #ecfdf5 0%, #d1fae5 100%)',
                          border: '1.5px solid #34d399',
                          borderRadius: '12px',
                          padding: '14px 18px',
                          display: 'flex',
                          alignItems: 'center',
                          gap: '12px',
                          boxShadow: '0 2px 8px rgba(16, 185, 129, 0.08)'
                        }}>
                          <div style={{ fontSize: '1.6rem' }}>🟢</div>
                          <div>
                            <div style={{ fontWeight: '800', color: '#065f46', fontSize: '0.92rem' }}>
                              Direct Finished Goods (FG) Production Stage
                            </div>
                            <div style={{ fontSize: '0.78rem', color: '#047857', marginTop: '2px' }}>
                              Material consumed in <strong>{targetProcess}</strong> converts directly into <strong>Finished Goods (FG)</strong> ready for Individual Package/Roll Weighing, Packing List creation, and Delivery Challan dispatch. Any unconsumed balance will remain in this SFG stage.
                            </div>
                          </div>
                        </div>
                      )}
                      
                      {/* 1. SUBSTRATE CONSUMPTION (Lamination Pass 1 & Pass 2) */}
                      {(isLaminationPass1 || isLaminationPass2) && (
                        <div style={{
                          background: '#fdf4ff',
                          border: '1.5px solid #e879f9',
                          borderRadius: '12px',
                          padding: '16px',
                          boxShadow: '0 2px 8px rgba(217, 70, 239, 0.06)'
                        }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                            <div>
                              <div style={{ fontWeight: '800', color: '#86198f', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Layers size={18} color="#a21caf" />
                                {isLaminationPass1 ? '🎞️ Substrate 2 Consumption (Layer 2 Film)' : '🎞️ Substrate 3 Consumption (Layer 3 Film)'}
                              </div>
                              <div style={{ fontSize: '0.78rem', color: '#701a75', marginTop: '2px' }}>
                                {isLaminationPass1 
                                  ? 'Select or scan Substrate 2 roll consumed alongside this printed SFG roll for 1st lamination pass'
                                  : 'Select or scan Substrate 3 roll consumed for 2nd lamination pass (3-Layer structure)'}
                              </div>
                            </div>
                            <span style={{ fontSize: '0.75rem', fontWeight: '800', background: '#fae8ff', color: '#86198f', padding: '3px 10px', borderRadius: '6px', border: '1px solid #f0abfc' }}>
                              {isLaminationPass1 ? 'Lamination Pass 1' : 'Lamination Pass 2'}
                            </span>
                          </div>

                          {/* Quick Selector from Inventory Rolls */}
                          <div style={{ marginBottom: '12px' }}>
                            <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '700', color: '#701a75', marginBottom: '4px' }}>
                              Select Available Substrate Roll from Inventory
                            </label>
                            <SearchableSelect
                              value={selectedSubRollId}
                              onChange={(e) => handleSelectSubRoll(e.target.value)}
                              style={{ width: '100%', fontSize: '0.85rem' }}
                            >
                              <option value="">-- Choose from available inventory or enter manually below --</option>
                              {availableSubstrateRolls.map(r => {
                                const map = rollsByBarcode(inventoryRolls);
                                const fifo = fifoAgeForBarcode(r, { rollsByCode: map });
                                const oldest = availableSubstrateRolls.find((candidate) => (
                                  fifoMaterialKey(candidate) === fifoMaterialKey(r)
                                ));
                                const prefer = oldest && (oldest.barcodeId || oldest.id) === (r.barcodeId || r.id)
                                  && availableSubstrateRolls.some((candidate) => (
                                    fifoMaterialKey(candidate) === fifoMaterialKey(r)
                                    && (candidate.barcodeId || candidate.id) !== (r.barcodeId || r.id)
                                  ));
                                const cue = prefer ? 'FIFO CONSUME FIRST · ' : '';
                                return (
                                <option key={r.barcodeId || r.id} value={r.barcodeId || r.id}>
                                  {cue}{r.barcodeId || r.id} • {r.filmType || r.itemName || 'Film'} ({r.micron || '-'}µ × {r.widthMm || '-'}mm) • Avail: {Number(r.availableWeightKg ?? r.netWeightKg ?? 0).toFixed(1)} kg • {formatFifoAgeLabel(fifo)}
                                </option>
                                );
                              })}
                            </SearchableSelect>
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1.3fr 1fr 1.1fr', gap: '10px' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#701a75', marginBottom: '4px' }}>
                                Roll Barcode <span style={{ color: '#ef4444' }}>*</span>
                              </label>
                              <input
                                type="text"
                                placeholder="e.g. RM-PET-2026-081"
                                value={subBarcode}
                                onChange={(e) => setSubBarcode(e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '8px 10px',
                                  borderRadius: '6px',
                                  border: '1.5px solid #d946ef',
                                  fontSize: '0.85rem',
                                  fontFamily: 'monospace',
                                  fontWeight: '700',
                                  background: '#ffffff'
                                }}
                              />
                            </div>

                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#701a75', marginBottom: '4px' }}>
                                Substrate Description
                              </label>
                              <input
                                type="text"
                                placeholder="e.g. MetPET 12µm × 460mm"
                                value={subFilmType}
                                onChange={(e) => setSubFilmType(e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '8px 10px',
                                  borderRadius: '6px',
                                  border: '1px solid #cbd5e1',
                                  fontSize: '0.85rem',
                                  background: '#ffffff'
                                }}
                              />
                            </div>

                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#701a75', marginBottom: '4px' }}>
                                Initial Qty (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={subInitialKg}
                                onChange={(e) => setSubInitialKg(e.target.value)}
                                style={{
                                  width: '100%',
                                  padding: '8px 10px',
                                  borderRadius: '6px',
                                  border: '1px solid #cbd5e1',
                                  fontSize: '0.85rem',
                                  fontWeight: '700',
                                  background: '#ffffff'
                                }}
                              />
                            </div>

                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                <label style={{ fontSize: '0.76rem', fontWeight: '800', color: '#701a75', margin: 0 }}>
                                  Consumed (kg) *
                                </label>
                                <WeighingScaleCaptureButton
                                  onCapture={(weight) => setSubConsumedKg(weight.toString())}
                                />
                              </div>
                              <div style={{ display: 'flex', gap: '4px' }}>
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  placeholder="0.00"
                                  value={subConsumedKg}
                                  onChange={(e) => setSubConsumedKg(e.target.value)}
                                  style={{
                                    width: '100%',
                                    padding: '8px 10px',
                                    borderRadius: '6px',
                                    border: '1.5px solid #d946ef',
                                    fontSize: '0.88rem',
                                    fontWeight: '800',
                                    color: '#86198f',
                                    background: '#ffffff'
                                  }}
                                />
                                {parseFloat(subInitialKg) > 0 && (
                                  <button
                                    type="button"
                                    title="Use full roll weight"
                                    onClick={() => setSubConsumedKg(subInitialKg)}
                                    style={{
                                      padding: '4px 6px',
                                      borderRadius: '4px',
                                      border: '1px solid #d946ef',
                                      background: '#fae8ff',
                                      color: '#86198f',
                                      fontSize: '0.7rem',
                                      fontWeight: '800',
                                      cursor: 'pointer',
                                      whiteSpace: 'nowrap'
                                    }}
                                  >
                                    All
                                  </button>
                                )}
                              </div>
                            </div>
                          </div>

                          {/* Live Remaining Balance Calculation */}
                          {parseFloat(subInitialKg) > 0 && (
                            <div style={{ marginTop: '8px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: '8px', fontSize: '0.78rem' }}>
                              <span style={{ color: '#701a75', fontWeight: '600' }}>Substrate balance returned as a -BAL roll:</span>
                              <span style={{
                                fontWeight: '900',
                                color: Math.max(0, (parseFloat(subInitialKg) || 0) - (parseFloat(subConsumedKg) || 0)) > 0 ? '#15803d' : '#b45309',
                                background: '#ffffff',
                                padding: '2px 8px',
                                borderRadius: '4px',
                                border: '1px solid #e2e8f0'
                              }}>
                                {Math.max(0, (parseFloat(subInitialKg) || 0) - (parseFloat(subConsumedKg) || 0)).toFixed(2)} kg
                              </span>
                            </div>
                          )}
                          {isLaminationPass1 && (
                            <Substrate2ExtraRolls
                              rows={extraSubstrate2}
                              rolls={availableSubstrateRolls}
                              firstConsumedKg={subConsumedKg}
                              onAdd={addExtraSubstrate2}
                              onRemove={(key) => setExtraSubstrate2((prev) => prev.filter((row) => row.key !== key))}
                              onChange={updateExtraSubstrate2}
                              onSelectRoll={selectExtraSubstrateRoll}
                            />
                          )}
                          {isLaminationPass2 && (
                            <Substrate2ExtraRolls
                              layerName="Substrate 3"
                              rows={extraSubstrate3}
                              rolls={availableSubstrateRolls}
                              firstConsumedKg={subConsumedKg}
                              onAdd={addExtraSubstrate3}
                              onRemove={(key) => setExtraSubstrate3((prev) => prev.filter((row) => row.key !== key))}
                              onChange={updateExtraSubstrate3}
                              onSelectRoll={selectExtraSubstrate3Roll}
                            />
                          )}
                        </div>
                      )}

                      {/* 2. STAGE SCRAP & CONSUMABLES BREAKDOWN */}
                      <div style={{
                        background: '#fffbeb',
                        border: '1.5px solid #fde68a',
                        borderRadius: '12px',
                        padding: '16px',
                        boxShadow: '0 2px 8px rgba(217, 119, 6, 0.05)'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                          <div>
                            <div style={{ fontWeight: '800', color: '#b45309', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <Trash2 size={18} color="#d97706" />
                              Stage Scrap Wastage & Consumables Breakdown
                            </div>
                            <div style={{ fontSize: '0.78rem', color: '#92400e', marginTop: '2px' }}>
                              Record stage-wise process scrap and consumables (pre-filled directly into Job Production Record)
                            </div>
                          </div>
                        </div>

                        {/* Lamination Pass 1 Scrap Inputs */}
                        {isLaminationPass1 && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                Plain Substrate Scrap (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={laminationPlainSubstrateWastageKg}
                                onChange={(e) => setLaminationPlainSubstrateWastageKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                Laminate Scrap (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={laminateWastageKg}
                                onChange={(e) => setLaminateWastageKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                <label style={{ fontSize: '0.76rem', fontWeight: '800', color: '#4338ca', margin: 0 }}>
                                  🧪 Adhesive Consumed (kg)
                                </label>
                                <span style={{ fontSize: '0.68rem', color: '#4338ca', fontWeight: '700', background: '#e0e7ff', padding: '1px 5px', borderRadius: '3px' }}>
                                  @ ₹270/kg
                                </span>
                              </div>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={adhesiveConsumedL1Kg}
                                onChange={(e) => setAdhesiveConsumedL1Kg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #a5b4fc', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                          </div>
                        )}

                        {/* Lamination Pass 2 Scrap Inputs */}
                        {isLaminationPass2 && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                Plain Substrate Scrap Pass 2 (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={laminationPlainSubstrateWastageL2Kg}
                                onChange={(e) => setLaminationPlainSubstrateWastageL2Kg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                Laminate Scrap Pass 2 (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={laminateWastageKg}
                                onChange={(e) => setLaminateWastageKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                                <label style={{ fontSize: '0.76rem', fontWeight: '800', color: '#86198f', margin: 0 }}>
                                  🧪 Adhesive Consumed Pass 2 (kg)
                                </label>
                                <span style={{ fontSize: '0.68rem', color: '#86198f', fontWeight: '700', background: '#fae8ff', padding: '1px 5px', borderRadius: '3px' }}>
                                  @ ₹270/kg
                                </span>
                              </div>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={adhesiveConsumedL2Kg}
                                onChange={(e) => setAdhesiveConsumedL2Kg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #f0abfc', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                          </div>
                        )}

                        {/* Printing Pass 2 Scrap Inputs */}
                        {isPrintingPass2 && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '14px' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                Printing Plain Setting Wastage (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={printingPlainSettingWastageKg}
                                onChange={(e) => setPrintingPlainSettingWastageKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                Printing Wastage / Defect Scrap (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={printingWastageKg}
                                onChange={(e) => setPrintingWastageKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#1d4ed8', marginBottom: '4px' }}>
                                Ink solids on the roll (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={inkSolidsKg}
                                onChange={(e) => setInkSolidsKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #93c5fd', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                              <div style={{ fontSize: '0.68rem', color: '#1e40af', marginTop: '4px', lineHeight: 1.35 }}>
                                Dry ink that stays on the film. Solvent that evaporates is not included.
                              </div>
                            </div>
                          </div>
                        )}

                        {/* Slitting & Rewinding Scrap Inputs */}
                        {isSlitting && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                ✂️ Slitting Side Trim Scrap (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={slittingTrimScrapKg}
                                onChange={(e) => setSlittingTrimScrapKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                ⚙️ Slitting Setting / Core Wastage (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={slittingSettingWastageKg}
                                onChange={(e) => setSlittingSettingWastageKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div style={{ gridColumn: 'span 2', fontSize: '0.78rem', color: '#92400e', fontWeight: '700', textAlign: 'right' }}>
                              Total Slitting Scrap: {((parseFloat(slittingTrimScrapKg) || 0) + (parseFloat(slittingSettingWastageKg) || 0)).toFixed(2)} kg
                            </div>
                          </div>
                        )}

                        {/* Pouching Scrap Inputs & Pouch Count */}
                        {isPouching && (
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '12px' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#0f766e', marginBottom: '4px' }}>
                                🤐 Zipper Consumed (kg / m)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={zipperConsumedKg}
                                onChange={(e) => setZipperConsumedKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #5eead4', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#78350f', marginBottom: '4px' }}>
                                🛍️ Pouching Scrap (kg)
                              </label>
                              <input
                                type="number"
                                step="0.01"
                                min="0"
                                placeholder="0.00"
                                value={pouchingScrapKg}
                                onChange={(e) => setPouchingScrapKg(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#047857', marginBottom: '4px' }}>
                                🔢 Pouch Count (Pcs)
                              </label>
                              <input
                                type="number"
                                min="0"
                                placeholder="e.g. 5000"
                                value={pouchCount}
                                onChange={(e) => setPouchCount(e.target.value)}
                                style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #86efac', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              />
                            </div>
                            <div style={{ gridColumn: 'span 3', fontSize: '0.78rem', color: '#92400e', fontWeight: '700', textAlign: 'right' }}>
                              Total Pouching Scrap: {(parseFloat(pouchingScrapKg) || 0).toFixed(2)} kg
                            </div>
                          </div>
                        )}

                        {/* Stage Meters & Waste Meters (Mandatory for stage processing; 0 allowed for waste) */}
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '12px', paddingTop: '12px', borderTop: '1px dashed #fcd34d' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#0369a1', marginBottom: '4px' }}>
                              📏 {targetProcess} — Stage Meters Run (m) <span style={{ color: '#ef4444' }}>*</span>
                            </label>
                            <input
                              type="number"
                              step="1"
                              min="1"
                              data-testid="consume-stage-meters"
                              placeholder="Required (e.g. 2500)"
                              value={stageMeters}
                              onChange={(e) => setStageMeters(e.target.value)}
                              style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #bae6fd', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              required
                            />
                          </div>
                          <div>
                            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#92400e', marginBottom: '4px' }}>
                              🗑️ {targetProcess} — Waste Meters (m) <span style={{ color: '#ef4444' }}>*</span>
                            </label>
                            <input
                              type="number"
                              step="1"
                              min="0"
                              data-testid="consume-waste-meters"
                              placeholder="Required (enter 0 if none)"
                              value={stageWasteMeters}
                              onChange={(e) => setStageWasteMeters(e.target.value)}
                              style={{ width: '100%', padding: '8px 10px', borderRadius: '6px', border: '1.5px solid #fcd34d', fontSize: '0.85rem', fontWeight: '700', background: '#fff' }}
                              required
                            />
                          </div>
                        </div>
                      </div>

                      {/* 3. OUTPUT ROLL PRODUCED (SFG or FG with Scale & Tare Selector) */}
                      <div style={{
                        background: '#f0fdf4',
                        border: '1.5px solid #86efac',
                        borderRadius: '12px',
                        padding: '16px',
                        boxShadow: '0 2px 8px rgba(22, 163, 74, 0.05)'
                      }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                          <div>
                            <div style={{ fontWeight: '800', color: '#166534', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <Scale size={18} color="#16a34a" />
                              ✨ Output Produced from Process ({isSlitting || isPouching ? 'Direct Finished Goods' : 'Roll'})
                            </div>
                            <div style={{ fontSize: '0.78rem', color: '#14532d', marginTop: '2px' }}>
                              {isSlitting || isPouching 
                                ? 'Final usable FG Quantity derived from this process (automatically ready for Packing List & Dispatch)'
                                : 'Select output type (SFG or FG) and capture roll final quantity with digital weighing scale & tare selector'}
                            </div>
                          </div>

                          {/* SFG vs FG Selector */}
                          {isSlitting || isPouching ? (
                            <div style={{ display: 'flex', alignItems: 'center', background: '#15803d', padding: '6px 14px', borderRadius: '8px', color: '#ffffff', fontWeight: '900', fontSize: '0.8rem', gap: '6px', boxShadow: '0 2px 6px rgba(21,128,61,0.25)' }}>
                              <span>🟢</span> Finished Goods (FG) Directly
                            </div>
                          ) : (
                            <div style={{ display: 'flex', alignItems: 'center', background: '#ffffff', padding: '3px', borderRadius: '8px', border: '1.5px solid #22c55e' }}>
                              <button
                                type="button"
                                onClick={() => handleOutputTypeToggle('SFG')}
                                style={{
                                  padding: '6px 14px',
                                  borderRadius: '6px',
                                  border: 'none',
                                  fontSize: '0.8rem',
                                  fontWeight: '800',
                                  cursor: 'pointer',
                                  background: outputType === 'SFG' ? '#fef08a' : 'transparent',
                                  color: outputType === 'SFG' ? '#854d0e' : '#64748b',
                                  boxShadow: outputType === 'SFG' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                                  transition: 'all 0.15s ease'
                                }}
                              >
                                🟡 SFG (Semi-Finished)
                              </button>
                              <button
                                type="button"
                                onClick={() => handleOutputTypeToggle('FG')}
                                style={{
                                  padding: '6px 14px',
                                  borderRadius: '6px',
                                  border: 'none',
                                  fontSize: '0.8rem',
                                  fontWeight: '800',
                                  cursor: 'pointer',
                                  background: outputType === 'FG' ? '#22c55e' : 'transparent',
                                  color: outputType === 'FG' ? '#ffffff' : '#64748b',
                                  boxShadow: outputType === 'FG' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none',
                                  transition: 'all 0.15s ease'
                                }}
                              >
                                🟢 FG (Finished Goods)
                              </button>
                            </div>
                          )}
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1.6fr 1fr', gap: '12px', marginBottom: '14px' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#14532d', marginBottom: '4px' }}>
                              Produced Roll Barcode
                            </label>
                            <input
                              type="text"
                              value={outputBarcode}
                              onChange={(e) => setOutputBarcode(e.target.value)}
                              style={{
                                width: '100%',
                                padding: '8px 10px',
                                borderRadius: '6px',
                                border: '1.5px solid #86efac',
                                fontSize: '0.85rem',
                                fontFamily: 'monospace',
                                fontWeight: '700',
                                color: '#15803d',
                                background: '#ffffff'
                              }}
                            />
                          </div>

                          {/* Tare Weight Selector */}
                          <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                              <label style={{ fontSize: '0.76rem', fontWeight: '700', color: '#14532d', margin: 0 }}>
                                Tare Weight Selector (Core / Pallet)
                              </label>
                              <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#166534' }}>
                                Tare: {outputTareKg || '0.0'} kg
                              </span>
                            </div>
                            <div style={{ display: 'flex', gap: '4px', flexWrap: 'wrap', alignItems: 'center' }}>
                              {['0.0', '0.5', '0.8', '1.2', '1.5'].map(val => (
                                <button
                                  key={val}
                                  type="button"
                                  onClick={() => handleTarePresetChange(val)}
                                  style={{
                                    padding: '4px 8px',
                                    borderRadius: '5px',
                                    fontSize: '0.75rem',
                                    fontWeight: '700',
                                    border: tarePreset === val ? '1.5px solid #16a34a' : '1px solid #cbd5e1',
                                    background: tarePreset === val ? '#bbf7d0' : '#ffffff',
                                    color: tarePreset === val ? '#14532d' : '#475569',
                                    cursor: 'pointer'
                                  }}
                                >
                                  {val}kg
                                </button>
                              ))}
                              <input
                                type="number"
                                step="0.05"
                                min="0"
                                placeholder="Custom"
                                value={outputTareKg}
                                onChange={(e) => {
                                  setTarePreset('custom');
                                  setOutputTareKg(e.target.value);
                                }}
                                style={{
                                  width: '65px',
                                  padding: '4px 6px',
                                  borderRadius: '5px',
                                  border: tarePreset === 'custom' ? '1.5px solid #16a34a' : '1px solid #cbd5e1',
                                  fontSize: '0.78rem',
                                  fontWeight: '700',
                                  background: '#ffffff',
                                  textAlign: 'right'
                                }}
                                title="Custom Tare in kg"
                              />
                            </div>
                          </div>

                          <div>
                            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#14532d', marginBottom: '4px' }}>
                              Storage Bay
                            </label>
                            <SearchableSelect
                              value={outputStorageBay}
                              onChange={(e) => setOutputStorageBay(e.target.value)}
                              style={{ width: '100%', fontSize: '0.85rem' }}
                            >
                              <option value="FG Warehouse">FG Warehouse</option>
                              <option value="Dispatch Ready Store">Dispatch Ready Store</option>
                              <option value="Bay A">Bay A</option>
                              <option value="Bay B">Bay B</option>
                              <option value="Bay C">Bay C</option>
                              <option value="Quarantine / Aging Bay">Quarantine / Aging Bay</option>
                            </SearchableSelect>
                          </div>
                        </div>

                        {/* Gross Weight Input with Weighing Scale button & Live Net Weight */}
                        <div style={{
                          background: '#ffffff',
                          border: '1.5px solid #4ade80',
                          borderRadius: '10px',
                          padding: '12px 16px',
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: '12px'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flex: 1, minWidth: '260px', flexWrap: 'wrap' }}>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#15803d', marginBottom: '4px' }}>
                                Gross Weight (kg) <span style={{ color: '#ef4444' }}>*</span>
                              </label>
                              <div style={{ display: 'flex', gap: '6px' }}>
                                <input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  placeholder="e.g. 52.80"
                                  value={outputGrossKg}
                                  onChange={(e) => setOutputGrossKg(e.target.value)}
                                  style={{
                                    width: '120px',
                                    padding: '8px 12px',
                                    fontSize: '1rem',
                                    fontWeight: '800',
                                    borderRadius: '6px',
                                    border: '1.5px solid #22c55e',
                                    color: '#0f172a'
                                  }}
                                />
                                <WeighingScaleCaptureButton
                                  onCapture={(weight) => setOutputGrossKg(weight.toString())}
                                />
                              </div>
                            </div>
                            <div>
                              <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#0369a1', marginBottom: '4px' }}>
                                {isSlitting ? 'Slit Length (m) *' : (isPouching ? 'Roll Length (m)' : 'Roll Length (m) *')}
                              </label>
                              <input
                                type="number"
                                step="1"
                                min="0"
                                data-testid="consume-output-length-meters"
                                placeholder={
                                  isSlitting
                                    ? (slitParentMeters ? `Parent (${slitParentMeters} m)` : 'Parent meters (m)')
                                    : (extraOutputs.length === 0 && stageMeters ? `Auto (${stageMeters} m)` : (isPouching ? 'Optional m' : 'Required m'))
                                }
                                value={outputLengthMeters}
                                onChange={(e) => {
                                  setOutputLengthManual(e.target.value !== '');
                                  setOutputLengthMeters(e.target.value);
                                }}
                                style={{
                                  width: '130px',
                                  padding: '8px 12px',
                                  fontSize: '0.95rem',
                                  fontWeight: '800',
                                  borderRadius: '6px',
                                  border: '1.5px solid #7dd3fc',
                                  color: '#0369a1'
                                }}
                              />
                            </div>
                          </div>

                          <div style={{ textAlign: 'right' }}>
                            <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700' }}>
                              FINAL NET QUANTITY OF ROLL:
                            </div>
                            <div style={{ fontSize: '1.35rem', fontWeight: '900', color: outGrossVal > outTareVal ? '#15803d' : '#94a3b8' }}>
                              {outNetVal.toFixed(2)} kg
                            </div>
                            <div style={{ fontSize: '0.7rem', color: '#16a34a', fontWeight: '600' }}>
                              Gross: {outGrossVal.toFixed(2)} kg − Tare: {outTareVal.toFixed(2)} kg
                            </div>
                          </div>
                        </div>
                        <OutputExtraRolls
                          rows={extraOutputs}
                          firstNetKg={outNetVal}
                          forceFg={isSlitting || isPouching}
                          isPouching={isPouching}
                          isSlitting={isSlitting}
                          parentSlitMeters={slitParentMeters}
                          warning={outputOverReferenceWarning({
                            outputNetKg: sumOutputNet(outputGrossKg, outputTareKg, extraOutputs),
                            consumedKg: parseFloat(consumedWeightKg) || 0,
                            substrateConsumedKg: isLaminationPass1 ? sumSubstrateConsumed(subConsumedKg, extraSubstrate2) : (isLaminationPass2 ? sumSubstrateConsumed(subConsumedKg, extraSubstrate3) : 0),
                            adhesiveConsumedKg: isLaminationPass1 ? (parseFloat(adhesiveConsumedL1Kg) || 0) : (isLaminationPass2 ? (parseFloat(adhesiveConsumedL2Kg) || 0) : 0)
                          })}
                          onAdd={addExtraOutput}
                          onRemove={(key) => setExtraOutputs((prev) => prev.filter((row) => row.key !== key))}
                          onChange={updateExtraOutput}
                        />
                      </div>
                    </div>
                  );
                })()}

                {/* Notes */}
                <div style={{ gridColumn: 'span 2' }}>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Consumption Notes / Process Remarks
                  </label>
                  <textarea
                    rows="2"
                    placeholder="Add batch details or process remarks..."
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    style={{
                      width: '100%',
                      padding: '10px 12px',
                      borderRadius: '8px',
                      border: '1px solid #cbd5e1',
                      fontSize: '0.88rem',
                      fontFamily: 'inherit'
                    }}
                  />
                </div>
              </div>

              {/* Form Error Banner */}
              {formError && (
                <div style={{
                  background: '#fef2f2',
                  border: '1px solid #fca5a5',
                  color: '#991b1b',
                  borderRadius: '8px',
                  padding: '12px',
                  fontSize: '0.85rem',
                  marginBottom: '16px',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}>
                  <AlertTriangle size={16} />
                  {formError}
                </div>
              )}

              {/* Real-time Post-Consumption Stock Balance Preview */}
              {consumeBalance.mode === 'plain' && consumedWeightKg && !isNaN(parseFloat(consumedWeightKg)) && parseFloat(consumedWeightKg) > 0 && (
                <div style={{
                  background: '#f0fdf4',
                  border: '1px solid #86efac',
                  borderRadius: '10px',
                  padding: '12px 16px',
                  marginBottom: '20px',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center'
                }}>
                  <span style={{ fontSize: '0.85rem', fontWeight: '700', color: '#166534' }}>
                    NEW REMAINING STOCK BALANCE:
                  </span>
                  <span style={{ fontSize: '1.2rem', fontWeight: '900', color: '#14532d' }}>
                    {Number(consumeBalance.lotAvailableKg).toFixed(2)} kg
                  </span>
                </div>
              )}
              {consumeBalance.mode === 'output' && (parseFloat(consumedWeightKg) > 0 || consumeBalance.addedInputKg > 0 || consumeBalance.scrapKg > 0 || consumeBalance.outputNetKg > 0) && (
                <div
                  data-testid="consume-mass-balance"
                  style={{
                    background: consumeBalance.negative ? '#fef2f2' : '#f0fdf4',
                    border: `1px solid ${consumeBalance.negative ? '#fca5a5' : '#86efac'}`,
                    borderRadius: '10px',
                    padding: '14px 16px',
                    marginBottom: '20px'
                  }}
                >
                  <div style={{ fontSize: '0.78rem', fontWeight: '800', color: consumeBalance.negative ? '#991b1b' : '#166534', marginBottom: '8px' }}>
                    MASS BALANCE
                  </div>
                  {consumeBalance.addedInputKg > 0 && (consumeBalance.inputLines || []).filter((line) => line.kg > 0).map((line) => (
                    <div key={line.key} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.8rem', color: '#475569', marginBottom: '2px' }}>
                      <span>{line.label}</span>
                      <span style={{ fontWeight: '700' }}>{Number(line.kg).toFixed(2)} kg</span>
                    </div>
                  ))}
                  {[
                    ['Consumed', consumeBalance.consumedKg],
                    ['Scrap', consumeBalance.scrapKg],
                    ['Output', consumeBalance.outputNetKg]
                  ].map(([label, value]) => (
                    <div key={label} style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.84rem', color: '#334155', marginBottom: '4px' }}>
                      <span>{label}</span>
                      <span style={{ fontWeight: '700' }}>{Number(value).toFixed(2)} kg</span>
                    </div>
                  ))}
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', borderTop: '1px solid #bbf7d0', marginTop: '6px', paddingTop: '8px' }}>
                    <span style={{ fontSize: '0.85rem', fontWeight: '800', color: consumeBalance.negative ? '#991b1b' : '#14532d' }}>
                      Balance kept in stock
                    </span>
                    <span style={{ fontSize: '1.25rem', fontWeight: '900', color: consumeBalance.negative ? '#b91c1c' : '#14532d' }}>
                      {Number(consumeBalance.balanceKeptKg).toFixed(2)} kg
                    </span>
                  </div>
                  {consumeBalance.negative && (
                    <div style={{ marginTop: '8px', fontSize: '0.8rem', color: '#991b1b', fontWeight: '700' }}>
                      Output plus scrap exceeds the consumed weight. Correct the weights before recording.
                    </div>
                  )}
                  {!consumeBalance.negative && consumeBalance.balanceKeptKg > 0 && (
                    <div style={{ marginTop: '12px' }}>
                      <div style={{ fontSize: '0.78rem', color: '#166534', marginBottom: '8px' }}>
                        {consumeBalance.toQcHold
                          ? `${Number(consumeBalance.lotKeptKg).toFixed(2)} kg moves to QC Hold. Good stock left on this lot: ${Number(consumeBalance.lotAvailableKg).toFixed(2)} kg.`
                          : `${Number(consumeBalance.lotKeptKg).toFixed(2)} kg stays on ${selectedItemForConsume?.sfgBatchCode || 'this lot'}${Number(consumeBalance.lotAvailableKg) !== Number(consumeBalance.lotKeptKg) ? ` (lot available after: ${Number(consumeBalance.lotAvailableKg).toFixed(2)} kg)` : ''}.`}
                        {Number(consumeBalance.unallocatedKg) > 0
                          ? ` ${Number(consumeBalance.unallocatedKg).toFixed(2)} kg of substrate, adhesive, ink, or zipper was weighed above the output and scrap. That weight is not added to this lot.`
                          : ''}
                      </div>
                      <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                        Reason for balance <span style={{ color: '#ef4444' }}>*</span>
                      </label>
                      <SearchableSelect
                        id="consume-balance-reason"
                        value={balanceReason}
                        onChange={(e) => setBalanceReason(e.target.value)}
                        placeholder="Select a reason..."
                        style={{ width: '100%' }}
                      >
                        <option value="">Select a reason...</option>
                        {BALANCE_REASONS.map((reason) => (
                          <option key={reason} value={reason}>{reason}</option>
                        ))}
                      </SearchableSelect>
                      {balanceReason === BALANCE_REASON_OTHER && (
                        <input
                          data-testid="consume-balance-note"
                          type="text"
                          placeholder="Note for this balance"
                          value={balanceNote}
                          onChange={(e) => setBalanceNote(e.target.value)}
                          style={{
                            width: '100%',
                            marginTop: '8px',
                            padding: '8px 10px',
                            borderRadius: '8px',
                            border: '1px solid #cbd5e1',
                            fontSize: '0.85rem'
                          }}
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Modal Actions */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button
                  type="button"
                  onClick={() => setSelectedItemForConsume(null)}
                  style={{
                    padding: '10px 18px',
                    borderRadius: '8px',
                    border: '1px solid #cbd5e1',
                    background: '#ffffff',
                    color: '#475569',
                    fontSize: '0.88rem',
                    fontWeight: '600',
                    cursor: 'pointer'
                  }}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSubmittingConsume || balanceBlocksSave}
                  style={{
                    padding: '10px 22px',
                    borderRadius: '8px',
                    border: 'none',
                    background: isSubmittingConsume || balanceBlocksSave
                      ? '#94a3b8' 
                      : 'linear-gradient(135deg, #2563eb 0%, #1d4ed8 100%)',
                    color: '#ffffff',
                    fontSize: '0.88rem',
                    fontWeight: '700',
                    cursor: isSubmittingConsume || balanceBlocksSave ? 'not-allowed' : 'pointer',
                    boxShadow: isSubmittingConsume || balanceBlocksSave ? 'none' : '0 4px 12px rgba(37, 99, 235, 0.3)',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px'
                  }}
                >
                  {isSubmittingConsume ? (
                    <>
                      <RefreshCw size={18} className="animate-spin" /> Recording Consumption...
                    </>
                  ) : (
                    <>
                      <Check size={18} /> Confirm & Record Consumption
                    </>
                  )}
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL: VIEW SFG CONSUMPTION HISTORY LOGS                              */}
      {/* ==================================================================== */}
      {viewHistoryItem && (
        <div data-modal-root="" data-modal-backdrop="" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          background: 'rgba(15, 23, 42, 0.65)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 999,
          padding: '16px'
        }}>
          <div style={{
            background: '#ffffff',
            borderRadius: '16px',
            width: '100%',
            maxWidth: '920px',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
            overflow: 'hidden',
            border: '1px solid #e2e8f0'
          }}>
            <div style={{
              background: '#0f172a',
              color: '#ffffff',
              padding: '20px 24px',
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center'
            }}>
              <div>
                <h3 style={{ fontSize: '1.1rem', fontWeight: '800', margin: 0 }}>
                  Stock Process Consumption History Log
                </h3>
                <div style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: '2px' }}>
                  {viewHistoryItem.jobName} ({viewHistoryItem.sfgBatchCode})
                </div>
              </div>
              <button
                type="button"
                data-modal-dismiss=""
                onClick={() => setViewHistoryItem(null)}
                style={{ background: 'rgba(255,255,255,0.1)', border: 'none', color: '#fff', borderRadius: '50%', width: '32px', height: '32px', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            <div style={{ padding: '24px', maxHeight: '500px', overflowY: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '1px solid #e2e8f0', color: '#475569', fontSize: '0.75rem', textTransform: 'uppercase' }}>
                    <th style={{ padding: '10px 12px' }}>Date & Time</th>
                    <th style={{ padding: '10px 12px' }}>Target Process</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Consumed (kg)</th>
                    <th style={{ padding: '10px 12px' }}>FIFO age</th>
                    <th style={{ padding: '10px 12px', textAlign: 'right' }}>Balance (kg)</th>
                    <th style={{ padding: '10px 12px' }}>Operator</th>
                    <th style={{ padding: '10px 12px' }}>Notes</th>
                    <th style={{ padding: '10px 12px' }}></th>
                  </tr>
                </thead>
                <tbody>
                  {(viewHistoryItem.consumptionHistory || []).map((log, idx) => {
                    const reverted = isRevertedConsumption(log);
                    const windowOpen = revertWindowOpen(log);
                    return (
                    <tr key={log.id || idx} style={{ borderBottom: '1px solid #f1f5f9', opacity: reverted ? 0.72 : 1 }}>
                      <td style={{ padding: '10px 12px', color: '#64748b', fontSize: '0.78rem' }}>
                        {new Date(log.timestamp || log.date).toLocaleString()}
                      </td>
                      <td style={{ padding: '10px 12px', fontWeight: '700', color: '#0f172a' }}>
                        {log.targetProcess}
                        {reverted && (
                          <div style={{ marginTop: '4px', fontSize: '0.72rem', fontWeight: 800, color: '#9a3412' }}>
                            Reverted{log.revertedBy ? ` by ${log.revertedBy}` : ''}{log.revertReason ? ` — ${log.revertReason}` : ''}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: '700', color: reverted ? '#94a3b8' : '#c2410c', textDecoration: reverted ? 'line-through' : 'none' }}>
                        {log.consumedKg} kg
                      </td>
                      <td style={{ padding: '10px 12px', fontWeight: '700', color: '#9a3412', fontSize: '0.75rem' }} data-testid="sfg-history-fifo">
                        {Number(log.consumedKg) > 0
                          ? formatConsumedFifoLabel({
                            qty: Number(log.consumedKg),
                            ageDays: fifoAgeForBarcode({
                              ...viewHistoryItem,
                              availableKg: 0,
                              consumptionHistory: [log]
                            }).consumed[0]?.ageDays
                          })
                          : 'Balance continues'}
                      </td>
                      <td style={{ padding: '10px 12px', textAlign: 'right', fontWeight: '800', color: '#15803d' }}>
                        {log.remainingBalanceKg} kg
                      </td>
                      <td style={{ padding: '10px 12px', color: '#334155' }}>
                        {log.operatorName || '-'}
                      </td>
                      <td style={{ padding: '10px 12px', color: '#64748b', fontSize: '0.78rem' }}>
                        {log.notes || '-'}
                      </td>
                      <td style={{ padding: '10px 12px' }}>
                        {canRevertConsumption && !reverted && windowOpen && (
                          <button
                            type="button"
                            data-testid={`sfg-revert-${log.id}`}
                            onClick={() => setRevertTarget(log)}
                            style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #fdba74', background: '#fff7ed', color: '#9a3412', fontWeight: 800, fontSize: '0.75rem', cursor: 'pointer' }}
                          >
                            Revert
                          </button>
                        )}
                        {canRevertConsumption && !reverted && !windowOpen && (
                          <span
                            title={REVERT_WINDOW_CLOSED}
                            onMouseEnter={() => setRevertWindowTip(log.id)}
                            onMouseLeave={() => setRevertWindowTip(null)}
                            onFocus={() => setRevertWindowTip(log.id)}
                            onBlur={() => setRevertWindowTip(null)}
                            style={{ position: 'relative', display: 'inline-flex' }}
                          >
                            <button
                              type="button"
                              data-testid={`sfg-revert-${log.id}`}
                              disabled
                              aria-describedby={revertWindowTip === log.id ? `revert-window-${log.id}` : undefined}
                              style={{ padding: '6px 10px', borderRadius: '8px', border: '1px solid #e2e8f0', background: '#f8fafc', color: '#94a3b8', fontWeight: 800, fontSize: '0.75rem', cursor: 'not-allowed' }}
                            >
                              Revert
                            </button>
                            {revertWindowTip === log.id && (
                              <span
                                id={`revert-window-${log.id}`}
                                role="tooltip"
                                style={{ position: 'absolute', top: 'calc(100% + 6px)', right: 0, zIndex: 5, width: 'max-content', background: '#0f172a', color: '#ffffff', fontSize: '0.72rem', fontWeight: 700, lineHeight: 1.35, padding: '6px 8px', borderRadius: '6px', boxShadow: '0 8px 20px rgba(15, 23, 42, 0.25)', pointerEvents: 'none', whiteSpace: 'nowrap' }}
                              >
                                {REVERT_WINDOW_CLOSED}
                              </span>
                            )}
                          </span>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div style={{ padding: '16px 24px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', textAlign: 'right' }}>
              <button
                type="button"
                onClick={() => setViewHistoryItem(null)}
                style={{
                  padding: '8px 18px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#334155',
                  fontWeight: '600',
                  fontSize: '0.85rem',
                  cursor: 'pointer'
                }}
              >
                Close Log
              </button>
            </div>
          </div>
        </div>
      )}

      {revertTarget && viewHistoryItem && (
        <RevertConsumptionModal
          batch={viewHistoryItem.sfgBatchCode}
          log={revertTarget}
          onClose={() => setRevertTarget(null)}
          onReverted={async () => {
            setRevertTarget(null);
            if (onConsumptionReverted) await onConsumptionReverted();
            window.dispatchEvent(new Event('sfg-consumption-reverted'));
          }}
        />
      )}

      {/* ==================================================================== */}
      {/* MODAL: CREATE NEW SFG OR FG BATCH                                     */}
      {/* ==================================================================== */}
      {storeUi.canAddBatch && newGoodModalMode && (
        <SFGFGEntryModal
          mode={newGoodModalMode}
          orders={orders}
          jobMasters={jobMasters}
          machines={machines}
          currentUser={currentUser}
          onClose={() => setNewGoodModalMode(null)}
          inventory={inventory}
          inventoryRolls={inventoryRolls}
          sfgGoods={sfgGoods}
          productionRecords={productionRecords}
          onSave={async (plan) => {
            const result = await commitSfgFgBatch({
              plan,
              beforeWrite: () => assertSfgBatchWritable(storeUi.canAddBatch),
              saveProductionRecord: (record) => onSaveProductionRecord(record, { deferState: true }),
              saveSfgGood: onSaveSFGGood,
              saveInventoryRoll: onAddRoll,
              existingInventoryRolls: inventoryRolls,
              resolveExistingRollBarcodes: (codes) => fetchInventoryRollsByBarcodes(codes)
            });
            if (typeof result.savedRecord?.applyLocal === 'function') result.savedRecord.applyLocal();
            return result;
          }}
        />
      )}

      {/* ==================================================================== */}
      {/* MODAL: BARCODE TAG PRINTER                                            */}
      {/* ==================================================================== */}
      {selectedRollForBarcodeModal && (
        <BarcodePrinterModal
          roll={selectedRollForBarcodeModal}
          rolls={barcodePrintRolls && barcodePrintRolls.length > 1 ? barcodePrintRolls : undefined}
          inventory={inventory}
          inventoryRolls={inventoryRolls}
          onClose={() => {
            setSelectedRollForBarcodeModal(null);
            setBarcodePrintRolls(null);
          }}
        />
      )}

    </div>
  );
}
