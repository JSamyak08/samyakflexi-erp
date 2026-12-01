import React from 'react';
import { ArrowLeft, Printer } from 'lucide-react';
import { loadLetterhead } from '../services/companyProfile';
import CompanyProfileNotice from './CompanyProfileNotice';
import { formatINR } from '../utils/pdfHelpers';
import { PDF_DOCUMENT_TITLES, pdfFileBase, printWithPdfName } from '../utils/pdfFileName';
import { formatPlantDateTime } from '../utils/dbDates';
import { printablePersonName } from '../utils/recordedPerson';
import { getAuthorisedSignature, getCompanyLogo } from '../services/settingsService';
import QRCode2D from './QRCode2D';

const ACTION_BADGES = {
  removed: { label: 'Removed (Made 0)', bg: '#fee2e2', color: '#991b1b', border: '#fca5a5' },
  deducted: { label: 'Deducted', bg: '#fef3c7', color: '#92400e', border: '#fde68a' },
  added_qty: { label: 'Added Qty', bg: '#dcfce7', color: '#166534', border: '#86efac' },
  new_barcode: { label: 'New Barcode Added', bg: '#dbeafe', color: '#1e40af', border: '#93c5fd' }
};

function signedKg(value) {
  const num = Number(value) || 0;
  if (num > 0) return `+${num.toFixed(2)} kg`;
  if (num < 0) return `-${Math.abs(num).toFixed(2)} kg`;
  return '0.00 kg';
}

