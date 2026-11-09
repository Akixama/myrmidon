# Image uploads on Vercel

Deploy with `web` as the Vercel root directory. Connect a public Vercel Blob store to the project, with a server-only `BLOB_READ_WRITE_TOKEN`, then redeploy. Never set `VITE_BLOB_READ_WRITE_TOKEN`: Vite exposes those values in the browser bundle.

The website accepts a file picker, drag/drop and clipboard image paste. `/api/upload-image` checks type, file signature and a 3 MB limit, then publishes the image to Vercel Blob. The resulting public HTTPS URL becomes the token image. A plain Vite development server does not run Vercel functions; use Vercel's development environment for uploads.

Before public deployment, configure a Vercel Firewall rate limit for POST `/api/upload-image` to bound storage usage. This endpoint supports anonymous visitors and is not an authenticated user quota. Same-origin validation is not a substitute for rate limits.

Vercel Blob guide: https://vercel.com/docs/vercel-blob/server-upload
