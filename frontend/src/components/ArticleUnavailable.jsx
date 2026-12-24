import { Link } from 'react-router-dom';
import Navbar from './Navbar';
import Footer from './Footer';
import SEOHead from './SEOHead';

/** Shown at the article's own URL when it doesn't exist or couldn't be loaded. */
export default function ArticleUnavailable({ missing, noun, listHref, listLabel, onRetry }) {
  return (
    <div className="landing-root blog-root">
      {missing && <SEOHead title="Page not found | Hyphening Media" robots="noindex" />}
      <Navbar />
      <main className="blog-state-container blog-empty-state" style={{ minHeight: '80vh' }} role="alert">
        <h1 style={{ fontSize: '1.6rem' }}>
          {missing ? `We couldn't find that ${noun}` : `This ${noun} didn't load`}
        </h1>
        <p>
          {missing
            ? 'It may have been moved or taken down.'
            : 'Check your connection and try again.'}
        </p>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', justifyContent: 'center', marginTop: '20px' }}>
          {!missing && (
            <button type="button" className="blog-share-pill" onClick={onRetry}>Try again</button>
          )}
          <Link to={listHref} className="blog-back-pill">{listLabel}</Link>
        </div>
      </main>
      <Footer />
    </div>
  );
}
