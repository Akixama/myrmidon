# Image uploads on Vercel

Deploy with `web` as the Vercel root directory. Set `PINATA_JWT` as a server environment variable with public-file upload permission, then redeploy. Never set `VITE_PINATA_JWT`: Vite exposes those values in the browser bundle. If that value was previously deployed, revoke it and create a replacement.

The website accepts a file picker, drag/drop and clipboard image paste. `/api/upload-image` checks type, file signature and a 3 MB limit, then publishes the image to IPFS using Pinata. The resulting public URI becomes the token image. A plain Vite development server does not run Vercel functions; use Vercel's development environment for uploads.

Before public deployment, configure a Vercel Firewall rate limit for POST `/api/upload-image` to bound storage usage. This endpoint supports anonymous visitors and is not an authenticated user quota. Same-origin validation is not a substitute for rate limits.

Pinata API reference: https://docs.pinata.cloud/api-reference/endpoint/upload-a-file
