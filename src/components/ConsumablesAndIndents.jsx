import React, { useEffect, useState, useMemo } from 'react';
import { formatPlantDateTime } from '../utils/dbDates';
import { PDF_DOCUMENT_TITLES, pdfFileBase, printWithPdfName } from '../utils/pdfFileName';
import { purchaseLineHsn } from '../utils/inkHsn';
import { pushSlugState } from '../utils/slugRouter';
import { anyAssignedRole, rawRoleNames } from '../assignedRoles';
import { canApproveMaterialIndent } from '../approvalAccess';
import SearchableSelect from './SearchableSelect';
import { 
  ClipboardList, 
  Package, 
  AlertTriangle, 
  CheckCircle2, 
  XCircle, 
  Plus, 
  Search, 
  Filter, 
  RotateCcw, 
  Printer, 
  ArrowDownToLine, 
  Download, 
  Cpu, 
  SlidersHorizontal, 
  Layers, 
  ShieldAlert, 
  Sparkles, 
  Clock, 
  Building2, 
  User, 
  FileText,
  X,
  Edit,
  Trash2,
  Check,
  Zap,
  TrendingDown,
  Wrench,
  Droplets,
  Container,
  Lock as LockIcon,
  DollarSign,
  ShoppingBag,
  Settings,
  PackagePlus,
  Flame
} from 'lucide-react';
import PurchaseOrderPDF from './PurchaseOrderPDF';
import PelletFuelManagement from './PelletFuelManagement';
import { notifyPurchaseIndentCreated, notifyPurchaseOrderIssued, notifyLowStockAlert } from '../services/emailService';
import { generateDocRefNumber, getNextDocRefNumber, getDocumentTerms } from '../services/settingsService';
import { savePurchaseOrderToSupabase } from '../services/supabaseDataService';
import { indiaTodayIso, nextIndentNumber } from '../utils/materialIndents';
import TablePagination, { usePagination } from './TablePagination';
import { downloadConsumablesStockWorkbook } from '../utils/consumablesStockExport';
import IndentSlipSignatures from './IndentSlipSignatures';
import {
  applyIndentStatusChange,
  bindEditedPerson,
  buildDirectoryIndex,
  indentSlipSignatories,
  formatPersonLabel,
  loggedInActor,
  loggedInActorLabel,
} from '../utils/recordedPerson';

// Default Plant Machine List for flexible packaging operations
export const PLANT_MACHINES = [
  "Printing Press 1 (8-Color Rotogravure)",
  "Printing Press 2 (6-Color Rotogravure)",
  "Solventless Laminator (Nordmeccanica)",
  "Combi Laminator (Solvent-based / Solventless)",
  "High-Speed Slitting Machine 1",
  "High-Speed Slitting Machine 2",
  "Center-Seal Pouch Machine 1",
  "Three-Side Seal Pouch Machine 2",
  "Doctoring & Inspection Rewinder",
  "Maintenance & Utility Workshop",
  "General Factory & Store"
];

// Initial Consumables & Spare Parts Store Items
// PRODUCTION: No seed data. All consumable, indent, and issue records come from Supabase.
export const initialConsumablesStore = [];
export const initialMaterialIndents = [];
export const initialMachineIssues = [];

