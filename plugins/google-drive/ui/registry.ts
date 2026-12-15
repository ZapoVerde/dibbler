/**
 * @file plugins/google-drive/ui/registry.ts
 * @stamp 2026-11-22
 * @architectural-role Pure Presentation — this package's Extensions-panel declaration
 * @description
 * The package-local half of the plugin-UI seam. Drive ships one surface: the Extensions entry
 * where a member connects the account, reads the storage report, and turns writes on or off. There
 * is no view and no rail, so the shell's glob picks up nothing else from this package.
 *
 * @api-declaration
 *   pluginUi (default) — id and panel
 *
 * @contract
 *   assertions:
 *     purity:          pure (a lookup table; the component it names is not)
 *     state_ownership: []
 *     external_io:     []
 */

import type { PluginUiModule } from '@dibbler/frontend/lib/pluginUiTypes';
import DriveExtensionPanel from './DriveExtensionPanel';

const pluginUi: PluginUiModule = {
  id: 'google-drive',
  panel: DriveExtensionPanel,
};

export default pluginUi;
