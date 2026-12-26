import React, { useState, useEffect, useRef } from 'react';
import { ArrowRight } from 'lucide-react';
import { cameFrom } from '../utils/cameFrom.js';

const FALLBACK_ERROR = 'Could not send. Please email deepanjan@hypheningmedia.com.';

/**
 * Website enquiry form. Posts to /api/public/leads, which saves the lead to
 * the dashboard's Leads tab (the ops enquiries page).
 *
 *   source — tells ops which form the lead came from. Must be allowed by
 *            SOURCES in src/routes/publicLeads.js, e.g. 'footer' or
 *            'capability:web-development'.
 *   focus  — optional service of interest, saved as the lead's industry/focus.
 *   onSuccess — optional callback after the server accepts the enquiry
 *            (e.g. a Meta Pixel Lead event).
 */
export default function EnquiryForm({
  source,
  focus = '',
  messagePlaceholder = 'What channels are you focused on? Tell us about your creative goals...',
  submitLabel = 'Submit Details',
  id,
  onSuccess,
}) {
  const [submitted, setSubmitted] = useState(false);
  const [sending, setSending] = useState(false);
  const [formError, setFormError] = useState('');
  const [formData, setFormData] = useState({ name: '', email: '', phone: '', company: '', message: '' });
  // Honeypot — off-screen field only bots fill. Must match HONEYPOT_FIELD in src/services/leadSpam.js.
  const [websiteUrl, setWebsiteUrl] = useState('');
  // Signed load-time token; the server rejects forms submitted too fast after it.
  const formToken = useRef(null);

  useEffect(() => {
    fetch('/api/public/leads/token')
      .then(r => r.json())
      .then(d => { formToken.current = d.token; })
      .catch(() => {});
  }, []);

  const set = (field) => (e) => setFormData({ ...formData, [field]: e.target.value });

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSending(true);
    setFormError('');
    try {
      const res = await fetch('/api/public/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...formData,
          ...(focus ? { focus } : {}),
          source,
          token: formToken.current,
          website_url: websiteUrl,
          came_from: cameFrom(),
        }),
      });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error || FALLBACK_ERROR);
      }
      if (typeof window.gtag === 'function') window.gtag('event', 'generate_lead', { method: 'form', lead_source: source });
      setSubmitted(true);
      onSuccess?.();
    } catch (err) {
      setFormError(err.message || FALLBACK_ERROR);
    } finally {
      setSending(false);
    }
  };

  if (submitted) {
    return (
      <div className="enquiry-panel enquiry-thanks" id={id} role="status">
        <div className="enquiry-thanks-pill">
          <span className="enquiry-thanks-dot" />
          Transmission Received
        </div>
        <h3>Thank You, {formData.name}</h3>
        <p>We have received your details. One of our creative operations leads will reach out to you within 24 hours.</p>
      </div>
    );
  }

  return (
    <form className="enquiry-panel enquiry-form" id={id} onSubmit={handleSubmit}>
      <label className="enquiry-field">
        <span>Name *</span>
        <input type="text" placeholder="Enter your name" value={formData.name} onChange={set('name')} required autoComplete="name" />
      </label>

      <label className="enquiry-field">
        <span>Email Address *</span>
        <input type="email" placeholder="name@company.com" value={formData.email} onChange={set('email')} required autoComplete="email" />
      </label>

      <label className="enquiry-field">
        <span>Phone Number *</span>
        <input type="tel" inputMode="tel" placeholder="+91 98765 43210" value={formData.phone} onChange={set('phone')} required autoComplete="tel" pattern="\+?[0-9 \(\)\-.]{7,30}" title="Phone number, e.g. +91 98765 43210" />
      </label>

      <label className="enquiry-field">
        <span>Company Name / Website</span>
        <input type="text" placeholder="e.g. Acme Agency" value={formData.company} onChange={set('company')} autoComplete="organization" />
      </label>

      <label className="enquiry-field">
        <span>What are your goals?</span>
        <textarea placeholder={messagePlaceholder} value={formData.message} onChange={set('message')} rows="4" />
      </label>

      <div aria-hidden="true" className="enquiry-honeypot">
        <label>
          Leave this field empty
          <input type="text" name="website_url" tabIndex={-1} autoComplete="off" value={websiteUrl} onChange={e => setWebsiteUrl(e.target.value)} />
        </label>
      </div>

      {formError && <div role="alert" className="enquiry-error">{formError}</div>}

      <button type="submit" className="enquiry-submit" disabled={sending}>
        {sending ? 'Sending…' : <>{submitLabel} <ArrowRight size={16} /></>}
      </button>
      <p className="enquiry-consent">
        By submitting, you agree to our <a href="/privacy-policy" target="_blank" rel="noopener">Privacy Policy</a>.
      </p>
    </form>
  );
}
