import React, { useState, useMemo, useEffect, useRef } from 'react';
import { formatPlantDateTime } from '../utils/dbDates';
import { parseInrAmount } from '../utils/cylinderCost';
import { loggedInActorLabel, printablePersonName } from '../utils/recordedPerson';
import SearchableSelect from './SearchableSelect';
import { 
  Truck, 
  Plus, 
  Search, 
  Filter, 
  FileText, 
  Printer, 
  CheckCircle2, 
  FileCheck, 
  Calendar, 
  User, 
  Building2, 
  Trash2, 
  Edit3, 
  X, 
  FlaskConical, 
  ChevronRight, 
  Package, 
  TrendingUp, 
  Layers, 
  ArrowUpRight,
  ShieldCheck,
  Award,
  Sliders,
  Copy
} from 'lucide-react';
import TablePagination, { usePagination } from './TablePagination';
import { pushSlugState } from '../utils/slugRouter';
import DeliveryChallanPDF from './DeliveryChallanPDF';
import WeighingScaleCaptureButton from './WeighingScaleCaptureButton';
import CertificateOfAnalysisPDF, { DEFAULT_COA_PARAMETERS } from './CertificateOfAnalysisPDF';
import DispatchPackingListPDF from './DispatchPackingListPDF';
import BarcodePrinterModal from './BarcodePrinterModal';
import { getNextDocRefNumber, getDocumentTerms } from '../services/settingsService';
import { allocateDeliveryChallanNo, allocatePackingListNo, releaseDeliveryChallanNo, releasePackingListNo } from '../services/supabaseDataService';
import { showSuccessScreen, showErrorScreen } from '../context/SuccessModalContext';
import {
  challanNature,
  formatSaleChallanConflicts,
  isSaleOfGoodsChallan,
  ordersCoveredByChallan,
  ordersOnShipment,
  packingListDcAction,
  packingListIdsOf,
  rollWithTare,
  saleChallanConflicts,
} from '../utils/deliveryChallanGuard';
import { ORDER_CLOSE_DISPATCH_PCT } from '../utils/orderAutoClose';
import PackingGainLossReport from './PackingGainLossReport';
import {
  canSeePackingGainLoss,
  consumedKgForList,
  findRelatedOrderShipments,
  formatGainLossKg,
  formatGainLossPct,
  gainLossForShipment,
  groupPackingListsByOrder,
  isKgUnit,
  liveGainLossForShipment,
  isOpenPackingList,
  round2,
  listConsumptions,
  packedNetKgFromItems,
  packingListStatus,
  PACKING_STATUS_FINALISED,
  PACKING_STATUS_OPEN
} from '../utils/dispatchPacking';
import { packingListParty } from '../utils/dispatchProductionJobs';
import { trimmedVehicleNumber, vehicleNumberError } from '../utils/vehicleNumber';
import { resolvePackingRollWeight } from '../utils/packingRollWeight';
import {
  displayRollNumber,
  matchPackingOrder,
  nextBarcodeSuffix,
  resolvePackingSubstrate,
  substrateForPrint,
  substrateToStore,
} from '../utils/packingListPrint';
import weighingScaleService from '../services/weighingScaleService';
import { formatINR, calculateGSTBreakdown } from '../utils/pdfHelpers';
import { isFinishedGoodsStock, DISPATCH_READY_DUST_KG } from '../utils/finishedGoods';
import { cleanOrderIdToken, recordBelongsToOrder } from '../utils/jobRouting';
import { getCompanyProfile } from '../services/companyProfile';
import { supabase } from '../services/supabaseClient';
import { fetchMaterialTemplates, saveMaterialTemplate, deleteMaterialTemplate, describeSaveError } from '../services/businessRecords';

export function getChallanNatureBadge(nature) {
  const n = nature || 'Sale of Goods';
  switch (n) {
    case 'Sale of Goods':
      return { bg: '#e0f2fe', color: '#0369a1', border: '#bae6fd', icon: '🛒', label: 'Sale of Goods' };
    case 'Returnable Material':
      return { bg: '#fff7ed', color: '#c2410c', border: '#ffedd5', icon: '🔄', label: 'Returnable Material' };
    case 'Non-Returnable Material':
      return { bg: '#f1f5f9', color: '#475569', border: '#cbd5e1', icon: '📦', label: 'Non-Returnable Material' };
    case 'Job Work Material - Returnable':
      return { bg: '#f5f3ff', color: '#6d28d9', border: '#ddd6fe', icon: '⚙️', label: 'Job Work (Returnable)' };
    case 'Maintenance Material - Returnable':
      return { bg: '#ecfdf5', color: '#047857', border: '#a7f3d0', icon: '🔧', label: 'Maintenance (Returnable)' };
    case 'QC Reject - Return to Vendor':
      return { bg: '#fef2f2', color: '#b91c1c', border: '#fecaca', icon: '🛑', label: 'QC Reject (Return to Vendor)' };
    default:
      return { bg: '#e0f2fe', color: '#0369a1', border: '#bae6fd', icon: '✓', label: n };
  }
}

export const DEFAULT_MATERIAL_TEMPLATES = [
  {
    id: 'tpl-2layer-pet-ld',
    name: '2 Layer: PET 12µ + Poly 50µ (Standard Pouch)',
    isBuiltIn: true,
    specification: '2 layer (12 PET + 50 Deep Freeze LD)',
    filmType: 'natural Deep Freeze (80%)',
    thicknessMicron: '50µ',
    parameters: [
      { srNo: 1, parameter: "Total Thickness", uom: "Micron", standard: "50 ( ± 5 % )", observation: "" },
      { srNo: 2, parameter: "Average GSM", uom: "g/m²", standard: "64.5 ( ± 3 % )", observation: "" },
      { srNo: 3, parameter: "Pouch Dim.", uom: "MM", standard: "700 x 500 ( +2mm -1 mm)", observation: "" },
      { srNo: 4, parameter: "Printing Matter", uom: "—", standard: "As Per Art Work", observation: "" },
      { srNo: 5, parameter: "Shade", uom: "—", standard: "As Per Customer sample", observation: "" },
      { srNo: 6, parameter: "Direction", uom: "—", standard: "Readable", observation: "" },
      { srNo: 7, parameter: "Diameter", uom: "MM", standard: "310 mm", observation: "" },
      { srNo: 8, parameter: "Tensile strength", uom: "Kg/sq.cm", standard: "MD - 250 | TD - 230", observation: "" },
      { srNo: 9, parameter: "Elongation", uom: "%", standard: "MD - 450 | TD - 550", observation: "" },
      { srNo: 10, parameter: "Surface Tension", uom: "Dynes/cm", standard: "40 - 42", observation: "" },
      { srNo: 11, parameter: "Sealing Strength", uom: "Kgf/15mm", standard: "> 2.50", observation: "" },
      { srNo: 12, parameter: "Bond Strength", uom: "Kgf/15mm", standard: "> 0.400", observation: "" },
      { srNo: 13, parameter: "Kinetic coefficient of Friction ( outer to Metal )", uom: "unit", standard: "0.15 - 0.24", observation: "" },
      { srNo: 14, parameter: "Winding", uom: "—", standard: "Strength Buildup", observation: "" },
      { srNo: 15, parameter: "Odor", uom: "—", standard: "Should Pass", observation: "" },
      { srNo: 16, parameter: "Print Quality", uom: "—", standard: "Tecotap Test at 45° angle", observation: "" },
      { srNo: 17, parameter: "Joints", uom: "Rolls", standard: "Average less than 1 (Max 2)", observation: "" }
    ]
  },
  {
    id: 'tpl-3layer-pet-metpet-ld',
    name: '3 Layer: PET 12µ + METPET 12µ + Poly 50µ (High Barrier)',
    isBuiltIn: true,
    specification: '3 layer (12 PET + 12 METPET + 50 Poly)',
    filmType: 'Metallic Barrier Laminate',
    thicknessMicron: '74µ',
    parameters: [
      { srNo: 1, parameter: "Total Thickness", uom: "Micron", standard: "74 ( ± 5 % )", observation: "" },
      { srNo: 2, parameter: "Average GSM", uom: "g/m²", standard: "92.0 ( ± 3 % )", observation: "" },
      { srNo: 3, parameter: "Pouch Dim.", uom: "MM", standard: "As Per Spec", observation: "" },
      { srNo: 4, parameter: "Printing Matter", uom: "—", standard: "As Per Art Work", observation: "" },
      { srNo: 5, parameter: "Shade", uom: "—", standard: "As Per Customer sample", observation: "" },
      { srNo: 6, parameter: "Direction", uom: "—", standard: "Readable", observation: "" },
      { srNo: 7, parameter: "Barrier OTR (Oxygen Trans. Rate)", uom: "cc/m²/day", standard: "< 1.5", observation: "" },
      { srNo: 8, parameter: "Barrier WVTR (Water Vapor Trans. Rate)", uom: "g/m²/day", standard: "< 1.0", observation: "" },
      { srNo: 9, parameter: "Tensile strength", uom: "Kg/sq.cm", standard: "MD - 350 | TD - 320", observation: "" },
      { srNo: 10, parameter: "Sealing Strength", uom: "Kgf/15mm", standard: "> 3.0", observation: "" },
      { srNo: 11, parameter: "Bond Strength (PET/METPET)", uom: "Kgf/15mm", standard: "> 0.35", observation: "" },
      { srNo: 12, parameter: "Bond Strength (METPET/PE)", uom: "Kgf/15mm", standard: "> 0.45", observation: "" },
      { srNo: 13, parameter: "Print Quality", uom: "—", standard: "Tape Test Pass", observation: "" },
      { srNo: 14, parameter: "Odor", uom: "—", standard: "Solvent Free / Odorless", observation: "" }
    ]
  },
  {
    id: 'tpl-3layer-pet-foil-ld',
    name: '3 Layer: PET 12µ + Alu Foil 7µ + Poly 50µ (Ultra Barrier)',
    isBuiltIn: true,
    specification: '3 layer (12 PET + 7 ALU FOIL + 50 Poly)',
    filmType: 'Foil Barrier Laminate',
    thicknessMicron: '69µ',
    parameters: [
      { srNo: 1, parameter: "Total Thickness", uom: "Micron", standard: "69 ( ± 5 % )", observation: "" },
      { srNo: 2, parameter: "Average GSM", uom: "g/m²", standard: "115.0 ( ± 3 % )", observation: "" },
      { srNo: 3, parameter: "Pouch Dim.", uom: "MM", standard: "As Per Spec", observation: "" },
      { srNo: 4, parameter: "Printing Matter", uom: "—", standard: "As Per Art Work", observation: "" },
      { srNo: 5, parameter: "Shade", uom: "—", standard: "As Per Customer sample", observation: "" },
      { srNo: 6, parameter: "Pin Hole Count (Foil)", uom: "No./m²", standard: "0 Pin Holes", observation: "" },
      { srNo: 7, parameter: "Sealing Strength", uom: "Kgf/15mm", standard: "> 3.5", observation: "" },
      { srNo: 8, parameter: "Bond Strength (PET/FOIL)", uom: "Kgf/15mm", standard: "> 0.30", observation: "" },
      { srNo: 9, parameter: "Bond Strength (FOIL/PE)", uom: "Kgf/15mm", standard: "> 0.40", observation: "" },
      { srNo: 10, parameter: "Odor", uom: "—", standard: "Pass", observation: "" }
    ]
  }
];

function focusVehicleField(ref) {
  const node = ref.current;
  if (!node) return;
  node.scrollIntoView({ block: 'center' });
  node.querySelector('input')?.focus();
}

