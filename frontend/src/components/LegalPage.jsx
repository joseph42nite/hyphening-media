import React from 'react';
import { Link } from 'react-router-dom';
import Navbar from './Navbar';
import Footer from './Footer';
import SEOHead from './SEOHead';

/**
 * Shared shell for /privacy-policy and /terms: the blog article card, so the
 * legal pages read like the rest of the public site. The prerender copy of
 * the title/description lives in INDEX_META (src/services/prerender.js).
 */
export default function LegalPage({ title, seoTitle, description, path, effectiveDate, children }) {
  return (
    <div className="landing-root blog-root blog-article-root">
      <SEOHead title={seoTitle} description={description} canonicalUrl={`https://hypheningmedia.com${path}`} />
      <div className="blog-ambient-mesh" />
      <div className="blog-vignette" />
      <Navbar />

      {/* No banner hero here, so cancel the wrapper's -140px pull-up and clear the fixed navbar. */}
      <div className="blog-article-wrapper" style={{ marginTop: '130px' }}>
        <article className="blog-article-card">
          <header className="blog-article-header">
            <h1 className="blog-article-main-title">{title}</h1>
            <p className="blog-article-lead-excerpt">Effective {effectiveDate}</p>
          </header>
          <div className="blog-article-prose">{children}</div>
        </article>
      </div>

      <Footer showCta={false} />
    </div>
  );
}

// Small helpers so the page bodies stay readable.
export const H2 = ({ children }) => <h2 className="blog-h2">{children}</h2>;
export const H3 = ({ children }) => <h3 className="blog-h3">{children}</h3>;
export const P = ({ children }) => <p className="blog-p">{children}</p>;
export const UL = ({ items }) => (
  <ul className="blog-ul">{items.map((item, i) => <li key={i} className="blog-li">{item}</li>)}</ul>
);
export const A = ({ href, children }) => <a href={href} className="blog-link" target="_blank" rel="noopener noreferrer">{children}</a>;
export const In = ({ to, children }) => <Link to={to} className="blog-link">{children}</Link>;
export const CONTACT_EMAIL = 'deepanjan@hypheningmedia.com';
export const Mail = () => <a href={`mailto:${CONTACT_EMAIL}`} className="blog-link">{CONTACT_EMAIL}</a>;
