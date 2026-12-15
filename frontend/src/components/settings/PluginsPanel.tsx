/**
 * @file frontend/src/components/settings/PluginsPanel.tsx
 * @stamp 2026-11-10
 * @architectural-role Stateful Owner — the admin Plugins tab
 * @description
 * The checkboxes that decide which packages this deployment loads. Enablement is deployment-wide —
 * there is no per-member answer to give, so the panel says so rather than letting someone discover
 * it by turning something off and watching their partner still use it.
 *
 * Two things this panel refuses to do, both deliberate:
 *
 *   - It does not draw a control for a package whose author did not mark it switchable. `lists`,
 *     `checklists`, `calendar` and `documents` are core by intent; their code still lives in
 *     plugins/, and they carry no checkbox. A control nobody would operate should not be drawn.
 *   - It does not repeat the manifest's claim about what a package contributes. The tool count comes
 *     from the live registry generation, so a package with no credential configured reads
 *     "no tools registered" instead of advertising tools that never loaded.
 *
 * Saving applies a new runtime generation: the orchestrator swaps tools/routes/sources/jobs without
 * exiting, so an in-flight turn on someone else's screen finishes. The panel refreshes itself and
 * tells the menu to re-read the catalogue; there is no restart poll.
 *
 * @api-declaration PluginsPanel — props: adminKey.
 * @contract
 *   assertions:
 *     purity:          impure (HTTP via api/client, browser event)
 *     state_ownership: [the fetched list, the pending enable/disable sets, save status]
 *     external_io:     [HTTP]
 */
import { useEffect, useState } from 'react';
import { ApiError, adminListPlugins, adminSetPlugins } from '../../api/client';
import type { PluginSummary } from '../../api/client';
import { Button } from '../../ui';
import './PluginsPanel.css';

interface PluginsPanelProps {
  adminKey: string | null;
}

/** One line per package, derived from facts rather than prose. */
function describe(plugin: PluginSummary): string {
  const parts: string[] = [];

  if (plugin.error) {
    // A downgrade refusal is the one error with an action attached, so it reads as instructions
    // rather than a stack trace.
    if (plugin.recordedVersion) {
      return `Refused: this build is v${plugin.version ?? '?'} but this database has been used by v${plugin.recordedVersion}. Install v${plugin.recordedVersion} or newer, or purge the package's data.`;
    }
    return `Failed to load: ${plugin.error}. Its control is shown so the failure is visible.`;
  }

  if (!plugin.enabled) {
    parts.push('Not loaded.');
  } else if (plugin.toolCount === 0) {
    parts.push('No tools registered — usually a credential that is not configured.');
  } else {
    parts.push(`Removes ${plugin.toolCount} tool${plugin.toolCount === 1 ? '' : 's'} from the assistant.`);
  }

  if (plugin.hasJobs) parts.push('Also stops its background sync.');
  if (plugin.surfaces.routeFamilies.length > 0) {
    parts.push('Its HTTP routes stop answering too.');
  }
  if (plugin.surfaces.views.length > 0) {
    const sections = plugin.surfaces.views.flatMap((view) => view.sections);
    parts.push(
      sections.length > 0
        ? `Owns the ${sections.join(' and ')} section(s) of a shared view, which stay visible — the workspace has not been taught to filter sections yet.`
        : 'Its menu row and view go away with it.',
    );
  }
  if (plugin.requires.length > 0) parts.push(`Needs ${plugin.requires.join(', ')}.`);

  return parts.join(' ');
}

