import { CAPABILITY_CONTENT } from './capabilityContent.js';

export const PILLARS_LIST = [
  {
    slug: 'content-strategy',
    number: '01',
    kanji: '戦略',
    kanjiRomaji: 'SENRYAKU',
    title: 'Content Strategy',
    tagline: 'Monthly plans, scripts and hooks built around what your customers ask',
    summary: 'We plan what your brand publishes each month, write the scripts and opening hooks, and set the posting schedule. Then we use the results to plan the next month.',
    image: '/capabilities/content-strategy.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Monthly Content Plan',
        desc: 'A calendar for every channel, built from what your audience searches for and what your business needs that month.'
      },
      {
        title: 'Opening Hooks',
        desc: 'Several first lines and first frames for each video, written to give people a reason to keep watching.'
      },
      {
        title: 'Scripts for Each Platform',
        desc: 'Separate scripts for Instagram Reels, YouTube Shorts and longer YouTube videos, because people watch them differently.'
      },
      {
        title: 'Posting Schedule',
        desc: 'Posting days and times based on when your own audience is online.'
      },
      {
        title: 'Competitor and Trend Research',
        desc: 'A regular look at what is working for others in your industry, and which topics nobody has covered well.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Audience Forensics & Niche Arbitrage',
        desc: 'We read comments, search queries and competitor gaps to find the exact questions your ideal clients are asking.'
      },
      {
        step: '02',
        title: 'Write the scripts',
        desc: 'Each script opens with a reason to watch, gets to the point quickly and ends with one clear next step.'
      },
      {
        step: '03',
        title: 'Plan the shoot',
        desc: 'We group scripts into batch shoot days, so one session produces many different assets.'
      },
      {
        step: '04',
        title: 'Review and repeat',
        desc: 'Each week we check where people stop watching. Topics that work get repeated and ones that don\'t get dropped.'
      }
    ],
    techStack: ['Notion Enterprise', 'TubeBuddy', 'VidIQ', 'Meta Insights', 'Custom Python Trend Scrapers'],
    editorial: `
### Why most content strategies fail

Most brand content is written for the brand. It announces things, uses the company's own language and looks like everyone else's. People scroll past it.

We start from the other end: what your customers ask, what they worry about and what they compare you with. If a post doesn't answer one of those, we question why it is being made.

### How we structure a video

Most of our short videos follow the same four steps:

1. **Hook:** a first line or image that tells the right person this is for them.
2. **Reason to stay:** the question or problem the video is going to settle.
3. **Answer:** something useful, in plain words, without padding.
4. **Next step:** one clear thing to do, such as send a message or read more.

Using the same structure each time also makes results easier to compare, because we can see which step lost people.
`
  },
  {
    slug: 'video-production',
    // Search title, H1 and meta description (Bengaluru keyword research, Dec 2026).
    // `title` stays the short pillar name used on cards, menus and schema.
    seo: {
      title: 'Video Production Company in Bengaluru | Hyphening Media',
      h1: 'Video Production Company in Bengaluru',
      description: 'Short-form and long-form video, from storyboard and on-site direction to colour grading, sound design and motion graphics. Hyphening Media, Bengaluru.',
    },
    number: '02',
    kanji: '映像',
    kanjiRomaji: 'EIZO',
    title: 'Video Production',
    tagline: 'Short-form and long-form video, from storyboard to final edit',
    summary: 'We plan, shoot and edit short-form and long-form video, from storyboards and on-site direction to colour grading, sound design and motion graphics.',
    image: '/capabilities/video-production.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'On-Location and Studio 4K Filming',
        desc: 'Filming in 4K with Sony FX cameras, prime lenses, wireless microphones and proper lighting.'
      },
      {
        title: 'Short-Form Editing',
        desc: 'Tight edits with on-screen text, made to be watched on a phone.'
      },
      {
        title: 'Motion Graphics and VFX',
        desc: 'Animated text, product interface mock-ups and 3D elements that help explain an idea.'
      },
      {
        title: 'Sound Design',
        desc: 'Clean voice recording, background sound and effects, mixed so speech is easy to follow.'
      },
      {
        title: 'Colour Grading and Exports',
        desc: 'Colour graded in DaVinci Resolve and exported in 9:16 vertical, 16:9 widescreen and 1:1 square.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Plan before filming',
        desc: 'Shot lists, mood boards, lighting plans and notes for whoever is on camera are agreed before the shoot.'
      },
      {
        step: '02',
        title: 'Film',
        desc: 'We direct on set, film from more than one angle and capture extra footage for the edit.'
      },
      {
        step: '03',
        title: 'Edit',
        desc: 'We build a rough cut, trim anything that drags, then add sound and on-screen text.'
      },
      {
        step: '04',
        title: 'Finish and deliver',
        desc: 'We balance the sound, finish the colour and export each file for the platform it is going to.'
      }
    ],
    techStack: ['DaVinci Resolve Studio', 'Adobe Premiere Pro', 'After Effects', 'Sony FX Cinema Line', 'Sennheiser & Rode Pro Audio'],
    editorial: `
### Good footage still needs good pacing

An expensive film can still fail on Instagram Reels if it takes too long to get going. A quick phone clip can hold attention but leave a buyer unsure about the brand.

We work between the two. The footage is properly lit, recorded and graded, and the edit is paced for the platform where people will watch it.

### How we edit

We cut pauses, repeated points and shots that add nothing. When we change the angle, add text or cut away to other footage, it is to make the point clearer.

Then we look at where viewers stop watching and use that in the next edit.
`
  },
  {
    slug: 'social-media-ops',
    // Search title, H1 and meta description (Bengaluru keyword research, Dec 2026).
    // `title` stays the short pillar name used on cards, menus and schema.
    seo: {
      title: 'Social Media Marketing Agency in Bengaluru | Hyphening Media',
      h1: 'Social Media Marketing Agency in Bengaluru',
      description: 'Daily posting, community management and weekly reporting across Instagram, YouTube and LinkedIn, from Hyphening Media in Bengaluru.',
    },
    number: '03',
    kanji: '運用',
    kanjiRomaji: 'UNYO',
    title: 'Social Media Ops',
    tagline: 'Daily posting, replies and reporting, run by one team',
    summary: 'We run your Instagram, YouTube and LinkedIn channels day to day: publishing posts, replying to comments and messages, and reporting each week on what is working.',
    image: '/capabilities/social-media-ops.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Daily Publishing',
        desc: 'Posts formatted for each platform, with the right tags, thumbnails and locations.'
      },
      {
        title: 'Community Management',
        desc: 'Replies to comments soon after a post goes up, in your brand\'s voice.'
      },
      {
        title: 'Direct Message Handling',
        desc: 'Messages sorted so that buying questions go straight to your sales team.'
      },
      {
        title: 'Trends and New Features',
        desc: 'A daily check on audio trends, platform changes and new formats, used when they suit your brand.'
      },
      {
        title: 'Weekly Reports',
        desc: 'A short report on follower growth, engagement and the topics that brought in enquiries.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Agree the voice',
        desc: 'We write down how your brand speaks, how to respond to common messages and which wording is approved.'
      },
      {
        step: '02',
        title: 'Load and approve',
        desc: 'Posts are loaded in batches for you to review. Nothing goes out until you approve it.'
      },
      {
        step: '03',
        title: 'Join the conversation',
        desc: 'We comment on relevant industry discussions and partner accounts, so the right people come across you.'
      },
      {
        step: '04',
        title: 'Review the month',
        desc: 'We go through the month\'s results with you and decide what to change in the next one.'
      }
    ],
    techStack: ['Metricool Enterprise', 'Meta Business Suite', 'YouTube Studio', 'LinkedIn Sales Navigator', 'Notion Channel CRM'],
    editorial: `
### More than scheduling posts

Scheduling ten posts on a Monday and leaving the channel alone for a week is not social media management. People comment, ask questions and expect an answer.

We stay with a post after it goes live. We reply to comments, answer messages and note the questions that keep coming up, because those often make good topics.

### Turning conversations into enquiries

Follower count doesn't tell you much about sales. We pay more attention to who is asking about price, availability or delivery.

Those conversations are passed to your sales team, with the context they need to follow up.
`
  },
  {
    slug: 'web-development',
    // Search title, H1 and meta description (Bengaluru keyword research, Dec 2026).
    // `title` stays the short pillar name used on cards, menus and schema.
    seo: {
      title: 'Website Development Company in Bengaluru | Hyphening Media',
      h1: 'Website Development Company in Bengaluru',
      description: 'Custom websites, web apps and high-converting storefronts built with React, Next.js and headless CMS, by Hyphening Media in Bengaluru.',
    },
    number: '04',
    kanji: '開発',
    kanjiRomaji: 'KAIHATSU',
    title: 'Web Development',
    tagline: 'Websites, online stores and landing pages that load fast',
    summary: 'We build custom websites, online stores, landing pages and interactive 3D pages with React, Next.js and Three.js, connected to a content system your team can edit.',
    image: '/capabilities/web-development.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Custom React and Next.js Sites',
        desc: 'Server-rendered websites and web apps that load quickly and are straightforward to extend.'
      },
      {
        title: 'Interactive 3D Pages',
        desc: '3D scenes and animation in the browser, built with Three.js, for when a photo isn\'t enough.'
      },
      {
        title: 'Landing Pages and Checkout',
        desc: 'Clear layouts, short forms that catch mistakes early, and a checkout with fewer steps.'
      },
      {
        title: 'CMS and API Integration',
        desc: 'A content management system your team can edit, connected to the other tools you use.'
      },
      {
        title: 'Hosting and Security',
        desc: 'Hosting on a global CDN with SSL, protection against common attacks and strict security headers.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Plan and prototype',
        desc: 'We map how visitors move through the site and design it in Figma before writing code.'
      },
      {
        step: '02',
        title: 'Build',
        desc: 'We build the site from reusable TypeScript and React components, so later changes are easier.'
      },
      {
        step: '03',
        title: 'Connect',
        desc: 'We connect the database, content system, webhooks and logins, and secure them.'
      },
      {
        step: '04',
        title: 'Test and launch',
        desc: 'We test speed with Google Lighthouse, check accessibility against WCAG and try the site on different browsers and devices.'
      }
    ],
    techStack: ['React', 'Next.js', 'TypeScript', 'Three.js / WebGL', 'Tailwind CSS', 'PostgreSQL', 'Node.js', 'Cloudflare Edge'],
    editorial: `
### Your website has a job to do

Ads, videos and press coverage all send people somewhere, and that is usually your website. If it is slow or unclear, the money spent getting them there is wasted.

So we start with what a visitor needs to do on each page, such as book, buy or ask a question, and design around that.

### Why we care about speed

People leave slow pages, especially on a phone. We compress images, render pages on the server and load heavy features only when they are needed.

That applies to 3D and animation too. If an effect slows the page down more than it helps, we leave it out.
`
  },
  {
    slug: 'app-development',
    // Search title, H1 and meta description (Bengaluru keyword research, Dec 2026).
    // `title` stays the short pillar name used on cards, menus and schema.
    seo: {
      title: 'App Development Company in Bengaluru | Hyphening Media',
      h1: 'App Development Company in Bengaluru',
      description: 'Native iOS, Android and cross-platform apps with push notifications, offline sync and scalable backends, built by Hyphening Media in Bengaluru.',
    },
    number: '05',
    kanji: '応用',
    kanjiRomaji: 'OYO',
    title: 'App Development',
    tagline: 'iOS and Android apps, from first screens to store launch',
    summary: 'We design and build native and cross-platform mobile apps for iOS and Android, including the backend, push notifications and app store submission.',
    image: '/capabilities/app-development.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'React Native and Flutter Apps',
        desc: 'One codebase that runs on both iPhone and Android, so features are built once.'
      },
      {
        title: 'Touch-Friendly Design',
        desc: 'Layouts that work with one thumb, with clear feedback when you tap or swipe.'
      },
      {
        title: 'Offline Use and Sync',
        desc: 'The app stores data on the phone, keeps working offline and syncs when the connection returns.'
      },
      {
        title: 'Push Notifications',
        desc: 'Notifications sent to the right group at the right moment, and not so often that people delete the app.'
      },
      {
        title: 'App Store Launch',
        desc: 'Certificates, store listings, translations and the review process for both app stores.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Plan the app',
        desc: 'We agree what people need to do in the app, then sketch the screens and the data behind them.'
      },
      {
        step: '02',
        title: 'Build in two-week sprints',
        desc: 'Every two weeks your team gets a new test build to try and comment on.'
      },
      {
        step: '03',
        title: 'Connect to the phone',
        desc: 'We add the device features you need, such as Face ID, camera, location and Apple Pay.'
      },
      {
        step: '04',
        title: 'Launch and measure',
        desc: 'We submit to the App Store and Google Play, and set up analytics to show how many people come back.'
      }
    ],
    techStack: ['React Native', 'Expo', 'Flutter', 'Swift / Kotlin', 'Supabase', 'Firebase Cloud Messaging', 'RevenueCat'],
    editorial: `
### Apps have to earn their place

People delete apps that are slow, confusing or rarely useful. Before we build anything, we ask what would make someone open the app a second time.

Then we get the basics right: quick loading, smooth scrolling and data that is ready when the app opens.

### Built to grow with you

The part users don't see matters as well. We choose a backend that suits the number of users you expect, and set it up so it can be extended later.

You don't need to pay for a system built for millions of people on the first day.
`
  },
  {
    slug: 'performance-analytics',
    number: '06',
    kanji: '解析',
    kanjiRomaji: 'KAISEKI',
    title: 'Performance Analytics',
    tagline: 'Know which marketing brings in customers, and what each one costs',
    summary: 'We set up tracking, dashboards and funnel reports that show what it costs to win a customer, what that customer is worth and which ads pay for themselves.',
    image: '/capabilities/performance-analytics.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Server-Side Tracking (GTM and CAPI)',
        desc: 'Conversions sent from your server as well as the browser, so fewer are lost to ad blockers and iOS privacy settings.'
      },
      {
        title: 'Marketing Dashboards',
        desc: 'Ad spend, CRM stages and Stripe or Shopify revenue in one place.'
      },
      {
        title: 'Attribution',
        desc: 'A view of the steps people take before they buy, from the first post they saw to the order.'
      },
      {
        title: 'Customer Value and Cost Reports',
        desc: 'Payback period, customer lifetime value and churn for each channel.'
      },
      {
        title: 'Conversion Rate Optimisation (CRO)',
        desc: 'Heatmaps, session recordings and A/B tests to find where people drop out.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Check the current tracking',
        desc: 'We look for missing conversions, events counted twice and revenue with no source.'
      },
      {
        step: '02',
        title: 'Set up server-side tracking',
        desc: 'We send conversions through your own server, with customer details hashed.'
      },
      {
        step: '03',
        title: 'Build the dashboard',
        desc: 'We bring the data together in one dashboard that works on desktop and mobile.'
      },
      {
        step: '04',
        title: 'Decide what to change',
        desc: 'Each week we go through the numbers with you and agree changes to ads and landing pages.'
      }
    ],
    techStack: ['Google Tag Manager Server', 'Meta CAPI', 'GA4', 'Mixpanel', 'Looker Studio', 'PostHog', 'BigQuery'],
    editorial: `
### Likes don't pay salaries

Views and likes are easy to report and hard to act on. The useful questions are how much an enquiry costs, how many become customers and whether those customers come back.

Browser tracking alone misses some of this, because ad blockers and privacy settings hide conversions. Server-side tracking recovers part of what is lost. No setup catches everything, so we also compare the numbers with your actual orders or bookings.

### Know what each rupee brings back

For a D2C brand in India, the useful questions are simple. How many rupees did it take to win this customer? Did they order again? Which channel did they come from?

We show ad spend, cost per order and repeat orders in rupees, over 30, 60 and 90 days. That way a slower channel isn't cut too early and a weak one isn't kept out of habit.

If the data isn't good enough to answer a question, we say so.
`
  },
  {
    slug: 'campaign-management',
    number: '07',
    kanji: '統合',
    kanjiRomaji: 'TOGO',
    title: 'Campaign Management',
    tagline: 'Paid campaigns judged on enquiries, bookings and cost per acquisition',
    summary: 'We plan, make and run paid campaigns on Meta, Google Ads and YouTube, test new ads regularly and move budget to the ones that bring in customers.',
    image: '/capabilities/campaign-management.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Paid Media Management',
        desc: 'Campaigns on Meta (Instagram and Facebook), Google Search, YouTube and LinkedIn, managed by hand.'
      },
      {
        title: 'Creative Testing',
        desc: 'New ads tested regularly, with different hooks, visuals, sound and on-screen text.'
      },
      {
        title: 'Audiences and Retargeting',
        desc: 'Different messages for people who are new, people who have shown interest and people who left something in the cart.'
      },
      {
        title: 'Offers and Landing Pages',
        desc: 'Each ad is paired with a landing page that makes the same offer.'
      },
      {
        title: 'Budget Increases',
        desc: 'Budget raised in steps, while we watch what each new customer costs.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Work out the offer',
        desc: 'We look at what your customers struggle with and how to explain your offer simply.'
      },
      {
        step: '02',
        title: 'Make the ads',
        desc: 'We produce several versions of each ad, with different openings, proof and calls to action.'
      },
      {
        step: '03',
        title: 'Test with a small budget',
        desc: 'We run the versions on a small budget first to see which ones bring results.'
      },
      {
        step: '04',
        title: 'Put more behind what works',
        desc: 'Budget moves to the best ads, and we keep making new ones before people tire of them.'
      }
    ],
    techStack: ['Meta Ads Manager', 'Google Ads', 'Stripe Sigma'],
    editorial: `
### The ad does much of the targeting

Ad platforms now find audiences largely on their own. What you control most is the ad: who it speaks to, what it shows and what it asks people to do.

A clear ad helps the platform find the right people. A vague one is hard to fix with settings.

### One team for the ads and the account

We film and edit the ads and run the account ourselves. When an ad stops working, the people who saw the numbers brief the next one.

We can't promise a result before testing. We can show you what was tried, what it cost and what we would do next.
`
  },
  {
    slug: 'brand-development',
    // Search title, H1 and meta description (Bengaluru keyword research, Dec 2026).
    // `title` stays the short pillar name used on cards, menus and schema.
    seo: {
      title: 'Branding Agency in Bengaluru | Hyphening Media',
      h1: 'Branding Agency in Bengaluru',
      description: 'Positioning, visual identity, typography, colour and tone-of-voice guides in one brand book, from Hyphening Media, a branding agency in Bengaluru.',
    },
    number: '08',
    kanji: '確立',
    kanjiRomaji: 'KAKURITSU',
    title: 'Brand Development',
    tagline: 'Positioning, visual identity and tone of voice in one brand book',
    summary: 'We work out what your brand should be known for, then design the logo, typography, colours and tone of voice to match, and put it all in one brand book.',
    image: '/capabilities/brand-development.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Brand Positioning',
        desc: 'What you offer, who it is for and why someone should choose you over the alternatives.'
      },
      {
        title: 'Visual Identity',
        desc: 'Logo, typography, colours and layouts that work at any size.'
      },
      {
        title: 'Tone-of-Voice Guide',
        desc: 'How your brand writes, which words it uses or avoids, and sample copy to follow.'
      },
      {
        title: 'Print and Digital Design',
        desc: 'Pitch decks, stationery, packaging concepts, clothing and ad templates.'
      },
      {
        title: 'Online Brand Book',
        desc: 'Guidelines your team can open anywhere, with logo files, colour codes and usage rules to download.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Listen first',
        desc: 'We talk to founders, your team and other stakeholders about why the business exists and where it is going.'
      },
      {
        step: '02',
        title: 'Explore directions',
        desc: 'We show you different visual directions with type, colour and references, and choose one together.'
      },
      {
        step: '03',
        title: 'Design the system',
        desc: 'We draw the logo and icons, check colour contrast and set the layout rules.'
      },
      {
        step: '04',
        title: 'Hand it over',
        desc: 'You get the finished brand book, and we take your team through how to use it.'
      }
    ],
    techStack: ['Figma', 'Adobe Illustrator', 'Photoshop', 'Glyphs', 'Brandfolder', 'Pitch'],
    editorial: `
### Why branding affects price

When two products look the same, people choose the cheaper one. A clear brand gives them another reason to choose, and makes you easier to remember next time.

That takes more than a logo. Colours, type, photos and wording all need to say the same thing, on the packaging as well as the website.

### Made to be used

A brand book only helps if people open it. We keep ours short and practical, with examples of what to do and what to avoid.

We also avoid leaning on design trends, so you aren't starting again in a year.
`
  },
  {
    slug: 'news-media-pr',
    // Search title, H1 and meta description (Bengaluru keyword research, Dec 2026).
    // `title` stays the short pillar name used on cards, menus and schema.
    seo: {
      title: 'PR Agency in Bengaluru | Hyphening Media',
      h1: 'PR Agency in Bengaluru',
      description: 'Press coverage, founder profiles, podcast placements and industry recognition for brands, from Hyphening Media, a PR agency in Bengaluru.',
    },
    number: '09',
    kanji: '広報',
    kanjiRomaji: 'KOHO',
    title: 'News Media Coverage & PR',
    tagline: 'Press coverage, founder profiles and podcast interviews',
    summary: 'We find the story in your business, pitch it to journalists who cover your sector and prepare you for interviews. Editors decide what they publish, so we don\'t promise placements.',
    image: '/capabilities/news-media-pr.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Media Outreach',
        desc: 'Individual pitches to journalists and editors at business, technology and culture publications.'
      },
      {
        title: 'Founder Profiles and Opinion Pieces',
        desc: 'Articles drafted with your founders, based on what they know, and pitched to suitable publications.'
      },
      {
        title: 'Press Releases',
        desc: 'Releases written around real news and sent out through a wire service.'
      },
      {
        title: 'Podcasts and Speaking',
        desc: 'Pitches for guest spots on business and industry podcasts, and at events.'
      },
      {
        title: 'Crisis Communications',
        desc: 'Media training and agreed messages, so you know what to say if something goes wrong.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Find the story',
        desc: 'We look at your milestones, data and opinions for something a journalist would want to cover.'
      },
      {
        step: '02',
        title: 'Build the media list',
        desc: 'We list journalists who already write about your sector, so every pitch is relevant.'
      },
      {
        step: '03',
        title: 'Prepare for interviews',
        desc: 'We help founders practise their main points and the difficult questions.'
      },
      {
        step: '04',
        title: 'Use the coverage',
        desc: 'We help you use published coverage on your website, in ads and in sales decks.'
      }
    ],
    techStack: ['Google Alerts', 'Notion PR CRM'],
    editorial: `
### Why press coverage is worth the effort

An advert is you talking about yourself. In an article, a journalist has decided you are worth writing about, and readers often trust that more.

It also means you can't buy it or control it. So we don't send the same release to hundreds of inboxes. We look for a story that suits a particular journalist and their readers.

### After the article is published

Most coverage is read for a day or two. We help you get more from it by adding it to your website, sharing it with your sales team and using it in your ads where the publication allows.
`
  }
];

// Attach the plain-language copy; seo set there fills in for pillars without their own.
PILLARS_LIST.forEach((p) => {
  p.content = CAPABILITY_CONTENT[p.slug];
  p.seo = p.seo || p.content.seo;
});

export const PILLARS_BY_SLUG = PILLARS_LIST.reduce((acc, p) => {
  acc[p.slug] = p;
  return acc;
}, {});
