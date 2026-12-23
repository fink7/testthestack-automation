const SYMBOL: Record<string, string> = { USD: '(?:(?:US)?\\$|USD)', EUR: '(?:€|EUR)', '%': '%' };

export const normalize = (text: string) => text.replace(/\s+/g, ' ').trim();

/** Does the text contain exactly this amount? "$10" is not found inside "$109"; "$9" matches "$9.00" and "9 €". */
export function containsAmount(text: string, amount: number, currency: string): boolean {
  const symbol = SYMBOL[currency];
  if (!symbol) return false;
  const [whole = '0', cents = '00'] = amount.toFixed(2).split('.');
  const integer = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '[., ]?'); // 1200, 1,200, 1.200
  const decimals = cents === '00' ? '(?:[.,]00)?' : `[.,]${cents.endsWith('0') ? `${cents[0]}0?` : cents}`;
  const value = `${integer}${decimals}`;
  return new RegExp(`${symbol} ?${value}(?![.,]?\\d)|(?<![\\d.,])${value} ?${symbol}`).test(normalize(text));
}

/** Same check for an amount written as "$9", "$1,140" or "€87.20"; other strings ("90%") are searched as they are. */
export function hasAmount(text: string, amount: string): boolean {
  const currency = { $: 'USD', '€': 'EUR' }[amount[0] ?? ''];
  return currency ? containsAmount(text, Number(amount.slice(1).replace(/,/g, '')), currency) : normalize(text).includes(amount);
}
