/**
 * Accounts — invoice lines and the GST on them. Pure: no database.
 *
 * Each line: qty × rate = gross. The invoice's discount (a % of each line, or
 * a fixed amount shared across the lines) comes off each line's gross (so GST
 * is charged on the reduced value), leaving the taxable value. GST at the
 * line's rate on that: inside one state it is CGST + SGST, half each (a line's
 * odd paisa goes to SGST, the next odd one to CGST, and so on, so the invoice's
 * two totals stay within a paisa of each other); across states it is IGST;
 * while either side's state is unknown it stays one unsplit GST figure.
 *
 * TDS is not part of the invoice total: the client deducts it from what they
 * pay, on the taxable value (before GST), and pays it to the government in our
 * name. The invoice shows it and the net amount payable.
 */

import { applyBp } from './util.js';

/** CGST and SGST are the two halves of the tax; an odd paisa goes on SGST so they add up to it. */
export function splitTax(taxPaise) {
  const first = Math.floor(taxPaise / 2);
  return [first, taxPaise - first];
}

/**
 * The tax kind for an invoice: 'cgst_sgst', 'igst', 'gst' (a state is
 * unknown, so not split), or null when no line carries any GST.
 */
export function taxKindFor({ supplierState, clientState, lines }) {
  if (!lines.some(l => l.gst_bp > 0)) return null;
  if (!supplierState || !clientState) return 'gst';
  return supplierState === clientState ? 'cgst_sgst' : 'igst';
}

/** qty in hundredths × rate in paise, rounded half up to the paisa. */
export const grossOf = (qtyX100, ratePaise) => applyBp(ratePaise, qtyX100 * 100);

/**
 * A fixed discount shared across the lines in proportion to each line's gross,
 * in whole paise that add up to it exactly (the paise left over by rounding go
 * to the lines with the largest remainders). Never more than a line's gross.
 */
export function shareFixedDiscount(grosses, fixedPaise) {
  const total = grosses.reduce((a, g) => a + g, 0);
  const amount = Math.min(fixedPaise, total);
  if (!amount) return grosses.map(() => 0);
  const exact = grosses.map(g => (g * amount) / total);
  const shares = exact.map(Math.floor);
  let left = amount - shares.reduce((a, x) => a + x, 0);
  const order = exact.map((x, i) => [x - Math.floor(x), i]).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (const [, i] of order) { if (!left) break; shares[i]++; left--; }
  return shares;
}

/**
 * Every figure on an invoice from its lines.
 * lines: [{ qty_x100, rate_paise, gst_bp, ... }]; discountBp and tdsBp may be null.
 */
export function computeInvoice(lines, { taxKind, discountBp = null, discountFixedPaise = null, tdsBp = null }) {
  const grosses = lines.map(l => grossOf(l.qty_x100, l.rate_paise));
  const fixedShares = discountFixedPaise ? shareFixedDiscount(grosses, discountFixedPaise) : null;
  let odd = 0;
  const out = lines.map((l, i) => {
    const gross = grosses[i];
    const discount = fixedShares ? fixedShares[i] : discountBp ? applyBp(gross, discountBp) : 0;
    const taxable = gross - discount;
    const tax = taxKind ? applyBp(taxable, l.gst_bp) : 0;
    let cgst = 0, sgst = 0, igst = 0;
    if (taxKind === 'cgst_sgst') {
      [cgst, sgst] = splitTax(tax);
      if (tax % 2 && odd++ % 2) [cgst, sgst] = [sgst, cgst];
    }
    else if (taxKind === 'igst') igst = tax;
    return { ...l, position: i, gross_paise: gross, discount_paise: discount, taxable_paise: taxable,
      tax_paise: tax, cgst_paise: cgst, sgst_paise: sgst, igst_paise: igst, total_paise: taxable + tax };
  });
  const sum = (k) => out.reduce((s, l) => s + l[k], 0);
  const taxable = sum('taxable_paise');
  const tax = sum('tax_paise');
  const rates = [...new Set(out.map(l => l.gst_bp))];
  return {
    lines: out,
    gross_paise: sum('gross_paise'),
    discount_bp: fixedShares ? null : discountBp || null,
    discount_fixed_paise: fixedShares ? discountFixedPaise : null,
    discount_paise: sum('discount_paise'),
    subtotal_paise: taxable,
    tax_kind: taxKind,
    tax_percent_bp: taxKind ? (rates.length === 1 ? rates[0] : null) : null,
    tax_paise: tax,
    cgst_paise: sum('cgst_paise'),
    sgst_paise: sum('sgst_paise'),
    igst_paise: sum('igst_paise'),
    total_paise: taxable + tax,
    tds_bp: tdsBp || null,
    tds_paise: tdsBp ? applyBp(taxable, tdsBp) : 0,
  };
}
