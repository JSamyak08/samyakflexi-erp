import React, { useState, useMemo, useEffect, useRef } from 'react';
import { NOT_RECORDED, computeDryInkSolids, finiteNumber, parseOptionalKg } from '../utils/productionRecordQuality';
import {
  GUARDRAIL_SETTING_KEY,
  canOverrideFilmType,
  decideGuardrailSave,
  densityForFilm,
  printingLayer,
  recordedPrintWidthMm,
  resolveJobMaster,
  validateProductionEntry
} from '../utils/jobMasterGuardrails';
import { factoryCalendarDate } from '../services/employeeAttendance';
import { fetchSystemSetting } from '../services/supabaseDataService';
import { DEFAULT_EXTRA_PRINT_PERCENT, extraPrintShortfall, planOrderExtraPrint } from '../utils/extraPrintRule';
import { ExtraPrintIncludedNote, ExtraPrintShortfallNote } from './ExtraPrintRuleNote';
import { pushSlugState } from '../utils/slugRouter';
import { userHasAnyRole } from '../assignedRoles';
import PressQueueReorderControls from './PressQueueReorderControls';
import {
  PRESS_QUEUE_REORDER_ROLES,
  createQueueSaveBatch,
  dropPressQueueItem,
  guardReorderEvent,
  movePressQueueItem,
  normalizePressQueue,
  queueMoveAvailability,
  resolveActiveRunModal,
  runningPressOrderIds,
  sameQueueIds,
} from '../utils/pressQueueReorder';
import PrintRunAnalytics from './PrintRunAnalytics';
import {
  activePrintConflictMessage,
  duplicateActiveGroups,
  findActivePrintConflict,
  isActivePrintRun,
  parseActivePrintRunConflict
} from '../utils/printRunConflict';
import StorageImage from './StorageImage';
import { openArtworkViewer } from '../services/supabaseStorageService';
import { displayArtworkUrl } from '../utils/cylinderArtwork';
import StationWiseInksManager from './StationWiseInksManager';
import { getMaterialCostSettings } from '../services/settingsService';
import { saveJobMasterToSupabase, saveCylinderToSupabase, fetchInks } from '../services/supabaseDataService';
import { 
  Printer, 
  Play,
  PlayCircle, 
  CheckCircle2, 
  AlertTriangle, 
  Layers, 
  Gauge, 
  Zap, 
  ChevronRight, 
  Sliders, 
  UserCheck, 
  Building2,
  Trash2,
  Edit3,
  Move,
  Clock,
  Image as ImageIcon,
  ExternalLink,
  Download,
  Maximize2,
  Check,
  X,
  Lock as LockIcon,
  Sparkles,
  StopCircle,
  PauseCircle,
  Eye,
  RefreshCw,
  Tag,
  Plus,
  Search,
  CheckCircle,
  FileCheck,
  Calendar,
  BarChart3,
  Award,
  Filter,
  Scale,
  FileText,
  CheckCheck,
  Barcode
} from 'lucide-react';
import SearchableSelect from './SearchableSelect';
import { 
  calculatePrintingScheduleMetrics,
  isOrderOverdue,
  FILM_DENSITIES,
  getFilmSubstrateMap,
  getOrderStageInfo
} from '../factoryStore';
import WeighingScaleCaptureButton from './WeighingScaleCaptureButton';
import BarcodePrinterModal from './BarcodePrinterModal';
import PrintRunCompletionSummary from './PrintRunCompletionSummary';
import { printingSfgLotCode } from '../utils/printingSfgLot';
import { acceptNewerBarcodeChoice, rollsByBarcode } from '../utils/fifoUtils';
import { getInventoryAgeingSettings } from '../services/settingsService';
import { balanceRollMeterErrors, completionForOrder, lengthForPrintedRoll, printedRollBarcode, printedRollMeterErrors, withEnteredBalanceMeters } from '../utils/printRunCompletion';
import {
  PRINT_HOLD_REASONS,
  PRINT_HOLD_OTHER,
  balancePrintPrompt,
  holdHistoryOf,
  isHeldPrintJob,
  isPressPrintingCompleted,
  validatePrintHold
} from '../utils/printHold';
import { rollsEligibleForBarcodeLabel } from '../utils/scrapIdentity';
import { earlierRunBarcodes, validateInputFilmRolls, validateSingleInputFilmRoll } from '../utils/printingFilmIssue';
import { derivedBalanceMeters, enteredMetersRun, metersBeforeRun, stampInputRollMeters } from '../utils/printRunMeters';
import { canSeeInkCosting } from '../utils/inkCostVisibility';

function linkInputRoll(roll, inventoryRolls, inventory) {
  const barcode = String(roll?.barcodeId || roll?.barcode || '').trim().toLowerCase();
  const matched = barcode
    ? (inventoryRolls || []).find((row) => String(row?.barcodeId || row?.id || '').trim().toLowerCase() === barcode)
    : null;
  const itemId = String(roll?.itemId || matched?.itemId || '').trim();
  const stock = itemId
    ? (inventory || []).find((item) => String(item?.id || '') === itemId || String(item?.itemCode || '') === itemId)
    : null;
  const density = finiteNumber(roll?.density) ?? finiteNumber(stock?.density);
  return stampInputRollMeters({
    ...roll,
    itemId,
    density: density === null ? (roll?.density || '') : String(density)
  }, matched);
}

function scannedInputRoll(current, matched, typedId, inventory) {
  const stockId = String(matched?.itemId || '').trim();
  const stock = stockId
    ? (inventory || []).find((item) => String(item?.id || '') === stockId || String(item?.itemCode || '') === stockId)
    : null;
  const measure = (rollValue, stockValue) => {
    const fromRoll = finiteNumber(rollValue);
    if (fromRoll !== null && fromRoll > 0) return String(fromRoll);
    const fromStock = finiteNumber(stockValue);
    if (fromStock !== null && fromStock > 0) return String(fromStock);
    return '';
  };
  const initialWeight = (matched.netWeightKg || matched.availableWeightKg)
    ? String(matched.netWeightKg || matched.availableWeightKg)
    : (current?.initialWeightKg || '');
  const availableWeight = (matched.availableWeightKg !== undefined && matched.availableWeightKg !== null)
    ? String(matched.availableWeightKg)
    : initialWeight;
  const nextBarcode = matched.barcodeId || matched.id || typedId;
  const sameRoll = String(current?.barcodeId || '').trim().toLowerCase() === String(nextBarcode || '').trim().toLowerCase();
  const beforeMeters = finiteNumber(matched.lengthMeters ?? matched.totalMeters ?? matched.meters);

  return stampInputRollMeters({
    ...current,
    barcodeId: nextBarcode,
    itemId: stockId || stock?.id || current?.itemId || '',
    filmType: String(matched?.filmType || stock?.filmType || '').trim(),
    micron: measure(matched?.micron, stock?.micron),
    widthMm: measure(matched?.widthMm, stock?.widthMm),
    density: measure(matched?.density, stock?.density),
    initialWeightKg: initialWeight,
    consumedWeightKg: (current?.consumedWeightKg && parseFloat(current.consumedWeightKg) > 0)
      ? String(current.consumedWeightKg)
      : availableWeight,
    lengthMetersBefore: beforeMeters !== null && beforeMeters > 0 ? String(beforeMeters) : '',
    metersRun: sameRoll ? (current?.metersRun || '') : '',
    balanceLengthMeters: sameRoll ? (current?.balanceLengthMeters || '') : ''
  });
}

// Helper: Resolve Film Density for flexible packaging substrates
const getFilmDensity = (filmType = '') => {
  const fromGuardrail = densityForFilm(filmType);
  if (fromGuardrail !== null) return fromGuardrail;
  if (!filmType) return null;
  if (FILM_DENSITIES && FILM_DENSITIES[filmType]) return FILM_DENSITIES[filmType];
  return null;
};

// Helper: Parse substrate structure string into individual film layers with GSM
const parseStructureLayers = (structureStr = '') => {
  if (!structureStr || typeof structureStr !== 'string') return [];
  const parts = structureStr.split(/[/+]/).map(p => p.trim()).filter(Boolean);
  return parts.map(part => {
    const micronMatch = part.match(/(\d+(\.\d+)?)\s*(µ|mic|micron)?/i);
    const micron = micronMatch ? parseFloat(micronMatch[1]) : null;
    let filmType = part.replace(/(\d+(\.\d+)?)\s*(µ|mic|micron)?/gi, '').replace(/[^\w\s-]/g, '').trim();
    const density = getFilmDensity(filmType);
    const gsm = micron !== null && density !== null ? parseFloat((micron * density).toFixed(2)) : 0;
    return { filmType, micron, density, gsm };
  });
};

function printDryInk({ inputRollsList, outputKg, meters, printWidthMm, plainSettingKg, printingWastageKg }) {
  const consumed = (inputRollsList || []).reduce((sum, roll) => sum + (parseFloat(roll.consumedWeightKg) || 0), 0);
  const widths = (inputRollsList || []).map((roll) => finiteNumber(roll.widthMm)).filter((value) => value !== null);
  return computeDryInkSolids({
    inputKg: consumed > 0 ? consumed : null,
    outputKg,
    inputWidthMm: widths.length ? Math.max(...widths) : null,
    printWidthMm,
    meters,
    plainSettingKg,
    printingWastageKg
  });
}

