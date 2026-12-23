// node scripts/build-n8n.ts → n8n/*.json
// The four workflows are written as code so a change is reviewable in a diff; n8n imports the JSON.
// Secrets are never in the JSON: n8n reads WORKER_TOKEN, TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID from its environment.
import { writeFile } from 'node:fs/promises';

type Node = { id: string; name: string; type: string; typeVersion: number; position: [number, number]; parameters: Record<string, unknown>; [k: string]: unknown };

const ERROR_WORKFLOW_ID = 'ttsErrorHandler1';
const node = (name: string, type: string, typeVersion: number, position: [number, number], parameters: Record<string, unknown>, extra: Record<string, unknown> = {}): Node =>
  ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), name, type: `n8n-nodes-base.${type}`, typeVersion, position, parameters, ...extra });

const retry = { retryOnFail: true, maxTries: 3, waitBetweenTries: 5000 };
const workerHeaders = { sendHeaders: true, headerParameters: { parameters: [{ name: 'x-worker-token', value: '={{ $env.WORKER_TOKEN }}' }] } };

/** POST to the worker. The worker answers 200 even for "already merged", so n8n only retries real failures. */
const worker = (name: string, path: string, position: [number, number], body?: string, timeoutMs = 60_000) =>
  node(name, 'httpRequest', 4.2, position, {
    method: 'POST',
    url: `={{ $env.WORKER_URL }}${path}`,
    ...workerHeaders,
    ...(body ? { sendBody: true, specifyBody: 'json', jsonBody: body } : {}),
    options: { timeout: timeoutMs },
  }, retry);

/** A call to the Telegram Bot API; the item must carry the method's fields in $json.telegram. */
const telegram = (name: string, method: string, position: [number, number]) =>
  node(name, 'httpRequest', 4.2, position, {
    method: 'POST',
    url: `=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/${method}`,
    sendBody: true,
    specifyBody: 'json',
    jsonBody: `={{ JSON.stringify({ chat_id: $env.TELEGRAM_CHAT_ID, ...$json.telegram }) }}`,
    options: { timeout: 20_000 },
  }, retry);

const code = (name: string, position: [number, number], jsCode: string, perItem = false) =>
  node(name, 'code', 2, position, perItem ? { mode: 'runOnceForEachItem', jsCode } : { jsCode });
const schedule = (name: string, cron: string, position: [number, number]) =>
  node(name, 'scheduleTrigger', 1.2, position, { rule: { interval: [{ field: 'cronExpression', expression: cron }] } });

/** "Run now" from the editor or from the command line (n8n execute), beside the schedule. */
const manual = (position: [number, number]) => node('Run now', 'manualTrigger', 1, position, {});

const connect = (...chain: string[]) => chain.slice(0, -1).map((from, i) => [from, chain[i + 1]!] as const);
function connections(pairs: (readonly [string, string, number?])[]) {
  const out: Record<string, { main: { node: string; type: 'main'; index: number }[][] }> = {};
  for (const [from, to, output = 0] of pairs) {
    out[from] ??= { main: [] };
    while (out[from].main.length <= output) out[from].main.push([]);
    out[from].main[output]!.push({ node: to, type: 'main', index: 0 });
  }
  return out;
}

const workflow = (id: string, name: string, nodes: Node[], pairs: (readonly [string, string, number?])[], settings: Record<string, unknown> = {}) => ({
  id, name, nodes, connections: connections(pairs), active: false,
  settings: { executionOrder: 'v1', timezone: 'Europe/Ljubljana', errorWorkflow: ERROR_WORKFLOW_ID, ...settings },
  pinData: {}, tags: [],
});

// Shared by the daily and weekly messages: Approve carries the commit the person is looking at.
const buttons = `const keyboard = (id, sha) => ({ inline_keyboard: [[
  { text: '✅ Approve', callback_data: 'a:' + id + ':' + sha.slice(0, 7) },
  { text: '❌ Reject', callback_data: 'r:' + id },
]] });`;

