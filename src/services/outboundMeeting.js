/**
 * The details of one booked outbound meeting: read from the "Meeting booked"
 * form or a booking tool, shown in words, and written as a calendar file.
 * Pure functions. Times are typed and shown in India time (a fixed +05:30).
 */

const IST_MS = 330 * 60 * 1000;
export const MEETING_HOW = { phone: 'Phone call', video: 'Video call', visit: 'Visit' };
const clip = (v, max) => String(v ?? '').trim().slice(0, max);

/** The form: { date, time, minutes, how, place, phone }. Returns { meeting } or { error }. */
export function meetingFromForm(input = {}) {
  const date = clip(input.date, 10);
  const time = clip(input.time, 5);
  const at = /^\d{4}-\d{2}-\d{2}$/.test(date) && /^([01]\d|2[0-3]):[0-5]\d$/.test(time) ? new Date(`${date}T${time}:00+05:30`) : null;
  // The round trip refuses dates like 31 February.
  if (!at || Number.isNaN(at.getTime()) || new Date(at.getTime() + IST_MS).toISOString().slice(0, 10) !== date) return { error: 'A meeting needs a date and a time' };
  return { meeting: details(at, input) };
}

/** A booking tool's start time. Only one that says its time zone is clear enough to use; otherwise null. */
export function meetingFromTool(input = {}) {
  const s = clip(input.at, 40);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/i.test(s)) return null;
  const at = new Date(s);
  return Number.isNaN(at.getTime()) ? null : details(at, input);
}

const details = (at, { minutes, how, place, phone, invited }) => ({
  at: at.toISOString(),
  minutes: Math.max(5, Math.min(480, parseInt(minutes, 10) || 30)),
  how: Object.hasOwn(MEETING_HOW, how ?? '') ? how : null,
  place: clip(place, 500) || null,
  phone: clip(phone, 40) || null,
  ...(invited === true ? { invited: true } : {}), // the prospect was sent a calendar invite
});

/** "Tue 22 Dec 2026, 1:00 pm" in India time. */
export function meetingWhen(at) {
  const d = new Date(new Date(at).getTime() + IST_MS);
  const [day, dd, mon, year] = d.toUTCString().replace(',', '').split(' ');
  const h = d.getUTCHours();
  return `${day} ${Number(dd)} ${mon} ${year}, ${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/\r\n|\r|\n/g, '\\n').replace(/([,;])/g, '\\$1').replace(/[\u0000-\u001f\u007f]/g, '');
const stamp = (d) => new Date(d).toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
/** Lines longer than 75 bytes continue on the next one after a space, never inside a character. */
function fold(line) {
  const out = [];
  let cur = '';
  for (const ch of line) {
    if (Buffer.byteLength(cur + ch) > 74) { out.push(cur); cur = ' '; }
    cur += ch;
  }
  return [...out, cur].join('\r\n');
}

/** A quoted name in a calendar line: no quotes, line breaks or control characters. */
const param = (s) => String(s ?? '').replace(/["\u0000-\u001f\u007f]/g, ' ').trim();

/** An .ics file, or with an organizer and attendee an invite they can accept. The same uid with a higher sequence updates the earlier entry in calendars that support it. */
export function meetingIcs({ uid, sequence = 0, title, description, meeting, organizer, attendee, now = new Date() }) {
  const start = new Date(meeting.at);
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hyphening Media//Ops Center//EN', 'CALSCALE:GREGORIAN', `METHOD:${attendee ? 'REQUEST' : 'PUBLISH'}`,
    'BEGIN:VEVENT', `UID:${uid}`, `SEQUENCE:${sequence}`, `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(start)}`, `DTEND:${stamp(start.getTime() + meeting.minutes * 60000)}`,
    `SUMMARY:${esc(title)}`, `DESCRIPTION:${esc(description)}`, ...(meeting.place ? [`LOCATION:${esc(meeting.place)}`] : []),
    ...(attendee ? [`ORGANIZER;CN="${param(organizer.name)}":mailto:${organizer.email}`,
      `ATTENDEE;CN="${param(attendee.name) || attendee.email}";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${attendee.email}`, 'STATUS:CONFIRMED'] : []),
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', `DESCRIPTION:${esc(title)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}
