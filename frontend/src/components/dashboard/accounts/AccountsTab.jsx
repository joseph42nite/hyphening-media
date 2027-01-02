import React, { useState, useEffect, useCallback } from 'react';
import { FileText, Landmark, Scale, Settings, Mail, CheckCircle2, Circle, Users, ListChecks, BookOpen } from 'lucide-react';
import { api, muted } from './accountsShared.js';
import InvoicesPanel from './InvoicesPanel.jsx';
import MoneyInPanel from './MoneyInPanel.jsx';
import DifferencesPanel from './DifferencesPanel.jsx';
import SetupPanel from './SetupPanel.jsx';
import PeoplePanel from './PeoplePanel.jsx';
import SortPanel from './SortPanel.jsx';
import BooksPanel from './BooksPanel.jsx';
import SummaryBar from './SummaryBar.jsx';
import { Tabs } from './ui.jsx';

/**
 * Accounts: bill clients and check what they actually paid.
 * Admins only. Server side: src/routes/accounts.js,
 * src/services/accounts/*.
 */
const SECTIONS = [
  ['invoices', 'Invoices', FileText],
  ['money-in', 'Money in', Landmark],
  ['differences', 'Differences', Scale],
  ['sort', 'Sort payments', ListChecks],
  ['people', 'People we pay', Users],
  ['books', 'Balance sheet and P&L', BookOpen],
  ['setup', 'Setup', Settings],
];

/** What has to be in place before the first invoice, each with where to fix it. */
function Checklist({ overview, open }) {
  const s = overview.settings;
  const steps = [
    ['Our name, address and GSTIN', Boolean(s.supplier_name && s.supplier_tax_id), 'business'],
    ['Our bank account on invoices', overview.bank_accounts.some(a => a.on_invoice && a.is_active), 'bank'],
    ['The services we sell', overview.services.some(x => x.is_active), 'services'],
    ['Each client’s services and email', overview.clients.length > 0 && overview.clients.every(c => c.cycle_paise && c.emails.length), 'clients'],
  ];
  if (steps.every(([, done]) => done)) return null;
  return (
    <div style={{ display: 'flex', gap: '6px 18px', flexWrap: 'wrap', alignItems: 'center', padding: '10px 14px', marginBottom: '14px', border: '1px dashed var(--border-color)', borderRadius: '10px', fontSize: '0.82rem' }}>
      <strong style={{ fontSize: '0.82rem' }}>Finish setting up:</strong>
      {steps.map(([name, done, tab]) => (
        <button key={tab} onClick={() => open(tab)} style={{ all: 'unset', cursor: 'pointer', display: 'flex', gap: '5px', alignItems: 'center', color: done ? 'var(--text-muted)' : 'var(--text-primary)', textDecoration: done ? 'line-through' : 'none' }}>
          {done ? <CheckCircle2 size={14} color="#4ade80" /> : <Circle size={14} />} {name}
        </button>
      ))}
    </div>
  );
}

export default function AccountsTab({ showToast, focus }) {
  const [section, setSection] = useState(() => sessionStorage.getItem('accounts_section') || 'invoices');
  const [setupTab, setSetupTab] = useState(() => sessionStorage.getItem('accounts_setup_tab') || 'business');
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
  const openSetup = (tab) => { setSetupTab(tab); sessionStorage.setItem('accounts_setup_tab', tab); setSection('setup'); };

  const mail = overview?.mail;
  const mailText = !mail ? null : mail.problem ? `Invoices can't be emailed: ${mail.problem}` : mail.mode === 'smtp' ? `Invoices email from ${mail.from}` : mail.mode === 'outbox' ? 'Development: invoices are not emailed' : 'Email is not set up on this server';

  return (
    <div>
      <SummaryBar summary={summary} onOpenSetup={() => openSetup('clients')} onOpenPeople={() => setSection('people')} onOpenBooks={() => setSection('books')} onChanged={setSummary} showToast={showToast} />
      {overview && <Checklist overview={overview} open={openSetup} />}
      <Tabs items={SECTIONS} value={section} onChange={setSection}
        end={mailText && <span style={{ ...muted, display: 'flex', gap: '5px', alignItems: 'center', color: mail.mode === 'smtp' && !mail.problem ? 'var(--text-muted)' : '#fbbf24' }}><Mail size={13} /> {mailText}</span>} />
      {error && <div style={{ ...muted, color: '#f87171', marginBottom: '12px' }}>{error}</div>}
      {section === 'invoices' && <InvoicesPanel startClient={focus?.section === 'invoices' ? focus.client_id : null} overview={overview} showToast={showToast} onChanged={reloadSummary} />}
      {section === 'money-in' && <MoneyInPanel overview={overview} showToast={showToast} />}
      {section === 'differences' && <DifferencesPanel showToast={showToast} />}
      {section === 'people' && <PeoplePanel overview={overview} showToast={showToast} onChanged={reloadSummary} />}
      {section === 'sort' && <SortPanel showToast={showToast} onChanged={reloadSummary} />}
      {section === 'books' && <BooksPanel showToast={showToast} go={setSection} />}
      {section === 'setup' && <SetupPanel overview={overview} reload={reload} showToast={showToast} tab={setupTab} onTab={setSetupTab} />}
    </div>
  );
}