export default function PluginsPanel({ adminKey }: PluginsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [plugins, setPlugins] = useState<PluginSummary[]>([]);
  const [orphaned, setOrphaned] = useState<string[]>([]);

  /** Pending state, keyed by id. Absent means "unchanged from what the server reported". */
  const [pending, setPending] = useState<Map<string, boolean>>(new Map());
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);

  async function refresh(): Promise<void> {
    const result = await adminListPlugins(adminKey);
    setPlugins(result.plugins);
    setOrphaned(result.orphanedRows);
  }

  useEffect(() => {
    let cancelled = false;

    adminListPlugins(adminKey)
      .then((result) => {
        if (cancelled) return;
        setPlugins(result.plugins);
        setOrphaned(result.orphanedRows);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof ApiError ? err.message : 'failed to load plugins');
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [adminKey]);

  function effective(plugin: PluginSummary): boolean {
    return pending.get(plugin.id) ?? plugin.enabled;
  }

  function toggle(plugin: PluginSummary) {
    setPending((current) => {
      const next = new Map(current);
      const value = next.get(plugin.id) ?? plugin.enabled;
      const flipped = !value;
      if (flipped === plugin.enabled) next.delete(plugin.id);
      else next.set(plugin.id, flipped);
      return next;
    });
    setStatus('');
  }

  /** A dependency being disabled blocks its dependents, and the UI says which, rather than writing
   *  a state the server will reject with a 409. */
  function blockedByDependency(plugin: PluginSummary): string | undefined {
    const unmet = plugin.requires.filter((id) => {
      const dependency = plugins.find((candidate) => candidate.id === id);
      return dependency ? !effective(dependency) : true;
    });
    return unmet.length > 0 ? unmet.join(', ') : undefined;
  }

  /** The mirror of the above, and a case that only became reachable when one switchable add-on
   *  started requiring another (`postmortems` needs `goals`). Turning `goals` off while
   *  `postmortems` is on and unchanged is a 409 from the server; disabling the box and saying why is
   *  the difference between "the app refused" and "here is what to do".
   *
   *  Reads `effective`, so disabling both in one save is legitimate: the dependent already counts as
   *  off by the time this runs, and the pair applies in one generation. */
  function blockedByDependents(plugin: PluginSummary): string | undefined {
    const dependents = plugins
      .filter(
        (candidate) =>
          candidate.id !== plugin.id &&
          candidate.checkbox &&
          effective(candidate) &&
          candidate.requires.includes(plugin.id),
      )
      .map((candidate) => candidate.name);
    return dependents.length > 0 ? dependents.join(', ') : undefined;
  }

  async function save() {
    if (pending.size === 0) {
      setStatus('nothing to save');
      return;
    }
    const enabled = [...pending].filter(([, value]) => value).map(([id]) => id);
    const disabled = [...pending].filter(([, value]) => !value).map(([id]) => id);

    setSaving(true);
    setStatus('');
    try {
      await adminSetPlugins(
        { ...(enabled.length ? { enabled } : {}), ...(disabled.length ? { disabled } : {}) },
        adminKey,
      );
    } catch (err) {
      setSaving(false);
      setStatus(err instanceof ApiError ? `error: ${err.message}` : 'failed to save');
      return;
    }

    setPending(new Map());
    setSaving(false);
    setStatus(
      'Applied — the new tool list is live. No restart, and no one else was interrupted; ' +
        'other open tabs refresh their menu when they next get focus.',
    );
    window.dispatchEvent(new Event('dibbler:plugin-catalog-changed'));

    // The save succeeded even if this refresh does not; do not report a failure for a stale table.
    try {
      await refresh();
    } catch {
      // leave the old rows visible
    }
  }

  if (loading) return <div className="status">Loading plugins…</div>;
  if (loadError) return <div className="error-banner">{loadError}</div>;

  const switchable = plugins.filter((plugin) => plugin.checkbox);
  const core = plugins.filter((plugin) => !plugin.checkbox);
  const changed = pending.size > 0;

  return (
    <div className="plugins-panel">
      <p className="plugins-intro">
        Plugins are enabled for the <strong>whole deployment</strong>. Turning one off removes it for
        every member, including in their chats. Individual accounts (Google, Notion, GitHub) are
        connected per member under My settings — this page only decides which capabilities exist.
      </p>

      {switchable.length === 0 ? (
        <div className="status">
          No plugin has opted into a switch yet. Every installed package is currently core.
        </div>
      ) : (
        <ul className="plugins-list">
          {switchable.map((plugin) => {
            const blocked = blockedByDependency(plugin);
            const neededBy = blocked === undefined && effective(plugin) ? blockedByDependents(plugin) : undefined;
            const disabled = blocked !== undefined;
            const on = effective(plugin);
            return (
              <li key={plugin.id} className={`plugins-row${on ? '' : ' is-off'}`}>
                <label className="plugins-row-toggle">
                  <input
                    type="checkbox"
                    checked={on}
                    disabled={disabled || saving}
                    onChange={() => toggle(plugin)}
                  />
                  <span className="plugins-row-name">{plugin.name}</span>
                  <span className="plugins-row-version">
                    {plugin.version ? `v${plugin.version}` : 'unversioned'}
                    {plugin.apiVersion ? ` · api ${plugin.apiVersion}` : ''}
                  </span>
                </label>
                <p className="plugins-row-detail">
                  {disabled
                    ? `Needs ${blocked} — enable that first.`
                    : neededBy
                      ? `${neededBy} needs this — turn that off in the same save, or keep this on.`
                      : describe(plugin)}
                </p>
              </li>
            );
          })}
        </ul>
      )}

      {core.length > 0 && (
        <details className="plugins-core">
          <summary>{core.length} core package(s) with no switch</summary>
          <p className="plugins-row-detail">
            These are part of the platform rather than a choice. Their code still lives in a package,
            which is why they are listed here at all.
          </p>
          <ul>
            {core.map((plugin) => (
              <li key={plugin.id}>
                <strong>{plugin.name}</strong> — {describe(plugin)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {orphaned.length > 0 && (
        <div className="plugins-orphans">
          <p>
            Saved state exists for {orphaned.length} package(s) that are not installed:{' '}
            <code>{orphaned.join(', ')}</code>. Their data may still be in the database — reinstalling
            the package restores it, and purging removes it.
          </p>
        </div>
      )}

      <div className="plugins-actions">
        <Button onClick={save} disabled={!changed || saving}>
          {saving ? 'Saving…' : 'Save'}
        </Button>
        {changed && !saving && (
          <Button variant="quiet" onClick={() => { setPending(new Map()); setStatus(''); }}>
            Discard
          </Button>
        )}
      </div>

      <div className="status">{status}</div>
    </div>
  );
}
