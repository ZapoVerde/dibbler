/**
 * @file frontend/src/views/chat/ChatSettingsTools.tsx
 * @stamp 2026-11-09
 * @architectural-role Pure Presentation — the per-chat tool allow-list checklist
 * @description
 * The tools fieldset of ChatSettings moved verbatim, including its domain grouping derivation.
 * It owns no state: the selected set and the three bulk-selection handlers arrive as props. The
 * grouping is display-only ordering of the catalog it was given.
 *
 * @api-declaration
 * ChatSettingsTools (default) — props: the catalog, default names, selected set and the
 *   toggle/default/all/none handlers.
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

import type { ToolCatalogEntry } from '../../api/types';

interface ChatSettingsToolsProps {
  allTools: ToolCatalogEntry[];
  selectedTools: Set<string>;
  toggleTool: (name: string) => void;
  selectDefaultTools: () => void;
  selectAllTools: () => void;
  selectNoTools: () => void;
}

export default function ChatSettingsTools({
  allTools,
  selectedTools,
  toggleTool,
  selectDefaultTools,
  selectAllTools,
  selectNoTools,
}: ChatSettingsToolsProps) {
  const toolGroups: { id: string; name: string; tools: ToolCatalogEntry[] }[] = [];
  const groupsById = new Map<string, { id: string; name: string; tools: ToolCatalogEntry[] }>();
  for (const tool of allTools) {
    let group = groupsById.get(tool.domain.id);
    if (!group) {
      group = { id: tool.domain.id, name: tool.domain.name, tools: [] };
      groupsById.set(tool.domain.id, group);
      toolGroups.push(group);
    }
    group.tools.push(tool);
  }

  return (
    <>
      {allTools.length > 0 && (
        <fieldset className="tool-checklist">
      <legend>Tools available in this chat</legend>
      <p className="tool-checklist-hint">
        <strong>Default set</strong> follows the server&apos;s everyday tools and lets the
        assistant load others on demand. A custom selection is a hard allow-list — unchecked
        tools become unavailable. <strong>All tools</strong> loads everything up front;{' '}
        <strong>None</strong> makes this chat tools-free.
      </p>
      <div className="tool-quick-actions">
        <button type="button" onClick={selectDefaultTools}>Default set</button>
        <button type="button" onClick={selectAllTools}>All tools</button>
        <button type="button" onClick={selectNoTools}>None</button>
      </div>
      {toolGroups.map((group) => (
        <div key={group.id} className="tool-domain">
          <div className="tool-domain-name">{group.name}</div>
          {group.tools.map((tool) => (
            <label key={tool.name} className="tool-item" title={tool.description}>
              <input
                type="checkbox"
                checked={selectedTools.has(tool.name)}
                onChange={() => toggleTool(tool.name)}
              />
              {tool.name}
              {tool.defaultEnabled && <span className="tool-default-badge">default</span>}
            </label>
          ))}
        </div>
      ))}
        </fieldset>
      )}
    </>
  );
}
