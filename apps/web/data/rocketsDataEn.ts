/** English number format: comma thousands, decimal point (2,610 · 43.5). */
export function fmtEn(value: number, decimals = 0, signed = false): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value < 0 ? "−" : signed && value > 0 ? "+" : "";
  const [int, frac] = Math.abs(value).toFixed(decimals).split(".");
  return sign + int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (frac ? "." + frac : "");
}
