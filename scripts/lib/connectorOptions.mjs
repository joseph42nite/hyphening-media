/**
 * Options for a limited copy of scripts/mac_connector.mjs: the day connector
 * that launchd starts (scripts/launchd/connector-day.sh).
 *
 *   MAC_CONNECTOR_KINDS  comma list of worker kinds this copy may run,
 *                        e.g. "seo,ads,ig,growth,plugins". Unset: all of them.
 *   MAC_CONNECTOR_HOURS  "HH:MM-HH:MM" IST. Outside it this copy exits, so it
 *                        can't still be running when Q starts the night
 *                        connector at 00:55. Unset: never exits by itself.
 */

/** A Set of kinds, or null for "all". */
export function parseKinds(value) {
  const list = String(value || '').split(',').map((s) => s.trim()).filter(Boolean);
  return list.length ? new Set(list) : null;
}

/** [startMinutes, endMinutes) after IST midnight, or null. */
export function parseHours(value) {
  const m = /^(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})$/.exec(String(value || '').trim());
  if (!m) return null;
  const start = Number(m[1]) * 60 + Number(m[2]);
  const end = Number(m[3]) * 60 + Number(m[4]);
  return start < end && end <= 24 * 60 ? [start, end] : null;
}

export function istMinutes(now = new Date()) {
  const ist = new Date(now.getTime() + 330 * 60000);
  return ist.getUTCHours() * 60 + ist.getUTCMinutes();
}

/** Whether a copy limited to `hours` should be running at `now`. */
export function withinHours(hours, now = new Date()) {
  if (!hours) return true;
  const m = istMinutes(now);
  return m >= hours[0] && m < hours[1];
}
