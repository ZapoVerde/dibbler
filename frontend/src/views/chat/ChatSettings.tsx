/**
 * @file frontend/src/views/chat/ChatSettings.tsx
 * @stamp 2026-11-09
 * @architectural-role Stateful Owner — the chat settings rail's editable form and its catalog loads
 * @description
 * The ChatSettings component moved out of ChatView verbatim: it owns the per-chat draft (title,
 * system prompt, model/connection, tools, prompt stack, folder) and the effects that load the tool,
 * connection, model, instruction-set and stack catalogs that populate it. Its rendering is now
 * split into contiguous pure-presentation sections, in the original DOM order, so this file is
 * just the form state and the wiring. It still applies a save through the `onSave` prop exactly as
 * before, including the not-yet-created-chat case.
 *
 * @api-declaration
 * ChatSettings (default) — props: apiKey, session (null before the lazy create), folders, allTools,
 *   backdropId, onBackdropChange, theme, onLivingChange, onSave(patch). A save while session is null
 *   is handed up, not applied here; a backdrop is applied immediately and is not part of the saved
 *   form.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state/effects, catalog reads through api/client)
 *     state_ownership: [the settings form draft, its saved flag, and the loaded catalog options]
 *     external_io:     [admin connection/model endpoints, get_prompt_stacks,
 *                       get_prompt_presets, create/delete_prompt_preset, preview_prompt_stack]
 */

import { useEffect, useRef, useState } from 'react';
import {
  ApiError,
  callTool,
} from '../../api/client';
import type {
  ChatParams,
  ChatSessionRow,
  ChatThemeState,
  Folder,
  PromptPreset,
  PromptStack,
  PromptStackPreview,
  ToolCatalogEntry,
} from '../../api/types';
import type { ChatBackdropId } from '../../theme/backdrops';
import { StatusText, promptDialog } from '../../ui';
import { useChatConnectionOptions } from './useChatConnectionOptions';
import ChatSettingsPromptSection from './ChatSettingsPromptSection';
import ChatSettingsConnectionSection from './ChatSettingsConnectionSection';
import ChatSettingsDetails from './ChatSettingsDetails';
import ChatSettingsBackground from './ChatSettingsBackground';
import ChatSettingsTools from './ChatSettingsTools';
import ChatSettingsPreview from './ChatSettingsPreview';

interface ChatSettingsProps {
  apiKey: string | null;
  session: ChatSessionRow | null;
  folders: Folder[];
  allTools: ToolCatalogEntry[];
  /** Owned by ChatView's useChatBackdrop; applied immediately, not part of the saved form. */
  backdropId: ChatBackdropId | null;
  onBackdropChange: (id: ChatBackdropId | null) => void;
  /** Owned by ChatView's useChatTheme; the living theme and its toggle. */
  theme: ChatThemeState | null;
  onLivingChange: (enabled: boolean) => void;
  onSave: (patch: {
    params?: ChatParams;
    tool_names?: string[] | null;
    prompt_stack_id?: string | null;
    folder_id?: string | null;
    title?: string;
  }) => Promise<void>;
}

