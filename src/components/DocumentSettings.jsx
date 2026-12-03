import React, { useState, useEffect } from 'react';
import { 
  FileText, 
  PenTool, 
  Upload, 
  Trash2, 
  Check, 
  Settings, 
  Hash, 
  Image as ImageIcon,
  CheckCircle2,
  RefreshCw,
  Plus,
  ListOrdered,
  Printer,
  Cpu,
  X,
  Edit3,
  Mail,
  Send,
  Palette,
  Eye,
  Sliders,
  Shield,
  Code,
  Sparkles,
  Server,
  Globe,
  Key,
  AlertCircle,
  Clock,
  AlertTriangle,
  Warehouse,
  Layers,
  Search,
  Filter,
  Building2,
  Package,
  Database
} from 'lucide-react';
import { emailSampleActors } from '../utils/recordedPerson';
import { 
  getCompanyLogo,
  saveCompanyLogo,
  clearCompanyLogo,
  getAuthorisedSignature, 
  saveAuthorisedSignature, 
  clearAuthorisedSignature, 
  getDocumentPrefixes, 
  saveDocumentPrefixes,
  generateDocRefNumber,
  DEFAULT_PREFIXES,
  getDocumentTerms,
  saveDocumentTerms,
  DEFAULT_DOCUMENT_TERMS,
  getProcessingRates,
  saveProcessingRates,
  DEFAULT_RATES,
  getCoaSignatories,
  saveCoaSignatories,
  DEFAULT_COA_SIGNATORIES,
  getEmailSettings,
  saveEmailSettings,
  DEFAULT_EMAIL_SETTINGS,
  getEmailTemplates,
  saveEmailTemplates,
  resetEmailTemplates,
  DEFAULT_EMAIL_TEMPLATES,
  interpolateTemplate,
  getInventoryAgeingSettings,
  saveInventoryAgeingSettings,
  DEFAULT_AGEING_SETTINGS,
  getFilmSubstrates,
  saveFilmSubstrates,
  loadFilmSubstratesFromSupabase,
  DEFAULT_FILM_SUBSTRATES,
  getStorageBays,
  saveStorageBays,
  loadStorageBaysFromSupabase,
  DEFAULT_STORAGE_BAYS,
  getMaterialCostSettings,
  saveMaterialCostSettings,
  fetchMaterialCostSettingsFromSupabase,
  DEFAULT_MATERIAL_COST_SETTINGS,
  saveCompanyProfile
} from '../services/settingsService';
import { SEED_COMPANY_PROFILE, readStoredCompanyProfile, REQUIRED_COMPANY_FIELDS } from '../services/companyProfile';
import { sendERPEmailNotification, buildEmailTemplate } from '../services/emailService';
import { fetchSystemSetting, saveSystemSetting } from '../services/supabaseDataService';
import SearchableSelect from './SearchableSelect';
import { pushSlugState } from '../utils/slugRouter';
import { canSeePackingGainLoss } from '../utils/dispatchPacking';
import { DispatchGainLossSettings } from './PackingGainLossReport';
import { isAdminRole } from '../utils/orderAutoClose';
import {
  DEFAULT_PRINTING_LEAD_DAYS,
  PRINTING_LEAD_DAYS_SETTING,
  normalizePrintingLeadDays,
} from '../utils/orderDeadlineReminder';
import PrintingShiftSettings from './PrintingShiftSettings';
import {
  DEFAULT_EXTRA_PRINT_PERCENT,
  EXTRA_PRINT_PERCENT_SETTING,
  normalizeExtraPrintPercent,
} from '../utils/extraPrintRule';
import {
  DEFAULT_STOCK_RESERVATION_ENABLED,
  STOCK_RESERVATION_SETTING,
  normalizeStockReservationEnabled,
} from '../utils/stockReservation';
import WastageAllowancesSettings from './WastageAllowancesSettings';
import {
  DEFAULT_WASTAGE_ALLOWANCES,
  canSeeWastageAllowances,
} from '../utils/wastageAllowances';
import {
  DEFAULT_LAMINATION_ADHESIVE_SETTINGS,
  DEFAULT_METERS_VARIANCE_TOLERANCE_PCT,
  LAMINATION_ADHESIVE_SETTING_KEY,
  METERS_VARIANCE_TOLERANCE_SETTING_KEY,
  normalizeLaminationAdhesiveSettings,
  normalizeMetersVarianceTolerance,
} from '../services/postLaminationConsumption';

