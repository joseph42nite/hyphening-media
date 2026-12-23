import React, { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, CheckCircle2, Circle, Download, Info } from 'lucide-react';
import { api, put, download, muted, label, input, smallBtn, inr, day, paiseToInput, todayISO } from './accountsShared.js';
import { Field, FieldGrid, Section, Tabs } from './ui.jsx';

/**
 * Accounts → Balance sheet and P&L: both statements with what is still missing
 * from them, the month-end list, and the opening balances they start from.
 * Server side: src/services/accounts/books.js.
 */
const GREEN = '#4ade80';
const AMBER = '#fbbf24';
const pad = (n) => String(n).padStart(2, '0');
const lastDay = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
/** The last month that is over, 'YYYY-MM'. */
const lastMonth = () => { const [y, m] = todayISO().split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`; };
const lastMonthEnd = () => { const [y, m] = lastMonth().split('-').map(Number); return lastDay(y, m); };
const monthName = (m) => new Date(`${m}-01T00:00:00Z`).toLocaleString('en-IN', { month: 'short', year: '2-digit', timeZone: 'UTC' });
const GO = { sort: 'Sort payments', 'money-in': 'Open Money in', people: 'Open People we pay', invoices: 'Open Invoices', opening: 'Type them' };

/** Loads `path` again whenever it changes; the last good answer stays until the next arrives. */
function useBooks(path, showToast) {
  const [state, setState] = useState({ data: null, error: null });
  const load = useCallback(async () => {
    try { setState({ data: await api(path), error: null }); }
    catch (e) { setState(s => ({ ...s, error: e.message })); showToast?.(e.message, 'error'); }
  }, [path, showToast]);
  useEffect(() => { load(); }, [load]);
  return [state.data, (data) => setState({ data, error: null }), state.error];
}

function GoLink({ to, onGo }) {
  if (!GO[to]) return null;
  return <button onClick={() => onGo(to)} style={{ all: 'unset', cursor: 'pointer', textDecoration: 'underline', whiteSpace: 'nowrap', fontSize: '0.82rem' }}>{GO[to]}</button>;
}

/** What is still missing, each with where to fix it, then notes for the CA. */
function Checks({ checks, onGo }) {
  const missing = checks.filter(c => !c.note);
  const notes = checks.filter(c => c.note);
  return (
    <>
      {missing.length > 0 && (
        <Section title="Not complete yet" intro="Do not file from this until these are done." style={{ borderColor: 'rgba(251, 191, 36, 0.45)' }}>
          {missing.map((c, i) => (
            <div key={i} style={{ display: 'flex', gap: '10px', alignItems: 'baseline', padding: '7px 0', borderTop: i ? '1px solid var(--border-subtle)' : 'none', fontSize: '0.86rem' }}>
              <AlertTriangle size={14} color={AMBER} style={{ flex: '0 0 auto', position: 'relative', top: '2px' }} />
              <span style={{ flex: 1, minWidth: 0 }}>{c.text}</span>
              <GoLink to={c.go} onGo={onGo} />
            </div>
          ))}
        </Section>
      )}
      {notes.map((c, i) => <p key={i} style={{ ...muted, display: 'flex', gap: '6px', margin: '0 0 6px' }}><Info size={13} style={{ flex: '0 0 auto', marginTop: '2px' }} /> {c.text}</p>)}
    </>
  );
}

function Files({ what, query, showToast, extra }) {
  const get = (path) => download(`/api/accounts/books/export/${path}`).catch(e => showToast?.(e.message, 'error'));
  return (
    <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', justifyContent: 'flex-end' }}>
      <button className="btn btn-secondary" style={smallBtn} onClick={() => get(`${what}?format=pdf&${query}`)}><Download size={13} /> PDF</button>
      <button className="btn btn-secondary" style={smallBtn} onClick={() => get(`${what}?format=csv&${query}`)}><Download size={13} /> Spreadsheet</button>
      {extra && <button className="btn btn-secondary" style={smallBtn} onClick={() => get(`transactions?format=csv&${query}`)}><Download size={13} /> All payments</button>}
    </div>
  );
}

function Lines({ title, rows, total, totalName }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ ...label, color: 'var(--text-muted)', paddingBottom: '8px' }}>{title}</div>
      {rows.length === 0 && <div style={{ ...muted, padding: '8px 0', borderTop: '1px solid var(--border-subtle)' }}>Nothing recorded</div>}
      {rows.map(r => (
        <div key={r.key} style={{ display: 'flex', gap: '14px', justifyContent: 'space-between', padding: '8px 0', borderTop: '1px solid var(--border-subtle)', fontSize: '0.88rem', color: r.suspense ? AMBER : undefined }}>
          <span style={{ minWidth: 0 }}>{r.name}</span><span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{inr(r.paise)}</span>
        </div>
      ))}
      <div style={{ display: 'flex', gap: '14px', justifyContent: 'space-between', padding: '10px 0', borderTop: '1px solid var(--border-color)', fontWeight: 800 }}>
        <span>{totalName}</span><span style={{ fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' }}>{inr(total)}</span>
      </div>
    </div>
  );
}

function BalanceSheet({ showToast, onGo }) {
  const [date, setDate] = useState(lastMonthEnd);
  const [b, , error] = useBooks(`/books/balance-sheet?date=${date}`, showToast);
  return (
    <>
      <Section title={b ? `Balance sheet on ${day(b.as_of)}` : 'Balance sheet'} intro="What we own, what we owe, and the partners’ share. Amber lines are not explained yet."
        action={<Files what="balance-sheet" query={`date=${date}`} showToast={showToast} />}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginBottom: '18px' }}>
          <span style={muted}>On</span>
          <input type="date" aria-label="Balance sheet date" style={{ ...input, width: 'auto' }} value={date} max={todayISO()} onChange={e => e.target.value && setDate(e.target.value)} />
          {error && <span style={{ ...muted, color: '#f87171' }}>{error}</span>}
        </div>
        {!b ? !error && <span style={muted}>Loading…</span> : (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '24px 40px' }}>
            <Lines title="What we own" rows={b.assets} total={b.assets_paise} totalName="Total" />
            <div>
              <Lines title="What we owe" rows={b.liabilities} total={b.liabilities_paise} totalName="Total owed" />
              <div style={{ height: '14px' }} />
              <Lines title="Partners" rows={b.capital} total={b.capital_paise} totalName="Partners’ share" />
              {b.difference_paise !== 0 && <div style={{ display: 'flex', justifyContent: 'space-between', gap: '14px', padding: '8px 0', color: AMBER, fontSize: '0.88rem' }}><span>Difference in the opening balances</span><span style={{ whiteSpace: 'nowrap' }}>{inr(b.difference_paise)}</span></div>}
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: '14px', padding: '10px 0', borderTop: '1px solid var(--border-color)', fontWeight: 800 }}>
                <span>Total</span><span style={{ whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' }}>{inr(b.liabilities_paise + b.capital_paise + b.difference_paise)}</span>
              </div>
            </div>
          </div>
        )}
      </Section>
      {b && <Checks checks={b.checks} onGo={onGo} />}
    </>
  );
}

function ProfitLoss({ showToast, onGo }) {
  const now = todayISO();
  const thisFy = Number(now.slice(5, 7)) >= 4 ? Number(now.slice(0, 4)) : Number(now.slice(0, 4)) - 1;
  const [fy, setFy] = useState(thisFy);
  const end = `${fy + 1}-03-31`;
  const query = `from=${fy}-04-01&to=${end < now ? end : now}`;
  const [p, , error] = useBooks(`/books/profit-loss?${query}`, showToast);
  const cell = { padding: '7px 10px', textAlign: 'right', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' };
  const first = { padding: '7px 10px 7px 0', textAlign: 'left', position: 'sticky', left: 0, background: 'var(--bg-card)', minWidth: '180px' };
  // Whole rupees per month keep the table readable; the total has the paise.
  const whole = (paise) => (paise ? inr(Math.round(paise / 100) * 100).replace(/\.00$/, '') : '–');
  const Row = ({ name, r, strong, tone }) => (
    <tr style={{ borderTop: `1px solid ${strong ? 'var(--border-color)' : 'var(--border-subtle)'}`, fontWeight: strong ? 800 : 400, color: tone }}>
      <td style={first}>{name}</td>
      <td style={{ ...cell, fontWeight: 700 }}>{inr(r.total_paise)}</td>
      {p.months.map(m => <td key={m} style={cell}>{whole(r.months[m])}</td>)}
    </tr>
  );
  const Head = ({ children }) => <tr><td colSpan={p.months.length + 2} style={{ ...label, color: 'var(--text-muted)', padding: '16px 0 6px' }}>{children}</td></tr>;
  return (
    <>
      <Section title={p ? `Profit and loss, ${day(p.from)} to ${day(p.to)}` : 'Profit and loss'} intro="Income counts invoices when you raise them, before GST. Profit is before income tax and depreciation."
        action={<Files what="profit-loss" query={query} showToast={showToast} extra />}>
        <div style={{ display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '6px' }}>
          <span style={muted}>Year</span>
          <select aria-label="Financial year" style={{ ...input, width: 'auto' }} value={fy} onChange={e => setFy(Number(e.target.value))}>
            {[0, 1, 2].map(i => thisFy - i).map(y => <option key={y} value={y}>April {y} to March {y + 1}</option>)}
          </select>
        </div>
        {!p ? !error && <span style={muted}>Loading…</span> : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: '0.85rem' }}>
              <thead><tr style={muted}><th style={first} /><th style={cell}>Total</th>{p.months.map(m => <th key={m} style={{ ...cell, fontWeight: 500 }}>{monthName(m)}</th>)}</tr></thead>
              <tbody>
                <Head>Income</Head>
                {p.income.map(r => <Row key={r.key} name={r.name} r={r} />)}
                <Row name="Total income" r={p.income_total} strong />
                <Head>Cost of the work</Head>
                {p.direct.map(r => <Row key={r.key} name={r.name} r={r} />)}
                <Row name="Gross profit" r={p.gross} strong />
                <Head>Running costs</Head>
                {p.running.map(r => <Row key={r.key} name={r.name} r={r} />)}
                <Row name="Total running costs" r={p.running_total} strong />
                <tr><td colSpan={p.months.length + 2} style={{ height: '10px' }} /></tr>
                <Row name="Profit" r={p.profit} strong tone={p.checks.length ? undefined : p.profit.total_paise < 0 ? '#f87171' : GREEN} />
              </tbody>
            </table>
          </div>
        )}
      </Section>
      {p && <Checks checks={p.checks} onGo={onGo} />}
    </>
  );
}

function MonthEnd({ showToast, onGo }) {
  const [month, setMonth] = useState(lastMonth);
  const [d, setD] = useBooks(`/books/month-end?month=${month}`, showToast);
  const [typed, setTyped] = useState({});
  useEffect(() => { setTyped({}); }, [d]);
  const save = async (bank) => {
    try { setD(await put('/books/month-balance', { bank_account_id: bank.id, month, balance: typed[bank.id] })); showToast?.('Saved', 'success'); }
    catch (e) { showToast?.(e.message, 'error'); }
  };
  return (
    <Section title="Month end" intro="Work down the list each month. Each line ticks itself when the books agree."
      action={d && <strong style={{ whiteSpace: 'nowrap', color: d.done === d.items.length ? GREEN : undefined }}>{d.done} of {d.items.length} done</strong>}>
      <input type="month" aria-label="Month" style={{ ...input, width: 'auto', marginBottom: '10px' }} value={month} max={lastMonth()} onChange={e => e.target.value && setMonth(e.target.value)} />
      {!d && <div style={muted}>Loading…</div>}
      {d?.items.map(i => (
        <div key={i.key} style={{ borderTop: '1px solid var(--border-subtle)', padding: '11px 0' }}>
          <div style={{ display: 'flex', gap: '12px', alignItems: 'flex-start' }}>
            {i.done ? <CheckCircle2 size={17} color={GREEN} style={{ flex: '0 0 auto', marginTop: '1px' }} aria-label="Done" /> : <Circle size={17} color="var(--text-muted)" style={{ flex: '0 0 auto', marginTop: '1px' }} aria-label="Not done" />}
            <div style={{ flex: 1, minWidth: 0 }}><div style={{ fontSize: '0.9rem', fontWeight: 600 }}>{i.title}</div><div style={muted}>{i.text}</div></div>
            {!i.done && <GoLink to={i.go} onGo={onGo} />}
          </div>
          {i.key === 'balance' && d.banks.map(b => (
            <div key={b.id} style={{ display: 'flex', gap: '8px', alignItems: 'center', flexWrap: 'wrap', margin: '8px 0 0 29px' }}>
              <span style={muted}>{b.name} statement’s closing balance</span>
              <input aria-label={`${b.name} closing balance`} inputMode="decimal" style={{ ...input, width: '130px', padding: '5px 8px' }} value={typed[b.id] ?? paiseToInput(b.statement_paise)} onChange={e => setTyped({ ...typed, [b.id]: e.target.value })} />
              <button className="btn btn-secondary" style={smallBtn} disabled={typed[b.id] === undefined} onClick={() => save(b)}>Save</button>
            </div>
          ))}
        </div>
      ))}
    </Section>
  );
}

function Openings({ showToast }) {
  const [o, setO] = useBooks('/books/openings', showToast);
  const [typed, setTyped] = useState({});
  const [start, setStart] = useState(null);
  const [busy, setBusy] = useState(false);
  if (!o) return <Section title="Opening balances"><span style={muted}>Loading…</span></Section>;
  const save = async () => {
    setBusy(true);
    try { setO(await put('/books/openings', { books_start_on: start || undefined, amounts: typed })); setTyped({}); setStart(null); showToast?.('Opening balances saved', 'success'); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const year = Number(todayISO().slice(0, 4));
  const starts = [...new Set([o.books_start_on, ...[0, 1, 2].map(i => `${year - i}-04-01`)])].filter(d => d <= todayISO()).sort().reverse();
  const side = (key, title) => (
    <div>
      <div style={{ ...label, color: 'var(--text-muted)', marginBottom: '10px' }}>{title}</div>
      <FieldGrid min={220}>
        {o.fields.filter(f => f.side === key).map(f => (
          <Field key={f.account} name={f.name} hint={f.needed && f.amount_paise === null ? 'Needed' : null}>
            <input inputMode="decimal" style={input} placeholder="Not typed" value={typed[f.account] ?? paiseToInput(f.amount_paise)} onChange={e => setTyped({ ...typed, [f.account]: e.target.value })} />
          </Field>
        ))}
      </FieldGrid>
    </div>
  );
  return (
    <Section title={`Opening balances on ${day(o.as_of)}`} intro="Copy these from your CA’s balance sheet for that date. Leave a box empty if there was none. What you owned must equal what you owed plus the partners’ capital.">
      <div style={{ display: 'flex', flexDirection: 'column', gap: '22px' }}>
        <Field name="Books start on"><select style={{ ...input, width: 'auto', alignSelf: 'flex-start' }} value={start || o.books_start_on} onChange={e => setStart(e.target.value)}>{starts.map(d => <option key={d} value={d}>{day(d)}</option>)}</select></Field>
        {side('own', 'What we owned')}
        {side('owe', 'What we owed, and capital')}
        <div style={{ display: 'flex', gap: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
          <button className="btn btn-primary" disabled={busy || (!Object.keys(typed).length && !start)} onClick={save}>Save</button>
          <span style={{ ...muted, color: o.difference_paise ? AMBER : 'var(--text-muted)' }}>
            Saved: owned {inr(o.own_paise)}, owed plus capital {inr(o.owe_paise)}{o.difference_paise ? `, ${inr(Math.abs(o.difference_paise))} apart` : ', both sides agree'}
          </span>
        </div>
      </div>
    </Section>
  );
}

export default function BooksPanel({ showToast, go }) {
  const [tab, setTab] = useState('sheet');
  const onGo = (to) => (to === 'opening' ? setTab('opening') : go(to));
  return (
    <div>
      <Tabs small items={[['sheet', 'Balance sheet'], ['pl', 'Profit and loss'], ['month', 'Month end'], ['opening', 'Opening balances']]} value={tab} onChange={setTab} />
      {tab === 'sheet' && <BalanceSheet showToast={showToast} onGo={onGo} />}
      {tab === 'pl' && <ProfitLoss showToast={showToast} onGo={onGo} />}
      {tab === 'month' && <MonthEnd showToast={showToast} onGo={onGo} />}
      {tab === 'opening' && <Openings showToast={showToast} />}
    </div>
  );
}
