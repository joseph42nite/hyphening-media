import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Check, Undo2 } from 'lucide-react';
import { api, post, card, muted, input, smallBtn, inr, day } from './accountsShared.js';
import { Tabs } from './ui.jsx';
import { SplitForm, SplitButton, SplitNote } from './SplitPayment.jsx';

/**
 * Accounts → Sort payments. Say what each bank payment was for. Suggestions
 * fill the box in; nothing counts until it is confirmed here.
 * Server side: src/services/accounts/categories.js.
 */
const PAGE = 100;

/** What was this for, grouped as costs, not-a-cost, partners, income. */
function CategorySelect({ categories, direction, value, onChange }) {
  const side = direction === 'credit' ? 'in' : 'out';
  const groups = useMemo(() => {
    const m = new Map();
    for (const c of categories) if (!c.direction || c.direction === side) m.set(c.group, [...(m.get(c.group) || []), c]);
    return [...m];
  }, [categories, side]);
  return (
    <select aria-label="What it was for" style={{ ...input, padding: '6px 8px' }} value={value} onChange={e => onChange(e.target.value)}>
      <option value="">What was it for?</option>
      {groups.map(([g, list]) => <optgroup key={g} label={g}>{list.map(c => <option key={c.key} value={c.key}>{c.name}</option>)}</optgroup>)}
    </select>
  );
}

const startOf = (l) => ({ category: l.suggestion?.category || '', gst: l.suggestion?.gst_percent || '', tds: l.suggestion?.tds_percent || '', note: '' });

