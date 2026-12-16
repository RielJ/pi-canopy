/** Dollars with cents: `$12.50`. */
export function money(usd: number): string {
  return `$${usd.toFixed(2)}`;
}
