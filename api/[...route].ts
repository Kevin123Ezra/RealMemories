import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import multer from 'multer';
import { get, head, put } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { createClient } from '@supabase/supabase-js';

const upload = multer({ storage: multer.memoryStorage() });

const DATA_MOMENTS = 'data/moments.json';
const DATA_CHAT = 'data/chat-messages.json';
const UPLOADS_DIR = path.join(process.cwd(), 'uploads');
const BLOB_ACCESS = process.env.BLOB_ACCESS === 'private' ? 'private' : 'public';
const DIRECT_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 250 * 1024 * 1024;
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const SUPABASE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'media';
const SUPABASE_STORAGE_QUOTA_BYTES = Number(process.env.SUPABASE_STORAGE_QUOTA_BYTES || 1024 * 1024 * 1024);
const HAS_SUPABASE_STORAGE = !!SUPABASE_URL && !!SUPABASE_SERVICE_KEY;
const supabase = HAS_SUPABASE_STORAGE
  ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY, {
      auth: { persistSession: false, autoRefreshToken: false },
    })
  : null;

const json = (res: any, status: number, payload: any) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
};

const streamToString = async (streamInput: any): Promise<string> => {
  if (!streamInput) return '';

  if (typeof streamInput.pipe === 'function') {
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      streamInput.on('data', (chunk: Buffer | string) => {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      });
      streamInput.on('end', () => resolve());
      streamInput.on('error', reject);
    });
    return Buffer.concat(chunks).toString('utf-8');
  }

  const nodeReadable = Readable.fromWeb(streamInput as any);
  const chunks: Buffer[] = [];
  for await (const chunk of nodeReadable) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString('utf-8');
};

const readBlobJsonArray = async (pathname: string): Promise<any[]> => {
  try {
    const result = await get(pathname, {
      access: BLOB_ACCESS,
      token: process.env.BLOB_READ_WRITE_TOKEN,
    });

    if (!result || result.statusCode !== 200 || !result.stream) return [];

    const raw = (await streamToString(result.stream)).trim();
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

const writeBlobJsonArray = async (pathname: string, value: any[]) => {
  const payload = JSON.stringify(value, null, 2);
  await put(pathname, payload, {
    access: BLOB_ACCESS,
    token: process.env.BLOB_READ_WRITE_TOKEN,
    contentType: 'application/json',
    allowOverwrite: true,
    addRandomSuffix: false,
  });
};

const appendBlobJsonItem = async (pathname: string, item: any) => {
  const data = await readBlobJsonArray(pathname);
  data.push(item);
  await writeBlobJsonArray(pathname, data);
};

const markChatSeen = async (userName: string, lastSeenMessageId: string) => {
  const arr = await readBlobJsonArray(DATA_CHAT);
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
    await writeBlobJsonArray(DATA_CHAT, arr);
  }
};

const runUpload = (req: any, res: any) =>
  new Promise<void>((resolve, reject) => {
    upload.single('file')(req, res, (err: any) => {
      if (err) reject(err);
      else resolve();
    });
  });

const parseBody = async (req: any) => {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string' && req.body.trim()) return JSON.parse(req.body);

  const chunks: Buffer[] = [];
  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    });
    req.on('end', () => resolve());
    req.on('error', reject);
  });

  const raw = Buffer.concat(chunks).toString('utf-8').trim();
  return raw ? JSON.parse(raw) : {};
};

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

const sanitizeFolder = (value: unknown, fallback = 'moments') => {
  const requestedFolder = String(value || fallback).replace(/[^a-zA-Z0-9/_-]/g, '');
  return requestedFolder ? requestedFolder.replace(/^\/+|\/+$/g, '') : fallback;
};

const buildMediaObjectPath = (folder: string, originalName: string) => {
  const fileExtension = path.extname(originalName);
  const safeBaseName = path
    .basename(originalName, fileExtension)
    .replace(/[^a-zA-Z0-9-_]/g, '-')
    .slice(0, 60);

  return `${folder}/${Date.now()}-${safeBaseName || 'upload'}${fileExtension}`;
};

const chunkObjectPath = (uploadId: string, chunkIndex: number) => `_chunks/${uploadId}/${String(chunkIndex).padStart(6, '0')}.part`;

