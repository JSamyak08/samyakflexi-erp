import React, { useEffect, useState } from 'react';
import { Percent, RotateCcw, Save, ShieldAlert } from 'lucide-react';
import { fetchSystemSetting, saveSystemSetting } from '../services/supabaseDataService';
import {
  DEFAULT_WASTAGE_ALLOWANCES,
  WASTAGE_ALLOWANCES_SETTING,
  WASTAGE_ALLOWANCE_STAGES,
  canEditWastageAllowances,
  canSeeWastageAllowances,
  normalizeWastageAllowances,
  resolveStageAllowance,
  validateWastageAllowances
} from '../utils/wastageAllowances';

function toInputDraft(allowances) {
  const normalized = normalizeWastageAllowances(allowances);
  const draft = {};
  for (const stage of WASTAGE_ALLOWANCE_STAGES) {
    const row = normalized[stage.key];
    draft[stage.key] = {
      defaultPct: row.defaultPct === null || row.defaultPct === undefined ? '' : String(row.defaultPct),
      reversePct: row.reversePct === null || row.reversePct === undefined ? '' : String(row.reversePct),
      surfacePct: row.surfacePct === null || row.surfacePct === undefined ? '' : String(row.surfacePct)
    };
  }
  return draft;
}

export default function WastageAllowancesSettings({
  currentUser = null,
  allowances = DEFAULT_WASTAGE_ALLOWANCES,
  onSave
}) {
  const visible = canSeeWastageAllowances(currentUser);
  const canEdit = canEditWastageAllowances(currentUser);

  const [draft, setDraft] = useState(() => toInputDraft(allowances));
  const [saving, setSaving] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [errorMessage, setErrorMessage] = useState('');

  useEffect(() => {
    setDraft(toInputDraft(allowances));
  }, [allowances]);

  useEffect(() => {
    if (!visible) return undefined;
    let active = true;
    fetchSystemSetting(WASTAGE_ALLOWANCES_SETTING)
      .then((value) => {
        if (active && value) {
          setDraft(toInputDraft(value));
        }
      })
      .catch(() => {});
    return () => { active = false; };
  }, [visible]);

  if (!visible) {
    return (
      <div
        data-testid="wastage-allowances-hidden"
        className="glass-panel"
        style={{ padding: '24px', color: '#334155' }}
      >
        Wastage allowances are restricted to Admin, Plant Manager, and Production Manager accounts.
      </div>
    );
  }

  const updateCell = (stageKey, field, value) => {
    if (!canEdit) return;
    setErrorMessage('');
    setStatusMessage('');
    setDraft((prev) => ({
      ...prev,
      [stageKey]: {
        ...(prev[stageKey] || {}),
        [field]: value
      }
    }));
  };

  const handleResetDefaults = () => {
    if (!canEdit) return;
    setErrorMessage('');
    setStatusMessage('');
    setDraft(toInputDraft(DEFAULT_WASTAGE_ALLOWANCES));
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!canEdit || saving) return;

    const validation = validateWastageAllowances(draft);
    if (!validation.valid) {
      setErrorMessage(validation.errors[0] || 'Check the wastage allowance numbers before saving.');
      setStatusMessage('');
      return;
    }

    setSaving(true);
    setErrorMessage('');
    setStatusMessage('');
    try {
      const saved = onSave
        ? await onSave(validation.normalized)
        : (await saveSystemSetting(WASTAGE_ALLOWANCES_SETTING, validation.normalized), validation.normalized);
      setDraft(toInputDraft(saved || validation.normalized));
      setStatusMessage('Wastage allowances saved.');
    } catch (error) {
      setErrorMessage(error?.message || 'Wastage allowances were not saved.');
    } finally {
      setSaving(false);
    }
  };

  const previewNormalized = normalizeWastageAllowances(draft);

  return (
    <form
      className="glass-panel"
      data-testid="wastage-allowances-settings"
      style={{ padding: '24px', marginBottom: '24px' }}
      onSubmit={handleSubmit}
    >
      <div style={{ borderBottom: '1px solid var(--border-color)', paddingBottom: '14px', marginBottom: '18px', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', flexWrap: 'wrap', gap: '12px' }}>
        <div>
          <h3 style={{ fontSize: '1.1rem', fontWeight: '800', margin: 0, display: 'flex', alignItems: 'center', gap: '8px', color: '#0f172a' }}>
            <Percent size={19} style={{ color: 'var(--primary-brand)' }} /> Wastage allowances
          </h3>
          <p style={{ fontSize: '0.83rem', color: 'var(--text-secondary)', margin: '6px 0 0', maxWidth: '760px', lineHeight: '1.5' }}>
            Set maximum allowed wastage percentage by production stage. Leave <strong>Reverse (%)</strong> or <strong>Surface (%)</strong> blank to use the stage default. Reverse vs Surface uses each job&apos;s <strong>Printing</strong> field on Job Master.
          </p>
        </div>
        <span
          data-testid="wastage-allowances-access-badge"
          style={{
            padding: '5px 10px',
            borderRadius: '999px',
            fontSize: '0.75rem',
            fontWeight: 700,
            background: canEdit ? '#ecfdf5' : '#f1f5f9',
            color: canEdit ? '#047857' : '#475569',
            border: `1px solid ${canEdit ? '#a7f3d0' : '#cbd5e1'}`
          }}
        >
          {canEdit ? 'Admin edit access' : 'Read-only (Only Admin can edit)'}
        </span>
      </div>

      {!canEdit && (
        <div
          data-testid="wastage-allowances-readonly-banner"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: '8px',
            background: '#fffbeb',
            border: '1px solid #fde68a',
            color: '#92400e',
            borderRadius: '8px',
            padding: '10px 14px',
            marginBottom: '16px',
            fontSize: '0.82rem',
            fontWeight: 600
          }}
        >
          <ShieldAlert size={16} />
          You can view wastage allowances, but only an Admin can edit or save changes.
        </div>
      )}

      <div style={{ overflowX: 'auto', border: '1px solid #e2e8f0', borderRadius: '8px', background: '#ffffff' }}>
        <table className="data-table" style={{ margin: 0, width: '100%', minWidth: '680px', fontSize: '0.84rem' }}>
          <thead>
            <tr style={{ background: '#f8fafc' }}>
              <th style={{ padding: '10px 12px', textAlign: 'left' }}>Stage</th>
              <th style={{ padding: '10px 12px', textAlign: 'left', width: '150px' }}>Default (%) *</th>
              <th style={{ padding: '10px 12px', textAlign: 'left', width: '160px' }}>Reverse Jobs (%)</th>
              <th style={{ padding: '10px 12px', textAlign: 'left', width: '160px' }}>Surface Jobs (%)</th>
              <th style={{ padding: '10px 12px', textAlign: 'left' }}>Effective Allowance</th>
            </tr>
          </thead>
          <tbody>
            {WASTAGE_ALLOWANCE_STAGES.map((stage, index) => {
              const row = draft[stage.key] || { defaultPct: String(stage.defaultPct), reversePct: '', surfacePct: '' };
              const revEff = resolveStageAllowance(previewNormalized, stage.key, 'Reverse');
              const surfEff = resolveStageAllowance(previewNormalized, stage.key, 'Surface');
              return (
                <tr key={stage.key} style={{ borderTop: index === 0 ? 'none' : '1px solid #f1f5f9' }}>
                  <td style={{ padding: '10px 12px' }}>
                    <div style={{ fontWeight: 700, color: '#0f172a' }}>{stage.label}</div>
                    <div style={{ fontSize: '0.73rem', color: '#64748b', marginTop: '2px' }}>{stage.description}</div>
                  </td>
                  <td style={{ padding: '10px 12px' }}>
                    <input
                      type="number"
                      className="form-control"
                      data-testid={`allowance-${stage.key}-default`}
                      aria-label={`${stage.label} default allowance %`}
                      min="0"
                      max="100"
                      step="0.1"
                      required
                      disabled={!canEdit}
                      value={row.defaultPct}
                      onChange={(e) => updateCell(stage.key, 'defaultPct', e.target.value)}
                      style={{ maxWidth: '120px', fontWeight: 700 }}
                    />
                  </td>
                  <td style={{ padding: '10px 12px' }}>
                    <input
                      type="number"
                      className="form-control"
                      data-testid={`allowance-${stage.key}-reverse`}
                      aria-label={`${stage.label} reverse override %`}
                      min="0"
                      max="100"
                      step="0.1"
                      placeholder="Use default"
                      disabled={!canEdit}
                      value={row.reversePct}
                      onChange={(e) => updateCell(stage.key, 'reversePct', e.target.value)}
                      style={{ maxWidth: '130px' }}
                    />
                  </td>
                  <td style={{ padding: '10px 12px' }}>
                    <input
                      type="number"
                      className="form-control"
                      data-testid={`allowance-${stage.key}-surface`}
                      aria-label={`${stage.label} surface override %`}
                      min="0"
                      max="100"
                      step="0.1"
                      placeholder="Use default"
                      disabled={!canEdit}
                      value={row.surfacePct}
                      onChange={(e) => updateCell(stage.key, 'surfacePct', e.target.value)}
                      style={{ maxWidth: '130px' }}
                    />
                  </td>
                  <td style={{ padding: '10px 12px', fontSize: '0.78rem', color: '#334155' }}>
                    <div>
                      <strong>Reverse:</strong> {revEff?.pct ?? stage.defaultPct}%{revEff?.source === 'reverse' ? ' (override)' : ' (default)'}
                    </div>
                    <div style={{ marginTop: '2px' }}>
                      <strong>Surface:</strong> {surfEff?.pct ?? stage.defaultPct}%{surfEff?.source === 'surface' ? ' (override)' : ' (default)'}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {errorMessage && (
        <p data-testid="wastage-allowances-error" style={{ margin: '12px 0 0', fontSize: '0.82rem', fontWeight: 700, color: '#dc2626' }}>
          {errorMessage}
        </p>
      )}
      {statusMessage && (
        <p data-testid="wastage-allowances-status" style={{ margin: '12px 0 0', fontSize: '0.82rem', fontWeight: 700, color: '#047857' }}>
          {statusMessage}
        </p>
      )}

      {canEdit && (
        <div style={{ display: 'flex', gap: '10px', marginTop: '16px', flexWrap: 'wrap' }}>
          <button
            type="submit"
            className="btn-primary"
            data-testid="save-wastage-allowances"
            disabled={saving}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <Save size={15} /> {saving ? 'Saving...' : 'Save wastage allowances'}
          </button>
          <button
            type="button"
            className="btn-secondary"
            data-testid="reset-wastage-allowances"
            disabled={saving}
            onClick={handleResetDefaults}
            style={{ display: 'inline-flex', alignItems: 'center', gap: '6px' }}
          >
            <RotateCcw size={15} /> Reset defaults
          </button>
        </div>
      )}
    </form>
  );
}
