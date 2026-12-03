import * as z from 'zod/v4';
import { Server, createMcpHandler, type McpHttpHandler } from '@modelcontextprotocol/server';
import { ModelBridgeError, TOOL_DEFINITIONS, allowedTools, normalizeError, type ToolName } from '@modelbridge/core';
import type { AppContext } from './context.js';
import type { Logger } from './logger.js';
import { SERVER_NAME, VERSION } from './version.js';

const INSTRUCTIONS =
  "ModelBridge lets you call models from other providers (OpenAI, Anthropic) with the user's own API keys. " +
  'Use list_available_models first. Tools that call a provider are billed to the user; only send the content the user allowed.';

interface ListedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
}

/** JSON Schemas generated once from the Zod definitions in @modelbridge/core. */
const LISTED: Record<ToolName, ListedTool> = Object.fromEntries(
  Object.values(TOOL_DEFINITIONS).map((d) => {
    const strip = (s: Record<string, unknown>) => {
      const { $schema: _ignored, ...rest } = s;
      return rest;
    };
    return [
      d.name,
      {
        name: d.name,
        title: d.annotations.title,
        description: d.description,
        inputSchema: strip(z.toJSONSchema(d.input, { io: 'input' }) as Record<string, unknown>),
        outputSchema: strip(z.toJSONSchema(d.output, { io: 'output' }) as Record<string, unknown>),
        annotations: { ...d.annotations },
      },
    ];
  }),
) as unknown as Record<ToolName, ListedTool>;

/**
 * Builds the MCP HTTP handler. A fresh low-level Server is created for every
 * request (MCP 2026-07-28 is stateless); permissions are read from the
 * database on every request so changes apply immediately.
 */
export function createModelBridgeMcpHandler(app: AppContext, logger: Logger): McpHttpHandler {
  return createMcpHandler(
    ({ authInfo }) => {
      const server = new Server(
        { name: SERVER_NAME, version: VERSION },
        { capabilities: { tools: { listChanged: false } }, instructions: INSTRUCTIONS },
      );
      const clientId = authInfo?.clientId ?? '';

      server.setRequestHandler('tools/list', () => {
        const client = app.repos.clients.get(clientId);
        const tools = client ? allowedTools(client, app.repos.settings.get()).map((t) => LISTED[t]) : [];
        return { tools } as never;
      });

      server.setRequestHandler('tools/call', async (request, ctx) => {
        const client = app.repos.clients.get(clientId);
        const name = request.params.name;
        try {
          if (!client || client.revokedAt) throw new ModelBridgeError('AUTH_REQUIRED', 'The client is no longer authorized.');
          const result = await app.tools.call(name, request.params.arguments ?? {}, {
            client,
            signal: ctx.mcpReq.signal,
            externalId: ctx.mcpReq.id,
          });
          logger.info('tool call completed', { tool: name, client: client.name, request_id: result.structured.request_id });
          return { content: result.content, structuredContent: result.structured } as never;
        } catch (err) {
          const e = normalizeError(err);
          logger.warn('tool call failed', {
            tool: name,
            client: client?.name ?? null,
            request_id: e.requestId,
            code: e.code,
            ...(e.code === 'INTERNAL_ERROR' ? { err: e.cause ?? err } : {}),
          });
          return { isError: true, content: [{ type: 'text', text: JSON.stringify(e.toPayload()) }] } as never;
        }
      });

      return server;
    },
    {
      legacy: 'stateless',
      onerror: (error) => logger.error('mcp handler error', { err: error }),
    },
  );
}
