/**
 * @file frontend/src/views/ExtensionsView.tsx
 * @stamp 2026-11-13
 * @architectural-role Stateful Owner — the Extensions tab: one entry per installed package
 * @description
 * The surface the whole design is for. One collapsed entry per installed package, each showing
 * whether it is working and what it needs; expanded, the fields it declared. No admin key anywhere:
 * every member sees the same catalogue, because "the Email tab is gone and I do not know why" is not
 * an administrative secret (docs/extensions.md §5).
 *
 * What a member may *change* here is narrower than what they may *read*:
 *
 *   - an install field is read-only here. A shared secret shows `set` / `not set` and points at
 *     Settings → Credentials, because it is a deployment fact set where deployments are administered;
 *     an install non-secret field shows its value so the entry is not a row of question marks.
 *   - a member non-secret field is read-only unless the package ships a panel that owns it; the
 *     panel is the editor and the declared row is hidden with `memberVisible: 'hidden'`.
 *   - a member secret they declared as `write: 'form'` gets an input, because it is their own grant.
 *   - a member secret with `write: 'custom'` links to the package's own flow in Settings or its own
 *     view (Notion validates its token, GitHub exchanges it for a login) rather than offering a field
 *     that could store a token nothing ever checked.
 *
 * A package that failed to load is listed with its loader error rather than hidden, and a disabled
 * one is listed greyed with the reason — the same lesson `DisabledPluginView` already encodes.
 *
 * @api-declaration
 * ExtensionsView — props: apiKey
 *
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client)
 *     state_ownership: [the catalogue, which entries are expanded, per-field drafts and save status]
 *     external_io:     [HTTP]
 */
import { useEffect, useMemo, useState } from 'react';
import { ApiError, getExtensions, setMyCredential } from '../api/client';
import type { ExtensionEntry, ExtensionField } from '../api/types';
import { pluginExtensionPanel } from '../lib/pluginViews';
import { Badge, Button, Input, Page } from '../ui';
import './ExtensionsView.css';

interface ExtensionsViewProps {
  apiKey: string | null;
}

/** The collapsed row's one-line status, as a badge tone rather than a sentence prefix. */
function statusTone(entry: ExtensionEntry): 'success' | 'danger' | 'muted' | 'secondary' {
  switch (entry.status) {
    case 'ok':
      return 'success';
    case 'needs-attention':
      return 'secondary';
    case 'failed':
      return 'danger';
    default:
      return 'muted';
  }
}

function readableValue(field: ExtensionField): string {
  if (field.kind === 'toggle') return field.value === true ? 'on' : 'off';
  if (field.kind === 'number') return field.value === null ? 'not set' : String(field.value);
  if (field.value === null || field.value === '') return 'not set';
  return String(field.value);
}

/** One field's row. Kept separate so the entry only owns expansion and the save queue. */
function FieldRow({
  field,
  draft,
  onDraft,
  onSave,
  saving,
  status,
}: {
  field: ExtensionField;
  draft: string;
  onDraft: (value: string) => void;
  onSave: () => void;
  saving: boolean;
  status: string;
}) {
  // Machine-written. Shown, never editable: the point of listing it is that the entry is complete,
  // not that a person can change it.
  if (field.kind === 'internal') {
    return (
      <div className="extensions-field">
        <div className="extensions-field-label">{field.label}</div>
        <div className="extensions-field-value">managed automatically</div>
      </div>
    );
  }

  // A shared secret: status and a pointer, never an input. The value is set in the one central
  // list, which is also the only place that can name every credential at once.
  if (field.kind === 'secret' && field.scope === 'household') {
    return (
      <div className="extensions-field">
        <div className="extensions-field-label">
          {field.label}
          {field.required ? <span className="extensions-required"> required</span> : null}
        </div>
        <div className="extensions-field-value">
          <Badge tone={field.configured ? 'success' : 'muted'}>
            {field.configured ? 'set' : 'not set'}
          </Badge>{' '}
          <span className="extensions-hint">set in Settings → Credentials</span>
        </div>
        {field.help ? <div className="extensions-hint">{field.help}</div> : null}
      </div>
    );
  }

  // A member secret with its own flow: link to it rather than offer a field that would store a
  // token nothing validated.
  if (field.kind === 'secret' && field.write === 'custom') {
    return (
      <div className="extensions-field">
        <div className="extensions-field-label">
          {field.label}
          {field.required ? <span className="extensions-required"> required</span> : null}
        </div>
        <div className="extensions-field-value">
          <Badge tone={field.configured ? 'success' : 'muted'}>
            {field.configured ? 'connected' : 'not connected'}
          </Badge>{' '}
          <span className="extensions-hint">connect it in Settings → My settings</span>
        </div>
        {field.help ? <div className="extensions-hint">{field.help}</div> : null}
      </div>
    );
  }

  // A member secret with a plain form: theirs to set, and this is the only place it appears.
  if (field.kind === 'secret') {
    return (
      <div className="extensions-field">
        <div className="extensions-field-label">
          {field.label}
          {field.required ? <span className="extensions-required"> required</span> : null}
        </div>
        <div className="extensions-field-value">
          <Badge tone={field.configured ? 'success' : 'muted'}>
            {field.configured ? 'connected' : 'not connected'}
          </Badge>
        </div>
        <div className="extensions-field-row">
          <Input
            type="password"
            value={draft}
            placeholder={field.configured ? 'replace the stored value' : 'paste a value'}
            onChange={(event) => onDraft(event.target.value)}
          />
          <Button onClick={onSave} disabled={saving || draft.trim().length === 0}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </div>
        {field.help ? <div className="extensions-hint">{field.help}</div> : null}
        {status ? <div className="extensions-hint">{status}</div> : null}
      </div>
    );
  }

  // Everything else is a plain setting. A member-scoped one is the caller's own; an install one is
  // read-only here.
  return (
    <div className="extensions-field">
      <div className="extensions-field-label">{field.label}</div>
      <div className="extensions-field-value">{readableValue(field)}</div>
      {field.help ? <div className="extensions-hint">{field.help}</div> : null}
    </div>
  );
}