export default function DispatchManagement({
  deliveryChallans = [],
  certificateOfAnalyses = [],
  dispatchShipments = [],
  clients = [],
  vendors = [],
  jobMasters = [],
  orders = [],
  cylinders = [],
  sfgGoods = [],
  productionRecords = [],
  inventoryRolls = [],
  orderCloseSettings = { enabled: true, dispatchPct: ORDER_CLOSE_DISPATCH_PCT },
  currentUser,
  onSaveDeliveryChallan,
  onDeleteDeliveryChallan,
  onSaveCoA,
  onDeleteCoA,
  onAddDispatchShipment,
  onDeleteDispatchShipment,
  urlParams = {}
}) {
  const isAdmin = canSeePackingGainLoss(currentUser);
  const [activeTab, setActiveTab] = useState(() => {
    if (urlParams.subTab === 'coas' || urlParams.tab === 'coas' || urlParams.coaId || urlParams.coaNo) {
      return 'coas';
    }
    if (urlParams.subTab === 'challans' || urlParams.tab === 'challans' || urlParams.id || urlParams.challanNo) {
      return 'challans';
    }
    if (canSeePackingGainLoss(currentUser) && (urlParams.section === 'gain-loss' || urlParams.subTab === 'gain-loss' || urlParams.tab === 'gain-loss')) {
      return 'gain-loss';
    }
    return 'packing'; // Create Packing List is 1st position by default
  });

  useEffect(() => {
    if (urlParams.section !== 'gain-loss' && urlParams.subTab !== 'gain-loss' && urlParams.tab !== 'gain-loss') return;
    setActiveTab(canSeePackingGainLoss(currentUser) ? 'gain-loss' : 'packing');
  }, [urlParams.section, urlParams.subTab, urlParams.tab, currentUser]);

  const handleTabSwitch = (tabKey) => {
    setActiveTab(tabKey);
    pushSlugState('dispatch', { section: tabKey });
  };

  // Modal States
  const [isDcModalOpen, setIsDcModalOpen] = useState(false);
  const [editingDcId, setEditingDcId] = useState(null);
  const [activeDcForPDF, setActiveDcForPDF] = useState(null);

  const [isCoaModalOpen, setIsCoaModalOpen] = useState(false);
  const [editingCoaId, setEditingCoaId] = useState(null);
  const [activeCoaForPDF, setActiveCoaForPDF] = useState(null);

  // Packing List Modal & Printer State
  const [isPackingModalOpen, setIsPackingModalOpen] = useState(false);
  const [selectedDispatchForPackingList, setSelectedDispatchForPackingList] = useState(null);
  const [selectedRollForBarcodeModal, setSelectedRollForBarcodeModal] = useState(null);

  // Document Confirmation Pop-up Modal State
  const [pendingDocConfirmation, setPendingDocConfirmation] = useState(null);

  // New Packing List Form State
  const [pktDispatchId, setPktDispatchId] = useState('');
  const [pktInvoiceNo, setPktInvoiceNo] = useState('');
  const [pktJobName, setPktJobName] = useState('');
  const [pktClientName, setPktClientName] = useState('');
  const [pktVehicleNo, setPktVehicleNo] = useState('');
  const [pktVehicleError, setPktVehicleError] = useState('');
  const pktVehicleRef = useRef(null);
  const packingNumberLock = useRef(false);
  const [pktLrNo, setPktLrNo] = useState('');
  const [pktTransporterName, setPktTransporterName] = useState('');
  const [pktPoNo, setPktPoNo] = useState('');
  const [pktCoreWeight, setPktCoreWeight] = useState(4.5);
  const [currentPktNetWeight, setCurrentPktNetWeight] = useState(210.0);
  const [pktUom, setPktUom] = useState('Kg');
  const [pktHideBranding, setPktHideBranding] = useState(false);
  const [pktRollsList, setPktRollsList] = useState([]);
  const [pktInternalId, setPktInternalId] = useState('');
  const [pktOrderId, setPktOrderId] = useState('');
  const [pktPackingStatus, setPktPackingStatus] = useState(PACKING_STATUS_FINALISED);
  const [pktConsumptions, setPktConsumptions] = useState([]);
  const [selectedFgRollForWeighing, setSelectedFgRollForWeighing] = useState(null);
  const [scaleFollowKg, setScaleFollowKg] = useState(null);

  // Available Finished Goods (FG) in store for the selected production job
  const availableFgGoodsForJob = useMemo(() => {
    const cleanOrderToken = cleanOrderIdToken(pktOrderId);
    if (!cleanOrderToken && !pktJobName) return [];
    const targetOrder = { id: pktOrderId || '', jobName: pktJobName || '' };

    return (sfgGoods || []).filter(item => {
      const jobMatch = recordBelongsToOrder(item, targetOrder, {
        includeBatchId: false,
        matchJobCode: false,
        matchJobName: true,
        orders
      });
      const hasAvail = Number(item.availableKg) > DISPATCH_READY_DUST_KG;
      return jobMatch && isFinishedGoodsStock(item) && hasAvail;
    });
  }, [sfgGoods, pktOrderId, pktJobName, orders]);

  // Follow the connected scale so the Net Qty field and Add button cannot
  // stay on a stale 0 while the header is showing a live kilogram reading.
  useEffect(() => {
    if (!isPackingModalOpen) {
      setScaleFollowKg(null);
      return undefined;
    }
    const applyLiveScale = (status) => {
      const live = Number(status?.grossWeight ?? status?.currentWeight ?? status?.netWeight);
      const following = Boolean(status?.isConnected) && isKgUnit(pktUom) && Number.isFinite(live);
      if (!following) {
        setScaleFollowKg(null);
        return;
      }
      const next = round2(Math.max(0, live));
      setScaleFollowKg((prev) => (prev === next ? prev : next));
      setCurrentPktNetWeight((prev) => (Number(prev) === next ? prev : next));
    };
    return weighingScaleService.subscribe(applyLiveScale);
  }, [isPackingModalOpen, pktUom]);

  const pendingPackingWeight = resolvePackingRollWeight({
    fieldGrossKg: scaleFollowKg ?? currentPktNetWeight,
    fieldNetKg: scaleFollowKg ?? currentPktNetWeight,
    tareKg: pktCoreWeight,
    unit: pktUom,
    scaleStatus: weighingScaleService.getStatus()
  });

  // Search & Filter
  const [searchTerm, setSearchTerm] = useState('');

  // Deep link auto-open for DC or COA modals when id, challanNo, coaId is present in URL
  React.useEffect(() => {
    const targetId = urlParams.id || urlParams.challanNo || urlParams.dcNo;
    if (targetId) {
      const matchedDc = deliveryChallans.find(dc => 
        String(dc.id) === String(targetId) || 
        String(dc.challanNo) === String(targetId)
      );
      if (matchedDc) {
        setActiveDcForPDF(matchedDc);
      }
    }
    const targetCoa = urlParams.coaId || urlParams.coaNo;
    if (targetCoa) {
      const matchedCoa = certificateOfAnalyses.find(coa => 
        String(coa.id) === String(targetCoa) || 
        String(coa.coaNo) === String(targetCoa)
      );
      if (matchedCoa) {
        setActiveCoaForPDF(matchedCoa);
        setActiveTab('coas');
      }
    }
  }, [urlParams, deliveryChallans, certificateOfAnalyses]);

  // --------------------------------------------------------------------------
  // DC FORM STATE
  // --------------------------------------------------------------------------
  const [dcChallanNo, setDcChallanNo] = useState('');
  const [dcInvoiceNo, setDcInvoiceNo] = useState('');
  const [dcLrNo, setDcLrNo] = useState('');
  const [dcSelectedPackingListIds, setDcSelectedPackingListIds] = useState([]);
  const [dcDispatchDateTime, setDcDispatchDateTime] = useState('');
  const [dcPartyType, setDcPartyType] = useState('Client'); // 'Client' | 'Vendor'
  const [dcSelectedClientName, setDcSelectedClientName] = useState('');
  const [dcClientAddress, setDcClientAddress] = useState('');
  const [dcClientGstin, setDcClientGstin] = useState('');
  const [dcClientContactPerson, setDcClientContactPerson] = useState('');
  const [dcClientPhone, setDcClientPhone] = useState('');
  const [dcVehicleNo, setDcVehicleNo] = useState('');
  const [dcVehicleError, setDcVehicleError] = useState('');
  const dcVehicleRef = useRef(null);

  useEffect(() => {
    if (!isPackingModalOpen || !pktVehicleError) return undefined;
    const frame = requestAnimationFrame(() => focusVehicleField(pktVehicleRef));
    return () => cancelAnimationFrame(frame);
  }, [isPackingModalOpen, pktVehicleError]);

  useEffect(() => {
    if (!isDcModalOpen || !dcVehicleError) return undefined;
    const frame = requestAnimationFrame(() => focusVehicleField(dcVehicleRef));
    return () => cancelAnimationFrame(frame);
  }, [isDcModalOpen, dcVehicleError]);
  const [dcTransporterName, setDcTransporterName] = useState('');
  const [dcDriverPhone, setDcDriverPhone] = useState('');
  const [dcPoRefNo, setDcPoRefNo] = useState('');
  const [dcDebitNoteNo, setDcDebitNoteNo] = useState('');
  const [dcJobName, setDcJobName] = useState('');
  const [dcChallanNature, setDcChallanNature] = useState('Returnable Material');
  const [dcFreightCharges, setDcFreightCharges] = useState(0);
  const [dcGstRatePct, setDcGstRatePct] = useState(18);
  const [dcTaxType, setDcTaxType] = useState('auto'); // 'auto' | 'cgst_sgst' | 'igst'
  const [dcDispatchedBy, setDcDispatchedBy] = useState('');
  const [dcRemarks, setDcRemarks] = useState('');
  const [dcItems, setDcItems] = useState([]);
  const [dcTerms, setDcTerms] = useState([]);

  // Material Return Inward Modal & History States
  const [selectedDcForReturn, setSelectedDcForReturn] = useState(null);
  const [viewReturnHistoryDc, setViewReturnHistoryDc] = useState(null);
  const [returnDate, setReturnDate] = useState('');
  const [returnedQty, setReturnedQty] = useState('');
  const [returnUnit, setReturnUnit] = useState('Kg');
  const [returnRefDocNo, setReturnRefDocNo] = useState('');
  const [returnTransporter, setReturnTransporter] = useState('');
  const [returnVehicleNo, setReturnVehicleNo] = useState('');
  const [returnLrNo, setReturnLrNo] = useState('');
  const [returnCondition, setReturnCondition] = useState('Good Condition & Pass QC');
  const [returnedBy, setReturnedBy] = useState('');
  const [returnNotes, setReturnNotes] = useState('');
  const [isFullyReturned, setIsFullyReturned] = useState(false);

  // Presets list combining Job Masters & Rotogravure Cylinders
  const itemPresetOptions = useMemo(() => {
    const list = [];

    // 1. From Job Masters
    (jobMasters || []).forEach(jm => {
      const jName = jm.jobName || jm.name || 'Job Master Item';
      const cName = jm.clientName || 'Client';
      const sku = jm.skuCode || jm.sku || jm.id || '';
      list.push({
        id: `JM-${jm.id || jName}`,
        category: 'Job Master',
        label: `Job Master: ${jName} (${cName}${sku ? ' - SKU: ' + sku : ''})`,
        description: `${jName} - Flexible Packaging Printed Laminated Film${sku ? ' (SKU: ' + sku + ')' : ''}`,
        hsnSac: '3923',
        quantity: 1000,
        unit: 'Kg',
        rate: Number(jm.sellingPricePerKg) || 185
      });
    });

    // 2. From Rotogravure Cylinders
    (cylinders || []).forEach(c => {
      const cName = c.jobName || 'Rotogravure Cylinder Set';
      const colors = c.colorsCount || 6;
      const eng = c.engravuresName || 'Job Work Repair';
      list.push({
        id: `CYL-${c.id || cName}`,
        category: 'Rotogravure Cylinder',
        label: `Cylinder: ${cName} - ${colors} Colors Set (${eng})`,
        description: `Rotogravure Printing Cylinders (${colors} Colors Set) for ${cName} - Sent for Repair / Re-engraving / Chrome Plating Job Work`,
        hsnSac: '8442',
        quantity: Number(colors) || 6,
        unit: 'Nos',
        rate: parseInrAmount(c.costPerCylinder) || 0
      });
    });

    return list;
  }, [jobMasters, cylinders]);

  // --------------------------------------------------------------------------
  // COA FORM STATE & MATERIAL STRUCTURE TEMPLATES
  // --------------------------------------------------------------------------
  const [coaTemplates, setCoaTemplates] = useState(DEFAULT_MATERIAL_TEMPLATES);

  useEffect(() => {
    let active = true;
    fetchMaterialTemplates(supabase)
      .then((rows) => {
        if (!active) return;
        const customOnly = (rows || []).filter(tpl => tpl && tpl.isBuiltIn !== true && !DEFAULT_MATERIAL_TEMPLATES.some(d => d.id === tpl.id));
        setCoaTemplates([...DEFAULT_MATERIAL_TEMPLATES, ...customOnly]);
      })
      .catch((err) => alert(`CoA templates could not be loaded: ${describeSaveError(err)}`));
    return () => { active = false; };
  }, []);

  const [selectedCoaTemplateId, setSelectedCoaTemplateId] = useState(DEFAULT_MATERIAL_TEMPLATES[0].id);

  // Material Structure Template Manager Modal States
  const [isTemplateManagerOpen, setIsTemplateManagerOpen] = useState(false);
  const [isTemplateEditModalOpen, setIsTemplateEditModalOpen] = useState(false);
  const [editingTemplateForm, setEditingTemplateForm] = useState(null);

  const [coaNo, setCoaNo] = useState('');
  const [coaTestDate, setCoaTestDate] = useState('');
  const [coaCustomerName, setCoaCustomerName] = useState('');
  const [coaJobName, setCoaJobName] = useState('');
  const [coaInvoiceNo, setCoaInvoiceNo] = useState('');
  const [coaJobCode, setCoaJobCode] = useState('1');
  const [coaFilmType, setCoaFilmType] = useState('');
  const [coaNetWeight, setCoaNetWeight] = useState('');
  const [coaSpecification, setCoaSpecification] = useState('');
  const [coaSizeMm, setCoaSizeMm] = useState('');
  const [coaThicknessMicron, setCoaThicknessMicron] = useState('');
  const [coaBatchLotNo, setCoaBatchLotNo] = useState('');
  const [coaOverallStatus, setCoaOverallStatus] = useState('PASSED & APPROVED');
  const [coaQcInspector, setCoaQcInspector] = useState('');
  const [coaApprovedByHead, setCoaApprovedByHead] = useState('');
  const [coaRemarks, setCoaRemarks] = useState('');
  const [coaParameters, setCoaParameters] = useState([]);

  // Handler to apply selected Material Structure Template
  const handleSelectCoaTemplate = (templateId) => {
    setSelectedCoaTemplateId(templateId);
    const matched = coaTemplates.find(t => t.id === templateId);
    if (matched) {
      setCoaSpecification(matched.specification || '');
      setCoaFilmType(matched.filmType || '');
      setCoaThicknessMicron(matched.thicknessMicron || '');
      
      const cleanParams = (matched.parameters || []).map((p, idx) => ({
        srNo: idx + 1,
        parameter: p.parameter || '',
        uom: p.uom || '—',
        standard: p.standard || '',
        observation: ''
      }));
      setCoaParameters(cleanParams);
    }
  };

  // Open Create New Template Editor
  const handleOpenCreateTemplate = () => {
    setEditingTemplateForm({
      id: '',
      name: '',
      isBuiltIn: false,
      specification: '2 layer (12 PET + 50 Poly)',
      filmType: 'Laminated Packaging Film',
      thicknessMicron: '62µ',
      parameters: [
        { srNo: 1, parameter: "Total Thickness", uom: "Micron", standard: "62 ( ± 5 % )" },
        { srNo: 2, parameter: "Average GSM", uom: "g/m²", standard: "75 ( ± 3 % )" },
        { srNo: 3, parameter: "Sealing Strength", uom: "Kgf/15mm", standard: "> 2.5" }
      ]
    });
    setIsTemplateEditModalOpen(true);
  };

  // Open Edit Template Editor
  const handleOpenEditTemplate = (tpl) => {
    setEditingTemplateForm({
      ...tpl,
      parameters: (tpl.parameters || []).map((p, idx) => ({
        srNo: idx + 1,
        parameter: p.parameter || '',
        uom: p.uom || '—',
        standard: p.standard || ''
      }))
    });
    setIsTemplateEditModalOpen(true);
  };

  // Save Template from Editor (Create or Update)
  const handleSaveTemplateFromEditor = async (e) => {
    if (e) e.preventDefault();
    if (!editingTemplateForm || !editingTemplateForm.name.trim()) {
      alert("Please enter a valid Template Name.");
      return;
    }

    let updated;
    if (editingTemplateForm.id) {
      updated = coaTemplates.map(t => t.id === editingTemplateForm.id ? { ...editingTemplateForm } : t);
    } else {
      const newId = `custom-tpl-${Date.now()}`;
      const newTpl = {
        ...editingTemplateForm,
        id: newId,
        isBuiltIn: false
      };
      updated = [...coaTemplates, newTpl];
    }

    const savedTpl = updated.find(t => t.id === (editingTemplateForm.id || updated[updated.length - 1]?.id));
    try {
      if (savedTpl && savedTpl.isBuiltIn !== true) await saveMaterialTemplate(supabase, savedTpl);
      setCoaTemplates(updated);
      if (!editingTemplateForm.id && savedTpl) setSelectedCoaTemplateId(savedTpl.id);
    } catch (err) {
      alert(`The CoA template was not saved: ${describeSaveError(err)}`);
      return;
    }
    setIsTemplateEditModalOpen(false);
    setEditingTemplateForm(null);
  };

  // Duplicate / Clone Template
  const handleDuplicateTemplate = (tpl) => {
    setEditingTemplateForm({
      ...tpl,
      id: '',
      name: `${tpl.name} (Copy)`,
      isBuiltIn: false,
      parameters: (tpl.parameters || []).map((p, idx) => ({
        srNo: idx + 1,
        parameter: p.parameter || '',
        uom: p.uom || '—',
        standard: p.standard || ''
      }))
    });
    setIsTemplateEditModalOpen(true);
  };

  // Handler to delete a custom template
  const handleDeleteCoaTemplate = async (templateId) => {
    const target = coaTemplates.find(t => t.id === templateId);
    if (!target) return;
    if (target.isBuiltIn) {
      alert("Built-in system templates cannot be deleted.");
      return;
    }
    if (confirm(`Are you sure you want to delete template "${target.name}"?`)) {
      const updated = coaTemplates.filter(t => t.id !== templateId);
      try {
        await deleteMaterialTemplate(supabase, templateId);
      } catch (err) {
        alert(`The CoA template was not deleted: ${describeSaveError(err)}`);
        return;
      }
      setCoaTemplates(updated);
      const nextId = updated[0]?.id || '';
      setSelectedCoaTemplateId(nextId);
      if (nextId) {
        handleSelectCoaTemplate(nextId);
      }
    }
  };

  // Helper functions for managing lab test parameters inside the Template Editor
  const handleAddTemplateParam = () => {
    if (!editingTemplateForm) return;
    const currentParams = editingTemplateForm.parameters || [];
    const newParam = {
      srNo: currentParams.length + 1,
      parameter: '',
      uom: '—',
      standard: ''
    };
    setEditingTemplateForm({
      ...editingTemplateForm,
      parameters: [...currentParams, newParam]
    });
  };

  const handleRemoveTemplateParam = (index) => {
    if (!editingTemplateForm) return;
    const updated = (editingTemplateForm.parameters || [])
      .filter((_, i) => i !== index)
      .map((p, i) => ({ ...p, srNo: i + 1 }));
    setEditingTemplateForm({
      ...editingTemplateForm,
      parameters: updated
    });
  };

  const handleUpdateTemplateParam = (index, field, value) => {
    if (!editingTemplateForm) return;
    const updated = (editingTemplateForm.parameters || []).map((p, i) => {
      if (i === index) {
        return { ...p, [field]: value };
      }
      return p;
    });
    setEditingTemplateForm({
      ...editingTemplateForm,
      parameters: updated
    });
  };

  // --------------------------------------------------------------------------
  // OPEN DC MODAL HANDLERS
  // --------------------------------------------------------------------------
  const handleOpenNewDcModal = () => {
    setEditingDcId(null);
    setDcChallanNo('');
    setDcInvoiceNo('');
    setDcLrNo('');
    setDcSelectedPackingListIds([]);
    
    const now = new Date();
    const isoString = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    setDcDispatchDateTime(isoString);

    setDcPartyType('Client');
    // Default to first client if available
    const firstClient = (clients && clients[0]) || {};
    const firstName = firstClient.name || firstClient.companyName || firstClient.clientName || '';
    setDcSelectedClientName(firstName);
    setDcClientAddress(firstClient.address || firstClient.factoryAddress || firstClient.registeredAddress || '');
    setDcClientGstin(firstClient.gstin || firstClient.gstNumber || '');
    setDcClientContactPerson(firstClient.contactPerson || firstClient.contactName || '');
    setDcClientPhone(firstClient.phone || firstClient.contactNo || firstClient.mobile || '');

    setDcVehicleNo('');
    setDcVehicleError('');
    setDcTransporterName('');
    setDcDriverPhone('');
    setDcPoRefNo('');
    setDcDebitNoteNo('');
    setDcJobName('');
    setDcChallanNature('Sale of Goods');
    setDcFreightCharges(0);
    setDcGstRatePct(18);
    setDcTaxType('auto');
    setDcDispatchedBy(currentUser ? `${currentUser.name}` : '');
    setDcRemarks('');

    setDcItems([
      { id: Date.now(), description: '', itemDetails: '', hsnSac: '', quantity: 0, unit: 'Kg', rate: 0, amount: 0 }
    ]);

    const defaultTerms = getDocumentTerms().dcTerms || [];
    setDcTerms([...defaultTerms]);

    setIsDcModalOpen(true);
  };

  const handleEditDc = (dc) => {
    setEditingDcId(dc.id);
    setDcChallanNo(dc.challanNo);
    setDcInvoiceNo(dc.invoiceNo || '');
    setDcLrNo(dc.lrNo || dc.lrNumber || '');
    const existingPlIds = Array.isArray(dc.linkedPackingListIds) ? dc.linkedPackingListIds.map(String) : (dc.linkedPackingListId ? [String(dc.linkedPackingListId)] : []);

    // Check if additional packing lists for the same order exist in dispatchShipments:
    const matchedOrders = ordersCoveredByChallan(dc, orders, dispatchShipments);
    const relatedShipments = [];
    (dispatchShipments || []).forEach(s => {
      const sOrders = ordersOnShipment(s, orders);
      const isMatch = sOrders.some(so => matchedOrders.some(mo => String(mo.id).toLowerCase() === String(so.id).toLowerCase()));
      if (isMatch) relatedShipments.push(s);
    });

    const allRelatedPlIds = [...new Set([...existingPlIds, ...relatedShipments.map(s => String(s.dispatchId || s.id))])];

    if (allRelatedPlIds.length > existingPlIds.length && existingPlIds.length > 0) {
      handleImportMultiplePackingLists(allRelatedPlIds);
      setEditingDcId(dc.id);
      setDcChallanNo(dc.challanNo);
      if (dc.invoiceNo) setDcInvoiceNo(dc.invoiceNo);
    } else {
      setDcSelectedPackingListIds(existingPlIds);
      setDcDispatchDateTime(dc.dispatchDateTime || '');
      setDcPartyType(dc.partyType || 'Client');
      setDcSelectedClientName(dc.clientName || dc.partyName || '');
      setDcClientAddress(dc.clientAddress || '');
      setDcClientGstin(dc.clientGstin || '');
      setDcClientContactPerson(dc.clientContactPerson || '');
      setDcClientPhone(dc.clientPhone || '');
      setDcVehicleNo(dc.vehicleNo || '');
      setDcVehicleError('');
      setDcTransporterName(dc.transporterName || '');
      setDcDriverPhone(dc.driverPhone || '');
      setDcPoRefNo(dc.poRefNo || '');
      setDcDebitNoteNo(dc.debitNoteNo || '');
      setDcJobName(dc.jobName || '');
      setDcChallanNature(dc.challanNature || dc.movementType || 'Sale of Goods');
      setDcFreightCharges(dc.freightCharges || 0);
      setDcGstRatePct(dc.gstRatePct || 18);
      setDcTaxType(dc.taxType || 'auto');
      setDcDispatchedBy(dc.dispatchedBy || '');
      setDcRemarks(dc.remarks || '');
      setDcItems(Array.isArray(dc.items) && dc.items.length > 0 ? dc.items.map(i => ({ ...i, itemDetails: i.itemDetails || '' })) : []);
      setDcTerms(Array.isArray(dc.termsAndConditions) ? dc.termsAndConditions : (getDocumentTerms().dcTerms || []));
    }

    setIsDcModalOpen(true);
  };

  const handleCancelDc = async (dc) => {
    if (!dc?.id) return;
    if (!window.confirm(`Cancel Delivery Challan "${dc.challanNo}"? The document stays on file. The order status is calculated again from the remaining dispatch.`)) return;
    try {
      if (onSaveDeliveryChallan) await onSaveDeliveryChallan({ ...dc, status: 'Cancelled' });
    } catch (err) {
      alert(`The delivery challan was not cancelled: ${err.message || err}`);
    }
  };

  const handlePartySelectChange = (partyTypeStr, partyNameStr) => {
    setDcSelectedClientName(partyNameStr);
    if (partyTypeStr === 'Vendor') {
      const matched = (vendors || []).find(v => (v.name || v.vendorName || v.companyName) === partyNameStr);
      if (matched) {
        setDcClientAddress(matched.address || matched.factoryAddress || matched.registeredAddress || matched.officeAddress || '');
        setDcClientGstin(matched.gstin || matched.gstNumber || matched.gst || '');
        setDcClientContactPerson(matched.contactPerson || matched.contactName || '');
        setDcClientPhone(matched.phone || matched.contactNo || matched.mobile || '');
      } else {
        setDcClientAddress('');
        setDcClientGstin('');
        setDcClientContactPerson('');
        setDcClientPhone('');
      }
    } else {
      const matched = (clients || []).find(c => (c.name || c.companyName || c.clientName) === partyNameStr);
      if (matched) {
        setDcClientAddress(matched.address || matched.factoryAddress || matched.registeredAddress || '');
        setDcClientGstin(matched.gstin || matched.gstNumber || '');
        setDcClientContactPerson(matched.contactPerson || matched.contactName || '');
        setDcClientPhone(matched.phone || matched.contactNo || matched.mobile || '');
      } else {
        setDcClientAddress('');
        setDcClientGstin('');
        setDcClientContactPerson('');
        setDcClientPhone('');
      }
    }
  };

  const handleAddDcItemRow = () => {
    setDcItems(prev => [
      ...prev,
      { id: Date.now(), description: 'Finished Flexible Packaging Roll', itemDetails: 'Detailed Material Specification', hsnSac: '3923', quantity: 500, unit: 'Kg', rate: 190, amount: 95000 }
    ]);
  };

  const handleUpdateDcItemRow = (id, field, val) => {
    setDcItems(prev => prev.map(item => {
      if (item.id === id) {
        const updated = { ...item, [field]: val };
        if (field === 'quantity' || field === 'rate') {
          const q = parseFloat(field === 'quantity' ? val : updated.quantity) || 0;
          const r = parseFloat(field === 'rate' ? val : updated.rate) || 0;
          updated.amount = Number((q * r).toFixed(2));
        }
        return updated;
      }
      return item;
    }));
  };

  const handleRemoveDcItemRow = (id) => {
    if (dcItems.length <= 1) {
      alert("At least one item row is required in the Delivery Challan.");
      return;
    }
    setDcItems(prev => prev.filter(item => item.id !== id));
  };

  const handleSaveDcSubmit = async (e) => {
    e.preventDefault();

    if (dcChallanNature === 'QC Reject - Return to Vendor' && !dcDebitNoteNo.trim()) {
      alert('Debit Note Number is mandatory for "QC Reject - Return to Vendor" delivery challans.');
      return;
    }

    if (!dcSelectedClientName || !dcSelectedClientName.trim()) {
      alert('Client / Party Name is required for Delivery Challan.');
      return;
    }

    if (!dcItems || dcItems.length === 0) {
      alert('At least one line item is required for Delivery Challan.');
      return;
    }

    const vehicleNo = trimmedVehicleNumber(dcVehicleNo);
    const vehicleError = vehicleNumberError(dcVehicleNo);
    setDcVehicleError(vehicleError);
    if (vehicleError) return;

    let finalChallanNo = editingDcId ? dcChallanNo : '';
    let releaseNumber = '';
    if (!editingDcId) {
      try {
        finalChallanNo = await allocateDeliveryChallanNo();
        releaseNumber = finalChallanNo;
      } catch (err) {
        alert(`A delivery challan number was not issued: ${err.message || err}`);
        return;
      }
    }

    const subtotalItems = dcItems.reduce((sum, item) => sum + (parseFloat(item.amount) || 0), 0);
    const freightAmount = parseFloat(dcFreightCharges) || 0;
    const totalTaxable = subtotalItems + freightAmount;

    let plantGstin;
    try {
      plantGstin = getCompanyProfile().gstin;
    } catch (error) {
      if (releaseNumber) releaseDeliveryChallanNo(releaseNumber).catch(() => {});
      alert(error.message);
      return;
    }
    const gstInfo = calculateGSTBreakdown(dcClientGstin, dcClientAddress, totalTaxable, dcGstRatePct, plantGstin, dcTaxType);
    const grandTotal = gstInfo.grandTotal;

    const isReturnable = ['Returnable Material', 'Job Work Material - Returnable', 'Maintenance Material - Returnable'].includes(dcChallanNature);

    const existingDc = (deliveryChallans || []).find(d => d.id === editingDcId);

    const payload = {
      id: editingDcId || `DC-${Date.now()}`,
      challanNo: finalChallanNo,
      invoiceNo: dcInvoiceNo,
      lrNo: dcLrNo,
      linkedPackingListIds: dcSelectedPackingListIds,
      dispatchDateTime: dcDispatchDateTime || new Date().toISOString(),
      partyType: dcPartyType,
      clientName: dcSelectedClientName,
      partyName: dcSelectedClientName,
      clientAddress: dcClientAddress,
      clientGstin: dcClientGstin,
      clientContactPerson: dcClientContactPerson,
      clientPhone: dcClientPhone,
      vehicleNo,
      transporterName: dcTransporterName,
      driverPhone: dcDriverPhone,
      poRefNo: dcPoRefNo,
      debitNoteNo: dcDebitNoteNo,
      jobName: dcJobName,
      challanNature: dcChallanNature,
      freightCharges: freightAmount,
      items: dcItems,
      gstRatePct: parseFloat(dcGstRatePct) || 18,
      taxType: dcTaxType,
      subtotalAmount: subtotalItems,
      taxableSubtotal: totalTaxable,
      grandTotalAmount: grandTotal,
      returnStatus: existingDc?.returnStatus || (isReturnable ? 'Outbound (Pending Return)' : 'Non-Returnable'),
      returnInwardHistory: existingDc?.returnInwardHistory || [],
      dispatchedBy: dcDispatchedBy,
      remarks: dcRemarks,
      termsAndConditions: dcTerms,
      createdDate: existingDc?.createdDate || new Date().toISOString(),
      status: existingDc?.status || ''
    };

    if (isSaleOfGoodsChallan(payload)) {
      const covered = ordersCoveredByChallan(payload, orders, dispatchShipments);
      const already = new Set(ordersCoveredByChallan(existingDc, orders, dispatchShipments).map((order) => order.id));
      const added = editingDcId ? covered.filter((order) => !already.has(order.id)) : covered;
      const conflicts = saleChallanConflicts(added, deliveryChallans, dispatchShipments, {
        exceptChallanId: editingDcId || '',
        settings: orderCloseSettings,
        exceptShipmentIds: packingListIdsOf(payload),
        allOrders: orders,
      });
      if (conflicts.length) {
        if (releaseNumber) releaseDeliveryChallanNo(releaseNumber).catch(() => {});
        alert(formatSaleChallanConflicts(conflicts));
        return;
      }
    }

    const releaseReserved = async () => {
      if (!releaseNumber) return;
      try { await releaseDeliveryChallanNo(releaseNumber); } catch { /* unused number stays reserved */ }
    };

    setPendingDocConfirmation({
      docType: 'Delivery Challan',
      docNo: finalChallanNo,
      partyName: dcSelectedClientName,
      invoiceNo: dcInvoiceNo || 'N/A',
      dateStr: dcDispatchDateTime || new Date().toLocaleDateString('en-IN'),
      jobName: dcJobName || (dcItems[0]?.description ? dcItems[0].description.split(' - ')[0] : 'Dispatch Item'),
      summaryFields: [
        { label: 'Nature of Challan', value: dcChallanNature },
        { label: 'Vehicle & Transport', value: `${vehicleNo} | ${dcTransporterName || 'Direct'} (${dcLrNo ? 'LR: ' + dcLrNo : 'No LR'})` },
        { label: 'PO / Order Ref', value: dcPoRefNo || 'N/A' },
        { label: 'Total Taxable Subtotal', value: formatINR(totalTaxable) },
        { label: 'GST Amount & Type', value: `${formatINR(gstInfo.totalTax)} (${gstInfo.taxLabel})` },
        { label: 'Grand Total Amount', value: formatINR(grandTotal) }
      ],
      items: dcItems.map(item => ({
        col1: item.description,
        col2: `${item.quantity} ${item.unit}`,
        col3: formatINR(item.rate),
        col4: formatINR(item.amount)
      })),
      onDismiss: async () => {
        await releaseReserved();
        setPendingDocConfirmation(null);
      },
      onConfirm: async () => {
        try {
          if (onSaveDeliveryChallan) await onSaveDeliveryChallan(payload);
        } catch (err) {
          await releaseReserved();
          showErrorScreen({
            title: 'Failed to Save Delivery Challan',
            message: 'The delivery challan could not be saved to the database.',
            error: err.message || String(err),
            details: [
              { label: 'Error', value: err.message || String(err) },
              { label: 'Challan No', value: payload.challanNo }
            ]
          });
          return;
        }
        setIsDcModalOpen(false);
        setActiveDcForPDF(payload);
        setPendingDocConfirmation(null);
        showSuccessScreen({
          title: `Delivery Challan ${payload.challanNo} Issued Successfully!`,
          message: 'Delivery Challan has been recorded and committed to database.',
          entityType: 'Delivery Challan',
          recordId: payload.challanNo,
          details: [
            { label: 'Client / Party', value: payload.clientName || 'N/A' },
            { label: 'Vehicle No', value: payload.vehicleNo || 'N/A' },
            { label: 'Total Value', value: `₹${(payload.grandTotalAmount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }
          ],
          primaryActionText: 'View Delivery Challan (PDF)',
          onPrimaryAction: () => setActiveDcForPDF(payload)
        });
      }
    });
  };

  // Helper to apply preset item selection to a specific DC row
  const handleApplyPresetToDcRow = (rowId, presetObj) => {
    if (!presetObj) return;
    setDcItems(prev => prev.map(item => {
      if (item.id === rowId) {
        const qty = parseFloat(presetObj.quantity) || 1;
        const rate = parseFloat(presetObj.rate) || 0;
        return {
          ...item,
          description: presetObj.description,
          itemDetails: presetObj.itemDetails || '',
          hsnSac: presetObj.hsnSac || '3923',
          quantity: qty,
          unit: presetObj.unit || 'Kg',
          rate: rate,
          amount: Number((qty * rate).toFixed(2))
        };
      }
      return item;
    }));
  };

  // Open Return Inward Modal Handler
  const handleOpenReturnModal = (dc) => {
    setSelectedDcForReturn(dc);
    const now = new Date();
    const isoString = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    setReturnDate(isoString);
    setReturnedQty('');
    const defaultUnit = (dc.items && dc.items[0] && dc.items[0].unit) ? dc.items[0].unit : 'Kg';
    setReturnUnit(defaultUnit);
    setReturnRefDocNo('');
    setReturnTransporter(dc.transporterName || '');
    setReturnVehicleNo(dc.vehicleNo || '');
    setReturnLrNo('');
    setReturnCondition('Good Condition & Pass QC');
    setReturnedBy(currentUser ? `${currentUser.name}` : '');
    setReturnNotes('');
    setIsFullyReturned(false);
  };

  // Submit Return Inward Entry
  const handleConfirmReturnInward = (e) => {
    e.preventDefault();
    if (!selectedDcForReturn) return;

    const qtyVal = parseFloat(returnedQty) || 0;
    const logEntry = {
      id: `RET-${Date.now()}`,
      timestamp: new Date().toISOString(),
      returnDateTime: returnDate || new Date().toISOString(),
      returnedQty: qtyVal,
      unit: returnUnit,
      returnRefDocNo,
      returnTransporter,
      returnVehicleNo,
      returnLrNo,
      returnCondition,
      returnedBy: printablePersonName(returnedBy) || loggedInActorLabel(currentUser),
      returnNotes
    };

    const prevHistory = Array.isArray(selectedDcForReturn.returnInwardHistory) ? selectedDcForReturn.returnInwardHistory : [];
    const updatedHistory = [logEntry, ...prevHistory];

    const totalReturned = updatedHistory.reduce((sum, item) => sum + (parseFloat(item.returnedQty) || 0), 0);
    const originalQty = (selectedDcForReturn.items || []).reduce((sum, item) => sum + (parseFloat(item.quantity) || 0), 0);

    let newStatus = 'Outbound (Pending Return)';
    if (isFullyReturned || (originalQty > 0 && totalReturned >= originalQty)) {
      newStatus = 'Fully Returned';
    } else if (totalReturned > 0) {
      newStatus = 'Partially Returned';
    }

    const updatedDc = {
      ...selectedDcForReturn,
      returnStatus: newStatus,
      totalReturnedQty: totalReturned,
      returnInwardHistory: updatedHistory
    };

    if (onSaveDeliveryChallan) {
      onSaveDeliveryChallan(updatedDc);
    }

    setSelectedDcForReturn(null);
  };

  // Helper to extract technical specifications and attributes from Job Master / Order
  const resolveJobMasterDetails = (targetJobName, dcObj = {}) => {
    const targetOrderId = dcObj?.orderId
      || (Array.isArray(dcObj?.items) ? dcObj.items.find((it) => cleanOrderIdToken(it?.orderId))?.orderId : '')
      || '';
    const matchedJm = (jobMasters || []).find(j => j.jobName === targetJobName) || {};
    const matchedOrder = matchPackingOrder(orders || [], { orderId: targetOrderId, jobName: targetJobName }) || {};

    // 1. Film Type (from respective Job Master / Order)
    let filmType = matchedJm.filmType || matchedJm.substrateType || matchedJm.materialType || matchedJm.filmCategory || '';
    if (!filmType && Array.isArray(matchedJm.layers) && matchedJm.layers.length > 0) {
      filmType = matchedJm.layers.map(l => l.filmType).filter(Boolean).join(' / ');
    }
    if (!filmType) {
      filmType = matchedOrder.filmType || matchedOrder.substrateType || 'Laminated Packaging Film';
    }

    // 2. Net Weight (Total for each item from Packing List / Delivery Challan items)
    let netWeightVal = 0;
    if (Array.isArray(dcObj.items) && dcObj.items.length > 0) {
      const matchedItems = dcObj.items.filter(i => !targetJobName || !i.description || i.description.toLowerCase().includes(targetJobName.toLowerCase()) || dcObj.items.length === 1);
      const targetList = matchedItems.length > 0 ? matchedItems : dcObj.items;
      netWeightVal = targetList.reduce((s, i) => s + (parseFloat(i.quantity) || parseFloat(i.netWeightKg) || 0), 0);
    }
    if (!netWeightVal) {
      netWeightVal = parseFloat(dcObj.totalNetWeightKg) || parseFloat(dcObj.netWeight) || 0;
    }
    const netWeightStr = netWeightVal > 0 ? `${netWeightVal.toFixed(2)} Kg` : '';

    // 3. Structure Specification (from respective Job Master)
    let structure = matchedJm.structure || matchedJm.specification || matchedJm.substrateSpec || '';
    if (!structure && Array.isArray(matchedJm.layers) && matchedJm.layers.length > 0) {
      structure = matchedJm.layers.map(l => `${l.filmType || 'PET'} ${l.micron || 12}µ`).join(' / ');
    }
    if (!structure) {
      structure = matchedOrder.structure || matchedOrder.substrateSpec || 'PET 12µ / METBOPP 18µ';
    }

    // 4. Size (Pouch Size from respective Job Master)
    let size = matchedJm.pouchSize || matchedJm.size || matchedJm.sizeMm || matchedJm.pouchDimensions || '';
    if (!size && (matchedJm.pouchWidthMm || matchedJm.pouchLengthMm)) {
      size = `${matchedJm.pouchWidthMm || 0} x ${matchedJm.pouchLengthMm || 0} mm`;
    }
    if (!size) {
      size = matchedOrder.pouchSize || matchedOrder.size || (matchedJm.printWidthMm ? `${matchedJm.printWidthMm} mm` : 'As per Specs');
    }

    // 5. Thickness (total of all layers of the respective job)
    let thicknessMicron = matchedJm.totalThicknessMicron || matchedJm.totalThickness || matchedJm.thicknessMicron || matchedJm.thickness || '';
    if (!thicknessMicron && Array.isArray(matchedJm.layers) && matchedJm.layers.length > 0) {
      const totalMic = matchedJm.layers.reduce((sum, l) => sum + (parseFloat(l.micron) || 0), 0);
      if (totalMic > 0) thicknessMicron = `${totalMic}µ`;
    }
    if (!thicknessMicron && structure) {
      const matches = structure.match(/\d+(\.\d+)?\s*(µ|micron)/gi);
      if (matches) {
        const sum = matches.reduce((s, m) => s + (parseFloat(m) || 0), 0);
        if (sum > 0) thicknessMicron = `${sum}µ`;
      }
    }
    if (!thicknessMicron) {
      thicknessMicron = '30µ';
    }

    return {
      filmType,
      netWeightStr,
      structure,
      size,
      thicknessMicron
    };
  };

  // Pre-fill and generate Quality CoA Report from a Delivery Challan
  const handleCreateCoaFromDc = (dc) => {
    // Validate that Quality Test Reports (CoA) are exclusively generated for Finished Goods (FG)
    const nature = dc.challanNature || dc.movementType || dc.natureOfMovement || "Sale of Goods";
    const nonFGNatures = [
      'QC Reject - Return to Vendor', 
      'Maintenance Material - Returnable', 
      'Job Work Material - Returnable', 
      'Returnable Material'
    ];
    if (nonFGNatures.includes(nature)) {
      alert("⚠️ Quality Test Reports (CoA) are generated exclusively for Finished Goods (FG) produced and sold, not for non-FG / returnable / QC reject items.");
      return;
    }

    setEditingCoaId(null);
    const nextCoa = getNextDocRefNumber('coa');
    setCoaNo(nextCoa);
    setCoaTestDate(new Date().toLocaleDateString('en-GB'));

    // 1. Customer Name
    const custName = dc.clientName || dc.partyName || '';
    setCoaCustomerName(custName);

    // 2. Invoice Number
    setCoaInvoiceNo(dc.invoiceNo || '');

    // 3. Select Job Name
    let primaryJobName = dc.jobName || '';
    if (!primaryJobName && Array.isArray(dc.items) && dc.items[0]?.description) {
      primaryJobName = dc.items[0].description.split(' - ')[0];
    }
    setCoaJobName(primaryJobName);

    const matchedJm = (jobMasters || []).find(j => j.jobName === primaryJobName);
    setCoaJobCode(matchedJm?.id ? String(matchedJm.id).replace('JM-', '') : '1');

    // 4. Batch Number (Order Ref: #)
    const batchRef = dc.poRefNo ? `Order Ref: ${dc.poRefNo}` : (dc.challanNo ? `Order Ref: ${dc.challanNo}` : 'Order Ref: N/A');
    setCoaBatchLotNo(batchRef);

    // 5-9. Resolve Film Type, Net Weight, Structure, Size, Thickness from Job Master
    const details = resolveJobMasterDetails(primaryJobName, dc);

    setCoaFilmType(details.filmType);
    setCoaNetWeight(details.netWeightStr);
    setCoaSpecification(details.structure);
    setCoaSizeMm(details.size);
    setCoaThicknessMicron(details.thicknessMicron);

    setCoaOverallStatus('PASSED & APPROVED');
    setCoaQcInspector(loggedInActorLabel(currentUser));
    setCoaApprovedByHead('');
    setCoaRemarks(`Quality CoA generated for Delivery Challan #${dc.challanNo} (Invoice #${dc.invoiceNo || 'N/A'}). Material inspected and passed standard QC parameters.`);

    // Load active or default material structure template parameters
    const activeTemplate = coaTemplates.find(t => t.id === selectedCoaTemplateId) || coaTemplates[0];
    if (activeTemplate) {
      setCoaParameters((activeTemplate.parameters || []).map((p, idx) => ({
        srNo: idx + 1,
        parameter: p.parameter,
        uom: p.uom,
        standard: p.standard,
        observation: 'Pass / Met'
      })));
    } else {
      setCoaParameters(DEFAULT_COA_PARAMETERS.map(p => ({ ...p, observation: 'Pass' })));
    }

    setActiveTab('coas');
    setIsCoaModalOpen(true);
  };

  // Open New CoA Modal handler
  const handleOpenNewCoaModal = () => {
    setEditingCoaId(null);
    const nextCoa = getNextDocRefNumber('coa');
    setCoaNo(nextCoa);
    setCoaTestDate(new Date().toLocaleDateString('en-GB'));

    const firstOrder = (orders || [])[0];
    const firstJobName = firstOrder?.jobName || '';
    const firstClient = firstOrder?.clientName || firstOrder?.customerName || (clients || [])[0]?.companyName || '';

    setCoaCustomerName(firstClient);
    setCoaJobName(firstJobName);
    setCoaInvoiceNo('');

    const matchedJm = (jobMasters || []).find(j => j.jobName === firstJobName);
    setCoaJobCode(matchedJm?.id ? String(matchedJm.id).replace('JM-', '') : '1');
    setCoaBatchLotNo(firstOrder?.poNo ? `Order Ref: ${firstOrder.poNo}` : 'Order Ref: N/A');

    const details = resolveJobMasterDetails(firstJobName, { orderId: firstOrder?.id });
    setCoaFilmType(details.filmType || 'Printed Laminated Film');
    setCoaNetWeight(details.netWeightStr || '0 Kg');
    setCoaSpecification(details.structure || 'PET 12µ / METPET 12µ / Poly 50µ');
    setCoaSizeMm(details.size || 'Standard Pouch');
    setCoaThicknessMicron(details.thicknessMicron || '74µ');

    setCoaOverallStatus('PASSED & APPROVED');
    setCoaQcInspector(loggedInActorLabel(currentUser));
    setCoaApprovedByHead('');
    setCoaRemarks('Material inspected and passed standard QC parameters.');

    const activeTemplate = (coaTemplates || []).find(t => t.id === selectedCoaTemplateId) || (coaTemplates || [])[0];
    if (activeTemplate) {
      setCoaParameters((activeTemplate.parameters || []).map((p, idx) => ({
        srNo: idx + 1,
        parameter: p.parameter,
        uom: p.uom,
        standard: p.standard,
        observation: 'Pass / Met'
      })));
    } else {
      setCoaParameters(DEFAULT_COA_PARAMETERS.map(p => ({ ...p, observation: 'Pass' })));
    }

    setIsCoaModalOpen(true);
  };

  const handleEditCoa = (coa) => {
    if (!coa) return;
    setEditingCoaId(coa.id);
    setCoaNo(coa.coaNo || '');
    setCoaTestDate(coa.testDate || new Date().toLocaleDateString('en-GB'));
    setCoaCustomerName(coa.customerName || '');
    setCoaJobName(coa.jobName || '');
    setCoaJobCode(coa.jobCode || '');
    setCoaInvoiceNo(coa.invoiceNo || '');
    setCoaBatchLotNo(coa.batchLotNo || '');
    setCoaFilmType(coa.filmType || '');
    setCoaNetWeight(coa.netWeight || '');
    setCoaSpecification(coa.specification || '');
    setCoaSizeMm(coa.sizeMm || '');
    setCoaThicknessMicron(coa.thicknessMicron || '');
    setCoaParameters(Array.isArray(coa.parameters) ? coa.parameters : DEFAULT_COA_PARAMETERS);
    setCoaOverallStatus(coa.overallStatus || 'PASSED & APPROVED');
    setCoaQcInspector(printablePersonName(coa.qcInspector) || loggedInActorLabel(currentUser));
    setCoaApprovedByHead(printablePersonName(coa.approvedByHead));
    setCoaRemarks(coa.remarks || '');
    setActiveTab('coas');
    setIsCoaModalOpen(true);
  };

  const handleJobSelectChange = (jobNameStr) => {
    setCoaJobName(jobNameStr);
    const matched = (jobMasters || []).find(j => j.jobName === jobNameStr);
    if (matched) {
      setCoaJobCode(matched.id ? String(matched.id).replace('JM-', '') : '1');
      if (matched.clientName) setCoaCustomerName(matched.clientName);
      
      const details = resolveJobMasterDetails(jobNameStr, {});
      if (details.filmType) setCoaFilmType(details.filmType);
      if (details.structure) setCoaSpecification(details.structure);
      if (details.size) setCoaSizeMm(details.size);
      if (details.thicknessMicron) setCoaThicknessMicron(details.thicknessMicron);
    }
  };

  const handleAddCoaParameterRow = () => {
    const nextSr = coaParameters.length + 1;
    setCoaParameters(prev => [
      ...prev,
      { srNo: nextSr, parameter: 'New QC Test Parameter', uom: '—', standard: 'As per artwork / TDS', observation: 'Pass' }
    ]);
  };

  const handleUpdateCoaParameterRow = (index, field, val) => {
    setCoaParameters(prev => {
      const updated = [...prev];
      updated[index] = { ...updated[index], [field]: val };
      return updated;
    });
  };

  const handleRemoveCoaParameterRow = (index) => {
    setCoaParameters(prev => prev.filter((_, i) => i !== index));
  };

  const handleSaveCoaSubmit = (e) => {
    e.preventDefault();

    if (!coaCustomerName.trim() || !coaJobName.trim()) {
      alert("Customer Name and Job Name are required for CoA Report.");
      return;
    }

    const finalCoaNo = editingCoaId ? coaNo : getNextDocRefNumber('coa');

    const payload = {
      id: editingCoaId || `COA-${Date.now()}`,
      coaNo: finalCoaNo,
      testDate: coaTestDate,
      customerName: coaCustomerName,
      jobName: coaJobName,
      invoiceNo: coaInvoiceNo,
      jobCode: coaJobCode,
      filmType: coaFilmType,
      netWeight: coaNetWeight,
      specification: coaSpecification,
      sizeMm: coaSizeMm,
      thicknessMicron: coaThicknessMicron,
      batchLotNo: coaBatchLotNo,
      overallStatus: coaOverallStatus,
      qcInspector: coaQcInspector,
      approvedByHead: coaApprovedByHead,
      remarks: coaRemarks,
      parameters: coaParameters,
      createdDate: new Date().toISOString()
    };

    setPendingDocConfirmation({
      docType: 'Quality CoA Report',
      docNo: finalCoaNo,
      partyName: coaCustomerName,
      invoiceNo: coaInvoiceNo || 'N/A',
      dateStr: coaTestDate || new Date().toLocaleDateString('en-GB'),
      jobName: coaJobName,
      summaryFields: [
        { label: 'Batch / Order Ref', value: coaBatchLotNo || 'N/A' },
        { label: 'Film Type', value: coaFilmType || 'N/A' },
        { label: 'Structure Spec', value: coaSpecification || 'N/A' },
        { label: 'Size & Thickness', value: `${coaSizeMm || 'N/A'} | ${coaThicknessMicron || 'N/A'}` },
        { label: 'Total Net Weight', value: coaNetWeight || 'N/A' },
        { label: 'Overall Quality Status', value: coaOverallStatus || 'PASS' },
        { label: 'QC Inspector / Head', value: `${coaQcInspector || 'QC Eng'} / ${coaApprovedByHead || 'QA Head'}` }
      ],
      items: (coaParameters || []).map(p => ({
        col1: `#${p.srNo} ${p.parameter}`,
        col2: p.uom || '—',
        col3: p.standard || '—',
        col4: p.observation || 'Conforms'
      })),
      onConfirm: async () => {
        try {
          if (onSaveCoA) await onSaveCoA(payload);
        } catch (err) {
          showErrorScreen({
            title: 'Failed to Save Quality Test Report (CoA)',
            message: 'The certificate could not be saved to the database.',
            error: err.message || String(err),
            details: [
              { label: 'Error', value: err.message || String(err) },
              { label: 'Report No', value: payload.reportNo || payload.coaNo || 'N/A' }
            ]
          });
          return;
        }
        setIsCoaModalOpen(false);
        setActiveCoaForPDF(payload);
        setPendingDocConfirmation(null);
        showSuccessScreen({
          title: 'Quality Test Report (CoA) Generated Successfully!',
          message: `CoA #${payload.reportNo || payload.coaNo || 'Generated'} saved to database.`,
          entityType: 'Quality CoA',
          recordId: payload.reportNo || payload.coaNo || 'Generated',
          details: [
            { label: 'Job Name', value: payload.jobName || 'N/A' },
            { label: 'Customer', value: payload.customerName || payload.clientName || 'N/A' },
            { label: 'Overall Status', value: payload.overallStatus || 'APPROVED' }
          ],
          primaryActionText: 'View CoA (PDF)',
          onPrimaryAction: () => setActiveCoaForPDF(payload)
        });
      }
    });
  };

  // --------------------------------------------------------------------------
  // FILTERED DATA FOR TABLES
  // --------------------------------------------------------------------------
  const filteredChallans = useMemo(() => {
    const term = searchTerm.toLowerCase();
    return (deliveryChallans || []).filter(dc => 
      (dc.challanNo || '').toLowerCase().includes(term) ||
      (dc.invoiceNo || '').toLowerCase().includes(term) ||
      (dc.clientName || '').toLowerCase().includes(term) ||
      (dc.vehicleNo || '').toLowerCase().includes(term)
    );
  }, [deliveryChallans, searchTerm]);

  const filteredCoAs = useMemo(() => {
    const term = searchTerm.toLowerCase();
    return (certificateOfAnalyses || []).filter(coa => 
      (coa.coaNo || '').toLowerCase().includes(term) ||
      (coa.customerName || '').toLowerCase().includes(term) ||
      (coa.jobName || '').toLowerCase().includes(term) ||
      (coa.invoiceNo || '').toLowerCase().includes(term) ||
      (coa.batchLotNo || '').toLowerCase().includes(term)
    );
  }, [certificateOfAnalyses, searchTerm]);

  const filteredPackingLists = useMemo(() => {
    const term = searchTerm.toLowerCase();
    const matched = (dispatchShipments || []).filter(ds => 
      String(ds.dispatchId || ds.id || '').toLowerCase().includes(term) ||
      (ds.clientName || '').toLowerCase().includes(term) ||
      (ds.jobName || '').toLowerCase().includes(term) ||
      (ds.vehicleNo || '').toLowerCase().includes(term) ||
      (ds.lrNo || '').toLowerCase().includes(term)
    );
    return groupPackingListsByOrder(matched, orders);
  }, [dispatchShipments, searchTerm, orders]);

  const challanPagination = usePagination(filteredChallans, 10);
  const coaPagination = usePagination(filteredCoAs, 10);
  const packingPagination = usePagination(filteredPackingLists, 10);

  const handleImportMultiplePackingLists = (selectedIds) => {
    const validIds = Array.isArray(selectedIds) ? selectedIds : [selectedIds].filter(Boolean);
    const strIds = validIds.map(id => String(id));
    setDcSelectedPackingListIds(strIds);

    if (strIds.length === 0) return;

    const matchedShipments = (dispatchShipments || []).filter(s =>
      strIds.includes(String(s.dispatchId || s.id))
    );

    if (matchedShipments.length === 0) return;

    // Primary metadata aggregation
    const clientName = matchedShipments[0].clientName || '';
    const invoices = [...new Set(matchedShipments.map(s => s.invoiceNo).filter(Boolean))].join(', ');
    const lrs = [...new Set(matchedShipments.map(s => s.lrNo).filter(Boolean))].join(', ');
    const vehicles = [...new Set(matchedShipments.map(s => trimmedVehicleNumber(s.vehicleNo)).filter(Boolean))].join(', ');
    const transporters = [...new Set(matchedShipments.map(s => s.transporterName).filter(Boolean))].join(', ');
    const pos = [...new Set(matchedShipments.map(s => s.poNo).filter(Boolean))].join(', ');
    const jobs = [...new Set(matchedShipments.map(s => s.jobName).filter(Boolean))].join(', ');

    setDcPartyType('Client');
    setDcSelectedClientName(clientName);

    const matchedClient = (clients || []).find(c => (c.name || c.companyName || c.clientName) === clientName);
    setDcClientAddress(matchedClient?.address || matchedClient?.factoryAddress || matchedClient?.registeredAddress || '');
    setDcClientGstin(matchedClient?.gstin || matchedClient?.gstNumber || '');
    setDcClientContactPerson(matchedClient?.contactPerson || matchedClient?.contactName || '');
    setDcClientPhone(matchedClient?.phone || matchedClient?.contactNo || matchedClient?.mobile || '');

    setDcInvoiceNo(invoices);
    setDcLrNo(lrs);
    setDcVehicleNo(vehicles);
    if (vehicles) setDcVehicleError('');
    setDcTransporterName(transporters);
    setDcPoRefNo(pos);
    setDcJobName(jobs);
    setDcChallanNature('Sale of Goods');
    setDcFreightCharges(0);
    setDcGstRatePct(18);
    setDcTaxType('auto');
    setDcDispatchedBy(loggedInActorLabel(currentUser));
    
    setDcRemarks(`Linked with Packing List(s): ${strIds.join(', ')}`);
    setDcTerms(getDocumentTerms('dc'));

    // Generate item rows per packing list & job
    const generatedDcItems = [];
    let idx = 1;

    matchedShipments.forEach(shipment => {
      const plId = shipment.dispatchId || shipment.id;
      const itemsList = Array.isArray(shipment.items) && shipment.items.length > 0 ? shipment.items : [];

      if (itemsList.length > 0) {
        const jobGroupMap = new Map();
        itemsList.forEach(r => {
          const jName = r.jobName || shipment.jobName || 'Printed Roll Job';
          const existing = jobGroupMap.get(jName) || { jobName: jName, orderId: r.orderId || shipment.orderId || '', netW: 0, grossW: 0, count: 0 };
          if (!existing.orderId) existing.orderId = r.orderId || shipment.orderId || '';
          existing.netW += (Number(r.netWeightKg) || 0);
          existing.grossW += (Number(r.grossWeightKg) || 0);
          existing.count += 1;
          jobGroupMap.set(jName, existing);
        });

        jobGroupMap.forEach((grp, jName) => {
          const matchedJm = (jobMasters || []).find(j => j.jobName === jName);
          const matchedOrder = matchPackingOrder(orders || [], { orderId: grp.orderId || shipment.orderId, jobName: jName });
          const rate = Number(matchedJm?.sellingPricePerKg || matchedOrder?.rate || matchedOrder?.sellingPricePerKg || 185);
          const netKg = Number(grp.netW.toFixed(2));
          const grossKg = Number(grp.grossW.toFixed(2));

          generatedDcItems.push({
            id: `dc-item-${Date.now()}-${idx++}`,
            hsnSac: '3923',
            description: `${jName} - Printed Laminated Film Rolls (Packing List: ${plId} | ${grp.count} Reels | Net: ${netKg} Kg | Gross: ${grossKg} Kg)`,
            itemDetails: `Linked Packing List: ${plId}`,
            jobName: jName,
            orderId: grp.orderId || undefined,
            quantity: netKg,
            unit: 'Kg',
            grossWeightKg: grossKg,
            rollCount: grp.count,
            packingListId: plId,
            rate: rate,
            amount: Number((netKg * rate).toFixed(2))
          });
        });
      } else {
        const jName = shipment.jobName || 'Printed Roll Job';
        const matchedJm = (jobMasters || []).find(j => j.jobName === jName);
        const matchedOrder = matchPackingOrder(orders || [], { orderId: shipment.orderId, jobName: jName });
        const rate = Number(matchedJm?.sellingPricePerKg || matchedOrder?.rate || matchedOrder?.sellingPricePerKg || 185);
        const netKg = Number(Number(shipment.totalNetWeightKg || 0).toFixed(2));
        const grossKg = Number(Number(shipment.totalGrossWeightKg || (netKg + 4.5)).toFixed(2));
        const count = Number(shipment.totalRolls) || 1;

        generatedDcItems.push({
          id: `dc-item-${Date.now()}-${idx++}`,
          hsnSac: '3923',
          description: `${jName} - Printed Laminated Film Rolls (Packing List: ${plId} | ${count} Reels | Net: ${netKg} Kg | Gross: ${grossKg} Kg)`,
          itemDetails: `Linked Packing List: ${plId}`,
          jobName: jName,
          orderId: shipment.orderId || undefined,
          quantity: netKg,
          unit: 'Kg',
          grossWeightKg: grossKg,
          rollCount: count,
          packingListId: plId,
          rate: rate,
          amount: Number((netKg * rate).toFixed(2))
        });
      }
    });

    setDcItems(generatedDcItems);
  };

  const resetPackingDraft = () => {
    setPktInternalId('');
    setPktOrderId('');
    setPktPackingStatus(PACKING_STATUS_FINALISED);
    setPktConsumptions([]);
    setPktInvoiceNo('');
    setPktVehicleNo('');
    setPktVehicleError('');
    setPktLrNo('');
    setPktTransporterName('');
    setPktPoNo('');
    setPktCoreWeight(0);
    setPktUom('Kg');
    setPktHideBranding(false);
    setCurrentPktNetWeight(0);
    setPktRollsList([]);
    setSelectedFgRollForWeighing(null);
  };

  const openPackingListForWeighing = (shipment, { vehicleError = '' } = {}) => {
    const shipOrderToken = cleanOrderIdToken(shipment.orderId);
    const matchedOrder = matchPackingOrder(orders, { orderId: shipment.orderId, jobName: shipment.jobName });
    setPktInternalId(shipment.id || `DISP-PL-${shipment.dispatchId}`);
    setPktDispatchId(shipment.dispatchId || '');
    setPktOrderId(shipOrderToken ? shipment.orderId : (matchedOrder?.id || ''));
    setPktInvoiceNo(shipment.invoiceNo || '');
    setPktJobName(matchedOrder?.jobName || shipment.jobName || '');
    setPktClientName(shipment.clientName || '');
    setPktVehicleNo(shipment.vehicleNo || '');
    setPktVehicleError(vehicleError);
    setPktLrNo(shipment.lrNo || '');
    setPktTransporterName(shipment.transporterName || '');
    setPktPoNo(shipment.poNo || matchedOrder?.poNo || '');
    setPktCoreWeight(0);
    setPktUom('Kg');
    setPktHideBranding(Boolean(shipment.hideBranding));
    setCurrentPktNetWeight(0);
    setPktRollsList(Array.isArray(shipment.items) ? shipment.items : []);
    setPktPackingStatus(packingListStatus(shipment));
    setPktConsumptions(listConsumptions(shipment));
    setSelectedFgRollForWeighing(null);
    setIsPackingModalOpen(true);
  };

  const handleCreateDcFromPackingList = async (shipment) => {
    const decision = packingListDcAction(shipment, {
      orders,
      challans: deliveryChallans,
      shipments: dispatchShipments,
      settings: orderCloseSettings,
    });
    if (decision.action === 'edit') {
      handleEditDc(decision.challan);
      return;
    }
    if (decision.action === 'blocked') {
      alert(formatSaleChallanConflicts(decision.blocks));
      return;
    }
    const vehicleNo = trimmedVehicleNumber(shipment?.vehicleNo);
    if (isOpenPackingList(shipment) && !vehicleNo) {
      openPackingListForWeighing(shipment, { vehicleError: vehicleNumberError(shipment?.vehicleNo) });
      return;
    }
    setEditingDcId(null);
    let source = shipment;
    if (isOpenPackingList(shipment) && onAddDispatchShipment) {
      source = { ...shipment, vehicleNo, packingStatus: PACKING_STATUS_FINALISED };
      try {
        await onAddDispatchShipment(source);
      } catch (err) {
        if (err?.name !== 'PartialSaveError') {
          alert(err?.message || 'The packing list was not finalised.');
          return;
        }
      }
    }
    const related = findRelatedOrderShipments(source, dispatchShipments, orders);
    const plIds = related.map(s => String(s.dispatchId || s.id));
    handleImportMultiplePackingLists(plIds.length > 0 ? plIds : [String(source.dispatchId || source.id)]);
    handleTabSwitch('challans');
    setIsDcModalOpen(true);
  };

  const createPackingRoll = (existingRolls, directFgItem = null) => {
    const matchedOrder = matchPackingOrder(orders, { orderId: pktOrderId, jobName: pktJobName });
    const orderId = matchedOrder?.id || 'N/A';
    const suffix = nextBarcodeSuffix(existingRolls);
    const filmType = directFgItem ? directFgItem.filmType : selectedFgRollForWeighing?.filmType;
    const substrateSpec = resolvePackingSubstrate({
      orders,
      jobMasters,
      orderId: pktOrderId,
      jobName: pktJobName,
      filmType,
    });

    if (directFgItem) {
      if (!isFinishedGoodsStock(directFgItem)) return null;
      const netW = Number(directFgItem.availableKg ?? directFgItem.totalNetKg) || 0;
      const tareW = Number(directFgItem.tareWeightKg) || Number(pktCoreWeight) || 0;
      const grossW = Number(directFgItem.totalGrossKg) || Number((netW + tareW).toFixed(2));

      return {
        rollNo: suffix,
        barcodeId: directFgItem.sfgBatchCode || `FG-DISP-${Date.now().toString().slice(-6)}-${suffix}`,
        sourceFgId: directFgItem.id,
        sourceFgBarcode: directFgItem.sfgBatchCode,
        jobName: pktJobName || directFgItem.jobName || 'Finished Goods Job',
        orderId: orderId,
        substrateSpec,
        coreWeightKg: tareW,
        tareWeightKg: tareW,
        netWeightKg: netW,
        grossWeightKg: grossW,
        unit: pktUom || 'Kg',
        coreSize: '3 Inch',
        clientName: pktClientName || directFgItem.clientName,
        invoiceNo: pktInvoiceNo,
        poNo: pktPoNo || matchedOrder?.poNo || '',
        stationId: 'Dispatch Main Dock',
        hideBranding: pktHideBranding,
        rollType: 'FG_DISPATCH'
      };
    }

    const weights = resolvePackingRollWeight({
      fieldNetKg: currentPktNetWeight,
      tareKg: pktCoreWeight,
      unit: pktUom,
      scaleStatus: weighingScaleService.getStatus()
    });
    const netW = weights.netKg;
    const tareW = weights.tareKg;
    const grossW = weights.grossKg;
    const sourceFg = selectedFgRollForWeighing;
    if (sourceFg && !isFinishedGoodsStock(sourceFg)) {
      alert('Only finished goods can be added to a dispatch. SFG and WIP stay in the SFG store.');
      return null;
    }

    return {
      rollNo: suffix,
      barcodeId: sourceFg?.sfgBatchCode || `FG-DISP-${Date.now().toString().slice(-6)}-${suffix}`,
      sourceFgId: sourceFg?.id,
      sourceFgBarcode: sourceFg?.sfgBatchCode,
      jobName: pktJobName || 'Finished Goods Job',
      orderId: orderId,
      substrateSpec,
      coreWeightKg: tareW,
      tareWeightKg: tareW,
      netWeightKg: netW,
      grossWeightKg: grossW,
      unit: pktUom || 'Kg',
      coreSize: '3 Inch',
      clientName: pktClientName,
      invoiceNo: pktInvoiceNo,
      poNo: pktPoNo || matchedOrder?.poNo || '',
      stationId: 'Dispatch Main Dock',
      hideBranding: pktHideBranding,
      rollType: 'FG_DISPATCH'
    };
  };

  const handleAddRollToPackingList = (directFgItem = null) => {
    const newRollItem = createPackingRoll(pktRollsList, directFgItem);
    if (!newRollItem) return;
    setPktRollsList(prev => [...prev, newRollItem]);
    setSelectedRollForBarcodeModal(newRollItem);
    if (!directFgItem) setSelectedFgRollForWeighing(null);
  };

  const handleLoadFgToScale4 = (fg) => {
    if (!isFinishedGoodsStock(fg)) return;
    setSelectedFgRollForWeighing(fg);
    const grossVal = Number(fg.totalGrossKg ?? fg.grossWeightKg) || round2((Number(fg.availableKg ?? fg.totalNetKg) || 0) + (Number(fg.tareWeightKg) || 0));
    setCurrentPktNetWeight(grossVal);
    if (fg.tareWeightKg) setPktCoreWeight(Number(fg.tareWeightKg));
  };

  const handleAddAllAvailableFgToPackingList = () => {
    let existing = pktRollsList;
    const added = [];
    availableFgGoodsForJob.forEach(fg => {
      const alreadyAdded = existing.some(r =>
        (r.sourceFgBarcode && r.sourceFgBarcode === fg.sfgBatchCode) ||
        r.barcodeId === fg.sfgBatchCode
      );
      if (!alreadyAdded) {
        const roll = createPackingRoll(existing, fg);
        if (roll) {
          added.push(roll);
          existing = [...existing, roll];
        }
      }
    });
    if (!added.length) return;
    setPktRollsList(existing);
    setSelectedRollForBarcodeModal(added[added.length - 1]);
  };

  const handleSavePackingListSubmit = async (e) => {
    e.preventDefault();
    if (!pktJobName || !pktClientName) {
      alert("Please select a Production Job and enter Client Name.");
      return;
    }
    const vehicleNo = trimmedVehicleNumber(pktVehicleNo);
    const vehicleError = vehicleNumberError(pktVehicleNo);
    setPktVehicleError(vehicleError);
    if (vehicleError) return;

    const coreW = Number(pktCoreWeight) >= 0 ? Number(pktCoreWeight) : 4.5;
    const weighedNow = resolvePackingRollWeight({
      fieldNetKg: currentPktNetWeight,
      tareKg: coreW,
      unit: pktUom,
      scaleStatus: weighingScaleService.getStatus()
    });
    const matchedOrder = matchPackingOrder(orders, { orderId: pktOrderId, jobName: pktJobName });
    const hasConsumptions = pktConsumptions.length > 0;
    const editingExisting = Boolean(pktInternalId);
    const keepFinalised = editingExisting && pktPackingStatus === PACKING_STATUS_FINALISED;
    const finalise = keepFinalised || !hasConsumptions || e.nativeEvent?.submitter?.dataset?.finalise === 'true';
    const substrateContext = {
      orders,
      jobMasters,
      orderId: pktOrderId,
      jobName: pktJobName,
    };
    const emptySuffix = nextBarcodeSuffix([]);
    const rawRolls = pktRollsList.length > 0 ? pktRollsList : (hasConsumptions ? [] : [
      {
        rollNo: emptySuffix,
        barcodeId: `FG-DISP-${Date.now().toString().slice(-6)}-${emptySuffix}`,
        jobName: pktJobName,
        substrateSpec: '',
        coreWeightKg: weighedNow.tareKg,
        netWeightKg: weighedNow.netKg,
        grossWeightKg: weighedNow.grossKg,
        coreSize: '3 Inch',
        unit: pktUom || 'Kg'
      }
    ]);
    const rollsToSave = rawRolls.map((roll) => ({
      ...roll,
      substrateSpec: substrateToStore(roll, substrateContext),
    }));

    const summedNet = rollsToSave.reduce((sum, r) => sum + (Number(r.netWeightKg) || 0), 0);
    const totalNetWeightKg = hasConsumptions ? packedNetKgFromItems(rollsToSave) : summedNet;
    const totalGrossWeightKg = rollsToSave.reduce((sum, r) => sum + (Number(r.grossWeightKg) || 0), 0);
    const packingStatus = finalise ? PACKING_STATUS_FINALISED : PACKING_STATUS_OPEN;
    const consumedKg = consumedKgForList({ dispatchConsumptions: pktConsumptions });
    const liveGain = gainLossForShipment({ dispatchConsumptions: pktConsumptions }, rollsToSave);

    const now = new Date();
    const exactTimestamp = now.toLocaleDateString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      timeZone: 'Asia/Kolkata'
    }) + ', ' + now.toLocaleTimeString('en-IN', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata'
    });

    let finalDispatchId = pktDispatchId;
    let releaseNumber = '';
    if (!editingExisting) {
      if (packingNumberLock.current || pendingDocConfirmation) return;
      packingNumberLock.current = true;
      try {
        finalDispatchId = await allocatePackingListNo();
        releaseNumber = finalDispatchId;
      } catch (err) {
        packingNumberLock.current = false;
        alert(`A packing list number was not issued: ${err.message || err}`);
        return;
      }
    }
    if (!finalDispatchId) {
      alert('This packing list has no number to keep.');
      return;
    }

    const newShipment = {
      id: pktInternalId || `DISP-PL-${Date.now()}`,
      dispatchId: finalDispatchId,
      invoiceNo: pktInvoiceNo || '',
      orderId: pktOrderId || matchedOrder?.id || 'N/A',
      jobName: pktJobName,
      clientName: pktClientName,
      vehicleNo,
      lrNo: pktLrNo || '',
      transporterName: pktTransporterName || '',
      poNo: pktPoNo || matchedOrder?.poNo || '',
      dispatchDate: now.toISOString(),
      createdAt: now.toISOString(),
      packingStatus,
      dispatchConsumptions: pktConsumptions,
      stockApplied: hasConsumptions ? true : undefined,
      totalRolls: rollsToSave.length,
      totalNetWeightKg: Number(totalNetWeightKg.toFixed(2)),
      totalGrossWeightKg: Number(totalGrossWeightKg.toFixed(2)),
      items: rollsToSave
    };

    setPendingDocConfirmation({
      docType: 'Dispatch Packing List',
      docNo: finalDispatchId,
      partyName: pktClientName,
      invoiceNo: pktInvoiceNo || 'N/A',
      dateStr: exactTimestamp,
      jobName: pktJobName,
      summaryFields: [
        { label: 'Customer PO #', value: pktPoNo || matchedOrder?.poNo || 'N/A' },
        { label: 'Vehicle Number', value: vehicleNo },
        { label: 'Lorry Receipt (LR) #', value: pktLrNo || 'N/A' },
        { label: 'Transporter Name', value: pktTransporterName || 'N/A' },
        { label: 'Total Rolls / Reels', value: `${rollsToSave.length} Reels` },
        { label: 'Total Net Weight', value: `${totalNetWeightKg.toFixed(2)} Kg` },
        { label: 'Total Gross Weight', value: `${totalGrossWeightKg.toFixed(2)} Kg` },
        ...(hasConsumptions ? [{ label: 'FG consumed into Dispatch Packing', value: `${consumedKg.toFixed(2)} Kg` }] : []),
        ...(hasConsumptions && isAdmin ? [{ label: 'Gain / loss vs consumed FG', value: `${formatGainLossKg(liveGain.differenceKg)} (${formatGainLossPct(liveGain.differencePct)})` }] : [])
      ],
      items: rollsToSave.map((roll, index) => ({
        col1: `Reel #${displayRollNumber(index)} (${roll.barcodeId})`,
        col2: roll.substrateSpec || '',
        col3: `Net: ${roll.netWeightKg} Kg`,
        col4: `Gross: ${roll.grossWeightKg} Kg`
      })),
      onDismiss: async () => {
        packingNumberLock.current = false;
        if (releaseNumber) {
          try { await releasePackingListNo(releaseNumber); } catch { /* unused number stays reserved */ }
        }
        setPendingDocConfirmation(null);
      },
      onConfirm: async () => {
        packingNumberLock.current = false;
        try {
          if (onAddDispatchShipment) await onAddDispatchShipment(newShipment, { insertOnly: !editingExisting });
        } catch (err) {
          if (releaseNumber && err?.name !== 'PartialSaveError') {
            try { await releasePackingListNo(releaseNumber); } catch { /* unused number stays reserved */ }
          }
          const errMsg = err?.name === 'PartialSaveError'
            ? err.message
            : `The packing list was not saved: ${err.message || err}`;
          showErrorScreen({
            title: 'Failed to Save Packing List',
            message: errMsg,
            error: errMsg,
            details: [
              { label: 'Error', value: errMsg },
              { label: 'Packing List No', value: newShipment.packingListNo || newShipment.dispatchId }
            ]
          });
          if (err?.name !== 'PartialSaveError') return;
        }
        setIsPackingModalOpen(false);
        setSelectedDispatchForPackingList(newShipment);
        setPendingDocConfirmation(null);
        showSuccessScreen({
          title: `Packing List ${newShipment.packingListNo || newShipment.dispatchId} Created Successfully!`,
          message: 'Packing list recorded and saved to database.',
          entityType: 'Packing List',
          recordId: newShipment.packingListNo || newShipment.dispatchId,
          details: [
            { label: 'Client Name', value: newShipment.clientName || 'N/A' },
            { label: 'Total Rolls', value: `${newShipment.totalRolls || (newShipment.rolls || []).length} roll(s)` },
            { label: 'Net Weight', value: `${newShipment.totalNetWeightKg || 0} Kg` }
          ],
          primaryActionText: 'View Packing List (PDF)',
          onPrimaryAction: () => setSelectedDispatchForPackingList(newShipment)
        });
      }
    });
  };

  // Statistics
  const safeChallans = deliveryChallans || [];
  const safeCoAs = certificateOfAnalyses || [];

  const totalChallansCount = safeChallans.length;
  const totalDispatchedQtyKg = safeChallans.reduce((sum, dc) => {
    const items = dc.items || [];
    return sum + items.reduce((s, i) => s + (parseFloat(i.quantity) || 0), 0);
  }, 0);
  const totalChallanValue = safeChallans.reduce((sum, dc) => sum + (parseFloat(dc.grandTotalAmount) || 0), 0);

  const totalCoasCount = safeCoAs.length;
  const passedCoasCount = safeCoAs.filter(c => (c.overallStatus || '').includes('PASSED') || (c.overallStatus || '').includes('APPROVED')).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>

      {/* PDF Viewers */}
      {activeDcForPDF && (
        <DeliveryChallanPDF 
          challanData={activeDcForPDF} 
          onClose={() => setActiveDcForPDF(null)} 
          onGenerateCoa={(dc) => {
            setActiveDcForPDF(null);
            handleCreateCoaFromDc(dc);
          }}
        />
      )}
      {activeCoaForPDF && (
        <CertificateOfAnalysisPDF coaData={activeCoaForPDF} onClose={() => setActiveCoaForPDF(null)} />
      )}

      {/* Dispatch Controls & Subtabs Bar */}
      <div className="glass-panel" style={{ padding: '14px 18px', background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', color: '#ffffff', borderRadius: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        {/* Navigation Sub-Tabs: 1. Create Packing List (Leftmost) | 2. Delivery Challans | 3. Quality Test Reports (CoA) */}
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          {/* 1st Position: Create Packing List */}
          <button 
            type="button" 
            className={`btn-subtab ${activeTab === 'packing' ? 'active' : ''}`}
            onClick={() => handleTabSwitch('packing')}
            style={{
              background: activeTab === 'packing' ? '#059669' : 'rgba(255, 255, 255, 0.05)',
              color: '#ffffff',
              border: activeTab === 'packing' ? '1px solid #34d399' : '1px solid rgba(255, 255, 255, 0.1)',
              padding: '8px 18px',
              borderRadius: '8px',
              fontWeight: '700',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <Package size={16} /> Create Packing List ({(dispatchShipments || []).length})
          </button>

          {/* 2nd Position: Delivery Challans */}
          <button 
            type="button" 
            className={`btn-subtab ${activeTab === 'challans' ? 'active' : ''}`}
            onClick={() => handleTabSwitch('challans')}
            style={{
              background: activeTab === 'challans' ? '#0284c7' : 'rgba(255, 255, 255, 0.05)',
              color: '#ffffff',
              border: activeTab === 'challans' ? '1px solid #38bdf8' : '1px solid rgba(255, 255, 255, 0.1)',
              padding: '8px 18px',
              borderRadius: '8px',
              fontWeight: '700',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <Truck size={16} /> Delivery Challans ({totalChallansCount})
          </button>

          {/* 3rd Position: Quality Test Reports (CoA) */}
          <button 
            type="button" 
            className={`btn-subtab ${activeTab === 'coas' ? 'active' : ''}`}
            onClick={() => handleTabSwitch('coas')}
            style={{
              background: activeTab === 'coas' ? '#047857' : 'rgba(255, 255, 255, 0.05)',
              color: '#ffffff',
              border: activeTab === 'coas' ? '1px solid #34d399' : '1px solid rgba(255, 255, 255, 0.1)',
              padding: '8px 18px',
              borderRadius: '8px',
              fontWeight: '700',
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
          >
            <Award size={16} /> Quality Test Reports (CoA) ({totalCoasCount})
          </button>

          {isAdmin && (
            <button
              type="button"
              className={`btn-subtab ${activeTab === 'gain-loss' ? 'active' : ''}`}
              onClick={() => handleTabSwitch('gain-loss')}
              style={{
                background: activeTab === 'gain-loss' ? '#9a3412' : 'rgba(255, 255, 255, 0.05)',
                color: '#ffffff',
                border: activeTab === 'gain-loss' ? '1px solid #fdba74' : '1px solid rgba(255, 255, 255, 0.1)',
                padding: '8px 18px',
                borderRadius: '8px',
                fontWeight: '700',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                gap: '8px'
              }}
            >
              <TrendingUp size={16} /> Gain / Loss
            </button>
          )}
        </div>

        {/* Quick Action Buttons */}
        <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center' }}>
          <button 
            className="btn-primary" 
            onClick={handleOpenNewDcModal}
            style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', padding: '8px 16px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
          >
            <Plus size={16} /> Issue Delivery Challan
          </button>

          <button 
            type="button"
            className="btn-secondary"
            onClick={() => setIsTemplateManagerOpen(true)}
            style={{ background: 'rgba(16, 185, 129, 0.15)', color: '#34d399', border: '1px solid rgba(52, 211, 153, 0.4)', padding: '8px 14px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px', borderRadius: '8px', cursor: 'pointer', fontSize: '0.85rem' }}
          >
            <Sliders size={16} /> Material Templates ({coaTemplates.length})
          </button>

          <button 
            className="btn-primary" 
            onClick={handleOpenNewCoaModal}
            style={{ background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)', padding: '8px 16px', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
          >
            <FlaskConical size={16} /> Generate Quality CoA
          </button>
        </div>
      </div>

      {/* KPI Stats Cards */}
      {activeTab === 'challans' ? (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '16px' }}>
          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #0284c7' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total Challans Issued</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: 'var(--text-primary)', marginTop: '4px' }}>{totalChallansCount}</div>
            <div style={{ fontSize: '0.74rem', color: '#0284c7', marginTop: '2px' }}>With dual seal & signatures</div>
          </div>

          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #059669' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total Net Dispatched Weight</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: '#059669', marginTop: '4px' }}>{(totalDispatchedQtyKg || 0).toLocaleString()} Kg</div>
            <div style={{ fontSize: '0.74rem', color: '#047857', marginTop: '2px' }}>Flexible packaging film & pouches</div>
          </div>

          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #6366f1' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total Goods Value (Inc GST)</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: '#4f46e5', marginTop: '4px' }}>{formatINR(totalChallanValue)}</div>
            <div style={{ fontSize: '0.74rem', color: '#6366f1', marginTop: '2px' }}>Auto CGST/SGST vs IGST calculation</div>
          </div>

          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #f59e0b' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Logistics Vehicles Logged</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: '#d97706', marginTop: '4px' }}>{new Set(deliveryChallans.map(d => d.vehicleNo).filter(Boolean)).size}</div>
            <div style={{ fontSize: '0.74rem', color: '#b45309', marginTop: '2px' }}>Trucks & transport vehicles</div>
          </div>
        </div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '16px' }}>
          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #047857' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Total Test Reports Generated</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: '#047857', marginTop: '4px' }}>{totalCoasCount}</div>
            <div style={{ fontSize: '0.74rem', color: '#059669', marginTop: '2px' }}>Complete laboratory parameter logs</div>
          </div>

          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #16a34a' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Passed & Approved Batches</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: '#16a34a', marginTop: '4px' }}>{passedCoasCount}</div>
            <div style={{ fontSize: '0.74rem', color: '#15803d', marginTop: '2px' }}>Conforms to technical specs</div>
          </div>

          <div className="glass-card" style={{ padding: '18px', borderLeft: '4px solid #0284c7' }}>
            <div style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', textTransform: 'uppercase' }}>Standard Test Parameters</div>
            <div style={{ fontSize: '1.5rem', fontWeight: '800', color: '#0284c7', marginTop: '4px' }}>17 Parameters</div>
            <div style={{ fontSize: '0.74rem', color: '#0369a1', marginTop: '2px' }}>Micron, Dyne, Bond & Sealing Strength</div>
          </div>
        </div>
      )}

      {/* Main Table Panel */}
      <div className="glass-panel" style={{ padding: '20px' }}>
        
        {/* Search Bar */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
          <div style={{ position: 'relative', width: '320px' }}>
            <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#94a3b8' }} />
            <input 
              type="text"
              className="form-control"
              style={{ paddingLeft: '36px' }}
              placeholder={activeTab === 'challans' ? "Search Delivery Challan #, Client, Vehicle..." : "Search CoA #, Job Name, Client, Batch..."}
              value={searchTerm}
              onChange={e => setSearchTerm(e.target.value)}
            />
          </div>

          <span style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
            Showing {activeTab === 'challans' ? filteredChallans.length : filteredCoAs.length} records
          </span>
        </div>

        {/* TAB 1: DELIVERY CHALLANS TABLE */}
        {activeTab === 'challans' && (
          <>
            <div style={{ overflowX: 'auto', width: '100%', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
              <table className="data-table" style={{ width: '100%', minWidth: '1050px', margin: 0 }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '11%' }}>Challan No</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '11%' }}>Invoice No</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '13%' }}>Dispatch Date/Time</th>
                    <th style={{ padding: '12px 14px', width: '20%' }}>Party / Consignee</th>
                    <th style={{ padding: '12px 14px', width: '14%' }}>Challan Nature</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '10%' }}>Return Status</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '9%' }}>Grand Total (₹)</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap', width: '12%' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(challanPagination.paginatedItems || []).length === 0 ? (
                    <tr>
                      <td colSpan={8} style={{ textAlign: 'center', padding: '36px', color: 'var(--text-muted)' }}>
                        <Truck size={36} style={{ opacity: 0.25, display: 'block', margin: '0 auto 8px' }} />
                        No Delivery Challans found. Click <strong>"+ Issue Delivery Challan"</strong> to create one.
                      </td>
                    </tr>
                  ) : (
                    (challanPagination.paginatedItems || []).map(dc => {
                      const totalQty = (dc.items || []).reduce((s, i) => s + (parseFloat(i.quantity) || 0), 0);
                      const isReturnable = ['Returnable Material', 'Job Work Material - Returnable', 'Maintenance Material - Returnable'].includes(dc.challanNature);
                      const returnStatus = dc.returnStatus || (isReturnable ? 'Outbound (Pending Return)' : 'Non-Returnable');
                      const partyType = dc.partyType || 'Client';

                      return (
                        <tr key={dc.id}>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            <strong style={{ color: '#0284c7', fontFamily: 'monospace', fontSize: '0.9rem' }}>{dc.challanNo}</strong>
                          </td>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            <span style={{ fontFamily: 'monospace', fontWeight: '600', color: '#334155' }}>{dc.invoiceNo || 'N/A'}</span>
                          </td>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            <div style={{ fontSize: '0.82rem', fontWeight: '600', color: '#334155' }}>
                              {dc.dispatchDateTime ? formatPlantDateTime(dc.dispatchDateTime) : '—'}
                            </div>
                          </td>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                              <span style={{
                                fontSize: '0.68rem',
                                fontWeight: '800',
                                padding: '1px 5px',
                                borderRadius: '4px',
                                background: partyType === 'Vendor' ? '#fffbeb' : '#eff6ff',
                                color: partyType === 'Vendor' ? '#b45309' : '#1d4ed8',
                                border: `1px solid ${partyType === 'Vendor' ? '#fde68a' : '#bfdbfe'}`
                              }}>
                                {partyType}
                              </span>
                              <strong style={{ color: '#0f172a' }}>{dc.clientName || dc.partyName}</strong>
                            </div>
                            {dc.clientGstin && <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>GST: {dc.clientGstin}</div>}
                            {Array.isArray(dc.linkedPackingListIds) && dc.linkedPackingListIds.length > 0 && (
                              <div style={{ fontSize: '0.72rem', color: '#0284c7', fontWeight: '700', marginTop: '2px' }}>
                                {dc.linkedPackingListIds.length > 1 ? `Combined PLs (${dc.linkedPackingListIds.length}): ` : 'PL: '}
                                {dc.linkedPackingListIds.join(', ')}
                              </div>
                            )}
                          </td>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            {(() => {
                              const badge = getChallanNatureBadge(dc.challanNature);
                              return (
                                <>
                                  <span style={{
                                    fontSize: '0.74rem',
                                    fontWeight: '700',
                                    padding: '3px 8px',
                                    borderRadius: '6px',
                                    background: badge.bg,
                                    color: badge.color,
                                    border: `1px solid ${badge.border}`,
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                  }}>
                                    <span>{badge.icon}</span> {badge.label}
                                  </span>
                                  {dc.debitNoteNo && (
                                    <div style={{ fontSize: '0.72rem', color: '#b91c1c', fontWeight: '800', marginTop: '4px' }}>
                                      DN #: {dc.debitNoteNo}
                                    </div>
                                  )}
                                </>
                              );
                            })()}
                          </td>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            {isReturnable ? (
                              <span style={{
                                fontSize: '0.74rem',
                                fontWeight: '800',
                                padding: '3px 8px',
                                borderRadius: '12px',
                                background: returnStatus === 'Fully Returned' ? '#dcfce7' : (returnStatus === 'Partially Returned' ? '#e0e7ff' : '#fef3c7'),
                                color: returnStatus === 'Fully Returned' ? '#15803d' : (returnStatus === 'Partially Returned' ? '#4338ca' : '#b45309'),
                                border: `1px solid ${returnStatus === 'Fully Returned' ? '#86efac' : (returnStatus === 'Partially Returned' ? '#c7d2fe' : '#fde68a')}`
                              }}>
                                {returnStatus}
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.74rem', color: '#94a3b8' }}>N/A (Dispatched)</span>
                            )}
                          </td>
                          <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            <strong style={{ color: '#4f46e5' }}>{formatINR(dc.grandTotalAmount)}</strong>
                          </td>
                          <td style={{ padding: '12px 14px', textAlign: 'right', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', whiteSpace: 'nowrap' }}>
                              {isReturnable && returnStatus !== 'Fully Returned' && (
                                <button
                                  className="btn-secondary"
                                  style={{ padding: '4px 8px', fontSize: '0.75rem', background: '#fff7ed', color: '#c2410c', borderColor: '#fed7aa', fontWeight: '700' }}
                                  title="Record Return Inward Entry"
                                  onClick={() => handleOpenReturnModal(dc)}
                                >
                                  + Return Inward
                                </button>
                              )}
                              {Array.isArray(dc.returnInwardHistory) && dc.returnInwardHistory.length > 0 && (
                                <button
                                  className="btn-secondary"
                                  style={{ padding: '4px 6px', fontSize: '0.75rem' }}
                                  title="View Return Log History"
                                  onClick={() => setViewReturnHistoryDc(dc)}
                                >
                                  History ({dc.returnInwardHistory.length})
                                </button>
                              )}
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem', background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', fontWeight: '700', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                title="Generate Quality CoA Report for this Delivery Challan"
                                onClick={() => handleCreateCoaFromDc(dc)}
                              >
                                <FileText size={14} /> + Quality CoA
                              </button>
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                                title="View & Print Official PDF"
                                onClick={() => setActiveDcForPDF(dc)}
                              >
                                <Printer size={14} /> PDF
                              </button>
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                                title="Edit Delivery Challan"
                                onClick={() => handleEditDc(dc)}
                              >
                                <Edit3 size={14} />
                              </button>
                              {String(dc.status || '').toLowerCase() !== 'cancelled' && challanNature(dc) === 'Sale of Goods' && (
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  data-testid="cancel-dc"
                                  style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                                  title="Cancel this delivery challan"
                                  onClick={() => handleCancelDc(dc)}
                                >
                                  Cancel
                                </button>
                              )}
                              {onDeleteDeliveryChallan && (
                                <button 
                                  className="btn-danger" 
                                  style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                                  title="Delete Delivery Challan"
                                  onClick={() => {
                                    if (window.confirm(`Delete Delivery Challan "${dc.challanNo}"?`)) {
                                      onDeleteDeliveryChallan(dc.id);
                                    }
                                  }}
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <TablePagination
              currentPage={challanPagination.currentPage}
              totalPages={challanPagination.totalPages}
              totalItems={challanPagination.totalItems}
              itemsPerPage={challanPagination.itemsPerPage}
              onPageChange={challanPagination.setCurrentPage}
            />
          </>
        )}

        {/* TAB 3: CREATE PACKING LIST TABLE & STATION */}
        {activeTab === 'packing' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#ecfdf5', padding: '14px 20px', borderRadius: '12px', border: '1px solid #a7f3d0', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: '#059669', color: '#ffffff', width: '40px', height: '40px', borderRadius: '10px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <Package size={22} />
                </div>
                <div>
                  <h4 style={{ margin: 0, fontSize: '1rem', fontWeight: '800', color: '#065f46' }}>
                    Scale #4 Dispatch & Packing List Station
                  </h4>
                  <p style={{ margin: '2px 0 0 0', fontSize: '0.8rem', color: '#047857' }}>
                    Weigh FG rolls/pouches on Scale #4, compute sum total net weight and gross weight per job, print barcode slips, and generate Delivery Challans.
                  </p>
                </div>
              </div>
              <button 
                type="button" 
                className="btn-primary" 
                onClick={() => {
                  resetPackingDraft();
                  setPktDispatchId('');
                  setPktJobName('');
                  setPktClientName('');
                  setPktPoNo('');
                  setPktOrderId('');
                  setIsPackingModalOpen(true);
                }}
                style={{ background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', fontSize: '0.86rem', padding: '8px 16px', fontWeight: '700', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Plus size={18} /> + Create New Packing List
              </button>
            </div>

            <div style={{ overflowX: 'auto', background: '#ffffff', borderRadius: '12px', border: '1px solid var(--border-color)', boxShadow: '0 2px 8px rgba(0,0,0,0.04)' }}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Packing List ID</th>
                    <th>Status</th>
                    <th>Date & Time</th>
                    <th>Customer / Client Name</th>
                    <th>Job Name</th>
                    <th>Vehicle & LR #</th>
                    <th style={{ textAlign: 'center' }}>Rolls Count</th>
                    <th style={{ textAlign: 'right' }}>FG consumed (Kg)</th>
                    <th style={{ textAlign: 'right' }}>Total Net Wt (Kg)</th>
                    <th style={{ textAlign: 'right' }}>Total Gross Wt (Kg)</th>
                    {isAdmin && <th style={{ textAlign: 'right' }}>Gain / loss</th>}
                    <th style={{ textAlign: 'center' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(packingPagination.paginatedItems || []).length === 0 ? (
                    <tr>
                      <td colSpan={isAdmin ? 12 : 11} style={{ textAlign: 'center', padding: '40px', color: 'var(--text-muted)' }}>
                        <Package size={38} style={{ opacity: 0.25, display: 'block', margin: '0 auto 8px' }} />
                        No Packing Lists found. Click <strong>"+ Create New Packing List"</strong> to record stock weights.
                      </td>
                    </tr>
                  ) : (
                    (packingPagination.paginatedItems || []).map(ds => {
                      const openList = isOpenPackingList(ds);
                      const party = packingListParty(ds, orders);
                      const consumptions = listConsumptions(ds);
                      const liveGain = liveGainLossForShipment(ds, productionRecords, ds.items, { allShipments: dispatchShipments, orders });
                      const showGain = liveGain.hasRolls && liveGain.consumedKg > 0;
                      const rollCount = openList
                        ? (Array.isArray(ds.items) ? ds.items.length : 0)
                        : (ds.totalRolls || (ds.items?.length || 1));
                      const grossKg = openList
                        ? (Number(ds.totalGrossWeightKg) || 0)
                        : (Number(ds.totalGrossWeightKg || (Number(ds.totalNetWeightKg) + 4.5)) || 0);
                      return (
                      <React.Fragment key={ds.dispatchId || ds.id}>
                      <tr>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle' }}>
                          <strong style={{ color: '#2563eb', fontFamily: 'monospace', fontSize: '0.88rem' }}>{ds.dispatchId || ds.id}</strong>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle' }}>
                          <span style={{ fontSize: '0.72rem', fontWeight: 800, padding: '3px 8px', borderRadius: '999px', background: openList ? '#fff7ed' : '#ecfdf5', color: openList ? '#9a3412' : '#047857' }}>
                            {packingListStatus(ds)}
                          </span>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', fontSize: '0.82rem', whiteSpace: 'nowrap' }}>
                          {formatPlantDateTime(ds.dispatchDate)}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', fontWeight: '700', color: '#0f172a' }}>
                          {party.clientName}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', fontWeight: '600' }}>
                          {party.jobName}
                          {liveGain.isCombined && (() => {
                            const sortedRel = [...(liveGain.relatedShipments || [])].sort((a, b) => {
                              const timeA = new Date(a.dispatchDate || a.createdAt || 0).getTime();
                              const timeB = new Date(b.dispatchDate || b.createdAt || 0).getTime();
                              return timeA - timeB;
                            });
                            const curKey = String(ds.dispatchId || ds.id);
                            const seq = sortedRel.findIndex(s => String(s.dispatchId || s.id) === curKey) + 1;
                            return (
                              <div style={{ marginTop: '2px' }}>
                                <span style={{
                                  fontSize: '0.68rem',
                                  fontWeight: 800,
                                  padding: '1px 6px',
                                  borderRadius: '4px',
                                  background: '#eff6ff',
                                  color: '#1d4ed8',
                                  border: '1px solid #bfdbfe',
                                  display: 'inline-block'
                                }}>
                                  Dispatch {seq > 0 ? `${seq} of ${liveGain.combinedShipmentsCount}` : 'Combined'}
                                </span>
                              </div>
                            );
                          })()}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                          {ds.vehicleNo || '-'} {ds.lrNo ? `| LR: ${ds.lrNo}` : ''}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', textAlign: 'center', fontWeight: '700' }}>
                          {rollCount} rolls
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', textAlign: 'right', fontWeight: '700' }}>
                          {showGain ? `${liveGain.consumedKg.toFixed(2)} kg` : '—'}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', textAlign: 'right', fontWeight: '800', color: '#047857' }}>
                          {(Number(ds.totalNetWeightKg) || 0).toLocaleString()} kg
                          {liveGain.isCombined && (
                            <div style={{ fontSize: '0.72rem', color: '#475569', fontWeight: '600', marginTop: '2px' }} title={`Combined dispatched net weight across ${liveGain.combinedShipmentsCount} packing lists for this order`}>
                              Combined: {liveGain.combinedPackedNetKg.toLocaleString()} kg ({liveGain.combinedShipmentsCount} lists)
                            </div>
                          )}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', textAlign: 'right', fontWeight: '800', color: '#4338ca' }}>
                          {grossKg.toLocaleString()} kg
                        </td>
                        {isAdmin && (
                          <td data-testid="packing-gain-loss" style={{ padding: '12px 14px', verticalAlign: 'middle', textAlign: 'right', fontWeight: '800' }}>
                            {showGain ? (
                              <>
                                <span style={{ color: liveGain.direction === 'gain' ? '#047857' : (liveGain.direction === 'loss' ? '#b91c1c' : '#334155') }}>
                                  {formatGainLossKg(liveGain.differenceKg)} ({formatGainLossPct(liveGain.differencePct)})
                                </span>
                                {liveGain.isCombined && (
                                  <div style={{ fontSize: '0.70rem', color: '#059669', fontWeight: '700', marginTop: '2px' }} title={`Calculated on combined dispatch net weight (${liveGain.combinedPackedNetKg} kg) vs total order quantity (${liveGain.consumedKg} kg)`}>
                                    Combined Dispatch ({liveGain.combinedShipmentsCount} PLs)
                                  </div>
                                )}
                              </>
                            ) : '—'}
                          </td>
                        )}
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', textAlign: 'center' }}>
                          <div style={{ display: 'flex', justifyContent: 'center', gap: '6px', whiteSpace: 'nowrap' }}>
                            {openList && (
                              <button
                                type="button"
                                data-testid="weigh-packages"
                                className="btn-primary"
                                style={{ padding: '5px 10px', fontSize: '0.78rem', background: '#059669', borderColor: '#059669', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                onClick={() => openPackingListForWeighing(ds)}
                              >
                                <Package size={14} /> Weigh packages
                              </button>
                            )}
                            {(() => {
                              const decision = packingListDcAction(ds, {
                                orders,
                                challans: deliveryChallans,
                                shipments: dispatchShipments,
                                settings: orderCloseSettings,
                              });
                              if (decision.action === 'edit') {
                                return (
                                  <button
                                    type="button"
                                    className="btn-primary"
                                    data-testid="edit-dc"
                                    style={{ padding: '5px 10px', fontSize: '0.78rem', background: '#0369a1', borderColor: '#0369a1', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                    title={decision.isCombined ? `Edit Delivery Challan ${decision.challan.challanNo} and combine this packing list.` : `Edit ${decision.challan.challanNo || 'the linked delivery challan'}. The same number is kept.`}
                                    onClick={() => handleEditDc(decision.challan)}
                                  >
                                    <Edit3 size={14} /> {decision.isCombined ? 'Edit DC (Combined)' : 'Edit DC'}
                                  </button>
                                );
                              }
                              if (decision.action === 'blocked') {
                                return (
                                  <button
                                    type="button"
                                    className="btn-secondary"
                                    data-testid="issue-dc-blocked"
                                    disabled
                                    title={formatSaleChallanConflicts(decision.blocks)}
                                    style={{ padding: '5px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                  >
                                    DC {decision.blocks.map((row) => row.challanNo).filter((value, index, list) => list.indexOf(value) === index).join(', ')}
                                  </button>
                                );
                              }
                              return (
                                <button
                                  type="button"
                                  className="btn-primary"
                                  data-testid="issue-dc"
                                  style={{ padding: '5px 10px', fontSize: '0.78rem', background: '#0284c7', borderColor: '#0284c7', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                  title="Issue Delivery Challan linked to this Packing List"
                                  onClick={() => handleCreateDcFromPackingList(ds)}
                                >
                                  <Truck size={14} /> Issue DC
                                </button>
                              );
                            })()}
                            <button
                              type="button"
                              className="btn-secondary"
                              data-testid="edit-packing-list"
                              style={{ padding: '5px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              title="Edit this packing list. A linked delivery challan is updated with the new weights."
                              onClick={() => openPackingListForWeighing(ds)}
                            >
                              <Edit3 size={14} /> Edit
                            </button>
                            <button 
                              type="button"
                              className="btn-secondary" 
                              style={{ padding: '5px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              onClick={() => setSelectedDispatchForPackingList(ds)}
                            >
                              <Printer size={14} /> Print PDF
                            </button>
                            {onDeleteDispatchShipment && (
                              <button
                                type="button"
                                className="btn-secondary"
                                style={{ padding: '5px 8px', fontSize: '0.78rem', color: '#dc2626', borderColor: '#fca5a5', background: '#fef2f2' }}
                                title="Delete Packing List"
                                onClick={() => {
                                  const targetId = ds.dispatchId || ds.id;
                                  if (window.confirm(`Are you sure you want to delete Packing List "${targetId}"?`)) {
                                    onDeleteDispatchShipment(targetId);
                                  }
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      {consumptions.length > 0 && (
                        <tr>
                          <td colSpan={isAdmin ? 12 : 11} data-testid="dispatch-packing-consumptions" style={{ background: '#f8fafc', padding: '10px 14px' }}>
                            {consumptions.map((row) => (
                              <div key={row.id} style={{ fontSize: '0.78rem', color: '#334155', padding: '2px 0' }}>
                                <strong style={{ fontFamily: 'monospace' }}>{row.barcode || row.id}</strong>
                                {' · '}{row.jobName || '—'}
                                {' · '}{Number(row.consumedKg || 0).toFixed(2)} kg
                                {' · '}{row.consumedBy || row.operatorName || '—'}
                                {' · '}{row.consumedAt ? formatPlantDateTime(row.consumedAt) : '—'}
                              </div>
                            ))}
                          </td>
                        </tr>
                      )}
                      </React.Fragment>
                    );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <TablePagination
              currentPage={packingPagination.currentPage}
              totalPages={packingPagination.totalPages}
              totalItems={packingPagination.totalItems}
              itemsPerPage={packingPagination.itemsPerPage}
              onPageChange={packingPagination.setCurrentPage}
            />
          </>
        )}

        {activeTab === 'gain-loss' && (
          <PackingGainLossReport shipments={dispatchShipments} isAdmin={isAdmin} />
        )}

        {/* TAB 2: CERTIFICATE OF ANALYSIS (COA) TABLE */}
        {activeTab === 'coas' && (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#ecfdf5', padding: '12px 16px', borderRadius: '10px', border: '1px solid #a7f3d0', marginBottom: '16px', flexWrap: 'wrap', gap: '12px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: '#047857', color: '#ffffff', width: '36px', height: '36px', borderRadius: '8px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <FlaskConical size={20} />
                </div>
                <div>
                  <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: '800', color: '#065f46' }}>
                    Quality Certificate of Analysis & Testing Management
                  </h4>
                  <p style={{ margin: '2px 0 0 0', fontSize: '0.78rem', color: '#047857' }}>
                    Generate laboratory test reports matching Samyak International Ltd official format and manage Material Structure Templates.
                  </p>
                </div>
              </div>
              <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
                <button 
                  type="button" 
                  className="btn-secondary" 
                  onClick={() => setIsTemplateManagerOpen(true)}
                  style={{ background: '#ffffff', color: '#047857', border: '1px solid #6ee7b7', fontWeight: '700', fontSize: '0.82rem', padding: '7px 14px', borderRadius: '6px', display: 'flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                >
                  <Sliders size={16} /> Manage Material Structure Templates ({coaTemplates.length})
                </button>
                <button 
                  type="button" 
                  className="btn-primary" 
                  onClick={handleOpenNewCoaModal}
                  style={{ background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)', fontSize: '0.82rem', padding: '7px 14px', fontWeight: '700', borderRadius: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}
                >
                  <Plus size={16} /> + Generate New CoA
                </button>
              </div>
            </div>

            <div style={{ overflowX: 'auto', width: '100%', borderRadius: '10px', border: '1px solid #cbd5e1', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
              <table className="data-table" style={{ width: '100%', minWidth: '1050px', margin: 0 }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '12%' }}>CoA Report Ref</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '10%' }}>Testing Date</th>
                    <th style={{ padding: '12px 14px', width: '16%' }}>Customer Name</th>
                    <th style={{ padding: '12px 14px', width: '22%' }}>Job Name / SKU</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '10%' }}>Batch Lot #</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '8%' }}>Net Weight</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '10%' }}>QC Status</th>
                    <th style={{ padding: '12px 14px', whiteSpace: 'nowrap', width: '12%' }}>Quality Inspector</th>
                    <th style={{ padding: '12px 14px', textAlign: 'right', whiteSpace: 'nowrap', width: '10%' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {(coaPagination.paginatedItems || []).length === 0 ? (
                    <tr>
                      <td colSpan={9} style={{ textAlign: 'center', padding: '36px', color: 'var(--text-muted)' }}>
                        <FlaskConical size={36} style={{ opacity: 0.25, display: 'block', margin: '0 auto 8px' }} />
                        No Quality Test Reports (CoA) found. Click <strong>"+ Generate Quality CoA"</strong> to create one.
                      </td>
                    </tr>
                  ) : (
                    (coaPagination.paginatedItems || []).map(coa => (
                      <tr key={coa.id}>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <strong style={{ color: '#047857', fontFamily: 'monospace', fontSize: '0.9rem' }}>{coa.coaNo}</strong>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <span style={{ fontSize: '0.82rem', fontWeight: '600', color: '#334155' }}>{coa.testDate}</span>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle' }}>
                          <div style={{ fontWeight: '700', color: '#0f172a' }}>{coa.customerName}</div>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle' }}>
                          <div style={{ fontWeight: '700', color: '#0284c7' }}>{coa.jobName}</div>
                          {coa.specification && <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>{coa.specification}</div>}
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <span className="badge badge-secondary" style={{ fontFamily: 'monospace', whiteSpace: 'nowrap', display: 'inline-block' }}>{coa.batchLotNo || 'N/A'}</span>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <strong style={{ color: '#334155', whiteSpace: 'nowrap' }}>{coa.netWeight || '—'}</strong>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <span className="badge badge-success" style={{ background: '#dcfce7', color: '#15803d', border: '1px solid #86efac', fontWeight: '700', whiteSpace: 'nowrap', display: 'inline-block' }}>
                            ✓ {coa.overallStatus || 'PASSED'}
                          </span>
                        </td>
                        <td style={{ padding: '12px 14px', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <span style={{ fontSize: '0.82rem', color: '#334155', fontWeight: '600', whiteSpace: 'nowrap' }}>{coa.qcInspector}</span>
                        </td>
                        <td style={{ padding: '12px 14px', textAlign: 'right', verticalAlign: 'middle', whiteSpace: 'nowrap' }}>
                          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '6px', whiteSpace: 'nowrap' }}>
                            <button 
                              className="btn-secondary" 
                              style={{ padding: '4px 10px', fontSize: '0.75rem' }}
                              title="View & Print Official CoA PDF"
                              onClick={() => setActiveCoaForPDF(coa)}
                            >
                              <Printer size={14} /> View Report PDF
                            </button>
                            <button 
                              className="btn-secondary" 
                              style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                              title="Edit CoA Report"
                              onClick={() => handleEditCoa(coa)}
                            >
                              <Edit3 size={14} />
                            </button>
                            {onDeleteCoA && (
                              <button 
                                className="btn-danger" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                                title="Delete CoA Report"
                                onClick={() => {
                                  if (window.confirm(`Delete Quality Report "${coa.coaNo}"?`)) {
                                    onDeleteCoA(coa.id);
                                  }
                                }}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            <TablePagination
              currentPage={coaPagination.currentPage}
              totalPages={coaPagination.totalPages}
              totalItems={coaPagination.totalItems}
              itemsPerPage={coaPagination.itemsPerPage}
              onPageChange={coaPagination.setCurrentPage}
            />
          </>
        )}

      </div>


      {/* ==================================================================== */}
      {/* MODAL 1: CREATE / EDIT DELIVERY CHALLAN */}
      {/* ==================================================================== */}
      {isDcModalOpen && (
        <div className="modal-overlay">
          <div className="glass-card modal-content" style={{ width: '920px', maxWidth: '95vw', maxHeight: '92vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            
            {/* Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', margin: '-24px -24px 20px -24px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ffffff' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(2, 132, 199, 0.25)', padding: '10px', borderRadius: '10px', color: '#38bdf8', border: '1px solid rgba(56, 189, 248, 0.3)' }}>
                  <Truck size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    {editingDcId ? 'Edit Delivery Challan' : 'Issue Official Delivery Challan'}
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Generate printable delivery note with letterhead, item rows, tax breakdown & dual signatures
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsDcModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveDcSubmit}>
              
              {/* Import / Link from Packing List Banner */}
              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: '12px', padding: '14px 16px', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginBottom: dcSelectedPackingListIds.length > 0 ? '10px' : '0' }}>
                  <div>
                    <div style={{ fontWeight: '800', color: '#065f46', fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                      <Package size={16} /> Link / Import from Packing List (Multiple Selection Supported)
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#047857', marginTop: '2px' }}>
                      Auto-populates Client Name, Invoice #, Lorry Receipt #, and sums Total Net Weight of each packing list into item rows.
                    </div>
                  </div>
                  <SearchableSelect
                    className="form-control"
                    style={{ width: 'auto', minWidth: '300px', background: '#ffffff', fontWeight: '700', borderColor: '#a7f3d0', fontSize: '0.84rem' }}
                    value=""
                    onChange={(e) => {
                      const selectedId = e.target.value;
                      if (!selectedId) return;
                      if (!dcSelectedPackingListIds.includes(selectedId)) {
                        const next = [...dcSelectedPackingListIds, selectedId];
                        handleImportMultiplePackingLists(next);
                      }
                    }}
                    placeholder="+ Add Packing List to Link..."
                  >
                    <option value="">+ Add Packing List to Link...</option>
                    {(dispatchShipments || []).map(ds => {
                      const id = String(ds.dispatchId || ds.id);
                      const isAlreadySelected = dcSelectedPackingListIds.includes(id);
                      return (
                        <option key={id} value={id} disabled={isAlreadySelected}>
                          {isAlreadySelected ? '✓ ' : ''}{id} - {ds.clientName} ({ds.jobName} | {ds.totalRolls || 1} rolls, {ds.totalNetWeightKg} kg Net)
                        </option>
                      );
                    })}
                  </SearchableSelect>
                </div>

                {/* Active Linked Packing List Chips */}
                {dcSelectedPackingListIds.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', paddingTop: '8px', borderTop: '1px dashed #a7f3d0' }}>
                    <span style={{ fontSize: '0.76rem', fontWeight: '800', color: '#065f46' }}>Linked Packing Lists:</span>
                    {dcSelectedPackingListIds.map(plId => {
                      const matched = (dispatchShipments || []).find(s => String(s.dispatchId || s.id) === String(plId));
                      return (
                        <span 
                          key={plId}
                          style={{
                            background: '#059669',
                            color: '#ffffff',
                            fontSize: '0.76rem',
                            fontWeight: '700',
                            padding: '3px 10px',
                            borderRadius: '16px',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '6px',
                            boxShadow: '0 1px 2px rgba(0,0,0,0.1)'
                          }}
                        >
                          <Package size={12} />
                          {plId} {matched?.clientName ? `(${matched.clientName})` : ''}
                          <button
                            type="button"
                            onClick={() => {
                              const next = dcSelectedPackingListIds.filter(id => id !== plId);
                              handleImportMultiplePackingLists(next);
                            }}
                            style={{
                              background: 'transparent',
                              border: 'none',
                              color: '#ffffff',
                              cursor: 'pointer',
                              fontWeight: '900',
                              padding: '0 2px',
                              fontSize: '0.85rem',
                              lineHeight: 1
                            }}
                            title="Remove this Packing List"
                          >
                            ×
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Card 1: Basic Identifiers & Party Info */}
              <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #cbd5e1', marginBottom: '16px' }}>
                {/* Top Identifiers */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px', marginBottom: '14px' }}>
                  <div>
                    <label className="form-label">Delivery Challan No *</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      style={{ fontWeight: '700', color: '#0284c7', background: '#f0f9ff' }}
                      value={editingDcId ? dcChallanNo : (dcChallanNo || 'Assigned when you save')}
                      readOnly
                      aria-readonly="true"
                    />
                  </div>

                  <div>
                    <label className="form-label">Invoice Ref Number *</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. SIL/INV/26-27/042"
                      value={dcInvoiceNo} 
                      onChange={e => setDcInvoiceNo(e.target.value)} 
                      required 
                    />
                  </div>

                  <div>
                    <label className="form-label">Lorry Receipt # (LR No)</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. LR-2026-99"
                      value={dcLrNo} 
                      onChange={e => setDcLrNo(e.target.value)} 
                    />
                  </div>

                  <div>
                    <label className="form-label">Dispatch Date & Time *</label>
                    <input 
                      type="datetime-local" 
                      className="form-control" 
                      value={dcDispatchDateTime} 
                      onChange={e => setDcDispatchDateTime(e.target.value)} 
                      required 
                    />
                  </div>
                </div>

                {/* Party Selection (Type + Name) */}
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '14px', marginBottom: '14px', background: '#ffffff', padding: '12px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                  <div style={{ flex: '1 1 240px' }}>
                    <label className="form-label">Destination Party Category *</label>
                    <SearchableSelect 
                      className="form-control" 
                      style={{ fontWeight: '700', color: dcPartyType === 'Vendor' ? '#d97706' : '#0284c7', background: dcPartyType === 'Vendor' ? '#fffbeb' : '#f0f9ff' }}
                      value={dcPartyType} 
                      onChange={e => {
                        const newType = e.target.value;
                        setDcPartyType(newType);
                        if (newType === 'Vendor' && vendors.length > 0) {
                          handlePartySelectChange(newType, vendors[0].name || vendors[0].vendorName || vendors[0].companyName || '');
                        } else if (newType === 'Client' && clients.length > 0) {
                          handlePartySelectChange(newType, clients[0].name || clients[0].companyName || clients[0].clientName || '');
                        }
                      }}
                      required
                    >
                      <option value="Client">Client / Customer (Sales & Dispatch)</option>
                      <option value="Vendor">Vendor / Supplier (Goods Return & Job Work)</option>
                    </SearchableSelect>
                  </div>

                  <div style={{ flex: '2 1 320px' }}>
                    <label className="form-label">
                      {dcPartyType === 'Vendor' ? 'Vendor Name (Select from Directory) *' : 'Client Name (Select from Directory) *'}
                    </label>
                    <SearchableSelect 
                      className="form-control" 
                      style={{ fontWeight: '700' }}
                      value={dcSelectedClientName} 
                      onChange={e => handlePartySelectChange(dcPartyType, e.target.value)}
                      placeholder={`-- Search or Select ${dcPartyType} --`}
                      required
                    >
                      <option value="" disabled>-- Select {dcPartyType} --</option>
                      {dcPartyType === 'Vendor' ? (
                        (vendors || []).map(v => {
                          const vName = v.name || v.vendorName || v.companyName || '';
                          return (
                            <option key={v.id || vName} value={vName}>[Vendor] {vName}</option>
                          );
                        })
                      ) : (
                        (clients || []).map(c => {
                          const cName = c.name || c.companyName || c.clientName || '';
                          return (
                            <option key={c.id || cName} value={cName}>[Client] {cName}</option>
                          );
                        })
                      )}
                    </SearchableSelect>
                  </div>
                </div>

                {/* Order & Job References */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '14px' }}>
                  <div>
                    <label className="form-label">Client / Vendor PO Ref #</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. PO-BRIT-2026-991"
                      value={dcPoRefNo} 
                      onChange={e => setDcPoRefNo(e.target.value)} 
                    />
                  </div>

                  <div>
                    <label className="form-label">Job / Product Reference</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. 250g Printed Laminated Roll"
                      value={dcJobName} 
                      onChange={e => setDcJobName(e.target.value)} 
                    />
                  </div>
                </div>
              </div>

              {/* Card 2: Purpose & Nature of Movement Checkmarks */}
              <div style={{ background: '#ffffff', padding: '16px', borderRadius: '12px', border: '1px solid #cbd5e1', marginBottom: '16px', boxShadow: '0 1px 3px rgba(0,0,0,0.04)' }}>
                <div style={{ fontSize: '0.78rem', color: '#1e293b', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <CheckCircle2 size={18} color="#0284c7" /> Purpose of Goods Movement & Challan Nature *
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px' }}>
                  {[
                    { id: 'Sale of Goods', label: 'Sale of Goods', desc: 'Outright Sales Dispatch to Client', color: '#0284c7', icon: '🛒' },
                    { id: 'Returnable Material', label: 'Returnable Material', desc: 'General Returnable Goods & Tools', color: '#d97706', icon: '🔄' },
                    { id: 'Non-Returnable Material', label: 'Non-Returnable Material', desc: 'Samples, Scrap & Non-Return Items', color: '#475569', icon: '📦' },
                    { id: 'Job Work Material - Returnable', label: 'Job Work Material', desc: 'Subcontracting & Processing (Returnable)', color: '#7c3aed', icon: '⚙️' },
                    { id: 'Maintenance Material - Returnable', label: 'Maintenance Material', desc: 'Rotogravure Cylinders & Repair Parts', color: '#059669', icon: '🔧' },
                    { id: 'QC Reject - Return to Vendor', label: 'QC Reject - Return to Vendor', desc: 'QC Rejected Material Returned to Vendor (Non-Returnable)', color: '#dc2626', icon: '🛑' }
                  ].map(nature => {
                    const isSelected = (dcChallanNature === nature.id);
                    return (
                      <label 
                        key={nature.id} 
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          justifyContent: 'space-between',
                          padding: '12px 14px',
                          borderRadius: '10px',
                          border: `2px solid ${isSelected ? nature.color : '#e2e8f0'}`,
                          borderLeft: `5px solid ${nature.color}`,
                          background: isSelected ? `${nature.color}10` : '#f8fafc',
                          cursor: 'pointer',
                          transition: 'all 0.15s ease',
                          boxShadow: isSelected ? `0 4px 12px ${nature.color}20` : 'none'
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '4px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <input
                              type="radio"
                              name="challanNature"
                              value={nature.id}
                              checked={isSelected}
                              onChange={e => {
                                const val = e.target.value;
                                setDcChallanNature(val);
                                if (val === 'QC Reject - Return to Vendor' && dcPartyType !== 'Vendor') {
                                  setDcPartyType('Vendor');
                                  if (vendors && vendors.length > 0) {
                                    handlePartySelectChange('Vendor', vendors[0].name || vendors[0].vendorName || vendors[0].companyName || '');
                                  }
                                }
                              }}
                              style={{ accentColor: nature.color, width: '15px', height: '15px', cursor: 'pointer' }}
                            />
                            <span style={{ fontSize: '0.86rem', fontWeight: isSelected ? '800' : '700', color: isSelected ? nature.color : '#0f172a' }}>
                              {nature.icon} {nature.label}
                            </span>
                          </div>
                          {isSelected && (
                            <span style={{ fontSize: '0.68rem', fontWeight: '800', background: nature.color, color: '#ffffff', padding: '1px 6px', borderRadius: '4px' }}>
                              SELECTED
                            </span>
                          )}
                        </div>
                        <div style={{ fontSize: '0.73rem', color: isSelected ? '#334155' : '#64748b', paddingLeft: '23px', lineHeight: '1.3' }}>
                          {nature.desc}
                        </div>
                      </label>
                    );
                  })}
                </div>

                {dcChallanNature === 'QC Reject - Return to Vendor' && (
                  <div style={{ marginTop: '14px', background: '#fef2f2', border: '1px solid #fecaca', padding: '14px 16px', borderRadius: '10px', boxShadow: '0 2px 6px rgba(220, 38, 38, 0.08)' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px', color: '#991b1b', fontWeight: '800', fontSize: '0.85rem' }}>
                      <span style={{ fontSize: '1.1rem' }}>🛑</span> Mandatory Debit Note Requirement
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '12px', alignItems: 'center' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: '800', color: '#7f1d1d', marginBottom: '4px' }}>
                          Debit Note Number *
                        </label>
                        <input 
                          type="text" 
                          className="form-control" 
                          placeholder="e.g. DN-2026-088 or DN/VEN/042"
                          value={dcDebitNoteNo} 
                          onChange={e => setDcDebitNoteNo(e.target.value)} 
                          required
                          style={{ borderColor: '#ef4444', backgroundColor: '#ffffff', fontWeight: '700', color: '#991b1b' }}
                        />
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#991b1b', lineHeight: '1.4', background: '#ffffff80', padding: '8px 12px', borderRadius: '6px', border: '1px solid #fca5a5' }}>
                        Non-Returnable Material QC Rejection requires a mandatory Debit Note Number to process vendor return accounting and inventory adjustment.
                      </div>
                    </div>
                  </div>
                )}
              </div>

              {/* Card 3: Logistics & Consignee Details */}
              <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '12px', border: '1px solid #cbd5e1', marginBottom: '16px' }}>
                <div style={{ fontSize: '0.74rem', color: '#475569', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.04em', marginBottom: '12px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Truck size={16} color="#0284c7" /> Logistics & Consignee Destination Details
                </div>
                
                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  <div>
                    <label className="form-label">Consignee Delivery Address</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="Full destination factory / godown address..."
                      value={dcClientAddress} 
                      onChange={e => setDcClientAddress(e.target.value)} 
                    />
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '14px' }}>
                    <div ref={dcVehicleRef}>
                      <label className="form-label" htmlFor="dc-vehicle-number">Vehicle Number *</label>
                      <input
                        id="dc-vehicle-number"
                        data-testid="dc-vehicle-number"
                        type="text"
                        className="form-control"
                        placeholder="e.g. MP-09-AB-1234"
                        value={dcVehicleNo}
                        aria-required="true"
                        aria-invalid={dcVehicleError ? 'true' : 'false'}
                        aria-describedby={dcVehicleError ? 'dc-vehicle-error' : undefined}
                        onChange={e => {
                          const next = e.target.value;
                          setDcVehicleNo(next);
                          if (dcVehicleError) setDcVehicleError(vehicleNumberError(next));
                        }}
                        style={dcVehicleError ? { borderColor: '#dc2626' } : undefined}
                      />
                      {dcVehicleError ? (
                        <p id="dc-vehicle-error" className="field-inline-error" role="alert" data-testid="dc-vehicle-error">{dcVehicleError}</p>
                      ) : null}
                    </div>

                    <div>
                      <label className="form-label">Transporter / Logistics Company</label>
                      <input 
                        type="text" 
                        className="form-control" 
                        placeholder="e.g. VRL Logistics / Self"
                        value={dcTransporterName} 
                        onChange={e => setDcTransporterName(e.target.value)} 
                      />
                    </div>

                    <div>
                      <label className="form-label">Driver Contact Number</label>
                      <input 
                        type="text" 
                        className="form-control" 
                        placeholder="e.g. +91 98260 00000"
                        value={dcDriverPhone} 
                        onChange={e => setDcDriverPhone(e.target.value)} 
                      />
                    </div>
                  </div>
                </div>
              </div>

              {/* Multiple Item Rows Section */}
              <div style={{ border: '1px solid #cbd5e1', borderRadius: '12px', padding: '16px', marginBottom: '16px', background: '#ffffff', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <Package size={18} color="#0284c7" />
                    <span style={{ fontWeight: '800', fontSize: '0.9rem', color: '#0f172a' }}>
                      Dispatched Item Rows & Rates
                    </span>
                    <span style={{ background: '#e0f2fe', color: '#0369a1', fontSize: '0.75rem', fontWeight: '800', padding: '2px 8px', borderRadius: '12px' }}>
                      {dcItems.length} {dcItems.length === 1 ? 'Item Row' : 'Item Rows'}
                    </span>
                  </div>

                  <button 
                    type="button" 
                    className="btn-secondary" 
                    style={{ fontSize: '0.8rem', padding: '6px 14px', fontWeight: '700', background: '#0284c7', color: '#ffffff', border: 'none', borderRadius: '6px', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px' }}
                    onClick={handleAddDcItemRow}
                  >
                    <Plus size={15} /> Add Item Row
                  </button>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                  {dcItems.map((item, idx) => (
                    <div 
                      key={item.id || idx} 
                      style={{
                        background: idx % 2 === 0 ? '#ffffff' : '#f8fafc',
                        border: '1px solid #cbd5e1',
                        borderRadius: '10px',
                        padding: '14px 16px',
                        boxShadow: '0 1px 3px rgba(0,0,0,0.03)',
                        transition: 'all 0.15s ease'
                      }}
                    >
                      {/* Item Row Header Bar */}
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px', paddingBottom: '10px', borderBottom: '1px solid #e2e8f0', flexWrap: 'wrap', gap: '8px' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', flex: '1 1 240px', minWidth: 0 }}>
                          <span style={{ background: '#0284c7', color: '#ffffff', fontWeight: '800', fontSize: '0.78rem', padding: '3px 10px', borderRadius: '6px', whiteSpace: 'nowrap' }}>
                            Item #{idx + 1}
                          </span>
                          {itemPresetOptions.length > 0 && (
                            <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flex: '1 1 200px', minWidth: 0, maxWidth: '100%' }}>
                              <span style={{ fontSize: '0.72rem', fontWeight: '800', color: '#0369a1', textTransform: 'uppercase', whiteSpace: 'nowrap' }}>⚡ Preset:</span>
                              <SearchableSelect 
                                className="form-control" 
                                style={{ padding: '4px 8px', fontSize: '0.78rem', color: '#0284c7', background: '#f0f9ff', borderColor: '#bae6fd', borderRadius: '6px', fontWeight: '600', flex: 1, minWidth: 0 }}
                                onChange={e => {
                                  const selectedPreset = itemPresetOptions.find(p => p.id === e.target.value);
                                  if (selectedPreset) {
                                    handleApplyPresetToDcRow(item.id, selectedPreset);
                                  }
                                }}
                                value=""
                                placeholder="-- Search Specs from Job Master / Cylinder Directory --"
                              >
                                <option value="">-- Load Specs from Job Master / Cylinder Directory --</option>
                                {itemPresetOptions.map(p => (
                                  <option key={p.id} value={p.id}>[{p.category}] {p.label}</option>
                                ))}
                              </SearchableSelect>
                            </div>
                          )}
                        </div>

                        {dcItems.length > 1 && (
                          <button 
                            type="button" 
                            onClick={() => handleRemoveDcItemRow(item.id)}
                            style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', color: '#dc2626', cursor: 'pointer', padding: '5px 10px', fontSize: '0.75rem', fontWeight: '700', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                            title="Remove Item Row"
                          >
                            <Trash2 size={14} /> Remove Item
                          </button>
                        )}
                      </div>

                      {/* Item Details Inputs Grid */}
                      <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                        {/* Row 1: Item Name (3 parts) + HSN / SAC (1 part) */}
                        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '12px' }}>
                          <div style={{ flex: '3 1 260px' }}>
                            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#1e293b', marginBottom: '4px' }}>
                              Item Name / Product Title *
                            </label>
                            <input 
                              type="text" 
                              className="form-control" 
                              style={{ padding: '8px 12px', fontSize: '0.86rem', fontWeight: '700', borderColor: '#cbd5e1' }}
                              value={item.description} 
                              onChange={e => handleUpdateDcItemRow(item.id, 'description', e.target.value)}
                              placeholder="e.g. Britannia Bourbon 250g Printed Laminate Film Roll..."
                              required 
                            />
                          </div>

                          <div style={{ flex: '1 1 120px' }}>
                            <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '800', color: '#334155', marginBottom: '4px' }}>
                              HSN / SAC
                            </label>
                            <input 
                              type="text" 
                              className="form-control" 
                              style={{ padding: '8px 10px', fontSize: '0.84rem', textAlign: 'center', fontWeight: '700', fontFamily: 'monospace', borderColor: '#cbd5e1' }}
                              value={item.hsnSac} 
                              onChange={e => handleUpdateDcItemRow(item.id, 'hsnSac', e.target.value)}
                              placeholder="3923"
                            />
                          </div>
                        </div>

                        {/* Row 2: Dispatch Quantity, UOM Type, Unit Rate, Row Amount */}
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))', gap: '12px', alignItems: 'end' }}>
                          <div>
                            <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: '800', color: '#0f172a', marginBottom: '4px' }}>
                              Dispatch Quantity *
                            </label>
                            <input 
                              type="number" 
                              step="any"
                              className="form-control" 
                              style={{ padding: '8px 10px', fontSize: '0.88rem', textAlign: 'right', fontWeight: '800', borderColor: '#cbd5e1' }}
                              value={item.quantity} 
                              onChange={e => handleUpdateDcItemRow(item.id, 'quantity', e.target.value)}
                              placeholder="0.00"
                              required 
                            />
                          </div>

                          <div>
                            <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: '800', color: '#0f172a', marginBottom: '4px' }}>
                              UOM Type *
                            </label>
                            <SearchableSelect 
                              className="form-control" 
                              style={{ padding: '8px 10px', fontSize: '0.82rem', fontWeight: '800', background: '#ffffff', borderColor: '#cbd5e1', color: '#0f172a' }}
                              value={item.unit || 'Kg'}
                              onChange={e => handleUpdateDcItemRow(item.id, 'unit', e.target.value)}
                            >
                              <option value="Kg">Kg</option>
                              <option value="Nos">Nos</option>
                              <option value="Rolls">Rolls</option>
                              <option value="Sets">Sets</option>
                              <option value="Mtrs">Mtrs</option>
                              <option value="Boxes">Boxes</option>
                              <option value="Pcs">Pcs</option>
                              <option value="Bags">Bags</option>
                              <option value="Ltrs">Ltrs</option>
                              <option value="Sq.Mtrs">Sq.Mtrs</option>
                              <option value="Tons">Tons</option>
                            </SearchableSelect>
                          </div>

                          <div>
                            <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: '700', color: '#475569', marginBottom: '4px' }}>
                              Unit Rate (₹)
                            </label>
                            <input 
                              type="number" 
                              step="any"
                              className="form-control" 
                              style={{ padding: '8px 10px', fontSize: '0.86rem', textAlign: 'right', fontWeight: '700', borderColor: '#cbd5e1' }}
                              value={item.rate} 
                              onChange={e => handleUpdateDcItemRow(item.id, 'rate', e.target.value)}
                              placeholder="0.00"
                            />
                          </div>

                          <div>
                            <label style={{ display: 'block', fontSize: '0.74rem', fontWeight: '800', color: '#0284c7', marginBottom: '4px' }}>
                              Row Amount (₹)
                            </label>
                            <div style={{ padding: '8px 10px', background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: '6px', textAlign: 'right', fontWeight: '800', color: '#0284c7', fontSize: '0.9rem' }}>
                              {formatINR(item.amount || (item.quantity * item.rate))}
                            </div>
                          </div>
                        </div>

                        {/* Row 3: Detailed Specifications & Notes (Full Width below) */}
                        <div>
                          <label style={{ display: 'block', fontSize: '0.76rem', fontWeight: '700', color: '#64748b', marginBottom: '4px' }}>
                            Detailed Specifications & Dispatch Notes
                          </label>
                          <input
                            type="text"
                            className="form-control"
                            style={{ padding: '8px 12px', fontSize: '0.82rem', color: '#334155', borderColor: '#cbd5e1', width: '100%' }}
                            value={item.itemDetails || ''}
                            onChange={e => handleUpdateDcItemRow(item.id, 'itemDetails', e.target.value)}
                            placeholder="e.g. 12 PET + 50 LD, Reel Width 450mm, Core 76mm, Net Wt 1250kg..."
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Freight Charges Row & Subtotal & GST Calculation */}
                {(() => {
                  const subtotalItems = dcItems.reduce((sum, i) => sum + (parseFloat(i.amount) || 0), 0);
                  const freightAmount = parseFloat(dcFreightCharges) || 0;
                  const totalTaxable = subtotalItems + freightAmount;

                  let gstInfo;
                  try {
                    gstInfo = calculateGSTBreakdown(dcClientGstin, dcClientAddress, totalTaxable, dcGstRatePct, getCompanyProfile().gstin, dcTaxType);
                  } catch (error) {
                    return (
                      <div style={{ marginTop: '14px', color: '#b91c1c', fontWeight: 700 }}>
                        {error.message}
                      </div>
                    );
                  }
                  const numGstPct = Number(dcGstRatePct) || 0;
                  return (
                    <div style={{ marginTop: '14px', background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                      
                      {/* Freight Charges Input Row */}
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', paddingBottom: '10px', borderBottom: '1px dashed #cbd5e1' }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                          <Truck size={16} color="#0284c7" />
                          <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155', margin: 0 }}>
                            Freight / Transport Charges (Optional - ₹):
                          </label>
                        </div>
                        <input
                          type="number"
                          step="any"
                          min="0"
                          className="form-control"
                          style={{ width: '160px', padding: '6px 10px', fontSize: '0.88rem', fontWeight: '700', textAlign: 'right', color: '#0f172a' }}
                          placeholder="e.g. 1500"
                          value={dcFreightCharges}
                          onChange={e => setDcFreightCharges(e.target.value)}
                        />
                      </div>

                      {/* Tax Settings & Total Breakdown */}
                      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
                        <div style={{ fontSize: '0.8rem', color: '#475569', display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                          <div style={{ minWidth: '170px' }}>
                            <span style={{ marginRight: '4px', fontSize: '0.78rem', fontWeight: '700' }}>Tax Type:</span>
                            <SearchableSelect 
                              value={dcTaxType} 
                              onChange={e => setDcTaxType(e.target.value)}
                              style={{ padding: '3px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontWeight: '700', fontSize: '0.8rem', background: '#ffffff' }}
                            >
                              <option value="auto">Auto (Detect GSTIN)</option>
                              <option value="cgst_sgst">CGST + SGST (Intra-State)</option>
                              <option value="igst">IGST (Inter-State)</option>
                            </SearchableSelect>
                          </div>
                          <div style={{ minWidth: '130px' }}>
                            <span style={{ marginRight: '4px', fontSize: '0.78rem', fontWeight: '700' }}>Tax Rate:</span>
                            <SearchableSelect 
                              value={dcGstRatePct} 
                              onChange={e => setDcGstRatePct(e.target.value)}
                              style={{ padding: '3px 8px', borderRadius: '4px', border: '1px solid #cbd5e1', fontWeight: '700', fontSize: '0.8rem', background: '#ffffff' }}
                            >
                              <option value={18}>18% GST</option>
                              <option value={12}>12% GST</option>
                              <option value={5}>5% GST</option>
                              <option value={0}>0% (Exempt)</option>
                            </SearchableSelect>
                          </div>
                          <span style={{ fontWeight: '700', color: gstInfo.isIntraState ? '#047857' : '#0284c7', fontSize: '0.78rem' }}>
                            ({gstInfo.isIntraState ? `CGST ${(numGstPct / 2).toFixed(1)}% + SGST ${(numGstPct / 2).toFixed(1)}% [Intra-State]` : `IGST ${numGstPct}% [Inter-State]`})
                          </span>
                        </div>

                        <div style={{ fontSize: '0.88rem', fontWeight: '700', color: '#0f172a', textAlign: 'right' }}>
                          <div>Items Subtotal: {formatINR(subtotalItems)} {freightAmount > 0 && `+ Freight: ${formatINR(freightAmount)}`}</div>
                          <div style={{ fontSize: '1rem', fontWeight: '800', color: '#0284c7', marginTop: '2px' }}>
                            Grand Total: {formatINR(gstInfo.grandTotal)}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })()}
              </div>

              {/* Remarks */}
              <div className="form-group" style={{ marginBottom: '16px' }}>
                <label className="form-label">Dispatch Remarks & Notes</label>
                <textarea 
                  className="form-control" 
                  rows={2} 
                  value={dcRemarks} 
                  onChange={e => setDcRemarks(e.target.value)} 
                />
              </div>

              {/* Form Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsDcModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' }}>
                  <Printer size={18} /> Save & Open Delivery Challan PDF
                </button>
              </div>

            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 2: CREATE / EDIT CERTIFICATE OF ANALYSIS (COA) */}
      {/* ==================================================================== */}
      {isCoaModalOpen && (
        <div className="modal-overlay" onClick={() => setIsCoaModalOpen(false)}>
          <div className="glass-card modal-content" style={{ width: '850px', maxWidth: '95vw' }} onClick={e => e.stopPropagation()}>
            
            {/* Header */}
            <div style={{ background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)', padding: '18px 24px', margin: '-24px -24px 20px -24px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ffffff' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(255, 255, 255, 0.2)', padding: '10px', borderRadius: '10px', color: '#ffffff' }}>
                  <FlaskConical size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    {editingCoaId ? 'Edit Quality Test Report (CoA)' : 'Generate Certificate of Analysis (CoA)'}
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#a7f3d0', margin: '2px 0 0 0' }}>
                    Full Laboratory Test Report matching Samyak International Ltd official format
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsCoaModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveCoaSubmit}>
              
              {/* Finished Goods (FG) Only Policy Banner */}
              <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', padding: '10px 14px', borderRadius: '8px', marginBottom: '16px', fontSize: '0.8rem', color: '#047857', fontWeight: '600', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <ShieldCheck size={18} style={{ color: '#059669', flexShrink: 0 }} />
                <span>Quality Test Reports (CoA) are generated exclusively for <strong>Finished Goods (FG)</strong> produced and manufactured for clients.</span>
              </div>

              {/* Grid 1: Basic Header Inputs */}
              <div className="form-grid" style={{ marginBottom: '16px' }}>
                <div>
                  <label className="form-label">Report Ref No (CoA) *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '700', color: '#047857', background: '#ecfdf5' }}
                    value={coaNo} 
                    onChange={e => setCoaNo(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label">Testing Date *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    value={coaTestDate} 
                    onChange={e => setCoaTestDate(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label">Finished Goods (FG) Production Job *</label>
                  <SearchableSelect 
                    className="form-control" 
                    value={coaJobName} 
                    onChange={e => handleJobSelectChange(e.target.value)}
                    placeholder="-- Search or Select Finished Goods (FG) Job --"
                    required
                  >
                    <option value="" disabled>-- Select Finished Goods (FG) Job --</option>
                    {(jobMasters || []).map(j => (
                      <option key={j.id} value={j.jobName}>{j.jobName} ({j.clientName})</option>
                    ))}
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Customer Name *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    value={coaCustomerName} 
                    onChange={e => setCoaCustomerName(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label">Invoice Ref Number</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. SAM/25-26/00303"
                    value={coaInvoiceNo} 
                    onChange={e => setCoaInvoiceNo(e.target.value)} 
                  />
                </div>

                <div>
                  <label className="form-label">Batch / Lot Ref No *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. BATCH-FD-2026-08"
                    value={coaBatchLotNo} 
                    onChange={e => setCoaBatchLotNo(e.target.value)} 
                    required 
                  />
                </div>
              </div>

              {/* Technical Specifications Grid */}
              <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '16px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                  <div style={{ fontSize: '0.74rem', color: '#475569', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Product Structure & Physical Parameters
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px', minWidth: '220px' }}>
                    <span style={{ fontSize: '0.74rem', fontWeight: '700', color: '#047857' }}>⚡ Structure Template:</span>
                    <SearchableSelect 
                      className="form-control" 
                      style={{ fontSize: '0.78rem', fontWeight: '700', padding: '3px 8px', color: '#047857', background: '#ecfdf5', borderColor: '#a7f3d0', width: 'auto', borderRadius: '6px' }}
                      value={selectedCoaTemplateId}
                      onChange={e => handleSelectCoaTemplate(e.target.value)}
                    >
                      {coaTemplates.map(t => (
                        <option key={t.id} value={t.id}>
                          {t.name} {t.isBuiltIn ? '(System Default)' : '(Custom)'}
                        </option>
                      ))}
                    </SearchableSelect>
                  </div>
                </div>
                <div className="form-grid">
                  <div>
                    <label className="form-label">FILM TYPE</label>
                    <input type="text" className="form-control" value={coaFilmType} onChange={e => setCoaFilmType(e.target.value)} />
                  </div>
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                      <label className="form-label" style={{ margin: 0 }}>NET WEIGHT</label>
                      <WeighingScaleCaptureButton onCapture={(weight) => setCoaNetWeight(`${weight.toFixed(2)} kg`)} />
                    </div>
                    <input type="text" className="form-control" value={coaNetWeight} onChange={e => setCoaNetWeight(e.target.value)} />
                  </div>
                  <div>
                    <label className="form-label">Structure Specification</label>
                    <input type="text" className="form-control" value={coaSpecification} onChange={e => setCoaSpecification(e.target.value)} />
                  </div>
                  <div>
                    <label className="form-label">Size (Width)</label>
                    <input type="text" className="form-control" value={coaSizeMm} onChange={e => setCoaSizeMm(e.target.value)} />
                  </div>
                  <div>
                    <label className="form-label">Thickness (Micron)</label>
                    <input type="text" className="form-control" value={coaThicknessMicron} onChange={e => setCoaThicknessMicron(e.target.value)} />
                  </div>
                  <div>
                    <label className="form-label">Overall Status</label>
                    <SearchableSelect className="form-control" style={{ fontWeight: '700', color: '#047857' }} value={coaOverallStatus} onChange={e => setCoaOverallStatus(e.target.value)}>
                      <option value="PASSED & APPROVED">PASSED & APPROVED</option>
                      <option value="CONFORMS TO SPECIFICATIONS">CONFORMS TO SPECIFICATIONS</option>
                      <option value="CONDITIONALLY APPROVED">CONDITIONALLY APPROVED</option>
                    </SearchableSelect>
                  </div>
                </div>
              </div>

              {/* Dynamic Laboratory Parameters Table */}
              <div style={{ border: '1px solid #cbd5e1', borderRadius: '10px', padding: '14px', marginBottom: '16px', background: '#ffffff' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                  <div style={{ fontWeight: '700', fontSize: '0.85rem', color: '#0f172a' }}>
                    🧪 Laboratory Test Parameters & Observations ({coaParameters.length} Parameters)
                  </div>
                  <button 
                    type="button" 
                    className="btn-secondary" 
                    style={{ fontSize: '0.78rem', padding: '4px 10px' }}
                    onClick={handleAddCoaParameterRow}
                  >
                    <Plus size={14} /> Add Parameter
                  </button>
                </div>

                <div style={{ overflowX: 'auto', width: '100%', maxHeight: '280px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff' }}>
                  <table className="data-table" style={{ width: '100%', minWidth: '600px', margin: 0, fontSize: '0.82rem' }}>
                    <thead>
                      <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                        <th style={{ width: '50px', padding: '8px', textAlign: 'center' }}>#</th>
                        <th style={{ width: '35%', padding: '8px 10px' }}>Parameter Name</th>
                        <th style={{ width: '15%', padding: '8px 10px' }}>Unit (UOM)</th>
                        <th style={{ width: '22%', padding: '8px 10px' }}>Standard Target</th>
                        <th style={{ width: '22%', padding: '8px 10px' }}>Measured Observation</th>
                        <th style={{ width: '6%', padding: '8px', textAlign: 'center' }}></th>
                      </tr>
                    </thead>
                    <tbody>
                      {coaParameters.map((param, idx) => (
                        <tr key={idx}>
                          <td style={{ textAlign: 'center', fontWeight: 'bold', padding: '6px' }}>{idx + 1}</td>
                          <td style={{ padding: '6px' }}>
                            <input 
                              type="text" 
                              className="form-control" 
                              style={{ padding: '5px 8px', fontSize: '0.82rem', fontWeight: '600' }}
                              value={param.parameter} 
                              onChange={e => handleUpdateCoaParameterRow(idx, 'parameter', e.target.value)} 
                              required 
                            />
                          </td>
                          <td style={{ padding: '6px' }}>
                            <input 
                              type="text" 
                              className="form-control" 
                              style={{ padding: '5px 8px', fontSize: '0.82rem' }}
                              value={param.uom} 
                              onChange={e => handleUpdateCoaParameterRow(idx, 'uom', e.target.value)} 
                            />
                          </td>
                          <td style={{ padding: '6px' }}>
                            <input 
                              type="text" 
                              className="form-control" 
                              style={{ padding: '5px 8px', fontSize: '0.82rem' }}
                              value={param.standard} 
                              onChange={e => handleUpdateCoaParameterRow(idx, 'standard', e.target.value)} 
                            />
                          </td>
                          <td style={{ padding: '6px' }}>
                            <input 
                              type="text" 
                              className="form-control" 
                              style={{ padding: '5px 8px', fontSize: '0.82rem', fontWeight: '700', color: '#047857' }}
                              value={param.observation} 
                              onChange={e => handleUpdateCoaParameterRow(idx, 'observation', e.target.value)} 
                              required 
                            />
                          </td>
                          <td style={{ textAlign: 'center', padding: '6px' }}>
                            <button 
                              type="button" 
                              onClick={() => handleRemoveCoaParameterRow(idx)}
                              style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: '2px 4px' }}
                              title="Delete Parameter"
                            >
                              <Trash2 size={15} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Remarks */}
              <div className="form-group" style={{ marginBottom: '16px' }}>
                <label className="form-label">QC Disposition Remarks</label>
                <textarea 
                  className="form-control" 
                  rows={2} 
                  value={coaRemarks} 
                  onChange={e => setCoaRemarks(e.target.value)} 
                />
              </div>

              {/* Form Buttons */}
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsCoaModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)' }}>
                  <Printer size={18} /> Save & Open Quality Report (CoA) PDF
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 3: MARK MATERIAL RETURN INWARD (FOR RETURNABLE CHALLANS)       */}
      {/* ==================================================================== */}
      {selectedDcForReturn && (
        <div className="modal-overlay" onClick={() => setSelectedDcForReturn(null)}>
          <div className="glass-card modal-content" style={{ width: '650px', maxWidth: '95vw' }} onClick={e => e.stopPropagation()}>
            <div style={{ background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)', padding: '18px 24px', margin: '-24px -24px 20px -24px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ffffff' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(255, 255, 255, 0.2)', padding: '10px', borderRadius: '10px', color: '#ffffff' }}>
                  <Truck size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Record Material Return Inward
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#fef3c7', margin: '2px 0 0 0' }}>
                    Challan #{selectedDcForReturn.challanNo} • {selectedDcForReturn.clientName || selectedDcForReturn.partyName} ({selectedDcForReturn.challanNature})
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setSelectedDcForReturn(null)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmReturnInward}>
              <div style={{ background: '#f8fafc', padding: '12px 16px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '16px', fontSize: '0.82rem' }}>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                  <div><span style={{ color: '#64748b' }}>Original Dispatched Qty:</span> <strong>{(selectedDcForReturn.items || []).reduce((s,i) => s + (parseFloat(i.quantity)||0), 0).toFixed(2)} Kg</strong></div>
                  <div><span style={{ color: '#64748b' }}>Previously Returned:</span> <strong style={{ color: '#d97706' }}>{Number(selectedDcForReturn.totalReturnedQty || 0).toFixed(2)} Kg</strong></div>
                </div>
              </div>

              <div className="form-grid" style={{ marginBottom: '16px' }}>
                <div>
                  <label className="form-label">Return Date & Time *</label>
                  <input
                    type="datetime-local"
                    className="form-control"
                    value={returnDate}
                    onChange={e => setReturnDate(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label className="form-label">Returned Quantity & Unit *</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <input
                      type="number"
                      step="any"
                      className="form-control"
                      style={{ fontWeight: '800', color: '#d97706', flex: '1' }}
                      placeholder="e.g. 500"
                      value={returnedQty}
                      onChange={e => setReturnedQty(e.target.value)}
                      required
                    />
                    <SearchableSelect
                      className="form-control"
                      style={{ padding: '6px 8px', fontSize: '0.82rem', fontWeight: '700', width: '100px' }}
                      value={returnUnit}
                      onChange={e => setReturnUnit(e.target.value)}
                    >
                      <option value="Kg">Kg</option>
                      <option value="Nos">Nos</option>
                      <option value="Rolls">Rolls</option>
                      <option value="Sets">Sets</option>
                      <option value="Mtrs">Mtrs</option>
                      <option value="Boxes">Boxes</option>
                      <option value="Pcs">Pcs</option>
                      <option value="Bags">Bags</option>
                      <option value="Ltrs">Ltrs</option>
                      <option value="Sq.Mtrs">Sq.Mtrs</option>
                      <option value="Tons">Tons</option>
                    </SearchableSelect>
                  </div>
                </div>

                <div>
                  <label className="form-label">Return Ref / Vendor DC / Invoice No</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. VEND/RET/2026/012"
                    value={returnRefDocNo}
                    onChange={e => setReturnRefDocNo(e.target.value)}
                  />
                </div>

                <div>
                  <label className="form-label">Transporter Company</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. VRL Logistics"
                    value={returnTransporter}
                    onChange={e => setReturnTransporter(e.target.value)}
                  />
                </div>

                <div>
                  <label className="form-label">Vehicle Number</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. MP-09-CD-5678"
                    value={returnVehicleNo}
                    onChange={e => setReturnVehicleNo(e.target.value)}
                  />
                </div>

                <div>
                  <label className="form-label">LR / Bilty Number</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. LR-998811"
                    value={returnLrNo}
                    onChange={e => setReturnLrNo(e.target.value)}
                  />
                </div>

                <div style={{ gridColumn: 'span 2' }}>
                  <label className="form-label">Material Inspection & Quality Condition *</label>
                  <SearchableSelect
                    className="form-control"
                    style={{ fontWeight: '700' }}
                    value={returnCondition}
                    onChange={e => setReturnCondition(e.target.value)}
                    required
                  >
                    <option value="Good Condition & Pass QC">✓ Good Condition & Pass QC Inspection</option>
                    <option value="Re-engraved / Completed Job Work">✓ Re-engraved / Completed Job Work (Ready for Use)</option>
                    <option value="Partially Processed / Pending Work">⚠ Partially Processed / Pending Further Work</option>
                    <option value="Damaged / Defective / Rejected">✗ Damaged / Defective / Rejected</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Received By (Store Incharge)</label>
                  <input
                    type="text"
                    className="form-control"
                    value={returnedBy}
                    onChange={e => setReturnedBy(e.target.value)}
                  />
                </div>

                <div style={{ display: 'flex', alignItems: 'center', marginTop: '24px' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '0.85rem', color: '#15803d' }}>
                    <input
                      type="checkbox"
                      checked={isFullyReturned}
                      onChange={e => setIsFullyReturned(e.target.checked)}
                    />
                    Mark Delivery Challan as Fully Returned
                  </label>
                </div>

                <div style={{ gridColumn: 'span 2' }}>
                  <label className="form-label">Return Inward Remarks & Notes</label>
                  <textarea
                    className="form-control"
                    rows={2}
                    placeholder="Add details about returned material condition, serial numbers, etc..."
                    value={returnNotes}
                    onChange={e => setReturnNotes(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px' }}>
                <button type="button" className="btn-secondary" onClick={() => setSelectedDcForReturn(null)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #d97706 0%, #b45309 100%)' }}>
                  <CheckCircle2 size={18} /> Confirm & Save Return Inward Entry
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 4: VIEW RETURN INWARD HISTORY LOG                              */}
      {/* ==================================================================== */}
      {viewReturnHistoryDc && (
        <div className="modal-overlay" onClick={() => setViewReturnHistoryDc(null)}>
          <div className="glass-card modal-content" style={{ width: '750px', maxWidth: '95vw' }} onClick={e => e.stopPropagation()}>
            <div style={{ background: '#0f172a', padding: '18px 24px', margin: '-24px -24px 20px -24px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ffffff' }}>
              <div>
                <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                  Material Return Inward Log History
                </h3>
                <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                  Challan #{viewReturnHistoryDc.challanNo} • {viewReturnHistoryDc.clientName || viewReturnHistoryDc.partyName}
                </p>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setViewReturnHistoryDc(null)}>
                <X size={18} />
              </button>
            </div>

            <div style={{ maxHeight: '450px', overflowY: 'auto', marginBottom: '16px' }}>
              <table className="data-table" style={{ width: '100%', fontSize: '0.82rem' }}>
                <thead>
                  <tr style={{ background: '#f8fafc', borderBottom: '2px solid #e2e8f0' }}>
                    <th style={{ padding: '8px 10px' }}>Return Date & Time</th>
                    <th style={{ padding: '8px 10px', textAlign: 'right' }}>Returned Qty</th>
                    <th style={{ padding: '8px 10px' }}>Ref / Doc #</th>
                    <th style={{ padding: '8px 10px' }}>Vehicle / Transporter</th>
                    <th style={{ padding: '8px 10px' }}>Quality Condition</th>
                    <th style={{ padding: '8px 10px' }}>Received By</th>
                  </tr>
                </thead>
                <tbody>
                  {(viewReturnHistoryDc.returnInwardHistory || []).map((ret, idx) => (
                    <tr key={ret.id || idx}>
                      <td style={{ padding: '8px 10px', color: '#64748b' }}>
                        {new Date(ret.returnDateTime || ret.timestamp).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}
                      </td>
                      <td style={{ padding: '8px 10px', textAlign: 'right', fontWeight: '800', color: '#d97706' }}>
                        {ret.returnedQty} Kg
                      </td>
                      <td style={{ padding: '8px 10px', fontWeight: '600' }}>
                        {ret.returnRefDocNo || '—'}
                      </td>
                      <td style={{ padding: '8px 10px', color: '#334155' }}>
                        {ret.returnVehicleNo ? `${ret.returnVehicleNo} (${ret.returnTransporter || 'Self'})` : (ret.returnTransporter || '—')}
                      </td>
                      <td style={{ padding: '8px 10px' }}>
                        <span style={{ fontSize: '0.74rem', fontWeight: '700', color: ret.returnCondition.includes('Pass') || ret.returnCondition.includes('Completed') ? '#15803d' : '#c2410c' }}>
                          {ret.returnCondition}
                        </span>
                      </td>
                      <td style={{ padding: '8px 10px', color: '#475569' }}>
                        {ret.returnedBy}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '16px' }}>
              <button type="button" className="btn-secondary" onClick={() => setViewReturnHistoryDc(null)}>Close History</button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 5: MATERIAL STRUCTURE TEMPLATE MANAGER DIRECTORY               */}
      {/* ==================================================================== */}
      {isTemplateManagerOpen && (
        <div className="modal-overlay" onClick={() => setIsTemplateManagerOpen(false)}>
          <div className="glass-card modal-content" style={{ width: '920px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
            <div style={{ background: '#0f172a', padding: '18px 24px', margin: '-24px -24px 20px -24px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ffffff' }}>
              <div>
                <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Sliders size={20} color="#34d399" /> Material Structure Templates Directory
                </h3>
                <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                  Manage pre-configured film structures, physical specifications, and lab test target parameters for Quality CoA generation.
                </p>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsTemplateManagerOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', background: '#f8fafc', padding: '12px 16px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
              <div style={{ fontSize: '0.82rem', color: '#475569', fontWeight: '600' }}>
                Available Templates: <strong>{coaTemplates.length}</strong> ({coaTemplates.filter(t => t.isBuiltIn).length} System Default, {coaTemplates.filter(t => !t.isBuiltIn).length} Custom)
              </div>
              <button
                type="button"
                className="btn-primary"
                onClick={handleOpenCreateTemplate}
                style={{ background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)', padding: '8px 16px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}
              >
                <Plus size={16} /> Create New Template
              </button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', paddingRight: '4px', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(400px, 1fr))', gap: '16px', marginBottom: '16px' }}>
              {coaTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  style={{
                    background: '#ffffff',
                    border: tpl.id === selectedCoaTemplateId ? '2px solid #059669' : '1px solid #cbd5e1',
                    borderRadius: '12px',
                    padding: '16px',
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: 'space-between',
                    boxShadow: '0 2px 4px rgba(0,0,0,0.04)'
                  }}
                >
                  <div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '8px', marginBottom: '8px' }}>
                      <h4 style={{ margin: 0, fontSize: '0.95rem', fontWeight: '800', color: '#0f172a', lineHeight: '1.3' }}>
                        {tpl.name}
                      </h4>
                      <span
                        style={{
                          fontSize: '0.7rem',
                          fontWeight: '800',
                          padding: '2px 8px',
                          borderRadius: '12px',
                          whiteSpace: 'nowrap',
                          background: tpl.isBuiltIn ? '#ecfdf5' : '#eff6ff',
                          color: tpl.isBuiltIn ? '#047857' : '#1d4ed8',
                          border: tpl.isBuiltIn ? '1px solid #a7f3d0' : '1px solid #bfdbfe'
                        }}
                      >
                        {tpl.isBuiltIn ? 'System Built-In' : 'Custom Template'}
                      </span>
                    </div>

                    <div style={{ fontSize: '0.8rem', color: '#475569', display: 'flex', flexDirection: 'column', gap: '4px', background: '#f8fafc', padding: '10px 12px', borderRadius: '8px', margin: '8px 0 12px 0' }}>
                      <div><strong>Film Type:</strong> {tpl.filmType || '—'}</div>
                      <div><strong>Structure Spec:</strong> {tpl.specification || '—'}</div>
                      <div><strong>Default Thickness:</strong> {tpl.thicknessMicron || '—'}</div>
                      <div style={{ fontSize: '0.75rem', color: '#059669', fontWeight: '700', marginTop: '2px' }}>
                        ✓ {tpl.parameters?.length || 0} Standard Lab Test Parameters Configured
                      </div>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px', justifyContent: 'flex-end', paddingTop: '8px', borderTop: '1px solid #f1f5f9', marginTop: 'auto' }}>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '5px 10px', fontSize: '0.78rem', background: '#f0fdf4', color: '#047857', borderColor: '#bbf7d0', fontWeight: '700' }}
                      onClick={() => {
                        handleSelectCoaTemplate(tpl.id);
                        setIsTemplateManagerOpen(false);
                        handleOpenNewCoaModal();
                      }}
                      title="Use this template for generating a new CoA"
                    >
                      Use Preset
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                      onClick={() => handleDuplicateTemplate(tpl)}
                      title="Clone / Duplicate Template"
                    >
                      <Copy size={14} /> Clone
                    </button>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                      onClick={() => handleOpenEditTemplate(tpl)}
                      title="Edit Template Properties & Parameters"
                    >
                      <Edit3 size={14} /> Edit
                    </button>
                    {!tpl.isBuiltIn && (
                      <button
                        type="button"
                        className="btn-danger"
                        style={{ padding: '5px 8px', fontSize: '0.78rem' }}
                        onClick={() => handleDeleteCoaTemplate(tpl.id)}
                        title="Delete Custom Template"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', paddingTop: '12px', borderTop: '1px solid #e2e8f0' }}>
              <button type="button" className="btn-secondary" onClick={() => setIsTemplateManagerOpen(false)}>
                Close Directory
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 6: CREATE / EDIT MATERIAL STRUCTURE TEMPLATE EDITOR            */}
      {/* ==================================================================== */}
      {isTemplateEditModalOpen && editingTemplateForm && (
        <div className="modal-overlay" onClick={() => setIsTemplateEditModalOpen(false)}>
          <div className="glass-card modal-content" style={{ width: '850px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }} onClick={e => e.stopPropagation()}>
            <div style={{ background: '#0f172a', padding: '18px 24px', margin: '-24px -24px 20px -24px', borderRadius: '16px 16px 0 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', color: '#ffffff' }}>
              <div>
                <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                  {editingTemplateForm.id ? 'Edit Material Structure Template' : 'Create New Material Structure Template'}
                </h3>
                <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                  Configure default film types, structure specifications, and standard lab test parameters.
                </p>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsTemplateEditModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveTemplateFromEditor} style={{ display: 'flex', flexDirection: 'column', flex: 1, overflow: 'hidden' }}>
              <div style={{ flex: 1, overflowY: 'auto', paddingRight: '4px', marginBottom: '16px' }}>
                <div className="form-grid" style={{ marginBottom: '16px' }}>
                  <div style={{ gridColumn: 'span 2' }}>
                    <label className="form-label">Template Name *</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. 3 Layer: PET 12µ + MetPET 12µ + Poly 50µ"
                      value={editingTemplateForm.name}
                      onChange={e => setEditingTemplateForm({ ...editingTemplateForm, name: e.target.value })}
                      required
                    />
                  </div>
                  <div>
                    <label className="form-label">Default Film Type</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. Laminated Packaging Film"
                      value={editingTemplateForm.filmType || ''}
                      onChange={e => setEditingTemplateForm({ ...editingTemplateForm, filmType: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="form-label">Default Structure Specification</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. 3 layer (12 PET + 12 MetPET + 50 Poly)"
                      value={editingTemplateForm.specification || ''}
                      onChange={e => setEditingTemplateForm({ ...editingTemplateForm, specification: e.target.value })}
                    />
                  </div>
                  <div>
                    <label className="form-label">Default Thickness (Micron)</label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. 74µ"
                      value={editingTemplateForm.thicknessMicron || ''}
                      onChange={e => setEditingTemplateForm({ ...editingTemplateForm, thicknessMicron: e.target.value })}
                    />
                  </div>
                </div>

                <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: '800', color: '#0f172a', textTransform: 'uppercase' }}>
                      Standard Laboratory Test Target Parameters ({editingTemplateForm.parameters?.length || 0})
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ fontSize: '0.78rem', padding: '4px 10px', background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', fontWeight: '700' }}
                      onClick={handleAddTemplateParam}
                    >
                      + Add Test Parameter
                    </button>
                  </div>

                  <div style={{ maxHeight: '280px', overflowY: 'auto' }}>
                    <table className="data-table" style={{ width: '100%', fontSize: '0.82rem' }}>
                      <thead>
                        <tr style={{ background: '#e2e8f0' }}>
                          <th style={{ padding: '6px 8px', width: '6%' }}>#</th>
                          <th style={{ padding: '6px 8px', width: '36%' }}>Parameter Name</th>
                          <th style={{ padding: '6px 8px', width: '22%' }}>Unit (UOM)</th>
                          <th style={{ padding: '6px 8px', width: '30%' }}>Standard Target</th>
                          <th style={{ padding: '6px 8px', textAlign: 'center', width: '6%' }}>Act</th>
                        </tr>
                      </thead>
                      <tbody>
                        {(editingTemplateForm.parameters || []).map((param, index) => (
                          <tr key={index}>
                            <td style={{ padding: '6px 8px', textAlign: 'center', fontWeight: '700', color: '#64748b' }}>
                              {index + 1}
                            </td>
                            <td style={{ padding: '6px 8px' }}>
                              <input
                                type="text"
                                className="form-control"
                                style={{ padding: '3px 6px', fontSize: '0.8rem' }}
                                value={param.parameter}
                                onChange={e => handleUpdateTemplateParam(index, 'parameter', e.target.value)}
                                placeholder="Parameter Name"
                              />
                            </td>
                            <td style={{ padding: '6px 8px' }}>
                              <input
                                type="text"
                                className="form-control"
                                style={{ padding: '3px 6px', fontSize: '0.8rem' }}
                                value={param.uom}
                                onChange={e => handleUpdateTemplateParam(index, 'uom', e.target.value)}
                                placeholder="e.g. Micron, g/m²"
                              />
                            </td>
                            <td style={{ padding: '6px 8px' }}>
                              <input
                                type="text"
                                className="form-control"
                                style={{ padding: '3px 6px', fontSize: '0.8rem' }}
                                value={param.standard}
                                onChange={e => handleUpdateTemplateParam(index, 'standard', e.target.value)}
                                placeholder="e.g. 50 ( ± 5 % )"
                              />
                            </td>
                            <td style={{ padding: '6px 8px', textAlign: 'center' }}>
                              <button
                                type="button"
                                className="btn-danger"
                                style={{ padding: '3px 6px' }}
                                onClick={() => handleRemoveTemplateParam(index)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', paddingTop: '12px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsTemplateEditModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)' }}>
                  <CheckCircle2 size={18} /> Save Template Preset
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ==================================================================== */}
      {/* MODAL 7: CREATE NEW PACKING LIST (SCALE #4 STATION)                  */}
      {/* ==================================================================== */}
      {isPackingModalOpen && (
        <div className="modal-overlay" style={{ zIndex: 2100 }}>
          <div className="glass-card modal-content" style={{ width: pktConsumptions.length ? '920px' : '680px', maxWidth: '95vw' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Package style={{ color: '#059669' }} /> Create New Packing List (Scale #4 Station)
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Weigh finished goods rolls on Scale #4 and generate total net & gross weights per job for Delivery Challan.
                </p>
              </div>
              <button type="button" className="btn-secondary" style={{ padding: '4px 10px', fontSize: '0.8rem' }} onClick={() => setIsPackingModalOpen(false)}>
                ✕ Close
              </button>
            </div>

            <form onSubmit={handleSavePackingListSubmit}>
              {pktConsumptions.length > 0 && (
                <div style={{ marginBottom: '14px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#0f172a', marginBottom: '6px' }}>
                    FG consumed into this packing list · {packingListStatus({ packingStatus: pktPackingStatus })}
                  </div>
                  {pktConsumptions.map((row) => (
                    <div key={row.id} style={{ fontSize: '0.78rem', color: '#334155', padding: '2px 0' }}>
                      <strong style={{ fontFamily: 'monospace' }}>{row.barcode || row.id}</strong>
                      {' · '}{row.jobName || '—'}
                      {' · '}{Number(row.consumedKg || 0).toFixed(2)} kg
                      {' · '}{row.consumedBy || row.operatorName || '—'}
                      {' · '}{row.consumedAt ? formatPlantDateTime(row.consumedAt) : '—'}
                    </div>
                  ))}
                  {isAdmin && (() => {
                    const live = gainLossForShipment({ dispatchConsumptions: pktConsumptions }, pktRollsList);
                    return (
                      <div data-testid="dispatch-gain-loss-live" style={{ marginTop: '8px', background: '#fff7ed', border: '1px solid #fdba74', borderRadius: '8px', padding: '8px 10px', fontWeight: 800, color: '#9a3412' }}>
                        Packed net {live.packedNetKg.toFixed(2)} kg · FG consumed {live.consumedKg.toFixed(2)} kg · Difference {formatGainLossKg(live.differenceKg)} ({formatGainLossPct(live.differencePct)})
                      </div>
                    );
                  })()}
                </div>
              )}
              <div className="form-grid">

                <div className="form-group">
                  <label htmlFor="packing-list-number">Packing List ID (Automated) *</label>
                  <input
                    id="packing-list-number"
                    data-testid="packing-list-number"
                    type="text"
                    className="form-control"
                    value={pktInternalId ? pktDispatchId : ''}
                    placeholder={pktInternalId ? '' : 'Issued when you save'}
                    readOnly
                    aria-readonly="true"
                    style={{ fontWeight: '800', color: '#2563eb' }}
                  />
                </div>

                <div className="form-group">
                  <label>Invoice Number</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. INV-2026-001" 
                    value={pktInvoiceNo} 
                    onChange={e => setPktInvoiceNo(e.target.value)} 
                  />
                </div>

                <div className="form-group" style={{ gridColumn: 'span 2' }}>
                  <label>Select Production Job *</label>
                  <SearchableSelect 
                    className="form-control"
                    value={pktOrderId}
                    onChange={e => {
                      const chosenId = e.target.value;
                      setPktOrderId(chosenId);
                      const matchedOrder = (orders || []).find(o => String(o.id) === String(chosenId)) || null;
                      setPktJobName(matchedOrder?.jobName || '');
                      if (matchedOrder) {
                        setPktClientName(matchedOrder.clientName || matchedOrder.customerName || '');
                        if (matchedOrder.poNo) setPktPoNo(matchedOrder.poNo);
                      }
                    }}
                    placeholder="-- Search or Select Production Job --"
                    required
                  >
                    <option value="" disabled>-- Select Production Job --</option>
                    {(orders || []).map(o => (
                      <option key={o.id} value={o.id}>
                        {o.jobName} ({o.clientName || 'Direct'}) — {o.id} — {Number(o.orderQtyKg || 0).toLocaleString()} kg [{o.status || 'Pending'}]
                      </option>
                    ))}
                  </SearchableSelect>
                </div>

                <div className="form-group">
                  <label>Client Name *</label>
                  <input type="text" className="form-control" required value={pktClientName} onChange={e => setPktClientName(e.target.value)} />
                </div>

                <div className="form-group" ref={pktVehicleRef}>
                  <label htmlFor="packing-vehicle-number">Vehicle Number *</label>
                  <input
                    id="packing-vehicle-number"
                    data-testid="packing-vehicle-number"
                    type="text"
                    className="form-control"
                    value={pktVehicleNo}
                    aria-required="true"
                    aria-invalid={pktVehicleError ? 'true' : 'false'}
                    aria-describedby={pktVehicleError ? 'packing-vehicle-error' : undefined}
                    onChange={e => {
                      const next = e.target.value;
                      setPktVehicleNo(next);
                      if (pktVehicleError) setPktVehicleError(vehicleNumberError(next));
                    }}
                    placeholder="e.g. MP-09-AB-1234"
                    style={pktVehicleError ? { borderColor: '#dc2626' } : undefined}
                  />
                  {pktVehicleError ? (
                    <p id="packing-vehicle-error" className="field-inline-error" role="alert" data-testid="packing-vehicle-error">{pktVehicleError}</p>
                  ) : null}
                </div>

                <div className="form-group">
                  <label>Transporter Name</label>
                  <input type="text" className="form-control" value={pktTransporterName} onChange={e => setPktTransporterName(e.target.value)} />
                </div>

                <div className="form-group">
                  <label>Lorry Receipt (LR) #</label>
                  <input type="text" className="form-control" value={pktLrNo} onChange={e => setPktLrNo(e.target.value)} />
                </div>

                <div className="form-group">
                  <label>Select Unit of Measurement (UoM) *</label>
                  <SearchableSelect 
                    className="form-control"
                    value={pktUom}
                    onChange={e => setPktUom(e.target.value)}
                    style={{ fontWeight: '700', color: '#047857' }}
                  >
                    <option value="Kg">Kg (Kilograms)</option>
                    <option value="Pcs">Pcs (Pieces)</option>
                    <option value="Boxes">Boxes (Cartons)</option>
                    <option value="Rolls">Rolls (Reels)</option>
                    <option value="Bundles">Bundles</option>
                    <option value="Meters">Meters</option>
                  </SearchableSelect>
                </div>

                <div className="form-group">
                  <label>Core / Pkg Weight (Tare Wt in Kg) *</label>
                  <input 
                    type="number" 
                    step="0.01" 
                    className="form-control" 
                    value={pktCoreWeight} 
                    onChange={e => setPktCoreWeight(parseFloat(e.target.value) || 0)} 
                    placeholder="Core or Box Tare Weight"
                  />
                </div>

                <div className="form-group">
                  <label>
                    {isKgUnit(pktUom) ? 'Gross Weight (Scale Reading in Kg) *' : `Net Qty / Weight (${pktUom}) *`}
                  </label>
                  <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      className="form-control"
                      value={pendingPackingWeight.source === 'scale' ? pendingPackingWeight.grossKg : (scaleFollowKg ?? currentPktNetWeight)}
                      onChange={e => {
                        if (pendingPackingWeight.source === 'scale') return;
                        setCurrentPktNetWeight(parseFloat(e.target.value) || 0);
                      }}
                      readOnly={pendingPackingWeight.source === 'scale'}
                      title={pendingPackingWeight.source === 'scale' ? 'Live gross weight from the connected scale' : 'Type the gross weight from the scale when offline'}
                    />
                    <WeighingScaleCaptureButton
                      onCaptureWeight={(w) => setCurrentPktNetWeight(Number(w) || 0)}
                      label="Scale #4"
                    />
                  </div>
                  {isKgUnit(pktUom) && (
                    <div style={{ fontSize: '0.75rem', color: '#047857', fontWeight: '700', marginTop: '4px' }}>
                      Calculated Net Weight: {pendingPackingWeight.netKg} Kg (Gross {pendingPackingWeight.grossKg} - Core {pendingPackingWeight.tareKg} kg)
                    </div>
                  )}
                </div>

                {selectedFgRollForWeighing && (
                  <div style={{ gridColumn: 'span 2', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '8px 12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                    <div style={{ fontSize: '0.8rem', color: '#1e40af', fontWeight: '700' }}>
                      ⚖️ Loaded FG Roll for Weighing: <span style={{ fontFamily: 'monospace' }}>{selectedFgRollForWeighing.sfgBatchCode}</span> ({Number(selectedFgRollForWeighing.availableKg).toFixed(1)} kg available in FG Store)
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ fontSize: '0.72rem', padding: '2px 8px' }}
                      onClick={() => setSelectedFgRollForWeighing(null)}
                    >
                      ✕ Clear Loaded FG
                    </button>
                  </div>
                )}
              </div>

              {/* Finished Goods Ready For Dispatch Section */}
              {availableFgGoodsForJob.length > 0 && (
                <div style={{ marginTop: '16px', background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '12px' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px', flexWrap: 'wrap', gap: '8px' }}>
                    <div>
                      <div style={{ fontWeight: '800', color: '#166534', fontSize: '0.88rem', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <span>🏷️</span> Available Finished Goods (FG) in Store Ready for Dispatch ({availableFgGoodsForJob.length} lots/rolls, {availableFgGoodsForJob.reduce((s, f) => s + (Number(f.availableKg) || 0), 0).toFixed(1)} kg)
                      </div>
                      <div style={{ fontSize: '0.74rem', color: '#15803d' }}>
                        Derived directly from Slitting / Pouching. Weigh individually on Scale #4 or add to Packing List:
                      </div>
                    </div>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ fontSize: '0.74rem', padding: '4px 10px', background: '#059669', color: '#fff', borderColor: '#047857', fontWeight: '800' }}
                      onClick={handleAddAllAvailableFgToPackingList}
                    >
                      + Add All Available FG ({availableFgGoodsForJob.length})
                    </button>
                  </div>
                  <div style={{ maxHeight: '160px', overflowY: 'auto' }}>
                    <table className="data-table" style={{ fontSize: '0.75rem', background: '#ffffff', margin: 0 }}>
                      <thead>
                        <tr style={{ background: '#f8fafc' }}>
                          <th>FG Barcode</th>
                          <th>Type / Stage</th>
                          <th>Location</th>
                          <th style={{ textAlign: 'right' }}>Available (kg)</th>
                          <th style={{ textAlign: 'center' }}>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {availableFgGoodsForJob.map((fg, idx) => {
                          const isAdded = pktRollsList.some(r => (r.sourceFgBarcode && r.sourceFgBarcode === fg.sfgBatchCode) || r.barcodeId === fg.sfgBatchCode);
                          const isLoaded = selectedFgRollForWeighing && (selectedFgRollForWeighing.id === fg.id || selectedFgRollForWeighing.sfgBatchCode === fg.sfgBatchCode);
                          return (
                            <tr key={idx} style={{ background: isLoaded ? '#eff6ff' : 'transparent' }}>
                              <td style={{ fontFamily: 'monospace', fontWeight: '800', color: '#0369a1' }}>{fg.sfgBatchCode}</td>
                              <td>{fg.sfgType || 'Finished Goods'} {fg.pouchCount ? `(${fg.pouchCount.toLocaleString()} pcs)` : ''}</td>
                              <td><span style={{ fontSize: '0.7rem', padding: '2px 6px', borderRadius: '4px', background: '#f1f5f9', color: '#475569' }}>{fg.storageBay || 'FG Warehouse'}</span></td>
                              <td style={{ textAlign: 'right', fontWeight: '800', color: '#15803d' }}>{Number(fg.availableKg).toFixed(1)} kg</td>
                              <td style={{ textAlign: 'center' }}>
                                {isAdded ? (
                                  <span style={{ color: '#059669', fontWeight: '800', fontSize: '0.72rem' }}>✓ Added</span>
                                ) : (
                                  <div style={{ display: 'inline-flex', gap: '4px' }}>
                                    <button
                                      type="button"
                                      className="btn-secondary"
                                      style={{ fontSize: '0.7rem', padding: '2px 6px', background: isLoaded ? '#3b82f6' : '#ffffff', color: isLoaded ? '#fff' : '#1e293b' }}
                                      onClick={() => handleLoadFgToScale4(fg)}
                                      title="Load into Scale #4 to verify/capture weight"
                                    >
                                      ⚖️ Weigh
                                    </button>
                                    <button
                                      type="button"
                                      className="btn-secondary"
                                      style={{ fontSize: '0.7rem', padding: '2px 6px', background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', fontWeight: '700' }}
                                      onClick={() => handleAddRollToPackingList(fg)}
                                      title="Add this FG directly to packing list"
                                    >
                                      + Add
                                    </button>
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Scanned Packing List Rolls Table */}
              <div style={{ marginTop: '16px', borderTop: '1px solid var(--border-color)', paddingTop: '12px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: '700' }}>Itemized Rolls / Boxes ({pktRollsList.length})</h4>
                  <button
                    type="button"
                    className="btn-secondary"
                    style={{ fontSize: '0.75rem', padding: '5px 12px', background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0', fontWeight: '800' }}
                    onClick={() => handleAddRollToPackingList()}
                  >
                    + Add Roll / Box ({pendingPackingWeight.netKg.toFixed(2)} {pktUom} Net / {pendingPackingWeight.grossKg.toFixed(2)} Kg Gross)
                  </button>
                </div>

                {pktRollsList.length === 0 ? (
                  <div style={{ padding: '16px', background: '#f8fafc', borderRadius: '8px', textAlign: 'center', fontSize: '0.82rem', color: '#64748b' }}>
                    Click "+ Add Roll / Box" to record weights. As soon as a roll/box is added, a 2×4 Sticker with QR Code will open immediately for printing!
                  </div>
                ) : (
                  <table className="data-table" style={{ fontSize: '0.8rem' }}>
                    <thead>
                      <tr>
                        <th>#</th>
                        <th>Barcode ID</th>
                        <th>Substrate Spec</th>
                        <th style={{ textAlign: 'center' }}>Core/Pkg Wt (Tare)</th>
                        <th style={{ textAlign: 'right' }}>Gross Wt (kg)</th>
                        <th style={{ textAlign: 'right' }}>Net Qty / Wt ({pktUom})</th>
                        <th style={{ textAlign: 'center' }}>Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {pktRollsList.map((r, i) => (
                        <tr key={i}>
                          <td style={{ fontWeight: '700' }}>{displayRollNumber(i)}</td>
                          <td style={{ fontFamily: 'monospace', color: '#2563eb' }}>{r.barcodeId}</td>
                          <td>{substrateForPrint(r, {
                            jobMasters,
                            jobName: r.jobName || pktJobName,
                            order: matchPackingOrder(orders, { orderId: r.orderId || pktOrderId, jobName: r.jobName || pktJobName }),
                          })}</td>
                          <td style={{ textAlign: 'center' }}>
                            <input
                              type="number"
                              min="0"
                              step="0.01"
                              data-testid={`packing-tare-${i}`}
                              aria-label={`Core or package tare for roll ${displayRollNumber(i)}`}
                              value={r.tareWeightKg !== undefined && r.tareWeightKg !== null ? r.tareWeightKg : (r.coreWeightKg ?? 0)}
                              onChange={(event) => {
                                const next = rollWithTare(r, event.target.value);
                                setPktRollsList((rows) => rows.map((row, index) => (index === i ? next : row)));
                              }}
                              style={{ width: '88px', textAlign: 'right', fontWeight: 700 }}
                            />
                          </td>
                          <td style={{ fontWeight: '700', color: '#1e293b', textAlign: 'right' }}>{Number(r.grossWeightKg).toFixed(2)} kg</td>
                          <td style={{ fontWeight: '700', color: '#047857', textAlign: 'right' }}>{Number(r.netWeightKg).toFixed(2)} {r.unit || pktUom}</td>
                          <td style={{ display: 'flex', gap: '6px', justifyContent: 'center' }}>
                            <button
                              type="button"
                              className="btn-secondary"
                              style={{ padding: '3px 8px', fontSize: '0.72rem', display: 'flex', alignItems: 'center', gap: '4px', background: '#f0fdf4', color: '#15803d', borderColor: '#bbf7d0', fontWeight: '700' }}
                              onClick={() => setSelectedRollForBarcodeModal(r)}
                              title="Print 2x4 Thermal Sticker"
                            >
                              <Printer size={12} /> Sticker (2x4)
                            </button>
                            <button
                              type="button"
                              className="icon-btn-danger"
                              onClick={() => setPktRollsList(pktRollsList.filter((_, idx) => idx !== i))}
                            >
                              <Trash2 size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '20px', flexWrap: 'wrap', gap: '12px', borderTop: '1px solid #e2e8f0', paddingTop: '16px' }}>
                <label htmlFor="pktHideBranding" style={{ fontSize: '0.78rem', fontWeight: '600', color: '#475569', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px', margin: 0 }}>
                  <input 
                    type="checkbox" 
                    id="pktHideBranding"
                    checked={pktHideBranding} 
                    onChange={e => setPktHideBranding(e.target.checked)} 
                    style={{ width: '15px', height: '15px', accentColor: '#059669', cursor: 'pointer' }}
                  />
                  <span>Hide Factory Branding & GSTIN on Barcode Stickers (for 3rd Party / White-Label Shipments)</span>
                </label>

                <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
                  <button type="button" className="btn-secondary" onClick={() => setIsPackingModalOpen(false)}>
                    Cancel
                  </button>
                  {pktConsumptions.length > 0 ? (
                    <>
                      <button type="submit" data-finalise="false" className="btn-secondary" style={{ fontWeight: 700 }}>
                        Save packages
                      </button>
                      <button type="submit" data-finalise="true" className="btn-primary" style={{ background: '#059669', borderColor: '#059669' }}>
                        <Printer size={16} /> Finalise packing list
                      </button>
                    </>
                  ) : (
                    <button type="submit" className="btn-primary" style={{ background: '#059669', borderColor: '#059669' }}>
                      <Printer size={16} /> Save Packing List & Preview PDF
                    </button>
                  )}
                </div>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 8: PACKING LIST PDF PREVIEW */}
      {selectedDispatchForPackingList && (
        <DispatchPackingListPDF
          shipment={selectedDispatchForPackingList}
          clients={clients}
          orders={orders}
          jobMasters={jobMasters}
          onClose={() => setSelectedDispatchForPackingList(null)}
        />
      )}

      {/* MODAL 9: ROLL BARCODE TAG PRINTER */}
      {selectedRollForBarcodeModal && (
        <BarcodePrinterModal 
          roll={selectedRollForBarcodeModal} 
          autoPrint={true}
          onRecordNext={() => {
            setSelectedRollForBarcodeModal(null);
            const status = weighingScaleService.getStatus();
            if (!(status.isConnected && isKgUnit(pktUom))) {
              setCurrentPktNetWeight(0);
            }
          }}
          onClose={() => setSelectedRollForBarcodeModal(null)} 
        />
      )}

      {/* MODAL 10: CONFIRMATION POP-UP BEFORE GENERATION */}
      {pendingDocConfirmation && (
        <div data-modal-root="" data-modal-backdrop="" style={{
          position: 'fixed',
          top: 0,
          left: 0,
          right: 0,
          bottom: 0,
          backgroundColor: 'rgba(15, 23, 42, 0.75)',
          backdropFilter: 'blur(4px)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          zIndex: 9999,
          padding: '20px'
        }}>
          <div style={{
            backgroundColor: '#ffffff',
            borderRadius: '16px',
            maxWidth: '750px',
            width: '100%',
            maxHeight: '90vh',
            overflowY: 'auto',
            boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.25)',
            border: '1px solid #e2e8f0',
            display: 'flex',
            flexDirection: 'column'
          }}>
            {/* Modal Header */}
            <div style={{
              background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)',
              color: '#ffffff',
              padding: '20px 24px',
              borderTopLeftRadius: '16px',
              borderTopRightRadius: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between'
            }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: '#3b82f620', padding: '10px', borderRadius: '10px', border: '1px solid #3b82f640' }}>
                  <FileCheck size={24} style={{ color: '#38bdf8' }} />
                </div>
                <div>
                  <div style={{ fontSize: '0.75rem', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.05em', color: '#94a3b8' }}>
                    Document Generation Verification
                  </div>
                  <h3 style={{ margin: 0, fontSize: '1.25rem', fontWeight: '700', color: '#ffffff' }}>
                    Confirm {pendingDocConfirmation.docType}
                  </h3>
                </div>
              </div>
              <div style={{
                background: '#047857',
                color: '#ffffff',
                padding: '4px 12px',
                borderRadius: '9999px',
                fontSize: '0.8rem',
                fontWeight: '700'
              }}>
                {pendingDocConfirmation.docNo}
              </div>
            </div>

            {/* Modal Body */}
            <div style={{ padding: '24px', flex: 1 }}>
              <p style={{ margin: '0 0 16px 0', fontSize: '0.9rem', color: '#475569', lineHeight: '1.5' }}>
                Please review the document details below. Accepting will store all details cleanly in the database and generate the official PDF report.
              </p>

              {/* Primary Summary Grid */}
              <div style={{
                background: '#f8fafc',
                borderRadius: '12px',
                padding: '16px 20px',
                border: '1px solid #e2e8f0',
                marginBottom: '20px',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: '14px'
              }}>
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>Customer / Party Name</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: '700', color: '#0f172a', marginTop: '2px' }}>{pendingDocConfirmation.partyName || 'N/A'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>Invoice Number</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: '700', color: '#0f172a', marginTop: '2px' }}>{pendingDocConfirmation.invoiceNo || 'N/A'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>Document Date</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: '700', color: '#0f172a', marginTop: '2px' }}>{pendingDocConfirmation.dateStr || 'N/A'}</div>
                </div>
                <div>
                  <div style={{ fontSize: '0.72rem', fontWeight: '600', color: '#64748b', textTransform: 'uppercase' }}>Job Name</div>
                  <div style={{ fontSize: '0.95rem', fontWeight: '700', color: '#0f172a', marginTop: '2px' }}>{pendingDocConfirmation.jobName || 'N/A'}</div>
                </div>
              </div>

              {/* Additional Details Grid */}
              {pendingDocConfirmation.summaryFields && pendingDocConfirmation.summaryFields.length > 0 && (
                <div style={{
                  background: '#ffffff',
                  borderRadius: '10px',
                  border: '1px solid #cbd5e1',
                  padding: '14px 16px',
                  marginBottom: '20px',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
                  gap: '12px'
                }}>
                  {pendingDocConfirmation.summaryFields.map((f, i) => (
                    <div key={i}>
                      <div style={{ fontSize: '0.7rem', fontWeight: '600', color: '#64748b' }}>{f.label}</div>
                      <div style={{ fontSize: '0.88rem', fontWeight: '700', color: '#1e293b', marginTop: '1px' }}>{f.value}</div>
                    </div>
                  ))}
                </div>
              )}

              {/* Items Summary Table */}
              {pendingDocConfirmation.items && pendingDocConfirmation.items.length > 0 && (
                <div style={{ marginBottom: '20px' }}>
                  <h4 style={{ margin: '0 0 8px 0', fontSize: '0.85rem', fontWeight: '700', color: '#334155', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                    Included Items / Parameters ({pendingDocConfirmation.items.length})
                  </h4>
                  <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                      <thead>
                        <tr style={{ background: '#f1f5f9', color: '#475569', textAlign: 'left' }}>
                          <th style={{ padding: '8px 12px', borderBottom: '1px solid #e2e8f0' }}>Description / Item</th>
                          <th style={{ padding: '8px 12px', borderBottom: '1px solid #e2e8f0' }}>Qty / Spec</th>
                          <th style={{ padding: '8px 12px', borderBottom: '1px solid #e2e8f0' }}>Net Weight / Standard</th>
                          <th style={{ padding: '8px 12px', borderBottom: '1px solid #e2e8f0', textAlign: 'right' }}>Total / Observation</th>
                        </tr>
                      </thead>
                      <tbody>
                        {pendingDocConfirmation.items.map((row, idx) => (
                          <tr key={idx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                            <td style={{ padding: '8px 12px', fontWeight: '600', color: '#1e293b' }}>{row.col1}</td>
                            <td style={{ padding: '8px 12px', color: '#475569' }}>{row.col2}</td>
                            <td style={{ padding: '8px 12px', color: '#475569' }}>{row.col3}</td>
                            <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '700', color: '#047857' }}>{row.col4}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>

            {/* Modal Footer */}
            <div style={{
              padding: '16px 24px',
              background: '#f8fafc',
              borderTop: '1px solid #e2e8f0',
              borderBottomLeftRadius: '16px',
              borderBottomRightRadius: '16px',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'flex-end',
              gap: '12px'
            }}>
              <button
                type="button"
                data-modal-dismiss=""
                onClick={() => {
                  if (typeof pendingDocConfirmation?.onDismiss === 'function') pendingDocConfirmation.onDismiss();
                  else setPendingDocConfirmation(null);
                }}
                style={{
                  padding: '10px 20px',
                  borderRadius: '8px',
                  border: '1px solid #cbd5e1',
                  background: '#ffffff',
                  color: '#475569',
                  fontWeight: '600',
                  fontSize: '0.88rem',
                  cursor: 'pointer'
                }}
              >
                ← Edit & Review Details
              </button>
              <button
                type="button"
                onClick={() => {
                  if (pendingDocConfirmation && pendingDocConfirmation.onConfirm) {
                    pendingDocConfirmation.onConfirm();
                  }
                }}
                style={{
                  padding: '10px 24px',
                  borderRadius: '8px',
                  border: 'none',
                  background: 'linear-gradient(135deg, #059669 0%, #047857 100%)',
                  color: '#ffffff',
                  fontWeight: '700',
                  fontSize: '0.88rem',
                  cursor: 'pointer',
                  boxShadow: '0 4px 12px rgba(5, 150, 105, 0.25)',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '8px'
                }}
              >
                <CheckCircle2 size={18} /> Confirm & Save to Database
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
