import React, { useState, useMemo, useRef } from 'react';
import { formatPlantDate } from '../utils/dbDates';
import SearchableSelect from './SearchableSelect';
import TablePagination, { usePagination } from './TablePagination';
import { allocateJobMasterIds } from '../utils/jobMasterId';
import { cylindersLinkedToJobMaster, skuWhenLinkingCylinder } from '../utils/jobMasterLink';
import { allocateCylinderSkusFromServer, allocateJobMasterIdsFromServer, releaseCylinderSkuReservation } from '../services/supabaseDataService';
import { reportBackgroundFailure } from '../utils/backgroundFailure';
import { 
  FileCode, 
  Search, 
  Plus, 
  ChevronRight, 
  Package, 
  Layers, 
  Calculator, 
  Clock, 
  Building2, 
  CheckCircle2, 
  AlertTriangle, 
  X, 
  Edit, 
  Printer, 
  FileText,
  TrendingUp,
  Sparkles,
  Upload,
  Paperclip,
  Filter,
  RotateCcw,
  SlidersHorizontal,
  Trash2,
  Cpu,
  Repeat,
  ArrowRight,
  ChevronUp,
  ChevronDown,
  GitBranch,
  FileSpreadsheet,
  Link,
  Link2,
  UploadCloud,
  Download
} from 'lucide-react';
import { calculateUtilisation, parseGsmValue, getJobPrintedQtyKg, productionRecordPrintedKg } from '../dataStore';
import { FILM_DENSITIES, isLDFilm, getFilmSlitWidth, isMetalloceneEligibleFilm, METALLOCENE_OPTIONS } from '../factoryStore';
import CylinderJobCardForm from '../CylinderJobCardForm';
import StationWiseInksManager from './StationWiseInksManager';
import { extractStationColorNames } from '../utils/inkStationCalculations';
import { getMaterialCostSettings } from '../services/settingsService';
import { canSeeInkCosting } from '../utils/inkCostVisibility';
import { saveJobMasterToSupabase, saveCylinderToSupabase } from '../services/supabaseDataService';
import { showSuccessScreen, showErrorScreen } from '../context/SuccessModalContext';
import { openArtworkViewer } from '../services/supabaseStorageService';
import { pushSlugState } from '../utils/slugRouter';
import { formatInrAmount, parseInrAmount } from '../utils/cylinderCost';
import { canonicalJobPrinting } from '../utils/wastageAllowances';

/**
 * Helper: Auto-detect CSV Header Mapping for Job Masters Bulk Upload
 */
function autoMapHeadersForJobMaster(headers = []) {
  const mapping = {};
  headers.forEach(h => {
    const clean = h.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
    if (clean.includes('sku') || clean.includes('code') || clean.includes('itemcode')) mapping[h] = 'skuCode';
    else if (clean.includes('jobname') || clean.includes('title') || clean.includes('design') || clean.includes('itemname')) mapping[h] = 'jobName';
    else if (clean.includes('client') || clean.includes('party') || clean.includes('customer') || clean.includes('group')) mapping[h] = 'clientName';
    else if (clean.includes('color') || clean.includes('colour') || clean.includes('count')) mapping[h] = 'colorsCount';
    else if (clean.includes('printwidth') || clean.includes('webwidth') || clean.includes('width')) mapping[h] = 'printWidthMm';
    else if (clean.includes('facelength') || clean.includes('shellsize') || clean.includes('length')) mapping[h] = 'faceLengthMm';
    else if (clean.includes('repeat') || clean.includes('circumference') || clean.includes('dia')) mapping[h] = 'repeatLengthMm';
    else if (clean.includes('structure') || clean.includes('laminate') || clean.includes('film')) mapping[h] = 'structure';
    else if (clean === 'printing' || clean.includes('printingtype') || clean.includes('printingmode')) mapping[h] = 'printing';
    else if (clean.includes('cost') || clean.includes('rate') || clean.includes('price')) mapping[h] = 'cylinderCost';
    else if (clean.includes('engrav') || clean.includes('vendor') || clean.includes('maker')) mapping[h] = 'engravuresName';
  });
  return mapping;
}

