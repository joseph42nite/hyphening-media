import React, { useState, useEffect } from 'react';
import { Download } from 'lucide-react';
import { API_BASE } from '../api.js';

/**
 * The client's own invoices from Hyphening, in their portal (never drafts).
 * Server side: GET /api/portal/:token/invoices and …/invoices/:id/pdf.
 *
 * Overdue is a quiet line, not an alarm: the relationship outlives the invoice.
 */

export function usePortalInvoices(token, ready = true) {
  const [data, setData] = useState(null);
  useEffect(() => {
    if (!ready) return undefined;
    let live = true;
    fetch(`${API_BASE}/api/portal/${token}/invoices`, { credentials: 'include', cache: 'no-store' })
      .then(r => (r.ok ? r.json() : null)).then(d => { if (live) setData(d); }).catch(() => {});
    return () => { live = false; };
  }, [token, ready]);
  return data;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (d) => { if (!d) return ''; const [y, m, dd] = String(d).slice(0, 10).split('-').map(Number); return `${dd} ${MONTHS[m - 1]} ${y}`; };
const STATUS = { sent: 'Due', partially_paid: 'Part paid', paid: 'Paid', void: 'Cancelled' };

/** One short line under the tabs while something is unpaid. Click: the Invoices tab. */
export function InvoiceNotice({ notice, onOpen }) {
  if (!notice) return null;
  const more = notice.count > 1 ? ` (${notice.count} invoices open)` : '';
  return (
    <button onClick={onOpen} style={{
      all: 'unset', cursor: 'pointer', display: 'block', margin: '0 0 16px', padding: '8px 14px', borderRadius: '10px',
      fontSize: '0.85rem', color: 'var(--text-secondary)', background: 'rgba(245, 158, 11, 0.06)', border: '1px solid rgba(245, 158, 11, 0.25)',
    }}>
      {notice.state === 'overdue'
        ? <>Invoice {notice.invoice_no} for {notice.balance_text} was due on {day(notice.due_on)}{more}. View invoices →</>
        : <>Invoice {notice.invoice_no} for {notice.balance_text} is due on {day(notice.due_on)}{more}. View invoices →</>}
    </button>
  );
}

export default function PortalInvoices({ token, data }) {
  if (!data) return <div className="glass" style={{ padding: '24px' }}>Loading invoices…</div>;
  if (!data.invoices.length) return <div className="glass" style={{ padding: '24px', color: 'var(--text-muted)' }}>No invoices yet.</div>;
  return (
    <div className="glass" style={{ padding: '20px', overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.9rem' }}>
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--text-muted)', fontSize: '0.75rem', textTransform: 'uppercase' }}>
            <th style={{ padding: '8px' }}>Invoice</th><th style={{ padding: '8px' }}>For</th><th style={{ padding: '8px' }}>Date</th>
            <th style={{ padding: '8px', textAlign: 'right' }}>Total</th><th style={{ padding: '8px' }}>Status</th><th style={{ padding: '8px' }} />
          </tr>
        </thead>
        <tbody>
          {data.invoices.map(inv => (
            <tr key={inv.id} style={{ borderTop: '1px solid var(--border-subtle)' }}>
              <td style={{ padding: '10px 8px', fontWeight: 700, whiteSpace: 'nowrap' }}>{inv.invoice_no}</td>
              <td style={{ padding: '10px 8px' }}>{inv.description}</td>
              <td style={{ padding: '10px 8px', whiteSpace: 'nowrap' }}>{day(inv.issued_on)}</td>
              <td style={{ padding: '10px 8px', textAlign: 'right', whiteSpace: 'nowrap' }}>{inv.total_text}</td>
              <td style={{ padding: '10px 8px', fontSize: '0.85rem' }}>
                {inv.status === 'paid' ? `Paid ${day(inv.paid_at)}`
                  : inv.status === 'void' ? STATUS.void
                    : inv.overdue ? <span style={{ color: '#fbbf24' }}>{inv.balance_text} was due {day(inv.due_on)}</span>
                      : `${STATUS[inv.status]}${inv.status === 'partially_paid' ? `: ${inv.balance_text} left` : ''} by ${day(inv.due_on)}`}
              </td>
              <td style={{ padding: '10px 8px' }}>
                {inv.status !== 'void' && (
                  <a href={`${API_BASE}/api/portal/${token}/invoices/${inv.id}/pdf`} className="btn btn-secondary" style={{ padding: '6px 10px', fontSize: '0.8rem' }}>
                    <Download size={13} /> PDF
                  </a>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
