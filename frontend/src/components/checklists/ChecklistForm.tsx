/**
 * @file frontend/src/components/checklists/ChecklistForm.tsx
 * @stamp 2026-11-04
 * @architectural-role Stateful Owner — the add/edit form for a personal checklist
 * @description
 * Owns the draft fields only. `editing` switches the same form between create and update; the
 * parent clears it after a save. Items are edited as one line per line because a checklist is a
 * short ordered routine, not a rich document, and the tool surface takes an array of labels anyway.
 *
 * @api-declaration
 * ChecklistForm — the sticky create/edit form, rendered by ChecklistsView.
 *
 * @contract
 *   assertions:
 *     purity:          impure (React state, tool calls)
 *     state_ownership: [draft title, days, window, times, item text, save/error state]
 *     external_io:     [the /v1/tools surface via callTool]
 */

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, callTool } from '../../api/client';
import type { Checklist } from '../../api/types';
import { Badge, Button, Chip, Input, Select, StickyForm } from '../../ui';
import {
  DAY_OPTIONS,
  WINDOW_OPTIONS,
  daysLabel,
  inferWindow,
  parseItemLines,
  timeLabel,
  windowTimes,
  type ChecklistWindow,
} from './checklistDisplay';

type WindowChoice = ChecklistWindow | 'custom';

const DEFAULT_START = '06:00';
const DEFAULT_END = '12:00';

interface ChecklistFormProps {
  apiKey: string | null;
  editing: Checklist | null;
  onSaved: () => void;
  onCancel: () => void;
}

export default function ChecklistForm({ apiKey, editing, onSaved, onCancel }: ChecklistFormProps) {
  const [title, setTitle] = useState('');
  const [days, setDays] = useState<number[]>([]);
  const [windowChoice, setWindowChoice] = useState<WindowChoice>('morning');
  const [startTime, setStartTime] = useState(DEFAULT_START);
  const [endTime, setEndTime] = useState(DEFAULT_END);
  const [itemsText, setItemsText] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const titleRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!editing) {
      setTitle('');
      setDays([]);
      setWindowChoice('morning');
      setStartTime(DEFAULT_START);
      setEndTime(DEFAULT_END);
      setItemsText('');
      setError(null);
      return;
    }
    setTitle(editing.title);
    setDays(editing.daysOfWeek);
    setWindowChoice(inferWindow(editing.startTime, editing.endTime));
    setStartTime(editing.startTime === '24:00' ? '23:59' : editing.startTime);
    setEndTime(editing.endTime === '24:00' ? '23:59' : editing.endTime);
    setItemsText(editing.items.map((item) => item.label).join('\n'));
    setError(null);
    window.requestAnimationFrame(() => {
      titleRef.current?.focus();
      titleRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }, [editing]);

  function chooseWindow(next: WindowChoice) {
    setWindowChoice(next);
    if (next !== 'custom') {
      const times = windowTimes(next);
      setStartTime(times.start);
      setEndTime(times.end);
    } else if (endTime === '24:00') {
      setEndTime('23:59');
    }
  }

  function toggleDay(day: number) {
    setDays((current) => (current.includes(day) ? current.filter((value) => value !== day) : [...current, day].sort()));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedTitle = title.trim();
    const items = parseItemLines(itemsText);
    if (!trimmedTitle) {
      setError('A checklist needs a title.');
      return;
    }
    if (items.length === 0) {
      setError('Add at least one item, one per line.');
      return;
    }
    if (windowChoice === 'custom' && startTime >= endTime) {
      setError('The start time must be earlier than the end time.');
      return;
    }
    if (saving) return;

    setSaving(true);
    setError(null);
    try {
      const schedule =
        windowChoice === 'custom' ? { start_time: startTime, end_time: endTime } : { window: windowChoice };
      const payload = {
        title: trimmedTitle,
        days_of_week: DAY_OPTIONS.filter((option) => days.includes(option.day)).map((option) => option.key),
        items,
        ...schedule,
      };
      if (editing) {
        await callTool('update_checklist', { checklist_id: editing.checklistId, ...payload }, apiKey);
      } else {
        await callTool('create_checklist', payload, apiKey);
      }
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'failed to save checklist');
    } finally {
      setSaving(false);
    }
  }

  return (
    <StickyForm wrap className="checklists-form" onSubmit={handleSubmit}>
      {error && <div className="error-banner checklists-form-error">{error}</div>}
      {editing && (
        <Badge tone="secondary" pill>
          Editing
        </Badge>
      )}
      <Input
        ref={titleRef}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder="Checklist title, e.g. Wednesday morning"
        aria-label="Checklist title"
      />

      <div className="checklist-field checklist-field--wide">
        <span className="checklist-field-label">Days — none selected means every day</span>
        <div className="checklist-days">
          {DAY_OPTIONS.map((option) => (
            <Chip key={option.key} selected={days.includes(option.day)} onClick={() => toggleDay(option.day)}>
              {option.label}
            </Chip>
          ))}
          <span className="checklist-days-summary">{daysLabel(days)}</span>
        </div>
      </div>

      <div className="checklist-field">
        <span className="checklist-field-label">Time window</span>
        <Select
          value={windowChoice}
          onChange={(e) => chooseWindow(e.target.value as WindowChoice)}
          aria-label="Checklist time window"
        >
          {WINDOW_OPTIONS.map((option) => (
            <option key={option.key} value={option.key}>
              {option.label}
            </option>
          ))}
          <option value="custom">Custom times</option>
        </Select>
      </div>

      {windowChoice === 'custom' ? (
        <div className="checklist-field checklist-times">
          <Input
            type="time"
            value={startTime}
            onChange={(e) => setStartTime(e.target.value)}
            aria-label="Checklist start time"
          />
          <Input
            type="time"
            value={endTime}
            onChange={(e) => setEndTime(e.target.value)}
            aria-label="Checklist end time"
          />
        </div>
      ) : (
        <div className="checklist-field">
          <span className="checklist-field-label">Window</span>
          <span className="checklist-window-summary">{timeLabel(startTime, endTime)}</span>
        </div>
      )}

      <div className="checklist-field checklist-field--wide">
        <span className="checklist-field-label">Items — one per line</span>
        <textarea
          className="field checklist-items-input"
          value={itemsText}
          onChange={(e) => setItemsText(e.target.value)}
          placeholder={'Take medication\nPack the sports kit and shoes\nFill the water bottles'}
          aria-label="Checklist items, one per line"
        />
      </div>

      <Button type="submit" variant="create" disabled={saving}>
        {saving ? 'Saving…' : editing ? 'Save' : 'Add checklist'}
      </Button>
      {editing && (
        <Button type="button" variant="quiet" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
      )}
    </StickyForm>
  );
}
