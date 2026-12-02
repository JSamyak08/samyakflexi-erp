import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  ClipboardCheck,
  Info,
  Plus,
  QrCode,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import ModalOverlay from './ModalOverlay';
import SearchableSelect from './SearchableSelect';
import WeighingScaleCaptureButton from './WeighingScaleCaptureButton';
import UniversalBarcodeScannerModal from './UniversalBarcodeScannerModal';
import { legacyOutputBarcode, outputEntryNet, round2 } from '../utils/consumeRollEntries';
import { stockAvailableKg } from '../utils/finishedGoods';
import {
  buildPostLaminationPayload,
  generateLaminationClientRequestId,
} from '../services/postLaminationConsumption';
import {
  DEFAULT_METERS_WARNING_TOLERANCE_PCT,
  applyNcoOhEdit,
  classifySfgLotForLamination,
  computeOrderLaminationProgress,
  displayBalanceMetersForInput,
  evaluateLaminationCloseRule,
  inputRollMetersWarning,
  laminationOrderDraftKey,
  resetNcoOhToRatio,
  resolveOrderLaminationSpec,
  validateLaminationWorkspaceDraft,
} from '../utils/laminationQueue';
import { recordBelongsToOrder } from '../utils/jobRouting';
import { fifoAgeForBarcode, fifoMaterialKey, formatFifoAgeLabel, rollsByBarcode } from '../utils/fifoUtils';

const WORKSPACE_LABELS = {
  en: {
    backToQueue: 'Back to Ready Queue',
    noOrderTitle: 'Order not found',
    noOrderBody: 'This order could not be found in the current workspace.',
    noLaminationTitle: 'No lamination required for this job',
    noLaminationBody: 'Single-layer Surface / Reverse jobs or routings without Solventless Lamination never enter lamination.',
    readOnlyNote: 'Read-only access. Posting runs and closing the stage are disabled for your role.',
    pass1Label: 'Pass 1 (L1)',
    pass2Label: 'Pass 2 (L2)',
    targetQty: 'Order Qty',
    l1Done: 'L1 Output',
    l2Done: 'L2 Output',
    remaining: 'Remaining',
    savedLocal: 'Draft saved on device',
    step1: '1. Input Roll',
    step2: '2. Film & Adhesive',
    step3: '3. Waste & Output',
    step4: '4. Review & Close',
    scanRoll: 'Scan Barcode',
    addInputRoll: 'Add Input Roll',
    pickReadyLot: 'Tap a ready SFG roll for this order',
    noReadyLots: 'No ready SFG rolls found for this pass yet.',
    consumedKg: 'Consumed Kg',
    metersRun: 'Meters Run (counter m)',
    balanceMeters: 'Balance Meters (auto)',
    substrateTitle: 'Substrate Film Roll',
    pickSubstrate: 'Select Substrate Roll (FIFO first)',
    machineLabel: 'Lamination Machine',
    shiftLabel: 'Shift',
    operatorLabel: 'Operator',
    adhGsm: 'Adhesive GSM (Entered)',
    ncoKg: 'NCO (kg)',
    ohKg: 'OH (kg)',
    totalAdhKg: 'Total Adhesive (kg)',
    adhRatioHint: 'Default NCO:OH = 100:71 by weight (editable).',
    resetNcoOhRatio: 'reset to 100:71',
    wasteTitle: 'Stage Wastage (0 allowed)',
    plainWasteKg: 'Plain Substrate Waste (kg)',
    lamWasteKg: 'Laminate Waste (kg)',
    wasteMeters: 'Waste Meters (m)',
    outputsTitle: 'Laminated Output Roll(s)',
    addOutputRoll: 'Add Output Roll',
    grossKg: 'Gross Kg',
    tareKg: 'Tare Kg',
    netKg: 'Net Kg',
    laminatedMeters: 'Laminated Meters (m)',
    storageBay: 'Storage Bay',
    prevStep: 'Previous Step',
    nextStep: 'Next Step',
    reviewTitle: 'Pre-Post Review & Close Rule',
    postButton: 'Post Lamination Run',
    postingButton: 'Posting Run...',
    postSuccess: 'Posted successfully — stock & production record updated.',
    closeCardTitle: 'Finish Lamination Stage',
    openCloseModal: 'Review & Finish Lamination',
    shortCloseModalTitle: 'Confirm Short-Close (< 90%)',
    closeModalTitle: 'Confirm Lamination Stage Complete',
    shortReasonLabel: 'Manager Short-Close Reason (Required)',
    shortReasonPlaceholder: 'Explain why lamination is closing below 90% of order qty...',
    closeCommitBtn: 'Confirm Stage Close',
    closingCommitBtn: 'Closing Stage...',
    cancel: 'Cancel',
  },
  hi: {
    backToQueue: 'तैयार कतार पर वापस जाएं',
    noOrderTitle: 'ऑर्डर नहीं मिला',
    noOrderBody: 'यह ऑर्डर वर्तमान लिस्ट में उपलब्ध नहीं है।',
    noLaminationTitle: 'इस जॉब में लैमिनेशन की आवश्यकता नहीं है',
    noLaminationBody: 'सिंगल-लेयर सरफेस / रिवर्स जॉब या बिना लैमिनेशन रूटिंग वाले जॉब कतार में नहीं आते।',
    readOnlyNote: 'केवल देखने की अनुमति। इस भूमिका के लिए रन पोस्ट और क्लोज़ बंद हैं।',
    pass1Label: 'पास 1 (L1)',
    pass2Label: 'पास 2 (L2)',
    targetQty: 'ऑर्डर मात्रा',
    l1Done: 'L1 उत्पादन',
    l2Done: 'L2 उत्पादन',
    remaining: 'शेष',
    savedLocal: 'ड्राफ्ट डिवाइस पर सुरक्षित',
    step1: '1. इनपुट रोल',
    step2: '2. फिल्म व गोंद',
    step3: '3. वेस्टेज व आउटपुट',
    step4: '4. समीक्षा व क्लोज़',
    scanRoll: 'बारकोड स्कैन करें',
    addInputRoll: 'इनपुट रोल जोड़ें',
    pickReadyLot: 'इस ऑर्डर के तैयार SFG रोल चुनें',
    noReadyLots: 'इस पास के लिए कोई तैयार SFG रोल नहीं मिला।',
    consumedKg: 'उपयोग किग्रा (Kg)',
    metersRun: 'चले मीटर (काउंटर)',
    balanceMeters: 'शेष मीटर (ऑटो)',
    substrateTitle: 'सब्सट्रेट फिल्म रोल',
    pickSubstrate: 'सब्सट्रेट रोल चुनें (FIFO पहले)',
    machineLabel: 'लैमिनेशन मशीन',
    shiftLabel: 'शिफ्ट',
    operatorLabel: 'ऑपरेटर',
    adhGsm: 'एडहेसिव GSM',
    ncoKg: 'NCO (किग्रा)',
    ohKg: 'OH (किग्रा)',
    totalAdhKg: 'कुल एडहेसिव (किग्रा)',
    adhRatioHint: 'Default NCO:OH = 100:71 by weight (editable). / डिफ़ॉल्ट अनुपात 100:71 (बदल सकते हैं)।',
    resetNcoOhRatio: '100:71 पर वापस',
    wasteTitle: 'वेस्टेज (0 मान्य है)',
    plainWasteKg: 'प्लेन सब्सट्रेट वेस्ट (किग्रा)',
    lamWasteKg: 'लैमिनेट वेस्ट (किग्रा)',
    wasteMeters: 'वेस्ट मीटर (m)',
    outputsTitle: 'लैमिनेटेड आउटपुट रोल',
    addOutputRoll: 'आउटपुट रोल जोड़ें',
    grossKg: 'ग्रॉस किग्रा',
    tareKg: 'टेयर किग्रा',
    netKg: 'नेट किग्रा',
    laminatedMeters: 'लैमिनेटेड मीटर (m)',
    storageBay: 'स्टोरेज बे',
    prevStep: 'पिछला चरण',
    nextStep: 'अगला चरण',
    reviewTitle: 'समीक्षा व स्टेज क्लोज़ नियम',
    postButton: 'लैमिनेशन रन पोस्ट करें',
    postingButton: 'पोस्ट हो रहा है...',
    postSuccess: 'रन सुरक्षित रूप से पोस्ट हुआ — स्टॉक अपडेट हो गया।',
    closeCardTitle: 'लैमिनेशन स्टेज पूरा करें',
    openCloseModal: 'लैमिनेशन पूर्ण / क्लोज़ देखें',
    shortCloseModalTitle: 'शॉर्ट-क्लोज़ पुष्टि (< 90%)',
    closeModalTitle: 'लैमिनेशन स्टेज पूर्ण पुष्टि',
    shortReasonLabel: 'मैनेजर शॉर्ट-क्लोज़ कारण (अनिवार्य)',
    shortReasonPlaceholder: '90% से कम पर बंद करने का कारण लिखें...',
    closeCommitBtn: 'स्टेज क्लोज़ कन्फर्म करें',
    closingCommitBtn: 'क्लोज़ हो रहा है...',
    cancel: 'रद्द करें',
  },
};

