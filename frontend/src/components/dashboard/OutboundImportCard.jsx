import React, { useState, useEffect } from 'react';
import { Upload, Plus, Trash2 } from 'lucide-react';
import { api, card, muted, label } from './blogMonitorShared.js';

/**
 * Part of the Outbound tab: load contacts from a spreadsheet (CSV from Excel
 * or Google Sheets) with one sequence template. Check shows what would happen
 * without storing anything; Import adds them as leads waiting for approval,
 * like "Find prospects" leads. Emails whose domain has no mail server are
 * skipped. Server side: src/services/outboundImport.js.
 */
const btn = { padding: '4px 10px', fontSize: '0.78rem', display: 'inline-flex', alignItems: 'center', gap: '4px' };
const input = { width: '100%', padding: '6px 8px', fontSize: '0.8rem', borderRadius: '6px', border: '1px solid var(--border-color)', background: 'var(--bg-primary, transparent)', color: 'inherit', boxSizing: 'border-box' };
const EMPTY_STEP = (day) => ({ day, subject: '', body: '' });

export default function OutboundImportCard({ base, isAdmin, showToast, onChange }) {
  const [open, setOpen] = useState(false);
  const [csv, setCsv] = useState('');
  const [fileName, setFileName] = useState('');
  const [steps, setSteps] = useState([EMPTY_STEP(0)]);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(null);

  useEffect(() => {
    if (!open) return;
    api(`${base}/outbound/settings`).then((d) => {
      const t = d?.settings?.sequence_template;
      if (Array.isArray(t) && t.length) setSteps(t.map((s) => ({ day: s.day, subject: s.subject || '', body: s.body || '' })));
    }).catch(() => { /* the template is only a starting point */ });
  }, [open, base]);

  if (!isAdmin) return null;

  const readFile = (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    if (!/\.csv$/i.test(f.name)) { showToast('Save the sheet as CSV first (File → Download → CSV, or Save As → CSV)', 'error'); return; }
    const r = new FileReader();
    r.onload = () => { setCsv(String(r.result || '')); setFileName(f.name); setResult(null); };
    r.readAsText(f);
  };
  const setStep = (i, k, v) => { setSteps(steps.map((s, j) => (j === i ? { ...s, [k]: k === 'day' ? v.replace(/\D/g, '') : v } : s))); setResult(null); };

  const run = async (preview) => {
    if (!preview && !window.confirm('Import these contacts as leads waiting for approval? Nothing is sent until each lead is approved.')) return;
    setBusy(preview ? 'check' : 'import');
    try {
      const d = await api(`${base}/outbound/import`, { method: 'POST', body: JSON.stringify({ csv, sequence: steps, preview }) });
      setResult(d);
      if (!preview) { showToast(`${d.added} lead(s) added to approve`, 'success'); onChange?.(); }
    } catch (err) { showToast(err.message, 'error'); } finally { setBusy(null); }
  };

  return (
    <div style={{ ...card, marginBottom: '20px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '10px' }}>
        <div style={label}>Import contacts from a spreadsheet</div>
        <button className="btn btn-secondary" style={btn} onClick={() => setOpen(!open)}>{open ? 'Close' : <><Upload size={12} /> Import a sheet</>}</button>
      </div>
      {open && (
        <div style={{ marginTop: '10px' }}>
          <p style={{ ...muted, margin: '0 0 8px' }}>
            A CSV with a header row. Needs <b>company</b> and <b>email</b>; also reads name (or first and last name), title or role, phone, city, country, LinkedIn and website.
            One contact per company is kept. Emails whose domain has no mail server are skipped.
          </p>
          <input type="file" accept=".csv,text/csv" onChange={readFile} style={{ fontSize: '0.8rem', marginBottom: '6px' }} />
          {fileName && <span style={{ ...muted, marginLeft: '6px' }}>{fileName}</span>}

          <div style={{ ...label, margin: '12px 0 4px' }}>Sequence</div>
          <p style={{ ...muted, margin: '0 0 8px' }}>
            Placeholders: <code>{'{{first_name}}'}</code> <code>{'{{name}}'}</code> <code>{'{{company}}'}</code> <code>{'{{city}}'}</code>. A follow-up with no subject goes as a reply in the same thread. A contact missing a value the template uses is skipped. Don't sign the emails: the sender's name and role are added below each one.
          </p>
          {steps.map((s, i) => (
            <div key={i} style={{ border: '1px solid var(--border-color)', borderRadius: '8px', padding: '8px', marginBottom: '8px' }}>
              <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px' }}>
                <strong style={{ fontSize: '0.8rem' }}>Email {i + 1}</strong>
                {i > 0 && <><span style={muted}>day</span><input style={{ ...input, width: '60px' }} value={s.day} onChange={(e) => setStep(i, 'day', e.target.value)} /></>}
                {i > 0 && <button className="btn btn-secondary" style={{ ...btn, marginLeft: 'auto' }} title="Remove this email" onClick={() => { setSteps(steps.filter((_, j) => j !== i)); setResult(null); }}><Trash2 size={12} /></button>}
              </div>
              <input style={{ ...input, marginBottom: '6px' }} placeholder={i === 0 ? 'Subject' : 'Subject (empty = reply in the same thread)'} value={s.subject} onChange={(e) => setStep(i, 'subject', e.target.value)} />
              <textarea style={{ ...input, minHeight: '90px', fontFamily: 'inherit' }} placeholder="Body" value={s.body} onChange={(e) => setStep(i, 'body', e.target.value)} />
            </div>
          ))}
          {steps.length < 6 && <button className="btn btn-secondary" style={btn} onClick={() => setSteps([...steps, EMPTY_STEP((Number(steps[steps.length - 1]?.day) || 0) + 4)])}><Plus size={12} /> Add a follow-up</button>}

          <div style={{ display: 'flex', gap: '6px', marginTop: '12px' }}>
            <button className="btn btn-secondary" style={btn} disabled={!csv || !!busy} onClick={() => run(true)}>{busy === 'check' ? 'Checking mail servers…' : 'Check'}</button>
            <button className="btn btn-primary" style={btn} disabled={!csv || !!busy || !result?.preview} title={result?.preview ? '' : 'Check first'} onClick={() => run(false)}>{busy === 'import' ? 'Importing…' : `Import${result?.preview ? ` ${result.ready}` : ''}`}</button>
          </div>

          {result && (
            <div style={{ marginTop: '10px', fontSize: '0.8rem' }}>
              <div>
                {result.preview
                  ? <>{result.contacts} contact(s) in the sheet: <b>{result.ready}</b> ready to import, {result.skipped.length} skipped.</>
                  : <>Imported <b>{result.added}</b> lead(s) to approve; {result.skipped.length} skipped.</>}
                {result.risky > 0 && <> {result.risky} could not be checked (marked risky).</>}
              </div>
              {result.preview && result.sample && (
                <details style={{ marginTop: '6px' }}>
                  <summary style={{ cursor: 'pointer' }}>First email to {result.sample.contact_name || result.sample.contact_email} at {result.sample.company}</summary>
                  <pre style={{ whiteSpace: 'pre-wrap', fontSize: '0.78rem', margin: '6px 0 0' }}>{`Subject: ${result.sample.sequence[0].subject}\n\n${result.sample.sequence[0].body}`}</pre>
                </details>
              )}
              {result.skipped.length > 0 && (
                <ul style={{ margin: '6px 0 0', paddingLeft: '18px', maxHeight: '180px', overflowY: 'auto' }}>
                  {result.skipped.map((s, i) => <li key={i}>{s.lead} <span style={muted}>· {s.reason}</span></li>)}
                </ul>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
