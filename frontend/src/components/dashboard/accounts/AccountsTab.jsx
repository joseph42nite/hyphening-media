import React, { useState, useEffect, useCallback } from 'react';
import { FileText, Landmark, Scale, Settings } from 'lucide-react';
import { api, muted } from './accountsShared.js';
import InvoicesPanel from './InvoicesPanel.jsx';
import MoneyInPanel from './MoneyInPanel.jsx';
import DifferencesPanel from './DifferencesPanel.jsx';
import SetupPanel from './SetupPanel.jsx';
import SummaryBar from './SummaryBar.jsx';

/**
 * Accounts: bill clients and check what they actually paid.
 * Admins only. Server side: src/routes/accounts.js,
 * src/services/accounts/*.
 */
const SECTIONS = [
  ['invoices', 'Invoices', FileText],
  ['money-in', 'Money in', Landmark],
  ['differences', 'Differences', Scale],
  ['setup', 'Setup', Settings],
];

export default function AccountsTab({ showToast }) {
  const [section, setSection] = useState(() => sessionStorage.getItem('accounts_section') || 'invoices');
  const [overview, setOverview] = useState(null);
  const [summary, setSummary] = useState(null);
  const [error, setError] = useState(null);

  const reloadSummary = useCallback(async () => {
    try { setSummary(await api('/summary')); }
    catch (e) { setError(e.message); }
  }, []);
  const reload = useCallback(async () => {
    try { setOverview(await api('/overview')); setError(null); }
    catch (e) { setError(e.message); }
    reloadSummary();
  }, [reloadSummary]);
  useEffect(() => { reload(); }, [reload]);
  useEffect(() => { sessionStorage.setItem('accounts_section', section); }, [section]);

  const s = overview?.settings;
  const setupMissing = overview && (!s?.supplier_name || overview.bank_accounts.length === 0);

  return (
    <div>
      <SummaryBar summary={summary} onOpenSetup={() => setSection('setup')} onChanged={setSummary} showToast={showToast} />
      <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '16px', alignItems: 'center' }}>
        {SECTIONS.map(([key, name, Icon]) => (
          <button key={key} className={`btn ${section === key ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setSection(key)}>
            <Icon size={15} /> {name}
          </button>
        ))}
        {overview && (
          <span style={{ ...muted, marginLeft: 'auto' }}>
            Mail: {overview.mail.mode === 'smtp' ? `from ${overview.mail.from}` : overview.mail.mode === 'outbox' ? 'development outbox (nothing is emailed)' : 'not set up on this server'}
          </span>
        )}
      </div>
      {error && <div style={{ ...muted, color: '#f87171', marginBottom: '12px' }}>{error}</div>}
      {setupMissing && section !== 'setup' && (
        <div style={{ ...muted, marginBottom: '12px' }}>
          Before the first invoice: {!s?.supplier_name && 'fill in our details'}{!s?.supplier_name && overview.bank_accounts.length === 0 && ' and '}
          {overview.bank_accounts.length === 0 && 'add our bank account'} in <button onClick={() => setSection('setup')} style={{ all: 'unset', cursor: 'pointer', textDecoration: 'underline' }}>Setup</button>.
        </div>
      )}
      {section === 'invoices' && <InvoicesPanel overview={overview} showToast={showToast} onChanged={reloadSummary} />}
      {section === 'money-in' && <MoneyInPanel overview={overview} showToast={showToast} />}
      {section === 'differences' && <DifferencesPanel showToast={showToast} />}
      {section === 'setup' && <SetupPanel overview={overview} reload={reload} showToast={showToast} />}
    </div>
  );
}
