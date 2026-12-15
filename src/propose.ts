// From confirmed price changes to checked edits of the website's files.
// Claude proposes old → new text pairs; code decides which ones go into the pull request.
import Anthropic from '@anthropic-ai/sdk';
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { hasAmount } from './amount.ts';
import { describe, type Found } from './diff.ts';
import { EFFORT, MODEL, RATES, type LlmCall } from './extract.ts';
import { allowedNumbers, checkEdit, type CheckedEdit, type Edit, type PriceChange } from './guard.ts';
import { ARTICLES_DIR, findMentions, money, TOOLS_DIR, type Block, type SiteFile } from './site-text.ts';

const Answer = z.object({
  edits: z.array(z.object({ block_id: z.string(), old_text: z.string(), new_text: z.string() })),
  manual: z.array(z.object({ block_id: z.string(), note: z.string() })),
});
export type ProposerAnswer = z.infer<typeof Answer>;

export interface ProposerInput {
  tool: string;
  toolName: string;
  changes: { key: string; plan: string; old: string; new: string; oldAmount: string; newAmount: string }[];
  derived: { label: string; value: string }[];
  blocks: { id: string; text: string }[];
}

export type Proposer = (input: ProposerInput) => Promise<{ answer: ProposerAnswer | null; call: LlmCall }>;

export interface ManualItem { path: string; line: number; note: string; text: string }

export interface Proposal {
  tool: string;
  edits: CheckedEdit[];
  manual: ManualItem[];
  /** New contents of every file that changes, dates included. */
  files: SiteFile[];
  call: LlmCall | null;
}

const prompt = await readFile(new URL('../prompts/propose-edits.md', import.meta.url), 'utf8');

export const proposeWithClaude: Proposer = async (input) => {
  const rate = RATES[MODEL]!;
  const started = Date.now();
  const response = await new Anthropic().messages.parse({
    model: MODEL,
    max_tokens: 16_000,
    thinking: { type: 'adaptive' },
    system: prompt,
    messages: [{ role: 'user', content: `<request>\n${JSON.stringify(input, null, 2)}\n</request>` }],
    output_config: { effort: EFFORT, format: zodOutputFormat(Answer) },
  });
  const { input_tokens, output_tokens } = response.usage;
  return {
    answer: response.stop_reason === 'end_turn' ? (response.parsed_output ?? null) : null,
    call: {
      model: MODEL, inputTokens: input_tokens, outputTokens: output_tokens,
      costUsd: (input_tokens * rate.input + output_tokens * rate.output) / 1e6,
      durationMs: Date.now() - started, stopReason: response.stop_reason,
    },
  };
};

