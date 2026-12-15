/**
 * @stamp 2026-11-12
 * @file frontend/src/api/types/extensions.ts
 * @architectural-role Pure Function — the Extensions tab's wire shapes
 * @description
 * Hand-copied from `orchestrator/src/server/pluginExtensions.ts`, the same way every other wire shape
 * in this directory is (see types/integrations.ts for why: the tool OpenAPI reports `{}` for response
 * schemas, so there is nothing to generate from).
 *
 * The one distinction that matters: a `secret` field carries `configured` and never carries a value.
 * Everything else is a plain setting and reports what it currently is, which is the difference
 * between "the admin can see what it is set to" and "the admin cannot see the secret".
 *
 * @api-declaration
 * ExtensionEntry, ExtensionField, ExtensionStatus, ExtensionValue — the catalogue shapes
 *
 * @contract
 *   assertions:
 *     purity:          pure
 *     state_ownership: []
 *     external_io:     []
 */

export type ExtensionStatus = 'ok' | 'needs-attention' | 'off' | 'failed';

export type ExtensionKind = 'secret' | 'text' | 'toggle' | 'number' | 'internal';

export type ExtensionScope = 'household' | 'member';

/** A non-secret household value, or null for any secret (which never leaves the server). */
export type ExtensionValue = string | boolean | number | null;

export interface ExtensionField {
  key: string;
  kind: ExtensionKind;
  scope: ExtensionScope;
  required: boolean;
  /** What a person reads. Falls back to the key server-side, so this is never empty. */
  label: string;
  /** Where to get it, or what it changes. The field ST never had. */
  help: string | null;
  /** Household fields only: `hidden` means the server did not send it at all. */
  memberVisible: 'readonly' | 'hidden';
  /** Member secrets only: `custom` means the package's own connection flow owns the value. */
  write: 'form' | 'custom';
  /** A stored value exists for an install field; this member's own grant exists for a member one. */
  configured: boolean;
  value: ExtensionValue;
}

export interface ExtensionEntry {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  /** The loader's reason when the package failed, so the entry can explain itself. */
  error: string | null;
  /** Whether Settings offers a switch — a package without one is core by intent. */
  checkbox: boolean;
  status: ExtensionStatus;
  /** One sentence for the collapsed row, derived from declared `required` flags. */
  statusDetail: string;
  fields: ExtensionField[];
}

export interface ExtensionsResponse {
  extensions: ExtensionEntry[];
}
