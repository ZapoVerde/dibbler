/**
 * @file frontend/src/components/settings/CredentialsPanel.tsx
 * @stamp 2026-11-14
 * @architectural-role Stateful Owner — shared credentials, grouped into one card per package
 * @description
 * A flat list of names made a four-value integration feel like four unrelated chores. The registry
 * already records who needs each credential (`usedBy`), so the panel groups by that owner and draws
 * one card with one field per value and a single Save.
 *
 * Values stay write-only: the store never returns them, the inputs start empty, and a blank field
 * means "keep what is there". Saving a card writes only the filled fields, sequentially, so a
 * four-value integration is one gesture but still four independent rotations.
 *
 * @api-declaration CredentialsPanel — props: adminKey, credentials
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [pending values keyed by credential name, per-card save status]
 *     external_io:     [HTTP]
 */
import { useMemo, useState } from 'react';
import { ApiError, adminSetCredential } from '../../api/client';
import type { CredentialSummary } from '../../api/types';
import { Button, Input } from '../../ui';
import './CredentialsPanel.css';

interface CredentialsPanelProps {
  adminKey: string | null;
  credentials: CredentialSummary[];
}

interface Group {
  owner: string;
  items: CredentialSummary[];
}

export default function CredentialsPanel({ adminKey, credentials }: CredentialsPanelProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);

  const groups = useMemo<Group[]>(() => {
    const byOwner = new Map<string, CredentialSummary[]>();
    for (const credential of credentials) {
      const owner = credential.usedBy[0] ?? 'core';
      const list = byOwner.get(owner) ?? [];
      list.push(credential);
      byOwner.set(owner, list);
    }
    const owners = [...byOwner.keys()].sort((a, b) => {
      // Package credentials before core infrastructure: the reason someone opens this page is
      // almost always to configure one integration.
      if (a === 'core') return 1;
      if (b === 'core') return -1;
      return a.localeCompare(b);
    });
    return owners.map((owner) => ({ owner, items: byOwner.get(owner) ?? [] }));
  }, [credentials]);

  async function save(group: Group) {
    const filled = group.items.filter((item) => values[item.name]?.trim());
    if (filled.length === 0) {
      setStatus((previous) => ({ ...previous, [group.owner]: 'enter at least one value' }));
      return;
    }
    setSaving(group.owner);
    setStatus((previous) => ({ ...previous, [group.owner]: '' }));
    try {
      for (const item of filled) {
        await adminSetCredential(item.name, values[item.name]!.trim(), adminKey);
      }
    } catch (err) {
      setStatus((previous) => ({
        ...previous,
        [group.owner]: err instanceof ApiError ? `error: ${err.message}` : 'failed to save',
      }));
      setSaving(null);
      return;
    }
    setValues((previous) => {
      const next = { ...previous };
      for (const item of filled) delete next[item.name];
      return next;
    });
    setSaving(null);
    setStatus((previous) => ({
      ...previous,
      [group.owner]: `Saved ${filled.length} value${filled.length === 1 ? '' : 's'} — no restart needed.`,
    }));
  }

  return (
    <div className="credentials">
      {groups.map((group) => (
        <section key={group.owner} className="credential-card">
          <header className="credential-card__head">
            <h4>{ownerLabel(group.owner)}</h4>
            <span>
              {group.items.filter((item) => item.configured).length} of {group.items.length} set
            </span>
          </header>

          {group.items.map((credential) => (
            <label key={credential.name} className="credential-field">
              <span className="credential-field__label">
                <strong>{credential.label ?? humanize(credential.name)}</strong>
                <small>
                  <code>{credential.name}</code>
                  {credential.configured ? ' · set' : ' · not set'}
                  {credential.updatedAt ? ` · ${formatDate(credential.updatedAt)}` : ''}
                </small>
              </span>
              <Input
                type="password"
                autoComplete="new-password"
                value={values[credential.name] ?? ''}
                placeholder={credential.configured ? 'New value (blank keeps it)' : 'Enter value'}
                onChange={(event) =>
                  setValues((previous) => ({ ...previous, [credential.name]: event.target.value }))
                }
              />
            </label>
          ))}

          <footer className="credential-card__foot">
            <Button disabled={saving === group.owner} onClick={() => void save(group)}>
              {saving === group.owner ? 'Saving…' : `Save ${ownerLabel(group.owner)}`}
            </Button>
            {status[group.owner] && <span className="status">{status[group.owner]}</span>}
          </footer>
        </section>
      ))}
    </div>
  );
}

function ownerLabel(owner: string): string {
  if (owner === 'core') return 'Core';
  if (owner === 'manga') return 'Manga';
  return owner.charAt(0).toUpperCase() + owner.slice(1);
}

/** `google_calendar_client_secret` → "Client secret" when the registry has no label for it. */
function humanize(name: string): string {
  const withoutOwner = name.includes('_') ? name.split('_').slice(1).join('_') : name;
  const words = withoutOwner.split('_').filter(Boolean);
  return words
    .map((word) => (word === 'id' ? 'ID' : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(' ');
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}
