# Monei Finance

A private personal-finance dashboard that runs only on this computer. Track allowance, spending, accounts, loans, bills, budgets and goals; add entries by typing, by chat, from receipt or app screenshots (read on this PC), or by importing bank statements.

## Start

- Double-click **`start.bat`**. It opens http://127.0.0.1:8810 in your browser. Keep the black window open while you use the app; close it to stop.
- Or, in a terminal in this folder: `npm start`.

The first time, it asks you to create the one and only account (username and password) and shows a **recovery code**. Save that code somewhere safe; it is the only way to reset a forgotten password.

Requirements: Node.js 22.13 or newer (it uses the built-in `node:sqlite`). `start.bat` installs the dependencies on the first run if `node_modules` is missing.

## Where your data lives

Everything is in the **`data`** folder next to this file:

| Path | What |
| --- | --- |
| `data/monei.db` | The database (all records, settings, history) |
| `data/uploads/` | Receipt and screenshot images attached to transactions |
| `data/backups/` | Automatic safety copies made right before a restore |
| `data/ocr-cache/` | OCR working files (safe to delete) |
| `data/documents/` | Uploaded documents and every edited version (originals are never changed) |
| `data/logs/` | `server.log` (rotated at 5 MB), written whether started by hand or with Windows |

`data/` is in `.gitignore`. Nothing is sent to the internet: the server listens on 127.0.0.1 only, fonts, icons and charts are served from this folder, and OCR runs locally with bundled English language data.

To use another folder or port: set `MONEI_DATA_DIR` and/or `MONEI_PORT` before `npm start`.

## Back up and restore

In the app: **Settings → Backup & export**.

- **Backup (.json)**: one file with every record, setting, template, the full history and the attached images.
- **Encrypted backup (.moneibak)**: the same, encrypted with AES-256-GCM using a key derived (scrypt) from a password you choose. Without that password the file cannot be opened.
- **Restore**: choose a backup file (and its password if encrypted), type `REPLACE`, and press Restore. All current data is replaced; a safety copy of the current data is written to `data/backups/` first. Your login is not changed by a restore.
- **Export**: everything as one Excel workbook, or transactions as CSV/JSON. Custom layouts: see Templates below.

You can also simply copy the whole `data` folder while the app is stopped.

## Reset a forgotten password

On the sign-in screen choose **Forgot your password?**, enter your username, your recovery code and a new password. A **new** recovery code is shown afterwards (the old one stops working); save it. All other sessions are signed out.

When signed in you can change the password or make a new recovery code under **Settings → Security**.

If the recovery code is lost too: stop the app, back up `data/monei.db`, and delete only the user row (for example with any SQLite tool: `DELETE FROM users; DELETE FROM sessions;`). The next visit shows "Create account" again and all your financial data is kept.

## What it does

- **Accounts** (cash, bank, e-wallet, credit card, savings) with opening balances; balances are always calculated from the opening balance and every transaction. Net worth = accounts + money owed to you − money you owe.
- **Transactions**: income, expense, transfer; category, merchant, notes, tags, attachment. Search, filters (date, category, account, type, amount range, tag), sorting, click-to-edit cells, bulk edit/delete, running balance when filtered to one account.
- **Quick add**: `lunch 250 food`, `salary 30000`, `grab 180 yesterday gcash`.
- **Screenshots and receipts**: upload, drag-drop or **Ctrl+V** anywhere. The image is read locally, then a review screen shows the amount(s), date and merchant it found. Nothing is saved until you press Save; the image stays attached.
- **Import** CSV, XLSX and text-based PDF statements: column mapper (header row, date format, one signed amount or separate in/out columns, sign convention, decimal comma, default account), preview with problem rows and duplicates (same date + amount + description) flagged and unticked, and the layout is remembered per file layout.
- **Auto-categorization** from keyword rules (with Philippine merchants built in) that learns when you change a category.
- **Income sources** (Allowance, Salary, Gift, Side hustle, Other): expected amount and schedule, received vs expected, reminders or automatic entries, and on the dashboard the allowance left until the next one, days left and a safe amount per day.
- **Loans** you owe or are owed: no interest, simple (flat) interest, or monthly amortization. Payments are split into interest and principal; shows remaining balance, interest paid, next due date, overdue amount, payoff date and the full schedule.
- **Bills & recurring** items that remind you or record themselves; **budgets** per category per month (repeating or one month); **goals** with contributions or a linked account.
- **Reports**: monthly, yearly or custom period, printable and as PDF. **Generate statement** as a real Excel workbook (Summary, Transactions, Loans, Budgets sheets; totals and running balance are live formulas), a Word document, or a PDF.
- **Templates** (Settings → Templates): choose columns, order, column names, date format, number format, grouping and subtotals; use them for exports and statements.
- **Chat** (the Ask panel): add, ask and change things in plain words, e.g. `add 250 lunch yesterday from GCash`, `transfer 1000 from BPI to GCash`, `how much did I spend on food this month?`, `how much do I still owe John?`, `paid 2000 to John's loan`, `set food budget 5000`, `how much allowance is left?`, `make my November statement as a spreadsheet`, `delete last transaction`, `undo`. Every change shows a confirmation card first and an Undo button after. The parser is local (`src/lib/chatparse.js`); `src/services/chat.js` has a provider list where an AI backend could be added later.
- **History**: every create/edit/delete is logged with before/after values and can be undone. Deleted items go to the **Trash** and can be restored.

