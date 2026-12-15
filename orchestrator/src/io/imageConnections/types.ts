/**
 * @file orchestrator/src/io/imageConnections/types.ts
 * @stamp 2026-11-01
 * @architectural-role Pure Function — named image-generation connection contracts
 * @description
 * Shapes for the image-generation family: the supported providers, the redacted row an admin
 * surface reads, the create/patch inputs, and the store boundary. A connection's purpose scopes
 * which single row is active, mirroring BigImagine's per-purpose default pointer.
 *
 * @api-declaration
 * ImageConnectionKind, ImageConnectionPurpose, ImageConnectionRow, ImageConnectionInit,
 * ImageConnectionPatch, ImageConnectionProfile, ImageConnectionStore.
 *
 * @contract
 *   assertions:
 *     purity:          pure (types only)
 *     state_ownership: []
 *     external_io:     []
 */
export type ImageConnectionKind = 'runware' | 'fal-ai' | 'pollinations' | 'comfyui' | 'openai-images';
export type ImageConnectionPurpose = 'background' | 'portrait' | 'bgrm';

export interface ImageConnectionRow {
  id: string;
  name: string;
  kind: ImageConnectionKind;
  model: string;
  baseUrl: string | null;
  width: number;
  height: number;
  samplingSteps: number;
  cfgScale: number;
  samplerName: string | null;
  purpose: ImageConnectionPurpose;
  hasApiKey: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ImageConnectionInit {
  name: string;
  kind: ImageConnectionKind;
  model: string;
  apiKey?: string;
  baseUrl?: string;
  width?: number;
  height?: number;
  samplingSteps?: number;
  cfgScale?: number;
  samplerName?: string;
  purpose?: ImageConnectionPurpose;
}

export interface ImageConnectionPatch {
  name?: string;
  kind?: ImageConnectionKind;
  model?: string;
  apiKey?: string;
  baseUrl?: string | null;
  width?: number;
  height?: number;
  samplingSteps?: number;
  cfgScale?: number;
  samplerName?: string | null;
  purpose?: ImageConnectionPurpose;
}

/** A stored, decrypted connection — only resolve*() returns this shape. */
export interface ImageConnectionProfile {
  id: string;
  name: string;
  kind: ImageConnectionKind;
  model: string;
  apiKey: string | null;
  baseUrl: string | null;
  width: number;
  height: number;
  samplingSteps: number;
  cfgScale: number;
  samplerName: string | null;
  purpose: ImageConnectionPurpose;
}

export type ImageConnectionRemoveResult = 'ok' | 'not_found' | 'is_active';

export interface ImageConnectionStore {
  list(): Promise<ImageConnectionRow[]>;
  create(init: ImageConnectionInit): Promise<ImageConnectionRow>;
  update(id: string, patch: ImageConnectionPatch): Promise<ImageConnectionRow | undefined>;
  remove(id: string): Promise<ImageConnectionRemoveResult>;
  activate(id: string): Promise<boolean>;
  resolveById(id: string): Promise<ImageConnectionProfile | undefined>;
  resolveActive(purpose?: ImageConnectionPurpose): Promise<ImageConnectionProfile | undefined>;
}

export interface ImageConnectionDbRow {
  id: string;
  name: string;
  kind: ImageConnectionKind;
  model: string;
  api_key_ciphertext: string | null;
  base_url: string | null;
  width: number;
  height: number;
  sampling_steps: number;
  cfg_scale: string | number;
  sampler_name: string | null;
  purpose: ImageConnectionPurpose;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}
