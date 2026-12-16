// Every number in the report must come from the data the tools returned. The model may round (2.674 → 2.67 or
// 2,7) and may write Slovenian formats (2.670 for thousands, 57,7 for decimals), but it may not
// compute or invent a number. A number with no source is reported, and the report is not sent as verified.
// (Slovenian "2.670" is read as 2670, so the prompt asks for at most 2 decimals.)

/** Every number found in tool results: numeric values, and numbers inside strings ("$39", "2026-12-14"). */
export function collectNumbers(value: unknown, out = new Set<number>()): Set<number> {
  if (typeof value === 'number' && Number.isFinite(value)) out.add(value);
  else if (typeof value === 'string') for (const m of value.matchAll(/\d+(?:\.\d+)?/g)) out.add(Number(m[0]));
  else if (Array.isArray(value)) for (const v of value) collectNumbers(v, out);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) collectNumbers(v, out);
  return out;
}

export interface FoundNumber { text: string; value: number; decimals: number }

/**
 * Numbers in report text. Slovenian style: "." groups thousands, "," is the decimal point.
 * English style (1,234.5) is accepted too. Ordered-list markers ("1. ") and links are skipped.
 */
export function numbersInText(markdown: string): FoundNumber[] {
  const text = markdown
    .replace(/\]\([^)]*\)/g, ']') // link targets
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*\d+\.\s/gm, ' '); // list markers
  const out: FoundNumber[] = [];
  // Thousands groups need exactly 3 digits after the separator and a first group that is not 0
  // (0,125 is a decimal); anything else is a decimal part. Spaces never group digits: "7 120" is two numbers.
  for (const m of text.matchAll(/(?<![\w.,])[1-9]\d{0,2}(?:[.,]\d{3}(?![\d]))+(?:,\d+)?(?![\w])|(?<![\w])\d+(?:[.,]\d+)?(?![\w])/g)) {
    const raw = m[0];
    let norm: string;
    if (/^[1-9]\d{0,2}(?:\.\d{3})+(?:,\d+)?$/.test(raw)) norm = raw.replace(/\./g, '').replace(',', '.');
    else if (/^[1-9]\d{0,2}(?:,\d{3})+(?:\.\d+)?$/.test(raw)) norm = raw.replace(/,/g, '');
    else norm = raw.replace(',', '.');
    const decimals = norm.includes('.') ? norm.split('.')[1]!.length : 0;
    out.push({ text: raw, value: Number(norm), decimals });
  }
  return out;
}

/** A number is supported if the data holds it, or holds a number that rounds to it at the same precision. */
export function unsupportedNumbers(markdown: string, data: Set<number>): string[] {
  const values = [...data];
  const bad = new Set<string>();
  for (const n of numbersInText(markdown)) {
    const f = 10 ** n.decimals;
    const ok = values.some((v) => v === n.value || Math.round(v * f) / f === n.value || Math.round(Math.abs(v) * f) / f === n.value);
    if (!ok) bad.add(n.text);
  }
  return [...bad];
}
