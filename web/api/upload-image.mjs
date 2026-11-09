// Vercel Node function. PINATA_JWT is server-only; never use a VITE_ prefix.
export const config = { api: { bodyParser: false } };
export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use POST' });
  if (!process.env.PINATA_JWT) return res.status(503).json({ error: 'Image storage needs to be connected by the site owner (PINATA_JWT on Vercel).' });
  const origin = req.headers.origin;
  let sameOrigin = false;
  try { sameOrigin = !!origin && new URL(origin).host === req.headers.host; } catch { /* malformed origin */ }
  if (!sameOrigin) return res.status(403).json({ error: 'Upload from the Myrmidon website' });
  const mime = req.headers['content-type'];
  const extensions = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
  if (!extensions[mime]) return res.status(415).json({ error: 'Choose PNG, JPG, GIF or WebP' });
  const chunks = []; let size = 0;
  try {
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 3 * 1024 * 1024) return res.status(413).json({ error: 'Image must be smaller than 3 MB' });
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    const signature = mime === 'image/png' ? bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
      : mime === 'image/jpeg' ? bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
      : mime === 'image/gif' ? /^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())
      : bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP';
    if (!size || !signature) return res.status(415).json({ error: 'The file is not a supported image' });
    const body = new FormData();
    body.append('network', 'public');
    body.append('file', new Blob([bytes], { type: mime }), `token.${extensions[mime]}`);
    const upstream = await fetch('https://uploads.pinata.cloud/v3/files', {
      method: 'POST', headers: { Authorization: `Bearer ${process.env.PINATA_JWT}` }, body,
      signal: AbortSignal.timeout(25000),
    });
    if (!upstream.ok) return res.status(502).json({ error: 'Image storage rejected the upload. Please try again or check storage configuration.' });
    const data = await upstream.json();
    if (!data.data?.cid || !/^[a-zA-Z0-9]+$/.test(data.data.cid)) throw new Error('Invalid CID');
    return res.status(200).json({ url: `ipfs://${data.data.cid}` });
  } catch { return res.status(502).json({ error: 'Image upload failed. Please try again.' }); }
}
