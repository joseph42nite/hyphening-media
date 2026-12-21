import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { ArrowRight, ArrowLeft, Share2, Check, Sparkles, Layers, Cpu, Compass, Award, ExternalLink, ShieldCheck } from 'lucide-react';
import Navbar from '../components/Navbar';
import Footer from '../components/Footer';
import EnquiryForm from '../components/EnquiryForm';
import { META_PIXEL_BY_CAPABILITY, trackPageView, trackLead } from '../lib/metaPixel';
import SEOHead from '../components/SEOHead';
import CapabilityCard from '../components/CapabilityCard';
import { PILLARS_LIST, PILLARS_BY_SLUG } from '../data/pillarsData';
import { CAPABILITIES_UPDATED } from '../data/capabilityContent';

export { PILLARS_LIST, PILLARS_BY_SLUG };

const UPDATED_LABEL = new Date(`${CAPABILITIES_UPDATED}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

// Landing pages are static HTML served outside the SPA, so they need a full load.
function LinkList({ links }) {
  return (
    <ul className="capability-links">
      {links.map(([label, href]) => (
        <li key={href}>
          {href.startsWith('/landing-pages/') ? <a href={href}>{label}</a> : <Link to={href}>{label}</Link>}
        </li>
      ))}
    </ul>
  );
}

// ============================================================
// CAPABILITY DETAIL VIEW (/capabilities/:slug)
// ============================================================
function CapabilityDetail({ slug }) {
  const navigate = useNavigate();
  const [copied, setCopied] = useState(false);
  const pillar = PILLARS_BY_SLUG[slug];

  useEffect(() => {
    if (!pillar) {
      navigate('/capabilities', { replace: true });
    }
    // Section links from other pages (e.g. #d2c-video) land on their section.
    const target = window.location.hash && document.getElementById(window.location.hash.slice(1));
    if (target) target.scrollIntoView();
    else window.scrollTo(0, 0);
  }, [slug, pillar, navigate]);

  // Meta Pixel only on the pages listed in META_PIXEL_BY_CAPABILITY.
  const pixelId = META_PIXEL_BY_CAPABILITY[slug];
  useEffect(() => {
    if (pillar && pixelId) trackPageView(pixelId);
  }, [slug, pillar, pixelId]);

  useEffect(() => {
    const body = document.body;
    const docEl = document.documentElement;
    const root = document.getElementById('root');
    const origBg = body.style.backgroundColor;
    const origDocBg = docEl.style.backgroundColor;
    const origColor = body.style.color;
    const origBodyPad = body.style.padding;
    const origRootMax = root.style.maxWidth;

    body.style.backgroundColor = '#05070a';
    docEl.style.backgroundColor = '#05070a';
    body.style.color = '#dfe7e0';
    body.style.padding = '0';
    root.style.maxWidth = 'none';
    body.classList.add('dark-theme');
    docEl.classList.add('dark-theme');

    return () => {
      body.style.backgroundColor = origBg;
      docEl.style.backgroundColor = origDocBg;
      body.style.color = origColor;
      body.style.padding = origBodyPad;
      root.style.maxWidth = origRootMax;
      body.classList.remove('dark-theme');
      docEl.classList.remove('dark-theme');
    };
  }, []);

  if (!pillar) return null;
  const { content } = pillar;

  const currentIndex = PILLARS_LIST.findIndex(p => p.slug === slug);
  const prevPillar = currentIndex > 0 ? PILLARS_LIST[currentIndex - 1] : PILLARS_LIST[PILLARS_LIST.length - 1];
  const nextPillar = currentIndex < PILLARS_LIST.length - 1 ? PILLARS_LIST[currentIndex + 1] : PILLARS_LIST[0];

  const handleShare = () => {
    if (navigator.clipboard) {
      navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    }
  };

  return (
    <div className="landing-root blog-root blog-article-root capability-page-root">
      <SEOHead
        title={pillar.seo?.title || `${pillar.title} — Hyphening Media Capabilities`}
        description={pillar.seo?.description || pillar.summary}
        canonicalUrl={`https://hypheningmedia.com/capabilities/${pillar.slug}`}
        ogImage={pillar.image}
        ogType="article"
      />

      <div className="blog-ambient-mesh" />
      <div className="blog-vignette" />
      <Navbar />

      {/* Hero Banner Backdrop */}
      <div className="blog-article-banner-hero">
        <div
          className="blog-article-backdrop-img"
          style={{ backgroundImage: `url(${pillar.image})` }}
        />
        <div className="blog-article-hero-mask" />
      </div>

      <div className="blog-article-wrapper">
        <article className="blog-article-card capability-detail-card">
          {/* Top navigation row */}
          <div className="blog-article-nav-row">
            <Link to="/capabilities" className="blog-back-pill">
              <ArrowLeft size={14} /> All Nine Pillars
            </Link>
            <div style={{ display: 'flex', gap: '8px' }}>
              <button onClick={handleShare} className="blog-share-pill" title="Copy link">
                {copied ? (<><Check size={14} color="#10b981" /> Link Copied</>) : (<><Share2 size={14} /> Share</>)}
              </button>
            </div>
          </div>

          {/* Top: intro beside the enquiry form; all details follow below */}
          <div className="capability-top-grid">
          <header className="blog-article-header">
            <div className="blog-article-meta-tags">
              <span className="blog-card-category-badge" style={{ borderColor: 'rgba(224, 35, 28, 0.4)', color: '#ff6b64' }}>
                PILLAR {pillar.number} · {pillar.kanji}
              </span>
              <span className="blog-article-meta-item" style={{ letterSpacing: '0.2em', textTransform: 'uppercase', color: '#909b95' }}>
                {pillar.kanjiRomaji}
              </span>
            </div>

            <h1 className="blog-article-main-title">{pillar.seo?.h1 || pillar.title}</h1>
            <p className="capability-tagline-text">{pillar.tagline}</p>
            <p className="blog-article-lead-excerpt">{pillar.summary}</p>
          </header>

          <aside className="capability-enquiry" aria-labelledby="capability-enquiry-title">
            <h2 className="capability-enquiry-title" id="capability-enquiry-title">Enquire about {pillar.title}</h2>
            <p className="capability-enquiry-sub">Tell us what you need. Our team replies within 24 hours.</p>
            <EnquiryForm
              key={pillar.slug}
              id="enquire"
              source={`capability:${pillar.slug}`}
              focus={pillar.title}
              messagePlaceholder={`What do you need from ${pillar.title}? Timelines, budget, current setup...`}
              submitLabel="Send Enquiry"
              onSuccess={pixelId ? () => trackLead(pixelId, { content_name: pillar.title }) : undefined}
            />
          </aside>
          </div>

          {/* Featured Visual Frame */}
          <div className="blog-article-featured-img-wrap capability-hero-frame">
            <img src={pillar.image} alt={pillar.title} className="blog-article-featured-img" />
            <div className="capability-frame-overlay">
              <span className="capability-frame-badge">Pillar {pillar.number}</span>
              <span className="capability-frame-kanji">{pillar.kanji}</span>
            </div>
          </div>

          {/* Plain answer first */}
          <section className="capability-section capability-prose">
            <h2 className="capability-sec-title">{content.question}</h2>
            <p>{content.answer}</p>
          </section>

          {/* Key Deliverables Section */}
          <section className="capability-section">
            <div className="capability-sec-heading">
              <span className="capability-sec-k">
                <Layers size={15} style={{ verticalAlign: 'middle', marginRight: '6px', color: '#e0231c' }} />
                CORE DELIVERABLES
              </span>
              <h2 className="capability-sec-title">What do you get?</h2>
            </div>
            <div className="capability-table-wrap">
              <table className="capability-table">
                <thead>
                  <tr><th scope="col">Deliverable</th><th scope="col">What it covers</th><th scope="col">What it's for</th></tr>
                </thead>
                <tbody>
                  {pillar.deliverables.map((item, idx) => (
                    <tr key={item.title}>
                      <th scope="row">{item.title}</th>
                      <td data-label="What it covers">{item.desc}</td>
                      <td data-label="What it's for">{content.uses[idx]}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {content.section && (
            <section className="capability-section capability-prose" id={content.section.id}>
              <h2 className="capability-sec-title">{content.section.title}</h2>
              {content.section.paragraphs.map((p) => <p key={p}>{p}</p>)}
              <LinkList links={content.section.links} />
            </section>
          )}

          {/* Execution Methodology */}
          <section className="capability-section">
            <div className="capability-sec-heading">
              <span className="capability-sec-k">
                <Compass size={15} style={{ verticalAlign: 'middle', marginRight: '6px', color: '#e0231c' }} />
                METHODOLOGY & WORKFLOW
              </span>
              <h2 className="capability-sec-title">How does it work?</h2>
            </div>

            <div className="capability-methodology-timeline">
              {pillar.methodology.map((step, idx) => (
                <div key={idx} className="capability-methodology-step">
                  <div className="capability-step-num">{step.step}</div>
                  <div className="capability-step-content">
                    <h4 className="capability-step-title">{step.title}</h4>
                    <p className="capability-step-desc">{step.desc}</p>
                  </div>
                </div>
              ))}
            </div>
          </section>

          {/* Tech Stack & Tooling */}
          <section className="capability-section">
            <div className="capability-sec-heading">
              <span className="capability-sec-k">
                <Cpu size={15} style={{ verticalAlign: 'middle', marginRight: '6px', color: '#e0231c' }} />
                TOOLING & INFRASTRUCTURE
              </span>
              <h2 className="capability-sec-title">Production Stack</h2>
            </div>

            <div className="capability-stack-pills">
              {pillar.techStack.map((tool, idx) => (
                <span key={idx} className="capability-stack-pill">
                  {tool}
                </span>
              ))}
            </div>
          </section>

          {/* Editorial Philosophy */}
          <section className="capability-section capability-editorial-section">
            <div className="capability-sec-heading">
              <span className="capability-sec-k">
                <Sparkles size={15} style={{ verticalAlign: 'middle', marginRight: '6px', color: '#e0231c' }} />
                DEEP DIVE
              </span>
              <h2 className="capability-sec-title">The Hyphening Standard</h2>
            </div>

            <div
              className="blog-article-prose"
              dangerouslySetInnerHTML={{
                __html: pillar.editorial
                  .replace(/^### (.+)$/gm, '<h3 class="blog-h3">$1</h3>')
                  .replace(/^## (.+)$/gm, '<h2 class="blog-h2">$1</h2>')
                  .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
                  .replace(/\*(.+?)\*/g, '<em>$1</em>')
                  .replace(/(<li class="blog-li">.*<\/li>\n?)+/g, '<ul class="blog-ul">$&</ul>')
                  .replace(/^\d+\. (.+)$/gm, '<li class="blog-li-num">$1</li>')
                  .replace(/^- (.+)$/gm, '<li class="blog-li">$1</li>')
                  .replace(/\n\n/g, '</p><p class="blog-p">')
              }}
            />
          </section>

          <section className="capability-section capability-prose">
            <h2 className="capability-sec-title">Who is it for?</h2>
            <p>{content.who}</p>
          </section>

          {content.caseStudy && (
            <section className="capability-section capability-prose">
              <h2 className="capability-sec-title">Where have we done this?</h2>
              <p>{content.caseStudy.text}</p>
              <LinkList links={[[`Read the ${content.caseStudy.label}`, content.caseStudy.href]]} />
            </section>
          )}

          <section className="capability-section capability-prose">
            <h2 className="capability-sec-title">Frequently asked questions</h2>
            {content.faqs.map(([q, a]) => (
              <React.Fragment key={q}>
                <h3>{q}</h3>
                <p>{a}</p>
              </React.Fragment>
            ))}
          </section>

          <section className="capability-section capability-prose">
            <h2 className="capability-sec-title">Related reading</h2>
            <LinkList links={content.related} />
            <p className="capability-updated">Last updated: <time dateTime={CAPABILITIES_UPDATED}>{UPDATED_LABEL}</time></p>
          </section>

          {/* Bottom Partnership Box */}
          <div className="capability-cta-box">
            <div className="capability-cta-content">
              <span className="capability-cta-badge">INTEGRATE THIS DISCIPLINE</span>
              <h3 className="capability-cta-title">Ready to deploy {pillar.title} into your growth engine?</h3>
              <p className="capability-cta-desc">
                Partner with Hyphening Media for full-spectrum execution with zero overhead. Let's discuss your targets.
              </p>
            </div>
            <a
              href="#enquire"
              className="capability-cta-btn"
              onClick={(e) => {
                e.preventDefault();
                const form = document.getElementById('enquire');
                form?.scrollIntoView({ behavior: 'smooth', block: 'start' });
                form?.querySelector('input')?.focus({ preventScroll: true });
              }}
            >
              <span>Enquire Now</span>
              <ArrowRight size={16} />
            </a>
          </div>

          {/* Next / Previous Pillar Navigation */}
          <div className="capability-prev-next-nav">
            <Link to={`/capabilities/${prevPillar.slug}`} className="capability-nav-card prev">
              <div className="capability-nav-dir">
                <ArrowLeft size={13} /> PREVIOUS PILLAR
              </div>
              <div className="capability-nav-title">
                <span className="kanji">{prevPillar.kanji}</span> {prevPillar.title}
              </div>
            </Link>

            <Link to={`/capabilities/${nextPillar.slug}`} className="capability-nav-card next">
              <div className="capability-nav-dir">
                NEXT PILLAR <ArrowRight size={13} />
              </div>
              <div className="capability-nav-title">
                {nextPillar.title} <span className="kanji">{nextPillar.kanji}</span>
              </div>
            </Link>
          </div>
        </article>
      </div>

      <Footer />
    </div>
  );
}

// ============================================================
// CAPABILITIES LISTING VIEW (/capabilities)
// ============================================================
function CapabilitiesListing() {
  useEffect(() => {
    const body = document.body;
    const docEl = document.documentElement;
    const root = document.getElementById('root');
    const origBg = body.style.backgroundColor;
    const origDocBg = docEl.style.backgroundColor;
    const origColor = body.style.color;
    const origBodyPad = body.style.padding;
    const origRootMax = root.style.maxWidth;

    body.style.backgroundColor = '#05070a';
    docEl.style.backgroundColor = '#05070a';
    body.style.color = '#dfe7e0';
    body.style.padding = '0';
    root.style.maxWidth = 'none';
    body.classList.add('dark-theme');
    docEl.classList.add('dark-theme');

    return () => {
      body.style.backgroundColor = origBg;
      docEl.style.backgroundColor = origDocBg;
      body.style.color = origColor;
      body.style.padding = origBodyPad;
      root.style.maxWidth = origRootMax;
      body.classList.remove('dark-theme');
      docEl.classList.remove('dark-theme');
    };
  }, []);

  return (
    <div className="landing-root blog-root">
      <SEOHead
        title="Nine Pillars of Growth — Hyphening Media Capabilities"
        description="Nine core disciplines engineered for full-spectrum execution, viral distribution, and real enterprise ROI — from cinema production to custom software."
        canonicalUrl="https://hypheningmedia.com/capabilities"
      />

      <div className="blog-ambient-mesh" />
      <div className="blog-vignette" />
      <Navbar />

      <header className="blog-hero-section">
        <div className="blog-hero-content">
          <div className="blog-eyebrow">
            <span className="blog-eyebrow-dot" />
            <span>NINE PILLARS · 全方位実行</span>
          </div>
          <h1 className="blog-display-title">
            Our <span className="blog-title-accent">Capabilities</span>
          </h1>
          <p className="blog-hero-desc">
            Nine core disciplines engineered for full-spectrum execution, viral distribution, and real enterprise ROI — from cinema production to custom software.
          </p>
        </div>
      </header>

      <main className="blog-main-section">
        <div className="capabilities-listing-grid">
          {PILLARS_LIST.map((pillar) => (
            <CapabilityCard key={pillar.slug} pillar={pillar} />
          ))}
        </div>

        {/* Global CTA Section */}
        <div className="capabilities-bottom-cta">
          <div className="capabilities-bottom-cta-inner">
            <span className="capability-cta-badge">ARCHITECT YOUR ENGINE</span>
            <h2>Execute across all nine pillars seamlessly.</h2>
            <p>
              Whether you need end-to-end management or surgical execution in a single discipline, our team delivers predictable, high-impact growth.
            </p>
            <div style={{ marginTop: '24px' }}>
              <a href="/#eternity" className="capability-cta-btn">
                <span>Start a Conversation</span>
                <ArrowRight size={16} />
              </a>
            </div>
          </div>
        </div>
      </main>

      <Footer />
    </div>
  );
}

// ============================================================
// MAIN CAPABILITIES COMPONENT ROUTER
// ============================================================
export default function Capabilities() {
  const { slug } = useParams();
  return slug ? <CapabilityDetail slug={slug} /> : <CapabilitiesListing />;
}
