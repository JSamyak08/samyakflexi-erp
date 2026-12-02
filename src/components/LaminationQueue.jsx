import React, { useMemo, useState } from 'react';
import {
  ArrowRight,
  CheckCircle2,
  Clock,
  Eye,
  Filter,
  Info,
  Layers,
  Search,
} from 'lucide-react';
import LaminationWorkspace from './LaminationWorkspace';
import {
  DEFAULT_METERS_WARNING_TOLERANCE_PCT,
  buildLaminationQueue,
  filterLaminationQueue,
} from '../utils/laminationQueue';

const LABELS = {
  en: {
    title: 'Solventless Lamination Station',
    subtitle: 'Queue for ready-to-laminate Pass 1 (L1) and Pass 2 (L2) jobs.',
    hint: 'Pick any Ready L1 or Ready L2 job to scan input rolls, pick film, record NCO/OH adhesive, waste, and generate output rolls.',
    readOnly: 'Read-only access (Store view). Posting lamination runs and close confirmations are disabled for this role.',
    queueTab: 'Ready Queue',
    completedTab: 'Completed Runs',
    viewSfgStore: 'Lookup SFG Rolls',
    ordersReady: 'Orders in Queue',
    searchPlaceholder: 'Search Order ID, Job, Client, or SFG Barcode...',
    allClients: 'All Clients',
    allMachines: 'All Machines',
    allOperators: 'All Operators',
    filterAll: 'All Active',
    filterReadyL1: 'Ready for L1',
    filterReadyL2: 'Ready for L2',
    filterInProgress: 'In Progress',
    filterCompleted: 'Completed',
    openJob: 'Open Lamination Job',
    viewJob: 'View Job (Read-Only)',
    emptyQueueTitle: 'No jobs match the current lamination queue filters',
    emptyQueueBody: 'Printed 2-layer and 3-layer jobs appear here once printed SFG is ready (single-layer Surface and Reverse jobs stay out of lamination).',
    emptyCompletedTitle: 'No completed lamination jobs yet',
    emptyCompletedBody: 'Orders reaching 90%+ of order qty on their last lamination pass or closed via short-close appear here.',
    kpiReadyL1: 'Ready for L1',
    kpiReadyL2: 'Ready for L2',
    kpiInProgress: 'In Progress',
    kpiCompleted: 'Completed',
    readyStock: 'Ready Stock',
    progressLabel: 'Last Pass Progress',
    waitingL2Note: 'L1 complete — awaiting L2 input',
  },
  hi: {
    title: 'सॉल्वेंटलेस लैमिनेशन स्टेशन',
    subtitle: 'पास 1 (L1) और पास 2 (L2) के लिए तैयार जॉब कतार।',
    hint: 'रोल स्कैन, फिल्म, NCO/OH एडहेसिव, वेस्टेज और आउटपुट के लिए कोई भी जॉब खोलें।',
    readOnly: 'केवल देखने की अनुमति (स्टोर व्यू)। इस भूमिका के लिए लैमिनेशन एंट्री बंद है।',
    queueTab: 'तैयार कतार',
    completedTab: 'पूर्ण रन',
    viewSfgStore: 'SFG रोल देखें',
    ordersReady: 'कतार में ऑर्डर',
    searchPlaceholder: 'ऑर्डर ID, जॉब, क्लाइंट या बारकोड खोजें...',
    allClients: 'सभी क्लाइंट',
    allMachines: 'सभी मशीनें',
    allOperators: 'सभी ऑपरेटर',
    filterAll: 'सभी सक्रिय',
    filterReadyL1: 'L1 के लिए तैयार',
    filterReadyL2: 'L2 के लिए तैयार',
    filterInProgress: 'प्रगति पर',
    filterCompleted: 'पूर्ण',
    openJob: 'जॉब खोलें',
    viewJob: 'जॉब देखें (रीड-ओनली)',
    emptyQueueTitle: 'वर्तमान फ़िल्टर में कोई लैमिनेशन जॉब नहीं है',
    emptyQueueBody: '2-लेयर और 3-लेयर जॉब प्रिंटेड SFG तैयार होने पर यहां दिखते हैं (सिंगल-लेयर जॉब यहां नहीं आते)।',
    emptyCompletedTitle: 'अभी कोई पूर्ण लैमिनेशन जॉब नहीं है',
    emptyCompletedBody: 'अंतिम लैमिनेशन पास पर 90%+ पूर्ण या क्लोज़ किए गए जॉब यहां दिखते हैं।',
    kpiReadyL1: 'L1 तैयार',
    kpiReadyL2: 'L2 तैयार',
    kpiInProgress: 'प्रगति पर',
    kpiCompleted: 'पूर्ण',
    readyStock: 'तैयार स्टॉक',
    progressLabel: 'अंतिम पास प्रगति',
    waitingL2Note: 'L1 पूर्ण — L2 इनपुट की प्रतीक्षा',
  },
};

