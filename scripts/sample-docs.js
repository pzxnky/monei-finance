'use strict';
// Generates sample Word documents for tests and the end-to-end run (never real owner documents).
// Tables use a custom table style, Georgia 11pt cell text, a shaded bold header row and a total row,
// so tests can check that edits keep that formatting.
const docx = require('docx');
const { Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell, HeadingLevel, WidthType, ShadingType, BorderStyle } = docx;

const FONT = 'Georgia';
const cell = (text, { bold = false, shade = null } = {}) => new TableCell({
  shading: shade ? { type: ShadingType.CLEAR, color: 'auto', fill: shade } : undefined,
  children: [new Paragraph({ children: [new TextRun({ text: String(text), font: FONT, size: 22, bold })] })],
});
const table = (rows, { header = true, total = false } = {}) => new Table({
  width: { size: 100, type: WidthType.PERCENTAGE },
  style: 'MoneyTable',
  rows: rows.map((r, i) => new TableRow({ tableHeader: header && i === 0, children: r.map(c => cell(c, { bold: (header && i === 0) || (total && i === rows.length - 1), shade: header && i === 0 ? 'D9EAD3' : null })) })),
});
const p = (text, opts = {}) => new Paragraph({ children: [new TextRun({ text, font: FONT, size: 22, ...opts })] });
const h = (text, level = HeadingLevel.HEADING_1) => new Paragraph({ heading: level, children: [new TextRun(text)] });

function build(children) {
  return Packer.toBuffer(new Document({
    creator: 'Monei sample', title: 'Sample',
    styles: {
      paragraphStyles: [{ id: 'Heading1', name: 'Heading 1', basedOn: 'Normal', next: 'Normal', run: { font: 'Georgia', size: 32, bold: true, color: '1F4E3D' } }],
      tableStyles: undefined,
    },
    sections: [{ children }],
  })).then(async (buf) => {
    // add a real table style "MoneyTable" to styles.xml so tests can check it survives edits
    const JSZip = require('jszip');
    const zip = await JSZip.loadAsync(buf);
    let styles = await zip.file('word/styles.xml').async('string');
    if (!styles.includes('w:styleId="MoneyTable"')) {
      styles = styles.replace('</w:styles>', '<w:style w:type="table" w:styleId="MoneyTable"><w:name w:val="Money Table"/><w:basedOn w:val="TableNormal"/><w:tblPr><w:tblBorders><w:top w:val="single" w:sz="8" w:space="0" w:color="1F4E3D"/><w:bottom w:val="single" w:sz="8" w:space="0" w:color="1F4E3D"/><w:insideH w:val="single" w:sz="4" w:space="0" w:color="BFBFBF"/></w:tblBorders></w:tblPr></w:style></w:styles>');
      zip.file('word/styles.xml', styles);
    }
    return zip.generateAsync({ type: 'nodebuffer' });
  });
}

/** Expense table with mixed date and money formats and a wrong total. Month: November 2026. */
function expensesDoc() {
  return build([
    h('November 2026 expenses'),
    p('My spending this month, written down by hand.'),
    table([
      ['Date', 'Description', 'Category', 'Amount'],
      ['11/07/2026', 'Grab to school', 'Transport', '₱164.00'],
      ['Nov 3, 2026', 'Jollibee lunch', 'Food', '₱250'],
      ['2026-11-12', 'Meralco bill', 'Bills', 'PHP 1,450.75'],
      ['5 Nov 2026', 'Puregold groceries', 'Groceries', '1,234.50'],
      ['11/20/2026', 'Load', 'Bills', '99'],
      ['Total', '', '', '₱3,000.00'],
    ], { total: true }),
    p('Notes: lunch with classmates on the 3rd.'),
  ]);
}

/** Bank statement: debit / credit / balance columns. */
function statementDoc() {
  return build([
    h('BPI Statement of Account'),
    p('Account number 1234-5678-90 · November 2026'),
    p('Opening balance ₱10,000.00'),
    table([
      ['Date', 'Description', 'Debit', 'Credit', 'Balance'],
      ['11/02/2026', 'POS SHOPEE PH', '1,299.00', '', '8,701.00'],
      ['11/05/2026', 'PAYROLL CREDIT', '', '15,000.00', '23,701.00'],
      ['11/09/2026', 'ATM WITHDRAWAL FEE', '18.00', '', '23,683.00'],
    ]),
    p('Closing balance ₱23,683.00'),
  ]);
}

/** Allowance log written as paragraphs and bullet lines (no table). */
function allowanceDoc() {
  return build([
    h('Allowance log - November 2026'),
    p('Nov 6, 2026 – received weekly allowance ₱2,000'),
    p('Nov 7 - Jollibee 189'),
    p('Nov 7 - grab to school 164.00'),
    h('November 13, 2026', HeadingLevel.HEADING_2),
    p('allowance from mom 2000'),
    p('photocopy for class (45.50)'),
    p('This line has no amount and is ignored.'),
  ]);
}

