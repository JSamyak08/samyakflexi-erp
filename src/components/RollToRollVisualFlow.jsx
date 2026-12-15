import React from 'react';
import {
  buildJobFlowReport,
  buildJobFlowReportCsv
} from '../utils/jobFlowReport';

function formatKg(val) {
  const num = Number(val);
  if (!Number.isFinite(num)) return '0.0 kg';
  return `${num.toLocaleString(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 2 })} kg`;
}

function formatMeters(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return '— m';
  return `${Math.round(num).toLocaleString()} m`;
}

function formatPcs(val) {
  const num = Number(val);
  if (!Number.isFinite(num) || num <= 0) return null;
  return `${Math.round(num).toLocaleString()} pcs`;
}

function triggerCsvDownload(csvText, filename) {
  if (typeof window === 'undefined' || typeof document === 'undefined' || !csvText) return;
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function AllowanceBadge({ allowance, wastePct }) {
  if (!allowance) return null;
  const isOver = allowance.status === 'over';
  const isWithin = allowance.status === 'within';
  const bg = isOver ? '#fef2f2' : isWithin ? '#ecfdf5' : '#f8fafc';
  const border = isOver ? '#fca5a5' : isWithin ? '#86efac' : '#cbd5e1';
  const color = isOver ? '#b91c1c' : isWithin ? '#047857' : '#475569';
  const label = isOver ? 'OVER ALLOWANCE' : isWithin ? 'WITHIN ALLOWANCE' : 'ALLOWANCE';

  return (
    <div
      data-testid="stage-allowance-badge"
      style={{
        background: bg,
        border: `1px solid ${border}`,
        color,
        padding: '4px 8px',
        borderRadius: '6px',
        fontSize: '0.7rem',
        fontWeight: '800',
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: '6px',
        marginTop: '6px'
      }}
    >
      <span>{isOver ? '⚠️' : isWithin ? '✅' : 'ℹ️'} {label}</span>
      <span>
        {wastePct !== null && wastePct !== undefined ? `${wastePct}%` : '—'} / {allowance.pct}%
        {allowance.varianceKg !== null && allowance.varianceKg !== undefined
          ? ` (${allowance.varianceKg > 0 ? '+' : ''}${allowance.varianceKg} kg)`
          : ''}
      </span>
    </div>
  );
}

function StageFlowCard({ stage, allowancesVisible }) {
  const {
    stageNumber,
    title,
    icon,
    themeColor,
    themeBg,
    borderColor,
    machineName,
    inputRolls = [],
    outputRolls = [],
    balanceRolls = [],
    inputKg = 0,
    inputMeters = 0,
    outputKg = 0,
    outputPcs = 0,
    outputMeters = 0,
    wasteKg = 0,
    wasteMeters = null,
    wastePct = null,
    wasteBreakdown = [],
    consumablesSummary = null,
    allowance = null
  } = stage;

  const pcsLabel = formatPcs(outputPcs);

  return (
    <div
      data-testid={`stage-card-${stage.id}`}
      style={{
        minWidth: '295px',
        maxWidth: '335px',
        flex: '1 1 295px',
        background: '#ffffff',
        border: `2px solid ${borderColor}`,
        borderRadius: '12px',
        display: 'flex',
        flexDirection: 'column',
        boxShadow: '0 4px 12px rgba(0, 0, 0, 0.05)',
        overflow: 'hidden'
      }}
    >
      {/* Header */}
      <div style={{ background: themeBg, padding: '10px 14px', borderBottom: `1px solid ${borderColor}`, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontSize: '1.2rem' }}>{icon}</span>
          <div>
            <div style={{ fontSize: '0.66rem', fontWeight: '800', color: themeColor, textTransform: 'uppercase', letterSpacing: '0.5px' }}>
              Stage {stageNumber}
            </div>
            <div style={{ fontSize: '0.92rem', fontWeight: '800', color: '#0f172a' }}>
              {title}
            </div>
          </div>
        </div>
        {machineName && (
          <span style={{ fontSize: '0.68rem', fontWeight: '700', background: 'rgba(255,255,255,0.85)', color: '#334155', padding: '2px 7px', borderRadius: '999px', border: `1px solid ${borderColor}`, maxWidth: '125px', textOverflow: 'ellipsis', overflow: 'hidden', whiteSpace: 'nowrap' }} title={machineName}>
            {machineName}
          </span>
        )}
      </div>

      {/* In -> Out Meter & Kg Strip */}
      <div style={{ padding: '8px 12px', background: '#f8fafc', borderBottom: '1px solid #e2e8f0', display: 'grid', gridTemplateColumns: '1fr auto 1fr', alignItems: 'center', gap: '6px' }}>
        <div>
          <div style={{ fontSize: '0.62rem', fontWeight: '800', color: '#64748b', textTransform: 'uppercase' }}>Input</div>
          <div style={{ fontSize: '0.8rem', fontWeight: '800', color: '#0f172a' }}>{formatKg(inputKg)}</div>
          <div style={{ fontSize: '0.68rem', color: '#475569', fontWeight: '600' }}>{formatMeters(inputMeters)}</div>
        </div>
        <div style={{ fontSize: '1rem', color: themeColor, fontWeight: '900' }}>→</div>
        <div style={{ textAlign: 'right' }}>
          <div style={{ fontSize: '0.62rem', fontWeight: '800', color: themeColor, textTransform: 'uppercase' }}>Output</div>
          <div style={{ fontSize: '0.8rem', fontWeight: '900', color: themeColor }}>
            {formatKg(outputKg)}{pcsLabel ? ` • ${pcsLabel}` : ''}
          </div>
          <div style={{ fontSize: '0.68rem', color: '#0369a1', fontWeight: '700' }}>{formatMeters(outputMeters)}</div>
        </div>
      </div>

      {/* Body: Input Rolls, Output Rolls, Balance Rolls */}
      <div style={{ padding: '10px 12px', flex: 1, display: 'flex', flexDirection: 'column', gap: '8px', fontSize: '0.78rem' }}>
        {inputRolls.length > 0 && (
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: '800', color: '#475569', textTransform: 'uppercase', marginBottom: '4px' }}>
              📥 Rolls Consumed ({inputRolls.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '115px', overflowY: 'auto' }}>
              {inputRolls.map((r, i) => (
                <div key={i} style={{ background: '#f8fafc', padding: '5px 7px', borderRadius: '6px', border: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', gap: '6px', alignItems: 'center' }}>
                  <div style={{ overflow: 'hidden' }}>
                    <div style={{ fontWeight: '700', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      <code style={{ color: '#0369a1', fontSize: '0.72rem' }}>{r.barcode}</code>
                    </div>
                    {r.desc && <div style={{ fontSize: '0.66rem', color: '#64748b' }}>{r.desc}</div>}
                    {r.holdNote && <div style={{ fontSize: '0.66rem', color: '#b45309', fontWeight: '700' }}>{r.holdNote}</div>}
                    {r.gapNote && <div style={{ fontSize: '0.66rem', color: '#0369a1', fontWeight: '700' }}>{r.gapNote}</div>}
                  </div>
                  <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ fontWeight: '800', color: '#0f172a' }}>{formatKg(r.consKg)}</div>
                    <div style={{ fontSize: '0.65rem', color: '#64748b' }}>{formatMeters(r.meters)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {consumablesSummary && (
          <div style={{ background: '#f1f5f9', padding: '4px 8px', borderRadius: '6px', fontSize: '0.71rem', color: '#334155', fontWeight: '700' }}>
            🧪 {consumablesSummary}
          </div>
        )}

        {outputRolls.length > 0 && (
          <div>
            <div style={{ fontSize: '0.68rem', fontWeight: '800', color: themeColor, textTransform: 'uppercase', marginBottom: '4px' }}>
              📤 Output Produced ({outputRolls.length})
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '115px', overflowY: 'auto' }}>
              {outputRolls.map((r, i) => (
                <div key={i} style={{ background: themeBg, padding: '5px 7px', borderRadius: '6px', border: `1px solid ${borderColor}`, display: 'flex', justifyContent: 'space-between', gap: '6px', alignItems: 'center' }}>
                  <div style={{ overflow: 'hidden' }}>
                    <div style={{ fontWeight: '800', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      <code style={{ color: themeColor, fontSize: '0.72rem' }}>{r.barcode}</code>
                    </div>
                    {r.desc && <div style={{ fontSize: '0.66rem', color: '#475569' }}>{r.desc}</div>}
                  </div>
                  <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ fontWeight: '900', color: themeColor }}>
                      {formatKg(r.weightKg)}{r.pcs > 0 ? ` • ${formatPcs(r.pcs)}` : ''}
                    </div>
                    <div style={{ fontSize: '0.65rem', color: '#475569', fontWeight: '600' }}>{formatMeters(r.meters)}</div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Balance Rolls Produced / Leftover at this stage */}
        <div>
          <div style={{ fontSize: '0.68rem', fontWeight: '800', color: '#b45309', textTransform: 'uppercase', marginBottom: '4px' }}>
            🏷️ Balance Rolls ({balanceRolls.length})
          </div>
          {balanceRolls.length === 0 ? (
            <div style={{ fontSize: '0.7rem', color: '#94a3b8', fontStyle: 'italic' }}>
              No balance rolls left at this stage.
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', maxHeight: '105px', overflowY: 'auto' }}>
              {balanceRolls.map((b, i) => (
                <div key={i} style={{ background: '#fffbeb', padding: '5px 7px', borderRadius: '6px', border: '1px solid #fcd34d', display: 'flex', justifyContent: 'space-between', gap: '6px', alignItems: 'center' }}>
                  <div style={{ overflow: 'hidden' }}>
                    <div style={{ fontWeight: '800', color: '#92400e', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      <code style={{ fontSize: '0.72rem' }}>{b.barcodeId}</code>
                    </div>
                    <div style={{ fontSize: '0.65rem', color: '#b45309' }}>
                      {b.kind} • {b.description}
                    </div>
                  </div>
                  <div style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>
                    <div style={{ fontWeight: '800', color: '#92400e' }}>{formatKg(b.balanceKg)}</div>
                    <div style={{ fontSize: '0.65rem', color: '#b45309', fontWeight: '600' }}>{formatMeters(b.balanceMeters)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Footer: Waste & Role-Gated Allowance */}
      <div style={{ background: '#f8fafc', padding: '8px 12px', borderTop: '1px solid #e2e8f0' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.76rem' }}>
          <span style={{ color: '#475569', fontWeight: '700' }}>Process Waste:</span>
          <span style={{ color: '#dc2626', fontWeight: '900' }}>
            {formatKg(wasteKg)}
            {wasteMeters !== null && wasteMeters !== undefined ? ` • ${Number(wasteMeters).toLocaleString()} m` : ''}
            {wastePct !== null && wastePct !== undefined ? ` (${wastePct}%)` : ''}
          </span>
        </div>
        {wasteBreakdown.length > 0 && (
          <div style={{ marginTop: '3px', fontSize: '0.67rem', color: '#64748b' }}>
            {wasteBreakdown.join(' • ')}
          </div>
        )}
        {allowancesVisible && allowance && (
          <AllowanceBadge allowance={allowance} wastePct={wastePct} />
        )}
      </div>
    </div>
  );
}

/**
 * PR-5: Unified Roll-to-Roll & Roll-to-Pouch visual and tabular process report.
 */
export default function RollToRollVisualFlow({
  record,
  jobMaster,
  sfgGoods = [],
  inventoryRolls = [],
  ledgerEntries = [],
  wastageAllowances = null,
  currentUser = null,
  flagsByRecordId = {}
}) {
  if (!record) return null;

  const report = buildJobFlowReport({
    record,
    jobMaster,
    sfgGoods,
    inventoryRolls,
    ledgerEntries,
    wastageAllowances,
    currentUser,
    flagsByRecordId
  });

  if (!report || report.stages.length === 0) return null;

  const {
    stages,
    totals,
    allowancesVisible,
    flagsVisible,
    overallAllowance,
    serverFlags,
    allBalanceRolls,
    reportTitle,
    printingMode
  } = report;

  const handleDownloadCsv = () => {
    const csv = buildJobFlowReportCsv(report);
    const safeOrder = String(report.orderId || report.recordId || 'job').replace(/[^a-zA-Z0-9_-]/g, '_');
    const suffix = report.reportMode === 'roll_to_pouch' ? 'roll-to-pouch' : 'roll-to-roll';
    triggerCsvDownload(csv, `${safeOrder}-${suffix}-report.csv`);
  };

  return (
    <div
      data-testid="job-flow-report"
      style={{
        background: '#ffffff',
        border: '1px solid #cbd5e1',
        borderRadius: '14px',
        padding: '16px',
        marginBottom: '20px',
        boxShadow: '0 4px 16px rgba(15, 23, 42, 0.04)'
      }}
    >
      {/* Top Report Header & KPI Pills */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px', flexWrap: 'wrap', gap: '10px' }}>
        <div>
          <h4 style={{ margin: 0, fontSize: '1.05rem', fontWeight: '900', color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
            <span>{report.reportMode === 'roll_to_pouch' ? '🛍️' : '🏭'} {reportTitle}</span>
            <span style={{ fontSize: '0.7rem', background: report.reportMode === 'roll_to_pouch' ? '#ffedd5' : '#e0f2fe', color: report.reportMode === 'roll_to_pouch' ? '#c2410c' : '#0369a1', border: `1px solid ${report.reportMode === 'roll_to_pouch' ? '#fdba74' : '#7dd3fc'}`, padding: '2px 8px', borderRadius: '999px', fontWeight: '800' }}>
              {stages.length} Stage{stages.length > 1 ? 's' : ''}
            </span>
            {printingMode && (
              <span style={{ fontSize: '0.7rem', background: '#f1f5f9', color: '#334155', border: '1px solid #cbd5e1', padding: '2px 8px', borderRadius: '999px', fontWeight: '700' }}>
                {printingMode}
              </span>
            )}
          </h4>
          <p style={{ margin: '4px 0 0', fontSize: '0.78rem', color: '#64748b' }}>
            Meters &amp; kg in/out, balance rolls, and stage waste traceability for {report.orderId || report.jobName}.
          </p>
        </div>

        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ background: '#f0fdf4', border: '1px solid #86efac', padding: '6px 10px', borderRadius: '8px', fontSize: '0.76rem' }}>
            <span style={{ color: '#15803d', fontWeight: '700' }}>Final Output: </span>
            <strong style={{ color: '#166534' }}>
              {formatKg(totals.finalOutputKg)}
              {totals.finalOutputMeters > 0 ? ` • ${formatMeters(totals.finalOutputMeters)}` : ''}
              {totals.finalOutputPcs > 0 ? ` • ${formatPcs(totals.finalOutputPcs)}` : ''}
            </strong>
          </div>

          <div style={{ background: '#fffbeb', border: '1px solid #fcd34d', padding: '6px 10px', borderRadius: '8px', fontSize: '0.76rem' }}>
            <span style={{ color: '#b45309', fontWeight: '700' }}>Balance Rolls ({totals.totalBalanceRollCount}): </span>
            <strong style={{ color: '#92400e' }}>
              {formatKg(totals.totalBalanceKg)}
              {totals.totalBalanceMeters > 0 ? ` • ${formatMeters(totals.totalBalanceMeters)}` : ''}
            </strong>
          </div>

          <div style={{ background: '#fef2f2', border: '1px solid #fca5a5', padding: '6px 10px', borderRadius: '8px', fontSize: '0.76rem' }}>
            <span style={{ color: '#b91c1c', fontWeight: '700' }}>Total Waste: </span>
            <strong style={{ color: '#991b1b' }}>
              {formatKg(totals.totalWasteKg)}
              {totals.totalWasteMeters > 0 ? ` • ${formatMeters(totals.totalWasteMeters)}` : ''}
              {totals.overallWastePct !== null ? ` (${totals.overallWastePct}%)` : ''}
            </strong>
          </div>

          {allowancesVisible && overallAllowance && (
            <div
              data-testid="overall-allowance-pill"
              style={{
                background: overallAllowance.status === 'over' ? '#fef2f2' : '#ecfdf5',
                border: `1px solid ${overallAllowance.status === 'over' ? '#f87171' : '#6ee7b7'}`,
                color: overallAllowance.status === 'over' ? '#991b1b' : '#065f46',
                padding: '6px 10px',
                borderRadius: '8px',
                fontSize: '0.76rem',
                fontWeight: '800'
              }}
            >
              {overallAllowance.status === 'over' ? '⚠️ Over Allowance: ' : '✅ Within Allowance: '}
              {totals.overallWastePct !== null ? `${totals.overallWastePct}%` : '—'} vs {overallAllowance.pct}%
              {overallAllowance.varianceKg !== null ? ` (${overallAllowance.varianceKg > 0 ? '+' : ''}${overallAllowance.varianceKg} kg)` : ''}
            </div>
          )}

          {flagsVisible && serverFlags?.isFlagged && (
            <div
              data-testid="flow-server-flags-pill"
              title={serverFlags.failedRules.map((f) => `${f.code}: ${f.message}`).join('\n')}
              style={{
                background: '#fee2e2',
                border: '1px solid #ef4444',
                color: '#991b1b',
                padding: '6px 10px',
                borderRadius: '8px',
                fontSize: '0.76rem',
                fontWeight: '900'
              }}
            >
              🚩 Server Flags: {serverFlags.failedCount} ({serverFlags.failedRules.map((f) => f.code).join(', ')})
            </div>
          )}

          <button
            type="button"
            onClick={handleDownloadCsv}
            style={{
              background: '#0f172a',
              color: '#ffffff',
              border: 'none',
              borderRadius: '8px',
              padding: '6px 11px',
              fontSize: '0.74rem',
              fontWeight: '700',
              cursor: 'pointer'
            }}
          >
            ⬇️ Export CSV
          </button>
        </div>
      </div>

      {/* Horizontal Process Flow Cards */}
      <div
        style={{
          display: 'flex',
          alignItems: 'stretch',
          gap: '10px',
          overflowX: 'auto',
          paddingBottom: '10px',
          paddingTop: '4px'
        }}
      >
        {stages.map((stage, idx) => (
          <React.Fragment key={stage.id}>
            <StageFlowCard stage={stage} allowancesVisible={allowancesVisible} />
            {idx < stages.length - 1 && (
              <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', minWidth: '30px', color: '#64748b' }}>
                <div style={{ fontSize: '1.5rem', fontWeight: '900', color: stage.themeColor }}>➜</div>
                <div style={{ fontSize: '0.6rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '0.4px', marginTop: '2px', color: '#475569' }}>
                  Next
                </div>
              </div>
            )}
          </React.Fragment>
        ))}
      </div>

      {/* Stage-by-Stage Meters, Kg, Balance Rolls & Waste Summary Table */}
      <div style={{ marginTop: '12px', overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '10px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
          <thead>
            <tr style={{ background: '#f8fafc', color: '#334155', textAlign: 'left', borderBottom: '1px solid #cbd5e1' }}>
              <th style={{ padding: '8px 10px' }}>Stage</th>
              <th style={{ padding: '8px 10px' }}>Input (kg / m)</th>
              <th style={{ padding: '8px 10px' }}>Output (kg / m{report.reportMode === 'roll_to_pouch' ? ' / pcs' : ''})</th>
              <th style={{ padding: '8px 10px' }}>Balance Rolls</th>
              <th style={{ padding: '8px 10px' }}>Waste (kg / m / %)</th>
              {allowancesVisible && <th style={{ padding: '8px 10px' }}>Waste vs Allowance</th>}
            </tr>
          </thead>
          <tbody>
            {stages.map((st) => {
              const balKg = (st.balanceRolls || []).reduce((s, b) => s + (Number(b.balanceKg) || 0), 0);
              const balM = (st.balanceRolls || []).reduce((s, b) => s + (Number(b.balanceMeters) || 0), 0);
              const stPcs = formatPcs(st.outputPcs);
              return (
                <tr key={st.id} style={{ borderBottom: '1px solid #f1f5f9' }}>
                  <td style={{ padding: '8px 10px', fontWeight: '800', color: '#0f172a' }}>
                    {st.icon} {st.title}
                  </td>
                  <td style={{ padding: '8px 10px' }}>
                    <strong>{formatKg(st.inputKg)}</strong>
                    <div style={{ fontSize: '0.7rem', color: '#64748b' }}>{formatMeters(st.inputMeters)}</div>
                  </td>
                  <td style={{ padding: '8px 10px' }}>
                    <strong style={{ color: st.themeColor }}>{formatKg(st.outputKg)}</strong>
                    {stPcs && <span style={{ color: '#ea580c', fontWeight: '800' }}> • {stPcs}</span>}
                    <div style={{ fontSize: '0.7rem', color: '#0369a1' }}>{formatMeters(st.outputMeters)}</div>
                  </td>
                  <td style={{ padding: '8px 10px' }}>
                    {(st.balanceRolls || []).length === 0 ? (
                      <span style={{ color: '#94a3b8' }}>—</span>
                    ) : (
                      <div>
                        <strong style={{ color: '#92400e' }}>{st.balanceRolls.length} roll(s) • {formatKg(balKg)}</strong>
                        <div style={{ fontSize: '0.68rem', color: '#b45309' }}>
                          {formatMeters(balM)} • {st.balanceRolls.map((b) => b.barcodeId).join(', ')}
                        </div>
                      </div>
                    )}
                  </td>
                  <td style={{ padding: '8px 10px', color: '#dc2626', fontWeight: '700' }}>
                    {formatKg(st.wasteKg)}
                    <div style={{ fontSize: '0.7rem', color: '#64748b' }}>
                      {st.wasteMeters !== null && st.wasteMeters !== undefined ? `${Number(st.wasteMeters).toLocaleString()} m` : '— m'}
                      {st.wastePct !== null && st.wastePct !== undefined ? ` • ${st.wastePct}%` : ''}
                    </div>
                  </td>
                  {allowancesVisible && (
                    <td style={{ padding: '8px 10px' }}>
                      {st.allowance ? (
                        <span
                          style={{
                            fontWeight: '800',
                            color: st.allowance.status === 'over' ? '#b91c1c' : '#047857',
                            background: st.allowance.status === 'over' ? '#fef2f2' : '#ecfdf5',
                            border: `1px solid ${st.allowance.status === 'over' ? '#fca5a5' : '#86efac'}`,
                            padding: '2px 7px',
                            borderRadius: '6px',
                            fontSize: '0.72rem',
                            whiteSpace: 'nowrap'
                          }}
                        >
                          {st.wastePct ?? '—'}% vs {st.allowance.pct}%
                          {st.allowance.varianceKg !== null ? ` (${st.allowance.varianceKg > 0 ? '+' : ''}${st.allowance.varianceKg} kg)` : ''}
                        </span>
                      ) : (
                        <span style={{ color: '#94a3b8' }}>—</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
            <tr style={{ background: '#f8fafc', fontWeight: '900', borderTop: '2px solid #cbd5e1' }}>
              <td style={{ padding: '8px 10px' }}>Overall Job Summary</td>
              <td style={{ padding: '8px 10px' }}>
                {formatKg(totals.primaryInputKg)}
                <div style={{ fontSize: '0.7rem', color: '#64748b', fontWeight: '600' }}>{formatMeters(totals.primaryInputMeters)}</div>
              </td>
              <td style={{ padding: '8px 10px', color: '#047857' }}>
                {formatKg(totals.finalOutputKg)}{totals.finalOutputPcs > 0 ? ` • ${formatPcs(totals.finalOutputPcs)}` : ''}
                <div style={{ fontSize: '0.7rem', color: '#0369a1', fontWeight: '600' }}>{formatMeters(totals.finalOutputMeters)}</div>
              </td>
              <td style={{ padding: '8px 10px', color: '#92400e' }}>
                {totals.totalBalanceRollCount} roll(s) • {formatKg(totals.totalBalanceKg)}
                <div style={{ fontSize: '0.7rem', color: '#b45309', fontWeight: '600' }}>{formatMeters(totals.totalBalanceMeters)}</div>
              </td>
              <td style={{ padding: '8px 10px', color: '#b91c1c' }}>
                {formatKg(totals.totalWasteKg)}
                <div style={{ fontSize: '0.7rem', fontWeight: '700' }}>
                  {formatMeters(totals.totalWasteMeters)}
                  {totals.overallWastePct !== null ? ` • ${totals.overallWastePct}%` : ''}
                </div>
              </td>
              {allowancesVisible && (
                <td style={{ padding: '8px 10px' }}>
                  {overallAllowance ? (
                    <span
                      style={{
                        color: overallAllowance.status === 'over' ? '#b91c1c' : '#047857',
                        fontWeight: '900'
                      }}
                    >
                      {totals.overallWastePct ?? '—'}% vs {overallAllowance.pct}%
                      {overallAllowance.varianceKg !== null ? ` (${overallAllowance.varianceKg > 0 ? '+' : ''}${overallAllowance.varianceKg} kg)` : ''}
                    </span>
                  ) : '—'}
                </td>
              )}
            </tr>
          </tbody>
        </table>
      </div>

      {/* Consolidated Balance Rolls Ribbon */}
      {allBalanceRolls.length > 0 && (
        <div style={{ marginTop: '10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '8px 12px', fontSize: '0.74rem', color: '#92400e' }}>
          <strong>🏷️ Balance Rolls Across Stages ({allBalanceRolls.length}): </strong>
          {allBalanceRolls.map((b) => `${b.barcodeId} [${b.stage}: ${formatKg(b.balanceKg)} / ${formatMeters(b.balanceMeters)}]`).join(' • ')}
        </div>
      )}
    </div>
  );
}
