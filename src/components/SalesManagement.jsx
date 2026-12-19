import React, { useState, useMemo, useEffect, useRef } from 'react';
import { pushSlugState } from '../utils/slugRouter';
import { anyAssignedRole } from '../assignedRoles';
import { 
  ShoppingBag, 
  Plus, 
  FileText, 
  CheckCircle2, 
  Clock, 
  AlertCircle, 
  Search, 
  Filter, 
  Printer, 
  Edit3, 
  Trash2, 
  ArrowRight, 
  DollarSign, 
  TrendingUp, 
  Building2, 
  User, 
  Phone, 
  Mail, 
  Calendar, 
  RotateCcw, 
  Layers, 
  SlidersHorizontal,
  X,
  ChevronDown,
  Sparkles
} from 'lucide-react';
import SalesQuotationPDF from './SalesQuotationPDF';
import TablePagination, { usePagination } from './TablePagination';
import SearchableSelect from './SearchableSelect';
import { applyQuotationLineDescription } from '../utils/quotationLineDescription';
import { 
  calculateJobRawMaterials,
  getFilmSlitWidth,
  DEFAULT_DAILY_RATES
} from '../factoryStore';
import { getMaterialCostSettings } from '../services/settingsService';
import { showSuccessScreen, showErrorScreen } from '../context/SuccessModalContext';
import { 
  fetchSalesQuotations, 
  saveSalesQuotationToSupabase, 
  deleteSalesQuotationFromSupabase,
  allocateOrderIdFromServer,
  allocateCylinderSkusFromServer,
  allocateJobMasterIdsFromServer,
  allocateOcnNumberFromServer,
  allocateQuotationNumberFromServer,
  releaseCylinderSkuReservation
} from '../services/supabaseDataService';
import { confirmQuoteConversion } from '../utils/quoteConversion';
import { reportBackgroundFailure } from '../utils/backgroundFailure';

// Standard Material Formats for Flexible Packaging & Cylinders
export const MATERIAL_FORMATS = [
  "Roll Form",
  "Standup Zipper Pouch Form",
  "Quad Seal Pouch Form",
  "Center Seal Pouch Form",
  "Side Seal Pouch Form",
  "Rotogravure Cylinder"
];

// Standard Terms & Conditions Bullet Templates
export const QUOTATION_TERMS_TEMPLATES = {
  STANDARD: {
    key: "STANDARD",
    name: "Standard Commercial Credit Terms (30 Days Net)",
    defaultPaymentTerms: "30 Days Net from date of Tax Invoice",
    defaultCylinderTerms: "Cylinder Development Cost borne by Buyer @ ₹6,500 / cylinder",
    defaultTransportTerms: "Freight Included (FOR Pithampur Factory / Destination)",
    terms: [
      "1. Material specifications as per sample approved by QA laboratory.",
      "2. Tax Invoice with GSTIN & HSN codes mandatory along with delivery challan.",
      "3. Price valid for 30 days from quotation date.",
      "4. Quantity variance tolerance +/- 10% allowed as per standard flexible packaging norms.",
      "5. Payment terms strict as per agreed credit terms (30 Days Net)."
    ]
  },
  ADVANCE_100: {
    key: "ADVANCE_100",
    name: "100% Advance Payment Terms (New / Non-Credit Clients)",
    defaultPaymentTerms: "100% Advance Payment prior to production start / dispatch",
    defaultCylinderTerms: "Cylinder charges 100% Advance along with Purchase Order",
    defaultTransportTerms: "Freight Charges Ex-Factory Pithampur / Freight Extra at Actuals",
    terms: [
      "1. 100% Advance payment required prior to manufacturing / dispatch.",
      "2. Cylinder development cost to be paid 100% in advance with purchase order.",
      "3. Price valid for 15 days from quotation date due to raw material rate fluctuations.",
      "4. Material specifications as per approved artwork proof & QA signed sample.",
      "5. Quantity tolerance +/- 10% applicable on final produced quantity."
    ]
  },
  PARTIAL_ADVANCE: {
    key: "PARTIAL_ADVANCE",
    name: "50% Advance & 50% Against Delivery Challan",
    defaultPaymentTerms: "50% Advance with PO, balance 50% against Delivery Challan before unloading",
    defaultCylinderTerms: "Cylinder charges 100% Advance with PO",
    defaultTransportTerms: "Freight Included (FOR Destination / Client Works)",
    terms: [
      "1. 50% Advance payment along with Purchase Order, balance 50% against Delivery Challan.",
      "2. Cylinder development charges borne 100% by buyer prior to cylinder engraving.",
      "3. Material specifications as per QA lab approval.",
      "4. Quantity tolerance +/- 10% applicable on actual reel / pouch production.",
      "5. Offer valid for 30 days from date of issue."
    ]
  },
  EXPRESS_JOB: {
    key: "EXPRESS_JOB",
    name: "Urgent Production / Express Delivery Terms",
    defaultPaymentTerms: "50% Advance with PO, balance within 7 days of delivery",
    defaultCylinderTerms: "Cylinder development cost borne by Buyer (Fast-track engraving)",
    defaultTransportTerms: "Express Freight Extra at Actuals",
    terms: [
      "1. Fast-track production schedule subject to immediate artwork approval & cylinder release.",
      "2. 50% Advance payment required; balance within 7 days of delivery.",
      "3. Price valid for 7 days from quotation date.",
      "4. Quantity tolerance +/- 10% as per flexible packaging standards.",
      "5. Express Freight & logistics charges extra at actuals."
    ]
  }
};

export const DEFAULT_QUOTATION_TERMS = QUOTATION_TERMS_TEMPLATES.STANDARD.terms;

// Standard Film Types for Flexible Packaging Layers
export const STANDARD_FILM_TYPES = [
  "PET",
  "METPET",
  "Natural LD GP Film",
  "Milky LD GP Film",
  "Natural LD Metallocene Film",
  "Milky LD Metallocene Film",
  "Milky Atta (High Dart) Film",
  "Natural GP LD",
  "White LD",
  "BOPP Natural",
  "Matte Finish BOPP",
  "Metalised BOPP",
  "Pearlised BOPP",
  "CPP Natural",
  "Metalised CPP",
  "Paper",
  "Aluminium Foil"
];

// Helper to parse plain structure string into layer objects
export function parseStructureToLayers(structureStr) {
  if (!structureStr || typeof structureStr !== 'string') {
    return [
      { id: 1, filmType: 'PET', micron: 12 },
      { id: 2, filmType: 'Natural GP LD', micron: 40 }
    ];
  }
  const parts = structureStr.split('/').map(p => p.trim()).filter(Boolean);
  if (parts.length === 0) {
    return [
      { id: 1, filmType: 'PET', micron: 12 },
      { id: 2, filmType: 'Natural GP LD', micron: 40 }
    ];
  }
  return parts.map((part, idx) => {
    // Matches e.g. "PET 12µ", "Natural LD 40 micron", "12 mic METPET", "BOPP 20"
    const match = part.match(/^(.*?)(?:[ -]+)?(\d+(?:\.\d+)?)\s*(?:µ|mic|micron|u)?\s*$/i) ||
                  part.match(/^(\d+(?:\.\d+)?)\s*(?:µ|mic|micron|u)?\s*(.*)$/i);
    if (match) {
      const filmCandidate = (match[1] || match[2] || '').trim();
      const micronCandidate = parseFloat(match[2] || match[1]) || 12;
      const matchedFilm = STANDARD_FILM_TYPES.find(f => f.toLowerCase() === filmCandidate.toLowerCase()) || 
                          STANDARD_FILM_TYPES.find(f => filmCandidate.toLowerCase().includes(f.toLowerCase())) ||
                          filmCandidate || 'PET';
      return { id: idx + 1, filmType: matchedFilm, micron: micronCandidate };
    }
    return { id: idx + 1, filmType: part, micron: 12 };
  });
}

// Helper to compute combined structure string from layers array
export function getStructureString(item) {
  if (item && item.materialFormat === 'Rotogravure Cylinder') {
    return item.description || item.structure || 'Rotogravure Cylinder';
  }
  if (item && item.layers && item.layers.length > 0) {
    return item.layers
      .map(l => `${l.filmType || 'PET'}${l.micron ? ' ' + l.micron + 'µ' : ''}`)
      .filter(Boolean)
      .join(' / ');
  }
  return item?.structure || '';
}

