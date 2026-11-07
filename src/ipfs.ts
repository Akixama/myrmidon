import { config } from './config.js';

/** Uploads an image to IPFS through Pinata. Returns an ipfs:// link. */
export async function uploadImage(bytes: Uint8Array<ArrayBuffer>, filename: string): Promise<string> {
  if (!config.PINATA_JWT) throw new Error('Image upload is off (PINATA_JWT not set)');
  const form = new FormData();
  form.append('file', new Blob([bytes]), filename);
  form.append('network', 'public');
  const res = await fetch('https://uploads.pinata.cloud/v3/files', {
    method: 'POST',
    headers: { Authorization: `Bearer ${config.PINATA_JWT}` },
    body: form,
  });
  if (!res.ok) throw new Error(`Image upload failed (${res.status})`);
  const body = (await res.json()) as { data?: { cid?: string } };
  if (!body.data?.cid) throw new Error('Image upload failed (no CID)');
  return `ipfs://${body.data.cid}`;
}
