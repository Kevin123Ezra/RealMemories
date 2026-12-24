import 'dotenv/config';
import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { Readable } from 'stream';
import multer from 'multer';
import { get, put } from '@vercel/blob';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import { login as authLogin, userFromAuthHeader, register as authRegister, defaultUsers, type StoredUser, type AuthUser } from './auth';
import { isMediaPathname, isValidMoment } from './src/validation';
import {
  MAX_CHUNKS,
  applyLike,
  createChatMessage,
  createMoment,
  deleteChatMessage,
  deleteMomentError,
  editChatMessage,
  isMediaType,
  isValidUploadId,
  markSeen,
} from './rules';

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const io = new Server(httpServer, {
    cors: {
      origin: "*",
      methods: ["GET", "POST"]
    }
  });

  const PORT = Number(process.env.PORT) || 3000;
  const DATA_FILE = path.join(process.cwd(), 'moments.json');
  const CHAT_FILE = path.join(process.cwd(), 'chat-messages.json');
  const USERS_FILE = path.join(process.cwd(), 'users.json');

  const readUsers = (): StoredUser[] => {
    const users = readJsonArray(USERS_FILE);
    if (users.length > 0) return users as StoredUser[];
    const seeded = defaultUsers();
    fs.writeFileSync(USERS_FILE, JSON.stringify(seeded, null, 2));
    return seeded;
  };
  const writeUsers = (users: StoredUser[]) => {
    fs.writeFileSync(USERS_FILE, JSON.stringify(users, null, 2));
  };
  const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
  const BLOB_ACCESS_MODE = process.env.BLOB_ACCESS === 'private' ? 'private' : 'public';

  const R2_ENDPOINT = (process.env.R2_ENDPOINT || '').replace(/\/$/, '');
  const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || '';
  const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || '';
  const R2_BUCKET = process.env.R2_BUCKET_NAME || '';
  const R2_PUBLIC_URL = (process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');
  const hasR2 = Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);
  const r2Client = hasR2
    ? new S3Client({ region: 'auto', endpoint: R2_ENDPOINT, credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY } })
    : null;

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

  // A missing or empty file is an empty list. A damaged one throws, so it is never overwritten.
  const readJsonArray = (filePath: string): any[] => {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, 'utf-8').trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error(`${path.basename(filePath)} does not contain a list.`);
    return parsed;
  };

  const writeJsonArray = (filePath: string, items: any[]) => {
    fs.writeFileSync(filePath, JSON.stringify(items, null, 2));
  };

  const markChatSeen = (userName: string, lastSeenMessageId: string) => {
    const messages = readJsonArray(CHAT_FILE);
    const { found, changed } = markSeen(messages, userName, lastSeenMessageId);
    if (changed) writeJsonArray(CHAT_FILE, messages);
    return found;
  };

  // Ensure uploads directory exists
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR);
  }

  // Use memory storage so files can be forwarded to Vercel Blob.
  const upload = multer({ storage: multer.memoryStorage() });

  app.use(express.json());
  app.use('/uploads', express.static(UPLOADS_DIR));

  // Everything except signing in and the media proxies needs a valid token.
  // Browsers cannot send a token from <img> and <video>, so the proxies stay open.
  app.use('/api', (req, res, next) => {
    const user = userFromAuthHeader(req.header('authorization'));
    if (!user && !req.path.startsWith('/auth/') && req.path !== '/blob' && req.path !== '/r2') {
      return res.status(401).json({ error: 'Not authenticated.' });
    }
    res.locals.user = user;
    next();
  });
  const currentUser = (res: express.Response) => res.locals.user as AuthUser;

  // Auth: login
  app.post('/api/auth/login', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const users = readUsers();
    const result = authLogin(users, username, password);
    if (!result) {
      return res.status(401).json({ error: 'Invalid username or password.' });
    }
    return res.json({ token: result.token, user: result.user });
  });

  // Auth: register
  app.post('/api/auth/register', (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const users = readUsers();
    const result = authRegister(users, username, password);
    if (!result.ok) {
      return res.status(400).json({ error: (result as any).error });
    }
    writeUsers(result.users);
    return res.json({ token: result.token, user: result.user });
  });

  // Auth: current user from token
  app.get('/api/auth/me', (req, res) => {
    const user = userFromAuthHeader(req.header('authorization'));
    if (!user) {
      return res.status(401).json({ error: 'Not authenticated.' });
    }
    return res.json({ user });
  });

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
    if (!isMediaPathname(pathname)) {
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

  // Proxy R2 objects through the backend so feed media keeps working without presigned URLs.
  const handleR2 = async (req: any, res: any) => {
    if (!r2Client) {
      return res.status(400).json({ error: 'R2 is not configured.' });
    }

    const objectKey = typeof req.query?.pathname === 'string'
      ? req.query.pathname
      : (typeof req.query?.key === 'string' ? req.query.key : (typeof req.query?.path === 'string' ? req.query.path : ''));

    if (!objectKey) {
      return res.status(400).json({ error: 'Missing pathname query.' });
    }
    if (!isMediaPathname(objectKey)) {
      return res.status(400).json({ error: 'Invalid object key.' });
    }

    const isHead = req.method === 'HEAD';
    try {
      if (isHead) {
        const meta = await r2Client.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: objectKey }));
        res.status(200);
        res.setHeader('Content-Type', meta.ContentType || 'application/octet-stream');
        if (meta.ContentLength != null) res.setHeader('Content-Length', String(meta.ContentLength));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        if (meta.ETag) res.setHeader('ETag', meta.ETag);
        if (meta.LastModified) res.setHeader('Last-Modified', new Date(meta.LastModified).toUTCString());
        return res.end();
      }

      const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
      const object = await r2Client.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: objectKey, Range: rangeHeader }));

      const status = (object as any)?.$metadata?.httpStatusCode || (rangeHeader ? 206 : 200);
      res.status(status);
      res.setHeader('Content-Type', (object as any).ContentType || 'application/octet-stream');
      if ((object as any).ContentLength != null) res.setHeader('Content-Length', String((object as any).ContentLength));
      if ((object as any).ContentRange) res.setHeader('Content-Range', (object as any).ContentRange);
      res.setHeader('Accept-Ranges', (object as any).AcceptRanges || 'bytes');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if ((object as any).ETag) res.setHeader('ETag', (object as any).ETag);
      if ((object as any).LastModified) res.setHeader('Last-Modified', new Date((object as any).LastModified).toUTCString());

      if (status === 304) return res.end();
      const body = (object as any).Body;
      if (!body) return res.end();
      if (typeof body.pipe === 'function') {
        body.pipe(res);
      } else {
        Readable.fromWeb(body as any).pipe(res);
      }
    } catch (error: any) {
      console.error('Failed to stream R2 object:', error);
      if (error?.name === 'NotFound' || error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404) {
        return res.status(404).send('Not found');
      }
      return res.status(500).json({ error: 'Failed to load R2 object.' });
    }
  };

  app.get('/api/r2', handleR2);
  app.head('/api/r2', handleR2);

  // Persistence: Load Moments
  app.get('/api/moments', (req, res) => {
    res.json(readJsonArray(DATA_FILE));
  });

  // Store a file in R2 or Vercel Blob, or on disk when neither is configured.
  const storeMedia = async (buffer: Buffer, originalName: string, mimeType: string, folder: string) => {
    const fileExtension = path.extname(originalName);
    const safeBaseName = path
      .basename(originalName, fileExtension)
      .replace(/[^a-zA-Z0-9-_]/g, '-')
      .slice(0, 60);
    const objectPath = `${folder}/${Date.now()}-${safeBaseName || 'upload'}${fileExtension}`;

    try {
      if (r2Client) {
        await r2Client.send(new PutObjectCommand({
          Bucket: R2_BUCKET,
          Key: objectPath,
          Body: buffer,
          ContentType: mimeType,
        }));
        const url = R2_PUBLIC_URL
          ? `${R2_PUBLIC_URL}/${objectPath}`
          : `/api/r2?pathname=${encodeURIComponent(objectPath)}`;
        return { url, provider: 'r2', path: objectPath, bucket: R2_BUCKET };
      }

      const blob = await put(objectPath, buffer, {
        access: BLOB_ACCESS_MODE,
        token: process.env.BLOB_READ_WRITE_TOKEN,
        contentType: mimeType,
      });
      const url = BLOB_ACCESS_MODE === 'private'
        ? `/api/blob?pathname=${encodeURIComponent(toBlobPathname(blob.url))}`
        : blob.url;
      return { url, blobUrl: blob.url, provider: 'blob' };
    } catch (cloudError) {
      if (process.env.NODE_ENV === 'production') throw cloudError;
      // Local fallback keeps development working without storage credentials.
      if (r2Client || process.env.BLOB_READ_WRITE_TOKEN) {
        console.error('Cloud upload failed, saving to the local uploads folder instead:', cloudError);
      }
      const localFileName = `${Date.now()}-${Math.round(Math.random() * 1e9)}${fileExtension}`;
      fs.writeFileSync(path.join(UPLOADS_DIR, localFileName), buffer);
      return { url: `/uploads/${localFileName}`, provider: 'local' };
    }
  };

  const mediaFolder = (value: unknown) => (value === 'chat' ? 'chat' : 'moments');

  // Handle Video/Image Upload
  app.post('/api/upload', upload.single('file'), async (req, res, next) => {
    if (!req.file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }
    if (!isMediaType(req.file.mimetype)) {
      return res.status(400).json({ error: 'Only images and videos can be uploaded.' });
    }
    try {
      return res.json(await storeMedia(req.file.buffer, req.file.originalname, req.file.mimetype, mediaFolder(req.body?.folder)));
    } catch (error) {
      return next(error);
    }
  });

  // Chunked uploads for larger files. Chunks wait in the temp folder until the upload completes.
  const chunkDir = (uploadId: string) => path.join(os.tmpdir(), 'real-moments-chunks', uploadId);

  app.post('/api/upload/chunk', upload.single('file'), (req, res) => {
    const uploadId = String(req.body?.uploadId || '');
    const chunkIndex = Number(req.body?.chunkIndex);
    const totalChunks = Number(req.body?.totalChunks);
    if (!req.file) return res.status(400).json({ error: 'No chunk uploaded' });
    if (!isValidUploadId(uploadId) || !Number.isInteger(chunkIndex) || !Number.isInteger(totalChunks)
      || chunkIndex < 0 || totalChunks > MAX_CHUNKS || chunkIndex >= totalChunks) {
      return res.status(400).json({ error: 'Invalid chunk upload metadata.' });
    }
    fs.mkdirSync(chunkDir(uploadId), { recursive: true });
    fs.writeFileSync(path.join(chunkDir(uploadId), String(chunkIndex)), req.file.buffer);
    return res.json({ success: true, chunkIndex, totalChunks });
  });

  app.post('/api/upload/complete', async (req, res, next) => {
    const uploadId = String(req.body?.uploadId || '');
    const totalChunks = Number(req.body?.totalChunks);
    const mimeType = String(req.body?.mimeType || '');
    if (!isValidUploadId(uploadId) || !Number.isInteger(totalChunks) || totalChunks <= 0 || totalChunks > MAX_CHUNKS) {
      return res.status(400).json({ error: 'Invalid upload completion payload.' });
    }
    if (!isMediaType(mimeType)) {
      return res.status(400).json({ error: 'Only images and videos can be uploaded.' });
    }
    try {
      const chunkPaths = Array.from({ length: totalChunks }, (_, i) => path.join(chunkDir(uploadId), String(i)));
      const missing = chunkPaths.findIndex((chunkPath) => !fs.existsSync(chunkPath));
      if (missing >= 0) {
        return res.status(400).json({ error: `Missing chunk ${missing + 1} of ${totalChunks}.` });
      }
      const buffer = Buffer.concat(chunkPaths.map((chunkPath) => fs.readFileSync(chunkPath)));
      const stored = await storeMedia(buffer, String(req.body?.originalName || 'upload.bin'), mimeType, mediaFolder(req.body?.folder));
      fs.rmSync(chunkDir(uploadId), { recursive: true, force: true });
      return res.json(stored);
    } catch (error) {
      return next(error);
    }
  });

  app.get('/api/storage/usage', async (req, res, next) => {
    try {
      let usedBytes = 0;
      if (r2Client) {
        let continuationToken: string | undefined;
        do {
          const page: any = await r2Client.send(new ListObjectsV2Command({ Bucket: R2_BUCKET, ContinuationToken: continuationToken }));
          for (const item of page.Contents || []) usedBytes += Number(item.Size) || 0;
          continuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
        } while (continuationToken);
        const quotaBytes = Math.max(usedBytes, Number(process.env.R2_STORAGE_QUOTA_BYTES) || 10 * 1024 ** 3);
        return res.json({ provider: 'r2', usedBytes, quotaBytes, remainingBytes: quotaBytes - usedBytes });
      }

      for (const name of fs.readdirSync(UPLOADS_DIR)) usedBytes += fs.statSync(path.join(UPLOADS_DIR, name)).size;
      const disk = fs.statfsSync(UPLOADS_DIR);
      const remainingBytes = disk.bavail * disk.bsize;
      return res.json({ provider: 'local', usedBytes, quotaBytes: usedBytes + remainingBytes, remainingBytes });
    } catch (error) {
      return next(error);
    }
  });

  // Save a single moment (newest first)
  app.post('/api/moments', (req, res) => {
    const moment = createMoment(req.body, currentUser(res));
    if (!isValidMoment(moment)) return res.status(400).json({ error: 'Invalid moment.' });
    writeJsonArray(DATA_FILE, [moment, ...readJsonArray(DATA_FILE)]);
    return res.json({ success: true });
  });

  // Load persisted chat messages
  app.get('/api/chat/messages', (req, res) => {
    res.json(readJsonArray(CHAT_FILE));
  });

  app.post('/api/chat/messages', (req, res) => {
    const message = createChatMessage(req.body, currentUser(res));
    if (!message.id) return res.status(400).json({ error: 'A message needs an id.' });
    writeJsonArray(CHAT_FILE, [...readJsonArray(CHAT_FILE), message]);
    return res.json({ success: true });
  });

  app.post('/api/chat/seen', (req, res) => {
    const found = markChatSeen(currentUser(res).name, String(req.body?.lastSeenMessageId || ''));
    res.json({ success: true, found });
  });

  // Edit or delete a chat message
  const changeMessage = (res: express.Response, id: string, change: (message: any) => ReturnType<typeof editChatMessage>) => {
    const messages = readJsonArray(CHAT_FILE);
    const index = messages.findIndex((m: any) => m.id === id);
    const result = change(messages[index]);
    if (result.error) return res.status(result.status || 400).json({ error: result.error });
    messages[index] = result.message;
    writeJsonArray(CHAT_FILE, messages);
    return res.json({ success: true, message: result.message });
  };

  app.put('/api/chat/messages/:id', (req, res) => {
    changeMessage(res, req.params.id, (message) => editChatMessage(message, currentUser(res).name, req.body?.text));
  });

  app.delete('/api/chat/messages/:id', (req, res) => {
    changeMessage(res, req.params.id, (message) => deleteChatMessage(message, currentUser(res).name));
  });

  // Like or unlike a moment
  app.post('/api/moments/:id/like', (req, res) => {
    const moments = readJsonArray(DATA_FILE);
    const index = moments.findIndex((m: any) => m.id === req.params.id);
    if (index < 0) return res.status(404).json({ error: 'Moment not found' });
    moments[index] = applyLike(moments[index], currentUser(res).name, !!req.body?.liked);
    writeJsonArray(DATA_FILE, moments);
    return res.json({ success: true, likes: moments[index].likes, likedBy: moments[index].likedBy });
  });

  // Delete a moment
  app.delete('/api/moments/:id', (req, res) => {
    const moments = readJsonArray(DATA_FILE);
    const moment = moments.find((m: any) => m.id === req.params.id);
    if (!moment) return res.status(404).json({ error: 'Moment not found' });
    const error = deleteMomentError(moment, currentUser(res).name);
    if (error) return res.status(403).json({ error });

    writeJsonArray(DATA_FILE, moments.filter((m: any) => m.id !== moment.id));

    // Delete only local uploaded files. Cloud deletion can be added later if needed.
    if (typeof moment.url === 'string' && moment.url.startsWith('/uploads/')) {
      try {
        fs.rmSync(path.join(UPLOADS_DIR, path.basename(moment.url)), { force: true });
      } catch (err) {
        console.error(`Failed to delete file for moment ${moment.id}:`, err);
      }
    }
    return res.json({ success: true });
  });

  // Unknown API routes and errors answer in JSON instead of falling through to the web page.
  app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not Found' });
  });

  app.use('/api', (error: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (res.headersSent) return next(error);
    const status = Number(error?.status) || 500;
    if (status >= 500) console.error('API error:', error);
    return res.status(status).json({ error: error?.message || 'Internal Server Error' });
  });

  // Real-time Chat
  io.use((socket, next) => {
    const user = userFromAuthHeader(`Bearer ${socket.handshake.auth?.token || ''}`);
    if (!user) return next(new Error('Not authenticated.'));
    socket.data.user = user;
    return next();
  });

  io.on('connection', (socket) => {
    console.log('User connected:', socket.id);

    socket.on('send_message', (message) => {
      const enrichedMessage = createChatMessage(message, socket.data.user);
      if (!enrichedMessage.id) return;
      writeJsonArray(CHAT_FILE, [...readJsonArray(CHAT_FILE), enrichedMessage]);
      // Broadcast to everyone else
      socket.broadcast.emit('receive_message', enrichedMessage);
    });

    socket.on('chat_seen', ({ lastSeenMessageId }) => {
      if (!lastSeenMessageId) return;
      const userName = socket.data.user.name;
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
