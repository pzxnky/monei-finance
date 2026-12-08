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

## Money and rules worth knowing

- Amounts are stored as whole centavos (integers); there are no floating-point sums.
- Transfers move money between your accounts and are never counted as income or spending.
- Loan payments recorded with an account create a linked transaction in the **Loans** category, so they show in cash flow; editing one updates the other.
- Amortized loans: interest accrues on the unpaid principal at each monthly due date, and payments cover accrued interest first. Simple-interest loans: the flat interest is fixed at the start and each payment is split in proportion.
- Allowance received up to 2 days early counts for the coming date; use "Mark received" for a late one.

## Security

- Listens on 127.0.0.1 only and refuses requests for other host names (blocks DNS rebinding).
- Passwords and recovery codes are stored as scrypt hashes. Session cookie is HttpOnly and SameSite=Strict; sessions end after 30 minutes without activity (configurable).
- Every API route except sign-in, sign-up and reset requires a session; state-changing requests require a CSRF token and a custom header; login and reset are rate-limited.
- Content-Security-Policy, frame, referrer and content-type headers; parameterized SQL; input validation on every field; uploads are checked by file signature and served only to a signed-in session.
- **Encryption at rest is not enabled for the database.** Node's built-in SQLite has no SQLCipher support, and encrypting fields with a key derived from your password would make search and totals impossible in SQL and would make a password reset with the recovery code lose all data. Protect the file with your Windows account and BitLocker, and use encrypted backups for copies you keep elsewhere.

## Development

```
npm test        # unit and API tests (node:test)
npm run e2e     # end-to-end run in Microsoft Edge on port 8811 with a throwaway data folder; screenshots in ./screenshots
```

Code map: `src/lib` pure logic (money, dates, loans, schedules, OCR text parsing, chat parser, CSV, rollups), `src/services` database-backed services, `src/app.js` routes and security, `public/` the browser app (no build step).
