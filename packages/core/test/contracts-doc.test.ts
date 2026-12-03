import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import * as z from 'zod/v4';
import { describe, expect, it } from 'vitest';
import { ERROR_CODES, TOOL_DEFINITIONS, TOOL_NAMES } from '../src/index.js';

const DOC = fileURLToPath(new URL('../../../docs/MCP_CONTRACTS.md', import.meta.url));
const BEGIN = '<!-- BEGIN GENERATED: do not edit by hand; run `UPDATE_CONTRACTS=1 pnpm test contracts-doc` -->';
const END = '<!-- END GENERATED -->';

function renderContracts(): string {
  const out: string[] = [];
  for (const name of TOOL_NAMES) {
    const d = TOOL_DEFINITIONS[name];
    out.push(`### \`${name}\``, '', d.description, '');
    out.push(
      `Annotations: \`readOnlyHint=${d.annotations.readOnlyHint}\`, \`destructiveHint=${d.annotations.destructiveHint}\`, ` +
        `\`idempotentHint=${d.annotations.idempotentHint}\`, \`openWorldHint=${d.annotations.openWorldHint}\``,
      '',
    );
    out.push('Input schema:', '', '```json', JSON.stringify(z.toJSONSchema(d.input, { io: 'input' }), null, 2), '```', '');
    out.push('Output schema (`structuredContent`):', '', '```json', JSON.stringify(z.toJSONSchema(d.output, { io: 'output' }), null, 2), '```', '');
  }
  out.push('### Error codes', '', ERROR_CODES.map((c) => `- \`${c}\``).join('\n'), '');
  return out.join('\n');
}

describe('docs/MCP_CONTRACTS.md', () => {
  it('matches the Zod tool definitions', () => {
    const doc = readFileSync(DOC, 'utf8').replace(/\r\n/g, '\n');
    const start = doc.indexOf(BEGIN);
    const end = doc.indexOf(END);
    expect(start, 'generated block markers missing').toBeGreaterThanOrEqual(0);
    const generated = renderContracts();
    if (process.env.UPDATE_CONTRACTS === '1') {
      writeFileSync(DOC, `${doc.slice(0, start + BEGIN.length)}\n\n${generated}\n${doc.slice(end)}`);
      return;
    }
    expect(doc.slice(start + BEGIN.length, end).trim()).toBe(generated.trim());
  });
});