const getBucketUsageBytes = async () => {
  if (!supabase) {
    throw new Error('Supabase Storage is not configured.');
  }

  await ensureSupabaseBucket();

  const pendingFolders: string[] = [''];
  let usageBytes = 0;

  while (pendingFolders.length > 0) {
    const currentPrefix = pendingFolders.pop() || '';
    let offset = 0;
    const limit = 100;

    while (true) {
      const { data, error } = await supabase.storage.from(SUPABASE_BUCKET).list(currentPrefix, {
        limit,
        offset,
        sortBy: { column: 'name', order: 'asc' },
      });

      if (error) {
        throw new Error(`Failed to read bucket usage: ${error.message}`);
      }

      if (!data || data.length === 0) {
        break;
      }

      for (const item of data as any[]) {
        const size = Number(item?.metadata?.size);
        if (Number.isFinite(size)) {
          usageBytes += size;
          continue;
        }

        const folderName = String(item?.name || '').trim();
        if (!folderName) continue;
        pendingFolders.push(currentPrefix ? `${currentPrefix}/${folderName}` : folderName);
      }

      if (data.length < limit) {
        break;
      }

      offset += data.length;
    }
  }

  return usageBytes;
};

const ensureSupabaseBucket = async () => {
  if (!supabase) return;
  const { data: buckets } = await supabase.storage.listBuckets();
  const exists = buckets?.some((b) => b.name === SUPABASE_BUCKET);
  if (!exists) {
    const { error } = await supabase.storage.createBucket(SUPABASE_BUCKET, { public: true });
    if (error && error.message !== 'The resource already exists') {
      throw new Error(`Failed to create Supabase bucket: ${error.message}`);
    }
  }
};

const uploadToSupabase = async (objectPath: string, fileBuffer: Buffer, contentType: string) => {
  if (!supabase) {
    throw new Error('Supabase Storage is not configured.');
  }

  await ensureSupabaseBucket();

  const uploadResult = await supabase.storage
    .from(SUPABASE_BUCKET)
    .upload(objectPath, fileBuffer, {
      contentType,
      upsert: false,
    });

  if (uploadResult.error) {
    throw new Error(`Supabase upload failed: ${uploadResult.error.message}`);
  }

  const { data: publicUrlData } = supabase.storage.from(SUPABASE_BUCKET).getPublicUrl(objectPath);
  if (!publicUrlData?.publicUrl) {
    throw new Error('Supabase public URL generation failed. Ensure bucket is public.');
  }

  return {
    url: publicUrlData.publicUrl,
    provider: 'supabase',
    path: objectPath,
    bucket: SUPABASE_BUCKET,
  };
};