// session is null until the chat's first message is sent (it's created lazily) — every field
// below just falls back to an empty/default draft in that case. Saving while null hands the
// draft patch back up to ChatView, which applies it right after the chat is actually created.
export default function ChatSettings({ apiKey, session, folders, allTools, backdropId, onBackdropChange, theme, onLivingChange, onSave }: ChatSettingsProps) {
  const [title, setTitle] = useState(session?.title ?? 'New chat');
  const [system, setSystem] = useState(session?.params.system ?? '');
  const [temperature, setTemperature] = useState(session?.params.temperature?.toString() ?? '');
  const [maxTokens, setMaxTokens] = useState(session?.params.max_tokens?.toString() ?? '');
  const [folderId, setFolderId] = useState(session?.folderId ?? '');
  const defaultToolNames = allTools.filter((tool) => tool.defaultEnabled).map((tool) => tool.name);
  // null toolNames means the server's everyday default set, not "every tool". A saved array is a
  // hard allow-list; everything outside it would not be loadable even on demand.
  const [selectedTools, setSelectedTools] = useState<Set<string>>(
    new Set(session?.toolNames ?? defaultToolNames),
  );
  const catalogInitialized = useRef(false);
  const [saved, setSaved] = useState(false);

  // The catalog arrives asynchronously. If the panel mounted before it did, fill in the default
  // checks once; an explicit allow-list was already usable and needs no help.
  useEffect(() => {
    if (catalogInitialized.current || allTools.length === 0) return;
    catalogInitialized.current = true;
    if (session?.toolNames == null) {
      setSelectedTools(new Set(allTools.filter((tool) => tool.defaultEnabled).map((tool) => tool.name)));
    }
  }, [allTools, session?.toolNames]);

  const {
    connectionId,
    setConnectionId,
    connectionOptions,
    activeConnectionId,
    model,
    setModel,
    modelOptions,
    modelsError,
    setModelsError,
  } = useChatConnectionOptions({ session });

  // Instruction sets: a personal library of reusable named system-prompt snippets. Picking one
  // only copies its content into the textarea below — still freely hand-editable, and not saved
  // until the usual "Save settings" button below is clicked.
  const [presets, setPresets] = useState<PromptPreset[]>([]);

  // Prompt stacks: the live context construction for this chat. Selecting one here and saving is
  // just recording the selection; every turn resolves the stack fresh, so there is no snapshot.
  const [promptStacks, setPromptStacks] = useState<PromptStack[]>([]);
  const [promptStackId, setPromptStackId] = useState(session?.promptStackId ?? '');
  const [promptStackTouched, setPromptStackTouched] = useState(false);
  const [preview, setPreview] = useState<PromptStackPreview | null>(null);
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState('');

  useEffect(() => {
    callTool<PromptStack[]>('get_prompt_stacks', {}, apiKey)
      .then((rows) => {
        setPromptStacks(rows);
        // A not-yet-created chat starts from the user's default stack; an existing chat keeps
        // exactly what it has (including an explicit none).
        setPromptStackId((current) => current || session?.promptStackId || (!session ? rows.find((row) => row.isDefault)?.stackId : '') || '');
      })
      .catch(() => {
        // The picker is a convenience; failing to load it must not break chat settings.
      });
  }, [apiKey, session?.chatId, session?.promptStackId]);

  async function previewPromptStack() {
    if (!session) {
      setPreviewError('Send a first message to create this chat, then preview its context.');
      return;
    }
    setPreviewBusy(true);
    setPreviewError('');
    try {
      setPreview(
        await callTool<PromptStackPreview>(
          'preview_prompt_stack',
          { chatId: session.chatId, stackId: promptStackId || null },
          apiKey,
        ),
      );
    } catch (err) {
      setPreviewError(err instanceof ApiError ? err.message : 'failed to preview context');
    } finally {
      setPreviewBusy(false);
    }
  }

  async function reloadPresets() {
    try {
      setPresets(await callTool<PromptPreset[]>('get_prompt_presets', {}, apiKey));
    } catch {
      // instruction sets are a convenience, not load-bearing — fail quietly, keep the previous list
    }
  }

  useEffect(() => {
    reloadPresets();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function saveCurrentAsPreset() {
    const name = await promptDialog({
      title: 'Save instruction set',
      label: 'Name',
      placeholder: 'e.g. Terse reviewer',
    });
    if (!name?.trim()) return;
    try {
      await callTool('create_prompt_preset', { name: name.trim(), content: system }, apiKey);
      await reloadPresets();
    } catch (err) {
      setModelsError(err instanceof ApiError ? err.message : 'failed to save instruction set');
    }
  }

  async function removePreset(presetId: string) {
    try {
      await callTool('delete_prompt_preset', { preset_id: presetId }, apiKey);
      await reloadPresets();
    } catch {
      // best-effort — the row simply won't disappear if this fails, no need for a banner
    }
  }

  function toggleTool(name: string) {
    const next = new Set(selectedTools);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setSelectedTools(next);
  }

  function selectDefaultTools() {
    setSelectedTools(new Set(defaultToolNames));
  }

  function selectAllTools() {
    setSelectedTools(new Set(allTools.map((tool) => tool.name)));
  }

  function selectNoTools() {
    setSelectedTools(new Set());
  }

  async function save() {
    const params: ChatParams = {};
    if (system.trim()) params.system = system.trim();
    if (temperature.trim() && !Number.isNaN(Number(temperature))) params.temperature = Number(temperature);
    if (maxTokens.trim() && !Number.isNaN(Number(maxTokens))) params.max_tokens = Number(maxTokens);
    if (model.trim()) params.model = model.trim();
    if (connectionId.trim()) params.connectionId = connectionId.trim();
    // Saving exactly the everyday set records null, so the chat follows future changes to it.
    // Any other selection is a hard allow-list; all tools selected is saved as that full array.
    const isDefaultSelection =
      defaultToolNames.length > 0
      && selectedTools.size === defaultToolNames.length
      && defaultToolNames.every((name) => selectedTools.has(name));
    await onSave({
      title: title.trim() || session?.title || 'New chat',
      params,
      ...(allTools.length > 0 ? { tool_names: isDefaultSelection ? null : [...selectedTools] } : {}),
      ...(promptStackTouched ? { prompt_stack_id: promptStackId || null } : {}),
      folder_id: folderId || null,
    });
    setSaved(true);
    window.setTimeout(() => setSaved(false), 2000);
  }

  return (
    <div className="chat-settings">
      <label>
        Title
        <input value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>

      <ChatSettingsPromptSection
        promptStackId={promptStackId}
        setPromptStackId={setPromptStackId}
        setPromptStackTouched={setPromptStackTouched}
        promptStacks={promptStacks}
        previewBusy={previewBusy}
        previewError={previewError}
        previewPromptStack={previewPromptStack}
        presets={presets}
        setSystem={setSystem}
        removePreset={removePreset}
        saveCurrentAsPreset={saveCurrentAsPreset}
      />

      <label>
        System prompt
        <textarea value={system} onChange={(e) => setSystem(e.target.value)} rows={5} placeholder="(none)" />
      </label>

      <ChatSettingsConnectionSection
        connectionId={connectionId}
        setConnectionId={setConnectionId}
        connectionOptions={connectionOptions}
        activeConnectionId={activeConnectionId}
        model={model}
        setModel={setModel}
        modelOptions={modelOptions}
        modelsError={modelsError}
      />

      <ChatSettingsDetails
        temperature={temperature}
        setTemperature={setTemperature}
        maxTokens={maxTokens}
        setMaxTokens={setMaxTokens}
        folderId={folderId}
        setFolderId={setFolderId}
        folders={folders}
      />

      <ChatSettingsBackground
        value={backdropId}
        onChange={onBackdropChange}
        disabled={!session}
        theme={theme}
        onLivingChange={onLivingChange}
      />

      <ChatSettingsTools
        allTools={allTools}
        selectedTools={selectedTools}
        toggleTool={toggleTool}
        selectDefaultTools={selectDefaultTools}
        selectAllTools={selectAllTools}
        selectNoTools={selectNoTools}
      />

      <div className="settings-actions">
        <button onClick={save}>Save settings</button>
        {saved && <StatusText tone="success">Saved.</StatusText>}
      </div>

      <ChatSettingsPreview preview={preview} setPreview={setPreview} />
    </div>
  );
}
