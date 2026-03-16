# Real Memories

A private, vertical-scroll media sharing app for capturing and reliving real moments — restaurant visits, beach trips, city walks, and everything in between.

Built with React, TypeScript, Node.js, and Socket.IO. Deployable on Vercel with cloud media storage via Vercel Blob.

---

## Features

- **Vertical feed** — TikTok-style full-screen scroll through photo and video moments
- **Upload moments** — single or bulk upload with custom date, location, and caption
- **Gallery view** — browse all moments filtered by type (photo/video) and sorted by date or location
- **Real-time chat** — persistent group chat with media sharing, read receipts, and unseen message count
- **Profile panel** — custom display name, uploadable avatar, and moment stats
- **Upload notifications** — subscribe to get notified when others post new moments
- **Delete control** — only the uploader can delete their own content, and only within 3 days
- **Video playback** — click anywhere to play/pause; auto-pauses after 5 seconds when the tab loses focus
- **Vercel Blob storage** — uploaded media is stored in Vercel's CDN for production use

---

## Tech Stack

| Layer | Tech |
|---|---|
| Frontend | React 19, TypeScript, Vite, Tailwind CSS, Framer Motion |
| Backend | Node.js, Express, Socket.IO |
| Storage | Vercel Blob (production), local `uploads/` (dev) |
| Realtime | Socket.IO (WebSockets) |
| Icons | Lucide React |

---

## Getting Started

**Prerequisites:** Node.js 18+

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Set up environment variables**

   Create a `.env.local` file in the root:
   ```env
   BLOB_READ_WRITE_TOKEN=vercel_blob_rw_...
   ```
   > Get your token from [Vercel Dashboard](https://vercel.com) → Storage → Blob → your store → `.env.local` button.
   > In local dev without a token, uploaded files are saved to the `uploads/` folder instead.

3. **Run the dev server**
   ```bash
   npm run dev
   ```
   The app runs at `http://localhost:3000` (or whichever port Express binds to).

---

## Project Structure

```
├── server.ts           # Express + Socket.IO backend
├── src/
│   ├── App.tsx         # Root component — all views, state, upload/gallery logic
│   ├── main.tsx        # React entry point
│   ├── types.ts        # Shared TypeScript interfaces
│   ├── constants.ts    # App-wide constants
│   ├── index.css       # Global styles
│   └── components/
│       ├── Chat.tsx        # Real-time group chat with read receipts
│       ├── LoginPage.tsx   # Name entry screen
│       └── MomentCard.tsx  # Feed card with video controls and delete
├── index.html
├── vite.config.ts
├── tsconfig.json
└── package.json
```

---

## Deployment (Vercel)

1. Push this repo to GitHub.
2. Import into [Vercel](https://vercel.com/new).
3. Add `BLOB_READ_WRITE_TOKEN` in **Project Settings → Environment Variables**.
4. Deploy.

> **Note:** Vercel's serverless runtime does not support persistent WebSocket connections. For production real-time chat, replace Socket.IO with a managed service like [Ably](https://ably.com), [Pusher](https://pusher.com), or [Supabase Realtime](https://supabase.com/realtime).

---

## Scripts

| Command | Description |
|---|---|
| `npm run dev` | Start the Express + Vite dev server |
| `npm run build` | Build the frontend for production |
| `npm run preview` | Preview the production build |
| `npm run lint` | TypeScript type-check |
