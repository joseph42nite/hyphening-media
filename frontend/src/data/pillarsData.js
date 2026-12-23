import { CAPABILITY_CONTENT } from './capabilityContent.js';

export const PILLARS_LIST = [
  {
    slug: 'content-strategy',
    number: '01',
    kanji: '戦略',
    kanjiRomaji: 'SENRYAKU',
    title: 'Content Strategy',
    tagline: 'Monthly plans, scripts and hooks built around what your customers ask',
    summary: 'We plan each month around what your customers ask, write the scripts and opening hooks, and use the results to plan the next month.',
    image: '/capabilities/content-strategy.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Monthly Content Plan',
        desc: 'A calendar for the month, based on what people search for, what is current in your industry and what your business needs to sell.'
      },
      {
        title: 'Opening Hooks',
        desc: 'The first three seconds of each video, written and tested so people have a reason to keep watching.'
      },
      {
        title: 'Scripts for Each Platform',
        desc: 'Separate scripts for Instagram Reels, YouTube Shorts and long YouTube videos, because people watch them differently.'
      },
      {
        title: 'Posting Schedule',
        desc: 'Posting days and times set by when your audience is online.'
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
        desc: 'We read audience comments, search queries and competitor gaps to find the exact questions your ideal clients are asking.'
      },
      {
        step: '02',
        title: 'Write the Scripts',
        desc: 'Each script opens with a reason to watch, answers one question and ends with a clear next step.'
      },
      {
        step: '03',
        title: 'Plan the Shoot',
        desc: 'We group scripts into batch shoot days, so one session produces many different assets.'
      },
      {
        step: '04',
        title: 'Review and Adjust',
        desc: 'We check each week where viewers stop watching. What works gets repeated, and what does not gets dropped.'
      }
    ],
    techStack: ['Notion Enterprise', 'TubeBuddy', 'VidIQ', 'Meta Insights', 'Custom Python Trend Scrapers'],
    editorial: `
### Why Most Content Strategies Fail

Many brands use social media like a noticeboard: announcements, stock photos and phrases no customer would say. People scroll past.

We start with the questions your customers already ask, then write scripts that answer them. After posting, we look at how many people clicked, how many stayed past the first few seconds and how many got in touch.

### How a Script Is Built

Most of our short videos follow four steps:
1. **The hook:** A question, a problem or an unexpected image that gives people a reason to stop.
2. **The reason to stay:** What the viewer will know by the end.
3. **The answer:** Useful information in plain words, without padding.
4. **The next step:** One clear thing to do, such as comment, share or send an enquiry.

Using the same structure each time makes it easier to see which topics and openings bring in customers.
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
    tagline: 'Short and long videos, from script to final edit',
    summary: 'We storyboard, film and edit short-form and long-form video, including colour grading, sound design and motion graphics.',
    image: '/capabilities/video-production.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Location and Studio Filming',
        desc: '4K filming with Sony FX cameras, wireless microphones and proper lighting, at your place or in a studio.'
      },
      {
        title: 'Short-Form Editing',
        desc: 'Tight cuts, camera moves and on-screen text for videos people watch on their phones.'
      },
      {
        title: 'Motion Graphics & VFX',
        desc: 'Animated text, app mockups, overlays and 3D elements that help explain the point.'
      },
      {
        title: 'Sound Design',
        desc: 'Clean voice tracks, background sound and effects, mixed so every word is easy to hear.'
      },
      {
        title: 'Colour Grading and Exports',
        desc: 'Colour graded in DaVinci Resolve, then exported in vertical 9:16, widescreen 16:9 and square 1:1.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Plan Before Filming',
        desc: 'Shot lists, mood boards, lighting plans and notes for whoever is on camera are agreed before the shoot.'
      },
      {
        step: '02',
        title: 'Film',
        desc: 'We direct on set, help people speak naturally, and film several angles plus supporting shots.'
      },
      {
        step: '03',
        title: 'Edit',
        desc: 'We build a rough cut, remove what drags, then add sound and on-screen text.'
      },
      {
        step: '04',
        title: 'Finish and Deliver',
        desc: 'We level the sound, finish the colour and export a file suited to each platform.'
      }
    ],
    techStack: ['DaVinci Resolve Studio', 'Adobe Premiere Pro', 'After Effects', 'Sony FX Cinema Line', 'Sennheiser & Rode Pro Audio'],
    editorial: `
