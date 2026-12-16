// The weekly report agent: Claude chooses which read-only tools to call and writes the report; code runs the
// tools, counts steps and dollars, and checks every number in the result against what the tools returned.
// A manual loop (not the SDK's tool runner) because the loop itself enforces the limits and the number check.
import Anthropic from '@anthropic-ai/sdk';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { RATES, type LlmCall } from '../extract.ts';
import { collectNumbers, unsupportedNumbers } from './numbers.ts';
import { localDate, reportTools, runTool, type ToolDeps } from './tools.ts';

export const REPORT_MODEL = 'claude-opus-5-5';
export const LIMITS = {
  /** Model calls per report, including the one correction round. */
  maxSteps: 10,
  /** Dollars per report. Checked after every call; the run stops before the next one. */
  maxCostUsd: 0.75,
  /** Rounds in which Claude may fix numbers the check rejected. */
  maxFixRounds: 1,
};

export type CreateMessage = (params: Anthropic.MessageCreateParamsNonStreaming) => Promise<Anthropic.Message>;

export interface ReportResult {
  markdown: string;
  /** The "## Povzetek" section, for Telegram. */
  summary: string;
  /** True when every number in the report was found in the tool results. */
  verified: boolean;
  unsupported: string[];
  steps: number;
  costUsd: number;
  toolCalls: { name: string; input: unknown; ok: boolean }[];
}

export class ReportError extends Error {
  readonly costUsd: number;
  constructor(message: string, costUsd: number) { super(message); this.costUsd = costUsd; }
}

const prompt = await readFile(new URL('../../prompts/weekly-report.md', import.meta.url), 'utf8');

export const apiTools: Anthropic.Tool[] = reportTools.map((t) => ({
  name: t.name,
  description: t.description,
  input_schema: z.toJSONSchema(t.input, { io: 'input' }) as Anthropic.Tool.InputSchema,
}));

const defaultCreate: CreateMessage = (params) => new Anthropic().messages.create(params);

export async function writeReport(
  deps: ToolDeps,
  opts: { create?: CreateMessage; log?: (call: LlmCall) => Promise<void> } = {},
): Promise<ReportResult> {
  const create = opts.create ?? defaultCreate;
  const rate = RATES[REPORT_MODEL]!;
  const today = localDate((deps.now ?? (() => new Date()))());
  const data = collectNumbers(today);
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: `Today is ${today}. Write this week's report.` }];
  const toolCalls: ReportResult['toolCalls'] = [];
  let costUsd = 0;
  let fixes = 0;

  for (let step = 1; step <= LIMITS.maxSteps; step++) {
    const started = Date.now();
    const response = await create({
      model: REPORT_MODEL,
      max_tokens: 16_000,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'medium' },
      system: prompt,
      tools: apiTools,
      messages,
    });
    const { input_tokens, output_tokens } = response.usage;
    const cost = (input_tokens * rate.input + output_tokens * rate.output) / 1e6;
    costUsd += cost;
    await opts.log?.({ model: REPORT_MODEL, inputTokens: input_tokens, outputTokens: output_tokens, costUsd: cost, durationMs: Date.now() - started, stopReason: response.stop_reason });
    messages.push({ role: 'assistant', content: response.content });

    if (response.stop_reason === 'tool_use') {
      if (costUsd >= LIMITS.maxCostUsd) throw new ReportError(`Stopped: $${costUsd.toFixed(2)} spent, limit $${LIMITS.maxCostUsd}`, costUsd);
      const uses = response.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
      const results = await Promise.all(uses.map(async (u): Promise<Anthropic.ToolResultBlockParam> => {
        const r = await runTool(deps, u.name, u.input);
        toolCalls.push({ name: u.name, input: u.input, ok: r.ok });
        if (!r.ok) return { type: 'tool_result', tool_use_id: u.id, content: r.error, is_error: true };
        collectNumbers(r.result, data);
        return { type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(r.result) };
      }));
      messages.push({ role: 'user', content: results });
      continue;
    }
    if (response.stop_reason !== 'end_turn') throw new ReportError(`Claude stopped with ${response.stop_reason}`, costUsd);

    const markdown = response.content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
    if (!markdown) throw new ReportError('Claude returned no report text', costUsd);
    const unsupported = unsupportedNumbers(markdown, data);
    const done = (verified: boolean): ReportResult => ({ markdown, summary: summaryOf(markdown), verified, unsupported, steps: step, costUsd, toolCalls });
    if (!unsupported.length) return done(true);
    if (fixes >= LIMITS.maxFixRounds || step === LIMITS.maxSteps || costUsd >= LIMITS.maxCostUsd) return done(false);
    fixes++;
    messages.push({
      role: 'user',
      content: `These numbers are not in any tool result: ${unsupported.join(', ')}. Rewrite the whole report without them: use only numbers the tools returned, or call a tool that returns the number.`,
    });
  }
  throw new ReportError(`Stopped after ${LIMITS.maxSteps} steps without a finished report`, costUsd);
}

export function summaryOf(markdown: string): string {
  const m = markdown.match(/^## Povzetek\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m);
  return (m?.[1] ?? markdown.slice(0, 1500)).trim();
}