function EndJobCalculationsBadges({ endJobTargetOrder, inputRollsList, jobMasters, inputPrintedOutputKg, inputActualMeters, plainSettingKg, printingWastageKg }) {
  if (!endJobTargetOrder) return null;
  const totalInputConsumedKg = (inputRollsList || []).reduce((sum, r) => sum + (parseFloat(r.consumedWeightKg) || 0), 0);
  const matchingJM = resolveJobMaster({ order: endJobTargetOrder, jobMasters }).jobMaster;
  const printWidthMm = finiteNumber(endJobTargetOrder.printWidthMm ?? recordedPrintWidthMm(matchingJM) ?? endJobTargetOrder.widthMm);
  const dry = printDryInk({
    inputRollsList,
    outputKg: inputPrintedOutputKg,
    meters: finiteNumber(inputActualMeters) ?? finiteNumber(endJobTargetOrder.actualMetersPrinted),
    printWidthMm,
    plainSettingKg,
    printingWastageKg
  });
  const showTrim = dry.trimKg > 0;

  return (
    <div style={{ display: 'grid', gridTemplateColumns: showTrim ? '1fr 1.2fr 1fr 1fr' : '1.2fr 1fr 1fr', gap: '8px' }}>
      <div style={{ background: '#ffffff', padding: '8px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Total Substrate Consumed</span>
        <div style={{ fontSize: '1rem', fontWeight: '900', color: '#0284c7' }}>{totalInputConsumedKg > 0 ? `${totalInputConsumedKg.toFixed(2)} kg` : NOT_RECORDED}</div>
      </div>

      {showTrim && (
        <div style={{ background: '#fffbeb', padding: '8px 10px', borderRadius: '6px', border: '1px solid #fde68a' }}>
          <span style={{ fontSize: '0.68rem', color: '#b45309', fontWeight: '800', textTransform: 'uppercase' }}>Film Trimming Wastage</span>
          <div style={{ fontSize: '1rem', fontWeight: '900', color: '#b45309' }}>
            {dry.trimKg} kg
          </div>
          <span style={{ fontSize: '0.65rem', color: '#92400e' }}>Trim is excluded from dry ink solids</span>
        </div>
      )}

      <div style={{ background: '#ffffff', padding: '8px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Dry Ink Solids</span>
        <div style={{ fontSize: '1rem', fontWeight: '900', color: '#059669' }}>{dry.status === NOT_RECORDED ? NOT_RECORDED : `${dry.dryInkSolidsKg} kg`}</div>
      </div>

      <div style={{ background: '#ffffff', padding: '8px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Calculated Ink GSM</span>
        <div style={{ fontSize: '1rem', fontWeight: '900', color: '#7c3aed' }}>{dry.gsm === null ? NOT_RECORDED : `${dry.gsm} GSM`}</div>
      </div>
    </div>
  );
}

export default function ProductionScheduler({
  orders = [],
  inventory = [],
  inventoryRolls = [],
  machines = [],
  schedules = [],
  jobMasters = [],
  cylinders = [],
  inks: propInks = [],
  productionRecords = [],
  sfgGoods = [],
  deliveryChallans = [],
  dispatchShipments = [],
  orderCloseSettings,
  currentUser,
  extraPrintPercent = DEFAULT_EXTRA_PRINT_PERCENT,
  initialPressQueueOrder = [],
  initialPressMachineAssignments = {},
  initialPressActiveRunningJob = null,
  onSaveMachine,
  onUpdateMachine,
  onDeleteMachine,
  onSaveSchedule,
  onDeleteSchedule,
  onUpdateOrder,
  onUpdateJobMaster,
  onSavePrintProgress,
  onStartJob,
  onHoldJob,
  onRestartHeldJob,
  canHoldPrint = false,
  onEndJob,
  onReorderQueue,
  onMachineAssignmentChange,
  onActiveRunningJobChange,
  onSaveInventoryItem,
  urlParams = {},
  onSectionChange,
  canViewPrintAnalytics = false
}) {
  // Navigation Tabs: 'queue' (Ready Queue - Default) | 'completed' (Completed Jobs) | 'machines' (Press Configuration)
  const [activeTab, setActiveTab] = useState(urlParams?.tab || 'queue');
  const [searchQuery, setSearchQuery] = useState('');
  const [printRunBlock, setPrintRunBlock] = useState(null);
  const focusOrderId = urlParams?.orderId ? String(urlParams.orderId) : '';
  useEffect(() => {
    if (urlParams?.tab === 'queue' || urlParams?.tab === 'completed' || urlParams?.tab === 'machines' || urlParams?.tab === 'run-idle') {
      setActiveTab(urlParams.tab);
    }
  }, [urlParams?.tab]);
  useEffect(() => {
    if (!focusOrderId) return;
    setActiveTab('queue');
    setSearchQuery(focusOrderId);
  }, [focusOrderId]);
  useEffect(() => {
    if (!focusOrderId) return;
    const node = document.getElementById(`press-job-${focusOrderId}`);
    if (node) node.scrollIntoView({ block: 'center' });
  }, [focusOrderId, orders]);
  const choosePressTab = (tab) => {
    setActiveTab(tab);
    if (onSectionChange) onSectionChange(tab);
    else if (urlParams && Object.keys(urlParams).length > 0) pushSlugState('printing_scheduler', { section: tab });
  };
  const [selectedMachineFilter, setSelectedMachineFilter] = useState('All');
  const [statusFilter, setStatusFilter] = useState('All'); // 'All' | 'In Production' | 'Ready' | 'Overdue' | 'Material Pending'

  // Admin, Plant Manager, and Production Manager rearrange the queue.
  // Printing Operator and Shop Floor Operator do not.
  const canRearrangeQueue = useMemo(
    () => userHasAnyRole(currentUser, PRESS_QUEUE_REORDER_ROLES),
    [currentUser],
  );
  const showInkCost = canSeeInkCosting(currentUser);

  // Filter machines to ONLY Rotogravure printing machine types
  const rotogravureMachines = useMemo(() => {
    return (machines || []).filter(m => {
      const type = (m.type || m.category || '').toLowerCase();
      const name = (m.name || '').toLowerCase();
      if (type.includes('pouch') || type.includes('laminat') || type.includes('slitt') || type.includes('extrud')) return false;
      if (name.includes('pouch') || name.includes('laminat') || name.includes('slitt') || name.includes('extrud')) return false;
      return true;
    });
  }, [machines]);

  useEffect(() => {
    let active = true;
    fetchSystemSetting(GUARDRAIL_SETTING_KEY)
      .then((value) => { if (active && value && typeof value === 'object') setGuardrailLimits(value); })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  // Active Job Run Modal & Artwork Preview State
  const [selectedOrderForRun, setSelectedOrderForRun] = useState(null);
  const [isArtworkZoomOpen, setIsArtworkZoomOpen] = useState(false);
  const [zoomArtworkSrc, setZoomArtworkSrc] = useState(null);
  // Closed until View Run, the running-job banner, or Start Job. A saved run
  // must not pop this modal open while someone is reordering the queue.
  const [activeRunningJob, setActiveRunningJobState] = useState(null);
  const [queueSaveStatus, setQueueSaveStatus] = useState('idle');
  const [dropTargetId, setDropTargetId] = useState(null);
  const [activeMachineSelection, setActiveMachineSelectionState] = useState(initialPressMachineAssignments);

  const [localInks, setLocalInks] = useState(propInks);
  useEffect(() => {
    if (propInks && propInks.length > 0) {
      setLocalInks(propInks);
    } else {
      fetchInks().then(res => { if (res && res.length) setLocalInks(res); }).catch(() => {});
    }
  }, [propInks]);

  const handleSaveStationInksFromRun = async (updatedStations) => {
    if (!activeRunningJob) return;

    const colorNames = (updatedStations || [])
      .map(s => String(s.shade || s.shadeName || s.colorName || '').trim())
      .filter(name => Boolean(name) && !name.startsWith('--') && !/^station\s*\d+$/i.test(name) && !/^color\s*\d+$/i.test(name));
    const updatedJob = {
      ...activeRunningJob,
      stationWiseInks: updatedStations,
      cylinderColors: colorNames,
      colorsCount: updatedStations.length
    };
    setActiveRunningJobState(updatedJob);

    // 1. Sync to Linked Job Master
    const matchedJM = resolveJobMaster(activeRunningJob, jobMasters);
    if (matchedJM) {
      const updatedJM = {
        ...matchedJM,
        stationWiseInks: updatedStations,
        cylinderColors: colorNames,
        colorsCount: updatedStations.length
      };
      try {
        if (onUpdateJobMaster) await onUpdateJobMaster(updatedJM);
        else await saveJobMasterToSupabase(updatedJM);
      } catch (err) {
        console.warn("Could not sync station inks to Job Master:", err);
      }
    }

    // 2. Sync to Linked Cylinder
    const matchedCyl = (cylinders || []).find(c => 
      (activeRunningJob.cylinderId && c.id === activeRunningJob.cylinderId) ||
      (matchedJM && (c.id === matchedJM.cylinderId || c.sku === matchedJM.skuCode || c.jobMasterId === matchedJM.id)) ||
      (activeRunningJob.jobCode && c.sku === activeRunningJob.jobCode)
    );
    if (matchedCyl) {
      const updatedCyl = {
        ...matchedCyl,
        stationWiseInks: updatedStations,
        cylinderColors: colorNames,
        colorsCount: updatedStations.length
      };
      try {
        await saveCylinderToSupabase(updatedCyl);
      } catch (err) {
        console.warn("Could not sync station inks to Cylinder:", err);
      }
    }

    // 3. Sync to Order
    if (onUpdateOrder) {
      try {
        await onUpdateOrder(activeRunningJob.id, {
          stationWiseInks: updatedStations,
          cylinderColors: colorNames,
          colorsCount: updatedStations.length
        });
      } catch (err) {
        console.warn("Could not sync station inks to Order:", err);
      }
    }
  };

  const settlePressSave = (result) => {
    Promise.resolve(result).catch(() => {
      // The save handler alerts. A rejection here used to escape as an unhandled database error.
    });
  };

  const setActiveRunningJob = (job) => {
    setActiveRunningJobState(job);
    if (onActiveRunningJobChange) settlePressSave(onActiveRunningJobChange(job));
  };

  const setActiveMachineSelection = (valOrFn) => {
    setActiveMachineSelectionState(prev => {
      const next = typeof valOrFn === 'function' ? valOrFn(prev) : valOrFn;
      if (onMachineAssignmentChange) settlePressSave(onMachineAssignmentChange(next));
      return next;
    });
  };

  useEffect(() => {
    if (initialPressMachineAssignments && Object.keys(initialPressMachineAssignments).length > 0) {
      setActiveMachineSelectionState(initialPressMachineAssignments);
    }
  }, [initialPressMachineAssignments]);

  // Live Timer State for Active Job Run
  const [liveElapsedSeconds, setLiveElapsedSeconds] = useState(0);

  // Machine Management Modal State
  const [isMachineModalOpen, setIsMachineModalOpen] = useState(false);
  const [editingMachineId, setEditingMachineId] = useState(null);
  const [machineName, setMachineName] = useState('Expert 1000 Rotogravure Press (8C)');
  const [machineType, setMachineType] = useState('Rotogravure');
  const [machineColors, setMachineColors] = useState(8);
  const [machineMaxSpeed, setMachineMaxSpeed] = useState(250);
  const [machineMaxWidth, setMachineMaxWidth] = useState(1200);
  const [machineOperator, setMachineOperator] = useState('Plant Operator');
  const [machineLocation, setMachineLocation] = useState('Bay 1 - Rotogravure Hall');
  const [machineStatus, setMachineStatus] = useState('Active');

  // End Job Information & Confirmation Modal State
  const [isEndJobModalOpen, setIsEndJobModalOpen] = useState(false);
  const [endJobTargetOrder, setEndJobTargetOrder] = useState(null);
  const [endJobStep, setEndJobStep] = useState('input'); // 'input' | 'confirm'
  const [inputActualMeters, setInputActualMeters] = useState('');
  const [inputInkGsm, setInputInkGsm] = useState('');
  const [inputPlainSettingKg, setInputPlainSettingKg] = useState('');
  const [inputPrintingWastageKg, setInputPrintingWastageKg] = useState('');
  const [inputPrintingWasteMeters, setInputPrintingWasteMeters] = useState('');
  const [inputPrintedOutputKg, setInputPrintedOutputKg] = useState('');
  const [inputOperatorNotes, setInputOperatorNotes] = useState('');
  const [printLessApproved, setPrintLessApproved] = useState(false);
  const [endJobMachineId, setEndJobMachineId] = useState('');
  const [endJobOperator, setEndJobOperator] = useState('');
  const [endJobShift, setEndJobShift] = useState('');
  const [endJobWarningReason, setEndJobWarningReason] = useState('');
  const [endJobFilmOverrideReason, setEndJobFilmOverrideReason] = useState('');
  const [endJobGuardrail, setEndJobGuardrail] = useState(null);
  const [guardrailLimits, setGuardrailLimits] = useState(null);
  const [outputRollsList, setOutputRollsList] = useState([
    { id: 'roll-1', rollNo: 1, netWeightKg: '' }
  ]);
  const [fifoPickNote, setFifoPickNote] = useState('');
  const [inputRollsList, setInputRollsList] = useState([
    { id: 'in-roll-1', barcodeId: '', filmType: '', micron: '', widthMm: '', initialWeightKg: '', consumedWeightKg: '' }
  ]);
  const [selectedRollsForAutoPrint, setSelectedRollsForAutoPrint] = useState(null);
  const [completionSummary, setCompletionSummary] = useState(null);
  const [isSubmittingEndJob, setIsSubmittingEndJob] = useState(false);
  const [isHoldModalOpen, setIsHoldModalOpen] = useState(false);
  const [holdTargetOrder, setHoldTargetOrder] = useState(null);
  const [holdReason, setHoldReason] = useState('');
  const [holdNote, setHoldNote] = useState('');
  const [holdMeters, setHoldMeters] = useState('');
  const [holdPrintedKg, setHoldPrintedKg] = useState('');
  const [holdUsable, setHoldUsable] = useState('');
  const [holdRolls, setHoldRolls] = useState([]);
  const [isSubmittingHold, setIsSubmittingHold] = useState(false);
  const [isRestartModalOpen, setIsRestartModalOpen] = useState(false);
  const [restartTargetOrder, setRestartTargetOrder] = useState(null);
  const [restartMachineId, setRestartMachineId] = useState('');
  const [isSubmittingRestart, setIsSubmittingRestart] = useState(false);
  const [isAutosavingRolls, setIsAutosavingRolls] = useState(false);
  const [lastAutosavedTime, setLastAutosavedTime] = useState(null);

  // Derived End-Job Target & Meter Shortfall Calculations
  const endJobInclusiveMeters = endJobTargetOrder?.extraPrint?.hasPrintLine && endJobTargetOrder.extraPrint.targetMeters != null
    ? Number(endJobTargetOrder.extraPrint.targetMeters)
    : null;
  const endJobTargetMetersNum = endJobInclusiveMeters != null
    ? endJobInclusiveMeters
    : (endJobTargetOrder ? parseFloat(endJobTargetOrder.targetMeters || 0) : 0);
  const endJobActualMetersNum = parseFloat(inputActualMeters) || 0;
  const endJobMeterPercentage = (endJobTargetMetersNum > 0 && endJobActualMetersNum > 0)
    ? ((endJobActualMetersNum / endJobTargetMetersNum) * 100).toFixed(1)
    : null;
  const endJobIsMetersShortfall = endJobTargetMetersNum > 0 && endJobActualMetersNum > 0 && endJobActualMetersNum < endJobTargetMetersNum;
  const endJobRecordedKg = outputRollsList.reduce((sum, roll) => sum + (parseFloat(roll.netWeightKg) || 0), 0);
  const endJobExtraShortfall = extraPrintShortfall({
    plan: endJobTargetOrder?.extraPrint,
    printedKg: endJobRecordedKg > 0 ? endJobRecordedKg : (inputPrintedOutputKg === '' ? null : inputPrintedOutputKg),
    printedMeters: inputActualMeters === '' ? null : inputActualMeters
  });

  // Custom Queue Ordering State. Local edits stay on screen until the
  // debounced save is acknowledged, so a server echo cannot jump the list.
  const [queueOrderIds, setQueueOrderIds] = useState(() => {
    const knownIds = (orders || []).map(o => o.id);
    const runningIds = runningPressOrderIds(orders);
    if (initialPressQueueOrder && Array.isArray(initialPressQueueOrder) && initialPressQueueOrder.length > 0) {
      return normalizePressQueue(initialPressQueueOrder, { runningIds, knownIds });
    }
    return normalizePressQueue(knownIds, { runningIds, knownIds });
  });
  const queueOrderRef = useRef(queueOrderIds);
  queueOrderRef.current = queueOrderIds;
  const queueEpochRef = useRef(0);
  const ackedEpochRef = useRef(0);
  const queueStatusTimerRef = useRef(null);
  const reorderSaveRef = useRef(onReorderQueue);
  reorderSaveRef.current = onReorderQueue;
  const queueBatchRef = useRef(null);
  if (!queueBatchRef.current) {
    queueBatchRef.current = createQueueSaveBatch({
      delayMs: 400,
      save: (order) => {
        const saveQueue = reorderSaveRef.current;
        if (!saveQueue) return null;
        return saveQueue(order);
      },
      onStatus: (status) => setQueueSaveStatus(status),
    });
  }

  useEffect(() => () => {
    queueBatchRef.current?.cancel();
    if (queueStatusTimerRef.current) clearTimeout(queueStatusTimerRef.current);
  }, []);

  useEffect(() => {
    setQueueOrderIds(prev => {
      const knownIds = (orders || []).map(o => o.id);
      const runningIds = runningPressOrderIds(orders);
      const localIsAhead = queueEpochRef.current !== ackedEpochRef.current;
      const base = localIsAhead
        ? prev
        : ((initialPressQueueOrder && initialPressQueueOrder.length > 0) ? initialPressQueueOrder : prev);
      const next = normalizePressQueue(base, { runningIds, knownIds });
      return sameQueueIds(prev, next) ? prev : next;
    });
  }, [orders, initialPressQueueOrder]);

  // Derive All Enriched Manufacturing Orders
  const allEnrichedOrders = useMemo(() => {
    const orderMap = new Map((orders || []).map(o => [o.id, o]));

    const orderedList = queueOrderIds
      .map(id => orderMap.get(id))
      .filter(Boolean);

    (orders || []).forEach(o => {
      if (!queueOrderIds.includes(o.id)) {
        orderedList.push(o);
      }
    });

    return orderedList.map(order => {
      const isOverdue = isOrderOverdue(order);
      const reqs = order.materialRequirements || order.rawMaterialRequirements || [];
      const firstFilmReq = reqs.find(r => r.micron && r.micron !== '-') || {};

      // Match Job Master & Rotogravure Cylinder record for Artwork, Structure, Layers, Colors, Repeat, and Width
      const matchedJM = resolveJobMaster({ order, jobMasters }).jobMaster;

      const matchedCylinder = (cylinders || []).find(c => 
        (c.id && (c.id === order.cylinderId || c.id === order.id)) || 
        (c.jobCode && (c.jobCode === order.jobCode || c.jobCode === order.id)) || 
        (c.jobName && (c.jobName || '').toLowerCase().trim() === (order.jobName || '').toLowerCase().trim())
      );

      // Substrate structure resolution: Order (specific order overrides) -> Job Master -> Cylinder -> parsed requirements
      const orderLayers = order.jobDetails?.layers || order.layers || [];
      const jmLayers = matchedJM?.layers || [];
      const cylinderLayers = matchedCylinder?.layers || [];

      const structure = (order.structure && order.structure !== 'PET / PE' && order.structure !== '—' ? order.structure : null) ||
        (orderLayers.length > 0 ? orderLayers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ') : null) ||
        (jmLayers.length > 0 ? jmLayers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ') : null) ||
        (matchedJM?.structure && matchedJM.structure !== 'PET / PE' && matchedJM.structure !== '—' ? matchedJM.structure : null) ||
        (cylinderLayers.length > 0 ? cylinderLayers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ') : null) ||
        (matchedCylinder?.structure && matchedCylinder.structure !== 'PET / PE' && matchedCylinder.structure !== '—' ? matchedCylinder.structure : null) ||
        (reqs.filter(r => r.micron && r.micron !== '-').map(r => `${r.filmType} ${r.micron}µ`).join(' / ')) ||
        '';

      // Width resolution linked to Job Master / Cylinder / Order
      const widthMm = [
        order.printWidthMm,
        order.jobDetails?.printWidthMm,
        recordedPrintWidthMm(matchedJM),
        matchedCylinder?.widthMm,
        matchedCylinder?.printingWidthMm,
        order.widthMm,
        firstFilmReq.widthMm
      ].map((value) => finiteNumber(value)).find((value) => value !== null && value > 0) || 0;

      // Artwork stays with the order, then a job master or cylinder whose file names that job.
      const orderArtwork = order.artworkUrl || order.jobDetails?.artworkUrl || '';
      const masterRow = matchedJM ? {
        ...matchedJM,
        sku: matchedJM.skuCode || order.skuCode || order.jobCode,
        jobName: matchedJM.jobName || order.jobName
      } : null;
      const masterArtwork = displayArtworkUrl(masterRow, cylinders);
      const cylinderArtwork = displayArtworkUrl(matchedCylinder, cylinders);
      const artworkUrl = orderArtwork || masterArtwork || cylinderArtwork || '';

      // Colors resolution linked to Job Master / Cylinder / Order
      const rawColorsCount = order.colorsCount ||
                             order.colors ||
                             order.jobDetails?.colorsCount ||
                             order.cylinderDetails?.colorsCount ||
                             matchedJM?.colorsCount ||
                             matchedJM?.colors ||
                             matchedJM?.colors_count ||
                             matchedJM?.cylinderColors?.length ||
                             matchedCylinder?.colorsCount ||
                             matchedCylinder?.colors ||
                             matchedCylinder?.colorsList?.length ||
                             matchedCylinder?.numberOfColors ||
                             6;
      const colorsCount = parseInt(rawColorsCount, 10) || 6;

      const cylinderColors = order.jobDetails?.cylinderColors ||
                             matchedJM?.cylinderColors ||
                             matchedCylinder?.colorsList ||
                             matchedCylinder?.cylinderColors ||
                             [];

      // Resolve layers from order, structure, jobMasters, or cylinder
      let resolvedLayers = [];
      if (orderLayers.length > 0) {
        resolvedLayers = orderLayers.map(l => {
          const filmType = l.filmType || l.film_type || '';
          const micron = finiteNumber(l.micron);
          const density = getFilmDensity(filmType);
          const gsm = micron !== null && density !== null ? parseFloat((micron * density).toFixed(2)) : 0;
          return { ...l, filmType, micron, density, gsm };
        });
      } else if (order.structure && order.structure !== 'PET / PE' && order.structure !== '—') {
        resolvedLayers = parseStructureLayers(order.structure);
      } else if (jmLayers.length > 0) {
        resolvedLayers = jmLayers.map(l => {
          const filmType = l.filmType || l.film_type || '';
          const micron = finiteNumber(l.micron);
          const density = getFilmDensity(filmType);
          const gsm = micron !== null && density !== null ? parseFloat((micron * density).toFixed(2)) : 0;
          return { ...l, filmType, micron, density, gsm };
        });
      } else if (cylinderLayers.length > 0) {
        resolvedLayers = cylinderLayers.map(l => {
          const filmType = l.filmType || l.film_type || '';
          const micron = finiteNumber(l.micron);
          const density = getFilmDensity(filmType);
          const gsm = micron !== null && density !== null ? parseFloat((micron * density).toFixed(2)) : 0;
          return { ...l, filmType, micron, density, gsm };
        });
      } else if (structure) {
        resolvedLayers = parseStructureLayers(structure);
      }

      // Layer 1 is the Print Layer (printing substrate)
      const firstLayer = orderLayers[0] || {};
      const printLayer = resolvedLayers[0]
        ? {
          filmType: resolvedLayers[0].filmType || '',
          micron: finiteNumber(resolvedLayers[0].micron),
          density: resolvedLayers[0].density || getFilmDensity(resolvedLayers[0].filmType || ''),
          gsm: resolvedLayers[0].gsm || 0
        }
        : (printingLayer(matchedJM)
        ? {
          filmType: printingLayer(matchedJM).filmType || printingLayer(matchedJM).film_type || '',
          micron: finiteNumber(printingLayer(matchedJM).micron),
          density: getFilmDensity(printingLayer(matchedJM).filmType || printingLayer(matchedJM).film_type || ''),
          gsm: 0
        }
        : {
          filmType: order.filmType || firstFilmReq.filmType || firstLayer.filmType || '',
          micron: finiteNumber(order.micron ?? firstLayer.micron ?? firstFilmReq.micron),
          density: getFilmDensity(order.filmType || firstFilmReq.filmType || ''),
          gsm: 0
        });

      const printFilmType = printLayer.filmType || '';
      const printMicron = finiteNumber(printLayer.micron);
      const printDensity = printLayer.density || getFilmDensity(printFilmType);
      const printLayerGsm = printMicron !== null && printDensity !== null
        ? parseFloat((printMicron * printDensity).toFixed(2))
        : 0;

      // Calculate Total Films GSM & Laminate GSM
      const totalFilmsGsm = resolvedLayers.length > 0
        ? resolvedLayers.reduce((sum, l) => sum + (l.gsm || 0), 0)
        : printLayerGsm;

      const inkGsm = parseFloat(order.inkGsm || matchedJM?.inkGsm) || 1.5;
      const adhesiveGsm = (resolvedLayers.length > 1) 
        ? (parseFloat(order.adhesiveGsm || matchedJM?.adhesiveGsm) || 1.5) 
        : 0;

      const totalLaminateGsm = parseFloat((totalFilmsGsm + inkGsm + adhesiveGsm).toFixed(2));

      // Order Weight in KG
      const printQtyKg = parseFloat(order.quantityKg || order.quantity || order.orderQtyKg || 0);

      // Width in meters
      const widthM = widthMm > 0 ? widthMm / 1000 : 0;

      // Surface Area in m² based on Total Laminate GSM (films + ink + adhesive)
      const totalAreaSqm = (totalLaminateGsm > 0 && printQtyKg > 0)
        ? (printQtyKg * 1000) / totalLaminateGsm
        : 0;

      // Exact Target Running Meters for the Print Layer
      const targetMeters = (totalAreaSqm > 0 && widthM > 0)
        ? Math.round(totalAreaSqm / widthM)
        : 0;

      // Print Layer Net KG
      const printLayerNetKg = totalAreaSqm > 0
        ? parseFloat(((totalAreaSqm * printLayerGsm) / 1000).toFixed(2))
        : 0;

      // Check material readiness from inventory & requirements
      let isMaterialReady = true;
      if (reqs.length > 0) {
        isMaterialReady = reqs.every(req => {
          const match = (inventory || []).find(inv => 
            inv.filmType === req.filmType && (inv.availableQtyKg || 0) >= (req.qtyKg || 0)
          );
          return !!match || req.poIssued || order.status === 'In Production' || order.status === 'Scheduled';
        });
      } else if (printFilmType) {
        const match = (inventory || []).find(inv => 
          inv.filmType === printFilmType && (inv.availableQtyKg || 0) >= (printLayerNetKg || 0)
        );
        isMaterialReady = !!match || order.status === 'In Production' || order.status === 'Scheduled';
      }

      // Check if job is actively In Production on the Printing Press
      const matchingProdRecord = (productionRecords || []).find(r => 
        (order.id && (r.orderId === order.id || r.id === order.id)) || 
        (order.jobCode && r.jobCode === order.jobCode)
      );

      const printingStartTime = order.printingStartTime || matchingProdRecord?.printingStartTime || null;
      const printingEndTime = order.printingEndTime || matchingProdRecord?.printingEndTime || null;
      const printingDurationFormatted = order.printingDurationFormatted || matchingProdRecord?.printingDurationFormatted || null;
      const printingDurationMinutes = order.printingDurationMinutes || matchingProdRecord?.printingDurationMinutes || null;

      // Actuals captured at completion (never copy targetMeters into actualMetersPrinted)
      const actualMetersPrinted = finiteNumber(order.actualMetersPrinted ?? matchingProdRecord?.actualMetersPrinted);
      const inkGsmInSpeed = order.inkGsmInSpeed || matchingProdRecord?.inkGsmInSpeed || inkGsm;
      const printedOutputKg = order.printedOutputKg || matchingProdRecord?.qtyFirstPassL1 || printLayerNetKg || printQtyKg;
      const recordedPrintedKg = finiteNumber(order.printedOutputKg ?? matchingProdRecord?.qtyFirstPassL1 ?? matchingProdRecord?.printedOutputKg);
      const recordedPrintedMeters = finiteNumber(order.actualMetersPrinted ?? matchingProdRecord?.actualMetersPrinted);
      const extraPrint = planOrderExtraPrint({
        order,
        orders,
        sfgGoods,
        jobMasters,
        percent: extraPrintPercent
      }).extraPrint;

      // A press run is the order's own open print, not a sibling production record that shares a job code.
      const isCurrentlyInProduction = isActivePrintRun(order);

      const isPrintingCompleted = isPressPrintingCompleted({
        ...order,
        printingEndTime,
        printingStatus: order.printingStatus
      }, matchingProdRecord);

      return {
        ...order,
        widthMm,
        micron: printMicron,
        printFilmType,
        printLayerGsm,
        totalLaminateGsm,
        totalAreaSqm: Math.round(totalAreaSqm),
        printLayerNetKg,
        structure,
        artworkUrl,
        colorsCount,
        cylinderColors,
        isOverdue,
        isMaterialReady,
        isCurrentlyInProduction,
        isPrintingCompleted,
        printingStartTime,
        printingEndTime,
        printingDurationMinutes,
        printingDurationFormatted,
        actualMetersPrinted,
        inkGsmInSpeed,
        printedOutputKg,
        targetMeters,
        printQtyKg,
        extraPrint,
        plannedPrintKg: extraPrint?.targetKg ?? printQtyKg,
        plannedPrintMeters: extraPrint?.hasPrintLine && extraPrint.targetMeters !== null ? extraPrint.targetMeters : targetMeters,
        recordedPrintedKg,
        recordedPrintedMeters,
        extraPrintShortfall: extraPrintShortfall({
          plan: extraPrint,
          printedKg: recordedPrintedKg,
          printedMeters: recordedPrintedMeters
        }),
        priorityTag: isCurrentlyInProduction 
          ? 'IN PRODUCTION' 
          : isOverdue 
          ? 'OVERDUE' 
          : !isMaterialReady 
          ? 'MATERIAL PENDING' 
          : isPrintingCompleted 
          ? 'PRINTING COMPLETED' 
          : 'READY'
      };
    });
  }, [orders, inventory, jobMasters, cylinders, productionRecords, queueOrderIds, sfgGoods, extraPrintPercent]);

  // Do not open the Active Print Run modal when the queue or the order list
  // changes. allEnrichedOrders is a new array on every reorder, and syncing
  // the running job from that used to pop the modal after one arrow click.
  const activeRunningJobRef = useRef(activeRunningJob);
  activeRunningJobRef.current = activeRunningJob;
  useEffect(() => {
    const next = resolveActiveRunModal(activeRunningJobRef.current, {
      type: 'queue-refresh',
      savedJob: initialPressActiveRunningJob,
    });
    if (next !== activeRunningJobRef.current) setActiveRunningJobState(next);
  }, [initialPressActiveRunningJob]);

  // Keep an already-open run in step with its order.
  useEffect(() => {
    if (activeRunningJob && allEnrichedOrders && allEnrichedOrders.length > 0) {
      const fresh = allEnrichedOrders.find(o => o.id === activeRunningJob.id);
      if (fresh && (fresh.orderQtyKg !== activeRunningJob.orderQtyKg || fresh.structure !== activeRunningJob.structure)) {
        setActiveRunningJobState(fresh);
      }
    }
  }, [allEnrichedOrders, activeRunningJob]);

  // 1. Ready Queue Orders (Active & Unfinished Jobs Only)
  // Active/Running jobs ('In Production') are locked at the top of the press execution queue
  const readyQueueOrders = useMemo(() => {
    const unfinished = allEnrichedOrders.filter(order => !order.isPrintingCompleted);
    const inProduction = unfinished.filter(order => order.isCurrentlyInProduction);
    const waiting = unfinished.filter(order => !order.isCurrentlyInProduction);
    return [...inProduction, ...waiting];
  }, [allEnrichedOrders]);

  // 2. Completed Printing Orders (Finished Press Jobs Only)
  const completedPrintingOrders = useMemo(() => {
    return allEnrichedOrders
      .filter(order => order.isPrintingCompleted)
      .sort((a, b) => new Date(b.printingEndTime || 0) - new Date(a.printingEndTime || 0));
  }, [allEnrichedOrders]);

  // Filtered Ready Queue View
  const filteredQueue = useMemo(() => {
    return readyQueueOrders.filter(order => {
      if (focusOrderId && String(order.id) === focusOrderId) return true;
      // Search query filter
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesJobName = (order.jobName || '').toLowerCase().includes(q);
        const matchesClient = (order.clientName || '').toLowerCase().includes(q);
        const matchesJobCode = String(order.jobCode || '').toLowerCase().includes(q);
        const matchesId = String(order.id || '').toLowerCase().includes(q);
        if (!matchesJobName && !matchesClient && !matchesJobCode && !matchesId) return false;
      }
      // Machine filter
      if (selectedMachineFilter !== 'All') {
        const assignedMachine = activeMachineSelection[order.id] || order.machineId || rotogravureMachines[0]?.id;
        if (assignedMachine !== selectedMachineFilter) return false;
      }
      // Status filter
      if (statusFilter === 'In Production' && !order.isCurrentlyInProduction) return false;
      if (statusFilter === 'Ready' && (order.isCurrentlyInProduction || !order.isMaterialReady || order.isOverdue)) return false;
      if (statusFilter === 'Overdue' && (!order.isOverdue || order.isCurrentlyInProduction)) return false;
      if (statusFilter === 'Material Pending' && (order.isMaterialReady || order.isCurrentlyInProduction)) return false;
      return true;
    });
  }, [readyQueueOrders, searchQuery, selectedMachineFilter, statusFilter, activeMachineSelection, rotogravureMachines, focusOrderId]);

  // Filtered Completed Jobs View
  const filteredCompleted = useMemo(() => {
    return completedPrintingOrders.filter(order => {
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase().trim();
        const matchesJobName = (order.jobName || '').toLowerCase().includes(q);
        const matchesClient = (order.clientName || '').toLowerCase().includes(q);
        const matchesJobCode = String(order.jobCode || order.id || '').toLowerCase().includes(q);
        if (!matchesJobName && !matchesClient && !matchesJobCode) return false;
      }
      if (selectedMachineFilter !== 'All') {
        const assignedMachine = order.machineId || rotogravureMachines[0]?.id;
        if (assignedMachine !== selectedMachineFilter) return false;
      }
      return true;
    });
  }, [completedPrintingOrders, searchQuery, selectedMachineFilter, rotogravureMachines]);

  // KPI Metrics for Completed Jobs
  const completedMetrics = useMemo(() => {
    const totalJobs = completedPrintingOrders.length;
    const totalMeters = completedPrintingOrders.reduce((sum, o) => sum + (parseFloat(o.actualMetersPrinted) || 0), 0);
    const totalKg = completedPrintingOrders.reduce((sum, o) => sum + (parseFloat(o.printedOutputKg) || o.printQtyKg || 0), 0);
    const totalDurationMins = completedPrintingOrders.reduce((sum, o) => sum + (parseFloat(o.printingDurationMinutes) || 0), 0);
    const avgDurationMins = totalJobs > 0 ? Math.round(totalDurationMins / totalJobs) : 0;
    const avgHours = Math.floor(avgDurationMins / 60);
    const avgMins = avgDurationMins % 60;
    const avgFormatted = avgHours > 0 ? `${avgHours}h ${avgMins}m` : `${avgMins}m`;

    return {
      totalJobs,
      totalMeters,
      totalKg,
      avgFormatted
    };
  }, [completedPrintingOrders]);

  // Live Timer Effect for Active Running Job
  useEffect(() => {
    if (!activeRunningJob || !activeRunningJob.printingStartTime) {
      setLiveElapsedSeconds(0);
      return;
    }

    const startTimestamp = new Date(activeRunningJob.printingStartTime).getTime();
    const updateElapsed = () => {
      const now = Date.now();
      const diffSecs = Math.max(0, Math.floor((now - startTimestamp) / 1000));
      setLiveElapsedSeconds(diffSecs);
    };

    updateElapsed();
    const interval = setInterval(updateElapsed, 1000);
    return () => clearInterval(interval);
  }, [activeRunningJob]);

  // Format live seconds as HH:MM:SS
  const formatLiveSeconds = (totalSeconds) => {
    const hrs = Math.floor(totalSeconds / 3600);
    const mins = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    return `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  };

  const rememberQueue = (next, { immediate = false, runningIds = runningPressOrderIds(orders) } = {}) => {
    const knownIds = (orders || []).map((order) => order.id);
    const normalized = normalizePressQueue(next, { runningIds, knownIds });
    queueOrderRef.current = normalized;
    queueEpochRef.current += 1;
    const epoch = queueEpochRef.current;
    setQueueOrderIds((prev) => (sameQueueIds(prev, normalized) ? prev : normalized));
    setQueueSaveStatus(immediate ? 'saving' : 'pending');
    const batch = queueBatchRef.current;
    const pending = immediate ? batch.flushNow(normalized, epoch) : batch.push(normalized, epoch);
    Promise.resolve(pending).then((savedEpoch) => {
      if (typeof savedEpoch === 'number' && savedEpoch >= ackedEpochRef.current) {
        ackedEpochRef.current = savedEpoch;
      }
      setQueueSaveStatus('saved');
      if (queueStatusTimerRef.current) clearTimeout(queueStatusTimerRef.current);
      queueStatusTimerRef.current = setTimeout(() => setQueueSaveStatus('idle'), 8000);
    }).catch(() => {
      setQueueSaveStatus('failed');
    });
    return normalized;
  };

  // Arrow, drag, and move-to-top change the sequence only. resolveActiveRunModal
  // refuses to open the run from those gestures, including when the list re-renders.
  const noteReorderDoesNotOpenRun = (kind) => {
    const next = resolveActiveRunModal(activeRunningJob, { type: kind });
    if (next !== activeRunningJob) setActiveRunningJobState(next);
  };

  const handleMoveQueueItem = (orderId, direction, event) => {
    guardReorderEvent(event);
    noteReorderDoesNotOpenRun(direction === 'top' ? 'move-top' : 'arrow');
    if (!canRearrangeQueue) return;
    const result = movePressQueueItem(queueOrderRef.current, orderId, direction, {
      runningIds: runningPressOrderIds(orders),
      visibleIds: filteredQueue.map((order) => order.id),
    });
    if (!result.moved) return;
    rememberQueue(result.order);
  };

  const handleDropQueueItem = (draggedId, targetId, event) => {
    guardReorderEvent(event);
    noteReorderDoesNotOpenRun('drag');
    setDropTargetId(null);
    if (!canRearrangeQueue) return;
    const result = dropPressQueueItem(queueOrderRef.current, draggedId, targetId, {
      runningIds: runningPressOrderIds(orders),
    });
    if (!result.moved) return;
    rememberQueue(result.order);
  };

  const openActiveRunModal = (order, type = 'view-run') => {
    const next = resolveActiveRunModal(null, { type, job: order });
    if (!next) return;
    setActiveRunningJob(next);
    setPrintRunBlock(null);
  };

  const showRunningJob = (order) => {
    if (!order) return;
    choosePressTab('queue');
    openActiveRunModal(order, 'view-run');
  };

  // Start Job Handler. The press confirms the save before the job is pinned as running.
  const handleStartJobClick = async (order) => {
    const assignedMachineId = activeMachineSelection[order.id] || order.machineId || rotogravureMachines[0]?.id || 'MAC-ROTO-1';
    const localConflict = findActivePrintConflict(orders, { orderId: order.id, machineId: assignedMachineId });
    if (localConflict) {
      setPrintRunBlock(localConflict);
      return;
    }
    const startTime = new Date().toISOString();
    const startedOrder = {
      ...order,
      status: 'In Production',
      printingStatus: 'In Production',
      machineId: assignedMachineId,
      printingStartTime: startTime,
      printingEndTime: null
    };

    try {
      if (onStartJob) {
        await onStartJob(startedOrder, assignedMachineId, startTime);
      } else if (onUpdateOrder) {
        await onUpdateOrder(startedOrder);
      }
    } catch (err) {
      const parsed = parseActivePrintRunConflict(err);
      if (parsed) setPrintRunBlock(parsed);
      return;
    }

    const pinRunning = runningPressOrderIds([
      startedOrder,
      ...(orders || []).filter((item) => item.id !== order.id),
    ]);
    rememberQueue([order.id, ...queueOrderRef.current.filter((id) => id !== order.id)], {
      immediate: true,
      runningIds: pinRunning,
    });
    openActiveRunModal(startedOrder, 'start-job');
    setPrintRunBlock(null);
  };

  // Sync inputRollsList whenever activeRunningJob is opened or updated
  useEffect(() => {
    if (activeRunningJob) {
      if (Array.isArray(activeRunningJob.inputRollsList) && activeRunningJob.inputRollsList.length > 0) {
        setInputRollsList(activeRunningJob.inputRollsList);
      } else {
        const initialList = [
          {
            id: `in-roll-${Date.now()}-1`,
            barcodeId: '',
            filmType: '',
            micron: '',
            widthMm: '',
            initialWeightKg: '',
            consumedWeightKg: ''
          }
        ];
        setInputRollsList(initialList);
      }
    }
  }, [activeRunningJob?.id]);

  // Live autosave for the active print run. One pending write, not one request per keystroke.
  const saveProgressRef = useRef(onSavePrintProgress);
  saveProgressRef.current = onSavePrintProgress;
  const progressState = useRef({ timer: null, pending: null, inflight: false });
  const activeRunRef = useRef(activeRunningJob);
  activeRunRef.current = activeRunningJob;

  const cancelPrintProgress = () => {
    const state = progressState.current;
    if (state.timer) clearTimeout(state.timer);
    state.timer = null;
    state.pending = null;
    setIsAutosavingRolls(false);
  };

  const flushPrintProgress = () => {
    const state = progressState.current;
    const job = state.pending;
    state.pending = null;
    if (!job) return;
    const latest = activeRunRef.current;
    if (!latest || latest.id !== job.id || !isActivePrintRun(latest)) {
      setIsAutosavingRolls(false);
      return;
    }
    const save = saveProgressRef.current;
    if (!save) return;
    state.inflight = true;
    Promise.resolve(save(job))
      .then(() => {
        if (!progressState.current.pending) {
          setIsAutosavingRolls(false);
          setLastAutosavedTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        }
      })
      .catch(() => {
        setIsAutosavingRolls(false);
      })
      .finally(() => {
        progressState.current.inflight = false;
        if (progressState.current.pending) flushPrintProgress();
      });
  };

  useEffect(() => () => {
    if (progressState.current.timer) clearTimeout(progressState.current.timer);
  }, []);

  useEffect(() => {
    if (activeRunningJob && isActivePrintRun(activeRunningJob)) return undefined;
    const state = progressState.current;
    if (state.timer) {
      clearTimeout(state.timer);
      state.timer = null;
    }
    state.pending = null;
    return undefined;
  }, [activeRunningJob]);

  const handleAutosaveInputRolls = (updatedList) => {
    setInputRollsList(updatedList);
    if (!activeRunningJob || !isActivePrintRun(activeRunningJob)) {
      setIsAutosavingRolls(false);
      return;
    }
    setIsAutosavingRolls(true);
    const updatedJob = {
      ...activeRunningJob,
      inputRollsList: updatedList
    };
    setActiveRunningJobState(updatedJob);
    const state = progressState.current;
    state.pending = updatedJob;
    if (state.timer) clearTimeout(state.timer);
    state.timer = setTimeout(() => {
      state.timer = null;
      if (!state.inflight) flushPrintProgress();
    }, 500);
  };

  const handleInputRollBarcodeChangeActiveRun = (bId, index) => {
    const cleanId = bId.trim();
    let updatedList = [];
    if (!cleanId) {
      setFifoPickNote('');
      updatedList = inputRollsList.map((r, i) => i === index ? {
        id: r.id || `in-roll-${Date.now()}-${i + 1}`,
        barcodeId: '',
        filmType: '',
        micron: '',
        widthMm: '',
        initialWeightKg: '',
        consumedWeightKg: '',
        lengthMetersBefore: '',
        metersRun: '',
        balanceLengthMeters: ''
      } : r);
    } else {
      const matched = (inventoryRolls || []).find(r => 
        (r.barcodeId && String(r.barcodeId).toLowerCase().trim() === cleanId.toLowerCase()) || 
        (r.id && String(r.id).toLowerCase().trim() === cleanId.toLowerCase())
      );

      if (matched) {
        const choice = acceptNewerBarcodeChoice(matched, inventoryRolls, {
          rollsByCode: rollsByBarcode(inventoryRolls),
          enforce: getInventoryAgeingSettings().enforceFifoStrictly !== false
        });
        if (!choice.ok) return;
        setFifoPickNote(choice.warning
          ? `${choice.warning.message} You can still run this newer barcode.`
          : '');
        updatedList = inputRollsList.map((r, i) => i === index ? scannedInputRoll(r, matched, bId, inventory) : r);
      } else {
        setFifoPickNote('');
        updatedList = inputRollsList.map((r, i) => i === index ? {
          ...r,
          barcodeId: bId,
          filmType: '',
          micron: '',
          widthMm: '',
          initialWeightKg: '',
          consumedWeightKg: '',
          lengthMetersBefore: '',
          metersRun: '',
          balanceLengthMeters: ''
        } : r);
      }
    }
    handleAutosaveInputRolls(updatedList);
  };

  const handleInputRollFieldChangeActiveRun = (index, field, value) => {
    if (field === 'balanceLengthMeters' || field === 'isManualBalance') return;
    const updatedList = inputRollsList.map((r, i) => {
      if (i !== index) return r;
      const next = {
        ...r,
        [field]: value
      };
      return (field === 'metersRun' || field === 'consumedWeightKg' || field === 'lengthMetersBefore')
        ? stampInputRollMeters(next)
        : next;
    });
    handleAutosaveInputRolls(updatedList);
  };

  const handleAddInputRollActiveRun = () => {
    const updatedList = [
      ...inputRollsList,
      {
        id: `in-roll-${Date.now()}-${inputRollsList.length + 1}`,
        barcodeId: '',
        filmType: '',
        micron: '',
        widthMm: '',
        initialWeightKg: '',
        consumedWeightKg: ''
      }
    ];
    handleAutosaveInputRolls(updatedList);
  };

  const handleDeleteInputRollActiveRun = (index) => {
    const updatedList = inputRollsList.filter((_, i) => i !== index);
    handleAutosaveInputRolls(updatedList);
  };

  // Handle Barcode Scan / Change on Input Film Roll (Auto-prefills Substrate, Micron, Width & Weight)
  const handleInputRollBarcodeChange = (bId, index) => {
    const cleanId = bId.trim();
    if (!cleanId) {
      setInputRollsList(prev => prev.map((r, i) => i === index ? { ...r, barcodeId: bId } : r));
      return;
    }

    const matched = (inventoryRolls || []).find(r => 
      (r.barcodeId && String(r.barcodeId).toLowerCase().trim() === cleanId.toLowerCase()) || 
      (r.id && String(r.id).toLowerCase().trim() === cleanId.toLowerCase())
    );

    if (matched) {
      setInputRollsList(prev => prev.map((r, i) => i === index ? scannedInputRoll(r, matched, bId, inventory) : r));
    } else {
      setInputRollsList(prev => prev.map((r, i) => i === index ? { ...r, barcodeId: bId } : r));
    }
  };

  const openHoldModal = (order) => {
    cancelPrintProgress();
    const rolls = (Array.isArray(order?.inputRollsList) && order.inputRollsList.length
      ? order.inputRollsList
      : inputRollsList
    ).map((roll) => ({ ...roll }));
    setHoldTargetOrder(order);
    setHoldReason('');
    setHoldNote('');
    setHoldMeters('');
    setHoldPrintedKg('');
    setHoldUsable('');
    setHoldRolls(rolls.length ? rolls : [{
      id: `hold-roll-${Date.now()}`,
      barcodeId: '',
      filmType: '',
      initialWeightKg: '',
      consumedWeightKg: '',
      lengthMetersBefore: '',
      metersRun: '',
      balanceLengthMeters: ''
    }]);
    setIsHoldModalOpen(true);
  };

  const handleConfirmHold = async () => {
    if (!holdTargetOrder || isSubmittingHold) return;
    const check = validatePrintHold({
      reason: holdReason,
      note: holdNote,
      meters: holdMeters,
      printedKg: holdPrintedKg,
      usable: holdUsable === 'yes' ? true : holdUsable === 'no' ? false : undefined,
      inputRolls: holdRolls
    });
    if (!check.ok) {
      alert(check.error);
      return;
    }
    setIsSubmittingHold(true);
    cancelPrintProgress();
    try {
      const press = rotogravureMachines.find((machine) => machine.id === holdTargetOrder.machineId);
      const rollsForSave = holdRolls.map((roll) => linkInputRoll(roll, inventoryRolls, inventory));
      const kg = check.value.printedKg;
      const result = await onHoldJob(holdTargetOrder, {
        ...check.value,
        inputRollsList: rollsForSave,
        outputRolls: check.value.usable ? [{
          netWeightKg: kg,
          lengthMeters: check.value.meters,
          filmType: rollsForSave[0]?.filmType || holdTargetOrder.printFilmType || ''
        }] : [],
        operatorName: currentUser?.fullName || currentUser?.username || '',
        machineName: press?.name || '',
        filmType: rollsForSave[0]?.filmType || holdTargetOrder.printFilmType || '',
        micron: finiteNumber(rollsForSave[0]?.micron) ?? holdTargetOrder.micron,
        widthMm: finiteNumber(rollsForSave[0]?.widthMm) ?? holdTargetOrder.widthMm,
        storageBay: 'SFG Store (Pre-Lamination)'
      });
      const balanceRolls = Array.isArray(result?.balanceRolls) ? result.balanceRolls : [];
      const printedRolls = Array.isArray(result?.printedRolls) ? result.printedRolls : [];
      const warnings = Array.isArray(result?.consumptionWarnings) ? result.consumptionWarnings : [];
      if (warnings.length) {
        alert(`Some film rolls were not posted to the item ledger:\n${warnings.map((warning) => `• ${warning.barcode}: ${warning.reason}`).join('\n')}`);
      }
      setIsHoldModalOpen(false);
      setHoldTargetOrder(null);
      setActiveRunningJob(null);
      setCompletionSummary({
        jobName: holdTargetOrder.jobName,
        jobCode: holdTargetOrder.jobCode || holdTargetOrder.id,
        orderId: holdTargetOrder.id,
        clientName: holdTargetOrder.clientName || holdTargetOrder.customerName || '',
        filmType: rollsForSave[0]?.filmType || '',
        meters: check.value.meters,
        printedRolls: rollsEligibleForBarcodeLabel(printedRolls),
        balanceRolls: rollsEligibleForBarcodeLabel(withEnteredBalanceMeters(balanceRolls, rollsForSave)),
        consumedRolls: rollsForSave,
        outputRecorded: true,
        inventoryRolls,
        inventory,
        notice: check.value.usable
          ? 'Printed rolls were saved to the SFG store. Print the balance-roll tag below.'
          : `Printed quantity was saved to the QC Hold Store (${check.value.reason}). Print the balance-roll tag below.`
      });
    } catch (err) {
      if (!err?.alreadyAlerted) alert(err?.message || 'The print job was not held.');
    } finally {
      setIsSubmittingHold(false);
    }
  };

  const openRestartModal = (order) => {
    const selected = activeMachineSelection[order.id];
    const same = selected || order.machineId || rotogravureMachines[0]?.id || '';
    const sameFree = !findActivePrintConflict(orders, { orderId: order.id, machineId: same });
    const fallback = rotogravureMachines.find((machine) => !findActivePrintConflict(orders, { orderId: order.id, machineId: machine.id }));
    setRestartTargetOrder(order);
    setRestartMachineId(sameFree ? same : (fallback?.id || same));
    setIsRestartModalOpen(true);
  };

  const handleConfirmRestart = async () => {
    if (!restartTargetOrder || isSubmittingRestart) return;
    if (!restartMachineId) {
      alert('Choose a printing machine.');
      return;
    }
    const conflict = findActivePrintConflict(orders, { orderId: restartTargetOrder.id, machineId: restartMachineId });
    if (conflict) {
      setPrintRunBlock(conflict);
      return;
    }
    setIsSubmittingRestart(true);
    try {
      const started = await onRestartHeldJob(restartTargetOrder, restartMachineId);
      setIsRestartModalOpen(false);
      setRestartTargetOrder(null);
      if (started) openActiveRunModal(started, 'restart');
    } catch (err) {
      const parsed = parseActivePrintRunConflict(err);
      if (parsed) setPrintRunBlock(parsed);
      else if (!err?.alreadyAlerted) alert(err?.message || 'The held print job was not restarted.');
    } finally {
      setIsSubmittingRestart(false);
    }
  };

  // Initiate End Job: Open Pop-up & Prefill Shop Floor Inputs
  const handleInitiateEndJob = (order) => {
    const rollsToValidate = (Array.isArray(order?.inputRollsList) && order.inputRollsList.length > 0)
      ? order.inputRollsList
      : (Array.isArray(activeRunningJob?.inputRollsList) && activeRunningJob.inputRollsList.length > 0)
        ? activeRunningJob.inputRollsList
        : inputRollsList;

    const rollErrors = validateInputFilmRolls(rollsToValidate, inventoryRolls, { earlierBarcodes: earlierRunBarcodes(order) });
    if (rollErrors.length > 0) {
      alert("⚠️ Cannot complete press run. Please resolve the following Input Film Substrate Rolls errors first:\n\n" + rollErrors.map(err => `• ${err}`).join('\n'));
      return;
    }

    setEndJobTargetOrder(order);
    setInputActualMeters('');
    setInputInkGsm('');
    setInputPlainSettingKg('');
    setInputPrintingWastageKg('');
    setInputPrintingWasteMeters('');

    setEndJobMachineId('');
    setEndJobOperator('');
    setEndJobShift('');
    setEndJobWarningReason('');
    setEndJobFilmOverrideReason('');
    setEndJobGuardrail(null);
    const assignedPress = rotogravureMachines.find((machine) => machine.id === order.machineId);
    if (assignedPress) {
      setEndJobMachineId(assignedPress.id);
      const assignedOperator = String(assignedPress.operator || '').trim();
      if (assignedOperator && assignedOperator !== 'Plant Operator') setEndJobOperator(assignedOperator);
    }

    setInputPrintedOutputKg('');
    setOutputRollsList([
      { id: `roll-${Date.now()}-1`, rollNo: 1, netWeightKg: '', lengthMeters: '' }
    ]);

    const grnCode = (order.jobCode || order.id || 'ORD').replace(/[^a-zA-Z0-9-]/g, '');
    if (Array.isArray(order.inputRollsList) && order.inputRollsList.length > 0) {
      setInputRollsList(order.inputRollsList);
    } else if (Array.isArray(activeRunningJob?.inputRollsList) && activeRunningJob.inputRollsList.length > 0) {
      setInputRollsList(activeRunningJob.inputRollsList);
    } else if (Array.isArray(inputRollsList) && inputRollsList.length > 0) {
      // Keep existing inputRollsList
    } else {
      setInputRollsList([
        {
          id: `in-roll-${Date.now()}-1`,
          barcodeId: '',
          filmType: '',
          micron: '',
          widthMm: '',
          initialWeightKg: '',
          consumedWeightKg: ''
        }
      ]);
    }

    setInputOperatorNotes('');
    setPrintLessApproved(false);
    setEndJobStep('input');
    setIsEndJobModalOpen(true);
  };

  // Proceed to Confirmation Step
  const handleProceedToConfirmation = (e) => {
    e.preventDefault();
    const actualNum = parseFloat(inputActualMeters);
    if (!inputActualMeters || isNaN(actualNum) || actualNum <= 0) {
      alert("Please enter a valid number for 'Actual Meters Printed'.");
      return;
    }
    const printedMeterErrors = printedRollMeterErrors(outputRollsList);
    const balanceMeterErrors = balanceRollMeterErrors(inputRollsList);
    if (printedMeterErrors.length || balanceMeterErrors.length) {
      alert([...printedMeterErrors, ...balanceMeterErrors].join('\n'));
      return;
    }
    if (!inputInkGsm || parseFloat(inputInkGsm) <= 0) {
      alert("Please enter a valid 'Ink GSM (In Speed)'.");
      return;
    }
    const plainSettingKg = parseOptionalKg(inputPlainSettingKg);
    const printingWastageKg = parseOptionalKg(inputPrintingWastageKg);
    if (plainSettingKg === null) {
      alert("Printing Plain Setting (kg) must be a number that is zero or greater.");
      return;
    }
    if (printingWastageKg === null) {
      alert("Printing Wastage (kg) must be a number that is zero or greater.");
      return;
    }
    const printingWasteMetersNum = finiteNumber(inputPrintingWasteMeters);
    if (printingWasteMetersNum === null || printingWasteMetersNum < 0) {
      alert("Please enter Printing Waste Meters (m) (enter 0 if none).");
      return;
    }

    const totalRollsKg = outputRollsList.reduce((sum, r) => sum + (parseFloat(r.netWeightKg) || 0), 0);
    if (outputRollsList.length === 0 || totalRollsKg <= 0) {
      alert("Please enter valid net weight (kg) for at least one printed output roll.");
      return;
    }

    const rollErrors = validateInputFilmRolls(inputRollsList, inventoryRolls, { earlierBarcodes: earlierRunBarcodes(endJobTargetOrder) });
    if (rollErrors.length > 0) {
      alert("⚠️ Input Film Substrate Roll validation failed:\n\n" + rollErrors.map(err => `• ${err}`).join('\n'));
      return;
    }

    // Automatically sync total weight from roll breakdown
    setInputPrintedOutputKg(String(totalRollsKg.toFixed(2)));

    const result = evaluateEndJobGuardrail();
    setEndJobGuardrail(result);
    if (result.blocks.length || (result.filmTypeBlocks.length && !canOverrideFilmType(currentUser))) {
      return;
    }

    setEndJobStep('confirm');
  };

  const evaluateEndJobGuardrail = () => {
    const totalRollsKg = outputRollsList.reduce((sum, roll) => sum + (parseFloat(roll.netWeightKg) || 0), 0);
    const totalInputConsumedKg = inputRollsList.reduce((sum, roll) => sum + (parseFloat(roll.consumedWeightKg) || 0), 0);
    const plainSettingKg = parseOptionalKg(inputPlainSettingKg) || 0;
    const printingWastageKg = parseOptionalKg(inputPrintingWastageKg) || 0;
    const startTimeMs = new Date(endJobTargetOrder?.printingStartTime || Date.now()).getTime();
    const durationMinutes = Math.max(1, Math.round((Date.now() - startTimeMs) / 60000));
    const press = rotogravureMachines.find((machine) => machine.id === endJobMachineId);
    return validateProductionEntry({
      context: 'end-press',
      order: endJobTargetOrder,
      jobMasters,
      limits: guardrailLimits,
      role: currentUser,
      inventory,
      inventoryRolls,
      densities: getFilmSubstrateMap(),
      entry: {
        orderId: endJobTargetOrder?.id,
        machineName: press?.name || '',
        operatorName: endJobOperator.trim(),
        shift: endJobShift,
        meters: finiteNumber(inputActualMeters),
        printInputKg: totalInputConsumedKg,
        printedOutputKg: totalRollsKg,
        printingScrapKg: plainSettingKg + printingWastageKg,
        durationMinutes,
        ratedSpeedMpm: press?.maxSpeedMpm,
        ratedSpeedConfigured: press?.maxSpeedRecorded === true,
        inputRolls: inputRollsList,
        orderQtyKg: finiteNumber(endJobTargetOrder?.orderQtyKg ?? endJobTargetOrder?.quantityKg ?? endJobTargetOrder?.quantity),
        quantityKg: totalRollsKg,
        goodKg: totalRollsKg,
        scrapKg: plainSettingKg + printingWastageKg,
        targetMeters: endJobInclusiveMeters ?? finiteNumber(endJobTargetOrder?.targetMeters)
      }
    });
  };

  // Final Confirmation & Database Save Handler
  const handleConfirmEndJobSave = async () => {
    if (!endJobTargetOrder) return;
    setIsSubmittingEndJob(true);

    try {
      const rollErrors = validateInputFilmRolls(inputRollsList, inventoryRolls, { earlierBarcodes: earlierRunBarcodes(endJobTargetOrder) });
      if (rollErrors.length > 0) {
        alert("⚠️ Cannot complete press run. Input film roll validation failed:\n\n" + rollErrors.map(err => `• ${err}`).join('\n'));
        setIsSubmittingEndJob(false);
        return;
      }

      const guardrailResult = evaluateEndJobGuardrail();
      const guardrailDecision = decideGuardrailSave(guardrailResult, {
        role: currentUser,
        warningReason: endJobWarningReason,
        filmTypeOverrideReason: endJobFilmOverrideReason,
        overrideBy: currentUser?.name || currentUser?.role || ''
      });
      setEndJobGuardrail(guardrailResult);
      if (!guardrailDecision.ok) {
        setIsSubmittingEndJob(false);
        return;
      }
      const press = rotogravureMachines.find((machine) => machine.id === endJobMachineId);
      const pressName = press?.name || '';
      const pressOperator = endJobOperator.trim();

      const endTime = new Date().toISOString();
      const startTimeMs = new Date(endJobTargetOrder.printingStartTime || Date.now() - 3600000).getTime();
      const durationMinutes = Math.max(1, Math.round((new Date(endTime).getTime() - startTimeMs) / 60000));
      const durationHours = Math.floor(durationMinutes / 60);
      const remainingMins = durationMinutes % 60;
      const durationFormatted = durationHours > 0 ? `${durationHours}h ${remainingMins}m` : `${durationMinutes}m`;

      const actualMetersNum = finiteNumber(inputActualMeters);
      const inkGsmNum = finiteNumber(inputInkGsm);
      const totalRollsKg = outputRollsList.reduce((sum, r) => sum + (parseFloat(r.netWeightKg) || 0), 0);
      const outputKgNum = totalRollsKg > 0 ? totalRollsKg : (parseFloat(inputPrintedOutputKg) || 0);

      // Determine routing: Reverse Printing Job -> Lamination Machine, Surface Printing Job -> Slitting Machine
      const matchingJM = resolveJobMaster({ order: endJobTargetOrder, jobMasters }).jobMaster;
      const printTypeStr = (endJobTargetOrder.printType || matchingJM?.printing || matchingJM?.printType || endJobTargetOrder.printingType || '').toLowerCase();
      const jobTypeStr = (endJobTargetOrder.jobType || matchingJM?.jobType || '').toLowerCase();
      const lamStructureStr = (endJobTargetOrder.laminateStructure || matchingJM?.laminateStructure || endJobTargetOrder.substrateStructure || matchingJM?.substrateStructure || '').toLowerCase();

      const isReverseJob = printTypeStr.includes('reverse') || 
                           jobTypeStr.includes('reverse') || 
                           lamStructureStr.includes('metpet') || 
                           lamStructureStr.includes('foil') || 
                           lamStructureStr.includes('/') ||
                           (!printTypeStr.includes('surface') && (endJobTargetOrder.colorsCount || 0) > 0);

      const nextProcessName = isReverseJob ? 'Lamination Machine' : 'Slitting Machine';
      const grnCode = (endJobTargetOrder.jobCode || endJobTargetOrder.id || 'ORD-000').replace(/[^a-zA-Z0-9-]/g, '');

      // Create SFG Barcode Rolls for Database Storage & Automatic Printing
      const createdSfgRolls = [];

      for (let idx = 0; idx < outputRollsList.length; idx++) {
        const rItem = outputRollsList[idx];
        const rollSeqNo = idx + 1;
        const rollWeight = parseFloat(rItem.netWeightKg) || 0;
        if (rollWeight <= 0) continue;

        const barcodeId = printedRollBarcode(endJobTargetOrder.jobCode, endJobTargetOrder.id, rollSeqNo);

        const sfgRollObj = {
          id: barcodeId,
          barcodeId: barcodeId,
          sfgBatchCode: barcodeId,
          grnNo: `PRINT-RUN-${grnCode}`,
          rollType: 'SEMI_FINISHED_GOODS',
          category: 'Semi-Finished Goods (SFG)',
          sfgType: 'Printed Rolls',
          itemName: `${endJobTargetOrder.jobName} - Printed SFG Roll ${rollSeqNo}`,
          jobName: endJobTargetOrder.jobName,
          jobCode: endJobTargetOrder.jobCode || endJobTargetOrder.id,
          orderId: endJobTargetOrder.id,
          customerName: endJobTargetOrder.clientName || endJobTargetOrder.customerName || '',
          clientName: endJobTargetOrder.clientName || endJobTargetOrder.customerName || '',
          filmType: guardrailDecision.fields.printFilmType || inputRollsList[0]?.filmType || '',
          micron: guardrailDecision.fields.printMicron ?? finiteNumber(inputRollsList[0]?.micron),
          widthMm: guardrailDecision.fields.printWidthMm ?? finiteNumber(inputRollsList[0]?.widthMm),
          unit: 'Kg',
          packagingType: 'Roll',
          unitNo: rollSeqNo,
          rollNo: rollSeqNo,
          totalUnits: outputRollsList.length,
          netWeightKg: rollWeight,
          grossWeightKg: finiteNumber(rItem.grossWeightKg) ?? rollWeight,
          tareWeightKg: finiteNumber(rItem.tareWeightKg),
          totalNetKg: rollWeight,
          availableWeightKg: rollWeight,
          availableKg: rollWeight,
          consumedKg: 0,
          lengthMeters: lengthForPrintedRoll(rItem),
          purchaseRatePerKg: Number(endJobTargetOrder.rate || endJobTargetOrder.unitPrice || 0),
          unitPrice: Number(endJobTargetOrder.rate || endJobTargetOrder.unitPrice || 0),
          stationId: 'PRINTING_PRESS_REWINDER',
          machineName: pressName,
          operatorName: pressOperator,
          nextProcess: nextProcessName,
          processStage: 'PRINTED_SFG',
          status: 'In Stock (SFG)',
          qcStatus: 'Approved',
          inwardDatetime: new Date().toISOString(),
          productionDate: factoryCalendarDate(),
          locationBay: isReverseJob ? 'SFG Store (Bay B - Pre-Lamination)' : 'SFG Store (Bay C - Pre-Slitting)',
          storageBay: isReverseJob ? 'SFG Store (Bay B - Pre-Lamination)' : 'SFG Store (Bay C - Pre-Slitting)',
          inputSubstrateBarcodes: inputRollsList.map(r => r.barcodeId).filter(Boolean),
          inputBarcodeIds: inputRollsList.map(r => r.barcodeId).filter(Boolean),
          parentSfgBatchCode: printingSfgLotCode(endJobTargetOrder.id),
          inputRollsTraceability: inputRollsList
        };

        createdSfgRolls.push(sfgRollObj);
      }

      const rollsForSave = inputRollsList.map((roll) => linkInputRoll(roll, inventoryRolls, inventory));
      const totalInputConsumedKg = rollsForSave.reduce((sum, r) => sum + (parseFloat(r.consumedWeightKg) || 0), 0);

      const printWidthMm = finiteNumber(guardrailDecision.fields.printWidthMm ?? recordedPrintWidthMm(matchingJM) ?? endJobTargetOrder.widthMm);
      const inputWidths = inputRollsList.map((roll) => finiteNumber(roll.widthMm)).filter((value) => value !== null);
      const maxInputWidth = inputWidths.length ? Math.max(...inputWidths) : null;
      const plainSettingKg = parseOptionalKg(inputPlainSettingKg) || 0;
      const printingWastageKg = parseOptionalKg(inputPrintingWastageKg) || 0;
      const printingWasteMetersNum = finiteNumber(inputPrintingWasteMeters) ?? 0;
      const dryInk = printDryInk({
        inputRollsList,
        outputKg: outputKgNum,
        meters: actualMetersNum,
        printWidthMm,
        plainSettingKg,
        printingWastageKg
      });
      const excessFilmWastageKg = dryInk.trimKg || 0;
      const excessFilmWastagePct = totalInputConsumedKg > 0 && excessFilmWastageKg
        ? Number(((excessFilmWastageKg / totalInputConsumedKg) * 100).toFixed(2))
        : 0;
      const isBiggerSize = excessFilmWastageKg > 0;
      const inkWeightGainKg = dryInk.dryInkSolidsKg;
      const actualCalculatedInkGsm = dryInk.gsm;

      const endData = {
        endTime,
        durationMinutes,
        durationFormatted,
        actualMetersPrinted: actualMetersNum,
        inkGsmInSpeed: inkGsmNum,
        printedOutputKg: outputKgNum,
        rollsBreakdown: createdSfgRolls,
        inputRollsList: rollsForSave,
        createdBalanceRolls: [],
        totalInputConsumedKg: totalInputConsumedKg,
        printWidthMm: printWidthMm,
        inputRollWidthMm: maxInputWidth,
        isBiggerSize: isBiggerSize,
        excessFilmWastageKg: excessFilmWastageKg,
        excessFilmWastagePct: excessFilmWastagePct,
        inkWeightGainKg: inkWeightGainKg,
        actualCalculatedInkGsm: actualCalculatedInkGsm,
        printingPlainSettingWastageKg: plainSettingKg,
        printingWastageKg: printingWastageKg,
        printingWasteMeters: printingWasteMetersNum,
        notes: inputOperatorNotes,
        ...guardrailDecision.fields,
        machineName: pressName,
        operatorName: pressOperator,
        shift: endJobShift,
        dateFilled: factoryCalendarDate(),
        deriveNetFromStages: true
      };

      const completedOrder = {
        ...endJobTargetOrder,
        status: 'In Production',
        printingStatus: 'Completed',
        printingEndTime: endTime,
        printingDurationMinutes: durationMinutes,
        printingDurationFormatted: durationFormatted,
        actualMetersPrinted: actualMetersNum,
        inkGsmInSpeed: inkGsmNum,
        printedOutputKg: outputKgNum,
        rollsBreakdown: createdSfgRolls,
        inputRollsList: rollsForSave,
        totalInputConsumedKg: totalInputConsumedKg,
        printWidthMm: printWidthMm,
        inputRollWidthMm: maxInputWidth,
        isBiggerSize: isBiggerSize,
        excessFilmWastageKg: excessFilmWastageKg,
        excessFilmWastagePct: excessFilmWastagePct,
        inkWeightGainKg: inkWeightGainKg,
        actualCalculatedInkGsm: actualCalculatedInkGsm,
        nextProcess: nextProcessName,
        printingNotes: inputOperatorNotes
      };

      let endResult = null;
      if (onEndJob) {
        endResult = await onEndJob(completedOrder, endData);
      } else if (onUpdateOrder) {
        await onUpdateOrder(completedOrder);
      }
      const balanceRolls = Array.isArray(endResult?.balanceRolls) ? endResult.balanceRolls : [];
      const printedRolls = Array.isArray(endResult?.printedRolls) && endResult.printedRolls.length
        ? endResult.printedRolls
        : createdSfgRolls;
      const consumedRolls = Array.isArray(endResult?.consumedRolls) && endResult.consumedRolls.length
        ? endResult.consumedRolls
        : rollsForSave;
      const consumptionWarnings = Array.isArray(endResult?.consumptionWarnings) ? endResult.consumptionWarnings : [];
      if (consumptionWarnings.length > 0) {
        alert(`Some film rolls were not posted to the item ledger:\n${consumptionWarnings.map((warning) => `• ${warning.barcode}: ${warning.reason}`).join('\n')}\n\nLink each barcode to one inventory item, or set an item id, then save again. Nothing was deducted for these rolls.`);
      }
      if (endResult?.followUpError && !endResult.followUpError.alreadyAlerted) {
        alert(endResult.followUpError.message || 'The press run was saved. A follow-up step still needs a retry.');
      }

      setIsEndJobModalOpen(false);
      setActiveRunningJob(null);
      setEndJobTargetOrder(null);
      setCompletionSummary({
        jobName: completedOrder.jobName,
        jobCode: completedOrder.jobCode || completedOrder.id,
        orderId: completedOrder.id,
        clientName: completedOrder.clientName || completedOrder.customerName || '',
        filmType: endData.printFilmType || createdSfgRolls[0]?.filmType || '',
        meters: actualMetersNum,
        printedRolls: rollsEligibleForBarcodeLabel(printedRolls),
        balanceRolls: rollsEligibleForBarcodeLabel(withEnteredBalanceMeters(balanceRolls, rollsForSave)),
        consumedRolls,
        outputRecorded: endResult?.outputRecorded !== false,
        inventoryRolls,
        inventory
      });
    } catch (err) {
      console.error("Error ending printing job:", err);
      if (!err?.alreadyAlerted) {
        alert(err?.message || "Failed to save job completion data. Please try again.");
      }
    } finally {
      setIsSubmittingEndJob(false);
    }
  };

  // Machine Management Modal Actions
  const handleOpenAddMachine = () => {
    setEditingMachineId(null);
    setMachineName('');
    setMachineType('Rotogravure');
    setMachineColors(8);
    setMachineMaxSpeed(250);
    setMachineMaxWidth(1200);
    setMachineOperator('Plant Operator');
    setMachineLocation('Bay 1 - Rotogravure Hall');
    setMachineStatus('Active');
    setIsMachineModalOpen(true);
  };

  const handleOpenEditMachine = (mac) => {
    setEditingMachineId(mac.id);
    setMachineName(mac.name || '');
    setMachineType(mac.type || 'Rotogravure');
    setMachineColors(mac.colors || 8);
    setMachineMaxSpeed(mac.maxSpeedMpm || 250);
    setMachineMaxWidth(mac.maxWidthMm || 1200);
    setMachineOperator(mac.operator || 'Plant Operator');
    setMachineLocation(mac.location || 'Printing Hall');
    setMachineStatus(mac.status || 'Active');
    setIsMachineModalOpen(true);
  };

  const handleSaveMachineForm = (e) => {
    e.preventDefault();
    if (!machineName.trim()) {
      alert("Please enter Machine Name!");
      return;
    }

    const machineData = {
      id: editingMachineId || `MAC-ROTO-${Math.floor(10 + Math.random() * 90)}`,
      name: machineName,
      type: machineType,
      colors: parseInt(machineColors) || 8,
      maxSpeedMpm: parseFloat(machineMaxSpeed) || 250,
      maxWidthMm: parseFloat(machineMaxWidth) || 1200,
      status: machineStatus,
      operator: machineOperator,
      location: machineLocation
    };

    if (editingMachineId) {
      if (onUpdateMachine) onUpdateMachine(machineData);
      alert(`Printing Machine "${machineData.name}" updated successfully!`);
    } else {
      if (onSaveMachine) onSaveMachine(machineData);
      alert(`Printing Machine "${machineData.name}" added successfully!`);
    }

    setIsMachineModalOpen(false);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
      
      {/* Top Header & Navigation Bar */}
      <div className="glass-panel" style={{ padding: '14px 20px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: '16px', borderRadius: '14px' }}>
        {/* View Switcher Tabs */}
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#f1f5f9', padding: '4px', borderRadius: '10px' }}>
          <button 
            onClick={() => choosePressTab('queue')}
            style={{ 
              background: activeTab === 'queue' ? '#0284c7' : 'transparent', 
              color: activeTab === 'queue' ? '#ffffff' : '#475569',
              fontWeight: '800',
              fontSize: '0.85rem',
              padding: '8px 16px',
              borderRadius: '8px',
              border: 'none',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              transition: 'all 0.15s ease'
            }}
          >
            <PlayCircle size={16} /> 
            Ready Queue 
            <span style={{ background: activeTab === 'queue' ? 'rgba(255,255,255,0.25)' : '#e2e8f0', color: activeTab === 'queue' ? '#ffffff' : '#0f172a', padding: '2px 8px', borderRadius: '12px', fontSize: '0.75rem', fontWeight: '900' }}>
              {readyQueueOrders.length}
            </span>
          </button>

          <button 
            onClick={() => choosePressTab('completed')}
            style={{ 
              background: activeTab === 'completed' ? '#059669' : 'transparent', 
              color: activeTab === 'completed' ? '#ffffff' : '#475569',
              fontWeight: '800',
              fontSize: '0.85rem',
              padding: '8px 16px',
              borderRadius: '8px',
              border: 'none',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              transition: 'all 0.15s ease'
            }}
          >
            <CheckCircle2 size={16} /> 
            Completed Jobs
            <span style={{ background: activeTab === 'completed' ? 'rgba(255,255,255,0.25)' : '#e2e8f0', color: activeTab === 'completed' ? '#ffffff' : '#0f172a', padding: '2px 8px', borderRadius: '12px', fontSize: '0.75rem', fontWeight: '900' }}>
              {completedPrintingOrders.length}
            </span>
          </button>

          <button 
            onClick={() => choosePressTab('machines')}
            style={{ 
              background: activeTab === 'machines' ? '#0f172a' : 'transparent', 
              color: activeTab === 'machines' ? '#ffffff' : '#475569',
              fontWeight: '800',
              fontSize: '0.85rem',
              padding: '8px 16px',
              borderRadius: '8px',
              border: 'none',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px',
              transition: 'all 0.15s ease'
            }}
          >
            <Sliders size={16} /> 
            Printing Presses
            <span style={{ background: activeTab === 'machines' ? 'rgba(255,255,255,0.25)' : '#e2e8f0', color: activeTab === 'machines' ? '#ffffff' : '#0f172a', padding: '2px 8px', borderRadius: '12px', fontSize: '0.75rem', fontWeight: '900' }}>
              {rotogravureMachines.length}
            </span>
          </button>

          {canViewPrintAnalytics && (
            <button
              onClick={() => choosePressTab('run-idle')}
              style={{
                background: activeTab === 'run-idle' ? '#7c3aed' : 'transparent',
                color: activeTab === 'run-idle' ? '#ffffff' : '#475569',
                fontWeight: '800',
                fontSize: '0.85rem',
                padding: '8px 16px',
                borderRadius: '8px',
                border: 'none',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <BarChart3 size={16} /> Run & Idle
            </button>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: READY QUEUE (ACTIVE UNFINISHED JOBS)                                */}
      {/* ========================================================================= */}
      {activeTab === 'run-idle' && (
        <PrintRunAnalytics machines={rotogravureMachines.length ? rotogravureMachines : machines} allowed={canViewPrintAnalytics} />
      )}

      {activeTab === 'queue' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {focusOrderId && (
            <div style={{
              background: '#fff7ed',
              border: '1px solid #fdba74',
              borderRadius: '12px',
              padding: '14px 16px',
              color: '#9a3412',
              fontSize: '0.86rem',
              fontWeight: '700',
            }}>
              Plan {(orders || []).find((item) => String(item.id) === focusOrderId)?.jobName || focusOrderId} at the earliest.
              The queue is filtered to this job so it can go on a press now.
            </div>
          )}
          
          {printRunBlock && (
            <div role="alert" style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '12px', padding: '14px 16px', color: '#991b1b' }}>
              <div style={{ fontWeight: 800, marginBottom: '6px' }}>One print run at a time</div>
              <div style={{ fontSize: '0.88rem', fontWeight: 650 }}>{activePrintConflictMessage(printRunBlock, machines)}</div>
              <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                <button type="button" className="btn-primary" onClick={() => showRunningJob((allEnrichedOrders || []).find((item) => item.id === printRunBlock.orderId) || (orders || []).find((item) => item.id === printRunBlock.orderId))}>
                  Open {printRunBlock.jobName}
                </button>
                <button type="button" className="btn-danger" onClick={() => {
                  const running = (allEnrichedOrders || []).find((item) => item.id === printRunBlock.orderId) || (orders || []).find((item) => item.id === printRunBlock.orderId);
                  setPrintRunBlock(null);
                  if (running) handleInitiateEndJob(running);
                }}>
                  End that run
                </button>
                <button type="button" className="btn-secondary" onClick={() => setPrintRunBlock(null)}>Dismiss</button>
              </div>
            </div>
          )}
          {duplicateActiveGroups(orders).map((group) => (
            <div key={group.slot} style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '12px', padding: '14px 16px', color: '#92400e' }}>
              <div style={{ fontWeight: 800, marginBottom: '4px' }}>More than one print run is already active</div>
              <div style={{ fontSize: '0.84rem', marginBottom: '8px' }}>{group.reason} Nothing was closed automatically.</div>
              {group.runs.map((run) => (
                <div key={run.orderId} style={{ display: 'flex', justifyContent: 'space-between', gap: '8px', alignItems: 'center', flexWrap: 'wrap', padding: '6px 0' }}>
                  <span style={{ fontWeight: 700 }}>{run.jobName} ({run.orderId}){run.machineId ? ` · ${run.machineId}` : ' · no machine'}</span>
                  <span style={{ display: 'flex', gap: '6px' }}>
                    <button type="button" className="btn-secondary" onClick={() => showRunningJob((allEnrichedOrders || []).find((item) => item.id === run.orderId))}>Open</button>
                    <button type="button" className="btn-danger" onClick={() => {
                      const running = (allEnrichedOrders || []).find((item) => item.id === run.orderId);
                      if (running) handleInitiateEndJob(running);
                    }}>End</button>
                  </span>
                </div>
              ))}
            </div>
          ))}

          {/* Queue Filter Bar & Controls */}
          <div className="glass-panel" style={{ padding: '14px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', borderRadius: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', flex: 1 }}>
              {/* Search Bar */}
              <div style={{ position: 'relative', minWidth: '240px', maxWidth: '340px', flex: 1 }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input 
                  type="text"
                  placeholder="Search job, client, order code..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="form-control"
                  style={{ paddingLeft: '36px', fontSize: '0.85rem' }}
                />
                {searchQuery && (
                  <button 
                    onClick={() => setSearchQuery('')}
                    style={{ position: 'absolute', right: '10px', top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: '#94a3b8' }}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {/* Machine Filter */}
              <SearchableSelect 
                className="form-control" 
                style={{ width: 'auto', padding: '6px 12px', fontSize: '0.85rem', fontWeight: '600' }}
                value={selectedMachineFilter}
                onChange={e => setSelectedMachineFilter(e.target.value)}
              >
                <option value="All">All Printing Presses</option>
                {rotogravureMachines.map(m => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </SearchableSelect>

              {/* Status Pills */}
              <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                {['All', 'In Production', 'Ready', 'Overdue', 'Material Pending'].map(status => {
                  const isSelected = statusFilter === status;
                  return (
                    <button
                      key={status}
                      onClick={() => setStatusFilter(status)}
                      style={{
                        padding: '5px 12px',
                        borderRadius: '20px',
                        fontSize: '0.78rem',
                        fontWeight: '700',
                        border: isSelected ? '1.5px solid #0284c7' : '1px solid #e2e8f0',
                        background: isSelected ? '#e0f2fe' : '#ffffff',
                        color: isSelected ? '#0369a1' : '#64748b',
                        cursor: 'pointer'
                      }}
                    >
                      {status === 'In Production' ? '⚡ In Production' : status === 'Ready' ? '🟢 Ready' : status === 'Overdue' ? '🔴 Overdue' : status === 'Material Pending' ? '⚠️ Material Pending' : 'All'}
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Queue Re-arrangement Access Status Badge */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {canRearrangeQueue ? (
                <span className="badge badge-success" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', padding: '6px 12px', background: '#dcfce7', color: '#15803d', fontWeight: '800' }}>
                  <Move size={14} /> Queue Re-arrangement Active (Running Jobs Locked)
                </span>
              ) : (
                <span className="badge badge-neutral" style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.78rem', padding: '6px 12px', background: '#f1f5f9', color: '#64748b', fontWeight: '700' }}>
                  <LockIcon size={13} /> Queue Priority Fixed by Plant Management
                </span>
              )}
            </div>
          </div>
          {canRearrangeQueue && queueSaveStatus !== 'idle' && (
            <div
              data-testid="queue-save-status"
              role="status"
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                alignSelf: 'flex-start',
                fontSize: '0.82rem',
                fontWeight: '800',
                padding: '8px 14px',
                borderRadius: '999px',
                background: queueSaveStatus === 'failed' ? '#b91c1c' : queueSaveStatus === 'saved' ? '#0f172a' : '#0369a1',
                color: '#ffffff',
              }}
            >
              {queueSaveStatus === 'saved' && <Check size={14} />}
              {queueSaveStatus === 'failed' ? 'Queue save failed' : queueSaveStatus === 'saved' ? 'Queue saved' : 'Saving queue…'}
            </div>
          )}

          {/* Active Running Job Highlight Banner if one is running */}
          {readyQueueOrders.some(o => o.isCurrentlyInProduction) && (
            <div style={{ background: 'linear-gradient(135deg, #1e3a8a 0%, #1e40af 100%)', color: '#ffffff', padding: '16px 20px', borderRadius: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', boxShadow: '0 4px 16px rgba(30, 58, 138, 0.25)', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                <div style={{ width: '36px', height: '36px', borderRadius: '50%', background: '#3b82f6', display: 'flex', alignItems: 'center', justifyContent: 'center', animation: 'pulse 2s infinite' }}>
                  <Zap size={20} style={{ color: '#ffffff' }} />
                </div>
                <div>
                  <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.5px', color: '#93c5fd', fontWeight: '800' }}>
                    Active Press Job Running (Position #1 Locked)
                  </span>
                  <div style={{ fontSize: '1.1rem', fontWeight: '900' }}>
                    {readyQueueOrders.find(o => o.isCurrentlyInProduction)?.jobName}
                  </div>
                </div>
                {canHoldPrint && (
                  <button
                    type="button"
                    data-testid="hold-active-run-banner"
                    style={{ background: '#b45309', color: '#ffffff', fontWeight: '900', padding: '8px 16px', display: 'flex', alignItems: 'center', gap: '8px', border: 'none', borderRadius: '8px', cursor: 'pointer' }}
                    onClick={() => openHoldModal(readyQueueOrders.find((order) => order.isCurrentlyInProduction))}
                  >
                    <PauseCircle size={16} /> Hold Job
                  </button>
                )}
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <button
                  type="button"
                  data-testid="open-active-run"
                  className="btn-primary"
                  style={{ background: '#ffffff', color: '#1e3a8a', fontWeight: '900', padding: '8px 16px', display: 'flex', alignItems: 'center', gap: '8px' }}
                  onClick={() => openActiveRunModal(readyQueueOrders.find(o => o.isCurrentlyInProduction), 'banner-open')}
                >
                  <Eye size={16} /> Open Job Run Screen & Artwork
                </button>
                <button
                  type="button"
                  data-testid="end-active-run-banner"
                  className="btn-danger"
                  style={{ background: '#ef4444', color: '#ffffff', fontWeight: '900', padding: '8px 16px', display: 'flex', alignItems: 'center', gap: '8px' }}
                  onClick={() => handleInitiateEndJob(readyQueueOrders.find(o => o.isCurrentlyInProduction))}
                >
                  <StopCircle size={16} /> End Job
                </button>
              </div>
            </div>
          )}

          {/* Queue Cards List */}
          {filteredQueue.length === 0 ? (
            <div className="glass-panel" style={{ padding: '60px 20px', textAlign: 'center', borderRadius: '12px' }}>
              <Printer size={48} style={{ color: '#94a3b8', margin: '0 auto 16px' }} />
              <h3 style={{ fontSize: '1.2rem', fontWeight: '800', color: 'var(--text-primary)' }}>No Active Orders in Ready Queue</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginTop: '6px' }}>
                All scheduled jobs are completed. Check the <strong>Completed Jobs</strong> tab for past runs.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {filteredQueue.map((order, idx) => {
                const assignedMachineId = activeMachineSelection[order.id] || order.machineId || rotogravureMachines[0]?.id || 'MAC-ROTO-1';
                const assignedMachine = rotogravureMachines.find(m => m.id === assignedMachineId) || rotogravureMachines[0];

                const isSelfRunning = Boolean(order.isCurrentlyInProduction);
                const machineConflict = isSelfRunning
                  ? null
                  : findActivePrintConflict(allEnrichedOrders, { orderId: order.id, machineId: assignedMachineId });
                const moveState = queueMoveAvailability(
                  filteredQueue.map((item) => item.id),
                  idx,
                  runningPressOrderIds(orders),
                );

                return (
                  <div 
                    key={order.id}
                    id={`press-job-${order.id}`}
                    data-order-id={order.id}
                    data-queue-position={idx + 1}
                    className={`glass-card scheduler-queue-card ${canRearrangeQueue ? 'with-reorder' : ''} ${dropTargetId === order.id ? 'is-drop-target' : ''}`} 
                    onDragOver={(event) => {
                      if (!canRearrangeQueue || isSelfRunning) return;
                      event.preventDefault();
                      event.stopPropagation();
                      if (dropTargetId !== order.id) setDropTargetId(order.id);
                    }}
                    onDragLeave={() => {
                      if (dropTargetId === order.id) setDropTargetId(null);
                    }}
                    onDrop={(event) => {
                      const draggedId = event.dataTransfer?.getData('text/plain');
                      handleDropQueueItem(draggedId, order.id, event);
                    }}
                    style={{ 
                      padding: '18px 22px', 
                      borderRadius: '14px',
                      outline: focusOrderId && String(order.id) === focusOrderId ? '2px solid #ea580c' : undefined,
                      borderLeft: order.isCurrentlyInProduction 
                        ? '6px solid #2563eb' 
                        : order.isOverdue 
                        ? '6px solid #dc2626' 
                        : '6px solid #059669',
                      alignItems: 'center',
                      background: order.isCurrentlyInProduction ? '#f8fafc' : '#ffffff',
                      boxShadow: order.isCurrentlyInProduction ? '0 4px 16px rgba(37, 99, 235, 0.12)' : '0 2px 8px rgba(0,0,0,0.04)',
                      transition: 'all 0.15s ease'
                    }}
                  >
                    {/* Move Up / Move Down Priority Controls (Managers Only) */}
                    {canRearrangeQueue && (
                      isSelfRunning ? (
                        <div
                          style={{
                            display: 'flex',
                            flexDirection: 'column',
                            alignItems: 'center',
                            gap: '2px',
                            padding: '5px 6px',
                            background: '#eff6ff',
                            border: '1.5px solid #93c5fd',
                            borderRadius: '8px',
                            boxShadow: '0 1px 3px rgba(37, 99, 235, 0.1)'
                          }}
                          title="Job is actively running on press - locked in execution at #1 until ended."
                        >
                          <LockIcon size={13} style={{ color: '#2563eb' }} />
                          <span style={{ fontSize: '0.62rem', fontWeight: '900', color: '#1d4ed8', letterSpacing: '0.3px', lineHeight: 1 }}>RUNNING</span>
                          <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#3b82f6', marginTop: '1px' }}>#{idx + 1}</span>
                        </div>
                      ) : (
                        <PressQueueReorderControls
                          orderId={order.id}
                          position={idx + 1}
                          canUp={moveState.up}
                          canDown={moveState.down}
                          canTop={moveState.top}
                          canDrag={moveState.drag}
                          onUp={() => handleMoveQueueItem(order.id, 'up')}
                          onDown={() => handleMoveQueueItem(order.id, 'down')}
                          onTop={() => handleMoveQueueItem(order.id, 'top')}
                        />
                      )
                    )}

                    {/* Job Order & Artwork Preview Thumbnail */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      {/* Artwork Thumbnail with Click to Zoom */}
                      <div 
                        style={{ 
                          width: '68px', 
                          height: '68px', 
                          borderRadius: '10px', 
                          background: '#f1f5f9', 
                          border: '1.5px solid #cbd5e1', 
                          overflow: 'hidden', 
                          flexShrink: 0,
                          cursor: order.artworkUrl ? 'pointer' : 'default',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          position: 'relative'
                        }}
                        onClick={() => {
                          if (order.artworkUrl) {
                            setZoomArtworkSrc(order.artworkUrl);
                            setIsArtworkZoomOpen(true);
                          }
                        }}
                        title={order.artworkUrl ? "Click to Zoom Artwork" : "No Artwork Attached"}
                      >
                        {order.artworkUrl ? (
                          <StorageImage 
                            src={order.artworkUrl} 
                            alt={order.jobName} 
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }} 
                          />
                        ) : (
                          <ImageIcon size={26} style={{ color: '#94a3b8' }} />
                        )}
                        {order.artworkUrl && (
                          <div style={{ position: 'absolute', bottom: '2px', right: '2px', background: 'rgba(0,0,0,0.6)', borderRadius: '4px', padding: '2px 4px', color: '#ffffff' }}>
                            <Maximize2 size={10} />
                          </div>
                        )}
                      </div>

                      {/* Job Title & Client */}
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.8rem', fontWeight: '800', color: '#0284c7' }}>
                            {order.jobCode || order.id}
                          </span>
                          {order.isCurrentlyInProduction ? (
                            <span className="badge" style={{ background: '#2563eb', color: '#ffffff', fontSize: '0.7rem', fontWeight: '900', letterSpacing: '0.5px' }}>
                              ⚡ IN PRODUCTION
                            </span>
                          ) : isHeldPrintJob(order) ? (
                            <span className="badge" data-testid="hold-on-printing-tag" style={{ background: '#ffedd5', color: '#9a3412', fontSize: '0.7rem', fontWeight: '900' }}>
                              Hold on Printing{order.holdReason ? ` — ${order.holdReason}` : ''}
                            </span>
                          ) : order.isOverdue ? (
                            <span className="badge badge-danger" style={{ fontSize: '0.7rem', fontWeight: '900' }}>
                              OVERDUE
                            </span>
                          ) : !order.isMaterialReady ? (
                            <span className="badge badge-warning" style={{ fontSize: '0.7rem', fontWeight: '800' }}>
                              MATERIAL PENDING
                            </span>
                          ) : (
                            <span className="badge badge-success" style={{ fontSize: '0.7rem', fontWeight: '800' }}>
                              READY
                            </span>
                          )}
                          {(Array.isArray(order.variants) && order.variants.length > 0) && (
                            <span className="badge" style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #d8b4fe', fontSize: '0.7rem', fontWeight: '900', letterSpacing: '0.5px' }}>
                              🎨 {(order.variants || []).length} VARIANTS
                            </span>
                          )}
                        </div>

                        <div style={{ fontSize: '1.05rem', fontWeight: '800', color: 'var(--text-primary)', marginTop: '2px' }}>
                          {order.jobName}
                        </div>
                        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                          <Building2 size={13} /> {order.clientName || 'Direct Client'}
                        </div>
                        {holdHistoryOf(order).length > 0 && (
                          <div data-testid="print-hold-history" style={{ marginTop: '8px', fontSize: '0.75rem', color: '#7c2d12', background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: '8px', padding: '8px 10px' }}>
                            {holdHistoryOf(order).map((entry, index) => (
                              <div key={`${entry.heldAt || index}-${entry.reason || index}`} style={{ marginTop: index ? '6px' : 0 }}>
                                <strong>{entry.reason || 'Hold'}</strong>
                                {entry.note ? ` — ${entry.note}` : ''}
                                {' · '}{Number(entry.meters || 0)} m · {Number(entry.printedKg || 0)} kg · usable {entry.usable ? 'yes' : 'no'}
                                {entry.heldBy ? ` · ${entry.heldBy}` : ''}
                                {entry.heldAt ? ` · ${new Date(entry.heldAt).toLocaleString()}` : ''}
                                {entry.restartedAt ? ` · restarted ${new Date(entry.restartedAt).toLocaleString()}${entry.restartMachineId ? ` on ${entry.restartMachineId}` : ''}` : ''}
                              </div>
                            ))}
                          </div>
                        )}
                        {(order.hasVariants || (Array.isArray(order.variants) && order.variants.length > 0)) && (
                          <div style={{ marginTop: '6px', fontSize: '0.78rem', background: '#faf5ff', color: '#6b21a8', border: '1px solid #e9d5ff', borderRadius: '6px', padding: '4px 8px', fontWeight: '700' }}>
                            🎨 <strong>Variants Breakdown:</strong> {order.variants.map(v => `${v.variantName} (${v.allocatedQtyKg}kg)`).join(' • ')}
                          </div>
                        )}
                        {(order.orderComments || order.comments || order.notes || order.jobDetails?.orderComments || order.jobDetails?.comments) && (
                          <div style={{ marginTop: '6px', fontSize: '0.78rem', background: '#fffbebf0', color: '#92400e', border: '1px solid #fde68a', borderRadius: '6px', padding: '4px 8px', fontWeight: '600' }}>
                            💬 <strong>Comment:</strong> {order.orderComments || order.comments || order.notes || order.jobDetails?.orderComments || order.jobDetails?.comments}
                          </div>
                        )}
                      </div>
                    </div>

                    {/* Technical Specifications Grid & Shortfall */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', minWidth: 0, width: '100%' }}>
                      <div className="scheduler-specs-grid" style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                        <div>
                          <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Printing Width</span>
                          <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>{order.widthMm} mm</strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Order Qty</span>
                          <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>{order.printQtyKg} kg</strong>
                          {order.printLayerNetKg > 0 && (
                            <span style={{ fontSize: '0.68rem', color: '#64748b', display: 'block' }}>({order.printLayerNetKg} kg film)</span>
                          )}
                        </div>

                        <div>
                          <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Planned print</span>
                          <strong data-testid="planned-print-kg" style={{ fontSize: '0.92rem', color: '#0f172a' }}>{order.extraPrint?.hasPrintLine ? order.plannedPrintKg : order.printQtyKg} kg</strong>
                          <span data-testid="planned-print-m" style={{ fontSize: '0.68rem', color: '#0369a1', fontWeight: '700', display: 'block' }}>
                            {(order.extraPrint?.hasPrintLine ? order.plannedPrintMeters : order.targetMeters || 0).toLocaleString()} m
                            {order.extraPrint?.hasPrintLine && <> <ExtraPrintIncludedNote percent={order.extraPrint.percent} /></>}
                          </span>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Target Print Length</span>
                          <strong style={{ fontSize: '0.92rem', color: '#0284c7' }}>{(order.extraPrint?.hasPrintLine && order.plannedPrintMeters != null ? order.plannedPrintMeters : (order.targetMeters || 0)).toLocaleString()} m</strong>
                          <span style={{ fontSize: '0.68rem', color: '#0369a1', fontWeight: '700', display: 'block' }}>
                            {order.printLayerGsm} GSM ({order.printFilmType} {order.micron}µ)
                          </span>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Colors</span>
                          <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>{order.colorsCount} Col</strong>
                        </div>
                      </div>
                      <ExtraPrintShortfallNote shortfall={order.extraPrintShortfall} style={{ marginTop: 0 }} />
                    </div>

                    {/* Machine Assignment & Execution Action Buttons */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-end' }}>
                      {/* Machine Selector */}
                      {!order.isCurrentlyInProduction && (
                        <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Printer size={14} style={{ color: '#64748b' }} />
                          <SearchableSelect
                            className="form-control"
                            style={{ padding: '5px 10px', fontSize: '0.8rem', fontWeight: '700' }}
                            value={assignedMachineId}
                            onChange={e => setActiveMachineSelection(prev => ({ ...prev, [order.id]: e.target.value }))}
                          >
                            {rotogravureMachines.map(m => (
                              <option key={m.id} value={m.id}>{m.name} ({m.colors}C)</option>
                            ))}
                          </SearchableSelect>
                        </div>
                      )}

                      {/* Execution Action Button */}
                      {order.isCurrentlyInProduction ? (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', width: '100%' }}>
                          {canHoldPrint && (
                            <button
                              type="button"
                              data-testid="hold-queue-job"
                              style={{ width: '100%', padding: '7px 12px', fontSize: '0.8rem', fontWeight: '800', background: '#b45309', color: '#ffffff', border: 'none', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px', cursor: 'pointer' }}
                              onClick={() => openHoldModal(order)}
                            >
                              <PauseCircle size={14} /> Hold Job
                            </button>
                          )}
                          <div style={{ display: 'flex', gap: '8px', width: '100%' }}>
                          <button
                            type="button"
                            data-testid="view-active-run"
                            className="btn-secondary"
                            style={{ flex: 1, padding: '7px 12px', fontSize: '0.8rem', fontWeight: '800', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                            onClick={() => openActiveRunModal(order, 'view-run')}
                          >
                            <Eye size={14} /> View Run
                          </button>
                          <button
                            type="button"
                            data-testid="end-active-run"
                            className="btn-danger"
                            style={{ flex: 1, padding: '7px 12px', fontSize: '0.8rem', fontWeight: '800', background: '#dc2626', color: '#ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '6px' }}
                            onClick={() => handleInitiateEndJob(order)}
                          >
                            <StopCircle size={14} /> End Job
                          </button>
                          </div>
                        </div>
                      ) : isHeldPrintJob(order) && canHoldPrint ? (
                        <button
                          type="button"
                          data-testid="restart-held-job"
                          className="btn-primary"
                          style={{
                            width: '100%',
                            padding: '9px 16px',
                            fontSize: '0.88rem',
                            fontWeight: '900',
                            background: '#0f766e',
                            color: '#ffffff',
                            borderRadius: '8px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '8px'
                          }}
                          onClick={() => openRestartModal(order)}
                        >
                          <PlayCircle size={16} /> Restart Job Print
                        </button>
                      ) : isHeldPrintJob(order) ? null : (
                        <button
                          type="button"
                          className="btn-primary"
                          style={{
                            width: '100%',
                            padding: '9px 16px',
                            fontSize: '0.88rem',
                            fontWeight: '900',
                            background: machineConflict ? '#b45309' : 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                            color: '#ffffff',
                            borderRadius: '8px',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'center',
                            gap: '8px',
                            boxShadow: '0 2px 8px rgba(5, 150, 105, 0.25)'
                          }}
                          title={machineConflict ? activePrintConflictMessage(machineConflict, machines) : 'Start this job on the selected press'}
                          onClick={() => handleStartJobClick(order)}
                        >
                          <PlayCircle size={16} /> {machineConflict ? 'End the current run first' : 'Start Job'}
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 2: COMPLETED JOBS ARCHIVE                                              */}
      {/* ========================================================================= */}
      {activeTab === 'completed' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
          
          {/* KPI Analytics Summary Cards */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
            <div className="glass-card" style={{ padding: '16px 20px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '14px', background: '#ffffff' }}>
              <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: '#ecfdf5', color: '#059669', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Award size={24} />
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>Completed Runs</span>
                <div style={{ fontSize: '1.4rem', fontWeight: '900', color: '#0f172a' }}>{completedMetrics.totalJobs} Jobs</div>
              </div>
            </div>

            <div className="glass-card" style={{ padding: '16px 20px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '14px', background: '#ffffff' }}>
              <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: '#eff6ff', color: '#2563eb', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Gauge size={24} />
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>Total Meters Printed</span>
                <div style={{ fontSize: '1.4rem', fontWeight: '900', color: '#2563eb' }}>{(completedMetrics?.totalMeters || 0).toLocaleString()} m</div>
              </div>
            </div>

            <div className="glass-card" style={{ padding: '16px 20px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '14px', background: '#ffffff' }}>
              <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: '#fdf4ff', color: '#9333ea', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Layers size={24} />
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>Total Weight Output</span>
                <div style={{ fontSize: '1.4rem', fontWeight: '900', color: '#9333ea' }}>{(completedMetrics?.totalKg || 0).toLocaleString()} kg</div>
              </div>
            </div>

            <div className="glass-card" style={{ padding: '16px 20px', borderRadius: '12px', display: 'flex', alignItems: 'center', gap: '14px', background: '#ffffff' }}>
              <div style={{ width: '44px', height: '44px', borderRadius: '10px', background: '#fffbeb', color: '#d97706', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                <Clock size={24} />
              </div>
              <div>
                <span style={{ fontSize: '0.75rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>Avg Press Runtime</span>
                <div style={{ fontSize: '1.4rem', fontWeight: '900', color: '#d97706' }}>{completedMetrics.avgFormatted}</div>
              </div>
            </div>
          </div>

          {/* Search & Machine Filter for Completed Archive */}
          <div className="glass-panel" style={{ padding: '14px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '14px', borderRadius: '12px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flex: 1, minWidth: '260px' }}>
              <div style={{ position: 'relative', width: '100%', maxWidth: '380px' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
                <input 
                  type="text"
                  placeholder="Search completed jobs by name, client, code..."
                  value={searchQuery}
                  onChange={e => setSearchQuery(e.target.value)}
                  className="form-control"
                  style={{ paddingLeft: '36px', fontSize: '0.85rem' }}
                />
              </div>

              <SearchableSelect 
                className="form-control" 
                style={{ width: 'auto', padding: '6px 12px', fontSize: '0.85rem', fontWeight: '600' }}
                value={selectedMachineFilter}
                onChange={e => setSelectedMachineFilter(e.target.value)}
              >
                <option value="All">All Printing Presses</option>
                {rotogravureMachines.map(m => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </SearchableSelect>
            </div>

            <div style={{ fontSize: '0.85rem', color: '#64748b', fontWeight: '700' }}>
              Showing {filteredCompleted.length} of {completedPrintingOrders.length} completed jobs
            </div>
          </div>

          {/* Completed Jobs Cards List */}
          {filteredCompleted.length === 0 ? (
            <div className="glass-panel" style={{ padding: '60px 20px', textAlign: 'center', borderRadius: '12px' }}>
              <CheckCircle2 size={48} style={{ color: '#94a3b8', margin: '0 auto 16px' }} />
              <h3 style={{ fontSize: '1.2rem', fontWeight: '800', color: 'var(--text-primary)' }}>No Completed Jobs Found</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.9rem', marginTop: '6px' }}>
                When jobs are started and ended in the Ready Queue, they will be archived here.
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {filteredCompleted.map((order) => {
                const assignedMachine = rotogravureMachines.find(m => m.id === order.machineId) || rotogravureMachines[0];

                return (
                  <div 
                    key={order.id} 
                    className="glass-card scheduler-completed-card" 
                    style={{ 
                      padding: '18px 22px', 
                      borderRadius: '14px',
                      borderLeft: '6px solid #059669',
                      alignItems: 'center',
                      background: '#ffffff',
                      boxShadow: '0 2px 8px rgba(0,0,0,0.04)'
                    }}
                  >
                    {/* Job Order & Artwork Preview Thumbnail */}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '14px' }}>
                      <div 
                        style={{ 
                          width: '68px', 
                          height: '68px', 
                          borderRadius: '10px', 
                          background: '#f1f5f9', 
                          border: '1.5px solid #cbd5e1', 
                          overflow: 'hidden', 
                          flexShrink: 0,
                          cursor: order.artworkUrl ? 'pointer' : 'default',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          position: 'relative'
                        }}
                        onClick={() => {
                          if (order.artworkUrl) {
                            setZoomArtworkSrc(order.artworkUrl);
                            setIsArtworkZoomOpen(true);
                          }
                        }}
                        title={order.artworkUrl ? "Click to Zoom Artwork" : "No Artwork Attached"}
                      >
                        {order.artworkUrl ? (
                          <StorageImage 
                            src={order.artworkUrl} 
                            alt={order.jobName} 
                            style={{ width: '100%', height: '100%', objectFit: 'contain' }} 
                          />
                        ) : (
                          <ImageIcon size={26} style={{ color: '#94a3b8' }} />
                        )}
                        {order.artworkUrl && (
                          <div style={{ position: 'absolute', bottom: '2px', right: '2px', background: 'rgba(0,0,0,0.6)', borderRadius: '4px', padding: '2px 4px', color: '#ffffff' }}>
                            <Maximize2 size={10} />
                          </div>
                        )}
                      </div>

                      {/* Job Title, Client & Completion Badge */}
                      <div>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                          <span style={{ fontSize: '0.8rem', fontWeight: '800', color: '#059669' }}>
                            {order.jobCode || order.id}
                          </span>
                          <span className="badge badge-success" style={{ fontSize: '0.7rem', fontWeight: '900', background: '#dcfce7', color: '#15803d' }}>
                            ✓ PRINTING COMPLETE
                          </span>
                          {(() => {
                            const stageInfo = getOrderStageInfo(order, sfgGoods, productionRecords, {
                              challans: deliveryChallans,
                              shipments: dispatchShipments,
                              settings: orderCloseSettings
                            });
                            if (stageInfo.stage !== 'Dispatched' && stageInfo.stage !== 'Completed' && stageInfo.stage !== 'Balance Dispatch Pending') return null;
                            return (
                              <span className="badge" style={{ ...stageInfo.badgeStyle, fontSize: '0.7rem', fontWeight: 800 }}>
                                {stageInfo.stageLabel}
                              </span>
                            );
                          })()}
                        </div>

                        <div style={{ fontSize: '1.05rem', fontWeight: '800', color: 'var(--text-primary)', marginTop: '2px' }}>
                          {order.jobName}
                        </div>
                        <div style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', display: 'flex', alignItems: 'center', gap: '6px', marginTop: '2px' }}>
                          <Building2 size={13} /> {order.clientName || 'Direct Client'} • <Printer size={13} /> {assignedMachine?.name || 'Rotogravure Press'}
                        </div>
                      </div>
                    </div>

                    {/* Technical Output Specifications Grid */}
                    <div className="scheduler-specs-grid" style={{ background: '#f8fafc', padding: '10px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                      <div>
                        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Actual Meters</span>
                        <strong style={{ fontSize: '0.95rem', color: parseFloat(order.actualMetersPrinted) > 0 ? '#059669' : '#64748b' }}>
                          {parseFloat(order.actualMetersPrinted) > 0 ? `${parseFloat(order.actualMetersPrinted).toLocaleString()} m` : 'not recorded'}
                        </strong>
                        <span style={{ fontSize: '0.68rem', color: '#64748b', display: 'block' }}>Target: {(order.targetMeters || 0).toLocaleString()}m</span>
                      </div>

                      <div>
                        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Printed Output</span>
                        <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>{(parseFloat(order.printedOutputKg) || order.printQtyKg || 0)} kg</strong>
                        <span style={{ fontSize: '0.68rem', color: '#0369a1', fontWeight: '700', display: 'block' }}>
                          Ink: {order.inkGsmInSpeed || 1.5} GSM
                        </span>
                      </div>

                      <div>
                        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Substrate Layer</span>
                        <strong style={{ fontSize: '0.88rem', color: '#0284c7' }}>{order.printFilmType} {order.micron}µ</strong>
                        <span style={{ fontSize: '0.68rem', color: '#64748b', display: 'block' }}>{order.printLayerGsm} GSM</span>
                      </div>

                      <div>
                        <span style={{ fontSize: '0.68rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>Colors</span>
                        <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>{order.colorsCount} Colors</strong>
                      </div>
                    </div>

                    {/* Completion Timestamps & Duration Action */}
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', alignItems: 'flex-end' }}>
                      <div style={{ textAlign: 'right' }}>
                        <span style={{ fontSize: '0.72rem', color: '#64748b', display: 'block' }}>
                          Completed: {order.printingEndTime ? new Date(order.printingEndTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : 'Recently'}
                        </span>
                        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', background: '#f0fdf4', color: '#166534', border: '1px solid #bbf7d0', padding: '4px 10px', borderRadius: '6px', fontWeight: '800', fontSize: '0.82rem', marginTop: '4px' }}>
                          <Clock size={14} style={{ color: '#16a34a' }} />
                          <span>Run Duration: {order.printingDurationFormatted || 'Completed'}</span>
                        </div>
                      </div>

                      <button
                        className="btn-secondary"
                        style={{ padding: '6px 12px', fontSize: '0.8rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px' }}
                        onClick={() => openActiveRunModal(order, 'view-run')}
                      >
                        <Eye size={14} /> View Details & Artwork
                      </button>
                      <button
                        type="button"
                        data-testid="print-run-history-output"
                        className="btn-secondary"
                        style={{ padding: '6px 12px', fontSize: '0.8rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px' }}
                        onClick={() => setCompletionSummary({
                          ...completionForOrder({ order, sfgGoods, inventoryRolls }),
                          inventoryRolls,
                          inventory
                        })}
                      >
                        <Tag size={14} /> Rolls & labels
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: PRINTING PRESSES CONFIGURATION & SETTINGS                          */}
      {/* ========================================================================= */}
      {activeTab === 'machines' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          <div className="glass-panel" style={{ padding: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', borderRadius: '12px' }}>
            <div>
              <h3 style={{ fontSize: '1.15rem', fontWeight: '800', color: 'var(--text-primary)' }}>Rotogravure Printing Presses</h3>
              <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                Manage press color units, web width capacities, rated mechanical speed, and plant locations.
              </p>
            </div>

            {canRearrangeQueue && (
              <button className="btn-primary" style={{ display: 'flex', alignItems: 'center', gap: '8px', padding: '8px 16px', fontWeight: '800' }} onClick={handleOpenAddMachine}>
                <Plus size={16} /> Add Printing Machine
              </button>
            )}
          </div>

          {/* Machine Cards Grid */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(340px, 1fr))', gap: '20px' }}>
            {rotogravureMachines.map(mac => {
              const activeOrderOnMachine = readyQueueOrders.find(o => 
                o.isCurrentlyInProduction && (o.machineId === mac.id || activeMachineSelection[o.id] === mac.id)
              );

              return (
                <div key={mac.id} className="glass-card" style={{ padding: '22px', borderRadius: '14px', borderTop: '4px solid #0284c7', background: '#ffffff', boxShadow: '0 2px 8px rgba(0,0,0,0.05)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                    <div>
                      <h4 style={{ fontSize: '1.15rem', fontWeight: '900', color: 'var(--text-primary)' }}>{mac.name}</h4>
                      <span className="badge badge-neutral" style={{ fontSize: '0.75rem', marginTop: '4px' }}>
                        {mac.type || '8-Color Rotogravure'} • {mac.location || 'Bay 1'}
                      </span>
                    </div>

                    <span className={`badge ${activeOrderOnMachine ? 'badge-primary' : 'badge-success'}`} style={{ fontWeight: '800', fontSize: '0.78rem' }}>
                      {activeOrderOnMachine ? '⚡ RUNNING' : '🟢 READY'}
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '16px', background: '#f8fafc', padding: '12px 14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Max Speed</span>
                      <div style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a' }}>{mac.maxSpeedMpm || 250} m/min</div>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Max Width</span>
                      <div style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a' }}>{mac.maxWidthMm || 1200} mm</div>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Colors</span>
                      <div style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a' }}>{mac.colors || 8} Color Units</div>
                    </div>
                    <div>
                      <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Assigned Operator</span>
                      <div style={{ fontSize: '0.9rem', fontWeight: '700', color: '#0f172a' }}>{mac.operator || 'Shop Floor Crew'}</div>
                    </div>
                  </div>

                  {activeOrderOnMachine && (
                    <div style={{ marginTop: '14px', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '8px', padding: '10px 12px' }}>
                      <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#1d4ed8', textTransform: 'uppercase', display: 'block' }}>Current Running Job:</span>
                      <strong style={{ color: '#1e40af', fontSize: '0.95rem' }}>{activeOrderOnMachine.jobName}</strong>
                    </div>
                  )}

                  {canRearrangeQueue && (
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '16px' }}>
                      <button className="btn-secondary" style={{ padding: '6px 12px', fontSize: '0.8rem', fontWeight: '700' }} onClick={() => handleOpenEditMachine(mac)}>
                        <Edit3 size={14} /> Edit Press
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: ACTIVE JOB ORDER DETAILS & RUNNING TIMER EXECUTION SCREEN           */}
      {/* ========================================================================= */}
      {activeRunningJob && (
        <div className="modal-overlay" data-testid="active-print-run-modal" onClick={() => setActiveRunningJob(null)}>
          <div className="modal-content" style={{ maxWidth: '1080px', width: '96%', maxHeight: '92vh', overflowY: 'auto', borderRadius: '16px' }} onClick={e => e.stopPropagation()}>
            
            {/* Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '16px', borderBottom: '2px solid #e2e8f0', marginBottom: '20px' }}>
              <div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  {activeRunningJob.isPrintingCompleted ? (
                    <span className="badge badge-success" style={{ fontWeight: '900', fontSize: '0.8rem', padding: '4px 10px', background: '#dcfce7', color: '#15803d' }}>
                      ✓ COMPLETED JOB DETAILS
                    </span>
                  ) : (
                    <span className="badge" style={{ background: '#2563eb', color: '#ffffff', fontWeight: '900', fontSize: '0.8rem', padding: '4px 10px' }}>
                      ⚡ ACTIVE PRINTING RUN
                    </span>
                  )}
                  {(Array.isArray(activeRunningJob.variants) && activeRunningJob.variants.length > 0) && (
                    <span className="badge" style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #d8b4fe', fontWeight: '900', fontSize: '0.8rem', padding: '4px 10px' }}>
                      🎨 HAS {(activeRunningJob.variants || []).length} VARIANTS
                    </span>
                  )}
                  <span style={{ fontSize: '0.9rem', color: '#64748b', fontWeight: '700' }}>
                    Job Code: <strong>{activeRunningJob.jobCode || activeRunningJob.id}</strong>
                  </span>
                </div>
                <h2 style={{ fontSize: '1.5rem', fontWeight: '900', color: '#0f172a', marginTop: '4px' }}>
                  {activeRunningJob.jobName}
                </h2>
                <p style={{ fontSize: '0.88rem', color: '#64748b', marginTop: '2px' }}>
                  Client: <strong>{activeRunningJob.clientName || 'Direct Client'}</strong> • Machine: <strong>{rotogravureMachines.find(m => m.id === (activeRunningJob.machineId || activeMachineSelection[activeRunningJob.id]))?.name || 'Rotogravure Press 1'}</strong>
                </p>
              </div>

              {/* Close Button */}
              <button className="btn-secondary" style={{ padding: '8px' }} onClick={() => setActiveRunningJob(null)}>
                <X size={20} />
              </button>
            </div>

            {/* Live Ticker Clock Banner (for Active Job) or Completion Banner (for Completed Job) */}
            {activeRunningJob.isPrintingCompleted ? (
              <div style={{ background: 'linear-gradient(135deg, #064e3b 0%, #065f46 100%)', color: '#ffffff', borderRadius: '12px', padding: '16px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', boxShadow: '0 4px 16px rgba(6, 78, 59, 0.2)' }}>
                <div>
                  <span style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#a7f3d0', fontWeight: '800', letterSpacing: '0.5px' }}>
                    Job Timestamps & Execution Actuals:
                  </span>
                  <div style={{ fontSize: '0.95rem', fontWeight: '700', color: '#ffffff', marginTop: '2px' }}>
                    Started: {activeRunningJob.printingStartTime ? new Date(activeRunningJob.printingStartTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '—'} • Ended: {activeRunningJob.printingEndTime ? new Date(activeRunningJob.printingEndTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' }) : '—'}
                  </div>
                  <div style={{ fontSize: '0.85rem', color: '#a7f3d0', marginTop: '4px' }}>
                    Actual Meters: <strong>{parseFloat(activeRunningJob.actualMetersPrinted) > 0 ? `${parseFloat(activeRunningJob.actualMetersPrinted).toLocaleString()} m` : 'not recorded'}</strong> • Ink: <strong>{activeRunningJob.inkGsmInSpeed || 1.5} GSM</strong> • Output: <strong>{(parseFloat(activeRunningJob.printedOutputKg) || activeRunningJob.printQtyKg || 0)} kg</strong>
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#a7f3d0', fontWeight: '800', letterSpacing: '0.5px' }}>
                    Recorded Total Duration:
                  </span>
                  <div style={{ fontSize: '1.6rem', fontWeight: '900', color: '#6ee7b7' }}>
                    ⏱ {activeRunningJob.printingDurationFormatted || 'Completed'}
                  </div>
                </div>
              </div>
            ) : (
              <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#ffffff', borderRadius: '12px', padding: '16px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px', boxShadow: '0 4px 16px rgba(0,0,0,0.15)' }}>
                <div>
                  <span style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#94a3b8', fontWeight: '800', letterSpacing: '0.5px' }}>
                    Job Start Timestamp:
                  </span>
                  <div style={{ fontSize: '1rem', fontWeight: '800', color: '#38bdf8', marginTop: '2px' }}>
                    {activeRunningJob.printingStartTime ? new Date(activeRunningJob.printingStartTime).toLocaleString([], { dateStyle: 'medium', timeStyle: 'medium' }) : 'Just Started'}
                  </div>
                </div>

                <div style={{ textAlign: 'right' }}>
                  <span style={{ fontSize: '0.78rem', textTransform: 'uppercase', color: '#94a3b8', fontWeight: '800', letterSpacing: '0.5px' }}>
                    Live Elapsed Run Time:
                  </span>
                  <div style={{ fontSize: '1.8rem', fontWeight: '900', color: '#4ade80', fontFamily: 'monospace', letterSpacing: '1px' }}>
                    ⏱ {formatLiveSeconds(liveElapsedSeconds)}
                  </div>
                </div>
              </div>
            )}

            {/* Split Screen Layout: Left Specifications & Cylinder Sequence | Right High-Res Artwork Preview */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(440px, 1fr))', gap: '24px', alignItems: 'start' }}>
              
              {/* Left Column: Job Order Technical Specifications */}
              <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Layers size={18} style={{ color: '#0284c7' }} /> Technical Printing Specifications
                </h3>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px' }}>
                  <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Printing Width</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#0284c7', marginTop: '2px' }}>
                      {activeRunningJob.widthMm} mm
                    </div>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Order Quantity</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#0f172a', marginTop: '2px' }}>
                      {activeRunningJob.printQtyKg} kg
                    </div>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Planned print</span>
                    <div data-testid="job-card-planned-print" style={{ fontSize: '1.3rem', fontWeight: '900', color: '#0f172a', marginTop: '2px' }}>
                      {activeRunningJob.extraPrint?.hasPrintLine ? activeRunningJob.plannedPrintKg : activeRunningJob.printQtyKg} kg
                      {' · '}
                      {(activeRunningJob.extraPrint?.hasPrintLine ? activeRunningJob.plannedPrintMeters : activeRunningJob.targetMeters || 0).toLocaleString()} m
                      {activeRunningJob.extraPrint?.hasPrintLine && <> <ExtraPrintIncludedNote percent={activeRunningJob.extraPrint.percent} /></>}
                    </div>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Target Print Meters</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#059669', marginTop: '2px' }}>
                      {(activeRunningJob.extraPrint?.hasPrintLine && activeRunningJob.plannedPrintMeters != null ? activeRunningJob.plannedPrintMeters : (activeRunningJob?.targetMeters || 0)).toLocaleString()} m
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#0369a1', fontWeight: '700', display: 'block', marginTop: '2px' }}>
                      {activeRunningJob.printLayerGsm} GSM ({activeRunningJob.printFilmType} {activeRunningJob.micron}µ)
                    </span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Number of Colors</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#7c3aed', marginTop: '2px' }}>
                      {activeRunningJob.colorsCount} Colors
                    </div>
                  </div>
                </div>
                <ExtraPrintShortfallNote shortfall={activeRunningJob.extraPrintShortfall} />

                {/* Substrate Structure */}
                <div style={{ marginTop: '14px', background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase', display: 'block' }}>
                    Substrate Structure & Micron:
                  </span>
                  <strong style={{ fontSize: '0.95rem', color: '#0f172a', display: 'block', marginTop: '2px' }}>
                    {activeRunningJob.structure}
                  </strong>
                </div>

                {/* Variants Breakdown (If Enabled) */}
                {(activeRunningJob.hasVariants || (Array.isArray(activeRunningJob.variants) && activeRunningJob.variants.length > 0)) && (
                  <div style={{ marginTop: '14px', background: '#faf5ff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e9d5ff' }}>
                    <span style={{ fontSize: '0.75rem', color: '#6b21a8', fontWeight: '800', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '8px' }}>
                      🎨 Job Variants & Flavors Distribution:
                    </span>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                      {activeRunningJob.variants.map((v, idx) => {
                        const qty = parseFloat(v.allocatedQtyKg || 0);
                        const total = parseFloat(activeRunningJob.printQtyKg || activeRunningJob.orderQtyKg || 1);
                        const pct = total > 0 ? ((qty / total) * 100).toFixed(1) : '0.0';
                        return (
                          <div key={v.id || idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#ffffff', padding: '6px 10px', borderRadius: '6px', border: '1px solid #f3e8ff', fontSize: '0.82rem' }}>
                            <div>
                              <strong style={{ color: '#1e293b' }}>{v.variantName}</strong>
                              {v.notes && <span style={{ fontSize: '0.74rem', color: '#64748b', marginLeft: '6px' }}>({v.notes})</span>}
                            </div>
                            <div style={{ textAlign: 'right' }}>
                              <span style={{ fontWeight: '800', color: '#7e22ce' }}>{(qty || 0).toLocaleString()} kg</span>
                              <span style={{ fontSize: '0.74rem', color: '#6b21a8', marginLeft: '6px', background: '#f3e8ff', padding: '1px 6px', borderRadius: '4px' }}>{pct}%</span>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Comments for the Order / Special Production Instructions */}
                {(activeRunningJob.orderComments || activeRunningJob.comments || activeRunningJob.notes || activeRunningJob.jobDetails?.orderComments || activeRunningJob.jobDetails?.comments) && (
                  <div style={{ marginTop: '14px', background: '#fffbebf0', padding: '12px 14px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                    <span style={{ fontSize: '0.72rem', color: '#b45309', fontWeight: '800', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      💬 Comments for the Order / Production Notes:
                    </span>
                    <p style={{ fontSize: '0.88rem', color: '#78350f', fontWeight: '600', margin: '4px 0 0 0', whiteSpace: 'pre-wrap' }}>
                      {activeRunningJob.orderComments || activeRunningJob.comments || activeRunningJob.notes || activeRunningJob.jobDetails?.orderComments || activeRunningJob.jobDetails?.comments}
                    </p>
                  </div>
                )}

                {/* Station-wise Inks & Cylinder Stations */}
                <div style={{ marginTop: '16px' }}>
                  <StationWiseInksManager 
                    title="Station-wise Inks & Printing Cylinders"
                    stationWiseInks={
                      (activeRunningJob.stationWiseInks && activeRunningJob.stationWiseInks.length > 0)
                        ? activeRunningJob.stationWiseInks
                        : (activeRunningJob.jobDetails?.stationWiseInks && activeRunningJob.jobDetails?.stationWiseInks.length > 0)
                          ? activeRunningJob.jobDetails.stationWiseInks
                          : (resolveJobMaster(activeRunningJob, jobMasters)?.stationWiseInks && resolveJobMaster(activeRunningJob, jobMasters)?.stationWiseInks.length > 0)
                            ? resolveJobMaster(activeRunningJob, jobMasters).stationWiseInks
                            : (Array.isArray(activeRunningJob.cylinderColors) && activeRunningJob.cylinderColors.length > 0)
                              ? activeRunningJob.cylinderColors.map((col, idx) => ({
                                  stationNumber: idx + 1,
                                  shadeName: typeof col === 'string' ? col : col.colorName || col.name || `Color ${idx + 1}`,
                                  itemCode: '',
                                  company: '',
                                  colorTag: '',
                                  solidPercentage: '',
                                  pricePerKg: '',
                                  cylinderCode: ''
                                }))
                              : []
                    }
                    colorsCount={activeRunningJob.colorsCount || resolveJobMaster(activeRunningJob, jobMasters)?.colorsCount || (activeRunningJob.cylinderColors?.length) || 6}
                    inks={localInks}
                    solventPricePerKg={getMaterialCostSettings()?.solventPricePerKg || 150}
                    fallbackInkRate={getMaterialCostSettings()?.liquidInkPrice || 1500}
                    showInkCost={showInkCost}
                    onSave={handleSaveStationInksFromRun}
                  />
                </div>

                {/* Input Film Substrate Rolls (Consumed) - Live Active Run with Autosave */}
                <div style={{ marginTop: '16px', background: '#ffffff', padding: '16px', borderRadius: '10px', border: '1.5px solid #0284c7', boxShadow: '0 2px 8px rgba(2, 132, 199, 0.08)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px', marginBottom: '12px' }}>
                    <div>
                      <h4 style={{ fontSize: '0.95rem', fontWeight: '900', color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Barcode size={18} style={{ color: '#0284c7' }} /> Input Film Substrate Rolls (Consumed)
                      </h4>
                      <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px', display: 'block' }}>
                        Scan/enter consumed rolls during press run. Unused balances auto-generate RM barcode tags.
                      </span>
                    </div>

                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '1.15rem', fontWeight: '900', color: '#0284c7', marginTop: '2px' }}>
                        Total: {inputRollsList.reduce((sum, r) => sum + (parseFloat(r.consumedWeightKg) || 0), 0).toFixed(2)} kg
                      </div>
                    </div>
                  </div>

                  {/* List of Input Rolls */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', marginBottom: '12px' }}>
                    {inputRollsList.map((roll, index) => {
                      const rollValidation = validateSingleInputFilmRoll(roll, inventoryRolls, { earlierBarcodes: earlierRunBarcodes(activeRunningJob) });
                      const cleanBarcode = String(roll.barcodeId || '').trim();
                      const isBarcodeVerified = Boolean(cleanBarcode && (rollValidation.matchedRoll || (!inventoryRolls || inventoryRolls.length === 0)));
                      const initW = rollValidation.initWeight || parseFloat(roll.initialWeightKg) || 0;
                      const consW = parseFloat(roll.consumedWeightKg) || 0;
                      const balW = Math.max(0, initW - consW);
                      const isPrintingCompleted = Boolean(activeRunningJob.isPrintingCompleted);

                      return (
                        <div 
                          key={roll.id || index} 
                          style={{ 
                            background: '#ffffff', 
                            padding: '14px', 
                            borderRadius: '10px', 
                            border: !cleanBarcode 
                              ? '1.5px solid #fca5a5' 
                              : (!isBarcodeVerified ? '1.5px solid #f87171' : '1px solid #cbd5e1'),
                            boxShadow: '0 1px 4px rgba(0,0,0,0.04)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '10px'
                          }}
                        >
                          {fifoPickNote && (
                            <div data-testid="print-fifo-warning" style={{ background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', borderRadius: '8px', padding: '8px 10px', fontSize: '0.78rem', fontWeight: '700' }}>
                              {fifoPickNote}
                            </div>
                          )}
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                              <span style={{ fontSize: '0.82rem', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span style={{ background: '#0284c7', color: '#ffffff', width: '20px', height: '20px', borderRadius: '50%', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.72rem' }}>
                                  {index + 1}
                                </span>
                                Input Roll #{index + 1}
                              </span>

                              {cleanBarcode && isBarcodeVerified && rollValidation.matchedRoll && (
                                <span style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', borderRadius: '6px', padding: '2px 8px', fontSize: '0.7rem', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                  <CheckCircle size={12} /> Stock Verified ({rollValidation.availableWeight.toFixed(1)} kg)
                                </span>
                              )}
                              {cleanBarcode && !isBarcodeVerified && (
                                <span style={{ background: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5', borderRadius: '6px', padding: '2px 8px', fontSize: '0.7rem', fontWeight: '800' }}>
                                  ❌ Not in Stock
                                </span>
                              )}
                              {!cleanBarcode && (
                                <span style={{ background: '#fef2f2', color: '#dc2626', border: '1px solid #fecaca', borderRadius: '6px', padding: '2px 8px', fontSize: '0.7rem', fontWeight: '800' }}>
                                  ⚠️ Barcode Required
                                </span>
                              )}
                            </div>

                            {inputRollsList.length > 1 && !activeRunningJob.isPrintingCompleted && (
                              <button
                                type="button"
                                onClick={() => handleDeleteInputRollActiveRun(index)}
                                style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#ef4444', borderRadius: '6px', padding: '4px 8px', cursor: 'pointer', fontSize: '0.75rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px' }}
                                title="Remove Input Roll"
                              >
                                <Trash2 size={13} /> Remove
                              </button>
                            )}
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '10px', alignItems: 'end' }}>
                            <div style={{ minWidth: '180px', flex: 1.2 }}>
                              <label style={{ fontSize: '0.7rem', fontWeight: '800', color: !cleanBarcode ? '#dc2626' : (isBarcodeVerified ? '#059669' : '#dc2626'), display: 'flex', alignItems: 'center', gap: '3px', marginBottom: '3px' }}>
                                <Barcode size={12} /> Barcode ID (Scan Entry) <span style={{ color: '#ef4444' }}>* (Mandatory)</span>
                              </label>
                              <input 
                                type="text" 
                                className="form-control" 
                                style={{ 
                                  fontSize: '0.82rem', 
                                  fontWeight: '800', 
                                  color: isBarcodeVerified ? '#047857' : (cleanBarcode ? '#b91c1c' : '#0284c7'), 
                                  border: !cleanBarcode ? '2px solid #ef4444' : (isBarcodeVerified ? '1.5px solid #10b981' : '2px solid #dc2626'), 
                                  background: !cleanBarcode ? '#fef2f2' : (isBarcodeVerified ? '#f0fdf4' : '#fef2f2'), 
                                  width: '100%' 
                                }} 
                                value={roll.barcodeId || ''} 
                                disabled={isPrintingCompleted}
                                onChange={e => handleInputRollBarcodeChangeActiveRun(e.target.value, index)}
                                placeholder="Scan Barcode ID (Required)..."
                              />
                              {!cleanBarcode && (
                                <div style={{ color: '#dc2626', fontSize: '0.68rem', fontWeight: '800', marginTop: '3px' }}>
                                  ⚠️ Barcode ID is mandatory. Scan roll barcode to populate specifications.
                                </div>
                              )}
                              {cleanBarcode && !isBarcodeVerified && (
                                <div style={{ color: '#b91c1c', fontSize: '0.68rem', fontWeight: '800', marginTop: '3px' }}>
                                  ❌ Barcode "{roll.barcodeId}" not found in inventory stock.
                                </div>
                              )}
                              {cleanBarcode && isBarcodeVerified && rollValidation.matchedRoll && (
                                <div style={{ color: '#15803d', fontSize: '0.68rem', fontWeight: '800', marginTop: '3px' }}>
                                  ✓ Stock Verified ({rollValidation.availableWeight.toFixed(1)} kg available)
                                </div>
                              )}
                            </div>

                            <div>
                              <label style={{ fontSize: '0.7rem', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '3px' }}>Substrate</label>
                              <input 
                                type="text" 
                                className="form-control" 
                                style={{ 
                                  fontSize: '0.82rem', 
                                  fontWeight: '700', 
                                  background: !isBarcodeVerified ? '#f8fafc' : '#ffffff', 
                                  color: !isBarcodeVerified ? '#94a3b8' : '#0f172a',
                                  cursor: !isBarcodeVerified ? 'not-allowed' : 'default',
                                  width: '100%' 
                                }} 
                                value={roll.filmType || ''} 
                                disabled={!isBarcodeVerified || isPrintingCompleted}
                                readOnly={!isBarcodeVerified}
                                placeholder={!isBarcodeVerified ? 'Scan barcode' : 'PET / PE'}
                                title={!isBarcodeVerified ? 'Scan a valid barcode first to populate substrate details' : 'Substrate'}
                              />
                            </div>

                            <div>
                              <label style={{ fontSize: '0.7rem', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '3px' }}>Micron (µ)</label>
                              <input 
                                type="number" 
                                className="form-control" 
                                style={{ 
                                  fontSize: '0.82rem', 
                                  fontWeight: '700', 
                                  background: !isBarcodeVerified ? '#f8fafc' : '#ffffff', 
                                  color: !isBarcodeVerified ? '#94a3b8' : '#0f172a',
                                  cursor: !isBarcodeVerified ? 'not-allowed' : 'default',
                                  width: '100%' 
                                }} 
                                value={roll.micron || ''} 
                                disabled={!isBarcodeVerified || isPrintingCompleted}
                                readOnly={!isBarcodeVerified}
                                placeholder={!isBarcodeVerified ? '—' : '12'}
                                title={!isBarcodeVerified ? 'Scan a valid barcode first to populate micron' : 'Micron'}
                              />
                            </div>

                            <div>
                              <label style={{ fontSize: '0.7rem', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '3px' }}>Width (mm)</label>
                              <input 
                                type="number" 
                                className="form-control" 
                                style={{ 
                                  fontSize: '0.82rem', 
                                  fontWeight: '800', 
                                  color: finiteNumber(activeRunningJob.widthMm) !== null && parseFloat(roll.widthMm) > activeRunningJob.widthMm ? '#b45309' : (!isBarcodeVerified ? '#94a3b8' : '#0f172a'), 
                                  background: !isBarcodeVerified ? '#f8fafc' : '#ffffff', 
                                  cursor: !isBarcodeVerified ? 'not-allowed' : 'default',
                                  width: '100%' 
                                }} 
                                value={roll.widthMm || ''} 
                                disabled={!isBarcodeVerified || isPrintingCompleted}
                                readOnly={!isBarcodeVerified}
                                placeholder={!isBarcodeVerified ? '—' : '460'}
                                title={!isBarcodeVerified ? 'Scan a valid barcode first to populate width' : 'Width'}
                              />
                            </div>

                            <div>
                              <label style={{ fontSize: '0.7rem', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '3px' }}>Initial Wt (kg)</label>
                              <input 
                                type="number" 
                                step="0.1"
                                className="form-control" 
                                style={{ 
                                  fontSize: '0.82rem', 
                                  fontWeight: '700', 
                                  background: '#f8fafc', 
                                  color: !isBarcodeVerified ? '#94a3b8' : '#0f172a',
                                  cursor: 'not-allowed',
                                  width: '100%' 
                                }} 
                                value={roll.initialWeightKg || ''} 
                                disabled={true}
                                readOnly={true}
                                placeholder="0.0"
                                title="Initial weight from inward inventory roll"
                              />
                            </div>

                            <div>
                              <label style={{ fontSize: '0.7rem', fontWeight: '800', color: '#059669', display: 'block', marginBottom: '3px' }}>Consumed (kg) *</label>
                              <input 
                                type="number" 
                                step="0.1"
                                min="0.1"
                                className="form-control" 
                                style={{ 
                                  fontSize: '0.88rem', 
                                  fontWeight: '900', 
                                  color: rollValidation.quantityError ? '#b91c1c' : '#059669', 
                                  border: !isBarcodeVerified ? '1px solid #cbd5e1' : (rollValidation.quantityError ? '2px solid #ef4444' : '1.5px solid #10b981'), 
                                  background: !isBarcodeVerified ? '#f8fafc' : (rollValidation.quantityError ? '#fef2f2' : '#ecfdf5'), 
                                  cursor: !isBarcodeVerified ? 'not-allowed' : 'text',
                                  width: '100%' 
                                }} 
                                value={roll.consumedWeightKg || ''} 
                                disabled={!isBarcodeVerified || isPrintingCompleted}
                                onChange={e => handleInputRollFieldChangeActiveRun(index, 'consumedWeightKg', e.target.value)}
                                placeholder={!isBarcodeVerified ? 'Scan roll first' : '85.0'}
                              />
                              {isBarcodeVerified && rollValidation.quantityError && (
                                <div style={{ color: '#dc2626', fontSize: '0.68rem', fontWeight: '800', marginTop: '3px' }}>
                                  ⚠️ {rollValidation.quantityError}
                                </div>
                              )}
                            </div>
                          </div>

                          {(balW > 0 || metersBeforeRun(roll) !== null) && (() => {
                            const before = metersBeforeRun(roll);
                            const run = enteredMetersRun(roll);
                            const balance = derivedBalanceMeters(roll);
                            const hasOverrun = before !== null && run !== null && (run < 0 || run > before);
                            const needsStartingLength = balW > 0.05 && before === null;
                            const willMakeBalanceRoll = balW > 0.05 && balance !== 0;

                            return (
                              <div style={{ background: hasOverrun || needsStartingLength ? '#fef2f2' : '#ecfdf5', border: `1px solid ${hasOverrun || needsStartingLength ? '#fecaca' : '#a7f3d0'}`, padding: '8px 12px', borderRadius: '8px', fontSize: '0.75rem', color: hasOverrun || needsStartingLength ? '#991b1b' : '#047857', display: 'flex', flexDirection: 'column', gap: '8px' }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '6px' }}>
                                  <span>
                                    ⚖️ <strong>Unused Balance: {balW.toFixed(1)} kg</strong>
                                    {willMakeBalanceRoll
                                      ? <> (Barcode Tag <code>{(roll.barcodeId || 'ROLL')}-BAL</code>)</>
                                      : (balance === 0 ? ' (Balance is 0 m — no -BAL roll created)' : '')}
                                  </span>
                                  <span className="badge badge-success" style={{ fontSize: '0.65rem', background: willMakeBalanceRoll ? '#dcfce7' : '#e2e8f0', color: willMakeBalanceRoll ? '#15803d' : '#475569', padding: '2px 8px' }}>
                                    {willMakeBalanceRoll ? 'Auto Balance Barcode' : 'No Balance Roll'}
                                  </span>
                                </div>
                                <div style={{ display: 'flex', gap: '12px', alignItems: 'center', flexWrap: 'wrap' }}>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '800' }}>
                                    Meters run{balW > 0.05 ? ' *' : ''}
                                    <input
                                      type="number"
                                      step="1"
                                      min="0"
                                      required={balW > 0.05}
                                      data-testid={`meters-run-${index}`}
                                      className="form-control"
                                      style={{ 
                                        width: '120px', 
                                        fontWeight: '800', 
                                        color: hasOverrun ? '#b91c1c' : '#0369a1',
                                        border: hasOverrun ? '1.5px solid #ef4444' : '1px solid #cbd5e1'
                                      }}
                                      placeholder="counter m"
                                      title="Meters this roll has run on the press counter (0 or more)."
                                      value={roll.metersRun ?? ''}
                                      disabled={activeRunningJob.isPrintingCompleted}
                                      onChange={e => handleInputRollFieldChangeActiveRun(index, 'metersRun', e.target.value)}
                                    />
                                  </label>
                                  <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '800' }}>
                                    Balance meters
                                    <input
                                      type="number"
                                      data-testid={`balance-meters-${index}`}
                                      className="form-control"
                                      style={{ 
                                        width: '120px', 
                                        fontWeight: '800', 
                                        color: '#047857',
                                        border: '1px solid #cbd5e1',
                                        background: '#f8fafc',
                                        cursor: 'not-allowed'
                                      }}
                                      placeholder={before === null ? 'No roll length' : 'Auto'}
                                      title="Calculated automatically (display-only): Starting length - Meters run."
                                      value={balance !== null ? balance : ''}
                                      readOnly
                                      disabled
                                      tabIndex={-1}
                                    />
                                  </label>
                                  <span data-testid={`derived-balance-meters-${index}`} style={{ fontWeight: '700', color: hasOverrun || needsStartingLength ? '#b91c1c' : '#0369a1', fontSize: '0.72rem' }}>
                                    {(() => {
                                      if (before === null) return '⚠️ Starting length missing on roll — required before End Job or Hold.';
                                      if (run !== null && run < 0) return '⚠️ Meters run cannot be negative.';
                                      if (run !== null && run > before) return `⚠️ Meters run (${run} m) exceeds starting length (${before} m).`;
                                      if (balance === 0) return `Balance: 0 m (${before} m start − ${run} m run — no -BAL roll created)`;
                                      if (balance !== null) return `Auto: ${balance} m (${before} m start − ${run ?? 0} m run)`;
                                      return `Start: ${before} m — enter Meters run`;
                                    })()}
                                  </span>
                                </div>
                              </div>
                            );
                          })()}
                        </div>
                      );
                    })}
                  </div>

                  {!activeRunningJob.isPrintingCompleted && (
                    <button
                      type="button"
                      onClick={handleAddInputRollActiveRun}
                      style={{
                        width: '100%',
                        padding: '8px',
                        background: '#f0f9ff',
                        border: '1.5px dashed #0284c7',
                        borderRadius: '8px',
                        color: '#0369a1',
                        fontWeight: '800',
                        fontSize: '0.8rem',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        cursor: 'pointer'
                      }}
                    >
                      <Plus size={15} /> + Add Input Substrate Roll (Roll #{inputRollsList.length + 1})
                    </button>
                  )}
                </div>
              </div>

              {/* Right Column: Latest Available Artwork Verification */}
              <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '12px', border: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                  <h3 style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <ImageIcon size={18} style={{ color: '#0284c7' }} /> Latest Approved Artwork
                  </h3>

                  {activeRunningJob.artworkUrl && (
                    <div style={{ display: 'flex', gap: '6px' }}>
                      <button 
                        className="btn-secondary" 
                        style={{ padding: '5px 10px', fontSize: '0.75rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px' }}
                        onClick={() => {
                          setZoomArtworkSrc(activeRunningJob.artworkUrl);
                          setIsArtworkZoomOpen(true);
                        }}
                      >
                        <Maximize2 size={13} /> Zoom
                      </button>
                      <button 
                        type="button"
                        onClick={() => openArtworkViewer(activeRunningJob.artworkUrl, activeRunningJob.jobName || 'Artwork')}
                        className="btn-secondary" 
                        style={{ padding: '5px 10px', fontSize: '0.75rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '4px', textDecoration: 'none', cursor: 'pointer' }}
                        title="View / Download Artwork"
                      >
                        <Download size={13} /> Save / View
                      </button>
                    </div>
                  )}
                </div>

                <div 
                  style={{ 
                    flex: 1, 
                    minHeight: '280px', 
                    maxHeight: '380px', 
                    background: '#ffffff', 
                    borderRadius: '8px', 
                    border: '1px solid #cbd5e1', 
                    display: 'flex', 
                    alignItems: 'center', 
                    justifyContent: 'center', 
                    overflow: 'hidden', 
                    cursor: activeRunningJob.artworkUrl ? 'zoom-in' : 'default',
                    position: 'relative'
                  }}
                  onClick={() => {
                    if (activeRunningJob.artworkUrl) {
                      setZoomArtworkSrc(activeRunningJob.artworkUrl);
                      setIsArtworkZoomOpen(true);
                    }
                  }}
                >
                  {activeRunningJob.artworkUrl ? (
                    <StorageImage 
                      src={activeRunningJob.artworkUrl} 
                      alt={activeRunningJob.jobName} 
                      style={{ maxWidth: '100%', maxHeight: '100%', objectFit: 'contain' }} 
                    />
                  ) : (
                    <div style={{ textAlign: 'center', color: '#94a3b8' }}>
                      <ImageIcon size={48} style={{ margin: '0 auto 8px' }} />
                      <p style={{ fontSize: '0.9rem', fontWeight: '600' }}>No artwork image attached</p>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {balancePrintPrompt(activeRunningJob) && (
              <div data-testid="balance-print-prompt" style={{ marginTop: '16px', background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', borderRadius: '10px', padding: '10px 12px', fontWeight: '800', fontSize: '0.88rem' }}>
                {balancePrintPrompt(activeRunningJob)}
              </div>
            )}
            {holdHistoryOf(activeRunningJob).length > 0 && (
              <div data-testid="print-hold-history-run" style={{ marginTop: '12px', fontSize: '0.78rem', color: '#7c2d12' }}>
                {holdHistoryOf(activeRunningJob).map((entry, index) => (
                  <div key={`${entry.heldAt || index}`}>Hold {index + 1}: {entry.reason}{entry.note ? ` (${entry.note})` : ''} · {entry.meters} m · {entry.printedKg} kg · usable {entry.usable ? 'yes' : 'no'}{entry.restartedAt ? ` · restarted ${entry.restartMachineId || ''}` : ''}</div>
                ))}
              </div>
            )}

            {/* End Job stays on the right. Hold Job stays on the left. */}
            {!activeRunningJob.isPrintingCompleted && (
              <div style={{ marginTop: '24px', paddingTop: '16px', borderTop: '2px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
                {canHoldPrint ? (
                  <button
                    type="button"
                    data-testid="hold-job"
                    style={{ padding: '10px 20px', fontWeight: '900', fontSize: '0.9rem', background: '#b45309', color: '#ffffff', border: 'none', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}
                    onClick={() => openHoldModal(activeRunningJob)}
                  >
                    <PauseCircle size={18} /> Hold Job
                  </button>
                ) : <span />}
                <div style={{ display: 'flex', gap: '12px' }}>
                <button 
                  className="btn-secondary" 
                  style={{ padding: '10px 20px', fontWeight: '700', fontSize: '0.9rem' }}
                  onClick={() => setActiveRunningJob(null)}
                >
                  Close View
                </button>
                <button 
                  className="btn-danger" 
                  style={{ 
                    padding: '10px 24px', 
                    fontWeight: '900', 
                    fontSize: '0.95rem', 
                    background: 'linear-gradient(135deg, #dc2626 0%, #b91c1c 100%)', 
                    color: '#ffffff', 
                    display: 'flex', 
                    alignItems: 'center', 
                    gap: '8px',
                    boxShadow: '0 4px 14px rgba(220, 38, 38, 0.3)'
                  }}
                  onClick={() => handleInitiateEndJob(activeRunningJob)}
                >
                  <StopCircle size={18} /> End Job & Enter Production Data
                </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {isHoldModalOpen && holdTargetOrder && (
        <div className="modal-overlay" data-testid="hold-job-modal" onClick={() => !isSubmittingHold && setIsHoldModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: '680px', width: '96%', borderRadius: '16px' }} onClick={(event) => event.stopPropagation()}>
            <div style={{ marginBottom: '12px' }}>
              <span className="badge" style={{ background: '#ffedd5', color: '#9a3412', fontWeight: '900' }}>HOLD JOB</span>
              <h3 style={{ margin: '8px 0 0' }}>{holdTargetOrder.jobName}</h3>
              <p style={{ margin: '4px 0 0', color: '#64748b' }}>This stops the press run. It does not complete the job.</p>
            </div>
            <label style={{ fontSize: '0.8rem', fontWeight: '800' }}>Reason</label>
            <SearchableSelect className="form-control" data-testid="hold-reason" value={holdReason} onChange={(event) => setHoldReason(event.target.value)}>
              <option value="">Choose a reason</option>
              {PRINT_HOLD_REASONS.map((reason) => <option key={reason} value={reason}>{reason}</option>)}
            </SearchableSelect>
            <label style={{ fontSize: '0.8rem', fontWeight: '800', marginTop: '10px', display: 'block' }}>Note {holdReason === PRINT_HOLD_OTHER ? '(required)' : '(optional)'}</label>
            <textarea className="form-control" data-testid="hold-note" rows={2} value={holdNote} onChange={(event) => setHoldNote(event.target.value)} />
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginTop: '10px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: '800' }}>Meters Run Before Stop</label>
                <input className="form-control" data-testid="hold-meters" type="number" min="0" step="0.01" value={holdMeters} onChange={(event) => setHoldMeters(event.target.value)} />
              </div>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: '800' }}>Print Quantity (Kg)</label>
                <input className="form-control" data-testid="hold-kg" type="number" min="0" step="0.01" value={holdPrintedKg} onChange={(event) => setHoldPrintedKg(event.target.value)} />
              </div>
            </div>
            <div style={{ marginTop: '10px' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: '800' }}>Is Printed Quantity Usable</span>
              <div style={{ display: 'flex', gap: '12px', marginTop: '6px' }}>
                <label><input type="radio" name="hold-usable" data-testid="hold-usable-yes" checked={holdUsable === 'yes'} onChange={() => setHoldUsable('yes')} /> Yes, send to SFG store</label>
                <label><input type="radio" name="hold-usable" data-testid="hold-usable-no" checked={holdUsable === 'no'} onChange={() => setHoldUsable('no')} /> No, send to QC Hold Store</label>
              </div>
            </div>
            <div style={{ marginTop: '12px' }}>
              <span style={{ fontSize: '0.8rem', fontWeight: '800' }}>Input rolls consumed before the stop</span>
              {holdRolls.map((roll, index) => {
                const balM = derivedBalanceMeters(roll);
                const startM = metersBeforeRun(roll);
                return (
                  <div key={roll.id || index} style={{ display: 'grid', gridTemplateColumns: '1.3fr 0.65fr 0.65fr 0.75fr 0.75fr', gap: '6px', marginTop: '6px', alignItems: 'center' }}>
                    <input
                      className="form-control"
                      value={roll.barcodeId || ''}
                      placeholder="Barcode"
                      onChange={(event) => {
                        const code = event.target.value;
                        const matched = (inventoryRolls || []).find((r) => String(r?.barcodeId || r?.id || '').trim().toLowerCase() === code.trim().toLowerCase());
                        setHoldRolls((prev) => prev.map((item, itemIndex) => itemIndex === index
                          ? (matched ? scannedInputRoll(item, matched, code, inventory) : { ...item, barcodeId: code })
                          : item));
                      }}
                    />
                    <input className="form-control" type="number" min="0" step="0.01" value={roll.initialWeightKg || ''} placeholder="Initial kg" onChange={(event) => setHoldRolls((prev) => prev.map((item, itemIndex) => itemIndex === index ? { ...item, initialWeightKg: event.target.value } : item))} />
                    <input className="form-control" type="number" min="0" step="0.01" value={roll.consumedWeightKg || ''} placeholder="Consumed kg" onChange={(event) => setHoldRolls((prev) => prev.map((item, itemIndex) => itemIndex === index ? stampInputRollMeters({ ...item, consumedWeightKg: event.target.value }) : item))} />
                    <input className="form-control" data-testid={`hold-meters-run-${index}`} type="number" min="0" step="1" value={roll.metersRun ?? ''} placeholder="Meters run" title={startM ? `Starting length: ${startM} m` : 'Starting length missing on roll'} onChange={(event) => setHoldRolls((prev) => prev.map((item, itemIndex) => itemIndex === index ? stampInputRollMeters({ ...item, metersRun: event.target.value }) : item))} />
                    <input className="form-control" data-testid={`hold-balance-meters-${index}`} type="number" readOnly disabled tabIndex={-1} style={{ background: '#f8fafc', cursor: 'not-allowed' }} value={balM !== null ? balM : ''} placeholder="Bal m" title="Calculated balance meters (display-only)" />
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px' }}>
              <button type="button" className="btn-secondary" disabled={isSubmittingHold} onClick={() => setIsHoldModalOpen(false)}>Cancel</button>
              <button type="button" data-testid="confirm-hold-job" disabled={isSubmittingHold} style={{ background: '#b45309', color: '#fff', border: 'none', borderRadius: '8px', padding: '8px 16px', fontWeight: '900' }} onClick={handleConfirmHold}>
                {isSubmittingHold ? 'Saving…' : 'Save Hold'}
              </button>
            </div>
          </div>
        </div>
      )}

      {isRestartModalOpen && restartTargetOrder && (
        <div className="modal-overlay" data-testid="restart-job-modal" onClick={() => !isSubmittingRestart && setIsRestartModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: '560px', width: '96%', borderRadius: '16px' }} onClick={(event) => event.stopPropagation()}>
            <h3 style={{ marginTop: 0 }}>Restart Job Print</h3>
            <p style={{ color: '#64748b' }}>{restartTargetOrder.jobName}. Earlier meters, kilograms, and rolls stay on this job. This starts a new run.</p>
            {balancePrintPrompt(restartTargetOrder) && (
              <div data-testid="restart-balance-prompt" style={{ background: '#fff7ed', border: '1px solid #fdba74', color: '#9a3412', borderRadius: '10px', padding: '10px 12px', fontWeight: '800' }}>
                {balancePrintPrompt(restartTargetOrder)}
              </div>
            )}
            <label style={{ fontSize: '0.8rem', fontWeight: '800', display: 'block', marginTop: '12px' }}>Machine</label>
            <SearchableSelect className="form-control" data-testid="restart-machine" value={restartMachineId} onChange={(event) => setRestartMachineId(event.target.value)}>
              {rotogravureMachines.map((machine) => {
                const busy = findActivePrintConflict(orders, { orderId: restartTargetOrder.id, machineId: machine.id });
                return (
                  <option key={machine.id} value={machine.id} disabled={Boolean(busy)}>
                    {machine.name}{busy ? ' (running another job)' : machine.id === restartTargetOrder.machineId ? ' (same machine)' : ''}
                  </option>
                );
              })}
            </SearchableSelect>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px' }}>
              <button type="button" className="btn-secondary" disabled={isSubmittingRestart} onClick={() => setIsRestartModalOpen(false)}>Cancel</button>
              <button type="button" data-testid="confirm-restart-job" disabled={isSubmittingRestart} className="btn-primary" onClick={handleConfirmRestart}>
                {isSubmittingRestart ? 'Starting…' : 'Restart Job Print'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: END JOB POP-UP - SHOP FLOOR INPUTS & CONFIRMATION TAB              */}
      {/* ========================================================================= */}
      {isEndJobModalOpen && endJobTargetOrder && (
        <div className="modal-overlay" data-testid="end-job-modal" onClick={() => !isSubmittingEndJob && setIsEndJobModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: '640px', width: '96%', borderRadius: '16px' }} onClick={e => e.stopPropagation()}>
            
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingBottom: '14px', borderBottom: '2px solid #e2e8f0', marginBottom: '16px' }}>
              <div>
                <span className="badge" style={{ background: '#fee2e2', color: '#b91c1c', fontWeight: '900', fontSize: '0.72rem' }}>
                  PRESS RUN COMPLETION
                </span>
                <h3 style={{ fontSize: '1.25rem', fontWeight: '900', color: '#0f172a', marginTop: '4px', margin: 0 }}>
                  {endJobStep === 'input' ? 'Enter Final Production Output Data' : 'Review & Confirm Printing Run Data'}
                </h3>
                <p style={{ fontSize: '0.82rem', color: '#64748b', margin: '2px 0 0' }}>
                  Job: <strong>{endJobTargetOrder.jobName}</strong> ({endJobTargetOrder.jobCode || endJobTargetOrder.id})
                </p>
              </div>

              {!isSubmittingEndJob && (
                <button className="btn-secondary" style={{ padding: '6px' }} onClick={() => setIsEndJobModalOpen(false)}>
                  <X size={18} />
                </button>
              )}
            </div>

            {/* Stepper Tabs Bar */}
            <div style={{ display: 'flex', background: '#f1f5f9', padding: '4px', borderRadius: '10px', marginBottom: '20px' }}>
              <div 
                style={{ 
                  flex: 1, 
                  textAlign: 'center', 
                  padding: '8px', 
                  borderRadius: '8px', 
                  fontSize: '0.82rem', 
                  fontWeight: '800', 
                  background: endJobStep === 'input' ? '#ffffff' : 'transparent',
                  color: endJobStep === 'input' ? '#0284c7' : '#64748b',
                  boxShadow: endJobStep === 'input' ? '0 1px 4px rgba(0,0,0,0.08)' : 'none'
                }}
              >
                1. Operator Shop Floor Data
              </div>
              <div 
                style={{ 
                  flex: 1, 
                  textAlign: 'center', 
                  padding: '8px', 
                  borderRadius: '8px', 
                  fontSize: '0.82rem', 
                  fontWeight: '800', 
                  background: endJobStep === 'confirm' ? '#059669' : 'transparent',
                  color: endJobStep === 'confirm' ? '#ffffff' : '#64748b',
                  boxShadow: endJobStep === 'confirm' ? '0 1px 4px rgba(0,0,0,0.08)' : 'none'
                }}
              >
                2. Confirmation & Save
              </div>
            </div>

            {/* STEP 1: SHOP FLOOR PRODUCTION INPUT FORM */}
            {endJobStep === 'input' && (
              <form onSubmit={handleProceedToConfirmation} style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                {endJobGuardrail && (endJobGuardrail.blocks.length > 0 || endJobGuardrail.filmTypeBlocks.length > 0) && (
                  <div data-testid="end-job-guardrail-block" style={{ background: '#fef2f2', border: '1.5px solid #ef4444', borderRadius: '10px', padding: '12px 14px', color: '#991b1b' }}>
                    <div style={{ fontWeight: '900', marginBottom: '6px' }}>This press run cannot be saved</div>
                    {[...endJobGuardrail.blocks, ...endJobGuardrail.filmTypeBlocks].map((item, index) => (
                      <div key={`${item.rule}-${index}`} style={{ fontSize: '0.82rem', marginTop: '4px' }}>{item.message}</div>
                    ))}
                  </div>
                )}
                {endJobGuardrail && endJobGuardrail.warnings.some((item) => item.nonBlocking && item.rule !== 'speed') && (
                  <div data-testid="end-job-guardrail-note" style={{ background: '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: '10px', padding: '12px 14px', color: '#92400e' }}>
                    <div style={{ fontWeight: '900', marginBottom: '6px' }}>Meters check skipped</div>
                    {endJobGuardrail.warnings.filter((item) => item.nonBlocking && item.rule !== 'speed').map((item, index) => (
                      <div key={`${item.rule}-note-${index}`} style={{ fontSize: '0.82rem', marginTop: '4px' }}>{item.message}</div>
                    ))}
                  </div>
                )}
                {endJobGuardrail && endJobGuardrail.warnings.some((item) => item.rule === 'speed' && item.nonBlocking) && (
                  <div data-testid="end-job-speed-note" style={{ background: '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: '10px', padding: '12px 14px', color: '#92400e' }}>
                    <div style={{ fontWeight: '900', marginBottom: '6px' }}>Press speed note</div>
                    {endJobGuardrail.warnings.filter((item) => item.rule === 'speed' && item.nonBlocking).map((item, index) => (
                      <div key={`speed-note-${index}`} style={{ fontSize: '0.82rem', marginTop: '4px' }}>{item.message}</div>
                    ))}
                  </div>
                )}
                <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr 1fr', gap: '12px' }}>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#0f172a', display: 'block', marginBottom: '4px' }}>Press *</label>
                    <select className="form-control" value={endJobMachineId} onChange={(event) => setEndJobMachineId(event.target.value)} required>
                      <option value="">Select press</option>
                      {rotogravureMachines.map((machine) => (
                        <option key={machine.id} value={machine.id}>{machine.name}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#0f172a', display: 'block', marginBottom: '4px' }}>Operator *</label>
                    <input className="form-control" value={endJobOperator} onChange={(event) => setEndJobOperator(event.target.value)} placeholder="Operator name" required />
                  </div>
                  <div>
                    <label style={{ fontSize: '0.78rem', fontWeight: '800', color: '#0f172a', display: 'block', marginBottom: '4px' }}>Shift *</label>
                    <select className="form-control" value={endJobShift} onChange={(event) => setEndJobShift(event.target.value)} required>
                      <option value="">Select shift</option>
                      <option value="Day Shift (8 AM - 8 PM)">Day Shift (8 AM - 8 PM)</option>
                      <option value="Night Shift (8 PM - 8 AM)">Night Shift (8 PM - 8 AM)</option>
                    </select>
                  </div>
                </div>
                
                {/* Field 1: Actual Meters Printed */}
                <div style={{ background: endJobIsMetersShortfall ? '#fffbeb' : '#f8fafc', padding: '16px', borderRadius: '10px', border: endJobIsMetersShortfall ? '1.5px solid #f59e0b' : '1px solid #e2e8f0', transition: 'all 0.2s ease' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <label style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                        📏 Actual Meters Printed (m) *
                      </label>
                      <span style={{ fontSize: '0.75rem', color: '#0284c7', fontWeight: '700' }} data-testid="end-job-print-target">
                        Target: {(endJobTargetMetersNum || 0).toLocaleString()} m
                        {endJobTargetOrder?.extraPrint?.hasPrintLine && <> <ExtraPrintIncludedNote percent={endJobTargetOrder.extraPrint.percent} /></>}
                        {endJobTargetOrder?.extraPrint?.hasPrintLine && (
                          <span style={{ display: 'block', textAlign: 'right' }}>
                            {endJobTargetOrder.plannedPrintKg ?? endJobTargetOrder.extraPrint.targetKg} kg
                          </span>
                        )}
                      </span>
                    </div>
                    <input 
                      type="number"
                      step="1"
                      min="1"
                      className="form-control"
                      style={{ 
                        fontSize: '1.1rem', 
                        fontWeight: '800', 
                        color: endJobIsMetersShortfall ? '#b45309' : '#0f172a', 
                        border: endJobIsMetersShortfall ? '2px solid #d97706' : '1.5px solid #0284c7', 
                        background: '#ffffff' 
                      }}
                      placeholder="e.g. 5871"
                      value={inputActualMeters}
                      onChange={e => {
                        setInputActualMeters(e.target.value);
                        if (printLessApproved && parseFloat(e.target.value) >= endJobTargetMetersNum) {
                          setPrintLessApproved(false);
                        }
                      }}
                      required
                    />

                    {/* Meter Percentage vs Target Display */}
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '6px' }}>
                      <span style={{ fontSize: '0.72rem', color: '#64748b' }}>
                        Enter final counter meter reading recorded on the press rewinder.
                      </span>
                      {endJobMeterPercentage !== null && (
                        <span 
                          style={{ 
                            fontSize: '0.78rem', 
                            fontWeight: '900', 
                            padding: '2px 8px', 
                            borderRadius: '6px', 
                            background: endJobIsMetersShortfall ? '#fef3c7' : (parseFloat(endJobMeterPercentage) >= 100 ? '#ecfdf5' : '#e0f2fe'),
                            color: endJobIsMetersShortfall ? '#b45309' : (parseFloat(endJobMeterPercentage) >= 100 ? '#047857' : '#0369a1'),
                            border: endJobIsMetersShortfall ? '1px solid #fde68a' : (parseFloat(endJobMeterPercentage) >= 100 ? '1px solid #a7f3d0' : '1px solid #bae6fd')
                          }}
                        >
                          📊 {endJobMeterPercentage}% of Target {endJobIsMetersShortfall ? `(${Math.max(0, (endJobTargetMetersNum || 0) - (endJobActualMetersNum || 0)).toLocaleString()} m Shortfall)` : ((endJobActualMetersNum || 0) > (endJobTargetMetersNum || 0) ? `(+${((endJobActualMetersNum || 0) - (endJobTargetMetersNum || 0)).toLocaleString()} m Extra)` : '(Target Met)')}
                        </span>
                      )}
                    </div>

                    {/* Immediate Warning Box if Less Printed Than Target */}
                    {endJobIsMetersShortfall && (
                      <div style={{ marginTop: '14px', background: '#fef3c7', border: '1.5px solid #f59e0b', borderRadius: '8px', padding: '12px 14px' }}>
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '10px' }}>
                          <AlertTriangle size={20} style={{ color: '#d97706', flexShrink: 0, marginTop: '2px' }} />
                          <div style={{ flex: 1 }}>
                            <div style={{ fontSize: '0.85rem', fontWeight: '900', color: '#92400e', marginBottom: '2px' }}>
                              ⚠️ Shortfall Warning: Actual ({(endJobActualMetersNum || 0).toLocaleString()} m) &lt; Target ({(endJobTargetMetersNum || 0).toLocaleString()} m)
                            </div>
                            <p style={{ margin: 0, fontSize: '0.78rem', color: '#b45309', lineHeight: '1.4' }}>
                              Printed meters are below the target. This is a warning. Continue to confirmation and type a reason. The target does not have to be retyped.
                            </p>

                            <div style={{ display: 'flex', gap: '8px', marginTop: '10px', flexWrap: 'wrap' }}>
                              {/* Continue Job */}
                              <button 
                                type="button" 
                                className="btn-primary" 
                                style={{ 
                                  fontSize: '0.75rem', 
                                  fontWeight: '800', 
                                  padding: '6px 12px', 
                                  background: '#0284c7', 
                                  borderColor: '#0284c7',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '4px'
                                }}
                                onClick={() => setIsEndJobModalOpen(false)}
                                title="Return to active running job on press to print remaining meters"
                              >
                                <Play size={14} /> Continue Job
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    )}
                    <ExtraPrintShortfallNote shortfall={endJobExtraShortfall} testId="end-job-extra-print-shortfall" />
                  </div>

                  {/* Field 2: Ink GSM (In Speed) */}
                  <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <label style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                        🎨 Ink GSM (In Speed) (g/m²) *
                      </label>
                    </div>
                    <input 
                      type="number"
                      step="0.05"
                      min="0.1"
                      className="form-control"
                      style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', border: '1.5px solid #7c3aed', background: '#ffffff' }}
                      placeholder="e.g. 1.50"
                      value={inputInkGsm}
                      onChange={e => setInputInkGsm(e.target.value)}
                      required
                    />
                    <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                      Measured ink application weight on web during running mechanical speed.
                    </span>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                    <div style={{ background: '#fffbeb', padding: '16px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                      <label style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a', margin: 0, display: 'block', marginBottom: '6px' }}>
                        Printing Plain Setting (kg)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        className="form-control"
                        style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', border: '1.5px solid #d97706', background: '#ffffff' }}
                        placeholder="0"
                        value={inputPlainSettingKg}
                        onChange={e => setInputPlainSettingKg(e.target.value)}
                      />
                      <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                        Unprinted film used to set the press. Leave blank for 0.
                      </span>
                    </div>
                    <div style={{ background: '#fffbeb', padding: '16px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                      <label style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a', margin: 0, display: 'block', marginBottom: '6px' }}>
                        Printing Wastage (kg)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        className="form-control"
                        style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', border: '1.5px solid #d97706', background: '#ffffff' }}
                        placeholder="0"
                        value={inputPrintingWastageKg}
                        onChange={e => setInputPrintingWastageKg(e.target.value)}
                      />
                      <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                        Printed or spoiled film that is not in the good output. Leave blank for 0.
                      </span>
                    </div>
                  </div>

                  <div style={{ background: '#fffbeb', padding: '16px', borderRadius: '10px', border: '1px solid #fde68a' }}>
                    <label style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a', margin: 0, display: 'block', marginBottom: '6px' }}>
                      Printing Waste Meters (m) *
                    </label>
                    <input
                      type="number"
                      step="1"
                      min="0"
                      data-testid="end-job-printing-waste-meters"
                      className="form-control"
                      style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', border: '1.5px solid #d97706', background: '#ffffff' }}
                      placeholder="Required (enter 0 if none)"
                      value={inputPrintingWasteMeters}
                      onChange={e => setInputPrintingWasteMeters(e.target.value)}
                      required
                    />
                    <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                      Total meters of plain setting + printed waste film. Enter 0 if there was no waste.
                    </span>
                  </div>

                  {/* Field 3: Printed Output (Roll-Wise Sequence in kgs) */}
                  <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '10px', border: '1px solid #cbd5e1' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                      <div>
                        <label style={{ fontSize: '0.88rem', fontWeight: '900', color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                          <Scale size={18} style={{ color: '#059669' }} /> Printed Output (Roll-Wise Sequence in Kgs) *
                        </label>
                        <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px', display: 'block' }}>
                          Add the net weight and the measured length of each printed roll. The job total is not copied onto a roll.
                        </span>
                      </div>
                      <div style={{ textAlign: 'right' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: '700', color: '#64748b' }}>Total Weight:</span>
                        <div style={{ fontSize: '1.25rem', fontWeight: '900', color: '#059669' }}>
                          {outputRollsList.reduce((sum, r) => sum + (parseFloat(r.netWeightKg) || 0), 0).toFixed(2)} kg
                        </div>
                      </div>
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '12px' }}>
                      {outputRollsList.map((roll, index) => (
                        <div 
                          key={roll.id} 
                          style={{ 
                            display: 'flex', 
                            alignItems: 'center', 
                            gap: '10px', 
                            background: '#ffffff', 
                            padding: '8px 12px', 
                            borderRadius: '8px', 
                            border: '1px solid #e2e8f0',
                            boxShadow: '0 1px 2px rgba(0,0,0,0.03)'
                          }}
                        >
                          <span style={{ fontSize: '0.82rem', fontWeight: '900', color: '#334155', minWidth: '70px' }}>
                            Roll #{index + 1}
                          </span>

                          <div style={{ flex: 1, position: 'relative' }}>
                            <input 
                              type="number"
                              step="0.1"
                              min="0.1"
                              className="form-control"
                              style={{ fontSize: '1rem', fontWeight: '800', color: '#059669', border: '1.5px solid #10b981', background: '#f0fdf4' }}
                              placeholder={`Roll #${index + 1} Weight (kg)`}
                              value={roll.netWeightKg}
                              onChange={e => {
                                const val = e.target.value;
                                setOutputRollsList(prev => prev.map((r, i) => i === index ? { ...r, netWeightKg: val } : r));
                              }}
                              required
                            />
                          </div>
                          <div style={{ width: '140px' }}>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              className="form-control"
                              data-testid={`printed-roll-meters-${index}`}
                              style={{ fontSize: '1rem', fontWeight: '800', color: '#0369a1', border: '1.5px solid #0284c7', background: '#f0f9ff' }}
                              placeholder="Length (m)"
                              value={roll.lengthMeters || ''}
                              onChange={e => {
                                const val = e.target.value;
                                setOutputRollsList(prev => prev.map((r, i) => i === index ? { ...r, lengthMeters: val } : r));
                              }}
                              required
                            />
                          </div>

                          <WeighingScaleCaptureButton 
                            onCapture={(weight) => {
                              setOutputRollsList(prev => prev.map((r, i) => i === index ? { ...r, netWeightKg: String(weight) } : r));
                            }} 
                          />

                          {outputRollsList.length > 1 && (
                            <button
                              type="button"
                              onClick={() => {
                                setOutputRollsList(prev => prev.filter((_, i) => i !== index));
                              }}
                              style={{
                                background: '#fef2f2',
                                border: '1px solid #fecaca',
                                color: '#ef4444',
                                borderRadius: '6px',
                                padding: '6px 8px',
                                cursor: 'pointer'
                              }}
                              title="Remove Roll"
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      ))}
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setOutputRollsList(prev => [
                          ...prev,
                          { id: `roll-${Date.now()}-${prev.length + 1}`, rollNo: prev.length + 1, netWeightKg: '', lengthMeters: '' }
                        ]);
                      }}
                      style={{
                        width: '100%',
                        padding: '8px',
                        background: '#ecfdf5',
                        border: '1.5px dashed #10b981',
                        borderRadius: '8px',
                        color: '#047857',
                        fontWeight: '800',
                        fontSize: '0.82rem',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '6px',
                        cursor: 'pointer'
                      }}
                    >
                      <Plus size={16} /> + Add Next Printed Roll (Roll #{outputRollsList.length + 1})
                    </button>
                  </div>

                  {/* Field 4: Operator Remarks / Notes (Optional) */}
                  <div>
                    <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '4px' }}>
                      Shift / Operator Notes (Optional)
                    </label>
                    <textarea
                      rows={2}
                      className="form-control"
                      placeholder="e.g. Viscosity maintained at 15s B4 cup, blade changed at 3000m..."
                      value={inputOperatorNotes}
                      onChange={e => setInputOperatorNotes(e.target.value)}
                      style={{ fontSize: '0.85rem' }}
                    />
                  </div>

                  {/* Action Buttons */}
                  <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '8px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
                    <button 
                      type="button" 
                      className="btn-secondary" 
                      onClick={() => setIsEndJobModalOpen(false)}
                      style={{ padding: '9px 18px', fontWeight: '700' }}
                    >
                      Cancel
                    </button>
                    <button 
                      type="submit" 
                      className="btn-primary" 
                      style={{ padding: '9px 22px', fontWeight: '900', background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', display: 'flex', alignItems: 'center', gap: '6px' }}
                    >
                      Proceed to Confirmation Review <ChevronRight size={16} />
                    </button>
                  </div>
                </form>
            )}

            {/* STEP 2: CONFIRMATION TAB & FINAL SUMMARY */}
            {endJobStep === 'confirm' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '18px' }}>
                
                {endJobGuardrail && (endJobGuardrail.warnings.length > 0 || endJobGuardrail.filmTypeBlocks.length > 0 || endJobGuardrail.blocks.length > 0) && (
                  <div data-testid="end-job-guardrail-review" style={{ background: endJobGuardrail.blocks.length ? '#fef2f2' : '#fffbeb', border: '1.5px solid #f59e0b', borderRadius: '10px', padding: '12px 14px' }}>
                    <div style={{ fontWeight: '900', marginBottom: '6px' }}>Job Master checks</div>
                    {[...endJobGuardrail.blocks, ...endJobGuardrail.filmTypeBlocks, ...endJobGuardrail.warnings].map((item, index) => (
                      <div key={`${item.rule}-${index}`} style={{ fontSize: '0.82rem', marginTop: '4px' }}>{item.message}</div>
                    ))}
                    {endJobGuardrail.warnings.some((item) => !item.nonBlocking) && (
                      <label style={{ display: 'block', marginTop: '10px', fontSize: '0.78rem', fontWeight: '800' }}>
                        Reason for the warning *
                        <textarea className="form-control" value={endJobWarningReason} onChange={(event) => setEndJobWarningReason(event.target.value)} rows={2} placeholder="Why this run is outside the Job Master limit" />
                      </label>
                    )}
                    {endJobGuardrail.filmTypeBlocks.length > 0 && (
                      <label style={{ display: 'block', marginTop: '10px', fontSize: '0.78rem', fontWeight: '800' }}>
                        Supervisor reason for a different film type {canOverrideFilmType(currentUser) ? '*' : '(Admin, Plant Manager, or Production Manager)'}
                        <textarea className="form-control" value={endJobFilmOverrideReason} onChange={(event) => setEndJobFilmOverrideReason(event.target.value)} rows={2} placeholder="Why this film is accepted" disabled={!canOverrideFilmType(currentUser)} />
                      </label>
                    )}
                  </div>
                )}

                <div style={{ background: '#ecfdf5', border: '1.5px solid #a7f3d0', padding: '16px 20px', borderRadius: '12px', color: '#065f46' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <CheckCircle size={22} style={{ color: '#059669' }} />
                    <div>
                      <h4 style={{ margin: 0, fontSize: '1.05rem', fontWeight: '900' }}>Confirm Job Completion Summary</h4>
                      <p style={{ margin: '2px 0 0', fontSize: '0.8rem', color: '#047857' }}>
                        Please review the shop floor execution figures before saving to the database.
                      </p>
                    </div>
                  </div>
                </div>

                {/* Data Review Comparison Grid */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #e2e8f0' }}>
                  
                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                      <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Actual Meters Printed</span>
                      {endJobTargetOrder.targetMeters > 0 && (
                        <span 
                          style={{ 
                            fontSize: '0.72rem', 
                            fontWeight: '900', 
                            padding: '2px 6px', 
                            borderRadius: '4px',
                            background: parseFloat(inputActualMeters) < endJobTargetOrder.targetMeters ? '#fef3c7' : '#ecfdf5',
                            color: parseFloat(inputActualMeters) < endJobTargetOrder.targetMeters ? '#b45309' : '#047857',
                            border: parseFloat(inputActualMeters) < endJobTargetOrder.targetMeters ? '1px solid #fde68a' : '1px solid #a7f3d0'
                          }}
                        >
                          {((parseFloat(inputActualMeters) / endJobTargetOrder.targetMeters) * 100).toFixed(1)}% of Target
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: parseFloat(inputActualMeters) < (endJobTargetOrder?.targetMeters || 0) ? '#b45309' : '#0284c7', marginTop: '2px' }}>
                      {(parseFloat(inputActualMeters) || 0).toLocaleString()} m
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Target: {(endJobTargetOrder?.targetMeters || 0).toLocaleString()} m</span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Printed Output (Net Weight)</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#059669', marginTop: '2px' }}>
                      {(parseFloat(inputPrintedOutputKg) || 0).toLocaleString()} kg
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Order Qty: {endJobTargetOrder.printQtyKg} kg</span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Ink GSM (In Speed)</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#7c3aed', marginTop: '2px' }}>
                      {parseFloat(inputInkGsm).toFixed(2)} GSM
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Measured on running web</span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Printing Plain Setting (kg)</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#b45309', marginTop: '2px' }}>
                      {(parseOptionalKg(inputPlainSettingKg) || 0).toFixed(2)} kg
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Sent to the scrap store when above 0</span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Printing Wastage (kg)</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#b45309', marginTop: '2px' }}>
                      {(parseOptionalKg(inputPrintingWastageKg) || 0).toFixed(2)} kg
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Sent to the scrap store when above 0</span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #fde68a' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Printing Waste Meters (m)</span>
                    <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#b45309', marginTop: '2px' }}>
                      {(finiteNumber(inputPrintingWasteMeters) ?? 0).toLocaleString()} m
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Recorded waste film length on press</span>
                  </div>

                  <div style={{ background: '#ffffff', padding: '12px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Substrate Layer</span>
                    <div style={{ fontSize: '1.05rem', fontWeight: '800', color: '#0f172a', marginTop: '4px' }}>
                      {endJobTargetOrder.printFilmType} {endJobTargetOrder.micron}µ
                    </div>
                    <span style={{ fontSize: '0.72rem', color: '#64748b' }}>{endJobTargetOrder.printLayerGsm} GSM • {endJobTargetOrder.widthMm} mm width</span>
                  </div>
                </div>

                {/* Input Substrate Rolls Verification Summary Table */}
                <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #cbd5e1' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <h4 style={{ fontSize: '0.92rem', fontWeight: '900', color: '#0f172a', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Barcode size={17} style={{ color: '#0284c7' }} /> Input Substrate Rolls Verification Summary
                    </h4>
                    <span className="badge badge-success" style={{ fontSize: '0.72rem', background: '#dcfce7', color: '#15803d' }}>
                      ✓ Verified from Active Run
                    </span>
                  </div>

                  <div style={{ overflowX: 'auto', background: '#ffffff', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '12px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem', textAlign: 'left' }}>
                      <thead>
                        <tr style={{ background: '#f1f5f9', borderBottom: '1px solid #cbd5e1', color: '#475569', fontWeight: '800' }}>
                          <th style={{ padding: '8px 12px' }}>Roll #</th>
                          <th style={{ padding: '8px 12px' }}>Barcode ID</th>
                          <th style={{ padding: '8px 12px' }}>Substrate & Size</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right' }}>Initial Wt</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right' }}>Consumed Wt</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right' }}>Meters run</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right' }}>Balance meters</th>
                          <th style={{ padding: '8px 12px', textAlign: 'right' }}>Unused Balance</th>
                        </tr>
                      </thead>
                      <tbody>
                        {inputRollsList.map((roll, idx) => {
                          const initW = parseFloat(roll.initialWeightKg) || 0;
                          const consW = parseFloat(roll.consumedWeightKg) || 0;
                          const balW = Math.max(0, initW - consW);
                          const balBarcodeId = roll.barcodeId ? `${roll.barcodeId}-BAL` : `RM-BAL-ROLL-${idx + 1}`;

                          return (
                            <tr key={roll.id || idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                              <td style={{ padding: '8px 12px', fontWeight: '800', color: '#0f172a' }}>Roll #{idx + 1}</td>
                              <td style={{ padding: '8px 12px', fontWeight: '800', color: '#0284c7' }}>{roll.barcodeId || '—'}</td>
                              <td style={{ padding: '8px 12px', color: '#334155' }}>
                                <strong>{roll.filmType || NOT_RECORDED}</strong> {finiteNumber(roll.micron) ?? NOT_RECORDED}µ ({finiteNumber(roll.widthMm) ?? NOT_RECORDED} mm)
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '700' }}>{initW.toFixed(1)} kg</td>
                              <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '900', color: '#059669' }}>{consW.toFixed(1)} kg</td>
                              <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '800', color: '#0369a1' }}>
                                {enteredMetersRun(roll) !== null ? `${enteredMetersRun(roll)} m` : '—'}
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '800', color: '#0369a1' }}>
                                {derivedBalanceMeters(roll) !== null ? `${derivedBalanceMeters(roll)} m` : '—'}
                              </td>
                              <td style={{ padding: '8px 12px', textAlign: 'right', color: balW > 0 && derivedBalanceMeters(roll) !== 0 ? '#b45309' : '#64748b' }}>
                                {balW > 0 && derivedBalanceMeters(roll) !== 0 ? (
                                  <div>
                                    <strong style={{ color: '#b45309' }}>{balW.toFixed(1)} kg</strong>
                                    <div style={{ fontSize: '0.68rem', color: '#64748b' }}>Tag: {balBarcodeId}</div>
                                  </div>
                                ) : (
                                  derivedBalanceMeters(roll) === 0 ? '0 m (No -BAL roll)' : '0.0 kg (Fully Consumed)'
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* Calculations Summary Badges */}
                  <EndJobCalculationsBadges 
                    endJobTargetOrder={endJobTargetOrder} 
                    inputRollsList={inputRollsList} 
                    jobMasters={jobMasters} 
                    inputPrintedOutputKg={inputPrintedOutputKg} 
                    inputActualMeters={inputActualMeters}
                    plainSettingKg={inputPlainSettingKg}
                    printingWastageKg={inputPrintingWastageKg}
                  />
                </div>

                {inputOperatorNotes && (
                  <div style={{ background: '#f8fafc', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '800', textTransform: 'uppercase' }}>Operator Notes:</span>
                    <p style={{ margin: '4px 0 0', fontSize: '0.85rem', color: '#0f172a' }}>{inputOperatorNotes}</p>
                  </div>
                )}

                {/* Actions */}
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
                  <button 
                    type="button" 
                    className="btn-secondary" 
                    disabled={isSubmittingEndJob}
                    onClick={() => setEndJobStep('input')}
                    style={{ padding: '9px 18px', fontWeight: '700' }}
                  >
                    ← Back to Edit
                  </button>

                  <button 
                    type="button" 
                    className="btn-success" 
                    disabled={isSubmittingEndJob}
                    onClick={handleConfirmEndJobSave}
                    style={{ 
                      padding: '10px 24px', 
                      fontWeight: '900', 
                      fontSize: '0.95rem', 
                      background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', 
                      color: '#ffffff', 
                      display: 'flex', 
                      alignItems: 'center', 
                      gap: '8px',
                      boxShadow: '0 4px 14px rgba(5, 150, 105, 0.3)' 
                    }}
                  >
                    {isSubmittingEndJob ? (
                      <>
                        <RefreshCw size={16} className="animate-spin" /> Saving...
                      </>
                    ) : (
                      <>
                        <CheckCheck size={18} /> Confirm and Save
                      </>
                    )}
                  </button>
                </div>
              </div>
            )}

          </div>
        </div>
      )}

      {/* Fullscreen Artwork Zoom Modal */}
      {isArtworkZoomOpen && zoomArtworkSrc && (
        <div className="modal-overlay" onClick={() => setIsArtworkZoomOpen(false)} style={{ zIndex: 10000 }}>
          <div style={{ position: 'relative', maxWidth: '92vw', maxHeight: '92vh' }} onClick={e => e.stopPropagation()}>
            <button 
              onClick={() => setIsArtworkZoomOpen(false)}
              style={{ position: 'absolute', top: '-14px', right: '-14px', width: '36px', height: '36px', borderRadius: '50%', background: '#0f172a', color: '#ffffff', border: '2px solid #ffffff', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', zIndex: 10001 }}
            >
              <X size={20} />
            </button>
            <StorageImage 
              src={zoomArtworkSrc} 
              alt="Artwork Fullscreen" 
              style={{ maxWidth: '92vw', maxHeight: '92vh', objectFit: 'contain', borderRadius: '12px', boxShadow: '0 8px 32px rgba(0,0,0,0.4)', background: '#ffffff' }} 
            />
          </div>
        </div>
      )}

      {/* Machine Add/Edit Modal */}
      {isMachineModalOpen && (
        <div className="modal-overlay" onClick={() => setIsMachineModalOpen(false)}>
          <div className="modal-content" style={{ maxWidth: '520px' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1.2rem', fontWeight: '800' }}>
                {editingMachineId ? 'Edit Printing Machine' : 'Add New Rotogravure Press'}
              </h3>
              <button className="btn-secondary" style={{ padding: '6px' }} onClick={() => setIsMachineModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveMachineForm} style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Machine Name *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  placeholder="e.g. Rotogravure Press 1 (8-Color)" 
                  value={machineName} 
                  onChange={e => setMachineName(e.target.value)} 
                  required 
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Colors Capacity *</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={machineColors} 
                    onChange={e => setMachineColors(e.target.value)} 
                    required 
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Max Speed (m/min) *</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={machineMaxSpeed} 
                    onChange={e => setMachineMaxSpeed(e.target.value)} 
                    required 
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Max Web Width (mm) *</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={machineMaxWidth} 
                    onChange={e => setMachineMaxWidth(e.target.value)} 
                    required 
                  />
                </div>
                <div>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Status</label>
                  <SearchableSelect className="form-control" value={machineStatus} onChange={e => setMachineStatus(e.target.value)}>
                    <option value="Active">Active / Operational</option>
                    <option value="Maintenance">Under Maintenance</option>
                    <option value="Inactive">Inactive</option>
                  </SearchableSelect>
                </div>
              </div>

              <div>
                <label style={{ fontSize: '0.8rem', fontWeight: '700' }}>Plant Location</label>
                <input 
                  type="text" 
                  className="form-control" 
                  placeholder="e.g. Bay 1 - Rotogravure Hall" 
                  value={machineLocation} 
                  onChange={e => setMachineLocation(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '10px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsMachineModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary" style={{ padding: '8px 20px', fontWeight: '800' }}>
                  Save Press Configuration
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Automatic Barcode Printing Modal for Generated SFG Rolls */}
      {completionSummary && (
        <PrintRunCompletionSummary
          {...completionSummary}
          onPrint={(rolls) => {
            const allowed = rollsEligibleForBarcodeLabel(rolls);
            if (allowed.length) setSelectedRollsForAutoPrint(allowed);
          }}
          onClose={() => setCompletionSummary(null)}
        />
      )}

      {selectedRollsForAutoPrint && (
        <BarcodePrinterModal 
          rolls={selectedRollsForAutoPrint}
          inventory={inventory}
          inventoryRolls={inventoryRolls}
          showInkCost={showInkCost}
          onClose={() => setSelectedRollsForAutoPrint(null)} 
        />
      )}

    </div>
  );
}
