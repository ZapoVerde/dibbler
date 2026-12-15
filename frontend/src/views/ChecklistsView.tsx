/**
 * @file frontend/src/views/ChecklistsView.tsx
 * @stamp 2026-11-05
 * @architectural-role Stateful Owner — the Checklists page
 * @description
 * The management surface for personal checklists: a card per checklist and one create/edit form at
 * the bottom. The daily-brief widget renders the same rows only while activeNow; this view shows
 * every checklist, including paused and out-of-window ones, so a schedule can be changed before
 * its next occurrence. Pausing is preferred over deleting when a routine is only on hold.
 *
 * Its own top-level tab rather than a section of Habits and Goals: a checklist is a routine the day
 * is scheduled around, so it sits with Calendar and School, not with the reflection tools. It is
 * also the only place a routine can be created, so burying it a tab deep in an unrelated workspace
 * made the daily-brief widget look automatic.
 *
 * @api-declaration
 *   ChecklistsView — props: apiKey.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, tool calls)
 *     state_ownership: [loaded checklists, the checklist currently being edited]
 *     external_io:     [the /v1/tools surface via callTool]
 */

import { useCallback, useEffect, useState } from 'react';
import { ApiError, callTool } from '../api/client';
import type { Checklist } from '../api/types';
import ChecklistForm from '../components/checklists/ChecklistForm';
import { scheduleLabel } from '../components/checklists/checklistDisplay';
import { Badge, Button, EmptyState, Page, confirmDialog } from '../ui';
import './ChecklistsView.css';

interface ChecklistsViewProps {
  apiKey: string | null;
}

export default function ChecklistsView({ apiKey }: ChecklistsViewProps) {
  const [checklists, setChecklists] = useState<Checklist[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Checklist | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setChecklists(await callTool<Checklist[]>('list_checklists', {}, apiKey));
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to load checklists');
    } finally {
      setLoading(false);
    }
  }, [apiKey]);

  useEffect(() => {
    void load();
  }, [load]);

  async function toggleActive(checklist: Checklist) {
    setError(null);
    try {
      await callTool('update_checklist', { checklist_id: checklist.checklistId, active: !checklist.active }, apiKey);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to change checklist');
    }
  }

  async function remove(checklist: Checklist) {
    if (!(await confirmDialog({ title: `Delete “${checklist.title}”?`, body: 'Its checklist items go with it.', danger: true }))) return;
    setError(null);
    try {
      await callTool('delete_checklist', { checklist_id: checklist.checklistId }, apiKey);
      if (editing?.checklistId === checklist.checklistId) setEditing(null);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to delete checklist');
    }
  }

  return (
    <Page width={50} className="checklists-view">
      {error && <div className="error-banner">{error}</div>}

      <div className="checklists-toolbar">
        <span className="checklists-count">
          {checklists.length} {checklists.length === 1 ? 'checklist' : 'checklists'}
        </span>
        <span className="checklists-hint">Active checklists appear on the daily brief until their window closes.</span>
      </div>

      {loading && checklists.length === 0 && <EmptyState>Loading…</EmptyState>}
      {!loading && checklists.length === 0 && (
        <EmptyState>No checklists yet. Add a recurring routine below.</EmptyState>
      )}

      {checklists.map((checklist) => (
        <section key={checklist.checklistId} className="checklist-card">
          <div className="checklist-card-head">
            <div className="checklist-card-title-row">
              <h3>{checklist.title}</h3>
              <Badge tone={checklist.activeNow ? 'success' : checklist.active ? 'secondary' : 'muted'} pill>
                {checklist.activeNow ? 'Active now' : checklist.active ? 'Scheduled' : 'Paused'}
              </Badge>
            </div>
            <div className="checklist-card-actions">
              <Button size="sm" onClick={() => setEditing(checklist)}>
                Edit
              </Button>
              <Button size="sm" variant="quiet" onClick={() => void toggleActive(checklist)}>
                {checklist.active ? 'Pause' : 'Resume'}
              </Button>
              <Button
                size="sm"
                variant="icon-danger"
                title={`Delete ${checklist.title}`}
                onClick={() => void remove(checklist)}
              >
                ✕
              </Button>
            </div>
          </div>
          <p className="checklist-card-schedule">
            {scheduleLabel(checklist.daysOfWeek, checklist.startTime, checklist.endTime)}
            <span className="checklist-card-items-count">
              {checklist.items.length} {checklist.items.length === 1 ? 'item' : 'items'}
            </span>
          </p>
          <ul className="checklist-card-items">
            {checklist.items.map((item) => (
              <li key={item.itemId}>{item.label}</li>
            ))}
          </ul>
        </section>
      ))}

      <ChecklistForm
        apiKey={apiKey}
        editing={editing}
        onSaved={() => {
          setEditing(null);
          void load();
        }}
        onCancel={() => setEditing(null)}
      />
    </Page>
  );
}
