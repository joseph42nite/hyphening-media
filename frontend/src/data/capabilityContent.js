// Plain-language copy for each /capabilities/:slug page: the opening answer,
// what each deliverable is for (same order as `deliverables` in pillarsData.js),
// FAQs, a case study where one fits, and related reading. Rendered for visitors
// by views/Capabilities.jsx and for crawlers by src/services/prerender.js, so
// both read the same words. Only add claims or numbers we can back up.

// Bump when the copy on the capability pages changes.
export const CAPABILITIES_UPDATED = '2026-12-25';

const DENTALCHEMY = '/case-studies/how-we-competed-with-large-corporate-chains-on-google-ads-the-dentalchemy-case-study';
const DR_DIVYA = '/case-studies/how-dr-divya-sharma-became-chatgpts-top-answer-for-best-dermatologist-in-whitefield';

const COST = {
  q: 'How much does it cost?',
  a: (depends) => `We don't publish a fixed price list, because the cost depends on ${depends}. Tell us what you need in the enquiry form and we'll reply within 24 hours.`,
};

export const CAPABILITY_CONTENT = {
  'content-strategy': {
    seo: {
      title: 'Content Strategy Services in Bengaluru | Hyphening Media',
      h1: 'Content Strategy Services in Bengaluru',
      description: 'Audience research, monthly content plans, scripts and hooks for D2C, B2B, F&B and healthcare brands, from Hyphening Media in Bengaluru.',
    },
    question: 'What is content strategy, and what does it include?',
    answer: 'Content strategy is deciding what a brand should publish, for whom and why, before anyone picks up a camera. Ours includes audience and competitor research, a monthly plan, scripts with opening hooks, a posting schedule and a review of results, so each month\'s content is based on what worked in the last one.',
    uses: ['Everyone knows what is being made and when', 'Give people a reason to keep watching', 'Shoot days run from a finished script', 'Posts go out when your audience is online', 'Find topics your competitors have missed'],
    who: 'It suits D2C, B2B, F&B and healthcare brands that post regularly but can\'t say which posts bring in customers. If you already have a team filming content, we can supply the plan and scripts and leave production with you.',
    faqs: [
      ['How is a content strategy different from a content calendar?', 'A calendar lists what will be posted and when. A strategy also explains why each piece exists, who it is for and how you will judge it. We write both, and use each month\'s results to plan the next.'],
      ['How do you decide what to make content about?', 'We read audience comments, search queries and competitor gaps to find the questions your ideal clients are already asking. Those questions become the topics, and the scripts answer them.'],
      ['What do you need from us to start?', 'The number you want to move, access to your current channels, and a conversation about your customers and your voice. We write that down once, so every script starts from the same place.'],
      ['Can you write healthcare content?', 'Yes. For clinics and dental practices we publish educational content only: no testimonials, no before-and-after images, no outcome promises and no superlatives. Every claim is tied to a source.'],
      [COST.q, COST.a('how many pieces you need each month and whether we also shoot and edit them')],
    ],
    caseStudy: { href: DR_DIVYA, label: 'Dr. Divya Sharma case study', text: 'For a dermatology clinic in Whitefield, we reviewed the medical claims on the site, added PubMed references and published treatment guides under the doctor\'s own name.' },
    related: [
      ['Why D2C brands need a content engine, not a content calendar', '/blog/why-d2c-brands-need-a-content-engine-not-a-content-calendar'],
      ['How one shoot becomes thirty assets', '/blog/content-repurposing-workflow-one-shoot-thirty-assets'],
    ],
  },
  'video-production': {
    question: 'What does a video production company do?',
    answer: 'A video production company takes a video from idea to finished file: script, storyboard, filming, editing, sound and colour. Hyphening Media does all of it from Bengaluru, for short-form video such as Reels and Shorts and for longer brand films. Every video is delivered in the shapes your channels need.',
    uses: ['Brand films, interviews and product shots', 'Reels, Shorts and ads made for phones', 'Explain a product or idea that is hard to film', 'Clear voices and sound on any device', 'One edit ready for every channel'],
    who: 'It suits brands that need video regularly, and want the people making it to know how it will be used. If you need a single film, we can do that too, from the storyboard to the final export.',
    section: {
      id: 'd2c-video',
      title: 'D2C product video and ad film production in Bengaluru',
      paragraphs: [
        'A D2C brand rarely needs one perfect film. It needs several videos with different jobs: an ad that stops someone scrolling, a product-page clip that answers a doubt, and a longer film that explains the brand.',
        'We plan those together and shoot them in the same session. Each ad gets more than one opening, so you can test which one works, and the footage is cut into vertical, widescreen and square versions.',
        'If we also run your campaigns, the results go straight into the next script.',
      ],
      links: [['D2C marketing agency in Bengaluru', '/landing-pages/d2c-marketing-agency-bengaluru'], ['Campaign management', '/capabilities/campaign-management']],
    },
    faqs: [
      ['What kinds of video do you make?', 'Short-form video for Instagram Reels and YouTube Shorts, ad films, product videos, interviews, founder videos and longer brand films, plus motion graphics.'],
      ['Do you write the script too?', 'Yes. Scripts, shot lists, mood boards and lighting plans are agreed with you before filming starts, so there are no surprises on the day.'],
      ['Which formats will I get?', 'Vertical 9:16 for Reels and Shorts, widescreen 16:9 for YouTube and your website, and square 1:1 for feeds, all exported from the same edit.'],
      [COST.q, COST.a('the number of videos, shoot days, locations and how much motion graphics work is involved')],
    ],
    related: [
      ['Budgeting brand video: what to plan, shoot and skip', '/blog/budgeting-brand-video-what-to-plan-shoot-skip-india'],
      ['How one shoot becomes thirty assets', '/blog/content-repurposing-workflow-one-shoot-thirty-assets'],
      ['Short-form video marketing in India', '/blog/short-form-video-marketing-in-india-2026-the-highest-roi-channel-your-brand-is-underusing'],
    ],
  },
  'social-media-ops': {
    question: 'What does a social media marketing agency do?',
    answer: 'A social media marketing agency runs a brand\'s channels day to day: planning and publishing posts, replying to comments and messages, and reporting on what is working. Hyphening Media does this for Instagram, YouTube and LinkedIn from Bengaluru. We can make the content as well, so one team owns the whole channel.',
    uses: ['Your channels stay active without your team posting', 'People who comment get an answer', 'Buying questions reach your sales team', 'Use new formats while they are still fresh', 'See each week what moved and why'],
    who: 'It suits founders and small marketing teams who want one owner for their channels. You approve content before it goes out, and we handle the publishing, replies and reporting.',
    faqs: [
      ['Which platforms do you manage?', 'Instagram, YouTube and LinkedIn. We suggest starting with the ones your customers already use, rather than being everywhere at once.'],
      ['Do I approve posts before they go live?', 'Yes. Content is loaded in batches for you to review, and nothing is published until you have approved it.'],
      ['Do you reply to comments and messages?', 'Yes. We agree your tone of voice, response rules and approved wording first. Questions from likely buyers are passed on to your sales team.'],
      [COST.q, COST.a('how many channels we run, how often you post and whether we make the content')],
    ],
    related: [
      ['Social media agency or in-house team: what each costs a D2C brand', '/blog/social-media-agency-vs-in-house-cost-d2c-brand'],
      ['A social media approval workflow', '/blog/social-media-approval-workflow'],
    ],
  },
  'web-development': {
    question: 'What does a website development company do?',
    answer: 'A website development company plans, designs, builds and launches websites and web apps. Hyphening Media builds custom sites, online stores and landing pages in Bengaluru using React and Next.js, with a content system your team can edit. We build for phones and speed first, because slow pages lose enquiries.',
    uses: ['Pages that load quickly and can grow with you', 'Show a product in a way a photo can\'t', 'Turn more visits into enquiries and orders', 'Your team can change text without a developer', 'Protect visitors and stay online'],
    who: 'It suits brands whose ads and social posts have nowhere good to land, and businesses that have outgrown a template. A small site or a single landing page is a fine place to start.',
    faqs: [
      ['Should I use Shopify or a custom website?', 'It depends on your catalogue, checkout and budget. Shopify gets a standard store live sooner. A custom build makes sense when your buying journey doesn\'t fit a template. Our Shopify comparison below goes through the choice.'],
      ['Will I be able to update the site myself?', 'Yes. We connect a content management system so your team can edit pages and publish posts without touching code.'],
      ['Do you build landing pages for ads?', 'Yes. We match the page to the ad, keep the form short and set up tracking, so you can see which campaign each enquiry came from.'],
      [COST.q, COST.a('the number of pages, the features you need and which systems the site has to connect to')],
    ],
    caseStudy: { href: DENTALCHEMY, label: 'DentAlchemy case study', text: 'For a single-branch dental clinic, we replaced a slow landing page with mobile-first pages and gave every form fill a fixed place to land.' },
    related: [
      ['D2C marketing agency in Bengaluru', '/landing-pages/d2c-marketing-agency-bengaluru'],
      ['Shopify or a custom website: how D2C brands should decide', '/blog/shopify-vs-custom-website-how-d2c-brands-should-decide'],
      ['What to fix on a landing page before spending more on ads', '/blog/d2c-landing-page-optimization-fix-before-spending-more-on-ads'],
    ],
  },
  'app-development': {
    question: 'What does an app development company do?',
    answer: 'An app development company designs, builds, tests and launches mobile apps, then helps keep them running. Hyphening Media builds iOS and Android apps from Bengaluru, either with one shared codebase or natively for each platform. The work covers screen design, the backend, notifications and submission to both app stores.',
    uses: ['One codebase for iPhone and Android', 'Screens that are easy to use with one hand', 'The app keeps working on a poor connection', 'Bring people back at a useful moment', 'Get through app store review'],
    who: 'It suits businesses with customers who come back often, such as members, regular buyers or field teams. If people will only visit once or twice, a good mobile website is usually the better first step, and we will say so.',
    faqs: [
      ['Should I build one app or separate iOS and Android apps?', 'Most businesses are well served by one shared codebase in React Native or Flutter, because features are built once. Separate native apps make sense when you rely heavily on device hardware.'],
      ['Can I see the app while it is being built?', 'Yes. We work in two-week sprints and share test builds with your team, so you can use the app and give feedback long before launch.'],
      ['Do you submit the app to the App Store and Google Play?', 'Yes. We handle certificates, store listings, review questions and the submission itself, and set up analytics so you can see how people use the app.'],
      [COST.q, COST.a('the number of screens, the features, and whether you need a new backend or have one already')],
    ],
    related: [['Web development', '/capabilities/web-development'], ['Brand development', '/capabilities/brand-development']],
  },
  'performance-analytics': {
    seo: {
      title: 'Marketing Performance Analytics | Hyphening Media, Bengaluru',
      h1: 'Marketing Performance Analytics',
      description: 'Conversion tracking, attribution and marketing dashboards that show what each enquiry and customer costs. By Hyphening Media, Bengaluru.',
    },
    question: 'What is marketing performance analytics?',
    answer: 'Marketing performance analytics shows which marketing brings in enquiries and sales, and what each one costs. It includes setting up tracking, connecting ad spend to orders or bookings, and putting the results in a dashboard. Hyphening Media does the setup, checks the data and explains what to change.',
    uses: ['Record conversions that browsers miss', 'See spend and sales in one place', 'Know which channels help a sale happen', 'Judge a channel by profit, not first orders', 'Fix the step where people drop out'],
    who: 'It suits brands that spend on ads but don\'t trust their numbers, and teams that wait for a monthly PDF to find out what happened. We can work on tracking alone, without running your campaigns.',
    faqs: [
      ['What do your reports show?', 'Click-through rate, conversions, organic reach and cost per acquisition, measured against enquiries and bookings. We leave out numbers that only look good.'],
      ['Can I see results without waiting for a report?', 'Yes. Clients get a private portal with results by platform, updated daily, so a campaign can be changed while it is still running.'],
      ['What is included in the client portal?', 'Clients get a private online portal, with an optional PIN. In it you can review and approve scripts or send them back with comments, see the upcoming posting calendar, and check Instagram and YouTube results for each post. You can also track leads, bookings and the campaign they came from, read monthly SEO reports, reply to Instagram and YouTube comments, update your brand and voice details, and download invoices. What you see depends on the services you take and the accounts you connect. Custom BI dashboards are a separate service.'],
      ['Why do Meta, Google and my store show different sales numbers?', 'Each platform counts a sale by its own rules, and more than one can claim the same order. We compare them against your actual orders or bookings and agree on one figure to steer by.'],
      [COST.q, COST.a('how many platforms and tools need connecting, and the state of your current tracking')],
    ],
    caseStudy: { href: DENTALCHEMY, label: 'DentAlchemy case study', text: 'DentAlchemy\'s Google Tag Manager setup was misconfigured, so its tracking was unreliable. We rebuilt it so page views, clicks and form fills are tracked properly.' },
    related: [
      ['Marketing attribution for D2C brands: GA4 and UTM setup', '/blog/marketing-attribution-for-d2c-brands-ga4-utm-setup'],
      ['Real-time dashboards or monthly reports?', '/blog/real-time-dashboards-vs-monthly-reports-d2c-marketing-decisions'],
    ],
  },
  'campaign-management': {
    seo: {
      title: 'Campaign Management Services in Bengaluru | Hyphening Media',
      h1: 'Campaign Management Services in Bengaluru',
      description: 'Meta, Google and YouTube campaigns planned, made and managed by one team, measured against enquiries, bookings and cost per acquisition.',
    },
    question: 'What is campaign management?',
    answer: 'Campaign management is planning, launching and improving marketing campaigns so the budget goes to what brings in customers. Hyphening Media runs paid campaigns on Meta, Google, YouTube and LinkedIn. We make the ads, choose the audiences, match the landing pages and report against enquiries, bookings and cost per acquisition.',
    uses: ['One team looks after every ad platform', 'Find out which ad works before spending more', 'Show people a message that fits where they are', 'The page delivers what the ad promised', 'Spend more only where it is paying off'],
    who: 'It suits brands that already sell and want more enquiries or orders at a cost they can live with. If your tracking or landing page is the real problem, we fix that before raising the budget.',
    faqs: [
      ['Which ad platforms do you manage?', 'Meta (Instagram and Facebook), Google Search, YouTube and LinkedIn. We choose based on where your customers look, not on a fixed package.'],
      ['Do you make the ads too?', 'Yes. We script, shoot and edit the ads ourselves, so a losing ad can be replaced with a new angle by the same team that saw it lose.'],
      ['How do you judge whether a campaign worked?', 'By enquiries, bookings and cost per acquisition. If a campaign produces views and no leads, the report says so.'],
      [COST.q, COST.a('your ad budget, the number of platforms and how many new ads you need each month')],
    ],
    caseStudy: { href: DENTALCHEMY, label: 'DentAlchemy case study', text: 'A single dental clinic was competing with national chains on Google Ads. We rebuilt tracking, made mobile-first landing pages and split the account into 9+ ad sets, each aimed at one type of search.' },
    related: [
      ['D2C marketing agency in Bengaluru', '/landing-pages/d2c-marketing-agency-bengaluru'],
      ['Meta ads creative testing: a framework for D2C brands', '/blog/meta-ads-creative-testing-framework-d2c-brands'],
      ['Conversion campaigns or reach: what performance should mean', '/blog/conversion-optimized-campaigns-vs-reach-what-performance-should-actually-mean'],
    ],
  },
  'brand-development': {
    question: 'What does a branding agency do?',
    answer: 'A branding agency works out what a business should be known for, then gives it a consistent look and voice. Hyphening Media\'s brand development covers positioning, logo, typography, colour and tone of voice. You receive one brand book that your team, designers and suppliers can all work from.',
    uses: ['Say clearly why someone should choose you', 'Look the same on packaging, ads and screens', 'Everyone writes in the same voice', 'Ready-made designs for daily use', 'Anyone can find the right logo or colour'],
    who: 'It suits new brands about to launch, and established ones whose website, packaging and social posts no longer look related. You can start with positioning alone, or have us build the whole system.',
    faqs: [
      ['Is branding just a logo?', 'No. A logo is one part. A brand identity is a system for making decisions: which words, colours, type and images fit, and which don\'t.'],
      ['What do I get at the end?', 'A brand book with your positioning, logo files, typography, colours, tone-of-voice guide and usage rules, kept online so your team can download what it needs.'],
      ['Can you refresh a brand without starting again?', 'Yes. We look at what customers already recognise, keep that, and fix the parts that are inconsistent or out of date.'],
      [COST.q, COST.a('whether you need positioning, identity or both, and how many designs you want made up')],
    ],
    related: [
      ['Building a visual system that holds up across platforms', '/blog/brand-identity-isnt-a-logo-building-a-visual-system-that-holds-up-across-platforms'],
      ['Brand management', '/blog/brand-management'],
    ],
  },
  'news-media-pr': {
    question: 'What does a PR agency do?',
    answer: 'A PR agency helps a business earn coverage in newspapers, magazines, websites and podcasts, rather than paying for an advert. Hyphening Media finds the story, prepares the founder, pitches relevant journalists and helps you use the coverage afterwards. Editors decide what they publish, so no honest agency can guarantee a placement.',
    uses: ['Reach readers who trust the publication', 'Make a founder\'s expertise visible', 'Announce real news clearly', 'Explain your work in more depth', 'Know what to say when something goes wrong'],
    who: 'It suits brands with something new to say: a launch, original data, an unusual founder story or an informed view on their industry. If there is no story yet, we will tell you and help you find one.',
    faqs: [
      ['Can you guarantee press coverage?', 'No. Journalists and editors make that decision. What we control is the strength of the story, who we pitch it to and how well prepared you are.'],
      ['What is the difference between PR and advertising?', 'With advertising you pay for the space and control the words. With PR a journalist chooses to cover you, so you control less, but readers often trust it more.'],
      ['How do you choose which journalists to contact?', 'We build a list of journalists who already write about your sector and pitch them individually, instead of sending one release to everyone.'],
      [COST.q, COST.a('how long you want us to run outreach, and how much writing and preparation is involved')],
    ],
    related: [['Brand development', '/capabilities/brand-development'], ['Case studies', '/case-studies']],
  },
};
