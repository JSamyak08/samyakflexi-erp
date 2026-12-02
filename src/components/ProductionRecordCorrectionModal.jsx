import React, { useEffect, useMemo, useState } from 'react';
import { Lock as LockIcon, AlertTriangle, ArrowRight, CheckCircle2, Eye, X } from 'lucide-react';
import { resolveMissingInventoryRolls } from '../services/supabaseDataService';
import { hydrateMissingRollsForRecord, mergeInventoryRollsByBarcode } from '../utils/inventoryRollStatuses';
import {
  CORRECTION_FIELD_GROUPS,
  buildInitialCorrectionDraft,
  buildCorrectionPatch,
  formatCorrectionValue,
  validateCorrectionDraft
} from '../utils/productionCorrections';
import {
  applyProductionRecordCorrection,
  previewProductionRecordCorrection
} from '../services/productionCorrections';

export default function ProductionRecordCorrectionModal({
  record,
  inventoryRolls = [],
  onClose,
  onApplied
}) {
  const [draft, setDraft] = useState(() => buildInitialCorrectionDraft(record));
  const [reason, setReason] = useState('');
  const [step, setStep] = useState('edit'); // 'edit' | 'preview'
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState(null);
  const [resolvedRolls, setResolvedRolls] = useState([]);

  useEffect(() => {
    let cancelled = false;
    hydrateMissingRollsForRecord({
      record,
      inventoryRolls,
      resolveMissingFn: resolveMissingInventoryRolls
    })
      .then(({ mergedRolls }) => {
        if (!cancelled) setResolvedRolls(mergedRolls);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [record?.id]);

  const rollLookup = useMemo(() => {
    const map = new Map();
    for (const r of mergeInventoryRollsByBarcode(inventoryRolls, resolvedRolls)) {
      const code = String(r?.barcodeId || r?.barcode || r?.id || '').trim().toLowerCase();
      if (code) map.set(code, r);
    }
    return map;
  }, [inventoryRolls, resolvedRolls]);

  const { patch, changeCount } = useMemo(
    () => buildCorrectionPatch(record, draft),
    [record, draft]
  );

  const updateScalar = (key, value) => {
    setError('');
    setDraft((prev) => ({
      ...prev,
      scalars: { ...prev.scalars, [key]: value }
    }));
  };

  const updateInputRoll = (barcodeId, field, value) => {
    setError('');
    setDraft((prev) => ({
      ...prev,
      inputRolls: prev.inputRolls.map((r) => (r.barcodeId === barcodeId ? { ...r, [field]: value } : r))
    }));
  };

  const updateOutputRoll = (barcodeId, field, value) => {
    setError('');
    setDraft((prev) => ({
      ...prev,
      outputRolls: prev.outputRolls.map((r) => (r.barcodeId === barcodeId ? { ...r, [field]: value } : r))
    }));
  };

  const handlePreview = async () => {
    setError('');
    if (changeCount === 0) {
      setError('Change at least one figure before previewing.');
      return;
    }
    const validationErrors = validateCorrectionDraft(record, draft, reason, { requireReason: true });
    if (validationErrors.length > 0) {
      setError(validationErrors[0]);
      return;
    }
    setLoadingPreview(true);
    try {
      const plan = await previewProductionRecordCorrection(record.id, patch);
      setPreview(plan || {});
      setStep('preview');
    } catch (err) {
      setError(err?.message || 'Could not preview downstream changes.');
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleApply = async () => {
    if (applying || !preview || preview.blocked || preview.ok === false) return;
    setError('');
    setApplying(true);
    try {
      const result = await applyProductionRecordCorrection(record.id, patch, reason.trim());
      onApplied?.(result, patch);
    } catch (err) {
      setError(err?.message || 'Could not apply production record correction.');
      setApplying(false);
    }
  };

  const blocks = Array.isArray(preview?.blocks) ? preview.blocks : [];
  const fieldChanges = Array.isArray(preview?.fieldChanges) ? preview.fieldChanges : [];
  const rollChanges = Array.isArray(preview?.rollChanges) ? preview.rollChanges : [];
  const derivedChanges = Array.isArray(preview?.derivedChanges) ? preview.derivedChanges : [];
  const downstream = Array.isArray(preview?.downstream) ? preview.downstream : [];
  const busy = loadingPreview || applying;

  return (
    <div
      role="presentation"
      data-modal-root=""
      data-modal-backdrop=""
      style={{
        position: 'fixed',
        inset: 0,
        background: 'rgba(15, 23, 42, 0.72)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1200,
        padding: '16px'
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="pr-correct-title"
        data-testid="pr-correct-modal"
        style={{
          background: '#ffffff',
          borderRadius: '14px',
          width: '100%',
          maxWidth: '860px',
          maxHeight: '90vh',
          display: 'flex',
          flexDirection: 'column',
          boxShadow: '0 25px 50px -12px rgba(0, 0, 0, 0.35)',
          border: '1px solid #cbd5e1',
          overflow: 'hidden'
        }}
      >
        {/* Header */}
        <div style={{ background: '#0f172a', color: '#ffffff', padding: '16px 20px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px' }}>
          <div>
            <h3 id="pr-correct-title" style={{ margin: 0, fontSize: '1.05rem', fontWeight: 800, display: 'flex', alignItems: 'center', gap: '8px' }}>
              <LockIcon size={17} /> Admin Correct Production Entry
            </h3>
            <div style={{ fontSize: '0.78rem', color: '#cbd5e1', marginTop: '3px' }}>
              {record?.jobName} ({record?.id}){record?.orderId ? ` • Order ${record.orderId}` : ''}
            </div>
          </div>
          <button
            type="button"
            data-testid="pr-correct-close"
            data-modal-dismiss={busy ? 'false' : ''}
            aria-label="Close"
            onClick={() => { if (!busy) onClose?.(); }}
            style={{ background: 'rgba(255,255,255,0.12)', border: 'none', color: '#ffffff', borderRadius: '50%', width: '32px', height: '32px', cursor: busy ? 'not-allowed' : 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div style={{ padding: '18px 20px', overflowY: 'auto', flex: 1, display: 'flex', flexDirection: 'column', gap: '16px' }}>
          {step === 'edit' ? (
            <>
              <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '8px', padding: '10px 14px', fontSize: '0.8rem', color: '#92400e' }}>
                Saved production entries are locked. Adjust only the figure(s) that need correction below, enter a reason, then preview every downstream table and roll that will update before confirming.
              </div>

              {CORRECTION_FIELD_GROUPS.map((group) => (
                <div key={group.id} style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 14px', background: '#f8fafc' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#0f172a', marginBottom: '10px' }}>{group.title}</div>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))', gap: '10px' }}>
                    {group.fields.map((field) => {
                      const val = draft.scalars[field.key] ?? '';
                      const isChanged = Object.prototype.hasOwnProperty.call(patch, field.key);
                      return (
                        <label key={field.key} style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.75rem', fontWeight: 700, color: '#334155' }}>
                          <span>
                            {field.label} ({field.unit})
                            {isChanged && <span style={{ marginLeft: '6px', background: '#dbeafe', color: '#1d4ed8', padding: '1px 5px', borderRadius: '4px', fontSize: '0.66rem' }}>Changed</span>}
                          </span>
                          <input
                            type="number"
                            step={field.step}
                            min={field.positiveOnly ? '0.01' : '0'}
                            data-testid={`pr-correct-field-${field.key}`}
                            className="form-control"
                            style={{
                              padding: '6px 8px',
                              fontSize: '0.84rem',
                              fontWeight: 700,
                              borderColor: isChanged ? '#2563eb' : '#cbd5e1',
                              background: isChanged ? '#eff6ff' : '#ffffff'
                            }}
                            value={val}
                            onChange={(e) => updateScalar(field.key, e.target.value)}
                          />
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}

              {draft.inputRolls.length > 0 && (
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 14px', background: '#f8fafc' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#0f172a', marginBottom: '8px' }}>
                    Input Film Rolls (Updates Ledger, Item Stock &amp; Balance Rolls)
                  </div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    {draft.inputRolls.map((roll) => {
                      const invMatch = rollLookup.get(String(roll.barcodeId || '').trim().toLowerCase());
                      return (
                      <div key={roll.barcodeId} style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr', gap: '10px', alignItems: 'center', background: '#ffffff', padding: '8px 10px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '0.78rem' }}>
                          <code style={{ fontWeight: 800, color: '#0f172a' }}>{roll.barcodeId}</code>
                          {invMatch?.status && (
                            <span style={{ marginLeft: '6px', fontSize: '0.68rem', padding: '1px 6px', borderRadius: '999px', background: '#f1f5f9', color: '#475569', fontWeight: 700 }}>
                              {invMatch.status}
                            </span>
                          )}
                          <div style={{ color: '#64748b', fontSize: '0.72rem' }}>
                            Init: {roll.initialWeightKg} kg{roll.lengthMetersBefore ? ` • ${roll.lengthMetersBefore} m` : ''}
                          </div>
                        </div>
                        <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                          Consumed (kg)
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            data-testid={`pr-correct-input-kg-${roll.barcodeId}`}
                            className="form-control"
                            style={{ padding: '5px 8px', fontSize: '0.82rem', marginTop: '2px' }}
                            value={roll.consumedWeightKg}
                            onChange={(e) => updateInputRoll(roll.barcodeId, 'consumedWeightKg', e.target.value)}
                          />
                        </label>
                        <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                          Meters Run (m)
                          <input
                            type="number"
                            step="1"
                            min="0"
                            data-testid={`pr-correct-input-m-${roll.barcodeId}`}
                            className="form-control"
                            style={{ padding: '5px 8px', fontSize: '0.82rem', marginTop: '2px' }}
                            value={roll.metersRun}
                            onChange={(e) => updateInputRoll(roll.barcodeId, 'metersRun', e.target.value)}
                          />
                        </label>
                      </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {draft.outputRolls.length > 0 && (
                <div style={{ border: '1px solid #e2e8f0', borderRadius: '10px', padding: '12px 14px', background: '#f8fafc' }}>
                  <div style={{ fontWeight: 800, fontSize: '0.84rem', color: '#0f172a', marginBottom: '8px' }}>
                    Output SFG / FG Rolls (Updates Inventory Roll Weights &amp; Lengths)
                  </div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    {draft.outputRolls.map((roll) => (
                      <div key={roll.barcodeId} style={{ display: 'grid', gridTemplateColumns: '1.3fr 1fr 1fr', gap: '10px', alignItems: 'center', background: '#ffffff', padding: '8px 10px', borderRadius: '8px', border: '1px solid #e2e8f0' }}>
                        <div style={{ fontSize: '0.78rem' }}>
                          <code style={{ fontWeight: 800, color: '#047857' }}>{roll.barcodeId}</code>
                          {roll.stage && <div style={{ color: '#64748b', fontSize: '0.72rem' }}>{roll.stage}</div>}
                        </div>
                        <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                          Net Weight (kg)
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            data-testid={`pr-correct-output-kg-${roll.barcodeId}`}
                            className="form-control"
                            style={{ padding: '5px 8px', fontSize: '0.82rem', marginTop: '2px' }}
                            value={roll.netWeightKg}
                            onChange={(e) => updateOutputRoll(roll.barcodeId, 'netWeightKg', e.target.value)}
                          />
                        </label>
                        <label style={{ fontSize: '0.72rem', fontWeight: 700, color: '#334155' }}>
                          Length (m)
                          <input
                            type="number"
                            step="1"
                            min="1"
                            data-testid={`pr-correct-output-m-${roll.barcodeId}`}
                            className="form-control"
                            style={{ padding: '5px 8px', fontSize: '0.82rem', marginTop: '2px' }}
                            value={roll.lengthMeters}
                            onChange={(e) => updateOutputRoll(roll.barcodeId, 'lengthMeters', e.target.value)}
                          />
                        </label>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem', fontWeight: 700, color: '#334155' }}>
                Production Notes
                <input
                  type="text"
                  className="form-control"
                  value={draft.scalars.notes ?? ''}
                  onChange={(e) => updateScalar('notes', e.target.value)}
                  placeholder="Optional production notes"
                />
              </label>

              <label style={{ display: 'flex', flexDirection: 'column', gap: '4px', fontSize: '0.8rem', fontWeight: 800, color: '#0f172a' }}>
                Reason for Correction * (Saved to Audit Log)
                <textarea
                  data-testid="pr-correct-reason"
                  rows={2}
                  className="form-control"
                  value={reason}
                  onChange={(e) => { setError(''); setReason(e.target.value); }}
                  placeholder="Explain why the original figure is being corrected..."
                  required
                />
              </label>
            </>
          ) : (
            <>
              {blocks.length > 0 && (
                <div data-testid="pr-correct-blocks" style={{ background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '10px', padding: '12px 14px', color: '#991b1b' }}>
                  <div style={{ fontWeight: 800, display: 'flex', alignItems: 'center', gap: '6px', marginBottom: '6px' }}>
                    <AlertTriangle size={16} /> Correction Blocked
                  </div>
                  <ul style={{ margin: 0, paddingLeft: '18px', fontSize: '0.84rem' }}>
                    {blocks.map((msg, i) => <li key={i}>{msg}</li>)}
                  </ul>
                </div>
              )}

              <div style={{ background: '#f8fafc', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '12px 14px' }}>
                <div style={{ fontWeight: 800, fontSize: '0.86rem', color: '#0f172a', marginBottom: '8px' }}>
                  Field Value Changes
                </div>
                <div style={{ display: 'grid', gap: '6px' }}>
                  {[...fieldChanges, ...rollChanges].map((c, idx) => (
                    <div key={`${c.field}-${idx}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#ffffff', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '7px 10px', fontSize: '0.82rem' }}>
                      <span style={{ fontWeight: 700, color: '#334155' }}>{c.label || c.field}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 800 }}>
                        <span style={{ color: '#64748b' }}>{formatCorrectionValue(c.oldValue)}</span>
                        <ArrowRight size={14} color="#2563eb" />
                        <span style={{ color: '#1d4ed8' }}>{formatCorrectionValue(c.newValue)}</span>
                      </span>
                    </div>
                  ))}
                  {derivedChanges.map((c, idx) => (
                    <div key={`derived-${c.field}-${idx}`} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', background: '#eff6ff', border: '1px solid #bfdbfe', borderRadius: '6px', padding: '7px 10px', fontSize: '0.8rem' }}>
                      <span style={{ fontWeight: 700, color: '#1e40af' }}>Recalculated: {c.label}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: '8px', fontWeight: 800, color: '#1e3a8a' }}>
                        <span>{formatCorrectionValue(c.oldValue)}</span>
                        <ArrowRight size={14} />
                        <span>{formatCorrectionValue(c.newValue)}</span>
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div data-testid="pr-correct-downstream-list" style={{ background: '#ffffff', border: '1px solid #cbd5e1', borderRadius: '10px', padding: '12px 14px' }}>
                <div style={{ fontWeight: 800, fontSize: '0.86rem', color: '#0f172a', marginBottom: '8px' }}>
                  Downstream Records That Will Update Together ({downstream.length})
                </div>
                <div style={{ display: 'grid', gap: '6px' }}>
                  {downstream.map((item, idx) => (
                    <div key={`${item.table}-${item.id}-${idx}`} style={{ display: 'flex', flexDirection: 'column', gap: '2px', background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '6px', padding: '8px 10px', fontSize: '0.8rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                        <span style={{ background: '#e0e7ff', color: '#3730a3', padding: '1px 6px', borderRadius: '4px', fontSize: '0.7rem', fontWeight: 800 }}>{item.table}</span>
                        <span style={{ fontWeight: 800, color: '#0f172a' }}>{item.label}</span>
                      </div>
                      <div style={{ color: '#475569' }}>{item.summary}</div>
                    </div>
                  ))}
                </div>
              </div>

              <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '8px 12px', fontSize: '0.8rem', color: '#334155' }}>
                <strong>Audit Reason:</strong> {reason}
              </div>
            </>
          )}

          {error && (
            <div data-testid="pr-correct-error" style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: '8px', padding: '8px 12px', fontSize: '0.82rem', fontWeight: 700 }}>
              {error}
            </div>
          )}
        </div>

        {/* Footer */}
        <div style={{ padding: '14px 20px', background: '#f8fafc', borderTop: '1px solid #e2e8f0', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
          <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
            {step === 'edit'
              ? `${changeCount} pending change${changeCount === 1 ? '' : 's'}`
              : 'All updates commit inside one atomic database transaction.'}
          </div>
          <div style={{ display: 'flex', gap: '8px' }}>
            {step === 'preview' && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => { setStep('edit'); setError(''); }}
              >
                ← Back &amp; Edit
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              data-modal-dismiss={busy ? 'false' : ''}
              disabled={busy}
              onClick={() => { if (!busy) onClose?.(); }}
            >
              Cancel
            </button>
            {step === 'edit' ? (
              <button
                type="button"
                data-testid="pr-correct-preview-btn"
                className="btn-primary"
                disabled={busy || changeCount === 0}
                onClick={handlePreview}
              >
                <Eye size={16} /> {loadingPreview ? 'Checking Impact…' : 'Preview Downstream Changes'}
              </button>
            ) : (
              <button
                type="button"
                data-testid="pr-correct-apply-btn"
                className="btn-primary"
                style={{ background: blocks.length > 0 ? '#94a3b8' : '#059669', borderColor: blocks.length > 0 ? '#94a3b8' : '#059669' }}
                disabled={busy || blocks.length > 0 || preview?.ok === false}
                onClick={handleApply}
              >
                <CheckCircle2 size={16} /> {applying ? 'Applying Correction…' : 'Confirm & Apply All Updates'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