const daily = workflow('ttsDailyCheck001', 'daily-price-check', [
  schedule('Every day 07:00', '0 7 * * *', [0, 0]),
  manual([0, 200]),
  worker('Check all prices', '/daily', [220, 0], undefined, 30 * 60_000),
  code('Write messages', [440, 0], `${buttons}
const r = $input.first().json;
if (r.paused) return [{ json: { telegram: { text: '⏸ Price monitor is paused (PAUSED=1). Nothing was checked.' } } }];
const out = [];
// Telegram refuses texts over 4096 characters, and one new base price can move every tier of a plan at once.
const fit = (items, room) => {
  let n = 0;
  for (let used = 0; n < items.length && (used += items[n].length + 1) <= room; n++);
  return [...items.slice(0, n), ...(n < items.length ? ['… and ' + (items.length - n) + ' more'] : [])].join('\\n');
};
const quiet = r.sources.filter((s) => s.outcome === 'ok' && !s.changes.length).length;
const loud = r.sources.filter((s) => s.outcome !== 'ok' || s.changes.length);
const line = (s) => {
  const room = Math.floor(3400 / loud.length);
  const head = ((s.outcome === 'ok' ? '✓ ' : s.outcome === 'needs_review' ? '⚠️ ' : '✗ ') + s.tool + (s.detail ? ' – ' + s.detail : '')).slice(0, room);
  const changes = fit(s.changes.map((c) => '   ' + c.key + ': ' + c.oldValue + ' → ' + c.newValue + ' [' + c.state + ']'), room - head.length);
  return head + (changes ? '\\n' + changes : '');
};
out.push({ json: { telegram: {
  text: '📊 Prices ' + r.date + ': ' + quiet + ' of ' + r.sources.length + ' unchanged' + (loud.length ? '\\n\\n' + loud.map(line).join('\\n') : '')
    + (r.closed.length ? '\\n\\nClosed outdated pull requests: ' + r.closed.join(', ') : '')
    + '\\n\\nClaude: $' + r.costUsd.toFixed(4),
  disable_web_page_preview: true,
} } });
for (const p of r.proposals) {
  const changes = (room) => fit(p.changes.map((c) => c.key + ': ' + c.oldValue + ' → ' + c.newValue + '\\n   “' + c.quote.slice(0, 120) + '”'), room);
  const manual = p.manual.length ? '\\n\\n' + p.manual.length + ' places for you to update by hand (listed in the pull request).' : '';
  if (p.status === 'opened') out.push({ json: { telegram: {
    text: '💲 ' + p.tool + ' #' + p.proposalId + '\\n' + changes(3000) + '\\n\\n' + p.edits + ' edits by code.' + manual
      + '\\nOpen the pricing page in a private window before approving.\\n' + p.prUrl,
    reply_markup: keyboard(p.proposalId, p.headSha),
    disable_web_page_preview: true,
  } } });
  if (p.status === 'manual') out.push({ json: { telegram: {
    text: '✍️ ' + p.tool + ': confirmed change, but nothing code may edit.\\n' + changes(800) + '\\n\\n'
      + p.manual.map((m) => '• ' + (m.path ? m.path.split('/').pop() + ':' + m.line + ' ' : '') + m.note).join('\\n').slice(0, 2800)
      + '\\n\\nUpdate by hand, then: npm run approve -- ' + p.tool,
  } } });
}
for (const e of r.errors) out.push({ json: { telegram: { text: '🚨 Error in ' + e.tool + ', step "' + e.step + '":\\n' + e.error.slice(0, 3500) } } });
return out;`),
  telegram('Send to Telegram', 'sendMessage', [660, 0]),
], [...connect('Every day 07:00', 'Check all prices', 'Write messages', 'Send to Telegram'), ['Run now', 'Check all prices']]);

