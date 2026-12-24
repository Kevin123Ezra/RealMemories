# Real Moments

A private, vertical-scroll media sharing app for capturing and reliving real moments — restaurant visits, beach trips, city walks, and everything in between.

Built with React, TypeScript, Node.js, and Socket.IO. Deployable on Vercel with storage on Cloudflare R2.

A full technical handoff, including architecture, data flows, known gaps and suggested next steps, is in [project_handoff.md](project_handoff.md).

---

## Features

- **Vertical feed** — TikTok-style full-screen scroll through photo and video moments
- **Upload moments** — single or bulk upload with custom date, location, and caption
- **Gallery view** — browse all moments filtered by type (photo/video) and sorted by date or location
- **Private group chat** — persistent chat with text and media, replies, edit and delete, read receipts, and an unseen message count
- **Profile panel** — custom display name, uploadable avatar, and moment stats
- **Upload progress** — a progress bar for the whole batch, with a clear error message if a file fails
- **Delete control** — only the uploader can delete their own content, and only within 3 days
- **Video playback** — click anywhere to play/pause; hold to double the speed; `M` to mute; auto-pauses after 5 seconds when the tab loses focus
- **Private collection login** — two default accounts plus open registration (see Security notes)
- **Cloudflare R2 storage** — media, moments, chat and accounts are kept in one private R2 bucket in production

---

## Tech Stack

| Layer | Tech |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Motion |
| Backend | Node.js, Express 4, Socket.IO (dev only) |
| Storage | Cloudflare R2 (production), local files and `uploads/` (dev) |
| Realtime | Socket.IO (dev), 3 second polling (production) |
| Icons | Lucide React |

---

## Getting Started

**Prerequisites:** Node.js 18+

1. **Install dependencies**

   ```bash
   npm install
   ```

2. **Set up environment variables**

   Copy `.env.example` to `.env` in the root and fill it in:

   ```env
   AUTH_SECRET=
   SEED_PASSWORD_CORALGAMIN=
   SEED_PASSWORD_KEVNEZRA=
   R2_ACCESS_KEY_ID=
   R2_SECRET_ACCESS_KEY=
   R2_BUCKET_NAME=
   R2_ENDPOINT=
   ```

   > Create the bucket and an R2 API token with read and write access to it in the Cloudflare dashboard. `R2_ENDPOINT` looks like `https://<account-id>.r2.cloudflarestorage.com`.
   > **Keep the bucket private** (no public development URL or custom domain). It also holds the account, chat and moment files. The app serves media itself through `/api/r2`, which only allows uploads and supports video seeking.
   > In local dev without these, uploads are saved to the `uploads/` folder. Dev always keeps moments, chat and accounts in local files, never in the bucket.

3. **Run the dev server**

   ```bash
   npm run dev
   ```

   The app runs at `http://localhost:3000`. In dev, the server also starts Socket.IO, which is used for real-time chat and read receipts.

4. **Sign in**

   Use `coralgamin` or `kevnezra` with the passwords you set in `.env`. If you left them empty, the dev server creates random ones the first time you sign in and prints them in the terminal. You can also register a new account.

---

## Project Structure

```
├── api/[...route].ts    # Production API: all /api routes and the media proxy
├── server.ts            # Dev API + Socket.IO + static/Vite server (port 3000, or PORT)
├── auth.ts              # Passwords and signed tokens, used by both servers
├── rules.ts             # Like, delete and chat rules, used by both servers
├── storage.ts           # Reads and safely updates the JSON lists in R2 (production)
├── src/
│   ├── App.tsx             # Root component — feed, gallery, upload, profile, storage modals
│   ├── main.tsx            # React entry point
│   ├── types.ts            # Shared TypeScript interfaces
│   ├── constants.ts        # Sample moments (not used by the app)
│   ├── api.ts              # Authenticated API requests and expired-session handling
│   ├── image.ts            # Shrinks profile pictures
│   ├── validation.ts       # Checks shared by the app and both servers
│   ├── upload.ts           # Client upload helper (direct + chunked)
│   ├── index.css           # Global styles
│   └── components/
│       ├── Chat.tsx        # Chat panel: send, media, replies, edit, delete, receipts
│       ├── LoginPage.tsx   # Sign-in and registration form
│       └── MomentCard.tsx  # Feed card: playback, like, share, delete
├── index.html
├── vite.config.ts
├── tsconfig.json
├── vercel.json
├── package.json
└── uploads/             # Local dev uploads (gitignored)
```

