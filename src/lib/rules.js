'use strict';
// Default categories, keyword rules, auto-categorization and duplicate detection.

const DEFAULT_CATEGORIES = [
  // expense
  { key: 'food', name: 'Food & dining', kind: 'expense', icon: 'utensils', color: '#c2410c' },
  { key: 'groceries', name: 'Groceries', kind: 'expense', icon: 'shopping-basket', color: '#a16207' },
  { key: 'transport', name: 'Transport', kind: 'expense', icon: 'bus', color: '#0369a1' },
  { key: 'bills', name: 'Bills & utilities', kind: 'expense', icon: 'receipt', color: '#4d7c0f' },
  { key: 'housing', name: 'Rent & housing', kind: 'expense', icon: 'house', color: '#7c2d12' },
  { key: 'shopping', name: 'Shopping', kind: 'expense', icon: 'shopping-bag', color: '#be185d' },
  { key: 'health', name: 'Health', kind: 'expense', icon: 'heart-pulse', color: '#b91c1c' },
  { key: 'education', name: 'Education', kind: 'expense', icon: 'graduation-cap', color: '#1d4ed8' },
  { key: 'entertainment', name: 'Entertainment', kind: 'expense', icon: 'clapperboard', color: '#6d28d9' },
  { key: 'subscriptions', name: 'Subscriptions', kind: 'expense', icon: 'repeat', color: '#0f766e' },
  { key: 'personal', name: 'Personal care', kind: 'expense', icon: 'sparkle', color: '#9d174d' },
  { key: 'gifts', name: 'Gifts & donations', kind: 'expense', icon: 'gift', color: '#b45309' },
  { key: 'travel', name: 'Travel', kind: 'expense', icon: 'plane', color: '#0e7490' },
  { key: 'fees', name: 'Fees & charges', kind: 'expense', icon: 'badge-percent', color: '#57534e' },
  { key: 'loans', name: 'Loans', kind: 'expense', icon: 'handshake', color: '#44403c' },
  { key: 'other', name: 'Other', kind: 'expense', icon: 'circle-dashed', color: '#71717a' },
  // income
  { key: 'allowance', name: 'Allowance', kind: 'income', icon: 'wallet', color: '#15803d' },
  { key: 'salary', name: 'Salary', kind: 'income', icon: 'briefcase', color: '#166534' },
  { key: 'business', name: 'Business & side hustle', kind: 'income', icon: 'store', color: '#047857' },
  { key: 'gift_in', name: 'Gifts received', kind: 'income', icon: 'gift', color: '#65a30d' },
  { key: 'interest', name: 'Interest', kind: 'income', icon: 'percent', color: '#0d9488' },
  { key: 'refunds', name: 'Refunds', kind: 'income', icon: 'undo-2', color: '#0891b2' },
  { key: 'loans_in', name: 'Loan money', kind: 'income', icon: 'handshake', color: '#44403c' },
  { key: 'other_in', name: 'Other income', kind: 'income', icon: 'circle-dashed', color: '#71717a' },
];

