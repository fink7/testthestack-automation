// Asks Claude to find the watched prices in the page text. Claude has no tools here: it can only return JSON.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { sha256 } from './page.ts';
import type { Source, Watch } from './sources.ts';
import { isReadByCode } from './by-code.ts';

export const MODEL = 'claude-opus-5-5';
export const EFFORT = 'medium';
/** USD per million tokens, from the official price list (prompts up to 100K tokens). */
export const RATES: Record<string, { input: number; output: number }> = {
  'claude-opus-5-5': { input: 4, output: 20 },
  'claude-sonnet-5-5': { input: 2, output: 10 },
  'claude-haiku-5-5': { input: 0.1, output: 0.5 },
};

const schemaFor = (watch: Watch[]) =>
  z.object({
    prices: z.array(
      z.object({
        key: z.enum(watch.map((w) => w.key) as [string, ...string[]]),
        status: z.enum(['found', 'not_found']),
        amount: z.number().nullable(),
        currency: z.enum(['USD', 'EUR', '%']).nullable(),
        quote: z.string().nullable(),
        is_promo: z.boolean(),
        renewal_amount: z.number().nullable(),
        renewal_quote: z.string().nullable(),
      }),
    ),
  });

export type RawPrice = z.infer<ReturnType<typeof schemaFor>>['prices'][number];

export interface LlmCall {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  stopReason: string | null;
}

export interface Extraction {
  /** null = Claude gave no usable answer (refusal, cut off); see call.stopReason. */
  prices: RawPrice[] | null;
  call: LlmCall;
}

export type Extractor = (source: Source, text: string) => Promise<Extraction>;

const prompt = await readFile(new URL('../prompts/extract-prices.md', import.meta.url), 'utf8');

/** The prices Claude is asked for; code reads or adds up the rest. */
const askedOf = (source: Source) => (source.watch ?? []).filter((w) => !isReadByCode(w));

/** Changes whenever the prompt, the model or the watch list does, so old readings are not reused by mistake. */
export const configHash = (source: Source) =>
  sha256(JSON.stringify([prompt, MODEL, EFFORT, source.watch, z.toJSONSchema(schemaFor(askedOf(source)))]));

export const extractorFor = (model: string): Extractor => async (source, text) => {
  const rate = RATES[model];
  if (!rate) throw new Error(`No price list entry for ${model}`);
  const watch = askedOf(source);
  const started = Date.now();
  // No fallback model on purpose: a refusal goes to a person, and every stored reading comes from the same model.
  const response = await new Anthropic().messages.parse({
    model,
    max_tokens: 16_000,
    thinking: { type: 'adaptive' },
    system: prompt,
    messages: [{
      role: 'user',
      content: `Prices to look for:\n${JSON.stringify(watch.map(({ viewMustNotSay: _, ...w }) => w), null, 2)}\n\n<page_text>\n${text}\n</page_text>`,
    }],
    output_config: { effort: EFFORT, format: zodOutputFormat(schemaFor(watch)) },
  });
  const { input_tokens, output_tokens } = response.usage;
  return {
    prices: response.stop_reason === 'end_turn' ? (response.parsed_output?.prices ?? null) : null,
    call: {
      model,
      inputTokens: input_tokens,
      outputTokens: output_tokens,
      costUsd: (input_tokens * rate.input + output_tokens * rate.output) / 1e6,
      durationMs: Date.now() - started,
      stopReason: response.stop_reason,
    },
  };
};

export const extractWithClaude = extractorFor(MODEL);
