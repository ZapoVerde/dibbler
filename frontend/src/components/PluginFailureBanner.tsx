/**
 * @file frontend/src/components/PluginFailureBanner.tsx
 * @stamp 2026-11-12
 * @architectural-role Pure Presentation — the non-modal notice that a package failed to load
 * @description
 * One line at the top of the app when any installed package failed to load: which package, the
 * loader's own reason, and a button that opens the Extensions tab where the rest of the story lives.
 *
 * Why a banner and not a modal: nothing here is actionable by the person reading it. A package that
 * failed to load was skipped on purpose (the loader never lets one package stop the boot), so the app
 * is working — it just has fewer capabilities than the deployment installed. A modal would say
 * "urgent" about something that is not, and the app already has one of those for backup.
 *
 * Why it is visible to every member: the package's tab is gone from their strip, and Settings →
 * Plugins is admin-gated and behind an unlock. Without this, "my Email tab disappeared" has no answer
 * anywhere a member can reach (docs/extensions.md §6).
 *
 * It renders nothing when no package failed, which is the normal case. Dismissal is deliberately not
 * offered: the failure is a fact about this build, not a nag, and it does not disappear until the
 * build does. Dismissing it would recreate exactly the invisibility this exists to fix.
 *
 * @api-declaration
 * PluginFailureBanner — props: failures (id, name, reason), onOpenExtensions
 *
 * @contract
 *   assertions:
 *     purity:          pure (props in, elements out)
 *     state_ownership: []
 *     external_io:     []
 */
import { Button } from '../ui';
import './PluginFailureBanner.css';

export interface PluginFailure {
  id: string;
  name: string;
  /** The loader's reason. Always present for an entry here — that is what put it in the list. */
  reason: string;
}

interface PluginFailureBannerProps {
  failures: readonly PluginFailure[];
  onOpenExtensions: () => void;
}

export default function PluginFailureBanner({
  failures,
  onOpenExtensions,
}: PluginFailureBannerProps) {
  if (failures.length === 0) return null;

  const names = failures.map((failure) => failure.name);
  const summary =
    names.length === 1
      ? `${names[0]} could not start`
      : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]} could not start`;

  return (
    <div className="plugin-failure-banner" role="status">
      <div className="plugin-failure-text">
        <strong>{summary}.</strong>{' '}
        {/* The first reason, verbatim. A list of five errors in a one-line banner is unreadable, and
            the Extensions tab has all of them with their context. */}
        <span className="plugin-failure-reason">{failures[0].reason}</span>
        {failures.length > 1 ? (
          <span className="plugin-failure-more">
            {' '}
            ({failures.length - 1} other{failures.length > 2 ? 's' : ''} failed too)
          </span>
        ) : null}
      </div>
      <Button variant="quiet" onClick={onOpenExtensions}>
        Open Extensions
      </Button>
    </div>
  );
}
