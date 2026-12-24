/** A page title with our name after it, unless it already carries it. Shared by the React views and the server's prerender. */
export const siteTitle = (title, suffix = '') => (/\| Hyphening Media\s*$/.test(title) ? title.trim() : `${title} | Hyphening Media${suffix}`);
