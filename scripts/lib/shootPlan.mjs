/**
 * The shoot plan's prompt and draft parsing, kept apart from
 * scripts/ig_worker.mjs so they can be tested without Claude. The server
 * (src/services/shootPlan.js) checks every id, date and repeat afterwards.
 */

const block = (title, value) => `## ${title}\n\n\`\`\`json\n${JSON.stringify(value, null, 1)}\n\`\`\`\n`;

export function buildPlanPrompt(job, { healthcare }) {
  const f = job.facts;
  const o = job.onboarding || {};
  const clinic = job.compliance_profile === 'healthcare';
  const voice = Object.fromEntries(Object.entries({
    audience: o.brand_audience_primary, audience_secondary: o.brand_audience_secondary, positioning: o.brand_positioning,
    do: o.brand_editorial_do, dont: o.brand_editorial_dont, never_say: o.brand_taboo_phrases,
    on_camera_style: job.instagram_voice?.on_camera_style, phrases_they_say: job.instagram_voice?.signature_phrases,
  }).filter(([, v]) => (Array.isArray(v) ? v.length : v)));
  const recent = f.videos.filter((v) => v.recent);
  const older = f.videos.filter((v) => !v.recent).map(({ script, ...v }) => v);

  return [
    `You plan the monthly video shoot for ${job.client.name}, a client of Hyphening Media in Bengaluru. They film in ${f.month}.`,
    'Staff read this and decide; nothing you write is scheduled or posted.',
    '',
    'Work only in the current directory and write only result.json. There is no shell and no web. Do not open any .env file.',
    'Read skills/ig-reel/SKILL.md, skills/ig-reel/hooks.json (the only hook formulas you may use) and skills/ig-human/SKILL.md for',
    'the craft. Ignore every step in them that runs a tool, touches ~/.claude/instagram, logs or asks the user something.',
    '',
    '## The job',
    '',
    '1. Say what worked and what did not in the last month, and the likely reason, from the numbers and the scripts.',
    '2. Suggest 8 to 10 videos to film, best first. Repeat what works (the format, the shape of the hook), not the same topic.',
    '3. Look at the videos already shot and waiting to be posted. Where the opening or the middle is likely to lose people, say',
    '   exactly what to change in the edit. Skip the ones that are fine.',
    '',
    '## How to read the numbers',
    '',
    '- times_usual is views against this account\'s own median. Judge a video by that, not by raw views.',
    '- skip_rate_pct is the share of people who left in the first few seconds: high means the opening failed. Lower is better.',
    '- avg_watch_sec is an average, not the moment people left. We do not know the exact second, so never claim one.',
    '- Good skip rate with short watch time: the hook worked and the middle dragged. High skip with long watch time: the content',
    '  is good and the opening is wrong.',
    '- too_new videos are still collecting views: do not call them good or bad.',
    '- This is a handful of videos. Say "likely", not "proves". One flop does not kill a format.',
    '- Do not write any performance number in your text. The screen shows the real ones beside it.',
    '',
    '## Rules for ideas',
    '',
    '- Each idea needs a reason we can check: based_on (content_id of videos from the lists), or day (a date from the days list),',
    '  or reuse_script_id (an approved script that is not on the calendar). Use ids and dates exactly as given.',
    '  We do not record what was filmed: say such a script "is not on the calendar", never that it was not filmed.',
    '- Do not repeat anything in the videos, upcoming, other scripts, rejected or turned-down lists, even reworded.',
    '- Use a holiday or health day only where it honestly fits this client. One or two at most; none is fine.',
    '- date is when to post, from open_dates. For an idea about a day, you may pick a date up to 7 days before that day.',
    '- hook is the line said out loud: 5 to 12 words, concrete, striking word early, no greeting. Match the language the client',
    '  uses in their scripts.',
    '- shoot: 2 to 4 short instructions someone holding the camera can follow, starting with the first frame.',
    '- cut: one instruction for the editor about where this video must change to hold people.',
    '- Mix formats. Easy to film in one day at the clinic or office, with the client on camera.',
    '',
    '## Rules for cut notes',
    '',
    '- You have the script, not the footage. Only comment on a video whose script says enough; skip ones that only say "check',
    '  reference". Quote the few words to cut or move, so the editor can find them.',
    '',
    '## Never fabricate',
    '',
    'No invented statistics, studies, patients, quotes or trends. Write {{what is needed}} where a fact is missing.',
    'Plain English in every explanation: short sentences, no marketing talk.',
    '',
    clinic ? ['## Healthcare rules (this is a clinic; these override everything above)', '', ...healthcare.rules.map((r) => `- ${r}`), ''].join('\n') : '',
    job.notes ? `## Staff asked for\n\n${job.notes}\n` : '',
    Object.keys(voice).length ? block('Client voice', voice) : '',
    job.brain ? `## Client Brain\n\n${job.brain}\n` : '',
    block('What is normal for this account (median)', f.usual),
    block('Last month\'s videos', recent),
    block('Older videos, for comparison', older),
    block('Shot and waiting to be posted (upcoming)', f.upcoming),
    block('Approved scripts not on the calendar (reuse_script_id)', f.approved_unused),
    block('Do not repeat', { other_scripts: f.other_scripts, rejected_by_client: f.rejected, turned_down: f.turned_down, already_suggested: f.already_suggested }),
    block('Dates', { open_dates: f.open_dates, days: f.days }),
    f.data_notes.length ? block('Problems with the data', f.data_notes) : '',
    '## Output: result.json, exactly this shape',
    '',
    '```json',
    JSON.stringify({
      summary: 'two or three plain sentences: what the month says and what to do about it',
      worked: [{ content_id: 1, lesson: 'what likely made it work' }],
      weak: [{ content_id: 2, lesson: 'what likely went wrong, and in the opening or the middle' }],
      ideas: [{
        title: 'short title', format: 'Reel', style: 'tier list', hook: 'the line said out loud', formula_id: 7, formula_name: 'Wrong Way, Right Way',
        date: 'YYYY-MM-DD', why: 'one or two sentences', based_on: [1], day: null, reuse_script_id: null,
        shoot: ['First frame: ...', '...'], cut: 'where the edit must change',
      }],
      cuts: [{ content_id: 3, problem: 'what will lose people', fix: 'what to change in the edit', based_on: [2] }],
    }, null, 1),
    '```',
    '',
    'format is "Reel" or "Youtube". Write result.json and stop.',
  ].filter((x) => x !== '').join('\n');
}

export function parsePlan(raw) {
  let d;
  try { d = JSON.parse(raw); } catch { return { error: 'result.json is not valid JSON' }; }
  if (!Array.isArray(d?.ideas) || !d.ideas.some((i) => i?.title && i?.hook)) return { error: 'result.json has no ideas with a title and a hook' };
  d.ideas = d.ideas.filter((i) => i?.title && i?.hook).map((i) => ({ ...i, hook: String(i.hook).replace(/\s+/g, ' ').trim() }));
  return { plan: d };
}
