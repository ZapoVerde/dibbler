/**
 * @file orchestrator/src/orchestrator/pluginRoots.ts
 * @stamp 2026-11-17
 * @architectural-role IO Wrapper — resolves the directories a plugin may be installed in
 * @description
 * The loader used to be handed one directory. A drop-in package lives in its own checkout and is
 * reached through a symlink (`plugins-ext/<id>`), so the loader has to scan more than one root and
 * it has to treat a symlink as a candidate. `Dirent.isDirectory()` is false for a symlink; `statSync`
 * follows it. That one line is the difference between a copied package and a linked one.
 *
 * Roots are first-wins. If the same directory name appears in two roots the earlier one is used and
 * the later one is reported, so a package cannot be loaded twice under two ids — which would give the
 * tool registry two tools with the same name and the key registry two owners for one setting.
 *
 * Deliberately does not import anything: a broken or dangling package must be skippable without
 * taking the loader down. A dangling symlink is silently ignored, because a checkout that has been
 * moved or deleted is a normal state on a developer's machine, not a boot-time failure.
 *
 * @api-declaration
 *   PluginRoots — one path, a comma-separated string (the env var form), or an array.
 *   normalizePluginRoots(roots) — trimmed, non-empty absolute-able paths in declaration order.
 *   pluginDirectories(roots) — the package directories found, plus the roots that do not exist and
 *     the duplicate directory names that were skipped.
 *
 * @contract
 *   assertions:
 *     purity:          impure (filesystem reads; no writes)
 *     state_ownership: []
 *     external_io:     [filesystem: readdir/stat only]
 */

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type PluginRoots = string | readonly string[];

export function normalizePluginRoots(roots: PluginRoots): string[] {
  const list = typeof roots === 'string' ? roots.split(',') : [...roots];
  return list.map((root) => root.trim()).filter((root) => root.length > 0);
}

export interface PluginDirectories {
  /** Absolute paths to candidate package directories, in root order then name order. */
  dirs: string[];
  /** Roots that were named but do not exist. Reported by the caller, not here. */
  missing: string[];
  /** Directories skipped because an earlier root already supplied a directory with that name. */
  duplicates: string[];
}

export function pluginDirectories(roots: PluginRoots): PluginDirectories {
  const dirs: string[] = [];
  const missing: string[] = [];
  const duplicates: string[] = [];
  const seen = new Set<string>();

  for (const root of normalizePluginRoots(roots)) {
    const absolute = resolve(root);
    if (!existsSync(absolute)) {
      missing.push(absolute);
      continue;
    }

    // Sorted so discovery order is the same on every filesystem. It only matters for two packages
    // claiming one name; the sort makes that collision reproducible rather than incidental.
    for (const name of readdirSync(absolute).sort()) {
      const dir = join(absolute, name);
      let isDirectory = false;
      try {
        isDirectory = statSync(dir).isDirectory();
      } catch {
        continue; // dangling symlink: a moved or deleted checkout, not a boot failure
      }
      if (!isDirectory) continue;

      if (seen.has(name)) {
        duplicates.push(dir);
        continue;
      }
      seen.add(name);
      dirs.push(dir);
    }
  }

  return { dirs, missing, duplicates };
}
