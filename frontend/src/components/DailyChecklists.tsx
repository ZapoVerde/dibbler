/**
 * @file frontend/src/components/DailyChecklists.tsx
 * @stamp 2026-11-04
 * @architectural-role Stateful Owner — the personal-checklist card on the daily brief
 * @description
 * Reads only checklists whose scheduled day and time window are active right now, and renders them
 * as tickable lines above the chat text box / on a blank tab. It polls once a minute so a checklist
 * disappears when its window closes without needing a reload, and reappears when the next window
 * opens. Rendering nothing when none are active is deliberate — same "never block the picker, just
 * disappear" behaviour as TodayAgenda.
 *
 * `onManage` opens the Checklists page. The brief is read-only by design (it shows only what is
 * live right now), so without that door "why is this missing?" has no answer from here.
 *
 * @api-declaration
 * DailyChecklists — the daily-brief checklist widget.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, tool calls, one-minute interval)
 *     state_ownership: [loaded active checklists, the minute poll timer]
 *     external_io:     [the /v1/tools surface via callTool]
 */

import { useCallback, useEffect, useState } from 'react';
import { callTool } from '../api/client';
import type { Checklist, CompleteChecklistItemResult } from '../api/types';
import { scheduleLabel } from './checklists/checklistDisplay';
import { Button, SectionLabel } from '../ui';
import './DailyChecklists.css';

const POLL_INTERVAL_MS = 60_000; // a checklist boundary is minute-granular; one minute is enough

interface DailyChecklistsProps {
  apiKey: string | null;
  /** Opens the Checklists page. Omitted where there is no navigation (a bare widget harness); the
   *  link is what turns "here is today's routine" into "and here is where you change it". */
  onManage?: () => void;
}

export default function DailyChecklists({ apiKey, onManage }: DailyChecklistsProps) {
  const [checklists, setChecklists] = useState<Checklist[]>([]);

  const load = useCallback(() => {
    callTool<Checklist[]>('list_checklists', { active_only: true }, apiKey)
      .then(setChecklists)
      .catch(() => setChecklists([])); // best-effort widget — a failed fetch just hides it
  }, [apiKey]);

  useEffect(() => {
    load();
    const timer = window.setInterval(load, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  function setItemDone(checklistId: string, itemId: string, done: boolean) {
    setChecklists((prev) =>
      prev.map((checklist) =>
        checklist.checklistId === checklistId
          ? {
              ...checklist,
              items: checklist.items.map((item) => (item.itemId === itemId ? { ...item, done } : item)),
            }
          : checklist,
      ),
    );
  }

  async function toggle(checklist: Checklist, itemId: string, previous: boolean) {
    const next = !previous;
    setItemDone(checklist.checklistId, itemId, next);
    try {
      const result = await callTool<CompleteChecklistItemResult>(
        'complete_checklist_item',
        { item_id: itemId, completed: next },
        apiKey,
      );
      if (!result.found) setItemDone(checklist.checklistId, itemId, previous);
    } catch {
      setItemDone(checklist.checklistId, itemId, previous);
    }
  }

  if (checklists.length === 0) return null;

  return (
    <div className="daily-checklists">
      <div className="daily-checklists-head">
        <SectionLabel as="h3">Checklists</SectionLabel>
        {onManage && (
          <Button variant="quiet" size="sm" className="daily-checklists-manage" onClick={onManage}>
            Manage
          </Button>
        )}
      </div>
      {checklists.map((checklist) => (
        <section key={checklist.checklistId} className="daily-checklist">
          <div className="daily-checklist-heading">
            <span className="daily-checklist-title">{checklist.title}</span>
            <span className="daily-checklist-window">
              {scheduleLabel(checklist.daysOfWeek, checklist.startTime, checklist.endTime)}
            </span>
          </div>
          <ul>
            {checklist.items.map((item) => (
              <li key={item.itemId} className={item.done ? 'is-done' : ''}>
                <label>
                  <input
                    type="checkbox"
                    checked={item.done}
                    onChange={() => void toggle(checklist, item.itemId, item.done)}
                  />
                  <span>{item.label}</span>
                </label>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