const SHIFT_MEMORY_KEY = 'lamination_shift_defaults_v1';

function readStorageJson(key, fallback) {
  try {
    const raw = window.localStorage?.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeStorageJson(key, value) {
  try {
    window.localStorage?.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore storage quota issues gracefully.
  }
}

function isFilmRoll(roll) {
  if (!roll) return false;
  const avail = Number(roll.availableWeightKg ?? roll.netWeightKg ?? 0) || 0;
  if (!(avail > 0.05)) return false;
  if (String(roll.qcStatus || '').toLowerCase() === 'rejected' || String(roll.qcStatus || '').toLowerCase() === 'hold') {
    return false;
  }
  const type = String(roll.rollType || '').toUpperCase();
  const cat = String(roll.category || '').toLowerCase();
  return type === 'RAW_MATERIAL' || cat.includes('raw') || cat.includes('film');
}

export default function LaminationWorkspace({
  orderId = '',
  order = null,
  sfgGoods = [],
  inventory = [],
  inventoryRolls = [],
  jobMasters = [],
  machines = [],
  productionRecords = [],
  laminationRuns = [],
  orderProgress = null,
  cylinders = [],
  inks = [],
  grns = [],
  vendors = [],
  dispatchShipments = [],
  deliveryChallans = [],
  currentUser = null,
  canEdit = false,
  metersTolerancePct = DEFAULT_METERS_WARNING_TOLERANCE_PCT,
  lang = 'en',
  onBack,
  onPostRun,
  onCloseStage,
}) {
  const t = WORKSPACE_LABELS[lang] || WORKSPACE_LABELS.en;
  const spec = useMemo(() => resolveOrderLaminationSpec(order, jobMasters), [order, jobMasters]);
  const lamMachines = useMemo(
    () => (machines || []).filter((m) => /laminat/i.test(`${m.type || ''} ${m.name || ''}`) && m.status !== 'Maintenance'),
    [machines]
  );

  const matchedSfg = useMemo(
    () => (order ? (sfgGoods || []).filter((lot) => recordBelongsToOrder(lot, order)) : []),
    [order, sfgGoods]
  );
  const matchedRecords = useMemo(
    () => (order ? (productionRecords || []).filter((rec) => recordBelongsToOrder(rec, order)) : []),
    [order, productionRecords]
  );

  const progress = useMemo(
    () => computeOrderLaminationProgress({
      order,
      laminationPasses: spec.laminationPasses,
      matchedSfg,
      matchedRecords,
      laminationRuns,
      orderProgress,
    }),
    [order, spec.laminationPasses, matchedSfg, matchedRecords, laminationRuns, orderProgress]
  );

  const readyL1Lots = useMemo(
    () => matchedSfg
      .filter((lot) => stockAvailableKg(lot) > 0.05 && classifySfgLotForLamination(lot) === 'printed')
      .map((lot) => ({ ...lot, availableKg: round2(stockAvailableKg(lot)) })),
    [matchedSfg]
  );
  const readyL2Lots = useMemo(
    () => (spec.laminationPasses >= 2
      ? matchedSfg
        .filter((lot) => stockAvailableKg(lot) > 0.05 && classifySfgLotForLamination(lot) === 'lam_l1')
        .map((lot) => ({ ...lot, availableKg: round2(stockAvailableKg(lot)) }))
      : []),
    [matchedSfg, spec.laminationPasses]
  );

  const defaultPass = useMemo(() => {
    if (spec.laminationPasses >= 2 && readyL2Lots.length > 0 && readyL1Lots.length === 0) return 2;
    return 1;
  }, [spec.laminationPasses, readyL1Lots.length, readyL2Lots.length]);

  const draftKey = useMemo(() => laminationOrderDraftKey(order?.id || orderId), [order?.id, orderId]);
  const shiftDefaults = useMemo(() => readStorageJson(SHIFT_MEMORY_KEY, {}), []);

  const buildBlankDraft = () => {
    const defaultMachine = spec.laminationMachines[0] || shiftDefaults.machineName || lamMachines[0]?.name || 'Nordmeccanica Duplex';
    const baseBarcode = legacyOutputBarcode('SFG', order?.id || orderId, Date.now());
    return {
      clientRequestId: generateLaminationClientRequestId(),
      pass: defaultPass,
      machineName: defaultMachine,
      shift: shiftDefaults.shift || 'Day',
      operatorName: currentUser?.name || '',
      inputRolls: [],
      substrateRoll: {
        barcode: '',
        filmType: '',
        initialKg: '',
        consumedKg: '',
      },
      adhesiveGsmEntered: shiftDefaults.adhesiveGsmEntered ?? (order?.adhesiveGsm || spec.jobMaster?.adhesiveGsm || '2.0'),
      ncoKg: '',
      ohKg: '',
      ncoManual: false,
      ohManual: false,
      lastManual: null,
      wastePlainSubstrateKg: '0',
      wasteLaminateKg: '0',
      wasteMeters: '0',
      outputRolls: [
        {
          barcode: baseBarcode,
          grossKg: '',
          tareKg: '0',
          lengthMeters: '',
          storageBay: spec.laminationPasses >= 2 && defaultPass === 1
            ? 'SFG Store (Pre-L2)'
            : 'SFG Store (Bay C - Pre-Slitting)',
        },
      ],
    };
  };

  const initialDraft = useMemo(() => {
    const saved = readStorageJson(draftKey, null);
    if (saved && typeof saved === 'object') {
      return {
        ...saved,
        clientRequestId: saved.clientRequestId || generateLaminationClientRequestId(),
      };
    }
    return buildBlankDraft();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftKey, defaultPass, lamMachines, order, orderId, spec, shiftDefaults, currentUser]);

  const [step, setStep] = useState(1);
  const [draft, setDraft] = useState(initialDraft);
  const [scannerTarget, setScannerTarget] = useState(null); // 'input' | 'substrate' | null
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [shortCloseReason, setShortCloseReason] = useState('');
  const [submittingRun, setSubmittingRun] = useState(false);
  const [closingStage, setClosingStage] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [submitSuccess, setSubmitSuccess] = useState('');
  const [closeError, setCloseError] = useState('');

  useEffect(() => {
    setDraft(initialDraft);
    setStep(1);
  }, [initialDraft]);

  useEffect(() => {
    if (!order?.id) return;
    writeStorageJson(draftKey, draft);
    writeStorageJson(SHIFT_MEMORY_KEY, {
      machineName: draft.machineName,
      shift: draft.shift,
      adhesiveGsmEntered: draft.adhesiveGsmEntered,
    });
  }, [draft, draftKey, order?.id]);

  // Ensure pass stays clamped to 1 on 1-pass jobs.
  const activePass = spec.laminationPasses >= 2 ? (Number(draft.pass) === 2 ? 2 : 1) : 1;
  const activePassLots = activePass === 2 ? readyL2Lots : readyL1Lots;

  const availableFilmRolls = useMemo(() => {
    const filtered = (inventoryRolls || []).filter(isFilmRoll);
    const map = rollsByBarcode(filtered);
    return filtered.sort((a, b) => {
      const ka = fifoMaterialKey(a);
      const kb = fifoMaterialKey(b);
      if (ka !== kb) return ka.localeCompare(kb);
      return (fifoAgeForBarcode(b, { rollsByCode: map })?.ageDays ?? 0)
        - (fifoAgeForBarcode(a, { rollsByCode: map })?.ageDays ?? 0);
    });
  }, [inventoryRolls]);

  const filmRollMap = useMemo(() => rollsByBarcode(availableFilmRolls), [availableFilmRolls]);

  const closeEval = useMemo(
    () => evaluateLaminationCloseRule({
      progress,
      laminationPasses: spec.laminationPasses,
      currentUser,
      canEdit,
      shortCloseReason,
    }),
    [progress, spec.laminationPasses, currentUser, canEdit, shortCloseReason]
  );

  const draftValidation = useMemo(
    () => validateLaminationWorkspaceDraft({
      pass: activePass,
      laminationPasses: spec.laminationPasses,
      inputRolls: draft.inputRolls,
      substrateRoll: draft.substrateRoll,
      adhesiveGsmEntered: draft.adhesiveGsmEntered,
      ncoKg: draft.ncoKg,
      ohKg: draft.ohKg,
      wasteMeters: draft.wasteMeters,
      outputRolls: draft.outputRolls,
    }),
    [activePass, spec.laminationPasses, draft]
  );

  if (!order) {
    return (
      <div className="glass-panel" style={{ padding: '24px', borderRadius: '12px' }} data-testid="lamination-workspace-missing">
        <h3 style={{ margin: '0 0 8px 0', color: '#0f172a' }}>{t.noOrderTitle}</h3>
        <p style={{ margin: '0 0 16px 0', color: '#475569' }}>{t.noOrderBody}</p>
        <button type="button" className="btn-primary" onClick={onBack} style={{ minHeight: '48px', padding: '0 18px', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <ArrowLeft size={18} /> {t.backToQueue}
        </button>
      </div>
    );
  }

  if (spec.excluded || spec.laminationPasses <= 0) {
    return (
      <div className="glass-panel" style={{ padding: '24px', borderRadius: '12px' }} data-testid="lamination-no-lamination-notice">
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', color: '#9a3412', fontWeight: '800', fontSize: '1.05rem', marginBottom: '8px' }}>
          <Info size={20} /> {t.noLaminationTitle}
        </div>
        <p style={{ margin: '0 0 16px 0', color: '#475569', fontSize: '0.92rem' }}>
          {order.id} • {order.jobName} — {t.noLaminationBody}
        </p>
        <button type="button" className="btn-primary" onClick={onBack} style={{ minHeight: '48px', padding: '0 18px', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
          <ArrowLeft size={18} /> {t.backToQueue}
        </button>
      </div>
    );
  }

  const addInputFromLot = (lot) => {
    const code = String(lot?.sfgBatchCode || lot?.barcodeId || lot?.id || '').trim();
    if (!code) return;
    const rollMatch = (inventoryRolls || []).find((r) => (r.barcodeId || r.id) === code);
    const availKg = round2(stockAvailableKg(lot));
    const initLen = Number(lot?.lengthMeters ?? lot?.totalMeters ?? rollMatch?.lengthMeters ?? rollMatch?.totalMeters ?? 0) || null;
    setDraft((prev) => {
      if ((prev.inputRolls || []).some((r) => r.barcode === code)) return prev;
      return {
        ...prev,
        inputRolls: [
          ...(prev.inputRolls || []),
          {
            barcode: code,
            availableKg: availKg,
            initialKg: Number(lot?.totalNetKg ?? lot?.netWeightKg ?? availKg) || availKg,
            consumedKg: String(availKg),
            lengthMetersBefore: initLen,
            metersRun: initLen ? String(Math.round(initLen)) : '',
            storageBay: lot?.storageBay || lot?.locationBay || '',
          },
        ],
      };
    });
  };

  const handlePickedBarcode = (rollOrLot) => {
    if (!rollOrLot) return;
    if (scannerTarget === 'substrate') {
      const code = String(rollOrLot.barcodeId || rollOrLot.id || '').trim();
      const avail = round2(Number(rollOrLot.availableWeightKg ?? rollOrLot.netWeightKg ?? 0));
      setDraft((prev) => ({
        ...prev,
        substrateRoll: {
          barcode: code,
          filmType: `${rollOrLot.filmType || rollOrLot.itemName || ''} ${rollOrLot.micron ? `${rollOrLot.micron}µ` : ''} ${rollOrLot.widthMm ? `${rollOrLot.widthMm}mm` : ''}`.trim(),
          initialKg: avail > 0 ? String(avail) : '',
          consumedKg: avail > 0 ? String(avail) : '',
        },
      }));
    } else if (scannerTarget === 'input') {
      const code = String(rollOrLot.sfgBatchCode || rollOrLot.barcodeId || rollOrLot.id || '').trim();
      const lotMatch = activePassLots.find((l) => (l.sfgBatchCode || l.barcodeId || l.id) === code) || rollOrLot;
      addInputFromLot(lotMatch);
    }
    setScannerTarget(null);
  };

  const updateInputRoll = (idx, field, val) => {
    setDraft((prev) => ({
      ...prev,
      inputRolls: (prev.inputRolls || []).map((row, i) => (i === idx ? { ...row, [field]: val } : row)),
    }));
  };

  const removeInputRoll = (idx) => {
    setDraft((prev) => ({
      ...prev,
      inputRolls: (prev.inputRolls || []).filter((_, i) => i !== idx),
    }));
  };

  const selectSubstrateRollByCode = (code) => {
    if (!code) return;
    const roll = availableFilmRolls.find((r) => (r.barcodeId || r.id) === code);
    if (!roll) return;
    const avail = round2(Number(roll.availableWeightKg ?? roll.netWeightKg ?? 0));
    setDraft((prev) => ({
      ...prev,
      substrateRoll: {
        barcode: code,
        filmType: `${roll.filmType || roll.itemName || 'Film'} ${roll.micron ? `${roll.micron}µ` : ''} ${roll.widthMm ? `× ${roll.widthMm}mm` : ''}`.trim(),
        initialKg: String(avail),
        consumedKg: String(avail),
      },
    }));
  };

  const addOutputRoll = () => {
    setDraft((prev) => {
      const base = prev.outputRolls?.[0]?.barcode || legacyOutputBarcode('SFG', order.id, Date.now());
      const nextIdx = (prev.outputRolls?.length || 0) + 1;
      return {
        ...prev,
        outputRolls: [
          ...(prev.outputRolls || []),
          {
            barcode: `${base}-R${String(nextIdx).padStart(2, '0')}`,
            grossKg: '',
            tareKg: '0',
            lengthMeters: '',
            storageBay: spec.laminationPasses >= 2 && activePass === 1
              ? 'SFG Store (Pre-L2)'
              : 'SFG Store (Bay C - Pre-Slitting)',
          },
        ],
      };
    });
  };

  const updateOutputRoll = (idx, field, val) => {
    setDraft((prev) => ({
      ...prev,
      outputRolls: (prev.outputRolls || []).map((row, i) => (i === idx ? { ...row, [field]: val } : row)),
    }));
  };

  const totalAdhesiveKg = round2((Number(draft.ncoKg) || 0) + (Number(draft.ohKg) || 0));
  const totalInputConsumedKg = round2((draft.inputRolls || []).reduce((s, r) => s + (Number(r.consumedKg) || 0), 0));
  const totalOutputNetKg = round2((draft.outputRolls || []).reduce((s, r) => s + outputEntryNet(r.grossKg, r.tareKg), 0));
  const progressBarPct = Math.min(100, Math.max(0, progress.progressPct));

  const handlePostRunSubmit = async () => {
    if (!canEdit || !draftValidation.ok || submittingRun) return;
    setSubmitError('');
    setSubmitSuccess('');
    setSubmittingRun(true);
    try {
      const payload = buildPostLaminationPayload({
        order,
        jobMaster: spec.jobMaster,
        pass: activePass,
        machineName: draft.machineName,
        shift: draft.shift,
        operatorName: draft.operatorName || currentUser?.name || '',
        inputRolls: draft.inputRolls,
        substrateRoll: draft.substrateRoll,
        adhesiveGsmEntered: draft.adhesiveGsmEntered,
        ncoKg: draft.ncoKg,
        ohKg: draft.ohKg,
        wastePlainSubstrateKg: draft.wastePlainSubstrateKg,
        wasteLaminateKg: draft.wasteLaminateKg,
        wasteMeters: draft.wasteMeters,
        outputRolls: draft.outputRolls,
        clientRequestId: draft.clientRequestId,
      });
      if (onPostRun) {
        await onPostRun(payload);
      }
      setSubmitSuccess(t.postSuccess);
      const fresh = buildBlankDraft();
      setDraft(fresh);
      writeStorageJson(draftKey, fresh);
      setStep(1);
    } catch (err) {
      setSubmitError(err?.message || 'Could not post lamination run. Please retry.');
    } finally {
      setSubmittingRun(false);
    }
  };

  const handleConfirmCloseStage = async () => {
    if (!canEdit || !closeEval.canClose || closingStage) return;
    setCloseError('');
    setClosingStage(true);
    try {
      if (onCloseStage) {
        await onCloseStage({
          orderId: order.id,
          laminationPasses: spec.laminationPasses,
          targetQtyKg: progress.targetKg,
          shortCloseReason: closeEval.isShortClose ? shortCloseReason.trim() : '',
        });
      }
      setShowCloseModal(false);
      setShortCloseReason('');
    } catch (err) {
      setCloseError(err?.message || 'Could not close lamination stage.');
    } finally {
      setClosingStage(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="lamination-workspace">
      {/* Top Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
        <button
          type="button"
          onClick={onBack}
          style={{
            minHeight: '48px',
            padding: '0 16px',
            borderRadius: '10px',
            border: '1.5px solid #cbd5e1',
            background: '#ffffff',
            color: '#0f172a',
            fontWeight: '800',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer',
          }}
        >
          <ArrowLeft size={18} /> {t.backToQueue}
        </button>

        <span
          style={{
            minHeight: '36px',
            padding: '6px 12px',
            borderRadius: '999px',
            background: '#ecfdf5',
            border: '1px solid #a7f3d0',
            color: '#047857',
            fontSize: '0.82rem',
            fontWeight: '700',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '6px',
          }}
        >
          <CheckCircle2 size={15} /> {t.savedLocal}
        </span>
      </div>

      {!canEdit && (
        <div
          role="status"
          style={{
            background: '#fffbeb',
            border: '1.5px solid #fcd34d',
            color: '#92400e',
            borderRadius: '10px',
            padding: '12px 16px',
            fontWeight: '700',
            fontSize: '0.88rem',
          }}
        >
          {t.readOnlyNote}
        </div>
      )}

      {/* Job Progress & Pass Selector Card */}
      <div className="glass-panel" style={{ padding: '18px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '10px' }}>
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              <span style={{ fontFamily: 'monospace', fontWeight: '900', fontSize: '1.05rem', color: '#0f766e' }}>{order.id}</span>
              <span style={{ fontSize: '0.8rem', fontWeight: '800', background: '#f0fdfa', color: '#115e59', border: '1px solid #99f6e4', borderRadius: '999px', padding: '3px 10px' }}>
                {spec.laminationPasses >= 2 ? 'L1 + L2' : 'L1 Only'}
              </span>
              {spec.structureSummary && (
                <span style={{ fontSize: '0.8rem', fontWeight: '700', color: '#475569' }}>{spec.structureSummary}</span>
              )}
            </div>
            <h3 style={{ margin: '4px 0 0 0', fontSize: '1.15rem', fontWeight: '900', color: '#0f172a' }}>
              {order.jobName} {order.clientName ? `• ${order.clientName}` : ''}
            </h3>
          </div>

          {/* Pass Toggle: hide L2 completely for 2-layer / 1-pass jobs */}
          <div style={{ display: 'flex', gap: '8px' }} data-testid="lamination-pass-selector">
            <button
              type="button"
              onClick={() => setDraft((p) => ({ ...p, pass: 1 }))}
              style={{
                minHeight: '48px',
                padding: '0 16px',
                borderRadius: '10px',
                border: activePass === 1 ? '2px solid #0f766e' : '1.5px solid #cbd5e1',
                background: activePass === 1 ? '#0f766e' : '#ffffff',
                color: activePass === 1 ? '#ffffff' : '#0f172a',
                fontWeight: '800',
                cursor: 'pointer',
              }}
            >
              {t.pass1Label}
            </button>
            {spec.laminationPasses >= 2 && (
              <button
                type="button"
                data-testid="lamination-pass-2-btn"
                onClick={() => setDraft((p) => ({ ...p, pass: 2 }))}
                style={{
                  minHeight: '48px',
                  padding: '0 16px',
                  borderRadius: '10px',
                  border: activePass === 2 ? '2px solid #4338ca' : '1.5px solid #cbd5e1',
                  background: activePass === 2 ? '#4338ca' : '#ffffff',
                  color: activePass === 2 ? '#ffffff' : '#0f172a',
                  fontWeight: '800',
                  cursor: 'pointer',
                }}
              >
                {t.pass2Label}
              </button>
            )}
          </div>
        </div>

        {/* Metrics + Order Progress Bar */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '10px' }}>
          <div style={{ background: '#f8fafc', borderRadius: '8px', padding: '10px 12px', border: '1px solid #e2e8f0' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#64748b' }}>{t.targetQty}</div>
            <div style={{ fontSize: '1.08rem', fontWeight: '900', color: '#0f172a' }}>{progress.targetKg.toFixed(1)} kg</div>
          </div>
          <div style={{ background: '#f0fdfa', borderRadius: '8px', padding: '10px 12px', border: '1px solid #99f6e4' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#0f766e' }}>{t.l1Done}</div>
            <div style={{ fontSize: '1.08rem', fontWeight: '900', color: '#115e59' }}>{progress.l1OutputKg.toFixed(1)} kg</div>
          </div>
          {spec.laminationPasses >= 2 && (
            <div style={{ background: '#eef2ff', borderRadius: '8px', padding: '10px 12px', border: '1px solid #c7d2fe' }}>
              <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#4338ca' }}>{t.l2Done}</div>
              <div style={{ fontSize: '1.08rem', fontWeight: '900', color: '#3730a3' }}>{progress.l2OutputKg.toFixed(1)} kg</div>
            </div>
          )}
          <div style={{ background: '#fff7ed', borderRadius: '8px', padding: '10px 12px', border: '1px solid #fed7aa' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#c2410c' }}>{t.remaining}</div>
            <div style={{ fontSize: '1.08rem', fontWeight: '900', color: '#9a3412' }}>{progress.remainingKg.toFixed(1)} kg</div>
          </div>
        </div>

        <div>
          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.82rem', fontWeight: '800', marginBottom: '4px', color: '#334155' }}>
            <span>{progress.lastPassOutputKg.toFixed(1)} / {progress.targetKg.toFixed(1)} kg</span>
            <span style={{ color: progress.progressPct >= 90 ? '#047857' : '#b45309' }}>{progress.progressPct.toFixed(1)}% (90% close line)</span>
          </div>
          <div style={{ position: 'relative', height: '14px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden' }}>
            <div
              style={{
                width: `${progressBarPct}%`,
                height: '100%',
                background: progress.progressPct >= 90 ? '#10b981' : '#0f766e',
                transition: 'width 0.25s ease',
              }}
            />
            <div
              title="90% finish rule"
              style={{
                position: 'absolute',
                left: '90%',
                top: 0,
                bottom: 0,
                width: '2px',
                background: '#dc2626',
              }}
            />
          </div>
        </div>
      </div>

      {/* Big Touch Stepper */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
        {[
          { num: 1, label: t.step1 },
          { num: 2, label: t.step2 },
          { num: 3, label: t.step3 },
          { num: 4, label: t.step4 },
        ].map((item) => (
          <button
            key={item.num}
            type="button"
            onClick={() => setStep(item.num)}
            style={{
              minHeight: '48px',
              padding: '8px 12px',
              borderRadius: '10px',
              border: step === item.num ? '2px solid #0f766e' : '1.5px solid #cbd5e1',
              background: step === item.num ? '#0f766e' : '#ffffff',
              color: step === item.num ? '#ffffff' : '#0f172a',
              fontWeight: '800',
              fontSize: '0.88rem',
              cursor: 'pointer',
              textAlign: 'left',
            }}
          >
            {item.label}
          </button>
        ))}
      </div>

      {/* STEP 1: INPUT ROLLS */}
      {step === 1 && (
        <div className="glass-panel" style={{ padding: '18px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <h4 style={{ margin: 0, fontWeight: '900', color: '#0f172a', fontSize: '1.05rem' }}>{t.step1} ({activePass === 2 ? 'L1 SFG' : 'Printed SFG'})</h4>
            <button
              type="button"
              onClick={() => setScannerTarget('input')}
              style={{
                minHeight: '48px',
                padding: '0 16px',
                borderRadius: '10px',
                border: 'none',
                background: '#0f766e',
                color: '#ffffff',
                fontWeight: '800',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer',
              }}
            >
              <QrCode size={18} /> {t.scanRoll}
            </button>
          </div>

          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: '700', color: '#475569', marginBottom: '8px' }}>{t.pickReadyLot}:</div>
            {activePassLots.length === 0 ? (
              <div style={{ padding: '12px', background: '#f8fafc', borderRadius: '8px', color: '#64748b', fontSize: '0.86rem' }}>{t.noReadyLots}</div>
            ) : (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '8px' }}>
                {activePassLots.map((lot) => {
                  const code = lot.sfgBatchCode || lot.barcodeId || lot.id;
                  const alreadyAdded = (draft.inputRolls || []).some((r) => r.barcode === code);
                  return (
                    <button
                      key={code}
                      type="button"
                      onClick={() => addInputFromLot(lot)}
                      disabled={alreadyAdded || !canEdit}
                      style={{
                        minHeight: '56px',
                        padding: '10px 12px',
                        borderRadius: '10px',
                        border: alreadyAdded ? '2px solid #10b981' : '1.5px solid #cbd5e1',
                        background: alreadyAdded ? '#ecfdf5' : '#ffffff',
                        textAlign: 'left',
                        cursor: alreadyAdded || !canEdit ? 'default' : 'pointer',
                      }}
                    >
                      <div style={{ fontFamily: 'monospace', fontWeight: '800', color: '#0f766e', fontSize: '0.9rem' }}>{code}</div>
                      <div style={{ fontSize: '0.8rem', color: '#334155', fontWeight: '700' }}>
                        {lot.availableKg} kg {lot.lengthMeters ? `• ${lot.lengthMeters} m` : ''} {lot.storageBay ? `• ${lot.storageBay}` : ''}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {(draft.inputRolls || []).map((roll, idx) => {
            const autoBal = displayBalanceMetersForInput(roll);
            const warn = inputRollMetersWarning({
              metersRun: roll.metersRun,
              initialMeters: roll.lengthMetersBefore,
              consumedKg: roll.consumedKg,
              initialKg: roll.initialKg,
              tolerancePct: metersTolerancePct,
            });
            return (
              <div key={roll.barcode} style={{ border: '1.5px solid #cbd5e1', borderRadius: '10px', padding: '14px', background: '#f8fafc', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontFamily: 'monospace', fontWeight: '900', color: '#0f172a', fontSize: '0.98rem' }}>
                    #{idx + 1} • {roll.barcode} ({roll.availableKg} kg avail)
                  </span>
                  {canEdit && (
                    <button type="button" onClick={() => removeInputRoll(idx)} style={{ minHeight: '40px', padding: '0 10px', borderRadius: '8px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', cursor: 'pointer' }}>
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label style={{ fontSize: '0.8rem', fontWeight: '800', color: '#334155' }}>{t.consumedKg}</label>
                      <WeighingScaleCaptureButton onCapture={(w) => updateInputRoll(idx, 'consumedKg', String(w))} />
                    </div>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      disabled={!canEdit}
                      value={roll.consumedKg}
                      onChange={(e) => updateInputRoll(idx, 'consumedKg', e.target.value)}
                      style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#334155', marginBottom: '4px' }}>{t.metersRun}</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="1"
                      min="0"
                      disabled={!canEdit}
                      value={roll.metersRun}
                      onChange={(e) => updateInputRoll(idx, 'metersRun', e.target.value)}
                      style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#047857', marginBottom: '4px' }}>{t.balanceMeters}</label>
                    <div style={{ minHeight: '48px', padding: '10px 12px', borderRadius: '8px', border: '1.5px solid #a7f3d0', background: '#ecfdf5', color: '#065f46', fontWeight: '900', fontSize: '1rem', display: 'flex', alignItems: 'center' }}>
                      {autoBal !== null ? `${autoBal} m` : '—'}
                    </div>
                  </div>
                </div>

                {warn && (
                  <div role="status" style={{ background: '#fffbeb', border: '1px solid #fcd34d', color: '#92400e', borderRadius: '8px', padding: '8px 12px', fontSize: '0.82rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <AlertTriangle size={16} />
                    <span>{lang === 'hi' ? warn.messageHi : warn.messageEn}</span>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* STEP 2: SUBSTRATE FILM + MACHINE + ADHESIVE */}
      {step === 2 && (
        <div className="glass-panel" style={{ padding: '18px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '10px' }}>
            <h4 style={{ margin: 0, fontWeight: '900', color: '#0f172a', fontSize: '1.05rem' }}>
              {t.substrateTitle} ({activePass === 2 ? 'Layer 3' : 'Layer 2'})
            </h4>
            <button
              type="button"
              onClick={() => setScannerTarget('substrate')}
              style={{ minHeight: '48px', padding: '0 16px', borderRadius: '10px', border: 'none', background: '#7c3aed', color: '#ffffff', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '8px', cursor: 'pointer' }}
            >
              <QrCode size={18} /> {t.scanRoll}
            </button>
          </div>

          <div>
            <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '4px' }}>{t.pickSubstrate}</label>
            <SearchableSelect
              value={draft.substrateRoll?.barcode || ''}
              onChange={(e) => selectSubstrateRollByCode(e.target.value)}
              style={{ width: '100%', minHeight: '48px' }}
              disabled={!canEdit}
            >
              <option value="">-- Select film roll --</option>
              {availableFilmRolls.map((r) => {
                const code = r.barcodeId || r.id;
                const fifo = fifoAgeForBarcode(r, { rollsByCode: filmRollMap });
                return (
                  <option key={code} value={code}>
                    {code} • {r.filmType || r.itemName || 'Film'} ({r.micron || '-'}µ × {r.widthMm || '-'}mm) • {Number(r.availableWeightKg ?? r.netWeightKg ?? 0).toFixed(1)} kg • {formatFifoAgeLabel(fifo)}
                  </option>
                );
              })}
            </SearchableSelect>
          </div>

          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>Barcode</label>
              <input
                type="text"
                disabled={!canEdit}
                value={draft.substrateRoll?.barcode || ''}
                onChange={(e) => setDraft((p) => ({ ...p, substrateRoll: { ...p.substrateRoll, barcode: e.target.value } }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontFamily: 'monospace', fontWeight: '800' }}
              />
            </div>
            <div>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                <label style={{ fontSize: '0.8rem', fontWeight: '800' }}>{t.consumedKg}</label>
                <WeighingScaleCaptureButton onCapture={(w) => setDraft((p) => ({ ...p, substrateRoll: { ...p.substrateRoll, consumedKg: String(w) } }))} />
              </div>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                disabled={!canEdit}
                value={draft.substrateRoll?.consumedKg || ''}
                onChange={(e) => setDraft((p) => ({ ...p, substrateRoll: { ...p.substrateRoll, consumedKg: e.target.value } }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.machineLabel}</label>
              <select
                disabled={!canEdit}
                value={draft.machineName}
                onChange={(e) => setDraft((p) => ({ ...p, machineName: e.target.value }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: '700' }}
              >
                {lamMachines.map((m) => (
                  <option key={m.id || m.name} value={m.name}>{m.name}</option>
                ))}
                {lamMachines.length === 0 && <option value="Nordmeccanica Duplex">Nordmeccanica Duplex</option>}
              </select>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.shiftLabel}</label>
              <select
                disabled={!canEdit}
                value={draft.shift}
                onChange={(e) => setDraft((p) => ({ ...p, shift: e.target.value }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: '700' }}
              >
                <option value="Day">Day</option>
                <option value="Night">Night</option>
              </select>
            </div>
          </div>

          {/* Solventless Adhesive (no mix ratio / GSM variance flags shown) */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px', padding: '12px', background: '#f0fdfa', borderRadius: '10px', border: '1px solid #99f6e4' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#115e59', marginBottom: '4px' }}>{t.adhGsm}</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.1"
                min="0"
                disabled={!canEdit}
                value={draft.adhesiveGsmEntered}
                onChange={(e) => setDraft((p) => ({ ...p, adhesiveGsmEntered: e.target.value }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #5eead4', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#115e59', marginBottom: '4px' }}>{t.ncoKg}</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min="0"
                disabled={!canEdit}
                value={draft.ncoKg}
                onChange={(e) => setDraft((p) => ({
                  ...p,
                  ...applyNcoOhEdit({
                    ncoKg: e.target.value,
                    ohKg: p.ohKg,
                    edited: 'nco',
                    ncoManual: Boolean(p.ncoManual),
                    ohManual: Boolean(p.ohManual),
                    lastManual: p.lastManual || null,
                  }),
                }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #5eead4', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#115e59', marginBottom: '4px' }}>{t.ohKg}</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.001"
                min="0"
                disabled={!canEdit}
                value={draft.ohKg}
                onChange={(e) => setDraft((p) => ({
                  ...p,
                  ...applyNcoOhEdit({
                    ncoKg: p.ncoKg,
                    ohKg: e.target.value,
                    edited: 'oh',
                    ncoManual: Boolean(p.ncoManual),
                    ohManual: Boolean(p.ohManual),
                    lastManual: p.lastManual || null,
                  }),
                }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #5eead4', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#047857', marginBottom: '4px' }}>{t.totalAdhKg}</label>
              <div style={{ minHeight: '48px', padding: '10px 12px', borderRadius: '8px', background: '#ffffff', border: '1.5px solid #a7f3d0', fontWeight: '900', fontSize: '1.05rem', color: '#065f46', display: 'flex', alignItems: 'center' }}>
                {totalAdhesiveKg.toFixed(2)} kg
              </div>
            </div>
            <div style={{ gridColumn: '1 / -1', fontSize: '0.78rem', fontWeight: '700', color: '#0f766e', display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: '8px' }}>
              <span>{t.adhRatioHint}</span>
              {canEdit && (
                <button
                  type="button"
                  data-testid="reset-nco-oh-ratio"
                  onClick={() => setDraft((p) => ({
                    ...p,
                    ...resetNcoOhToRatio({ ncoKg: p.ncoKg, ohKg: p.ohKg, lastManual: p.lastManual || null }),
                  }))}
                  style={{ background: 'none', border: 'none', padding: 0, color: '#0d9488', textDecoration: 'underline', fontWeight: '800', fontSize: '0.78rem', cursor: 'pointer' }}
                >
                  {t.resetNcoOhRatio}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* STEP 3: WASTE & OUTPUT ROLLS */}
      {step === 3 && (
        <div className="glass-panel" style={{ padding: '18px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <h4 style={{ margin: 0, fontWeight: '900', color: '#0f172a', fontSize: '1.05rem' }}>{t.wasteTitle}</h4>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '10px' }}>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.plainWasteKg}</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                disabled={!canEdit}
                value={draft.wastePlainSubstrateKg}
                onChange={(e) => setDraft((p) => ({ ...p, wastePlainSubstrateKg: e.target.value }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.lamWasteKg}</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.01"
                min="0"
                disabled={!canEdit}
                value={draft.wasteLaminateKg}
                onChange={(e) => setDraft((p) => ({ ...p, wasteLaminateKg: e.target.value }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.wasteMeters}</label>
              <input
                type="number"
                inputMode="decimal"
                step="1"
                min="0"
                disabled={!canEdit}
                value={draft.wasteMeters}
                onChange={(e) => setDraft((p) => ({ ...p, wasteMeters: e.target.value }))}
                style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <h4 style={{ margin: 0, fontWeight: '900', color: '#0f172a', fontSize: '1.05rem' }}>{t.outputsTitle}</h4>
            {canEdit && (
              <button
                type="button"
                onClick={addOutputRoll}
                style={{ minHeight: '48px', padding: '0 14px', borderRadius: '10px', border: '1.5px solid #0f766e', background: '#f0fdfa', color: '#0f766e', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
              >
                <Plus size={18} /> {t.addOutputRoll}
              </button>
            )}
          </div>

          {(draft.outputRolls || []).map((out, idx) => {
            const net = round2(outputEntryNet(out.grossKg, out.tareKg));
            return (
              <div key={out.barcode || idx} style={{ border: '1.5px solid #cbd5e1', borderRadius: '10px', padding: '14px', background: '#f8fafc', display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontFamily: 'monospace', fontWeight: '900', color: '#0f766e' }}>
                    Output #{idx + 1}: {out.barcode}
                  </span>
                  {canEdit && (draft.outputRolls || []).length > 1 && (
                    <button
                      type="button"
                      onClick={() => setDraft((p) => ({ ...p, outputRolls: p.outputRolls.filter((_, i) => i !== idx) }))}
                      style={{ minHeight: '40px', padding: '0 10px', borderRadius: '8px', border: '1px solid #fecaca', background: '#fef2f2', color: '#b91c1c', cursor: 'pointer' }}
                    >
                      <Trash2 size={16} />
                    </button>
                  )}
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(145px, 1fr))', gap: '10px' }}>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label style={{ fontSize: '0.8rem', fontWeight: '800' }}>{t.grossKg}</label>
                      <WeighingScaleCaptureButton onCapture={(w) => updateOutputRoll(idx, 'grossKg', String(w))} />
                    </div>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      disabled={!canEdit}
                      value={out.grossKg}
                      onChange={(e) => updateOutputRoll(idx, 'grossKg', e.target.value)}
                      style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.tareKg}</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="0.01"
                      min="0"
                      disabled={!canEdit}
                      value={out.tareKg}
                      onChange={(e) => updateOutputRoll(idx, 'tareKg', e.target.value)}
                      style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', color: '#047857', marginBottom: '4px' }}>{t.netKg}</label>
                    <div style={{ minHeight: '48px', padding: '10px 12px', borderRadius: '8px', background: '#ecfdf5', border: '1.5px solid #a7f3d0', fontWeight: '900', color: '#065f46', display: 'flex', alignItems: 'center' }}>
                      {net.toFixed(2)} kg
                    </div>
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.laminatedMeters}</label>
                    <input
                      type="number"
                      inputMode="decimal"
                      step="1"
                      min="0"
                      disabled={!canEdit}
                      value={out.lengthMeters}
                      onChange={(e) => updateOutputRoll(idx, 'lengthMeters', e.target.value)}
                      style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontSize: '1rem', fontWeight: '800' }}
                    />
                  </div>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: '800', marginBottom: '4px' }}>{t.storageBay}</label>
                    <input
                      type="text"
                      disabled={!canEdit}
                      value={out.storageBay}
                      onChange={(e) => updateOutputRoll(idx, 'storageBay', e.target.value)}
                      style={{ width: '100%', minHeight: '48px', padding: '8px 12px', borderRadius: '8px', border: '1.5px solid #cbd5e1', fontWeight: '700' }}
                    />
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* STEP 4: REVIEW & CLOSE RULE UI */}
      {step === 4 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
          <div className="glass-panel" style={{ padding: '18px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <h4 style={{ margin: 0, fontWeight: '900', color: '#0f172a', fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <ClipboardCheck size={20} color="#0f766e" /> {t.reviewTitle}
            </h4>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px' }}>
              <div style={{ padding: '10px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: '700' }}>Input Consumed</div>
                <div style={{ fontWeight: '900', color: '#0f172a' }}>{totalInputConsumedKg.toFixed(2)} kg ({(draft.inputRolls || []).length} rolls)</div>
              </div>
              <div style={{ padding: '10px', borderRadius: '8px', background: '#f8fafc', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '0.76rem', color: '#64748b', fontWeight: '700' }}>Substrate Consumed</div>
                <div style={{ fontWeight: '900', color: '#0f172a' }}>{(Number(draft.substrateRoll?.consumedKg) || 0).toFixed(2)} kg</div>
              </div>
              <div style={{ padding: '10px', borderRadius: '8px', background: '#f0fdfa', border: '1px solid #99f6e4' }}>
                <div style={{ fontSize: '0.76rem', color: '#0f766e', fontWeight: '700' }}>Adhesive (NCO + OH)</div>
                <div style={{ fontWeight: '900', color: '#115e59' }}>{totalAdhesiveKg.toFixed(2)} kg ({draft.adhesiveGsmEntered || '0'} GSM)</div>
              </div>
              <div style={{ padding: '10px', borderRadius: '8px', background: '#ecfdf5', border: '1px solid #a7f3d0' }}>
                <div style={{ fontSize: '0.76rem', color: '#047857', fontWeight: '700' }}>Laminated Output Net</div>
                <div style={{ fontWeight: '900', color: '#065f46' }}>{totalOutputNetKg.toFixed(2)} kg ({(draft.outputRolls || []).length} rolls)</div>
              </div>
            </div>

            {!draftValidation.ok && (
              <div style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px', color: '#991b1b', fontSize: '0.84rem' }}>
                <div style={{ fontWeight: '800', marginBottom: '4px' }}>Before posting:</div>
                <ul style={{ margin: 0, paddingLeft: '18px' }}>
                  {draftValidation.errors.map((err, i) => <li key={i}>{err}</li>)}
                </ul>
              </div>
            )}

            {submitError && (
              <div role="alert" style={{ background: '#fef2f2', border: '1.5px solid #fca5a5', color: '#991b1b', borderRadius: '10px', padding: '12px', fontSize: '0.86rem', fontWeight: '700' }}>
                {submitError}
              </div>
            )}

            {submitSuccess && (
              <div role="status" style={{ background: '#ecfdf5', border: '1.5px solid #a7f3d0', color: '#065f46', borderRadius: '10px', padding: '12px', fontSize: '0.86rem', fontWeight: '700' }}>
                {submitSuccess}
              </div>
            )}

            <button
              type="button"
              data-testid="lamination-post-submit-btn"
              disabled={!canEdit || !draftValidation.ok || submittingRun}
              onClick={handlePostRunSubmit}
              style={{
                minHeight: '52px',
                borderRadius: '10px',
                border: 'none',
                background: (!canEdit || !draftValidation.ok || submittingRun) ? '#94a3b8' : '#0f766e',
                color: '#ffffff',
                fontWeight: '900',
                fontSize: '0.96rem',
                cursor: (!canEdit || !draftValidation.ok || submittingRun) ? 'not-allowed' : 'pointer',
              }}
            >
              {submittingRun ? t.postingButton : t.postButton}
            </button>
          </div>

          {/* Close Rule Card */}
          <div className="glass-panel" style={{ padding: '18px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="lamination-close-rule-card">
            <h4 style={{ margin: 0, fontWeight: '900', color: '#0f172a', fontSize: '1.05rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <ShieldAlert size={20} color={closeEval.isShortClose ? '#c2410c' : '#047857'} /> {t.closeCardTitle}
            </h4>

            <div
              role="status"
              data-testid="lamination-close-status-message"
              style={{
                padding: '12px 14px',
                borderRadius: '10px',
                border: closeEval.blockedForOperator || closeEval.requiresPass2First
                  ? '1.5px solid #fca5a5'
                  : (closeEval.isShortClose ? '1.5px solid #fcd34d' : '1.5px solid #a7f3d0'),
                background: closeEval.blockedForOperator || closeEval.requiresPass2First
                  ? '#fef2f2'
                  : (closeEval.isShortClose ? '#fffbeb' : '#ecfdf5'),
                color: closeEval.blockedForOperator || closeEval.requiresPass2First
                  ? '#991b1b'
                  : (closeEval.isShortClose ? '#92400e' : '#065f46'),
                fontWeight: '700',
                fontSize: '0.9rem',
              }}
            >
              {lang === 'hi' ? closeEval.messageHi : closeEval.messageEn}
            </div>

            <button
              type="button"
              data-testid="lamination-open-close-modal-btn"
              disabled={!canEdit || closeEval.blockedForOperator || closeEval.requiresPass2First}
              onClick={() => setShowCloseModal(true)}
              style={{
                minHeight: '52px',
                borderRadius: '10px',
                border: 'none',
                background: (!canEdit || closeEval.blockedForOperator || closeEval.requiresPass2First)
                  ? '#cbd5e1'
                  : (closeEval.isShortClose ? '#c2410c' : '#047857'),
                color: '#ffffff',
                fontWeight: '900',
                fontSize: '0.95rem',
                cursor: (!canEdit || closeEval.blockedForOperator || closeEval.requiresPass2First) ? 'not-allowed' : 'pointer',
              }}
            >
              {t.openCloseModal}
            </button>
          </div>
        </div>
      )}

      {/* Persistent Step Prev / Next Bar */}
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: '10px' }}>
        <button
          type="button"
          disabled={step <= 1}
          onClick={() => setStep((s) => Math.max(1, s - 1))}
          style={{
            minHeight: '48px',
            minWidth: '140px',
            padding: '0 18px',
            borderRadius: '10px',
            border: '1.5px solid #cbd5e1',
            background: step <= 1 ? '#f1f5f9' : '#ffffff',
            color: step <= 1 ? '#94a3b8' : '#0f172a',
            fontWeight: '800',
            cursor: step <= 1 ? 'not-allowed' : 'pointer',
          }}
        >
          {t.prevStep}
        </button>

        {step < 4 && (
          <button
            type="button"
            onClick={() => setStep((s) => Math.min(4, s + 1))}
            style={{
              minHeight: '48px',
              minWidth: '160px',
              padding: '0 20px',
              borderRadius: '10px',
              border: 'none',
              background: '#0f766e',
              color: '#ffffff',
              fontWeight: '900',
              cursor: 'pointer',
            }}
          >
            {t.nextStep}
          </button>
        )}
      </div>

      {/* Close Confirmation Preview Modal (Commit Disabled Until L-2) */}
      {showCloseModal && (
        <ModalOverlay
          className="modal-overlay"
          onClose={() => setShowCloseModal(false)}
          data-testid="lamination-close-modal"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 1000,
          }}
        >
          <div style={{ background: '#ffffff', borderRadius: '14px', maxWidth: '520px', width: '100%', padding: '22px', display: 'flex', flexDirection: 'column', gap: '14px', boxShadow: '0 20px 50px rgba(0,0,0,0.2)' }}>
            <h3 style={{ margin: 0, fontWeight: '900', color: '#0f172a' }}>
              {closeEval.isShortClose ? t.shortCloseModalTitle : t.closeModalTitle}
            </h3>
            <div style={{ background: '#f8fafc', borderRadius: '10px', padding: '12px', fontSize: '0.88rem', color: '#334155', display: 'flex', flexDirection: 'column', gap: '4px' }}>
              <div><strong>Order:</strong> {order.id} ({order.jobName})</div>
              <div><strong>{t.targetQty}:</strong> {progress.targetKg.toFixed(1)} kg</div>
              <div><strong>Last Pass Output:</strong> {progress.lastPassOutputKg.toFixed(1)} kg ({closeEval.completionPct.toFixed(1)}%)</div>
              {closeEval.isShortClose && (
                <div style={{ color: '#c2410c', fontWeight: '800' }}>
                  Shortfall: {closeEval.shortfallKg.toFixed(1)} kg ({closeEval.shortfallPct.toFixed(1)}% short)
                </div>
              )}
            </div>

            {closeEval.requiresReason && (
              <div>
                <label style={{ display: 'block', fontSize: '0.84rem', fontWeight: '800', color: '#9a3412', marginBottom: '6px' }}>
                  {t.shortReasonLabel}
                </label>
                <textarea
                  rows={3}
                  value={shortCloseReason}
                  onChange={(e) => setShortCloseReason(e.target.value)}
                  placeholder={t.shortReasonPlaceholder}
                  style={{ width: '100%', padding: '10px 12px', borderRadius: '8px', border: '1.5px solid #fdba74', fontSize: '0.9rem' }}
                />
              </div>
            )}

            {closeError && (
              <div role="alert" style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '8px', padding: '10px', color: '#991b1b', fontSize: '0.84rem', fontWeight: '700' }}>
                {closeError}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', flexWrap: 'wrap' }}>
              <button
                type="button"
                onClick={() => setShowCloseModal(false)}
                style={{ minHeight: '48px', padding: '0 18px', borderRadius: '10px', border: '1.5px solid #cbd5e1', background: '#ffffff', fontWeight: '800', cursor: 'pointer' }}
              >
                {t.cancel}
              </button>
              <button
                type="button"
                disabled={!canEdit || !closeEval.canClose || closingStage}
                onClick={handleConfirmCloseStage}
                data-testid="lamination-close-commit-btn"
                style={{
                  minHeight: '48px',
                  padding: '0 18px',
                  borderRadius: '10px',
                  border: 'none',
                  background: (!canEdit || !closeEval.canClose || closingStage) ? '#94a3b8' : (closeEval.isShortClose ? '#c2410c' : '#047857'),
                  color: '#ffffff',
                  fontWeight: '800',
                  cursor: (!canEdit || !closeEval.canClose || closingStage) ? 'not-allowed' : 'pointer',
                }}
              >
                {closingStage ? t.closingCommitBtn : t.closeCommitBtn}
              </button>
            </div>
          </div>
        </ModalOverlay>
      )}

      {scannerTarget && (
        <UniversalBarcodeScannerModal
          isOpen
          onClose={() => setScannerTarget(null)}
          inventoryRolls={inventoryRolls}
          inventory={inventory}
          orders={order ? [order] : []}
          grns={grns}
          cylinders={cylinders}
          jobMasters={jobMasters}
          inks={inks}
          dispatchShipments={dispatchShipments}
          deliveryChallans={deliveryChallans}
          productionRecords={productionRecords}
          vendors={vendors}
          sfgGoods={sfgGoods}
          onPickRoll={handlePickedBarcode}
        />
      )}
    </div>
  );
}
