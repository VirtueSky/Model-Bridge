import * as z from 'zod/v4';
import { describe, expect, it } from 'vitest';
import {
  SCHEMA_LIMITS,
  TOOL_DEFINITIONS,
  formatValidationError,
  generateImageInput,
  generateTextInput,
  getArtifactInput,
  reviewCodeInput,
  delegateTaskInput,
  WORKSPACE_ID_RE,
} from '../src/tools/schemas.js';
import { TOOL_NAMES } from '../src/types.js';

describe('tool input schemas', () => {
  it('accepts valid input', () => {
    expect(generateTextInput.safeParse({ prompt: 'hi', provider: 'anthropic', max_output_tokens: 100 }).success).toBe(
      true,
    );
    expect(
      generateImageInput.safeParse({ prompt: 'neon', size: '1024x1536', quality: 'high', output_format: 'png' }).success,
    ).toBe(true);
    expect(reviewCodeInput.safeParse({ code: 'const a = 1;', focus: ['security'] }).success).toBe(true);
    expect(getArtifactInput.safeParse({ artifact_id: 'art_01JABCDEFGHJKMNPQRSTVWXYZ0' }).success).toBe(true);
  });

  it('rejects unknown fields (no hidden execution surface)', () => {
    const r = generateTextInput.safeParse({ prompt: 'hi', shell_command: 'rm -rf /' });
    expect(r.success).toBe(false);
    if (!r.success) expect(formatValidationError(r.error)).toMatch(/shell_command|Unrecognized/);
  });

  it('rejects oversized input', () => {
    expect(generateTextInput.safeParse({ prompt: 'x'.repeat(SCHEMA_LIMITS.prompt + 1) }).success).toBe(false);
    expect(reviewCodeInput.safeParse({ code: 'x'.repeat(SCHEMA_LIMITS.code + 1) }).success).toBe(false);
  });

  it('rejects invalid values', () => {
    expect(generateImageInput.safeParse({ prompt: 'x', output_format: 'svg' }).success).toBe(false);
    expect(generateImageInput.safeParse({ prompt: 'x', size: '../../etc' }).success).toBe(false);
    expect(getArtifactInput.safeParse({ artifact_id: 'C:\\Windows\\win.ini' }).success).toBe(false);
    expect(generateTextInput.safeParse({ prompt: 'x', provider: 'gemini' }).success).toBe(false);
  });

  it('defines all tools with JSON-schema-convertible schemas and annotations', () => {
    expect(Object.keys(TOOL_DEFINITIONS).sort()).toEqual([...TOOL_NAMES].sort());
    for (const def of Object.values(TOOL_DEFINITIONS)) {
      const input = z.toJSONSchema(def.input, { io: 'input' }) as { type: string; additionalProperties?: boolean };
      expect(input.type).toBe('object');
      expect(input.additionalProperties).toBe(false);
      expect(z.toJSONSchema(def.output, { io: 'output' })).toHaveProperty('type', 'object');
      // delegate_task in write mode may edit files in a registered workspace.
      expect(def.annotations.destructiveHint).toBe(def.name === 'delegate_task');
    }
    expect(TOOL_DEFINITIONS.generate_image.annotations.openWorldHint).toBe(true);
    expect(TOOL_DEFINITIONS.list_available_models.annotations.readOnlyHint).toBe(true);
  });

  it('exposes no field for shell, URL fetching or file paths as input', () => {
    for (const def of Object.values(TOOL_DEFINITIONS)) {
      const props = Object.keys(
        (z.toJSONSchema(def.input, { io: 'input' }) as { properties?: object }).properties ?? {},
      );
      for (const p of props) expect(p).not.toMatch(/command|shell|url|path|file|dir|folder|cwd/i);
    }
  });

  it('only delegate_task.workspace_id grants filesystem access, and it accepts registered ids only', () => {
    // Spec mcp-tools "No arbitrary execution surface": the single controlled exception.
    const fsFields = Object.values(TOOL_DEFINITIONS).flatMap((def) => {
      const props = Object.keys((z.toJSONSchema(def.input, { io: 'input' }) as { properties?: object }).properties ?? {});
      return props.filter((p) => /workspace/i.test(p)).map((p) => `${def.name}.${p}`);
    });
    expect(fsFields).toEqual(['delegate_task.workspace_id']);
    expect(WORKSPACE_ID_RE.test('ws_01JABCDEFGHJKMNPQRSTVWXYZ')).toBe(true);
    for (const bad of ['C:\\Windows', '/etc', '../ws_01JABCDEFGHJKMNPQRSTVWXYZ', 'ws_../../x', '~']) {
      expect(WORKSPACE_ID_RE.test(bad)).toBe(false);
    }
    expect(delegateTaskInput.safeParse({ agent: 'codex', workspace_id: 'ws_x', task: 't', cwd: '/' }).success).toBe(false);
    expect(delegateTaskInput.safeParse({ agent: 'gemini', workspace_id: 'ws_x', task: 't' }).success).toBe(false);
  });
});
