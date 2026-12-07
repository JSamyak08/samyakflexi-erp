import React, { useState, useEffect, useMemo } from 'react';
import SearchableSelect from './SearchableSelect';
import { 
  ShoppingBag, 
  Layers, 
  AlertTriangle, 
  CheckCircle2, 
  FileText, 
  Search, 
  ChevronDown, 
  ChevronRight, 
  Building2, 
  Plus,
  PauseCircle,
  PlayCircle,
  Trash2,
  Clock,
  PackageCheck,
  PackageX,
  Filter,
  CheckSquare,
  Square,
  Box,
  ArrowUpRight,
  Pencil,
  Download
} from 'lucide-react';
import PurchaseOrderPDF from './PurchaseOrderPDF';
import TablePagination, { usePagination } from './TablePagination';
import { pushSlugState } from '../utils/slugRouter';
import { loggedInActorLabel } from '../utils/recordedPerson';
import { 
  calculateJobRawMaterials, 
  parseStructureLayers,
  isOrderOverdue, 
  isOrderNearingDeadline, 
  getOrderStatusInfo,
  getOrderStageInfo,
  getOrderMaterialRequirements as getOrderMaterialRequirementsFromStore,
  calculateOrderStockReservations,
  presentRequirementStock,
  requirementStockKey,
  isSupersededMaterialLine
} from '../factoryStore';
import { readyForDispatchLots, isAdminRole } from '../utils/orderAutoClose';
import { anyAssignedRole } from '../assignedRoles';
import { receiptKg } from '../services/grnLifecycle';
import { planPrintedSfgAllocation } from '../utils/printedSfgReuse';
import { DEFAULT_EXTRA_PRINT_PERCENT, normalizeExtraPrintPercent, planOrderExtraPrint } from '../utils/extraPrintRule';
import PrintedSfgAllocationPanel from './PrintedSfgAllocationPanel';
import { ExtraPrintIncludedNote } from './ExtraPrintRuleNote';
import OrderDeadlineReminder from './OrderDeadlineReminder';
import DeadlineReminderBanner from './DeadlineReminderBanner';
import PrintingDeadlineSummaryCard from './PrintingDeadlineSummaryCard';
import { canManageOrderDeadline, printingDeadlineReminderRows } from '../utils/orderDeadlineReminder';
import { downloadOrderCsvReport, filterOrdersLikeManagement } from '../utils/orderCsvReport';
import { saveOrderToSupabase, savePurchaseOrderToSupabase, createConsolidatedPoWithIndentInSupabase, fetchClients, getCachedOrderConfirmations, saveOrderConfirmationAmendment, loadDeletedBarcodes } from '../services/supabaseDataService';
import { getNextDocRefNumber } from '../services/settingsService';
import { buildConsolidatedIndent, createConsolidatedPoWithIndentTransactional, indiaTodayIso } from '../utils/materialIndents';

function purchaseCategoryForRequirement(requirement) {
  const filmType = String(requirement?.filmType || '');
  if (/ink/i.test(filmType)) return 'Printing Inks';
  if (/adhesive/i.test(filmType)) return 'Adhesives & Hardener';
  return 'Film Substrates';
}