/** Budget plan with subtotals and a wrong grand total. */
function budgetDoc() {
  return build([
    h('Budget plan 2026'),
    table([
      ['Category', 'Budget'],
      ['Food', '5,000.00'],
      ['Transport', '1,500.00'],
      ['Subtotal needs', '6,000.00'],
      ['Shopping', '2,000.00'],
      ['Fun', '1,000.00'],
      ['Subtotal wants', '3,000.00'],
      ['Grand total', '10,000.00'],
    ], { total: true }),
  ]);
}

function loanDoc() {
  return build([h('IOU'), p('I, John Santos, borrowed ₱5,000.00 from Ana on October 1, 2026.'), p('I promise to repay the loan in five monthly installments of ₱1,000.00, due on the 1st of each month.'), p('Signed: John')]);
}
function notesDoc() {
  return build([h('Things to remember'), p('Ask the landlord about the leaking faucet.'), p('Bring the umbrella on Tuesday.')]);
}
/** Table without a header row, with negatives in parentheses and minus signs. */
function noHeaderDoc() {
  return build([p('GCash history I copied'), table([
    ['12/01/2026', 'Coffee', '(120.00)'],
    ['12/02/2026', 'Cash in from mom', '1,000.00'],
    ['12/03/2026', 'Milk tea', '-95.50'],
  ], { header: false })]);
}

/** Synthetic bills plan in the paragraph layout (month -> WEEK -> date -> "amount lender (PAID)"), with the same kinds of quirks. */
const BILLS_LINES = [
  ' November Bill', '', 'WEEK 1', 'November 3', '2750 Atome Loan (PAID)', 'November 4', '1840 Tiktok Loan (PAID)', 'November 6', '1260 Shopee Paylater (PAID)', 'Balance: 3k, 2,950 short', '',
  'WEEK 3', 'November 16', '640 TiktokLoan (Paid)', 'October 20', '4320 Atome Card (Paid)', 'Balance: 5k, short 0', '',
  'WEEK 4', 'November 24', '275 Shopee Loan ', '', 'NOVEMBER TOTAL” ', '', '',
  'WEEK 1', 'December 3 in', '2750 Atome Loan (Paid)', '2750 Atome Loan (Paid)', 'December 6', '1190 Shopee Paylater', 'Balance: 8000 Change: 1310', '',
  'WEEK 3', 'December 15', '5400 Atome Loan', 'October 20', '9800/4900 Atome Card', 'Balance: 8k if sell 7500, ', 'Short: ', '',
  'WEEK 5', 'Dec 24', '275 Shopee Loan ', 'Balance: 1500', '', '',
  'JANUARY ', 'WEEK 1', 'January 3', '2750 Atome Loan', '2750 Atome Loan ', 'Balance: 3500 Short: 2000', '',
  'WEEK 2', 'January 6 ', '1125 Shopee paylater', 'Balance: 2500 Change: 1375', '',
  'FEBRUARY', 'WEEK 1', 'February 3', '2750 Atome Loan', 'Balance: 2700 Short 50', '',
  'APRIL\nWEEK 5', 'April 3', '2750 Atome Loan', 'Balance: 2500 Short 249', '',
  'May 3', '2750 Atome Loan', '', 'August ', '2750 Atome Loan', 'September ', '', '4200 balance tiktok if approved', '',
  'PAID RECORDS ', '', 'une Bill', 'June 8', '780 Tiktok Loan (PAID)', 'June 22', '3350 Tiktok Loan ', '', 'Total: 3,900', 'Balance in Cash: 5150',
  'September Bill', 'September 9', '430 Shopee PayLater (PAID)', 'ICE CREAM - 800 IF SALE CONTINUES + 2k', '\\', 'Total: ₱430', 'Balance: 12480', 'Allowance: ₱7500', '',
  'October Bill', 'October 14', '5200 Atome Loan 1K REMAIN', 'October 28', '1080 Tiktok Pay (PAID)', 'Checkpoint; 4271', '',
  'November Bill', '', 'WEEK 1', 'November 3', '2750 Atome Loan (PAID)', 'November 4', '1840 Tiktok Loan (PAID)', '', 'WEEK 3', 'November 16', '640 Tiktok Loan', '',
];
function billsDoc(lines = BILLS_LINES) { return build(lines.map(t => p(t))); }

async function all() {
  return {
    'November 2026 expenses.docx': await expensesDoc(),
    'BPI_Statement_Nov2026.docx': await statementDoc(),
    'Allowance log.docx': await allowanceDoc(),
    'Budget plan 2026.docx': await budgetDoc(),
    'IOU John.docx': await loanDoc(),
    'Notes.docx': await notesDoc(),
    'gcash copy.docx': await noHeaderDoc(),
  };
}

module.exports = { all, expensesDoc, statementDoc, allowanceDoc, budgetDoc, loanDoc, notesDoc, noHeaderDoc, billsDoc, BILLS_LINES };

if (require.main === module) {
  // node scripts/sample-docs.js <folder>  -> writes the samples there
  const fs = require('node:fs'); const path = require('node:path');
  const out = process.argv[2] || path.join(require('node:os').tmpdir(), 'monei-sample-docs');
  fs.mkdirSync(out, { recursive: true });
  all().then(files => { for (const [n, b] of Object.entries(files)) fs.writeFileSync(path.join(out, n), b); console.log('wrote', Object.keys(files).length, 'files to', out); });
}
