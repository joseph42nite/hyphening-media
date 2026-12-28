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
