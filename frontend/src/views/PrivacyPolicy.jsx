import React from 'react';
import LegalPage, { H2, H3, P, UL, A, In, Mail } from '../components/LegalPage';

/**
 * Privacy Policy. Keep it true to what the site does: if a form field, a
 * tracker (index.html gtag, src/lib/metaPixel.js) or where leads go
 * (src/routes/publicLeads.js) changes, change this page too.
 */
export default function PrivacyPolicy() {
  return (
    <LegalPage
      title="Privacy Policy"
      seoTitle="Privacy Policy | Hyphening Media"
      description="How Hyphening Media (Hyphening Marketing LLP) collects, uses and protects personal data on hypheningmedia.com."
      path="/privacy-policy"
      effectiveDate="11 December 2026"
    >
      <P>
        This policy explains how Hyphening Media, the trading name of Hyphening Marketing LLP
        ("Hyphening Media", "we", "us"), handles personal data when you visit hypheningmedia.com
        or contact us through it. We are based in Bengaluru, Karnataka, India, and we process
        personal data under the Digital Personal Data Protection Act, 2023 and the Information
        Technology Act, 2000.
      </P>

      <H2>1. What we collect</H2>
      <H3>When you send an enquiry</H3>
      <P>Our enquiry forms ask for:</P>
      <UL items={[
        'your name, email address and phone number (required);',
        'your company name and a message (optional);',
        'which page or form the enquiry came from, the ad or link that brought you, and when it was sent.',
      ]} />
      <P>
        To keep spam out, we may also check how long ago your email address's domain was
        registered. This uses public domain-registration (WHOIS) records and does not involve
        your mailbox.
      </P>

      <H3>When you browse the site</H3>
      <UL items={[
        <>
          <strong>Google Analytics.</strong> We use Google Analytics to see how many people
          visit, which pages they read and how they found us. Google sets cookies and receives
          data such as your IP address, device, browser and the pages you view.
        </>,
        <>
          <strong>Meta Pixel.</strong> On our Web Development page only, we use the Meta
          (Facebook) Pixel to measure our ads. It records that you viewed the page and, if
          you send an enquiry from it, that an enquiry was sent. It does not receive the
          contents of the form.
        </>,
        <>
          <strong>Server logs.</strong> Like most websites, our servers record basic technical
          information (IP address, browser, the page requested, time) for security and to fix
          problems.
        </>,
      ]} />

      <H3>Clients using the client portal</H3>
      <P>
        If you are a client, you may use a private portal link to review work and, if you
        choose to, grant us access to your analytics or search accounts. We use that access
        only to deliver the services you have engaged us for, under the terms of our agreement
        with you.
      </P>

      <H2>2. Why we use it</H2>
      <UL items={[
        'to reply to your enquiry and discuss the work you are interested in;',
        'to deliver services to our clients;',
        'to understand and improve how the site performs, and to measure our advertising;',
        'to keep the site secure and stop spam and abuse;',
        'to meet our legal, tax and accounting obligations.',
      ]} />
      <P>
        By submitting an enquiry form you consent to us using the details you give for these
        purposes. We do not sell your personal data, and we do not add you to a marketing
        mailing list just because you sent an enquiry. We may send a few emails about the enquiry
        itself, and you can stop them at any time by replying.
      </P>

      <H2>3. Who we share it with</H2>
      <P>We share personal data only with service providers who help us run the site and our business:</P>
      <UL items={[
        'Amazon Web Services, which hosts our website and database;',
        'Google, for Google Analytics;',
        'Meta Platforms, for the Meta Pixel on the Web Development page;',
        'our email provider, when we correspond with you.',
      ]} />
      <P>
        These providers may store or process data outside India. We may also disclose personal
        data when the law requires it, or to protect our rights, our clients or the public.
      </P>

      <H2>4. How long we keep it</H2>
      <P>
        We keep enquiry details for up to 24 months after our last contact with you, unless you
        become a client, in which case we keep them for as long as the relationship lasts and
        as required by law afterwards. Analytics data is kept according to the retention
        settings of Google and Meta. You can ask us to delete your details sooner (see below).
      </P>

      <H2>5. Cookies</H2>
      <P>
        Google Analytics and, on the Web Development page, the Meta Pixel set cookies or similar
        identifiers in your browser. You can block or delete cookies in your browser settings,
        and you can opt out of Google Analytics with
        Google's <A href="https://tools.google.com/dlpage/gaoptout">browser add-on</A>. Blocking
        cookies does not stop you using the site or sending an enquiry.
      </P>

      <H2>6. Your rights</H2>
      <P>You can ask us to:</P>
      <UL items={[
        'tell you what personal data we hold about you and how we use it;',
        'correct or complete it;',
        'erase it, where we no longer need to keep it;',
        'withdraw your consent, after which we will stop using the data for that purpose;',
        'nominate someone to exercise these rights on your behalf if you die or become unable to.',
      ]} />
      <P>
        Email <Mail /> and we will reply within 30 days. We may need to confirm your identity
        first.
      </P>

      <H2>7. Security</H2>
      <P>
        We use reasonable technical and organisational safeguards, including encrypted
        connections (HTTPS) and restricted access to our systems. No system is completely
        secure, and if a breach affects your personal data we will notify you and the
        authorities as the law requires.
      </P>

      <H2>8. Children</H2>
      <P>
        This site is meant for businesses. It is not directed at anyone under 18, and we do not
        knowingly collect their personal data.
      </P>

      <H2>9. Grievances and contact</H2>
      <P>
        If you have a question or a complaint about how we handle personal data, contact our
        grievance officer, Deepanjan, at <Mail />. If you are not satisfied with our response,
        you may complain to the Data Protection Board of India.
      </P>

      <H2>10. Changes</H2>
      <P>
        We may update this policy. The date at the top shows when it last changed. Please also
        read our <In to="/terms">Terms and Conditions</In>.
      </P>
    </LegalPage>
  );
}