### Good Picture, Right Pace

An expensive film can still fail on Reels if it starts slowly. A quick phone clip can fail too, if nobody can hear it or it makes the brand look careless.

We film with proper cameras, lighting and sound, then edit for the place the video will be watched.

### How We Edit

We cut pauses, repeated points and shots that add nothing. When a video needs a change of pace, we use:
- A closer camera angle
- A line of text on screen
- A sound that marks the moment
- A supporting shot that shows what is being described

Each change should help the viewer follow the point. If it is only there for show, we take it out.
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
    tagline: 'Daily posting, replies and a weekly report',
    summary: 'We run your Instagram, YouTube and LinkedIn accounts day to day: posting, replying to people and showing you each week what moved.',
    image: '/capabilities/social-media-ops.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Daily Publishing',
        desc: 'Posts formatted for each platform, with the right tags, thumbnail and location.'
      },
      {
        title: 'Community Replies',
        desc: 'We reply to comments soon after a post goes up, so people know someone is there.'
      },
      {
        title: 'Direct Message Handling',
        desc: 'We sort messages, separate buying questions from general ones and pass them to your sales team.'
      },
      {
        title: 'Trends and New Features',
        desc: 'We follow new audio, formats and platform changes, and use the ones that suit your brand.'
      },
      {
        title: 'Weekly Report',
        desc: 'A short report on followers, engagement and which topics brought enquiries.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Write Down Your Voice',
        desc: 'We record how your brand speaks, how to answer common questions and which phrases are approved.'
      },
      {
        step: '02',
        title: 'Prepare and Approve',
        desc: 'Posts are prepared in batches for you to review and approve before they go out.'
      },
      {
        step: '03',
        title: 'Join the Conversation',
        desc: 'We comment on relevant industry posts and partner accounts, so the right people come across you.'
      },
      {
        step: '04',
        title: 'Review the Month',
        desc: 'We look at the month\'s results and agree what to change in the next one.'
      }
    ],
    techStack: ['Metricool Enterprise', 'Meta Business Suite', 'YouTube Studio', 'LinkedIn Sales Navigator', 'Notion Channel CRM'],
    editorial: `
### More Than Scheduling

Queueing ten posts on a Monday and leaving the account alone for a week is not social media management. People comment, ask questions and expect an answer.

We stay with a post after it goes up. We reply, watch how it does and note what to repeat. The same questions often come up again, so they become topics for the next month's posts.

### From Comments to Enquiries

A follower count does not tell you whether anyone wants to buy. Questions do.

When someone asks about price, availability or how something works, we answer and move the conversation to direct messages where that makes sense. Then your sales team takes over.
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
    tagline: 'Fast websites that turn visits into enquiries',
    summary: 'We build custom websites, web apps, online stores and landing pages with React and Next.js, including interactive 3D where it helps.',
    image: '/capabilities/web-development.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Custom React & Next.js Websites',
        desc: 'Websites and web apps built for speed, without code you do not need.'
      },
      {
        title: 'Interactive 3D',
        desc: 'Three.js scenes and animation for products or ideas that are hard to show in a photo.'
      },
      {
        title: 'Pages Built to Convert',
        desc: 'Clear layouts, forms that catch mistakes as people type, and a short path to checkout or enquiry.'
      },
      {
        title: 'Content System and Integrations',
        desc: 'A content system your team can edit without a developer, connected to the tools you already use.'
      },
      {
        title: 'Hosting and Security',
        desc: 'Hosting on a content delivery network, with SSL, protection against attacks and strict security headers.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Plan and Prototype',
        desc: 'We map what visitors need to do and design it in Figma before writing code.'
      },
      {
        step: '02',
        title: 'Build the Pages',
        desc: 'We build the site in reusable parts with React and TypeScript, plus any 3D work.'
      },
      {
        step: '03',
        title: 'Connect and Secure',
        desc: 'We connect the database, content system and other tools, and set up secure sign-in where it is needed.'
      },
      {
        step: '04',
        title: 'Test and Launch',
        desc: 'We check speed with Google Lighthouse, accessibility against WCAG, and how the site works across browsers and phones.'
      }
    ],
    techStack: ['React', 'Next.js', 'TypeScript', 'Three.js / WebGL', 'Tailwind CSS', 'PostgreSQL', 'Node.js', 'Cloudflare Edge'],
    editorial: `
