import { useMutation, useQuery, useQueryClient, type UseQueryOptions } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { InvokeChannel } from '@shared/channels';
import type { IpcRequest, IpcResponse, ServerStatusView } from '@shared/ipc';
import { call } from './ipc';

/** useQuery bound to an IPC channel; the query key is [channel, payload]. */
export function useIpcQuery<C extends InvokeChannel>(
  channel: C,
  payload?: IpcRequest<C>,
  opts: Omit<UseQueryOptions<IpcResponse<C>>, 'queryKey' | 'queryFn'> = {},
) {
  return useQuery<IpcResponse<C>>({
    queryKey: [channel, payload ?? null],
    queryFn: () => call(channel, payload),
    ...opts,
  });
}

/** Mutation on a channel that invalidates the given query channels afterwards. */
export function useIpcMutation<C extends InvokeChannel>(channel: C, invalidate: InvokeChannel[] = []) {
  const qc = useQueryClient();
  return useMutation<IpcResponse<C>, Error, IpcRequest<C>>({
    mutationFn: (payload) => call(channel, payload),
    onSettled: async () => {
      await Promise.all(invalidate.map((c) => qc.invalidateQueries({ queryKey: [c] })));
    },
  });
}

/** Live server status: initial fetch + push events from main. */
export function useServerStatus(): ServerStatusView | undefined {
  const qc = useQueryClient();
  const q = useIpcQuery('server:status');
  useEffect(
    () => window.modelbridge.on('server:status', (st) => qc.setQueryData(['server:status', null], st)),
    [qc],
  );
  return q.data;
}

/** True while the document is visible (polling pauses when the window is hidden). */
export function usePageVisible(): boolean {
  const [visible, setVisible] = useState(!document.hidden);
  useEffect(() => {
    const on = () => setVisible(!document.hidden);
    document.addEventListener('visibilitychange', on);
    return () => document.removeEventListener('visibilitychange', on);
  }, []);
  return visible;
}
