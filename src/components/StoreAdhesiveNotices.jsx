import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, X } from 'lucide-react';
import { supabase, isSupabaseConfigured } from '../services/supabaseClient';
import { fetchWithTruncationCheck } from '../utils/supabasePagination';
import {
  STORE_ADHESIVE_NOTICE_TYPES,
  STORE_ADHESIVE_NOTICE_ROLES,
  canSeeStoreAdhesiveNotices,
} from '../services/postLaminationConsumption';
import ModalOverlay from './ModalOverlay';

export { STORE_ADHESIVE_NOTICE_TYPES, STORE_ADHESIVE_NOTICE_ROLES, canSeeStoreAdhesiveNotices };

/**
 * Store-only & manager notifications for negative or below-reorder NCO / OH
 * adhesive stock after lamination runs. Never rendered for operators.
 */
export default function StoreAdhesiveNotices({ currentUser }) {
  const [notices, setNotices] = useState([]);
  const [open, setOpen] = useState(false);
  const [truncationWarning, setTruncationWarning] = useState('');
  const allowed = canSeeStoreAdhesiveNotices(currentUser);

  const load = useCallback(async () => {
    if (!allowed || !isSupabaseConfigured()) return;
    try {
      const { rows, warning } = await fetchWithTruncationCheck(
        (max) => supabase
          .from('erp_notifications')
          .select('id, payload, created_at')
          .order('created_at', { ascending: false })
          .order('id', { ascending: true })
          .limit(max),
        { limit: 50, label: 'adhesive notifications' }
      );
      setTruncationWarning(warning);
      const filtered = rows
        .map((row) => ({ id: row.id, createdAt: row.created_at, ...(row.payload || {}) }))
        .filter((row) => STORE_ADHESIVE_NOTICE_TYPES.includes(row.type));
      setNotices(filtered);
    } catch {
      // ignore poll failure silently
    }
  }, [allowed]);

  useEffect(() => {
    load();
    const refresh = () => { load(); };
    window.addEventListener('lamination-adhesive-alert', refresh);
    return () => window.removeEventListener('lamination-adhesive-alert', refresh);
  }, [load]);

  const markRead = async (notice) => {
    if (notice.read === true || !isSupabaseConfigured()) return;
    const payload = { ...notice, read: true };
    delete payload.createdAt;
    await supabase.from('erp_notifications').update({
      payload,
      updated_at: new Date().toISOString(),
    }).eq('id', notice.id);
    setNotices((prev) => prev.map((row) => (row.id === notice.id ? { ...row, read: true } : row)));
  };

  if (!allowed) return null;
  const unread = notices.filter((row) => row.read === false).length;
  if (notices.length === 0) return null;

  return (
    <div data-testid="store-adhesive-notices" className="sidebar-action-item">
      <button
        type="button"
        data-testid="store-adhesive-notices-toggle"
        className={`sidebar-action-icon-btn sidebar-action-revert ${unread > 0 ? 'has-unread' : ''}`}
        aria-expanded={open}
        onClick={() => setOpen(true)}
        title={`Adhesive stock alerts (${unread} unread)`}
        aria-label={`Adhesive stock alerts (${unread} unread)`}
      >
        <AlertTriangle size={17} aria-hidden="true" />
        {unread > 0 && (
          <span className="sidebar-action-badge" data-testid="store-adhesive-badge">
            {unread}
          </span>
        )}
        <span className="sidebar-action-tooltip">Adhesive Stock Alerts ({unread})</span>
      </button>

      {open && (
        <ModalOverlay
          className="modal-overlay"
          onClose={() => setOpen(false)}
          data-testid="store-adhesive-modal"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            padding: '16px',
            zIndex: 1000,
          }}
        >
          <div style={{ background: '#ffffff', borderRadius: '14px', maxWidth: '640px', width: '100%', maxHeight: '85vh', overflowY: 'auto', padding: '20px', display: 'flex', flexDirection: 'column', gap: '12px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <h3 style={{ margin: 0, fontWeight: '900', color: '#991b1b', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <AlertTriangle size={20} /> Adhesive Negative Stock &amp; Reorder Alerts
              </h3>
              <button
                type="button"
                aria-label="Close adhesive stock alerts"
                onClick={() => setOpen(false)}
                style={{ minHeight: '40px', minWidth: '40px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', cursor: 'pointer' }}
              >
                <X size={18} />
              </button>
            </div>

            {truncationWarning && (
              <div style={{ fontSize: '0.8rem', color: '#92400e', background: '#fffbeb', padding: '8px 10px', borderRadius: '8px' }}>
                {truncationWarning}
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
              {notices.map((n) => (
                <div
                  key={n.id}
                  style={{
                    padding: '12px 14px',
                    borderRadius: '10px',
                    border: n.negative ? '1.5px solid #fecaca' : '1.5px solid #fcd34d',
                    background: n.negative ? '#fef2f2' : '#fffbeb',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: '12px',
                    flexWrap: 'wrap',
                  }}
                >
                  <div>
                    <div style={{ fontWeight: '900', color: n.negative ? '#991b1b' : '#92400e', fontSize: '0.9rem' }}>
                      {n.negative ? 'NEGATIVE STOCK' : 'BELOW REORDER'} • {n.itemName || n.itemId}
                    </div>
                    <div style={{ fontSize: '0.82rem', color: '#334155', marginTop: '2px' }}>
                      Order <strong>{n.orderId}</strong> • Run <span style={{ fontFamily: 'monospace' }}>{n.runId}</span> • Posted: <strong>{n.qtyPostedKg} kg</strong> • Stock After: <strong>{n.stockAfterKg} kg</strong> (Reorder: {n.reorderLevelKg} kg)
                    </div>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      onClick={() => markRead(n)}
                      style={{ minHeight: '40px', padding: '0 12px', borderRadius: '8px', border: '1px solid #cbd5e1', background: '#ffffff', fontWeight: '700', display: 'inline-flex', alignItems: 'center', gap: '6px', cursor: 'pointer' }}
                    >
                      <CheckCircle2 size={15} /> Mark Read
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </ModalOverlay>
      )}
    </div>
  );
}
