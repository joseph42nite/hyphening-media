# Hyphening form filler

A small Chrome extension for the **Fill form** button in Manual tasks →
Directory sign-ups. It types the prepared answers into a directory's sign-up
form. It never types a password, ticks a box, does a CAPTCHA or submits.

## Install (once per person)

1. Get this folder (`extensions/form-filler`) onto the computer and leave it there.
2. In Chrome, open `chrome://extensions` and turn on **Developer mode**.
3. Press **Load unpacked** and choose the folder.
4. Press the puzzle icon in the toolbar and pin **Hyphening form filler**.
5. Reload the portal.

## Use

1. Press **Fill form** on a directory. Its sign-up page opens in a new tab.
2. Press the Hyphening button in the toolbar. Check every field.
3. Let the password manager make and save the password, do any CAPTCHA, submit.
4. If a second page opens, press the button again: it fills the plain fields it
   is sure of.
5. Back in the portal, press **Account made** or **Started, waiting on…**.

## What it can reach

`activeTab`: one tab, only when its button is pressed there. It reads the portal
page only to receive the answers, and forgets them after 12 hours or when Chrome
closes. It sends nothing anywhere.