export default async function handler(req: any, res: any) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname.replace(/\/+$/, '');
  const method = (req.method || 'GET').toUpperCase();

  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }

  try {
    if (method === 'GET' && pathname === '/api/moments') {
      return json(res, 200, await readBlobJsonArray(DATA_MOMENTS));
    }

    if (method === 'POST' && pathname === '/api/moments') {
      const newMoment = await parseBody(req);
      const moments = await readBlobJsonArray(DATA_MOMENTS);
      await writeBlobJsonArray(DATA_MOMENTS, [newMoment, ...moments]);
      return json(res, 200, { success: true });
    }

    if (method === 'POST' && pathname === '/api/client-upload') {
      const body = await parseBody(req);
      const result = await handleUpload({
        token: process.env.BLOB_READ_WRITE_TOKEN,
        request: req,
        body,
        onBeforeGenerateToken: async () => ({
          allowedContentTypes: ['video/*', 'image/*'],
          maximumSizeInBytes: 1024 * 1024 * 1024,
        }),
        onUploadCompleted: async () => {
          // Upload completion webhook is optional for this app.
        },
      });

      return json(res, 200, result);
    }

    if (method === 'POST' && pathname === '/api/upload') {
      await runUpload(req, res);
      if (!req.file) return json(res, 400, { error: 'No file uploaded' });

      if (req.file.size > DIRECT_UPLOAD_MAX_BYTES) {
        return json(res, 413, {
          error: `Single-request uploads are limited to ${Math.round(DIRECT_UPLOAD_MAX_BYTES / (1024 * 1024))}MB. Use chunked upload.`,
        });
      }

      const folder = sanitizeFolder(req.body?.folder, 'moments');

      if (supabase) {
        const objectPath = buildMediaObjectPath(folder, req.file.originalname);
        return json(res, 200, await uploadToSupabase(
          objectPath,
          req.file.buffer,
          req.file.mimetype || 'application/octet-stream',
        ));
      }

      const blobFileName = buildMediaObjectPath(folder, req.file.originalname);
      const blob = await put(blobFileName, req.file.buffer, {
        access: BLOB_ACCESS,
        token: process.env.BLOB_READ_WRITE_TOKEN,
        contentType: req.file.mimetype,
      });

      const mediaUrl = BLOB_ACCESS === 'private'
        ? `/api/blob?pathname=${encodeURIComponent(toBlobPathname(blob.url))}`
        : blob.url;

      return json(res, 200, { url: mediaUrl, blobUrl: blob.url, provider: 'blob' });
    }

    if (method === 'POST' && pathname === '/api/upload/chunk') {
      if (!supabase) {
        return json(res, 400, { error: 'Chunked uploads require Supabase Storage configuration.' });
      }

      await runUpload(req, res);
      if (!req.file) return json(res, 400, { error: 'No chunk uploaded' });

      const uploadId = String(req.body?.uploadId || '').trim();
      const chunkIndex = Number(req.body?.chunkIndex);
      const totalChunks = Number(req.body?.totalChunks);
      const totalSize = Number(req.body?.totalSize);

      if (!uploadId || Number.isNaN(chunkIndex) || Number.isNaN(totalChunks) || chunkIndex < 0 || totalChunks <= 0) {
        return json(res, 400, { error: 'Invalid chunk upload metadata.' });
      }

      if (!Number.isNaN(totalSize) && totalSize > MAX_MEDIA_UPLOAD_BYTES) {
        return json(res, 413, { error: `Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.` });
      }

      if (req.file.size > DIRECT_UPLOAD_MAX_BYTES) {
        return json(res, 413, { error: `Chunk size exceeds ${Math.round(DIRECT_UPLOAD_MAX_BYTES / (1024 * 1024))}MB.` });
      }

      await ensureSupabaseBucket();

      const chunkPath = chunkObjectPath(uploadId, chunkIndex);
      const uploadResult = await supabase.storage
        .from(SUPABASE_BUCKET)
        .upload(chunkPath, req.file.buffer, {
          contentType: 'application/octet-stream',
          upsert: true,
        });

      if (uploadResult.error) {
        throw new Error(`Chunk upload failed: ${uploadResult.error.message}`);
      }

      return json(res, 200, { success: true, chunkIndex, totalChunks });
    }

    if (method === 'POST' && pathname === '/api/upload/complete') {
      if (!supabase) {
        return json(res, 400, { error: 'Chunked uploads require Supabase Storage configuration.' });
      }

      const body = await parseBody(req);
      const uploadId = String(body?.uploadId || '').trim();
      const totalChunks = Number(body?.totalChunks);
      const totalSize = Number(body?.totalSize);
      const folder = sanitizeFolder(body?.folder, 'moments');
      const originalName = String(body?.originalName || 'upload.bin');
      const mimeType = String(body?.mimeType || 'application/octet-stream');

      if (!uploadId || Number.isNaN(totalChunks) || totalChunks <= 0) {
        return json(res, 400, { error: 'Invalid upload completion payload.' });
      }

      if (!Number.isNaN(totalSize) && totalSize > MAX_MEDIA_UPLOAD_BYTES) {
        return json(res, 413, { error: `Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.` });
      }

      const chunks: Buffer[] = [];
      const chunkPaths: string[] = [];
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
        const chunkPath = chunkObjectPath(uploadId, chunkIndex);
        chunkPaths.push(chunkPath);

        const { data, error } = await supabase.storage.from(SUPABASE_BUCKET).download(chunkPath);
        if (error || !data) {
          return json(res, 400, { error: `Missing chunk ${chunkIndex + 1} of ${totalChunks}.` });
        }

        chunks.push(Buffer.from(await data.arrayBuffer()));
      }

      const finalBuffer = Buffer.concat(chunks);
      const objectPath = buildMediaObjectPath(folder, originalName);
      const result = await uploadToSupabase(objectPath, finalBuffer, mimeType);
      await supabase.storage.from(SUPABASE_BUCKET).remove(chunkPaths);

      return json(res, 200, result);
    }

    if (method === 'GET' && pathname === '/api/storage/usage') {
      if (!supabase) {
        return json(res, 400, { error: 'Supabase Storage is not configured.' });
      }

      const usedBytes = await getBucketUsageBytes();
      const quotaBytes = Number.isFinite(SUPABASE_STORAGE_QUOTA_BYTES)
        ? Math.max(usedBytes, SUPABASE_STORAGE_QUOTA_BYTES)
        : usedBytes;

      return json(res, 200, {
        provider: 'supabase',
        bucket: SUPABASE_BUCKET,
        usedBytes,
        quotaBytes,
        remainingBytes: Math.max(0, quotaBytes - usedBytes),
      });
    }

    if (method === 'GET' && pathname === '/api/chat/messages') {
      return json(res, 200, await readBlobJsonArray(DATA_CHAT));
    }

    if (method === 'POST' && pathname === '/api/chat/messages') {
      const message = await parseBody(req);
      const enriched = {
        ...message,
        seenBy: Array.isArray(message.seenBy)
          ? message.seenBy
          : (message.userName ? [message.userName] : []),
      };
      await appendBlobJsonItem(DATA_CHAT, enriched);
      return json(res, 200, { success: true });
    }

    if (method === 'POST' && pathname === '/api/chat/seen') {
      const body = await parseBody(req);
      if (body?.userName && body?.lastSeenMessageId) {
        await markChatSeen(body.userName, body.lastSeenMessageId);
      }
      return json(res, 200, { success: true });
    }

    const chatMessageMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)$/);
    if ((method === 'PUT' || method === 'DELETE') && chatMessageMatch) {
      const messageId = decodeURIComponent(chatMessageMatch[1]);
      const requestingUser = String(req.headers['x-user-name'] || '').toLowerCase().trim();
      const messages = await readBlobJsonArray(DATA_CHAT);
      const index = messages.findIndex((m: any) => m.id === messageId);

      if (index < 0) {
        return json(res, 404, { error: 'Message not found.' });
      }

      const ownerName = String(messages[index]?.userName || '').toLowerCase().trim();
      if (!requestingUser || requestingUser !== ownerName) {
        return json(res, 403, { error: 'You can only modify your own messages.' });
      }

      if (method === 'PUT') {
        const body = await parseBody(req);
        const nextText = String(body?.text || '').trim();
        if (!nextText) {
          return json(res, 400, { error: 'Message text cannot be empty.' });
        }

        messages[index] = {
          ...messages[index],
          text: nextText,
          editedAt: new Date().toISOString(),
        };
      }

      if (method === 'DELETE') {
        messages[index] = {
          ...messages[index],
          type: 'text',
          text: 'Message deleted',
          mediaUrl: undefined,
          deletedAt: new Date().toISOString(),
          editedAt: undefined,
        };
      }

      await writeBlobJsonArray(DATA_CHAT, messages);
      return json(res, 200, { success: true, message: messages[index] });
    }

    const likeMatch = pathname.match(/^\/api\/moments\/([^/]+)\/like$/);
    if (method === 'POST' && likeMatch) {
      const id = decodeURIComponent(likeMatch[1]);
      const body = await parseBody(req);
      const liked = !!body?.liked;

      const moments = await readBlobJsonArray(DATA_MOMENTS);
      const updated = moments.map((m: any) => {
        if (m.id !== id) return m;
        return {
          ...m,
          likes: liked ? (m.likes || 0) + 1 : Math.max(0, (m.likes || 0) - 1),
          isLiked: liked,
        };
      });

      await writeBlobJsonArray(DATA_MOMENTS, updated);
      return json(res, 200, { success: true });
    }

    const deleteMatch = pathname.match(/^\/api\/moments\/([^/]+)$/);
    if (method === 'DELETE' && deleteMatch) {
      const id = decodeURIComponent(deleteMatch[1]);
      const requestingUser = String(req.headers['x-user-name'] || '').toLowerCase().trim();

      const moments = await readBlobJsonArray(DATA_MOMENTS);
      const target = moments.find((m: any) => m.id === id);
      if (!target) return json(res, 404, { error: 'Moment not found' });

      const ownerName = String(target.user?.name || '').toLowerCase().trim();
      if (!requestingUser || requestingUser !== ownerName) {
        return json(res, 403, { error: 'You can only delete your own moments.' });
      }

      const maxDeleteAgeMs = 3 * 24 * 60 * 60 * 1000;
      const uploadedAtMs = target.uploadedAt ? new Date(target.uploadedAt).getTime() : Number.NaN;
      if (target.uploadedAt && !Number.isNaN(uploadedAtMs) && Date.now() - uploadedAtMs > maxDeleteAgeMs) {
        return json(res, 403, { error: 'Moments older than 3 days cannot be deleted.' });
      }

      const filtered = moments.filter((m: any) => m.id !== id);
      await writeBlobJsonArray(DATA_MOMENTS, filtered);
      return json(res, 200, { success: true });
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/blob') {
      if (BLOB_ACCESS !== 'private') {
        return json(res, 400, { error: 'Blob proxy is only needed in private mode.' });
      }

      const pathnameQuery = url.searchParams.get('pathname') || '';
      const urlQuery = url.searchParams.get('url') || '';
      if (!pathnameQuery && !urlQuery) {
        return json(res, 400, { error: 'Missing pathname or url query.' });
      }

      if (urlQuery && !isPrivateBlobUrl(urlQuery)) {
        return json(res, 400, { error: 'Only private Vercel Blob URLs are allowed.' });
      }

      const blobPathname = pathnameQuery || toBlobPathname(urlQuery);
      if (!blobPathname) return json(res, 400, { error: 'Invalid blob pathname.' });

      // Use head() for metadata, then fetch the private blob URL directly
      // with the Authorization header that the SDK would use internally.
      // This approach supports Range/206 natively unlike the SDK's get().
      const metadata = await head(blobPathname, {
        token: process.env.BLOB_READ_WRITE_TOKEN,
      });

      if (!metadata) {
        res.statusCode = 404;
        return res.end('Not found');
      }

      // HEAD: return metadata headers only, no body.
      if (method === 'HEAD') {
        res.statusCode = 200;
        res.setHeader('Content-Type', metadata.contentType || 'application/octet-stream');
        res.setHeader('Content-Length', String(metadata.size));
        res.setHeader('Accept-Ranges', 'bytes');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-cache');
        res.setHeader('ETag', metadata.etag);
        return res.end();
      }

      // Build forwarded request headers, including Range for video seeking.
      const upstreamHeaders: Record<string, string> = {
        'Authorization': `Bearer ${process.env.BLOB_READ_WRITE_TOKEN}`,
      };
      const rangeHeader = req.headers.range;
      const ifRangeHeader = req.headers['if-range'];
      const ifNoneMatchHeader = req.headers['if-none-match'];
      if (typeof rangeHeader === 'string' && rangeHeader.trim()) {
        upstreamHeaders['range'] = rangeHeader;
      }
      if (typeof ifRangeHeader === 'string' && ifRangeHeader.trim()) {
        upstreamHeaders['if-range'] = ifRangeHeader;
      }
      if (typeof ifNoneMatchHeader === 'string' && ifNoneMatchHeader.trim()) {
        upstreamHeaders['if-none-match'] = ifNoneMatchHeader;
      }

      const fetchBlob = async (disableCache: boolean) => {
        const upstreamUrl = new URL(metadata.url);
        if (disableCache) {
          upstreamUrl.searchParams.set('cache', '0');
        }

        return fetch(upstreamUrl.toString(), { headers: upstreamHeaders });
      };

      // Fetch private blob content directly. Retry once with cache bypass on transient 5xx.
      let upstream = await fetchBlob(false);
      if (upstream.status >= 500) {
        upstream = await fetchBlob(true);
      }

      const contentLength = upstream.headers.get('content-length');
      const contentRange = upstream.headers.get('content-range');
      const lastModified = upstream.headers.get('last-modified');

      const upstreamContentType = upstream.headers.get('content-type')
        || metadata.contentType
        || 'application/octet-stream';
      const acceptRanges = upstream.headers.get('accept-ranges')
        || (upstream.status === 200 || upstream.status === 206 ? 'bytes' : null);

      res.statusCode = upstream.status;
      res.setHeader('Content-Type', upstreamContentType);
      if (acceptRanges) res.setHeader('Accept-Ranges', acceptRanges);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-cache');
      res.setHeader('ETag', metadata.etag);
      if (contentLength) res.setHeader('Content-Length', contentLength);
      if (contentRange) res.setHeader('Content-Range', contentRange);
      if (lastModified) res.setHeader('Last-Modified', lastModified);

      if (upstream.status === 304) return res.end();
      if (!upstream.body) return res.end();

      Readable.fromWeb(upstream.body as any).pipe(res);
      return;
    }

    return json(res, 404, { error: 'Not Found' });
  } catch (error) {
    console.error('API route error:', error);
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    if (pathname.startsWith('/api/upload')) {
      return json(res, 500, { error: message });
    }
    return json(res, 500, { error: 'Internal Server Error' });
  }
}