### What Your Website Has to Do

An ad or a Reel can bring someone to your website. The page still has to answer their question and make the next step easy.

We build each page around that step, whether it is an order, a booking or an enquiry. Animation and 3D are there when they help explain something, not as decoration.

### Why Speed Matters

People leave slow pages, and you have often already paid for the click. We keep pages light, compress images and test on phones as well as laptops.

If a visual effect slows the page down, we make it lighter or remove it.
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
    tagline: 'iPhone and Android apps, from first screen to app store',
    summary: 'We design, build and launch iOS and Android apps, with notifications, offline use and the backend they need.',
    image: '/capabilities/app-development.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'React Native & Flutter Apps',
        desc: 'One codebase that runs on both iPhone and Android.'
      },
      {
        title: 'Touch-Friendly Design',
        desc: 'Screens laid out for one-handed use, with clear feedback when someone taps or swipes.'
      },
      {
        title: 'Offline Use and Sync',
        desc: 'The app keeps working on a poor connection, then updates when it is back online.'
      },
      {
        title: 'Push Notifications',
        desc: 'Notifications sent to the right people for a reason, not so often that they delete the app.'
      },
      {
        title: 'App Store Launch',
        desc: 'Store listings, certificates, compliance and review questions handled for you.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Plan the App',
        desc: 'We agree what people need to do in the app, then map the screens and the data behind them.'
      },
      {
        step: '02',
        title: 'Build in Sprints',
        desc: 'We work in two-week sprints and share test builds, so your team can try the app as it grows.'
      },
      {
        step: '03',
        title: 'Connect Phone Features',
        desc: 'We add what the app needs, such as Face ID, fingerprint sign-in, camera, location or Apple Pay.'
      },
      {
        step: '04',
        title: 'Submit and Measure',
        desc: 'We submit to the App Store and Google Play, and set up analytics so you can see how people use the app.'
      }
    ],
    techStack: ['React Native', 'Expo', 'Flutter', 'Swift / Kotlin', 'Supabase', 'Firebase Cloud Messaging', 'RevenueCat'],
    editorial: `
### An App People Keep

People delete apps that are slow, confusing or send too many notifications. So we start with the few things your customers will come back to do, and make those easy.

If a good mobile website would do the job, we will tell you before you pay for an app.

### Built for the Users You Have

We plan the backend around the number of people you expect, and leave room to grow. That keeps the first version simpler, and you do not pay early for capacity you may never use.
`
  },
  {
    slug: 'performance-analytics',
    number: '06',
    kanji: '解析',
    kanjiRomaji: 'KAISEKI',
    title: 'Performance Analytics',
    tagline: 'Know which marketing brings in customers, and what each one costs',
    summary: 'We set up tracking, connect ad spend to orders or bookings, and put the results in a dashboard, so you can see what each customer costs. No vanity numbers.',
    image: '/capabilities/performance-analytics.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Server-Side Tracking (GTM & CAPI)',
        desc: 'Conversions sent from your server as well as the browser, so fewer are missed.'
      },
      {
        title: 'Custom BI Dashboards',
        desc: 'One dashboard for ad spend, enquiries and sales, built around the tools you use, such as your CRM or Shopify store.'
      },
      {
        title: 'Attribution',
        desc: 'A clear view of which channels people saw before they enquired or bought.'
      },
      {
        title: 'Customer Value and Cost Review',
        desc: 'What it costs to win a customer, what they spend over time and how long it takes to earn the cost back, by channel.'
      },
      {
        title: 'Conversion Rate Optimisation (CRO)',
        desc: 'Heatmaps, session recordings and A/B tests that show where people drop out and what to change.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Check Your Tracking',
        desc: 'We look for missing conversions, events counted twice and sales with no known source.'
      },
      {
        step: '02',
        title: 'Set Up Server-Side Tracking',
        desc: 'We set up a tracking server that uses your own customer data, hashed before it is sent.'
      },
      {
        step: '03',
        title: 'Bring the Numbers Together',
        desc: 'We connect your sources into one dashboard you can open on a laptop or phone.'
      },
      {
        step: '04',
        title: 'Decide What to Change',
        desc: 'We meet each week to go through the numbers and agree changes to ad spend and landing pages.'
      }
    ],
    techStack: ['Google Tag Manager Server', 'Meta CAPI', 'GA4', 'Mixpanel', 'Looker Studio', 'PostHog', 'BigQuery'],
    editorial: `
### Numbers That Help You Decide

Likes and views look good in a report, but they don't pay salaries. If the tracking is wrong, you can also end up putting more money into the wrong channel.

We check what is being counted, fix what is missing and compare it with your actual orders or bookings. No tracking catches everything, so we tell you where the gaps are.

### Know What Each Rupee Brings Back

For a D2C brand in India, the useful questions are simple. How many rupees did it take to win this customer? Did they order again? Which channel did they come from?

We show ad spend, cost per order and repeat orders in rupees, over 30, 60 and 90 days. Then you can decide where to spend more, and where to stop.
`
  },
  {
    slug: 'campaign-management',
    number: '07',
    kanji: '統合',
    kanjiRomaji: 'TOGO',
    title: 'Campaign Management',
    tagline: 'Paid campaigns judged on enquiries, bookings and cost per acquisition',
    summary: 'We plan, run and test paid campaigns on Meta, Google Ads and YouTube, and judge them on enquiries, bookings and cost per acquisition.',
    image: '/capabilities/campaign-management.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Paid Media Management',
        desc: 'Campaigns run by hand across Instagram, Facebook, Google Search, YouTube and LinkedIn.'
      },
      {
        title: 'Creative Testing',
        desc: 'New ads tested regularly, comparing hooks, visuals, sound and on-screen text.'
      },
      {
        title: 'Audiences and Retargeting',
        desc: 'Different messages for people who are new, people who have watched and people who left something in the cart.'
      },
      {
        title: 'Offers and Landing Pages',
        desc: 'Ads and landing pages planned together, so the page delivers what the ad promised.'
      },
      {
        title: 'Budget Changes',
        desc: 'Spend goes up in steps where the cost per customer holds, and comes down where it does not.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Find the Offer',
        desc: 'We work out what your customers want solved and how to explain your offer clearly.'
      },
      {
        step: '02',
        title: 'Make the Ads',
        desc: 'We make several video ads with different openings, proof and calls to action.'
      },
      {
        step: '03',
        title: 'Test Small',
        desc: 'We start with small budgets to see which ads work before you spend more.'
      },
      {
        step: '04',
        title: 'Spend More on What Works',
        desc: 'We move budget to the ads that bring customers, and keep making new ones before people tire of them.'
      }
    ],
    techStack: ['Meta Ads Manager', 'Google Ads', 'Stripe Sigma'],
    editorial: `
### The Ad Does Much of the Targeting

Ad platforms now do much of the work of finding an audience. What you control is the ad: what it says, who it speaks to and what it offers.

That is why we test the creative first. A clear ad gives the platform something to work with. Changing settings rarely saves an unclear one.

### One Team for Ads and Content

We write, film and edit the ads and run the campaigns too. When an ad works, the next script builds on it. When one does not, we stop it and say so in the report.

We can't promise a fixed return. We can show you what was spent, what came back and what we changed.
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
    tagline: 'Positioning, visual identity and tone of voice',
    summary: 'We work out what your brand stands for, then set down how it looks and sounds in one brand book your whole team can use.',
    image: '/capabilities/brand-development.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Positioning',
        desc: 'What you offer, who it is for and why someone should choose you over the alternatives.'
      },
      {
        title: 'Visual Identity',
        desc: 'Logo, typography, colours and layouts that work together at every size.'
      },
      {
        title: 'Tone-of-Voice Guide',
        desc: 'How your brand writes, which words to use or avoid, and sample copy to follow.'
      },
      {
        title: 'Print and Digital Design',
        desc: 'Pitch decks, stationery, packaging concepts, clothing and ad templates.'
      },
      {
        title: 'Online Brand Guide',
        desc: 'Your guidelines online, with logo files, colour codes and usage rules to download.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Talk to Your Team',
        desc: 'We ask founders and key people why the business exists, where it is going and who it competes with.'
      },
      {
        step: '02',
        title: 'Explore Directions',
        desc: 'We show you different styles, typefaces and references, and choose a direction together.'
      },
      {
        step: '03',
        title: 'Design the System',
        desc: 'We refine the logo, icons, colours and layout rules until they work together.'
      },
      {
        step: '04',
        title: 'Hand Over',
        desc: 'We put everything in one online guide and show your team how to use it.'
      }
    ],
    techStack: ['Figma', 'Adobe Illustrator', 'Photoshop', 'Glyphs', 'Brandfolder', 'Pitch'],
    editorial: `
