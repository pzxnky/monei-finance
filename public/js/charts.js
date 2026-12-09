// Chart.js wrappers that read colors from the CSS tokens so both themes stay consistent.
import { money, state } from './ui.js';

function css(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
export function theme() {
  return {
    text: css('--text'), text2: css('--text-2'), muted: css('--muted'), grid: css('--chart-grid'), accent: css('--accent'),
    neutral: css('--chart-neutral'), neutral2: css('--chart-neutral-2'), card: css('--card'), neg: css('--neg'), mono: css('--mono'), font: css('--font'),
  };
}
function compact(cents) {
  const v = Math.abs(cents / 100); const s = state.settings.currency_symbol || '₱';
  const sign = cents < 0 ? '−' : '';
  if (v >= 1e6) return sign + s + (v / 1e6).toFixed(v >= 1e7 ? 0 : 1) + 'M';
  if (v >= 1e3) return sign + s + (v / 1e3).toFixed(v >= 1e4 ? 0 : 1) + 'k';
  return sign + s + Math.round(v);
}

function base(t) {
  return {
    responsive: true, maintainAspectRatio: false, animation: { duration: 400 },
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        backgroundColor: t.card, titleColor: t.text, bodyColor: t.text2, borderColor: t.grid, borderWidth: 1, padding: 10, cornerRadius: 8,
        titleFont: { family: t.font, weight: '500' }, bodyFont: { family: t.mono }, boxPadding: 4, usePointStyle: true,
        callbacks: { label: (c) => ` ${c.dataset.label}: ${money(Math.round(c.raw * 100))}` },
      },
    },
    scales: {
      x: { grid: { display: false }, border: { display: false }, ticks: { color: t.muted, font: { family: t.mono, size: 11 } } },
      y: { grid: { color: t.grid, drawTicks: false }, border: { display: false }, ticks: { color: t.muted, font: { family: t.mono, size: 11 }, padding: 8, maxTicksLimit: 6, callback: (v) => compact(Math.round(v * 100)) } },
    },
  };
}

const charts = new Set();
function make(canvas, cfg) {
  if (!window.Chart) return null;
  const c = new window.Chart(canvas, cfg);
  charts.add(c);
  return c;
}
export function destroyAll() { for (const c of charts) c.destroy(); charts.clear(); }

/** Income vs expense per month: income in the accent, spending in a neutral step, the current month a touch stronger. */
export function cashflowChart(canvas, months, labels) {
  const t = theme();
  const cur = new Date().toISOString().slice(0, 7);
  return make(canvas, {
    type: 'bar',
    data: {
      labels,
      datasets: [
        { label: 'Income', data: months.map(m => m.income / 100), backgroundColor: months.map(m => m.month === cur ? t.accent : t.accent + 'b3'), borderRadius: 4, maxBarThickness: 18, categoryPercentage: 0.7, barPercentage: 0.9 },
        { label: 'Spending', data: months.map(m => m.expense / 100), backgroundColor: months.map(m => m.month === cur ? t.neutral2 : t.neutral), borderRadius: 4, maxBarThickness: 18, categoryPercentage: 0.7, barPercentage: 0.9 },
      ],
    },
    options: emptySafe(base(t), months.flatMap(m => [m.income, m.expense])),
  });
}

/** With no data, give the axis a sensible range instead of repeated "₱0 / ₱1" ticks. */
function emptySafe(opts, values) {
  if (!values.some(v => v > 0)) { opts.scales.y.suggestedMin = 0; opts.scales.y.suggestedMax = 1000; }
  return opts;
}

export function lineChart(canvas, labels, values, label = 'Net worth') {
  const t = theme();
  const opts = base(t);
  return make(canvas, {
    type: 'line',
    data: { labels, datasets: [{ label, data: values.map(v => v / 100), borderColor: t.accent, borderWidth: 2, tension: 0.35, pointRadius: 0, pointHoverRadius: 4, pointBackgroundColor: t.accent, fill: { target: 'origin', above: t.accent + '14', below: t.neg + '14' } }] },
    options: opts,
  });
}

export function donutChart(canvas, items) {
  const t = theme();
  return make(canvas, {
    type: 'doughnut',
    data: { labels: items.map(i => i.name), datasets: [{ label: 'Spent', data: items.map(i => i.amount / 100), backgroundColor: items.map(i => i.color), borderColor: t.card, borderWidth: 2, hoverOffset: 4 }] },
    options: {
      responsive: true, maintainAspectRatio: false, cutout: '68%', animation: { duration: 400 },
      plugins: { legend: { display: false }, tooltip: { ...base(t).plugins.tooltip, callbacks: { label: (c) => ` ${c.label}: ${money(Math.round(c.raw * 100))}` } } },
    },
  });
}

export function barsChart(canvas, labels, datasets) {
  const t = theme();
  return make(canvas, { type: 'bar', data: { labels, datasets: datasets.map((d, i) => ({ borderRadius: 4, maxBarThickness: 22, backgroundColor: i === 0 ? t.accent : t.neutral, ...d, data: d.data.map(v => v / 100) })) }, options: base(t) });
}
