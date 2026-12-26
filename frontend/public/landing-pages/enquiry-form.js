/*
 * Enquiry form for the static landing pages (the React pages use
 * frontend/src/components/EnquiryForm.jsx). Wires up every
 * <form data-enquiry-source="..."> on the page: fetches the load-time token,
 * posts to /api/public/leads, and shows the result. Leads land in the
 * dashboard's Leads tab. The source must be allowed by SOURCES in
 * src/routes/publicLeads.js.
 */
(function () {
  var FALLBACK = 'Could not send. Please email deepanjan@hypheningmedia.com.';

  // Which ad or link brought them. Same rules as frontend/src/utils/cameFrom.js.
  function cameFrom() {
    try {
      var q = new URLSearchParams(window.location.search);
      var click = q.has('fbclid') ? 'meta' : (q.has('gclid') || q.has('gbraid') || q.has('wbraid')) ? 'google' : '';
      var found = { source: q.get('utm_source') || '', medium: q.get('utm_medium') || '', campaign: q.get('utm_campaign') || '', content: q.get('utm_content') || '', click: click, page: window.location.pathname };
      if (found.source || found.medium || found.campaign || found.content || click) window.sessionStorage.setItem('hm_came_from', JSON.stringify(found));
      return JSON.parse(window.sessionStorage.getItem('hm_came_from')) || undefined;
    } catch (e) { return undefined; }
  }
  cameFrom();

  function wire(form) {
    var token = null;
    var button = form.querySelector('button[type="submit"]');
    var errorBox = form.querySelector('[data-enquiry-error]');
    var buttonLabel = button ? button.textContent : '';

    // Consent line under the submit button, added here so every landing page gets it.
    if (button && !form.querySelector('.enquiry-consent')) {
      var consent = document.createElement('p');
      consent.className = 'enquiry-consent';
      consent.appendChild(document.createTextNode('By submitting, you agree to our '));
      var link = document.createElement('a');
      link.href = '/privacy-policy';
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Privacy Policy';
      consent.appendChild(link);
      consent.appendChild(document.createTextNode('.'));
      button.insertAdjacentElement('afterend', consent);
    }

    fetch('/api/public/leads/token')
      .then(function (r) { return r.json(); })
      .then(function (d) { token = d.token; })
      .catch(function () {});

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var fd = new FormData(form);
      var body = {
        name: fd.get('name') || '',
        email: fd.get('email') || '',
        phone: fd.get('phone') || '',
        company: fd.get('company') || '',
        message: fd.get('message') || '',
        source: form.getAttribute('data-enquiry-source'),
        token: token,
        website_url: fd.get('website_url') || '',
        came_from: cameFrom(),
      };
      var focus = form.getAttribute('data-enquiry-focus');
      if (focus) body.focus = focus;

      if (errorBox) { errorBox.textContent = ''; errorBox.hidden = true; }
      if (button) { button.disabled = true; button.textContent = 'Sending…'; }

      fetch('/api/public/leads', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
        .then(function (res) {
          if (res.ok) return null;
          return res.json().catch(function () { return {}; }).then(function (d) {
            throw new Error(d.error || FALLBACK);
          });
        })
        .then(function () {
          if (typeof window.gtag === 'function') window.gtag('event', 'generate_lead', { method: 'form', lead_source: body.source });
          var thanks = document.createElement('div');
          thanks.className = 'enquiry-panel enquiry-thanks';
          thanks.setAttribute('role', 'status');
          var h = document.createElement('h3');
          h.textContent = 'Thank you, ' + body.name;
          var p = document.createElement('p');
          p.textContent = 'We have received your details. One of our team will reach out within 24 hours.';
          thanks.appendChild(h);
          thanks.appendChild(p);
          form.replaceWith(thanks);
        })
        .catch(function (err) {
          if (errorBox) { errorBox.textContent = (err && err.message) || FALLBACK; errorBox.hidden = false; }
          if (button) { button.disabled = false; button.textContent = buttonLabel; }
        });
    });
  }

  var forms = document.querySelectorAll('form[data-enquiry-source]');
  for (var i = 0; i < forms.length; i++) wire(forms[i]);
})();
