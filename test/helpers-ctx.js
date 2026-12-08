'use strict';
const { DEFAULT_CATEGORIES, DEFAULT_RULES } = require('../src/lib/rules');
function makeCtx(today = '2026-12-09') {
  const categories = DEFAULT_CATEGORIES.map((c, i) => ({ id: i + 1, name: c.name, kind: c.kind, key: c.key }));
  const byKey = Object.fromEntries(categories.map(c => [c.key, c.id]));
  const rules = [];
  for (const [k, words] of Object.entries(DEFAULT_RULES)) for (const w of words) rules.push({ pattern: w, category_id: byKey[k], source: 'default' });
  return {
    today, categories, rules, byKey,
    accounts: [{ id: 1, name: 'Cash', kind: 'cash' }, { id: 2, name: 'GCash', kind: 'ewallet' }, { id: 3, name: 'BPI Savings', kind: 'bank' }, { id: 4, name: 'Maya', kind: 'ewallet' }],
    loans: [{ id: 1, name: 'Loan from John', counterparty: 'John', direction: 'owe' }, { id: 2, name: 'Lent to Ana', counterparty: 'Ana', direction: 'owed' }],
    sources: [{ id: 1, name: 'Allowance', expected_amount: 200000, account_id: 2 }, { id: 2, name: 'Salary', expected_amount: null, account_id: 3 }, { id: 3, name: 'Gift' }, { id: 4, name: 'Side hustle' }],
    defaultAccountId: 1,
  };
}
module.exports = { makeCtx };
