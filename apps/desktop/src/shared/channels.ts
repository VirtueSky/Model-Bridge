// Channel allowlist shared by preload (no Zod, keeps the sandboxed preload tiny)
// and main. `ipc.ts` binds a schema to every name here; a type test keeps them in sync.

export const INVOKE_CHANNELS = [
  'app:info',
  'app:openLogs',
  'shell:openExternal',
  'dialog:pickDirectory',
  'prefs:get',
  'prefs:set',
  'server:status',
  'server:start',
  'server:stop',
  'server:restart',
  'update:get',
  'update:check',
  'update:download',
  'update:install',
  'update:skip',
  'overview:get',
  'providers:list',
  'providers:setKey',
  'providers:removeKey',
  'providers:test',
  'providers:setEnabled',
  'models:list',
  'models:refresh',
  'models:add',
  'models:setEnabled',
  'models:setCapabilities',
  'models:setDefault',
  'models:clearDefault',
  'clients:list',
  'clients:createManual',
  'clients:setPermissions',
  'clients:rotate',
  'clients:revoke',
  'clients:remove',
  'tools:list',
  'tools:setEnabled',
  'artifacts:list',
  'artifacts:delete',
  'artifacts:reveal',
  'history:list',
  'settings:get',
  'settings:update',
  'usage:summary',
  'usage:prices:list',
  'usage:prices:set',
  'usage:prices:remove',
  'usage:exportCsv',
  'integrations:list',
  'integrations:plan',
  'integrations:apply',
  'integrations:cancel',
  'integrations:manual',
  'integrations:disconnect',
  'integrations:restore',
  'integrations:openConfig',
  'cli:list',
  'cli:check',
  'cli:setPath',
  'cli:openLogin',
  'workspaces:list',
  'workspaces:add',
  'workspaces:rename',
  'workspaces:remove',
  'workspaces:setAllowWrite',
] as const;

export type InvokeChannel = (typeof INVOKE_CHANNELS)[number];

/** Main → renderer push events. */
export const EVENT_CHANNELS = ['server:status', 'nav:goto', 'update:state'] as const;
export type EventChannel = (typeof EVENT_CHANNELS)[number];

/** Single Electron IPC channel names used underneath. */
export const IPC_INVOKE = 'mb:invoke';
export const IPC_EVENT = 'mb:event';
