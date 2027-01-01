import React from 'react';

const LABELS = { DELETED: 'Deleted in Meta', ARCHIVED: 'Archived in Meta', PAUSED: 'Off' };

/** Says when a Meta campaign is no longer running. Nothing for a live or unknown one. */
export default function CampaignStatus({ status }) {
  if (!LABELS[status]) return null;
  return (
    <span title="Status at the last sync. Money already spent still counts in the totals."
      style={{ display: 'inline-block', marginLeft: 8, padding: '1px 7px', borderRadius: 999, border: '1px solid currentColor', fontSize: '0.7rem', fontWeight: 600, whiteSpace: 'nowrap', opacity: 0.7 }}>
      {LABELS[status]}
    </span>
  );
}
