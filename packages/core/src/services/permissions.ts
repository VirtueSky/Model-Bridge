import { ModelBridgeError } from '../errors.js';
import { TOOL_NAMES, type ClientRecord, type Settings, type ToolName } from '../types.js';

/** Tools enabled server-wide (not listed in `settings.disabledTools`). */
export function enabledTools(settings: Pick<Settings, 'disabledTools'>): ToolName[] {
  return TOOL_NAMES.filter((t) => !settings.disabledTools.includes(t));
}

/** Tools a client may discover and call: its grants ∩ server-enabled tools. */
export function allowedTools(client: Pick<ClientRecord, 'permissions'>, settings: Pick<Settings, 'disabledTools'>): ToolName[] {
  const enabled = enabledTools(settings);
  return enabled.filter((t) => client.permissions.includes(t));
}

export function assertToolAllowed(
  client: Pick<ClientRecord, 'permissions' | 'name'>,
  tool: string,
  settings: Pick<Settings, 'disabledTools'>,
): asserts tool is ToolName {
  if (!(TOOL_NAMES as readonly string[]).includes(tool)) {
    throw new ModelBridgeError('PERMISSION_DENIED', `Unknown tool "${tool}".`);
  }
  if (settings.disabledTools.includes(tool as ToolName)) {
    throw new ModelBridgeError('PERMISSION_DENIED', `The tool "${tool}" is disabled on this ModelBridge server.`);
  }
  if (!client.permissions.includes(tool as ToolName)) {
    throw new ModelBridgeError(
      'PERMISSION_DENIED',
      `This client is not allowed to call "${tool}". Ask the user to grant it with \`modelbridge client grant ${client.name} ${tool}\`.`,
    );
  }
}