export default function SortPanel({ showToast, onChanged }) {
  const [view, setView] = useState('out');
  const [data, setData] = useState(null);
  const [edits, setEdits] = useState({});
  const [filter, setFilter] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [older, setOlder] = useState(false);
  const [busy, setBusy] = useState(false);
  const [splitting, setSplitting] = useState(null);

  const load = useCallback(async () => {
    try { setData({ view, ...await api(`/books/lines?view=${view}${older ? '&older=1' : ''}`) }); }
    catch (e) { showToast?.(e.message, 'error'); }
  }, [view, older, showToast]);
  useEffect(() => { setFilter(''); setShown(PAGE); setEdits({}); setSplitting(null); load(); }, [load]);

  const ready = data?.view === view;
  const lines = ready ? data.lines : [];
  const byKey = useMemo(() => Object.fromEntries((data?.categories || []).map(c => [c.key, c])), [data]);
  const valueOf = (l) => edits[l.id] || startOf(l);
  const groupOf = (l) => (view === 'sorted' ? l.category : l.suggestion?.category) || 'none';
  const groups = useMemo(() => {
    const m = new Map();
    for (const l of lines) {
      const k = (view === 'sorted' ? l.category : l.suggestion?.category) || 'none';
      const g = m.get(k) || { key: k, count: 0, paise: 0 };
      g.count += 1; g.paise += l.amount_paise;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.paise - a.paise);
  }, [lines, view]);
  const list = filter ? lines.filter(l => groupOf(l) === filter) : lines;
  const visible = list.slice(0, shown);

  const save = async (rows) => {
    const items = rows.map(l => { const v = valueOf(l); return { id: l.id, category: v.category, gst_percent: v.gst, tds_percent: v.tds, note: v.note }; }).filter(i => i.category);
    if (!items.length) return;
    setBusy(true);
    try {
      const r = await post('/books/lines/sort', { items });
      showToast?.(`${r.sorted} payment${r.sorted === 1 ? '' : 's'} sorted`, 'success');
      setEdits(e => { const n = { ...e }; for (const i of items) delete n[i.id]; return n; });
      if (rows.length === list.length) setFilter('');
      await load(); onChanged?.();
    } catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const undo = async (l) => {
    setBusy(true);
    try { await post(`/books/lines/${l.id}/unsort`); await load(); onChanged?.(); }
    catch (e) { showToast?.(e.message, 'error'); }
    finally { setBusy(false); }
  };
  const changed = async () => { setSplitting(null); setEdits({}); await load(); onChanged?.(); };
  const set = (l, change) => setEdits(e => ({ ...e, [l.id]: { ...valueOf(l), ...change } }));

  const counts = data?.counts || {};
  const chosen = visible.filter(l => valueOf(l).category);
  const total = chosen.reduce((s, l) => s + l.amount_paise, 0);
  const askAll = () => {
    if (chosen.length === 1 || window.confirm(`Confirm ${chosen.length} payments (${inr(total)}) as shown? You can undo any of them in Sorted.`)) save(chosen);
  };
  const chip = (on) => ({ all: 'unset', cursor: 'pointer', fontSize: '0.8rem', padding: '5px 10px', borderRadius: '999px', border: `1px solid ${on ? 'var(--accent)' : 'var(--border-color)'}`, color: on ? 'var(--text-primary)' : 'var(--text-muted)' });

  return (
    <div>
      <Tabs small items={[['out', 'Money out', null, counts.out], ['in', 'Money in, no invoice', null, counts.in], ['sorted', 'Sorted']]} value={view} onChange={setView} />
      <p style={{ ...muted, margin: '0 0 12px', maxWidth: '80ch', lineHeight: 1.5 }}>
        {view === 'out' ? 'Say what each payment was for. Suggestions are filled in for you, and nothing counts until you confirm it. Personal spending goes under Partner drawings, so it stays out of business costs.'
          : view === 'in' ? 'Client payments for an invoice here belong in Money in, where you match them. Sort only the rest: refunds, partner money, and clients billed outside this portal.'
            : 'What you have confirmed. Undo puts a payment back in the list.'}
      </p>
      {view !== 'sorted' && counts.older > 0 && (
        <label style={{ ...muted, display: 'flex', gap: '8px', alignItems: 'center', marginBottom: '12px', cursor: 'pointer' }}>
          <input type="checkbox" checked={older} onChange={e => setOlder(e.target.checked)} />
          Show payments from before the books start on {day(data.books_start_on)} ({counts.older}). They only matter for that year’s profit and loss.
        </label>
      )}
      {ready && groups.length > 1 && (
        <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '12px' }}>
          <button style={chip(!filter)} onClick={() => { setFilter(''); setShown(PAGE); }}>All · {lines.length}</button>
          {groups.map(g => <button key={g.key} style={chip(filter === g.key)} onClick={() => { setFilter(g.key); setShown(PAGE); }}>{byKey[g.key]?.name || 'No suggestion'} · {g.count} · {inr(g.paise)}</button>)}
        </div>
      )}
      <div style={card}>
        {!ready && <span style={muted}>Loading…</span>}
        {ready && !lines.length && <span style={muted}>{view === 'sorted' ? 'Nothing sorted yet.' : 'Nothing to sort. Import a bank statement in Money in to add payments.'}</span>}
        {view !== 'sorted' && chosen.length > 0 && (
          <div style={{ display: 'flex', gap: '12px', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', paddingBottom: '12px' }}>
            <span style={muted}>{chosen.length} of the {visible.length} shown {visible.length === 1 ? 'has' : 'have'} a category</span>
            <button className="btn btn-primary" style={smallBtn} disabled={busy} onClick={askAll}><Check size={13} /> Confirm {chosen.length} · {inr(total)}</button>
          </div>
        )}
        {visible.map(l => {
          const v = valueOf(l);
          const taxed = byKey[v.category]?.taxed;
          return (
            <React.Fragment key={l.id}>
            <div className="acc-sort">
              <div style={{ minWidth: 0 }}>
                <div style={{ display: 'flex', gap: '10px', alignItems: 'baseline', justifyContent: 'space-between' }}>
                  <strong style={{ fontVariantNumeric: 'tabular-nums' }}>{inr(l.amount_paise, l.currency)}</strong><span style={muted}>{day(l.value_date)}</span>
                </div>
                <div style={{ ...muted, overflowWrap: 'anywhere' }}>{l.narration || l.counterparty || l.reference}</div>
                <SplitNote line={l} />
              </div>
              {view === 'sorted' ? (
                <div style={{ fontSize: '0.85rem', minWidth: 0 }}>{l.category_name}
                  <div style={muted}>{[l.gst_paise ? `GST ${inr(l.gst_paise)}` : null, l.tds_paise ? `TDS ${inr(l.tds_paise)}` : null, l.note].filter(Boolean).join(' · ')}</div>
                </div>
              ) : (
                <div style={{ minWidth: 0 }}>
                  <CategorySelect categories={data.categories} direction={l.direction} value={v.category} onChange={c => set(l, { category: c })} />
                  {l.suggestion && v.category === l.suggestion.category && <div style={{ ...muted, marginTop: '3px' }}>{l.suggestion.reason}</div>}
                </div>
              )}
              {view === 'sorted'
                ? <button className="btn btn-secondary" style={smallBtn} disabled={busy} onClick={() => undo(l)}><Undo2 size={13} /> Undo</button>
                : (
                  <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end' }}>
                    {taxed && <>
                      <input aria-label="GST % inside" title="GST % inside this payment. For a cost, only when you have the vendor's GST bill" placeholder="GST %" inputMode="decimal" style={{ ...input, width: '64px', padding: '6px 8px' }} value={v.gst} onChange={e => set(l, { gst: e.target.value })} />
                      <input aria-label="TDS % kept back" title="TDS % kept back before this was paid" placeholder="TDS %" inputMode="decimal" style={{ ...input, width: '64px', padding: '6px 8px' }} value={v.tds} onChange={e => set(l, { tds: e.target.value })} />
                    </>}
                    <SplitButton line={l} onSplit={() => setSplitting(l.id)} onDone={changed} showToast={showToast} />
                    <button className="btn btn-secondary" style={smallBtn} disabled={busy || !v.category} onClick={() => save([l])}><Check size={13} /> Confirm</button>
                  </div>
                )}
            </div>
            {splitting === l.id && <SplitForm line={l} onDone={changed} onCancel={() => setSplitting(null)} showToast={showToast} />}
            </React.Fragment>
          );
        })}
        {list.length > shown && <button className="btn btn-secondary" style={{ ...smallBtn, marginTop: '12px' }} onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, list.length - shown)} more</button>}
      </div>
    </div>
  );
}