export default function ReconciliationSummaryPDF({ record, onClose }) {
  const letterhead = loadLetterhead();

  if (!record) return null;
  if (letterhead.error) return <CompanyProfileNotice message={letterhead.error} onClose={onClose} />;

  const COMPANY_DETAILS = letterhead.company;
  const signatureImage = getAuthorisedSignature();
  const logoImage = getCompanyLogo();

  const refNo = record.reconciliationNo || record.id || 'REC-SUMMARY';
  const committedAt = record.committedAt || record.date || new Date().toISOString();
  const committedBy = printablePersonName(record.committedBy) || record.committedBy || 'Store User';
  const committedRole = record.committedByRole || '';
  const summary = record.summary || {};
  const changes = Array.isArray(record.changes) ? record.changes : [];

  const fileBase = pdfFileBase({
    title: PDF_DOCUMENT_TITLES.reconciliationSummary || 'Physical Stock Reconciliation Summary',
    number: refNo
  });

  const netVarianceKg = Number(summary.netVarianceKg ?? ((summary.totalAddedKg || 0) - (summary.totalDeductedKg || 0)));
  const netValuationDelta = Number(summary.netValuationDelta ?? ((summary.totalAfterValuation || 0) - (summary.totalBeforeValuation || 0)));

  return (
    <div className="pdf-modal-overlay" data-testid="reconciliation-summary-pdf">
      <div className="pdf-modal-toolbar no-print">
        <button type="button" className="btn-secondary" onClick={onClose}>
          <ArrowLeft size={16} /> Back to Inventory
        </button>
        <button type="button" className="btn-primary" onClick={() => printWithPdfName(fileBase)}>
          <Printer size={16} /> Print / Download Summary PDF
        </button>
      </div>

      <div className="pdf-paper-container">
        <div className="printable-document" data-pdf-file-name={fileBase}>
          {/* Letterhead Header */}
          <div className="letterhead-header">
            <div className="letterhead-brand">
              <img
                src={logoImage}
                alt={`${COMPANY_DETAILS.name} Logo`}
                className="samyak-logo-img"
                style={{ height: '36px', maxWidth: '188px', objectFit: 'contain' }}
              />
              <p className="letterhead-company-sub" style={{ marginTop: '2px', fontSize: '8.5px', fontWeight: '800', color: '#374151' }}>
                {COMPANY_DETAILS.tagline}
              </p>
              <p style={{ margin: '2px 0 0', fontSize: '8px', color: '#4b5563' }}>
                {COMPANY_DETAILS.address}
              </p>
            </div>

            <div className="letterhead-doc-title" style={{ display: 'flex', alignItems: 'center', gap: '14px', justifyContent: 'flex-end' }}>
              <div style={{ textAlign: 'right' }}>
                <h2 style={{ fontSize: '15px', marginBottom: '2px' }}>Physical Stock Reconciliation Summary</h2>
                <div className="doc-ref-no" style={{ fontWeight: '800', fontSize: '12px', color: '#1e3a8a' }}>
                  {refNo}
                </div>
                <div style={{ fontSize: '8.5px', color: '#475569', marginTop: '2px' }}>
                  Committed: <strong>{formatPlantDateTime(committedAt)}</strong>
                </div>
              </div>
              <div style={{ background: '#ffffff', padding: '2px', border: '1px solid #e2e8f0', borderRadius: '4px' }}>
                <QRCode2D value={refNo} size={48} showLabel={false} margin={0} />
              </div>
            </div>
          </div>

          {/* Audit Metadata Strip */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: '8px',
              background: '#f8fafc',
              border: '1px solid #cbd5e1',
              borderRadius: '6px',
              padding: '8px 10px',
              marginTop: '10px',
              marginBottom: '10px',
              fontSize: '8.5pt'
            }}
          >
            <div>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#64748b', fontWeight: '700' }}>Reconciliation Ref</div>
              <div style={{ fontWeight: '800', color: '#0f172a' }}>{refNo}</div>
            </div>
            <div>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#64748b', fontWeight: '700' }}>Committed Date & Time</div>
              <div style={{ fontWeight: '700', color: '#0f172a' }}>{formatPlantDateTime(committedAt)}</div>
            </div>
            <div>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#64748b', fontWeight: '700' }}>Committed By</div>
              <div style={{ fontWeight: '800', color: '#0f172a' }}>
                {committedBy}{committedRole ? ` (${committedRole})` : ''}
              </div>
            </div>
            <div>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#64748b', fontWeight: '700' }}>Scope & Changed Barcodes</div>
              <div style={{ fontWeight: '700', color: '#0f172a' }}>
                {changes.length} changed / {summary.totalRollsAudited ?? changes.length} audited
              </div>
            </div>
          </div>

          {/* Valuation & Quantity Impact Summary Cards */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, 1fr)',
              gap: '8px',
              marginBottom: '12px',
              fontSize: '8.5pt'
            }}
          >
            <div style={{ border: '1px solid #fecaca', background: '#fef2f2', borderRadius: '6px', padding: '7px 9px' }}>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#991b1b', fontWeight: '700' }}>Deducted / Made 0</div>
              <div style={{ fontSize: '10pt', fontWeight: '800', color: '#b91c1c' }}>
                -{Number(summary.totalDeductedKg || 0).toFixed(2)} kg
              </div>
              <div style={{ fontSize: '7.5pt', color: '#7f1d1d' }}>
                {summary.deductedCount || 0} barcode(s) ({summary.removedCount || 0} removed to 0)
              </div>
            </div>

            <div style={{ border: '1px solid #bbf7d0', background: '#f0fdf4', borderRadius: '6px', padding: '7px 9px' }}>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#166534', fontWeight: '700' }}>Added / New Barcodes</div>
              <div style={{ fontSize: '10pt', fontWeight: '800', color: '#15803d' }}>
                +{Number(summary.totalAddedKg || 0).toFixed(2)} kg
              </div>
              <div style={{ fontSize: '7.5pt', color: '#14532d' }}>
                {summary.addedCount || 0} barcode(s) ({summary.newBarcodesCount || 0} new)
              </div>
            </div>

            <div style={{ border: '1px solid #cbd5e1', background: '#f8fafc', borderRadius: '6px', padding: '7px 9px' }}>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#475569', fontWeight: '700' }}>Net Weight Impact</div>
              <div style={{ fontSize: '10pt', fontWeight: '800', color: netVarianceKg >= 0 ? '#0369a1' : '#b91c1c' }}>
                {signedKg(netVarianceKg)}
              </div>
              <div style={{ fontSize: '7.5pt', color: '#475569' }}>
                Changed rolls: {Number(summary.totalBeforeKg || 0).toFixed(2)} → {Number(summary.totalAfterKg || 0).toFixed(2)} kg
              </div>
            </div>

            <div style={{ border: '1px solid #bfdbfe', background: '#eff6ff', borderRadius: '6px', padding: '7px 9px' }}>
              <div style={{ fontSize: '7pt', textTransform: 'uppercase', color: '#1e40af', fontWeight: '700' }}>Inventory Purchase Valuation</div>
              <div style={{ fontSize: '10pt', fontWeight: '800', color: '#1d4ed8' }}>
                {netValuationDelta >= 0 ? '+' : '-'}₹ {formatINR(Math.abs(netValuationDelta))}
              </div>
              <div style={{ fontSize: '7.5pt', color: '#1e3a8a' }}>
                ₹ {formatINR(summary.totalBeforeValuation || 0)} → ₹ {formatINR(summary.totalAfterValuation || 0)}
              </div>
            </div>
          </div>

          {record.notes && (
            <div style={{ fontSize: '8.5pt', color: '#334155', marginBottom: '10px', padding: '6px 10px', background: '#fffbeb', border: '1px solid #fde68a', borderRadius: '5px' }}>
              <strong>Audit Remarks:</strong> {record.notes}
            </div>
          )}

          {/* Per-Barcode Change Details Table */}
          <table className="invoice-table" style={{ width: '100%', fontSize: '8pt', borderCollapse: 'collapse' }}>
            <thead>
              <tr style={{ background: '#0f172a', color: '#ffffff' }}>
                <th style={{ width: '24px', textAlign: 'center' }}>#</th>
                <th style={{ width: '132px' }}>Roll Barcode</th>
                <th style={{ width: '92px' }}>Action</th>
                <th>Individual Film Details</th>
                <th style={{ width: '64px', textAlign: 'right' }}>Before (Kg)</th>
                <th style={{ width: '64px', textAlign: 'right' }}>After (Kg)</th>
                <th style={{ width: '68px', textAlign: 'right' }}>Variance</th>
                <th style={{ width: '148px' }}>Rate &amp; Purchase Details</th>
                <th style={{ width: '82px', textAlign: 'right' }}>Value Impact</th>
              </tr>
            </thead>
            <tbody>
              {changes.length === 0 ? (
                <tr>
                  <td colSpan="9" style={{ textAlign: 'center', padding: '16px', color: '#64748b' }}>
                    No barcode quantity changes recorded.
                  </td>
                </tr>
              ) : (
                changes.map((c, idx) => {
                  const badge = ACTION_BADGES[c.action] || ACTION_BADGES.deducted;
                  const delta = Number(c.deltaQtyKg) || 0;
                  const valDelta = Number(c.valuationDelta) || 0;
                  return (
                    <tr key={`${c.barcode}-${idx}`}>
                      <td style={{ textAlign: 'center' }}>{idx + 1}</td>
                      <td>
                        <div style={{ fontWeight: '800', fontFamily: 'monospace', color: '#0f172a' }}>{c.barcode}</div>
                        {c.isBalanceRoll && (
                          <div style={{ fontSize: '6.8pt', color: '#0369a1', fontWeight: '700' }}>
                            BAL ROLL{c.originalBarcode ? ` (Orig: ${c.originalBarcode})` : ''}
                          </div>
                        )}
                      </td>
                      <td>
                        <span
                          style={{
                            display: 'inline-block',
                            padding: '1px 5px',
                            borderRadius: '4px',
                            fontSize: '7pt',
                            fontWeight: '700',
                            background: badge.bg,
                            color: badge.color,
                            border: `1px solid ${badge.border}`
                          }}
                        >
                          {badge.label}
                        </span>
                      </td>
                      <td>
                        <div style={{ fontWeight: '700', color: '#0f172a' }}>
                          {c.itemName || `${c.filmType || 'Film'}`}
                        </div>
                        <div style={{ fontSize: '7pt', color: '#475569' }}>
                          {c.filmType || 'Film'} · {c.micron || '—'}µ × {c.widthMm || '—'}mm
                          {c.batchNo ? ` · Batch: ${c.batchNo}` : ''}
                          {c.locationBay ? ` · Bay: ${c.locationBay}` : ''}
                        </div>
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '600' }}>{Number(c.beforeQtyKg || 0).toFixed(2)}</td>
                      <td style={{ textAlign: 'right', fontWeight: '800' }}>{Number(c.afterQtyKg || 0).toFixed(2)}</td>
                      <td style={{ textAlign: 'right', fontWeight: '800', color: delta >= 0 ? '#15803d' : '#b91c1c' }}>
                        {signedKg(delta)}
                      </td>
                      <td>
                        <div style={{ fontWeight: '700' }}>
                          {(c.ratePendingEntry || (delta > 0 && !(Number(c.ratePerKg) > 0)))
                            ? 'Rate pending'
                            : (Number(c.ratePerKg) > 0 ? `₹ ${Number(c.ratePerKg).toFixed(2)}/kg` : '₹ 0.00/kg')}
                        </div>
                        {(c.vendorName || c.invoiceNo) && (
                          <div style={{ fontSize: '6.8pt', color: '#475569' }}>
                            {c.vendorName || '—'}{c.invoiceNo ? ` · Inv: ${c.invoiceNo}` : ''}
                          </div>
                        )}
                      </td>
                      <td style={{ textAlign: 'right', fontWeight: '700', color: valDelta >= 0 ? '#15803d' : '#b91c1c' }}>
                        {valDelta >= 0 ? '+' : '-'}₹ {formatINR(Math.abs(valDelta))}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>

          {/* Signatory Footer */}
          <div className="letterhead-signatory-block pdf-signature-block" style={{ marginTop: '18px' }}>
            <div style={{ fontWeight: 'bold' }}>For {COMPANY_DETAILS.name}</div>
            <div className="pdf-sign-slot">
              {signatureImage ? (
                <img src={signatureImage} alt="Authorised Signature" style={{ maxHeight: '38px', maxWidth: '156px', objectFit: 'contain' }} />
              ) : (
                <span style={{ fontStyle: 'italic', fontFamily: 'serif', fontSize: '18px', fontWeight: 'bold' }}>Sy</span>
              )}
            </div>
            <div className="pdf-sign-role">Store / Plant Authorised Signatory</div>
          </div>
        </div>
      </div>
    </div>
  );
}
