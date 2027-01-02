import React, { useState } from 'react';
import { Link, useNavigate, useLocation } from 'react-router-dom';
import EnquiryForm from './EnquiryForm';
import logoImg from '../assets/logo.png';

const InstagramIcon = ({ size = 18, className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <rect width="20" height="20" x="2" y="2" rx="5" ry="5" />
    <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" />
    <line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />
  </svg>
);

const LinkedinIcon = ({ size = 18, className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M16 8a6 6 0 0 1 6 6v7h-4v-7a2 2 0 0 0-2-2 2 2 0 0 0-2 2v7h-4v-7a6 6 0 0 1 6-6z" />
    <rect width="4" height="12" x="2" y="9" />
    <circle cx="4" cy="4" r="2" />
  </svg>
);

const MailIcon = ({ size = 18, className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <rect width="20" height="16" x="2" y="4" rx="2" />
    <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
  </svg>
);

const PhoneIcon = ({ size = 18, className }) => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    className={className}
  >
    <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.127.96.361 1.903.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.907.339 1.85.573 2.81.7A2 2 0 0 1 22 16.92z" />
  </svg>
);

// BusinessFirms approves our listing once this badge is on the site. Until their
// image loads, the link shows as text instead of a broken picture.
const BusinessFirmsBadge = () => {
  const [imageFailed, setImageFailed] = useState(false);
  return (
    <a
      className="footer-badge"
      href="https://businessfirms.co/company/hyphening-media"
      target="_blank"
      rel="nofollow noopener"
    >
      {imageFailed ? 'Hyphening Media on BusinessFirms' : (
        <img
          src="https://businessfirms.co/images/bfirms-certified.png"
          alt="Hyphening Media on BusinessFirms"
          width="100"
          height="110"
          onError={() => setImageFailed(true)}
        />
      )}
    </a>
  );
};

export default function Footer({ showCta = true }) {
  const navigate = useNavigate();
  const location = useLocation();
  const isHomePage = location.pathname === '/';

  const handleNavClick = (sectionId) => {
    if (isHomePage) {
      document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
    } else {
      navigate(`/#${sectionId}`);
      setTimeout(() => {
        document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth' });
      }, 150);
    }
  };

  return (
    <>
      {/* ===== Footer CTA ===== */}
      {showCta && (
        <div className="landing-footer-cta" id="contact">
          <h2>Ready to Scale Your Brand?</h2>
          <p>
            Let's build a content engine that works while you sleep. Tell us about your brand 
            and we'll draft a custom 90-day growth plan.
          </p>

          <EnquiryForm source="footer" />
        </div>
      )}

      {/* ===== Detailed Footer ===== */}
      <footer className="landing-footer-detailed">
        <div className="footer-grid">
          {/* Brand Column */}
          <div className="footer-col brand-col">
            <Link
              to="/"
              className="footer-logo"
              style={{ display: 'inline-block', cursor: 'pointer' }}
              onClick={(e) => {
                if (isHomePage) {
                  e.preventDefault();
                  window.scrollTo({ top: 0, behavior: 'smooth' });
                }
              }}
            >
              <img 
                src={logoImg} 
                alt="Hyphening Media" 
                style={{ height: '120px', width: 'auto', marginTop: '-15px', marginBottom: '-15px', filter: 'invert(1)' }} 
              />
            </Link>
            <p className="footer-desc">
              Hyphening Media, Bengaluru. We design and scale creative operations for forward-thinking brands. 
              From content strategy to high-performance web development.
            </p>
            <address className="footer-desc" style={{ fontStyle: 'normal', marginTop: '12px' }}>
              Nikoo, Bharatiya City, Bengaluru 560064
            </address>
            <BusinessFirmsBadge />
          </div>
          
          {/* Navigation Links Column */}
          <div className="footer-col links-col">
            <h4>Navigation</h4>
            <a href="/#our-story" onClick={(e) => { e.preventDefault(); handleNavClick('our-story'); }}>Our Story</a>
            <a href="/#capabilities" onClick={(e) => { e.preventDefault(); handleNavClick('capabilities'); }}>Services</a>
            <a href="/#portfolio" onClick={(e) => { e.preventDefault(); handleNavClick('portfolio'); }}>Portfolio</a>
            <a href="/#faq" onClick={(e) => { e.preventDefault(); handleNavClick('faq'); }}>FAQ</a>
            <a href="/#contact" onClick={(e) => { e.preventDefault(); handleNavClick('contact'); }}>Contact Us</a>
            <Link to="/blog">Blog</Link>
          </div>
          
          {/* Social & Contact Column */}
          <div className="footer-col social-col">
            <h4>Connect</h4>
            <div className="social-links">
              <a href="https://www.instagram.com/hypheningmedia/" target="_blank" rel="noopener noreferrer" aria-label="Instagram">
                <InstagramIcon size={18} /> Instagram
              </a>
              <a href="https://www.linkedin.com/company/hyphening-media/" target="_blank" rel="noopener noreferrer" aria-label="LinkedIn">
                <LinkedinIcon size={18} /> LinkedIn
              </a>
              <a href="mailto:deepanjan@hypheningmedia.com">
                <MailIcon size={18} /> deepanjan@hypheningmedia.com
              </a>
              <a href="tel:+917278178402">
                <PhoneIcon size={18} /> +91 72781 78402
              </a>
            </div>
          </div>
        </div>
        
        {/* Bottom Bar */}
        <div className="footer-bottom">
          <span>© {new Date().getFullYear()} HYPHENING MEDIA, BENGALURU (Hyphening Marketing LLP). All rights reserved.</span>
          <span className="footer-legal">
            <Link to="/privacy-policy">Privacy Policy</Link>
            <Link to="/terms">Terms and Conditions</Link>
          </span>
        </div>
      </footer>
    </>
  );
}
