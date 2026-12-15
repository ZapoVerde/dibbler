/**
 * @file frontend/src/api/types/authoring.ts
 * @stamp 2026-11-10
 * @architectural-role Pure Function — hand-written note, document and prompt preset/stack response shapes
 * @description
 * The wire shapes for the authoring tools: notes, documents, prompt presets and prompt
 * stacks. A prompt preset is a reusable named system-prompt snippet copied into a chat's own
 * params; a prompt stack is an ordered context stack whose positions are authored once, so the
 * runtime resolves marker values but never reorders the slots.
 *
 * Every shape below is hand-copied from the corresponding plugin tool handler's `return`
 * (the source file is noted above each type). `GET /v1/tools/openapi.json` reports every tool's
 * response schema as `{}` (orchestrator/src/server/openApiToolServer.ts), so there is no
 * machine-readable contract to generate these from: if a handler's return shape changes, this
 * module has to be updated by hand too — nothing else will catch the drift.
 *
 * @api-declaration
 * NoteState, NoteSummary, NoteDetailResult, CreateNoteResult, DeleteNoteResult — a note's
 *   state, list row, detail union and mutation outcomes
 * SaveDocumentResult, DocumentSummary, DocumentDetailResult — a saved document, its list row
 *   and found/not-found detail union
 * PromptPreset — one named snippet
 * PromptStackMarkerKey, PromptStackSlot, PromptStack, PromptStackPreviewItem,
 *   PromptStackPreview — a stack's marker vocabulary, slots, row and resolved preview
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type NoteState = 'active' | 'pinned' | 'archived';

// plugins/notes/src/getNotesTool.ts
export interface NoteSummary {
  noteId: string;
  title: string;
  state: NoteState;
  updatedAt: string;
}

// plugins/notes/src/getNoteTool.ts, updateNoteTool.ts
export type NoteDetailResult =
  | { found: false; noteId: string }
  | {
      found: true;
      noteId: string;
      title: string;
      content: string;
      tags: string[];
      state: NoteState;
      reminderAt: string | null;
      createdAt?: string;
      updatedAt: string;
    };

// plugins/notes/src/createNoteTool.ts
export interface CreateNoteResult {
  noteId: string;
  title: string;
  content: string;
  reminderAt: string | null;
}

// plugins/notes/src/deleteNoteTool.ts
export interface DeleteNoteResult {
  deleted: boolean;
}

// plugins/documents/src/saveDocumentTool.ts
export interface SaveDocumentResult {
  docId: string;
  title: string;
  filePath: string;
  summaryShort: string;
  commitSha: string;
}

// plugins/documents/src/listDocumentsTool.ts
export interface DocumentSummary {
  docId: string;
  title: string | null;
  summaryShort: string | null;
  status: string;
  updatedAt: string;
}

// plugins/documents/src/getDocumentTool.ts
export type DocumentDetailResult =
  | { found: false; docId: string }
  | {
      found: true;
      docId: string;
      title: string;
      content: string;
      summaryShort: string | null;
      status: string;
      updatedAt: string;
      sourceUrl: string | null;
      siteName: string | null;
      author: string | null;
      publishedAt: string | null;
    };

// plugins/prompt-presets/src/getPromptPresetsTool.ts — a reusable named system-prompt snippet
// ("instruction set"), applied by copying .content into a chat's own params.system.
export interface PromptPreset {
  presetId: string;
  name: string;
  content: string;
  updatedAt: string;
}

// plugins/prompt-stacks/src/*.ts — an ordered context stack. Positions are authored once; the
// runtime resolves marker values but never reorders the slots.
export type PromptStackMarkerKey = 'date' | 'system' | 'workspace_memory' | 'chat_memory' | 'recent_history';

export interface PromptStackSlot {
  slotId: string;
  position: number;
  slotType: 'marker' | 'custom';
  markerKey: PromptStackMarkerKey | null;
  enabled: boolean;
  label: string | null;
  tagEnabled: boolean;
  groupName: string | null;
  customContent: string | null;
}

export interface PromptStack {
  stackId: string;
  name: string;
  isBuiltin: boolean;
  isDefault: boolean;
  slots: PromptStackSlot[];
  updatedAt: string;
}

export interface PromptStackPreviewItem {
  role: 'system';
  content: string;
  markerKey: PromptStackMarkerKey | null;
  label: string | null;
}

export type PromptStackPreview =
  | {
      found: true;
      fallback: boolean;
      stackId: string | null;
      stackName: string | null;
      items: PromptStackPreviewItem[];
      systemPrompt: string;
      historyInStack: boolean;
      historyKeptAsMessages: boolean;
      messages: { role: string; content: string }[];
    }
  | { found: false; reason: string };
