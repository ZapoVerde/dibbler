/**
 * @file frontend/src/components/lists/ShareListModal.tsx
 * @stamp 2026-11-08
 * @architectural-role Stateful Owner — the per-member share picker for one list
 * @description
 * The UI half of db/migrations/0102_list_sharing.sql. Names come from `list_members`, which
 * projects only display names — never emails. The owner is filtered out because sharing with
 * yourself is not a state the data model stores, and "Everyone" is a convenience that selects
 * every *current* member (explicit ids), not a standing household flag: a member added later
 * should not silently inherit access to something shared before they arrived.
 *
 * Saving is one `set_list_shares` call, deliberately not an immediate write per checkbox — a
 * half-applied share is both a privacy surprise and a needless burst of writes. The parent
 * reloads on success so the chip and sidebar reflect the new state in one place.
 *
 * @api-declaration
 * ShareListModal — props: apiKey, list, onClose, onSaved
 *
 * @contract
 *   assertions:
 *     purity:          impure (fetches members and writes the share through the tool surface)
 *     state_ownership: [the pending member selection]
 *     external_io:     [the Dibbler HTTP tool surface]
 */
import { useEffect, useRef, useState } from 'react';
import { ApiError, callTool } from '../../api/client';
import type { WorkspaceMember, ListSummary, SetListSharesResult } from '../../api/types';
import { Button, Modal } from '../../ui';
import './ShareListModal.css';

interface ShareListModalProps {
  apiKey: string | null;
  list: ListSummary;
  onClose: () => void;
  onSaved: () => void;
}

export default function ShareListModal({ apiKey, list, onClose, onSaved }: ShareListModalProps) {
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [selected, setSelected] = useState<Set<string>>(() => new Set(list.sharedWith));
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const allRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await callTool<WorkspaceMember[]>('list_members', {}, apiKey);
        if (!cancelled) setMembers(result.filter((m) => m.userId !== list.ownerId));
      } catch (err) {
        if (!cancelled) setError(err instanceof ApiError ? err.message : 'failed to load workspace members');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
    // The modal is remounted per list; list.ownerId and apiKey are the only inputs to the fetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [apiKey, list.ownerId]);

  const allSelected = members.length > 0 && members.every((m) => selected.has(m.userId));
  const someSelected = members.some((m) => selected.has(m.userId));

  useEffect(() => {
    if (allRef.current) allRef.current.indeterminate = someSelected && !allSelected;
  }, [someSelected, allSelected]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !saving) {
        e.preventDefault();
        onClose();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [saving, onClose]);

  function toggleMember(userId: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(userId)) next.delete(userId);
      else next.add(userId);
      return next;
    });
  }

  function toggleEveryone() {
    setSelected(allSelected ? new Set() : new Set(members.map((m) => m.userId)));
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const result = await callTool<SetListSharesResult>(
        'set_list_shares',
        { list_id: list.listId, member_ids: [...selected] },
        apiKey,
      );
      if (!result.updated) throw new Error(result.reason);
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : err instanceof Error ? err.message : 'failed to update sharing');
    } finally {
      setSaving(false);
    }
  }

  const count = selected.size;

  return (
    <Modal className="dialog share-dialog" onBackdropClick={() => !saving && onClose()}>
      <div role="dialog" aria-modal="true" aria-labelledby="share-dialog-title">
        <h2 id="share-dialog-title" className="dialog-title">
          Share “{list.name}”
        </h2>
        <p className="dialog-body">
          Anyone you add can see the list, add items and tick them off. Only you can rename or
          delete it.
        </p>

        {error && <div className="error-banner">{error}</div>}

        {loading ? (
          <p className="status">Loading workspace members…</p>
        ) : members.length === 0 ? (
          <p className="status">No other workspace members yet.</p>
        ) : (
          <div className="share-member-list">
            <label className="share-member-row share-member-all">
              <input
                ref={allRef}
                type="checkbox"
                checked={allSelected}
                disabled={saving}
                onChange={toggleEveryone}
              />
              <span>Everyone in the deployment</span>
            </label>
            <div className="share-member-divider" />
            {members.map((member) => (
              <label key={member.userId} className="share-member-row">
                <input
                  type="checkbox"
                  checked={selected.has(member.userId)}
                  disabled={saving}
                  onChange={() => toggleMember(member.userId)}
                />
                <span>{member.name}</span>
              </label>
            ))}
          </div>
        )}

        <div className="dialog-actions">
          <Button variant="quiet" disabled={saving} onClick={onClose}>
            Cancel
          </Button>
          <Button variant="primary" disabled={saving || loading} onClick={save}>
            {saving ? 'Saving…' : count === 0 ? 'Make private' : `Share with ${count}`}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