// Telegram long polling: needs no public address, so nothing on the server accepts connections from outside.
// A failed poll is skipped, not reported: on the server a 50 s idle connection was reset now and then (ECONNRESET),
// each failure sent an alert, and the next minute's poll picks the update up anyway. Retries would overlap the next
// poll (Telegram allows one at a time), and an alert about Telegram could not be delivered through Telegram.
// A dead server or n8n is still noticed: the daily run pings the outside monitor.
const approval = workflow('ttsApproval00001', 'change-approval', [
  schedule('Every minute', '* * * * *', [0, 0]),
  manual([0, -200]),
  node('Wait for Telegram', 'httpRequest', 4.2, [220, 0], {
    method: 'GET',
    url: '=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/getUpdates',
    sendQuery: true,
    queryParameters: { parameters: [
      { name: 'timeout', value: '25' },
      { name: 'allowed_updates', value: '["callback_query","message"]' },
    ] },
    options: { timeout: 35_000 },
  }, { onError: 'continueRegularOutput' }),
  code('Read buttons and replies', [440, 0], `// Only the owner's chat counts; anything else is ignored.
const owner = String($('Allowed chat').first().json.chatId);
const updates = $input.first().json.result ?? [];
const out = [];
for (const u of updates) {
  const q = u.callback_query;
  if (q && String(q.message?.chat?.id) === owner) {
    const [kind, id, sha] = String(q.data).split(':');
    out.push({ json: { action: kind === 'a' ? 'approve' : 'reject', id, sha, callbackId: q.id, messageId: q.message.message_id, original: q.message.text } });
  }
  const m = u.message;
  const asked = m?.reply_to_message?.text?.match(/^Why was #(\\d+) rejected/);
  if (m && String(m.chat.id) === owner && asked && m.text) out.push({ json: { action: 'reason', id: asked[1], reason: m.text } });
}
return out;`),
  node('Allowed chat', 'set', 3.4, [220, 200], { assignments: { assignments: [{ id: 'chat', name: 'chatId', type: 'string', value: '={{ $env.TELEGRAM_CHAT_ID }}' }] }, options: {} }),
  code('Mark as read', [440, 200], `const ids = ($('Wait for Telegram').first().json.result ?? []).map((u) => u.update_id);
return ids.length ? [{ json: { offset: Math.max(...ids) + 1 } }] : [];`),
  node('Confirm to Telegram', 'httpRequest', 4.2, [660, 200], {
    method: 'GET',
    url: '=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/getUpdates',
    sendQuery: true,
    queryParameters: { parameters: [{ name: 'offset', value: '={{ $json.offset }}' }, { name: 'timeout', value: '0' }] },
    options: {},
  }, retry),
  node('Which button', 'switch', 3.2, [660, 0], {
    rules: { values: ['approve', 'reject', 'reason'].map((a) => ({
      conditions: {
        options: { caseSensitive: true, typeValidation: 'strict', version: 2 },
        conditions: [{ leftValue: '={{ $json.action }}', rightValue: a, operator: { type: 'string', operation: 'equals' } }],
        combinator: 'and',
      },
      renameOutput: true, outputKey: a,
    })) },
    options: {},
  }),
  worker('Approve: merge', '/proposals/{{ $json.id }}/approve', [880, -150], '={{ JSON.stringify({ sha: $json.sha }) }}', 120_000),
  worker('Reject: close', '/proposals/{{ $json.id }}/reject', [880, 0], '={{ JSON.stringify({}) }}'),
  worker('Save reason', '/proposals/{{ $json.id }}/reject', [880, 150], '={{ JSON.stringify({ reason: $json.reason }) }}'),
  code('Answer', [1100, 0], `const texts = {
  merged: '✅ Merged. The site deploys in about a minute.',
  already_merged: 'Already merged.',
  rejected: '❌ Rejected. The pull request is closed; prices stay as they were.',
  already_rejected: 'Already decided.',
  checks_pending: '⏳ The build check is still running. Try again in a minute.',
  checks_failed: '⛔ The build check failed. Look at the pull request.',
  outdated: '⛔ Outdated: the pull request or the price changed since this message. Nothing merged.',
  not_found: 'Unknown proposal.',
};
// The button press this answer belongs to, found through n8n's item pairing.
const from = $('Which button').item.json;
const d = $json.decision;
const done = ['merged', 'already_merged', 'rejected', 'already_rejected', 'outdated', 'not_found'].includes(d);
return { json: { d, done, from, telegram: { callback_query_id: from.callbackId, text: texts[d] ?? d } } };`, true),
  // Telegram takes this pop-up only for a few seconds after the press, and the poll can pick a press up later than that.
  // The result is also written into the chat, so a late pop-up is neither retried nor reported, and never stops the run.
  { ...telegram('Show answer', 'answerCallbackQuery', [1320, -100]), retryOnFail: false, onError: 'continueRegularOutput' },
  code('Final message', [1320, 100], `return $input.all().flatMap(({ json }) => {
  const out = [];
  if (json.done && json.from.messageId) out.push({ json: { method: 'editMessageText', telegram: {
    message_id: json.from.messageId, text: (json.from.original ?? '') + '\\n\\n' + json.telegram.text, disable_web_page_preview: true } } });
  // Not decided yet, so the buttons stay; the pop-up alone could be lost.
  if (!json.done) out.push({ json: { method: 'sendMessage', telegram: {
    text: json.telegram.text, reply_parameters: { message_id: json.from.messageId } } } });
  if (json.d === 'rejected') out.push({ json: { method: 'sendMessage', telegram: {
    text: 'Why was #' + json.from.id + ' rejected? Reply to this message (optional). The reason goes into the evaluation cases.',
    reply_markup: { force_reply: true } } } });
  return out;
});`),
  node('Update message', 'httpRequest', 4.2, [1540, 100], {
    method: 'POST',
    url: '=https://api.telegram.org/bot{{ $env.TELEGRAM_BOT_TOKEN }}/{{ $json.method }}',
    sendBody: true, specifyBody: 'json',
    jsonBody: '={{ JSON.stringify({ chat_id: $env.TELEGRAM_CHAT_ID, ...$json.telegram }) }}',
    options: {},
  }, retry),
  code('Thank for reason', [1100, 250], `return [{ json: { telegram: { text: '📝 Reason saved.' } } }];`),
  telegram('Send thanks', 'sendMessage', [1320, 250]),
], [
  ['Run now', 'Allowed chat'],
  ...connect('Every minute', 'Allowed chat', 'Wait for Telegram', 'Read buttons and replies', 'Which button'),
  ['Wait for Telegram', 'Mark as read'],
  ['Mark as read', 'Confirm to Telegram'],
  ['Which button', 'Approve: merge', 0],
  ['Which button', 'Reject: close', 1],
  ['Which button', 'Save reason', 2],
  ['Approve: merge', 'Answer'],
  ['Reject: close', 'Answer'],
  ['Answer', 'Show answer'],
  ['Answer', 'Final message'],
  ['Final message', 'Update message'],
  ['Save reason', 'Thank for reason'],
  ['Thank for reason', 'Send thanks'],
], { saveDataSuccessExecution: 'none', saveManualExecutions: true });