/** Yearly saving and monthly equivalent for plans whose monthly and yearly prices are both known. Computed here, never by Claude. */
function derived(current: Found[]): { label: string; value: string }[] {
  const out: { label: string; value: string }[] = [];
  const byKey = new Map(current.map((r) => [r.key, r]));
  for (const [key, monthly] of byKey) {
    const yearly = key.endsWith('-monthly') ? byKey.get(key.replace(/-monthly$/, '-yearly')) : undefined;
    if (!yearly || yearly.currency !== monthly.currency || yearly.amount <= monthly.amount) continue;
    const plan = key.replace(/-monthly$/, '');
    out.push(
      { label: `${plan}: yearly price per month`, value: money(Number((yearly.amount / 12).toFixed(2)), yearly.currency) },
      { label: `${plan}: saving per year on yearly billing`, value: money(Number((monthly.amount * 12 - yearly.amount).toFixed(2)), yearly.currency) },
      { label: `${plan}: saving in percent`, value: `${Math.round((1 - yearly.amount / (monthly.amount * 12)) * 100)}%` },
    );
  }
  return out;
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Ljubljana' }).format(new Date());

/** Dates are set by code: the tool's pricingCheckedOn and updatedDate of every article whose text changed. */
function stampDates(file: SiteFile, tool: string, date: string): string {
  if (file.path === `${TOOLS_DIR}/${tool}.json`) return file.content.replace(/("pricingCheckedOn":\s*")[^"]*(")/, `$1${date}$2`);
  if (!file.path.startsWith(ARTICLES_DIR)) return file.content;
  const [, fm = '', body = ''] = file.content.match(/^(---\n[\s\S]*?\n---\n)([\s\S]*)$/) ?? [];
  if (!fm) return file.content;
  const stamped = /^updatedDate:.*$/m.test(fm)
    ? fm.replace(/^updatedDate:.*$/m, `updatedDate: ${date}`)
    : fm.replace(/^(publishDate:.*)$/m, `$1\nupdatedDate: ${date}`);
  return stamped + body;
}

export async function propose(
  tool: string, toolName: string, changes: PriceChange[], current: Found[], files: SiteFile[], proposer: Proposer, date = today(),
): Promise<Proposal> {
  const moving = changes.filter((c) => money(c.old.amount, c.old.currency) !== money(c.now.amount, c.now.currency));
  const oldAmounts = [...new Set(moving.map((c) => money(c.old.amount, c.old.currency)))];
  const mentions = findMentions(files, tool, toolName, oldAmounts, [...new Set(changes.map((c) => c.plan))]);
  const manual: ManualItem[] = [];
  const noteFor = (b: Block, note: string) => manual.push({ path: b.path, line: b.line, note, text: b.text });

  // A change that is not about the amount (a promotion starts, a renewal price appears) has no text code can swap.
  for (const c of changes.filter((c) => !moving.includes(c))) {
    manual.push({ path: '', line: 0, note: `${c.key}: ${describe(c.old)} → ${describe(c.now)}. Same amount; check whether the article should mention it.`, text: '' });
  }
  if (!mentions.length) return { tool, edits: [], manual, files: [], call: null };

  const input: ProposerInput = {
    tool, toolName,
    changes: moving.map((c) => ({
      key: c.key, plan: c.plan, old: describe(c.old), new: describe(c.now),
      oldAmount: money(c.old.amount, c.old.currency), newAmount: money(c.now.amount, c.now.currency),
    })),
    derived: derived(current),
    blocks: mentions.map((b) => ({ id: b.id, text: b.text })),
  };
  const { answer, call } = await proposer(input);
  if (!answer) {
    mentions.forEach((b) => noteFor(b, `Claude gave no usable answer (${call.stopReason}); update by hand`));
    return { tool, edits: [], manual, files: [], call };
  }

  const byId = new Map(mentions.map((b) => [b.id, b]));
  /** Text of each block after the edits so far. Edits are applied inside their block, never elsewhere in the file. */
  const blockNow = new Map(mentions.map((b) => [b.id, b.text]));
  const contents = new Map(files.map((f) => [f.path, f.content]));
  const allowed = allowedNumbers(moving, current);
  const edits: CheckedEdit[] = [];
  for (const e of answer.edits) {
    const edit: Edit = { blockId: e.block_id, oldText: e.old_text, newText: e.new_text };
    const block = byId.get(edit.blockId);
    // Checked against the block and file as already edited, so two edits cannot overlap.
    const now = block && { ...block, text: blockNow.get(block.id)! };
    const file = block && { path: block.path, content: contents.get(block.path)! };
    const problem = checkEdit(edit, now, file, moving, allowed);
    if (problem || !block || !now || !file) {
      if (block) noteFor(block, `Proposed "${e.old_text}" → "${e.new_text}" was not applied: ${problem}`);
      else manual.push({ path: '', line: 0, note: `Claude referred to an unknown block ${e.block_id}`, text: '' });
      continue;
    }
    const edited = now.text.replace(edit.oldText, () => edit.newText);
    contents.set(block.path, file.content.replace(now.text, () => edited));
    blockNow.set(block.id, edited);
    edits.push({ ...edit, path: block.path });
  }
  for (const m of answer.manual) {
    const block = byId.get(m.block_id);
    if (block) noteFor(block, m.note);
  }
  // Whatever still quotes an old price and nobody explained goes to the person too.
  for (const b of mentions) {
    if (manual.some((m) => m.path === b.path && m.line === b.line)) continue;
    const left = oldAmounts.filter((a) => hasAmount(blockNow.get(b.id)!, a));
    if (left.length) noteFor(b, `still quotes ${left.join(', ')}; check it`);
  }

  const changed = files
    .filter((f) => contents.get(f.path) !== f.content)
    .map((f) => ({ path: f.path, content: stampDates({ path: f.path, content: contents.get(f.path)! }, tool, date) }));
  return { tool, edits, manual, files: changed, call };
}
