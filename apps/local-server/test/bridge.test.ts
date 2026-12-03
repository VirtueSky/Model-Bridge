import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { bootServer, type TestServer } from './helpers.js';

const BIN = fileURLToPath(new URL('../dist/bin.js', import.meta.url));

let ts: TestServer | null = null;
afterEach(async () => {
  await ts?.cleanup();
  ts = null;
});

function rawBridge(env: Record<string, string>, lines: string[], waitMs = 1500): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, 'bridge'], { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (d: Buffer) => (stdout += d.toString()));
    child.stderr.on('data', (d: Buffer) => (stderr += d.toString()));
    child.on('error', reject);
    for (const l of lines) child.stdin.write(`${l}\n`);
    setTimeout(() => child.stdin.end(), waitMs);
    child.on('exit', () => resolve({ stdout, stderr }));
  });
}

describe('10.1 stdio bridge', () => {
  it('lets an MCP stdio client initialize, list and call tools', async () => {
    ts = await bootServer();
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, 'bridge'],
      env: { ...(process.env as Record<string, string>), MODELBRIDGE_TOKEN: ts.token('stdio-client'), MODELBRIDGE_URL: ts.srv.url },
      stderr: 'pipe',
    });
    const client = new Client({ name: 'stdio-test', version: '1.0.0' });
    await client.connect(transport);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain('generate_text');
    const r = await client.callTool({ name: 'generate_text', arguments: { prompt: 'via stdio' } });
    expect(r.structuredContent).toMatchObject({ text: 'echo: via stdio' });
    await client.close();
  });

  it('writes only JSON-RPC to stdout', async () => {
    ts = await bootServer();
    const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'raw', version: '1' } } };
    const list = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };
    const { stdout } = await rawBridge({ MODELBRIDGE_TOKEN: ts.token('raw'), MODELBRIDGE_URL: ts.srv.url }, [JSON.stringify(init), JSON.stringify(list)]);
    const lines = stdout.trim().split('\n');
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of lines) expect(JSON.parse(l)).toHaveProperty('jsonrpc', '2.0');
    expect(lines.map((l) => JSON.parse(l).id).sort()).toEqual([1, 2]);
  });

  it('returns an MCP error and logs to stderr when the server is not running', async () => {
    const req = { jsonrpc: '2.0', id: 7, method: 'tools/list', params: {} };
    const { stdout, stderr } = await rawBridge(
      { MODELBRIDGE_TOKEN: 'mb_x', MODELBRIDGE_URL: 'http://127.0.0.1:1/mcp' },
      [JSON.stringify(req)],
    );
    const msg = JSON.parse(stdout.trim());
    expect(msg).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code: -32000 } });
    expect(stderr).toMatch(/cannot reach the ModelBridge server/);
  });

  it('reports a rejected token as an MCP error', async () => {
    ts = await bootServer();
    const req = { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} };
    const { stdout, stderr } = await rawBridge({ MODELBRIDGE_TOKEN: 'mb_' + 'Q'.repeat(43), MODELBRIDGE_URL: ts.srv.url }, [JSON.stringify(req)]);
    expect(JSON.parse(stdout.trim())).toMatchObject({ id: 3, error: { message: expect.stringContaining('AUTH_REQUIRED') } });
    expect(stderr).not.toContain('Q'.repeat(43));
  });
});