function statusBadgeStyle(item) {
  if (item.isCompleted) {
    return { background: '#ecfdf5', color: '#047857', border: '1px solid #a7f3d0', text: 'Completed' };
  }
  if (item.hasReadyL2) {
    return { background: '#eef2ff', color: '#3730a3', border: '1px solid #c7d2fe', text: 'Ready for L2' };
  }
  if (item.hasReadyL1) {
    return { background: '#f0fdfa', color: '#0f766e', border: '1px solid #99f6e4', text: 'Ready for L1' };
  }
  return { background: '#fffbeb', color: '#92400e', border: '1px solid #fcd34d', text: 'In Progress' };
}

export default function LaminationQueue({
  currentUser,
  canEdit = false,
  section = 'queue',
  focusOrderId = '',
  onSectionChange,
  onOpenSfgStore,
  orders = [],
  sfgGoods = [],
  jobMasters = [],
  inventory = [],
  inventoryRolls = [],
  machines = [],
  productionRecords = [],
  laminationRuns = [],
  laminationOrderProgress = [],
  laminationStageCloses = [],
  onPostRun,
  onCloseStage,
  cylinders = [],
  inks = [],
  grns = [],
  vendors = [],
  dispatchShipments = [],
  deliveryChallans = [],
  metersTolerancePct = DEFAULT_METERS_WARNING_TOLERANCE_PCT,
}) {
  const [lang, setLang] = useState('en');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [clientFilter, setClientFilter] = useState('');
  const [machineFilter, setMachineFilter] = useState('');
  const [operatorFilter, setOperatorFilter] = useState('');

  const t = LABELS[lang] || LABELS.en;
  const activeView = section === 'completed' ? 'completed' : (section === 'job' && focusOrderId ? 'job' : 'queue');

  const queueItems = useMemo(
    () => buildLaminationQueue({ orders, sfgGoods, jobMasters, productionRecords, laminationRuns, laminationOrderProgress, laminationStageCloses }),
    [orders, sfgGoods, jobMasters, productionRecords, laminationRuns, laminationOrderProgress, laminationStageCloses]
  );

  const clientOptions = useMemo(
    () => [...new Set(queueItems.map((i) => i.clientName).filter(Boolean))].sort(),
    [queueItems]
  );
  const machineOptions = useMemo(
    () => [...new Set(queueItems.flatMap((i) => i.machines || []).filter(Boolean))].sort(),
    [queueItems]
  );
  const operatorOptions = useMemo(
    () => [...new Set(queueItems.flatMap((i) => i.operators || []).filter(Boolean))].sort(),
    [queueItems]
  );

  const kpi = useMemo(() => ({
    readyL1: queueItems.filter((i) => !i.isCompleted && i.hasReadyL1).length,
    readyL2: queueItems.filter((i) => !i.isCompleted && i.hasReadyL2).length,
    inProgress: queueItems.filter((i) => !i.isCompleted && (i.l1OutputKg > 0 || i.l2OutputKg > 0)).length,
    completed: queueItems.filter((i) => i.isCompleted).length,
  }), [queueItems]);

  const filteredItems = useMemo(
    () => filterLaminationQueue(queueItems, {
      tab: activeView === 'completed' ? 'completed' : 'queue',
      statusFilter: activeView === 'completed' ? 'completed' : statusFilter,
      search,
      client: clientFilter,
      machine: machineFilter,
      operator: operatorFilter,
    }),
    [queueItems, activeView, statusFilter, search, clientFilter, machineFilter, operatorFilter]
  );

  const focusedOrder = useMemo(() => {
    if (!focusOrderId) return null;
    const token = String(focusOrderId).trim().toLowerCase();
    return (orders || []).find((o) => String(o?.id || '').trim().toLowerCase() === token) || null;
  }, [orders, focusOrderId]);

  const switchSection = (nextSection, ordId = '') => {
    if (onSectionChange) onSectionChange(nextSection, ordId);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }} data-testid="lamination-queue-shell">
      {/* Top Operator Header */}
      <div
        className="glass-panel"
        style={{
          padding: '20px',
          background: 'linear-gradient(135deg, #0f766e 0%, #115e59 100%)',
          color: '#ffffff',
          borderRadius: '12px',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '12px',
        }}
      >
        <div>
          <h2 style={{ fontSize: '1.3rem', fontWeight: '900', display: 'flex', alignItems: 'center', gap: '10px', margin: 0 }}>
            <Layers size={24} /> {t.title}
          </h2>
          <p style={{ opacity: 0.92, fontSize: '0.88rem', margin: '4px 0 0 0' }}>
            {t.subtitle}
          </p>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={() => setLang((prev) => (prev === 'en' ? 'hi' : 'en'))}
            aria-label="Toggle English and Hindi labels"
            style={{
              minHeight: '48px',
              minWidth: '92px',
              padding: '0 14px',
              borderRadius: '10px',
              border: '1.5px solid rgba(255,255,255,0.45)',
              background: 'rgba(255,255,255,0.14)',
              color: '#ffffff',
              fontWeight: '800',
              fontSize: '0.88rem',
              cursor: 'pointer',
            }}
          >
            {lang === 'en' ? 'EN / हिं' : 'हिं / EN'}
          </button>

          {onOpenSfgStore && (
            <button
              type="button"
              onClick={onOpenSfgStore}
              style={{
                minHeight: '48px',
                padding: '0 16px',
                borderRadius: '10px',
                border: 'none',
                background: '#ffffff',
                color: '#0f766e',
                fontWeight: '800',
                fontSize: '0.88rem',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '8px',
                cursor: 'pointer',
              }}
            >
              <Eye size={18} /> {t.viewSfgStore}
            </button>
          )}
        </div>
      </div>

      {/* Role-gated Store View-Only Banner */}
      {!canEdit && (
        <div
          role="status"
          data-testid="lamination-view-only-banner"
          style={{
            background: '#fffbeb',
            border: '1.5px solid #fcd34d',
            color: '#92400e',
            borderRadius: '10px',
            padding: '12px 16px',
            fontSize: '0.88rem',
            fontWeight: '700',
            display: 'flex',
            alignItems: 'center',
            gap: '10px',
          }}
        >
          <Eye size={18} />
          <span>{t.readOnly}</span>
        </div>
      )}

      {/* Short In-App Hint */}
      <div
        style={{
          background: '#f0fdfa',
          border: '1px solid #99f6e4',
          color: '#115e59',
          borderRadius: '10px',
          padding: '10px 14px',
          fontSize: '0.84rem',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
        }}
      >
        <Info size={17} style={{ flexShrink: 0 }} />
        <span>{t.hint}</span>
      </div>

      {/* Big Touch-Target Section Tabs */}
      <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap' }}>
        <button
          type="button"
          onClick={() => switchSection('queue')}
          style={{
            minHeight: '48px',
            padding: '0 18px',
            borderRadius: '10px',
            border: activeView === 'queue' ? '2px solid #0f766e' : '1.5px solid #cbd5e1',
            background: activeView === 'queue' ? '#0f766e' : '#ffffff',
            color: activeView === 'queue' ? '#ffffff' : '#0f172a',
            fontWeight: '800',
            fontSize: '0.9rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer',
          }}
        >
          <Clock size={18} /> {t.queueTab} ({queueItems.filter((i) => !i.isCompleted).length})
        </button>

        <button
          type="button"
          onClick={() => switchSection('completed')}
          style={{
            minHeight: '48px',
            padding: '0 18px',
            borderRadius: '10px',
            border: activeView === 'completed' ? '2px solid #0f766e' : '1.5px solid #cbd5e1',
            background: activeView === 'completed' ? '#0f766e' : '#ffffff',
            color: activeView === 'completed' ? '#ffffff' : '#0f172a',
            fontWeight: '800',
            fontSize: '0.9rem',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '8px',
            cursor: 'pointer',
          }}
        >
          <CheckCircle2 size={18} /> {t.completedTab} ({kpi.completed})
        </button>
      </div>

      {activeView === 'job' ? (
        <LaminationWorkspace
          orderId={focusOrderId}
          order={focusedOrder}
          sfgGoods={sfgGoods}
          inventory={inventory}
          inventoryRolls={inventoryRolls}
          jobMasters={jobMasters}
          machines={machines}
          productionRecords={productionRecords}
          laminationRuns={laminationRuns}
          orderProgress={(laminationOrderProgress || []).find((p) => p?.orderId === focusOrderId) || null}
          cylinders={cylinders}
          inks={inks}
          grns={grns}
          vendors={vendors}
          dispatchShipments={dispatchShipments}
          deliveryChallans={deliveryChallans}
          currentUser={currentUser}
          canEdit={canEdit}
          metersTolerancePct={metersTolerancePct}
          lang={lang}
          onBack={() => switchSection('queue')}
          onPostRun={onPostRun}
          onCloseStage={onCloseStage}
        />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '14px' }}>
          {/* Manager/Operator KPI Strip */}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '10px' }}>
            <div className="glass-panel" style={{ padding: '12px 14px', borderRadius: '10px', borderLeft: '4px solid #0f766e' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: '700', color: '#64748b' }}>{t.kpiReadyL1}</div>
              <div style={{ fontSize: '1.35rem', fontWeight: '900', color: '#0f766e' }}>{kpi.readyL1}</div>
            </div>
            <div className="glass-panel" style={{ padding: '12px 14px', borderRadius: '10px', borderLeft: '4px solid #4338ca' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: '700', color: '#64748b' }}>{t.kpiReadyL2}</div>
              <div style={{ fontSize: '1.35rem', fontWeight: '900', color: '#4338ca' }}>{kpi.readyL2}</div>
            </div>
            <div className="glass-panel" style={{ padding: '12px 14px', borderRadius: '10px', borderLeft: '4px solid #d97706' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: '700', color: '#64748b' }}>{t.kpiInProgress}</div>
              <div style={{ fontSize: '1.35rem', fontWeight: '900', color: '#b45309' }}>{kpi.inProgress}</div>
            </div>
            <div className="glass-panel" style={{ padding: '12px 14px', borderRadius: '10px', borderLeft: '4px solid #10b981' }}>
              <div style={{ fontSize: '0.78rem', fontWeight: '700', color: '#64748b' }}>{t.kpiCompleted}</div>
              <div style={{ fontSize: '1.35rem', fontWeight: '900', color: '#047857' }}>{kpi.completed}</div>
            </div>
          </div>

          {/* Search & Filters Bar */}
          <div className="glass-panel" style={{ padding: '14px', borderRadius: '12px', display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: '10px' }}>
              <div style={{ position: 'relative' }}>
                <Search size={16} style={{ position: 'absolute', left: '12px', top: '50%', transform: 'translateY(-50%)', color: '#64748b' }} />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t.searchPlaceholder}
                  style={{ width: '100%', minHeight: '48px', padding: '8px 12px 8px 36px', borderRadius: '10px', border: '1.5px solid #cbd5e1', fontWeight: '600' }}
                />
              </div>

              <select
                value={clientFilter}
                onChange={(e) => setClientFilter(e.target.value)}
                style={{ minHeight: '48px', padding: '8px 12px', borderRadius: '10px', border: '1.5px solid #cbd5e1', fontWeight: '700' }}
              >
                <option value="">{t.allClients}</option>
                {clientOptions.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>

              <select
                value={machineFilter}
                onChange={(e) => setMachineFilter(e.target.value)}
                style={{ minHeight: '48px', padding: '8px 12px', borderRadius: '10px', border: '1.5px solid #cbd5e1', fontWeight: '700' }}
              >
                <option value="">{t.allMachines}</option>
                {machineOptions.map((m) => <option key={m} value={m}>{m}</option>)}
              </select>

              <select
                value={operatorFilter}
                onChange={(e) => setOperatorFilter(e.target.value)}
                style={{ minHeight: '48px', padding: '8px 12px', borderRadius: '10px', border: '1.5px solid #cbd5e1', fontWeight: '700' }}
              >
                <option value="">{t.allOperators}</option>
                {operatorOptions.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            </div>

            {activeView === 'queue' && (
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
                <Filter size={16} color="#64748b" />
                {[
                  { key: 'all', label: t.filterAll },
                  { key: 'ready_l1', label: t.filterReadyL1 },
                  { key: 'ready_l2', label: t.filterReadyL2 },
                  { key: 'in_progress', label: t.filterInProgress },
                  { key: 'completed', label: t.filterCompleted },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setStatusFilter(f.key)}
                    style={{
                      minHeight: '44px',
                      padding: '0 14px',
                      borderRadius: '999px',
                      border: statusFilter === f.key ? '2px solid #0f766e' : '1px solid #cbd5e1',
                      background: statusFilter === f.key ? '#f0fdfa' : '#ffffff',
                      color: statusFilter === f.key ? '#0f766e' : '#334155',
                      fontWeight: '800',
                      fontSize: '0.84rem',
                      cursor: 'pointer',
                    }}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Queue Cards */}
          {filteredItems.length === 0 ? (
            <div className="glass-panel" style={{ padding: '28px', textAlign: 'center', borderRadius: '12px' }} data-testid="lamination-queue-empty">
              <Layers size={40} style={{ color: '#0f766e', marginBottom: '10px' }} />
              <h3 style={{ margin: '0 0 8px 0', fontSize: '1.1rem', fontWeight: '800', color: '#0f172a' }}>
                {activeView === 'completed' ? t.emptyCompletedTitle : t.emptyQueueTitle}
              </h3>
              <p style={{ margin: '0 auto 12px auto', maxWidth: '580px', color: '#475569', fontSize: '0.9rem' }}>
                {activeView === 'completed' ? t.emptyCompletedBody : t.emptyQueueBody}
              </p>
              <div style={{ fontSize: '0.82rem', fontWeight: '700', color: '#0f766e' }}>
                {`${filteredItems.length} ${t.ordersReady}`} {currentUser?.name ? `• ${currentUser.name}` : ''}
              </div>
            </div>
          ) : (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(310px, 1fr))', gap: '12px' }} data-testid="lamination-queue-list">
              {filteredItems.map((item) => {
                const badge = statusBadgeStyle(item);
                const barWidth = Math.min(100, Math.max(0, item.progressPct));
                return (
                  <div
                    key={item.orderId}
                    data-testid={`lamination-card-${item.orderId}`}
                    className="glass-panel"
                    style={{
                      padding: '16px',
                      borderRadius: '12px',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: '12px',
                      border: '1.5px solid #e2e8f0',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                        <span style={{ fontFamily: 'monospace', fontWeight: '900', fontSize: '0.98rem', color: '#0f766e' }}>{item.orderId}</span>
                        <span style={{ fontSize: '0.76rem', fontWeight: '800', padding: '3px 10px', borderRadius: '999px', background: badge.background, color: badge.color, border: badge.border }}>
                          {badge.text}
                        </span>
                      </div>

                      <div>
                        <div style={{ fontWeight: '900', fontSize: '1.02rem', color: '#0f172a' }}>{item.jobName}</div>
                        <div style={{ fontSize: '0.82rem', color: '#475569', fontWeight: '600' }}>
                          {item.clientName || '—'} {item.structureSummary ? `• ${item.structureSummary}` : ''}
                        </div>
                      </div>

                      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: '0.75rem', fontWeight: '800', padding: '2px 8px', borderRadius: '6px', background: '#f1f5f9', color: '#334155' }}>
                          {item.passLabel}
                        </span>
                        {item.ageing?.isOverdue && (
                          <span style={{ fontSize: '0.75rem', fontWeight: '800', padding: '2px 8px', borderRadius: '6px', background: '#fef2f2', color: '#b91c1c' }}>
                            {item.ageing.statusText}
                          </span>
                        )}
                        {!item.ageing?.isOverdue && item.ageing?.isNearingDeadline && (
                          <span style={{ fontSize: '0.75rem', fontWeight: '800', padding: '2px 8px', borderRadius: '6px', background: '#fffbeb', color: '#b45309' }}>
                            Due in {item.ageing.daysRemaining}d
                          </span>
                        )}
                      </div>

                      {/* Ready SFG Quantities */}
                      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', fontSize: '0.8rem', fontWeight: '700' }}>
                        {item.hasReadyL1 && (
                          <span style={{ color: '#0f766e', background: '#f0fdfa', padding: '4px 8px', borderRadius: '6px', border: '1px solid #99f6e4' }}>
                            L1 {t.readyStock}: {item.readyL1Kg.toFixed(1)} kg ({item.readyL1Lots.length})
                          </span>
                        )}
                        {item.hasReadyL2 && (
                          <span style={{ color: '#3730a3', background: '#eef2ff', padding: '4px 8px', borderRadius: '6px', border: '1px solid #c7d2fe' }}>
                            L2 {t.readyStock}: {item.readyL2Kg.toFixed(1)} kg ({item.readyL2Lots.length})
                          </span>
                        )}
                        {item.waitingForL2 && (
                          <span style={{ color: '#92400e', background: '#fffbeb', padding: '4px 8px', borderRadius: '6px', border: '1px solid #fcd34d' }}>
                            {t.waitingL2Note}
                          </span>
                        )}
                      </div>

                      {/* Order Kg Progress Bar */}
                      <div>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem', fontWeight: '800', marginBottom: '4px', color: '#334155' }}>
                          <span>{t.progressLabel}</span>
                          <span>{item.lastPassOutputKg.toFixed(1)} / {item.targetKg.toFixed(1)} kg ({item.progressPct.toFixed(0)}%)</span>
                        </div>
                        <div style={{ position: 'relative', height: '10px', background: '#e2e8f0', borderRadius: '999px', overflow: 'hidden' }}>
                          <div
                            style={{
                              width: `${barWidth}%`,
                              height: '100%',
                              background: item.progressPct >= 90 ? '#10b981' : '#0f766e',
                            }}
                          />
                        </div>
                      </div>
                    </div>

                    <button
                      type="button"
                      data-testid={`lamination-open-job-${item.orderId}`}
                      onClick={() => switchSection('job', item.orderId)}
                      style={{
                        minHeight: '48px',
                        width: '100%',
                        borderRadius: '10px',
                        border: 'none',
                        background: canEdit ? '#0f766e' : '#334155',
                        color: '#ffffff',
                        fontWeight: '800',
                        fontSize: '0.92rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: '8px',
                        cursor: 'pointer',
                      }}
                    >
                      {canEdit ? t.openJob : t.viewJob} <ArrowRight size={18} />
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
