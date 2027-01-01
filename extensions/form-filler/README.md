# Hyphening form filler

A small Chrome extension for the **Fill form** button in Manual tasks →
Directory sign-ups. It types the prepared answers into a directory's sign-up
form, and the login saved for that site. It never ticks a box, does a CAPTCHA or
submits.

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
4. If a second page opens, press the button again: it fills the plain fields it
   is sure of.
5. Back in the portal, press **Started, waiting on…** or **Listed: done**.

Later, **Sign in** on the task, or under **Saved logins**, opens the site; press
the button there and it fills the username and password.

## What it can reach

`activeTab`: one tab, only when its button is pressed there. It reads the portal
page only to receive the answers, and forgets them after 12 hours or when Chrome
closes. It sends nothing anywhere.

A password is kept for 30 minutes, only in Chrome's memory, and is typed only on
the site it was saved for, over https. If that site allows only a shorter
password, nothing is typed and a note says so.