export default function DocumentSettings({
  machines = [],
  onSaveMachine,
  onUpdateMachine,
  onDeleteMachine,
  urlParams = {},
  currentUser = null,
  printingLeadDays = DEFAULT_PRINTING_LEAD_DAYS,
  onSavePrintingLeadDays,
  extraPrintPercent = DEFAULT_EXTRA_PRINT_PERCENT,
  onSaveExtraPrintPercent,
  stockReservationEnabled = DEFAULT_STOCK_RESERVATION_ENABLED,
  onSaveStockReservation,
  wastageAllowances = DEFAULT_WASTAGE_ALLOWANCES,
  onSaveWastageAllowances,
  metersVarianceTolerancePct = DEFAULT_METERS_VARIANCE_TOLERANCE_PCT,
  onSaveMetersVarianceTolerance,
  laminationAdhesiveSettings = DEFAULT_LAMINATION_ADHESIVE_SETTINGS,
  onSaveLaminationAdhesiveSettings,
}) {
  // Navigation Sub-tab State
  const [activeTab, setActiveTab] = useState(urlParams?.tab || 'general');
  const [leadDaysInput, setLeadDaysInput] = useState(() => normalizePrintingLeadDays(printingLeadDays));
  const [extraPrintInput, setExtraPrintInput] = useState(() => normalizeExtraPrintPercent(extraPrintPercent));
  const [stockReservationInput, setStockReservationInput] = useState(() => normalizeStockReservationEnabled(stockReservationEnabled));
  const [metersTolInput, setMetersTolInput] = useState(() => normalizeMetersVarianceTolerance(metersVarianceTolerancePct));
  const [gsmTolInput, setGsmTolInput] = useState(() => normalizeLaminationAdhesiveSettings(laminationAdhesiveSettings).gsmVarianceTolerancePct);
  const canEditStockReservation = isAdminRole(currentUser);
  useEffect(() => {
    setLeadDaysInput(normalizePrintingLeadDays(printingLeadDays));
  }, [printingLeadDays]);
  useEffect(() => {
    setExtraPrintInput(normalizeExtraPrintPercent(extraPrintPercent));
  }, [extraPrintPercent]);
  useEffect(() => {
    setStockReservationInput(normalizeStockReservationEnabled(stockReservationEnabled));
  }, [stockReservationEnabled]);
  useEffect(() => {
    setMetersTolInput(normalizeMetersVarianceTolerance(metersVarianceTolerancePct));
  }, [metersVarianceTolerancePct]);
  useEffect(() => {
    setGsmTolInput(normalizeLaminationAdhesiveSettings(laminationAdhesiveSettings).gsmVarianceTolerancePct);
  }, [laminationAdhesiveSettings]);
  useEffect(() => {
    let active = true;
    fetchSystemSetting(PRINTING_LEAD_DAYS_SETTING)
      .then((value) => {
        if (active && value !== null && value !== undefined && value !== '') {
          setLeadDaysInput(normalizePrintingLeadDays(value));
        }
      })
      .catch(() => {});
    fetchSystemSetting(METERS_VARIANCE_TOLERANCE_SETTING_KEY)
      .then((value) => {
        if (active && value !== null && value !== undefined && value !== '') {
          setMetersTolInput(normalizeMetersVarianceTolerance(value));
        }
      })
      .catch(() => {});
    if (isAdminRole(currentUser)) {
      fetchSystemSetting(LAMINATION_ADHESIVE_SETTING_KEY)
        .then((value) => {
          if (active && value) {
            setGsmTolInput(normalizeLaminationAdhesiveSettings(value).gsmVarianceTolerancePct);
          }
        })
        .catch(() => {});
    }
    return () => { active = false; };
  }, [currentUser]);
  useEffect(() => {
    if (urlParams?.tab) setActiveTab(urlParams.tab);
  }, [urlParams?.tab]);
  const chooseSettingsTab = (tab) => {
    setActiveTab(tab);
    pushSlugState('doc_settings', { section: tab });
  };

  // General Settings State
  const [logoImage, setLogoImage] = useState(() => getCompanyLogo());
  const [signatureImage, setSignatureImage] = useState(() => getAuthorisedSignature());
  const [prefixState, setPrefixState] = useState(() => getDocumentPrefixes());
  const [termsState, setTermsState] = useState(() => getDocumentTerms());
  const [ratesState, setRatesState] = useState(() => getProcessingRates());
  const [coaSignatoriesState, setCoaSignatoriesState] = useState(() => getCoaSignatories());

  useEffect(() => {
    let mounted = true;
    const apply = (setter) => (remote) => {
      if (mounted && remote && typeof remote === 'object') setter((prev) => ({ ...prev, ...remote }));
    };
    fetchSystemSetting('doc_prefixes').then(apply(setPrefixState)).catch(() => {});
    fetchSystemSetting('doc_terms').then(apply(setTermsState)).catch(() => {});
    fetchSystemSetting('processing_rates').then(apply(setRatesState)).catch(() => {});
    fetchSystemSetting('coa_signatories').then(apply(setCoaSignatoriesState)).catch(() => {});
    fetchSystemSetting('inventory_ageing_settings').then(apply(setAgeingSettings)).catch(() => {});
    fetchSystemSetting('company_profile').then((remote) => {
      if (mounted && remote && typeof remote === 'object') {
        setCompanyProfile(prev => ({ ...prev, ...remote }));
      }
    }).catch(() => {});
    return () => { mounted = false; };
  }, []);

  // Consumable Material Cost Settings State (Adhesive & Paper Core)
  const [materialCostState, setMaterialCostState] = useState(() => getMaterialCostSettings());
  const [companyProfile, setCompanyProfile] = useState(() => {
    try {
      const stored = readStoredCompanyProfile();
      return stored ? { ...SEED_COMPANY_PROFILE, ...stored } : { ...SEED_COMPANY_PROFILE };
    } catch {
      return { ...SEED_COMPANY_PROFILE };
    }
  });
  const [isSavingMaterialCosts, setIsSavingMaterialCosts] = useState(false);

  useEffect(() => {
    let isMounted = true;
    fetchMaterialCostSettingsFromSupabase().then(remote => {
      if (isMounted && remote) {
        setMaterialCostState(remote);
      }
    }).catch(err => console.warn("Failed loading material costs in DocumentSettings:", err));
    return () => { isMounted = false; };
  }, []);

  // Inventory Ageing Settings State
  const [ageingSettings, setAgeingSettings] = useState(() => getInventoryAgeingSettings());

  // Film Substrates Master State
  const [filmSubstrates, setFilmSubstrates] = useState(() => getFilmSubstrates());

  useEffect(() => {
    let isMounted = true;
    loadFilmSubstratesFromSupabase().then(remote => {
      if (isMounted && remote && Array.isArray(remote) && remote.length > 0) {
        setFilmSubstrates(remote);
      }
    });
    return () => { isMounted = false; };
  }, []);

  // Storage Bays Master State
  const [storageBays, setStorageBays] = useState(() => getStorageBays());
  const [selectedStorageTypeFilter, setSelectedStorageTypeFilter] = useState('all');
  const [baySearchTerm, setBaySearchTerm] = useState('');

  const [isBayModalOpen, setIsBayModalOpen] = useState(false);
  const [editingBay, setEditingBay] = useState(null);
  const [bayName, setBayName] = useState('');
  const [bayCode, setBayCode] = useState('');
  const [bayStorageType, setBayStorageType] = useState('Raw Material Store');
  const [bayZone, setBayZone] = useState('');
  const [bayCapacityKg, setBayCapacityKg] = useState('');
  const [bayStatus, setBayStatus] = useState('Active');
  const [bayDescription, setBayDescription] = useState('');

  useEffect(() => {
    let isMounted = true;
    loadStorageBaysFromSupabase().then(remote => {
      if (isMounted && remote && Array.isArray(remote) && remote.length > 0) {
        setStorageBays(remote);
      }
    });
    return () => { isMounted = false; };
  }, []);

  const handleOpenBayModal = (bay = null) => {
    if (bay) {
      setEditingBay(bay);
      setBayName(bay.name || '');
      setBayCode(bay.code || '');
      setBayStorageType(bay.storageType || 'Raw Material Store');
      setBayZone(bay.zone || '');
      setBayCapacityKg(bay.capacityKg !== undefined ? bay.capacityKg : '');
      setBayStatus(bay.status || 'Active');
      setBayDescription(bay.description || '');
    } else {
      setEditingBay(null);
      setBayName('');
      setBayCode('');
      setBayStorageType('Raw Material Store');
      setBayZone('');
      setBayCapacityKg('');
      setBayStatus('Active');
      setBayDescription('');
    }
    setIsBayModalOpen(true);
  };

  const handleSaveBaySubmit = async (e) => {
    e.preventDefault();
    if (!bayName.trim()) {
      alert("Storage Bay Name is required!");
      return;
    }

    const cleanName = bayName.trim();
    const cleanCode = bayCode.trim() || `BAY-${Date.now().toString().slice(-4)}`;
    const cleanType = bayStorageType || 'Raw Material Store';
    const cleanZone = bayZone.trim();
    const cleanCap = Number(bayCapacityKg) > 0 ? Number(bayCapacityKg) : 0;
    const cleanStatus = bayStatus || 'Active';
    const cleanDesc = bayDescription.trim();

    let updated = [];
    if (editingBay) {
      updated = storageBays.map(b => {
        if (b.id === editingBay.id) {
          return {
            ...b,
            name: cleanName,
            code: cleanCode,
            storageType: cleanType,
            zone: cleanZone,
            capacityKg: cleanCap,
            status: cleanStatus,
            description: cleanDesc
          };
        }
        return b;
      });
    } else {
      const newBay = {
        id: `BAY-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
        name: cleanName,
        code: cleanCode,
        storageType: cleanType,
        zone: cleanZone,
        capacityKg: cleanCap,
        status: cleanStatus,
        description: cleanDesc
      };
      updated = [...storageBays, newBay];
    }

    await persistSetting(() => saveStorageBays(updated), () => {
      setStorageBays(updated);
      setIsBayModalOpen(false);
    });
  };

  const handleDeleteBayItem = async (id, name) => {
    if (!window.confirm(`Are you sure you want to delete Storage Bay "${name}"?`)) return;
    const updated = storageBays.filter(b => b.id !== id);
    await persistSetting(() => saveStorageBays(updated), () => setStorageBays(updated));
  };

  const handleResetBaysToDefault = async () => {
    if (!window.confirm("Reset all Storage Bays to ERP factory defaults? Custom bays will be reset.")) return;
    await persistSetting(() => saveStorageBays(DEFAULT_STORAGE_BAYS), () => setStorageBays(DEFAULT_STORAGE_BAYS));
  };

  const filteredStorageBays = storageBays.filter(bay => {
    const matchType = selectedStorageTypeFilter === 'all' || bay.storageType === selectedStorageTypeFilter;
    const term = baySearchTerm.trim().toLowerCase();
    const matchSearch = !term ||
      (bay.name && bay.name.toLowerCase().includes(term)) ||
      (bay.code && bay.code.toLowerCase().includes(term)) ||
      (bay.zone && bay.zone.toLowerCase().includes(term)) ||
      (bay.storageType && bay.storageType.toLowerCase().includes(term)) ||
      (bay.description && bay.description.toLowerCase().includes(term));

    return matchType && matchSearch;
  });
  const [isSubstrateModalOpen, setIsSubstrateModalOpen] = useState(false);
  const [editingSubstrate, setEditingSubstrate] = useState(null);
  const [subName, setSubName] = useState('');
  const [subDensity, setSubDensity] = useState('');
  const [subCategory, setSubCategory] = useState('Polyester');
  const [subDescription, setSubDescription] = useState('');

  const handleOpenSubstrateModal = (sub = null) => {
    if (sub) {
      setEditingSubstrate(sub);
      setSubName(sub.name || '');
      setSubDensity(sub.density !== undefined ? sub.density : '');
      setSubCategory(sub.category || 'Polyester');
      setSubDescription(sub.description || '');
    } else {
      setEditingSubstrate(null);
      setSubName('');
      setSubDensity('');
      setSubCategory('Polyester');
      setSubDescription('');
    }
    setIsSubstrateModalOpen(true);
  };

  const handleSaveSubstrateSubmit = async (e) => {
    e.preventDefault();
    if (!subName.trim() || !subDensity || parseFloat(subDensity) <= 0) {
      alert("Substrate Name and a valid Density (> 0 g/cm³) are required!");
      return;
    }

    const cleanName = subName.trim();
    const cleanDensity = parseFloat(parseFloat(subDensity).toFixed(4));
    const cleanCat = subCategory.trim() || 'Polyester';
    const cleanDesc = subDescription.trim();

    let updated = [];
    if (editingSubstrate) {
      updated = filmSubstrates.map(s => {
        if (s.id === editingSubstrate.id || (s.name && editingSubstrate?.name && String(s.name).toLowerCase() === String(editingSubstrate.name).toLowerCase())) {
          return {
            ...s,
            name: cleanName,
            density: cleanDensity,
            category: cleanCat,
            description: cleanDesc
          };
        }
        return s;
      });
    } else {
      if (filmSubstrates.some(s => s.name && s.name.toLowerCase() === cleanName.toLowerCase())) {
        alert(`A substrate named "${cleanName}" already exists! Please edit the existing entry.`);
        return;
      }
      const newSub = {
        id: `sub-${Date.now()}-${Math.random().toString(36).substring(2, 5)}`,
        name: cleanName,
        density: cleanDensity,
        category: cleanCat,
        description: cleanDesc
      };
      updated = [...filmSubstrates, newSub];
    }

    await persistSetting(() => saveFilmSubstrates(updated), () => {
      setFilmSubstrates(updated);
      setIsSubstrateModalOpen(false);
    });
  };

  const handleDeleteSubstrateItem = async (id, name) => {
    if (!window.confirm(`Are you sure you want to delete film substrate "${name}"?`)) return;
    const updated = filmSubstrates.filter(s => s.id !== id && s.name !== name);
    await persistSetting(() => saveFilmSubstrates(updated), () => setFilmSubstrates(updated));
  };

  const handleResetSubstratesToDefault = async () => {
    if (!window.confirm("Reset all Film Substrates to ERP factory defaults (PET, METPET, BOPP, LDPE, Aluminium Foil, etc.)? Custom substrates will be reset.")) return;
    await persistSetting(() => saveFilmSubstrates(DEFAULT_FILM_SUBSTRATES), () => setFilmSubstrates(DEFAULT_FILM_SUBSTRATES));
  };


  // Email Gateway & Routing State
  const [emailSettings, setEmailSettings] = useState(() => getEmailSettings());

  // Email Templates State
  const [emailTemplates, setEmailTemplates] = useState(() => getEmailTemplates());
  const [selectedTemplateKey, setSelectedTemplateKey] = useState('order_punched');

  // Test Email State
  const [testEmailRecipient, setTestEmailRecipient] = useState('');
  const [isSendingTest, setIsSendingTest] = useState(false);
  const [testResult, setTestResult] = useState(null);

  const [savedSuccess, setSavedSuccess] = useState(false);

  // Machine Management State
  const [newMachineName, setNewMachineName] = useState('');
  const [newMachineType, setNewMachineType] = useState('Rotogravure');
  const [editingMachine, setEditingMachine] = useState(null);
  const [editMachineName, setEditMachineName] = useState('');
  const [editMachineType, setEditMachineType] = useState('Rotogravure');
  const [editMachineSpeed, setEditMachineSpeed] = useState(250);
  const [editMachineWidth, setEditMachineWidth] = useState(1200);
  const [editMachineColors, setEditMachineColors] = useState(8);
  const [editMachineLocation, setEditMachineLocation] = useState('');
  const [editMachineStatus, setEditMachineStatus] = useState('Active');

  const triggerSaveNotification = () => {
    setSavedSuccess(true);
    setTimeout(() => setSavedSuccess(false), 3000);
  };

  const persistSetting = async (saver, onOk) => {
    try {
      const result = await saver();
      if (onOk) onOk(result);
      triggerSaveNotification();
    } catch (err) {
      alert(`This was not saved. The database rejected the change: ${err?.message || err}`);
    }
  };

  // General Handlers
  const handleLogoUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!file.type.includes('image/')) {
      alert('Please upload a valid PNG or JPG image file.');
      return;
    }
    if (file.size > 3 * 1024 * 1024) {
      alert('Logo file size must be less than 3MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (uploadEvent) => {
      const base64 = uploadEvent.target.result;
      persistSetting(() => saveCompanyLogo(base64), () => setLogoImage(base64));
    };
    reader.readAsDataURL(file);
  };

  const handleClearLogo = () => {
    persistSetting(() => clearCompanyLogo(), () => setLogoImage('/samyak-logo.png'));
  };

  const handleSignatureUpload = (e) => {
    const file = e.target.files[0];
    if (!file) return;
    if (!file.type.includes('image/')) {
      alert('Please upload a valid PNG or JPG image file.');
      return;
    }
    if (file.size > 2 * 1024 * 1024) {
      alert('Image file size must be less than 2MB.');
      return;
    }
    const reader = new FileReader();
    reader.onload = (uploadEvent) => {
      const base64 = uploadEvent.target.result;
      persistSetting(() => saveAuthorisedSignature(base64), () => setSignatureImage(base64));
    };
    reader.readAsDataURL(file);
  };

  const handleClearSignature = () => {
    persistSetting(() => clearAuthorisedSignature(), () => setSignatureImage(null));
  };

  const handlePrefixChange = (field, value) => {
    setPrefixState(prev => ({ ...prev, [field]: value }));
  };

  const handleSavePrefixes = (e) => {
    e.preventDefault();
    persistSetting(() => saveDocumentPrefixes(prefixState));
  };

  const handleResetPrefixes = () => {
    persistSetting(() => saveDocumentPrefixes({ ...DEFAULT_PREFIXES }), () => setPrefixState({ ...DEFAULT_PREFIXES }));
  };

  const handleCoaSignatoryChange = (field, value) => {
    setCoaSignatoriesState(prev => ({ ...prev, [field]: value }));
  };

  const handleSaveCoaSignatories = (e) => {
    e.preventDefault();
    persistSetting(() => saveCoaSignatories(coaSignatoriesState));
  };

  const handleResetCoaSignatories = () => {
    persistSetting(() => saveCoaSignatories({ ...DEFAULT_COA_SIGNATORIES }), () => setCoaSignatoriesState({ ...DEFAULT_COA_SIGNATORIES }));
  };

  const handleTermChange = (category, index, value) => {
    const updated = [...termsState[category]];
    updated[index] = value;
    setTermsState(prev => ({ ...prev, [category]: updated }));
  };

  const handleAddTerm = (category) => {
    setTermsState(prev => ({
      ...prev,
      [category]: [...prev[category], 'New condition bullet...']
    }));
  };

  const handleRemoveTerm = (category, index) => {
    setTermsState(prev => ({
      ...prev,
      [category]: prev[category].filter((_, i) => i !== index)
    }));
  };

  const handleSaveTerms = (e) => {
    e.preventDefault();
    persistSetting(() => saveDocumentTerms(termsState));
  };

  const handleResetTerms = () => {
    persistSetting(() => saveDocumentTerms({ ...DEFAULT_DOCUMENT_TERMS }), () => setTermsState({ ...DEFAULT_DOCUMENT_TERMS }));
  };

  // Consumable Material Cost Handlers (Adhesive & Paper Core)
  const handleMaterialCostChange = (field, value) => {
    setMaterialCostState(prev => ({
      ...prev,
      [field]: value === '' ? '' : Number(value)
    }));
  };

  const handleSaveMaterialCosts = async (e) => {
    if (e) e.preventDefault();
    setIsSavingMaterialCosts(true);
    try {
      const saved = await saveMaterialCostSettings(materialCostState);
      setMaterialCostState(saved);
      triggerSaveNotification();
    } catch (err) {
      alert("Failed to save consumable material rates to Supabase Database: " + (err.message || err));
    } finally {
      setIsSavingMaterialCosts(false);
    }
  };

  const handleResetMaterialCosts = async () => {
    if (window.confirm("Reset consumable rates, conversion charges & profit margins to ERP standard defaults (Adhesive: ₹270/kg, Paper Core: ₹45/kg, Inks: ₹1,500/kg, Conversion Charges: ₹45/kg, Fixed Profit: ₹25/kg)?")) {
      setIsSavingMaterialCosts(true);
      try {
        const reset = await saveMaterialCostSettings({ ...DEFAULT_MATERIAL_COST_SETTINGS });
        setMaterialCostState(reset);
        triggerSaveNotification();
      } catch (err) {
        alert("Failed to reset material costs: " + (err.message || err));
      } finally {
        setIsSavingMaterialCosts(false);
      }
    }
  };

  // Inventory Ageing Handlers
  const handleAgeingCategoryChange = (category, value) => {
    const num = Math.max(1, parseInt(value, 10) || 0);
    setAgeingSettings(prev => ({
      ...prev,
      [category]: num
    }));
  };

  const handleSaveAgeingSettings = (e) => {
    if (e) e.preventDefault();
    persistSetting(() => saveInventoryAgeingSettings(ageingSettings));
  };

  const handleResetAgeingSettings = () => {
    persistSetting(() => saveInventoryAgeingSettings({ ...DEFAULT_AGEING_SETTINGS }), () => setAgeingSettings({ ...DEFAULT_AGEING_SETTINGS }));
  };


  const openAddMachineModal = () => {
    setEditingMachine({ isNew: true, id: `MAC-2026-${Date.now()}` });
    setEditMachineName('');
    setEditMachineType('Rotogravure');
    setEditMachineSpeed(250);
    setEditMachineWidth(1200);
    setEditMachineColors(8);
    setEditMachineLocation('Bay 1 - Rotogravure Hall');
    setEditMachineStatus('Active');
  };

  const openEditMachineModal = (m) => {
    setEditingMachine(m);
    setEditMachineName(m.name || '');
    setEditMachineType(m.type || 'Rotogravure');
    setEditMachineSpeed(m.maxSpeedMpm || 250);
    setEditMachineWidth(m.maxWidthMm || 1200);
    setEditMachineColors(m.colors || 0);
    setEditMachineLocation(m.location || '');
    setEditMachineStatus(m.status || 'Active');
  };

  const handleSaveEditMachine = async (e) => {
    e.preventDefault();
    if (!editMachineName.trim()) {
      alert("Machine Name is required!");
      return;
    }
    const updated = {
      ...(editingMachine || {}),
      id: editingMachine?.id || `MAC-2026-${Date.now()}`,
      name: editMachineName.trim(),
      type: editMachineType,
      maxSpeedMpm: Number(editMachineSpeed) || 0,
      maxWidthMm: Number(editMachineWidth) || 0,
      colors: Number(editMachineColors) || 0,
      location: editMachineLocation.trim(),
      status: editMachineStatus
    };
    delete updated.isNew;
    const saveMachine = onUpdateMachine || onSaveMachine;
    if (!saveMachine) {
      alert('Printing machines cannot be saved from this screen.');
      return;
    }
    await persistSetting(() => Promise.resolve(saveMachine(updated)), () => setEditingMachine(null));
  };

  // Email Server Settings Handlers
  const handleSaveEmailSettings = (e) => {
    e.preventDefault();
    persistSetting(() => saveEmailSettings(emailSettings));
  };

  const handleResetEmailSettings = () => {
    persistSetting(() => saveEmailSettings({ ...DEFAULT_EMAIL_SETTINGS }), () => setEmailSettings({ ...DEFAULT_EMAIL_SETTINGS }));
  };

  // Email Templates Handlers
  const handleUpdateCurrentTemplate = (field, value) => {
    setEmailTemplates(prev => ({
      ...prev,
      [selectedTemplateKey]: {
        ...prev[selectedTemplateKey],
        [field]: value
      }
    }));
  };

  const handleSaveTemplates = (e) => {
    if (e) e.preventDefault();
    persistSetting(() => saveEmailTemplates(emailTemplates));
  };

  const handleResetTemplates = () => {
    persistSetting(() => resetEmailTemplates(), (saved) => setEmailTemplates(saved || { ...DEFAULT_EMAIL_TEMPLATES }));
  };

  const actorPreview = emailSampleActors(currentUser);

  // Send Test Email Dispatcher
  const handleSendTestEmail = async () => {
    if (!testEmailRecipient.trim()) {
      alert("Please enter a valid recipient email address for testing.");
      return;
    }

    setIsSendingTest(true);
    setTestResult(null);

    const activeTmpl = emailTemplates[selectedTemplateKey] || DEFAULT_EMAIL_TEMPLATES[selectedTemplateKey];

    const sampleVars = {
      orderId: 'ORD-2026-108',
      jobName: 'Lays Magic Masala 50g',
      clientName: 'PepsiCo India Ltd',
      orderQtyKg: '2,500',
      structure: 'PET 12µ / METPET 12µ / LD 40µ',
      targetDeliveryDate: '2026-08-30',
      recordId: 'PROD-2026-042',
      totalProductionQtyKg: '2,480',
      totalMaterialCostRs: '3,85,000',
      finalProductionCostRs: '4,12,000',
      totalScrapQtyKg: '35.5',
      filledBy: actorPreview.filledBy,
      approvedBy: actorPreview.approvedBy,
      approvalDate: '2026-08-11',
      indentNo: 'SIL/IND/26-27/105',
      department: 'Rotogravure Printing',
      priority: 'High',
      itemCount: '3',
      remarks: 'Urgent solvent ink stock requirement',
      poNumber: 'SIL/PO/26-27/247',
      supplierName: 'Uflex Limited',
      indentNumber: 'SIL/IND/26-27/105',
      itemName: 'PET Film 12 Micron Corona Treated',
      qty: '5,000',
      unit: 'kg',
      totalAmount: '7,40,000',
      itemCode: 'INV-004',
      stockQty: '450',
      reorderLevel: '1,000',
      location: 'Extrusion Store Bay 2',
      userName: actorPreview.userName,
      userEmail: testEmailRecipient.trim(),
      userRole: actorPreview.userRole,
      userDepartment: actorPreview.userDepartment,
      recoveryCode: ''
    };

    const interpTitle = interpolateTemplate(activeTmpl.eventTitle || '', sampleVars);
    const interpSubject = `[TEST DISPATCH] ` + interpolateTemplate(activeTmpl.subject || '', sampleVars);
    const interpBadge = interpolateTemplate(activeTmpl.badgeText || '', sampleVars);
    const interpBody = interpolateTemplate(activeTmpl.contentHtml || '', sampleVars);
    const interpFooter = interpolateTemplate(activeTmpl.footerNote || '', sampleVars);

    const html = buildEmailTemplate({
      title: interpTitle,
      badgeText: interpBadge,
      badgeBg: activeTmpl.badgeBgColor || '#0284c7',
      contentHtml: interpBody,
      footerNote: interpFooter
    });

    const res = await sendERPEmailNotification({
      kind: 'manual',
      to: testEmailRecipient.trim(),
      cc: activeTmpl.ccEmail,
      subject: interpSubject,
      html,
      text: `Test dispatch email for template ${activeTmpl.name}`
    });

    setIsSendingTest(false);
    setTestResult(res);
  };

  const currentTemplate = emailTemplates[selectedTemplateKey] || DEFAULT_EMAIL_TEMPLATES.order_punched;

  // Placeholder Helper Variables for Editor
  const templatePlaceholders = {
    order_punched: ['{orderId}', '{jobName}', '{clientName}', '{orderQtyKg}', '{structure}', '{targetDeliveryDate}'],
    production_submitted: ['{recordId}', '{orderId}', '{jobName}', '{totalProductionQtyKg}', '{totalMaterialCostRs}', '{finalProductionCostRs}', '{totalScrapQtyKg}', '{filledBy}'],
    production_approved: ['{recordId}', '{jobName}', '{totalProductionQtyKg}', '{finalProductionCostRs}', '{approvedBy}', '{approvalDate}'],
    indent_created: ['{indentNo}', '{department}', '{priority}', '{itemCount}', '{remarks}'],
    po_issued: ['{poNumber}', '{supplierName}', '{indentNumber}', '{itemName}', '{qty}', '{unit}', '{totalAmount}'],
    low_stock: ['{itemCode}', '{itemName}', '{stockQty}', '{unit}', '{reorderLevel}', '{location}'],
    user_created: ['{userName}', '{userEmail}', '{userRole}', '{userDepartment}'],
    password_recovery: ['{userEmail}'],
    over_wastage: ['{jobName}', '{orderId}', '{productionDateTime}', '{orderQtyKg}', '{totalProductionQtyKg}', '{allowedWastagePct}', '{actualWastagePct}', '{actualWastageKg}', '{wastageVariancePct}', '{wastageBreakdownHtml}']
  };

  // Sample Variables for Live Preview Rendering
  const previewVars = {
    orderId: 'ORD-2026-108',
    jobName: 'Lays Magic Masala 50g',
    clientName: 'PepsiCo India Ltd',
    orderQtyKg: '2,500',
    structure: 'PET 12µ / METPET 12µ / LD 40µ',
    targetDeliveryDate: '2026-08-30',
    recordId: 'PROD-2026-042',
    totalProductionQtyKg: '2,480',
    totalMaterialCostRs: '3,85,000',
    finalProductionCostRs: '4,12,000',
    totalScrapQtyKg: '35.5',
    filledBy: actorPreview.filledBy,
    approvedBy: actorPreview.approvedBy,
    approvalDate: '2026-08-11',
    indentNo: 'SIL/IND/26-27/105',
    department: 'Rotogravure Printing',
    priority: 'High',
    itemCount: '3',
    remarks: 'Urgent solvent ink stock requirement',
    poNumber: 'SIL/PO/26-27/247',
    supplierName: 'Uflex Limited',
    indentNumber: 'SIL/IND/26-27/105',
    itemName: 'PET Film 12 Micron Corona Treated',
    qty: '5,000',
    unit: 'kg',
    totalAmount: '7,40,000',
    itemCode: 'INV-004',
    stockQty: '450',
    reorderLevel: '1,000',
    location: 'Extrusion Store Bay 2',
    userName: actorPreview.userName,
    userEmail: actorPreview.userEmail,
    userRole: actorPreview.userRole,
    userDepartment: actorPreview.userDepartment,
    recoveryCode: '',
    productionDateTime: '11/08/2026, 09:30:15 PM',
    allowedWastagePct: '5.0',
    actualWastagePct: '8.4',
    actualWastageKg: '210.0',
    wastageVariancePct: '+3.4',
    wastageBreakdownHtml: `<table class="data-table"><thead><tr><th>Process Stage Scrap Category</th><th style="text-align: right;">Wastage Qty (kg)</th></tr></thead><tbody><tr><td>Printing Plain Setting</td><td style="text-align: right; font-weight: 700; color: #dc2626;">65.0 kg</td></tr><tr><td>Printing Process Wastage</td><td style="text-align: right; font-weight: 700; color: #dc2626;">45.0 kg</td></tr><tr><td>Lamination Plain Substrate</td><td style="text-align: right; font-weight: 700; color: #dc2626;">30.0 kg</td></tr><tr><td>Slitting Side Trim Wastage</td><td style="text-align: right; font-weight: 700; color: #dc2626;">70.0 kg</td></tr></tbody></table>`
  };

  const previewSubject = interpolateTemplate(currentTemplate.subject || '', previewVars);
  const previewTitle = interpolateTemplate(currentTemplate.eventTitle || '', previewVars);
  const previewBadge = interpolateTemplate(currentTemplate.badgeText || '', previewVars);
  const previewBody = interpolateTemplate(currentTemplate.contentHtml || '', previewVars);
  const previewFooter = interpolateTemplate(currentTemplate.footerNote || '', previewVars);

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      
      {/* Top Banner & Sub-tab Navigation Header */}
      <div className="glass-panel" style={{ padding: '20px 24px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            <div style={{ background: '#f1f5f9', padding: '10px', borderRadius: '10px', border: '1px solid var(--border-color)' }}>
              <Settings size={24} style={{ color: 'var(--primary-brand)' }} />
            </div>
            <div>
              <h2 style={{ fontSize: '1.25rem', fontWeight: '800', color: 'var(--text-primary)' }}>
                System & Document Settings
              </h2>
              <p style={{ color: 'var(--text-secondary)', fontSize: '0.85rem', marginTop: '2px' }}>
                Configure Company Letterhead Specs, SMTP Mail Gateway Credentials & Custom Email Templates
              </p>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
            {savedSuccess && (
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', background: '#ecfdf5', border: '1px solid #a7f3d0', color: '#047857', padding: '6px 14px', borderRadius: '8px', fontSize: '0.85rem', fontWeight: '700' }}>
                <CheckCircle2 size={18} /> Settings Saved!
              </div>
            )}

            {/* Navigation Tabs */}
            <div style={{ display: 'flex', background: '#f1f5f9', padding: '4px', borderRadius: '8px', border: '1px solid #e2e8f0', flexWrap: 'wrap', gap: '4px' }}>
              <button
                type="button"
                className={`tab-button ${activeTab === 'general' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'general' ? '#ffffff' : 'transparent', color: activeTab === 'general' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'general' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('general')}
              >
                📄 Document Specs
              </button>
              <button
                type="button"
                className={`tab-button ${activeTab === 'material_costs' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'material_costs' ? '#ffffff' : 'transparent', color: activeTab === 'material_costs' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'material_costs' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('material_costs')}
              >
                📦 Consumable Material Rates
              </button>
              <button
                type="button"
                className={`tab-button ${activeTab === 'film_substrates' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'film_substrates' ? '#ffffff' : 'transparent', color: activeTab === 'film_substrates' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'film_substrates' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('film_substrates')}
              >
                🎞️ Film Substrates & Densities
              </button>
              <button
                type="button"
                className={`tab-button ${activeTab === 'storage_bays' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'storage_bays' ? '#ffffff' : 'transparent', color: activeTab === 'storage_bays' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'storage_bays' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('storage_bays')}
              >
                🏬 Storage Bays
              </button>
              <button
                type="button"
                className={`tab-button ${activeTab === 'inventory_ageing' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'inventory_ageing' ? '#ffffff' : 'transparent', color: activeTab === 'inventory_ageing' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'inventory_ageing' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('inventory_ageing')}
              >
                ⏳ Inventory Ageing & FIFO
              </button>
              {canSeePackingGainLoss(currentUser) && (
                <button
                  type="button"
                  className={`tab-button ${activeTab === 'dispatch_gain_loss' ? 'active' : ''}`}
                  style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'dispatch_gain_loss' ? '#ffffff' : 'transparent', color: activeTab === 'dispatch_gain_loss' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'dispatch_gain_loss' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                  onClick={() => chooseSettingsTab('dispatch_gain_loss')}
                >
                  Dispatch gain/loss
                </button>
              )}
              {canSeeWastageAllowances(currentUser) && (
                <button
                  type="button"
                  data-testid="tab-wastage-allowances"
                  className={`tab-button ${activeTab === 'wastage_allowances' ? 'active' : ''}`}
                  style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'wastage_allowances' ? '#ffffff' : 'transparent', color: activeTab === 'wastage_allowances' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'wastage_allowances' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                  onClick={() => chooseSettingsTab('wastage_allowances')}
                >
                  Wastage allowances
                </button>
              )}
              <button
                type="button"
                className={`tab-button ${activeTab === 'email_config' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'email_config' ? '#ffffff' : 'transparent', color: activeTab === 'email_config' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'email_config' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('email_config')}
              >
                ⚙️ SMTP Server & Routing
              </button>
              <button
                type="button"
                className={`tab-button ${activeTab === 'email_templates' ? 'active' : ''}`}
                style={{ padding: '6px 14px', fontSize: '0.82rem', fontWeight: '700', borderRadius: '6px', cursor: 'pointer', border: 'none', background: activeTab === 'email_templates' ? '#ffffff' : 'transparent', color: activeTab === 'email_templates' ? '#0f172a' : '#64748b', boxShadow: activeTab === 'email_templates' ? '0 1px 3px rgba(0,0,0,0.1)' : 'none' }}
                onClick={() => chooseSettingsTab('email_templates')}
              >
                ✉️ Email Templates & Live Preview
              </button>

            </div>
          </div>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* TAB 1: GENERAL DOCUMENT & LETTERHEAD SPECS */}
      {/* ========================================================================= */}
      {activeTab === 'general' && (
        <>
          <form
            className="glass-panel"
            style={{ padding: '24px', marginBottom: '24px' }}
            onSubmit={(e) => {
              e.preventDefault();
              const missing = REQUIRED_COMPANY_FIELDS.filter(field => !String(companyProfile[field] || '').trim());
              if (missing.length) {
                alert(`Company profile was not saved. Set ${missing.join(', ')}.`);
                return;
              }
              persistSetting(() => saveCompanyProfile(companyProfile), (saved) => setCompanyProfile(saved));
            }}
          >
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1.05rem', fontWeight: '700', margin: 0 }}>Company identity on documents</h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '8px 0 0' }}>
                Purchase orders, challans, payslips, and goods receipts read this profile. A blank statutory field stops the document instead of printing another GSTIN, CIN, or address.
              </p>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '12px' }}>
              {[
                ['name', 'Legal name'],
                ['bseSymbol', 'BSE symbol'],
                ['cin', 'CIN'],
                ['gstin', 'GSTIN'],
                ['contactPerson', 'Contact person'],
                ['phones', 'Phones'],
                ['email', 'Email'],
                ['placeOfSupply', 'Place of supply'],
              ].map(([field, label]) => (
                <label key={field} style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.78rem', fontWeight: 700 }}>
                  {label}
                  <input
                    className="form-control"
                    value={companyProfile[field] || ''}
                    onChange={(e) => setCompanyProfile(prev => ({ ...prev, [field]: e.target.value }))}
                    required
                  />
                </label>
              ))}
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.78rem', fontWeight: 700, marginTop: '12px' }}>
              Address
              <textarea
                className="form-control"
                rows={3}
                value={companyProfile.address || ''}
                onChange={(e) => setCompanyProfile(prev => ({ ...prev, address: e.target.value }))}
                required
              />
            </label>
            <div style={{ marginTop: '16px' }}>
              <button type="submit" className="btn-primary">Save company profile</button>
            </div>
          </form>
          <form
            className="glass-panel"
            data-testid="stock-reservation-setting"
            style={{ padding: '24px', marginBottom: '24px' }}
            onSubmit={(event) => {
              event.preventDefault();
              if (!canEditStockReservation) return;
              const next = normalizeStockReservationEnabled(stockReservationInput);
              setStockReservationInput(next);
              persistSetting(async () => {
                if (onSaveStockReservation) return onSaveStockReservation(next);
                await saveSystemSetting(STOCK_RESERVATION_SETTING, next);
                return next;
              });
            }}
          >
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1.05rem', fontWeight: '700', margin: 0 }}>Stock reservation for orders</h3>
              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '8px 0 0' }}>
                When this is off, available stock is the on-hand quantity. Orders do not reserve raw material, reserved badges stay hidden, and an issue, a plan, or another order is not held back because stock was reserved. Turning it on reserves stock for active orders again. Order and stock records are left as they are. Only Admin can change it.
              </p>
            </div>
            <label htmlFor="stock-reservation-for-orders" style={{ display: 'flex', alignItems: 'center', gap: '10px', fontSize: '0.9rem', fontWeight: 700 }}>
              <input
                id="stock-reservation-for-orders"
                data-testid="stock-reservation-toggle"
                type="checkbox"
                checked={stockReservationInput}
                disabled={!canEditStockReservation}
                onChange={(event) => setStockReservationInput(event.target.checked)}
              />
              Stock reservation for orders
            </label>
            <p data-testid="stock-reservation-status" style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '10px 0 0' }}>
              Currently {stockReservationInput ? 'on' : 'off'}. {canEditStockReservation ? 'Only Admin can change it.' : 'You can read this setting. Only Admin can change it.'}
            </p>
            {canEditStockReservation && (
              <div style={{ marginTop: '16px' }}>
                <button type="submit" className="btn-primary" data-testid="save-stock-reservation">Save stock reservation</button>
              </div>
            )}
          </form>
          {isAdminRole(currentUser) && (
            <form
              className="glass-panel"
              data-testid="printing-deadline-lead-setting"
              style={{ padding: '24px', marginBottom: '24px' }}
              onSubmit={(event) => {
                event.preventDefault();
                const next = normalizePrintingLeadDays(leadDaysInput);
                setLeadDaysInput(next);
                persistSetting(async () => {
                  if (onSavePrintingLeadDays) return onSavePrintingLeadDays(next);
                  await saveSystemSetting(PRINTING_LEAD_DAYS_SETTING, next);
                  return next;
                });
              }}
            >
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '16px' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '700', margin: 0 }}>Printing deadline reminder</h3>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '8px 0 0' }}>
                  Admin and Sales Manager are reminded this many days before an order deadline when printing has not started.
                  The default is {DEFAULT_PRINTING_LEAD_DAYS}. Overdue orders stay on the list until a print run starts or the order is closed or cancelled.
                </p>
              </div>
              <label htmlFor="printing-deadline-lead-days" style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', fontWeight: 700, maxWidth: '280px' }}>
                Lead time (days)
                <input
                  id="printing-deadline-lead-days"
                  className="form-control"
                  type="number"
                  min="1"
                  max="30"
                  step="1"
                  value={leadDaysInput}
                  onChange={(event) => setLeadDaysInput(event.target.value)}
                  required
                />
              </label>
              <div style={{ marginTop: '16px' }}>
                <button type="submit" className="btn-primary">Save lead time</button>
              </div>
            </form>
          )}
          {isAdminRole(currentUser) && (
            <form
              className="glass-panel"
              data-testid="extra-print-percent-setting"
              style={{ padding: '24px', marginBottom: '24px' }}
              onSubmit={(event) => {
                event.preventDefault();
                const next = normalizeExtraPrintPercent(extraPrintInput);
                setExtraPrintInput(next);
                persistSetting(async () => {
                  if (onSaveExtraPrintPercent) return onSaveExtraPrintPercent(next);
                  await saveSystemSetting(EXTRA_PRINT_PERCENT_SETTING, next);
                  return next;
                });
              }}
            >
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '16px' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '700', margin: 0 }}>Extra print percent</h3>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '8px 0 0' }}>
                  The plain substrate print quantity and its metres are this percent above what still needs to be printed, after any printed SFG balance reused from an earlier job. The default is {DEFAULT_EXTRA_PRINT_PERCENT}. Only Admin can change it.
                </p>
              </div>
              <label htmlFor="extra-print-percent" style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', fontWeight: 700, maxWidth: '280px' }}>
                Extra print percent
                <input
                  id="extra-print-percent"
                  data-testid="extra-print-percent-input"
                  className="form-control"
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={extraPrintInput}
                  onChange={(event) => setExtraPrintInput(event.target.value)}
                  required
                />
              </label>
              <div style={{ marginTop: '16px' }}>
                <button type="submit" className="btn-primary" data-testid="save-extra-print-percent">Save extra print percent</button>
              </div>
            </form>
          )}
          {isAdminRole(currentUser) && (
            <form
              className="glass-panel"
              data-testid="production-warning-tolerances-setting"
              style={{ padding: '24px', marginBottom: '24px' }}
              onSubmit={(event) => {
                event.preventDefault();
                const nextMetersTol = normalizeMetersVarianceTolerance(metersTolInput);
                const parsedGsm = Number(gsmTolInput);
                const nextAdhSettings = normalizeLaminationAdhesiveSettings({
                  ...normalizeLaminationAdhesiveSettings(laminationAdhesiveSettings),
                  gsmVarianceTolerancePct: Number.isFinite(parsedGsm) && parsedGsm >= 0 ? parsedGsm : DEFAULT_LAMINATION_ADHESIVE_SETTINGS.gsmVarianceTolerancePct,
                });
                setMetersTolInput(nextMetersTol);
                setGsmTolInput(nextAdhSettings.gsmVarianceTolerancePct);
                persistSetting(async () => {
                  if (onSaveMetersVarianceTolerance) {
                    await onSaveMetersVarianceTolerance(nextMetersTol);
                  } else {
                    await saveSystemSetting(METERS_VARIANCE_TOLERANCE_SETTING_KEY, nextMetersTol);
                  }
                  if (onSaveLaminationAdhesiveSettings) {
                    await onSaveLaminationAdhesiveSettings(nextAdhSettings);
                  } else {
                    await saveSystemSetting(LAMINATION_ADHESIVE_SETTING_KEY, nextAdhSettings);
                  }
                  return { nextMetersTol, nextAdhSettings };
                });
              }}
            >
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '16px' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '700', margin: 0 }}>Production warning tolerances (GSM &amp; Meters Run)</h3>
                <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', margin: '8px 0 0' }}>
                  Non-blocking warning thresholds used for entered vs computed adhesive GSM (default {DEFAULT_LAMINATION_ADHESIVE_SETTINGS.gsmVarianceTolerancePct}%) and input roll Meters Run (default {DEFAULT_METERS_VARIANCE_TOLERANCE_PCT}%). Only Admin can change them.
                </p>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '16px', maxWidth: '580px' }}>
                <label htmlFor="meters-variance-tolerance-pct" style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', fontWeight: 700 }}>
                  Meters Run warning tolerance (%)
                  <input
                    id="meters-variance-tolerance-pct"
                    data-testid="meters-variance-tolerance-input"
                    className="form-control"
                    type="number"
                    min="0.5"
                    max="100"
                    step="0.5"
                    value={metersTolInput}
                    onChange={(event) => setMetersTolInput(event.target.value)}
                    required
                  />
                </label>
                <label htmlFor="gsm-variance-tolerance-pct" style={{ display: 'flex', flexDirection: 'column', gap: '6px', fontSize: '0.78rem', fontWeight: 700 }}>
                  Adhesive GSM variance tolerance (%)
                  <input
                    id="gsm-variance-tolerance-pct"
                    data-testid="gsm-variance-tolerance-input"
                    className="form-control"
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    value={gsmTolInput}
                    onChange={(event) => setGsmTolInput(event.target.value)}
                    required
                  />
                </label>
              </div>
              <div style={{ marginTop: '16px' }}>
                <button type="submit" className="btn-primary" data-testid="save-production-warning-tolerances">Save warning tolerances</button>
              </div>
            </form>
          )}
          <PrintingShiftSettings currentUser={currentUser} />
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
            
            {/* SECTION 1: COMPANY LOGO UPLOAD */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <ImageIcon size={20} style={{ color: 'var(--primary-brand)' }} /> Company Logo for Letterheads
                </h3>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Applied to all PDFs</span>
              </div>

              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: '1.5' }}>
                Upload your company logo image (PNG or JPG). This logo will render at the top header of all document letterheads (Purchase Orders, OCN, GRN, Job Data Sheets, etc.).
              </p>

              <div style={{ background: '#f8fafc', border: '2px dashed var(--border-color)', borderRadius: '10px', padding: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '140px' }}>
                <div style={{ background: '#ffffff', padding: '12px 20px', borderRadius: '8px', border: '1px solid var(--border-color)', boxShadow: 'var(--shadow-sm)' }}>
                  <img 
                    src={logoImage} 
                    alt="Active Company Logo" 
                    style={{ maxHeight: '60px', objectFit: 'contain' }}
                  />
                </div>
                <span style={{ fontSize: '0.78rem', color: '#059669', fontWeight: '600', marginTop: '10px', display: 'flex', alignItems: 'center', gap: '4px' }}>
                  <Check size={14} /> Active Letterhead Logo
                </span>
              </div>

              <div style={{ display: 'flex', gap: '12px', paddingTop: '8px' }}>
                <label className="btn-primary" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', cursor: 'pointer' }}>
                  <Upload size={16} /> Upload Logo (PNG/JPG)
                  <input 
                    type="file" 
                    accept="image/png, image/jpeg, image/jpg" 
                    onChange={handleLogoUpload}
                    style={{ display: 'none' }}
                  />
                </label>
                <button
                  type="button"
                  onClick={handleClearLogo}
                  className="btn-secondary"
                  style={{ display: 'flex', alignItems: 'center', gap: '6px' }}
                  title="Reset to default logo"
                >
                  <RefreshCw size={14} /> Reset Default
                </button>
              </div>
            </div>

            {/* SECTION 2: AUTHORISED SIGNATORY STAMP */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <PenTool size={20} style={{ color: 'var(--primary-brand)' }} /> Authorised Signatory Stamp
                </h3>
                <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Footer Authentication</span>
              </div>

              <p style={{ fontSize: '0.82rem', color: 'var(--text-secondary)', lineHeight: '1.5' }}>
                Upload digital signature / official seal image (PNG transparent background recommended). This will appear on outgoing Purchase Orders & Delivery Challans.
              </p>

              <div style={{ background: '#f8fafc', border: '2px dashed var(--border-color)', borderRadius: '10px', padding: '20px', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', minHeight: '140px' }}>
                {signatureImage ? (
                  <div style={{ background: '#ffffff', padding: '10px 16px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                    <img 
                      src={signatureImage} 
                      alt="Authorised Signatory" 
                      style={{ maxHeight: '60px', objectFit: 'contain' }}
                    />
                  </div>
                ) : (
                  <div style={{ textTransform: 'uppercase', letterSpacing: '1px', fontSize: '0.8rem', color: '#94a3b8', border: '1px dashed #cbd5e1', padding: '16px 24px', borderRadius: '6px' }}>
                    No Digital Signature Uploaded
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: '12px', paddingTop: '8px' }}>
                <label className="btn-primary" style={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', cursor: 'pointer' }}>
                  <Upload size={16} /> Upload Signature
                  <input 
                    type="file" 
                    accept="image/png, image/jpeg, image/jpg" 
                    onChange={handleSignatureUpload}
                    style={{ display: 'none' }}
                  />
                </label>
                {signatureImage && (
                  <button
                    type="button"
                    onClick={handleClearSignature}
                    className="btn-secondary"
                    style={{ color: '#dc2626', borderColor: '#fca5a5' }}
                  >
                    <Trash2 size={14} /> Remove
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* SECTION 3: DOCUMENT PREFIXES & COUNTERS */}
          <div className="glass-panel" style={{ padding: '24px' }}>
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Hash size={20} style={{ color: 'var(--primary-brand)' }} /> Document Reference Prefixes & Auto-Counters
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Customize serial numbering formats for PO, OCN, GRN, Quotation, Dispatch & Indents.
                </p>
              </div>
              <button type="button" className="btn-secondary" onClick={handleResetPrefixes} style={{ fontSize: '0.78rem' }}>
                <RefreshCw size={14} /> Reset Prefixes
              </button>
            </div>

            <form onSubmit={handleSavePrefixes}>
              <div className="form-grid-3" style={{ gap: '16px' }}>
                <div style={{ gridColumn: 'span 3', background: '#eff6ff', padding: '14px 16px', borderRadius: '8px', border: '1px solid #bfdbfe', marginBottom: '4px' }}>
                  <label className="form-label" style={{ fontWeight: '800', color: '#1e3a8a', fontSize: '0.9rem', marginBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Hash size={16} style={{ color: '#2563eb' }} /> Production Order Number (ORD-YEAR-###) Prefix & Start Counter Setting
                  </label>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 140px', gap: '12px', alignItems: 'center' }}>
                    <div>
                      <span style={{ fontSize: '0.74rem', color: '#1e40af', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Order Series Prefix (e.g. ORD-2026-)</span>
                      <input 
                        type="text" 
                        className="form-control" 
                        style={{ fontWeight: '700', background: '#ffffff' }}
                        value={prefixState.orderPrefix || 'ORD-2026-'} 
                        onChange={e => handlePrefixChange('orderPrefix', e.target.value)} 
                        required 
                      />
                    </div>
                    <div>
                      <span style={{ fontSize: '0.74rem', color: '#1e40af', fontWeight: '700', display: 'block', marginBottom: '4px' }}>Next Sequential #</span>
                      <input 
                        type="number" 
                        min="1"
                        className="form-control" 
                        style={{ fontWeight: '800', background: '#ffffff', color: '#1e3a8a' }} 
                        value={prefixState.orderCounter !== undefined ? prefixState.orderCounter : 101} 
                        onChange={e => handlePrefixChange('orderCounter', parseInt(e.target.value) || 1)} 
                        required 
                      />
                    </div>
                  </div>
                  <div style={{ fontSize: '0.75rem', color: '#2563eb', marginTop: '6px', fontWeight: '600' }}>
                    Preview Next Order ID: <code style={{ background: '#dbeafe', padding: '2px 8px', borderRadius: '4px', fontWeight: '800', color: '#1e3a8a' }}>{generateDocRefNumber('order', prefixState.orderCounter || 101)}</code>
                  </div>
                </div>

                <div>
                  <label className="form-label">Purchase Order Prefix & Counter</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" className="form-control" value={prefixState.poPrefix} onChange={e => handlePrefixChange('poPrefix', e.target.value)} required />
                    <input type="number" className="form-control" style={{ width: '100px' }} value={prefixState.poCounter} onChange={e => handlePrefixChange('poCounter', e.target.value)} required />
                  </div>
                </div>

                <div>
                  <label className="form-label">Order Confirmation (OCN) Prefix & Counter</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" className="form-control" value={prefixState.ocnPrefix} onChange={e => handlePrefixChange('ocnPrefix', e.target.value)} required />
                    <input type="number" className="form-control" style={{ width: '100px' }} value={prefixState.ocnCounter} onChange={e => handlePrefixChange('ocnCounter', e.target.value)} required />
                  </div>
                </div>

                <div>
                  <label className="form-label">Goods Receipt (GRN) Prefix & Counter</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" className="form-control" value={prefixState.grnPrefix} onChange={e => handlePrefixChange('grnPrefix', e.target.value)} required />
                    <input type="number" className="form-control" style={{ width: '100px' }} value={prefixState.grnCounter} onChange={e => handlePrefixChange('grnCounter', e.target.value)} required />
                  </div>
                </div>

                <div>
                  <label className="form-label">Sales Quotation Prefix & Counter</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" className="form-control" value={prefixState.qtnPrefix} onChange={e => handlePrefixChange('qtnPrefix', e.target.value)} required />
                    <input type="number" className="form-control" style={{ width: '100px' }} value={prefixState.qtnCounter} onChange={e => handlePrefixChange('qtnCounter', e.target.value)} required />
                  </div>
                </div>

                <div>
                  <label className="form-label">Dispatch Delivery Challan (DC) Prefix</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" className="form-control" value={prefixState.dcPrefix} onChange={e => handlePrefixChange('dcPrefix', e.target.value)} required />
                    <input type="number" className="form-control" style={{ width: '100px' }} value={prefixState.dcCounter} onChange={e => handlePrefixChange('dcCounter', e.target.value)} required />
                  </div>
                </div>

                <div>
                  <label className="form-label">Purchase Indent Requisition Prefix</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input type="text" className="form-control" value={prefixState.indentPrefix} onChange={e => handlePrefixChange('indentPrefix', e.target.value)} required />
                    <input type="number" className="form-control" style={{ width: '100px' }} value={prefixState.indentCounter} onChange={e => handlePrefixChange('indentCounter', e.target.value)} required />
                  </div>
                </div>
              </div>

              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn-primary" style={{ padding: '8px 20px' }}>
                  <Check size={16} /> Save Document Prefixes
                </button>
              </div>
            </form>
          </div>

          {/* SECTION: COA LABORATORY SIGNATORY TITLES CONFIGURATION */}
          <div className="glass-panel" style={{ padding: '24px' }}>
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Shield size={20} style={{ color: '#047857' }} /> Certificate of Analysis (CoA) Laboratory Signatory Titles
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Configure custom designation headers for Quality Control Chemist & QA Head on official test reports.
                </p>
              </div>
              <button type="button" className="btn-secondary" onClick={handleResetCoaSignatories} style={{ fontSize: '0.78rem' }}>
                <RefreshCw size={14} /> Reset Signatory Titles
              </button>
            </div>

            <form onSubmit={handleSaveCoaSignatories}>
              <div className="form-grid" style={{ gap: '20px' }}>
                <div>
                  <label className="form-label" style={{ fontWeight: '700' }}>
                    Prepared By Signatory Title / Designation *
                  </label>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '600' }}
                    value={coaSignatoriesState.preparedByLabel} 
                    onChange={e => handleCoaSignatoryChange('preparedByLabel', e.target.value)} 
                    placeholder="e.g. PREPARED BY / QUALITY CONTROL CHEMIST"
                    required 
                  />
                  <span style={{ fontSize: '0.74rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                    Header label printed above the Quality Control Chemist verification box on the CoA PDF.
                  </span>
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700' }}>
                    Approved By Signatory Title / Designation *
                  </label>
                  <input 
                    type="text" 
                    className="form-control" 
                    style={{ fontWeight: '600' }}
                    value={coaSignatoriesState.approvedByLabel} 
                    onChange={e => handleCoaSignatoryChange('approvedByLabel', e.target.value)} 
                    placeholder="e.g. APPROVED BY / QUALITY ASSURANCE HEAD"
                    required 
                  />
                  <span style={{ fontSize: '0.74rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                    Header label printed above the Quality Assurance Manager signature & seal box on the CoA PDF.
                  </span>
                </div>
              </div>

              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end' }}>
                <button type="submit" className="btn-primary" style={{ padding: '8px 20px', background: 'linear-gradient(135deg, #047857 0%, #065f46 100%)' }}>
                  <Check size={16} /> Save CoA Signatory Titles
                </button>
              </div>
            </form>
          </div>

          {/* SECTION 4: PLANT MACHINE SPECS & CAPACITY */}
          <div className="glass-panel" style={{ padding: '24px' }}>
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', marginBottom: '20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Cpu size={20} style={{ color: 'var(--primary-brand)' }} /> Plant Machinery Directory & Technical Specs
                </h3>
                <p style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Configure printing presses, laminators, slitters, and pouching machines for production scheduling.
                </p>
              </div>

              <button type="button" className="btn-primary" onClick={openAddMachineModal}>
                <Plus size={16} /> Add New Machine
              </button>
            </div>

            <table className="data-table" style={{ width: '100%', marginBottom: '16px' }}>
              <thead>
                <tr>
                  <th>Machine Name</th>
                  <th>Machine Type</th>
                  <th>Max Speed (mpm)</th>
                  <th>Max Width (mm)</th>
                  <th>Colors</th>
                  <th>Location / Bay</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {machines.map((m) => (
                  <tr key={m.id}>
                    <td><strong>{m.name}</strong></td>
                    <td>{m.type}</td>
                    <td>{m.maxSpeedMpm || 250} m/min</td>
                    <td>{m.maxWidthMm || 1200} mm</td>
                    <td>{m.colors ? `${m.colors} Colors` : 'N/A'}</td>
                    <td>{m.location || 'Main Plant'}</td>
                    <td>
                      <span className={`badge ${m.status === 'Active' ? 'badge-success' : 'badge-warning'}`}>
                        {m.status || 'Active'}
                      </span>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px' }}>
                        <button type="button" className="btn-icon" onClick={() => openEditMachineModal(m)} title="Edit Machine Specs">
                          <Edit3 size={14} />
                        </button>
                        {onDeleteMachine && (
                          <button type="button" className="btn-icon text-danger" onClick={() => onDeleteMachine(m.id)} title="Delete Machine">
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ========================================================================= */}
      {/* TAB: CONSUMABLE MATERIAL COSTS (ADHESIVE & PAPER CORE - IN KGS) */}
      {/* ========================================================================= */}
      {activeTab === 'material_costs' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <form onSubmit={handleSaveMaterialCosts} className="glass-panel" style={{ padding: '28px' }}>
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '16px', marginBottom: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.2rem', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <Package size={24} style={{ color: '#4f46e5' }} /> Consumable Rates, Conversion Charges & Profit Margins
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#64748b', marginTop: '4px' }}>
                  Configure cost rates (in ₹/kg) for consumables (<strong>Adhesive</strong>, <strong>Paper Core</strong>, <strong>Ink</strong>) and default factory benchmarks (<strong>Conversion Charges/kg</strong> &amp; <strong>Fixed Profit/kg</strong>) used to derive <strong>Minimum Selling Price/kg</strong> in Job Punching &amp; Costing.
                </p>
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button 
                  type="button" 
                  className="btn-secondary" 
                  onClick={handleResetMaterialCosts} 
                  disabled={isSavingMaterialCosts}
                  style={{ fontSize: '0.82rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                >
                  <RefreshCw size={14} /> Reset Defaults
                </button>
                <button 
                  type="submit" 
                  className="btn-primary" 
                  disabled={isSavingMaterialCosts}
                  style={{ fontSize: '0.85rem', display: 'flex', alignItems: 'center', gap: '6px', background: '#4f46e5' }}
                >
                  {isSavingMaterialCosts ? <RefreshCw size={16} className="animate-spin" /> : <Check size={16} />} 
                  {isSavingMaterialCosts ? 'Saving to Database...' : 'Save to Cloud Database'}
                </button>
              </div>
            </div>

            {/* Cloud Database Persistence Banner & Rule Explanation */}
            <div style={{ background: '#f8fafc', border: '1.5px solid #cbd5e1', borderRadius: '12px', padding: '16px 20px', marginBottom: '24px', display: 'flex', alignItems: 'flex-start', gap: '16px' }}>
              <div style={{ background: '#e0e7ff', color: '#4338ca', padding: '10px', borderRadius: '10px', marginTop: '2px' }}>
                <Database size={22} />
              </div>
              <div style={{ flex: 1, fontSize: '0.85rem', lineHeight: '1.5' }}>
                <div style={{ fontWeight: '800', color: '#1e1b4b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <span>Permanent Database Persistence & Pricing Baseline Integrity</span>
                  <span className="badge" style={{ background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontSize: '0.7rem' }}>
                    Synced to Supabase
                  </span>
                  {materialCostState.updatedAt && (
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '500' }}>
                      (Last Updated: {new Date(materialCostState.updatedAt).toLocaleString()})
                    </span>
                  )}
                </div>
                <div style={{ color: '#475569', marginTop: '6px' }}>
                  <strong>How it works:</strong> Rates set here serve as the global factory baseline in Supabase (<code>system_settings.material_cost_settings</code>).
                  Whenever rates are saved, any new <strong>Job Punching &amp; Costing</strong> session automatically pre-fills with these defaults.
                  In Job Punching, <strong>Conversion Charges/kg</strong> and <strong>Fixed Profit/kg</strong> remain editable on a job-specific basis while inheriting these configured defaults.
                </div>
              </div>
            </div>

            {/* Inputs Grid */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '20px', marginBottom: '24px' }}>
              
              {/* Card 1: Lamination Adhesive */}
              <div style={{ background: '#ffffff', border: '1.5px solid #e0e7ff', borderRadius: '12px', padding: '20px', boxShadow: '0 2px 8px rgba(79, 70, 229, 0.05)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.4rem' }}>🧪</span>
                    <div>
                      <div style={{ fontWeight: '800', color: '#312e81', fontSize: '1rem' }}>Lamination Adhesive Rate</div>
                      <div style={{ fontSize: '0.72rem', color: '#6366f1', fontWeight: '600' }}>For L1 &amp; L2 Solventless / Solvent-based passes</div>
                    </div>
                  </div>
                  <span className="badge" style={{ background: '#e0e7ff', color: '#4338ca', fontWeight: '700' }}>
                    Default: ₹ 270/kg
                  </span>
                </div>

                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e293b', display: 'block', marginBottom: '6px' }}>
                    Adhesive Cost per Kg (₹ / kg) <span style={{ color: '#dc2626' }}>*</span>
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: '800', color: '#4338ca', fontSize: '1.1rem' }}>
                      ₹
                    </span>
                    <input 
                      type="number"
                      step="0.5"
                      min="0"
                      className="form-control"
                      style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: '800', color: '#1e1b4b', border: '2px solid #c7d2fe' }}
                      value={materialCostState.adhesiveCostPerKg !== undefined ? materialCostState.adhesiveCostPerKg : ''}
                      onChange={e => handleMaterialCostChange('adhesiveCostPerKg', e.target.value)}
                      placeholder="e.g. 270"
                      required
                    />
                  </div>
                </div>

                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4', margin: 0 }}>
                  Multiplied by <code>Adhesive Consumed (L1 + L2)</code> (kg) in Production Records and added into <strong>Total Ingredients Cost</strong>.
                </p>
              </div>

              {/* Card 2: Paper Core */}
              <div style={{ background: '#ffffff', border: '1.5px solid #d1fae5', borderRadius: '12px', padding: '20px', boxShadow: '0 2px 8px rgba(5, 150, 105, 0.05)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.4rem' }}>📦</span>
                    <div>
                      <div style={{ fontWeight: '800', color: '#064e3b', fontSize: '1rem' }}>Slitting Paper Core Rate</div>
                      <div style={{ fontSize: '0.72rem', color: '#059669', fontWeight: '600' }}>For Slitting &amp; Rewinding finished reels</div>
                    </div>
                  </div>
                  <span className="badge" style={{ background: '#d1fae5', color: '#047857', fontWeight: '700' }}>
                    Default: ₹ 45/kg
                  </span>
                </div>

                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e293b', display: 'block', marginBottom: '6px' }}>
                    Paper Core Cost per Kg (₹ / kg) <span style={{ color: '#dc2626' }}>*</span>
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: '800', color: '#047857', fontSize: '1.1rem' }}>
                      ₹
                    </span>
                    <input 
                      type="number"
                      step="0.5"
                      min="0"
                      className="form-control"
                      style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: '800', color: '#064e3b', border: '2px solid #a7f3d0' }}
                      value={materialCostState.paperCoreCostPerKg !== undefined ? materialCostState.paperCoreCostPerKg : ''}
                      onChange={e => handleMaterialCostChange('paperCoreCostPerKg', e.target.value)}
                      placeholder="e.g. 45"
                      required
                    />
                  </div>
                </div>

                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4', margin: 0 }}>
                  Multiplied by <code>Paper Core Consumed</code> (kg) in Stage 5 Slitting and added into <strong>Total Ingredients Cost</strong>.
                </p>
              </div>

              {/* Card 3: Printing Ink Benchmark */}
              <div style={{ background: '#ffffff', border: '1.5px solid #fef3c7', borderRadius: '12px', padding: '20px', boxShadow: '0 2px 8px rgba(217, 119, 6, 0.05)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.4rem' }}>🎨</span>
                    <div>
                      <div style={{ fontWeight: '800', color: '#78350f', fontSize: '1rem' }}>Liquid Ink Benchmark Rate</div>
                      <div style={{ fontSize: '0.72rem', color: '#d97706', fontWeight: '600' }}>For Gravure Inks &amp; Pre-costing</div>
                    </div>
                  </div>
                  <span className="badge" style={{ background: '#fef3c7', color: '#b45309', fontWeight: '700' }}>
                    Default: ₹ 1,500/kg
                  </span>
                </div>

                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e293b', display: 'block', marginBottom: '6px' }}>
                    Ink Cost per Kg (₹ / kg)
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: '800', color: '#b45309', fontSize: '1.1rem' }}>
                      ₹
                    </span>
                    <input 
                      type="number"
                      step="10"
                      min="0"
                      className="form-control"
                      style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: '800', color: '#78350f', border: '2px solid #fde68a' }}
                      value={materialCostState.liquidInkPrice !== undefined ? materialCostState.liquidInkPrice : ''}
                      onChange={e => handleMaterialCostChange('liquidInkPrice', e.target.value)}
                      placeholder="e.g. 1500"
                    />
                  </div>
                </div>

                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4', margin: 0 }}>
                  Standard reference rate used across Job Punching pre-costing estimates and cylinder ink checks.
                </p>
              </div>

              {/* Printing Solvent Price */}
              <div style={{ background: '#ffffff', border: '1.5px solid #cbd5e1', borderRadius: '12px', padding: '20px', display: 'flex', flexDirection: 'column', justifyContent: 'space-between' }}>
                <div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '8px' }}>
                    <div style={{ width: '32px', height: '32px', borderRadius: '8px', background: '#ecfdf5', display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#059669' }}>
                      <Droplet size={18} />
                    </div>
                    <div>
                      <div style={{ fontWeight: '800', color: '#0f172a', fontSize: '1rem' }}>Printing Solvent Price</div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b' }}>Rate per Kg (Ethyl Acetate / Solvents)</div>
                    </div>
                  </div>

                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: '800', color: '#059669', fontSize: '1.1rem' }}>
                      ₹
                    </span>
                    <input 
                      type="number"
                      step="5"
                      min="0"
                      className="form-control"
                      style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: '800', color: '#065f46', border: '2px solid #a7f3d0' }}
                      value={materialCostState.solventPricePerKg !== undefined ? materialCostState.solventPricePerKg : ''}
                      onChange={e => handleMaterialCostChange('solventPricePerKg', e.target.value)}
                      placeholder="e.g. 150"
                    />
                  </div>
                </div>

                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4', margin: 0 }}>
                  Solvent addition cost added over and above average solid rate to compute total liquid ink and solvent cost.
                </p>
              </div>

              <div style={{ background: '#ffffff', border: '1.5px solid #e2e8f0', borderRadius: '12px', padding: '20px' }}>
                <div style={{ fontWeight: '800', color: '#0f172a', fontSize: '1rem', marginBottom: '8px' }}>Ink purchase quantity</div>
                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4' }}>
                  Suggested ink purchase orders use these kilograms. They are not filled in on the purchase order when this setting is missing.
                </p>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700, marginBottom: '10px' }}>
                  Minimum PO quantity (kg)
                  <input
                    type="number"
                    min="0"
                    step="1"
                    className="form-control"
                    value={materialCostState.minPoQtyKg !== undefined ? materialCostState.minPoQtyKg : ''}
                    onChange={e => handleMaterialCostChange('minPoQtyKg', e.target.value)}
                    required
                  />
                </label>
                <label style={{ display: 'block', fontSize: '0.8rem', fontWeight: 700 }}>
                  Default reorder level (kg)
                  <input
                    type="number"
                    min="0"
                    step="1"
                    className="form-control"
                    value={materialCostState.defaultReorderLevelKg !== undefined ? materialCostState.defaultReorderLevelKg : ''}
                    onChange={e => handleMaterialCostChange('defaultReorderLevelKg', e.target.value)}
                    required
                  />
                </label>
              </div>

              {/* Card 4: Default Conversion Charges / kg */}
              <div style={{ background: '#ffffff', border: '1.5px solid #e2e8f0', borderRadius: '12px', padding: '20px', boxShadow: '0 2px 8px rgba(15, 23, 42, 0.05)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.4rem' }}>⚙️</span>
                    <div>
                      <div style={{ fontWeight: '800', color: '#0f172a', fontSize: '1rem' }}>Default Conversion Charges</div>
                      <div style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '600' }}>Factory operations, labor, electricity &amp; packing</div>
                    </div>
                  </div>
                  <span className="badge" style={{ background: '#f1f5f9', color: '#334155', fontWeight: '700' }}>
                    Default: ₹ 45/kg
                  </span>
                </div>

                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e293b', display: 'block', marginBottom: '6px' }}>
                    Conversion Charges per Kg (₹ / kg) <span style={{ color: '#dc2626' }}>*</span>
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: '800', color: '#334155', fontSize: '1.1rem' }}>
                      ₹
                    </span>
                    <input 
                      type="number"
                      step="0.5"
                      min="0"
                      className="form-control"
                      style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: '800', color: '#0f172a', border: '2px solid #cbd5e1' }}
                      value={materialCostState.conversionChargesPerKg !== undefined ? materialCostState.conversionChargesPerKg : ''}
                      onChange={e => handleMaterialCostChange('conversionChargesPerKg', e.target.value)}
                      placeholder="e.g. 45"
                      required
                    />
                  </div>
                </div>

                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4', margin: 0 }}>
                  Pre-filled in <strong>Job Punching &amp; Costing</strong> Live Breakdown. Added to RM Cost to derive Minimum Selling Price. Editable per job.
                </p>
              </div>

              {/* Card 5: Default Fixed Profit / kg */}
              <div style={{ background: '#ffffff', border: '1.5px solid #bbf7d0', borderRadius: '12px', padding: '20px', boxShadow: '0 2px 8px rgba(16, 185, 129, 0.05)' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <span style={{ fontSize: '1.4rem' }}>📈</span>
                    <div>
                      <div style={{ fontWeight: '800', color: '#065f46', fontSize: '1rem' }}>Default Fixed Profit / kg</div>
                      <div style={{ fontSize: '0.72rem', color: '#059669', fontWeight: '600' }}>Target operating margin per finished kg</div>
                    </div>
                  </div>
                  <span className="badge" style={{ background: '#dcfce7', color: '#15803d', fontWeight: '700' }}>
                    Default: ₹ 25/kg
                  </span>
                </div>

                <div className="form-group" style={{ marginBottom: '10px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e293b', display: 'block', marginBottom: '6px' }}>
                    Fixed Profit per Kg (₹ / kg) <span style={{ color: '#dc2626' }}>*</span>
                  </label>
                  <div style={{ position: 'relative' }}>
                    <span style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', fontWeight: '800', color: '#15803d', fontSize: '1.1rem' }}>
                      ₹
                    </span>
                    <input 
                      type="number"
                      step="0.5"
                      min="0"
                      className="form-control"
                      style={{ paddingLeft: '32px', fontSize: '1.15rem', fontWeight: '800', color: '#065f46', border: '2px solid #86efac' }}
                      value={materialCostState.fixedProfitPerKg !== undefined ? materialCostState.fixedProfitPerKg : ''}
                      onChange={e => handleMaterialCostChange('fixedProfitPerKg', e.target.value)}
                      placeholder="e.g. 25"
                      required
                    />
                  </div>
                </div>

                <p style={{ fontSize: '0.75rem', color: '#64748b', lineHeight: '1.4', margin: 0 }}>
                  Pre-filled in <strong>Job Punching &amp; Costing</strong> Live Breakdown. Added to RM Cost and Conversion Charges to compute Minimum Selling Price/kg.
                </p>
              </div>

            </div>

            {/* Live Impact Preview Card */}
            {(() => {
              const testAdhKg = 90;
              const testCoreKg = 10;
              const testAdhRate = Number(materialCostState.adhesiveCostPerKg) || 0;
              const testCoreRate = Number(materialCostState.paperCoreCostPerKg) || 0;
              const adhCost = testAdhKg * testAdhRate;
              const coreCost = testCoreKg * testCoreRate;
              const totalAdded = adhCost + coreCost;

              const benchmarkRmPerKg = 185;
              const convPerKg = Number(materialCostState.conversionChargesPerKg) || 45;
              const profitPerKg = Number(materialCostState.fixedProfitPerKg) || 25;
              const minSellingPrice = benchmarkRmPerKg + convPerKg + profitPerKg;

              return (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                  {/* Costing & Selling Price Derivation Preview */}
                  <div style={{ background: '#f0fdf4', border: '1.5px solid #86efac', borderRadius: '12px', padding: '18px 24px' }}>
                    <div style={{ fontSize: '0.82rem', fontWeight: '800', color: '#166534', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '10px' }}>
                      🏁 Minimum Selling Price Derivation Benchmark (Example Job: ₹ {benchmarkRmPerKg}/kg Raw Material Cost)
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', fontSize: '0.88rem', alignItems: 'center' }}>
                      <div>
                        <span style={{ color: '#166534' }}>Raw Material Cost:</span>{' '}
                        <strong>₹ {benchmarkRmPerKg.toFixed(2)} / kg</strong>
                      </div>
                      <div>
                        <span style={{ color: '#166534' }}>+ Conversion Charges:</span>{' '}
                        <strong>₹ {convPerKg.toFixed(2)} / kg</strong>
                      </div>
                      <div>
                        <span style={{ color: '#166534' }}>+ Fixed Profit:</span>{' '}
                        <strong>₹ {profitPerKg.toFixed(2)} / kg</strong>
                      </div>
                      <div style={{ borderLeft: '2px solid #86efac', paddingLeft: '16px' }}>
                        <span style={{ color: '#166534', fontWeight: '700' }}>= Minimum Selling Price:</span>{' '}
                        <strong style={{ fontSize: '1.25rem', color: '#15803d' }}>₹ {minSellingPrice.toFixed(2)} / kg</strong>
                      </div>
                    </div>
                  </div>
                  {/* Production Ingredients Example */}
                  <div style={{ background: '#f8fafc', border: '1.5px solid #e2e8f0', borderRadius: '12px', padding: '16px 24px' }}>
                    <div style={{ fontSize: '0.8rem', fontWeight: '700', color: '#475569', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '8px' }}>
                      🧪 Production Ingredients Batch Example ({testAdhKg} kg Adhesive + {testCoreKg} kg Paper Core)
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px', fontSize: '0.85rem' }}>
                      <div>
                        <span style={{ color: '#64748b' }}>Adhesive:</span>{' '}
                        <strong>{testAdhKg} kg × ₹ {testAdhRate}/kg = ₹ {adhCost.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                      </div>
                      <div>
                        <span style={{ color: '#64748b' }}>Paper Core:</span>{' '}
                        <strong>{testCoreKg} kg × ₹ {testCoreRate}/kg = ₹ {coreCost.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                      </div>
                      <div style={{ borderLeft: '2px solid #cbd5e1', paddingLeft: '16px' }}>
                        <span style={{ color: '#475569', fontWeight: '700' }}>Total Added to Record:</span>{' '}
                        <strong style={{ color: '#1e293b' }}>+ ₹ {totalAdded.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</strong>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })()}

          </form>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB: INVENTORY AGEING ALERTS & FIFO CONSUMPTION SETTINGS */}
      {/* ========================================================================= */}
      {activeTab === 'dispatch_gain_loss' && (
        canSeePackingGainLoss(currentUser)
          ? <DispatchGainLossSettings />
          : (
            <div data-testid="dispatch-gain-loss-settings-hidden" className="glass-panel" style={{ padding: '24px', color: '#334155' }}>
              Only an Admin can change the dispatch packing gain/loss alert.
            </div>
          )
      )}

      {activeTab === 'wastage_allowances' && (
        <WastageAllowancesSettings
          currentUser={currentUser}
          allowances={wastageAllowances}
          onSave={onSaveWastageAllowances}
        />
      )}

      {activeTab === 'inventory_ageing' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <form onSubmit={handleSaveAgeingSettings} className="glass-panel" style={{ padding: '28px' }}>
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '16px', marginBottom: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <Clock size={22} style={{ color: '#0284c7' }} /> Inventory Ageing Alert Thresholds & FIFO Rules
                </h3>
                <p style={{ fontSize: '0.85rem', color: '#64748b', marginTop: '2px' }}>
                  Set maximum storage days before an Ageing Alert is triggered for each inventory category. All older stock is prioritized for consumption first (FIFO).
                </p>
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button type="button" className="btn-secondary" onClick={handleResetAgeingSettings} style={{ fontSize: '0.8rem' }}>
                  <RefreshCw size={14} /> Reset Defaults
                </button>
                <button type="submit" className="btn-primary" style={{ fontSize: '0.85rem' }}>
                  <Check size={16} /> Save Ageing Settings
                </button>
              </div>
            </div>

            {/* FIFO Enforcement Switch Banner */}
            <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '16px 20px', marginBottom: '24px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '16px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <div style={{ background: '#e0f2fe', color: '#0284c7', padding: '10px', borderRadius: '10px' }}>
                  <AlertTriangle size={20} />
                </div>
                <div>
                  <h4 style={{ fontSize: '0.95rem', fontWeight: '800', color: '#0f172a', margin: 0 }}>
                    Strict FIFO Consumption & Over-Aged Stock Warnings
                  </h4>
                  <p style={{ fontSize: '0.82rem', color: '#475569', margin: '2px 0 0' }}>
                    When enabled, the ERP will warn store operators if attempting to issue a newer batch when older stock of the same item exists.
                  </p>
                </div>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontWeight: '700', fontSize: '0.85rem' }}>
                <input
                  type="checkbox"
                  checked={!!ageingSettings.enforceFifoStrictly}
                  onChange={e => setAgeingSettings(prev => ({ ...prev, enforceFifoStrictly: e.target.checked }))}
                  style={{ width: '18px', height: '18px', accentColor: '#0284c7' }}
                />
                Enforce Strict FIFO Warning
              </label>
            </div>

            {/* Category Threshold Grid */}
            <h4 style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a', marginBottom: '16px' }}>
              Category-wise Max Allowed Storage Days
            </h4>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(320px, 1fr))', gap: '16px', marginBottom: '24px' }}>
              {[
                { key: "Film Substrates", label: "Film Substrates (PET, BOPP, LDPE, MetPET)", icon: "🎞️" },
                { key: "Semi-Finished Goods (SFG)", label: "Semi-Finished Goods (SFG Rolls)", icon: "🔄" },
                { key: "Finished Goods (FG)", label: "Finished Goods (FG / Pouches / Rolls)", icon: "📦" },
                { key: "Printing Inks", label: "Printing Inks (NC, Vinyl, PU Inks)", icon: "🎨" },
                { key: "Chemicals & Solvents", label: "Chemicals & Solvents (Ethyl Acetate, Toluene)", icon: "🧪" },
                { key: "Adhesives & Hardener", label: "Adhesives & Hardener", icon: "💧" },
                { key: "Doctor Blades & Wipers", label: "Doctor Blades & Wipers", icon: "🔪" },
                { key: "Rollers & Sleeves", label: "Rollers & Sleeves", icon: "🛞" },
                { key: "Machine Spare Parts", label: "Machine Spare Parts", icon: "⚙️" },
                { key: "Lubricants & Oils", label: "Lubricants & Oils", icon: "🛢️" },
                { key: "Tapes & Consumables", label: "Tapes & Consumables", icon: "🏷️" },
                { key: "Safety Gear (PPE)", label: "Safety Gear (PPE)", icon: "🥽" },
                { key: "Packaging & Cores", label: "Packaging Materials & Paper Cores", icon: "📦" },
                { key: "Rotogravure Cylinders", label: "Rotogravure Cylinders", icon: "🛢️" },
                { key: "Other Raw Materials", label: "Other Raw Materials", icon: "🧱" },
                { key: "defaultDays", label: "Default Fallback (Uncategorized Stock)", icon: "⏱️" }
              ].map(cat => (
                <div key={cat.key} style={{ background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '10px', padding: '14px 16px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', boxShadow: '0 1px 2px rgba(0,0,0,0.03)' }}>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: '700', color: '#0f172a' }}>
                      <span style={{ marginRight: '6px' }}>{cat.icon}</span> {cat.label}
                    </div>
                    <div style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '2px' }}>
                      Alert triggered after storage &gt; {ageingSettings[cat.key] !== undefined ? ageingSettings[cat.key] : 90} days
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <input
                      type="number"
                      min="1"
                      max="1095"
                      className="form-control"
                      style={{ width: '80px', padding: '6px 10px', textAlign: 'center', fontWeight: '800', fontSize: '0.9rem' }}
                      value={ageingSettings[cat.key] !== undefined ? ageingSettings[cat.key] : 90}
                      onChange={e => handleAgeingCategoryChange(cat.key, e.target.value)}
                    />
                    <span style={{ fontSize: '0.78rem', color: '#64748b', fontWeight: '600' }}>Days</span>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', borderTop: '1px solid var(--border-color)', paddingTop: '20px' }}>
              <button type="button" className="btn-secondary" onClick={handleResetAgeingSettings}>
                Reset to Defaults
              </button>
              <button type="submit" className="btn-primary">
                <Check size={16} /> Save All Ageing Settings
              </button>
            </div>
          </form>
        </div>
      )}


      {/* ========================================================================= */}
      {/* TAB 2: SMTP SERVER CONFIGURATION & DEPARTMENT ROUTING */}
      {/* ========================================================================= */}
      {activeTab === 'email_config' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          <form onSubmit={handleSaveEmailSettings} className="glass-panel" style={{ padding: '28px' }}>
            <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '16px', marginBottom: '24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: '900', color: 'var(--primary-brand)', display: 'flex', alignItems: 'center', gap: '10px' }}>
                  <Server size={22} /> SMTP Mail Server Gateway & Security Credentials
                </h3>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '2px' }}>
                  Configure Hostinger or custom corporate SMTP gateway to dispatch transactional emails.
                </p>
              </div>
              <button type="button" className="btn-secondary" onClick={handleResetEmailSettings} style={{ fontSize: '0.8rem' }}>
                <RefreshCw size={14} /> Reset SMTP Defaults
              </button>
            </div>

            <div className="form-grid-3" style={{ gap: '20px', marginBottom: '24px' }}>
              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>SMTP Server Host Hostname *</label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. smtp.hostinger.com"
                  value={emailSettings.smtpHost}
                  onChange={e => setEmailSettings({ ...emailSettings, smtpHost: e.target.value })}
                  required
                />
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>SMTP Port Number *</label>
                <input
                  type="number"
                  className="form-control"
                  placeholder="465 (SSL) or 587 (TLS)"
                  value={emailSettings.smtpPort}
                  onChange={e => setEmailSettings({ ...emailSettings, smtpPort: Number(e.target.value) })}
                  required
                />
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>Sender Display Name *</label>
                <input
                  type="text"
                  className="form-control"
                  placeholder="e.g. Samyak International ERP"
                  value={emailSettings.senderName}
                  onChange={e => setEmailSettings({ ...emailSettings, senderName: e.target.value })}
                  required
                />
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>SMTP Username / Work Email *</label>
                <input
                  type="email"
                  className="form-control"
                  placeholder="admin@samyakinternational.in"
                  value={emailSettings.smtpUser}
                  onChange={e => setEmailSettings({ ...emailSettings, smtpUser: e.target.value })}
                  required
                />
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>SMTP Password</label>
                <p style={{ margin: '6px 0 0', fontSize: '0.85rem', color: '#475569', lineHeight: 1.5 }}>
                  The mailbox password is the server environment variable SMTP_PASS on Vercel. It is not stored in the database or in this browser.
                </p>
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>Security Encryption Mode</label>
                <SearchableSelect
                  className="form-control"
                  value={emailSettings.smtpSecure ? 'SSL' : 'TLS'}
                  onChange={e => setEmailSettings({ ...emailSettings, smtpSecure: e.target.value === 'SSL' })}
                >
                  <option value="SSL">SSL / TLS (Port 465 - Recommended)</option>
                  <option value="TLS">STARTTLS / Plain (Port 587)</option>
                </SearchableSelect>
              </div>
            </div>

            {/* Department Recipient Email Routing */}
            <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '10px', border: '1px solid #e2e8f0', marginBottom: '24px' }}>
              <h4 style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a', marginBottom: '14px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Mail size={18} style={{ color: '#0284c7' }} /> Department Recipient Email Routing Rules
              </h4>

              <div className="form-grid-2" style={{ gap: '16px' }}>
                <div>
                  <label className="form-label">System Executive Admin Email</label>
                  <input
                    type="email"
                    className="form-control"
                    value={emailSettings.adminEmail}
                    onChange={e => setEmailSettings({ ...emailSettings, adminEmail: e.target.value })}
                  />
                  <small style={{ color: '#64748b', fontSize: '0.75rem' }}>Receives order creations, production submissions & critical stock alerts</small>
                </div>

                <div>
                  <label className="form-label">Plant Manager Email</label>
                  <input
                    type="email"
                    className="form-control"
                    value={emailSettings.plantManagerEmail}
                    onChange={e => setEmailSettings({ ...emailSettings, plantManagerEmail: e.target.value })}
                  />
                  <small style={{ color: '#64748b', fontSize: '0.75rem' }}>Receives production record approvals & shop floor notifications</small>
                </div>

                <div>
                  <label className="form-label">Purchase Department Email</label>
                  <input
                    type="email"
                    className="form-control"
                    value={emailSettings.purchaseEmail}
                    onChange={e => setEmailSettings({ ...emailSettings, purchaseEmail: e.target.value })}
                  />
                  <small style={{ color: '#64748b', fontSize: '0.75rem' }}>Receives purchase indents, PO copies & low stock alerts</small>
                </div>

                <div>
                  <label className="form-label">Dispatch / Logistics Email</label>
                  <input
                    type="email"
                    className="form-control"
                    value={emailSettings.dispatchEmail}
                    onChange={e => setEmailSettings({ ...emailSettings, dispatchEmail: e.target.value })}
                  />
                  <small style={{ color: '#64748b', fontSize: '0.75rem' }}>Receives shipping notices and completed job dispatch logs</small>
                </div>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
              <button type="submit" className="btn-primary" style={{ padding: '10px 24px' }}>
                <Check size={18} /> Save SMTP Gateway & Routing Rules
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB 3: CONFIGURABLE EMAIL TEMPLATES & LIVE VISUAL PREVIEW */}
      {/* ========================================================================= */}
      {activeTab === 'email_templates' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
          
          {/* Template Selection Toolbar */}
          <div className="glass-panel" style={{ padding: '16px 24px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '16px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
              <label style={{ fontWeight: '800', fontSize: '0.9rem', color: '#0f172a' }}>
                Select Email Event Template:
              </label>
              <SearchableSelect
                className="form-control"
                style={{ width: '340px' }}
                triggerStyle={{ fontWeight: '700', color: '#0f172a', background: '#ffffff', border: '1px solid #0284c7' }}
                value={selectedTemplateKey}
                onChange={e => setSelectedTemplateKey(e.target.value)}
              >
                {Object.values(emailTemplates).map(tmpl => (
                  <option key={tmpl.key} value={tmpl.key}>
                    {tmpl.name} ({tmpl.enabled ? 'Enabled' : 'Disabled'})
                  </option>
                ))}
              </SearchableSelect>
            </div>

            <div style={{ display: 'flex', gap: '10px' }}>
              <button type="button" className="btn-secondary" onClick={handleResetTemplates} style={{ fontSize: '0.8rem' }}>
                <RefreshCw size={14} /> Reset All Templates to Factory Default
              </button>
              <button type="button" className="btn-primary" onClick={handleSaveTemplates} style={{ padding: '8px 20px' }}>
                <Check size={16} /> Save All Email Templates
              </button>
            </div>
          </div>

          {/* Grid Layout: Editor on Left, Live HTML Visualizer on Right */}
          <div style={{ display: 'grid', gridTemplateColumns: '1.2fr 1fr', gap: '24px' }}>
            
            {/* LEFT SIDE: TEMPLATE EDITOR FORM */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '12px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '1.05rem', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Edit3 size={18} style={{ color: 'var(--primary-brand)' }} /> Edit Template: {currentTemplate.name}
                </h3>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <label style={{ fontSize: '0.8rem', fontWeight: '700', cursor: 'pointer', color: currentTemplate.enabled ? '#059669' : '#dc2626' }}>
                    {currentTemplate.enabled ? '● Active Notification' : '○ Disabled'}
                  </label>
                  <input
                    type="checkbox"
                    checked={!!currentTemplate.enabled}
                    onChange={e => handleUpdateCurrentTemplate('enabled', e.target.checked)}
                    style={{ cursor: 'pointer', width: '18px', height: '18px' }}
                  />
                </div>
              </div>

              {/* Dynamic Variables Quick-Insert Chips */}
              <div style={{ background: '#f1f5f9', padding: '12px 14px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                <span style={{ fontSize: '0.78rem', fontWeight: '800', color: '#475569', display: 'block', marginBottom: '6px' }}>
                  ⚡ Available Variables for {currentTemplate.name}:
                </span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
                  {(templatePlaceholders[selectedTemplateKey] || []).map(chip => (
                    <span
                      key={chip}
                      style={{ background: '#ffffff', border: '1px solid #94a3b8', color: '#0284c7', fontSize: '0.75rem', fontWeight: '700', padding: '2px 8px', borderRadius: '4px', cursor: 'pointer' }}
                      title={`Click to copy placeholder ${chip}`}
                      onClick={() => {
                        navigator.clipboard.writeText(chip);
                        alert(`Copied ${chip} to clipboard!`);
                      }}
                    >
                      {chip}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>Email Subject Line *</label>
                <input
                  type="text"
                  className="form-control"
                  style={{ fontWeight: '700', color: '#0f172a' }}
                  value={currentTemplate.subject || ''}
                  onChange={e => handleUpdateCurrentTemplate('subject', e.target.value)}
                  required
                />
              </div>

              <div className="form-grid-2" style={{ gap: '12px' }}>
                <div>
                  <label className="form-label" style={{ fontWeight: '700' }}>Badge Label Text</label>
                  <input
                    type="text"
                    className="form-control"
                    value={currentTemplate.badgeText || ''}
                    onChange={e => handleUpdateCurrentTemplate('badgeText', e.target.value)}
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700' }}>Badge Color Hex</label>
                  <div style={{ display: 'flex', gap: '8px' }}>
                    <input
                      type="color"
                      style={{ width: '42px', height: '38px', border: 'none', background: 'none', cursor: 'pointer' }}
                      value={currentTemplate.badgeBgColor || '#0284c7'}
                      onChange={e => handleUpdateCurrentTemplate('badgeBgColor', e.target.value)}
                    />
                    <input
                      type="text"
                      className="form-control"
                      value={currentTemplate.badgeBgColor || '#0284c7'}
                      onChange={e => handleUpdateCurrentTemplate('badgeBgColor', e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="form-grid-2" style={{ gap: '12px' }}>
                <div>
                  <label className="form-label" style={{ fontWeight: '700' }}>Primary Recipient (To Email)</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. admin@samyakinternational.in"
                    value={currentTemplate.toEmail || ''}
                    onChange={e => handleUpdateCurrentTemplate('toEmail', e.target.value)}
                  />
                </div>

                <div>
                  <label className="form-label" style={{ fontWeight: '700' }}>Copy Recipient (CC Email)</label>
                  <input
                    type="text"
                    className="form-control"
                    placeholder="e.g. plant.manager@samyakinternational.in"
                    value={currentTemplate.ccEmail || ''}
                    onChange={e => handleUpdateCurrentTemplate('ccEmail', e.target.value)}
                  />
                </div>
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>Email Body Message (HTML Format)</label>
                <textarea
                  className="form-control"
                  rows={8}
                  style={{ fontFamily: 'monospace', fontSize: '0.82rem', lineHeight: '1.4' }}
                  value={currentTemplate.contentHtml || ''}
                  onChange={e => handleUpdateCurrentTemplate('contentHtml', e.target.value)}
                />
              </div>

              <div>
                <label className="form-label" style={{ fontWeight: '700' }}>Footer Note / Company Disclaimer</label>
                <textarea
                  className="form-control"
                  rows={2}
                  style={{ fontSize: '0.8rem' }}
                  value={currentTemplate.footerNote || ''}
                  onChange={e => handleUpdateCurrentTemplate('footerNote', e.target.value)}
                />
              </div>

              {/* Test Email Dispatch Card */}
              <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '8px', border: '1px solid #cbd5e1', marginTop: '10px' }}>
                <h5 style={{ fontSize: '0.88rem', fontWeight: '800', color: '#0f172a', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <Send size={15} style={{ color: '#0284c7' }} /> Live Test Email Dispatcher
                </h5>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    type="email"
                    className="form-control"
                    placeholder="Enter test recipient email..."
                    value={testEmailRecipient}
                    onChange={e => setTestEmailRecipient(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-primary"
                    style={{ padding: '8px 16px', whiteSpace: 'nowrap', fontSize: '0.82rem' }}
                    onClick={handleSendTestEmail}
                    disabled={isSendingTest}
                  >
                    {isSendingTest ? 'Sending...' : 'Send Test Mail'}
                  </button>
                </div>

                {testResult && (
                  <div style={{ marginTop: '10px', padding: '8px 12px', borderRadius: '6px', fontSize: '0.8rem', background: testResult.success ? '#ecfdf5' : '#fef2f2', color: testResult.success ? '#047857' : '#991b1b', border: testResult.success ? '1px solid #a7f3d0' : '1px solid #fecaca' }}>
                    {testResult.success ? `✅ Test email accepted for ${testResult.deliveredTo || testEmailRecipient}.` : `❌ Dispatch failed: ${testResult.message}`}
                  </div>
                )}
              </div>
            </div>

            {/* RIGHT SIDE: LIVE HTML EMAIL INBOX PREVIEW */}
            <div className="glass-panel" style={{ padding: '24px', display: 'flex', flexDirection: 'column', background: '#e2e8f0' }}>
              <div style={{ borderBottom: '1px solid #cbd5e1', paddingBottom: '12px', marginBottom: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <h3 style={{ fontSize: '1rem', fontWeight: '800', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Eye size={18} style={{ color: '#0284c7' }} /> Real-Time Email Visualizer
                </h3>
                <span style={{ fontSize: '0.72rem', background: '#0284c7', color: '#ffffff', padding: '2px 8px', borderRadius: '12px', fontWeight: '700' }}>
                  Live Inbox View
                </span>
              </div>

              {/* Simulated Email Envelope Header */}
              <div style={{ background: '#ffffff', padding: '12px 16px', borderRadius: '8px 8px 0 0', borderBottom: '1px solid #e2e8f0', fontSize: '0.8rem' }}>
                <div><strong>To:</strong> {currentTemplate.toEmail || 'admin@samyakinternational.in'} {currentTemplate.ccEmail ? `(CC: ${currentTemplate.ccEmail})` : ''}</div>
                <div style={{ marginTop: '4px' }}><strong>Subject:</strong> <span style={{ color: '#0f172a', fontWeight: '700' }}>{previewSubject}</span></div>
              </div>

              {/* Rendered HTML Container */}
              <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '0 0 8px 8px', overflowY: 'auto', maxHeight: '680px' }}>
                <div style={{ background: '#ffffff', borderRadius: '12px', border: '1px solid #cbd5e1', overflow: 'hidden', boxShadow: '0 4px 12px rgba(0,0,0,0.06)' }}>
                  {/* Top Branding Header */}
                  <div style={{ background: '#0f172a', color: '#ffffff', padding: '20px', textAlign: 'center', borderBottom: `3px solid ${currentTemplate.badgeBgColor || '#0284c7'}` }}>
                    <h1 style={{ margin: 0, fontSize: '18px', fontWeight: '800', letterSpacing: '-0.3px' }}>Samyak International Ltd</h1>
                    <p style={{ margin: '4px 0 0', fontSize: '11px', color: '#94a3b8' }}>Flexible Packaging Manufacturing ERP • Action Task Notification System</p>
                  </div>

                  {/* Body Content */}
                  <div style={{ padding: '24px' }}>
                    <div style={{ display: 'inline-block', padding: '4px 12px', borderRadius: '20px', fontSize: '10px', fontWeight: '800', color: '#ffffff', textTransform: 'uppercase', letterSpacing: '0.05em', marginBottom: '12px', backgroundColor: currentTemplate.badgeBgColor || '#0284c7' }}>
                      {previewBadge}
                    </div>
                    <h2 style={{ fontSize: '16px', fontWeight: '800', color: '#0f172a', marginTop: 0, marginBottom: '14px', lineHeight: '1.3' }}>
                      {previewTitle}
                    </h2>
                    
                    <div 
                      dangerouslySetInnerHTML={{ __html: previewBody }} 
                      style={{ fontSize: '13px', color: '#334155', lineHeight: '1.5' }}
                    />
                  </div>

                  {/* Footer Note */}
                  <div style={{ background: '#f8fafc', padding: '16px', textAlign: 'center', fontSize: '11px', color: '#64748b', borderTop: '1px solid #e2e8f0', lineHeight: '1.6', whiteSpace: 'pre-line' }}>
                    {previewFooter}
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* EDIT MACHINE SPECS MODAL */}
      {editingMachine && (
        <div className="modal-overlay">
          <div className="modal-container" style={{ maxWidth: '540px' }}>
            <div className="modal-header">
              <h3 style={{ fontSize: '1.1rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Cpu size={20} style={{ color: 'var(--primary-brand)' }} /> {editingMachine?.isNew ? 'Add New Plant Machine' : 'Edit Machine Technical Specifications'}
              </h3>
              <button type="button" className="btn-icon" onClick={() => setEditingMachine(null)}>
                <X size={18} />
              </button>
            </div>

            <form onSubmit={handleSaveEditMachine} className="modal-body">
              <div className="form-group">
                <label>Machine Name / Code *</label>
                <input 
                  type="text" 
                  className="form-control" 
                  value={editMachineName} 
                  onChange={e => setEditMachineName(e.target.value)} 
                  required 
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="form-group">
                  <label>Machine Category / Type</label>
                  <SearchableSelect className="form-control" value={editMachineType} onChange={e => setEditMachineType(e.target.value)}>
                    <option value="Rotogravure">Rotogravure Printing Press</option>
                    <option value="Flexographic">Flexographic Printing Press</option>
                    <option value="Lamination">Solventless / Solvent Laminator</option>
                    <option value="Slitting">High Speed Doctor Slitter</option>
                    <option value="Pouching">Pouch Making / Center Seal Machine</option>
                    <option value="Extrusion">Blown Film Extruder</option>
                  </SearchableSelect>
                </div>

                <div className="form-group">
                  <label>Color Stations</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={editMachineColors} 
                    onChange={e => setEditMachineColors(e.target.value)} 
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="form-group">
                  <label>Max Mechanical Speed (m/min)</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={editMachineSpeed} 
                    onChange={e => setEditMachineSpeed(e.target.value)} 
                  />
                </div>

                <div className="form-group">
                  <label>Max Web Width (mm)</label>
                  <input 
                    type="number" 
                    className="form-control" 
                    value={editMachineWidth} 
                    onChange={e => setEditMachineWidth(e.target.value)} 
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div className="form-group">
                  <label>Plant Location / Bay</label>
                  <input 
                    type="text" 
                    className="form-control" 
                    placeholder="e.g. Bay 1 - Rotogravure Hall"
                    value={editMachineLocation} 
                    onChange={e => setEditMachineLocation(e.target.value)} 
                  />
                </div>

                <div className="form-group">
                  <label>Operational Status</label>
                  <SearchableSelect className="form-control" value={editMachineStatus} onChange={e => setEditMachineStatus(e.target.value)}>
                    <option value="Active">Active</option>
                    <option value="Maintenance">Maintenance</option>
                    <option value="Inactive">Inactive</option>
                  </SearchableSelect>
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '20px' }}>
                <button type="button" className="btn-secondary" onClick={() => setEditingMachine(null)}>Cancel</button>
                <button type="submit" className="btn-primary">
                  <Check size={16} /> Save Machine Specs
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {/* ========================================================================= */}
      {/* TAB 5: FILM SUBSTRATES & DENSITIES MASTER DATA */}
      {/* ========================================================================= */}
      {activeTab === 'film_substrates' && (
        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '24px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                🎞️ Film Substrates & Physical Density Master
              </h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '0.83rem', color: '#64748b' }}>
                System-wide controlled list of film substrate types and physical densities (g/cm³). The press-run meters check uses a roll or stock-item density first, then this list. Add CCPET or Nylon here to override the built-in 1.40 and 1.14.
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button
                type="button"
                className="btn-secondary"
                style={{ fontSize: '0.8rem', fontWeight: '700', padding: '7px 12px' }}
                onClick={handleResetSubstratesToDefault}
                title="Restore factory default substrates list"
              >
                <RefreshCw size={14} style={{ marginRight: '6px' }} /> Reset to Defaults
              </button>
              <button
                type="button"
                className="btn-primary"
                style={{ fontSize: '0.8rem', fontWeight: '700', padding: '7px 14px', background: '#0284c7', borderColor: '#0284c7' }}
                onClick={() => handleOpenSubstrateModal()}
              >
                <Plus size={15} style={{ marginRight: '6px' }} /> Add Film Substrate
              </button>
            </div>
          </div>

          {/* Substrates Table */}
          <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr style={{ background: '#0f172a', color: '#ffffff', textAlign: 'left', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <th style={{ padding: '10px 14px', width: '50px' }}>#</th>
                  <th style={{ padding: '10px 14px' }}>Substrate Name</th>
                  <th style={{ padding: '10px 14px', width: '150px' }}>Density (g/cm³)</th>
                  <th style={{ padding: '10px 14px', width: '160px' }}>Substrate Family</th>
                  <th style={{ padding: '10px 14px' }}>Application Description</th>
                  <th style={{ padding: '10px 14px', width: '100px', textAlign: 'center' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filmSubstrates.map((sub, idx) => (
                  <tr key={sub.id || idx} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                    <td style={{ padding: '10px 14px', fontWeight: '700', color: '#64748b' }}>{idx + 1}</td>
                    <td style={{ padding: '10px 14px', fontWeight: '800', color: '#0f172a' }}>{sub.name}</td>
                    <td style={{ padding: '10px 14px' }}>
                      <span style={{ fontWeight: '800', color: '#0369a1', background: '#e0f2fe', padding: '3px 10px', borderRadius: '6px', fontSize: '0.82rem', fontFamily: 'monospace' }}>
                        {sub.density} g/cm³
                      </span>
                    </td>
                    <td style={{ padding: '10px 14px' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: '700', color: '#475569', background: '#f1f5f9', border: '1px solid #cbd5e1', padding: '2px 8px', borderRadius: '4px' }}>
                        {sub.category || 'Flexible Film'}
                      </span>
                    </td>
                    <td style={{ padding: '10px 14px', color: '#64748b', fontSize: '0.82rem' }}>{sub.description || '—'}</td>
                    <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                      <div style={{ display: 'flex', justifyContent: 'center', gap: '8px' }}>
                        <button
                          type="button"
                          onClick={() => handleOpenSubstrateModal(sub)}
                          style={{ border: 'none', background: 'transparent', color: '#0284c7', cursor: 'pointer', padding: '4px' }}
                          title="Edit Substrate"
                        >
                          <Edit3 size={16} />
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSubstrateItem(sub.id, sub.name)}
                          style={{ border: 'none', background: 'transparent', color: '#ef4444', cursor: 'pointer', padding: '4px' }}
                          title="Delete Substrate"
                        >
                          <Trash2 size={16} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Add/Edit Film Substrate */}
      {isSubstrateModalOpen && (
        <div data-modal-root="" data-modal-backdrop="" style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <div style={{ background: '#ffffff', borderRadius: '14px', width: '100%', maxWidth: '520px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)', border: '1px solid #cbd5e1' }}>
            <div style={{ background: '#0f172a', color: '#ffffff', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800', fontSize: '1rem' }}>
                🎞️ {editingSubstrate ? 'Edit Film Substrate' : 'Add New Film Substrate'}
              </div>
              <button type="button" data-modal-dismiss="" aria-label="Close" onClick={() => setIsSubstrateModalOpen(false)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveSubstrateSubmit} style={{ padding: '20px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Substrate Name <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <input
                    type="text"
                    required
                    className="form-control"
                    placeholder="e.g. PET / BOPP / LLDPE / Metallized BOPP"
                    value={subName}
                    onChange={e => setSubName(e.target.value)}
                  />
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Specific Density (g/cm³) <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <input
                    type="number"
                    step="0.001"
                    min="0.1"
                    max="10"
                    required
                    className="form-control"
                    placeholder="e.g. 1.40 (PET) / 0.91 (BOPP) / 0.93 (LDPE) / 2.70 (Foil)"
                    value={subDensity}
                    onChange={e => setSubDensity(e.target.value)}
                  />
                  <span style={{ fontSize: '0.72rem', color: '#64748b', marginTop: '4px', display: 'block' }}>
                    Used directly in formula: Length (M) = (Weight_kg × 1,000,000) / (Width_mm × Micron × Density_g_cc)
                  </span>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Material Category
                  </label>
                  <SearchableSelect
                    className="form-control"
                    value={subCategory}
                    onChange={e => setSubCategory(e.target.value)}
                  >
                    <option value="Polyester">Polyester (PET)</option>
                    <option value="Polypropylene">Polypropylene (BOPP/CPP)</option>
                    <option value="Polyethylene">Polyethylene (LDPE/LLDPE/HDPE)</option>
                    <option value="Metallized Film">Metallized Film (METPET/METBOPP/METCPP)</option>
                    <option value="Foil & Metal">Foil & Metal (Aluminium Foil)</option>
                    <option value="Cellulosic Paper">Cellulosic Paper (Kraft/Maplitho)</option>
                    <option value="Vinyl">Vinyl (PVC)</option>
                    <option value="Bio / Specialty">Bio / Specialty Substrate</option>
                  </SearchableSelect>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Description / Application Notes
                  </label>
                  <textarea
                    rows="2"
                    className="form-control"
                    placeholder="e.g. High clarity Biaxially-oriented polyester film for primary flexible packaging"
                    value={subDescription}
                    onChange={e => setSubDescription(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '24px', paddingTop: '16px', borderTop: '1px solid #e2e8f0' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsSubstrateModalOpen(false)}>
                  Cancel
                </button>
                <button type="submit" className="btn-primary" style={{ background: '#0284c7', borderColor: '#0284c7' }}>
                  <Check size={16} style={{ marginRight: '6px' }} /> {editingSubstrate ? 'Save Changes' : 'Add Substrate'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* TAB: STORAGE BAYS MASTER DATA */}
      {/* ========================================================================= */}
      {activeTab === 'storage_bays' && (
        <div style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '12px', padding: '24px', boxShadow: '0 1px 3px rgba(0,0,0,0.05)' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px', flexWrap: 'wrap', gap: '12px' }}>
            <div>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '800', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                🏬 Storage Bays & Warehouse Locations Master
              </h3>
              <p style={{ margin: '4px 0 0 0', fontSize: '0.83rem', color: '#64748b' }}>
                Configure storage bays, zones, racks, and capacities across Raw Material Store, SFG Store, FG Store, Inks & Chemicals Store, and Cylinder Storage.
              </p>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <button
                type="button"
                className="btn-secondary"
                style={{ fontSize: '0.8rem', fontWeight: '700', padding: '7px 12px' }}
                onClick={handleResetBaysToDefault}
                title="Restore factory default storage bays list"
              >
                <RefreshCw size={14} style={{ marginRight: '6px' }} /> Reset to Defaults
              </button>
              <button
                type="button"
                className="btn-primary"
                style={{ fontSize: '0.8rem', fontWeight: '700', padding: '7px 14px', background: '#2563eb', borderColor: '#2563eb' }}
                onClick={() => handleOpenBayModal()}
              >
                <Plus size={15} style={{ marginRight: '6px' }} /> Add Storage Bay
              </button>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div style={{ display: 'flex', gap: '16px', marginBottom: '20px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', background: '#f8fafc', padding: '14px 16px', borderRadius: '10px', border: '1px solid #e2e8f0' }}>
            <div style={{ display: 'flex', gap: '12px', flex: 1, minWidth: '260px' }}>
              <input
                type="text"
                placeholder="Search storage bay name, code, zone, or notes..."
                value={baySearchTerm}
                onChange={e => setBaySearchTerm(e.target.value)}
                style={{
                  width: '100%',
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.85rem'
                }}
              />
            </div>

            <div style={{ display: 'flex', gap: '12px', alignItems: 'center' }}>
              <span style={{ fontSize: '0.82rem', fontWeight: '700', color: '#475569' }}>Filter Storage Type:</span>
              <SearchableSelect
                value={selectedStorageTypeFilter}
                onChange={e => setSelectedStorageTypeFilter(e.target.value)}
                style={{ width: '280px' }}
                triggerStyle={{
                  padding: '8px 12px',
                  borderRadius: '6px',
                  border: '1px solid #cbd5e1',
                  fontSize: '0.85rem',
                  background: '#ffffff',
                  fontWeight: '600'
                }}
              >
                <option value="all">All Material Storage Types ({storageBays.length})</option>
                <option value="Raw Material Store">Raw Material Store</option>
                <option value="Semi-Finished Goods (SFG) Store">SFG Store</option>
                <option value="Finished Goods (FG) Store">FG Store</option>
                <option value="Inks & Chemicals Store">Inks & Chemicals Store</option>
                <option value="Cylinder Store">Cylinder Store</option>
                <option value="General Store / Consumables">General Store / Consumables</option>
              </SearchableSelect>
            </div>
          </div>

          {/* Storage Bays Table */}
          <div style={{ border: '1px solid #e2e8f0', borderRadius: '8px', overflow: 'hidden' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
              <thead>
                <tr style={{ background: '#0f172a', color: '#ffffff', textAlign: 'left', fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                  <th style={{ padding: '10px 14px', width: '50px' }}>#</th>
                  <th style={{ padding: '10px 14px' }}>Bay Code & Name</th>
                  <th style={{ padding: '10px 14px' }}>Material Storage Type</th>
                  <th style={{ padding: '10px 14px' }}>Zone / Rack / Floor</th>
                  <th style={{ padding: '10px 14px', textAlign: 'right' }}>Max Capacity (kg)</th>
                  <th style={{ padding: '10px 14px' }}>Status</th>
                  <th style={{ padding: '10px 14px' }}>Description / Remarks</th>
                  <th style={{ padding: '10px 14px', width: '100px', textAlign: 'center' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {filteredStorageBays.length === 0 ? (
                  <tr>
                    <td colSpan="8" style={{ padding: '32px', textAlign: 'center', color: '#94a3b8' }}>
                      No storage bays found for the selected filter or search query.
                    </td>
                  </tr>
                ) : (
                  filteredStorageBays.map((bay, idx) => {
                    let typeBg = '#eff6ff';
                    let typeColor = '#1d4ed8';
                    let typeBorder = '#bfdbfe';

                    if (bay.storageType.includes('SFG')) {
                      typeBg = '#f5f3ff';
                      typeColor = '#6d28d9';
                      typeBorder = '#ddd6fe';
                    } else if (bay.storageType.includes('FG')) {
                      typeBg = '#ecfdf5';
                      typeColor = '#047857';
                      typeBorder = '#a7f3d0';
                    } else if (bay.storageType.includes('Ink') || bay.storageType.includes('Chemical')) {
                      typeBg = '#fff7ed';
                      typeColor = '#c2410c';
                      typeBorder = '#fed7aa';
                    } else if (bay.storageType.includes('Cylinder')) {
                      typeBg = '#f0f9ff';
                      typeColor = '#0369a1';
                      typeBorder = '#bae6fd';
                    }

                    return (
                      <tr key={bay.id || idx} style={{ borderBottom: '1px solid #f1f5f9', background: idx % 2 === 0 ? '#ffffff' : '#f8fafc' }}>
                        <td style={{ padding: '10px 14px', fontWeight: '700', color: '#64748b' }}>{idx + 1}</td>
                        
                        <td style={{ padding: '10px 14px' }}>
                          <span style={{ fontFamily: 'monospace', fontWeight: '800', color: '#0f172a', background: '#f1f5f9', padding: '2px 6px', borderRadius: '4px', fontSize: '0.78rem', border: '1px solid #cbd5e1', marginRight: '6px' }}>
                            {bay.code || 'BAY'}
                          </span>
                          <span style={{ fontWeight: '800', color: '#0f172a' }}>
                            {bay.name}
                          </span>
                        </td>

                        <td style={{ padding: '10px 14px' }}>
                          <span style={{
                            fontSize: '0.74rem',
                            fontWeight: '800',
                            padding: '3px 8px',
                            borderRadius: '6px',
                            background: typeBg,
                            color: typeColor,
                            border: `1px solid ${typeBorder}`
                          }}>
                            {bay.storageType}
                          </span>
                        </td>

                        <td style={{ padding: '10px 14px', color: '#334155', fontWeight: '600' }}>
                          {bay.zone || 'Main Store Floor'}
                        </td>

                        <td style={{ padding: '10px 14px', textAlign: 'right', fontWeight: '700', color: '#0f172a' }}>
                          {Number(bay.capacityKg || 0).toLocaleString()} kg
                        </td>

                        <td style={{ padding: '10px 14px' }}>
                          <span style={{
                            fontSize: '0.72rem',
                            fontWeight: '800',
                            padding: '2px 8px',
                            borderRadius: '10px',
                            background: bay.status === 'Active' ? '#f0fdf4' : bay.status === 'Maintenance' ? '#fff7ed' : '#f1f5f9',
                            color: bay.status === 'Active' ? '#15803d' : bay.status === 'Maintenance' ? '#c2410c' : '#64748b',
                            border: bay.status === 'Active' ? '1px solid #bbf7d0' : bay.status === 'Maintenance' ? '1px solid #fed7aa' : '1px solid #cbd5e1'
                          }}>
                            {bay.status || 'Active'}
                          </span>
                        </td>

                        <td style={{ padding: '10px 14px', color: '#64748b', fontSize: '0.82rem' }}>
                          {bay.description || '—'}
                        </td>

                        <td style={{ padding: '10px 14px', textAlign: 'center' }}>
                          <div style={{ display: 'flex', justifyContent: 'center', gap: '8px' }}>
                            <button
                              type="button"
                              onClick={() => handleOpenBayModal(bay)}
                              style={{ border: 'none', background: 'transparent', color: '#0284c7', cursor: 'pointer', padding: '4px' }}
                              title="Edit Storage Bay"
                            >
                              <Edit3 size={16} />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteBayItem(bay.id, bay.name)}
                              style={{ border: 'none', background: 'transparent', color: '#ef4444', cursor: 'pointer', padding: '4px' }}
                              title="Delete Storage Bay"
                            >
                              <Trash2 size={16} />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Modal: Add/Edit Storage Bay */}
      {isBayModalOpen && (
        <div data-modal-root="" data-modal-backdrop="" style={{ position: 'fixed', inset: 0, background: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 9999, padding: '16px' }}>
          <div style={{ background: '#ffffff', borderRadius: '14px', width: '100%', maxWidth: '560px', overflow: 'hidden', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.1), 0 10px 10px -5px rgba(0, 0, 0, 0.04)', border: '1px solid #cbd5e1' }}>
            <div style={{ background: '#0f172a', color: '#ffffff', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '800', fontSize: '1rem' }}>
                🏬 {editingBay ? 'Edit Storage Bay / Location' : 'Add New Storage Bay'}
              </div>
              <button type="button" data-modal-dismiss="" aria-label="Close" onClick={() => setIsBayModalOpen(false)} style={{ background: 'transparent', border: 'none', color: '#94a3b8', cursor: 'pointer' }}>
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSaveBaySubmit} style={{ padding: '20px' }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
                
                {/* Bay Name */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Storage Bay Name <span style={{ color: '#ef4444' }}>*</span>
                  </label>
                  <input
                    type="text"
                    required
                    className="form-control"
                    placeholder="e.g. Bay A - Film Storage, SFG Bay 1, FG Rack 3"
                    value={bayName}
                    onChange={e => setBayName(e.target.value)}
                  />
                </div>

                {/* Short Code & Storage Type */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                      Bay Code / Tag
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. RM-BAY-A, SFG-01"
                      value={bayCode}
                      onChange={e => setBayCode(e.target.value)}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                      Material Storage Type <span style={{ color: '#ef4444' }}>*</span>
                    </label>
                    <SearchableSelect
                      className="form-control"
                      value={bayStorageType}
                      onChange={e => setBayStorageType(e.target.value)}
                    >
                      <option value="Raw Material Store">Raw Material Store</option>
                      <option value="Semi-Finished Goods (SFG) Store">Semi-Finished Goods (SFG) Store</option>
                      <option value="Finished Goods (FG) Store">Finished Goods (FG) Store</option>
                      <option value="Inks & Chemicals Store">Inks & Chemicals Store</option>
                      <option value="Cylinder Store">Cylinder Store</option>
                      <option value="General Store / Consumables">General Store / Consumables</option>
                    </SearchableSelect>
                  </div>
                </div>

                {/* Zone & Capacity */}
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px' }}>
                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                      Zone / Floor / Rack Location
                    </label>
                    <input
                      type="text"
                      className="form-control"
                      placeholder="e.g. Zone 1 - Main Factory Floor"
                      value={bayZone}
                      onChange={e => setBayZone(e.target.value)}
                    />
                  </div>

                  <div>
                    <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                      Max Weight Capacity (kg)
                    </label>
                    <input
                      type="number"
                      min="0"
                      className="form-control"
                      placeholder="e.g. 10000"
                      value={bayCapacityKg}
                      onChange={e => setBayCapacityKg(e.target.value)}
                    />
                  </div>
                </div>

                {/* Status */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Operational Status
                  </label>
                  <SearchableSelect
                    className="form-control"
                    value={bayStatus}
                    onChange={e => setBayStatus(e.target.value)}
                  >
                    <option value="Active">Active</option>
                    <option value="Maintenance">Maintenance</option>
                    <option value="Full">Full</option>
                    <option value="Inactive">Inactive</option>
                  </SearchableSelect>
                </div>

                {/* Description */}
                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: '700', color: '#334155', marginBottom: '6px' }}>
                    Description / Storage Remarks
                  </label>
                  <textarea
                    rows="2"
                    className="form-control"
                    placeholder="Enter details on stored materials or handling requirements..."
                    value={bayDescription}
                    onChange={e => setBayDescription(e.target.value)}
                  />
                </div>

              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '20px' }}>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => setIsBayModalOpen(false)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="btn-primary"
                  style={{ background: '#2563eb', borderColor: '#2563eb' }}
                >
                  <Check size={16} style={{ marginRight: '4px' }} />
                  {editingBay ? 'Save Changes' : 'Create Storage Bay'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

    </div>
  );
}
