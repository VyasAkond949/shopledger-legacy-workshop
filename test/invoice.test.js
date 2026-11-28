const assert = require('node:assert/strict');
const test = require('node:test');
const invoice = require('../lib/invoice');
const orders = require('../lib/orders');
const pricing = require('../lib/pricing');
const reports = require('../lib/reports');

function billedOrder(items, coupon = '') {
  const db = { nextOrderId: 1001, orders: [] };
  const totals = pricing.computeTotals(items, coupon);
  const order = orders.add(db, { ...totals, items, coupon, date: '2026-01-01' });
  return { db, order, totals };
}

test('an undiscounted 18% order agrees with its printed invoice', () => {
  const { order } = billedOrder([{ name: 'Tea', hsn: '0902', price: 50, qty: 2 }]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.equal(order.total, 118);
  assert.equal(figures.total, 118);
  assert.equal(figures.tax, 18);
  assert.equal(figures.cgst, 9);
  assert.equal(figures.sgst, 9);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});

test('the printed invoice matches billed GST and total for a discounted mixed-HSN order', () => {
  const { order } = billedOrder([
    { name: 'Rice', hsn: '1006', price: 150, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 200, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);
  const html = invoice.render(order);

  assert.deepEqual({ tax: figures.tax, total: figures.total }, { tax: 51.30, total: 591.30 });
  assert.match(html, /CGST \+ SGST \(Total GST\)<\/td><td class="r">₹51\.30/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹591\.30/);
  assert.doesNotMatch(html, /Accountant Reconciliation Notice/);
});

test('mixed HSN lines print their billed GST slabs and reconcile with the ledger', () => {
  const { db, order, totals } = billedOrder([
    { name: 'Rice', hsn: '1006', price: 150, qty: 2 },
    { name: 'Ghee', hsn: '0405', price: 200, qty: 1 },
    { name: 'Tea', hsn: '0902', price: 100, qty: 1 }
  ], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(totals.lines.map(line => [line.gstPercent, line.discount, line.tax]), [
    [5, 30, 13.50], [12, 20, 21.60], [18, 10, 16.20]
  ]);
  assert.deepEqual([order.subtotal, order.discount, order.tax, order.total], [600, 60, 51.30, 591.30]);
  assert.deepEqual([totals.cgst, totals.sgst], [25.65, 25.65]);
  assert.deepEqual(figures.rows.map(row => [row.gstPercent, row.lineTax]), [
    [5, 13.50], [12, 21.60], [18, 16.20]
  ]);
  assert.deepEqual(
    [figures.subtotal, figures.discount, figures.tax, figures.cgst, figures.sgst, figures.total],
    [600, 60, 51.30, 25.65, 25.65, 591.30]
  );

  const { mismatchCount, totalDelta, rows } = reports.getGstReconciliation(db);
  assert.equal(mismatchCount, 0);
  assert.equal(totalDelta, 0);
  assert.equal(rows[0].ledgerTax, 51.30);
  assert.equal(rows[0].invoiceTax, 51.30);
  assert.equal(rows[0].delta, 0);
  assert.equal(rows[0].matched, true);
});

test('the invoice applies the billed percentage discount cap before GST', () => {
  const { order } = billedOrder([{ name: 'Tea', hsn: '0902', price: 2000, qty: 1 }], 'SAVE10');
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([order.discount, order.tax, order.total], [150, 333, 2183]);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [150, 333, 2183]);
});

test('the invoice applies the flat discount before GST', () => {
  const { order } = billedOrder([{ name: 'Tea', hsn: '0902', price: 300, qty: 1 }], 'FLAT50');
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual([order.discount, order.tax, order.total], [50, 45, 295]);
  assert.deepEqual([figures.discount, figures.tax, figures.total], [50, 45, 295]);
});

test('the invoice uses the billed zero, decimal and percentage GST rates', () => {
  const { order, totals } = billedOrder([
    { name: 'Exempt item', price: 100, qty: 1, gstRate: 0 },
    { name: 'Reduced-rate item', price: 100, qty: 1, gstRate: 0.05 },
    { name: 'Percentage-rate item', price: 100, qty: 1, gstRate: 5 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(totals.lines.map(line => [line.gstPercent, line.tax]), [[0, 0], [5, 5], [5, 5]]);
  assert.deepEqual(figures.rows.map(row => [row.gstPercent, row.lineTax]), [[0, 0], [5, 5], [5, 5]]);
  assert.equal(order.total, 310);
  assert.equal(figures.total, 310);
});

test('the invoice sums rounded line GST before splitting CGST and SGST', () => {
  const { order, totals } = billedOrder([
    { name: 'Tea sample', price: 0.03, qty: 1 },
    { name: 'Coffee sample', price: 0.03, qty: 1 }
  ]);
  const figures = invoice.computeInvoiceFigures(order);

  assert.deepEqual(totals.lines.map(line => line.tax), [0.01, 0.01]);
  assert.deepEqual(figures.rows.map(row => row.lineTax), [0.01, 0.01]);
  assert.deepEqual([totals.tax, totals.cgst, totals.sgst, totals.total], [0.02, 0.01, 0.01, 0.08]);
  assert.deepEqual([figures.tax, figures.cgst, figures.sgst, figures.total], [0.02, 0.01, 0.01, 0.08]);
});

test('the invoice warns when its total differs from the stored total by one paisa', () => {
  const { order } = billedOrder([{ name: 'Tea', price: 100, qty: 1 }]);

  assert.match(invoice.render({ ...order, total: 117.99 }), /by \+₹0\.01/);
  assert.match(invoice.render({ ...order, total: 118.01 }), /by -₹0\.01/);
});

test('CURRENT BEHAVIOUR: tax-only discrepancies appear in reconciliation without a printed warning', () => {
  const { db, order } = billedOrder([{ name: 'Tea', price: 100, qty: 1 }]);
  order.tax = 17.99;

  const reconciliation = reports.getGstReconciliation(db);
  assert.equal(reconciliation.mismatchCount, 1);
  assert.equal(reconciliation.totalDelta, 0);
  assert.equal(reconciliation.rows[0].matched, false);
  assert.equal(reconciliation.rows[0].ledgerTax, 17.99);
  assert.equal(reconciliation.rows[0].invoiceTax, 18);
  assert.doesNotMatch(invoice.render(order), /Accountant Reconciliation Notice/);
});