export default function JobMasterDirectory({ 
  urlParams = {},
  jobMasters = [], 
  cylinders = [], 
  inks = [],
  productionRecords = [], 
  orders = [],
  clients = [],
  machines = [],
  currentUser,
  onAddJobMaster,
  onBatchAddJobMasters,
  onAddCylinder,
  onBatchAddCylinders,
  onUpdateCylinder,
  onAddClient,
  onPunchOrderFromJobMaster,
  onOpenJobCardModal,
  onUpdateJobMaster,
  onDeleteJobMaster,
  onLinkCylinderToJobMaster,
  onCreateAndLinkPair
}) {
  const handleTriggerPunchOrder = onPunchOrderFromJobMaster || onOpenJobCardModal;
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedJob, setSelectedJob] = useState(null);
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [editingJobId, setEditingJobId] = useState(null);
  const [activeJobCardData, setActiveJobCardData] = useState(null);

  // Bulk Upload CSV Modal State for Job Masters
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [bulkCsvFileName, setBulkCsvFileName] = useState('');
  const [bulkParsedHeaders, setBulkParsedHeaders] = useState([]);
  const [bulkParsedRows, setBulkParsedRows] = useState([]);
  const [bulkHeaderMapping, setBulkHeaderMapping] = useState({});
  const [bulkPrintingOverrides, setBulkPrintingOverrides] = useState({});
  const [bulkAutoCreateCylinders, setBulkAutoCreateCylinders] = useState(true);

  // Interactive Link / Create Cylinder Modal State
  const [linkingJobMaster, setLinkingJobMaster] = useState(null);
  const [linkMode, setLinkMode] = useState('EXISTING');
  const [selectedExistingCylId, setSelectedExistingCylId] = useState('');

  const handleConfirmLinkToExistingCyl = async () => {
    if (!linkingJobMaster || !selectedExistingCylId) {
      alert("Please select a Rotogravure Cylinder to link with!");
      return;
    }
    const targetCyl = (cylinders || []).find(c => c.id === selectedExistingCylId || c.sku === selectedExistingCylId);
    try {
      if (onLinkCylinderToJobMaster) {
        await onLinkCylinderToJobMaster(selectedExistingCylId, linkingJobMaster.id);
      } else {
        if (onUpdateJobMaster) {
          await onUpdateJobMaster({ ...linkingJobMaster, cylinderSku: targetCyl?.sku || linkingJobMaster.skuCode, cylinderId: selectedExistingCylId });
        }
        if (onUpdateCylinder) {
          await onUpdateCylinder({
            ...targetCyl,
            jobMasterId: linkingJobMaster.id,
            job_master_id: linkingJobMaster.id,
            sku: skuWhenLinkingCylinder(targetCyl, linkingJobMaster, cylinders)
          });
        }
      }
    } catch (err) {
      alert(err?.name === 'PartialSaveError' ? err.message : `The link was not saved: ${err.message || err}`);
      return;
    }
    setLinkingJobMaster(null);
    alert(`✅ Job Master (${linkingJobMaster.skuCode}) successfully linked to Cylinder (${targetCyl?.sku || selectedExistingCylId})!`);
  };

  const releaseAllocatedSku = async () => {
    const reserved = allocatedSkuRef.current;
    allocatedSkuRef.current = '';
    if (!reserved) return;
    try {
      await releaseCylinderSkuReservation(reserved);
    } catch (err) {
      reportBackgroundFailure(err, 'A cylinder code reservation was not released');
    }
  };

  const closeCreateModal = async () => {
    if (!editingJobId) await releaseAllocatedSku();
    setIsCreateModalOpen(false);
  };

  const handleCreateNewCylAndLink = async () => {
    if (!linkingJobMaster) return;
    let sku = '';
    try {
      const [issued] = await allocateCylinderSkusFromServer(1);
      sku = issued || '';
    } catch (err) {
      alert(`A cylinder code was not issued by the database: ${err?.message || err}`);
      return;
    }
    if (!sku) {
      alert('A cylinder code was not issued by the database.');
      return;
    }
    const newCylId = `CYL-${Date.now()}`;
    const newCyl = {
      id: newCylId,
      sku,
      skuAllocated: true,
      jobName: linkingJobMaster.jobName,
      clientGroup: linkingJobMaster.clientName || 'Standard Client',
      colorsCount: linkingJobMaster.colorsCount || 6,
      printWidthMm: linkingJobMaster.printWidthMm || 1000,
      faceLengthMm: linkingJobMaster.faceLengthMm || 1050,
      circumferenceMm: linkingJobMaster.repeatLengthMm || 400,
      structure: linkingJobMaster.structure || '—',
      layers: linkingJobMaster.layers || [],
      cylinderCost: linkingJobMaster.cylinderCost || '₹ 0',
      engravuresName: linkingJobMaster.engravuresName || '',
      costBorneBy: linkingJobMaster.costBorneBy || 'Client (100%)',
      jobMasterId: linkingJobMaster.id,
      job_master_id: linkingJobMaster.id,
      ...(canonicalJobPrinting(linkingJobMaster.printing) ? { printing: canonicalJobPrinting(linkingJobMaster.printing) } : {}),
      status: 'Active In-Use',
      dispatchedQty: 0,
      utilisationLimit: linkingJobMaster.utilisationLimit || 10000,
      artworkUrl: linkingJobMaster.artworkUrl || null
    };

    let savedSku = sku;
    const updatedJm = {
      ...linkingJobMaster,
      skuCode: savedSku,
      cylinderSku: savedSku,
      cylinderId: newCylId
    };

    try {
      if (onCreateAndLinkPair) {
        await onCreateAndLinkPair({ cylinder: newCyl, jobMaster: updatedJm });
      } else {
        if (onAddCylinder) {
          const saved = await onAddCylinder(newCyl);
          savedSku = saved?.sku || sku;
          updatedJm.skuCode = savedSku;
          updatedJm.cylinderSku = savedSku;
        }
        if (onUpdateJobMaster) await onUpdateJobMaster(updatedJm);
      }
    } catch (err) {
      try { await releaseCylinderSkuReservation(sku); } catch (releaseErr) {
        reportBackgroundFailure(releaseErr, 'A cylinder code reservation was not released');
      }
      alert(err?.name === 'PartialSaveError' ? err.message : `The cylinder link was not saved: ${err.message || err}`);
      return;
    }

    setLinkingJobMaster(null);
    alert(`✅ New Rotogravure Cylinder (${savedSku}) created and linked to Job Master (${updatedJm.id}) in database!`);
  };

  // Auto-select job master if unique id is present in URL params
  React.useEffect(() => {
    if (urlParams && urlParams.id && jobMasters && jobMasters.length > 0) {
      const paramId = String(urlParams.id).toLowerCase();
      const match = jobMasters.find(j => 
        j && (j.id === urlParams.id || 
        j.skuCode === urlParams.id || 
        (j.jobName && String(j.jobName).toLowerCase().includes(paramId)))
      );
      if (match) {
        setSelectedJob(match);
      }
    }
  }, [urlParams?.id, jobMasters]);

  // Sync browser URL whenever selectedJob changes
  const handleSelectJob = (job) => {
    setSelectedJob(job);
    if (job) {
      pushSlugState('job_masters', { id: job.id });
    } else {
      pushSlugState('job_masters');
    }
  };

  // Filter States for Job Masters Technical Directory
  const [clientFilter, setClientFilter] = useState('ALL');
  const [substrateFilter, setSubstrateFilter] = useState('ALL');
  const [layerCountFilter, setLayerCountFilter] = useState('ALL');
  const [colorsFilter, setColorsFilter] = useState('ALL');
  const [costBorneFilter, setCostBorneFilter] = useState('ALL');

  // Form State for New Job Master
  const [jobName, setJobName] = useState('');
  const [clientName, setClientName] = useState('');
  const [clientSearchTerm, setClientSearchTerm] = useState('');
  const [isClientDropdownOpen, setIsClientDropdownOpen] = useState(false);

  // Press Marks & Quality Guidelines Form State
  const [silLogo, setSilLogo] = useState('');
  const [arcMark, setArcMark] = useState('Yes');
  const [slittingMark, setSlittingMark] = useState('Yes');
  const [trackerLine, setTrackerLine] = useState('Yes');
  const [specialInstructions, setSpecialInstructions] = useState('');

  // Quick Client Onboarding Modal State
  const [isOnboardModalOpen, setIsOnboardModalOpen] = useState(false);
  const [newClientName, setNewClientName] = useState('');
  const [newContactPerson, setNewContactPerson] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newGstin, setNewGstin] = useState('');
  const [newAddress, setNewAddress] = useState('');
  const [newPaymentTerms, setNewPaymentTerms] = useState('30 Days Net');
  const [onboardSuccessNotice, setOnboardSuccessNotice] = useState('');

  const [skuCode, setSkuCode] = useState('');
  const allocatedSkuRef = useRef('');
  const [printWidthMm, setPrintWidthMm] = useState('1000');
  const [faceLengthMm, setFaceLengthMm] = useState('1050');
  const [repeatLengthMm, setRepeatLengthMm] = useState('400');
  const [pouchOpenWidth, setPouchOpenWidth] = useState('');
  const [pouchHeight, setPouchHeight] = useState('');
  const [materialForm, setMaterialForm] = useState('Reel Form');
  const [printing, setPrinting] = useState('');

  // Unified Unique Clients Options (from clients prop + cached clients + orders + jobMasters)
  const allClientOptions = useMemo(() => {
    let clientSource = Array.isArray(clients) && clients.length > 0 ? clients : [];
    if (clientSource.length === 0) {
      try {
        const cached = localStorage.getItem('samyak_cache_clients');
        if (cached) {
          const parsed = JSON.parse(cached);
          if (Array.isArray(parsed) && parsed.length > 0) clientSource = parsed;
        }
      } catch (e) { /* ignore */ }
    }

    const map = new Map();
    clientSource.forEach(c => {
      const name = (c?.name || c?.clientName || c?.companyName || '').trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), { id: c.id, name, gstin: c.gstin, phone: c.phone });
      }
    });
    (orders || []).forEach(o => {
      const name = (o?.clientName || '').trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), { id: `CLI-${name}`, name });
      }
    });
    (jobMasters || []).forEach(j => {
      const name = (j?.clientName || '').trim();
      if (name && !map.has(name.toLowerCase())) {
        map.set(name.toLowerCase(), { id: `CLI-${name}`, name });
      }
    });
    return Array.from(map.values()).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  }, [clients, orders, jobMasters]);

  const filteredClients = useMemo(() => {
    const query = (clientSearchTerm || '').toLowerCase().trim();
    if (!query) return allClientOptions;
    return allClientOptions.filter(c => c && String(c.name || '').toLowerCase().includes(query));
  }, [allClientOptions, clientSearchTerm]);

  const handleDownloadSampleCSV = () => {
    const headers = [
      "skuCode",
      "jobName",
      "clientName",
      "colorsCount",
      "printWidthMm",
      "faceLengthMm",
      "repeatLengthMm",
      "structure",
      "printing",
      "cylinderCost",
      "engravuresName"
    ];
    const rows = [
      ["JM-2026-001", "500g Atta Pouch", "Amul Packaging", "6", "1050", "450", "450", "12µ PET / 12µ METPET / 30µ Natural LDPE", "Reverse", "28500", "Janata Engravers"],
      ["JM-2026-002", "1kg Sugar Bag", "Fortune Foods", "5", "920", "520", "520", "12µ PET / 40µ LLDPE", "Surface", "24000", "Pioneer Engravures"],
      ["JM-2026-003", "250g Namkeen Foil", "Haldiram Snacks", "7", "850", "380", "380", "12µ PET / 7µ AL FOIL / 25µ CAST PP", "Reverse", "32000", "Calico Engraving"]
    ];
    const csvContent = "data:text/csv;charset=utf-8," + [headers.join(","), ...rows.map(r => r.map(cell => `"${String(cell).replace(/"/g, '""')}"`).join(","))].join("\n");
    const encodedUri = encodeURI(csvContent);
    const link = document.createElement("a");
    link.setAttribute("href", encodedUri);
    link.setAttribute("download", "Job_Masters_Sample_Samyak.csv");
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleCsvFileSelected = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setBulkCsvFileName(file.name);
    const reader = new FileReader();
    reader.onload = (event) => {
      const text = event.target?.result || '';
      const lines = text.split(/\r\n|\n/).filter(l => l.trim().length > 0);
      if (lines.length === 0) {
        alert("Selected CSV file is empty!");
        return;
      }

      const headers = lines[0].split(',').map(h => h.trim().replace(/^["']|["']$/g, ''));
      setBulkParsedHeaders(headers);

      const rows = [];
      for (let i = 1; i < lines.length; i++) {
        const values = lines[i].split(',').map(v => v.trim().replace(/^["']|["']$/g, ''));
        const rowObj = {};
        headers.forEach((h, idx) => {
          rowObj[h] = values[idx] || '';
        });
        rows.push(rowObj);
      }

      setBulkParsedRows(rows);
      setBulkHeaderMapping(autoMapHeadersForJobMaster(headers));
      setBulkPrintingOverrides({});
      setIsBulkModalOpen(true);
    };
    reader.readAsText(file);
  };

  const bulkPreviewJobs = useMemo(() => {
    if (!bulkParsedRows.length) return [];
    return bulkParsedRows.map((row, idx) => {
      const getVal = (fieldKey) => {
        const mappedHeader = Object.keys(bulkHeaderMapping).find(h => bulkHeaderMapping[h] === fieldKey);
        return mappedHeader ? row[mappedHeader] : '';
      };

      const typedSku = String(getVal('skuCode') || '').trim();
      const skuPending = !typedSku;
      const skuCode = typedSku;
      const jobName = getVal('jobName') || `Untitled Job ${idx + 1}`;
      const clientName = getVal('clientName') || 'Standard Client';
      const colorsCount = parseInt(getVal('colorsCount')) || 6;
      const printWidthMm = parseInt(getVal('printWidthMm')) || 1000;
      const faceLengthMm = parseInt(getVal('faceLengthMm')) || 1050;
      const repeatLengthMm = parseInt(getVal('repeatLengthMm')) || 400;
      const structure = getVal('structure') || 'PET 12µ / METPET 12µ / Natural GP LD 35µ';
      const rawPrinting = bulkPrintingOverrides[idx] !== undefined ? bulkPrintingOverrides[idx] : getVal('printing');
      const printingVal = canonicalJobPrinting(rawPrinting);
      const cylinderCost = getVal('cylinderCost') || '₹ 0';
      const engravuresName = getVal('engravuresName') || '';

      const plannedIds = allocateJobMasterIds((jobMasters || []).map(job => job.id), bulkParsedRows.length);
      const id = plannedIds[idx];

      return {
        id,
        skuCode,
        skuPending,
        jobName,
        clientName,
        colorsCount,
        printWidthMm,
        faceLengthMm,
        repeatLengthMm,
        pouchOpenWidth: printWidthMm,
        pouchHeight: 150,
        structure,
        printing: printingVal,
        printingMissing: !printingVal,
        cylinderSku: skuCode,
        cylinderCost,
        costBorneBy: 'Client (100%)',
        engravuresName,
        utilisationLimit: 10000,
        creationDate: new Date().toISOString().split('T')[0]
      };
    });
  }, [bulkParsedRows, bulkHeaderMapping, bulkPrintingOverrides, jobMasters]);

  const handleConfirmBulkUploadJobMasters = async () => {
    if (bulkPreviewJobs.length === 0) {
      alert("No valid Job Masters to import.");
      return;
    }

    const missingPrintingRows = bulkPreviewJobs.filter(job => !canonicalJobPrinting(job.printing));
    if (missingPrintingRows.length > 0) {
      alert(`Printing (Reverse or Surface) is required for every Job Master row (${missingPrintingRows.length} row(s) missing Printing).`);
      return;
    }

    const pending = bulkPreviewJobs.filter((job) => job.skuPending);
    let issuedSkus = [];
    if (pending.length > 0) {
      try {
        issuedSkus = await allocateCylinderSkusFromServer(pending.length);
      } catch (err) {
        alert(`A cylinder code was not issued by the database: ${err?.message || err}`);
        return;
      }
      if (issuedSkus.length < pending.length) {
        alert('The database did not return enough cylinder codes. Nothing was imported.');
        return;
      }
    }
    let skuCursor = 0;
    const jobsWithSku = bulkPreviewJobs.map((job) => {
      if (!job.skuPending) return job;
      const sku = issuedSkus[skuCursor++] || '';
      return { ...job, skuCode: sku, cylinderSku: sku, skuPending: false };
    });

    let ids = [];
    try {
      ids = await allocateJobMasterIdsFromServer(jobsWithSku.length);
    } catch (err) {
      ids = allocateJobMasterIds((jobMasters || []).map(job => job.id), jobsWithSku.length);
    }
    const jobs = jobsWithSku.map((job, idx) => ({ ...job, id: ids[idx] || job.id }));

    if (onBatchAddJobMasters) {
      onBatchAddJobMasters(jobs);
    } else {
      jobs.forEach(job => {
        if (onAddJobMaster) onAddJobMaster(job);
      });
    }

    if (bulkAutoCreateCylinders) {
      const createdCyls = jobs.map((job, idx) => ({
          id: `CYL-${Date.now()}-${idx}`,
          sku: job.skuCode,
          jobName: job.jobName,
          clientGroup: job.clientName,
          colorsCount: job.colorsCount,
          printWidthMm: job.printWidthMm,
          faceLengthMm: job.faceLengthMm,
          circumferenceMm: job.repeatLengthMm,
          structure: job.structure,
          cylinderCost: job.cylinderCost,
          costBorneBy: job.costBorneBy,
          engravuresName: job.engravuresName,
          jobMasterId: job.id,
          job_master_id: job.id,
          printing: job.printing,
          status: 'Active In-Use',
          dispatchedQty: 0,
          utilisationLimit: job.utilisationLimit || 10000
      }));

      if (onBatchAddCylinders) {
        onBatchAddCylinders(createdCyls);
      } else if (onAddCylinder) {
        createdCyls.forEach(c => onAddCylinder(c));
      }
    }

    setIsBulkModalOpen(false);
    alert(`✅ Bulk Upload Complete!\nSuccessfully imported ${bulkPreviewJobs.length} Job Master template(s) into database.${bulkAutoCreateCylinders ? ' Linked Rotogravure Cylinder entries were also created.' : ''}`);
  };

  const handleOnboardClientSubmit = (e) => {
    e.preventDefault();
    if (!newClientName.trim()) {
      alert("Company / Client Name is required!");
      return;
    }

    const createdClient = {
      id: `CLI-2026-${Date.now().toString().slice(-4)}`,
      name: newClientName.trim(),
      companyName: newClientName.trim(),
      contactPerson: newContactPerson.trim(),
      phone: newPhone.trim(),
      email: newEmail.trim(),
      gstin: newGstin.trim(),
      address: newAddress.trim(),
      paymentTerms: newPaymentTerms,
      createdAt: new Date().toISOString()
    };

    if (onAddClient) {
      onAddClient(createdClient);
    }

    setClientName(newClientName.trim());
    setIsClientDropdownOpen(false);
    setIsOnboardModalOpen(false);
    setOnboardSuccessNotice(`Client "${newClientName.trim()}" onboarded and selected!`);
    setTimeout(() => setOnboardSuccessNotice(''), 4000);

    // Clear onboarding form
    setNewClientName('');
    setNewContactPerson('');
    setNewPhone('');
    setNewEmail('');
    setNewGstin('');
    setNewAddress('');
  };
  
  // Unique available film types for multi-layer structure builder
  const availableFilmTypes = useMemo(() => Object.keys(FILM_DENSITIES), []);

  const [colorsCount, setColorsCount] = useState(6);
  const [stationWiseInks, setStationWiseInks] = useState([]);
  const [createCylinder, setCreateCylinder] = useState(true);
  const [layers, setLayers] = useState([
    { id: 1, filmType: 'PET', micron: 12 },
    { id: 2, filmType: 'METPET', micron: 12 },
    { id: 3, filmType: 'Natural GP LD', micron: 35 }
  ]);
  const [cylinderCost, setCylinderCost] = useState('');
  const [costBorneBy, setCostBorneBy] = useState('Client (100%)');
  const [engravuresName, setEngravuresName] = useState('');
  const [utilisationLimit, setUtilisationLimit] = useState(10000);
  const [processRouting, setProcessRouting] = useState([]);
  const [inkGsm, setInkGsm] = useState('1.5');
  const [adhesiveGsm, setAdhesiveGsm] = useState('1.5');

  // Helper: Auto-generate Process Routing based on layers and available machinery
  const generateDefaultRouting = (layersList = layers, availableMachines = machines) => {
    const list = Array.isArray(layersList) && layersList.length > 0 ? layersList : [
      { id: 1, filmType: 'PET', micron: 12 },
      { id: 2, filmType: 'METPET', micron: 12 },
      { id: 3, filmType: 'Natural GP LD', micron: 35 }
    ];
    
    // Find machinery matching type or default from Settings
    const rotoMachine = (availableMachines || []).find(m => (m.type || '').toLowerCase().includes('roto') || (m.name || '').toLowerCase().includes('roto') || (m.type || '').toLowerCase().includes('print')) || (availableMachines || [])[0] || { id: 'MAC-ROTO-1', name: 'Rotogravure Press 1', type: 'Rotogravure', maxSpeedMpm: 250 };
    const lamMachine = (availableMachines || []).find(m => (m.type || '').toLowerCase().includes('lam') || (m.name || '').toLowerCase().includes('lam')) || (availableMachines || [])[1] || { id: 'MAC-LAM-1', name: 'Solventless Laminator 1', type: 'Lamination', maxSpeedMpm: 300 };
    const slitMachine = (availableMachines || []).find(m => (m.type || '').toLowerCase().includes('slit') || (m.name || '').toLowerCase().includes('slit')) || (availableMachines || [])[2] || { id: 'MAC-SLIT-1', name: 'High Speed Slitter 1', type: 'Slitting', maxSpeedMpm: 400 };

    const routing = [];
    let stepNo = 1;

    // 1. Printing Operation (Pass 1) -> SFG
    routing.push({
      id: `step-${Date.now()}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Rotogravure Printing',
      machineId: rotoMachine.id || 'MAC-ROTO-1',
      machineName: rotoMachine.name || 'Rotogravure Press',
      machineType: rotoMachine.type || 'Rotogravure',
      pass: 'Pass 1 (Single Pass)',
      stageOutput: 'Semi-Finished Goods (SFG)',
      stageDescription: `SFG - Printed Web (${list[0]?.filmType || 'PET'} ${list[0]?.micron || 12}µ)`,
      targetSpeedMpm: rotoMachine.maxSpeedMpm || 250,
      notes: ''
    });

    // 2. Multi-Pass Lamination based on layers count -> SFG
    if (list.length >= 2) {
      routing.push({
        id: `step-${Date.now()}-${stepNo}`,
        stepNumber: stepNo++,
        operation: 'Solventless Lamination',
        machineId: lamMachine.id || 'MAC-LAM-1',
        machineName: lamMachine.name || 'Solventless Laminator',
        machineType: lamMachine.type || 'Lamination',
        pass: 'Pass 1 (Layer 1 + Layer 2)',
        stageOutput: 'Semi-Finished Goods (SFG)',
        stageDescription: `SFG - 2-Ply Laminate (${list[0]?.filmType || 'L1'} + ${list[1]?.filmType || 'L2'})`,
        targetSpeedMpm: lamMachine.maxSpeedMpm || 280,
        notes: ''
      });
    }

    if (list.length >= 3) {
      routing.push({
        id: `step-${Date.now()}-${stepNo}`,
        stepNumber: stepNo++,
        operation: 'Solventless Lamination',
        machineId: lamMachine.id || 'MAC-LAM-1',
        machineName: lamMachine.name || 'Solventless Laminator',
        machineType: lamMachine.type || 'Lamination',
        pass: 'Pass 2 (2-Ply + Layer 3)',
        stageOutput: 'Semi-Finished Goods (SFG)',
        stageDescription: `SFG - 3-Ply Triplex Laminate`,
        targetSpeedMpm: lamMachine.maxSpeedMpm || 260,
        notes: ''
      });
    }

    if (list.length >= 4) {
      routing.push({
        id: `step-${Date.now()}-${stepNo}`,
        stepNumber: stepNo++,
        operation: 'Solventless Lamination',
        machineId: lamMachine.id || 'MAC-LAM-1',
        machineName: lamMachine.name || 'Solventless Laminator',
        machineType: lamMachine.type || 'Lamination',
        pass: 'Pass 3 (3-Ply + Layer 4)',
        stageOutput: 'Semi-Finished Goods (SFG)',
        stageDescription: 'SFG - 4-Ply Quadplex Laminate',
        targetSpeedMpm: lamMachine.maxSpeedMpm || 240,
        notes: ''
      });
    }

    // 3. Slitting & Rewinding -> SFG
    routing.push({
      id: `step-${Date.now()}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Slitting & Rewinding',
      machineId: slitMachine.id || 'MAC-SLIT-1',
      machineName: slitMachine.name || 'High Speed Slitter',
      machineType: slitMachine.type || 'Slitting',
      pass: 'Single Pass',
      stageOutput: 'Semi-Finished Goods (SFG)',
      stageDescription: 'SFG - Slit Rolls',
      targetSpeedMpm: slitMachine.maxSpeedMpm || 400,
      notes: ''
    });

    // 4. Final Packing & Dispatch stage -> FG
    routing.push({
      id: `step-${Date.now()}-${stepNo}`,
      stepNumber: stepNo++,
      operation: 'Final Inspection & Dispatch',
      machineId: 'MANUAL-PACKING',
      machineName: 'Dispatch Bay',
      machineType: 'Packing / QC',
      pass: 'Final Stage',
      stageOutput: 'Finished Goods (FG)',
      stageDescription: 'Finished Goods (FG) - Ready for Dispatch',
      targetSpeedMpm: 0,
      notes: ''
    });

    return routing;
  };

  const applyRoutingPreset = (presetType) => {
    const defaultRoto = (machines || []).find(m => (m.type || '').toLowerCase().includes('roto') || (m.name || '').toLowerCase().includes('roto') || (m.type || '').toLowerCase().includes('print')) || (machines || [])[0] || { id: 'MAC-ROTO-1', name: 'Rotogravure Press 1' };
    const defaultLam = (machines || []).find(m => (m.type || '').toLowerCase().includes('lam') || (m.name || '').toLowerCase().includes('lam')) || (machines || [])[1] || { id: 'MAC-LAM-1', name: 'Solventless Laminator 1' };
    const defaultSlit = (machines || []).find(m => (m.type || '').toLowerCase().includes('slit') || (m.name || '').toLowerCase().includes('slit')) || (machines || [])[2] || { id: 'MAC-SLIT-1', name: 'High Speed Slitter 1' };
    const defaultPouch = (machines || []).find(m => (m.type || '').toLowerCase().includes('pouch') || (m.name || '').toLowerCase().includes('pouch')) || { id: 'MAC-POUCH-1', name: 'Pouch Making Machine 1' };

    if (presetType === '2-ply') {
      setMaterialForm('Reel Form');
      setProcessRouting([
        { id: `step-1`, stepNumber: 1, operation: 'Rotogravure Printing', machineId: defaultRoto.id, machineName: defaultRoto.name, pass: 'Pass 1 (Single Pass)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-2`, stepNumber: 2, operation: 'Solventless Lamination', machineId: defaultLam.id, machineName: defaultLam.name, pass: 'Pass 1 (Layer 1 + Layer 2)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-3`, stepNumber: 3, operation: 'Slitting & Rewinding', machineId: defaultSlit.id, machineName: defaultSlit.name, pass: 'Single Pass', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-4`, stepNumber: 4, operation: 'Final Inspection & Dispatch', machineId: 'MANUAL-PACKING', machineName: 'Dispatch Bay', pass: 'Final Stage', stageOutput: 'Finished Goods (FG)' }
      ]);
    } else if (presetType === '3-ply') {
      setMaterialForm('Reel Form');
      setProcessRouting([
        { id: `step-1`, stepNumber: 1, operation: 'Rotogravure Printing', machineId: defaultRoto.id, machineName: defaultRoto.name, pass: 'Pass 1 (Single Pass)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-2`, stepNumber: 2, operation: 'Solventless Lamination', machineId: defaultLam.id, machineName: defaultLam.name, pass: 'Pass 1 (Layer 1 + Layer 2)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-3`, stepNumber: 3, operation: 'Solventless Lamination', machineId: defaultLam.id, machineName: defaultLam.name, pass: 'Pass 2 (2-Ply + Layer 3)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-4`, stepNumber: 4, operation: 'Slitting & Rewinding', machineId: defaultSlit.id, machineName: defaultSlit.name, pass: 'Single Pass', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-5`, stepNumber: 5, operation: 'Final Inspection & Dispatch', machineId: 'MANUAL-PACKING', machineName: 'Dispatch Bay', pass: 'Final Stage', stageOutput: 'Finished Goods (FG)' }
      ]);
    } else if (presetType === 'pouch') {
      setMaterialForm('Pouching Form');
      setProcessRouting([
        { id: `step-1`, stepNumber: 1, operation: 'Rotogravure Printing', machineId: defaultRoto.id, machineName: defaultRoto.name, pass: 'Pass 1 (Single Pass)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-2`, stepNumber: 2, operation: 'Solventless Lamination', machineId: defaultLam.id, machineName: defaultLam.name, pass: 'Pass 1 (Layer 1 + Layer 2)', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-3`, stepNumber: 3, operation: 'Slitting & Rewinding', machineId: defaultSlit.id, machineName: defaultSlit.name, pass: 'Single Pass', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-4`, stepNumber: 4, operation: 'Pouch Making & Sealing', machineId: defaultPouch.id, machineName: defaultPouch.name, pass: 'Single Pass', stageOutput: 'Semi-Finished Goods (SFG)' },
        { id: `step-5`, stepNumber: 5, operation: 'Final Inspection & Dispatch', machineId: 'MANUAL-PACKING', machineName: 'Dispatch Bay', pass: 'Final Stage', stageOutput: 'Finished Goods (FG)' }
      ]);
    } else {
      setProcessRouting(generateDefaultRouting(layers, machines));
    }
  };

  const handleAddRoutingStep = () => {
    const nextStepNo = processRouting.length + 1;
    const defaultMac = (machines && machines.length > 0) ? machines[0] : { id: 'MAC-ROTO-1', name: 'Rotogravure Press 1' };
    setProcessRouting(prev => [
      ...prev,
      {
        id: `step-${Date.now()}-${nextStepNo}`,
        stepNumber: nextStepNo,
        operation: 'Rotogravure Printing',
        machineId: defaultMac.id,
        machineName: defaultMac.name,
        pass: 'Single Pass',
        stageOutput: 'Semi-Finished Goods (SFG)',
        stageDescription: '',
        notes: ''
      }
    ]);
  };

  const handleRemoveRoutingStep = (stepId) => {
    if (processRouting.length <= 1) {
      alert("At least 1 process routing step is required!");
      return;
    }
    setProcessRouting(prev => {
      const filtered = prev.filter(s => s.id !== stepId);
      return filtered.map((s, idx) => ({ ...s, stepNumber: idx + 1 }));
    });
  };

  const handleMoveRoutingStep = (idx, direction) => {
    if (direction === 'up' && idx === 0) return;
    if (direction === 'down' && idx === processRouting.length - 1) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    setProcessRouting(prev => {
      const copy = [...prev];
      const temp = copy[idx];
      copy[idx] = copy[targetIdx];
      copy[targetIdx] = temp;
      return copy.map((s, i) => ({ ...s, stepNumber: i + 1 }));
    });
  };

  const handleUpdateRoutingStep = (stepId, field, value) => {
    setProcessRouting(prev => prev.map(s => {
      if (s.id !== stepId) return s;
      const updated = { ...s, [field]: value };
      if (field === 'operation') {
        if (value === 'Final Inspection & Dispatch') {
          updated.stageOutput = 'Finished Goods (FG)';
          updated.stageDescription = 'Finished Goods (FG) - Ready for Dispatch';
          updated.pass = 'Final Stage';
          updated.machineId = 'MANUAL-PACKING';
          updated.machineName = 'Dispatch Bay';
        } else if (updated.stageOutput === 'Finished Goods (FG)') {
          updated.stageOutput = 'Semi-Finished Goods (SFG)';
          updated.stageDescription = '';
        }
      }
      if (field === 'machineId') {
        const found = (machines || []).find(m => m.id === value);
        if (found) {
          updated.machineName = found.name;
          updated.machineType = found.type || 'General';
        }
      }
      return updated;
    }));
  };

  const filteredJobMasters = useMemo(() => {
    if (!jobMasters) return [];
    return jobMasters.filter(j => {
      // 1. Search Query Filter
      const search = (searchTerm || '').toLowerCase().trim();
      if (search) {
        const matchName = (j.jobName || '').toLowerCase().includes(search);
        const matchId = String(j.id || '').toLowerCase().includes(search);
        const matchSku = (j.skuCode || j.sku || j.cylinderSku || '').toLowerCase().includes(search);
        const matchClient = (j.clientName || '').toLowerCase().includes(search);
        const matchStructure = (j.structure || '').toLowerCase().includes(search);
        if (!matchName && !matchId && !matchSku && !matchClient && !matchStructure) return false;
      }

      // 2. Client Filter
      if (clientFilter !== 'ALL') {
        if ((j.clientName || '').toLowerCase().trim() !== clientFilter.toLowerCase().trim()) return false;
      }

      // 3. Substrate / Film Filter
      if (substrateFilter !== 'ALL') {
        const subSearch = substrateFilter.toLowerCase();
        const hasFilmInLayers = (j.layers || []).some(l => (l.filmType || '').toLowerCase().includes(subSearch));
        const hasFilmInStructure = (j.structure || '').toLowerCase().includes(subSearch);
        if (!hasFilmInLayers && !hasFilmInStructure) return false;
      }

      // 4. Layer Count Filter
      if (layerCountFilter !== 'ALL') {
        const count = j.layers ? j.layers.length : (j.structure ? j.structure.split('/').length : 0);
        if (layerCountFilter === '2' && count !== 2) return false;
        if (layerCountFilter === '3' && count !== 3) return false;
        if (layerCountFilter === '4+' && count < 4) return false;
      }

      // 5. Colors Filter
      if (colorsFilter !== 'ALL') {
        const colors = parseInt(j.colorsCount || 0, 10);
        if (colorsFilter === '1-4' && (colors < 1 || colors > 4)) return false;
        if (colorsFilter === '5-7' && (colors < 5 || colors > 7)) return false;
        if (colorsFilter === '8+' && colors < 8) return false;
      }

      // 6. Cost Borne By Filter
      if (costBorneFilter !== 'ALL') {
        const costStr = (j.costBorneBy || '').toLowerCase();
        if (costBorneFilter === 'client' && !costStr.includes('client')) return false;
        if (costBorneFilter === 'us' && !costStr.includes('us')) return false;
        if (costBorneFilter === 'both' && !costStr.includes('both')) return false;
      }

      return true;
    });
  }, [jobMasters, searchTerm, clientFilter, substrateFilter, layerCountFilter, colorsFilter, costBorneFilter]);

  const jobsPagination = usePagination(filteredJobMasters, 50);

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (searchTerm.trim()) count++;
    if (clientFilter !== 'ALL') count++;
    if (substrateFilter !== 'ALL') count++;
    if (layerCountFilter !== 'ALL') count++;
    if (colorsFilter !== 'ALL') count++;
    if (costBorneFilter !== 'ALL') count++;
    return count;
  }, [searchTerm, clientFilter, substrateFilter, layerCountFilter, colorsFilter, costBorneFilter]);

  const resetAllFilters = () => {
    setSearchTerm('');
    setClientFilter('ALL');
    setSubstrateFilter('ALL');
    setLayerCountFilter('ALL');
    setColorsFilter('ALL');
    setCostBorneFilter('ALL');
  };

  const addLayer = () => {
    const defaultFilm = availableFilmTypes[0] || 'PET';
    const nextLayers = [...layers, { id: Date.now(), filmType: defaultFilm, micron: 12 }];
    setLayers(nextLayers);
    setProcessRouting(generateDefaultRouting(nextLayers, machines));
  };

  const removeLayer = (id) => {
    if (layers.length <= 1) return;
    const nextLayers = layers.filter(l => l.id !== id);
    setLayers(nextLayers);
    setProcessRouting(generateDefaultRouting(nextLayers, machines));
  };

  const isSkuDuplicate = useMemo(() => {
    const code = (skuCode || '').trim().toLowerCase();
    if (!code) return false;
    // Only check actual job master SKU codes, excluding the job currently being edited
    const existsInJobs = (jobMasters || []).some(j => 
      j.id !== editingJobId && 
      ((j.skuCode || j.sku || '').toLowerCase() === code)
    );
    return existsInJobs;
  }, [skuCode, jobMasters, editingJobId]);

  const handleConfirmDeleteJobMaster = (job) => {
    if (!job) return;
    if (window.confirm(`Are you sure you want to delete Job Master "${job.jobName}" (${job.skuCode || job.id})?\n\nThis action cannot be undone.`)) {
      if (onDeleteJobMaster) {
        onDeleteJobMaster(job.id);
      }
      if (selectedJob && selectedJob.id === job.id) {
        setSelectedJob(null);
      }
      alert(`Job Master "${job.jobName}" deleted successfully.`);
    }
  };

  const handleOpenCreateModal = async () => {
    let issued = '';
    try {
      const [sku] = await allocateCylinderSkusFromServer(1);
      issued = sku || '';
    } catch (err) {
      alert(`A cylinder code was not issued by the database: ${err?.message || err}`);
      return;
    }
    if (!issued) {
      alert('A cylinder code was not issued by the database.');
      return;
    }
    await releaseAllocatedSku();
    allocatedSkuRef.current = issued;
    setEditingJobId(null);
    setSkuCode(issued);
    setJobName('');
    setClientName('');
    setPrintWidthMm('1000');
    setFaceLengthMm('1050');
    setRepeatLengthMm('400');
    setPouchOpenWidth('');
    setPouchHeight('');
    setMaterialForm('Reel Form');
    setPrinting('');
    setColorsCount(6);
    setStationWiseInks([]);
    setCylinderCost('35000');
    setCostBorneBy('Client (100%)');
    setUtilisationLimit(10000);
    setSilLogo('');
    setArcMark('Yes');
    setSlittingMark('Yes');
    setTrackerLine('Yes');
    setSpecialInstructions('');
    setInkGsm('1.5');
    setAdhesiveGsm('1.5');
    const defaultFilm = availableFilmTypes[0] || 'PET';
    const initLayers = [
      { id: Date.now(), filmType: defaultFilm, micron: 12 },
      { id: Date.now()+1, filmType: availableFilmTypes[1] || 'METPET', micron: 12 },
      { id: Date.now()+2, filmType: availableFilmTypes[2] || 'Natural GP LD', micron: 35 }
    ];
    setLayers(initLayers);
    setProcessRouting(generateDefaultRouting(initLayers, machines));
    setIsCreateModalOpen(true);
  };

  // Helper: Parse structure string into layers array if job.layers is empty
  const parseStructureToLayers = (structureStr) => {
    if (!structureStr || structureStr === '—') return null;
    const parts = String(structureStr).split('/').map(p => p.trim());
    if (parts.length === 0) return null;

    return parts.map((part, idx) => {
      const micronMatch = part.match(/(\d+(\.\d+)?)\s*µ?/i);
      const micron = micronMatch ? parseFloat(micronMatch[1]) : 12;
      let rawType = part.replace(/(\d+(\.\d+)?)\s*µ?/gi, '').trim().toLowerCase();

      let matchedFilm = availableFilmTypes.find(f => f.toLowerCase() === rawType);
      if (!matchedFilm) {
        matchedFilm = availableFilmTypes.find(f => rawType.includes(f.toLowerCase()) || f.toLowerCase().includes(rawType));
      }
      if (!matchedFilm) {
        if (rawType.includes('metpet')) matchedFilm = 'METPET';
        else if (rawType.includes('pet')) matchedFilm = 'PET';
        else if (rawType.includes('matte') || rawType.includes('matt')) matchedFilm = 'Matte Finish BOPP';
        else if (rawType.includes('pearl')) matchedFilm = 'Pearlised BOPP';
        else if (rawType.includes('met') && rawType.includes('bopp')) matchedFilm = 'Metalised BOPP';
        else if (rawType.includes('atta')) matchedFilm = 'Milky Atta (High Dart) Film';
        else if (rawType.includes('metallocene')) matchedFilm = 'Natural LD Metallocene Film';
        else if (rawType.includes('ld')) matchedFilm = 'Natural LD GP Film';
        else if (rawType.includes('bopp')) matchedFilm = 'BOPP Natural';
        else if (rawType.includes('cpp')) matchedFilm = 'CPP Natural';
        else matchedFilm = availableFilmTypes[0] || 'PET';
      }

      return {
        id: Date.now() + idx,
        filmType: matchedFilm,
        micron: micron
      };
    });
  };

  const handleOpenEditModal = (job) => {
    setEditingJobId(job.id);
    setSkuCode(job.skuCode || '');
    setJobName(job.jobName || '');
    setClientName(job.clientName || '');
    setPrintWidthMm(job.printWidthMm ? String(job.printWidthMm) : '1000');
    setFaceLengthMm(job.faceLengthMm ? String(job.faceLengthMm) : (job.printWidthMm ? String(job.printWidthMm) : '1050'));
    setRepeatLengthMm(job.repeatLengthMm ? String(job.repeatLengthMm) : '400');
    setPouchOpenWidth(job.pouchOpenWidth ? String(job.pouchOpenWidth) : '');
    setPouchHeight(job.pouchHeight ? String(job.pouchHeight) : '');
    const derivedForm = job.materialForm || (Array.isArray(job.processRouting) && job.processRouting.some(s => (s.operation || '').toLowerCase().includes('pouch')) ? 'Pouching Form' : 'Reel Form');
    setMaterialForm(derivedForm);
    setPrinting(canonicalJobPrinting(job.printing));
    setColorsCount(job.colorsCount || 6);
    const matchedCyl = (cylinders || []).find(c => c.id === job.cylinderId || c.sku === job.cylinderSku || c.sku === job.skuCode);
    const existingStations = (job.stationWiseInks && job.stationWiseInks.length > 0)
      ? job.stationWiseInks
      : (matchedCyl && matchedCyl.stationWiseInks && matchedCyl.stationWiseInks.length > 0)
        ? matchedCyl.stationWiseInks
        : (Array.isArray(job.cylinderColors) && job.cylinderColors.length > 0)
          ? job.cylinderColors.map((col, idx) => ({
              stationNumber: idx + 1,
              shadeName: typeof col === 'string' ? col : col.colorName || col.name || `Color ${idx + 1}`,
              itemCode: '',
              company: '',
              colorTag: '',
              solidPercentage: '',
              pricePerKg: '',
              cylinderCode: ''
            }))
          : [];
    setStationWiseInks(existingStations);
    const parsedCylinderCost = parseInrAmount(job.cylinderCost);
    setCylinderCost(parsedCylinderCost == null ? '' : String(parsedCylinderCost));
    setCostBorneBy(job.costBorneBy || 'Client (100%)');
    setEngravuresName(job.engravuresName || '');
    setUtilisationLimit(job.utilisationLimit || 10000);
    setSilLogo((job.silLogo !== undefined && job.silLogo !== null) ? job.silLogo : '');
    setArcMark(job.arcMark || 'Yes');
    setSlittingMark(job.slittingMark || 'Yes');
    setTrackerLine(job.trackerLine || 'Yes');
    setSpecialInstructions(job.specialInstructions || '');
    setInkGsm(job.inkGsm !== undefined && job.inkGsm !== null && job.inkGsm !== '' ? String(job.inkGsm) : '1.5');
    setAdhesiveGsm(job.adhesiveGsm !== undefined && job.adhesiveGsm !== null && job.adhesiveGsm !== '' ? String(job.adhesiveGsm) : '1.5');
    
    let currentLayers = [];
    if (job.layers && job.layers.length > 0) {
      currentLayers = job.layers.map((l, idx) => ({ ...l, id: l.id || Date.now() + idx }));
      setLayers(currentLayers);
    } else if (job.structure) {
      const parsed = parseStructureToLayers(job.structure);
      if (parsed && parsed.length > 0) {
        currentLayers = parsed;
        setLayers(parsed);
      }
    }

    if (job.processRouting && job.processRouting.length > 0) {
      setProcessRouting(job.processRouting.map((s, idx, arr) => {
        const isFinalStep = s.operation === 'Final Inspection & Dispatch' || idx === arr.length - 1;
        return {
          ...s,
          id: s.id || `step-${Date.now()}-${idx}`,
          stageOutput: isFinalStep ? 'Finished Goods (FG)' : (s.stageOutput || 'Semi-Finished Goods (SFG)')
        };
      }));
    } else {
      setProcessRouting(generateDefaultRouting(currentLayers, machines));
    }
    setIsCreateModalOpen(true);
  };

  const handleCreateJobMaster = async (e) => {
    e.preventDefault();
    if (!jobName.trim() || !clientName.trim() || !skuCode.trim()) {
      alert("Job Name, Client Name, and SKU Code are required!");
      return;
    }

    const normalizedPrinting = canonicalJobPrinting(printing);
    if (!normalizedPrinting) {
      alert("Printing (Reverse or Surface) is required in Job Master!");
      return;
    }

    if (!layers || layers.length === 0 || layers.some(l => !l.filmType || !l.micron || parseFloat(l.micron) <= 0)) {
      alert("Substrate Structure / Layers (Film Type & Micron Gauge) is a mandatory entry in Job Master! Please specify valid film type and micron for all layers.");
      return;
    }

    if (!editingJobId && isSkuDuplicate) {
      alert(`SKU Code "${skuCode.trim()}" is already in use! Please enter or generate a unique SKU Code.`);
      return;
    }

    const structureSummary = layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ');
    
    const sanitizedRouting = (Array.isArray(processRouting) && processRouting.length > 0 
      ? processRouting 
      : generateDefaultRouting(layers, machines)
    ).map((s, idx, arr) => {
      const isFinalStep = s.operation === 'Final Inspection & Dispatch' || idx === arr.length - 1;
      return {
        ...s,
        stageOutput: isFinalStep ? 'Finished Goods (FG)' : (s.stageOutput || 'Semi-Finished Goods (SFG)')
      };
    });

    if (editingJobId) {
      const existingJob = jobMasters.find(j => j.id === editingJobId) || {};
      const updatedJobMaster = {
        ...existingJob,
        skuCode: skuCode.trim(),
        jobName: jobName.trim(),
        clientName: clientName.trim(),
        structure: structureSummary,
        printWidthMm: parseFloat(printWidthMm) || 1000,
        faceLengthMm: parseFloat(faceLengthMm) || 1050,
        repeatLengthMm: parseFloat(repeatLengthMm) || 400,
        pouchOpenWidth: parseFloat(pouchOpenWidth) || 0,
        pouchHeight: parseFloat(pouchHeight) || 0,
        materialForm: materialForm || (sanitizedRouting.some(s => (s.operation || '').toLowerCase().includes('pouch')) ? 'Pouching Form' : 'Reel Form'),
        orderType: materialForm === 'Pouching Form' ? 'Pouching' : 'Reel',
        materialFormat: materialForm === 'Pouching Form' ? 'Pouching' : 'Reel',
        printing: normalizedPrinting,
        printingProcess: normalizedPrinting === 'Surface' ? 'Rotogravure Surface' : 'Rotogravure Reverse',
        layers,
        inkGsm: parseGsmValue(inkGsm),
        adhesiveGsm: parseGsmValue(adhesiveGsm),
        processRouting: sanitizedRouting,
        cylinderSku: skuCode.trim(),
        cylinderCost: formatInrAmount(cylinderCost) || '₹ 0.00',
        stationWiseInks,
        cylinderColors: extractStationColorNames(stationWiseInks),
        colorsCount: stationWiseInks.length > 0 ? stationWiseInks.length : (parseInt(colorsCount) || 6),
        engravuresName,
        costBorneBy,
        utilisationLimit: parseFloat(utilisationLimit) || 10000,
        silLogo: silLogo || '',
        arcMark: arcMark || 'Yes',
        slittingMark: slittingMark || 'Yes',
        trackerLine: trackerLine || 'Yes',
        specialInstructions: specialInstructions || ''
      };

      try {
        if (onUpdateJobMaster) await onUpdateJobMaster(updatedJobMaster);
        const linkedCyl = cylinders.find(c => c.id === existingJob?.cylinderId || c.sku === existingJob?.cylinderSku || c.sku === existingJob?.skuCode);
        if (linkedCyl && onUpdateCylinder) {
          try {
            await onUpdateCylinder({
              ...linkedCyl,
              jobName: updatedJobMaster.jobName,
              clientGroup: updatedJobMaster.clientName,
              layers: updatedJobMaster.layers,
              structure: updatedJobMaster.structure,
              printWidthMm: updatedJobMaster.printWidthMm,
              faceLengthMm: updatedJobMaster.faceLengthMm,
              circumferenceMm: updatedJobMaster.repeatLengthMm,
              pouchOpenWidth: updatedJobMaster.pouchOpenWidth,
              pouchHeight: updatedJobMaster.pouchHeight,
              specialInstructions: updatedJobMaster.specialInstructions,
              printing: updatedJobMaster.printing,
              stationWiseInks,
              cylinderColors: extractStationColorNames(stationWiseInks),
              colorsCount: stationWiseInks.length > 0 ? stationWiseInks.length : (parseInt(colorsCount) || 6)
            });
          } catch (err) {
            console.warn("Could not sync station inks to linked cylinder:", err);
          }
        }
      } catch (err) {
        showErrorScreen({
          title: 'Failed to Save Job Master',
          message: err?.name === 'PartialSaveError' ? err.message : `The job master was not saved: ${err.message || err}`,
          error: err?.message || String(err),
          details: [
            { label: 'Error', value: err?.message || String(err) },
            { label: 'Job Master', value: updatedJobMaster.id }
          ]
        });
        return;
      }
      setIsCreateModalOpen(false);
      setSelectedJob(updatedJobMaster);
      showSuccessScreen({
        title: 'Job Master Updated Successfully!',
        message: `Job Master "${updatedJobMaster.jobName}" (${updatedJobMaster.skuCode}) has been updated in database.`,
        entityType: 'Job Master',
        recordId: updatedJobMaster.id,
        details: [
          { label: 'Job Name', value: updatedJobMaster.jobName },
          { label: 'Client Name', value: updatedJobMaster.clientName },
          { label: 'SKU Code', value: updatedJobMaster.skuCode }
        ],
        primaryActionText: 'Done'
      });
      return;
    }

    const reservedSku = allocatedSkuRef.current;

    let jobMasterId = '';
    try {
      const [issued] = await allocateJobMasterIdsFromServer(1);
      jobMasterId = issued;
    } catch (err) {
      jobMasterId = allocateJobMasterIds((jobMasters || []).map(job => job.id), 1)[0];
    }

    const newJobMaster = {
      id: jobMasterId,
      skuCode: skuCode.trim(),
      jobName: jobName.trim(),
      clientName: clientName.trim(),
      structure: structureSummary,
      printWidthMm: parseFloat(printWidthMm) || 1000,
      faceLengthMm: parseFloat(faceLengthMm) || 1050,
      repeatLengthMm: parseFloat(repeatLengthMm) || 400,
      pouchOpenWidth: parseFloat(pouchOpenWidth) || 0,
      pouchHeight: parseFloat(pouchHeight) || 0,
      materialForm: materialForm || (sanitizedRouting.some(s => (s.operation || '').toLowerCase().includes('pouch')) ? 'Pouching Form' : 'Reel Form'),
      orderType: materialForm === 'Pouching Form' ? 'Pouching' : 'Reel',
      materialFormat: materialForm === 'Pouching Form' ? 'Pouching' : 'Reel',
      printing: normalizedPrinting,
      printingProcess: normalizedPrinting === 'Surface' ? 'Rotogravure Surface' : 'Rotogravure Reverse',
      layers,
      inkGsm: parseGsmValue(inkGsm),
      adhesiveGsm: parseGsmValue(adhesiveGsm),
      processRouting: sanitizedRouting,
      cylinderSku: skuCode.trim(),
      cylinderCost: formatInrAmount(cylinderCost) || '₹ 0.00',
      stationWiseInks,
      cylinderColors: stationWiseInks.map(s => s.shadeName).filter(Boolean),
      colorsCount: stationWiseInks.length > 0 ? stationWiseInks.length : (parseInt(colorsCount) || 6),
      engravuresName,
      costBorneBy,
      utilisationLimit: parseFloat(utilisationLimit) || 10000,
      silLogo: silLogo || '',
      arcMark: arcMark || 'Yes',
      slittingMark: slittingMark || 'Yes',
      trackerLine: trackerLine || 'Yes',
      specialInstructions: specialInstructions || '',
      creationDate: new Date().toISOString().split('T')[0]
    };

    try {
      if (onAddJobMaster) await onAddJobMaster(newJobMaster);
    } catch (err) {
      alert(err?.name === 'PartialSaveError' ? err.message : `The job master was not saved: ${err.message || err}`);
      return;
    }

    if (createCylinder && onAddCylinder) {
      try {
        await onAddCylinder({
          id: Date.now(),
          sku: skuCode.trim(),
          skuAllocated: Boolean(reservedSku) && reservedSku === skuCode.trim(),
          jobName: jobName.trim(),
          clientGroup: clientName.trim(),
          stationWiseInks,
          cylinderColors: stationWiseInks.map(s => s.shadeName).filter(Boolean),
          colorsCount: stationWiseInks.length > 0 ? stationWiseInks.length : (parseInt(colorsCount) || 6),
          cylinderCost: formatInrAmount(cylinderCost) || '₹ 0.00',
          engravuresName,
          costBorneBy,
          costBorneType: costBorneBy.includes('Client') ? 'client' : (costBorneBy.includes('Us') ? 'us' : 'both'),
          circumferenceMm: parseFloat(repeatLengthMm) || 400,
          faceLengthMm: parseFloat(faceLengthMm) || 1050,
          printWidthMm: parseFloat(printWidthMm) || 1000,
          layer1PrintedQtyKg: 0,
          dispatchedQty: 0,
          utilisationLimit: parseFloat(utilisationLimit) || 10000,
          status: 'Active In-Use',
          silLogo: silLogo || '',
          arcMark: arcMark || 'Yes',
          slittingMark: slittingMark || 'Yes',
          trackerLine: trackerLine || 'Yes',
          specialInstructions: specialInstructions || '',
          printing: normalizedPrinting
        });
      } catch (err) {
        alert(err?.name === 'PartialSaveError' ? err.message : `The job master was saved, but the linked cylinder was not: ${err.message || err}`);
        return;
      }
    }

    if (reservedSku && reservedSku === skuCode.trim()) {
      allocatedSkuRef.current = '';
    } else if (reservedSku) {
      releaseCylinderSkuReservation(reservedSku).catch((err) => {
        reportBackgroundFailure(err, 'A cylinder code reservation was not released');
      });
    }
    setIsCreateModalOpen(false);
    setSelectedJob(newJobMaster);
    showSuccessScreen({
      title: 'Job Master Created Successfully!',
      message: `Job Master "${jobName}" (${skuCode}) has been safely saved to the database.`,
      entityType: 'Job Master',
      recordId: jobMasterId,
      details: [
        { label: 'Job Name', value: jobName },
        { label: 'Client Name', value: clientName },
        { label: 'SKU Code', value: skuCode }
      ],
      primaryActionText: 'Done'
    });
  };

  const getLinkedCylinder = (job) => {
    if (!job || !cylinders) return null;
    return cylinders.find(c => 
      c.sku === job.skuCode || 
      c.sku === job.cylinderSku || 
      c.jobName === job.jobName
    );
  };

  const getJobProductionRecords = (job) => {
    if (!job || !productionRecords) return [];
    return productionRecords.filter(r => 
      r.jobName === job.jobName || 
      r.orderId === job.skuCode ||
      (r.jobName && r.jobName.includes(job.jobName))
    );
  };

  const handleOpenJobCard = (job) => {
    const explicit = cylindersLinkedToJobMaster(cylinders, job);
    const linkedCyl = explicit.length === 1 ? explicit[0] : null;
    const cardData = {
      jobMasterId: job.id,
      ...(linkedCyl ? { id: linkedCyl.id, cylinderId: linkedCyl.id } : {}),
      skuCode: job.skuCode,
      jobName: job.jobName,
      clientName: job.clientName,
      clientGroup: job.clientName,
      printWidthMm: job.printWidthMm || 1000,
      faceLengthMm: job.faceLengthMm || job.printWidthMm || 1050,
      repeatLengthMm: job.repeatLengthMm,
      circumferenceMm: job.repeatLengthMm,
      pouchOpenWidth: job.pouchOpenWidth,
      pouchHeight: job.pouchHeight,
      structure: job.structure,
      layers: job.layers || [],
      colorsCount: job.colorsCount || (linkedCyl ? linkedCyl.colorsCount : 6),
      cylinderCost: job.cylinderCost || (linkedCyl ? linkedCyl.cylinderCost : ''),
      engravuresName: job.engravuresName || (linkedCyl ? linkedCyl.engravuresName : ''),
      costBorneBy: job.costBorneBy || (linkedCyl ? linkedCyl.costBorneBy : 'Client (100%)'),
      creationDate: job.creationDate || new Date().toISOString().split('T')[0],
      jobCardFileUrl: job.jobCardFileUrl || job.artworkUrl || '',
      artworkUrl: job.jobCardFileUrl || job.artworkUrl || '',
      silLogo: job.silLogo || (linkedCyl ? linkedCyl.silLogo : "Yes - 'Pkg Material Mfg by - Samyak International Ltd'"),
      arcMark: job.arcMark || (linkedCyl ? linkedCyl.arcMark : 'Yes'),
      slittingMark: job.slittingMark || (linkedCyl ? linkedCyl.slittingMark : 'Yes'),
      trackerLine: job.trackerLine || (linkedCyl ? linkedCyl.trackerLine : 'Yes'),
      specialInstructions: job.specialInstructions || (linkedCyl ? linkedCyl.specialInstructions : ''),
      chkEyemark: job.chkEyemark ?? (linkedCyl?.chkEyemark ?? false),
      chkBarcode: job.chkBarcode ?? (linkedCyl?.chkBarcode ?? false),
      chkOrientation: job.chkOrientation ?? (linkedCyl?.chkOrientation ?? false),
      chkClientApproval: job.chkClientApproval ?? (linkedCyl?.chkClientApproval ?? false),
      approvedByHead: job.approvedByHead ?? (linkedCyl?.approvedByHead ?? false),
      approvedHeadName: job.approvedHeadName || (linkedCyl?.approvedHeadName || ''),
      approvedHeadDate: job.approvedHeadDate || (linkedCyl?.approvedHeadDate || ''),
      variant: job.variant || 'Standard',
      printing: canonicalJobPrinting(job.printing) || job.printing || '',
      invoiceTo: job.invoiceTo || 'Samyak International Ltd',
      shellSize: job.shellSize || '',
      petSize: job.petSize || ''
    };
    setActiveJobCardData(cardData);
  };

  const handleSaveJobCardData = async (updatedData, targetJobMaster, targetCylinder) => {
    const targetJob = targetJobMaster || selectedJob || jobMasters.find(j => j.id === updatedData.jobMasterId || j.skuCode === updatedData.skuCode);
    if (!targetJob) return;

    const fileUrl = updatedData.artworkUrl || updatedData.jobCardFileUrl || targetJob.jobCardFileUrl || '';
    const updatedJob = {
      ...targetJob,
      ...updatedData,
      jobCardFileUrl: fileUrl,
      artworkUrl: fileUrl,
      jobCardFileName: fileUrl ? (targetJob.jobCardFileName || 'Artwork_KLD_Proof.pdf') : null
    };

    if (selectedJob && selectedJob.id === updatedJob.id) {
      setSelectedJob(updatedJob);
    }
    if (activeJobCardData) {
      setActiveJobCardData(prev => ({ ...prev, ...updatedJob }));
    }
    try {
      if (onUpdateJobMaster) {
        await onUpdateJobMaster(updatedJob);
      } else if (onAddJobMaster) {
        await onAddJobMaster(updatedJob);
      } else {
        await saveJobMasterToSupabase(updatedJob);
      }
      if (targetCylinder) {
        if (onUpdateCylinder) {
          await onUpdateCylinder(targetCylinder);
        } else if (onAddCylinder) {
          await onAddCylinder(targetCylinder);
        } else {
          await saveCylinderToSupabase(targetCylinder);
        }
      }
    } catch (err) {
      alert(err?.name === 'PartialSaveError' ? err.message : `The job master was not saved: ${err.message || err}`);
    }
  };

  const handleFileUpload = (e) => {
    const file = e.target.files[0];
    if (!file || !selectedJob) return;

    if (file.size > 10 * 1024 * 1024) {
      alert("File size exceeds 10MB limit!");
      return;
    }

    const reader = new FileReader();
    reader.onload = async (evt) => {
      const fileUrl = evt.target.result;
      const updatedJob = {
        ...selectedJob,
        jobCardFileName: file.name,
        jobCardFileUrl: fileUrl,
        artworkUrl: fileUrl,
        jobCardUploadDate: new Date().toLocaleDateString('en-IN')
      };

      setSelectedJob(updatedJob);
      try {
        if (onUpdateJobMaster) await onUpdateJobMaster(updatedJob);
        else if (onAddJobMaster) await onAddJobMaster(updatedJob);
        else await saveJobMasterToSupabase(updatedJob);
      } catch (err) {
        alert(err?.name === 'PartialSaveError' ? err.message : `The job master was not saved: ${err.message || err}`);
        return;
      }
      alert(`File "${file.name}" linked to Job Master ${selectedJob.id} successfully!`);
    };
    reader.readAsDataURL(file);
  };

  const handleRemoveFile = async () => {
    if (!selectedJob || !window.confirm("Remove attached Job Card file from this Job Master?")) return;
    const updatedJob = {
      ...selectedJob,
      jobCardFileName: null,
      jobCardFileUrl: null,
      artworkUrl: null,
      jobCardUploadDate: null
    };

    setSelectedJob(updatedJob);
    try {
      if (onUpdateJobMaster) await onUpdateJobMaster(updatedJob);
      else if (onAddJobMaster) await onAddJobMaster(updatedJob);
      else await saveJobMasterToSupabase(updatedJob);
    } catch (err) {
      alert(err?.name === 'PartialSaveError' ? err.message : `The job master was not saved: ${err.message || err}`);
    }
  };

  const renderJobMasterModals = () => (
    <>
      {/* CREATE / EDIT JOB MASTER MODAL */}
      {isCreateModalOpen && (
        <div className="modal-overlay" onClick={closeCreateModal}>
          <div className="modal-content" style={{ width: '920px', maxWidth: '95vw', maxHeight: '90vh', overflowY: 'auto' }} onClick={e => e.stopPropagation()}>
            <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1.2rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <FileCode size={20} style={{ color: 'var(--primary-brand)' }} />
                {editingJobId ? 'Edit Job Master' : 'Create New Job Master'}
              </h3>
              <button className="btn-secondary" style={{ padding: '4px' }} onClick={closeCreateModal}><X size={18} /></button>
            </div>

            <form onSubmit={handleCreateJobMaster}>
              <div className="form-grid">
                {/* SKU Code */}
                <div>
                  <label className="form-label">SKU Code *</label>
                  <input
                    type="text"
                    className="form-control"
                    value={skuCode}
                    onChange={e => {
                      const next = e.target.value.toUpperCase();
                      if (allocatedSkuRef.current && next.trim() !== allocatedSkuRef.current) {
                        releaseAllocatedSku();
                      }
                      setSkuCode(next);
                    }}
                    required
                    disabled={!!editingJobId}
                    style={editingJobId ? { backgroundColor: '#f1f5f9', cursor: 'not-allowed' } : {}}
                  />
                  {isSkuDuplicate && (
                    <div style={{ color: '#dc2626', fontSize: '0.75rem', fontWeight: '700', marginTop: '4px' }}>
                      ⚠️ SKU Code "{skuCode}" already exists! Must be unique.
                    </div>
                  )}
                </div>

                {/* Job Name */}
                <div className="form-group">
                  <label>Job Name *</label>
                  <input type="text" className="form-control" required value={jobName} onChange={e => setJobName(e.target.value)} />
                </div>

                {/* Client Name with Dropdown */}
                <div className="form-group" style={{ gridColumn: 'span 2', position: 'relative' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                    <label style={{ fontWeight: '700', fontSize: '0.85rem' }}>Client Name *</label>
                    <button
                      type="button"
                      className="btn-secondary"
                      style={{ padding: '3px 10px', fontSize: '0.75rem', color: '#047857', borderColor: '#a7f3d0', background: '#ecfdf5', display: 'inline-flex', alignItems: 'center', gap: '4px', fontWeight: '700' }}
                      onClick={() => setIsOnboardModalOpen(true)}
                    >
                      <Plus size={13} /> Onboard New Client
                    </button>
                  </div>
                  <div style={{ position: 'relative' }}>
                    <div style={{ display: 'flex', alignItems: 'center' }}>
                      <input
                        type="text"
                        className="form-control"
                        placeholder="Type to search or select a client..."
                        required
                        value={clientName}
                        onChange={e => { setClientName(e.target.value); setClientSearchTerm(e.target.value); setIsClientDropdownOpen(true); }}
                        onFocus={() => setIsClientDropdownOpen(true)}
                      />
                      <button
                        type="button"
                        className="btn-secondary"
                        style={{ marginLeft: '6px', padding: '6px 10px', whiteSpace: 'nowrap' }}
                        onClick={() => setIsClientDropdownOpen(!isClientDropdownOpen)}
                      >
                        {isClientDropdownOpen ? '▲ Hide' : '▼ List All'}
                      </button>
                    </div>
                    {isClientDropdownOpen && (
                      <div style={{
                        position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100,
                        background: '#fff', border: '1px solid #cbd5e1', borderRadius: '8px',
                        boxShadow: '0 10px 15px -3px rgba(0,0,0,0.1)', maxHeight: '220px', overflowY: 'auto', marginTop: '4px'
                      }}>
                        <div style={{ padding: '8px 12px', borderBottom: '1px solid #f1f5f9', background: '#f8fafc' }}>
                          <input
                            type="text"
                            className="form-control"
                            style={{ fontSize: '0.8rem', padding: '4px 8px' }}
                            placeholder="Filter clients..."
                            value={clientSearchTerm}
                            onChange={e => setClientSearchTerm(e.target.value)}
                            autoFocus
                          />
                        </div>
                        {filteredClients.length > 0 ? (
                          filteredClients.map(c => (
                            <div
                              key={c.name}
                              style={{ padding: '8px 12px', cursor: 'pointer', fontSize: '0.85rem', borderBottom: '1px solid #f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
                              onClick={() => { setClientName(c.name); setIsClientDropdownOpen(false); }}
                            >
                              <span style={{ fontWeight: '600', color: '#0f172a' }}>{c.name}</span>
                              {c.gstin && <span style={{ fontSize: '0.75rem', color: '#64748b' }}>GST: {c.gstin}</span>}
                            </div>
                          ))
                        ) : (
                          <div style={{ padding: '12px', fontSize: '0.8rem', color: '#64748b', textAlign: 'center' }}>
                            No client found matching "{clientSearchTerm}".
                            <button
                              type="button"
                              style={{ display: 'block', margin: '6px auto 0', color: 'var(--primary-brand)', background: 'none', border: 'none', textDecoration: 'underline', cursor: 'pointer', fontWeight: '700' }}
                              onClick={() => { setNewClientName(clientSearchTerm); setIsOnboardModalOpen(true); setIsClientDropdownOpen(false); }}
                            >
                              + Quick Onboard "{clientSearchTerm}"
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Dimensions: Separate Inputs for Print Width and Face Length */}
                <div className="form-group">
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <span style={{ fontWeight: '700' }}>Print Width (PET Size) (mm) *</span>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 'normal' }}>Used for substrate raw material ordering & slitting</span>
                  </label>
                  <input 
                    type="number" 
                    className="form-control" 
                    required 
                    value={printWidthMm} 
                    onChange={e => setPrintWidthMm(e.target.value)} 
                    placeholder="e.g. 1000"
                  />
                </div>

                <div className="form-group">
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <span style={{ fontWeight: '700' }}>Face Length (Shell) (mm) *</span>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 'normal' }}>Used for cylinder records & cost calculations</span>
                  </label>
                  <input 
                    type="number" 
                    className="form-control" 
                    required 
                    value={faceLengthMm} 
                    onChange={e => setFaceLengthMm(e.target.value)} 
                    placeholder="e.g. 1050"
                  />
                </div>

                <div className="form-group">
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <span style={{ fontWeight: '700' }}>Repeat Length / Circumference (mm) *</span>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 'normal' }}>Printing repeat cylinder circumference</span>
                  </label>
                  <input 
                    type="number" 
                    className="form-control" 
                    required 
                    value={repeatLengthMm} 
                    onChange={e => setRepeatLengthMm(e.target.value)} 
                    placeholder="e.g. 400"
                  />
                </div>

                <div className="form-group">
                  <label style={{ fontWeight: '700' }}>Material Supply Form *</label>
                  <SearchableSelect 
                    className="form-control" 
                    value={materialForm} 
                    onChange={e => setMaterialForm(e.target.value)}
                    style={{ fontWeight: '700' }}
                  >
                    <option value="Reel Form">📦 Reel Form (Roll Supply)</option>
                    <option value="Pouching Form">🛍️ Pouching Form (Pouch Line)</option>
                  </SearchableSelect>
                </div>

                <div className="form-group">
                  <label style={{ display: 'flex', flexDirection: 'column', gap: '2px' }}>
                    <span style={{ fontWeight: '700' }}>Printing (Reverse / Surface) *</span>
                    <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: 'normal' }}>Required for wastage allowances &amp; routing</span>
                  </label>
                  <SearchableSelect
                    className="form-control"
                    data-testid="job-master-printing"
                    required
                    value={printing}
                    onChange={e => setPrinting(e.target.value)}
                    style={{ fontWeight: '700' }}
                  >
                    <option value="">-- Select Reverse or Surface --</option>
                    <option value="Reverse">Reverse</option>
                    <option value="Surface">Surface</option>
                  </SearchableSelect>
                </div>

                <div className="form-group">
                  <label>Pouch Open Width (mm)</label>
                  <input type="number" className="form-control" value={pouchOpenWidth} onChange={e => setPouchOpenWidth(e.target.value)} placeholder="e.g. 120" />
                </div>
                <div className="form-group">
                  <label>Pouch Height (mm)</label>
                  <input type="number" className="form-control" value={pouchHeight} onChange={e => setPouchHeight(e.target.value)} placeholder="e.g. 150" />
                </div>

                {/* Multi-Layer Substrate */}
                <div style={{ gridColumn: '1 / -1', background: '#f8fafc', padding: '16px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px' }}>
                    <div>
                      <strong style={{ fontSize: '0.9rem', color: '#1e293b' }}>Substrate Structure (Laminate Layers) <span style={{ color: '#dc2626' }}>*</span></strong>
                      <div style={{ fontSize: '0.75rem', color: '#64748b', marginTop: '2px' }}>
                        Summary: <code style={{ fontWeight: '700', color: '#0f172a' }}>{layers.map(l => `${l.filmType} ${l.micron}µ`).join(' / ')}</code>
                      </div>
                    </div>
                    <button type="button" className="btn-secondary" style={{ padding: '4px 8px', fontSize: '0.75rem' }} onClick={addLayer}>
                      <Plus size={14} /> Add Layer
                    </button>
                  </div>
                  {layers.map((l, idx) => {
                    const pw = parseFloat(printWidthMm) || 1000;
                    const defaultW = isLDFilm(l.filmType) ? pw + 5 : pw;
                    const widthVal = (l.widthMm !== undefined && l.widthMm !== '' && !isNaN(parseFloat(l.widthMm)))
                      ? l.widthMm
                      : defaultW;
                    const isEligible = isMetalloceneEligibleFilm(l.filmType);
                    return (
                      <div key={l.id} style={{ display: 'grid', gridTemplateColumns: isEligible ? '70px 1fr 80px 85px 85px 32px' : '70px 1fr 90px 100px 32px', gap: '8px', alignItems: 'center', marginBottom: '8px' }}>
                        <span style={{ fontSize: '0.8rem', fontWeight: '600' }}>Layer {idx + 1}</span>
                        <SearchableSelect 
                          className="form-control" 
                          style={{ padding: '4px 8px', fontSize: '0.85rem' }} 
                          value={l.filmType} 
                          onChange={e => {
                            const newType = e.target.value;
                            const newDefW = isLDFilm(newType) ? pw + 5 : pw;
                            setLayers(prev => prev.map(item => item.id === l.id ? { ...item, filmType: newType, widthMm: newDefW } : item));
                          }}
                        >
                          {availableFilmTypes.map(f => <option key={f} value={f}>{f} ({FILM_DENSITIES[f]} g/cc)</option>)}
                        </SearchableSelect>
                        <input 
                          type="number" 
                          className="form-control" 
                          style={{ padding: '4px 8px', fontSize: '0.85rem' }} 
                          value={l.micron} 
                          onChange={e => setLayers(prev => prev.map(item => item.id === l.id ? { ...item, micron: parseFloat(e.target.value) || 0 } : item))} 
                          placeholder="Microns" 
                        />
                        <input 
                          type="number" 
                          className="form-control" 
                          style={{ padding: '4px 8px', fontSize: '0.85rem', fontWeight: '700', color: '#1e40af' }} 
                          value={widthVal} 
                          onChange={e => setLayers(prev => prev.map(item => item.id === l.id ? { ...item, widthMm: e.target.value } : item))} 
                          placeholder="Width mm"
                          title="Film Width (mm)" 
                        />
                        {isEligible && (
                          <SearchableSelect
                            className="form-control"
                            style={{ padding: '4px 6px', fontSize: '0.8rem' }}
                            value={l.metallocenePct || ''}
                            onChange={e => {
                              const val = e.target.value;
                              setLayers(prev => prev.map(item => item.id === l.id ? { ...item, metallocenePct: val } : item));
                            }}
                            title="Metallocene Percentage (%)"
                          >
                            <option value="">Met %</option>
                            {METALLOCENE_OPTIONS.map(opt => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </SearchableSelect>
                        )}
                        {layers.length > 1 && <button type="button" className="btn-secondary" style={{ padding: '4px' }} onClick={() => removeLayer(l.id)}><X size={14} /></button>}
                      </div>
                    );
                  })}
                </div>

                {/* Simplified Process Routing & Machine Sequence */}
                <div style={{ gridColumn: '1 / -1', background: '#f8fafc', padding: '14px 16px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
                    <div>
                      <strong style={{ fontSize: '0.88rem', color: '#1e293b', display: 'flex', alignItems: 'center', gap: '6px' }}>
                        <Cpu size={16} style={{ color: 'var(--primary-brand)' }} /> Process Routing & Machine Sequence
                      </strong>
                      <div style={{ fontSize: '0.73rem', color: '#64748b', marginTop: '1px' }}>
                        Auto-assigned machinery and passes. Intermediate outputs: <span style={{ color: '#0369a1', fontWeight: '700' }}>SFG</span> • Final: <span style={{ color: '#047857', fontWeight: '700' }}>FG</span>.
                      </div>
                    </div>

                    {/* Fast Presets */}
                    <div style={{ display: 'flex', gap: '4px', alignItems: 'center', flexWrap: 'wrap' }}>
                      <span style={{ fontSize: '0.7rem', fontWeight: '700', color: '#64748b', marginRight: '2px' }}>Presets:</span>
                      <button 
                        type="button" 
                        className="btn-secondary" 
                        style={{ padding: '3px 8px', fontSize: '0.72rem', fontWeight: '700' }} 
                        onClick={() => applyRoutingPreset('2-ply')}
                      >
                        2-Ply Roll
                      </button>
                      <button 
                        type="button" 
                        className="btn-secondary" 
                        style={{ padding: '3px 8px', fontSize: '0.72rem', fontWeight: '700' }} 
                        onClick={() => applyRoutingPreset('3-ply')}
                      >
                        3-Ply Triplex
                      </button>
                      <button 
                        type="button" 
                        className="btn-secondary" 
                        style={{ padding: '3px 8px', fontSize: '0.72rem', fontWeight: '700' }} 
                        onClick={() => applyRoutingPreset('pouch')}
                      >
                        Pouch Line
                      </button>
                      <button 
                        type="button" 
                        className="btn-secondary" 
                        style={{ padding: '3px 8px', fontSize: '0.72rem', color: 'var(--primary-brand)', borderColor: 'var(--primary-brand)', fontWeight: '700' }} 
                        onClick={() => setProcessRouting(generateDefaultRouting(layers, machines))}
                        title="Auto-generate standard sequence from active layers"
                      >
                        <Sparkles size={12} style={{ marginRight: '3px' }} /> Auto-Sync
                      </button>
                      <button 
                        type="button" 
                        className="btn-secondary" 
                        style={{ padding: '3px 8px', fontSize: '0.72rem', fontWeight: '700' }} 
                        onClick={handleAddRoutingStep}
                      >
                        <Plus size={12} style={{ marginRight: '2px' }} /> Add Step
                      </button>
                    </div>
                  </div>

                  {/* Compact Scrollable Table */}
                  <div style={{ background: '#ffffff', borderRadius: '6px', border: '1px solid #e2e8f0', overflowX: 'auto' }}>
                    <table className="data-table" style={{ margin: 0, fontSize: '0.8rem', width: '100%', minWidth: '650px' }}>
                      <thead>
                        <tr style={{ background: '#f1f5f9' }}>
                          <th style={{ width: '36px', padding: '6px 8px', textAlign: 'center' }}>#</th>
                          <th style={{ padding: '6px 8px', minWidth: '150px' }}>Operation</th>
                          <th style={{ padding: '6px 8px', minWidth: '180px' }}>Machine (From Settings)</th>
                          <th style={{ padding: '6px 8px', minWidth: '130px' }}>Pass / Cycle</th>
                          <th style={{ width: '80px', padding: '6px 8px', textAlign: 'center' }}>Type</th>
                          <th style={{ width: '50px', padding: '6px 8px', textAlign: 'center' }}></th>
                        </tr>
                      </thead>
                      <tbody>
                        {processRouting.map((step, idx) => {
                          const isLast = idx === processRouting.length - 1;
                          const isFG = step.stageOutput === 'Finished Goods (FG)' || 
                                       step.operation === 'Final Inspection & Dispatch' || 
                                       isLast;
                          return (
                            <tr key={step.id || idx} style={{ background: idx % 2 === 0 ? '#ffffff' : '#fafafa' }}>
                              <td style={{ textAlign: 'center', fontWeight: '800', color: 'var(--text-muted)' }}>
                                {idx + 1}
                              </td>
                              <td style={{ padding: '4px 6px' }}>
                                <SearchableSelect 
                                  className="form-control" 
                                  style={{ padding: '2px 6px', fontSize: '0.78rem', height: '28px', minWidth: '140px' }}
                                  value={step.operation}
                                  onChange={e => handleUpdateRoutingStep(step.id, 'operation', e.target.value)}
                                >
                                  <option value="Rotogravure Printing">Rotogravure Printing</option>
                                  <option value="Rotogravure Printing (Surface)">Rotogravure Printing (Surface)</option>
                                  <option value="Solventless Lamination">Solventless Lamination</option>
                                  <option value="Solvent-based Lamination">Solvent-based Lamination</option>
                                  <option value="Extrusion Lamination">Extrusion Lamination</option>
                                  <option value="Slitting & Rewinding">Slitting & Rewinding</option>
                                  <option value="Pouch Making & Sealing">Pouch Making & Sealing</option>
                                  <option value="Doctoring Rewinder">Doctoring Rewinder</option>
                                  <option value="Final Inspection & Dispatch">Final Inspection & Dispatch</option>
                                </SearchableSelect>
                              </td>
                              <td style={{ padding: '4px 6px' }}>
                                <SearchableSelect 
                                  className="form-control" 
                                  style={{ padding: '2px 6px', fontSize: '0.78rem', height: '28px', fontWeight: '600', minWidth: '170px' }}
                                  value={step.machineId}
                                  onChange={e => handleUpdateRoutingStep(step.id, 'machineId', e.target.value)}
                                >
                                  {machines && machines.length > 0 ? (
                                    machines.map(m => (
                                      <option key={m.id} value={m.id}>
                                        {m.name} ({m.type || 'Machine'})
                                      </option>
                                    ))
                                  ) : (
                                    <>
                                      <option value="MAC-ROTO-1">Rotogravure Press 1</option>
                                      <option value="MAC-LAM-1">Solventless Laminator 1</option>
                                      <option value="MAC-SLIT-1">High Speed Slitter 1</option>
                                    </>
                                  )}
                                  <option value="MANUAL-PACKING">Dispatch & Packing Bay</option>
                                </SearchableSelect>
                              </td>
                              <td style={{ padding: '4px 6px' }}>
                                <SearchableSelect 
                                  className="form-control" 
                                  style={{ padding: '2px 6px', fontSize: '0.78rem', height: '28px', minWidth: '120px' }}
                                  value={step.pass}
                                  onChange={e => handleUpdateRoutingStep(step.id, 'pass', e.target.value)}
                                >
                                  <option value="Single Pass">Single Pass</option>
                                  <option value="Pass 1 (Single Pass)">Pass 1 (Single Pass)</option>
                                  <option value="Pass 1 (Layer 1 + Layer 2)">Pass 1 (L1 + L2)</option>
                                  <option value="Pass 2 (2-Ply + Layer 3)">Pass 2 (2-Ply + L3)</option>
                                  <option value="Pass 3 (3-Ply + Layer 4)">Pass 3 (3-Ply + L4)</option>
                                  <option value="Final Stage">Final Stage</option>
                                </SearchableSelect>
                              </td>
                              <td style={{ textAlign: 'center', padding: '4px 6px' }}>
                                <span style={{
                                  fontSize: '0.68rem',
                                  fontWeight: '800',
                                  padding: '2px 6px',
                                  borderRadius: '9999px',
                                  background: isFG ? '#ecfdf5' : '#e0f2fe',
                                  color: isFG ? '#047857' : '#0369a1',
                                  border: isFG ? '1px solid #a7f3d0' : '1px solid #bae6fd',
                                  display: 'inline-block'
                                }}>
                                  {isFG ? 'FG' : 'SFG'}
                                </span>
                              </td>
                              <td style={{ textAlign: 'center', padding: '4px 6px' }}>
                                {processRouting.length > 1 && (
                                  <button 
                                    type="button" 
                                    className="btn-secondary" 
                                    style={{ padding: '2px 6px', fontSize: '0.7rem', color: '#dc2626', borderColor: '#fca5a5' }}
                                    onClick={() => handleRemoveRoutingStep(step.id)}
                                    title="Remove step"
                                  >
                                    <Trash2 size={12} />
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

                {/* Colors & Cost */}
                <div className="form-group"><label>Colors Count (No. of Cylinders)</label><input type="number" className="form-control" value={colorsCount} onChange={e => setColorsCount(e.target.value)} /></div>
                <div className="form-group"><label>Engraver Name</label><input type="text" className="form-control" value={engravuresName} onChange={e => setEngravuresName(e.target.value)} /></div>

                {/* Station-wise Inks Manager */}
                <div style={{ gridColumn: '1 / -1', marginTop: '4px' }}>
                  <StationWiseInksManager 
                    title="Station-wise Inks & Cylinder Stations"
                    stationWiseInks={stationWiseInks}
                    colorsCount={parseInt(colorsCount) || 6}
                    inks={inks}
                    solventPricePerKg={getMaterialCostSettings()?.solventPricePerKg || 150}
                    fallbackInkRate={getMaterialCostSettings()?.liquidInkPrice || 1500}
                    showInkCost={canSeeInkCosting(currentUser)}
                    onSave={async (updatedStations) => {
                      setStationWiseInks(updatedStations);
                      setColorsCount(updatedStations.length);
                      const editingJob = editingJobId ? jobMasters.find(j => j.id === editingJobId) : null;
                      if (editingJob?.id) {
                        const colorNames = extractStationColorNames(updatedStations);
                        const updatedJM = {
                          ...editingJob,
                          stationWiseInks: updatedStations,
                          cylinderColors: colorNames,
                          colorsCount: updatedStations.length
                        };
                        if (selectedJob && selectedJob.id === editingJob.id) {
                          setSelectedJob(prev => prev ? {
                            ...prev,
                            stationWiseInks: updatedStations,
                            cylinderColors: colorNames,
                            colorsCount: updatedStations.length
                          } : prev);
                        }
                        if (onUpdateJobMaster) {
                          await onUpdateJobMaster(updatedJM);
                        } else {
                          await saveJobMasterToSupabase(updatedJM);
                        }
                      }
                    }}
                  />
                </div>

                <div className="form-group"><label>Total Set Cylinder Cost (₹)</label><input type="text" className="form-control" value={cylinderCost} onChange={e => setCylinderCost(e.target.value)} /></div>
                <div className="form-group"><label>Cost Borne By</label>
                  <SearchableSelect className="form-control" value={costBorneBy} onChange={e => setCostBorneBy(e.target.value)}>
                    <option value="Client (100%)">Client (100%)</option>
                    <option value="Us (100%)">Us / Samyak (100%)</option>
                    <option value="Both (50/50)">Both (50/50)</option>
                  </SearchableSelect>
                </div>

                <div className="form-group"><label>Max Utilisation Limit (Kg)</label><input type="number" className="form-control" value={utilisationLimit} onChange={e => setUtilisationLimit(e.target.value)} /></div>

                {/* Pre-Costing Target GSMs Section */}
                <div style={{ gridColumn: '1 / -1', background: '#eff6ff', padding: '16px', borderRadius: '8px', border: '1px solid #bfdbfe' }}>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: '800', color: '#1e40af', marginBottom: '12px', borderBottom: '1px solid #dbeafe', paddingBottom: '6px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                    <Layers size={16} /> Pre-Costing Target GSMs (Ink & Adhesive)
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div className="form-group">
                      <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e3a8a' }}>Pre-Costing Dry Ink GSM (g/m²)</label>
                      <input 
                        type="number" 
                        step="0.05"
                        min="0"
                        className="form-control" 
                        style={{ padding: '6px 10px', fontSize: '0.85rem' }} 
                        value={inkGsm} 
                        onChange={e => setInkGsm(e.target.value)} 
                        placeholder="e.g. 1.5" 
                      />
                      <div style={{ fontSize: '0.72rem', color: '#3b82f6', marginTop: '2px' }}>Used for printing ink consumption pre-costing target (Default: 1.5 g/m²)</div>
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '0.8rem', fontWeight: '700', color: '#1e3a8a' }}>Pre-Costing Adhesive GSM (g/m²)</label>
                      <input 
                        type="number" 
                        step="0.05"
                        min="0"
                        className="form-control" 
                        style={{ padding: '6px 10px', fontSize: '0.85rem' }} 
                        value={adhesiveGsm} 
                        onChange={e => setAdhesiveGsm(e.target.value)} 
                        placeholder="e.g. 1.5" 
                      />
                      <div style={{ fontSize: '0.72rem', color: '#3b82f6', marginTop: '2px' }}>Used for solventless/solvent adhesive target per ply (Default: 1.5 g/m²)</div>
                    </div>
                  </div>
                </div>

                {/* Press Marks & Quality Guidelines Section */}
                <div style={{ gridColumn: 'span 2', background: '#f8fafc', padding: '16px', borderRadius: '8px', border: '1px solid #cbd5e1' }}>
                  <h4 style={{ fontSize: '0.9rem', fontWeight: '800', color: '#0f172a', marginBottom: '12px', borderBottom: '1px solid #e2e8f0', paddingBottom: '6px' }}>
                    Press Marks & Quality Guidelines
                  </h4>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                    <div className="form-group">
                      <label style={{ fontSize: '0.75rem', color: '#64748b' }}>SIL Logo / Press Line</label>
                      <input 
                        type="text" 
                        className="form-control" 
                        style={{ padding: '6px 10px', fontSize: '0.85rem' }} 
                        value={silLogo} 
                        onChange={e => setSilLogo(e.target.value)} 
                        placeholder="e.g. Yes - 'Pkg Material Mfg by - Samyak International Ltd'" 
                      />
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '0.75rem', color: '#64748b' }}>ARC Mark</label>
                      <SearchableSelect className="form-control" style={{ padding: '6px 10px', fontSize: '0.85rem' }} value={arcMark} onChange={e => setArcMark(e.target.value)}>
                        <option value="Yes">Yes (Standard)</option>
                        <option value="Yes (Both Edges)">Yes (Both Edges)</option>
                        <option value="No">No</option>
                      </SearchableSelect>
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '0.75rem', color: '#64748b' }}>Slitting Mark</label>
                      <SearchableSelect className="form-control" style={{ padding: '6px 10px', fontSize: '0.85rem' }} value={slittingMark} onChange={e => setSlittingMark(e.target.value)}>
                        <option value="Yes">Yes (Standard)</option>
                        <option value="1.5mm Dashed">1.5mm Dashed</option>
                        <option value="Continuous Solid Line">Continuous Solid Line</option>
                        <option value="No">No</option>
                      </SearchableSelect>
                    </div>
                    <div className="form-group">
                      <label style={{ fontSize: '0.75rem', color: '#64748b' }}>Tracker Line</label>
                      <SearchableSelect className="form-control" style={{ padding: '6px 10px', fontSize: '0.85rem' }} value={trackerLine} onChange={e => setTrackerLine(e.target.value)}>
                        <option value="Yes">Yes (Standard)</option>
                        <option value="Continuous 1mm">Continuous 1mm</option>
                        <option value="No">No</option>
                      </SearchableSelect>
                    </div>
                    <div className="form-group" style={{ gridColumn: 'span 2' }}>
                      <label style={{ fontSize: '0.75rem', color: '#64748b' }}>Special Quality Guidelines & Plant Instructions</label>
                      <textarea 
                        className="form-control" 
                        rows="2" 
                        style={{ padding: '6px 10px', fontSize: '0.85rem' }} 
                        value={specialInstructions} 
                        onChange={e => setSpecialInstructions(e.target.value)} 
                        placeholder="e.g. Core 76mm ID. Winding direction: Face Out. Maintain solvent retention < 5 mg/m²." 
                      />
                    </div>
                  </div>
                </div>

                {!editingJobId && (
                  <div style={{ gridColumn: 'span 2', background: '#ecfdf5', padding: '12px', borderRadius: '6px', border: '1px solid #a7f3d0' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: '8px', cursor: 'pointer', fontSize: '0.85rem', fontWeight: '700', color: '#047857' }}>
                      <input type="checkbox" checked={createCylinder} onChange={e => setCreateCylinder(e.target.checked)} />
                      Automatically create linked Cylinder Set in Cylinder Database
                    </label>
                  </div>
                )}
              </div>

              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '12px' }}>
                <button type="button" className="btn-secondary" onClick={closeCreateModal}>Cancel</button>
                <button type="submit" className="btn-primary" disabled={isSkuDuplicate} style={isSkuDuplicate ? { opacity: 0.6, cursor: 'not-allowed' } : {}}>
                  <CheckCircle2 size={16} /> {editingJobId ? 'Save Changes' : 'Save Job Master'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* QUICK CLIENT ONBOARDING MODAL */}
      {isOnboardModalOpen && (
        <div className="modal-overlay" style={{ zIndex: 2000 }} onClick={() => setIsOnboardModalOpen(false)}>
          <div className="glass-card modal-content" style={{ width: '560px', maxWidth: '95vw', padding: '24px' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ fontSize: '1.15rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)' }}>
                <Building2 size={20} style={{ color: 'var(--primary-brand)' }} /> Quick Client Onboarding
              </h3>
              <button type="button" className="btn-secondary" style={{ padding: '4px' }} onClick={() => setIsOnboardModalOpen(false)}><X size={16} /></button>
            </div>
            <form onSubmit={handleOnboardClientSubmit}>
              <div className="form-grid" style={{ gridTemplateColumns: 'repeat(2, 1fr)', gap: '14px' }}>
                <div className="form-group" style={{ gridColumn: 'span 2' }}>
                  <label style={{ fontWeight: '700' }}>Company / Client Name *</label>
                  <input type="text" className="form-control" required placeholder="e.g. Britannia Industries Ltd" value={newClientName} onChange={e => setNewClientName(e.target.value)} />
                </div>
                <div className="form-group">
                  <label>Contact Person</label>
                  <input type="text" className="form-control" placeholder="Key contact name" value={newContactPerson} onChange={e => setNewContactPerson(e.target.value)} />
                </div>
                <div className="form-group">
                  <label>Phone Number</label>
                  <input type="text" className="form-control" placeholder="10-digit mobile" value={newPhone} onChange={e => setNewPhone(e.target.value)} />
                </div>
                <div className="form-group">
                  <label>GSTIN Number</label>
                  <input type="text" className="form-control" placeholder="23AAAC..." value={newGstin} onChange={e => setNewGstin(e.target.value)} />
                </div>
                <div className="form-group">
                  <label>Email Address</label>
                  <input type="email" className="form-control" placeholder="purchase@client.com" value={newEmail} onChange={e => setNewEmail(e.target.value)} />
                </div>
                <div className="form-group" style={{ gridColumn: 'span 2' }}>
                  <label>Billing & Delivery Address</label>
                  <textarea className="form-control" rows="2" placeholder="Plot 45, Pithampur Industrial Area, Sector 3, Dhar MP" value={newAddress} onChange={e => setNewAddress(e.target.value)} />
                </div>
                <div className="form-group" style={{ gridColumn: 'span 2' }}>
                  <label>Payment Terms</label>
                  <SearchableSelect className="form-control" value={newPaymentTerms} onChange={e => setNewPaymentTerms(e.target.value)}>
                    <option value="30 Days Net">30 Days Net</option>
                    <option value="15 Days Net">15 Days Net</option>
                    <option value="45 Days Net">45 Days Net</option>
                    <option value="50% Advance, Balance Before Dispatch">50% Advance, Balance Before Dispatch</option>
                    <option value="Immediate / Cash on Delivery">Immediate / Cash on Delivery</option>
                  </SearchableSelect>
                </div>
              </div>
              <div style={{ marginTop: '20px', display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsOnboardModalOpen(false)}>Cancel</button>
                <button type="submit" className="btn-primary" style={{ background: '#047857', borderColor: '#047857' }}>
                  <CheckCircle2 size={16} /> Save Client & Auto-Fill
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* BULK UPLOAD JOB MASTERS CSV MODAL           */}
      {/* ========================================== */}
      {isBulkModalOpen && (
        <div className="modal-overlay" onClick={() => setIsBulkModalOpen(false)}>
          <div className="glass-card modal-content" style={{ width: '1000px', maxWidth: '95vw', maxHeight: '92vh', overflowY: 'auto', padding: '24px' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', borderBottom: '1px solid var(--border-color)', paddingBottom: '12px' }}>
              <div>
                <h3 style={{ fontSize: '1.25rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '10px', margin: 0, color: 'var(--text-primary)' }}>
                  <FileSpreadsheet size={24} style={{ color: '#047857' }} /> Bulk Upload Job Masters (CSV Cross-Check)
                </h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.84rem', margin: '4px 0 0 0' }}>
                  Verify column header mapping and preview parsed Job Master templates before batch ingestion into Supabase database tables.
                </p>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={handleDownloadSampleCSV}
                  style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '0.8rem', padding: '6px 12px' }}
                >
                  <Download size={14} style={{ color: '#047857' }} /> Download Sample CSV
                </button>
                <button type="button" className="btn-icon" onClick={() => setIsBulkModalOpen(false)}>
                  <X size={18} />
                </button>
              </div>
            </div>

            {/* STEP 1: HEADER MAPPING CROSS-CHECK */}
            <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '8px', border: '1px solid #cbd5e1', marginBottom: '16px' }}>
              <h4 style={{ fontSize: '0.9rem', fontWeight: '800', color: '#0f172a', marginBottom: '10px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                <CheckCircle2 size={16} style={{ color: '#047857' }} /> 1. Cross-Check Column Header Mapping
              </h4>
              <p style={{ fontSize: '0.78rem', color: '#475569', marginBottom: '14px' }}>
                CSV File: <strong>{bulkCsvFileName}</strong> ({bulkParsedRows.length} rows parsed). Match your CSV columns to standard Job Master fields below:
              </p>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '12px' }}>
                {[
                  { key: 'skuCode', label: 'SKU / Item Code *' },
                  { key: 'jobName', label: 'Job / Design Name *' },
                  { key: 'clientName', label: 'Client / Customer Name' },
                  { key: 'colorsCount', label: 'Colors Count' },
                  { key: 'printWidthMm', label: 'Print Width (mm)' },
                  { key: 'faceLengthMm', label: 'Face Length (mm)' },
                  { key: 'repeatLengthMm', label: 'Repeat Length (mm)' },
                  { key: 'structure', label: 'Film Structure' },
                  { key: 'printing', label: 'Printing (Reverse / Surface) *' },
                  { key: 'cylinderCost', label: 'Cylinder Cost (₹)' },
                  { key: 'engravuresName', label: 'Engraver Name' }
                ].map(field => (
                  <div key={field.key} style={{ background: '#ffffff', padding: '8px 10px', borderRadius: '6px', border: '1px solid #e2e8f0' }}>
                    <div style={{ fontSize: '0.75rem', fontWeight: '700', color: '#334155', marginBottom: '4px' }}>{field.label}</div>
                    <SearchableSelect
                      className="form-control"
                      style={{ fontSize: '0.8rem', padding: '4px 8px' }}
                      value={Object.keys(bulkHeaderMapping).find(h => bulkHeaderMapping[h] === field.key) || ''}
                      onChange={e => {
                        const selHeader = e.target.value;
                        setBulkHeaderMapping(prev => {
                          const next = { ...prev };
                          Object.keys(next).forEach(k => { if (next[k] === field.key) delete next[k]; });
                          if (selHeader) next[selHeader] = field.key;
                          return next;
                        });
                      }}
                    >
                      <option value="">— Unmapped —</option>
                      {bulkParsedHeaders.map(h => (
                        <option key={h} value={h}>{h}</option>
                      ))}
                    </SearchableSelect>
                  </div>
                ))}
              </div>

              {/* AUTO-CREATE LINKED CYLINDERS TOGGLE */}
              <div style={{ marginTop: '14px', background: '#ecfdf5', padding: '10px 14px', borderRadius: '6px', border: '1px solid #a7f3d0', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <label style={{ fontSize: '0.82rem', fontWeight: '700', color: '#047857', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
                  <input type="checkbox" checked={bulkAutoCreateCylinders} onChange={e => setBulkAutoCreateCylinders(e.target.checked)} />
                  ⚡ Automatically Create & Link Rotogravure Cylinders for all bulk-imported jobs
                </label>
                <span style={{ fontSize: '0.72rem', color: '#047857', fontWeight: '600' }}>Both records will be saved to Supabase</span>
              </div>
            </div>

            {/* STEP 2: LIVE PREVIEW TABLE */}
            <div style={{ background: '#ffffff', padding: '16px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
              <h4 style={{ fontSize: '0.9rem', fontWeight: '800', color: '#0f172a', marginBottom: '10px', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <span><FileCode size={16} style={{ color: 'var(--primary-brand)' }} /> 2. Data Ingestion Preview ({bulkPreviewJobs.length} Record(s))</span>
                <span style={{ fontSize: '0.78rem', color: '#64748b' }}>Ready for Supabase PostgreSQL Upsert</span>
              </h4>

              <div style={{ maxHeight: '280px', overflowY: 'auto', border: '1px solid #e2e8f0', borderRadius: '6px' }}>
                <table className="data-table" style={{ fontSize: '0.8rem' }}>
                  <thead style={{ position: 'sticky', top: 0, background: '#f8fafc', zIndex: 10 }}>
                    <tr>
                      <th>#</th>
                      <th>SKU Code</th>
                      <th>Job Name</th>
                      <th>Client Name</th>
                      <th>Colors</th>
                      <th>Printing *</th>
                      <th>Dimensions</th>
                      <th>Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkPreviewJobs.map((job, idx) => (
                      <tr key={idx} style={{ background: job.printingMissing ? '#fef2f2' : 'transparent' }}>
                        <td>{idx + 1}</td>
                        <td style={{ fontWeight: '700', color: 'var(--primary-brand)' }}>{job.skuPending ? 'Assigned on import' : job.skuCode}</td>
                        <td style={{ fontWeight: '700' }}>{job.jobName}</td>
                        <td>{job.clientName}</td>
                        <td>🎨 {job.colorsCount} C</td>
                        <td>
                          <select
                            className="form-control"
                            data-testid={`jm-bulk-printing-${idx}`}
                            value={job.printing || ''}
                            onChange={e => setBulkPrintingOverrides(prev => ({ ...prev, [idx]: e.target.value }))}
                            style={{ padding: '2px 6px', fontSize: '0.78rem', minWidth: '110px' }}
                          >
                            <option value="">-- Select --</option>
                            <option value="Reverse">Reverse</option>
                            <option value="Surface">Surface</option>
                          </select>
                        </td>
                        <td>{job.printWidthMm}W × {job.repeatLengthMm}R mm</td>
                        <td>
                          {job.printingMissing ? (
                            <span className="badge badge-warning" style={{ fontSize: '0.7rem' }}>Missing Printing</span>
                          ) : (
                            <span className="badge badge-success" style={{ fontSize: '0.7rem' }}>Ready to Import</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* FOOTER ACTIONS */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '16px', borderTop: '1px solid #e2e8f0', paddingTop: '12px' }}>
              <div style={{ fontSize: '0.8rem', color: '#64748b' }}>
                💡 <b>Database Persistence:</b> Job Master records will be persisted directly to Supabase tables.
              </div>
              <div style={{ display: 'flex', gap: '10px' }}>
                <button type="button" className="btn-secondary" onClick={() => setIsBulkModalOpen(false)}>Cancel</button>
                <button
                  type="button"
                  className="btn-primary"
                  data-testid="confirm-jm-csv"
                  disabled={bulkPreviewJobs.length === 0 || bulkPreviewJobs.some(job => job.printingMissing)}
                  onClick={handleConfirmBulkUploadJobMasters}
                >
                  <CheckCircle2 size={16} /> Confirm & Ingest {bulkPreviewJobs.filter(job => !job.printingMissing).length} Job Master(s)
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ========================================== */}
      {/* INTERACTIVE LINK / CREATE CYLINDER MODAL   */}
      {/* ========================================== */}
      {linkingJobMaster && (
        <div className="modal-overlay" style={{ zIndex: 2100 }} onClick={() => setLinkingJobMaster(null)}>
          <div className="glass-card modal-content" style={{ width: '600px', maxWidth: '95vw', padding: '24px' }} onClick={e => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', borderBottom: '1px solid var(--border-color)', paddingBottom: '10px' }}>
              <div>
                <h3 style={{ fontSize: '1.15rem', fontWeight: '800', display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-primary)', margin: 0 }}>
                  <Link size={20} style={{ color: 'var(--primary-brand)' }} /> Link Job Master to Rotogravure Cylinder
                </h3>
                <p style={{ color: 'var(--text-secondary)', fontSize: '0.8rem', margin: '4px 0 0 0' }}>
                  Target Job SKU: <strong style={{ color: 'var(--primary-brand)' }}>{linkingJobMaster.skuCode}</strong> | Job: <strong>{linkingJobMaster.jobName}</strong>
                </p>
              </div>
              <button type="button" className="btn-icon" onClick={() => setLinkingJobMaster(null)}>
                <X size={18} />
              </button>
            </div>

            <div style={{ display: 'flex', gap: '10px', marginBottom: '16px' }}>
              <button
                type="button"
                className={linkMode === 'EXISTING' ? 'btn-primary' : 'btn-secondary'}
                style={{ flex: 1, fontSize: '0.85rem', padding: '8px' }}
                onClick={() => setLinkMode('EXISTING')}
              >
                <Link size={14} /> Link to Existing Cylinder
              </button>
              <button
                type="button"
                className={linkMode === 'CREATE_NEW' ? 'btn-primary' : 'btn-secondary'}
                style={{ flex: 1, fontSize: '0.85rem', padding: '8px' }}
                onClick={() => setLinkMode('CREATE_NEW')}
              >
                <Plus size={14} /> Create New & Link
              </button>
            </div>

            {linkMode === 'EXISTING' ? (
              <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <label style={{ fontWeight: '700', fontSize: '0.88rem', display: 'block', marginBottom: '6px' }}>
                  Select Existing Rotogravure Cylinder Record:
                </label>
                <SearchableSelect
                  className="form-control"
                  value={selectedExistingCylId}
                  onChange={e => setSelectedExistingCylId(e.target.value)}
                  style={{ width: '100%', padding: '10px' }}
                >
                  <option value="">— Select Cylinder Set —</option>
                  {(cylinders || []).map(c => (
                    <option key={c.id} value={c.id}>
                      {c.sku || c.id} — {c.jobName} ({c.clientGroup})
                    </option>
                  ))}
                </SearchableSelect>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px', marginTop: '16px' }}>
                  <button type="button" className="btn-secondary" onClick={() => setLinkingJobMaster(null)}>Cancel</button>
                  <button type="button" className="btn-primary" onClick={handleConfirmLinkToExistingCyl} disabled={!selectedExistingCylId}>
                    <CheckCircle2 size={16} /> Link Selected Record
                  </button>
                </div>
              </div>
            ) : (
              <div style={{ background: '#f8fafc', padding: '16px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                <div style={{ fontSize: '0.85rem', color: '#334155', marginBottom: '12px' }}>
                  A new Rotogravure Cylinder record will be automatically generated with parameters pre-filled from Job Master <strong>{linkingJobMaster.skuCode}</strong>:
                </div>
                <div style={{ fontSize: '0.8rem', background: '#fff', padding: '12px', borderRadius: '6px', border: '1px solid #cbd5e1', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px', marginBottom: '16px' }}>
                  <div><strong>Job Name:</strong> {linkingJobMaster.jobName}</div>
                  <div><strong>Client:</strong> {linkingJobMaster.clientName || 'Standard'}</div>
                  <div><strong>Dimensions:</strong> {linkingJobMaster.faceLengthMm || 1050}L × {linkingJobMaster.repeatLengthMm || 400}C mm</div>
                  <div><strong>Colors:</strong> {linkingJobMaster.colorsCount || 6} Colors</div>
                  <div style={{ gridColumn: 'span 2' }}><strong>Structure:</strong> {linkingJobMaster.structure || '—'}</div>
                </div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
                  <button type="button" className="btn-secondary" onClick={() => setLinkingJobMaster(null)}>Cancel</button>
                  <button type="button" className="btn-primary" onClick={handleCreateNewCylAndLink}>
                    <Plus size={16} /> Create & Save to Supabase Table
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );

  if (selectedJob) {
    const linkedCylinder = getLinkedCylinder(selectedJob);
    const jobHistory = getJobProductionRecords(selectedJob);
    const printedQtyKg = getJobPrintedQtyKg(selectedJob, {
      productionRecords,
      orders,
      cylinder: linkedCylinder
    });
    const wearLimit = Number(linkedCylinder?.utilisationLimit || selectedJob.utilisationLimit) || 10000;
    const utilPercentage = calculateUtilisation(printedQtyKg, wearLimit);
    const wearHigh = Number(utilPercentage) >= 80;

    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
        {activeJobCardData && (
          <div className="pdf-modal-overlay">
            <div className="pdf-modal-toolbar no-print" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '12px 24px', background: '#0f172a' }}>
              <button className="btn-secondary" style={{ background: '#ffffff', color: '#0f172a' }} onClick={() => setActiveJobCardData(null)}>
                <X size={16} /> Close Job Card View
              </button>
              <div style={{ color: '#ffffff', fontWeight: '700', fontSize: '1rem' }}>
                Rotogravure Cylinder Job Card — {activeJobCardData.jobName} ({activeJobCardData.jobMasterId})
              </div>
            </div>
            <div style={{ padding: '20px', display: 'flex', justifyContent: 'center', background: '#334155', minHeight: 'calc(100vh - 60px)', overflowY: 'auto' }}>
              <div style={{ background: '#ffffff', width: '1000px', maxWidth: '98vw', borderRadius: '8px', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.3)', padding: '24px' }}>
                <CylinderJobCardForm 
                  initialData={activeJobCardData} 
                  jobMasters={jobMasters}
                  cylinders={cylinders}
                  inks={inks}
                  onSave={handleSaveJobCardData}
                  onClose={() => setActiveJobCardData(null)}
                  currentUser={currentUser}
                />
              </div>
            </div>
          </div>
        )}

        <div className="glass-panel" style={{ padding: '24px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '16px', cursor: 'pointer', color: 'var(--primary-brand)', fontWeight: '600' }} onClick={() => setSelectedJob(null)}>
            <ChevronRight size={18} style={{ transform: 'rotate(180deg)' }} /> Back to Job Master Directory
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '16px' }}>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                <span className="badge badge-info" style={{ fontSize: '0.85rem', fontWeight: '800' }}>{selectedJob.id}</span>
                <span className="badge badge-both" style={{ fontSize: '0.75rem' }}>SKU: {selectedJob.skuCode}</span>
              </div>
              <h2 style={{ fontSize: '1.6rem', fontWeight: '800', color: 'var(--text-primary)', marginTop: '8px' }}>{selectedJob.jobName}</h2>
              <div style={{ display: 'flex', gap: '20px', marginTop: '10px', flexWrap: 'wrap', fontSize: '0.85rem', color: 'var(--text-secondary)' }}>
                <span><Building2 size={16} inline /> Client: <strong>{selectedJob.clientName}</strong></span>
                <span><Layers size={16} inline /> Structure: <strong>{selectedJob.structure}</strong></span>
                <span><Clock size={16} inline /> Created: <strong>{formatPlantDate(selectedJob.creationDate)}</strong></span>
              </div>
            </div>

            <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
              <button className="btn-secondary" style={{ padding: '10px 16px', fontSize: '0.85rem', fontWeight: '700', background: '#ecfdf5', color: '#047857', borderColor: '#a7f3d0' }} onClick={() => handleOpenJobCard(selectedJob)} title="Open interactive Rotogravure Cylinder Job Card">
                <Printer size={16} /> Open Linked Job Card
              </button>
              <label className="btn-secondary" style={{ padding: '10px 16px', fontSize: '0.85rem', fontWeight: '700', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                <Upload size={16} /> {selectedJob.jobCardFileUrl ? 'Replace Artwork / Job Card' : 'Upload Job Card PDF'}
                <input type="file" accept=".pdf,image/*" style={{ display: 'none' }} onChange={handleFileUpload} />
              </label>
              <button className="btn-secondary" style={{ padding: '10px 14px', fontSize: '0.85rem', fontWeight: '700' }} onClick={() => handleOpenEditModal(selectedJob)} title="Edit Job Master">
                <Edit size={16} /> Edit Specs
              </button>
              <button className="btn-primary" style={{ padding: '10px 18px', fontSize: '0.9rem', fontWeight: '700', background: 'linear-gradient(135deg, #059669 0%, #047857 100%)' }} onClick={() => handleTriggerPunchOrder && handleTriggerPunchOrder(selectedJob)}>
                <Calculator size={18} /> Punch New Order
              </button>
              <button className="btn-secondary" style={{ padding: '10px 14px', fontSize: '0.85rem', fontWeight: '700', color: '#dc2626', borderColor: '#fca5a5' }} onClick={() => handleConfirmDeleteJobMaster(selectedJob)} title="Delete Job Master">
                <Trash2 size={16} /> Delete
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '24px' }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div className="glass-panel" style={{ padding: '20px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Layers size={18} style={{ color: 'var(--primary-brand)' }} /> Technical Structure & Dimensions
              </h3>
              
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '14px', fontSize: '0.85rem', marginBottom: '16px' }}>
                <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                  <div style={{ color: '#047857', fontSize: '0.75rem', fontWeight: '700' }}>Print Width (PET Size)</div>
                  <strong style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>{selectedJob.printWidthMm} mm</strong>
                </div>
                <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                  <div style={{ color: '#2563eb', fontSize: '0.75rem', fontWeight: '700' }}>Face Length (Shell)</div>
                  <strong style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>{selectedJob.faceLengthMm || selectedJob.printWidthMm || 1050} mm</strong>
                </div>
                <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                  <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Repeat Length (Circumference)</div>
                  <strong style={{ fontSize: '1rem', color: 'var(--text-primary)' }}>{selectedJob.repeatLengthMm} mm</strong>
                </div>
                <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                  <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Printing Type</div>
                  <strong data-testid="job-master-detail-printing" style={{ fontSize: '1rem', color: canonicalJobPrinting(selectedJob.printing) ? 'var(--text-primary)' : '#dc2626' }}>
                    {canonicalJobPrinting(selectedJob.printing) || selectedJob.printing || 'Not set (Edit Specs)'}
                  </strong>
                </div>
                {selectedJob.pouchOpenWidth > 0 && (
                  <div style={{ background: '#f8fafc', padding: '10px', borderRadius: '6px', border: '1px solid var(--border-color)' }}>
                    <div style={{ color: 'var(--text-muted)', fontSize: '0.75rem' }}>Individual Pouch Size (Open W x H)</div>
                    <strong style={{ fontSize: '0.95rem', color: 'var(--text-primary)' }}>{selectedJob.pouchOpenWidth} mm x {selectedJob.pouchHeight} mm</strong>
                  </div>
                )}
              </div>

              <h4 style={{ fontSize: '0.9rem', fontWeight: '700', marginBottom: '10px' }}>Laminate Layer Breakdown</h4>
              <table className="data-table" style={{ fontSize: '0.85rem' }}>
                <thead><tr><th>Layer #</th><th>Substrate Film Grade</th><th>Micron (µ)</th><th>Film Width (mm)</th><th>Calculated GSM</th></tr></thead>
                <tbody>
                  {(() => {
                    const displayLayers = (selectedJob.layers && selectedJob.layers.length > 0)
                      ? selectedJob.layers
                      : (parseStructureToLayers(selectedJob.structure) || []);

                    if (displayLayers.length === 0) {
                      return (
                        <tr>
                          <td colSpan="5" style={{ textAlign: 'center', color: 'var(--text-muted)', padding: '12px' }}>
                            No layers defined for this structure.
                          </td>
                        </tr>
                      );
                    }

                    const printW = parseFloat(selectedJob.printWidthMm) || 1000;

                    return displayLayers.map((l, idx) => {
                      const density = FILM_DENSITIES[l.filmType] || 1.0;
                      const layerW = (l.widthMm !== undefined && l.widthMm !== '' && !isNaN(parseFloat(l.widthMm)))
                        ? parseFloat(l.widthMm)
                        : (isLDFilm(l.filmType) ? printW + 5 : printW);
                      const baseGsm = l.micron * density;
                      const effectiveGsm = printW > 0 ? (baseGsm * (layerW / printW)).toFixed(2) : baseGsm.toFixed(2);
                      return (
                        <tr key={l.id || idx}>
                          <td style={{ fontWeight: '700' }}>Layer {idx + 1}</td>
                          <td style={{ fontWeight: '600', color: 'var(--primary-brand)' }}>{l.filmType}</td>
                          <td>{l.micron} µ</td>
                          <td style={{ fontWeight: '700', color: '#1e40af' }}>{layerW} mm</td>
                          <td>{effectiveGsm} g/m²</td>
                        </tr>
                      );
                    });
                })()}
                </tbody>
              </table>

              {/* Pre-Costing Target Ink & Adhesive GSM Specifications */}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px', marginTop: '12px', background: '#f8fafc', padding: '10px 14px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                <div>
                  <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Pre-Costing Target Dry Ink GSM</span>
                  <strong style={{ fontSize: '0.95rem', color: '#0284c7' }}>{parseGsmValue(selectedJob.inkGsm)} g/m²</strong>
                </div>
                <div>
                  <span style={{ fontSize: '0.72rem', color: '#64748b', fontWeight: '700', textTransform: 'uppercase', display: 'block' }}>Pre-Costing Target Adhesive GSM</span>
                  <strong style={{ fontSize: '0.95rem', color: '#0284c7' }}>{parseGsmValue(selectedJob.adhesiveGsm)} g/m²</strong>
                </div>
              </div>
            </div>

            {/* Process Routing & Machinery Sequence Panel */}
            <div className="glass-panel" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px', flexWrap: 'wrap', gap: '8px' }}>
                <h3 style={{ fontSize: '1.1rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px', margin: 0 }}>
                  <Cpu size={18} style={{ color: 'var(--primary-brand)' }} /> Process Routing & Machine Sequence
                </h3>
                <span className="badge" style={{ background: '#f1f5f9', color: '#334155', fontWeight: '700', fontSize: '0.75rem' }}>
                  {(selectedJob.processRouting && selectedJob.processRouting.length > 0 ? selectedJob.processRouting : generateDefaultRouting(selectedJob.layers, machines)).length} Total Stages
                </span>
              </div>

              <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)', marginBottom: '14px' }}>
                Sequential workflow across shopfloor machinery. Up until final dispatch, material in progress is classified as <strong>Semi-Finished Goods (SFG)</strong>.
              </div>

              {(() => {
                const routing = (selectedJob.processRouting && selectedJob.processRouting.length > 0)
                  ? selectedJob.processRouting
                  : generateDefaultRouting(selectedJob.layers, machines);

                return (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {routing.map((step, idx) => {
                      const isLast = idx === routing.length - 1;
                      const isFG = step.stageOutput === 'Finished Goods (FG)' || 
                                   step.operation === 'Final Inspection & Dispatch' ||
                                   (step.stageOutput && String(step.stageOutput).toUpperCase().includes('FG') && !String(step.stageOutput).toUpperCase().includes('SFG')) ||
                                   isLast;
                      return (
                      <div 
                        key={step.id || idx}
                        style={{
                          background: '#f8fafc',
                          border: '1px solid #e2e8f0',
                          borderLeft: isFG ? '4px solid #047857' : '4px solid var(--primary-brand)',
                          borderRadius: '6px',
                          padding: '8px 12px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '4px'
                        }}
                      >
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                            <span style={{
                              width: '20px',
                              height: '20px',
                              borderRadius: '50%',
                              background: isFG ? '#047857' : 'var(--primary-brand)',
                              color: '#ffffff',
                              fontSize: '0.72rem',
                              fontWeight: '800',
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'center'
                            }}>
                              {idx + 1}
                            </span>
                            <strong style={{ fontSize: '0.9rem', color: 'var(--text-primary)' }}>{step.operation}</strong>
                            <span className="badge" style={{ background: '#ffffff', border: '1px solid #cbd5e1', color: '#0f172a', fontWeight: '700', fontSize: '0.72rem' }}>
                              {step.pass || 'Single Pass'}
                            </span>
                          </div>

                          <span style={{
                            fontSize: '0.72rem',
                            fontWeight: '800',
                            padding: '2px 8px',
                            borderRadius: '9999px',
                            background: isFG ? '#ecfdf5' : '#e0f2fe',
                            color: isFG ? '#047857' : '#0369a1',
                            border: isFG ? '1px solid #a7f3d0' : '1px solid #bae6fd',
                            textTransform: 'uppercase',
                            letterSpacing: '0.03em'
                          }}>
                            {isFG ? 'FG (Finished Goods)' : 'SFG (Semi-Finished Goods)'}
                          </span>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.8rem', color: 'var(--text-secondary)', flexWrap: 'wrap', gap: '8px' }}>
                          <div>
                            Allocated Machine: <strong style={{ color: '#0f172a' }}>{step.machineName || 'Allocated Press'}</strong>
                            {step.targetSpeedMpm > 0 && <span style={{ color: 'var(--text-muted)', marginLeft: '6px' }}>({step.targetSpeedMpm} mpm)</span>}
                          </div>
                          {step.stageDescription && (
                            <div style={{ fontStyle: 'italic', color: '#475569' }}>
                              {step.stageDescription}
                            </div>
                          )}
                        </div>

                        {step.notes && (
                          <div style={{ fontSize: '0.75rem', color: '#64748b', background: '#ffffff', padding: '4px 8px', borderRadius: '4px', border: '1px dashed #cbd5e1' }}>
                            📝 {step.notes}
                          </div>
                        )}
                      </div>
                    );
                  })}
                  </div>
                );
              })()}
            </div>

            <div className="glass-panel" style={{ padding: '20px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
                <h3 style={{ fontSize: '1.1rem', fontWeight: '700', display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <Paperclip size={18} style={{ color: 'var(--primary-brand)' }} /> Linked Job Card File & Artwork
                </h3>
                <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: '0.78rem' }} onClick={() => handleOpenJobCard(selectedJob)}>
                  <Printer size={14} /> Open Form Job Card
                </button>
              </div>

              {selectedJob.jobCardFileUrl ? (
                <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '8px', border: '1px solid var(--border-color)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                    <div style={{ background: '#ecfdf5', padding: '10px', borderRadius: '8px', color: '#047857' }}><FileText size={24} /></div>
                    <div>
                      <h4 style={{ fontSize: '0.9rem', fontWeight: '700', color: 'var(--text-primary)', margin: 0 }}>{selectedJob.jobCardFileName || 'Job_Card_Artwork.pdf'}</h4>
                      <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>Uploaded: {selectedJob.jobCardUploadDate || 'Recent'}</span>
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: '8px' }}>
                    <button 
                      type="button"
                      className="btn-primary" 
                      style={{ padding: '6px 12px', fontSize: '0.8rem', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer', border: 'none' }}
                      onClick={() => openArtworkViewer(selectedJob.jobCardFileUrl, selectedJob.jobCardFileName || selectedJob.jobName || 'Job Card Artwork')}
                      title="View / Download Job Card Artwork"
                    >
                      <Printer size={14} /> View / Download
                    </button>
                    <button className="btn-secondary" style={{ padding: '6px 10px', fontSize: '0.8rem', color: '#dc2626', borderColor: '#fecaca' }} onClick={handleRemoveFile} title="Remove attached file">
                      <X size={14} /> Remove
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ background: '#f8fafc', padding: '20px', borderRadius: '8px', border: '1px dashed var(--border-color)', textAlign: 'center' }}>
                  <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '12px' }}>No external Job Card PDF attached to this Job Master.</p>
                  <label className="btn-secondary" style={{ padding: '6px 14px', fontSize: '0.8rem', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px' }}>
                    <Upload size={14} /> Upload Job Card / Artwork PDF
                    <input type="file" accept=".pdf,image/*" style={{ display: 'none' }} onChange={handleFileUpload} />
                  </label>
                </div>
              )}
            </div>

            <div className="glass-panel" style={{ padding: '20px' }}>
              <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <Clock size={18} /> Shop Floor Production History ({jobHistory.length})
              </h3>
              {jobHistory.length === 0 ? (
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)' }}>No previous production records.</p>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                  {jobHistory.map(r => (
                    <div key={r.id} style={{ padding: '12px', border: '1px solid var(--border-color)', borderRadius: '8px', background: '#ffffff' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '4px' }}>
                        <strong style={{ color: 'var(--primary-brand)' }}>Order #{r.orderId}</strong>
                        <span className="badge badge-success">{r.status || 'Approved'}</span>
                      </div>
                      <div style={{ fontSize: '0.8rem', color: 'var(--text-secondary)' }}>
                        Date: {r.dateFilled || r.logDate || 'Recent'} | Output: <strong>{productionRecordPrintedKg(r)} kg</strong>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          <div className="glass-panel" style={{ padding: '20px' }}>
            <h3 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '16px', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <Printer size={18} style={{ color: '#2563eb' }} /> Rotogravure Cylinder & Amortization
            </h3>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              {linkedCylinder ? (
                <div style={{ background: '#f8fafc', padding: '14px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px' }}>
                    <span style={{ fontWeight: '700', color: 'var(--primary-brand)' }}>{linkedCylinder.sku}</span>
                    <span className="badge badge-both">🎨 {linkedCylinder.colorsCount || selectedJob.colorsCount} Colors</span>
                  </div>
                  <div style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '8px' }}>
                    <div>Engraver: <strong>{linkedCylinder.engravuresName || selectedJob.engravuresName}</strong></div>
                    <div>Set Cost: <strong>{linkedCylinder.cylinderCost || selectedJob.cylinderCost}</strong></div>
                    <div>Cost Borne By: <strong>{linkedCylinder.costBorneBy || selectedJob.costBorneBy}</strong></div>
                  </div>
                </div>
              ) : (
                <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', margin: 0 }}>No Rotogravure Cylinder linked to this Job Master. Wear below uses this job's utilisation limit and the printed quantity from production records.</p>
              )}
              <div style={{ background: '#ffffff', padding: '14px', borderRadius: '8px', border: '1px solid var(--border-color)' }}>
                <h4 style={{ fontSize: '0.85rem', fontWeight: '700', marginBottom: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>
                  <TrendingUp size={16} /> Cylinder Wear Amortization Status
                </h4>
                <div style={{ fontSize: '0.8rem', marginBottom: '4px', display: 'flex', flexDirection: 'column', gap: '4px' }}>
                  <div>Printed quantity: <strong>{printedQtyKg.toLocaleString()} kg</strong></div>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: '8px' }}>
                    <span>Run: <strong>{printedQtyKg.toLocaleString()} kg / {wearLimit.toLocaleString()} kg</strong></span>
                    <span style={{ fontWeight: '800', color: wearHigh ? '#d97706' : '#059669' }}>{utilPercentage}% Wear</span>
                  </div>
                </div>
                <div className="progress-container"><div className="progress-fill" style={{ width: `${utilPercentage}%`, background: wearHigh ? '#d97706' : '#0f172a' }}></div></div>
              </div>
            </div>
          </div>
        </div>

        {/* Station-wise Inks Section */}
        <div style={{ marginTop: '20px' }}>
          <StationWiseInksManager 
            title="Station-wise Inks & Cylinder Stations (Synced to Job & Cylinders)"
            stationWiseInks={
              (selectedJob.stationWiseInks && selectedJob.stationWiseInks.length > 0)
                ? selectedJob.stationWiseInks
                : (linkedCylinder && linkedCylinder.stationWiseInks && linkedCylinder.stationWiseInks.length > 0)
                  ? linkedCylinder.stationWiseInks
                  : (Array.isArray(selectedJob.cylinderColors) && selectedJob.cylinderColors.length > 0)
                    ? selectedJob.cylinderColors.map((col, idx) => ({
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
            colorsCount={selectedJob.colorsCount || (linkedCylinder && linkedCylinder.colorsCount) || 6}
            inks={inks}
            solventPricePerKg={getMaterialCostSettings()?.solventPricePerKg || 150}
            fallbackInkRate={getMaterialCostSettings()?.liquidInkPrice || 1500}
            showInkCost={canSeeInkCosting(currentUser)}
            onSave={async (updatedStations) => {
              const colorNames = extractStationColorNames(updatedStations);
              const updatedJM = {
                ...selectedJob,
                stationWiseInks: updatedStations,
                cylinderColors: colorNames,
                colorsCount: updatedStations.length
              };
              setSelectedJob(updatedJM);
              if (onUpdateJobMaster) await onUpdateJobMaster(updatedJM);
              if (linkedCylinder && onUpdateCylinder) {
                try {
                  await onUpdateCylinder({
                    ...linkedCylinder,
                    stationWiseInks: updatedStations,
                    cylinderColors: colorNames,
                    colorsCount: updatedStations.length
                  });
                } catch (err) {
                  console.warn("Could not sync station inks to cylinder:", err);
                }
              }
            }}
          />
        </div>


        {/* EDIT & ONBOARD CLIENT MODALS */}
        {renderJobMasterModals()}
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div className="glass-panel" style={{ padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px' }}>
        <div className="search-bar" style={{ width: '280px' }}>
          <Search size={18} style={{ color: 'var(--text-muted)' }} />
          <input type="text" placeholder="Search Job Name, SKU, Client..." value={searchTerm} onChange={e => setSearchTerm(e.target.value)} style={{ border: 'none', outline: 'none', background: 'transparent', width: '100%', fontSize: '0.9rem' }} />
        </div>
        <div style={{ display: 'flex', gap: '10px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button
            type="button"
            className="btn-secondary"
            style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', margin: 0, padding: '8px 14px', border: '1px solid #047857', color: '#047857', background: '#ecfdf5', fontWeight: '700', borderRadius: '6px' }}
            onClick={handleDownloadSampleCSV}
            title="Download Sample CSV Template for Job Masters"
          >
            <Download size={16} /> Sample CSV
          </button>
          <label className="btn-secondary" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: '6px', margin: 0, padding: '8px 14px', border: '1px solid #047857', color: '#047857', background: '#ecfdf5', fontWeight: '700', borderRadius: '6px' }}>
            <FileSpreadsheet size={18} /> Bulk Upload (CSV)
            <input type="file" accept=".csv" style={{ display: 'none' }} onChange={handleCsvFileSelected} />
          </label>
          <button className="btn-primary" onClick={handleOpenCreateModal}><Plus size={18} /> Create New Job Master</button>
        </div>
      </div>

      {/* FILTER TOOLBAR PANEL */}
      <div className="glass-panel" style={{ padding: '18px 22px', background: '#ffffff' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '14px', flexWrap: 'wrap', gap: '12px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: '700', fontSize: '0.95rem', color: 'var(--text-primary)' }}>
            <SlidersHorizontal size={18} style={{ color: 'var(--primary-brand)' }} /> Filter Job Technical Directory
            {activeFiltersCount > 0 && (
              <span className="badge badge-info" style={{ fontSize: '0.75rem', padding: '2px 8px', borderRadius: '12px' }}>
                {activeFiltersCount} Active {activeFiltersCount === 1 ? 'Filter' : 'Filters'}
              </span>
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', fontWeight: '600' }}>
              Showing <strong>{(filteredJobMasters || []).length}</strong> of <strong>{(jobMasters || []).length}</strong> Job Masters
            </span>
            {activeFiltersCount > 0 && (
              <button 
                onClick={resetAllFilters} 
                className="btn-secondary" 
                style={{ fontSize: '0.75rem', padding: '4px 10px', display: 'inline-flex', alignItems: 'center', gap: '4px', color: '#dc2626', borderColor: '#fca5a5', cursor: 'pointer' }}
              >
                <RotateCcw size={12} /> Reset Filters
              </button>
            )}
          </div>
        </div>

        {/* Dropdown Filters Grid */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: '12px', alignItems: 'center' }}>
          {/* Client Filter */}
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '4px', display: 'block' }}>
              Client Directory
            </label>
            <SearchableSelect 
              className="form-control" 
              style={{ fontSize: '0.85rem', padding: '6px 10px' }} 
              value={clientFilter} 
              onChange={e => setClientFilter(e.target.value)}
            >
              <option value="ALL">All Clients ({(allClientOptions || []).length})</option>
              {allClientOptions.map(c => (
                <option key={c.id || c.name} value={c.name}>{c.name}</option>
              ))}
            </SearchableSelect>
          </div>

          {/* Substrate Film Filter */}
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '4px', display: 'block' }}>
              Film Substrate
            </label>
            <SearchableSelect 
              className="form-control" 
              style={{ fontSize: '0.85rem', padding: '6px 10px' }} 
              value={substrateFilter} 
              onChange={e => setSubstrateFilter(e.target.value)}
            >
              <option value="ALL">All Substrates</option>
              <option value="PET">PET Film</option>
              <option value="METPET">METPET Film</option>
              <option value="LD">LD / LDPE Films</option>
              <option value="BOPP">BOPP Natural / Met / Pearlised</option>
              <option value="CPP">CPP Films</option>
              <option value="Atta">Atta (High Dart) Film</option>
              <option value="Metallocene">Metallocene Film</option>
            </SearchableSelect>
          </div>

          {/* Layer Count Filter */}
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '4px', display: 'block' }}>
              Layer Structure
            </label>
            <SearchableSelect 
              className="form-control" 
              style={{ fontSize: '0.85rem', padding: '6px 10px' }} 
              value={layerCountFilter} 
              onChange={e => setLayerCountFilter(e.target.value)}
            >
              <option value="ALL">All Layer Counts</option>
              <option value="2">2-Layer Laminates</option>
              <option value="3">3-Layer Laminates</option>
              <option value="4+">4+ Layer Laminates</option>
            </SearchableSelect>
          </div>

          {/* Printing Colors Filter */}
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '4px', display: 'block' }}>
              Printing Colors
            </label>
            <SearchableSelect 
              className="form-control" 
              style={{ fontSize: '0.85rem', padding: '6px 10px' }} 
              value={colorsFilter} 
              onChange={e => setColorsFilter(e.target.value)}
            >
              <option value="ALL">All Color Counts</option>
              <option value="1-4">1 - 4 Colors</option>
              <option value="5-7">5 - 7 Colors</option>
              <option value="8+">8+ Colors</option>
            </SearchableSelect>
          </div>

          {/* Cylinder Cost Borne Filter */}
          <div>
            <label style={{ fontSize: '0.75rem', fontWeight: '700', color: 'var(--text-secondary)', marginBottom: '4px', display: 'block' }}>
              Cylinder Cost Borne By
            </label>
            <SearchableSelect 
              className="form-control" 
              style={{ fontSize: '0.85rem', padding: '6px 10px' }} 
              value={costBorneFilter} 
              onChange={e => setCostBorneFilter(e.target.value)}
            >
              <option value="ALL">All Cost Models</option>
              <option value="client">Client (100%)</option>
              <option value="us">Us / Factory (100%)</option>
              <option value="both">Both (50/50 Shared)</option>
            </SearchableSelect>
          </div>
        </div>

        {/* Quick Filter Preset Chips */}
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '12px', marginTop: '14px', paddingTop: '12px', borderTop: '1px solid #f1f5f9' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span style={{ fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: '600', marginRight: '4px' }}>
              Quick Presets:
            </span>
            <button 
              type="button"
              className="preset-chip" 
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: activeFiltersCount === 0 ? 'var(--primary-brand)' : '#f1f5f9', color: activeFiltersCount === 0 ? '#ffffff' : '#334155', cursor: 'pointer' }} 
              onClick={resetAllFilters}
            >
              All Jobs ({(jobMasters || []).length})
            </button>
            <button 
              type="button"
              className="preset-chip" 
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: layerCountFilter === '3' ? 'var(--primary-brand)' : '#f1f5f9', color: layerCountFilter === '3' ? '#ffffff' : '#334155', cursor: 'pointer' }} 
              onClick={() => { resetAllFilters(); setLayerCountFilter('3'); }}
            >
              3-Layer Structures
            </button>
            <button 
              type="button"
              className="preset-chip" 
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: substrateFilter === 'PET' ? 'var(--primary-brand)' : '#f1f5f9', color: substrateFilter === 'PET' ? '#ffffff' : '#334155', cursor: 'pointer' }} 
              onClick={() => { resetAllFilters(); setSubstrateFilter('PET'); }}
            >
              PET Substrates
            </button>
            <button 
              type="button"
              className="preset-chip" 
              style={{ fontSize: '0.75rem', padding: '4px 10px', background: costBorneFilter === 'client' ? 'var(--primary-brand)' : '#f1f5f9', color: costBorneFilter === 'client' ? '#ffffff' : '#334155', cursor: 'pointer' }} 
              onClick={() => { resetAllFilters(); setCostBorneFilter('client'); }}
            >
              Client-Owned Cylinders
            </button>
          </div>

          {activeFiltersCount > 0 && (
            <button className="btn-secondary" onClick={resetAllFilters} style={{ padding: '4px 10px', fontSize: '0.75rem', color: '#dc2626', borderColor: '#fca5a5', display: 'flex', alignItems: 'center', gap: '4px' }}>
              <RotateCcw size={12} /> Clear Filters ({activeFiltersCount})
            </button>
          )}
        </div>
      </div>

      {/* Main Jobs Directory Table */}
      <div className="glass-panel" style={{ padding: '20px' }}>
        <div style={{ marginBottom: '16px', maxWidth: '400px', position: 'relative' }}>
          <Search size={18} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: 'var(--text-muted)' }} />
          <input 
            type="text" 
            className="form-control" 
            placeholder="Search Job Name, SKU, Client..." 
            style={{ paddingLeft: '38px' }}
            value={searchTerm}
            onChange={e => setSearchTerm(e.target.value)}
          />
        </div>

        {filteredJobMasters.length === 0 ? (
          <div style={{ textAlign: 'center', padding: '40px 20px', color: 'var(--text-secondary)' }}>
            <Filter size={36} style={{ color: 'var(--text-muted)', marginBottom: '12px' }} />
            <h4 style={{ fontSize: '1.1rem', fontWeight: '700', marginBottom: '4px' }}>No Job Masters Found</h4>
            <p style={{ fontSize: '0.85rem', color: 'var(--text-muted)', marginBottom: '16px' }}>No jobs match your currently applied filters.</p>
            <button className="btn-secondary" onClick={resetAllFilters} style={{ margin: '0 auto', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}>
              <RotateCcw size={14} /> Reset All Filters
            </button>
          </div>
        ) : (
          <>
            <table className="data-table">
              <thead>
                <tr><th>Job Master ID</th><th>SKU Code</th><th>Job Name</th><th>Client Name</th><th>Laminate Structure</th><th>Process Routing</th><th>Print Width x Repeat</th><th>Colors & Engraver</th><th>Actions</th></tr>
              </thead>
              <tbody>
                {jobsPagination.paginatedItems.map(job => (
                  <tr key={job.id}>
                    <td style={{ fontWeight: '800', color: 'var(--primary-brand)' }}>{job.id}</td>
                    <td><span className="badge badge-both">{job.skuCode}</span></td>
                    <td>
                      <div style={{ fontWeight: '700', color: '#0f172a' }}>{job.jobName}</div>
                      {(() => {
                        const linkedCyl = (cylinders || []).find(c => 
                          c.jobMasterId === job.id || 
                          (c.sku && job.skuCode && c.sku.trim().toLowerCase() === job.skuCode.trim().toLowerCase()) || 
                          (c.jobName && job.jobName && c.jobName.trim().toLowerCase() === job.jobName.trim().toLowerCase())
                        );
                        return (
                          <div style={{ marginTop: '2px' }}>
                            {linkedCyl ? (
                              <span 
                                style={{ fontSize: '0.68rem', padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', fontWeight: '700' }}
                                title={`Linked to Rotogravure Cylinder ${linkedCyl.sku}`}
                              >
                                <Link size={10} /> Linked Cylinder ({linkedCyl.sku})
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  setLinkingJobMaster(job);
                                  setLinkMode('EXISTING');
                                  setSelectedExistingCylId('');
                                }}
                                style={{ fontSize: '0.68rem', padding: '2px 6px', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '3px', background: '#fffbeb', color: '#b45309', border: '1px solid #fde68a', cursor: 'pointer', fontWeight: '700' }}
                                title="Click to resolve missing Rotogravure Cylinder link or auto-create Cylinder"
                              >
                                <AlertTriangle size={10} /> ⚠️ Missing Cylinder (Link)
                              </button>
                            )}
                          </div>
                        );
                      })()}
                    </td>
                    <td style={{ color: 'var(--text-secondary)' }}>{job.clientName}</td>
                    <td style={{ fontSize: '0.8rem', fontWeight: '600' }}>{job.structure}</td>
                    <td>
                      <div style={{ fontSize: '0.78rem', fontWeight: '700', color: 'var(--primary-brand)', display: 'flex', alignItems: 'center', gap: '4px' }}>
                        <Cpu size={12} />
                        {(job.processRouting && job.processRouting.length > 0 ? job.processRouting : generateDefaultRouting(job.layers, machines)).length} Stages
                      </div>
                      <div style={{ fontSize: '0.72rem', color: '#0369a1', fontWeight: '600' }}>
                        SFG → FG
                      </div>
                    </td>
                    <td>{job.printWidthMm}mm x {job.repeatLengthMm}mm</td>
                    <td>
                      <div style={{ fontSize: '0.8rem' }}>
                        🎨 <b>{job.colorsCount || 6} Colors</b>
                        <div style={{ fontSize: '0.75rem', color: 'var(--text-muted)' }}>{job.engravuresName}</div>
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                        <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: '0.75rem' }} onClick={() => handleSelectJob(job)}>View Profile</button>
                        <button className="btn-secondary" style={{ padding: '4px 10px', fontSize: '0.75rem' }} onClick={() => handleOpenEditModal(job)}>Edit</button>
                        <button className="btn-primary" style={{ padding: '4px 10px', fontSize: '0.75rem', background: '#047857' }} onClick={() => handleTriggerPunchOrder && handleTriggerPunchOrder(job)}>Punch Order</button>
                        <button className="btn-secondary" style={{ padding: '4px 8px', fontSize: '0.75rem', color: '#dc2626', borderColor: '#fca5a5' }} onClick={() => handleConfirmDeleteJobMaster(job)} title="Delete Job Master">
                          <Trash2 size={13} />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <TablePagination
              currentPage={jobsPagination.currentPage}
              totalItems={jobsPagination.totalItems}
              pageSize={jobsPagination.pageSize}
              onPageChange={jobsPagination.setCurrentPage}
              onPageSizeChange={jobsPagination.setPageSize}
            />
          </>
        )}
      </div>
      {renderJobMasterModals()}
    </div>
  );
}