export default function ConsumablesAndIndents({ 
  urlParams = {},
  onNavigateTab,
  currentUser = null,
  users = [],
  employees = [],
  userRole = "",
  userName = "",
  vendors = [],
  orders = [],
  onAddPO,
  machines = [],     // Live printing machines from Printing Presses & Machine Settings
  consumables = [],
  onUpdateConsumables,
  indents = [],
  onUpdateIndents,
  onCreateIndent,
  machineIssues = [],
  onUpdateMachineIssues,
  inventory = [],
  pelletUserName = '',
  pelletLoadError = '',
  onAllocatePelletGrnNumber,
  pelletInwards = [],
  pelletConsumptions = [],
  onSavePelletInward,
  onDeletePelletInward,
  onSavePelletConsumption,
  onDeletePelletConsumption
}) {
  // Navigation Sub-Tabs: "store" | "indents" | "issues" | "pellet_fuel"
  const [activeSubTab, setActiveSubTab] = useState(urlParams?.subTab === 'pellet_fuel' ? 'store' : (urlParams?.subTab || 'store'));
  useEffect(() => {
    if (urlParams?.subTab && urlParams.subTab !== 'pellet_fuel') setActiveSubTab(urlParams.subTab);
  }, [urlParams?.subTab]);
  const chooseStoreTab = (subTab) => {
    if (subTab === 'pellet_fuel') {
      if (onNavigateTab) onNavigateTab('pellet_fuel');
      else pushSlugState('pellet_fuel');
      return;
    }
    setActiveSubTab(subTab);
    pushSlugState('material_indents', { section: subTab });
  };

  // Role-Based Admin Permission Check for Issuing Purchase Orders
  const actor = currentUser || userRole;
  const actorLabel = rawRoleNames(actor).join(', ') || String(userRole || '');
  const isAdminRole = useMemo(() => {
    if (!actor) return false;
    return anyAssignedRole(actor, (_role, lower) =>
      lower.includes('admin') || lower.includes('plant') || lower.includes('director') || lower.includes('manager') || lower.includes('super')
    );
  }, [actor]);

  // Strict Admin Role Check for Edit Action (Admin Role Only)
  const isAdminOnly = useMemo(() => {
    if (!actor) return false;
    return anyAssignedRole(actor, (_role, lower) => lower === 'admin' || lower.includes('admin') || lower.includes('super'));
  }, [actor]);

  const canApproveIndent = useMemo(() => canApproveMaterialIndent(actor), [actor]);

  // Vendors List Fallback
  const availableVendors = useMemo(() => {
    if (vendors && vendors.length > 0) return vendors;
    return [];
  }, [vendors]);

  // ─── Dynamic Machine List ────────────────────────────────────────────────────
  // Sourced from the live machines list (Printing Presses & Machine Settings → Supabase).
  // Entry point: Settings (Letterhead & Signature Settings → Plant Machine Directory)
  //              or: Printing Machine Scheduler → Machine Settings tab.
  const dynamicMachineList = useMemo(() => {
    if (machines && machines.length > 0) {
      return machines.map(m => m.name).filter(Boolean);
    }
    // Fallback when no machines are loaded yet
    return [
      'Printing Press 1 (8-Color Rotogravure)',
      'Printing Press 2 (6-Color Rotogravure)',
      'Solventless Laminator (Nordmeccanica)',
      'Combi Laminator (Solvent-based / Solventless)',
      'High-Speed Slitting Machine 1',
      'High-Speed Slitting Machine 2',
      'Center-Seal Pouch Machine 1',
      'Three-Side Seal Pouch Machine 2',
      'Doctoring & Inspection Rewinder',
      'Maintenance & Utility Workshop',
      'General Factory & Store'
    ];
  }, [machines]);

  const personDirectory = useMemo(
    () => buildDirectoryIndex(users, employees),
    [users, employees]
  );
  const slipFor = (indent) => indentSlipSignatories(indent, { directory: personDirectory });

  // ─── Lifted State Setters (Write-through to DB) ───────────────────────────────
  const setConsumables = (val) => {
    if (!onUpdateConsumables) return undefined;
    const next = typeof val === 'function' ? val(consumables) : val;
    return onUpdateConsumables(next);
  };

  const setIndents = (val) => {
    if (!onUpdateIndents) return undefined;
    const next = typeof val === 'function' ? val(indents) : val;
    return onUpdateIndents(next);
  };

  const setMachineIssues = (val) => {
    if (!onUpdateMachineIssues) return undefined;
    const next = typeof val === 'function' ? val(machineIssues) : val;
    return onUpdateMachineIssues(next);
  };


  // Filters State for Consumables Store
  const [searchTerm, setSearchTerm] = useState("");
  const [machineFilter, setMachineFilter] = useState("ALL");
  const [lowStockOnly, setLowStockOnly] = useState(false);
  const [categoryFilter, setCategoryFilter] = useState("ALL");

  // Modal Controls
  const [isIssueModalOpen, setIsIssueModalOpen] = useState(false);
  const [selectedItemForIssue, setSelectedItemForIssue] = useState(null);
  
  const [isIndentModalOpen, setIsIndentModalOpen] = useState(false);
  const [selectedIndentForPrint, setSelectedIndentForPrint] = useState(null);
  
  const [isRestockModalOpen, setIsRestockModalOpen] = useState(false);
  const [selectedItemForRestock, setSelectedItemForRestock] = useState(null);

  const [isNewItemModalOpen, setIsNewItemModalOpen] = useState(false);

  // Edit Store Item Modal State (Admin Restricted)
  const [isEditStoreItemModalOpen, setIsEditStoreItemModalOpen] = useState(false);
  const [editingStoreItem, setEditingStoreItem] = useState(null);
  const [editItemCode, setEditItemCode] = useState("");
  const [editItemName, setEditItemName] = useState("");
  const [editItemCategory, setEditItemCategory] = useState("Chemicals & Solvents");
  const [editItemUnit, setEditItemUnit] = useState("Kg");
  const [editItemStock, setEditItemStock] = useState(0);
  const [editItemMinReserve, setEditItemMinReserve] = useState(0);
  const [editItemUnitCost, setEditItemUnitCost] = useState(0);
  const [editItemMachine, setEditItemMachine] = useState("");
  const [editItemLocation, setEditItemLocation] = useState("");

  // Edit Material Indent Modal State (Admin Restricted)
  const [isEditIndentModalOpen, setIsEditIndentModalOpen] = useState(false);
  const [editingIndent, setEditingIndent] = useState(null);
  const [editIndentPriority, setEditIndentPriority] = useState("Normal");
  const [editIndentDepartment, setEditIndentDepartment] = useState("Production & Printing");
  const [editIndentRaisedBy, setEditIndentRaisedBy] = useState("");
  const [editIndentStatus, setEditIndentStatus] = useState("Pending Approval");
  const [editIndentRemarks, setEditIndentRemarks] = useState("");
  const [editIndentLineItems, setEditIndentLineItems] = useState([]);

  // Purchase Order Generation Modal Controls (Admin Restricted)
  const [isRaisePOModalOpen, setIsRaisePOModalOpen] = useState(false);
  const [targetIndentForPO, setTargetIndentForPO] = useState(null);
  const [targetItemForPO, setTargetItemForPO] = useState(null);

  // Form State for PO Generation
  const [poNumber, setPoNumber] = useState("");
  const [selectedVendorName, setSelectedVendorName] = useState("");
  const [poQty, setPoQty] = useState(100);
  const [poUnitPrice, setPoUnitPrice] = useState(100);
  const [poGstPct, setPoGstPct] = useState(18);
  const [poDeliveryDate, setPoDeliveryDate] = useState("");
  const [poPaymentTerms, setPoPaymentTerms] = useState("30 Days Net");
  const [poTermsAndConditions, setPoTermsAndConditions] = useState("");
  const [poRemarks, setPoRemarks] = useState("");

  // PO PDF Viewer Modal State
  const [activePOData, setActivePOData] = useState(null);

  // Handle Open Raise PO Modal from Indent (Admin Restricted)
  const handleOpenRaisePO = (indent, itemRow = null) => {
    if (!isAdminRole) {
      alert(`Access Restricted!\n\nPermission to issue Purchase Orders directly from Material Indents is restricted strictly to the Admin / Plant Manager role.\n\nYour current logged-in role is: "${actorLabel}". Please contact Admin to issue POs.`);
      return;
    }

    setTargetIndentForPO(indent);
    const item = itemRow || (indent.items && indent.items[0]) || {};
    setTargetItemForPO(item);

    // Auto-generate PO Number using settingsService doc reference generator
    const nextPoNum = generateDocRefNumber('po');
    setPoNumber(nextPoNum);

    // Prefill Quantity
    const qty = parseFloat(item.reqQty || item.qty || 100);
    setPoQty(qty);

    // Find matching item in Consumables store for unit cost prefill
    const itemTitle = (item.name || item.itemName || '').toLowerCase();
    const matchedStoreItem = (consumables || []).find(c => c && String(c.name || '').toLowerCase().includes(itemTitle));
    const unitPrice = matchedStoreItem ? matchedStoreItem.unitCost : (item.unitCost || 250);
    setPoUnitPrice(unitPrice);

    // Pre-select Vendor from database matching category or name
    const list = availableVendors;
    const cat = (item.category || '').toLowerCase();
    let matchedVendor = list.find(v => (v.companyName || '').toLowerCase().includes('siegwerk') && cat.includes('ink'));
    if (!matchedVendor) matchedVendor = list.find(v => (v.companyName || '').toLowerCase().includes('henkel') && cat.includes('adhesive'));
    if (!matchedVendor) matchedVendor = list.find(v => (v.companyName || '').toLowerCase().includes('mdc') && cat.includes('blade'));
    if (!matchedVendor) matchedVendor = list.find(v => (v.companyName || '').toLowerCase().includes('flexipoly') || (v.companyName || '').toLowerCase().includes('malwa'));
    if (!matchedVendor) matchedVendor = list[0];

    setSelectedVendorName(matchedVendor ? matchedVendor.companyName : (list[0]?.companyName || "Siegwerk Inks Ltd"));

    // Pre-fill Target Delivery Date (7 days from today)
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + 7);
    setPoDeliveryDate(targetDate.toISOString().split('T')[0]);

    // Pre-fill Terms & Conditions from settingsService
    const savedTerms = getDocumentTerms();
    setPoPaymentTerms(savedTerms.paymentTerms || "30 Days Net from date of acceptance");
    const termsText = (savedTerms.poTerms || [
      "1. Material subject to quality inspection & lab clearance on receipt at factory.",
      "2. Official Tax Invoice with GSTIN & HSN/SAC codes mandatory along with delivery challan.",
      "3. Payment 30 Days Net from date of material acceptance.",
      "4. Delivery at Samyak International Ltd, Sector III Pithampur (MP)."
    ]).join('\n');
    setPoTermsAndConditions(termsText);

    setPoRemarks(`Material Purchase Order raised against Requisition Indent ${indent.indentNo}`);
    setIsRaisePOModalOpen(true);
  };

  // Submit Purchase Order
  const handleConfirmIssuePO = async (e) => {
    e.preventDefault();
    if (!selectedVendorName) {
      alert("Please select a Vendor from the dropdown to issue the Purchase Order.");
      return;
    }

    const qty = parseFloat(poQty) || 0;
    const price = parseFloat(poUnitPrice) || 0;
    const totalTaxable = qty * price;
    const gstRate = parseFloat(poGstPct) || 18;
    const gstAmt = (totalTaxable * gstRate) / 100;
    const totalAmount = totalTaxable + gstAmt;

    const vendorObj = availableVendors.find(v => v.companyName === selectedVendorName) || {
      companyName: selectedVendorName,
      contactPerson: "Vendor Representative",
      address: "Pithampur / Indore Industrial Area",
      gstin: "23AABCV00001Z0",
      phone: "+91 98260 00000",
      email: "orders@vendor.com"
    };

    const finalPoNum = poNumber.trim() ? poNumber.trim() : getNextDocRefNumber('po');
    // Save/increment sequence if using default
    if (finalPoNum === generateDocRefNumber('po')) {
      getNextDocRefNumber('po');
    }

    const todayStr = indiaTodayIso();
    const deliveryDateStr = poDeliveryDate ? String(poDeliveryDate).slice(0, 10) : todayStr;
    const realIndentNo = String(targetIndentForPO?.indentNo || '').trim() || null;
    const realIndentDate = realIndentNo ? (String(targetIndentForPO?.date || targetIndentForPO?.indentDate || '').trim() || '') : '';

    // Formatted PO Object for PurchaseOrderPDF viewer & central store
    const poPayload = {
      id: finalPoNum,
      poNumber: finalPoNum,
      poDate: todayStr,
      deliveryDate: deliveryDateStr,
      promisedDeliveryDate: deliveryDateStr,
      indentNumber: realIndentNo,
      indentDate: realIndentDate || null,
      paymentTerms: poPaymentTerms,
      logisticDetails: "Freight Included to Pithampur Factory",
      vendorId: vendorObj.id || null,
      vendorName: selectedVendorName,
      vendor: vendorObj,
      category: targetItemForPO?.category || 'Consumables & Spares',
      totalQtyKg: qty,
      subtotal: totalTaxable,
      taxAmount: gstAmt,
      totalAmount: totalAmount,
      status: 'Pending Delivery',
      source: realIndentNo ? `Material Indent ${realIndentNo}` : 'Material Indents Store',
      items: [
        {
          id: 1,
          description: targetItemForPO ? (targetItemForPO.name || targetItemForPO.itemName) : "Material Requisition Consumable",
          itemId: targetItemForPO?.itemCode || "CON-MAT-001",
          category: targetItemForPO?.category || 'Consumables & Spares',
          make: targetItemForPO?.category || "Factory Supply",
          hsnCode: purchaseLineHsn(targetItemForPO, '3215'),
          qtyKg: qty,
          rate: price,
          cgstRate: gstRate / 2,
          sgstRate: gstRate / 2,
          totalAmount: totalAmount
        }
      ]
    };

    try {
      const savedPo = onAddPO
        ? await onAddPO(poPayload)
        : await savePurchaseOrderToSupabase(poPayload);

      if (targetIndentForPO?.id) {
        await setIndents(prev => prev.map(ind => {
          if (ind.id === targetIndentForPO.id) {
            return {
              ...ind,
              status: "PO Issued",
              poNumber: savedPo?.poNumber || finalPoNum,
              vendorName: selectedVendorName,
              poDate: todayStr
            };
          }
          return ind;
        }));
      }

      notifyPurchaseOrderIssued({
        poNumber: savedPo?.poNumber || finalPoNum,
        supplierName: selectedVendorName,
        indentNumber: realIndentNo || 'Direct PO',
        itemName: targetItemForPO ? (targetItemForPO.name || targetItemForPO.itemName) : "Material Requisition Consumable",
        qty: qty,
        unit: targetItemForPO?.unit || 'kg',
        totalAmount: totalAmount
      }, vendorObj?.email || 'purchase@samyakinternational.in').catch(err => console.error("PO email notification error:", err));

      setIsRaisePOModalOpen(false);
      setActivePOData(savedPo || poPayload); // Open PO PDF viewer immediately!
      alert(`Purchase Order ${savedPo?.poNumber || finalPoNum} issued successfully to ${selectedVendorName}!`);
    } catch (err) {
      alert(`The purchase order could not be saved: ${err.message || err}`);
    }
  };

  // New Issue Form Data
  const [issueMachine, setIssueMachine] = useState('');
  const [issueQty, setIssueQty] = useState(1);
  const [issueOperator, setIssueOperator] = useState("");
  const [issueShift, setIssueShift] = useState("Morning Shift (A)");
  const [issueRemarks, setIssueRemarks] = useState("");
  const [issueIndentRef, setIssueIndentRef] = useState("DIRECT-STORE-ISSUE");

  // New Restock Form Data
  const [restockQty, setRestockQty] = useState(50);
  const [restockRemarks, setRestockRemarks] = useState("");

  // New Item Form Data
  const [newItemName, setNewItemName] = useState("");
  const [newItemCode, setNewItemCode] = useState("");
  const [newItemCategory, setNewItemCategory] = useState("Chemicals & Solvents");
  const [newItemUnit, setNewItemUnit] = useState("Kg");
  const [newItemStock, setNewItemStock] = useState(100);
  const [newItemMinReserve, setNewItemMinReserve] = useState(50);
  const [newItemUnitCost, setNewItemUnitCost] = useState(250);
  const [newItemMachine, setNewItemMachine] = useState('');
  const [newItemLocation, setNewItemLocation] = useState("Store Shelf A");

  // New Indent Form Data
  const [indentPriority, setIndentPriority] = useState("High");
  const [indentDept, setIndentDept] = useState("Production & Printing");
  const [indentRemarks, setIndentRemarks] = useState("");
  const [indentLineItems, setIndentLineItems] = useState([
    { id: 1, itemName: "Ethyl Acetate Solvent (99.8% Purity)", category: "Chemicals & Solvents", unit: "Litres", reqQty: 200, targetMachine: '' }
  ]);

  // Categories list
  const uniqueCategories = useMemo(() => {
    const set = new Set(consumables.map(c => c.category).filter(Boolean));
    return Array.from(set);
  }, [consumables]);

  // Low stock calculation
  const lowStockItemsCount = useMemo(() => {
    return (consumables || []).filter(c => c.currentStock <= c.minReserve).length;
  }, [consumables]);

  // CRITICAL SORTING & FILTERING RULE:
  // Items falling below minimum reserve level MUST automatically come to the TOP of the list!
  const sortedAndFilteredConsumables = useMemo(() => {
    return (consumables || []).filter(c => {
      if (!c) return false;
      // Search term
      const search = String(searchTerm || '').toLowerCase().trim();
      const matchesSearch = !search || 
        String(c.name || '').toLowerCase().includes(search) || 
        String(c.itemCode || '').toLowerCase().includes(search) ||
        String(c.category || '').toLowerCase().includes(search) ||
        String(c.location || '').toLowerCase().includes(search);

      // Machine Filter
      const matchesMachine = machineFilter === "ALL" || c.assignedMachine === machineFilter || c.assignedMachine === "All Printing Presses" || c.assignedMachine === "General Factory & Store";

      // Category Filter
      const matchesCategory = categoryFilter === "ALL" || c.category === categoryFilter;

      // Low Stock Filter Toggle
      const isLow = c.currentStock <= c.minReserve;
      const matchesLowStock = !lowStockOnly || isLow;

      return matchesSearch && matchesMachine && matchesCategory && matchesLowStock;
    }).sort((a, b) => {
      // Primary Sort: Low Stock Items (currentStock <= minReserve) COME FIRST!
      const aIsLow = a.currentStock <= a.minReserve;
      const bIsLow = b.currentStock <= b.minReserve;
      if (aIsLow && !bIsLow) return -1;
      if (!aIsLow && bIsLow) return 1;

      // Secondary Sort: Lowest stock percentage first
      const aRatio = a.currentStock / (a.minReserve || 1);
      const bRatio = b.currentStock / (b.minReserve || 1);
      return aRatio - bRatio;
    });
  }, [consumables, searchTerm, machineFilter, categoryFilter, lowStockOnly]);

  const consumablesPagination = usePagination(sortedAndFilteredConsumables, 50);
  const indentsPagination = usePagination(indents, 50);

  // Reset Filters
  const resetStoreFilters = () => {
    setSearchTerm("");
    setMachineFilter("ALL");
    setCategoryFilter("ALL");
    setLowStockOnly(false);
  };

  // Open Issue Stock Modal
  const handleOpenIssueModal = (item) => {
    setSelectedItemForIssue(item);
    setIssueMachine(item.assignedMachine !== "General Factory & Store" && item.assignedMachine !== "All Printing Presses" ? item.assignedMachine : (dynamicMachineList[0] || ''));
    setIssueQty(1);
    setIssueOperator("");
    setIssueShift("Morning Shift (A)");
    setIssueRemarks(`Issued to ${item.assignedMachine}`);
    setIsIssueModalOpen(true);
  };

  // Submit Issue Stock to Machine
  const handleConfirmIssueStock = async (e) => {
    e.preventDefault();
    if (!selectedItemForIssue) return;
    const qty = parseFloat(issueQty);
    if (isNaN(qty) || qty <= 0) {
      alert("Please enter a valid quantity to issue.");
      return;
    }

    if (qty > selectedItemForIssue.currentStock) {
      alert(`Cannot issue ${qty} ${selectedItemForIssue.unit}! Current available store stock is only ${selectedItemForIssue.currentStock} ${selectedItemForIssue.unit}.`);
      return;
    }

    const nextConsumables = consumables.map(c => {
      if (c.id === selectedItemForIssue.id) {
        return { ...c, currentStock: c.currentStock - qty };
      }
      return c;
    });

    // Add Audit Issue Log
    const newIssueRecord = {
      id: `ISS-2026-${Math.floor(100 + Math.random() * 900)}`,
      issueNo: `ISS-2026-${Math.floor(100 + Math.random() * 900)}`,
      date: new Date().toISOString().split('T')[0],
      indentNo: issueIndentRef || "DIRECT-STORE-ISSUE",
      itemName: selectedItemForIssue.name,
      category: selectedItemForIssue.category,
      qtyIssued: qty,
      unit: selectedItemForIssue.unit,
      targetMachine: issueMachine,
      issuedBy: loggedInActorLabel(currentUser) || formatPersonLabel(userName, userRole),
      machineOperator: issueOperator || "Shift Operator",
      shift: issueShift,
      remarks: issueRemarks || "Direct Store Machine Issue"
    };

    try {
      await setConsumables(nextConsumables);
      await setMachineIssues([newIssueRecord, ...(machineIssues || [])]);
    } catch (err) {
      alert(`The machine issue was not saved: ${err.message || err}`);
      return;
    }

    setIsIssueModalOpen(false);
    alert(`Successfully issued ${qty} ${selectedItemForIssue.unit} of "${selectedItemForIssue.name}" to ${issueMachine}!`);
  };

  // Confirm Restock Item
  const handleConfirmRestock = async (e) => {
    e.preventDefault();
    if (!selectedItemForRestock) return;
    const qty = parseFloat(restockQty);
    if (isNaN(qty) || qty <= 0) {
      alert("Please enter a valid restock quantity.");
      return;
    }

    const next = consumables.map(c => {
      if (c.id === selectedItemForRestock.id) {
        return { 
          ...c, 
          currentStock: c.currentStock + qty,
          lastRestocked: new Date().toISOString().split('T')[0]
        };
      }
      return c;
    });

    try {
      await setConsumables(next);
    } catch (err) {
      alert(`The restock was not saved: ${err.message || err}`);
      return;
    }

    setIsRestockModalOpen(false);
    alert(`Added ${qty} ${selectedItemForRestock.unit} to store stock for "${selectedItemForRestock.name}". New Stock: ${selectedItemForRestock.currentStock + qty} ${selectedItemForRestock.unit}.`);
  };

  // Add New Consumable Item
  const handleCreateNewItem = async (e) => {
    e.preventDefault();
    if (!newItemName.trim()) {
      alert("Item Name is required!");
      return;
    }

    const newItem = {
      id: `CS-${Math.floor(200 + Math.random() * 800)}`,
      itemCode: newItemCode.trim() || `CON-SP-${Math.floor(100 + Math.random() * 900)}`,
      name: newItemName.trim(),
      category: newItemCategory,
      unit: newItemUnit,
      currentStock: parseFloat(newItemStock) || 0,
      minReserve: parseFloat(newItemMinReserve) || 10,
      unitCost: parseFloat(newItemUnitCost) || 0,
      assignedMachine: newItemMachine,
      location: newItemLocation.trim() || "Store Rack",
      lastRestocked: new Date().toISOString().split('T')[0]
    };

    try {
      await setConsumables(prev => [newItem, ...prev]);
    } catch (err) {
      alert(`The store item was not saved: ${err.message || err}`);
      return;
    }
    setIsNewItemModalOpen(false);

    // Reset Form
    setNewItemName("");
    setNewItemCode("");
    alert(`New Consumable/Spare item "${newItem.name}" added to Store Inventory!`);
  };

  // Submit New Material Indent Requisition
  const handleCreateIndent = async (e) => {
    e.preventDefault();
    if (indentLineItems.length === 0) {
      alert("Please add at least one item to the material indent.");
      return;
    }

    const indentId = nextIndentNumber(indents);
    const actor = loggedInActor(currentUser);
    const raisedBy = actor.label || formatPersonLabel(userName, actor.role || userRole);
    const newIndent = {
      id: indentId,
      indentNo: indentId,
      date: indiaTodayIso(),
      priority: indentPriority,
      department: indentDept,
      raisedBy,
      raisedByUserId: actor.userId,
      raisedByEmail: actor.email,
      userRole: actor.role || userRole,
      status: "Pending Approval",
      remarks: indentRemarks || "Store / Plant Material Requisition",
      items: indentLineItems.map(item => ({
        ...item,
        reqQty: parseFloat(item.reqQty) || 1
      }))
    };

    let savedIndent = newIndent;
    try {
      if (onCreateIndent) {
        savedIndent = (await onCreateIndent(newIndent)) || newIndent;
      } else {
        await setIndents(prev => [newIndent, ...prev]);
      }
    } catch (err) {
      alert(`The material indent was not saved: ${err.message || err}`);
      return;
    }
    notifyPurchaseIndentCreated(savedIndent).catch(err => console.error("Indent email error:", err));
    setIsIndentModalOpen(false);
    alert(`Material Indent Requisition ${savedIndent.indentNo || indentId} raised successfully! Pending Admin approval.`);
  };

  // Indent Line Item Handlers
  const addIndentLineItem = () => {
    const defaultConsumable = consumables[0] || {};
    setIndentLineItems(prev => [
      ...prev,
      {
        id: Date.now(),
        itemName: defaultConsumable.name || "Ethyl Acetate Solvent",
        category: defaultConsumable.category || "Chemicals & Solvents",
        unit: defaultConsumable.unit || "Litres",
        reqQty: 100,
        targetMachine: dynamicMachineList[0] || ''
      }
    ]);
  };

  const removeIndentLineItem = (id) => {
    if (indentLineItems.length <= 1) return;
    setIndentLineItems(prev => prev.filter(item => item.id !== id));
  };

  const updateIndentLineItem = (id, field, val) => {
    setIndentLineItems(prev => prev.map(item => {
      if (item.id === id) {
        if (field === 'itemName') {
          const matched = consumables.find(c => c.name === val);
          if (matched) {
            return {
              ...item,
              itemName: matched.name,
              category: matched.category,
              unit: matched.unit,
              targetMachine: matched.assignedMachine !== "General Factory & Store" ? matched.assignedMachine : item.targetMachine
            };
          }
        }
        return { ...item, [field]: val };
      }
      return item;
    }));
  };

  // Approve / Reject Indent
  const handleUpdateIndentStatus = (indentId, newStatus) => {
    const decision = String(newStatus || '').toLowerCase();
    if ((decision.includes('approved') || decision.includes('reject')) && !canApproveIndent) {
      alert(`Access Restricted!\n\nOnly an Admin can approve or reject a material indent.\n\nYour current logged-in role is: "${actorLabel}".`);
      return;
    }
    const at = new Date().toISOString();
    setIndents(prev => prev.map(ind => {
      if (ind.id === indentId) {
        return applyIndentStatusChange(ind, { ...ind, status: newStatus }, currentUser, at);
      }
      return ind;
    }));
    alert(`Indent ${indentId} updated to "${newStatus}".`);
  };

  // ─── Edit Handlers (Strictly Restricted to Admin Role) ──────────────────────────

  // 1. Open Edit Store Item Modal (Admin Only)
  const handleOpenEditStoreItemModal = (item) => {
    if (!isAdminOnly) {
      alert(`Access Restricted!\n\nEdit option for Consumable & Spare Store items is restricted strictly to users with the Admin Role.\n\nYour current logged-in role is: "${actorLabel}". Please contact Admin to make edits.`);
      return;
    }
    setEditingStoreItem(item);
    setEditItemCode(item.itemCode || '');
    setEditItemName(item.name || '');
    setEditItemCategory(item.category || 'Chemicals & Solvents');
    setEditItemUnit(item.unit || 'Kg');
    setEditItemStock(item.currentStock ?? 0);
    setEditItemMinReserve(item.minReserve ?? 0);
    setEditItemUnitCost(item.unitCost ?? 0);
    setEditItemMachine(item.assignedMachine || '');
    setEditItemLocation(item.location || '');
    setIsEditStoreItemModalOpen(true);
  };

  // Save Edit Store Item
  const handleSaveEditStoreItem = (e) => {
    e.preventDefault();
    if (!editingStoreItem) return;
    const updatedItem = {
      ...editingStoreItem,
      itemCode: editItemCode.trim(),
      name: editItemName.trim(),
      category: editItemCategory,
      unit: editItemUnit,
      currentStock: parseFloat(editItemStock) || 0,
      minReserve: parseFloat(editItemMinReserve) || 0,
      unitCost: parseFloat(editItemUnitCost) || 0,
      assignedMachine: editItemMachine,
      location: editItemLocation.trim()
    };
    setConsumables(prev => prev.map(c => c.id === editingStoreItem.id ? updatedItem : c));
    setIsEditStoreItemModalOpen(false);
    setEditingStoreItem(null);
    alert(`Consumable store item "${updatedItem.name}" (${updatedItem.itemCode}) updated successfully!`);
  };

  // 2. Open Edit Material Indent Modal (Admin Only)
  const handleOpenEditIndentModal = (indent) => {
    if (!isAdminOnly) {
      alert(`Access Restricted!\n\nEdit option for Material Indents is restricted strictly to users with the Admin Role.\n\nYour current logged-in role is: "${actorLabel}". Please contact Admin to make edits.`);
      return;
    }
    setEditingIndent(indent);
    setEditIndentPriority(indent.priority || 'Normal');
    setEditIndentDepartment(indent.department || 'Production & Printing');
    setEditIndentRaisedBy(slipFor(indent).raisedBy.label || '');
    setEditIndentStatus(indent.status || 'Pending Approval');
    setEditIndentRemarks(indent.remarks || '');
    setEditIndentLineItems(indent.items ? JSON.parse(JSON.stringify(indent.items)) : []);
    setIsEditIndentModalOpen(true);
  };

  const addEditIndentLineItem = () => {
    const defaultConsumable = consumables[0] || {};
    setEditIndentLineItems(prev => [
      ...prev,
      {
        id: Date.now(),
        itemName: defaultConsumable.name || "Ethyl Acetate Solvent",
        category: defaultConsumable.category || "Chemicals & Solvents",
        unit: defaultConsumable.unit || "Litres",
        reqQty: 100,
        targetMachine: dynamicMachineList[0] || ''
      }
    ]);
  };

  const removeEditIndentLineItem = (index) => {
    if (editIndentLineItems.length <= 1) return;
    setEditIndentLineItems(prev => prev.filter((_, idx) => idx !== index));
  };

  const updateEditIndentLineItem = (index, field, val) => {
    setEditIndentLineItems(prev => prev.map((item, idx) => {
      if (idx === index) {
        if (field === 'itemName') {
          const matched = consumables.find(c => c.name === val);
          if (matched) {
            return {
              ...item,
              itemName: matched.name,
              category: matched.category,
              unit: matched.unit
            };
          }
        }
        return { ...item, [field]: val };
      }
      return item;
    }));
  };

  // Save Edit Material Indent
  const handleSaveEditIndent = (e) => {
    e.preventDefault();
    if (!editingIndent) return;
    if (editIndentLineItems.length === 0) {
      alert("Indent must have at least one line item!");
      return;
    }
    const boundRaiser = bindEditedPerson(editIndentRaisedBy, editingIndent, personDirectory);
    const updatedIndent = applyIndentStatusChange(editingIndent, {
      ...editingIndent,
      priority: editIndentPriority,
      department: editIndentDepartment,
      raisedBy: boundRaiser.label,
      raisedByUserId: boundRaiser.id,
      raisedByEmail: boundRaiser.email,
      userRole: boundRaiser.role || editingIndent.userRole,
      status: editIndentStatus,
      remarks: editIndentRemarks,
      items: editIndentLineItems.map(item => ({
        ...item,
        reqQty: parseFloat(item.reqQty) || 1
      }))
    }, currentUser);
    setIndents(prev => prev.map(ind => ind.id === editingIndent.id ? updatedIndent : ind));
    setIsEditIndentModalOpen(false);
    setEditingIndent(null);
    alert(`Material Indent ${updatedIndent.indentNo} updated successfully!`);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      {/* Header Action Row */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: '10px', marginBottom: '-8px' }}>
        <button 
          className="btn-secondary" 
          style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
          onClick={() => setIsNewItemModalOpen(true)}
        >
          <Plus size={16} /> Add Store Consumable / Spare
        </button>
        <button 
          className="btn-primary" 
          style={{ display: 'flex', alignItems: 'center', gap: '8px', background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' }}
          onClick={() => {
            setIndentLineItems([
              { id: Date.now(), itemName: consumables[0]?.name || "Ethyl Acetate Solvent", category: consumables[0]?.category || "Chemicals", unit: consumables[0]?.unit || "Litres", reqQty: 100, targetMachine: dynamicMachineList[0] || '' }
            ]);
            setIsIndentModalOpen(true);
          }}
        >
          <Plus size={18} /> Raise Material Indent
        </button>
      </div>

      {/* Main Tab Navigation Buttons */}
      <div className="scrollable-tabs-container">
        <button 
          className={`btn-secondary ${activeSubTab === 'store' ? 'active' : ''}`}
          style={{ 
            padding: '10px 20px', 
            fontSize: '0.9rem', 
            fontWeight: '700',
            borderRadius: '8px 8px 0 0',
            borderBottom: activeSubTab === 'store' ? '3px solid var(--primary-brand)' : '3px solid transparent',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          onClick={() => chooseStoreTab('store')}
        >
          <Package size={18} /> Consumables & Spares Store ({(consumables || []).length})
          {lowStockItemsCount > 0 && (
            <span className="badge badge-danger" style={{ padding: '2px 8px', fontSize: '0.75rem' }}>
              {lowStockItemsCount} Low Stock
            </span>
          )}
        </button>

        <button 
          className={`btn-secondary ${activeSubTab === 'indents' ? 'active' : ''}`}
          style={{ 
            padding: '10px 20px', 
            fontSize: '0.9rem', 
            fontWeight: '700',
            borderRadius: '8px 8px 0 0',
            borderBottom: activeSubTab === 'indents' ? '3px solid var(--primary-brand)' : '3px solid transparent',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          onClick={() => chooseStoreTab('indents')}
        >
          <ClipboardList size={18} /> Material Requisition Indents ({(indents || []).length})
          {(indents || []).filter(i => i.status === 'Pending Approval').length > 0 && (
            <span className="badge badge-warning" style={{ padding: '2px 8px', fontSize: '0.75rem' }}>
              {(indents || []).filter(i => i.status === 'Pending Approval').length} Pending
            </span>
          )}
        </button>

        <button 
          className={`btn-secondary ${activeSubTab === 'issues' ? 'active' : ''}`}
          style={{ 
            padding: '10px 20px', 
            fontSize: '0.9rem', 
            fontWeight: '700',
            borderRadius: '8px 8px 0 0',
            borderBottom: activeSubTab === 'issues' ? '3px solid var(--primary-brand)' : '3px solid transparent',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          onClick={() => chooseStoreTab('issues')}
        >
          <Cpu size={18} /> Machine Stock Issue Log ({(machineIssues || []).length})
        </button>

        <button 
          className={`btn-secondary ${activeSubTab === 'pellet_fuel' ? 'active' : ''}`}
          style={{ 
            padding: '10px 20px', 
            fontSize: '0.9rem', 
            fontWeight: '700',
            borderRadius: '8px 8px 0 0',
            borderBottom: activeSubTab === 'pellet_fuel' ? '3px solid #d97706' : '3px solid transparent',
            color: activeSubTab === 'pellet_fuel' ? '#d97706' : undefined,
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          onClick={() => chooseStoreTab('pellet_fuel')}
        >
          <Flame size={18} style={{ color: '#d97706' }} /> Pellet Fuel Stock & Boiler Consumption
        </button>
      </div>

      {/* ========================================================================= */}
      {/* SUB-TAB 4: BOILER PELLET FUEL STOCK & CONSUMPTION                         */}
      {/* ========================================================================= */}
      {activeSubTab === 'pellet_fuel' && (
        <PelletFuelManagement 
          urlParams={urlParams}
          currentUser={currentUser}
          userRole={userRole}
          userName={pelletUserName}
          vendors={vendors}
          machines={machines}
          inventory={inventory}
          loadError={pelletLoadError}
          onAllocatePelletGrnNumber={onAllocatePelletGrnNumber}
          pelletInwards={pelletInwards}
          pelletConsumptions={pelletConsumptions}
          onSavePelletInward={onSavePelletInward}
          onDeletePelletInward={onDeletePelletInward}
          onSavePelletConsumption={onSavePelletConsumption}
          onDeletePelletConsumption={onDeletePelletConsumption}
        />
      )}

      {/* ========================================================================= */}
      {/* SUB-TAB 1: CONSUMABLES & SPARE PARTS STORE */}
      {/* ========================================================================= */}
      {activeSubTab === 'store' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          {/* Reserve Alert Prompt Banner for Low Stock Items */}
          {lowStockItemsCount > 0 && (
            <div className="glass-panel" style={{ padding: '16px 20px', background: '#fef2f2', border: '1px solid #fca5a5', borderRadius: '10px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <ShieldAlert size={26} style={{ color: '#dc2626' }} />
                <div>
                  <h4 style={{ fontSize: '1rem', fontWeight: '800', color: '#991b1b', marginBottom: '2px' }}>
                    Reserve Alert: {lowStockItemsCount} Consumable / Spare Items Below Minimum Quantities!
                  </h4>
                  <p style={{ fontSize: '0.85rem', color: '#7f1d1d' }}>
                    Items falling below safety reserve thresholds are prioritized at the top of the inventory. Please raise material indents to avoid machine downtime.
                  </p>
                </div>
              </div>

              <div style={{ display: 'flex', gap: '10px', alignItems: 'center' }}>
                <button 
                  className="btn-secondary" 
                  style={{ padding: '6px 14px', fontSize: '0.8rem', background: '#ffffff', color: '#dc2626', borderColor: '#fca5a5', fontWeight: '700' }}
                  onClick={() => setLowStockOnly(prev => !prev)}
                >
                  {lowStockOnly ? 'Show All Store Items' : `Filter Below Reserve (${lowStockItemsCount})`}
                </button>
                <button 
                  className="btn-primary" 
                  style={{ padding: '6px 14px', fontSize: '0.8rem', background: '#dc2626', fontWeight: '700' }}
                  onClick={() => {
                    setIsIndentModalOpen(true);
                  }}
                >
                  Raise Requisition Indent
                </button>
              </div>
            </div>
          )}

          {/* Filters Bar: Machine-wise Filter, Low Quantity Filter & Category Filter */}
          <div className="glass-panel" style={{ padding: '18px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', gap: '12px', flexWrap: 'wrap' }}>
              <h3 style={{ fontSize: '0.95rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
                <SlidersHorizontal size={16} style={{ color: 'var(--primary-brand)' }} /> Filter Store Inventory
              </h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
                <span style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>
                  Showing <b>{(sortedAndFilteredConsumables || []).length}</b> of <b>{(consumables || []).length}</b> Items
                </span>
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="download-consumables-stock"
                  disabled={sortedAndFilteredConsumables.length === 0}
                  title="Download every store row that matches the current search and filters"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '6px', padding: '6px 12px', fontSize: '0.8rem', fontWeight: '700' }}
                  onClick={() => downloadConsumablesStockWorkbook(sortedAndFilteredConsumables)}
                >
                  <Download size={15} /> Download Excel
                </button>
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '14px', marginBottom: '12px' }}>
              
              {/* Search Bar */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Search Item / Code / Location</label>
                <div style={{ position: 'relative' }}>
                  <Search size={16} style={{ position: 'absolute', left: '10px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="Search doctor blades, ethyl acetate..." 
                    style={{ paddingLeft: '32px', fontSize: '0.85rem' }}
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                  />
                </div>
              </div>

              {/* Machine-wise Filter */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Filter by Machine</label>
                <SearchableSelect 
                  className="form-control" 
                  style={{ fontSize: '0.85rem', padding: '6px 12px' }}
                  value={machineFilter}
                  onChange={e => setMachineFilter(e.target.value)}
                >
                  <option value="ALL">All Machines &amp; Plant Units</option>
                  {dynamicMachineList.map(m => (
                    <option key={m} value={m}>{m}</option>
                  ))}
                </SearchableSelect>
              </div>

              {/* Low Quantity Filter Toggle */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Quantity Status Filter</label>
                <SearchableSelect 
                  className="form-control" 
                  style={{ fontSize: '0.85rem', padding: '6px 12px', color: lowStockOnly ? '#dc2626' : 'inherit', fontWeight: lowStockOnly ? '700' : 'normal' }}
                  value={lowStockOnly ? "LOW_ONLY" : "ALL"}
                  onChange={e => setLowStockOnly(e.target.value === "LOW_ONLY")}
                >
                  <option value="ALL">All Items (Below Reserve Promoted to Top)</option>
                  <option value="LOW_ONLY">⚠️ Low Stock / Below Reserve Level Only ({lowStockItemsCount})</option>
                </SearchableSelect>
              </div>

              {/* Category Filter */}
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', display: 'block', marginBottom: '4px' }}>Category Filter</label>
                <SearchableSelect 
                  className="form-control" 
                  style={{ fontSize: '0.85rem', padding: '6px 12px' }}
                  value={categoryFilter}
                  onChange={e => setCategoryFilter(e.target.value)}
                >
                  <option value="ALL">All Categories ({uniqueCategories.length})</option>
                  {uniqueCategories.map(cat => (
                    <option key={cat} value={cat}>{cat}</option>
                  ))}
                </SearchableSelect>
              </div>

            </div>

            {(searchTerm || machineFilter !== 'ALL' || categoryFilter !== 'ALL' || lowStockOnly) && (
              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                <button 
                  className="btn-secondary" 
                  style={{ padding: '4px 10px', fontSize: '0.75rem', color: '#dc2626', borderColor: '#fca5a5', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                  onClick={resetStoreFilters}
                >
                  <RotateCcw size={12} /> Reset Filters
                </button>
              </div>
            )}
          </div>

          {/* Consumables Store Table */}
          <div className="glass-panel" style={{ padding: '20px' }}>
            {sortedAndFilteredConsumables.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)' }}>
                <Package size={36} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
                <h4 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '4px' }}>No Consumable or Spare Items Found</h4>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '16px' }}>No store items match your selected filters.</p>
                <button className="btn-secondary" onClick={resetStoreFilters}>Reset All Filters</button>
              </div>
            ) : (
              <div className="table-responsive">
                <table className="data-table">
                <thead>
                  <tr>
                    <th>Item Code</th>
                    <th>Item Description</th>
                    <th>Category</th>
                    <th>Current Stock</th>
                    <th>Min Reserve Level</th>
                    <th>Status & Alert</th>
                    <th>Assigned Machine</th>
                    <th>Location Bin</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {consumablesPagination.paginatedItems.map(item => {
                    const isBelowReserve = item.currentStock <= item.minReserve;
                    const stockRatio = (item.currentStock / (item.minReserve || 1)) * 100;

                    return (
                      <tr 
                        key={item.id}
                        style={{ 
                          background: isBelowReserve ? '#fff5f5' : 'transparent',
                          borderLeft: isBelowReserve ? '4px solid #dc2626' : 'none'
                        }}
                      >
                        <td>
                          <span className="badge badge-both" style={{ fontFamily: 'monospace' }}>{item.itemCode}</span>
                        </td>
                        <td style={{ fontWeight: '700', color: 'var(--text-primary)' }}>
                          {item.name}
                        </td>
                        <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                          {item.category}
                        </td>
                        <td>
                          <strong style={{ fontSize: '1rem', color: isBelowReserve ? '#dc2626' : '#047857' }}>
                            {item.currentStock} {item.unit}
                          </strong>
                        </td>
                        <td style={{ fontSize: '0.9rem', fontWeight: '600', color: 'var(--text-secondary)' }}>
                          {item.minReserve} {item.unit}
                        </td>
                        <td>
                          {isBelowReserve ? (
                            <span className="badge badge-danger" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '4px 10px', fontSize: '0.75rem', background: '#fee2e2', color: '#991b1b' }}>
                              <AlertTriangle size={13} /> Below Reserve (Reorder Needed)
                            </span>
                          ) : (
                            <span className="badge badge-success" style={{ display: 'inline-flex', alignItems: 'center', gap: '4px', padding: '4px 10px', fontSize: '0.75rem' }}>
                              <CheckCircle2 size={13} /> Stock Healthy ({Math.round(stockRatio)}%)
                            </span>
                          )}
                        </td>
                        <td style={{ fontSize: '0.8rem', fontWeight: '600' }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                            <Cpu size={14} style={{ color: 'var(--primary-brand)' }} /> {item.assignedMachine}
                          </span>
                        </td>
                        <td style={{ fontSize: '0.8rem', color: 'var(--text-muted)' }}>
                          {item.location}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                            <button 
                              className="btn-secondary" 
                              style={{ 
                                padding: '4px 8px', 
                                fontSize: '0.75rem', 
                                display: 'inline-flex', 
                                alignItems: 'center', 
                                gap: '4px',
                                opacity: isAdminOnly ? 1 : 0.6,
                                cursor: isAdminOnly ? 'pointer' : 'not-allowed'
                              }}
                              onClick={() => handleOpenEditStoreItemModal(item)}
                              title={isAdminOnly ? "Edit Store Item Details (Admin Only)" : "Permission Denied: Edit option restricted to Admin Role"}
                            >
                              {!isAdminOnly ? <LockIcon size={12} /> : <Edit size={13} />} Edit
                            </button>
                            <button 
                              className="btn-primary" 
                              style={{ padding: '4px 10px', fontSize: '0.75rem', background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              onClick={() => handleOpenIssueModal(item)}
                              title="Issue material to machine"
                            >
                              <ArrowDownToLine size={13} /> Issue to Machine
                            </button>
                            <button 
                              className="btn-secondary" 
                              style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                              onClick={() => {
                                setSelectedItemForRestock(item);
                                setRestockQty(item.minReserve * 2 - item.currentStock > 0 ? item.minReserve * 2 - item.currentStock : 50);
                                setIsRestockModalOpen(true);
                              }}
                              title="Restock store inventory"
                            >
                              + Restock
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <TablePagination
                currentPage={consumablesPagination.currentPage}
                totalItems={consumablesPagination.totalItems}
                pageSize={consumablesPagination.pageSize}
                onPageChange={consumablesPagination.setCurrentPage}
                onPageSizeChange={consumablesPagination.setPageSize}
              />
            </div>
          )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-TAB 2: MATERIAL REQUISITION INDENTS */}
      {/* ========================================================================= */}
      {activeSubTab === 'indents' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
            <div>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '800' }}>Store & Plant Manager Material Indent Requisitions</h3>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '2px' }}>
                Track and approve material indents for Inks, Solvents, Adhesive, Consumables & Spare parts.
              </p>
            </div>

            <button 
              className="btn-primary" 
              style={{ display: 'flex', alignItems: 'center', gap: '8px' }}
              onClick={() => {
                setIndentLineItems([
                  { id: Date.now(), itemName: consumables[0]?.name || "Ethyl Acetate Solvent", category: consumables[0]?.category || "Chemicals", unit: consumables[0]?.unit || "Litres", reqQty: 100, targetMachine: dynamicMachineList[0] || '' }
                ]);
                setIsIndentModalOpen(true);
              }}
            >
              <Plus size={18} /> Raise New Material Indent
            </button>
          </div>

          <div className="glass-panel" style={{ padding: '20px' }}>
            {(indents || []).length === 0 ? (
              <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)' }}>
                <ClipboardList size={36} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
                <h4 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '4px' }}>No Material Indents Raised</h4>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '16px' }}>Click below to raise a new requisition indent.</p>
              </div>
            ) : (
              <div className="table-responsive">
                <table className="data-table">
                <thead>
                  <tr>
                    <th>Indent No</th>
                    <th>Date</th>
                    <th>Priority</th>
                    <th>Department & Raised By</th>
                    <th>Requisition Line Items</th>
                    <th>Status</th>
                    <th>Remarks</th>
                    <th>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {indentsPagination.paginatedItems.map(indent => {
                    const isPending = indent.status === 'Pending Approval';
                    const isApproved = indent.status === 'Approved';
                    const isIssued = indent.status === 'Issued to Machine';

                    return (
                      <tr key={indent.id}>
                        <td>
                          <strong style={{ color: 'var(--primary-brand)' }}>{indent.indentNo}</strong>
                        </td>
                        <td style={{ fontSize: '0.85rem' }}>{indent.date}</td>
                        <td>
                          <span 
                            className={`badge ${
                              indent.priority === 'Urgent' ? 'badge-danger' : 
                              indent.priority === 'High' ? 'badge-warning' : 'badge-info'
                            }`}
                            style={{ fontSize: '0.75rem', fontWeight: '700' }}
                          >
                            {indent.priority}
                          </span>
                        </td>
                        <td>
                          <div style={{ fontSize: '0.85rem', fontWeight: '700' }}>{slipFor(indent).raisedBy.label || '—'}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{indent.department}</div>
                        </td>
                        <td>
                          <div style={{ fontSize: '0.8rem', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                            {indent.items.map((it, idx) => (
                              <div key={idx} style={{ background: '#f8fafc', padding: '4px 8px', borderRadius: '4px', border: '1px solid #e2e8f0' }}>
                                <b>{it.reqQty} {it.unit}</b> × {it.itemName}
                                <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>📍 Machine: {it.targetMachine}</div>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td>
                          <span 
                            className={`badge ${
                              isIssued ? 'badge-success' :
                              isApproved ? 'badge-info' :
                              isPending ? 'badge-warning' : 'badge-danger'
                            }`}
                            style={{ padding: '4px 10px', fontSize: '0.75rem', fontWeight: '700' }}
                          >
                            {indent.status}
                          </span>
                        </td>
                        <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', maxWidth: '200px' }}>
                          {indent.remarks}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center' }}>
                            {/* Edit Material Indent Button (Admin Role Only) */}
                            <button 
                              className="btn-secondary" 
                              style={{ 
                                padding: '4px 8px', 
                                fontSize: '0.75rem', 
                                display: 'inline-flex', 
                                alignItems: 'center', 
                                gap: '4px',
                                opacity: isAdminOnly ? 1 : 0.6,
                                cursor: isAdminOnly ? 'pointer' : 'not-allowed'
                              }}
                              onClick={() => handleOpenEditIndentModal(indent)}
                              title={isAdminOnly ? "Edit Requisition Indent Details (Admin Only)" : "Permission Denied: Edit option restricted to Admin Role"}
                            >
                              {!isAdminOnly ? <LockIcon size={12} /> : <Edit size={13} />} Edit
                            </button>

                            <button 
                              className="btn-secondary" 
                              style={{ padding: '4px 8px', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              onClick={() => setSelectedIndentForPrint(indent)}
                              title="Print Material Indent Note"
                            >
                              <Printer size={13} /> Print Slip
                            </button>

                            {/* Raise PO Button (Admin Restricted) */}
                            <button 
                              className="btn-primary" 
                              style={{ 
                                padding: '4px 10px', 
                                fontSize: '0.75rem', 
                                background: indent.poNumber ? '#047857' : (isAdminRole ? 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' : '#94a3b8'),
                                cursor: isAdminRole ? 'pointer' : 'not-allowed',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: '4px'
                              }}
                              onClick={() => handleOpenRaisePO(indent)}
                              title={isAdminRole ? (indent.poNumber ? `View/Re-issue PO ${indent.poNumber}` : "Issue Official Purchase Order (Admin Only)") : "Permission Denied: PO Issuance restricted to Admin Role"}
                            >
                              {!isAdminRole && <LockIcon size={12} />}
                              <FileText size={13} /> {indent.poNumber ? `PO: ${indent.poNumber}` : 'Raise PO'}
                            </button>

                            {isPending && (
                              <>
                                <button 
                                  className="btn-primary" 
                                  style={{
                                    padding: '4px 8px',
                                    fontSize: '0.75rem',
                                    background: canApproveIndent ? '#047857' : '#94a3b8',
                                    opacity: canApproveIndent ? 1 : 0.7,
                                    cursor: canApproveIndent ? 'pointer' : 'not-allowed',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                  }}
                                  disabled={!canApproveIndent}
                                  onClick={() => handleUpdateIndentStatus(indent.id, 'Approved')}
                                  title={canApproveIndent ? 'Approve material indent' : 'Only an Admin can approve a material indent'}
                                >
                                  {!canApproveIndent && <LockIcon size={12} />} Approve
                                </button>
                                <button 
                                  className="btn-secondary" 
                                  style={{
                                    padding: '4px 8px',
                                    fontSize: '0.75rem',
                                    color: canApproveIndent ? '#dc2626' : '#94a3b8',
                                    borderColor: canApproveIndent ? '#fca5a5' : '#cbd5e1',
                                    opacity: canApproveIndent ? 1 : 0.7,
                                    cursor: canApproveIndent ? 'pointer' : 'not-allowed',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '4px'
                                  }}
                                  disabled={!canApproveIndent}
                                  onClick={() => handleUpdateIndentStatus(indent.id, 'Rejected')}
                                  title={canApproveIndent ? 'Reject material indent' : 'Only an Admin can reject a material indent'}
                                >
                                  {!canApproveIndent && <LockIcon size={12} />} Reject
                                </button>
                              </>
                            )}

                            {isApproved && (
                              <button 
                                className="btn-primary" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem', background: 'linear-gradient(135deg, #059669 0%, #047857 100%)' }}
                                onClick={() => handleUpdateIndentStatus(indent.id, 'Issued to Machine')}
                              >
                                Mark Issued
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <TablePagination
                currentPage={indentsPagination.currentPage}
                totalItems={indentsPagination.totalItems}
                pageSize={indentsPagination.pageSize}
                onPageChange={indentsPagination.setCurrentPage}
                onPageSizeChange={indentsPagination.setPageSize}
              />
            </div>
          )}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* SUB-TAB 3: MACHINE STOCK ISSUE LOG */}
      {/* ========================================================================= */}
      {activeSubTab === 'issues' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '20px' }}>
          <div>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '800' }}>Machine Stock Issue History Audit Log</h3>
            <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '2px' }}>
              Real-time audit log of store consumables, solvents, inks, and adhesives issued to specific plant machinery.
            </p>
          </div>

          <div className="glass-panel" style={{ padding: '20px' }}>
            <div className="table-responsive">
              <table className="data-table">
              <thead>
                <tr>
                  <th>Issue No</th>
                  <th>Date</th>
                  <th>Indent Ref</th>
                  <th>Issued Item</th>
                  <th>Quantity Issued</th>
                  <th>Target Machine</th>
                  <th>Issued By</th>
                  <th>Machine Operator & Shift</th>
                  <th>Remarks</th>
                </tr>
              </thead>
              <tbody>
                {machineIssues.map(issue => (
                  <tr key={issue.id}>
                    <td><strong style={{ color: 'var(--primary-brand)' }}>{issue.issueNo}</strong></td>
                    <td style={{ fontSize: '0.85rem' }}>{formatPlantDateTime(issue.date)}</td>
                    <td><span className="badge badge-both">{issue.indentNo}</span></td>
                    <td style={{ fontWeight: '700' }}>{issue.itemName}</td>
                    <td><b style={{ color: '#047857', fontSize: '0.95rem' }}>{issue.qtyIssued} {issue.unit}</b></td>
                    <td style={{ fontSize: '0.85rem', fontWeight: '700' }}>
                      <Cpu size={14} inline style={{ color: 'var(--primary-brand)', marginRight: '4px' }} /> {issue.targetMachine}
                    </td>
                    <td style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>{issue.issuedBy}</td>
                    <td style={{ fontSize: '0.8rem' }}>
                      <div>{issue.machineOperator}</div>
                      <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>{issue.shift}</div>
                    </td>
                    <td style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>{issue.remarks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 1: ISSUE MATERIAL TO MACHINE */}
      {/* ========================================================================= */}
      {isIssueModalOpen && selectedItemForIssue && (
        <div className="modal-overlay" onClick={() => setIsIssueModalOpen(false)}>
          <div className="modal-content" style={{ width: '640px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            
            {/* Dark Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(5, 150, 105, 0.2)', padding: '10px', borderRadius: '10px', color: '#34d399', border: '1px solid rgba(52, 211, 153, 0.3)' }}>
                  <ArrowDownToLine size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Issue Store Material to Machine
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Deduct stock and record machine floor usage log
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsIssueModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmIssueStock} style={{ padding: '24px' }}>
              <div style={{ background: '#f8fafc', padding: '14px 18px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '18px' }}>
                <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', letterSpacing: '0.04em' }}>SELECTED STORE ITEM</div>
                <div style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', marginTop: '2px' }}>{selectedItemForIssue.name}</div>
                <div style={{ display: 'flex', gap: '20px', marginTop: '6px', fontSize: '0.85rem' }}>
                  <span>SKU Code: <b style={{ fontFamily: 'monospace', color: '#4f46e5' }}>{selectedItemForIssue.itemCode}</b></span>
                  <span>Available Stock: <b style={{ color: '#047857' }}>{selectedItemForIssue.currentStock} {selectedItemForIssue.unit}</b></span>
                </div>
              </div>

              <div className="form-grid">
                <div>
                  <label className="form-label">Target Machine / Plant Unit *</label>
                  <SearchableSelect className="form-control" value={issueMachine} onChange={e => setIssueMachine(e.target.value)}>
                    {dynamicMachineList.map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Quantity to Issue ({selectedItemForIssue.unit}) *</label>
                  <input 
                    type="number" 
                    step="any"
                    max={selectedItemForIssue.currentStock}
                    min="0.1"
                    className="form-control" 
                    value={issueQty} 
                    onChange={e => setIssueQty(e.target.value)} 
                    required
                  />
                </div>

                <div>
                  <label className="form-label">Machine Operator Name</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. Ramesh Kumar"
                    value={issueOperator} 
                    onChange={e => setIssueOperator(e.target.value)} 
                  />
                </div>

                <div>
                  <label className="form-label">Work Shift</label>
                  <SearchableSelect className="form-control" value={issueShift} onChange={e => setIssueShift(e.target.value)}>
                    <option value="Morning Shift (A)">Morning Shift (A)</option>
                    <option value="Evening Shift (B)">Evening Shift (B)</option>
                    <option value="Night Shift (C)">Night Shift (C)</option>
                  </SearchableSelect>
                </div>
              </div>

              <div style={{ marginTop: '14px' }}>
                <label className="form-label">Indent / Order Reference</label>
                <input 
                  type="text" 
                  className="form-control" 
                  placeholder="e.g. IND-2026-101 or ORD-2026-089"
                  value={issueIndentRef} 
                  onChange={e => setIssueIndentRef(e.target.value)} 
                />
              </div>

              <div style={{ marginTop: '14px' }}>
                <label className="form-label">Issue Remarks / Purpose</label>
                <textarea 
                  className="form-control" 
                  rows="2" 
                  placeholder="e.g. Issued 1 drum for Britannia Bourbon 250g print batch"
                  value={issueRemarks}
                  onChange={e => setIssueRemarks(e.target.value)}
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" style={{ padding: '9px 18px' }} onClick={() => setIsIssueModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ padding: '10px 22px', fontWeight: '800', background: 'linear-gradient(135deg, #059669 0%, #047857 100%)', borderColor: '#059669' }}>Confirm Issue & Deduct Stock</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: RAISE NEW MATERIAL INDENT */}
      {/* ========================================================================= */}
      {isIndentModalOpen && (
        <div className="modal-overlay" onClick={() => setIsIndentModalOpen(false)}>
          <div className="modal-content" style={{ width: '850px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            
            {/* Dark Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(99, 102, 241, 0.2)', padding: '10px', borderRadius: '10px', color: '#818cf8', border: '1px solid rgba(129, 140, 248, 0.3)' }}>
                  <ClipboardList size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Raise Store & Plant Material Requisition Indent
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Create official requisition slip for shopfloor consumables & spares
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsIndentModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateIndent} style={{ padding: '24px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '16px' }}>
                <div>
                  <label className="form-label">Priority Level *</label>
                  <SearchableSelect className="form-control" value={indentPriority} onChange={e => setIndentPriority(e.target.value)}>
                    <option value="Normal">Normal Priority</option>
                    <option value="High">High Priority</option>
                    <option value="Urgent">🚨 Urgent (Machine Down Warning)</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Requisition Department *</label>
                  <SearchableSelect className="form-control" value={indentDept} onChange={e => setIndentDept(e.target.value)}>
                    <option value="Production & Printing">Production & Printing</option>
                    <option value="Lamination & Store">Lamination & Store</option>
                    <option value="Slitting & Pouching">Slitting & Pouching</option>
                    <option value="Maintenance Workshop">Maintenance Workshop</option>
                    <option value="Store & Inventory">Store & Inventory</option>
                  </SearchableSelect>
                </div>
              </div>

              {/* Line Items Table */}
              <div style={{ marginTop: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                  <h4 style={{ fontSize: '0.95rem', fontWeight: '800', margin: 0 }}>Requisition Items List</h4>
                  <button type="button" className="btn-secondary" style={{ padding: '4px 10px', fontSize: '0.75rem' }} onClick={addIndentLineItem}>
                    + Add Item Row
                  </button>
                </div>

                <div className="table-responsive" style={{ overflowX: 'auto', maxHeight: '280px', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                  <table className="data-table" style={{ fontSize: '0.85rem', width: '100%', minWidth: '700px', margin: 0 }}>
                    <thead>
                      <tr>
                        <th style={{ minWidth: '220px' }}>Select Store Item / Description</th>
                        <th style={{ minWidth: '120px' }}>Category</th>
                        <th style={{ minWidth: '75px' }}>Unit</th>
                        <th style={{ minWidth: '100px' }}>Required Qty</th>
                        <th style={{ minWidth: '180px' }}>Target Machine</th>
                        <th style={{ minWidth: '50px', textAlign: 'center' }}>Remove</th>
                      </tr>
                    </thead>
                    <tbody>
                      {indentLineItems.map((item) => (
                        <tr key={item.id}>
                          <td>
                            <SearchableSelect 
                              className="form-control" 
                              triggerStyle={{ fontSize: '0.85rem' }}
                              value={item.itemName} 
                              onChange={e => updateIndentLineItem(item.id, 'itemName', e.target.value)}
                            >
                              {consumables.map(c => (
                                <option key={c.id} value={c.name}>{c.name} (Stock: {c.currentStock} {c.unit})</option>
                              ))}
                            </SearchableSelect>
                          </td>
                          <td>
                            <input type="text" className="form-control" value={item.category} disabled style={{ fontSize: '0.8rem', background: '#f1f5f9' }} />
                          </td>
                          <td>
                            <input type="text" className="form-control" value={item.unit} disabled style={{ fontSize: '0.8rem', width: '70px', background: '#f1f5f9' }} />
                          </td>
                          <td>
                            <input 
                              type="number" 
                              step="any"
                              className="form-control" 
                              style={{ fontSize: '0.85rem', width: '100px' }}
                              value={item.reqQty} 
                              onChange={e => updateIndentLineItem(item.id, 'reqQty', e.target.value)} 
                              required
                            />
                          </td>
                          <td>
                            <SearchableSelect 
                              className="form-control" 
                              triggerStyle={{ fontSize: '0.8rem' }}
                              value={item.targetMachine} 
                              onChange={e => updateIndentLineItem(item.id, 'targetMachine', e.target.value)}
                            >
                              {dynamicMachineList.map(m => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </SearchableSelect>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button 
                              type="button" 
                              className="btn-secondary" 
                              style={{ color: '#dc2626', borderColor: '#fca5a5', padding: '4px 8px' }}
                              onClick={() => removeIndentLineItem(item.id)}
                            >
                              <X size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <label className="form-label">Indent Remarks & Justification</label>
                <textarea 
                  className="form-control" 
                  rows="2" 
                  placeholder="State batch details, machine emergency, or general restock reason..."
                  value={indentRemarks} 
                  onChange={e => setIndentRemarks(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: 'auto', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsIndentModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary">Submit Material Indent</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: RESTOCK STORE ITEM */}
      {/* ========================================================================= */}
      {isRestockModalOpen && selectedItemForRestock && (
        <div className="modal-overlay" onClick={() => setIsRestockModalOpen(false)}>
          <div className="modal-content" style={{ width: '540px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            
            {/* Dark Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(99, 102, 241, 0.2)', padding: '10px', borderRadius: '10px', color: '#818cf8', border: '1px solid rgba(129, 140, 248, 0.3)' }}>
                  <RotateCcw size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.15rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Restock Store Item
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Inward received stock for {selectedItemForRestock.name}
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsRestockModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmRestock} style={{ padding: '24px' }}>
              <div style={{ marginBottom: '14px', fontSize: '0.85rem' }}>
                Current Available Stock: <b>{selectedItemForRestock.currentStock} {selectedItemForRestock.unit}</b>
                <br />
                Minimum Reserve Level: <b style={{ color: '#dc2626' }}>{selectedItemForRestock.minReserve} {selectedItemForRestock.unit}</b>
              </div>

              <div className="form-group">
                <label className="form-label">Restock / Received Quantity ({selectedItemForRestock.unit}) *</label>
                <input 
                  type="number" 
                  step="any"
                  className="form-control" 
                  value={restockQty} 
                  onChange={e => setRestockQty(e.target.value)} 
                  required 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '20px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsRestockModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary">Add to Store Inventory</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 4: ADD NEW CONSUMABLE / SPARE ITEM */}
      {/* ========================================================================= */}
      {isNewItemModalOpen && (
        <div className="modal-overlay" onClick={() => setIsNewItemModalOpen(false)}>
          <div className="modal-content" style={{ width: '700px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            
            {/* Dark Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(99, 102, 241, 0.2)', padding: '10px', borderRadius: '10px', color: '#818cf8', border: '1px solid rgba(129, 140, 248, 0.3)' }}>
                  <PackagePlus size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Add New Consumable or Spare Item to Store
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Register new store items, reserve thresholds, stock levels & assigned plant machines
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsNewItemModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleCreateNewItem} style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="form-grid">
                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Item Description / Name *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. 0.15mm MDC Doctor Blades" 
                    value={newItemName} 
                    onChange={e => setNewItemName(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Item Code / SKU</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. CON-BLD-002" 
                    value={newItemCode} 
                    onChange={e => setNewItemCode(e.target.value)} 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Category *</label>
                  <SearchableSelect className="form-control" value={newItemCategory} onChange={e => setNewItemCategory(e.target.value)}>
                    <option value="Chemicals & Solvents">Chemicals & Solvents</option>
                    <option value="Printing Inks">Printing Inks</option>
                    <option value="Adhesives & Hardener">Adhesives & Hardener</option>
                    <option value="Doctor Blades & Wipers">Doctor Blades & Wipers</option>
                    <option value="Rollers & Sleeves">Rollers & Sleeves</option>
                    <option value="Spare Parts & Bearings">Spare Parts & Bearings</option>
                    <option value="Lubricants & Oils">Lubricants & Oils</option>
                    <option value="Tapes & Consumables">Tapes & Consumables</option>
                    <option value="Safety Gear (PPE)">Safety Gear (PPE)</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Unit of Measure *</label>
                  <SearchableSelect className="form-control" value={newItemUnit} onChange={e => setNewItemUnit(e.target.value)}>
                    <option value="Kg">Kg</option>
                    <option value="Litres">Litres</option>
                    <option value="Meters">Meters</option>
                    <option value="Pcs">Pcs</option>
                    <option value="Rolls">Rolls</option>
                    <option value="Boxes">Boxes</option>
                    <option value="Pack">Pack</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Initial Current Stock *</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={newItemStock} 
                    onChange={e => setNewItemStock(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Minimum Reserve Threshold Level *</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={newItemMinReserve} 
                    onChange={e => setNewItemMinReserve(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Unit Cost (₹)</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={newItemUnitCost} 
                    onChange={e => setNewItemUnitCost(e.target.value)} 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Assigned Machine / Usage</label>
                  <SearchableSelect className="form-control" value={newItemMachine} onChange={e => setNewItemMachine(e.target.value)}>
                    <option value="">— Select Machine / Usage Area —</option>
                    {dynamicMachineList.map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </SearchableSelect>
                  <div style={{ fontSize: '0.72rem', color: 'var(--text-muted)', marginTop: '4px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                    <Settings size={11} />
                    To add a machine, go to <strong>Letterhead &amp; Settings → Plant Machine Directory</strong> or <strong>Printing Machine Scheduler → Machine Settings</strong>
                  </div>
                </div>
              </div>

              <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
                <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Storage Bin Location</label>
                <input 
                  type="text" 
                  className="form-control" 
                  placeholder="e.g. Bin B-12 / Ink Room Rack 2" 
                  value={newItemLocation} 
                  onChange={e => setNewItemLocation(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '8px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" style={{ padding: '9px 20px' }} onClick={() => setIsNewItemModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ padding: '10px 24px', fontWeight: '800', background: 'linear-gradient(135deg, #4f46e5 0%, #3730a3 100%)', borderColor: '#4f46e5' }}>Add Store Item</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 5: PRINTABLE MATERIAL INDENT SLIP */}
      {/* ========================================================================= */}
      {selectedIndentForPrint && (
        <div className="modal-overlay" onClick={() => setSelectedIndentForPrint(null)}>
          <div className="modal-content" style={{ width: '750px', maxWidth: '95vw', maxHeight: '90vh', padding: '0', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            
            {/* Header Toolbar */}
            <div className="no-print" style={{ padding: '14px 20px', background: '#0f172a', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ fontWeight: '700', fontSize: '0.95rem', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Printer size={16} /> Material Indent Slip: {selectedIndentForPrint.indentNo}
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button 
                  className="btn-primary" 
                  style={{ padding: '4px 12px', fontSize: '0.8rem', background: '#047857' }}
                  onClick={() => printWithPdfName(pdfFileBase({
                    title: PDF_DOCUMENT_TITLES.indent,
                    number: selectedIndentForPrint.indentNo || selectedIndentForPrint.date || 'Unnumbered',
                  }))}
                >
                  Print Slip
                </button>
                <button className="btn-secondary" style={{ padding: '4px 8px', color: '#ffffff', borderColor: '#475569' }} onClick={() => setSelectedIndentForPrint(null)}>
                  <X size={16} />
                </button>
              </div>
            </div>

            {/* Formatted Indent Slip Sheet */}
            <div id="printable-indent" className="printable-document" data-pdf-file-name={pdfFileBase({
              title: PDF_DOCUMENT_TITLES.indent,
              number: selectedIndentForPrint.indentNo || selectedIndentForPrint.date || 'Unnumbered',
            })} style={{ padding: '11mm 12mm', background: '#ffffff', color: '#1e293b', fontFamily: 'Inter, sans-serif', overflow: 'visible', flex: 1, width: '210mm', maxWidth: '100%', boxSizing: 'border-box' }}>
              <div className="letterhead-header">
                <div>
                  <h2 className="letterhead-company-name" style={{ margin: 0 }}>SAMYAK INTERNATIONAL LTD.</h2>
                  <div className="letterhead-company-sub">Pithampur Industrial Area, Dhar (MP) • Flexi Packaging Plant</div>
                </div>
                <div className="letterhead-doc-title">
                  <h2 style={{ margin: 0 }}>MATERIAL INDENT REQUISITION</h2>
                  <div style={{ fontSize: '0.9rem', fontWeight: '800', marginTop: '2px' }}>No: {selectedIndentForPrint.indentNo}</div>
                  <div style={{ fontSize: '0.8rem', color: '#64748b' }}>Date: {selectedIndentForPrint.date}</div>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '16px', background: '#f8fafc', padding: '12px 16px', borderRadius: '6px', marginBottom: '20px', fontSize: '0.85rem' }}>
                <div><strong>Requisition Department:</strong> {selectedIndentForPrint.department}</div>
                <div><strong>Priority Level:</strong> <span style={{ fontWeight: '800', color: selectedIndentForPrint.priority === 'Urgent' ? '#dc2626' : '#0284c7' }}>{selectedIndentForPrint.priority}</span></div>
                <div><strong>Raised By:</strong> {slipFor(selectedIndentForPrint).raisedBy.label}</div>
                <div><strong>Current Status:</strong> <span style={{ fontWeight: '800' }}>{selectedIndentForPrint.status}</span></div>
              </div>

              <table style={{ width: '100%', borderCollapse: 'collapse', marginBottom: '20px', fontSize: '0.85rem' }}>
                <thead>
                  <tr style={{ background: '#0f172a', color: '#ffffff', textAlign: 'left' }}>
                    <th style={{ padding: '8px 12px' }}>S.No</th>
                    <th style={{ padding: '8px 12px' }}>Item Description</th>
                    <th style={{ padding: '8px 12px' }}>Category</th>
                    <th style={{ padding: '8px 12px' }}>Req Qty</th>
                    <th style={{ padding: '8px 12px' }}>Target Machine</th>
                  </tr>
                </thead>
                <tbody>
                  {selectedIndentForPrint.items.map((it, idx) => (
                    <tr key={idx} style={{ borderBottom: '1px solid #e2e8f0' }}>
                      <td style={{ padding: '8px 12px' }}>{idx + 1}</td>
                      <td style={{ padding: '8px 12px', fontWeight: '700' }}>{it.itemName}</td>
                      <td style={{ padding: '8px 12px' }}>{it.category}</td>
                      <td style={{ padding: '8px 12px', fontWeight: '800', color: '#047857' }}>{it.reqQty} {it.unit}</td>
                      <td style={{ padding: '8px 12px' }}>{it.targetMachine}</td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div style={{ marginBottom: '30px', fontSize: '0.85rem', background: '#fffbebfb', padding: '10px', borderRadius: '6px', border: '1px solid #fde68a' }}>
                <strong>Remarks / Justification:</strong> {selectedIndentForPrint.remarks}
              </div>

              <IndentSlipSignatures slip={slipFor(selectedIndentForPrint)} />
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: RAISE PURCHASE ORDER FROM INDENT (ADMIN RESTRICTED) */}
      {/* ========================================================================= */}
      {isRaisePOModalOpen && targetIndentForPO && (
        <div className="modal-overlay" onClick={() => setIsRaisePOModalOpen(false)}>
          <div className="modal-content" style={{ width: '820px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            
            {/* Dark Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(99, 102, 241, 0.2)', padding: '10px', borderRadius: '10px', color: '#818cf8', border: '1px solid rgba(129, 140, 248, 0.3)' }}>
                  <ShoppingBag size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Issue Official Purchase Order (Admin Restricted)
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Convert requisition indent {targetIndentForPO.indentNo} to official supplier PO
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsRaisePOModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleConfirmIssuePO} style={{ padding: '24px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {/* Linked Indent Information Header */}
              <div style={{ background: '#f0f9ff', padding: '14px 18px', borderRadius: '8px', border: '1px solid #bae6fd', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <div style={{ fontSize: '0.75rem', color: '#0369a1', fontWeight: '800', letterSpacing: '0.5px' }}>LINKED REQUISITION INDENT</div>
                  <div style={{ fontSize: '1.1rem', fontWeight: '800', color: '#0c4a6e', marginTop: '2px' }}>
                    {targetIndentForPO.indentNo} — {targetIndentForPO.department}
                  </div>
                  <div style={{ fontSize: '0.85rem', color: '#0369a1', marginTop: '4px' }}>
                    Item: <b>{targetItemForPO?.name || targetItemForPO?.itemName || 'Consumable'}</b> ({targetItemForPO?.category || 'General Store'})
                  </div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <span className="badge badge-info" style={{ fontSize: '0.8rem', padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
                    <LockIcon size={12} /> Admin Role Authorized
                  </span>
                  <div style={{ fontSize: '0.75rem', color: '#0284c7', marginTop: '4px' }}>Priority: <b>{targetIndentForPO.priority}</b></div>
                </div>
              </div>

              <div className="form-grid">
                <div>
                  <label className="form-label">PO Number (Auto Sequence Synced) *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '800', fontFamily: 'monospace', color: 'var(--primary-brand)' }}
                    value={poNumber} 
                    onChange={e => setPoNumber(e.target.value)} 
                    required 
                  />
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>Auto-synced from Document Prefix Settings counter</small>
                </div>

                <div>
                  <label className="form-label">Select Vendor (Linked Master Directory) *</label>
                  <SearchableSelect 
                    className="form-control" 
                    triggerStyle={{ fontWeight: '700' }}
                    value={selectedVendorName} 
                    onChange={e => setSelectedVendorName(e.target.value)}
                    required
                  >
                    {availableVendors.map(v => (
                      <option key={v.id || v.companyName} value={v.companyName}>
                        {v.companyName} (Materials: {(v.materials || []).join(', ') || 'Supplies'})
                      </option>
                    ))}
                  </SearchableSelect>
                  <small style={{ fontSize: '0.72rem', color: 'var(--text-muted)' }}>GSTIN & Address auto-linked from Vendor Directory</small>
                </div>

                <div>
                  <label className="form-label">Order Quantity ({targetItemForPO?.unit || 'Kg'}) *</label>
                  <input 
                    type="number" 
                    step="any"
                    className="form-control" 
                    style={{ fontWeight: '700' }}
                    value={poQty} 
                    onChange={e => setPoQty(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label">Purchase Rate / Unit Price (₹) *</label>
                  <input 
                    type="number" 
                    step="any"
                    className="form-control" 
                    style={{ fontWeight: '700' }}
                    value={poUnitPrice} 
                    onChange={e => setPoUnitPrice(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label">GST Tax Rate (%) *</label>
                  <SearchableSelect className="form-control" value={poGstPct} onChange={e => setPoGstPct(e.target.value)}>
                    <option value="18">18% GST (Standard Consumables)</option>
                    <option value="12">12% GST</option>
                    <option value="5">5% GST</option>
                    <option value="0">0% Exempted</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Target Delivery Date *</label>
                  <input 
                    type="date" 
                    className="form-control" 
                    value={poDeliveryDate} 
                    onChange={e => setPoDeliveryDate(e.target.value)} 
                    required 
                  />
                </div>
              </div>

              {/* PO Live Value Calculation Summary */}
              <div style={{ background: '#f8fafc', padding: '14px 18px', borderRadius: '8px', border: '1px solid #e2e8f0', margin: '18px 0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
                <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                  <div>Taxable Subtotal: <b>₹ {((parseFloat(poQty) || 0) * (parseFloat(poUnitPrice) || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>
                  <div style={{ marginTop: '2px' }}>GST Amount ({poGstPct}%): <b>₹ {(((parseFloat(poQty) || 0) * (parseFloat(poUnitPrice) || 0) * parseFloat(poGstPct || 18)) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</b></div>
                </div>
                <div style={{ textAlign: 'right' }}>
                  <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>NET PURCHASE ORDER VALUE</div>
                  <div style={{ fontSize: '1.3rem', fontWeight: '900', color: '#047857' }}>
                    ₹ {(((parseFloat(poQty) || 0) * (parseFloat(poUnitPrice) || 0)) * (1 + parseFloat(poGstPct || 18) / 100)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </div>
                </div>
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label className="form-label">Payment Terms</label>
                <input 
                  type="text" 
                  className="form-control" 
                  placeholder="e.g. 30 Days Net from date of material acceptance"
                  value={poPaymentTerms} 
                  onChange={e => setPoPaymentTerms(e.target.value)} 
                />
              </div>

              <div>
                <label className="form-label">PO Terms & Conditions (Prefilled from Settings)</label>
                <textarea 
                  className="form-control" 
                  rows="4" 
                  style={{ fontSize: '0.85rem', lineHeight: '1.5' }}
                  value={poTermsAndConditions} 
                  onChange={e => setPoTermsAndConditions(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsRaisePOModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', display: 'flex', alignItems: 'center', gap: '8px', padding: '10px 20px', fontWeight: '800' }}>
                  <FileText size={16} /> Issue Purchase Order & Open PDF Slip
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* OVERLAY: PURCHASE ORDER PDF PREVIEW MODAL */}
      {/* ========================================================================= */}
      {activePOData && (
        <PurchaseOrderPDF 
          poData={activePOData} 
          vendors={vendors}
          inventory={inventory}
          onClose={() => setActivePOData(null)} 
        />
      )}

      {/* ========================================================================= */}
      {/* MODAL: EDIT CONSUMABLE STORE ITEM (ADMIN ONLY) */}
      {/* ========================================================================= */}
      {isEditStoreItemModalOpen && editingStoreItem && (
        <div className="modal-overlay" onClick={() => setIsEditStoreItemModalOpen(false)}>
          <div className="modal-content" style={{ width: '700px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            
            {/* Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(99, 102, 241, 0.2)', padding: '10px', borderRadius: '10px', color: '#818cf8', border: '1px solid rgba(129, 140, 248, 0.3)' }}>
                  <Edit size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Edit Store Item (Admin Restricted)
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Update item code, description, stock levels, reserve thresholds & bin locations
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsEditStoreItemModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEditStoreItem} style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="form-grid" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Item Code / SKU *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '700', fontFamily: 'monospace' }}
                    value={editItemCode} 
                    onChange={e => setEditItemCode(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Category *</label>
                  <SearchableSelect className="form-control" value={editItemCategory} onChange={e => setEditItemCategory(e.target.value)}>
                    <option value="Chemicals & Solvents">Chemicals & Solvents</option>
                    <option value="Inks & Additives">Inks & Additives</option>
                    <option value="Lamination Adhesives">Lamination Adhesives</option>
                    <option value="Doctor Blades & Seals">Doctor Blades & Seals</option>
                    <option value="Tape & Packaging">Tape & Packaging</option>
                    <option value="Spare Parts">Spare Parts & Mechanical</option>
                    <option value="Electrical & Utility">Electrical & Utility</option>
                    <option value="General Factory Store">General Factory Store</option>
                  </SearchableSelect>
                </div>

                <div style={{ gridColumn: 'span 2' }}>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Item Name / Specification *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '700' }}
                    value={editItemName} 
                    onChange={e => setEditItemName(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Unit of Measure (UOM) *</label>
                  <SearchableSelect className="form-control" value={editItemUnit} onChange={e => setEditItemUnit(e.target.value)}>
                    <option value="Kg">Kg (Kilograms)</option>
                    <option value="Litres">Litres</option>
                    <option value="Meters">Meters</option>
                    <option value="Pcs">Pcs</option>
                    <option value="Rolls">Rolls</option>
                    <option value="Boxes">Boxes</option>
                    <option value="Pack">Pack</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Current Stock *</label>
                  <input 
                    type="number" 
                    step="any"
                    className="form-control" 
                    style={{ fontWeight: '700' }}
                    value={editItemStock} 
                    onChange={e => setEditItemStock(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Minimum Reserve Level *</label>
                  <input 
                    type="number" 
                    step="any"
                    className="form-control" 
                    style={{ fontWeight: '700' }}
                    value={editItemMinReserve} 
                    onChange={e => setEditItemMinReserve(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Unit Cost (₹)</label>
                  <input 
                    type="number" 
                    step="any"
                    className="form-control" 
                    value={editItemUnitCost} 
                    onChange={e => setEditItemUnitCost(e.target.value)} 
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Assigned Machine / Usage Area</label>
                  <SearchableSelect className="form-control" value={editItemMachine} onChange={e => setEditItemMachine(e.target.value)}>
                    <option value="">— Select Machine / Usage Area —</option>
                    {dynamicMachineList.map(m => (
                      <option key={m} value={m}>{m}</option>
                    ))}
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700', fontSize: '0.78rem', color: '#475569', marginBottom: '4px', display: 'block' }}>Storage Bin Location</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. Bin B-12 / Ink Room Rack 2" 
                    value={editItemLocation} 
                    onChange={e => setEditItemLocation(e.target.value)} 
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '8px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" style={{ padding: '9px 20px' }} onClick={() => setIsEditStoreItemModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ padding: '10px 24px', fontWeight: '800', background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' }}>Save Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL: EDIT MATERIAL INDENT (ADMIN ONLY) */}
      {/* ========================================================================= */}
      {isEditIndentModalOpen && editingIndent && (
        <div className="modal-overlay" onClick={() => setIsEditIndentModalOpen(false)}>
          <div className="modal-content" style={{ width: '850px', maxWidth: '95vw', maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }} onClick={e => e.stopPropagation()}>
            
            {/* Executive Header */}
            <div style={{ background: 'linear-gradient(135deg, #0f172a 0%, #1e293b 100%)', padding: '18px 24px', color: '#ffffff', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexShrink: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: 'rgba(99, 102, 241, 0.2)', padding: '10px', borderRadius: '10px', color: '#818cf8', border: '1px solid rgba(129, 140, 248, 0.3)' }}>
                  <Edit size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.18rem', fontWeight: '800', margin: 0, color: '#ffffff' }}>
                    Edit Material Indent {editingIndent.indentNo} (Admin Restricted)
                  </h3>
                  <p style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '2px 0 0 0' }}>
                    Modify priority, department, requisition line items, approval status & remarks
                  </p>
                </div>
              </div>
              <button type="button" className="modal-close-btn" onClick={() => setIsEditIndentModalOpen(false)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEditIndent} style={{ padding: '24px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div className="form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '16px' }}>
                <div>
                  <label className="form-label">Priority Level *</label>
                  <SearchableSelect className="form-control" value={editIndentPriority} onChange={e => setEditIndentPriority(e.target.value)}>
                    <option value="Normal">Normal</option>
                    <option value="High">High</option>
                    <option value="Urgent">Urgent (Breakdown / Urgent Order)</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Department *</label>
                  <SearchableSelect className="form-control" value={editIndentDepartment} onChange={e => setEditIndentDepartment(e.target.value)}>
                    <option value="Production & Printing">Production & Printing</option>
                    <option value="Lamination Dept">Lamination Dept</option>
                    <option value="Slitting & Pouching">Slitting & Pouching</option>
                    <option value="Maintenance & Utility">Maintenance & Utility</option>
                    <option value="Quality Assurance (QC)">Quality Assurance (QC)</option>
                    <option value="General Store">General Store</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label className="form-label">Raised By *</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    value={editIndentRaisedBy} 
                    onChange={e => setEditIndentRaisedBy(e.target.value)} 
                    required 
                  />
                </div>

                <div>
                  <label className="form-label">Indent Status *</label>
                  <SearchableSelect className="form-control" value={editIndentStatus} onChange={e => setEditIndentStatus(e.target.value)}>
                    <option value="Pending Approval">Pending Approval</option>
                    <option value="Approved">Approved</option>
                    <option value="Issued to Machine">Issued to Machine</option>
                    <option value="Rejected">Rejected</option>
                  </SearchableSelect>
                </div>
              </div>

              {/* Line Items Table */}
              <div style={{ marginTop: '10px' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                  <h4 style={{ fontSize: '0.95rem', fontWeight: '700', margin: 0 }}>Requisition Line Items</h4>
                  <button type="button" className="btn-secondary" style={{ padding: '4px 10px', fontSize: '0.78rem' }} onClick={addEditIndentLineItem}>
                    + Add Line Item
                  </button>
                </div>

                <div className="table-responsive" style={{ overflowX: 'auto', maxHeight: '250px', border: '1px solid #e2e8f0', borderRadius: '8px' }}>
                  <table className="data-table" style={{ fontSize: '0.85rem', width: '100%', minWidth: '700px', margin: 0 }}>
                    <thead>
                      <tr>
                        <th style={{ minWidth: '220px' }}>Material Item Description</th>
                        <th style={{ minWidth: '120px' }}>Category</th>
                        <th style={{ minWidth: '75px' }}>Unit</th>
                        <th style={{ minWidth: '100px' }}>Req Qty</th>
                        <th style={{ minWidth: '180px' }}>Target Machine</th>
                        <th style={{ minWidth: '50px', textAlign: 'center' }}>Remove</th>
                      </tr>
                    </thead>
                    <tbody>
                      {editIndentLineItems.map((item, index) => (
                        <tr key={index}>
                          <td>
                            <SearchableSelect 
                              className="form-control" 
                              triggerStyle={{ fontSize: '0.85rem' }}
                              value={item.itemName} 
                              onChange={e => updateEditIndentLineItem(index, 'itemName', e.target.value)}
                            >
                              {consumables.map(c => (
                                <option key={c.id} value={c.name}>{c.name} (Stock: {c.currentStock} {c.unit})</option>
                              ))}
                            </SearchableSelect>
                          </td>
                          <td>
                            <input type="text" className="form-control" value={item.category} disabled style={{ fontSize: '0.8rem', background: '#f1f5f9' }} />
                          </td>
                          <td>
                            <input type="text" className="form-control" value={item.unit} disabled style={{ fontSize: '0.8rem', width: '70px', background: '#f1f5f9' }} />
                          </td>
                          <td>
                            <input 
                              type="number" 
                              step="any"
                              className="form-control" 
                              style={{ fontSize: '0.85rem', width: '100px' }}
                              value={item.reqQty} 
                              onChange={e => updateEditIndentLineItem(index, 'reqQty', e.target.value)} 
                              required
                            />
                          </td>
                          <td>
                            <SearchableSelect 
                              className="form-control" 
                              triggerStyle={{ fontSize: '0.8rem' }}
                              value={item.targetMachine} 
                              onChange={e => updateEditIndentLineItem(index, 'targetMachine', e.target.value)}
                            >
                              {dynamicMachineList.map(m => (
                                <option key={m} value={m}>{m}</option>
                              ))}
                            </SearchableSelect>
                          </td>
                          <td style={{ textAlign: 'center' }}>
                            <button 
                              type="button" 
                              className="btn-secondary" 
                              style={{ color: '#dc2626', borderColor: '#fca5a5', padding: '4px 8px' }}
                              onClick={() => removeEditIndentLineItem(index)}
                            >
                              <X size={14} />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div>
                <label className="form-label">Indent Remarks & Justification</label>
                <textarea 
                  className="form-control" 
                  rows="2" 
                  value={editIndentRemarks} 
                  onChange={e => setEditIndentRemarks(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: 'auto', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsEditIndentModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)' }}>Save Indent Changes</button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