### A Brand Is a System for Making Decisions

A logo alone won't tell your team how to write a caption, design a box or answer a complaint. A brand system does.

We write down what you stand for, how you look and how you sound. After that, new work starts from the same place, whoever makes it: your own team, a printer or another agency.

### Made to Be Used

We keep the rules short enough to follow and show real examples. We also check the design where your customers will see it, such as a phone screen, a package or a shop sign.

If you already have a logo that people recognise, we can keep it and build the rest of the system around it.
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
    tagline: 'Press coverage, founder profiles and podcasts',
    summary: 'We find the real news in your business, pitch it to the right journalists and help you use the coverage once it is published.',
    image: '/capabilities/news-media-pr.webp',
    accentColor: '#e0231c',
    deliverables: [
      {
        title: 'Journalist Outreach',
        desc: 'Personal pitches to journalists and editors at business, technology and culture publications.'
      },
      {
        title: 'Founder Profiles and Articles',
        desc: 'Articles written with your founder, in their own voice, and pitched to suitable publications.'
      },
      {
        title: 'Press Releases',
        desc: 'Releases written when there is real news, and sent out through wire services.'
      },
      {
        title: 'Podcasts and Speaking',
        desc: 'Pitches for guest spots on business, industry and founder podcasts, and for speaking slots.'
      },
      {
        title: 'Crisis Communication',
        desc: 'Prepared statements, media training and a plan for who says what when something goes wrong.'
      }
    ],
    methodology: [
      {
        step: '01',
        title: 'Find the Story',
        desc: 'We look at your milestones, data and founder\'s opinions for something a journalist would want to cover.'
      },
      {
        step: '02',
        title: 'Choose the Journalists',
        desc: 'We build a list of journalists who write about your sector, so every pitch is relevant.'
      },
      {
        step: '03',
        title: 'Prepare for Interviews',
        desc: 'We prepare founders with clear points to make and the difficult questions they may get.'
      },
      {
        step: '04',
        title: 'Use the Coverage',
        desc: 'We help you share the coverage on your website, in ads and in sales decks.'
      }
    ],
    techStack: ['Google Alerts', 'Notion PR CRM'],
    editorial: `
### Why Press Coverage Helps

An ad is you talking about yourself. In a news story, someone else has decided your work is worth writing about.

That decision belongs to the journalist, so we can't guarantee coverage. We can find a story worth telling, send it to someone who covers the subject and make it easy to check.

### After the Story Is Published

Coverage is easy to miss if it is only seen on the day. We help you add it to your website, share it with customers and give it to your sales team, always quoting it accurately.

It also helps with the next pitch. A journalist who looks you up can see what has been written before and who has already checked the facts.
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