// keyword -> category key. Matched as whole words against merchant + description.
const DEFAULT_RULES = {
  food: ['lunch', 'dinner', 'breakfast', 'merienda', 'snack', 'snacks', 'coffee', 'cafe', 'meal', 'food', 'restaurant', 'jollibee', 'mcdo', 'mcdonalds', "mcdonald's", 'kfc', 'chowking', 'mang inasal', 'greenwich', 'starbucks', 'pizza', 'burger', 'milk tea', 'milktea', 'foodpanda', 'grabfood', 'shakeys', 'tapsilog', 'eat', 'drinks'],
  groceries: ['grocery', 'groceries', 'supermarket', 'puregold', 'sm supermarket', 'savemore', 'robinsons supermarket', 'alfamart', '7-eleven', '7 eleven', 'ministop', 'palengke', 'market', 'landers', 's&r'],
  transport: ['grab', 'angkas', 'joyride', 'taxi', 'jeep', 'jeepney', 'tricycle', 'bus', 'fare', 'mrt', 'lrt', 'gas', 'fuel', 'petron', 'shell', 'caltex', 'parking', 'toll', 'autosweep', 'easytrip', 'beep', 'uber', 'transport'],
  bills: ['meralco', 'electric', 'electricity', 'water', 'maynilad', 'manila water', 'pldt', 'globe', 'smart', 'converge', 'internet', 'wifi', 'load', 'postpaid', 'bill', 'bills', 'utilities', 'sky cable'],
  housing: ['rent', 'dorm', 'condo', 'association dues', 'housing', 'apartment'],
  shopping: ['shopee', 'lazada', 'zalora', 'uniqlo', 'h&m', 'shopping', 'clothes', 'shoes', 'mall', 'sm store'],
  health: ['mercury drug', 'watsons', 'pharmacy', 'medicine', 'doctor', 'hospital', 'clinic', 'dental', 'checkup', 'vitamins', 'health'],
  education: ['tuition', 'school', 'books', 'book', 'school supplies', 'national bookstore', 'course', 'udemy', 'enrollment'],
  entertainment: ['movie', 'movies', 'cinema', 'concert', 'games', 'steam', 'playstation', 'entertainment', 'karaoke'],
  subscriptions: ['netflix', 'spotify', 'youtube premium', 'disney', 'icloud', 'google one', 'chatgpt', 'subscription', 'prime video', 'canva'],
  personal: ['haircut', 'salon', 'barber', 'spa', 'skincare', 'personal care', 'laundry'],
  gifts: ['gift', 'donation', 'birthday', 'church', 'offering', 'charity'],
  travel: ['hotel', 'airbnb', 'flight', 'cebu pacific', 'philippine airlines', 'airasia', 'travel', 'resort', 'agoda', 'booking.com'],
  fees: ['fee', 'fees', 'service charge', 'bank charge', 'transfer fee', 'penalty', 'interest charge', 'annual fee'],
  allowance: ['allowance', 'baon'],
  salary: ['salary', 'payroll', 'paycheck', 'sahod', 'wage', 'wages'],
  business: ['sales', 'commission', 'freelance', 'client', 'side hustle', 'business'],
  gift_in: ['gift from', 'pamasko', 'aguinaldo'],
  interest: ['interest earned', 'interest income', 'interest'],
  refunds: ['refund', 'cashback', 'rebate', 'reversal'],
};

function norm(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’']/g, "'").replace(/[^a-z0-9&'.\- ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function containsWord(hay, needle) {
  if (!needle) return false;
  return new RegExp('(^|[^a-z0-9])' + escapeRe(needle) + '($|[^a-z0-9])').test(hay);
}

/**
 * Pick a category for a description.
 * rules: [{pattern, category_id, source, hits}] user/learned rules take priority over defaults,
 * longer (more specific) patterns win within the same priority.
 * kind: 'expense' | 'income' restricts to categories of that kind.
 */
function categorize(text, rules, categoriesById, kind) {
  const hay = norm(text);
  if (!hay) return null;
  const prio = { learned: 3, user: 3, default: 1 };
  let best = null;
  for (const r of rules) {
    const cat = categoriesById.get(r.category_id);
    if (!cat || cat.deleted_at) continue;
    if (kind && cat.kind !== kind) continue;
    const p = norm(r.pattern);
    if (!p || !containsWord(hay, p)) continue;
    const score = (prio[r.source] || 2) * 1000 + p.length * 10 + Math.min(9, r.hits || 0);
    if (!best || score > best.score) best = { score, category_id: r.category_id, rule: r };
  }
  return best ? best.category_id : null;
}

/** Normalized key used to recognise a merchant when learning rules. */
function merchantKey(s) {
  return norm(s).replace(/\b(inc|corp|co|ltd|branch|store|ph|phils?|philippines)\b\.?/g, '').replace(/[#\d]+$/g, '').replace(/\s+/g, ' ').trim();
}

/** Duplicate key: same date + amount + type + normalized description. */
function dupKey(t) {
  return [t.date, t.type || '', t.amount, norm(t.merchant || t.description || '').replace(/[^a-z0-9]/g, '')].join('|');
}

/** Mark rows that duplicate existing transactions or earlier rows in the same batch. */
function findDuplicates(rows, existing) {
  const seen = new Map();
  for (const e of existing) seen.set(dupKey(e), { source: 'existing', id: e.id });
  return rows.map((r, i) => {
    const k = dupKey(r);
    const hit = seen.get(k);
    if (!seen.has(k)) seen.set(k, { source: 'file', index: i });
    return hit ? { duplicate: true, of: hit } : { duplicate: false };
  });
}

module.exports = { DEFAULT_CATEGORIES, DEFAULT_RULES, norm, categorize, merchantKey, dupKey, findDuplicates, containsWord };
