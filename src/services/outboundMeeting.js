/**
 * The details of one booked outbound meeting: read from the "Meeting booked"
 * form or a booking tool, shown in words, and written as a calendar file.
 * Pure functions. Times are typed and shown in India time (a fixed +05:30).
 */

const IST_MS = 330 * 60 * 1000;
/** Goes in every email that carries a prospect's invite, so they see what to press and where. */
export const INVITE_NOTE = 'One last step: please press "Yes" on the calendar invite.\nIn Gmail, it\'s at the top of this email. In other apps, open the attached invite.ics.';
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

/** An .ics file, or with an organizer and attendees an invite they can accept. The same uid with a higher sequence updates the earlier entry in calendars that support it. */
export function meetingIcs({ uid, sequence = 0, title, description, meeting, organizer, attendees = [], now = new Date() }) {
  const start = new Date(meeting.at);
  const invite = attendees.length > 0;
  return [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hyphening Media//Ops Center//EN', 'CALSCALE:GREGORIAN', `METHOD:${invite ? 'REQUEST' : 'PUBLISH'}`,
    'BEGIN:VEVENT', `UID:${uid}`, `SEQUENCE:${sequence}`, `DTSTAMP:${stamp(now)}`,
    `DTSTART:${stamp(start)}`, `DTEND:${stamp(start.getTime() + meeting.minutes * 60000)}`,
    `SUMMARY:${esc(title)}`, `DESCRIPTION:${esc(description)}`, ...(meeting.place ? [`LOCATION:${esc(meeting.place)}`] : []),
    ...(invite ? [`ORGANIZER;CN="${param(organizer.name)}":mailto:${organizer.email}`,
      ...attendees.map((a) => `ATTENDEE;CN="${param(a.name) || a.email}";ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:${a.email}`), 'STATUS:CONFIRMED'] : []),
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT15M', `DESCRIPTION:${esc(title)}`, 'END:VALARM',
    'END:VEVENT', 'END:VCALENDAR', '',
  ].map(fold).join('\r\n');
}

/** The uid of the invite sent to a prospect; `held` counts their earlier meetings, so a second meeting is a new entry. */
export const inviteUid = (leadId, held, domain) => `outbound-meeting-${leadId}-${held}@${domain}`;

/** The calendar part of a raw email, decoded and unfolded. '' if there is none. */
function calendarPart(raw) {
  const src = String(raw || '');
  const at = /^content-type:\s*text\/calendar/im.exec(src);
  if (!at) return '';
  const cut = /\r?\n\r?\n/.exec(src.slice(at.index));
  if (!cut) return '';
  // Its headers may come before or after Content-Type, so take the whole block.
  const before = src.slice(0, at.index).split(/\r?\n\r?\n|^--[^\n]*\n/m).pop();
  const head = before + src.slice(at.index, at.index + cut.index);
  let body = src.slice(at.index + cut.index + cut[0].length).split(/\r?\n--/)[0];
  const enc = /^content-transfer-encoding:\s*(\S+)/im.exec(head)?.[1]?.toLowerCase();
  if (enc === 'base64') body = Buffer.from(body, 'base64').toString('utf8');
  else if (enc === 'quoted-printable') body = body.replace(/=[ \t]*\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
  return body.replace(/\r?\n[ \t]/g, '');
}

/** Whether a calendar program sent this to say yes to an invite. */
export const isAcceptance = (raw) => {
  const ics = calendarPart(raw);
  return /^METHOD:REPLY\s*$/im.test(ics) && /^ATTENDEE[^\n]*;PARTSTAT=ACCEPTED\b/im.test(ics);
};

/** Which of our invites it says yes to: { leadId, replyId }, or null. The invite's sequence is the id of the answer that carried it. */
export function acceptedInvite(raw) {
  if (!isAcceptance(raw)) return null;
  const ics = calendarPart(raw);
  const uid = /^UID:outbound-meeting-(\d+)-\d+@/im.exec(ics);
  const seq = /^SEQUENCE:(\d+)\s*$/im.exec(ics);
  return uid && seq ? { leadId: Number(uid[1]), replyId: Number(seq[1]) } : null;
}
