/**
 * Countries a client's blog can target (crm_clients.blog_countries, migration
 * 158), shared by the server (keyword research) and the Mac's blog worker
 * (the prompt). Posts are in English, so only countries where DataForSEO Labs
 * has English keywords are listed (its free locations_and_languages endpoint,
 * read 2026-12-25; Bahrain and Bangladesh, for example, have none).
 *
 *   location  DataForSEO location_code
 *   aka       other names a niche keyword may use for it
 *   gsc       Search Console's country value (ISO 3166-1 alpha-3, lower case)
 */
export const COUNTRIES = {
  IN: { name: 'India', location: 2356, gsc: 'ind', currency: 'INR' },
  AE: { name: 'UAE', aka: ['united arab emirates', 'dubai', 'abu dhabi'], location: 2784, gsc: 'are', currency: 'AED' },
  SG: { name: 'Singapore', location: 2702, gsc: 'sgp', currency: 'SGD' },
  SA: { name: 'Saudi Arabia', location: 2682, gsc: 'sau', currency: 'SAR' },
  MY: { name: 'Malaysia', location: 2458, gsc: 'mys', currency: 'MYR' },
  HK: { name: 'Hong Kong', location: 2344, gsc: 'hkg', currency: 'HKD' },
  LK: { name: 'Sri Lanka', location: 2144, gsc: 'lka', currency: 'LKR' },
  PH: { name: 'Philippines', location: 2608, gsc: 'phl', currency: 'PHP' },
  GB: { name: 'UK', aka: ['united kingdom', 'london'], location: 2826, gsc: 'gbr', currency: 'GBP' },
  IE: { name: 'Ireland', location: 2372, gsc: 'irl', currency: 'EUR' },
  US: { name: 'USA', aka: ['united states'], location: 2840, gsc: 'usa', currency: 'USD' },
  CA: { name: 'Canada', location: 2124, gsc: 'can', currency: 'CAD' },
  AU: { name: 'Australia', location: 2036, gsc: 'aus', currency: 'AUD' },
  NZ: { name: 'New Zealand', location: 2554, gsc: 'nzl', currency: 'NZD' },
  ZA: { name: 'South Africa', location: 2710, gsc: 'zaf', currency: 'ZAR' },
  KE: { name: 'Kenya', location: 2404, gsc: 'ken', currency: 'KES' },
  NG: { name: 'Nigeria', location: 2566, gsc: 'nga', currency: 'NGN' },
};

export const DEFAULT_COUNTRY = 'IN';
export const MAX_COUNTRIES = 6; // each one is another paid keyword check a month

export const isCountry = (code) => typeof code === 'string' && Object.hasOwn(COUNTRIES, code);
export const countryName = (code) => (isCountry(code) ? COUNTRIES[code].name : String(code || ''));

/** For the forms: [{ code, name }]. */
export const countryOptions = (codes = Object.keys(COUNTRIES)) => codes.map((code) => ({ code, name: countryName(code) }));

/** The stored setting (JSON text or an array) as known codes, never empty, main country first. */
export function clientCountries(value) {
  let list = value;
  if (typeof value === 'string') { try { list = JSON.parse(value); } catch { list = []; } }
  const codes = [...new Set((Array.isArray(list) ? list : []).filter(isCountry))];
  return codes.length ? codes : [DEFAULT_COUNTRY];
}

/**
 * The country a post is written for, or null when there is nothing to add to
 * the prompt: an India-only client, as every client was before.
 */
export function targetCountry(topic, countries) {
  const list = clientCountries(countries);
  const code = isCountry(topic?.country) ? topic.country : list[0];
  return list.length === 1 && code === DEFAULT_COUNTRY ? null : code;
}

/** Prompt lines that aim a new post at one country, or []. */
export function countrySection(code, clientName) {
  if (!isCountry(code)) return [];
  const { name, currency } = COUNTRIES[code];
  return [
    `## Target country: ${name}`,
    `This post is for readers in ${name}. ${clientName} writes for several countries, so where the brand notes below name another country's readers, ${name} wins for this post.`,
    `- Research: put "${name}" (or its main city) in the searches of step 2, and compare with pages that serve readers there.`,
    `- Localize as the \`blog-localize\` skill does: use the country's own regulators, taxes, customs rules, airports or ports, examples and currency (${currency}) where the topic touches them. Cite its official sources for them. Never carry over another country's rule.`,
    '- Write it in English. It must be useful because of what it says about that country, not a general post with the country\'s name added.',
    `- If a live post already covers the topic for another country, this one must differ in substance. If it cannot, say so in \`blockers\`.`,
    `- Never say or imply that ${clientName} has an office, customers, partners, approvals or a feature in ${name} unless the client's own notes say so.`,
    '',
  ];
}
