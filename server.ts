import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import fs from 'fs';
import { Readable } from 'stream';
import multer from 'multer';
import { get, put } from '@vercel/blob';

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });

  const PORT = 3000;
  const DATA_FILE = path.join(process.cwd(), 'moments.json');
  const CHAT_FILE = path.join(process.cwd(), 'chat-messages.json');
  const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
  const BLOB_ACCESS_MODE = process.env.BLOB_ACCESS === 'private' ? 'private' : 'public';

  const isPrivateBlobUrl = (value: string) => {
    try {
      const parsed = new URL(value);
      return parsed.hostname.endsWith('.private.blob.vercel-storage.com');
    } catch {
      return false;
    }
  };

  const toBlobPathname = (value: string) => {
    try {
      const parsed = new URL(value);
      return parsed.pathname.replace(/^\/+/, '');
    } catch {
      return '';
    }
  };

  const readJsonArray = (filePath: string) => {
    try {
      if (!fs.existsSync(filePath)) return [];
      const raw = fs.readFileSync(filePath, 'utf-8').trim();
      if (!raw) return [];
      return JSON.parse(raw);
    } catch {
      return [];
    }
  };

  const appendJsonItem = (filePath: string, item: any) => {
    const arr = readJsonArray(filePath);
    arr.push(item);
    fs.writeFileSync(filePath, JSON.stringify(arr, null, 2));
  };

  const markChatSeen = (userName: string, lastSeenMessageId: string) => {
    const arr = readJsonArray(CHAT_FILE);
    const idx = arr.findIndex((m: any) => m.id === lastSeenMessageId);
    if (idx < 0) return;

    let changed = false;
    for (let i = 0; i <= idx; i += 1) {
      const message = arr[i];
      if (!message || message.userName === userName) continue;

      const seenBy = Array.isArray(message.seenBy) ? message.seenBy : [];
      if (!seenBy.includes(userName)) {
        message.seenBy = [...seenBy, userName];
        changed = true;
      }
    }

    if (changed) {
      fs.writeFileSync(CHAT_FILE, JSON.stringify(arr, null, 2));
    }
  };

  // Ensure uploads directory exists
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR);
  }

  // Use memory storage so files can be forwarded to Vercel Blob.
  const upload = multer({ storage: multer.memoryStorage() });

  app.use(express.json());
  app.use('/uploads', express.static(UPLOADS_DIR));

  // Proxy private blobs through the backend so browser media elements can load them.
  app.get('/api/blob', async (req, res) => {
    if (BLOB_ACCESS_MODE !== 'private') {
      return res.status(400).json({ error: 'Blob proxy is only needed for private blob mode.' });
    }

    const pathnameQuery = typeof req.query.pathname === 'string' ? req.query.pathname : '';
    const urlQuery = typeof req.query.url === 'string' ? req.query.url : '';

    if (!pathnameQuery && !urlQuery) {
      return res.status(400).json({ error: 'Missing pathname or url query.' });
    }

    if (urlQuery && !isPrivateBlobUrl(urlQuery)) {
      return res.status(400).json({ error: 'Only private Vercel Blob URLs are allowed.' });
    }

    const pathname = pathnameQuery || toBlobPathname(urlQuery);
    if (!pathname) {
      return res.status(400).json({ error: 'Invalid blob pathname.' });
    }

    try {
      const result = await get(pathname, {
        access: 'private',
        token: process.env.BLOB_READ_WRITE_TOKEN,
        ifNoneMatch: typeof req.headers['if-none-match'] === 'string' ? req.headers['if-none-match'] : undefined,
      });

      if (!result) {
        return res.status(404).send('Not found');
      }

      if (result.statusCode === 304) {
        res.setHeader('ETag', result.blob.etag);
        res.setHeader('Cache-Control', 'private, no-cache');
        return res.status(304).end();
      }

      if (result.statusCode !== 200 || !result.stream) {
        return res.status(404).send('Not found');
      }

      res.setHeader('Content-Type', result.blob.contentType || 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', result.blob.etag);

      const streamMaybeWeb = result.stream as unknown;
      if (streamMaybeWeb && typeof (streamMaybeWeb as NodeJS.ReadableStream).pipe === 'function') {
        (streamMaybeWeb as NodeJS.ReadableStream).pipe(res);
        return;
      }

      Readable.fromWeb(result.stream as any).pipe(res);
    } catch (error) {
      console.error('Failed to stream private blob:', error);
      return res.status(500).json({ error: 'Failed to load private blob.' });
    }
  });

  // Persistence: Load Moments
  app.get('/api/moments', (req, res) => {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const data = fs.readFileSync(DATA_FILE, 'utf-8');
        if (!data.trim()) {
          return res.json([]);
        }
        res.json(JSON.parse(data));
      } else {
        res.json([]);
      }
    } catch (error) {
      console.error('Error loading moments:', error);
      res.json([]); // Return empty array on error instead of crashing or returning HTML
    }
  });

  // Handle Video/Image Upload
  app.post('/api/upload', upload.single('file'), async (req, res) => {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const fileExtension = path.extname(req.file.originalname);
    const safeBaseName = path
      .basename(req.file.originalname, fileExtension)
      .replace(/[^a-zA-Z0-9-_]/g, '-')
      .slice(0, 60);
    const blobFileName = `moments/${Date.now()}-${safeBaseName || 'upload'}${fileExtension}`;

    try {
      const blob = await put(blobFileName, req.file.buffer, {
        access: BLOB_ACCESS_MODE,
        token: process.env.BLOB_READ_WRITE_TOKEN,
        contentType: req.file.mimetype,
      });

      const mediaUrl = BLOB_ACCESS_MODE === 'private'
        ? `/api/blob?pathname=${encodeURIComponent(toBlobPathname(blob.url))}`
        : blob.url;

      return res.json({ url: mediaUrl, blobUrl: blob.url });
    } catch (blobError) {
      // Local fallback keeps local development working when Blob token is not configured.
      if (process.env.NODE_ENV === 'production') {
        console.error('Vercel Blob upload failed:', blobError);
        return res.status(500).json({ error: 'Upload storage is not configured correctly.' });
      }

      try {
        const localFileName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${fileExtension}`;
        const localPath = path.join(UPLOADS_DIR, localFileName);
        fs.writeFileSync(localPath, req.file.buffer);
        return res.json({ url: `/uploads/${localFileName}` });
      } catch (localError) {
        console.error('Local upload fallback failed:', localError);
        return res.status(500).json({ error: 'Upload failed.' });
      }
    }
  });

  // Save a single moment (Append)
  app.post('/api/moments', (req, res) => {
    const newMoment = req.body;
    let moments = [];
    if (fs.existsSync(DATA_FILE)) {
      moments = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
    }
    moments = [newMoment, ...moments];
    fs.writeFileSync(DATA_FILE, JSON.stringify(moments, null, 2));
    res.json({ success: true });
  });

  // Load persisted chat messages
  app.get('/api/chat/messages', (req, res) => {
    res.json(readJsonArray(CHAT_FILE));
  });

  // Update likes for a moment
  app.post('/api/moments/:id/like', (req, res) => {
    const { id } = req.params;
    const { liked } = req.body;
    
    if (fs.existsSync(DATA_FILE)) {
      let moments = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
      moments = moments.map((m: any) => {
        if (m.id === id) {
          return {
            ...m,
            likes: liked ? m.likes + 1 : Math.max(0, m.likes - 1),
            isLiked: liked // Note: this is per-user in a real app, but global for this demo
          };
        }
        return m;
      });
      fs.writeFileSync(DATA_FILE, JSON.stringify(moments, null, 2));
      res.json({ success: true });
    } else {
      res.status(404).json({ error: 'Not found' });
    }
  });

  // Delete a moment
  app.delete('/api/moments/:id', (req, res) => {
    const { id } = req.params;
    const requestingUser = (req.header('x-user-name') || '').toLowerCase().trim();
    console.log(`Attempting to delete moment: ${id}`);
    
    if (fs.existsSync(DATA_FILE)) {
      let moments = JSON.parse(fs.readFileSync(DATA_FILE, 'utf-8'));
      const momentToDelete = moments.find((m: any) => m.id === id);
      
      if (momentToDelete) {
        const ownerName = (momentToDelete.user?.name || '').toLowerCase().trim();
        if (!requestingUser || requestingUser !== ownerName) {
          return res.status(403).json({ error: 'You can only delete your own moments.' });
        }

        const createdAtMs = new Date(momentToDelete.createdAt).getTime();
        const maxDeleteAgeMs = 3 * 24 * 60 * 60 * 1000;
        if (!Number.isNaN(createdAtMs) && Date.now() - createdAtMs > maxDeleteAgeMs) {
          return res.status(403).json({ error: 'Moments older than 3 days cannot be deleted.' });
        }

        // Delete only local uploaded files. Blob deletion can be added later if needed.
        if (typeof momentToDelete.url === 'string' && momentToDelete.url.startsWith('/uploads/')) {
          const relativePath = momentToDelete.url.startsWith('/')
            ? momentToDelete.url.slice(1)
            : momentToDelete.url;
          const filePath = path.join(process.cwd(), relativePath);
          console.log(`Deleting file at: ${filePath}`);

          if (fs.existsSync(filePath)) {
            try {
              fs.unlinkSync(filePath);
            } catch (err) {
              console.error(`Failed to delete file: ${filePath}`, err);
            }
          }
        }
        
        moments = moments.filter((m: any) => m.id !== id);
        fs.writeFileSync(DATA_FILE, JSON.stringify(moments, null, 2));
        console.log(`Moment ${id} deleted successfully`);
        res.json({ success: true });
      } else {
        console.warn(`Moment ${id} not found in database`);
        res.status(404).json({ error: 'Moment not found' });
      }
    } else {
      console.error('Data file not found');
      res.status(404).json({ error: 'Data file not found' });
    }
  });

  // Real-time Chat
  io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('send_message', (message) => {
      const enrichedMessage = {
        ...message,
        seenBy: Array.isArray(message.seenBy)
          ? message.seenBy
          : (message.userName ? [message.userName] : []),
      };

      appendJsonItem(CHAT_FILE, enrichedMessage);
      // Broadcast to everyone else
      socket.broadcast.emit('receive_message', enrichedMessage);
    });

    socket.on('chat_seen', ({ userName, lastSeenMessageId }) => {
      if (!userName || !lastSeenMessageId) return;
      markChatSeen(userName, lastSeenMessageId);
      socket.broadcast.emit('chat_seen_update', { userName, lastSeenMessageId });
    });

    socket.on('disconnect', () => {
      console.log('User disconnected');
    });
  });

  // Vite integration
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(process.cwd(), 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(process.cwd(), 'dist/index.html'));
    });
  }

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running at http://localhost:${PORT}`);
  });
}

startServer();