---

## Deployment (Vercel)

1. Push this repo to GitHub.
2. Import into [Vercel](https://vercel.com/new).
3. Add `AUTH_SECRET`, `SEED_PASSWORD_CORALGAMIN`, `SEED_PASSWORD_KEVNEZRA`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` and `R2_ENDPOINT` in **Project Settings → Environment Variables**.
4. Check in Cloudflare that public access to the bucket is off.
5. Deploy.

> **Note:** Vercel's serverless runtime does not support persistent WebSocket connections. Socket.IO runs only with `npm run dev`. In production the chat polls every 3 seconds.

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the Express + Vite dev server on port 3000, with Socket.IO |
| `npm run build` | Build the frontend for production |
| `npm run preview` | Preview the production build (API and Socket.IO are not included, so `/api/*` will not work) |
| `npm run lint` | Type check only (`tsc --noEmit`), not a linter |
| `npm run clean` | Delete the `dist` folder |

---

## Data and storage

- **Moments** are stored in a JSON array. In dev the file is `moments.json`; in production it is `data/moments.json` in the R2 bucket.
- **Chat messages** are stored the same way (`chat-messages.json` or `data/chat-messages.json`).
- **Uploaded media** goes to the R2 bucket (`moments/...` and `chat/...` folders). Files over 3 MB are uploaded in chunks.
- **User preferences** (signed-in user, seen moment ids, last seen chat message, chat cache, avatar override) are stored in the browser's `localStorage`.

There is no database. Writes replace the whole array, so this is fine for a small group and not for many concurrent users.

---

## Chat, likes and deletes

- Chat updates arrive by polling every 3 seconds on Vercel. Socket.IO (true real-time) is only available in the dev server.
- Each user can like a moment once. Double-clicking a card likes it but never removes a like.
- Only the uploader can delete a moment, and only within 3 days of uploading. Deleting removes the entry but not the media file, so storage is not freed.
- Editing or deleting chat messages is only allowed for the message's author, taken from the signed token.

---

## Security notes

- Logins are checked by the server. The server issues a signed token after checking the password. The two default accounts, `coralgamin` and `kevnezra`, are created the first time the app runs with no stored users. Their passwords come from `SEED_PASSWORD_CORALGAMIN` and `SEED_PASSWORD_KEVNEZRA`; changing those later has no effect. In dev, a missing one is replaced by a random password printed in the terminal.
- In production, nobody can sign in or register until `AUTH_SECRET` is set.
- Every API route needs the signed token, except signing in, registering and the media proxy (`/api/r2`). Browsers cannot send a token from `<img>` and `<video>`, so anyone who has a media URL can open it.
- Ownership of moments and chat messages is checked with the signed token.
- Do not commit real tokens. The `.gitignore` already excludes `.env*` except `.env.example`.

---

## Troubleshooting

- **Uploads fail with a size error.** Single requests are capped at 3 MB. The app sends bigger files in chunks, up to 250 MB.
- **The Storage panel says "Unavailable".** The server could not read the R2 bucket. Check the `R2_` variables.
- **Video shows a blank poster.** Thumbnails are not generated yet, so the poster is empty.
- **Deleting a moment still uses space.** Media is not deleted. Clean it up manually in the R2 bucket.
- **Chat has a short delay on Vercel.** The app checks for messages every 3 seconds. Real-time needs Socket.IO in a long-running server or a realtime service.

---

## Known limitations

- No database. Each list is one JSON file, so every change rewrites the whole file. Simultaneous changes are detected and retried.
- Registration is open: anyone who can reach the site can create an account and see everything.
- No real-time chat in production. Socket.IO exists only in the dev server.
- No thumbnails. `thumbnailUrl` is always empty for uploads.
- There are no tests and no linter rules. `npm run lint` only checks types.
- Deleted moments keep their media in storage.