export default function OrderManagement({ 
  urlParams = {},
  orders = [], 
  clients = [],
  vendors = [], 
  inventory = [],
  grns = [],
  purchaseOrders = [],
  onSavePurchaseOrder,
  onSaveConsolidatedPoWithIndent,
  jobMasters = [],
  cylinders = [],
  currentUser,
  productionRecords = [],
  sfgGoods = [],
  deliveryChallans = [],
  dispatchShipments = [],
  onUpdateOrder, 
  onDeleteOrder,
  onUpdateCylinder,
  onAddGRN,
  onNavigateToPunching,
  onNavigateToProductionRecords,
  orderCloseSettings = { enabled: true, tolerancePct: 10 },
  onSaveOrderCloseSettings,
  onManualCloseOrder,
  onManualReopenOrder,
  canPlanPrinting = false,
  onPlanPrinting,
  onOrderDeadlineSaved,
  printingLeadDays = 3,
  reminderContext = {},
  printingDeadlineSummary = null,
  inventoryRolls = [],
  storeIssueTransactions = [],
  extraPrintPercent = DEFAULT_EXTRA_PRINT_PERCENT,
  stockReservationEnabled = false,
}) {
  // Helper: derive substrate structure (preserves locked order structure for punched orders)
  const getSubstrateStructure = (order) => {
    if (order?.isCylinderOrder || order?.orderType === 'Rotogravure Cylinder' || order?.materialFormat === 'Rotogravure Cylinder') {
      return order.cylinderDetails?.description || order.structure || 'Rotogravure Cylinder Set';
    }

    // 1. Order's explicitly locked structure/layers (from order creation or manual order edit)
    if (order?.structure && order.structure !== 'PET / PE' && order.structure !== '—') {
      return order.structure;
    }
    if (order?.jobDetails?.structure && order.jobDetails.structure !== 'PET / PE' && order.jobDetails.structure !== '—') {
      return order.jobDetails.structure;
    }
    if (Array.isArray(order?.layers) && order.layers.length > 0) {
      return order.layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
    }
    if (Array.isArray(order?.jobDetails?.layers) && order.jobDetails.layers.length > 0) {
      return order.jobDetails.layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
    }

    // 2. Fallback: Job Master (for new or unassigned orders)
    const jm = jobMasters.find(j =>
      (order?.jobMasterId && (j.id === order.jobMasterId || j.jobMasterId === order.jobMasterId)) ||
      ((j.jobName || '').toLowerCase().trim() === (order?.jobName || '').toLowerCase().trim())
    );
    if (jm && jm.structure && jm.structure !== 'PET / PE' && jm.structure !== '—') {
      return jm.structure;
    }
    if (jm && jm.layers && jm.layers.length > 0) {
      return jm.layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
    }

    const fallback = order?.structure || jm?.structure;
    if (!fallback || fallback === '—' || fallback === 'PET / PE') return 'Not recorded';
    return fallback;
  };

  // Helper: derive Material Form (Reel Form, Pouching Form, or Rotogravure Cylinder)
  const getMaterialForm = (order) => {
    if (!order) return 'Reel Form';
    if (order.isCylinderOrder || order.orderType === 'Rotogravure Cylinder' || order.materialFormat === 'Rotogravure Cylinder') {
      return 'Rotogravure Cylinder';
    }

    // 1. Primary: Linked Job Master from Job Master Directory
    const jm = jobMasters.find(j =>
      (order.jobMasterId && (j.id === order.jobMasterId || j.jobMasterId === order.jobMasterId)) ||
      ((j.jobName || '').toLowerCase().trim() === (order?.jobName || '').toLowerCase().trim())
    );
    if (jm) {
      const jmType = jm.materialForm || jm.orderType || jm.materialFormat || jm.supplyFormat;
      if (jmType) {
        const s = String(jmType).trim().toLowerCase();
        if (s.includes('pouch') || s.includes('bag') || s.includes('sachet')) return 'Pouching Form';
        if (s.includes('reel') || s.includes('roll')) return 'Reel Form';
      }
      // Check process routing in Job Master: if it has steps, inspect operations
      const routing = jm.processRouting || jm.routingSteps;
      if (Array.isArray(routing) && routing.length > 0) {
        const hasPouch = routing.some(s => (s.operation || '').toLowerCase().includes('pouch'));
        return hasPouch ? 'Pouching Form' : 'Reel Form';
      }
      // Check explicit pouchType if defined and not N/A
      if (jm.pouchType && String(jm.pouchType).toLowerCase() !== 'none' && String(jm.pouchType).toLowerCase() !== 'n/a') {
        return 'Pouching Form';
      }
    }

    // 2. Order's job details / attributes
    const rawType = order.orderType || order.materialFormat || order.materialForm || order.jobDetails?.orderType || order.jobDetails?.materialFormat || order.supplyFormat || order.calculationDetails?.orderType;
    if (rawType) {
      const s = String(rawType).trim().toLowerCase();
      if (s === 'pouching' || s === 'pouch' || s.includes('pouch')) return 'Pouching Form';
      if (s === 'reel' || s === 'roll' || s.includes('reel') || s.includes('roll')) return 'Reel Form';
    }

    // 3. Fallback: Check keywords in Job Title / Product Name
    const jn = (order?.jobName || '').toLowerCase();
    if (jn.includes('pouch') || jn.includes('bag') || jn.includes('zipper') || jn.includes('standup') || jn.includes('sachet') || jn.includes('center seal') || jn.includes('three side')) {
      return 'Pouching Form';
    }

    return 'Reel Form';
  };

  const [allocationDrafts, setAllocationDrafts] = useState({});

  const choiceForOrder = (order) => {
    const draft = allocationDrafts[order?.id];
    if (draft) return { mode: draft.mode || 'all', kg: draft.kg, explicit: true };
    if (order?.printedSfgUse) return { mode: order.printedSfgUse.mode, kg: order.printedSfgUse.allocatedKg, explicit: false };
    return { mode: 'all', explicit: true };
  };

  const baseRequirementsFor = (order) => {
    const stored = getOrderMaterialRequirementsFromStore(order, jobMasters);
    const saved = order?.printedSfgUse;
    if (!saved?.printLineId || saved.baseQtyKg === undefined || saved.baseQtyKg === null) return stored;
    return stored.map((req) => (req.id === saved.printLineId ? { ...req, qtyKg: Number(saved.baseQtyKg) || 0 } : req));
  };

  const materialPlanFor = (order) => planOrderExtraPrint({
    order,
    orders,
    sfgGoods,
    jobMasters,
    percent: extraPrintPercent,
    requirements: baseRequirementsFor(order),
    choice: choiceForOrder(order)
  });

  // Requirements shown for PO release. A printed SFG balance reduces the print film,
  // then the extra print target is the substrate quantity for that film.
  const getOrderMaterialRequirements = (order) => materialPlanFor(order).requirements;

  const reservePrintedSfg = async (order, choice) => {
    const plan = planPrintedSfgAllocation({
      order: { ...order, printedSfgUse: null },
      orders,
      sfgGoods,
      requirements: baseRequirementsFor(order),
      choice: { mode: choice?.mode || 'all', kg: choice?.kg, explicit: true }
    });
    const updated = {
      ...order,
      materialRequirements: plan.requirements,
      rawMaterialRequirements: plan.requirements,
      printedSfgUse: plan.use
    };
    if (onUpdateOrder) await onUpdateOrder(updated);
    else await saveOrderToSupabase(updated);
    setAllocationDrafts((prev) => {
      const next = { ...prev };
      delete next[order.id];
      return next;
    });
  };

  // Handler to edit Raw Material Size Width, Micron, Quantity or Preferred Vendor for any itemized requirement
  const handleUpdateReqField = async (orderId, reqId, field, value) => {
    const ord = orders.find(o => o.id === orderId);
    if (!ord) return;

    const preview = materialPlanFor(ord);
    const percent = normalizeExtraPrintPercent(extraPrintPercent);
    const factor = 1 + percent / 100;
    const typedNumber = parseFloat(value);
    const afterSfg = field === 'qtyKg' && preview.printLineId === reqId && factor > 0 && Number.isFinite(typedNumber)
      ? typedNumber / factor
      : typedNumber;
    const typedValue = field === 'qtyKg' && preview.printLineId === reqId
      ? (Number.isFinite(afterSfg) ? afterSfg : 0) + (preview.allocatedKg || 0)
      : value;
    const currentReqs = baseRequirementsFor(ord);
    const updatedReqs = currentReqs.map(r => {
      if (r.id !== reqId) return r;

      let updatedWidth = r.widthMm;
      let updatedMicron = r.micron;
      let updatedQty = r.qtyKg;

      if (field === 'widthMm') {
        const newWidth = parseFloat(value);
        const oldWidth = parseFloat(r.widthMm);
        updatedWidth = isNaN(newWidth) ? value : newWidth;

        // Recalculate weight proportionally if width changed
        if (!isNaN(newWidth) && newWidth > 0 && !isNaN(oldWidth) && oldWidth > 0) {
          const ratio = newWidth / oldWidth;
          updatedQty = Math.round((r.qtyKg * ratio) * 10) / 10;
        }
      } else if (field === 'micron') {
        const newMicron = parseFloat(value);
        const oldMicron = parseFloat(r.micron);
        updatedMicron = isNaN(newMicron) ? value : newMicron;

        if (!isNaN(newMicron) && newMicron > 0 && !isNaN(oldMicron) && oldMicron > 0) {
          const ratio = newMicron / oldMicron;
          updatedQty = Math.round((r.qtyKg * ratio) * 10) / 10;
        }
      } else if (field === 'qtyKg') {
        const newQty = parseFloat(typedValue);
        updatedQty = isNaN(newQty) ? typedValue : newQty;
      } else if (field === 'preferredVendor') {
        return { ...r, preferredVendor: value };
      }

      return {
        ...r,
        widthMm: updatedWidth,
        micron: updatedMicron,
        qtyKg: updatedQty
      };
    });

    let updatedOrder = {
      ...ord,
      materialRequirements: updatedReqs,
      rawMaterialRequirements: updatedReqs
    };
    if (ord.printedSfgUse) {
      const baseQty = updatedReqs.find((req) => req.id === ord.printedSfgUse.printLineId)?.qtyKg;
      const replanned = planPrintedSfgAllocation({
        order: { ...ord, printedSfgUse: { ...ord.printedSfgUse, baseQtyKg: baseQty } },
        orders,
        sfgGoods,
        requirements: updatedReqs,
        choice: { explicit: false }
      });
      updatedOrder = {
        ...updatedOrder,
        materialRequirements: replanned.requirements,
        rawMaterialRequirements: replanned.requirements,
        printedSfgUse: replanned.use
      };
    }

    try {
      if (onUpdateOrder) await onUpdateOrder(updatedOrder);
      else await saveOrderToSupabase(updatedOrder);
    } catch (err) {
      if (!onUpdateOrder) alert(`The material requirement was not saved: ${err.message || err}`);
    }
  };

  const isAdmin = anyAssignedRole(currentUser, (_role, lower) =>
    lower === 'admin' || lower === 'executive management' || lower === 'system admin'
  );

  // Admin Edit Order Modal States
  const [editingOrder, setEditingOrder] = useState(null);
  const [editJobName, setEditJobName] = useState('');
  const [editClientName, setEditClientName] = useState('');
  const [editOrderType, setEditOrderType] = useState('Reel Form');
  const [editOrderQtyKg, setEditOrderQtyKg] = useState('');
  const [editTargetDeliveryDate, setEditTargetDeliveryDate] = useState('');
  const [editStatus, setEditStatus] = useState('Scheduled');
  const [editStructure, setEditStructure] = useState('');
  const [editMetallocenePct, setEditMetallocenePct] = useState('');
  const [editOrderComments, setEditOrderComments] = useState('');
  const [editPoNumber, setEditPoNumber] = useState('');
  const [editVendorName, setEditVendorName] = useState('');

  const handleOpenEditOrderModal = (order, e) => {
    if (e) e.stopPropagation();
    if (!isAdmin) {
      alert("Only users with Admin role have permission to edit order details!");
      return;
    }

    setEditingOrder(order);
    setEditJobName(order.jobName || '');
    setEditClientName(order.clientName || '');
    setEditOrderType(order.orderType || order.materialFormat || 'Reel Form');
    setEditOrderQtyKg(order.orderQtyKg ?? '');
    setEditTargetDeliveryDate(order.targetDeliveryDate || order.deliveryDate || '');
    setEditStatus(order.status || 'Scheduled');
    setEditStructure(order.structure || getSubstrateStructure(order) || '');
    setEditMetallocenePct(order.metallocenePct || order.metallocene_pct || '');
    setEditOrderComments(order.orderComments || order.comments || order.notes || order.jobDetails?.orderComments || order.jobDetails?.comments || '');
    setEditPoNumber(order.poNumber || '');
    setEditVendorName(order.vendorName || '');
  };

  const handleSelectJobName = (selectedVal) => {
    setEditJobName(selectedVal);
    const jm = (jobMasters || []).find(j => 
      (j.jobName || '').toLowerCase().trim() === (selectedVal || '').toLowerCase().trim() ||
      String(j.id || '').toLowerCase().trim() === (selectedVal || '').toLowerCase().trim()
    );
    if (jm) {
      if (jm.clientName) setEditClientName(jm.clientName);
      if (jm.structure) setEditStructure(jm.structure);
      if (jm.metallocenePct || jm.metallocene_pct) setEditMetallocenePct(jm.metallocenePct || jm.metallocene_pct);
      const formVal = jm.materialForm || jm.orderType || jm.materialFormat;
      if (formVal) {
        const s = String(formVal).toLowerCase();
        if (s.includes('pouch') || s.includes('bag')) setEditOrderType('Pouching Form');
        else if (s.includes('cylinder')) setEditOrderType('Rotogravure Cylinder');
        else setEditOrderType('Reel Form');
      }
    }
  };

  const editJobNameOptions = useMemo(() => {
    const list = (jobMasters || []).map(jm => ({
      value: jm.jobName || jm.id,
      label: jm.jobName || jm.id,
      subtitle: `Client: ${jm.clientName || 'N/A'} • Structure: ${jm.structure || '—'}`
    }));
    if (editJobName && !list.some(o => String(o?.value || '').toLowerCase().trim() === String(editJobName).toLowerCase().trim())) {
      list.unshift({
        value: editJobName,
        label: editJobName,
        subtitle: 'Current / Custom Job Name'
      });
    }
    return list;
  }, [jobMasters, editJobName]);

  const [internalClients, setInternalClients] = useState(() => {
    if (Array.isArray(clients) && clients.length > 0) return clients;
    try {
      const cached = localStorage.getItem('samyak_cache_clients');
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (e) { /* ignore */ }
    return [];
  });

  useEffect(() => {
    if (Array.isArray(clients) && clients.length > 0) {
      setInternalClients(clients);
    } else if (internalClients.length === 0) {
      fetchClients().then(data => {
        if (Array.isArray(data) && data.length > 0) {
          setInternalClients(data);
        }
      }).catch(err => console.warn('Could not load client directory in OrderManagement:', err));
    }
  }, [clients]);

  const editClientNameOptions = useMemo(() => {
    const clientMap = new Map();

    // 1. Primary Source: Registered Client Directory table
    (internalClients || []).forEach(c => {
      const name = (c?.name || c?.clientName || c?.companyName || '').trim();
      if (name && !clientMap.has(name.toLowerCase())) {
        const subtitle = c?.gstin ? `GSTIN: ${c.gstin}` : (c?.address ? String(c.address).slice(0, 35) + '...' : 'Client Directory');
        clientMap.set(name.toLowerCase(), {
          value: name,
          label: name,
          subtitle
        });
      }
    });

    // 2. Secondary Source: Job Masters
    (jobMasters || []).forEach(j => {
      const name = (j?.clientName || '').trim();
      if (name && !clientMap.has(name.toLowerCase())) {
        clientMap.set(name.toLowerCase(), {
          value: name,
          label: name,
          subtitle: 'From Job Master'
        });
      }
    });

    // 3. Fallback Source: Existing Orders
    (orders || []).forEach(o => {
      const name = (o?.clientName || '').trim();
      if (name && !clientMap.has(name.toLowerCase())) {
        clientMap.set(name.toLowerCase(), {
          value: name,
          label: name,
          subtitle: 'From Existing Order'
        });
      }
    });

    const list = Array.from(clientMap.values()).sort((a, b) => 
      a.label.localeCompare(b.label, undefined, { sensitivity: 'base' })
    );

    if (editClientName && !clientMap.has(editClientName.trim().toLowerCase())) {
      list.unshift({
        value: editClientName.trim(),
        label: editClientName.trim(),
        subtitle: 'Current Order Client'
      });
    }

    return list;
  }, [internalClients, jobMasters, orders, editClientName]);

  const handleSaveEditedOrder = async (e) => {
    e.preventDefault();
    if (!editingOrder) return;

    if (!editJobName.trim() || !editClientName.trim()) {
      alert("Job Name and Client Name are required.");
      return;
    }

    const newOrderQtyKg = parseFloat(editOrderQtyKg) || 0;
    const isCylinder = editOrderType === 'Rotogravure Cylinder' || (editOrderType || '').toLowerCase().includes('cylinder');

    // 1. Match Job Master for dimension fallbacks
    const matchedJM = (jobMasters || []).find(j =>
      (editingOrder.jobMasterId && (j.id === editingOrder.jobMasterId || j.jobMasterId === editingOrder.jobMasterId)) ||
      ((j.jobName || '').toLowerCase().trim() === (editJobName || '').toLowerCase().trim())
    );

    // 2. Parse and resolve layers with custom structure, previous layers, and metallocene
    const oldLayers = editingOrder.layers || editingOrder.jobDetails?.layers || matchedJM?.layers || [];
    const resolvedLayers = parseStructureLayers(editStructure.trim(), oldLayers, editMetallocenePct.trim());

    // 3. Recalculate raw material requirements and costing
    let newCalc = null;
    let newMaterialRequirements = [];

    if (!isCylinder && newOrderQtyKg > 0) {
      const printWidthMm = parseFloat(editingOrder.printWidthMm || editingOrder.jobDetails?.printWidthMm || matchedJM?.printWidthMm || 1000);
      const repeatLengthMm = parseFloat(editingOrder.repeatLengthMm || editingOrder.jobDetails?.repeatLengthMm || matchedJM?.repeatLengthMm || 400);
      const inkGsm = parseFloat(editingOrder.inkGsm || editingOrder.jobDetails?.inkGsm || matchedJM?.inkGsm || 1.5);
      const adhesiveGsm = parseFloat(editingOrder.adhesiveGsm || editingOrder.jobDetails?.adhesiveGsm || matchedJM?.adhesiveGsm || 1.5);
      const inkPrice = parseFloat(editingOrder.inkPrice || editingOrder.calculationDetails?.inkDetails?.pricePerKg || 1500);
      const adhesivePrice = parseFloat(editingOrder.adhesivePrice || editingOrder.calculationDetails?.adhesiveDetails?.pricePerKg || 270);
      const conversionChargesPerKg = parseFloat(editingOrder.conversionChargesPerKg || editingOrder.calculationDetails?.conversionChargesPerKg || 0);
      const fixedProfitPerKg = parseFloat(editingOrder.fixedProfitPerKg || editingOrder.calculationDetails?.fixedProfitPerKg || 0);
      const calcOrderType = (editOrderType || '').toLowerCase().includes('pouch') ? 'Pouching' : 'Reel';

      newCalc = calculateJobRawMaterials({
        jobName: editJobName.trim(),
        printWidthMm,
        repeatLengthMm,
        orderQtyKg: newOrderQtyKg,
        orderType: calcOrderType,
        inkGsm,
        adhesiveGsm,
        layers: resolvedLayers,
        filmPrices: {},
        inkPrice,
        adhesivePrice,
        conversionChargesPerKg,
        fixedProfitPerKg
      });

      const oldReqs = editingOrder.materialRequirements || editingOrder.rawMaterialRequirements || [];

      newMaterialRequirements = (newCalc.layerResults || []).map((layer, idx) => {
        const oldReq = oldReqs[idx] || oldReqs.find(r => r.filmType === layer.filmType) || {};
        const preferredVendor = editVendorName.trim() || oldReq.preferredVendor || oldReq.assignedVendor || ((layer.filmType || '').toLowerCase().includes('ld') ? 'Malwa Extrusions Pvt Ltd' : 'FlexiPoly Films Ltd');

        return {
          id: oldReq.id || `REQ-${editingOrder.id}-${idx + 1}`,
          filmType: layer.filmType,
          micron: layer.micron,
          widthMm: layer.widthMm,
          qtyKg: layer.grossKg,
          ratePerKg: layer.pricePerKg,
          rate: layer.pricePerKg,
          status: oldReq.status || 'Required',
          preferredVendor,
          assignedVendor: oldReq.assignedVendor || (editVendorName.trim() ? editVendorName.trim() : ''),
          poIssued: Boolean(oldReq.poIssued),
          poNumber: oldReq.poNumber || ''
        };
      });
    }

    // 4. Printed SFG re-plan if active
    let updatedPrintedSfgUse = editingOrder.printedSfgUse || null;
    if (updatedPrintedSfgUse && newMaterialRequirements.length > 0) {
      try {
        const plan = planPrintedSfgAllocation({
          order: { ...editingOrder, orderQtyKg: newOrderQtyKg, printedSfgUse: null },
          orders,
          sfgGoods,
          requirements: newMaterialRequirements,
          choice: choiceForOrder(editingOrder)
        });
        updatedPrintedSfgUse = plan.use;
        newMaterialRequirements = plan.requirements;
      } catch (err) {
        console.warn('Could not re-plan printed SFG for updated order:', err);
      }
    }

    const updatedOrder = {
      ...editingOrder,
      jobName: editJobName.trim(),
      clientName: editClientName.trim(),
      orderType: editOrderType,
      materialFormat: editOrderType,
      orderQtyKg: newOrderQtyKg,
      targetDeliveryDate: editTargetDeliveryDate,
      deliveryDate: editTargetDeliveryDate,
      status: editStatus,
      structure: editStructure.trim(),
      metallocenePct: editMetallocenePct.trim(),
      metallocene_pct: editMetallocenePct.trim(),
      orderComments: editOrderComments.trim(),
      comments: editOrderComments.trim(),
      notes: editOrderComments.trim(),
      poNumber: editPoNumber.trim(),
      vendorName: editVendorName.trim(),
      layers: resolvedLayers,
      materialRequirements: newMaterialRequirements,
      rawMaterialRequirements: newMaterialRequirements,
      printedSfgUse: updatedPrintedSfgUse,
      calculationDetails: newCalc || editingOrder.calculationDetails || null,
      wastagePct: newCalc ? newCalc.wastagePct : (editingOrder.wastagePct || 5),
      wastageKg: newCalc ? newCalc.wastageKg : (editingOrder.wastageKg || 0),
      minSellingPricePerKg: newCalc ? newCalc.minSellingPricePerKg : editingOrder.minSellingPricePerKg,
      totalMinSellingAmount: newCalc ? newCalc.totalMinSellingAmount : editingOrder.totalMinSellingAmount,
      totalConversionCost: newCalc ? newCalc.totalConversionCost : editingOrder.totalConversionCost,
      totalFixedProfit: newCalc ? newCalc.totalFixedProfit : editingOrder.totalFixedProfit,
      jobDetails: {
        ...(editingOrder.jobDetails || {}),
        orderComments: editOrderComments.trim(),
        comments: editOrderComments.trim(),
        structure: editStructure.trim(),
        metallocenePct: editMetallocenePct.trim(),
        layers: resolvedLayers,
        calculationDetails: newCalc || editingOrder.calculationDetails || null,
        wastagePct: newCalc ? newCalc.wastagePct : (editingOrder.wastagePct || 5),
        wastageKg: newCalc ? newCalc.wastageKg : (editingOrder.wastageKg || 0),
        printedSfgUse: updatedPrintedSfgUse
      }
    };

    if (editStatus === 'Completed' && editingOrder.closeMode !== 'manual' && editingOrder.status !== 'Completed') {
      if (!isAdminRole(currentUser)) {
        alert('Only Admin can manually close an order.');
        return;
      }
      const reason = window.prompt(`Close order ${editingOrder.id}?\nEnter the reason. This overrides the ±10% auto-close rule.`);
      if (!reason || !reason.trim()) return;
      updatedOrder.closeMode = 'manual';
      updatedOrder.closedBy = currentUser?.name || 'Admin';
      updatedOrder.closedAt = new Date().toISOString();
      updatedOrder.closeReason = reason.trim();
      updatedOrder.overDispatchWarning = null;
    }
    if (editingOrder.closeMode === 'manual' && editStatus !== 'Completed') {
      if (!isAdminRole(currentUser)) {
        alert('Only Admin can reopen a manually closed order.');
        return;
      }
      const reason = window.prompt(`Reopen order ${editingOrder.id}?\nEnter the reason.`);
      if (!reason || !reason.trim()) return;
      updatedOrder.closeMode = null;
      updatedOrder.closedBy = null;
      updatedOrder.closedAt = null;
      updatedOrder.closeReason = null;
      updatedOrder.reopenedBy = currentUser?.name || 'Admin';
      updatedOrder.reopenedAt = new Date().toISOString();
      updatedOrder.reopenReason = reason.trim();
    }

    try {
      if (onUpdateOrder) {
        await onUpdateOrder(updatedOrder);
      } else {
        await saveOrderToSupabase(updatedOrder);
      }

      // Sync linked Order Confirmation Note (OCN) if one exists
      const linkedOcnNumber = updatedOrder.ocnNumber || updatedOrder.jobDetails?.ocnNumber;
      if (linkedOcnNumber) {
        try {
          const cachedOcns = getCachedOrderConfirmations();
          const existingOcn = (cachedOcns || []).find(o => o.id === linkedOcnNumber || o.ocnNumber === linkedOcnNumber);
          if (existingOcn) {
            const amendmentPatch = {
              orderQtyKg: updatedOrder.orderQtyKg,
              orderType: updatedOrder.orderType,
              jobName: updatedOrder.jobName,
              clientName: updatedOrder.clientName,
              targetDeliveryDate: updatedOrder.targetDeliveryDate,
              structure: updatedOrder.structure,
              metallocenePct: updatedOrder.metallocenePct,
              layers: updatedOrder.layers,
              layerResults: newCalc?.layerResults || existingOcn.layerResults,
              calculationData: { ...(existingOcn.calculationData || {}), ...(newCalc || {}), orderQtyKg: updatedOrder.orderQtyKg, layers: updatedOrder.layers },
              totalLaminateGsm: newCalc?.totalLaminateGsm || existingOcn.totalLaminateGsm,
              totalAreaSqm: newCalc?.totalAreaSqm || existingOcn.totalAreaSqm,
              wastagePct: newCalc?.wastagePct || existingOcn.wastagePct,
              wastageKg: newCalc?.wastageKg || existingOcn.wastageKg,
              minSellingPricePerKg: newCalc?.minSellingPricePerKg || existingOcn.minSellingPricePerKg,
              totalMinSellingAmount: newCalc?.totalMinSellingAmount || existingOcn.totalMinSellingAmount,
              summary: newCalc?.summary || existingOcn.summary,
              amendmentReason: `Order specifications updated in Order Management (${updatedOrder.orderQtyKg} kg)`
            };
            await saveOrderConfirmationAmendment(existingOcn.id, amendmentPatch, currentUser?.name || 'Staff');
          }
        } catch (e) {
          console.warn('Could not sync linked OCN amendment:', e);
        }
      }

      alert(`Order "${updatedOrder.id} - ${updatedOrder.jobName}" updated and saved to database successfully!`);
      setEditingOrder(null);
    } catch (err) {
      console.error("Error saving edited order:", err);
      alert(`Failed to save order updates to database: ${err.message || err}`);
    }
  };
  
  // Navigation SubTab: 'orders' | 'requirements'
  const [deadlineBannerHidden, setDeadlineBannerHidden] = useState(false);
  const printingDeadlineReminders = useMemo(() => {
    if (!canManageOrderDeadline(currentUser)) return [];
    return printingDeadlineReminderRows(orders, {
      ...reminderContext,
      leadDays: printingLeadDays,
      getStageInfo: (order) => getOrderStageInfo(order, sfgGoods, productionRecords, {
        challans: deliveryChallans,
        shipments: dispatchShipments,
        settings: orderCloseSettings,
        jobMasters
      }),
    });
  }, [orders, sfgGoods, productionRecords, deliveryChallans, dispatchShipments, orderCloseSettings, currentUser, printingLeadDays, reminderContext]);
  const [activeSubTab, setActiveSubTab] = useState(urlParams?.subtab === 'requirements' ? 'requirements' : 'orders');
  useEffect(() => {
    if (urlParams?.subtab === 'requirements' || urlParams?.subtab === 'orders') setActiveSubTab(urlParams.subtab);
  }, [urlParams?.subtab]);
  const chooseOrderTab = (subtab) => {
    setActiveSubTab(subtab);
    pushSlugState('orders', { section: subtab });
  };

  // Search and Filter states for Orders View
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [vendorFilter, setVendorFilter] = useState('ALL');
  const [csvMenuOpen, setCsvMenuOpen] = useState(false);

  // Search and Filter states for Consolidated Requirements View
  const [reqSearchTerm, setReqSearchTerm] = useState('');
  const [reqStatusFilter, setReqStatusFilter] = useState('SHORTAGE'); // 'SHORTAGE' | 'ALL' | 'PENDING_PO' | 'IN_STOCK' | 'PO_ISSUED'
  const [reqVendorFilter, setReqVendorFilter] = useState('ALL');
  const [reqCategoryFilter, setReqCategoryFilter] = useState('ALL'); // 'ALL' | 'Film' | 'Ink' | 'Adhesive'

  // Multi-order coordinated stock reservation engine
  const stockReservations = useMemo(() => {
    const withPrintedSfg = (orders || []).map((order) => {
      const stored = getOrderMaterialRequirementsFromStore(order, jobMasters);
      const saved = order?.printedSfgUse;
      const base = !saved?.printLineId || saved.baseQtyKg == null
        ? stored
        : stored.map((req) => (req.id === saved.printLineId ? { ...req, qtyKg: Number(saved.baseQtyKg) || 0 } : req));
      const plan = planOrderExtraPrint({
        order,
        orders,
        sfgGoods,
        jobMasters,
        percent: extraPrintPercent,
        requirements: base,
        choice: allocationDrafts[order.id]
          ? { mode: allocationDrafts[order.id].mode || 'all', kg: allocationDrafts[order.id].kg, explicit: true }
          : (order.printedSfgUse
            ? { mode: order.printedSfgUse.mode, kg: order.printedSfgUse.allocatedKg, explicit: false }
            : { mode: 'all', explicit: true })
      });
      return { ...order, materialRequirements: plan.requirements, rawMaterialRequirements: plan.requirements };
    });
    return calculateOrderStockReservations(withPrintedSfg, inventory, jobMasters, {
      enabled: stockReservationEnabled === true
    });
  }, [orders, inventory, jobMasters, sfgGoods, allocationDrafts, extraPrintPercent, stockReservationEnabled]);

  const getStockCheckForReq = (req, orderId) => {
    return stockReservations.getReqStockInfo(req, orderId);
  };

  // Aggregated Consolidated Material Requirements List across all active orders
  const allMaterialRequirements = useMemo(() => {
    const list = [];
    (orders || []).forEach(order => {
      // Exclude completed orders from active requirement replenishment
      if (order.status === 'Completed') return;

      const reqs = getOrderMaterialRequirements(order, jobMasters);
      const statusInfo = getOrderStatusInfo(order);

      reqs.forEach(req => {
        if (isSupersededMaterialLine(req)) return;
        const stockInfo = presentRequirementStock(req, getStockCheckForReq(req, order.id));
        const filmLow = (req.filmType || '').toLowerCase();
        let category = 'Film';
        if (filmLow.includes('ink')) category = 'Ink';
        else if (filmLow.includes('adhesive')) category = 'Adhesive';

        const poStatus = req.poIssued ? 'PO Issued' : (stockInfo?.isFullyAvailable ? 'PO Not Required' : 'Pending PO');

        list.push({
          ...req,
          orderId: order.id,
          order: order,
          jobName: order.jobName || 'Untitled Job',
          clientName: order.clientName || 'General Client',
          orderQtyKg: order.orderQtyKg || 0,
          targetDeliveryDate: order.targetDeliveryDate || order.deliveryDate || '—',
          orderStatus: order.status || 'Scheduled',
          isOverdue: statusInfo.isOverdue,
          isNearingDeadline: statusInfo.isNearingDeadline,
          daysRemaining: statusInfo.daysRemaining,
          structure: getSubstrateStructure(order),
          category,
          stockInfo,
          poStatus,
          // True if shortage / balance to order and PO not yet issued
          isShortage: (stockInfo?.balanceKg ?? 0) > 0 && !req.poIssued
        });
      });
    });
    return list;
  }, [orders, jobMasters, inventory, stockReservations, sfgGoods, allocationDrafts]);

  // Summary Metrics for Requirements
  const reqMetrics = useMemo(() => {
    const totalLines = allMaterialRequirements.length;
    const totalGrossKg = allMaterialRequirements.reduce((sum, r) => sum + (parseFloat(r.qtyKg) || 0), 0);

    const shortageItems = allMaterialRequirements.filter(r => r.isShortage);
    const shortageLines = shortageItems.length;
    const shortageBalanceKg = shortageItems.reduce((sum, r) => sum + (parseFloat(r.stockInfo?.balanceKg) || 0), 0);

    const inStockItems = allMaterialRequirements.filter(r => r.stockInfo?.isFullyAvailable);
    const inStockLines = inStockItems.length;
    const inStockKg = inStockItems.reduce((sum, r) => sum + (parseFloat(r.stockInfo?.reservedKg) || 0), 0);

    const poNotRequiredItems = allMaterialRequirements.filter(r => !r.poIssued && r.stockInfo?.isFullyAvailable);
    const poNotRequiredLines = poNotRequiredItems.length;
    const poNotRequiredKg = poNotRequiredItems.reduce((sum, r) => sum + (parseFloat(r.qtyKg) || 0), 0);

    const poIssuedItems = allMaterialRequirements.filter(r => r.poIssued);
    const poIssuedLines = poIssuedItems.length;
    const poIssuedKg = poIssuedItems.reduce((sum, r) => sum + (parseFloat(r.qtyKg) || 0), 0);

    return {
      totalLines,
      totalGrossKg,
      shortageLines,
      shortageBalanceKg,
      inStockLines,
      inStockKg,
      poNotRequiredLines,
      poNotRequiredKg,
      poIssuedLines,
      poIssuedKg
    };
  }, [allMaterialRequirements]);

  // Filtered Requirements List
  const filteredRequirements = useMemo(() => {
    return allMaterialRequirements.filter(r => {
      // Search term filter
      if (reqSearchTerm) {
        const q = reqSearchTerm.toLowerCase();
        const matches = 
          (r.orderId || '').toLowerCase().includes(q) ||
          (r.jobName || '').toLowerCase().includes(q) ||
          (r.clientName || '').toLowerCase().includes(q) ||
          (r.filmType || '').toLowerCase().includes(q) ||
          String(r.micron || '').toLowerCase().includes(q) ||
          String(r.widthMm || '').toLowerCase().includes(q) ||
          (r.preferredVendor || '').toLowerCase().includes(q) ||
          (r.poNumber || '').toLowerCase().includes(q);
        if (!matches) return false;
      }

      // Status filter
      if (reqStatusFilter === 'SHORTAGE' && !r.isShortage) return false;
      if (reqStatusFilter === 'PENDING_PO' && (r.poIssued || r.stockInfo?.isFullyAvailable)) return false;
      if (reqStatusFilter === 'PO_NOT_REQUIRED' && (r.poIssued || !r.stockInfo?.isFullyAvailable)) return false;
      if (reqStatusFilter === 'IN_STOCK' && !r.stockInfo?.isFullyAvailable) return false;
      if (reqStatusFilter === 'PO_ISSUED' && !r.poIssued) return false;

      // Vendor filter
      if (reqVendorFilter !== 'ALL' && r.preferredVendor !== reqVendorFilter) return false;

      // Category filter
      if (reqCategoryFilter !== 'ALL' && r.category !== reqCategoryFilter) return false;

      return true;
    });
  }, [allMaterialRequirements, reqSearchTerm, reqStatusFilter, reqVendorFilter, reqCategoryFilter]);

  const requirementsPagination = usePagination(filteredRequirements, 50);

  // Job Completion Guard Handler
  const handleMarkJobCompleted = (order, e) => {
    if (e) e.stopPropagation();
    
    // Check if Production Record exists and is approved by Admin
    const rec = productionRecords.find(r => r.orderId === order.id);
    if (!rec || rec.status !== 'Approved by Admin') {
      alert(`⚠️ CANNOT COMPLETE JOB "${order.id}":\n\nA Job cannot be completed until its Production Record is completely filled by the Plant Manager AND approved by the Admin.\n\nCurrent Status: ${rec ? rec.status : 'Record Not Filled'}\n\nPlease complete the Production Record first.`);
      if (onNavigateToProductionRecords) onNavigateToProductionRecords();
      return;
    }

    onUpdateOrder({
      ...order,
      status: 'Completed'
    });

    alert(`🎉 Job "${order.id} - ${order.jobName}" has been successfully marked as COMPLETED!`);
  };

  // Track expanded order IDs
  const [expandedOrders, setExpandedOrders] = useState({});

  // Auto-expand order if unique id is present in URL params
  useEffect(() => {
    if (urlParams && urlParams.id && orders && orders.length > 0) {
      const paramId = String(urlParams.id).toLowerCase();
      const match = orders.find(o => 
        o && (o.id === urlParams.id || 
        (o.jobName && String(o.jobName).toLowerCase().includes(paramId)))
      );
      if (match) {
        setExpandedOrders(prev => ({ ...prev, [match.id]: true }));
      }
    }
  }, [urlParams?.id, orders]);

  const toggleExpandOrder = (orderId) => {
    setExpandedOrders(prev => {
      const nextState = !prev[orderId];
      if (nextState) {
        pushSlugState('orders', { id: orderId });
      } else {
        pushSlugState('orders');
      }
      return { ...prev, [orderId]: nextState };
    });
  };

  // Track selected material requirement IDs: { "REQ-089-1": true, "REQ-091-1": true }
  const [selectedReqIds, setSelectedReqIds] = useState({});

  // Consolidated PO Generation Modal State
  const [isPoModalOpen, setIsPoModalOpen] = useState(false);
  const [selectedVendorId, setSelectedVendorId] = useState(vendors[0]?.id || '');
  const [deliveryDate, setDeliveryDate] = useState(() => {
    const d = new Date(); d.setDate(d.getDate() + 14);
    return d.toISOString().split('T')[0];
  });
  const [paymentTerms, setPaymentTerms] = useState('30 Days Net');
  const [poRemarks, setPoRemarks] = useState('Raw material must strictly conform to specified micron gauge and slit width. COA required upon delivery.');
  const [editablePoItems, setEditablePoItems] = useState([]);

  const issuedPoStore = useMemo(() => {
    const map = {};
    (purchaseOrders || []).forEach((po) => {
      if (po?.poNumber) map[po.poNumber] = po;
    });
    return map;
  }, [purchaseOrders]);

  // Generated PO PDF preview state
  const [activePoPdfData, setActivePoPdfData] = useState(null);

  const toggleSelectReq = (orderId, req) => {
    const key = requirementStockKey(orderId, req);
    setSelectedReqIds(prev => {
      const copy = { ...prev };
      if (copy[key]) {
        delete copy[key];
      } else {
        copy[key] = true;
      }
      return copy;
    });
  };

  const toggleSelectAllForOrder = (order) => {
    const reqs = getOrderMaterialRequirements(order).filter((req) => !isSupersededMaterialLine(req));
    const allSelected = reqs.length > 0 && reqs.every(r => selectedReqIds[requirementStockKey(order.id, r)]);

    const newMap = { ...selectedReqIds };
    reqs.forEach(r => {
      if (isSupersededMaterialLine(r)) return;
      const key = requirementStockKey(order.id, r);
      if (allSelected) delete newMap[key];
      else newMap[key] = true;
    });
    setSelectedReqIds(newMap);
  };

  // Bulk select helpers for the Consolidated Requirements view
  const handleSelectAllFilteredReqs = () => {
    const allSelected = filteredRequirements.length > 0 && filteredRequirements.every(r => selectedReqIds[requirementStockKey(r.orderId, r)]);
    const newMap = { ...selectedReqIds };
    filteredRequirements.forEach(r => {
      const key = requirementStockKey(r.orderId, r);
      if (allSelected) {
        delete newMap[key];
      } else {
        newMap[key] = true;
      }
    });
    setSelectedReqIds(newMap);
  };

  const handleSelectAllPendingShortageReqs = () => {
    const newMap = { ...selectedReqIds };
    allMaterialRequirements.forEach(r => {
      if (r.isShortage) {
        newMap[requirementStockKey(r.orderId, r)] = true;
      }
    });
    setSelectedReqIds(newMap);
  };

  const handleClearAllSelectedReqs = () => {
    setSelectedReqIds({});
  };

  // Extract selected requirements list
  const getSelectedRequirementsList = () => {
    const list = [];
    orders.forEach(order => {
      getOrderMaterialRequirements(order).forEach(req => {
        if (isSupersededMaterialLine(req)) return;
        if (selectedReqIds[requirementStockKey(order.id, req)]) {
          list.push({
            orderId: order.id,
            jobName: order.jobName,
            clientName: order.clientName,
            ...req
          });
        }
      });
    });
    return list;
  };

  const selectedRequirements = getSelectedRequirementsList();

  const handleOpenPoModal = async () => {
    if (selectedRequirements.length === 0) {
      alert("Please select at least one raw material requirement line to issue a Purchase Order!");
      return;
    }
    const involved = (orders || []).filter((order) => (
      materialPlanFor(order).offers.length > 0
      && getOrderMaterialRequirements(order).some((req) => selectedReqIds[requirementStockKey(order.id, req)])
    ));
    for (const order of involved) {
      await reservePrintedSfg(order, choiceForOrder(order));
    }
    // Auto-select preferred vendor if available
    const firstReq = selectedRequirements[0];
    const match = vendors.find(v => v.companyName === firstReq.preferredVendor);
    if (match) setSelectedVendorId(match.id);

    const items = selectedRequirements.map(req => {
      let rate = 165;
      if (req.filmType.includes('METPET')) rate = 185;
      else if (req.filmType.includes('LD')) rate = 135;
      else if (req.filmType.includes('Ink')) rate = 1500;
      else if (req.filmType.includes('Adhesive')) rate = 270;

      const stockInfo = presentRequirementStock(req, getStockCheckForReq(req, req.orderId));

      return {
        id: req.id,
        lineKey: requirementStockKey(req.orderId, req),
        orderId: req.orderId,
        jobName: req.jobName,
        filmType: req.filmType,
        micron: req.micron,
        widthMm: req.widthMm,
        grossQtyKg: stockInfo.grossKg,
        reservedKg: stockInfo.reservedKg,
        qtyKg: stockInfo.balanceKg,
        rate: rate
      };
    });

    setEditablePoItems(items);
    setIsPoModalOpen(true);
  };

  const handlePoItemChange = (lineKey, field, value) => {
    setEditablePoItems(prev => prev.map(item => {
      if (item.lineKey === lineKey) {
        return { ...item, [field]: value };
      }
      return item;
    }));
  };

  const handleIssueEngraverPo = async (order, e) => {
    if (e) e.stopPropagation();
    const engraverName = order.engraverName || order.cylinderDetails?.engraverName || 'Jindal Engravers, Mathura';
    let vendorObj = (vendors || []).find(v => 
      (v.companyName || v.name || '').toLowerCase().includes(engraverName.toLowerCase()) ||
      engraverName.toLowerCase().includes((v.companyName || v.name || '').toLowerCase())
    );
    if (!vendorObj) {
      vendorObj = vendors.find(v => (v.category || '').toLowerCase().includes('cylinder') || (v.category || '').toLowerCase().includes('engrav')) || vendors[0] || {
        companyName: engraverName,
        contactPerson: 'Engraver Manager',
        phone: '9826012345',
        gstin: '09AAABJ1234F1Z1',
        address: 'Industrial Area, Mathura / Indore'
      };
    }

    const poNo = `PO-CYL-2026-${Math.floor(100 + Math.random() * 900)}`;
    const rateVal = parseFloat(order.cylinderDetails?.rate || order.sellingPricePerKg) || 35000;
    const qtyVal = parseFloat(order.cylinderDetails?.quantity || order.orderQtyKg) || 1;
    const totalVal = rateVal * qtyVal;

    const poItems = [{
      id: `CYL-PO-${order.id}`,
      orderId: order.id,
      category: 'Rotogravure Cylinders',
      itemDesc: `Rotogravure Cylinder Engraving Set — ${order.jobName}`,
      spec: `SKU: ${order.cylinderDetails?.sku || 'CYL-001'} | Colors: ${order.cylinderDetails?.colorsCount || 8} Colors | Specs: ${order.cylinderDetails?.description || order.structure || 'Rotogravure Cylinder Set'}`,
      qtyKg: qtyVal,
      unit: 'Set',
      rate: rateVal,
      amount: totalVal
    }];

    const poData = {
      id: poNo,
      poNumber: poNo,
      date: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
      poDate: new Date().toISOString().split('T')[0],
      vendor: vendorObj,
      vendorName: vendorObj.companyName || vendorObj.name,
      category: 'Rotogravure Cylinders',
      items: poItems,
      totalQtyKg: qtyVal,
      subtotal: totalVal,
      totalAmount: totalVal * 1.18,
      deliveryDate: order.targetDeliveryDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
      promisedDeliveryDate: order.targetDeliveryDate || new Date(Date.now() + 14 * 86400000).toISOString().split('T')[0],
      terms: '100% Advance along with Purchase Order',
      remarks: 'Engraved cylinders must strictly conform to electronic proof & job specifications. Dynamic balancing test report & proof print required upon delivery.',
      source: `Cylinder Order #${order.id} (${order.jobName})`,
      linkedOrderId: order.id,
      linkedOrderName: order.jobName
    };

    try {
      if (onSavePurchaseOrder) await onSavePurchaseOrder(poData);
      else await savePurchaseOrderToSupabase(poData);
    } catch (err) {
      alert(`The cylinder purchase order was not saved: ${err.message || err}`);
      return;
    }

    // Update order status
    onUpdateOrder({
      ...order,
      poIssued: true,
      poNumber: poNo,
      engraverPoNo: poNo,
      status: 'Under Engraving'
    });

    // Update linked cylinder record in database if available
    if (cylinders && cylinders.length > 0) {
      const targetSku = (order.cylinderDetails?.sku || '').trim().toLowerCase();
      const targetJob = (order.jobName || '').trim().toLowerCase();
      const matchedCyl = cylinders.find(c => 
        (targetSku && c.sku && c.sku.trim().toLowerCase() === targetSku) ||
        (targetJob && c.jobName && c.jobName.trim().toLowerCase() === targetJob)
      );
      if (matchedCyl && onUpdateCylinder) {
        onUpdateCylinder({
          ...matchedCyl,
          poIssued: true,
          poNumber: poNo,
          status: 'Under Engraving'
        });
      }
    }

    setActivePoPdfData(poData);
    alert(`✅ Purchase Order ${poNo} issued successfully to Engraver "${vendorObj.companyName || vendorObj.name}"!\nOpening PO PDF preview now.`);
  };

  const handleReceiveCylinderInward = (order, e) => {
    if (e) e.stopPropagation();
    const engraverName = order.engraverName || order.cylinderDetails?.engraverName || 'Jindal Engravers, Mathura';
    const grnNo = getNextDocRefNumber('grn');
    const qtyVal = parseFloat(order.cylinderDetails?.quantity || order.orderQtyKg) || 1;
    const rateVal = parseFloat(order.cylinderDetails?.rate || order.sellingPricePerKg) || 35000;

    const newGRN = {
      grnNo: grnNo,
      poNumber: order.poNumber || `PO-CYL-${order.id}`,
      vendorName: engraverName,
      invoiceNo: `INV-CYL-${Math.floor(1000 + Math.random() * 9000)}`,
      receivedDate: new Date().toISOString(),
      category: 'Rotogravure Cylinders',
      itemName: order.jobName || 'Rotogravure Cylinder Set',
      cylinderSku: order.cylinderDetails?.sku || `CYL-${order.id}`,
      unit: 'Set',
      packagingType: 'Cylinder Box',
      rollsReceived: qtyVal,
      netWeightKg: qtyVal,
      grossWeightKg: qtyVal,
      tareWeightKg: 0,
      itemsBreakdown: [{
        unitNo: 1,
        grossWeightKg: qtyVal,
        tareWeightKg: 0,
        netWeightKg: qtyVal,
        lengthMeters: 0,
        vendorRollNo: order.cylinderDetails?.sku || 'CYL-001'
      }],
      purchaseRatePerKg: rateVal,
      purchaseRate: rateVal,
      unitPrice: rateVal,
      batchNo: `GRN-CYL-${grnNo}`,
      status: 'Approved (Stock Added)',
      qcNotes: 'Cylinder physical inspection, chrome plating thickness, and proof print approved.',
      inspectedBy: loggedInActorLabel(currentUser),
      storeManager: loggedInActorLabel(currentUser)
    };

    if (onAddGRN) {
      onAddGRN(newGRN);
    }

    // Update order status
    onUpdateOrder({
      ...order,
      status: 'Completed',
      inwardGrnNo: grnNo,
      cylinderReceived: true
    });

    // Update linked cylinder status in cylinders table to 'Active In-Use'
    if (cylinders && cylinders.length > 0) {
      const targetSku = (order.cylinderDetails?.sku || '').trim().toLowerCase();
      const targetJob = (order.jobName || '').trim().toLowerCase();
      const matchedCyl = cylinders.find(c => 
        (targetSku && c.sku && c.sku.trim().toLowerCase() === targetSku) ||
        (targetJob && c.jobName && c.jobName.trim().toLowerCase() === targetJob)
      );
      if (matchedCyl && onUpdateCylinder) {
        onUpdateCylinder({
          ...matchedCyl,
          status: 'Active In-Use',
          inwardGrnNo: grnNo,
          receivedDate: new Date().toISOString().split('T')[0]
        });
      }
    }

    alert(`✅ Cylinder Set "${order.jobName}" received in factory!\nIssued Inward GRN ${grnNo}.\nStatus updated to "Active In-Use" and Order marked Completed.`);
  };

  const handleViewPoPdf = (poNo, e) => {
    if (e) e.stopPropagation();
    if (!poNo) return;

    if (issuedPoStore[poNo]) {
      setActivePoPdfData(issuedPoStore[poNo]);
      return;
    }

    // Reconstruct PO data if not cached directly
    const matchedItems = [];
    let vendorName = '';

    orders.forEach(ord => {
      const reqs = getOrderMaterialRequirements(ord);
      reqs.forEach(r => {
        if (r.poNumber === poNo || (r.poIssued && (r.poNumber === poNo || ord.poNumber === poNo))) {
          if (r.preferredVendor) vendorName = r.preferredVendor;
          let rate = 165;
          if (r.filmType.includes('METPET')) rate = 185;
          else if (r.filmType.includes('LD')) rate = 135;
          else if (r.filmType.includes('Ink')) rate = 1500;
          else if (r.filmType.includes('Adhesive')) rate = 270;

          matchedItems.push({
            id: r.id,
            orderId: ord.id,
            itemDesc: `${r.filmType} ${r.micron && r.micron !== '-' ? r.micron + 'µ' : ''}`.trim(),
            spec: `${r.filmType} ${r.micron && r.micron !== '-' ? r.micron + 'µ' : ''} | Width: ${r.widthMm}mm`,
            category: purchaseCategoryForRequirement(r),
            filmType: r.filmType || '',
            micron: r.micron ?? '',
            widthMm: r.widthMm ?? null,
            qtyKg: r.qtyKg,
            rate: rate,
            amount: r.qtyKg * rate
          });
        }
      });
    });

    const vendorObj = vendors.find(v => v.companyName === vendorName) || vendors[0];

    const reconstructedPoData = {
      poNumber: poNo,
      date: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
      vendor: vendorObj,
      items: matchedItems,
      deliveryDate: new Date().toISOString().split('T')[0],
      terms: '30 Days Net',
      remarks: 'Raw material must strictly conform to specified micron gauge and slit width. COA required upon delivery.'
    };

    setActivePoPdfData(reconstructedPoData);
  };

  const handleGenerateConsolidatedPO = async (e) => {
    e.preventDefault();
    const vendorObj = vendors.find(v => v.id === selectedVendorId) || vendors[0] || {};
    const poNo = `PO-2026-${100 + (orders || []).length * 10 + (selectedRequirements || []).length}`;

    const poItems = editablePoItems.map(item => {
      const qty = parseFloat(item.qtyKg) || 0;
      const rate = parseFloat(item.rate) || 0;

      return {
        id: item.lineKey || item.id,
        requirementId: item.id,
        orderId: item.orderId,
        itemDesc: `${item.filmType} ${item.micron && item.micron !== '-' ? item.micron + 'µ' : ''}`.trim(),
        spec: `${item.filmType} ${item.micron && item.micron !== '-' ? item.micron + 'µ' : ''} | Width: ${item.widthMm}mm`,
        category: purchaseCategoryForRequirement(item),
        filmType: item.filmType || '',
        micron: item.micron ?? '',
        widthMm: item.widthMm ?? null,
        qtyKg: qty,
        rate: rate,
        amount: qty * rate
      };
    });

    const totalQtyKg = poItems.reduce((sum, it) => sum + (it.qtyKg || 0), 0);
    const subtotal = poItems.reduce((sum, it) => sum + (it.amount || 0), 0);
    const todayStr = indiaTodayIso();
    const orderIds = Array.from(new Set(poItems.map(it => it.orderId).filter(Boolean).map(String)));
    const orderNames = Array.from(new Set((selectedRequirements || []).map(r => r?.jobName).filter(Boolean).map(String)));

    const poData = {
      id: poNo,
      poNumber: poNo,
      date: new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }),
      poDate: todayStr,
      vendor: vendorObj,
      vendorId: vendorObj.id || null,
      vendorName: vendorObj.companyName || vendorObj.name || 'Vendor',
      category: 'Film Substrates',
      items: poItems,
      totalQtyKg: totalQtyKg,
      subtotal: subtotal,
      totalAmount: subtotal * 1.18,
      deliveryDate,
      promisedDeliveryDate: deliveryDate,
      paymentTerms: paymentTerms,
      terms: paymentTerms,
      remarks: poRemarks,
      notes: poRemarks,
      source: `Consolidated Order Requirements (${selectedRequirements.length} lines)`,
      linkedOrderId: orderIds.length === 1 ? orderIds[0] : (orderIds.join(', ') || null),
      linkedOrderName: orderNames.join(', ') || null,
      linkedRequirements: Object.keys(selectedReqIds),
      createdBy: loggedInActorLabel(currentUser)
    };

    const indentDraft = buildConsolidatedIndent({
      date: todayStr,
      poNumber: poNo,
      poDate: todayStr,
      vendorName: poData.vendorName,
      selectedRequirements,
      editablePoItems,
      selectedReqKeys: Object.keys(selectedReqIds),
      currentUser,
      department: 'Order Planning & Procurement',
      remarks: poRemarks || `Consolidated order requirements (${selectedRequirements.length} lines) for ${poNo}`
    });

    let savedPo = poData;
    try {
      const saveRpc = onSaveConsolidatedPoWithIndent
        ? (poArg, indentArg) => onSaveConsolidatedPoWithIndent(poArg, indentArg)
        : (poArg, indentArg) => createConsolidatedPoWithIndentInSupabase(poArg, indentArg);
      const result = await createConsolidatedPoWithIndentTransactional({
        poData,
        indentDraft,
        saveConsolidatedRpc: saveRpc
      });
      savedPo = result.po || poData;
    } catch (err) {
      alert(`The purchase order and material indent were not saved: ${err.message || err}`);
      return;
    }

    // Update PO status in orders state & database
    const finalPoNumber = savedPo.poNumber || poNo;
    orders.forEach(order => {
      let orderUpdated = false;
      const existingReqs = getOrderMaterialRequirements(order);
      const updatedReqs = existingReqs.map(r => {
        if (selectedReqIds[requirementStockKey(order.id, r)]) {
          orderUpdated = true;
          return { ...r, poIssued: true, poNumber: finalPoNumber };
        }
        return r;
      });

      if (orderUpdated) {
        const allIssued = updatedReqs.every(r => r.poIssued);
        onUpdateOrder({
          ...order,
          materialRequirements: updatedReqs,
          rawMaterialRequirements: updatedReqs,
          poIssued: allIssued,
          poNumber: finalPoNumber
        });
      }
    });

    setIsPoModalOpen(false);
    setSelectedReqIds({});
    setActivePoPdfData(savedPo);
  };

  const handleToggleHoldOrder = (order, e) => {
    if (e) e.stopPropagation();
    if (!isAdmin) {
      alert("Only Admin role has permission to put orders on hold or resume them!");
      return;
    }

    const isOnHold = order.status === 'On Hold';
    const newStatus = isOnHold ? 'In Production' : 'On Hold';

    onUpdateOrder({
      ...order,
      status: newStatus
    });

    alert(`Order "${order.id} - ${order.jobName}" is now ${newStatus.toUpperCase()}.`);
  };

  const handleDeleteOrderClick = (order, e) => {
    if (e) e.stopPropagation();
    if (!isAdmin) {
      alert("Only Admin role has permission to delete orders!");
      return;
    }

    if (window.confirm(`Are you sure you want to permanently delete Order "${order.id} - ${order.jobName}"? This action cannot be undone.`)) {
      if (!onDeleteOrder) return;
      Promise.resolve(onDeleteOrder(order.id)).then((result) => {
        if (result && result.success) alert(`Order ${order.id} deleted.`);
      });
    }
  };

  const handleAdminClose = (order, event) => {
    if (event) event.stopPropagation();
    if (!isAdminRole(currentUser)) {
      alert('Only Admin can manually close an order.');
      return;
    }
    const reason = window.prompt(`Close order ${order.id} at your discretion.\nThis overrides the ±10% auto-close rule.\nEnter the reason.`);
    if (!reason || !reason.trim()) return;
    if (!window.confirm(`Close ${order.id} as Completed?\n\n${reason.trim()}`)) return;
    if (onManualCloseOrder) onManualCloseOrder(order, reason.trim());
  };

  const handleAdminReopen = (order, event) => {
    if (event) event.stopPropagation();
    if (!isAdminRole(currentUser)) {
      alert('Only Admin can reopen an order.');
      return;
    }
    const reason = window.prompt(`Reopen order ${order.id}?\nEnter the reason.`);
    if (!reason || !reason.trim()) return;
    if (!window.confirm(`Reopen ${order.id}?\n\n${reason.trim()}`)) return;
    if (onManualReopenOrder) onManualReopenOrder(order, reason.trim());
  };

  // Filter orders. The CSV uses this full list, not the page on screen.
  const filteredOrders = filterOrdersLikeManagement(orders, {
    searchTerm,
    statusFilter,
    structureOf: getSubstrateStructure,
  });

  const handleDownloadCsvReport = async (kind) => {
    setCsvMenuOpen(false);
    let retiredBarcodes = [];
    try {
      retiredBarcodes = await loadDeletedBarcodes();
    } catch {
      retiredBarcodes = [];
    }
    downloadOrderCsvReport({
      kind,
      today: new Date(),
      orders,
      includeOrders: filteredOrders,
      jobMasters,
      inventory,
      inventoryRolls,
      retiredBarcodes,
      productionRecords,
      sfgGoods,
      deliveryChallans,
      dispatchShipments,
      orderCloseSettings,
      storeIssues: storeIssueTransactions,
      allocationChoices: allocationDrafts,
      structureOf: getSubstrateStructure,
      blockerContext: reminderContext,
      extraPrintPercent,
      stockReservationEnabled: stockReservationEnabled === true,
    });
  };

  const ordersPagination = usePagination(filteredOrders, 50);

  const delayedOrdersCount = (orders || []).filter(o => isOrderOverdue(o)).length;
  const nearingDeadlineCount = (orders || []).filter(o => isOrderNearingDeadline(o)).length;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      {/* Generated Purchase Order PDF Modal Preview */}
      {activePoPdfData && (
        <PurchaseOrderPDF 
          poData={activePoPdfData} 
          vendors={vendors}
          inventory={inventory}
          onClose={() => setActivePoPdfData(null)} 
        />
      )}

      <div className="hide-on-print" style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
        {/* Top Actions Bar */}
        <div className="glass-panel" style={{ padding: '14px 20px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
          <button className="btn-secondary" onClick={onNavigateToPunching} style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}>
            <Plus size={16} /> Punch New Order
          </button>
          
          <button 
            className={`btn-primary ${selectedRequirements.length > 0 ? '' : 'btn-disabled'}`}
            onClick={handleOpenPoModal}
            title={selectedRequirements.length > 0 ? "Issue Consolidated Purchase Order for selected material requirements" : "Select at least 1 material requirement line first"}
            style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.85rem' }}
          >
            <FileText size={16} /> Issue Vendor PO ({selectedRequirements.length} Lines Selected)
          </button>
        </div>

        {/* SUB-TAB NAVIGATION BAR */}
        <div style={{ 
          display: 'flex', 
          gap: '8px', 
          background: 'rgba(241, 245, 249, 0.8)', 
          padding: '6px', 
          borderRadius: '10px', 
          border: '1px solid var(--border-color)',
          flexWrap: 'wrap'
        }}>
          <button
            type="button"
            className={`btn-secondary ${activeSubTab === 'orders' ? 'active' : ''}`}
            style={{
              flex: '1',
              minWidth: '220px',
              padding: '10px 18px',
              fontSize: '0.88rem',
              fontWeight: activeSubTab === 'orders' ? '700' : '600',
              background: activeSubTab === 'orders' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'orders' ? 'var(--primary-brand)' : 'var(--text-secondary)',
              border: activeSubTab === 'orders' ? '1px solid #cbd5e1' : '1px solid transparent',
              borderRadius: '8px',
              boxShadow: activeSubTab === 'orders' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              cursor: 'pointer'
            }}
            onClick={() => chooseOrderTab('orders')}
          >
            <ShoppingBag size={18} />
            <span>Orders & Jobs Breakdown</span>
            <span style={{
              background: activeSubTab === 'orders' ? '#eff6ff' : '#e2e8f0',
              color: activeSubTab === 'orders' ? '#1d4ed8' : '#475569',
              padding: '2px 8px',
              borderRadius: '9999px',
              fontSize: '0.75rem',
              fontWeight: '800'
            }}>
              {(orders || []).length} Orders
            </span>
            {delayedOrdersCount > 0 && (
              <span style={{
                background: '#fee2e2',
                color: '#dc2626',
                padding: '2px 7px',
                borderRadius: '9999px',
                fontSize: '0.72rem',
                fontWeight: '800'
              }}>
                {delayedOrdersCount} Overdue
              </span>
            )}
          </button>

          <button
            type="button"
            className={`btn-secondary ${activeSubTab === 'requirements' ? 'active' : ''}`}
            style={{
              flex: '1',
              minWidth: '260px',
              padding: '10px 18px',
              fontSize: '0.88rem',
              fontWeight: activeSubTab === 'requirements' ? '700' : '600',
              background: activeSubTab === 'requirements' ? '#ffffff' : 'transparent',
              color: activeSubTab === 'requirements' ? 'var(--primary-brand)' : 'var(--text-secondary)',
              border: activeSubTab === 'requirements' ? '1px solid #cbd5e1' : '1px solid transparent',
              borderRadius: '8px',
              boxShadow: activeSubTab === 'requirements' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              gap: '8px',
              cursor: 'pointer'
            }}
            onClick={() => chooseOrderTab('requirements')}
          >
            <Layers size={18} />
            <span>Consolidated Raw Material Requirements</span>
            {reqMetrics.shortageLines > 0 ? (
              <span style={{
                background: '#fee2e2',
                color: '#b91c1c',
                border: '1px solid #fca5a5',
                padding: '2px 8px',
                borderRadius: '9999px',
                fontSize: '0.75rem',
                fontWeight: '800'
              }}>
                {reqMetrics.shortageLines} Pending / Shortage
              </span>
            ) : (
              <span style={{
                background: '#dcfce7',
                color: '#15803d',
                padding: '2px 8px',
                borderRadius: '9999px',
                fontSize: '0.75rem',
                fontWeight: '800'
              }}>
                All Stocked
              </span>
            )}
            {selectedRequirements.length > 0 && (
              <span style={{
                background: '#3b82f6',
                color: '#ffffff',
                padding: '2px 8px',
                borderRadius: '9999px',
                fontSize: '0.75rem',
                fontWeight: '800'
              }}>
                {selectedRequirements.length} Selected
              </span>
            )}
          </button>
        </div>

        {/* TAB 1: ALL ORDERS & JOB BREAKDOWN */}
        {activeSubTab === 'orders' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* Red Delay Alert Notification if delayed orders exist */}
            {delayedOrdersCount > 0 && (
              <div style={{
                background: 'linear-gradient(135deg, #ffffff 0%, #fffbfb 100%)',
                border: '1px solid #fecaca',
                borderLeft: '4px solid #dc2626',
                padding: '14px 18px',
                borderRadius: '10px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
                boxShadow: '0 2px 6px -2px rgba(220, 38, 38, 0.06)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '8px',
                    background: '#fee2e2',
                    color: '#dc2626',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <AlertTriangle size={18} />
                  </div>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <h4 style={{ fontSize: '0.92rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                        Delivery Deadline Overdue
                      </h4>
                      <span style={{
                        background: '#fee2e2',
                        color: '#dc2626',
                        border: '1px solid #fca5a5',
                        fontSize: '0.72rem',
                        fontWeight: '800',
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em'
                      }}>
                        {delayedOrdersCount} {delayedOrdersCount === 1 ? 'Order' : 'Orders'} Highlighted in Red
                      </span>
                    </div>
                    <p style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px', margin: 0 }}>
                      Orders have crossed target delivery deadlines. Ensure vendor raw materials and printing cylinders are allocated.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Amber Nearing Deadline Alert Notification */}
            {nearingDeadlineCount > 0 && (
              <div style={{
                background: 'linear-gradient(135deg, #ffffff 0%, #fffdf7 100%)',
                border: '1px solid #fde68a',
                borderLeft: '4px solid #f59e0b',
                padding: '14px 18px',
                borderRadius: '10px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
                boxShadow: '0 2px 6px -2px rgba(245, 158, 11, 0.06)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                  <div style={{
                    width: '34px',
                    height: '34px',
                    borderRadius: '8px',
                    background: '#fef3c7',
                    color: '#d97706',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0
                  }}>
                    <Clock size={18} />
                  </div>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <h4 style={{ fontSize: '0.92rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                        Orders Nearing Target Deadline
                      </h4>
                      <span style={{
                        background: '#fef3c7',
                        color: '#b45309',
                        border: '1px solid #fde68a',
                        fontSize: '0.72rem',
                        fontWeight: '800',
                        padding: '2px 8px',
                        borderRadius: '9999px',
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em'
                      }}>
                        {nearingDeadlineCount} {nearingDeadlineCount === 1 ? 'Order' : 'Orders'} (≤ 4 Days Remaining)
                      </span>
                    </div>
                    <p style={{ fontSize: '0.8rem', color: '#64748b', marginTop: '2px', margin: 0 }}>
                      Orders are within 4 days of scheduled dispatch. Ensure printing cylinders and materials are loaded on machine schedule.
                    </p>
                  </div>
                </div>
              </div>
            )}

            {/* Filter Toolbar */}
            <div className="glass-panel" style={{ padding: '16px 20px', display: 'flex', gap: '16px', alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flex: '1', minWidth: '240px' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '11px', color: 'var(--text-muted)' }} />
                <input 
                  type="text"
                  className="form-control"
                  style={{ paddingLeft: '36px' }}
                  placeholder="Search order ID, job name, client, or film structure..."
                  value={searchTerm}
                  onChange={e => setSearchTerm(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>Filter Status:</span>
                <SearchableSelect className="form-control" style={{ width: '240px' }} value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                  <option value="ALL">Active orders ({(orders || []).filter(o => o && o.status !== 'Completed').length})</option>
                  <option value="COMPLETED">Completed ({(orders || []).filter(o => o?.status === 'Completed').length})</option>
                  <option value="DELAYED">⚠️ Overdue / Delayed ({delayedOrdersCount})</option>
                  <option value="NEARING_DEADLINE">⏳ Nearing Deadline (≤4 Days) ({nearingDeadlineCount})</option>
                  <option value="ON_HOLD">⏸️ On Hold Orders</option>
                  <option value="PENDING_PO">Pending PO Issuance</option>
                </SearchableSelect>
              </div>
              {isAdminRole(currentUser) && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>
                  <input
                    type="checkbox"
                    checked={orderCloseSettings.enabled !== false}
                    onChange={(event) => onSaveOrderCloseSettings?.({
                      ...orderCloseSettings,
                      enabled: event.target.checked
                    })}
                  />
                  Auto-close within ±
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={orderCloseSettings.tolerancePct}
                    onChange={(event) => onSaveOrderCloseSettings?.({
                      ...orderCloseSettings,
                      tolerancePct: Number(event.target.value) || 10
                    })}
                    style={{ width: '64px' }}
                  />
                  %
                </label>
              )}

              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)', fontWeight: '500' }}>Vendor:</span>
                <SearchableSelect className="form-control" style={{ width: '180px' }} value={vendorFilter} onChange={e => setVendorFilter(e.target.value)}>
                  <option value="ALL">All Preferred Vendors</option>
                  {(vendors || []).map(v => (
                    <option key={v.id} value={v.companyName}>{v.companyName}</option>
                  ))}
                </SearchableSelect>
              </div>

              <div style={{ position: 'relative', zIndex: csvMenuOpen ? 40 : undefined }}>
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="download-order-csv"
                  aria-expanded={csvMenuOpen}
                  aria-haspopup="menu"
                  title="Download every order matching the current search and status filter, not only this page"
                  onClick={() => setCsvMenuOpen((open) => !open)}
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', fontWeight: '700' }}
                >
                  <Download size={16} /> Download CSV Report
                </button>
                {csvMenuOpen && (
                  <div
                    role="menu"
                    data-testid="download-order-csv-menu"
                    style={{
                      position: 'absolute',
                      top: 'calc(100% + 6px)',
                      right: 0,
                      zIndex: 30,
                      minWidth: '240px',
                      background: '#ffffff',
                      border: '1px solid #cbd5e1',
                      borderRadius: '8px',
                      boxShadow: '0 8px 24px rgba(15, 23, 42, 0.12)',
                      padding: '6px',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '4px'
                    }}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      className="btn-secondary"
                      data-testid="download-pending-orders-csv"
                      onClick={() => handleDownloadCsvReport('pending')}
                      style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                    >
                      Pending Orders
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      className="btn-secondary"
                      data-testid="download-overdue-orders-csv"
                      onClick={() => handleDownloadCsvReport('overdue')}
                      style={{ justifyContent: 'flex-start', textAlign: 'left' }}
                    >
                      Overdue Orders (Delayed)
                    </button>
                  </div>
                )}
              </div>
            </div>

            {!deadlineBannerHidden && activeSubTab === 'orders' && (
              <DeadlineReminderBanner
                reminders={printingDeadlineReminders}
                leadDays={printingLeadDays}
                userKey={currentUser?.id || currentUser?.email || ''}
                canPlanPrinting={canPlanPrinting}
                onOpenOrder={(order) => {
                  setSearchTerm(order.id);
                  setExpandedOrders((prev) => ({ ...prev, [order.id]: true }));
                  pushSlugState('orders', { id: order.id });
                }}
                onPlanPrinting={onPlanPrinting}
                onDismiss={() => setDeadlineBannerHidden(true)}
              />
            )}
            {canManageOrderDeadline(currentUser) && activeSubTab === 'orders' && (
              <PrintingDeadlineSummaryCard
                summary={printingDeadlineSummary}
                leadDays={printingLeadDays}
                userKey={currentUser?.id || currentUser?.email || ''}
                onOpenOrder={(order) => {
                  setSearchTerm(order.id);
                  setExpandedOrders((prev) => ({ ...prev, [order.id]: true }));
                  pushSlugState('orders', { id: order.id });
                }}
              />
            )}

            {/* Orders List with Itemized Raw Material Requirements Drawer */}
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {ordersPagination.paginatedItems.map(order => {
                const statusInfo = getOrderStatusInfo(order);
                const stageInfo = getOrderStageInfo(order, sfgGoods, productionRecords, {
                  challans: deliveryChallans,
                  shipments: dispatchShipments,
                  settings: orderCloseSettings,
                  jobMasters
                });
                const isOverdue = statusInfo.isOverdue;
                const isNearing = statusInfo.isNearingDeadline;
                const isExpanded = expandedOrders[order.id];
                const printedSfgPlan = materialPlanFor(order);
                const reqs = printedSfgPlan.requirements;
                const allocationChoice = choiceForOrder(order);
                const selectableReqs = reqs.filter((req) => !isSupersededMaterialLine(req));
                const allReqsSelected = selectableReqs.length > 0 && selectableReqs.every(r => selectedReqIds[requirementStockKey(order.id, r)]);

                const cardBorder = isOverdue ? '2px solid #ef4444' : (isNearing ? '2px solid #f59e0b' : '1px solid var(--border-color)');
                const cardBg = isOverdue ? '#fef2f2' : (isNearing ? '#fffbeb' : 'transparent');

                return (
                  <div 
                    key={order.id} 
                    className={`glass-panel ${isOverdue ? 'row-delayed-highlight' : ''}`}
                    style={{ padding: '0', overflow: 'hidden', border: cardBorder }}
                  >
                    {/* Order Header Row */}
                    <div 
                      className="order-header-row"
                      style={{ 
                        padding: '16px 20px', 
                        display: 'flex',
                        alignItems: 'center',
                        background: cardBg,
                        transition: 'background 0.2s ease',
                        cursor: 'pointer'
                      }}
                      onClick={() => toggleExpandOrder(order.id)}
                    >
                      <div className="order-card-header-grid">
                        {/* Chevron Toggle */}
                        <div style={{ color: 'var(--text-muted)', display: 'flex', alignItems: 'center', flexShrink: 0 }}>
                          {isExpanded ? <ChevronDown size={20} /> : <ChevronRight size={20} />}
                        </div>

                        {/* Left Column: Job Details */}
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '6px', minWidth: '0', flex: '1 1 280px' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
                            <span className="order-id-badge" style={{ 
                              background: isOverdue ? 'rgba(239, 68, 68, 0.15)' : (isNearing ? 'rgba(245, 158, 11, 0.15)' : 'var(--accent-light)'),
                              color: isOverdue ? '#dc2626' : (isNearing ? '#b45309' : 'var(--primary-brand)'),
                              border: isOverdue ? '1px solid rgba(239, 68, 68, 0.25)' : (isNearing ? '1px solid rgba(245, 158, 11, 0.25)' : '1px solid var(--border-color)')
                            }}>
                              {order.id}
                            </span>
                            <h3 style={{ fontSize: '1.05rem', fontWeight: '800', margin: '0', wordBreak: 'break-word', color: 'var(--text-primary)' }} title={order.jobName}>
                              {order.jobName}
                            </h3>
                            {isOverdue && <span className="badge-delayed-tag">OVERDUE</span>}
                            {isNearing && (
                              <span className="badge-delayed-tag" style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a' }}>
                                NEARING DEADLINE ({statusInfo.daysRemaining === 0 ? 'TODAY' : `${statusInfo.daysRemaining}D LEFT`})
                              </span>
                            )}
                            {(order.hasVariants || (Array.isArray(order.variants) && order.variants.length > 0)) && (
                              <span className="badge-variant-tag" style={{ background: '#f3e8ff', color: '#7e22ce', border: '1px solid #d8b4fe', padding: '2px 8px', borderRadius: '4px', fontSize: '0.75rem', fontWeight: '800', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                                🎨 {order.variants?.length || 0} Variants
                              </span>
                            )}
                            {(order.ocnNumber || order.jobDetails?.ocnNumber) && (
                              <span 
                                className="badge-ocn-tag" 
                                style={{ 
                                  background: '#eff6ff', 
                                  color: '#1d4ed8', 
                                  border: '1px solid #bfdbfe', 
                                  padding: '2px 8px', 
                                  borderRadius: '4px', 
                                  fontSize: '0.75rem', 
                                  fontWeight: '800', 
                                  display: 'inline-flex', 
                                  alignItems: 'center', 
                                  gap: '4px',
                                  cursor: onNavigateToPunching ? 'pointer' : 'default'
                                }}
                                title="Linked Order Confirmation Note (OCN). Click to view in OCN Register"
                                onClick={(e) => {
                                  if (onNavigateToPunching) {
                                    e.stopPropagation();
                                    onNavigateToPunching({ view: 'ocns', search: order.ocnNumber || order.jobDetails?.ocnNumber });
                                  }
                                }}
                              >
                                📄 {order.ocnNumber || order.jobDetails?.ocnNumber}
                              </span>
                            )}
                            {/* SFG/FG Production Stage Badge */}
                            <span 
                              className="stage-badge" 
                              style={{ 
                                padding: '3px 10px', 
                                borderRadius: '6px', 
                                fontSize: '0.75rem', 
                                fontWeight: '800', 
                                display: 'inline-flex', 
                                alignItems: 'center', 
                                gap: '5px',
                                boxShadow: '0 1px 2px rgba(0,0,0,0.04)',
                                ...stageInfo.badgeStyle 
                              }}
                              title={`Current SFG/FG Production Stage: ${stageInfo.stage}`}
                            >
                              {stageInfo.stageLabel}
                            </span>
                          </div>
                          
                          <div style={{ display: 'flex', gap: '14px', fontSize: '0.8rem', color: 'var(--text-secondary)', flexWrap: 'wrap', alignItems: 'center' }}>
                            <span>Client: <strong style={{ color: 'var(--text-primary)' }}>{order.clientName}</strong></span>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              Structure: <span style={{ background: '#f1f5f9', padding: '1px 6px', borderRadius: '4px', fontWeight: '600', color: '#1e293b' }}>{getSubstrateStructure(order)}</span>
                            </span>
                            <span>Qty: <strong style={{ color: 'var(--text-primary)' }}>{(order.orderQtyKg ?? 0).toLocaleString()} kg</strong></span>
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                              Form:
                              <span
                                style={{
                                  padding: '2px 8px',
                                  fontSize: '0.74rem',
                                  fontWeight: '700',
                                  borderRadius: '4px',
                                  border: `1px solid ${getMaterialForm(order).includes('Pouch') ? '#93c5fd' : '#86efac'}`,
                                  background: getMaterialForm(order).includes('Pouch') ? '#eff6ff' : '#f0fdf4',
                                  color: getMaterialForm(order).includes('Pouch') ? '#1d4ed8' : '#15803d'
                                }}
                                title="Form specified in Job Master"
                              >
                                {getMaterialForm(order)}
                              </span>
                            </span>
                          </div>

                          {/* Visual Bird's-Eye Stage Flow Pipeline Tracker */}
                          <div style={{ marginTop: '4px', display: 'flex', flexDirection: 'column', gap: '5px' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' }}>
                              <span style={{ fontSize: '0.68rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase', letterSpacing: '0.04em', marginRight: '2px' }}>
                                Stage Track:
                              </span>
                              {stageInfo.pipeline.map((step, idx) => (
                                <React.Fragment key={step.id}>
                                  <div 
                                    style={{ 
                                      display: 'inline-flex', 
                                      alignItems: 'center', 
                                      gap: '4px',
                                      padding: '2px 7px',
                                      borderRadius: '12px',
                                      fontSize: '0.71rem',
                                      fontWeight: step.isCurrent ? '800' : (step.isCompleted ? '700' : '600'),
                                      background: step.isCurrent 
                                        ? '#eff6ff' 
                                        : (step.isCompleted ? '#f0fdf4' : '#f8fafc'),
                                      color: step.isCurrent 
                                        ? '#1d4ed8' 
                                        : (step.isCompleted ? '#166534' : '#94a3b8'),
                                      border: step.isCurrent 
                                        ? '1.5px solid #3b82f6' 
                                        : (step.isCompleted ? '1px solid #bbf7d0' : '1px dashed #cbd5e1')
                                    }}
                                    title={`Stage ${idx + 1}: ${step.label} (${step.isCompleted ? 'Completed' : (step.isCurrent ? 'Active Stage' : 'Pending')})`}
                                  >
                                    {step.isCompleted ? (
                                      <CheckCircle2 size={11} color="#16a34a" />
                                    ) : step.isCurrent ? (
                                      <span style={{ width: '7px', height: '7px', borderRadius: '50%', background: '#2563eb', display: 'inline-block', boxShadow: '0 0 0 2px #bfdbfe' }} />
                                    ) : (
                                      <span style={{ width: '6px', height: '6px', borderRadius: '50%', background: '#cbd5e1', display: 'inline-block' }} />
                                    )}
                                    <span>{step.label}</span>
                                  </div>
                                  {idx < stageInfo.pipeline.length - 1 && (
                                    <span style={{ color: step.isCompleted ? '#86efac' : '#cbd5e1', fontSize: '0.7rem', fontWeight: 'bold' }}>➔</span>
                                  )}
                                </React.Fragment>
                              ))}
                            </div>

                            {/* Active Stock Breakdown Pills */}
                            {readyForDispatchLots(stageInfo).length > 0 && (
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', fontSize: '0.73rem', marginTop: '2px' }}>
                                <span style={{ color: '#6d28d9', fontWeight: '700' }}>
                                  Ready for dispatch ({stageInfo.fgAvailableKg.toFixed(1)} kg):
                                </span>
                                {readyForDispatchLots(stageInfo).map(lot => (
                                  <span 
                                    key={lot.id}
                                    style={{
                                      background: lot.rollType === 'FG' ? '#f5f3ff' : '#f0fdf4',
                                      color: lot.rollType === 'FG' ? '#6d28d9' : '#15803d',
                                      border: lot.rollType === 'FG' ? '1px solid #ddd6fe' : '1px solid #bbf7d0',
                                      padding: '1px 7px',
                                      borderRadius: '4px',
                                      fontWeight: '700',
                                      fontSize: '0.7rem',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: '4px'
                                    }}
                                    title={`${lot.sfgBatchCode} | ${lot.stage} | Bay: ${lot.storageBay}`}
                                  >
                                    <strong>{lot.sfgBatchCode}</strong>: {lot.availableKg.toFixed(1)} kg ({lot.storageBay})
                                  </span>
                                ))}
                                {stageInfo.totalDispatchedKg > 0 && (
                                  <span style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', padding: '1px 7px', borderRadius: '4px', fontWeight: '700', fontSize: '0.7rem' }}>
                                    🚚 Dispatched: {stageInfo.totalDispatchedKg.toFixed(1)} kg
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          {(order.orderComments || order.comments || order.notes || order.jobDetails?.orderComments || order.jobDetails?.comments) && (
                            <div style={{ marginTop: '4px', fontSize: '0.78rem', background: '#fffbebf0', color: '#92400e', border: '1px solid #fde68a', borderRadius: '6px', padding: '4px 8px', display: 'flex', alignItems: 'center', gap: '6px', fontWeight: '600' }}>
                              <span>💬 <strong>Comment:</strong> {order.orderComments || order.comments || order.notes || order.jobDetails?.orderComments || order.jobDetails?.comments}</span>
                            </div>
                          )}
                        </div>

                        {/* Right Container: Target Date, Status & Actions */}
                        <div className="order-card-meta-actions">
                          {/* Target Date */}
                          <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', minWidth: '95px' }}>
                            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textTransform: 'uppercase', letterSpacing: '0.05em', fontWeight: '600', whiteSpace: 'nowrap' }}>Target Delivery</span>
                            <span style={{ 
                              fontWeight: '800', 
                              fontSize: '0.92rem', 
                              whiteSpace: 'nowrap',
                              color: isOverdue ? '#dc2626' : (isNearing ? '#b45309' : 'var(--text-primary)') 
                            }}>
                              {order.targetDeliveryDate}
                            </span>
                          </div>

                          {/* Status */}
                          <div style={{ display: 'flex', alignItems: 'center', minWidth: '95px' }}>
                            {order.status === 'On Hold' ? (
                              <span className="badge badge-warning" style={{ fontSize: '0.75rem', padding: '4px 10px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.03em', minWidth: '95px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                ⏸️ ON HOLD
                              </span>
                            ) : isOverdue ? (
                              <span className="badge badge-warning" style={{ background: '#fee2e2', color: '#dc2626', border: '1px solid #fca5a5', fontSize: '0.75rem', padding: '4px 10px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.03em', minWidth: '95px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                ⚠️ OVERDUE
                              </span>
                            ) : isNearing ? (
                              <span className="badge badge-warning" style={{ background: '#fef3c7', color: '#b45309', border: '1px solid #fde68a', fontSize: '0.75rem', padding: '4px 10px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.03em', minWidth: '95px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                ⏳ NEARING DEADLINE
                              </span>
                            ) : (
                              <span className="badge badge-us" style={{ fontSize: '0.75rem', padding: '4px 10px', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.03em', minWidth: '95px', textAlign: 'center', whiteSpace: 'nowrap' }}>
                                {order.status || 'In Progress'}
                              </span>
                            )}
                          </div>

                          {/* Actions */}
                          <div 
                            className="order-card-right-section"
                            style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
                            onClick={e => e.stopPropagation()}
                          >
                            {order.status !== 'Completed' && (
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '6px 12px', fontSize: '0.78rem', color: '#047857', borderColor: '#a7f3d0', background: '#ecfdf5', borderRadius: '6px', fontWeight: '600', whiteSpace: 'nowrap' }}
                                onClick={(e) => handleMarkJobCompleted(order, e)}
                                title="Mark Job Completed (Requires Approved Production Record)"
                              >
                                <CheckCircle2 size={13} /> Complete
                              </button>
                            )}
                            {isAdminRole(currentUser) && order.status !== 'Completed' && (
                              <button
                                className="btn-secondary"
                                style={{ padding: '6px 12px', fontSize: '0.78rem', color: '#7c2d12', borderColor: '#fdba74', background: '#fff7ed', borderRadius: '6px', fontWeight: '700', whiteSpace: 'nowrap' }}
                                onClick={(e) => handleAdminClose(order, e)}
                                title="Admin only. Closes the order even outside the ±10% band."
                              >
                                Admin close
                              </button>
                            )}
                            {isAdminRole(currentUser) && order.status === 'Completed' && (
                              <button
                                className="btn-secondary"
                                style={{ padding: '6px 12px', fontSize: '0.78rem', borderRadius: '6px', fontWeight: '700', whiteSpace: 'nowrap' }}
                                onClick={(e) => handleAdminReopen(order, e)}
                                title="Admin only. Reopen is a default and can be changed."
                              >
                                Reopen
                              </button>
                            )}

                            {isAdmin && (
                              <>
                                <button 
                                  className="btn-secondary" 
                                  style={{ padding: '6px 12px', fontSize: '0.78rem', color: '#0284c7', borderColor: '#bae6fd', background: '#f0f9ff', borderRadius: '6px', fontWeight: '600', whiteSpace: 'nowrap' }}
                                  onClick={(e) => handleOpenEditOrderModal(order, e)}
                                  title="Edit Order Details (Admin Only)"
                                >
                                  <Pencil size={13} /> Edit
                                </button>

                                <button 
                                  className="btn-secondary" 
                                  style={{ padding: '6px 12px', fontSize: '0.78rem', borderRadius: '6px', fontWeight: '600', whiteSpace: 'nowrap' }}
                                  onClick={(e) => handleToggleHoldOrder(order, e)}
                                  title={order.status === 'On Hold' ? 'Resume Order' : 'Put Order On Hold'}
                                >
                                  {order.status === 'On Hold' ? <PlayCircle size={13} /> : <PauseCircle size={13} />}
                                  {order.status === 'On Hold' ? 'Resume' : 'Hold'}
                                </button>

                                <button 
                                  className="btn-secondary" 
                                  style={{ padding: '6px 12px', fontSize: '0.78rem', color: '#dc2626', borderColor: '#fecaca', borderRadius: '6px', fontWeight: '600', whiteSpace: 'nowrap' }}
                                  onClick={(e) => handleDeleteOrderClick(order, e)}
                                  title="Delete Order"
                                >
                                  <Trash2 size={13} /> Delete
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>

                    {!isExpanded && (
                      <OrderDeadlineReminder
                        order={order}
                        stageInfo={stageInfo}
                        currentUser={currentUser}
                        canPlanPrinting={canPlanPrinting}
                        onPlanPrinting={onPlanPrinting}
                        onSaved={onOrderDeadlineSaved}
                        variant="inline"
                        reminderContext={{ ...reminderContext, leadDays: printingLeadDays }}
                      />
                    )}

                    {/* Expandable Drawer: Itemized Raw Material Breakdown or Cylinder Engraving Specs */}
                    {isExpanded && (
                      <div style={{ padding: '16px 20px', background: '#ffffff', borderTop: '1px solid var(--border-color)' }}>
                        <OrderDeadlineReminder
                          order={order}
                          stageInfo={stageInfo}
                          currentUser={currentUser}
                          canPlanPrinting={canPlanPrinting}
                          onPlanPrinting={onPlanPrinting}
                          onSaved={onOrderDeadlineSaved}
                          variant="detail"
                          reminderContext={{ ...reminderContext, leadDays: printingLeadDays }}
                        />
                        {order.isCylinderOrder || order.orderType === 'Rotogravure Cylinder' || order.materialFormat === 'Rotogravure Cylinder' ? (
                          <div>
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '10px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Layers size={18} style={{ color: '#0284c7' }} />
                                <h4 style={{ fontSize: '0.92rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                                  🔩 ROTOGRAVURE CYLINDER ENGRAVING & PO SPECIFICATIONS
                                </h4>
                                <span style={{ background: '#e0f2fe', color: '#0369a1', fontSize: '0.72rem', fontWeight: '800', padding: '2px 8px', borderRadius: '4px', border: '1px solid #bae6fd' }}>
                                  Engraver Work Order
                                </span>
                              </div>

                              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                                {order.poIssued ? (
                                  <button 
                                    type="button" 
                                    className="btn-secondary"
                                    style={{ padding: '6px 12px', fontSize: '0.8rem', fontWeight: '700', color: '#047857', background: '#ecfdf5', borderColor: '#a7f3d0' }}
                                    onClick={(e) => handleViewPoPdf(order.poNumber || order.engraverPoNo, e)}
                                  >
                                    <FileText size={14} /> View Engraver PO ({order.poNumber || order.engraverPoNo})
                                  </button>
                                ) : (
                                  <button 
                                    type="button" 
                                    className="btn-primary"
                                    style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', background: '#0284c7' }}
                                    onClick={(e) => handleIssueEngraverPo(order, e)}
                                  >
                                    <ShoppingBag size={14} /> Issue Purchase Order to Engraver
                                  </button>
                                )}

                                {order.status !== 'Completed' && (
                                  <button 
                                    type="button" 
                                    className="btn-secondary"
                                    style={{ padding: '6px 12px', fontSize: '0.8rem', fontWeight: '700', color: '#047857', background: '#ecfdf5', borderColor: '#a7f3d0' }}
                                    onClick={(e) => handleReceiveCylinderInward(order, e)}
                                  >
                                    <PackageCheck size={14} /> Inward GRN / Receive Cylinder
                                  </button>
                                )}
                              </div>
                            </div>

                            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '12px', background: '#f8fafc', padding: '14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                              <div>
                                <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Cylinder Set SKU</span>
                                <strong style={{ fontSize: '0.9rem', color: '#0f172a' }}>{order.cylinderDetails?.sku || order.jobName}</strong>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Assigned Engraver Vendor</span>
                                <strong style={{ fontSize: '0.9rem', color: '#0284c7', display: 'flex', alignItems: 'center', gap: '4px' }}>
                                  <Building2 size={14} /> {order.engraverName || order.cylinderDetails?.engraverName || 'Jindal Engravers, Mathura'}
                                </strong>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Colors Count</span>
                                <strong style={{ fontSize: '0.9rem', color: '#0f172a' }}>{order.cylinderDetails?.colorsCount || 8} Colors Set</strong>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Quoted Rate / Cost</span>
                                <strong style={{ fontSize: '0.9rem', color: '#059669' }}>
                                  ₹ {(order.cylinderDetails?.totalAmount || (order.sellingPricePerKg * (order.orderQtyKg || 1)) || 35000).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                                </strong>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Engraving Status</span>
                                <span className="badge" style={{ background: order.status === 'Completed' ? '#dcfce7' : '#e0f2fe', color: order.status === 'Completed' ? '#15803d' : '#0369a1', fontWeight: '800', fontSize: '0.78rem' }}>
                                  {order.status === 'Completed' ? '✅ Received In Factory (Active)' : `⚙️ ${order.status || 'Under Engraving'}`}
                                </span>
                              </div>

                              <div>
                                <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Purchase Order (PO)</span>
                                <span style={{ fontSize: '0.82rem', fontWeight: '700', color: order.poIssued ? '#047857' : '#b45309' }}>
                                  {order.poIssued ? `✅ Issued: ${order.poNumber || order.engraverPoNo}` : '⚠️ Pending PO Issuance'}
                                </span>
                              </div>
                            </div>
                          </div>
                        ) : (
                          <>
                            {(Array.isArray(order.variants) && order.variants.length > 0) && (
                              <div style={{ marginBottom: '18px', background: '#faf5ff', padding: '14px 18px', borderRadius: '10px', border: '1px solid #e9d5ff' }}>
                                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '10px' }}>
                                  <h4 style={{ margin: 0, fontSize: '0.9rem', fontWeight: '800', color: '#6b21a8', display: 'flex', alignItems: 'center', gap: '6px' }}>
                                    🎨 ORDER VARIANTS / FLAVORS BREAKDOWN (Total Order Weight: {(order.orderQtyKg || 0).toLocaleString()} kg)
                                  </h4>
                                  <span style={{ fontSize: '0.78rem', fontWeight: '700', color: '#7e22ce', background: '#f3e8ff', padding: '2px 8px', borderRadius: '4px' }}>
                                    {(order.variants || []).length} Variants Defined
                                  </span>
                                </div>
                                <div style={{ overflowX: 'auto', borderRadius: '8px', border: '1px solid #e9d5ff', background: '#ffffff' }}>
                                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.82rem' }}>
                                    <thead>
                                      <tr style={{ background: '#f3e8ff', color: '#581c87', textAlign: 'left' }}>
                                        <th style={{ padding: '8px 12px', width: '40px' }}>#</th>
                                        <th style={{ padding: '8px 12px' }}>Variant / Flavor SKU Name</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Allocated Weight (Kg)</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Weight Share</th>
                                        <th style={{ padding: '8px 12px' }}>Notes / Remarks</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {(order.variants || []).map((v, idx) => {
                                        const qty = parseFloat(v.allocatedQtyKg || 0);
                                        const total = parseFloat(order.orderQtyKg || 1);
                                        const pct = total > 0 ? ((qty / total) * 100).toFixed(1) : '0.0';
                                        return (
                                          <tr key={v.id || idx} style={{ borderBottom: '1px solid #f3e8ff' }}>
                                            <td style={{ padding: '8px 12px', fontWeight: '700', color: '#7e22ce' }}>{idx + 1}</td>
                                            <td style={{ padding: '8px 12px', fontWeight: '800', color: '#0f172a' }}>{v.variantName || '—'}</td>
                                            <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '800', color: '#6b21a8' }}>{(qty || 0).toLocaleString()} kg</td>
                                            <td style={{ padding: '8px 12px', textAlign: 'right', color: '#4c1d95', fontWeight: '700' }}>{pct}%</td>
                                            <td style={{ padding: '8px 12px', color: '#64748b' }}>{v.notes || '—'}</td>
                                          </tr>
                                        );
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            )}

                            {/* SFG & FG Production Stage Inventory Breakdown */}
                            <div style={{ marginBottom: '22px', background: '#f8fafc', padding: '16px 18px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <Box size={18} style={{ color: 'var(--primary-brand)' }} />
                                  <h4 style={{ fontSize: '0.88rem', fontWeight: '800', color: '#0f172a', margin: 0, textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                                    Ready for dispatch ({readyForDispatchLots(stageInfo).length} FG rolls)
                                  </h4>
                                </div>
                                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                  <span style={{ 
                                    padding: '3px 10px', 
                                    borderRadius: '6px', 
                                    fontSize: '0.76rem', 
                                    fontWeight: '800', 
                                    ...stageInfo.badgeStyle 
                                  }}>
                                    {stageInfo.stageLabel}
                                  </span>
                                  {onNavigateToProductionRecords && (
                                    <button
                                      type="button"
                                      className="btn-secondary"
                                      style={{ padding: '4px 10px', fontSize: '0.75rem', fontWeight: '700', color: 'var(--primary-brand)', background: '#ffffff', borderColor: '#cbd5e1' }}
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        onNavigateToProductionRecords();
                                      }}
                                    >
                                      View Production Records ➔
                                    </button>
                                  )}
                                </div>
                              </div>

                              {/* Quick Stage Metrics Summary Cards */}
                              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px', marginBottom: '14px' }}>
                                <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                  <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase' }}>Current Process Stage</div>
                                  <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#0f172a', marginTop: '2px' }}>{stageInfo.stage}</div>
                                </div>
                                <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                  <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase' }}>Ready for dispatch</div>
                                  <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#6d28d9', marginTop: '2px' }}>{stageInfo.fgAvailableKg.toFixed(1)} kg</div>
                                </div>
                                <div style={{ background: '#ffffff', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                                  <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase' }}>Dispatched Weight</div>
                                  <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#047857', marginTop: '2px' }}>{stageInfo.totalDispatchedKg.toFixed(1)} kg</div>
                                </div>
                              </div>

                              {readyForDispatchLots(stageInfo).length === 0 ? (
                                <div style={{ textAlign: 'center', padding: '18px', background: '#ffffff', borderRadius: '8px', border: '1px dashed #cbd5e1', color: '#64748b', fontSize: '0.82rem' }}>
                                  No finished goods are ready for dispatch. SFG that is still in process stays in the SFG store.
                                </div>
                              ) : (
                                <div style={{ overflowX: 'auto', borderRadius: '8px', border: '1px solid #e2e8f0', background: '#ffffff' }}>
                                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.8rem' }}>
                                    <thead>
                                      <tr style={{ background: '#f1f5f9', color: '#334155', textAlign: 'left' }}>
                                        <th style={{ padding: '8px 12px' }}>Batch / Roll Barcode</th>
                                        <th style={{ padding: '8px 12px' }}>Stage / Process</th>
                                        <th style={{ padding: '8px 12px' }}>Category</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Total Net (kg)</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Available (kg)</th>
                                        <th style={{ padding: '8px 12px', textAlign: 'right' }}>Dispatched (kg)</th>
                                        <th style={{ padding: '8px 12px' }}>Storage Bay</th>
                                        <th style={{ padding: '8px 12px' }}>Status</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {readyForDispatchLots(stageInfo).map((lot, lIdx) => (
                                        <tr key={lot.id || lIdx} style={{ borderBottom: '1px solid #f1f5f9' }}>
                                          <td style={{ padding: '8px 12px', fontWeight: '800', color: '#0f172a' }}>
                                            <span className="order-id-badge" style={{ fontSize: '0.74rem' }}>{lot.sfgBatchCode}</span>
                                          </td>
                                          <td style={{ padding: '8px 12px', fontWeight: '700', color: '#334155' }}>{lot.stage}</td>
                                          <td style={{ padding: '8px 12px' }}>
                                            <span style={{ 
                                              padding: '2px 6px', 
                                              borderRadius: '4px', 
                                              fontSize: '0.72rem', 
                                              fontWeight: '700',
                                              background: lot.rollType === 'FG' ? '#f5f3ff' : '#f0fdf4',
                                              color: lot.rollType === 'FG' ? '#6d28d9' : '#15803d',
                                              border: lot.rollType === 'FG' ? '1px solid #ddd6fe' : '1px solid #bbf7d0'
                                            }}>
                                              {lot.rollType === 'FG' ? 'Finished Goods (FG)' : 'Semi-Finished Goods (SFG)'}
                                            </span>
                                          </td>
                                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '700' }}>{lot.totalNetKg.toFixed(2)}</td>
                                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '800', color: lot.availableKg > 0 ? '#047857' : '#64748b' }}>
                                            {lot.availableKg.toFixed(2)}
                                          </td>
                                          <td style={{ padding: '8px 12px', textAlign: 'right', fontWeight: '700', color: lot.dispatchedKg > 0 ? '#0369a1' : '#64748b' }}>
                                            {lot.dispatchedKg.toFixed(2)}
                                          </td>
                                          <td style={{ padding: '8px 12px', color: '#475569', fontWeight: '600' }}>{lot.storageBay}</td>
                                          <td style={{ padding: '8px 12px' }}>
                                            <span style={{ 
                                              fontSize: '0.72rem', 
                                              fontWeight: '700', 
                                              padding: '2px 6px', 
                                              borderRadius: '4px',
                                              background: lot.status === 'Dispatched' ? '#ecfdf5' : (lot.status === 'Ready for Dispatch' ? '#f5f3ff' : '#eff6ff'),
                                              color: lot.status === 'Dispatched' ? '#047857' : (lot.status === 'Ready for Dispatch' ? '#6d28d9' : '#1d4ed8')
                                            }}>
                                              {lot.status}
                                            </span>
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                  </table>
                                </div>
                              )}
                            </div>

                            <PrintedSfgAllocationPanel
                              plan={printedSfgPlan}
                              mode={allocationChoice.mode}
                              partKg={allocationChoice.kg ?? ''}
                              onChange={(choice) => setAllocationDrafts((prev) => ({ ...prev, [order.id]: choice }))}
                              onReserve={(choice) => reservePrintedSfg(order, choice)}
                            />
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                                <Layers size={16} style={{ color: 'var(--primary-brand)' }} />
                                <h4 style={{ fontSize: '0.85rem', fontWeight: '700', textTransform: 'uppercase', color: 'var(--text-secondary)' }}>
                                  ITEMIZED RAW MATERIAL REQUIREMENTS ({reqs.length} ITEMS)
                                </h4>
                              </div>

                              <button 
                                className="btn-secondary" 
                                style={{ fontSize: '0.75rem', padding: '4px 8px' }}
                                onClick={(e) => { e.stopPropagation(); toggleSelectAllForOrder(order); }}
                              >
                                {allReqsSelected ? 'Deselect Order Materials' : 'Select All Materials for PO'}
                              </button>
                            </div>

                            <div className="table-responsive-wrapper" style={{ overflowX: 'auto', WebkitOverflowScrolling: 'touch', width: '100%', borderRadius: '8px', border: '1px solid var(--border-color)', background: '#ffffff' }}>
                              <table className="data-table" style={{ fontSize: '0.82rem', minWidth: '980px', width: '100%', margin: 0 }}>
                                <thead>
                                  <tr style={{ background: '#f8fafc' }}>
                                    <th style={{ width: '40px', whiteSpace: 'nowrap', textAlign: 'center' }}>Select</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '130px' }}>Material Description</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '85px' }}>Micron (µ)</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '125px' }}>Width (mm)</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '125px' }}>Gross Required (Kg)</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '220px' }}>{stockReservationEnabled ? 'Stock Check & Reservation' : 'Stock Check'}</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '130px', color: '#2563eb' }}>Balance Qty for PO (Kg)</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '170px' }}>Preferred Vendor</th>
                                    <th style={{ whiteSpace: 'nowrap', minWidth: '130px' }}>PO Status</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {reqs.map(req => {
                                    if (isSupersededMaterialLine(req)) {
                                      return (
                                        <tr key={requirementStockKey(order.id, req)} style={{ background: '#f8fafc', color: '#64748b' }}>
                                          <td />
                                          <td style={{ fontWeight: '700' }}>
                                            {req.filmType}
                                            <div style={{ fontSize: '0.72rem', color: '#9a3412', fontWeight: '800' }}>PO issued – superseded spec</div>
                                          </td>
                                          <td>{req.micron}</td>
                                          <td>{req.widthMm && req.widthMm !== '-' ? `${req.widthMm} mm` : '—'}</td>
                                          <td>Not counted ({req.qtyKg} kg was the old gross)</td>
                                          <td>{stockReservationEnabled ? 'Not reserved' : 'Not counted'}</td>
                                          <td><span className="badge" style={{ background: '#f1f5f9', color: '#64748b', fontWeight: '800' }}>0 kg</span></td>
                                          <td>{req.preferredVendor || '—'}</td>
                                          <td>{req.poNumber || 'PO issued'}</td>
                                        </tr>
                                      );
                                    }
                                    const isChecked = !!selectedReqIds[requirementStockKey(order.id, req)];
                                    const stockInfo = presentRequirementStock(req, getStockCheckForReq(req, order.id));

                                    return (
                                      <tr key={requirementStockKey(order.id, req)} style={{ background: isChecked ? '#eff6ff' : 'transparent' }}>
                                        <td style={{ textAlign: 'center' }}>
                                          <input 
                                            type="checkbox"
                                            style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                            checked={isChecked}
                                            onChange={() => toggleSelectReq(order.id, req)}
                                          />
                                        </td>
                                        <td style={{ fontWeight: '600', whiteSpace: 'nowrap' }}>{req.filmType}</td>
                                        <td>
                                          {req.widthMm !== '-' ? (
                                            <input 
                                              type="number"
                                              className="form-control"
                                              style={{ width: '60px', padding: '2px 4px', fontSize: '0.8rem', textAlign: 'center' }}
                                              value={req.micron}
                                              title="Edit Micron (µ)"
                                              onChange={(e) => handleUpdateReqField(order.id, req.id, 'micron', e.target.value)}
                                            />
                                          ) : (
                                            <span>{req.micron}</span>
                                          )}
                                        </td>
                                        <td>
                                          {req.widthMm !== '-' ? (
                                            <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                              <input 
                                                type="number"
                                                className="form-control"
                                                style={{ 
                                                  width: '85px', 
                                                  padding: '3px 6px', 
                                                  fontSize: '0.82rem', 
                                                  fontWeight: '700', 
                                                  textAlign: 'center', 
                                                  borderColor: '#3b82f6', 
                                                  background: '#eff6ff',
                                                  borderRadius: '6px'
                                                }}
                                                value={req.widthMm}
                                                title="Edit Raw Material Size / Width (mm). Weight will recalculate proportionally."
                                                onChange={(e) => handleUpdateReqField(order.id, req.id, 'widthMm', e.target.value)}
                                              />
                                              <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: '600' }}>mm</span>
                                            </div>
                                          ) : (
                                            <span style={{ color: 'var(--text-muted)' }}>—</span>
                                          )}
                                        </td>
                                        <td className="bold-val">
                                          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                            <input 
                                              type="number"
                                              step="0.1"
                                              className="form-control"
                                              style={{ width: '75px', padding: '3px 6px', fontSize: '0.82rem', fontWeight: '700', textAlign: 'right', borderRadius: '6px' }}
                                              value={req.qtyKg}
                                              title="Edit Gross Required Weight (kg)"
                                              onChange={(e) => handleUpdateReqField(order.id, req.id, 'qtyKg', e.target.value)}
                                            />
                                            <span style={{ fontSize: '0.75rem', color: '#64748b', fontWeight: '700' }}>kg</span>
                                            {req.extraPrint?.hasPrintLine && (
                                              <span data-testid="po-print-film-target" style={{ fontSize: '0.72rem', color: '#1d4ed8', fontWeight: 700, whiteSpace: 'nowrap' }}>
                                                {req.extraPrint.targetMeters != null ? `${Number(req.extraPrint.targetMeters).toLocaleString()} m ` : ''}
                                                <ExtraPrintIncludedNote percent={req.extraPrint.percent} />
                                              </span>
                                            )}
                                          </div>
                                        </td>

                                        {/* Stock Check & Reservation Status */}
                                        <td>
                                          {stockInfo?.isFullyAvailable ? (
                                            <div style={{ background: '#dcfce7', border: '1px solid #86efac', padding: '4px 8px', borderRadius: '6px', fontSize: '0.76rem', color: '#15803d', whiteSpace: 'nowrap' }}>
                                              <strong>✅ {stockInfo.reservedKg ?? 0} kg / {stockInfo.reqQty ?? req.qtyKg ?? 0} kg in stock</strong>
                                              <div style={{ fontSize: '0.7rem', color: '#166534' }}>
                                                {stockReservationEnabled ? 'Fully Reserved for Order (No PO Required)' : 'In stock (No PO Required)'}
                                              </div>
                                            </div>
                                          ) : stockInfo?.isPartiallyAvailable ? (
                                            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', padding: '4px 8px', borderRadius: '6px', fontSize: '0.76rem', color: '#047857', whiteSpace: 'nowrap' }}>
                                              <strong>🟢 {stockInfo.reservedKg ?? 0} kg out of {stockInfo.reqQty ?? req.qtyKg ?? 0} kg available</strong>
                                              <div style={{ fontSize: '0.7rem', color: '#065f46' }}>
                                                {stockReservationEnabled
                                                  ? `${stockInfo.reservedKg ?? 0} kg Reserved for Order`
                                                  : `${stockInfo.balanceKg ?? 0} kg still to purchase`}
                                              </div>
                                            </div>
                                          ) : (
                                            <div style={{ background: '#fffbe6', border: '1px solid #ffe58f', padding: '4px 8px', borderRadius: '6px', fontSize: '0.76rem', color: '#d48806', whiteSpace: 'nowrap' }}>
                                              <span>⚠️ 0 kg in stock (Full {stockInfo?.reqQty ?? req.qtyKg ?? 0} kg needed)</span>
                                            </div>
                                          )}
                                        </td>

                                        {/* Balance Quantity Only to Order */}
                                        <td>
                                          <span className="badge" style={{ background: (stockInfo?.balanceKg ?? 0) > 0 ? '#e0f2fe' : '#f1f5f9', color: (stockInfo?.balanceKg ?? 0) > 0 ? '#0369a1' : '#64748b', fontWeight: '800', fontSize: '0.85rem', whiteSpace: 'nowrap' }}>
                                            {stockInfo?.balanceKg ?? 0} kg
                                          </span>
                                        </td>

                                        <td style={{ color: 'var(--text-secondary)' }}>
                                          <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                                            <Building2 size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />
                                            <SearchableSelect
                                              className="form-control"
                                              style={{ fontSize: '0.78rem', padding: '2px 4px', width: '140px', height: '28px' }}
                                              value={req.preferredVendor || ''}
                                              onChange={(e) => handleUpdateReqField(order.id, req.id, 'preferredVendor', e.target.value)}
                                            >
                                              <option value={req.preferredVendor}>{req.preferredVendor}</option>
                                              {(vendors || []).map(v => (
                                                (v.companyName || v.name) !== req.preferredVendor && (
                                                  <option key={v.id || (v.companyName || v.name)} value={v.companyName || v.name}>
                                                    {v.companyName || v.name}
                                                  </option>
                                                )
                                              ))}
                                            </SearchableSelect>
                                          </div>
                                        </td>
                                        <td>
                                          {req.poIssued ? (
                                            <div>
                                              <button 
                                                type="button"
                                              className="btn-secondary" 
                                              style={{ 
                                                display: 'inline-flex', 
                                                alignItems: 'center', 
                                                gap: '4px', 
                                                padding: '4px 8px', 
                                                fontSize: '0.75rem', 
                                                fontWeight: '700', 
                                                color: '#047857', 
                                                borderColor: '#a7f3d0', 
                                                background: '#ecfdf5', 
                                                cursor: 'pointer',
                                                whiteSpace: 'nowrap'
                                              }}
                                              onClick={(e) => handleViewPoPdf(req.poNumber || order.poNumber || 'PO-2026-101', e)}
                                              title="Click to View, Print & Download Purchase Order PDF"
                                            >
                                              <FileText size={13} /> {req.poNumber || order.poNumber || 'PO-2026-101'}
                                            </button>
                                            {(() => {
                                              const poNo = req.poNumber || order.poNumber;
                                              const matched = (grns || []).filter(g => String(g.poNumber || '').trim().toLowerCase() === String(poNo || '').trim().toLowerCase());
                                              const inwQty = matched.reduce((sum, g) => sum + receiptKg(g), 0);
                                              const reqQty = parseFloat(req.qtyKg) || 0;
                                              if (inwQty >= reqQty && reqQty > 0) {
                                                return <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#047857', marginTop: '2px' }}>✅ GRN Received ({(inwQty || 0).toLocaleString()}kg)</div>;
                                              } else if (inwQty > 0) {
                                                return <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#b45309', marginTop: '2px' }}>🟡 Partial ({(inwQty || 0).toLocaleString()}/{(reqQty || 0).toLocaleString()}kg)</div>;
                                              } else {
                                                return <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>⏳ Awaiting Inward</div>;
                                              }
                                            })()}
                                          </div>
                                        ) : stockInfo?.isFullyAvailable ? (
                                            <span 
                                              className="badge badge-success" 
                                              style={{ 
                                                background: '#dcfce7', 
                                                color: '#15803d', 
                                                border: '1px solid #86efac', 
                                                fontWeight: '700', 
                                                whiteSpace: 'nowrap',
                                                padding: '4px 8px'
                                              }}
                                            >
                                              PO Not Required
                                            </span>
                                          ) : (
                                            <span className="badge badge-warning" style={{ whiteSpace: 'nowrap' }}>Pending PO</span>
                                          )}
                                        </td>
                                      </tr>
                                    );
                                  })}
                                </tbody>
                              </table>
                            </div>
                          </>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <TablePagination
              currentPage={ordersPagination.currentPage}
              totalItems={ordersPagination.totalItems}
              pageSize={ordersPagination.pageSize}
              onPageChange={ordersPagination.setCurrentPage}
              onPageSizeChange={ordersPagination.setPageSize}
            />
          </div>
        )}

        {/* TAB 2: CONSOLIDATED RAW MATERIAL REQUIREMENTS VIEW */}
        {activeSubTab === 'requirements' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
            {/* KPI Summary Cards */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px' }}>
              <div className="glass-panel" style={{ padding: '16px 20px', borderLeft: '4px solid var(--primary-brand)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: '700', textTransform: 'uppercase', color: 'var(--text-muted)', letterSpacing: '0.04em' }}>
                    Total Requirements
                  </span>
                  <Layers size={18} style={{ color: 'var(--primary-brand)' }} />
                </div>
                <div style={{ fontSize: '1.45rem', fontWeight: '800', marginTop: '6px', color: 'var(--text-primary)' }}>
                  {(reqMetrics.totalGrossKg ?? 0).toLocaleString()} <span style={{ fontSize: '0.85rem', fontWeight: '600' }}>kg</span>
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  Across {reqMetrics.totalLines ?? 0} material lines in active orders
                </div>
              </div>

              <div className="glass-panel" style={{ padding: '16px 20px', borderLeft: '4px solid #ef4444', background: (reqMetrics.shortageLines ?? 0) > 0 ? '#fffbfb' : 'transparent' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: '700', textTransform: 'uppercase', color: '#b91c1c', letterSpacing: '0.04em' }}>
                    Pending PO / Shortage
                  </span>
                  <PackageX size={18} style={{ color: '#ef4444' }} />
                </div>
                <div style={{ fontSize: '1.45rem', fontWeight: '800', marginTop: '6px', color: '#dc2626' }}>
                  {(reqMetrics.shortageBalanceKg ?? 0).toLocaleString()} <span style={{ fontSize: '0.85rem', fontWeight: '600' }}>kg</span>
                </div>
                <div style={{ fontSize: '0.78rem', color: '#991b1b', marginTop: '4px', fontWeight: '600' }}>
                  {reqMetrics.shortageLines ?? 0} lines requiring Purchase Orders
                </div>
              </div>

              <div className="glass-panel" style={{ padding: '16px 20px', borderLeft: '4px solid #10b981' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: '700', textTransform: 'uppercase', color: '#047857', letterSpacing: '0.04em' }}>
                    {stockReservationEnabled ? 'In-Stock & Reserved' : 'In stock'}
                  </span>
                  <PackageCheck size={18} style={{ color: '#10b981' }} />
                </div>
                <div style={{ fontSize: '1.45rem', fontWeight: '800', marginTop: '6px', color: '#059669' }}>
                  {(reqMetrics.inStockKg ?? 0).toLocaleString()} <span style={{ fontSize: '0.85rem', fontWeight: '600' }}>kg</span>
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  {reqMetrics.inStockLines ?? 0} lines covered by inventory stock
                </div>
              </div>

              <div className="glass-panel" style={{ padding: '16px 20px', borderLeft: '4px solid #3b82f6' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <span style={{ fontSize: '0.78rem', fontWeight: '700', textTransform: 'uppercase', color: '#1d4ed8', letterSpacing: '0.04em' }}>
                    POs Issued to Vendors
                  </span>
                  <FileText size={18} style={{ color: '#3b82f6' }} />
                </div>
                <div style={{ fontSize: '1.45rem', fontWeight: '800', marginTop: '6px', color: '#2563eb' }}>
                  {(reqMetrics.poIssuedKg ?? 0).toLocaleString()} <span style={{ fontSize: '0.85rem', fontWeight: '600' }}>kg</span>
                </div>
                <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', marginTop: '4px' }}>
                  {reqMetrics.poIssuedLines ?? 0} lines with issued vendor POs
                </div>
              </div>
            </div>

            {/* Filter Toolbar for Requirements */}
            <div className="glass-panel" style={{ padding: '16px 20px', display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
              <div style={{ position: 'relative', flex: '1', minWidth: '240px' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '11px', color: 'var(--text-muted)' }} />
                <input 
                  type="text"
                  className="form-control"
                  style={{ paddingLeft: '36px' }}
                  placeholder="Search order ID, job name, client, film grade, vendor, or PO#..."
                  value={reqSearchTerm}
                  onChange={e => setReqSearchTerm(e.target.value)}
                />
              </div>

              {/* Status Filter */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', fontWeight: '600' }}>Status:</span>
                <SearchableSelect 
                  className="form-control" 
                  style={{ width: '220px', fontWeight: reqStatusFilter === 'SHORTAGE' ? '700' : '500' }} 
                  value={reqStatusFilter} 
                  onChange={e => setReqStatusFilter(e.target.value)}
                >
                  <option value="SHORTAGE">⚠️ Pending PO / Shortage ({reqMetrics.shortageLines})</option>
                  <option value="ALL">All Material Lines ({reqMetrics.totalLines})</option>
                  <option value="PO_NOT_REQUIRED">✅ PO Not Required ({reqMetrics.poNotRequiredLines})</option>
                  <option value="PENDING_PO">⏳ Pending PO ({allMaterialRequirements.filter(r => !r.poIssued && !r.stockInfo?.isFullyAvailable).length})</option>
                  <option value="IN_STOCK">📦 Fully In-Stock ({reqMetrics.inStockLines})</option>
                  <option value="PO_ISSUED">📄 PO Already Issued ({reqMetrics.poIssuedLines})</option>
                </SearchableSelect>
              </div>

              {/* Vendor Filter */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', fontWeight: '600' }}>Vendor:</span>
                <SearchableSelect 
                  className="form-control" 
                  style={{ width: '180px' }} 
                  value={reqVendorFilter} 
                  onChange={e => setReqVendorFilter(e.target.value)}
                >
                  <option value="ALL">All Vendors</option>
                  {Array.from(new Set(allMaterialRequirements.map(r => r.preferredVendor).filter(Boolean))).map(vName => (
                    <option key={vName} value={vName}>{vName}</option>
                  ))}
                </SearchableSelect>
              </div>

              {/* Category Filter */}
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <span style={{ fontSize: '0.82rem', color: 'var(--text-muted)', fontWeight: '600' }}>Category:</span>
                <SearchableSelect 
                  className="form-control" 
                  style={{ width: '140px' }} 
                  value={reqCategoryFilter} 
                  onChange={e => setReqCategoryFilter(e.target.value)}
                >
                  <option value="ALL">All Items</option>
                  <option value="Film">Film / Substrates</option>
                  <option value="Ink">Printing Inks</option>
                  <option value="Adhesive">Adhesives</option>
                </SearchableSelect>
              </div>

              {/* Bulk Selection Action Buttons */}
              <div style={{ display: 'flex', gap: '8px', marginLeft: 'auto', flexWrap: 'wrap' }}>
                <button 
                  type="button" 
                  className="btn-secondary" 
                  style={{ fontSize: '0.78rem', padding: '6px 10px', display: 'flex', alignItems: 'center', gap: '4px' }}
                  onClick={handleSelectAllFilteredReqs}
                >
                  <CheckSquare size={14} /> Toggle All Filtered ({filteredRequirements.length})
                </button>
                {reqMetrics.shortageLines > 0 && (
                  <button 
                    type="button" 
                    className="btn-secondary" 
                    style={{ fontSize: '0.78rem', padding: '6px 10px', display: 'flex', alignItems: 'center', gap: '4px', color: '#b91c1c', borderColor: '#fca5a5' }}
                    onClick={handleSelectAllPendingShortageReqs}
                  >
                    <AlertTriangle size={14} /> Select All Pending Shortage
                  </button>
                )}
                {selectedRequirements.length > 0 && (
                  <button 
                    type="button" 
                    className="btn-secondary" 
                    style={{ fontSize: '0.78rem', padding: '6px 10px', color: '#64748b' }}
                    onClick={handleClearAllSelectedReqs}
                  >
                    Clear ({selectedRequirements.length})
                  </button>
                )}
              </div>
            </div>

            {/* Consolidated Material Requirements Table */}
            <div className="glass-panel" style={{ padding: '0', overflow: 'hidden' }}>
              <div style={{ overflowX: 'auto' }}>
                <table className="data-table" style={{ fontSize: '0.82rem', width: '100%' }}>
                  <thead>
                    <tr style={{ background: '#f8fafc' }}>
                      <th style={{ width: '44px', textAlign: 'center' }}>
                        <input 
                          type="checkbox"
                          style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                          checked={filteredRequirements.length > 0 && filteredRequirements.every(r => selectedReqIds[requirementStockKey(r.orderId, r)])}
                          onChange={handleSelectAllFilteredReqs}
                          title="Select / Deselect all visible filtered items"
                        />
                      </th>
                      <th>Order ID & Client</th>
                      <th>Job Name & Structure</th>
                      <th>Material Specification</th>
                      <th>Gauge / Width</th>
                      <th>Gross Req. (Kg)</th>
                      <th style={{ minWidth: '210px' }}>{stockReservationEnabled ? 'Inventory Stock & Reservation' : 'Inventory Stock'}</th>
                      <th style={{ color: '#2563eb' }}>Balance for PO</th>
                      <th>Preferred Vendor</th>
                      <th>Target Dispatch</th>
                      <th>SFG / FG Stage</th>
                      <th>PO Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requirementsPagination.paginatedItems.length === 0 ? (
                      <tr>
                        <td colSpan="12" style={{ textAlign: 'center', padding: '36px', color: 'var(--text-muted)' }}>
                          <Layers size={32} style={{ margin: '0 auto 8px', opacity: 0.5, display: 'block' }} />
                          <div style={{ fontSize: '0.95rem', fontWeight: '700', color: 'var(--text-primary)' }}>No Raw Material Requirements Found</div>
                          <p style={{ fontSize: '0.82rem', margin: '4px 0 0' }}>Try adjusting your search terms or filter settings above.</p>
                        </td>
                      </tr>
                    ) : (
                      requirementsPagination.paginatedItems.map(req => {
                        const isChecked = !!selectedReqIds[requirementStockKey(req.orderId, req)];
                        const stockInfo = presentRequirementStock(req, req.stockInfo);

                        return (
                          <tr 
                            key={requirementStockKey(req.orderId, req)} 
                            style={{ 
                              background: isChecked ? '#eff6ff' : (req.isShortage ? '#fffdf7' : 'transparent'),
                              transition: 'background 0.15s ease'
                            }}
                          >
                            {/* Checkbox */}
                            <td style={{ textAlign: 'center' }}>
                              <input 
                                type="checkbox"
                                style={{ width: '16px', height: '16px', cursor: 'pointer' }}
                                checked={isChecked}
                                onChange={() => toggleSelectReq(req.orderId, req)}
                              />
                            </td>

                            {/* Order ID & Client */}
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span 
                                  className="order-id-badge" 
                                  style={{ 
                                    fontSize: '0.74rem', 
                                    padding: '2px 6px',
                                    background: req.isOverdue ? '#fee2e2' : (req.isNearingDeadline ? '#fef3c7' : 'var(--accent-light)'),
                                    color: req.isOverdue ? '#dc2626' : (req.isNearingDeadline ? '#b45309' : 'var(--primary-brand)'),
                                    width: 'fit-content'
                                  }}
                                >
                                  {req.orderId}
                                </span>
                                <span style={{ fontWeight: '700', color: 'var(--text-primary)', fontSize: '0.78rem' }}>
                                  {req.clientName}
                                </span>
                              </div>
                            </td>

                            {/* Job Name & Structure */}
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', maxWidth: '240px' }}>
                                <span style={{ fontWeight: '700', color: 'var(--text-primary)', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={req.jobName}>
                                  {req.jobName}
                                </span>
                                <span style={{ fontSize: '0.72rem', color: 'var(--text-muted)', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }}>
                                  {req.structure}
                                </span>
                              </div>
                            </td>

                            {/* Material Specification */}
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                                <span style={{ 
                                  padding: '2px 6px', 
                                  borderRadius: '4px', 
                                  fontSize: '0.72rem', 
                                  fontWeight: '700',
                                  background: req.category === 'Film' ? '#e0f2fe' : (req.category === 'Ink' ? '#fdf4ff' : '#fef3c7'),
                                  color: req.category === 'Film' ? '#0369a1' : (req.category === 'Ink' ? '#9333ea' : '#b45309')
                                }}>
                                  {req.category}
                                </span>
                                <span style={{ fontWeight: '700', color: 'var(--text-primary)' }}>
                                  {req.filmType}
                                </span>
                              </div>
                            </td>

                            {/* Gauge / Slit Width */}
                            <td>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.8rem' }}>
                                {req.micron && req.micron !== '-' ? <span><strong>{req.micron}</strong> µ</span> : null}
                                {req.widthMm && req.widthMm !== '-' ? (
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                    <span>•</span>
                                    <input 
                                      type="number"
                                      className="form-control"
                                      style={{ 
                                        width: '78px', 
                                        padding: '2px 4px', 
                                        fontSize: '0.78rem', 
                                        fontWeight: '700', 
                                        textAlign: 'center',
                                        borderColor: '#3b82f6',
                                        background: '#eff6ff',
                                        height: '26px'
                                      }}
                                      value={req.widthMm}
                                      title="Edit Raw Material Width (mm)"
                                      onChange={(e) => handleUpdateReqField(req.orderId, req.id, 'widthMm', e.target.value)}
                                    />
                                    <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>mm</span>
                                  </div>
                                ) : (
                                  req.widthMm === '-' ? <span>—</span> : null
                                )}
                              </div>
                            </td>

                            {/* Gross Req Kg */}
                            <td className="bold-val" style={{ whiteSpace: 'nowrap' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                <input 
                                  type="number"
                                  step="0.1"
                                  className="form-control"
                                  style={{ width: '75px', padding: '2px 4px', fontSize: '0.78rem', fontWeight: '700', textAlign: 'right', height: '26px' }}
                                  value={req.qtyKg}
                                  title="Edit Gross Required Weight (kg)"
                                  onChange={(e) => handleUpdateReqField(req.orderId, req.id, 'qtyKg', e.target.value)}
                                />
                                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>kg</span>
                              </div>
                            </td>

                            {/* Stock Check & Reservation */}
                            <td>
                              {stockInfo?.isFullyAvailable ? (
                                <div style={{ background: '#dcfce7', border: '1px solid #86efac', padding: '4px 8px', borderRadius: '6px', fontSize: '0.76rem', color: '#15803d' }}>
                                  <strong>✅ {stockInfo.reservedKg ?? 0} kg in stock</strong>
                                  <div style={{ fontSize: '0.7rem', color: '#166534' }}>
                                    {stockReservationEnabled ? 'Fully Reserved (No PO Required)' : 'In stock (No PO Required)'}
                                  </div>
                                </div>
                              ) : stockInfo?.isPartiallyAvailable ? (
                                <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', padding: '4px 8px', borderRadius: '6px', fontSize: '0.76rem', color: '#047857' }}>
                                  <strong>🟢 {stockInfo.reservedKg ?? 0} / {stockInfo.reqQty ?? req.qtyKg ?? 0} kg in stock</strong>
                                  <div style={{ fontSize: '0.7rem', color: '#065f46' }}>
                                    {stockReservationEnabled ? (
                                      <>{stockInfo.reservedKg ?? 0} kg Reserved • <strong>{stockInfo.balanceKg ?? 0} kg Shortage</strong></>
                                    ) : (
                                      <strong>{stockInfo.balanceKg ?? 0} kg still to purchase</strong>
                                    )}
                                  </div>
                                </div>
                              ) : (
                                <div style={{ background: '#fee2e2', border: '1px solid #fecaca', padding: '4px 8px', borderRadius: '6px', fontSize: '0.76rem', color: '#dc2626' }}>
                                  <strong>⚠️ 0 kg in stock</strong>
                                  <div style={{ fontSize: '0.7rem', color: '#991b1b' }}>
                                    Full {stockInfo?.reqQty ?? req.qtyKg ?? 0} kg Shortage
                                  </div>
                                </div>
                              )}
                            </td>

                            {/* Balance Qty for PO */}
                            <td>
                              <span className="badge" style={{ 
                                background: (stockInfo?.balanceKg ?? 0) > 0 ? '#fee2e2' : '#f1f5f9', 
                                color: (stockInfo?.balanceKg ?? 0) > 0 ? '#b91c1c' : '#64748b', 
                                border: (stockInfo?.balanceKg ?? 0) > 0 ? '1px solid #fca5a5' : '1px solid var(--border-color)',
                                fontWeight: '800', 
                                fontSize: '0.82rem' 
                              }}>
                                {(stockInfo?.balanceKg ?? 0).toLocaleString()} kg
                              </span>
                            </td>

                            {/* Preferred Vendor */}
                            <td style={{ color: 'var(--text-secondary)' }}>
                              <div style={{ display: 'flex', alignItems: 'center', gap: '4px', fontSize: '0.78rem' }}>
                                <Building2 size={13} style={{ flexShrink: 0, color: 'var(--text-muted)' }} /> 
                                <SearchableSelect
                                  className="form-control"
                                  style={{ fontSize: '0.76rem', padding: '2px 4px', width: '130px', height: '26px' }}
                                  value={req.preferredVendor || ''}
                                  onChange={(e) => handleUpdateReqField(req.orderId, req.id, 'preferredVendor', e.target.value)}
                                >
                                  <option value={req.preferredVendor}>{req.preferredVendor}</option>
                                  {(vendors || []).map(v => (
                                    (v.companyName || v.name) !== req.preferredVendor && (
                                      <option key={v.id || (v.companyName || v.name)} value={v.companyName || v.name}>
                                        {v.companyName || v.name}
                                      </option>
                                    )
                                  ))}
                                </SearchableSelect>
                              </div>
                            </td>

                            {/* Target Dispatch */}
                            <td>
                              <div style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                                <span style={{ 
                                  fontWeight: '700', 
                                  fontSize: '0.8rem', 
                                  color: req.isOverdue ? '#dc2626' : (req.isNearingDeadline ? '#b45309' : 'var(--text-primary)') 
                                }}>
                                  {req.targetDeliveryDate}
                                </span>
                                {req.isOverdue ? (
                                  <span style={{ fontSize: '0.68rem', fontWeight: '800', color: '#dc2626' }}>OVERDUE</span>
                                ) : req.isNearingDeadline ? (
                                  <span style={{ fontSize: '0.68rem', fontWeight: '800', color: '#b45309' }}>≤4D LEFT</span>
                                ) : null}
                              </div>
                            </td>

                            {/* SFG / FG Stage */}
                            <td>
                              {(() => {
                                const parentOrder = (orders || []).find(o => String(o.id) === String(req.orderId));
                                const rStageInfo = parentOrder ? getOrderStageInfo(parentOrder, sfgGoods, productionRecords, {
                                  challans: deliveryChallans,
                                  shipments: dispatchShipments,
                                  settings: orderCloseSettings,
                                  jobMasters
                                }) : null;
                                if (!rStageInfo) return <span style={{ color: 'var(--text-muted)' }}>—</span>;
                                return (
                                  <div style={{ display: 'flex', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                                    <span 
                                      style={{ 
                                        padding: '2px 7px', 
                                        borderRadius: '4px', 
                                        fontSize: '0.72rem', 
                                        fontWeight: '800', 
                                        whiteSpace: 'nowrap',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: '4px',
                                        ...rStageInfo.badgeStyle 
                                      }}
                                      title={`Process Stage: ${rStageInfo.stage}`}
                                    >
                                      {rStageInfo.stageLabel}
                                    </span>
                                    {rStageInfo.fgAvailableKg > 0 && (
                                      <span style={{ fontSize: '0.68rem', color: '#6d28d9', fontWeight: '700' }}>
                                        Ready for dispatch: {rStageInfo.fgAvailableKg.toFixed(0)} kg
                                      </span>
                                    )}
                                  </div>
                                );
                              })()}
                            </td>

                            {/* PO Status */}
                            <td>
                              {req.poIssued ? (
                                <div>
                                  <button 
                                    type="button"
                                    className="btn-secondary" 
                                    style={{ 
                                      display: 'inline-flex', 
                                      alignItems: 'center', 
                                      gap: '4px', 
                                      padding: '3px 7px', 
                                      fontSize: '0.74rem', 
                                      fontWeight: '700', 
                                      color: '#047857', 
                                      borderColor: '#a7f3d0', 
                                      background: '#ecfdf5', 
                                      cursor: 'pointer' 
                                    }}
                                    onClick={(e) => handleViewPoPdf(req.poNumber || req.order?.poNumber || 'PO-2026-101', e)}
                                    title="Click to View, Print & Download Purchase Order PDF"
                                  >
                                    <FileText size={12} /> {req.poNumber || req.order?.poNumber || 'PO-2026-101'}
                                  </button>
                                  {(() => {
                                    const poNo = req.poNumber || req.order?.poNumber;
                                    const matched = (grns || []).filter(g => String(g.poNumber || '').trim().toLowerCase() === String(poNo || '').trim().toLowerCase());
                                    const inwQty = matched.reduce((sum, g) => sum + receiptKg(g), 0);
                                    const reqQty = parseFloat(req.qtyKg) || 0;
                                    if (inwQty >= reqQty && reqQty > 0) {
                                      return <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#047857', marginTop: '2px' }}>✅ GRN Received ({(inwQty || 0).toLocaleString()}kg)</div>;
                                    } else if (inwQty > 0) {
                                      return <div style={{ fontSize: '0.68rem', fontWeight: '700', color: '#b45309', marginTop: '2px' }}>🟡 Partial ({(inwQty || 0).toLocaleString()}/{(reqQty || 0).toLocaleString()}kg)</div>;
                                    } else {
                                      return <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '2px' }}>⏳ Awaiting Inward</div>;
                                    }
                                  })()}
                                </div>
                              ) : stockInfo?.isFullyAvailable ? (
                                <span 
                                  className="badge badge-success" 
                                  style={{ 
                                    fontSize: '0.72rem', 
                                    padding: '3px 6px',
                                    background: '#dcfce7',
                                    color: '#15803d',
                                    border: '1px solid #86efac',
                                    fontWeight: '700',
                                    whiteSpace: 'nowrap'
                                  }}
                                >
                                  PO Not Required
                                </span>
                              ) : (
                                <span className="badge badge-warning" style={{ fontSize: '0.72rem', padding: '3px 6px' }}>
                                  Pending PO
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Requirements Table Pagination */}
              <TablePagination
                currentPage={requirementsPagination.currentPage}
                totalItems={requirementsPagination.totalItems}
                pageSize={requirementsPagination.pageSize}
                onPageChange={requirementsPagination.setCurrentPage}
                onPageSizeChange={requirementsPagination.setPageSize}
              />
            </div>

            {/* Floating Selection Banner when items are selected */}
            {selectedRequirements.length > 0 && (
              <div style={{
                position: 'sticky',
                bottom: '16px',
                zIndex: 40,
                background: 'rgba(15, 23, 42, 0.95)',
                backdropFilter: 'blur(8px)',
                color: '#ffffff',
                padding: '12px 20px',
                borderRadius: '12px',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '12px',
                boxShadow: '0 10px 25px -5px rgba(0, 0, 0, 0.3), 0 8px 10px -6px rgba(0, 0, 0, 0.3)'
              }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '14px', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span style={{
                      background: '#3b82f6',
                      color: '#ffffff',
                      fontWeight: '800',
                      fontSize: '0.85rem',
                      padding: '3px 10px',
                      borderRadius: '9999px'
                    }}>
                      {selectedRequirements.length} Lines Selected
                    </span>
                    <span style={{ fontSize: '0.85rem', color: '#cbd5e1' }}>
                      Total Net Qty: <strong>{((selectedRequirements || []).reduce((sum, r) => sum + (parseFloat(r.qtyKg) || 0), 0) || 0).toLocaleString()} kg</strong>
                    </span>
                  </div>
                  <span style={{ color: '#64748b' }}>•</span>
                  <span style={{ fontSize: '0.8rem', color: '#94a3b8' }}>
                    Across {new Set(selectedRequirements.map(r => r.orderId)).size} distinct orders
                  </span>
                </div>

                <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                  <button 
                    type="button" 
                    className="btn-secondary" 
                    style={{ background: 'rgba(255,255,255,0.1)', color: '#ffffff', border: '1px solid rgba(255,255,255,0.2)', fontSize: '0.8rem', padding: '6px 12px' }}
                    onClick={handleClearAllSelectedReqs}
                  >
                    Clear Selection
                  </button>
                  <button 
                    type="button" 
                    className="btn-primary" 
                    style={{ fontSize: '0.85rem', padding: '7px 16px', display: 'flex', alignItems: 'center', gap: '6px' }}
                    onClick={handleOpenPoModal}
                  >
                    <FileText size={16} /> Issue Vendor Purchase Order
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Modal: Consolidated Vendor Purchase Order Generation */}
        {isPoModalOpen && (
          <div className="modal-overlay" onClick={() => setIsPoModalOpen(false)}>
            <div className="glass-card modal-content" style={{ width: '680px', maxWidth: '95vw' }} onClick={e => e.stopPropagation()}>
              <h3 style={{ marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <FileText size={22} style={{ color: 'var(--primary-brand)' }} /> Issue Consolidated Vendor Purchase Order (PO)
              </h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginBottom: '20px' }}>
                Consolidating <b>{selectedRequirements.length} material requirement lines</b> from selected orders into a single Purchase Order.
              </p>

              <form onSubmit={handleGenerateConsolidatedPO}>
                <div className="form-group">
                  <label>Select Vendor for Purchase Order *</label>
                  <SearchableSelect 
                    className="form-control"
                    value={selectedVendorId}
                    onChange={e => setSelectedVendorId(e.target.value)}
                  >
                    {(vendors || []).map(v => (
                      <option key={v.id} value={v.id}>
                        {v.companyName} (GSTIN: {v.gstin}) | Supplies: {v.materials.join(', ')}
                      </option>
                    ))}
                  </SearchableSelect>
                </div>

                {/* Selected Material Line Items Table Preview */}
                <div style={{ marginBottom: '16px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', textTransform: 'uppercase', color: 'var(--text-muted)', marginBottom: '6px', display: 'block' }}>
                    COMBINED PO LINE ITEMS
                  </label>
                  <div style={{ maxHeight: '200px', overflowY: 'auto', border: '1px solid var(--border-color)', borderRadius: '6px' }}>
                    <table className="data-table" style={{ fontSize: '0.78rem' }}>
                      <thead>
                        <tr>
                          <th>Order ID & Job</th>
                          <th>Material Grade</th>
                          <th>Width</th>
                          <th style={{ width: '100px' }}>Qty (Kg) *</th>
                          <th style={{ width: '110px' }}>Rate (₹/kg) *</th>
                          <th style={{ textAlign: 'right' }}>Total (₹)</th>
                        </tr>
                      </thead>
                      <tbody>
                        {editablePoItems.map(item => {
                          const qty = parseFloat(item.qtyKg) || 0;
                          const rate = parseFloat(item.rate) || 0;
                          return (
                            <tr key={item.lineKey || item.id}>
                              <td><b>{item.orderId}</b>: {item.jobName}</td>
                              <td style={{ fontWeight: '600' }}>{item.filmType} {item.micron !== '-' ? item.micron + 'µ' : ''}</td>
                              <td>{item.widthMm}mm</td>
                              <td>
                                <input 
                                  type="number" 
                                  className="form-control" 
                                  style={{ padding: '3px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                                  value={item.qtyKg} 
                                  onChange={e => handlePoItemChange(item.lineKey || item.id, 'qtyKg', e.target.value)} 
                                />
                              </td>
                              <td>
                                <input 
                                  type="number" 
                                  className="form-control" 
                                  style={{ padding: '3px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                                  value={item.rate} 
                                  onChange={e => handlePoItemChange(item.lineKey || item.id, 'rate', e.target.value)} 
                                />
                              </td>
                              <td style={{ textAlign: 'right', fontWeight: '800', color: 'var(--primary-brand)' }}>
                                ₹{((qty * rate) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="form-grid">
                  <div className="form-group">
                    <label>Promised Delivery Date *</label>
                    <input 
                      type="date" 
                      className="form-control"
                      required
                      value={deliveryDate}
                      onChange={e => setDeliveryDate(e.target.value)}
                    />
                  </div>

                  <div className="form-group">
                    <label>Payment Terms</label>
                    <input 
                      type="text" 
                      className="form-control"
                      value={paymentTerms}
                      onChange={e => setPaymentTerms(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-group">
                  <label>PO Special Instructions / Delivery Terms</label>
                  <textarea 
                    className="form-control"
                    rows="2"
                    value={poRemarks}
                    onChange={e => setPoRemarks(e.target.value)}
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px' }}>
                  <button type="button" className="btn-secondary" onClick={() => setIsPoModalOpen(false)}>Cancel</button>
                  <button type="submit" className="btn-primary">
                    <CheckCircle2 size={16} /> Generate & Print Vendor PO PDF
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}

        {/* MODAL: ADMIN EDIT ORDER DETAILS */}
        {editingOrder && (
          <div className="modal-overlay" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1100 }}>
            <div className="modal-content glass-panel" style={{ maxWidth: '640px', width: '100%', padding: '24px', borderRadius: '12px', maxHeight: '90vh', overflowY: 'auto' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <div style={{ background: '#e0f2fe', color: '#0284c7', padding: '8px', borderRadius: '8px' }}>
                    <Pencil size={20} />
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '800', color: 'var(--text-primary)' }}>
                      Edit Order Details ({editingOrder.id})
                    </h3>
                    <span style={{ fontSize: '0.78rem', color: '#0284c7', fontWeight: '600' }}>
                      🔒 Admin Security Granted • Direct Database Upsert
                    </span>
                    {(editingOrder.ocnNumber || editingOrder.jobDetails?.ocnNumber) && (
                      <div style={{ fontSize: '0.78rem', color: '#1d4ed8', fontWeight: '700', marginTop: '2px' }}>
                        📄 Linked OCN: {editingOrder.ocnNumber || editingOrder.jobDetails?.ocnNumber}
                      </div>
                    )}
                  </div>
                </div>
                <button 
                  type="button" 
                  onClick={() => setEditingOrder(null)} 
                  style={{ background: 'none', border: 'none', fontSize: '22px', cursor: 'pointer', color: '#64748b', fontWeight: 'bold' }}
                >
                  ×
                </button>
              </div>

              <form onSubmit={handleSaveEditedOrder} style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Job Name * (Search Job Masters)</label>
                    <SearchableSelect 
                      options={editJobNameOptions} 
                      value={editJobName} 
                      onChange={e => handleSelectJobName(e.target.value)} 
                      placeholder="Search or select Job Name from Job Masters..."
                      searchPlaceholder="Type job name..."
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Client Name * (Search Clients)</label>
                    <SearchableSelect 
                      options={editClientNameOptions} 
                      value={editClientName} 
                      onChange={e => setEditClientName(e.target.value)} 
                      placeholder="Search or select Client Name..."
                      searchPlaceholder="Type client name..."
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Supply Form / Order Type</label>
                    <SearchableSelect 
                      className="form-control" 
                      value={editOrderType} 
                      onChange={e => setEditOrderType(e.target.value)}
                    >
                      <option value="Reel Form">Reel Form (Rolls)</option>
                      <option value="Pouching Form">Pouching Form (Pre-made Pouches)</option>
                      <option value="Rotogravure Cylinder">Rotogravure Cylinder Set</option>
                    </SearchableSelect>
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Order Quantity (Kg / Sets)</label>
                    <input 
                      type="number" 
                      step="any" 
                      className="form-control" 
                      value={editOrderQtyKg} 
                      onChange={e => setEditOrderQtyKg(e.target.value)} 
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Target Delivery Date</label>
                    <input 
                      type="date" 
                      className="form-control" 
                      value={editTargetDeliveryDate} 
                      onChange={e => setEditTargetDeliveryDate(e.target.value)} 
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Order Status</label>
                    <SearchableSelect 
                      className="form-control" 
                      value={editStatus} 
                      onChange={e => setEditStatus(e.target.value)}
                    >
                      <option value="Scheduled">Scheduled</option>
                      <option value="In Production">In Production</option>
                      <option value="On Hold">On Hold</option>
                      <option value="Completed">Completed</option>
                    </SearchableSelect>
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Substrate / Film Structure</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. PET 12µ / PE 50µ"
                      value={editStructure} 
                      onChange={e => setEditStructure(e.target.value)} 
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Metallocene Percentage (%)</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. 5%"
                      value={editMetallocenePct} 
                      onChange={e => setEditMetallocenePct(e.target.value)} 
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Vendor PO Ref #</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="PO-2026-..."
                      value={editPoNumber} 
                      onChange={e => setEditPoNumber(e.target.value)} 
                    />
                  </div>

                  <div className="form-group">
                    <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Preferred Material Vendor</label>
                    <SearchableSelect 
                      className="form-control" 
                      value={editVendorName} 
                      onChange={e => setEditVendorName(e.target.value)}
                    >
                      <option value="">-- None Selected --</option>
                      {(vendors || []).map(v => (
                        <option key={v.id} value={v.companyName}>{v.companyName}</option>
                      ))}
                    </SearchableSelect>
                  </div>
                </div>

                <div className="form-group">
                  <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#334155' }}>Order Comments & Special Instructions</label>
                  <textarea 
                    className="form-control" 
                    rows="3" 
                    placeholder="Enter production notes, client preferences or job instructions..."
                    value={editOrderComments} 
                    onChange={e => setEditOrderComments(e.target.value)} 
                  />
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '16px', borderTop: '1px solid var(--border-color)', paddingTop: '16px' }}>
                  <button type="button" className="btn-secondary" onClick={() => setEditingOrder(null)}>Cancel</button>
                  <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', display: 'inline-flex', alignItems: 'center', gap: '8px' }}>
                    <CheckCircle2 size={16} /> Save Order Changes & Sync DB
                  </button>
                </div>
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
