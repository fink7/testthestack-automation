// Asks Claude to find the watched prices in the page text. Claude has no tools here: it can only return JSON.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { sha256 } from './page.ts';
import type { Source, Watch } from './sources.ts';

export const MODEL = 'claude-opus-5-5';
const EFFORT = 'medium';
/** USD per million tokens for MODEL. */
const RATE = { input: 4, output: 20 };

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

/** Changes whenever the prompt, the model or the watch list does, so old readings are not reused by mistake. */
export const configHash = (source: Source) =>
  sha256(JSON.stringify([prompt, MODEL, EFFORT, source.watch, z.toJSONSchema(schemaFor(source.watch ?? []))]));

export const extractWithClaude: Extractor = async (source, text) => {
  const watch = source.watch ?? [];
  const started = Date.now();
  // No fallback model on purpose: a refusal goes to a person, and every stored reading comes from the same model.
  const response = await new Anthropic().messages.parse({
    model: MODEL,
    max_tokens: 16_000,
    thinking: { type: 'adaptive' },
    system: prompt,
    messages: [{
      role: 'user',
      content: `Prices to look for:\n${JSON.stringify(watch, null, 2)}\n\n<page_text>\n${text}\n</page_text>`,
    }],
    output_config: { effort: EFFORT, format: zodOutputFormat(schemaFor(watch)) },
  });
  const { input_tokens, output_tokens } = response.usage;
  return {
    prices: response.stop_reason === 'end_turn' ? (response.parsed_output?.prices ?? null) : null,
    call: {
      model: MODEL,
      inputTokens: input_tokens,
      outputTokens: output_tokens,
      costUsd: (input_tokens * RATE.input + output_tokens * RATE.output) / 1e6,
      durationMs: Date.now() - started,
      stopReason: response.stop_reason,
    },
  };
};
