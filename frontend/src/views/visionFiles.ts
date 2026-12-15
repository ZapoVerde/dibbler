/**
 * @file frontend/src/views/visionFiles.ts
 * @stamp 2026-11-09
 * @architectural-role IO Wrapper — reads browser File objects for the vision uploader
 * @description
 * Turns a File the person chose into the base64 payload ingestVisionImage sends. This is the only
 * place VisionView touches the browser file APIs, so the view keeps its state and the reading
 * mechanics stay in one wrapper with no reasoning about what an image means.
 *
 * @api-declaration
 * readFileAsBase64(file) — resolves { mimeType, base64 } from a File's data URL; rejects with a
 * message naming the file when the browser cannot read it.
 * @contract
 *   assertions:
 *     purity:          impure (reads the browser File API)
 *     state_ownership: []
 *     external_io:     [browser FileReader]
 */

export function readFileAsBase64(file: File): Promise<{ mimeType: string; base64: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(`could not read ${file.name}`));
    reader.onload = () => {
      const result = String(reader.result ?? '');
      const comma = result.indexOf(',');
      if (comma < 0) {
        reject(new Error(`could not read ${file.name}`));
        return;
      }
      const mimeType = result.slice(5, result.indexOf(';')) || 'application/octet-stream';
      resolve({ mimeType, base64: result.slice(comma + 1) });
    };
    reader.readAsDataURL(file);
  });
}
