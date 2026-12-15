/**
 * @file frontend/src/views/chat/useChatConnectionOptions.ts
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — the chat settings connection/model picker's data and values
 * @description
 * Owns the per-chat connection override, the workspace's connection list, the active-connection id
 * and the dependent model catalog. Both loading effects moved here verbatim from ChatSettings; the
 * form still reads and writes the same values through this hook. Nothing here saves anything — the
 * settings form decides when a selection becomes a patch.
 *
 * @api-declaration
 * useChatConnectionOptions({ session }) — connectionId/setConnectionId, model/setModel,
 *   connectionOptions, activeConnectionId, modelOptions, modelsError/setModelsError.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state/effects, admin HTTP reads)
 *     state_ownership: [connectionId, model, connectionOptions, activeConnectionId, modelOptions,
 *                       modelsError]
 *     external_io:     [GET admin active profile, GET admin models for profile]
 */

import { useEffect, useState } from 'react';
import { ApiError, adminGetActiveProfile, adminListModelsForProfile } from '../../api/client';
import type { ChatSessionRow, ProfileModelsResult } from '../../api/types';

interface UseChatConnectionOptionsArgs {
  session: ChatSessionRow | null;
}

export function useChatConnectionOptions({ session }: UseChatConnectionOptionsArgs) {
  // The workspace's active connection (Connections tab) is still the default every chat starts
  // from, but both the connection and the model within it can now be overridden per chat —
  // io/orchestratorSettings.ts's active_llm_profile stays what a brand-new chat uses, this is
  // just an escape hatch. Reuses the same admin endpoints the Settings page's connection picker uses;
  // harmless to call under Cloudflare Access (isAdminAuthorized trusts the Access identity the
  // same way the rest of the app already does), see client.ts's doc comments. Unlike the
  // Connections-tab switch, picking a different one here needs no restart — httpServer.ts
  // builds a throwaway provider for this chat's turns instead of the boot-time one.
  const [activeConnectionId, setActiveConnectionId] = useState('');
  const [connectionOptions, setConnectionOptions] = useState<{ id: string; name: string; model: string }[]>([]);
  const [connectionId, setConnectionId] = useState(session?.params.connectionId ?? '');
  const [modelOptions, setModelOptions] = useState<ProfileModelsResult['models']>([]);
  const [modelsError, setModelsError] = useState('');
  const [model, setModel] = useState(session?.params.model ?? '');

  useEffect(() => {
    adminGetActiveProfile(null)
      .then((connection) => {
        setConnectionOptions(connection.connections.map((row) => ({ id: row.id, name: row.name, model: row.model })));
        setActiveConnectionId(connection.connections.find((row) => row.isActive)?.id ?? '');
      })
      .catch((err) => setModelsError(err instanceof ApiError ? err.message : 'failed to load connections'));
  }, []);

  // Refetches the model catalog whenever a different connection is picked (or the deployment
  // default resolves), so the model dropdown always reflects whichever connection this chat would
  // actually use — same dependent-select shape as SettingsView's own connection/model pair.
  useEffect(() => {
    const effectiveConnection = connectionOptions.find((option) => option.id === (connectionId || activeConnectionId));
    if (!effectiveConnection) return;
    let cancelled = false;
    adminListModelsForProfile(effectiveConnection.name, null)
      .then((result) => {
        if (!cancelled) setModelOptions(result.models);
      })
      .catch((err) => {
        if (!cancelled) setModelsError(err instanceof ApiError ? err.message : 'failed to load models');
      });
    return () => {
      cancelled = true;
    };
  }, [connectionId, activeConnectionId, connectionOptions]);

  return {
    connectionId,
    setConnectionId,
    connectionOptions,
    activeConnectionId,
    model,
    setModel,
    modelOptions,
    modelsError,
    setModelsError,
  };
}
