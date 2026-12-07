# Credential Migrator

A Chrome extension that takes you through every saved login, one site at a time:

1. **Log in** with an old password. Use **Fill** or **Copy**, then mark ✓ worked or ✕ failed. A failed password is deleted.
2. **Keep or change** it. A strong password that isn't used on any other site can be kept as-is; kept logins go into 1Password in one import at the end. Otherwise change it: fill the current password, then let **1Password's extension** generate the new one and save it.

1Password only gets the passwords you end up using: new ones, plus old ones you chose to keep. Every other old password stays encrypted in this extension and is deleted as you go.

## One-time setup

1. **Make a fresh Chrome profile for the migration.** Click the profile icon → *Add* → *Continue without an account*. With no other extensions installed, nothing else can see the pages you fill.
2. In that profile, install the **1Password** extension from the Chrome Web Store and sign in. You also need the 1Password app.
3. **Load this extension:**
   - Open `chrome://extensions` and turn on **Developer mode** (top right).
   - Click **Load unpacked** and choose this `credential-migrator` folder.
   - Chrome warns that the extension can "read and change all your data on all websites". It needs that to fill forms. It makes no network requests.
   - Pin it with the puzzle icon → 📌.
4. **Export your passwords:**
   - Google, once per account: passwords.google.com → ⚙️ → *Export passwords*.
   - Apple: Passwords app → *File* → *Export All Passwords*.
5. Click the extension icon to open the side panel:
   - Choose all 3 CSVs.
   - Set a passphrase (12+ characters; it's what protects the stored data).
   - Click **Turn off password saving**, so Chrome's own password manager doesn't save the new passwords too.
6. **Delete the CSV files and empty the Trash.**

## Using it

Sites come in order: email providers first (Google, Apple, …), then alphabetical. The panel opens each site's login page for you.

Every button shows its shortcut. Shortcuts always work in the panel. On the page itself they only work when nothing on the page has focus, and never on a page asking for a verification code, so typing is never intercepted. Click the panel (or an empty part of the page) to use them.

| Key | Action |
|---|---|
| `1`–`9` | Fill old password N into the login form |
| `Y` / `N` | It worked / it failed (deletes it; `Z` undoes) |
| `F` | Fill the **current password** field on the change-password page |
| `O` | Copy the old password |
| `V` | Show / hide the passwords for this username (hides itself after 15 s) |
| `U` | Copy username |
| `T` | Copy the 2FA code (if Apple exported one) |
| `K` | Copy the 2FA setup key, to add to the 1Password item |
| `E` | Switch between keep and change |
| `P` | Open the change-password page |
| `L` | Open the login page |
| `⏎` | Password changed → next username / next site |
| `X` | Skip this username (deletes its saved passwords, 5 s Undo) |
| `S` | Skip the whole site (deletes its data; `Z` undoes) |
| `W` | Later: move the site to the end of the queue, keeping its passwords |
| `Z` | Undo the last delete, skip, later or finish |
| `↑` `↓` | Switch username |
| `\` | Switch between the side panel and a floating palette over the page |

**Keep or change:** after ✓ the panel rates the password. *Strong and not reused* (14+ characters, 3+ kinds of character, no words or years, not used on another site) defaults to **Keep**. Anything weak, human-made or reused defaults to **Change**. `E` overrides it either way.

**Keeping a password:** press `⏎`. The login (and its 2FA key, if any) stays encrypted in the extension. When the queue is done, the finish screen has **Download 1password-import.csv**: import it in the 1Password app (*File → Import → CSV*, vault Private), check it arrived, then delete the file and empty the Trash.

**Changing a password:**
1. After ✓, the panel opens `site/.well-known/change-password`. Many sites support this. If yours doesn't, find the page yourself.
2. Press `F` to fill the current password.
3. Click the new-password field and pick **1Password's suggested password**.
4. Save on the site, then save the login when 1Password asks.
5. If the site uses 2FA, add the setup key to the 1Password item: edit the item → *One-Time Password* → paste (`K`).

**1Password will offer to save your old password** when you log in with one. Dismiss it; kept passwords are imported at the end.

**Several usernames on one site:** finish the first one, sign out, then do the next.

**Nothing worked:** choose *Reset by email*. Reset the password through the site's "Forgot password" link, then continue as above.

**Undo:** after a delete, skip, later or finish, an **Undo** button (`Z`) stays in the panel until you make the next change or the extension locks. After that the deleted data is gone.

**Stopping and resuming:** progress is saved after every step. The extension locks itself after 15 minutes idle and when Chrome closes. Unlock it with your passphrase.

**When the queue is empty**, a checklist appears: delete the passwords stored in Google and iCloud, turn off saving in your everyday browsers, and so on. Then click **Delete all migrator data** and remove the extension.

## Security notes

- **Storage:** data is encrypted with AES-256-GCM, using a key derived from your passphrase (PBKDF2-SHA256, 600,000 iterations), in `chrome.storage.local`. While unlocked, the key is held in `chrome.storage.session`, which lives in memory only. Web pages and content scripts can't read it.
- **Fill safety:** a fill only happens on the site you're working on. The domain is checked twice: in the panel, and again inside each page frame. A login page that redirects to another domain gets nothing.
- **Never leaves your Mac:** no network access (`connect-src 'none'`), no remote code, no analytics.
- **Clipboard:** copies are cleared after 30 s. Prefer Fill, since the clipboard can sync to your other Apple devices.

## Files

```
manifest.json      permissions, side panel, content script
background.js      opens the panel, auto-lock, tells pages when shortcuts are active
content.js         forwards shortcut keys, shows the floating palette (holds no secrets)
ui.html/.css/.js   the panel (also used for the palette)
lib/csv.js         CSV parsing + Chrome/Apple format detection
lib/sites.js       grouping by site → username → distinct old passwords, ordering
lib/vault.js       encryption
lib/totp.js        2FA codes
lib/fill.js        the form-filling code injected into pages
test/              fake fixtures, unit tests, fill tests, UI preview
```

Tests use fake data only: `node test/run.mjs`. Serve the folder (`python3 -m http.server`) and open `test/fill-test.html` and `test/keys-test.html` for the fill and keyboard tests.
