# Connecting Meta ads to the Ads Monitor

The Ads Monitor reads campaign results from Meta when you press **Sync Meta Ads**. With Ads set to **Auto** it also reads them daily at 06:00 UTC (11:30 India time). It can only read. It can't create, edit or pause an ad.

## 1. Create the token in Meta

This is a different token from the Muse-ing ticket one (`META_TICKETS_CAPI_TOKEN`). Meta changes its menus often, so names may differ slightly.

1. Open Meta Business Settings and choose Hyphening's business.
2. Go to **Users → System users → Add**. Name it `Ads Monitor` and choose the **Employee** role.
3. Select it, choose **Assign assets → Ad accounts**, pick the Hyphening ad account, and turn on only **View performance**.
4. Choose **Generate token** and pick an app. If there is none, create a Business app at developers.facebook.com first.
5. Set the expiry to **Never**, tick only **ads_read**, and copy the token.

DentAlchemy's ads run from its own account. To include them, that account must also be shared with this system user.

## 2. Add it to the server

Add this line to `/home/ubuntu/hyphening/.env`, then run `pm2 restart hyphening-ops --update-env`:

    META_ADS_ACCESS_TOKEN=<token>

Never put the token in the code, a chat or a screenshot.

## 3. Link the client

In **Clients → the client → Edit → Ad accounts**, set:

- **Meta Ads Account ID**
- **Campaign name prefix**, when clients share the account. Muse-ing and Hyphening Media are filled in already.

Then open the Ads Monitor and press **Sync Meta Ads**. It shows a preview before saving anything.

## Campaign names

    Client | Artist, gig or page | Goal | When
    Muse-ing | Anish Ahuja | Booking | Jan 2027
    Muse-ing | Rangmanch | Tickets | 26 Dec
    Hyphening | Web Development | Leads | Jan 2027

- The first part decides who the campaign belongs to. Anything unclaimed appears under **Unsorted campaigns** on Hyphening Media's page in the Ads Monitor, and on no other client's.
- The goal `Tickets` or `Sales` keeps a campaign's spend out of cost per lead.
- Avoid renaming a running campaign: enquiries already recorded keep the old name.

## Leads from Meta's own forms

Some ads open a form inside Facebook or Instagram instead of a website. Those leads stay at Meta until we read them. **Get Meta leads**, on the client's page in the Ads Monitor, saves them as leads here. Muse-ing's also go to Muse-ing → Admin → Enquiries. Each lead is saved once.

**Check every 10 minutes** does the same by itself. It is off for every client until you turn it on, it is separate from Ads **Auto**, and it uses no AI. It messages nobody.

### 1. Create the leads token

Use a second system user, so the token above stays limited to reading numbers. Menu names may differ slightly.

1. In Meta Business Settings, go to **Users → System users → Add**. Name it `Leads Reader`.
2. **Assign assets → Pages**: pick the Page the ads run from, and turn on access to its leads.
3. **Assign assets → Ad accounts**: pick the Hyphening ad account.
4. If the business uses **Integrations → Leads access**, give `Leads Reader` access to that Page there too.
5. **Generate token**: pick the same app, expiry **Never**, and tick `leads_retrieval`, `pages_read_engagement`, `pages_show_list` and `ads_read`.

Meta's guide also lists `ads_management` and `pages_manage_ads`. Both can change ads, so leave them off unless Meta still refuses without them.

### 2. Make one key for the two servers

Run `openssl rand -hex 32`. It lets Hyphening file leads in Muse-ing, so keep it like a password.

- Muse-ing, in `/srv/muse/muse.env`, then `systemctl restart muse`:

      HYPHENING_LEADS_KEY=<key>

- Hyphening, in `/home/ubuntu/hyphening/.env`, then `pm2 restart hyphening-ops --update-env`:

      META_LEADS_ACCESS_TOKEN=<token>
      MUSEING_LEADS_URL=https://muse-ing.in/api/integrations/meta-leads
      MUSEING_LEADS_KEY=<the same key>

### 3. Check it

Open the Ads Monitor, choose Muse-ing and press **Get Meta leads**. The first check looks back 90 days, as far as Meta still has the leads. If something is wrong, the panel says what.

### Good to know

- A lead goes to the client whose name starts the campaign name, as with spend.
- Muse-ing picks the artist when exactly one artist's name is in the campaign or ad name. Otherwise it arrives with no artist, for you to choose.
- The artist sees the enquiry, but not the client's phone, email, budget or form answers. Those are for the team.
- If Muse-ing is down, the leads wait here and go on the next check.