export default function ExtensionsView({ apiKey }: ExtensionsViewProps) {
  const [entries, setEntries] = useState<ExtensionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    getExtensions(apiKey)
      .then((response) => {
        if (!cancelled) setEntries(response.extensions);
      })
      .catch((error) => {
        if (!cancelled) setLoadError(error instanceof ApiError ? error.message : 'failed to load extensions');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [apiKey]);

  // Attention first: a broken or unconfigured package is the reason somebody opened this tab. Within
  // a group the server's alphabetical order is kept.
  const ordered = useMemo(() => {
    const rank: Record<ExtensionEntry['status'], number> = {
      failed: 0,
      'needs-attention': 1,
      ok: 2,
      off: 3,
    };
    return [...entries].sort((a, b) => rank[a.status] - rank[b.status]);
  }, [entries]);

  function toggle(id: string) {
    setExpanded((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function save(entry: ExtensionEntry, field: ExtensionField) {
    const key = `${entry.id}:${field.key}`;
    setSaving((current) => ({ ...current, [key]: true }));
    setStatus((current) => ({ ...current, [key]: '' }));
    try {
      await setMyCredential(field.key, drafts[key] ?? '', apiKey);
      setDrafts((current) => ({ ...current, [key]: '' }));
      setStatus((current) => ({ ...current, [key]: 'Saved.' }));
      // Re-read rather than patching the row locally: the server owns `configured`, and a stale "not
      // connected" after a successful save is the kind of lie that makes people paste twice.
      const response = await getExtensions(apiKey);
      setEntries(response.extensions);
    } catch (error) {
      setStatus((current) => ({
        ...current,
        [key]: error instanceof ApiError ? `error: ${error.message}` : 'failed to save',
      }));
    } finally {
      setSaving((current) => ({ ...current, [key]: false }));
    }
  }

  if (loading) {
    return (
      <Page className="extensions-view">
        <div className="status">Loading extensions…</div>
      </Page>
    );
  }
  if (loadError) {
    return (
      <Page className="extensions-view">
        <div className="error-banner">{loadError}</div>
      </Page>
    );
  }

  return (
    <Page className="extensions-view">
      <p className="extensions-intro">
        Every installed add-on, what it needs, and whether it is working. Anything marked “set in
        Settings → Credentials” is a deployment-wide key; your own connections are yours to set here.
      </p>
      {ordered.length === 0 && <div className="status">No extensions are installed.</div>}

      <ul className="extensions-list">
        {ordered.map((entry) => {
          const open = expanded.has(entry.id);
          const Panel = pluginExtensionPanel(entry.id);
          // A disabled package's routes are not mounted, so its panel cannot save anything; the
          // catalogue still lists the entry and its declared fields.
          const ActivePanel = entry.enabled ? Panel : undefined;
          return (
            <li key={entry.id} className={`extensions-entry extensions-${entry.status}`}>
              <button
                type="button"
                className="extensions-summary"
                aria-expanded={open}
                onClick={() => toggle(entry.id)}
              >
                <span className="extensions-name">{entry.name}</span>
                <Badge tone={statusTone(entry)}>{entry.statusDetail}</Badge>
                {!entry.enabled && !entry.error && (
                  <span className="extensions-off-note">
                    {entry.checkbox ? 'turned off by an admin' : 'not running'}
                  </span>
                )}
              </button>

              {open && (
                <div className="extensions-body">
                  <div className="extensions-hint">{entry.description}</div>
                  {entry.error ? <div className="error-banner">{entry.error}</div> : null}

                  {/* The package's own panel comes first: it is the editable control for what a
                      declaration cannot express (IRC's named connections, the email classifier's
                      long prompt and model select). The declared fields below are the catalogue;
                      a field the panel owns is marked memberVisible: hidden and is not repeated. */}
                  {ActivePanel ? (
                    <div className="extensions-panel">
                      <ActivePanel apiKey={apiKey} active />
                    </div>
                  ) : null}

                  {entry.fields.length === 0 ? (
                    ActivePanel ? null : (
                      <div className="extensions-hint">This extension has nothing to configure.</div>
                    )
                  ) : (
                    entry.fields.map((field) => {
                      const key = `${entry.id}:${field.key}`;
                      return (
                        <FieldRow
                          key={field.key}
                          field={field}
                          draft={drafts[key] ?? ''}
                          onDraft={(value) => setDrafts((current) => ({ ...current, [key]: value }))}
                          onSave={() => void save(entry, field)}
                          saving={saving[key] === true}
                          status={status[key] ?? ''}
                        />
                      );
                    })
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Page>
  );
}
