// node src/mcp.ts — MCP server over stdio with the same read-only tools the weekly report agent uses.
// On the server it runs inside the worker container, and Claude Code reaches it through SSH:
//   ssh -T monitor@<server> docker exec -i monitor-worker-1 node src/mcp.ts
// No port is opened. stdout carries the protocol, so logs go to stderr only.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { reportTools, runTool } from './report/tools.ts';
import { toolDeps } from './report/weekly-report.ts';

const deps = await toolDeps();
const server = new McpServer({ name: 'testthestack-monitor', version: '0.1.0' });

for (const t of reportTools) {
  server.registerTool(t.name, {
    description: t.description,
    inputSchema: t.input.shape,
    annotations: { readOnlyHint: true, openWorldHint: false },
  }, async (input: unknown) => {
    const r = await runTool(deps, t.name, input);
    return r.ok
      ? { content: [{ type: 'text' as const, text: JSON.stringify(r.result, null, 2) }] }
      : { content: [{ type: 'text' as const, text: r.error }], isError: true };
  });
}

await server.connect(new StdioServerTransport());
console.error(`testthestack-monitor MCP: ${reportTools.length} read-only tools${deps.clicks ? '' : ', no click data'}${deps.search ? '' : ', no Search Console'}`);
const stop = async () => { await deps.close(); process.exit(0); };
process.stdin.on('close', stop);
process.on('SIGTERM', stop);