const errors = workflow(ERROR_WORKFLOW_ID, 'error-handler', [
  node('When a workflow fails', 'errorTrigger', 1, [0, 0], {}),
  code('Describe the error', [220, 0], `const e = $input.first().json;
const step = e.execution?.lastNodeExecuted ?? e.trigger?.error?.node?.name ?? 'unknown step';
const message = e.execution?.error?.message ?? e.trigger?.error?.message ?? 'no message';
return [{ json: { telegram: {
  text: '🚨 ' + (e.workflow?.name ?? 'workflow') + ' failed at "' + step + '":\\n' + message.slice(0, 1500) + (e.execution?.url ? '\\n' + e.execution.url : ''),
  disable_web_page_preview: true,
} } }];`),
  telegram('Alert in Telegram', 'sendMessage', [440, 0]),
], connect('When a workflow fails', 'Describe the error', 'Alert in Telegram'), { errorWorkflow: undefined });

const weekly = workflow('ttsWeeklyDates01', 'weekly-dates', [
  schedule('Monday 08:00', '0 8 * * 1', [0, 0]),
  manual([0, 200]),
  worker('Update check dates', '/weekly-dates', [220, 0], undefined, 120_000),
  code('Write message', [440, 0], `${buttons}
const r = $input.first().json;
const manual = r.manual.map((m) => '• ' + m.tool + ' (last checked ' + (m.checkedOn || 'never') + '): ' + m.url + (m.note ? '\\n   ' + m.note : '')).join('\\n');
const text = (r.updated.length
  ? '📅 Check dates: ' + r.updated.length + ' tools read with unchanged prices this week.\\n' + r.updated.map((u) => u.tool + ' ' + u.from + ' → ' + u.to).join('\\n') + '\\n' + r.prUrl
  : '📅 No check dates to update this week.' + (r.prUrl ? '\\nStill open: ' + r.prUrl : ''))
  + (manual ? '\\n\\nCheck these by hand, a machine cannot read them:\\n' + manual : '');
return [{ json: { telegram: {
  text, disable_web_page_preview: true,
  ...(r.updated.length && r.proposalId ? { reply_markup: keyboard(r.proposalId, r.headSha) } : {}),
} } }];`),
  telegram('Send to Telegram', 'sendMessage', [660, 0]),
], [...connect('Monday 08:00', 'Update check dates', 'Write message', 'Send to Telegram'), ['Run now', 'Update check dates']]);

// Monday 09:00, after weekly-dates: the agent writes the report; Telegram gets the summary and the link.
const report = workflow('ttsWeeklyReport1', 'weekly-report', [
  schedule('Monday 09:00', '0 9 * * 1', [0, 0]),
  manual([0, 200]),
  worker('Write report', '/weekly-report', [220, 0], undefined, 15 * 60_000),
  code('Write message', [440, 0], `const r = $input.first().json;
if (r.busy) return [{ json: { telegram: { text: '📊 Weekly report skipped: the worker was busy with ' + r.busy + '. Run it again in n8n.' } } }];
const head = '📊 Tedensko poročilo ' + r.date + (r.verified ? '' : '\\n⚠️ Številke brez vira: ' + r.unsupported.join(', ') + ' (preveri ročno)');
const text = head + '\\n\\n' + r.summary.replace(/\\*\\*/g, '') + (r.url ? '\\n\\nCelo poročilo: ' + r.url : '') + '\\n($' + r.costUsd.toFixed(2) + ', klici modela: ' + r.steps + ')';
return [{ json: { telegram: { text: text.slice(0, 4000), disable_web_page_preview: true } } }];`),
  telegram('Send to Telegram', 'sendMessage', [660, 0]),
], [...connect('Monday 09:00', 'Write report', 'Write message', 'Send to Telegram'), ['Run now', 'Write report']]);

for (const wf of [daily, approval, errors, weekly, report]) {
  await writeFile(new URL(`../n8n/${wf.name}.json`, import.meta.url), `${JSON.stringify(wf, null, 2)}\n`);
  console.log(`n8n/${wf.name}.json`);
}