Keyboard: `N` new transaction, `/` open Ask, `Esc` closes dialogs.

## Bills plan

**Plan → Bills plan** tracks loan and pay-later bills (Atome, Tiktok, Shopee and others) week by week.

- **Import your bills document** from Documents: upload it, open its **Money** tab and choose **Review and import bills**. The reader understands the layout `MONTH` → `WEEK n` → `Month D` → `3952 Atome Loan (PAID)` with `Balance: … Short: …` / `Change: …` notes and a `PAID RECORDS` history. Lender names are normalized ("TiktokLoan", "Tiktok Pay" → Tiktok PayLater). Everything it had to decide (typo dates, a missing heading, the same loan twice on one day, "16355/8325" = statement balance / minimum due, "1K REMAIN" = part paid, unpaid past bills) is listed under **Check these**, where you can correct it or mark it OK. Importing an updated version of the same document only updates what changed; payments you made in Monei are never undone by the document.
- **Weeks** follow the calendar (days 1–7 = week 1, 8–14 = week 2, 15–21 = week 3, 22–28 = week 4, 29+ = week 5); your own week labels are kept as notes when they differ. Each week shows the bills, the money available (from your document, your own figure, or your expected allowance), carried in, **Short** or **Left**, and carried out. **Carry leftovers** (on by default) moves a week's leftover into the next week; a short week does not carry anything. Where your document's own Short/Change differs from the sum, both are shown and flagged; Monei never changes its math to match.
- **Pay** marks a bill paid or part paid and records the payment as spending in the Loans category (undo from the toast, History, or "Undo paid").
- **Set balance** records a debt's current balance (kept in History). **Split into months** turns a balance into monthly bills: balance ÷ months with the last month absorbing the rounding (₱18,260 / 3 = 6,086.67 + 6,086.67 + 6,086.66), or your own monthly amount (it tells you if months × amount does not cover the balance), a first due date and an optional monthly fee. Re-splitting replaces only unpaid bills from the first new date on.
- **Exports**: the Bills plan page (and Reports) download a spreadsheet (Summary, Plan by month and week with live formulas for totals, carried in/out and short/left, By lender, Paid history) and a PDF with the same content. The document's Money tab can also save a cleaned, sorted copy of your bills document as a new version, in your document's own fonts.
- **Chat**: "what bills are due this week?", "how much am I short this week?", "how much do I still owe Atome?", "mark Atome 3952 paid", "paid 946 tiktok", "split atome card 18260 into 3 months", "make my bills spreadsheet", "bills pdf".
- Command line (server stopped): `node scripts/bills-import.js --file bills.docx [--balance "Atome Card=18260"] [--export folder] [--clean-docx]` runs the same import.

## Documents

**Records → Documents** keeps your Word files (and Excel, CSV, PDF and text files) next to your money.

