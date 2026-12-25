import React from 'react';

/**
 * Up or down since the last scored run of the same card. The server sends a
 * previous score only when the two can be compared (scoreChange in
 * src/services/scoreChange.js), so nothing shows when it can't be sure.
 */
export default function ScoreTrend({ score, previous }) {
  if (score == null || previous?.score == null) return null;
  const diff = Math.round(score - previous.score);
  const when = new Date(`${previous.at.replace(' ', 'T').replace(/Z$/, '')}Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  const text = diff === 0 ? 'same' : `${diff > 0 ? '▲' : '▼'} ${Math.abs(diff)}`;
  const said = diff === 0 ? 'Same as' : `${diff > 0 ? 'Up' : 'Down'} ${Math.abs(diff)} from`;
  return (
    <span title={`${said} ${previous.score}% on ${when}`} aria-label={`${said} ${previous.score}% on ${when}`}
      style={{ marginLeft: 8, fontSize: '0.75rem', fontWeight: 800, whiteSpace: 'nowrap', color: diff > 0 ? '#4ade80' : diff < 0 ? '#f87171' : 'var(--text-muted)' }}>
      {text}
    </span>
  );
}
