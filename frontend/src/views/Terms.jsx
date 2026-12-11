import React from 'react';
import LegalPage, { H2, P, UL, In, Mail } from '../components/LegalPage';

/** Terms and Conditions for using hypheningmedia.com (not client contracts). */
export default function Terms() {
  return (
    <LegalPage
      title="Terms and Conditions"
      seoTitle="Terms and Conditions — Hyphening Media"
      description="The terms for using hypheningmedia.com, the website of Hyphening Media (Hyphening Marketing LLP)."
      path="/terms"
      effectiveDate="11 December 2026"
    >
      <P>
        These terms govern your use of hypheningmedia.com (the "site"), run by Hyphening Marketing
        LLP, trading as Hyphening Media ("we", "us"), of Bengaluru, Karnataka, India. By using
        the site you agree to them. If you do not agree, please do not use the site.
      </P>

      <H2>1. Our services</H2>
      <P>
        The site describes our marketing, content, production and development services. Nothing
        on it is an offer that becomes a contract when you accept it. Any work we do for you is
        governed by a separate written proposal, agreement or statement of work signed by both
        sides. If that agreement conflicts with these terms, the agreement wins.
      </P>

      <H2>2. Enquiries</H2>
      <P>
        When you send us an enquiry, please give accurate details and only send information you
        are entitled to share. Sending an enquiry does not create a client relationship or
        oblige either side to work together. How we handle your details is explained in
        our <In to="/privacy-policy">Privacy Policy</In>.
      </P>

      <H2>3. Content and intellectual property</H2>
      <P>
        The site's text, design, graphics, videos, code and logos belong to us or to the people
        who licensed them to us. Work shown in our portfolio and case studies may belong to our
        clients and appears with their permission. You may view and share links to the site for
        your own non-commercial use. You may not copy, republish, sell or adapt its content
        without our written permission, except for short quotes with credit and a link.
      </P>

      <H2>4. Acceptable use</H2>
      <P>You agree not to:</P>
      <UL items={[
        'use the site for anything unlawful, or to send spam or false enquiries;',
        'try to gain unauthorised access to the site, its servers, the client portal or any account;',
        'interfere with the site, for example by overloading it or introducing malicious code;',
        'scrape or copy the site in bulk by automated means, other than ordinary search-engine indexing.',
      ]} />

      <H2>5. Client portal</H2>
      <P>
        Portal links are private to the client they were issued to. Keep yours confidential and
        tell us straight away if you think someone else has it. Use of the portal is also
        subject to your agreement with us.
      </P>

      <H2>6. Information, not advice</H2>
      <P>
        Our blog, guides and case studies are general information. They are not professional
        advice for your situation, and past results for one client are not a promise of results
        for another. We try to keep the site accurate and current but do not guarantee that it
        is complete, error-free or always available.
      </P>

      <H2>7. Links to other sites</H2>
      <P>
        The site links to other websites and platforms, such as social networks and our clients'
        sites. We do not control them and are not responsible for their content or their privacy
        practices.
      </P>

      <H2>8. Liability</H2>
      <P>
        The site is provided "as is". To the fullest extent the law allows, we are not liable for
        any indirect or consequential loss, or for loss of profit, data or business, arising from
        your use of the site or your reliance on its content. Nothing in these terms limits
        liability that cannot be limited by law.
      </P>

      <H2>9. Indemnity</H2>
      <P>
        If you breach these terms, you agree to compensate us for reasonable losses and costs
        that result from that breach.
      </P>

      <H2>10. Governing law</H2>
      <P>
        These terms are governed by the laws of India. The courts in Bengaluru, Karnataka have
        exclusive jurisdiction over any dispute about them or the site.
      </P>

      <H2>11. Changes</H2>
      <P>
        We may update these terms. The date at the top shows when they last changed, and using
        the site after a change means you accept the new version.
      </P>

      <H2>12. Contact</H2>
      <P>Questions about these terms: <Mail />.</P>
    </LegalPage>
  );
}