export default function SalesManagement({
  urlParams = {},
  orders = [],
  clients = [],
  jobMasters = [],
  cylinders = [],
  currentUser,
  userRole = "Sales Manager",
  onAddOrder,
  onAddJobMaster,
  onAddClient,
  onAddCylinder,
  onSaveOcn,
  onLogAudit
}) {
  const isAccounts = useMemo(() => {
    return anyAssignedRole(currentUser || userRole, (_role, lower) => lower.includes('account'));
  }, [currentUser, userRole]);

  const canWriteSales = useMemo(() => {
    if (!currentUser && !userRole) return true;
    if (isAccounts) {
      const isAdmin = anyAssignedRole(currentUser || userRole, (_role, lower) =>
        lower.includes('admin') || lower.includes('director') || lower.includes('owner')
      );
      return isAdmin;
    }
    return anyAssignedRole(currentUser || userRole, (_role, lower) =>
      lower.includes('admin') || lower.includes('sales') || lower.includes('plant') || lower.includes('director')
    );
  }, [currentUser, userRole, isAccounts]);

  const isSalesAuthorized = canWriteSales;

  const [quotations, setQuotations] = useState([]);

  useEffect(() => {
    let isMounted = true;
    async function loadData() {
      try {
        const remote = await fetchSalesQuotations();
        if (isMounted && Array.isArray(remote)) setQuotations(remote);
      } catch (err) {
        alert(`Sales quotations could not be loaded: ${err.message || err}`);
      }
    }
    loadData();
    return () => { isMounted = false; };
  }, []);

  const [activeSubTab, setActiveSubTab] = useState(urlParams?.subTab === 'create' ? 'create' : 'list');
  useEffect(() => {
    if (!canWriteSales && activeSubTab === 'create') {
      setActiveSubTab('list');
      return;
    }
    if (urlParams?.subTab === 'create' || urlParams?.subTab === 'list') setActiveSubTab(urlParams.subTab);
  }, [urlParams?.subTab, canWriteSales, activeSubTab]);
  const chooseSalesTab = (subTab) => {
    setActiveSubTab(subTab);
    pushSlugState('sales', { section: subTab });
  };
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');

  useEffect(() => {
    if (urlParams && urlParams.id) {
      setSearchTerm(urlParams.id);
    }
  }, [urlParams?.id]);

  // PDF Preview State
  const [activeQuotationForPDF, setActiveQuotationForPDF] = useState(null);

  // OCN Conversion Confirmation Modal State
  const [ocnConvertModalQtn, setOcnConvertModalQtn] = useState(null);
  const [ocnConvertFormData, setOcnConvertFormData] = useState([]);
  const [ocnConvertSaving, setOcnConvertSaving] = useState(false);
  const ocnConvertLock = useRef(false);

  // Form State for Create / Edit / Amend Quotation
  const [editingQuotationId, setEditingQuotationId] = useState(null);
  const [quotationNo, setQuotationNo] = useState('');
  const [revisionNo, setRevisionNo] = useState(0);
  const [amendmentNo, setAmendmentNo] = useState('Rev 00');
  const [enquiryDate, setEnquiryDate] = useState(new Date().toISOString().split('T')[0]);
  
  const defaultDelivery = new Date();
  defaultDelivery.setDate(defaultDelivery.getDate() + 14);
  const [estimatedDeliveryDate, setEstimatedDeliveryDate] = useState(defaultDelivery.toISOString().split('T')[0]);

  const [salesManager, setSalesManager] = useState(currentUser?.name || '');
  
  // Client Form Details — always start blank, filled only from Directory
  const [selectedClientName, setSelectedClientName] = useState('');
  const [clientAddress, setClientAddress] = useState('');
  const [clientGstin, setClientGstin] = useState('');
  const [contactPerson, setContactPerson] = useState('');
  const [contactPhone, setContactPhone] = useState('');
  const [contactEmail, setContactEmail] = useState('');

  // Client search state
  const [clientSearchQuery, setClientSearchQuery] = useState('');
  const [showClientDropdown, setShowClientDropdown] = useState(false);

  // Add New Customer inline form
  const [showNewClientForm, setShowNewClientForm] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newClientAddress, setNewClientAddress] = useState('');
  const [newClientGstin, setNewClientGstin] = useState('');
  const [newClientContactPerson, setNewClientContactPerson] = useState('');
  const [newClientPhone, setNewClientPhone] = useState('');
  const [newClientEmail, setNewClientEmail] = useState('');

  // Commercial Terms Form Fields
  const [paymentTerms, setPaymentTerms] = useState('');
  const [cylinderTerms, setCylinderTerms] = useState('');
  const [transportTerms, setTransportTerms] = useState('');
  const [comments, setComments] = useState('');

  // Line Items — start blank
  const [items, setItems] = useState([{
    id: 1, jobTitle: '', structure: '', materialFormat: 'Roll Form',
    quantity: '', uom: 'Kg', ratePerUom: '', printWidthMm: '', repeatLengthMm: '', gstPct: 18
  }]);

  const [selectedTermsTemplateKey, setSelectedTermsTemplateKey] = useState('STANDARD');
  const [termsList, setTermsList] = useState(QUOTATION_TERMS_TEMPLATES.STANDARD.terms);
  const [customTermInput, setCustomTermInput] = useState('');

  const handleApplyTermsTemplate = (templateKey) => {
    setSelectedTermsTemplateKey(templateKey);
    const tmpl = QUOTATION_TERMS_TEMPLATES[templateKey];
    if (tmpl) {
      setTermsList([...tmpl.terms]);
      if (tmpl.defaultPaymentTerms) setPaymentTerms(tmpl.defaultPaymentTerms);
      if (tmpl.defaultCylinderTerms) setCylinderTerms(tmpl.defaultCylinderTerms);
      if (tmpl.defaultTransportTerms) setTransportTerms(tmpl.defaultTransportTerms);
    }
  };

  const handleAddCustomTerm = () => {
    if (!customTermInput.trim()) return;
    const bulletNo = termsList.length + 1;
    const formattedTerm = `${bulletNo}. ${customTermInput.trim().replace(/^\d+\.\s*/, '')}`;
    setTermsList(prev => [...prev, formattedTerm]);
    setCustomTermInput('');
  };

  const handleRemoveTerm = (index) => {
    const updated = termsList.filter((_, i) => i !== index).map((t, idx) => {
      return `${idx + 1}. ${t.replace(/^\d+\.\s*/, '')}`;
    });
    setTermsList(updated);
  };

  // Filtered client suggestions based on search query
  const clientSuggestions = useMemo(() => {
    if (!clientSearchQuery.trim()) return clients;
    const q = clientSearchQuery.toLowerCase();
    return clients.filter(c =>
      (c.name || c.companyName || '').toLowerCase().includes(q) ||
      (c.gstin || '').toLowerCase().includes(q) ||
      (c.contactPerson || '').toLowerCase().includes(q)
    );
  }, [clients, clientSearchQuery]);

  // Fill all client fields from the selected client record
  const handleSelectClient = (client) => {
    const name = client.name || client.companyName || '';
    setSelectedClientName(name);
    setClientSearchQuery(name);
    setClientAddress(client.address || '');
    setClientGstin(client.gstin || '');
    setContactPerson(client.contactPerson || '');
    setContactPhone(client.phone || client.contactNo || '');
    setContactEmail(client.email || '');
    setShowClientDropdown(false);
  };

  // Save new customer and auto-select them
  const handleSaveNewClient = () => {
    if (!newClientName.trim()) {
      alert('Company Name is required!');
      return;
    }
    const newClient = {
      id: `CLT-${Date.now()}`,
      name: newClientName.trim(),
      companyName: newClientName.trim(),
      address: newClientAddress.trim(),
      gstin: newClientGstin.trim(),
      contactPerson: newClientContactPerson.trim(),
      phone: newClientPhone.trim(),
      email: newClientEmail.trim(),
      createdAt: new Date().toISOString()
    };
    if (onAddClient) onAddClient(newClient);
    // Auto-select the newly added client
    handleSelectClient(newClient);
    // Reset new client form
    setShowNewClientForm(false);
    setNewClientName(''); setNewClientAddress('');
    setNewClientGstin(''); setNewClientContactPerson('');
    setNewClientPhone(''); setNewClientEmail('');
  };

  // Job Master dropdown state for product items table
  const [activeJobDropdownIndex, setActiveJobDropdownIndex] = useState(null);

  // Prepare searchable select options from Job Masters, prioritizing customer match
  const jobMasterSelectOptions = useMemo(() => {
    const allJM = Array.isArray(jobMasters) ? jobMasters : [];
    const clientNorm = (selectedClientName || '').toLowerCase().trim();

    const clientMatched = [];
    const otherJobs = [];

    allJM.forEach(j => {
      const jmClient = String(j.clientName || j.client_name || '').toLowerCase().trim();
      const isMatch = clientNorm && (jmClient.includes(clientNorm) || clientNorm.includes(jmClient));
      const title = j.jobName || j.job_name || j.skuCode || j.sku || 'Untitled Job';
      const sku = (j.skuCode || j.sku) ? `[${j.skuCode || j.sku}] ` : '';
      const label = `${sku}${title}`;

      let struct = j.structure || j.film_structure || '';
      const jmLayers = j.layers || j.press_marks?.layers;
      if (!struct && Array.isArray(jmLayers) && jmLayers.length > 0) {
        struct = jmLayers.map(l => `${l.filmType || l.film_type || 'PET'} ${l.micron || 12}µ`).join(' / ');
      }

      const rateVal = j.sellingPricePerKg ?? j.selling_price_per_kg ?? j.minSellingPricePerKg ?? j.ratePerKg ?? j.rate_per_kg ?? j.ratePerUom ?? j.rate ?? (j.materialFormat === 'Rotogravure Cylinder' ? j.cylinderCost : null);
      const rateStr = rateVal ? ` • ₹${rateVal}/kg` : '';
      const clientStr = (j.clientName || j.client_name) ? `🏢 ${j.clientName || j.client_name}` : '🏢 General Client';
      const structStr = struct ? ` • 🔬 ${struct}` : '';
      const optVal = String(j.id || j.skuCode || j.sku || title);

      const opt = {
        value: optVal,
        label: label,
        subtitle: `${clientStr}${structStr}${rateStr}`,
        group: isMatch ? `⭐ Customer Job Masters (${selectedClientName})` : 'All Job Masters',
        raw: j
      };

      if (isMatch) {
        clientMatched.push(opt);
      } else {
        otherJobs.push(opt);
      }
    });

    const options = [];
    if (clientMatched.length > 0) {
      options.push(...clientMatched);
    }
    if (otherJobs.length > 0) {
      options.push(...otherJobs);
    }

    // Always include a Custom / Manual option at the end
    options.push({
      value: '__CUSTOM__',
      label: '✍️ + Enter Custom / Unlisted Product Name...',
      subtitle: 'Type product title manually without linking a Job Master',
      group: 'Custom Product Entry',
      raw: null
    });

    return options;
  }, [jobMasters, selectedClientName]);

  // Filter Job Masters for autocomplete in Product Items table (fallback)
  const getJobMasterSuggestions = (query, clientNameFilter) => {
    const allJM = Array.isArray(jobMasters) ? jobMasters : [];
    const q = (query || '').toLowerCase().trim();
    if (!q) {
      if (clientNameFilter) {
        const clientNorm = clientNameFilter.toLowerCase().trim();
        const matched = allJM.filter(j => (j.clientName || j.client_name || '').toLowerCase().includes(clientNorm) || clientNorm.includes((j.clientName || j.client_name || '').toLowerCase()));
        const others = allJM.filter(j => !(j.clientName || j.client_name || '').toLowerCase().includes(clientNorm) && !clientNorm.includes((j.clientName || j.client_name || '').toLowerCase()));
        return [...matched, ...others];
      }
      return allJM;
    }
    return allJM.filter(j => 
      (j.jobName || j.job_name || '').toLowerCase().includes(q) ||
      (j.skuCode || j.sku || '').toLowerCase().includes(q) ||
      (j.clientName || j.client_name || '').toLowerCase().includes(q) ||
      (j.structure || j.film_structure || '').toLowerCase().includes(q) ||
      String(j.id || '').toLowerCase().includes(q)
    );
  };

  // Auto-fill quotation item row from chosen Job Master with all relevant specs
  const handleSelectJobMaster = (jm, rowIdx) => {
    if (!jm) return;
    const updated = [...items];
    const target = { ...updated[rowIdx] };

    const effectiveTitle = jm.jobName || jm.job_name || jm.skuCode || jm.sku || '';
    const effectiveId = String(jm.id || jm.skuCode || jm.sku || effectiveTitle || '');
    const effectiveSku = jm.skuCode || jm.sku || jm.cylinderSku || '';

    target.jobTitle = effectiveTitle;
    target.jobMasterId = effectiveId;
    target.skuCode = effectiveSku;
    target.isCustomTitle = false;

    // 1. Pre-fill layers & structure
    const rawLayers = jm.layers || jm.press_marks?.layers;
    if (Array.isArray(rawLayers) && rawLayers.length > 0) {
      target.layers = rawLayers.map((l, i) => ({
        id: l.id || (i + 1),
        filmType: l.filmType || l.film_type || 'PET',
        micron: Number(l.micron) || 12
      }));
      target.structure = getStructureString(target);
    } else if (jm.structure && jm.structure !== '—') {
      target.layers = parseStructureToLayers(jm.structure);
      target.structure = getStructureString(target);
    } else if (jm.film_structure && jm.film_structure !== '—') {
      target.layers = parseStructureToLayers(jm.film_structure);
      target.structure = getStructureString(target);
    } else {
      target.layers = [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'Natural GP LD', micron: 40 }
      ];
      target.structure = getStructureString(target);
    }

    // 2. Pre-fill material format
    const rawFmt = String(jm.materialFormat || jm.materialForm || jm.orderType || jm.material_format || '').trim();
    let matchedFmt = 'Roll Form';
    if (rawFmt.includes('Cylinder')) {
      matchedFmt = 'Rotogravure Cylinder';
    } else if (rawFmt.includes('Zipper') || rawFmt.includes('Standup') || rawFmt.includes('Stand-up')) {
      matchedFmt = 'Standup Zipper Pouch Form';
    } else if (rawFmt.includes('Quad')) {
      matchedFmt = 'Quad Seal Pouch Form';
    } else if (rawFmt.includes('Center') || rawFmt.includes('Pillow')) {
      matchedFmt = 'Center Seal Pouch Form';
    } else if (rawFmt.includes('Side') || rawFmt.includes('3 Side')) {
      matchedFmt = 'Side Seal Pouch Form';
    } else if (rawFmt.includes('Reel') || rawFmt.includes('Roll')) {
      matchedFmt = 'Roll Form';
    } else if (MATERIAL_FORMATS.includes(rawFmt)) {
      matchedFmt = rawFmt;
    } else if (rawFmt.toLowerCase().includes('pouch')) {
      matchedFmt = 'Standup Zipper Pouch Form';
    }
    target.materialFormat = matchedFmt;

    // Cylinder-specific details
    if (matchedFmt === 'Rotogravure Cylinder') {
      target.description = jm.description || `${effectiveTitle || 'Job'} - Cylinder Set (${jm.colorsCount || jm.colors_count || 8} Colors)`;
      target.structure = target.description;
      target.uom = 'Sets';
    } else if (jm.uom) {
      target.uom = jm.uom;
    } else if (matchedFmt.includes('Pouch')) {
      target.uom = target.uom || 'Kg';
    } else {
      target.uom = target.uom || 'Kg';
    }

    // 3. Pre-fill dimensions
    const widthVal = jm.printWidthMm || jm.print_width_mm || jm.pouchOpenWidth || jm.pouch_open_width || jm.width_mm || '';
    const repeatVal = jm.repeatLengthMm || jm.repeat_length_mm || jm.faceLengthMm || jm.circumference_mm || '';
    if (widthVal) target.printWidthMm = widthVal;
    if (repeatVal) target.repeatLengthMm = repeatVal;

    // 4. Pre-fill rate from Job Master
    const rateVal = jm.sellingPricePerKg ?? 
                    jm.selling_price_per_kg ?? 
                    jm.minSellingPricePerKg ?? 
                    jm.ratePerKg ?? 
                    jm.rate_per_kg ?? 
                    jm.ratePerUom ?? 
                    jm.rate ?? 
                    (matchedFmt === 'Rotogravure Cylinder' ? parseFloat(String(jm.cylinderCost || jm.cylinder_cost || '').replace(/[^0-9.]/g, '')) : null);
    if (rateVal !== undefined && rateVal !== null && rateVal !== '') {
      target.ratePerUom = rateVal;
    }

    // 5. Pre-fill quantity if row is currently blank
    const qtyVal = jm.defaultQty || jm.orderQtyKg || jm.quantityKg || (matchedFmt === 'Rotogravure Cylinder' ? 1 : '');
    if (qtyVal && (!target.quantity || target.quantity === '0')) {
      target.quantity = qtyVal;
    }

    updated[rowIdx] = target;
    setItems(updated);
    setActiveJobDropdownIndex(null);

    // 6. If client is not yet selected in Quotation, auto-select from Job Master
    const clientVal = jm.clientName || jm.client_name;
    if (!selectedClientName && clientVal) {
      const targetClient = String(clientVal).toLowerCase().trim();
      const matchedClient = (clients || []).find(c => 
        String(c?.name || c?.companyName || '').toLowerCase().trim() === targetClient
      );
      if (matchedClient) {
        handleSelectClient(matchedClient);
      } else {
        setSelectedClientName(clientVal);
        setClientSearchQuery(clientVal);
      }
    }
  };

  // Open Create Form — everything blank, no seed data
  const handleOpenCreateForm = () => {
    if (!canWriteSales) {
      alert("Permission Denied: Accounts role has read-only access to Sales & Quotations.");
      return;
    }
    setEditingQuotationId(null);
    setQuotationNo('');
    setRevisionNo(0);
    setAmendmentNo('Rev 00');
    setEnquiryDate(new Date().toISOString().split('T')[0]);
    const targetDate = new Date();
    targetDate.setDate(targetDate.getDate() + 14);
    setEstimatedDeliveryDate(targetDate.toISOString().split('T')[0]);
    setSalesManager(currentUser?.name || currentUser?.fullName || '');
    // Client fields — blank
    setSelectedClientName('');
    setClientSearchQuery('');
    setClientAddress('');
    setClientGstin('');
    setContactPerson('');
    setContactPhone('');
    setContactEmail('');
    // Items — single row with structured film layers
    setItems([{ 
      id: 1, 
      jobTitle: '', 
      structure: 'PET 12µ / Natural GP LD 40µ', 
      materialFormat: 'Roll Form', 
      quantity: '', 
      uom: 'Kg', 
      ratePerUom: '', 
      printWidthMm: '', 
      repeatLengthMm: '', 
      gstPct: 18,
      layers: [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'Natural GP LD', micron: 40 }
      ]
    }]);
    setPaymentTerms(QUOTATION_TERMS_TEMPLATES.STANDARD.defaultPaymentTerms);
    setCylinderTerms(QUOTATION_TERMS_TEMPLATES.STANDARD.defaultCylinderTerms);
    setTransportTerms(QUOTATION_TERMS_TEMPLATES.STANDARD.defaultTransportTerms);
    setComments('');
    setSelectedTermsTemplateKey('STANDARD');
    setTermsList([...QUOTATION_TERMS_TEMPLATES.STANDARD.terms]);
    setShowNewClientForm(false);
    chooseSalesTab('create');
  };

  // Open the same quotation so a rate or comment change updates that row.
  const handleOpenEditForm = (qtn) => {
    if (!canWriteSales) {
      alert("Permission Denied: Accounts role has read-only access to Sales & Quotations.");
      return;
    }
    setEditingQuotationId(qtn.id);
    setQuotationNo(qtn.quotationNo);
    setRevisionNo(qtn.revisionNo || 0);
    setAmendmentNo(qtn.amendmentNo || 'Rev 00');
    setEnquiryDate(qtn.enquiryDate || new Date().toISOString().split('T')[0]);
    setEstimatedDeliveryDate(qtn.estimatedDeliveryDate);
    setSalesManager(qtn.salesManager || currentUser?.name || '');
    setSelectedClientName(qtn.clientName || '');
    setClientSearchQuery(qtn.clientName || '');
    setClientAddress(qtn.clientAddress || '');
    setClientGstin(qtn.clientGstin || '');
    setContactPerson(qtn.contactPerson || '');
    setContactPhone(qtn.contactPhone || '');
    setContactEmail(qtn.contactEmail || '');
    setPaymentTerms(qtn.paymentTerms || '');
    setCylinderTerms(qtn.cylinderTerms || '');
    setTransportTerms(qtn.transportTerms || '');
    const sanitizedItems = (qtn.items || []).map(it => {
      if (it.layers && it.layers.length > 0) return it;
      return { ...it, layers: parseStructureToLayers(it.structure) };
    });
    setItems(sanitizedItems.length > 0 ? sanitizedItems : [{
      id: 1, jobTitle: '', structure: 'PET 12µ / Natural GP LD 40µ', materialFormat: 'Roll Form',
      quantity: '', uom: 'Kg', ratePerUom: '', printWidthMm: 1000, repeatLengthMm: 400, gstPct: 18,
      layers: [{ id: 1, filmType: 'PET', micron: 12 }, { id: 2, filmType: 'Natural GP LD', micron: 40 }]
    }]);
    setTermsList(qtn.termsAndConditions || [...QUOTATION_TERMS_TEMPLATES.STANDARD.terms]);
    setSelectedTermsTemplateKey(qtn.termsTemplateKey || 'STANDARD');
    setComments(qtn.comments || '');
    chooseSalesTab('create');
  };

  // Open Amend Form
  const handleOpenAmendForm = (qtn) => {
    if (!canWriteSales) {
      alert("Permission Denied: Accounts role has read-only access to Sales & Quotations.");
      return;
    }
    setEditingQuotationId(null); // Create new revision
    setQuotationNo(qtn.quotationNo);
    const nextRev = (qtn.revisionNo || 0) + 1;
    setRevisionNo(nextRev);
    setAmendmentNo(`Rev 0${nextRev}`);
    setEnquiryDate(new Date().toISOString().split('T')[0]);
    setEstimatedDeliveryDate(qtn.estimatedDeliveryDate);

    setSelectedClientName(qtn.clientName);
    setClientAddress(qtn.clientAddress);
    setClientGstin(qtn.clientGstin);
    setContactPerson(qtn.contactPerson);
    setContactPhone(qtn.contactPhone);
    setContactEmail(qtn.contactEmail);

    setPaymentTerms(qtn.paymentTerms);
    setCylinderTerms(qtn.cylinderTerms);
    setTransportTerms(qtn.transportTerms);

    const sanitizedItems = (qtn.items || []).map(it => {
      if (it.layers && it.layers.length > 0) return it;
      return {
        ...it,
        layers: parseStructureToLayers(it.structure)
      };
    });
    setItems(sanitizedItems.length > 0 ? sanitizedItems : [{
      id: 1,
      jobTitle: '',
      structure: 'PET 12µ / Natural GP LD 40µ',
      materialFormat: 'Roll Form',
      quantity: '',
      uom: 'Kg',
      ratePerUom: '',
      printWidthMm: 1000,
      repeatLengthMm: 400,
      gstPct: 18,
      layers: [
        { id: 1, filmType: 'PET', micron: 12 },
        { id: 2, filmType: 'Natural GP LD', micron: 40 }
      ]
    }]);
    setTermsList(qtn.termsAndConditions || [...QUOTATION_TERMS_TEMPLATES.STANDARD.terms]);
    setSelectedTermsTemplateKey(qtn.termsTemplateKey || 'CUSTOM');
    setComments(`Amended Revision ${nextRev} based on client specification updates.`);

    chooseSalesTab('create');
  };

  // Save Sales Quotation
  const handleSaveQuotation = async (e) => {
    e.preventDefault();
    if (!canWriteSales) {
      alert("Permission Denied: Accounts role has read-only access to Sales & Quotations.");
      return;
    }
    if (!selectedClientName || items.length === 0) {
      alert("Client Name and at least 1 Product Item are required!");
      return;
    }

    if (!termsList || termsList.length === 0) {
      alert("⚠️ MANDATORY ENTRY REQUIRED:\n\nYou must select a Terms & Conditions template mandatorily before saving the Sales Quotation!");
      return;
    }

    const calculatedItems = items.map(it => {
      const qty = parseFloat(it.quantity) || 0;
      const rate = parseFloat(it.ratePerUom) || 0;
      const taxable = qty * rate;
      const gst = (taxable * (parseFloat(it.gstPct) || 18)) / 100;
      const isCylinder = it.materialFormat === 'Rotogravure Cylinder';
      const computedStructure = isCylinder ? (it.description || it.structure || 'Rotogravure Cylinder Set') : getStructureString(it);
      return applyQuotationLineDescription({
        ...it,
        structure: computedStructure,
        description: isCylinder ? (it.description || computedStructure) : undefined,
        taxableAmount: taxable,
        gstAmount: gst,
        totalAmount: taxable + gst
      });
    });

    let finalQtnNo = quotationNo;
    if (!editingQuotationId) {
      try {
        finalQtnNo = await allocateQuotationNumberFromServer();
      } catch (err) {
        alert(`A quotation number was not issued: ${err.message || err}`);
        return;
      }
    }

    const newQtn = {
      id: editingQuotationId || `QTN-${Date.now()}`,
      quotationNo: finalQtnNo,
      revisionNo,
      amendmentNo,
      enquiryDate,
      estimatedDeliveryDate,
      salesManager,
      clientName: selectedClientName,
      clientAddress,
      clientGstin,
      contactPerson,
      contactPhone,
      contactEmail,
      paymentTerms,
      cylinderTerms,
      transportTerms,
      status: "Sent to Client",
      ocnRefNo: "",
      convertedDate: "",
      items: calculatedItems,
      termsTemplateKey: selectedTermsTemplateKey,
      termsAndConditions: termsList,
      comments
    };

    let updatedList = [];
    if (editingQuotationId) {
      updatedList = quotations.map(q => q.id === editingQuotationId ? newQtn : q);
    } else {
      updatedList = [newQtn, ...quotations];
    }

    try {
      await saveSalesQuotationToSupabase(newQtn);
    } catch (err) {
      showErrorScreen({
        title: 'Failed to Save Sales Quotation',
        message: 'The quotation could not be saved to the database.',
        error: err.message || String(err),
        details: [
          { label: 'Error', value: err.message || String(err) },
          { label: 'Quotation No', value: finalQtnNo }
        ]
      });
      return;
    }
    setQuotations(updatedList);

    chooseSalesTab('list');
    setActiveQuotationForPDF(newQtn); // Open PDF preview!
    showSuccessScreen({
      title: `Sales Quotation ${finalQtnNo} Saved Successfully!`,
      message: `Quotation (${amendmentNo}) has been saved to the database.`,
      entityType: 'Sales Quotation',
      recordId: finalQtnNo,
      details: [
        { label: 'Client Name', value: selectedClientName || 'N/A' },
        { label: 'Revision', value: amendmentNo },
        { label: 'Total Value', value: `₹${(newQtn.items || []).reduce((sum, it) => sum + (Number(it?.totalAmount) || 0), 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}` }
      ],
      primaryActionText: 'View Quotation PDF',
      onPrimaryAction: () => setActiveQuotationForPDF(newQtn)
    });
  };

  // Delete Sales Quotation
  const handleDeleteQuotation = async (id) => {
    if (!canWriteSales) {
      alert("Permission Denied: Accounts role has read-only access to Sales & Quotations.");
      return;
    }
    if (!window.confirm("Are you sure you want to delete this Sales Quotation?")) return;
    await deleteSalesQuotationFromSupabase(id);
    const updated = quotations.filter(q => q.id !== id);
    setQuotations(updated);
  };

  // Open Interactive Convert to OCN Confirmation & Job Punching Modal
  const handleOpenOcnConvertModal = (qtn) => {
    if (!canWriteSales) {
      alert("Permission Denied: Accounts role has read-only access to Sales & Quotations.");
      return;
    }
    if (qtn.status && qtn.status.includes('Confirmed')) {
      alert(`Quotation ${qtn.quotationNo} is already converted to OCN ${qtn.ocnRefNo}!`);
      return;
    }

    const costSettings = getMaterialCostSettings();
    const defaultConversion = costSettings.conversionChargesPerKg !== undefined ? costSettings.conversionChargesPerKg : 45;
    const defaultProfit = costSettings.fixedProfitPerKg !== undefined ? costSettings.fixedProfitPerKg : 25;

    // Build editable form data for each line item in quotation
    const rawItems = (qtn.items && qtn.items.length > 0) ? qtn.items : [qtn];
    const itemsData = rawItems.map((it, idx) => {
      const isCylinder = it.materialFormat === 'Rotogravure Cylinder';
      
      let layersData = [];
      if (it.layers && it.layers.length > 0) {
        layersData = it.layers.map((l, lIdx) => ({
          id: l.id || (lIdx + 1),
          filmType: l.filmType || 'PET',
          micron: parseFloat(l.micron) || 12,
          ratePerKg: parseFloat(l.ratePerKg || l.rate || DEFAULT_DAILY_RATES[l.filmType] || 125)
        }));
      } else {
        const str = (it.structure || getStructureString(it) || '').toLowerCase();
        if (str.includes('metpet')) {
          layersData = [
            { id: 1, filmType: 'PET', micron: 12, ratePerKg: 125 },
            { id: 2, filmType: 'METPET', micron: 12, ratePerKg: 140 },
            { id: 3, filmType: 'Natural GP LD', micron: 70, ratePerKg: 115 }
          ];
        } else if (str.includes('bopp')) {
          layersData = [
            { id: 1, filmType: 'BOPP Natural', micron: 20, ratePerKg: 130 },
            { id: 2, filmType: 'Metalised BOPP', micron: 18, ratePerKg: 145 },
            { id: 3, filmType: 'Natural GP LD', micron: 40, ratePerKg: 115 }
          ];
        } else {
          layersData = [
            { id: 1, filmType: 'PET', micron: 12, ratePerKg: 125 },
            { id: 2, filmType: 'Natural GP LD', micron: 70, ratePerKg: 115 }
          ];
        }
      }

      return {
        itemIndex: idx,
        jobMasterId: it.jobMasterId || '',
        jobTitle: it.jobTitle || it.description || qtn.jobName || 'Custom Packaging Job',
        printWidthMm: parseFloat(it.printWidthMm) || 1000,
        repeatLengthMm: parseFloat(it.repeatLengthMm) || 400,
        quantityKg: parseFloat(it.quantity) || 1000,
        ratePerUom: it.ratePerUom !== undefined && it.ratePerUom !== null && it.ratePerUom !== ''
          ? it.ratePerUom
          : '',
        conversionCharges: defaultConversion,
        fixedProfit: defaultProfit,
        materialFormat: it.materialFormat || 'Roll Form',
        targetDeliveryDate: qtn.estimatedDeliveryDate || new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString().split('T')[0],
        structure: it.structure || getStructureString(it) || layersData.map(l => `${l.filmType} ${l.micron}µ`).join(' / '),
        layers: layersData,
        inkPrice: parseFloat(it.inkPrice) || 220,
        adhesivePrice: parseFloat(it.adhesivePrice) || 240,
        inkGsm: 1.5,
        adhesiveGsm: 1.5,
        isCylinderOrder: isCylinder,
        engraverName: it.engravuresName || qtn.engraverName || 'Jindal Engravers, Mathura',
        colorsCount: parseInt(it.colorsCount) || 8,
        cylinderCost: parseFloat(it.totalAmount) || (parseFloat(it.quantity) * parseFloat(it.ratePerUom)) || 35000,
        orderComments: qtn.notes || qtn.comments || qtn.orderComments || ''
      };
    });

    setOcnConvertFormData(itemsData);
    setOcnConvertModalQtn(qtn);
  };

  const handleUpdateOcnItemField = (itemIdx, field, value) => {
    setOcnConvertFormData(prev => prev.map((item, idx) => {
      if (idx === itemIdx) {
        return { ...item, [field]: value };
      }
      return item;
    }));
  };

  const handleUpdateOcnLayerField = (itemIdx, layerIdx, field, value) => {
    setOcnConvertFormData(prev => prev.map((item, idx) => {
      if (idx === itemIdx) {
        const updatedLayers = item.layers.map((l, lIdx) => {
          if (lIdx === layerIdx) {
            return { ...l, [field]: value };
          }
          return l;
        });
        const newStructure = updatedLayers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
        return { ...item, layers: updatedLayers, structure: newStructure };
      }
      return item;
    }));
  };

  const handleAddOcnLayer = (itemIdx) => {
    setOcnConvertFormData(prev => prev.map((item, idx) => {
      if (idx === itemIdx) {
        const currentLayers = Array.isArray(item.layers) ? item.layers : [];
        const newLayer = {
          id: currentLayers.length + 1,
          filmType: 'Natural GP LD',
          micron: 40,
          ratePerKg: 115
        };
        const updatedLayers = [...currentLayers, newLayer];
        const newStructure = updatedLayers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
        return { ...item, layers: updatedLayers, structure: newStructure };
      }
      return item;
    }));
  };

  const handleRemoveOcnLayer = (itemIdx, layerIdx) => {
    setOcnConvertFormData(prev => prev.map((item, idx) => {
      if (idx === itemIdx) {
        const updatedLayers = item.layers.filter((_, lIdx) => lIdx !== layerIdx);
        const newStructure = updatedLayers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
        return { ...item, layers: updatedLayers, structure: newStructure };
      }
      return item;
    }));
  };

  const handleConfirmAndPunchOCN = async () => {
    if (ocnConvertLock.current) return;
    if (!ocnConvertModalQtn || !ocnConvertFormData || ocnConvertFormData.length === 0) return;
    if (typeof onSaveOcn !== 'function') {
      alert('The order confirmation cannot be saved from this screen.');
      return;
    }

    const qtn = ocnConvertModalQtn;
    ocnConvertLock.current = true;
    setOcnConvertSaving(true);
    let result;
    try {
      result = await confirmQuoteConversion({
        quotation: qtn,
        items: ocnConvertFormData,
        jobMasters,
        clients,
        deps: {
          allocateOrderId: () => allocateOrderIdFromServer(),
          allocateOcnNumber: () => allocateOcnNumberFromServer(),
          allocateCylinderSku: (count) => allocateCylinderSkusFromServer(count),
          allocateJobMasterId: (count) => allocateJobMasterIdsFromServer(count),
          releaseCylinderSku: (sku) => releaseCylinderSkuReservation(sku),
          saveOrder: async (order) => {
            try {
              await onAddOrder(order);
            } catch (err) {
              err.alreadyAlerted = true;
              throw err;
            }
          },
          saveOcn: onSaveOcn,
          saveQuotation: saveSalesQuotationToSupabase,
          saveJobMaster: onAddJobMaster,
          saveCylinder: onAddCylinder,
          logAudit: onLogAudit,
          reportFailure: (err, context) => reportBackgroundFailure(err, context, { toast: false })
        }
      });
    } finally {
      ocnConvertLock.current = false;
      setOcnConvertSaving(false);
    }

    if (!result?.ok) {
      if (!result?.alreadyAlerted) {
        showErrorScreen({
          title: 'Conversion to OCN Failed',
          message: result?.error || 'The quotation could not be converted.',
          details: [
            { label: 'Quotation No', value: qtn?.quotationNo || 'N/A' },
            { label: 'Reason', value: result?.error || 'Validation error' }
          ]
        });
      }
      return;
    }

    setQuotations((prev) => prev.map((row) => (row.id === result.quotation.id ? result.quotation : row)));
    setOcnConvertModalQtn(null);
    setOcnConvertFormData([]);
    showSuccessScreen({
      title: 'Quotation Converted to OCN Successfully!',
      message: result.successMessage || `Quotation ${qtn.quotationNo} successfully converted to OCN.`,
      entityType: 'OCN',
      recordId: result?.ocnNo || result?.quotation?.ocnRefNo || 'Generated',
      details: [
        { label: 'Quotation No', value: qtn.quotationNo },
        { label: 'Client', value: qtn.clientName || 'N/A' },
        { label: 'OCN Ref', value: result?.ocnNo || result?.quotation?.ocnRefNo || 'Generated' }
      ],
      primaryActionText: 'Done'
    });
  };

  // Filtered Quotations
  const filteredQuotations = useMemo(() => {
    return quotations.filter(q => {
      const term = searchTerm.toLowerCase();
      const matchesSearch = 
        !searchTerm ||
        (q.quotationNo || '').toLowerCase().includes(term) ||
        (q.clientName || '').toLowerCase().includes(term) ||
        (q.salesManager || '').toLowerCase().includes(term) ||
        (q.items && q.items.some(i => (i.jobTitle || '').toLowerCase().includes(term)));

      const matchesStatus = statusFilter === 'ALL' || q.status === statusFilter;
      return matchesSearch && matchesStatus;
    });
  }, [quotations, searchTerm, statusFilter]);

  const {
    currentPage,
    totalPages,
    pageSize,
    setPageSize,
    goToPage,
    startIndex,
    endIndex,
    paginatedItems: paginatedQuotations
  } = usePagination(filteredQuotations, 25);

  // Analytics Metrics
  const totalQuotationsCount = (quotations || []).length;
  const confirmedCount = (quotations || []).filter(q => q.status.includes('Confirmed')).length;
  const conversionRatePct = totalQuotationsCount > 0 ? ((confirmedCount / totalQuotationsCount) * 100).toFixed(1) : 0;
  const totalPipelineValueRs = quotations.reduce((sum, q) => {
    const qtnTotal = (q.items || []).reduce((a, b) => a + (b.totalAmount || (b.quantity * b.ratePerUom * 1.18)), 0);
    return sum + qtnTotal;
  }, 0);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      {/* Top Actions Row */}
      <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', marginBottom: '-8px' }}>
        {canWriteSales ? (
          <button 
            className="btn-primary" 
            style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px', padding: '9px 18px', borderRadius: '8px' }}
            onClick={handleOpenCreateForm}
          >
            <Plus size={16} /> Create New Sales Quotation
          </button>
        ) : (
          <span style={{ background: '#f1f5f9', color: '#64748b', border: '1px solid #cbd5e1', padding: '6px 14px', borderRadius: '8px', fontSize: '0.82rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '6px' }}>
            <FileText size={15} /> Read-Only Access (Accounts)
          </span>
        )}
      </div>

      {/* Analytics KPI Metric Cards */}
      <div className="kpi-grid-4">
        <div className="glass-panel" style={{ padding: '20px' }}>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: '700' }}>TOTAL SALES QUOTATIONS</div>
          <div style={{ fontSize: '1.6rem', fontWeight: '900', color: 'var(--primary-brand)', marginTop: '4px' }}>
            {totalQuotationsCount} Quotes
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>Active Sales Enquiries</div>
        </div>

        <div className="glass-panel" style={{ padding: '20px' }}>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: '700' }}>CONFIRMED OCN CONVERSIONS</div>
          <div style={{ fontSize: '1.6rem', fontWeight: '900', color: '#047857', marginTop: '4px' }}>
            {confirmedCount} Orders
          </div>
          <div style={{ fontSize: '0.75rem', color: '#059669', marginTop: '2px', fontWeight: '700' }}>Converted to Live Production</div>
        </div>

        <div className="glass-panel" style={{ padding: '20px' }}>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: '700' }}>SALES CONVERSION RATE</div>
          <div style={{ fontSize: '1.6rem', fontWeight: '900', color: '#0284c7', marginTop: '4px' }}>
            {conversionRatePct}%
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>Quote to Order Efficiency</div>
        </div>

        <div className="glass-panel" style={{ padding: '20px' }}>
          <div style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', fontWeight: '700' }}>TOTAL QUOTATION PIPELINE VALUE</div>
          <div style={{ fontSize: '1.6rem', fontWeight: '900', color: '#7c3aed', marginTop: '4px' }}>
            ₹ {(Math.round(totalPipelineValueRs || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
          </div>
          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)', marginTop: '2px' }}>Inclusive of 18% GST</div>
        </div>
      </div>

      {/* Sub-Tab Navigation Bar */}
      <div style={{ display: 'flex', gap: '12px', borderBottom: '2px solid var(--border-color)', paddingBottom: '8px' }}>
        <button 
          className={`btn-secondary ${activeSubTab === 'list' ? 'active' : ''}`}
          style={{ 
            padding: '10px 20px', 
            fontSize: '0.9rem', 
            fontWeight: '700',
            borderBottom: activeSubTab === 'list' ? '3px solid var(--primary-brand)' : '3px solid transparent',
            display: 'flex',
            alignItems: 'center',
            gap: '8px'
          }}
          onClick={() => chooseSalesTab('list')}
        >
          <FileText size={18} /> Sales Quotations Directory ({(quotations || []).length})
        </button>

        {canWriteSales && (
          <button 
            className={`btn-secondary ${activeSubTab === 'create' ? 'active' : ''}`}
            style={{ 
              padding: '10px 20px', 
              fontSize: '0.9rem', 
              fontWeight: '700',
              borderBottom: activeSubTab === 'create' ? '3px solid var(--primary-brand)' : '3px solid transparent',
              display: 'flex',
              alignItems: 'center',
              gap: '8px'
            }}
            onClick={handleOpenCreateForm}
          >
            <Plus size={18} /> {editingQuotationId ? 'Edit Quotation' : 'Create Quotation'}
          </button>
        )}
      </div>

      {/* SUB-TAB 1: SALES QUOTATIONS DIRECTORY LIST */}
      {activeSubTab === 'list' && (
        <div className="glass-panel" style={{ padding: '24px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '16px' }}>
            <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ position: 'relative', width: '300px' }}>
                <Search size={18} style={{ position: 'absolute', left: '12px', top: '12px', color: 'var(--text-secondary)' }} />
                <input 
                  type="text" 
                  className="form-control" 
                  style={{ paddingLeft: '38px' }}
                  placeholder="Search quotation #, client, job..." 
                  value={searchTerm} 
                  onChange={e => setSearchTerm(e.target.value)} 
                />
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Filter size={16} style={{ color: 'var(--text-secondary)' }} />
                <SearchableSelect 
                  className="form-control" 
                  style={{ width: '220px' }}
                  triggerStyle={{ fontWeight: '700' }}
                  value={statusFilter} 
                  onChange={e => setStatusFilter(e.target.value)}
                >
                  <option value="ALL">🌐 All Quotation Statuses</option>
                  <option value="Sent to Client">Sent to Client</option>
                  <option value="Confirmed (Converted to OCN)">Confirmed (Converted to OCN)</option>
                  <option value="Draft">Draft</option>
                </SearchableSelect>
              </div>
            </div>

            <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
              Showing <b>{(filteredQuotations || []).length}</b> of <b>{(quotations || []).length}</b> Quotations
            </div>
          </div>

          <div style={{ overflowX: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Quotation Ref & Rev</th>
                  <th>Date & Est. Delivery</th>
                  <th>Client Name</th>
                  <th>Product Specifications & Format</th>
                  <th>Quoted Rate & Value (₹)</th>
                  <th>Status & Linked OCN</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredQuotations.length === 0 ? (
                  <tr>
                    <td colSpan="7" style={{ textAlign: 'center', padding: '36px', color: 'var(--text-muted)' }}>
                      {canWriteSales ? 'No sales quotations match your search. Click "Create New Sales Quotation" to add one.' : 'No sales quotations found matching your search criteria.'}
                    </td>
                  </tr>
                ) : (
                  paginatedQuotations.map(qtn => {
                    const isConfirmed = qtn.status.includes('Confirmed');
                    const mainItem = (qtn.items && qtn.items[0]) || {};
                    const totalVal = (qtn.items || []).reduce((a, b) => a + (b.totalAmount || (b.quantity * b.ratePerUom * 1.18)), 0);

                    return (
                      <tr key={qtn.id}>
                        <td>
                          <strong style={{ color: 'var(--primary-brand)', fontSize: '0.95rem' }}>{qtn.quotationNo}</strong>
                          <div>
                            <span className="badge badge-info" style={{ fontSize: '0.7rem', padding: '1px 6px' }}>{qtn.amendmentNo}</span>
                          </div>
                        </td>
                        <td style={{ fontSize: '0.82rem' }}>
                          <div>Date: <b>{qtn.enquiryDate}</b></div>
                          <div style={{ color: 'var(--text-muted)', marginTop: '2px' }}>Est. Del: {qtn.estimatedDeliveryDate}</div>
                        </td>
                        <td>
                          <div style={{ fontWeight: '800' }}>{qtn.clientName}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                            Contact: {String(qtn.contactPerson || '').trim() || String(qtn.contactPhone || '').trim()
                              ? `${String(qtn.contactPerson || '').trim()}${String(qtn.contactPerson || '').trim() && String(qtn.contactPhone || '').trim() ? ' ' : ''}${String(qtn.contactPhone || '').trim() ? `(${qtn.contactPhone})` : ''}`
                              : '—'}
                          </div>
                        </td>
                        <td>
                          <div style={{ fontWeight: '700', fontSize: '0.85rem' }}>{mainItem.jobTitle}</div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary)', whiteSpace: 'pre-wrap' }}>{mainItem.structure}</div>
                          <div style={{ marginTop: '2px' }}>
                            <span className="badge badge-warning" style={{ fontSize: '0.7rem' }}>
                              {mainItem.materialFormat || 'Roll Form'}
                            </span>
                          </div>
                        </td>
                        <td>
                          <div style={{ fontWeight: '800', color: 'var(--primary-brand)', fontSize: '0.95rem' }}>
                            ₹ {(Math.round(totalVal || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </div>
                          <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>
                            {(mainItem.quantity || 0).toLocaleString()} {mainItem.uom} @ ₹{mainItem.ratePerUom}/UOM
                          </div>
                        </td>
                        <td>
                          {isConfirmed ? (
                            <div>
                              <span className="badge badge-success" style={{ padding: '4px 8px', fontSize: '0.75rem' }}>
                                <CheckCircle2 size={12} inline style={{ marginRight: '4px' }} /> Converted to OCN
                              </span>
                              <div style={{ fontSize: '0.75rem', fontWeight: '800', color: '#047857', marginTop: '4px' }}>
                                {qtn.ocnRefNo}
                              </div>
                            </div>
                          ) : (
                            <span className="badge badge-info" style={{ padding: '4px 8px', fontSize: '0.75rem' }}>
                              {qtn.status}
                            </span>
                          )}
                        </td>
                        <td>
                          <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                            {/* Print / Download PDF */}
                            <button 
                              className="btn-secondary" 
                              style={{ padding: '4px 8px', fontSize: '0.75rem', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                              onClick={() => setActiveQuotationForPDF(qtn)}
                              title="Print Sales Quotation Letterhead PDF"
                            >
                              <Printer size={13} /> Print Quote
                            </button>

                            {/* Convert to OCN Button */}
                            {!isConfirmed && canWriteSales && (
                              <button 
                                className="btn-primary" 
                                style={{ padding: '4px 10px', fontSize: '0.75rem', background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)', display: 'inline-flex', alignItems: 'center', gap: '4px' }}
                                onClick={() => handleOpenOcnConvertModal(qtn)}
                                title="Convert Sales Quotation to Order Confirmation Note & Job Master"
                              >
                                <ArrowRight size={13} /> Convert to OCN
                              </button>
                            )}

                            {canWriteSales && (
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem' }}
                                onClick={() => handleOpenEditForm(qtn)}
                                title="Edit this quotation"
                              >
                                <Edit3 size={13} /> Edit
                              </button>
                            )}

                            {/* Amend Quotation Button */}
                            {canWriteSales && (
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem', color: '#0284c7', borderColor: '#bae6fd' }}
                                onClick={() => handleOpenAmendForm(qtn)}
                                title="Create Amended Revision (Rev 01, Rev 02)"
                              >
                                <RotateCcw size={13} /> Amend
                              </button>
                            )}

                            {/* Delete Quotation Button */}
                            {canWriteSales && (
                              <button 
                                className="btn-secondary" 
                                style={{ padding: '4px 8px', fontSize: '0.75rem', color: '#ef4444', borderColor: '#fca5a5' }}
                                onClick={() => handleDeleteQuotation(qtn.id)}
                                title="Delete Sales Quotation"
                              >
                                <Trash2 size={13} /> Delete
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
            currentPage={currentPage}
            totalPages={totalPages}
            pageSize={pageSize}
            setPageSize={setPageSize}
            goToPage={goToPage}
            startIndex={startIndex}
            endIndex={endIndex}
            totalItems={filteredQuotations.length}
          />
        </div>
      )}

      {/* SUB-TAB 2: CREATE / EDIT / AMEND SALES QUOTATION FORM */}
      {activeSubTab === 'create' && (
        <form onSubmit={handleSaveQuotation} className="glass-panel" style={{ padding: '28px' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
            <div>
              <h3 style={{ fontSize: '1.25rem', fontWeight: '900', color: 'var(--primary-brand)', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <FileText size={22} /> {editingQuotationId ? 'Edit Sales Quotation' : `Create Sales Quotation (${amendmentNo})`}
              </h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                Fill enquiry details, client contact, product format, rates & commercial terms.
              </p>
            </div>

            <button type="button" className="btn-secondary" onClick={() => chooseSalesTab('list')}>
              <X size={18} /> Cancel
            </button>
          </div>

          {/* Quotation Header Row */}
          <div className="form-grid-4" style={{ marginBottom: '20px' }}>
            <div>
              <label className="form-label">Quotation Number {editingQuotationId ? '*' : ''}</label>
              <input 
                type="text" 
                className="form-control" 
                style={{ fontWeight: '800', fontFamily: 'monospace', color: 'var(--primary-brand)' }}
                value={quotationNo} 
                onChange={e => setQuotationNo(e.target.value)} 
                placeholder={editingQuotationId ? '' : 'Issued when this quotation is saved'}
                readOnly={!editingQuotationId}
                required={Boolean(editingQuotationId)}
              />
            </div>

            <div>
              <label className="form-label">Amendment / Revision *</label>
              <input 
                type="text" 
                className="form-control" 
                style={{ fontWeight: '800', color: '#047857' }}
                value={amendmentNo} 
                onChange={e => setAmendmentNo(e.target.value)} 
                required 
              />
            </div>

            <div>
              <label className="form-label">Enquiry Date *</label>
              <input 
                type="date" 
                className="form-control" 
                value={enquiryDate} 
                onChange={e => setEnquiryDate(e.target.value)} 
                required 
              />
            </div>

            <div>
              <label className="form-label">Estimated Delivery Date *</label>
              <input 
                type="date" 
                className="form-control" 
                value={estimatedDeliveryDate} 
                onChange={e => setEstimatedDeliveryDate(e.target.value)} 
                required 
              />
            </div>
          </div>

          {/* Client Details Section */}
          <div style={{ background: '#f8fafc', padding: '18px', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h4 style={{ fontSize: '0.95rem', fontWeight: '800', color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: '6px' }}>
                <Building2 size={16} /> Customer / Client Details (Auto-linked Directory)
              </h4>
              <button 
                type="button" 
                className="btn-secondary" 
                style={{ padding: '4px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#0284c7', borderColor: '#bae6fd' }}
                onClick={() => setShowNewClientForm(!showNewClientForm)}
              >
                <Plus size={14} /> {showNewClientForm ? 'Cancel Add Customer' : '+ Add New Customer'}
              </button>
            </div>

            {/* Inline New Customer Creation Form */}
            {showNewClientForm && (
              <div style={{ background: '#ffffff', padding: '16px', borderRadius: '6px', border: '1px solid #cbd5e1', marginBottom: '18px', boxShadow: '0 2px 4px rgba(0,0,0,0.05)' }}>
                <h5 style={{ fontSize: '0.88rem', fontWeight: '800', color: '#0f172a', marginBottom: '12px' }}>
                  ➕ Quick Add New Customer to Directory
                </h5>
                <div className="form-grid-2">
                  <div>
                    <label className="form-label">Customer / Company Name *</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. Acme Foods Pvt Ltd"
                      value={newClientName} 
                      onChange={e => setNewClientName(e.target.value)} 
                    />
                  </div>
                  <div>
                    <label className="form-label">GSTIN Number</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="e.g. 23AAACA1234F1Z1"
                      value={newClientGstin} 
                      onChange={e => setNewClientGstin(e.target.value)} 
                    />
                  </div>
                  <div className="form-group-full">
                    <label className="form-label">Registered Address</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="Full Address"
                      value={newClientAddress} 
                      onChange={e => setNewClientAddress(e.target.value)} 
                    />
                  </div>
                  <div>
                    <label className="form-label">Contact Person</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="Name"
                      value={newClientContactPerson} 
                      onChange={e => setNewClientContactPerson(e.target.value)} 
                    />
                  </div>
                  <div>
                    <label className="form-label">Contact Mobile / Phone</label>
                    <input 
                      type="text" 
                      className="form-control" 
                      placeholder="Phone Number"
                      value={newClientPhone} 
                      onChange={e => setNewClientPhone(e.target.value)} 
                    />
                  </div>
                  <div className="form-group-full">
                    <label className="form-label">Contact Email Address</label>
                    <input 
                      type="email" 
                      className="form-control" 
                      placeholder="Email"
                      value={newClientEmail} 
                      onChange={e => setNewClientEmail(e.target.value)} 
                    />
                  </div>
                </div>
                <div style={{ marginTop: '12px', display: 'flex', gap: '8px', justifyContent: 'flex-end' }}>
                  <button 
                    type="button" 
                    className="btn-secondary" 
                    style={{ padding: '4px 12px', fontSize: '0.8rem' }}
                    onClick={() => setShowNewClientForm(false)}
                  >
                    Cancel
                  </button>
                  <button 
                    type="button" 
                    className="btn-primary" 
                    style={{ padding: '4px 14px', fontSize: '0.8rem' }}
                    onClick={handleSaveNewClient}
                  >
                    Save & Select Customer
                  </button>
                </div>
              </div>
            )}

            <div className="form-grid-2">
              <div style={{ position: 'relative' }}>
                <label className="form-label">Search & Select Customer (Client Directory) *</label>
                <div style={{ display: 'flex', gap: '4px' }}>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '700' }}
                    placeholder="Type to search existing customer..."
                    value={clientSearchQuery || selectedClientName} 
                    onChange={e => {
                      setClientSearchQuery(e.target.value);
                      setSelectedClientName(e.target.value);
                      setShowClientDropdown(true);
                    }}
                    onFocus={() => setShowClientDropdown(true)}
                    required
                  />
                </div>

                {/* Autocomplete Dropdown List */}
                {showClientDropdown && (
                  <div 
                    style={{ 
                      position: 'absolute', 
                      top: '100%', 
                      left: 0, 
                      right: 0, 
                      zIndex: 100, 
                      background: '#ffffff', 
                      border: '1px solid #cbd5e1', 
                      borderRadius: '6px', 
                      maxHeight: '220px', 
                      overflowY: 'auto',
                      boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)' 
                    }}
                  >
                    {clientSuggestions.length > 0 ? (
                      clientSuggestions.map(c => {
                        const name = c.name || c.companyName || '';
                        return (
                          <div 
                            key={c.id || name}
                            style={{ padding: '8px 12px', cursor: 'pointer', borderBottom: '1px solid #f1f5f9' }}
                            onMouseDown={() => handleSelectClient(c)}
                            onMouseEnter={e => e.currentTarget.style.background = '#f8fafc'}
                            onMouseLeave={e => e.currentTarget.style.background = '#ffffff'}
                          >
                            <div style={{ fontWeight: '700', fontSize: '0.88rem', color: '#0f172a' }}>{name}</div>
                            <div style={{ fontSize: '0.75rem', color: '#64748b' }}>
                              GSTIN: {c.gstin || 'N/A'} {c.contactPerson ? `| Contact: ${c.contactPerson}` : ''}
                            </div>
                          </div>
                        );
                      })
                    ) : (
                      <div style={{ padding: '12px', fontSize: '0.82rem', color: '#64748b', textAlign: 'center' }}>
                        No customer found matching "{clientSearchQuery}". <br/>
                        <button 
                          type="button" 
                          style={{ color: '#0284c7', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 'bold', marginTop: '4px' }}
                          onClick={() => {
                            setNewClientName(clientSearchQuery);
                            setShowNewClientForm(true);
                            setShowClientDropdown(false);
                          }}
                        >
                          + Click to Add "{clientSearchQuery}" as New Customer
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>

              <div>
                <label className="form-label">Customer GSTIN *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={clientGstin} 
                  onChange={e => setClientGstin(e.target.value)} 
                  required 
                />
              </div>

              <div>
                <label className="form-label">Contact Person Name</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={contactPerson} 
                  onChange={e => setContactPerson(e.target.value)} 
                />
              </div>

              <div>
                <label className="form-label">Contact Mobile / Phone</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={contactPhone} 
                  onChange={e => setContactPhone(e.target.value)} 
                />
              </div>

              <div className="form-group-full">
                <label className="form-label">Customer Registered Address *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={clientAddress} 
                  onChange={e => setClientAddress(e.target.value)} 
                  required 
                />
              </div>

              <div className="form-group-full">
                <label className="form-label">Contact Email Address</label>
                <input 
                  type="email" 
                  className="form-control" 
                  value={contactEmail} 
                  onChange={e => setContactEmail(e.target.value)} 
                />
              </div>
            </div>
          </div>

          {/* Product Specifications & Rates Table */}
          <div style={{ marginBottom: '24px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h4 style={{ fontSize: '0.95rem', fontWeight: '800', color: 'var(--text-primary)', margin: 0 }}>
                📦 Product Specifications & Format Pricing
              </h4>
              <button 
                type="button" 
                className="btn-secondary" 
                style={{ padding: '4px 10px', fontSize: '0.78rem' }}
                onClick={() => setItems([...items, { 
                  id: Date.now(), 
                  jobTitle: '', 
                  materialFormat: 'Roll Form', 
                  quantity: '', 
                  uom: 'Kg', 
                  ratePerUom: '', 
                  printWidthMm: 1000, 
                  repeatLengthMm: 400, 
                  gstPct: 18,
                  layers: [
                    { id: 1, filmType: 'PET', micron: 12 },
                    { id: 2, filmType: 'Natural GP LD', micron: 40 }
                  ]
                }])}
              >
                <Plus size={14} /> + Add Product Item
              </button>
            </div>

            <div className="mobile-table-scroll-hint no-print">
              <span>↔ Swipe table horizontally to view and edit all columns</span>
            </div>

            <div style={{ overflowX: 'auto', width: '100%', maxWidth: '100%', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', WebkitOverflowScrolling: 'touch' }}>
              <table className="data-table" style={{ width: '100%', minWidth: '920px', margin: 0 }}>
                <thead>
                  <tr style={{ background: '#f8fafc' }}>
                    <th style={{ width: '20%' }}>Job Title / Product</th>
                    <th style={{ width: '32%' }}>Structure / Description</th>
                    <th style={{ width: '16%' }}>Material Format *</th>
                    <th style={{ width: '7%' }}>Qty</th>
                    <th style={{ width: '8%' }}>UOM</th>
                    <th style={{ width: '8%' }}>Rate (₹)</th>
                    <th style={{ width: '9%' }}>Total (₹)</th>
                    <th style={{ width: '4%', textAlign: 'center' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((it, idx) => {
                    const qty = parseFloat(it.quantity) || 0;
                    const rate = parseFloat(it.ratePerUom) || 0;
                    const total = qty * rate * 1.18;
                    const isCylinder = it.materialFormat === 'Rotogravure Cylinder';
                    const currentLayers = it.layers || [
                      { id: 1, filmType: 'PET', micron: 12 },
                      { id: 2, filmType: 'Natural GP LD', micron: 40 }
                    ];

                    return (
                      <tr key={it.id || idx}>
                        <td style={{ verticalAlign: 'top', padding: '8px', minWidth: '220px', maxWidth: '280px' }}>
                          {it.isCustomTitle ? (
                            <div>
                              <div style={{ display: 'flex', gap: '4px', alignItems: 'center' }}>
                                <input 
                                  type="text" 
                                  className="form-control" 
                                  style={{ 
                                    padding: '5px 8px', 
                                    fontSize: '0.82rem', 
                                    fontWeight: '700',
                                    borderColor: '#94a3b8'
                                  }}
                                  placeholder="Enter custom product name..."
                                  value={it.jobTitle} 
                                  onChange={e => {
                                    const val = e.target.value;
                                    const updated = [...items];
                                    updated[idx].jobTitle = val;
                                    updated[idx].jobMasterId = '';
                                    setItems(updated);
                                  }} 
                                  required 
                                  autoFocus
                                />
                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = [...items];
                                    updated[idx].isCustomTitle = false;
                                    setItems(updated);
                                  }}
                                  title="Switch back to Job Masters dropdown"
                                  style={{
                                    background: '#f1f5f9',
                                    border: '1px solid #cbd5e1',
                                    borderRadius: '4px',
                                    padding: '5px 8px',
                                    fontSize: '0.72rem',
                                    fontWeight: '600',
                                    color: '#0284c7',
                                    cursor: 'pointer',
                                    whiteSpace: 'nowrap'
                                  }}
                                >
                                  Select Master
                                </button>
                              </div>
                              <div style={{ marginTop: '3px', fontSize: '0.7rem', color: '#64748b' }}>
                                ✍️ Custom unlisted product
                              </div>
                            </div>
                          ) : (
                            <div>
                              <SearchableSelect 
                                className="form-control"
                                portal={true}
                                isClearable={true}
                                dropdownWidth={360}
                                triggerStyle={{ 
                                  padding: '4px 8px', 
                                  fontSize: '0.82rem', 
                                  minHeight: '34px',
                                  fontWeight: it.jobMasterId ? '700' : '500',
                                  borderColor: it.jobMasterId ? '#0284c7' : '#cbd5e1',
                                  background: it.jobMasterId ? '#f0f9ff' : '#ffffff'
                                }}
                                placeholder="Select Job Master or Search..."
                                searchPlaceholder="Search by Job Name, SKU, Structure, Client..."
                                options={jobMasterSelectOptions}
                                value={it.jobMasterId || it.skuCode || it.jobTitle || ''}
                                onChange={(e, opt) => {
                                  const selectedVal = e?.target?.value;
                                  if (!selectedVal) {
                                    const updated = [...items];
                                    updated[idx].jobTitle = '';
                                    updated[idx].jobMasterId = '';
                                    updated[idx].skuCode = '';
                                    setItems(updated);
                                    return;
                                  }
                                  if (selectedVal === '__CUSTOM__') {
                                    const updated = [...items];
                                    updated[idx].isCustomTitle = true;
                                    updated[idx].jobMasterId = '';
                                    setItems(updated);
                                    return;
                                  }

                                  // Extract the actual Job Master object reliably
                                  let candidateJm = null;
                                  if (opt?.raw && (opt.raw.jobName || opt.raw.job_name || opt.raw.skuCode || opt.raw.id)) {
                                    candidateJm = opt.raw;
                                  } else if (opt?.raw?.raw && (opt.raw.raw.jobName || opt.raw.raw.job_name || opt.raw.raw.skuCode || opt.raw.raw.id)) {
                                    candidateJm = opt.raw.raw;
                                  } else if (e?.target?.rawOption && (e.target.rawOption.jobName || e.target.rawOption.skuCode)) {
                                    candidateJm = e.target.rawOption;
                                  }

                                  const jm = candidateJm || (jobMasters || []).find(j => 
                                    String(j.id || '') === String(selectedVal) || 
                                    String(j.skuCode || j.sku || '') === String(selectedVal) ||
                                    String(j.jobName || j.job_name || '').toLowerCase().trim() === String(selectedVal || '').toLowerCase().trim()
                                  );

                                  if (jm) {
                                    handleSelectJobMaster(jm, idx);
                                  } else {
                                    const updated = [...items];
                                    updated[idx].jobTitle = opt?.label || selectedVal;
                                    updated[idx].jobMasterId = '';
                                    setItems(updated);
                                  }
                                }}
                              />

                              <div style={{ marginTop: '4px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '4px', fontSize: '0.7rem' }}>
                                {it.jobMasterId ? (
                                  <span style={{ background: '#e0f2fe', color: '#0369a1', padding: '1px 6px', borderRadius: '3px', border: '1px solid #bae6fd', fontWeight: '700', display: 'inline-flex', alignItems: 'center', gap: '3px' }}>
                                    🔗 Master: {it.skuCode || it.jobMasterId}
                                  </span>
                                ) : it.jobTitle ? (
                                  <span style={{ color: '#475569', fontWeight: '600', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                    {it.jobTitle}
                                  </span>
                                ) : (
                                  <span style={{ color: '#94a3b8' }}>
                                    Linked with Job Masters
                                  </span>
                                )}

                                <button
                                  type="button"
                                  onClick={() => {
                                    const updated = [...items];
                                    updated[idx].isCustomTitle = true;
                                    setItems(updated);
                                  }}
                                  title="Type custom name manually"
                                  style={{
                                    background: 'none',
                                    border: 'none',
                                    color: '#64748b',
                                    cursor: 'pointer',
                                    padding: '0 2px',
                                    fontSize: '0.68rem',
                                    textDecoration: 'underline'
                                  }}
                                >
                                  {it.jobMasterId ? 'Edit / Custom' : 'Custom Name'}
                                </button>
                              </div>
                            </div>
                          )}
                          <div style={{ marginTop: '8px' }}>
                            <label style={{ fontSize: '0.72rem', fontWeight: '700', color: '#64748b', display: 'block', marginBottom: '3px' }}>
                              Description (optional)
                            </label>
                            <textarea
                              className="form-control"
                              rows={2}
                              value={it.lineDescription || ''}
                              placeholder="Printed under the product name. Leave blank to omit."
                              onChange={e => {
                                const updated = [...items];
                                updated[idx].lineDescription = e.target.value;
                                setItems(updated);
                              }}
                              style={{ padding: '6px 8px', fontSize: '0.78rem', minHeight: '52px', resize: 'vertical', lineHeight: '1.35' }}
                            />
                          </div>
                        </td>
                        <td style={{ verticalAlign: 'top', background: isCylinder ? '#f0f9ff' : '#fafafa', padding: '8px' }}>
                          {isCylinder ? (
                            <div style={{ padding: '2px 0' }}>
                              <label style={{ fontSize: '0.72rem', fontWeight: '800', color: '#0284c7', display: 'block', marginBottom: '4px' }}>
                                Cylinder Description / Specs *
                              </label>
                              <textarea 
                                className="form-control" 
                                rows={3}
                                style={{ padding: '8px 10px', fontSize: '0.82rem', fontWeight: '600', background: '#ffffff', borderColor: '#38bdf8', minHeight: '75px', resize: 'vertical', lineHeight: '1.4' }}
                                placeholder={"e.g. 8 Color Engraved Cylinder Set\nCircumference: 420mm\nWidth: 1050mm"}
                                value={it.description !== undefined ? it.description : (it.structure && !it.structure.includes('µ') ? it.structure : '')} 
                                onChange={e => {
                                  const updated = [...items];
                                  updated[idx].description = e.target.value;
                                  updated[idx].structure = e.target.value;
                                  setItems(updated);
                                }} 
                                required={isCylinder}
                              />
                              <div style={{ fontSize: '0.7rem', color: '#0284c7', marginTop: '4px', fontStyle: 'italic', fontWeight: '600' }}>
                                ℹ️ Film Structure N/A for Rotogravure Cylinder
                              </div>
                            </div>
                          ) : (
                            /* Film Layers Builder */
                            <>
                              {currentLayers.map((layer, lIdx) => (
                                <div key={layer.id || lIdx} style={{ display: 'flex', gap: '4px', alignItems: 'center', marginBottom: '4px' }}>
                                  <span style={{ fontSize: '0.7rem', color: '#64748b', fontWeight: 'bold', width: '22px', flexShrink: 0 }}>
                                    L{lIdx + 1}:
                                  </span>
                                  {/* Film Type Dropdown */}
                                  <SearchableSelect 
                                    className="form-control" 
                                    style={{ flex: 2, minWidth: 0 }}
                                    triggerStyle={{ padding: '2px 4px', fontSize: '0.78rem', fontWeight: '700', minHeight: '30px' }}
                                    value={layer.filmType || 'PET'}
                                    onChange={e => {
                                      const updated = [...items];
                                      if (!updated[idx].layers) updated[idx].layers = [...currentLayers];
                                      updated[idx].layers[lIdx].filmType = e.target.value;
                                      updated[idx].structure = getStructureString(updated[idx]);
                                      setItems(updated);
                                    }}
                                  >
                                    {STANDARD_FILM_TYPES.map(f => (
                                      <option key={f} value={f}>{f}</option>
                                    ))}
                                  </SearchableSelect>

                                  {/* Micron Field */}
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '2px', flex: 1, minWidth: 0 }}>
                                    <input 
                                      type="number" 
                                      step="any"
                                      className="form-control" 
                                      style={{ padding: '2px 4px', fontSize: '0.78rem', textAlign: 'center', fontWeight: '700' }}
                                      placeholder="Micron"
                                      value={layer.micron || ''}
                                      onChange={e => {
                                        const updated = [...items];
                                        if (!updated[idx].layers) updated[idx].layers = [...currentLayers];
                                        updated[idx].layers[lIdx].micron = e.target.value;
                                        updated[idx].structure = getStructureString(updated[idx]);
                                        setItems(updated);
                                      }}
                                    />
                                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 'bold', flexShrink: 0 }}>µ</span>
                                  </div>

                                  {/* Remove Layer Icon */}
                                  {currentLayers.length > 1 && (
                                    <button 
                                      type="button" 
                                      style={{ border: 'none', background: 'none', color: '#ef4444', cursor: 'pointer', padding: '0 2px', flexShrink: 0 }}
                                      onClick={() => {
                                        const updated = [...items];
                                        updated[idx].layers = currentLayers.filter((_, i) => i !== lIdx);
                                        updated[idx].structure = getStructureString(updated[idx]);
                                        setItems(updated);
                                      }}
                                      title="Remove Layer"
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  )}
                                </div>
                              ))}

                              {/* Add Layer & Computed Structure Summary */}
                              <div style={{ marginTop: '4px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                <button 
                                  type="button" 
                                  style={{ background: 'none', border: '1px dashed #cbd5e1', borderRadius: '4px', padding: '2px 6px', fontSize: '0.72rem', color: '#0284c7', cursor: 'pointer', fontWeight: 'bold' }}
                                  onClick={() => {
                                    const updated = [...items];
                                    const nextFilm = currentLayers.length === 1 ? 'METPET' : 'Natural GP LD';
                                    const nextMicron = currentLayers.length === 1 ? 12 : 35;
                                    updated[idx].layers = [...currentLayers, { id: Date.now(), filmType: nextFilm, micron: nextMicron }];
                                    updated[idx].structure = getStructureString(updated[idx]);
                                    setItems(updated);
                                  }}
                                >
                                  + Add Layer
                                </button>
                                <div style={{ fontSize: '0.72rem', fontWeight: '800', color: '#047857' }}>
                                  {getStructureString(it) || 'PET 12µ / LD 40µ'}
                                </div>
                              </div>
                            </>
                          )}
                        </td>
                        <td style={{ verticalAlign: 'top', padding: '8px' }}>
                          <SearchableSelect 
                            className="form-control" 
                            triggerStyle={{ padding: '4px 6px', fontSize: '0.8rem', fontWeight: '700', minHeight: '32px' }}
                            value={it.materialFormat || 'Roll Form'} 
                            onChange={e => {
                              const updated = [...items];
                              const newFmt = e.target.value;
                              updated[idx].materialFormat = newFmt;
                              if (newFmt === 'Rotogravure Cylinder') {
                                if (!updated[idx].description) {
                                  updated[idx].description = updated[idx].jobTitle ? `${updated[idx].jobTitle} - Cylinder Set` : 'Rotogravure Cylinder Set';
                                }
                                updated[idx].structure = updated[idx].description;
                              } else {
                                updated[idx].structure = getStructureString(updated[idx]);
                              }
                              setItems(updated);
                            }}
                          >
                            {MATERIAL_FORMATS.map(fmt => (
                              <option key={fmt} value={fmt}>{fmt}</option>
                            ))}
                          </SearchableSelect>
                        </td>
                        <td style={{ verticalAlign: 'top', padding: '8px' }}>
                          <input 
                            type="number" 
                            step="any"
                            className="form-control" 
                            style={{ padding: '4px 6px', fontSize: '0.85rem', fontWeight: '800' }}
                            value={it.quantity} 
                            onChange={e => {
                              const updated = [...items];
                              updated[idx].quantity = e.target.value;
                              setItems(updated);
                            }} 
                            required 
                          />
                        </td>
                        <td style={{ verticalAlign: 'top', padding: '8px' }}>
                          <SearchableSelect 
                            className="form-control" 
                            triggerStyle={{ padding: '4px 6px', fontSize: '0.8rem', minHeight: '32px' }}
                            value={it.uom} 
                            onChange={e => {
                              const updated = [...items];
                              updated[idx].uom = e.target.value;
                              setItems(updated);
                            }}
                          >
                            <option value="Kg">Kg</option>
                            <option value="Pcs">Pcs</option>
                            <option value="Thousand Pouches">Thousand Pouches</option>
                            <option value="Sets">Sets</option>
                            <option value="Rolls">Rolls</option>
                          </SearchableSelect>
                        </td>
                        <td style={{ verticalAlign: 'top', padding: '8px' }}>
                          <input 
                            type="number" 
                            step="any"
                            className="form-control" 
                            style={{ padding: '4px 6px', fontSize: '0.85rem', fontWeight: '800' }}
                            value={it.ratePerUom} 
                            onChange={e => {
                              const updated = [...items];
                              updated[idx].ratePerUom = e.target.value;
                              setItems(updated);
                            }} 
                            required 
                          />
                        </td>
                        <td style={{ verticalAlign: 'top', padding: '12px 8px', fontWeight: '800', color: 'var(--primary-brand)', fontSize: '0.85rem' }}>
                          ₹ {(Math.round(total || 0)).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </td>
                        <td style={{ verticalAlign: 'top', padding: '8px', textAlign: 'center' }}>
                          {items.length > 1 && (
                            <button 
                              type="button" 
                              className="btn-secondary" 
                              style={{ padding: '4px 6px', color: '#dc2626', borderColor: '#fca5a5' }}
                              onClick={() => setItems(items.filter((_, i) => i !== idx))}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Terms & Conditions Template Selection Section (MANDATORY) */}
          <div style={{ background: '#f8fafc', padding: '18px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '20px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '8px' }}>
              <div>
                <h4 style={{ fontSize: '0.95rem', fontWeight: '800', color: 'var(--text-primary)', margin: 0, display: 'flex', alignItems: 'center', gap: '8px' }}>
                  📜 Terms & Conditions Template <span style={{ color: '#dc2626', fontWeight: '900' }}>* (Mandatory Selection)</span>
                </h4>
                <p style={{ fontSize: '0.78rem', color: 'var(--text-secondary)', margin: '2px 0 0 0' }}>
                  Select a pre-approved commercial terms template or customize clauses for this quotation before saving.
                </p>
              </div>
              <span className="badge" style={{ background: termsList.length > 0 ? '#dcfce7' : '#fee2e2', color: termsList.length > 0 ? '#15803d' : '#dc2626', fontWeight: '700', border: termsList.length > 0 ? '1px solid #86efac' : '1px solid #fca5a5' }}>
                {termsList.length > 0 ? `✓ ${termsList.length} Clauses Active` : '⚠️ Mandatory Selection Required'}
              </span>
            </div>

            <div className="form-group" style={{ marginBottom: '14px' }}>
              <label className="form-label" style={{ fontWeight: '700' }}>Choose Terms Template *</label>
              <SearchableSelect 
                className="form-control" 
                triggerStyle={{ fontWeight: '700', color: '#1e293b', background: '#ffffff', border: '1px solid #94a3b8' }}
                value={selectedTermsTemplateKey}
                onChange={e => handleApplyTermsTemplate(e.target.value)}
                required
              >
                {Object.values(QUOTATION_TERMS_TEMPLATES).map(tmpl => (
                  <option key={tmpl.key} value={tmpl.key}>{tmpl.name}</option>
                ))}
                <option value="CUSTOM">Custom Selected Terms & Conditions</option>
              </SearchableSelect>
            </div>

            {/* Selected Terms Bullet List Preview & Management */}
            <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '6px', padding: '14px' }}>
              <div style={{ fontSize: '0.8rem', fontWeight: '700', color: '#475569', marginBottom: '8px', textTransform: 'uppercase', letterSpacing: '0.5px' }}>
                Active Terms Bullets ({termsList.length}):
              </div>

              {termsList.length === 0 ? (
                <div style={{ padding: '12px', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', color: '#dc2626', fontSize: '0.82rem', fontWeight: '700', textAlign: 'center' }}>
                  ⚠️ No Terms & Conditions selected! Please choose a template above or add custom clauses.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {termsList.map((term, idx) => (
                    <div key={idx} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', background: '#f8fafc', padding: '8px 12px', borderRadius: '6px', border: '1px solid #e2e8f0', fontSize: '0.82rem' }}>
                      <span style={{ fontWeight: '600', color: '#1e293b' }}>{term}</span>
                      <button 
                        type="button"
                        style={{ background: 'none', border: 'none', color: '#ef4444', cursor: 'pointer', padding: '2px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                        onClick={() => handleRemoveTerm(idx)}
                        title="Remove this clause"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))}
                </div>
              )}

              {/* Add Custom Clause Bullet */}
              <div style={{ display: 'flex', gap: '8px', marginTop: '12px', flexWrap: 'wrap' }}>
                <input 
                  type="text" 
                  className="form-control"
                  style={{ fontSize: '0.82rem', flex: '1 1 200px', minWidth: 0 }}
                  placeholder="Type additional custom term/clause bullet here..."
                  value={customTermInput}
                  onChange={e => setCustomTermInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleAddCustomTerm(); } }}
                />
                <button 
                  type="button"
                  className="btn-secondary"
                  style={{ whiteSpace: 'nowrap', fontSize: '0.78rem', padding: '6px 14px', fontWeight: '700', flex: '0 0 auto' }}
                  onClick={handleAddCustomTerm}
                >
                  <Plus size={14} /> Add Bullet
                </button>
              </div>
            </div>
          </div>

          {/* Commercial Terms & Conditions Input Section */}
          <div style={{ background: '#f8fafc', padding: '18px', borderRadius: '8px', border: '1px solid #e2e8f0', marginBottom: '20px' }}>
            <h4 style={{ fontSize: '0.95rem', fontWeight: '800', color: 'var(--text-primary)', marginBottom: '14px' }}>
              💳 Commercial & Logistics Terms
            </h4>

            <div className="form-grid-2">
              <div>
                <label className="form-label">Payment Terms *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={paymentTerms} 
                  onChange={e => setPaymentTerms(e.target.value)} 
                  required 
                />
              </div>

              <div>
                <label className="form-label">Cylinder Terms & Conditions *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={cylinderTerms} 
                  onChange={e => setCylinderTerms(e.target.value)} 
                  required 
                />
              </div>

              <div className="form-group-full">
                <label className="form-label">Transportation & Freight Terms *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={transportTerms} 
                  onChange={e => setTransportTerms(e.target.value)} 
                  required 
                />
              </div>

              <div className="form-group-full">
                <label className="form-label">Special Comments / Notes for Client</label>
                <textarea 
                  className="form-control" 
                  rows="2" 
                  value={comments} 
                  onChange={e => setComments(e.target.value)} 
                />
              </div>
            </div>
          </div>

          {/* Submit Actions */}
          <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
            <button type="button" className="btn-secondary" onClick={() => chooseSalesTab('list')}>Cancel</button>
            <button type="submit" className="btn-primary" style={{ background: 'linear-gradient(135deg, #0284c7 0%, #0369a1 100%)', padding: '10px 24px', fontWeight: '800' }}>
              <FileText size={18} /> Save Sales Quotation & Generate PDF
            </button>
          </div>
        </form>
      )}

      {/* OVERLAY: SALES QUOTATION PDF PREVIEW MODAL */}
      {activeQuotationForPDF && (
        <SalesQuotationPDF 
          quotationData={activeQuotationForPDF} 
          onClose={() => setActiveQuotationForPDF(null)} 
        />
      )}

      {/* OVERLAY: CONVERT TO OCN & PRE-COSTING CONFIRMATION MODAL */}
      {ocnConvertModalQtn && (
        <div className="modal-overlay" style={{ zIndex: 1100 }}>
          <div className="modal-content" style={{ width: '92vw', maxWidth: '1100px', maxHeight: '92vh', overflowY: 'auto', padding: '24px' }}>
            {/* Modal Header */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #e2e8f0', paddingBottom: '14px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ width: '40px', height: '40px', borderRadius: '10px', background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#047857', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <ShoppingBag size={22} />
                </div>
                <div>
                  <h3 style={{ fontSize: '1.2rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                    Convert Quotation to OCN & Pre-Costing Job Punching
                  </h3>
                  <span style={{ fontSize: '0.82rem', color: '#64748b' }}>
                    Quotation Ref: <strong>{ocnConvertModalQtn.quotationNo}</strong> | Client: <strong>{ocnConvertModalQtn.clientName}</strong> | One OCN number is issued for each job when you confirm.
                  </span>
                </div>
              </div>
              <button 
                type="button" 
                className="btn-secondary" 
                style={{ padding: '6px 12px', border: 'none', background: '#f1f5f9', borderRadius: '8px', cursor: 'pointer' }}
                onClick={() => setOcnConvertModalQtn(null)}
              >
                <X size={18} />
              </button>
            </div>

            {/* Confirmation Form for Each Job Item */}
            {ocnConvertFormData.map((item, itemIdx) => {
              const calc = !item.isCylinderOrder ? calculateJobRawMaterials({
                jobName: item.jobTitle,
                printWidthMm: parseFloat(item.printWidthMm) || 1000,
                repeatLengthMm: parseFloat(item.repeatLengthMm) || 400,
                orderQtyKg: parseFloat(item.quantityKg) || 1000,
                orderType: String(item.materialFormat || '').toLowerCase().includes('pouch') ? 'Pouching' : 'Reel',
                inkGsm: parseFloat(item.inkGsm) || 1.5,
                adhesiveGsm: parseFloat(item.adhesiveGsm) || 1.5,
                layers: (item.layers || []).map(l => ({
                  ...l,
                  pricePerKg: parseFloat(l.ratePerKg) || DEFAULT_DAILY_RATES[l.filmType] || 125
                })),
                inkPrice: parseFloat(item.inkPrice) || 220,
                adhesivePrice: parseFloat(item.adhesivePrice) || 240,
                conversionChargesPerKg: parseFloat(item.conversionCharges) || 0,
                fixedProfitPerKg: parseFloat(item.fixedProfit) || 0
              }) : null;
              const shownConversion = parseFloat(item.conversionCharges) || 0;
              const shownProfit = parseFloat(item.fixedProfit) || 0;
              const shownMinSelling = calc
                ? (calc.minSellingPricePerKg || 0)
                : parseFloat((shownConversion + shownProfit).toFixed(2));

              const totalSellingVal = Math.round((parseFloat(item.quantityKg) || 0) * (parseFloat(item.ratePerUom) || 0));
              const totalMatCost = Math.round(calc ? (calc.totalCost || calc.totalRawMaterialCost || (calc.summary && calc.summary.totalRawMaterialCost) || 0) : 0);
              const grossMargin = totalSellingVal - totalMatCost;
              const marginPct = totalSellingVal > 0 ? ((grossMargin / totalSellingVal) * 100).toFixed(1) : 0;
              const matCostPerKgVal = calc ? (parseFloat(calc.costPerKg) || parseFloat(calc.summary && calc.summary.costPerKg) || ((parseFloat(item.quantityKg) || 0) > 0 ? totalMatCost / parseFloat(item.quantityKg) : 0)) : 0;

              return (
                <div key={itemIdx} style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '18px', marginBottom: '20px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px', borderBottom: '1px solid #e2e8f0', paddingBottom: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                      <span style={{ background: '#0284c7', color: '#ffffff', fontSize: '0.78rem', fontWeight: '800', padding: '2px 8px', borderRadius: '4px' }}>
                        JOB #{itemIdx + 1}
                      </span>
                      <strong style={{ fontSize: '1rem', color: '#0f172a' }}>{item.jobTitle}</strong>
                    </div>
                    <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>
                      Format: <strong style={{ color: '#0f172a' }}>{item.materialFormat}</strong>
                    </span>
                  </div>

                  {/* Form Fields Grid */}
                  <div className="form-grid-3" style={{ gap: '14px', marginBottom: '16px' }}>
                    <div>
                      <label className="form-label">Job Title / Product Name *</label>
                      <input 
                        type="text" 
                        className="form-control" 
                        value={item.jobTitle} 
                        onChange={e => handleUpdateOcnItemField(itemIdx, 'jobTitle', e.target.value)} 
                      />
                    </div>

                    <div>
                      <label className="form-label">Film Width (mm) *</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <input 
                          type="number" 
                          className="form-control" 
                          style={{ fontWeight: '700', color: '#0284c7' }}
                          value={item.printWidthMm} 
                          onChange={e => handleUpdateOcnItemField(itemIdx, 'printWidthMm', e.target.value)} 
                        />
                        <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>mm</span>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Repeat Length / Size (mm)</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <input 
                          type="number" 
                          className="form-control" 
                          value={item.repeatLengthMm} 
                          onChange={e => handleUpdateOcnItemField(itemIdx, 'repeatLengthMm', e.target.value)} 
                        />
                        <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>mm</span>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Order Quantity (Kg) *</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <input 
                          type="number" 
                          className="form-control" 
                          style={{ fontWeight: '700' }}
                          value={item.quantityKg} 
                          onChange={e => handleUpdateOcnItemField(itemIdx, 'quantityKg', e.target.value)} 
                        />
                        <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>kg</span>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Packaging Form *</label>
                      <SearchableSelect 
                        className="form-control" 
                        value={item.materialFormat} 
                        onChange={e => handleUpdateOcnItemField(itemIdx, 'materialFormat', e.target.value)}
                      >
                        <option value="Roll Form">Roll Form (Reel)</option>
                        <option value="Standup Zipper Pouch Form">Standup Zipper Pouch Form</option>
                        <option value="Center Seal Pouch Form">Center Seal Pouch Form</option>
                        <option value="Side Seal Pouch Form">Side Seal Pouch Form</option>
                        <option value="Quad Seal Pouch Form">Quad Seal Pouch Form</option>
                        <option value="Rotogravure Cylinder">Rotogravure Cylinder</option>
                      </SearchableSelect>
                    </div>

                    <div>
                      <label className="form-label">Target Delivery Date *</label>
                      <input 
                        type="date" 
                        className="form-control" 
                        style={{ fontWeight: '700' }}
                        value={item.targetDeliveryDate} 
                        onChange={e => handleUpdateOcnItemField(itemIdx, 'targetDeliveryDate', e.target.value)} 
                      />
                    </div>

                    <div>
                      <label className="form-label">Quoted Selling Rate (₹/kg) *</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: '700', color: '#047857' }}>₹</span>
                        <input 
                          type="number" 
                          className="form-control" 
                          style={{ fontWeight: '700', color: '#047857' }}
                          value={item.ratePerUom} 
                          onChange={e => handleUpdateOcnItemField(itemIdx, 'ratePerUom', e.target.value)} 
                        />
                        <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>/kg</span>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Conversion Charges / kg</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: '700', color: '#1e40af' }}>₹</span>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          className="form-control"
                          data-testid={`ocn-conversion-charges-${itemIdx}`}
                          title="Conversion charges per kg for this job (default from Settings)"
                          style={{ fontWeight: '800', color: '#1e40af', textAlign: 'right' }}
                          value={item.conversionCharges !== undefined ? item.conversionCharges : ''}
                          onChange={e => handleUpdateOcnItemField(itemIdx, 'conversionCharges', e.target.value === '' ? '' : (parseFloat(e.target.value) || 0))}
                        />
                        <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>/kg</span>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Fixed Profit / kg</label>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <span style={{ fontSize: '0.85rem', fontWeight: '700', color: '#047857' }}>₹</span>
                        <input
                          type="number"
                          step="0.5"
                          min="0"
                          className="form-control"
                          data-testid={`ocn-fixed-profit-${itemIdx}`}
                          title="Fixed profit per kg for this job (default from Settings)"
                          style={{ fontWeight: '800', color: '#047857', textAlign: 'right' }}
                          value={item.fixedProfit !== undefined ? item.fixedProfit : ''}
                          onChange={e => handleUpdateOcnItemField(itemIdx, 'fixedProfit', e.target.value === '' ? '' : (parseFloat(e.target.value) || 0))}
                        />
                        <span style={{ fontSize: '0.8rem', color: '#64748b', fontWeight: '600' }}>/kg</span>
                      </div>
                    </div>

                    <div>
                      <label className="form-label">Minimum Selling Price / kg</label>
                      <div
                        data-testid={`ocn-min-selling-price-${itemIdx}`}
                        style={{ background: '#ecfdf5', border: '2px solid #059669', borderRadius: '8px', padding: '8px 10px' }}
                      >
                        <div style={{ fontSize: '0.72rem', color: '#047857', fontWeight: '600' }}>
                          ₹{calc?.summary?.costPerKg || 0} (RM) + ₹{shownConversion} (Conv) + ₹{shownProfit} (Profit)
                        </div>
                        <strong style={{ fontSize: '1.15rem', color: '#047857' }}>₹{shownMinSelling} / kg</strong>
                      </div>
                    </div>

                    <div className="form-group-full">
                      <label className="form-label">Film Structure (Pre-filled as per Quote)</label>
                      <input 
                        type="text" 
                        className="form-control" 
                        style={{ fontWeight: '700', background: '#ffffff' }}
                        value={item.structure} 
                        onChange={e => handleUpdateOcnItemField(itemIdx, 'structure', e.target.value)} 
                      />
                    </div>

                    <div className="form-group-full" style={{ marginTop: '10px' }}>
                      <label className="form-label" style={{ fontWeight: '700', color: '#0f172a' }}>Comments for the Order (Production / Special Instructions)</label>
                      <textarea 
                        className="form-control" 
                        rows="2"
                        style={{ padding: '8px 12px', fontSize: '0.85rem' }}
                        value={item.orderComments || ''} 
                        onChange={e => handleUpdateOcnItemField(itemIdx, 'orderComments', e.target.value)} 
                        placeholder="Enter any order comments or special instructions for production..."
                      />
                    </div>
                  </div>

                  {/* Non-cylinder orders: Pre-Costing Raw Material Rates & Breakdown */}
                  {!item.isCylinderOrder && (
                    <div style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '14px', marginBottom: '14px' }}>
                      <h4 style={{ fontSize: '0.85rem', fontWeight: '800', color: '#0f172a', textTransform: 'uppercase', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Layers size={15} style={{ color: '#0284c7' }} /> Pre-Costing Raw Material Daily Rates (₹/kg) & Structure Layers
                      </h4>

                      <div style={{ overflowX: 'auto', marginBottom: '10px' }}>
                        <table className="data-table" style={{ fontSize: '0.8rem' }}>
                          <thead>
                            <tr style={{ background: '#f1f5f9' }}>
                              <th style={{ width: '60px' }}>Layer</th>
                              <th>Film Grade / Type</th>
                              <th>Micron (µ)</th>
                              <th>Slit Width (mm)</th>
                              <th>Raw Material Rate (₹/kg) *</th>
                              <th>Action</th>
                            </tr>
                          </thead>
                          <tbody>
                            {item.layers.map((l, lIdx) => (
                              <tr key={lIdx}>
                                <td style={{ fontWeight: '700', textAlign: 'center' }}>L{lIdx + 1}</td>
                                <td>
                                  <SearchableSelect 
                                    className="form-control" 
                                    triggerStyle={{ padding: '2px 6px', fontSize: '0.78rem', minHeight: '30px' }}
                                    value={l.filmType} 
                                    onChange={e => handleUpdateOcnLayerField(itemIdx, lIdx, 'filmType', e.target.value)}
                                  >
                                    {Object.keys(DEFAULT_DAILY_RATES).map(ft => (
                                      <option key={ft} value={ft}>{ft}</option>
                                    ))}
                                  </SearchableSelect>
                                </td>
                                <td>
                                  <input 
                                    type="number" 
                                    className="form-control" 
                                    style={{ width: '70px', padding: '2px 6px', textAlign: 'center', fontWeight: '700' }}
                                    value={l.micron} 
                                    onChange={e => handleUpdateOcnLayerField(itemIdx, lIdx, 'micron', e.target.value)}
                                  />
                                </td>
                                <td style={{ fontWeight: '600' }}>
                                  {getFilmSlitWidth(l.filmType, item.printWidthMm)} mm
                                </td>
                                <td>
                                  <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                                    <span style={{ fontSize: '0.78rem', fontWeight: '700', color: '#0284c7' }}>₹</span>
                                    <input 
                                      type="number" 
                                      className="form-control" 
                                      style={{ width: '90px', padding: '2px 6px', fontWeight: '700', color: '#0284c7', textAlign: 'right' }}
                                      value={l.ratePerKg} 
                                      onChange={e => handleUpdateOcnLayerField(itemIdx, lIdx, 'ratePerKg', e.target.value)}
                                    />
                                    <span style={{ fontSize: '0.75rem', color: '#64748b' }}>/kg</span>
                                  </div>
                                </td>
                                <td>
                                  {(item.layers || []).length > 1 && (
                                    <button 
                                      type="button" 
                                      className="btn-secondary" 
                                      style={{ padding: '2px 6px', color: '#dc2626' }}
                                      onClick={() => handleRemoveOcnLayer(itemIdx, lIdx)}
                                    >
                                      <Trash2 size={12} />
                                    </button>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>

                      <button 
                        type="button" 
                        className="btn-secondary" 
                        style={{ fontSize: '0.75rem', padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: '4px', marginBottom: '12px' }}
                        onClick={() => handleAddOcnLayer(itemIdx)}
                      >
                        <Plus size={13} /> Add Film Structure Layer
                      </button>

                      {/* Inks & Adhesive Pre-Costing Rates & GSM Specs */}
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '12px', background: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '2px' }}>
                            Dry Ink GSM (g/m²)
                          </label>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <input 
                              type="number" 
                              step="0.1"
                              className="form-control" 
                              style={{ padding: '3px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                              value={item.inkGsm} 
                              onChange={e => handleUpdateOcnItemField(itemIdx, 'inkGsm', e.target.value)} 
                            />
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>g/m²</span>
                          </div>
                        </div>

                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '2px' }}>
                            Liquid Ink Rate (₹/kg)
                          </label>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <span style={{ fontSize: '0.8rem', fontWeight: '700', color: '#0284c7' }}>₹</span>
                            <input 
                              type="number" 
                              className="form-control" 
                              style={{ padding: '3px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                              value={item.inkPrice} 
                              onChange={e => handleUpdateOcnItemField(itemIdx, 'inkPrice', e.target.value)} 
                            />
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>/kg</span>
                          </div>
                        </div>

                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '2px' }}>
                            Adhesive Coat GSM (g/m²)
                          </label>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <input 
                              type="number" 
                              step="0.1"
                              className="form-control" 
                              style={{ padding: '3px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                              value={item.adhesiveGsm} 
                              onChange={e => handleUpdateOcnItemField(itemIdx, 'adhesiveGsm', e.target.value)} 
                            />
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>g/m²</span>
                          </div>
                        </div>

                        <div>
                          <label style={{ fontSize: '0.75rem', fontWeight: '700', color: '#475569', display: 'block', marginBottom: '2px' }}>
                            Solvent-less Adhesive Rate (₹/kg)
                          </label>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '3px' }}>
                            <span style={{ fontSize: '0.8rem', fontWeight: '700', color: '#0284c7' }}>₹</span>
                            <input 
                              type="number" 
                              className="form-control" 
                              style={{ padding: '3px 6px', fontSize: '0.8rem', fontWeight: '700' }}
                              value={item.adhesivePrice} 
                              onChange={e => handleUpdateOcnItemField(itemIdx, 'adhesivePrice', e.target.value)} 
                            />
                            <span style={{ fontSize: '0.74rem', color: '#64748b' }}>/kg</span>
                          </div>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Pre-Costing Summary Card */}
                  {!item.isCylinderOrder && calc && (
                    <div style={{ background: 'linear-gradient(135deg, #f0fdf4 0%, #ecfdf5 100%)', border: '1px solid #a7f3d0', borderRadius: '10px', padding: '14px' }}>
                      <h4 style={{ fontSize: '0.85rem', fontWeight: '800', color: '#047857', textTransform: 'uppercase', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <TrendingUp size={15} /> Pre-Costing & Profitability Summary
                      </h4>
                      
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: '10px' }}>
                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#065f46', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Total Selling Value</span>
                          <strong style={{ fontSize: '1rem', color: '#047857' }}>₹ {(totalSellingVal || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#065f46', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Raw Material Cost</span>
                          <strong style={{ fontSize: '1rem', color: '#b91c1c' }}>₹ {(totalMatCost || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#065f46', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Gross Pre-Cost Margin</span>
                          <strong style={{ fontSize: '1rem', color: (grossMargin || 0) >= 0 ? '#047857' : '#dc2626' }}>
                            ₹ {(grossMargin || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ({marginPct}%)
                          </strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#065f46', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Material Cost / Kg</span>
                          <strong style={{ fontSize: '0.92rem', color: '#0f172a' }}>
                            ₹ {matCostPerKgVal.toFixed(2)} / kg
                          </strong>
                        </div>

                        <div>
                          <span style={{ fontSize: '0.72rem', color: '#065f46', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Applied Wastage Rule</span>
                          <span className="badge badge-warning" style={{ fontSize: '0.85rem', fontWeight: '800', marginTop: '2px', display: 'inline-block' }}>
                            {calc.wastagePct}% (Auto Tier)
                          </span>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Modal Actions */}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '10px', paddingTop: '14px', borderTop: '1px solid #e2e8f0' }}>
              <button 
                type="button" 
                className="btn-secondary" 
                style={{ padding: '8px 18px', fontWeight: '600', cursor: 'pointer' }}
                onClick={() => setOcnConvertModalQtn(null)}
              >
                Cancel
              </button>

              <button 
                type="button" 
                className="btn-primary" 
                style={{ padding: '10px 24px', fontWeight: '800', background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                onClick={handleConfirmAndPunchOCN}
                disabled={ocnConvertSaving}
              >
                <CheckCircle2 size={18} /> {ocnConvertSaving ? 'Saving order and OCN…' : 'Confirm Specs & Punch Order to OCN'}
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