- **Upload**: drop files on the page, choose them, or paste with Ctrl+V. The original is stored in `data/documents/` and never changed; every edit is saved as a new version. Files are only served to a signed-in session.
- **Automatic filing**: each document is classified as a statement, receipt, budget plan, loan/IOU, allowance record, notes or other, given a period (month or year) from its content and name, tagged, and filed in a folder like `Statements/2026-11`. Search looks through the full text; filter by type, period or tag. Change the type, period, folder or tags on the document page: Monei remembers your choice for similar file names, the same way auto-categorize learns.
- **Money in a document**: the **Money** tab reads tables (with or without a header, with mixed date formats, ₱ / PHP / comma amounts, negatives and parentheses) and lines like "Nov 3 – Jollibee lunch ₱250". Rows open in the same review screen as Import: map columns, correct a date, description, type, category or amount, see duplicates of transactions you already have, then import. Total and subtotal rows are skipped. The column layout is remembered, so the next document with the same table imports in one click. Each transaction keeps a link to its document and row (shown on the document's **Transactions** tab). Allowance income is linked to your Allowance source.
- **Editor**: the **Content** tab shows headings, paragraphs and tables. Edit text and cells, add or delete rows, and save. Monei edits the Word file's XML in place, so fonts, styles and table design stay as they were.
- **Edit it for me** (button, per-table buttons, or chat): sort a table by date, amount or category; fix dates and money to your format; recalculate totals and subtotals (with Monei's own centavo math, showing each total it corrects); group rows by month or category with subtotals; update a table from your records in the table's own columns; or make a cleaned, organized copy. Every change shows a before/after preview and is saved only when you confirm, as a new version. Undo it from the toast, the chat card, History, or by restoring an older version under **Versions** (any version can be downloaded).
- **Chat** examples: "sort my November doc by date", "fix the totals in budget.docx", "import the expenses from the doc I just uploaded", "file my documents", "update my allowance log with this week".

Limits: old .doc files must be saved as .docx first. Only .docx files can be edited; Excel, CSV, PDF and text files are read-only (their amounts can still be imported). Scanned PDFs have no text to read; use screenshots instead. Merged table cells are kept but edited cell by cell, and editing a paragraph keeps the formatting of its first run (mixed bold/italic inside one edited paragraph becomes one style).

## Money and rules worth knowing

- Amounts are stored as whole centavos (integers); there are no floating-point sums.
- Transfers move money between your accounts and are never counted as income or spending.
- Loan payments recorded with an account create a linked transaction in the **Loans** category, so they show in cash flow; editing one updates the other.
- Amortized loans: interest accrues on the unpaid principal at each monthly due date, and payments cover accrued interest first. Simple-interest loans: the flat interest is fixed at the start and each payment is split in proportion.
- Allowance received up to 2 days early counts for the coming date; use "Mark received" for a late one.

## Use it on your phone

Your phone becomes a remote screen for the app on your PC. The PC stays the only server and the only copy of your data, so the PC must be on and Monei must be running.

**On the same Wi-Fi (at home)**

1. On the PC, open **Settings → Phone access** and switch it on. It applies right away (the app reconnects for a second).
2. Click **Add firewall rule** and approve the Windows prompt, or right-click `scripts\allow-phone-firewall.ps1` → *Run with PowerShell*. This allows TCP 8810 only on networks marked **Private** (your home Wi-Fi) from the local subnet and Tailscale. It needs administrator rights once. Undo it with `scripts\remove-phone-firewall.ps1`.
   - Your home Wi-Fi must be a *Private* network (Windows Settings → Network & internet → Wi-Fi → your network). The script warns if it is Public.
   - If Windows ever asked "Allow Node.js on public networks?" and you chose Cancel, Windows may have saved a *block* rule for node.exe that overrides this one. Remove it in *Windows Defender Firewall → Advanced settings → Inbound Rules* (look for "Node.js").
3. Scan the QR code on that page with your phone's camera (or type the `http://192.168.x.x:8810` address shown) and sign in.
4. Add it to your home screen: iPhone Safari → Share → **Add to Home Screen**; Android Chrome → ⋮ → **Add to Home screen**. Monei opens full screen like an app.
5. Optional: **Start with Windows** (same page, or `scripts\install-startup.ps1`) runs Monei in the background whenever you sign in to the PC, so your phone can reach it without opening anything. Logs go to `data\logs\`. No admin needed; remove with `scripts\remove-startup.ps1`.

Receipts: on the phone, **Add from screenshot → Take a photo** opens the camera; **Choose from gallery** picks a saved screenshot. The image is sent to your PC and read there.

**Away from home (Tailscale)**

1. Install [Tailscale](https://tailscale.com/download) on the PC and on your phone, and sign in to both with the **same account**.
2. Keep Phone access on and the firewall rule added (it already includes Tailscale's 100.64.0.0/10 range).
3. On the phone (with Tailscale connected) open `http://<pc-tailscale-ip>:8810`. The 100.x address and its QR code appear under Settings → Phone access once Tailscale is running on the PC.
4. Optional, for a full app install on Android and an HTTPS address: on the PC run `tailscale serve --bg 8810` and open the `https://<pc-name>.<tailnet>.ts.net` address it prints. Only your own Tailscale devices can reach it.

Never forward port 8810 on your router or use any "expose to the internet" tunnel. Monei refuses every address outside this PC, private home networks and Tailscale anyway, but it is designed for your own devices only.

**How it is protected on the network**

- Off by default. When off, Monei listens on 127.0.0.1 only. When on, it listens on all interfaces but an allowlist only accepts 127.0.0.1/::1, private ranges (10/8, 172.16/12, 192.168/16) and Tailscale (100.64.0.0/10, fd7a:115c:a1e0::/48); everything else gets 403. Phone access can only be switched from the PC itself.
- Five wrong passwords from one device lock that device out for 15 minutes.
- **Settings → Security → Signed-in devices** lists every browser and phone signed in (device, address, last activity). Use **Sign out other devices** if you lose your phone.
- Plain HTTP is used on your home Wi-Fi: someone already on your Wi-Fi could in theory read the traffic, so use it on networks you trust. Over Tailscale the link is end-to-end encrypted (WireGuard), and `tailscale serve` adds HTTPS.
- The phone keeps no financial data: the service worker caches only the app's own files (HTML, CSS, scripts, fonts, icons), never `/api/` responses or attachments. Service workers need HTTPS or localhost, so on plain http over Wi-Fi the app works but without that offline shell.

## Security

- Listens on 127.0.0.1 only unless Phone access is on (see above), and refuses requests for unknown host names (blocks DNS rebinding).
- Passwords and recovery codes are stored as scrypt hashes. Session cookie is HttpOnly and SameSite=Strict; sessions end after 30 minutes without activity (configurable).
- Every API route except sign-in, sign-up and reset requires a session; state-changing requests require a CSRF token and a custom header; login and reset are rate-limited.
- Content-Security-Policy, frame, referrer and content-type headers; parameterized SQL; input validation on every field; uploads are checked by file signature and served only to a signed-in session.
- **Encryption at rest is not enabled for the database.** Node's built-in SQLite has no SQLCipher support, and encrypting fields with a key derived from your password would make search and totals impossible in SQL and would make a password reset with the recovery code lose all data. Protect the file with your Windows account and BitLocker, and use encrypted backups for copies you keep elsewhere.

## Development

```
npm test        # unit and API tests (node:test)
npm run e2e     # end-to-end run in Microsoft Edge on port 8811 with a throwaway data folder; screenshots in ./screenshots
npm run e2e:bills  # bills plan: synthetic bills document through Documents, plan, pay, split, exports, chat (port 8815)
npm run e2e:docs   # documents: upload generated sample .docx files, file, edit, sort, fix totals, import, download and re-check (port 8814)
node scripts/sample-docs.js <folder>  # write the sample documents used by the tests
npm run e2e:phone  # phone access: turns it on, uses the app from the LAN address in a phone-sized browser (port 8812)
node scripts/make-icons.js  # regenerate the PWA icons
```

Code map: `src/lib` pure logic (money, dates, loans, schedules, OCR text parsing, chat parser, CSV, rollups), `src/services` database-backed services, `src/app.js` routes and security, `public/` the browser app (no build step).
