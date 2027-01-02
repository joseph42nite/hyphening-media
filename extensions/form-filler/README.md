# Hyphening form filler

A small Chrome extension for the **Fill form** button in Manual tasks →
Directory sign-ups. It types the prepared answers into a directory's sign-up
form, and the login saved for that site. After the sign-in it fills the company
profile too: text, dropdowns, lists such as services, and the logo. It never
accepts terms, does a CAPTCHA, fills in a payment page or submits.

## Install (once per person)

1. Get this folder (`extensions/form-filler`) onto the computer and leave it there.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the folder.
4. Press the puzzle icon in the toolbar and pin **Hyphening form filler**.
5. Reload the portal.

To update: replace the folder, press the round arrow on the extension in
`chrome://extensions`, then reload the portal.

## Use

1. Press **Fill form** on a directory. The portal makes and saves a password, and
   the sign-up page opens in a new tab. The first time on a laptop, it asks for a
   code, which is emailed to the person who approves laptops.
2. Press the Hyphening button in the toolbar. Check every field.
3. Do any CAPTCHA, tick the terms and submit.
4. Keep the portal open in its own tab. Once you are signed in, each page of the
   site is filled by itself: check it, tick any terms and save it. If a page
   stays empty, press the button on it.
5. The first time a form is seen, its new questions go to the Mac, which answers
   in a minute or two while it is connected (11:00 to 18:00). Otherwise press
   the button there again later. The answers are kept for next time.
6. Back in the portal, press **Started, waiting on…** or **Listed: done**.

Later, **Sign in** on the task, or under **Saved logins**, opens the site; press
the button there and it fills the username and password, then the pages after.

The answers come from **Business details**, on the client's row in Clients or on
the task. **Fill from the website** there fills the empty boxes and the logo:
check them and save. Prices stay empty unless they are typed in there.

## What it can reach

`activeTab`: one tab, once its button is pressed there, until that tab goes to
another site or closes. It works on by itself in that tab for two hours at most.

It sends the portal the questions on a page behind the sign-in: their labels and
the choices they offer, never what is typed or picked. Nothing goes anywhere
else, and nothing is sent from a sign-up or sign-in page, or one with card
details. On a profile page that also has boxes for changing the password, those
boxes are neither filled nor sent. What it got from the portal is forgotten after 12 hours or when Chrome closes.

A password is kept for 30 minutes, only in Chrome's memory, and is typed only on
the site it was saved for, over https. If that site allows only a shorter
password, nothing is typed and a note says so.
