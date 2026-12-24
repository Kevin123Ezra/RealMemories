import path from 'path';
import { Readable } from 'stream';
import multer from 'multer';
import 'dotenv/config';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { login as authLogin, userFromAuthHeader, register as authRegister, defaultUsers, type StoredUser } from '../auth.js';
import { isMediaPathname, isValidMoment } from '../src/validation.js';
import { readList, updateList } from '../storage.js';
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
} from '../rules.js';

const upload = multer({ storage: multer.memoryStorage() });

const DATA_MOMENTS = 'data/moments.json';
const DATA_CHAT = 'data/chat-messages.json';
const DATA_USERS = 'data/users.json';
const DIRECT_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 250 * 1024 * 1024;
const R2_ENDPOINT = (process.env.R2_ENDPOINT || '').replace(/\/$/, '');
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || '';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || '';
const R2_BUCKET = process.env.R2_BUCKET_NAME || '';
const hasR2 = Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);
const r2Client = hasR2
  ? new S3Client({
      region: 'auto',
      endpoint: R2_ENDPOINT,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    })
  : null;
const R2_STORAGE_QUOTA_BYTES = Number(process.env.R2_STORAGE_QUOTA_BYTES || 10 * 1024 * 1024 * 1024);

const json = (res: any, status: number, payload: any) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(payload));
};

const requireR2 = () => {
  if (!r2Client) throw new Error('R2_ENDPOINT, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET_NAME must be set.');
  return r2Client;
};

const readData = (key: string) => readList(requireR2(), R2_BUCKET, key);
const updateData = (key: string, change: (items: any[]) => any[] | null) => updateList(requireR2(), R2_BUCKET, key, change);

const readUsers = async (): Promise<StoredUser[]> => {
  const data = await readData(DATA_USERS);
  if (data.length > 0) return data as StoredUser[];
  const seeded = defaultUsers();
  await updateData(DATA_USERS, (users) => (users.length > 0 ? null : seeded));
  return seeded;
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

const sanitizeFolder = (value: unknown, fallback = 'moments') => {
  const requestedFolder = String(value || fallback).replace(/[^a-zA-Z0-9/_-]/g, '').replace(/^\/+|\/+$/g, '');
  return requestedFolder && isMediaPathname(`${requestedFolder}/`) ? requestedFolder : fallback;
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

const uploadToR2 = async (objectPath: string, fileBuffer: Buffer, contentType: string) => {
  await requireR2().send(new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: objectPath,
    Body: fileBuffer,
    ContentType: contentType || 'application/octet-stream',
  }));

  // Always served through the proxy. The bucket also holds users and chat, so it must never be public.
  return { url: `/api/r2?pathname=${encodeURIComponent(objectPath)}`, provider: 'r2', path: objectPath, bucket: R2_BUCKET };
};

const getR2UsageBytes = async () => {
  const client = requireR2();
  let usageBytes = 0;
  let continuationToken: string | undefined;
  do {
    const res: any = await client.send(new ListObjectsV2Command({ Bucket: R2_BUCKET, ContinuationToken: continuationToken }));
    for (const obj of res.Contents || []) {
      const size = Number(obj.Size);
      if (Number.isFinite(size)) usageBytes += size;
    }
    continuationToken = res.IsTruncated ? res.NextContinuationToken : undefined;
  } while (continuationToken);
  return usageBytes;
};

export default async function handler(req: any, res: any) {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname.replace(/\/+$/, '');
  const method = (req.method || 'GET').toUpperCase();

  try {
    const authUser = userFromAuthHeader(req.headers?.authorization);
    // Browsers cannot send a token from <img> and <video>, so the media proxy stays open.
    const isPublicRoute = pathname.startsWith('/api/auth/') || pathname === '/api/r2';
    if (!authUser && !isPublicRoute) return json(res, 401, { error: 'Not authenticated.' });

    if (method === 'POST' && pathname === '/api/auth/login') {
      const body = await parseBody(req);
      const users = await readUsers();
      const result = authLogin(users, String(body?.username || ''), String(body?.password || ''));
      if (!result) return json(res, 401, { error: 'Invalid username or password.' });
      return json(res, 200, { token: result.token, user: result.user });
    }

    if (method === 'POST' && pathname === '/api/auth/register') {
      const body = await parseBody(req);
      await readUsers(); // Creates the default accounts on first use.
      let result: ReturnType<typeof authRegister> | undefined;
      await updateData(DATA_USERS, (users) => {
        result = authRegister(users, String(body?.username || ''), String(body?.password || ''));
        return result.ok ? result.users : null;
      });
      if (!result?.ok) return json(res, 400, { error: (result as any)?.error || 'Could not create the account.' });
      return json(res, 200, { token: result.token, user: result.user });
    }

    if (method === 'GET' && pathname === '/api/auth/me') {
      if (!authUser) return json(res, 401, { error: 'Not authenticated.' });
      return json(res, 200, { user: authUser });
    }

    if (method === 'GET' && pathname === '/api/moments') {
      return json(res, 200, await readData(DATA_MOMENTS));
    }

    if (method === 'POST' && pathname === '/api/moments') {
      const newMoment = createMoment(await parseBody(req), authUser!);
      if (!isValidMoment(newMoment)) return json(res, 400, { error: 'Invalid moment.' });
      await updateData(DATA_MOMENTS, (moments) => (moments.some((m: any) => m.id === newMoment.id) ? null : [newMoment, ...moments]));
      return json(res, 200, { success: true });
    }

    if (method === 'POST' && pathname === '/api/upload') {
      await runUpload(req, res);
      if (!req.file) return json(res, 400, { error: 'No file uploaded' });
      if (!isMediaType(req.file.mimetype)) return json(res, 400, { error: 'Only images and videos can be uploaded.' });

      if (req.file.size > DIRECT_UPLOAD_MAX_BYTES) {
        return json(res, 413, {
          error: `Single-request uploads are limited to ${Math.round(DIRECT_UPLOAD_MAX_BYTES / (1024 * 1024))}MB. Use chunked upload.`,
        });
      }

      const folder = sanitizeFolder(req.body?.folder, 'moments');

      const objectPath = buildMediaObjectPath(folder, req.file.originalname);
      return json(res, 200, await uploadToR2(objectPath, req.file.buffer, req.file.mimetype));
    }

    if (method === 'POST' && pathname === '/api/upload/chunk') {
      await runUpload(req, res);
      if (!req.file) return json(res, 400, { error: 'No chunk uploaded' });

      const uploadId = String(req.body?.uploadId || '').trim();
      const chunkIndex = Number(req.body?.chunkIndex);
      const totalChunks = Number(req.body?.totalChunks);
      const totalSize = Number(req.body?.totalSize);

      if (!isValidUploadId(uploadId) || !Number.isInteger(chunkIndex) || !Number.isInteger(totalChunks) || chunkIndex < 0 || totalChunks > MAX_CHUNKS || chunkIndex >= totalChunks) {
        return json(res, 400, { error: 'Invalid chunk upload metadata.' });
      }

      if (!Number.isNaN(totalSize) && totalSize > MAX_MEDIA_UPLOAD_BYTES) {
        return json(res, 413, { error: `Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.` });
      }

      if (req.file.size > DIRECT_UPLOAD_MAX_BYTES) {
        return json(res, 413, { error: `Chunk size exceeds ${Math.round(DIRECT_UPLOAD_MAX_BYTES / (1024 * 1024))}MB.` });
      }

      await requireR2().send(new PutObjectCommand({
        Bucket: R2_BUCKET,
        Key: chunkObjectPath(uploadId, chunkIndex),
        Body: req.file.buffer,
        ContentType: 'application/octet-stream',
      }));

      return json(res, 200, { success: true, chunkIndex, totalChunks });
    }

    if (method === 'POST' && pathname === '/api/upload/complete') {
      const body = await parseBody(req);
      const uploadId = String(body?.uploadId || '').trim();
      const totalChunks = Number(body?.totalChunks);
      const totalSize = Number(body?.totalSize);
      const folder = sanitizeFolder(body?.folder, 'moments');
      const originalName = String(body?.originalName || 'upload.bin');
      const mimeType = String(body?.mimeType || 'application/octet-stream');

      if (!isValidUploadId(uploadId) || !Number.isInteger(totalChunks) || totalChunks <= 0 || totalChunks > MAX_CHUNKS) {
        return json(res, 400, { error: 'Invalid upload completion payload.' });
      }
      if (!isMediaType(mimeType)) return json(res, 400, { error: 'Only images and videos can be uploaded.' });

      if (!Number.isNaN(totalSize) && totalSize > MAX_MEDIA_UPLOAD_BYTES) {
        return json(res, 413, { error: `Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.` });
      }

      const client = requireR2();
      const chunks: Buffer[] = [];
      const chunkPaths = Array.from({ length: totalChunks }, (_, i) => chunkObjectPath(uploadId, i));
      for (const [i, chunkPath] of chunkPaths.entries()) {
        try {
          const chunk = await client.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: chunkPath }));
          chunks.push(Buffer.from(await chunk.Body!.transformToByteArray()));
        } catch (error: any) {
          if (error?.name !== 'NoSuchKey') throw error;
          return json(res, 400, { error: `Missing chunk ${i + 1} of ${totalChunks}.` });
        }
      }

      const result = await uploadToR2(buildMediaObjectPath(folder, originalName), Buffer.concat(chunks), mimeType);
      await client.send(new DeleteObjectsCommand({ Bucket: R2_BUCKET, Delete: { Objects: chunkPaths.map((Key) => ({ Key })) } }));

      return json(res, 200, result);
    }

    if (method === 'GET' && pathname === '/api/storage/usage') {
      const usedBytes = await getR2UsageBytes();
      const quotaBytes = Math.max(usedBytes, R2_STORAGE_QUOTA_BYTES || 0);
      return json(res, 200, { provider: 'r2', bucket: R2_BUCKET, usedBytes, quotaBytes, remainingBytes: quotaBytes - usedBytes });
    }

    if (method === 'GET' && pathname === '/api/chat/messages') {
      return json(res, 200, await readData(DATA_CHAT));
    }

    if (method === 'POST' && pathname === '/api/chat/messages') {
      const message = createChatMessage(await parseBody(req), authUser!);
      if (!message.id) return json(res, 400, { error: 'A message needs an id.' });
      await updateData(DATA_CHAT, (messages) => (messages.some((m: any) => m.id === message.id) ? null : [...messages, message]));
      return json(res, 200, { success: true });
    }

    if (method === 'POST' && pathname === '/api/chat/seen') {
      const body = await parseBody(req);
      let found = false;
      await updateData(DATA_CHAT, (messages) => {
        const result = markSeen(messages, authUser!.name, String(body?.lastSeenMessageId || ''));
        found = result.found;
        return result.changed ? messages : null;
      });
      return json(res, 200, { success: true, found });
    }

    const chatMessageMatch = pathname.match(/^\/api\/chat\/messages\/([^/]+)$/);
    if ((method === 'PUT' || method === 'DELETE') && chatMessageMatch) {
      const messageId = decodeURIComponent(chatMessageMatch[1]);
      const body = method === 'PUT' ? await parseBody(req) : null;
      let result: ReturnType<typeof editChatMessage> | undefined;
      await updateData(DATA_CHAT, (messages) => {
        const index = messages.findIndex((m: any) => m.id === messageId);
        result = method === 'PUT'
          ? editChatMessage(messages[index], authUser!.name, body?.text)
          : deleteChatMessage(messages[index], authUser!.name);
        if (result.error) return null;
        messages[index] = result.message;
        return messages;
      });
      if (!result?.message) return json(res, result?.status || 500, { error: result?.error || 'Could not change the message.' });
      return json(res, 200, { success: true, message: result.message });
    }

    const likeMatch = pathname.match(/^\/api\/moments\/([^/]+)\/like$/);
    if (method === 'POST' && likeMatch) {
      const id = decodeURIComponent(likeMatch[1]);
      const liked = !!(await parseBody(req))?.liked;
      let updated: any;
      await updateData(DATA_MOMENTS, (moments) => {
        const index = moments.findIndex((m: any) => m.id === id);
        if (index < 0) return null;
        updated = applyLike(moments[index], authUser!.name, liked);
        moments[index] = updated;
        return moments;
      });
      if (!updated) return json(res, 404, { error: 'Moment not found' });
      return json(res, 200, { success: true, likes: updated.likes, likedBy: updated.likedBy });
    }

    const deleteMatch = pathname.match(/^\/api\/moments\/([^/]+)$/);
    if (method === 'DELETE' && deleteMatch) {
      const id = decodeURIComponent(deleteMatch[1]);
      let failure: { status: number; error: string } | null = null;
      await updateData(DATA_MOMENTS, (moments) => {
        const target = moments.find((m: any) => m.id === id);
        const error = target ? deleteMomentError(target, authUser!.name) : 'Moment not found';
        failure = error ? { status: target ? 403 : 404, error } : null;
        return failure ? null : moments.filter((m: any) => m.id !== id);
      });
      if (failure) return json(res, (failure as any).status, { error: (failure as any).error });
      return json(res, 200, { success: true });
    }

    if ((method === 'GET' || method === 'HEAD') && pathname === '/api/r2') {
      if (!r2Client) return json(res, 400, { error: 'R2 is not configured.' });

      const objectKey = url.searchParams.get('pathname') || url.searchParams.get('key') || url.searchParams.get('path') || '';
      if (!objectKey) return json(res, 400, { error: 'Missing pathname query.' });
      if (!isMediaPathname(objectKey)) {
        return json(res, 400, { error: 'Invalid object key.' });
      }

      if (method === 'HEAD') {
        try {
          const meta = await r2Client.send(new HeadObjectCommand({ Bucket: R2_BUCKET, Key: objectKey }));
          res.statusCode = 200;
          res.setHeader('Content-Type', meta.ContentType || 'application/octet-stream');
          if (meta.ContentLength != null) res.setHeader('Content-Length', String(meta.ContentLength));
          res.setHeader('Accept-Ranges', 'bytes');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          if (meta.ETag) res.setHeader('ETag', meta.ETag);
          if (meta.LastModified) res.setHeader('Last-Modified', new Date(meta.LastModified).toUTCString());
          return res.end();
        } catch (error: any) {
          if (error?.name === 'NotFound' || error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404) {
            res.statusCode = 404;
            return res.end('Not found');
          }
          throw error;
        }
      }

      const rangeHeader = typeof req.headers?.range === 'string' ? req.headers.range : undefined;
      let object: any;
      try {
        object = await r2Client.send(new GetObjectCommand({
          Bucket: R2_BUCKET,
          Key: objectKey,
          Range: rangeHeader,
        }));
      } catch (error: any) {
        if (error?.name === 'NotFound' || error?.name === 'NoSuchKey' || error?.$metadata?.httpStatusCode === 404) {
          res.statusCode = 404;
          return res.end('Not found');
        }
        throw error;
      }

      const status = object?.$metadata?.httpStatusCode || (rangeHeader ? 206 : 200);
      res.statusCode = status;
      res.setHeader('Content-Type', object.ContentType || 'application/octet-stream');
      if (object.ContentLength != null) res.setHeader('Content-Length', String(object.ContentLength));
      if (object.ContentRange) res.setHeader('Content-Range', object.ContentRange);
      res.setHeader('Accept-Ranges', object.AcceptRanges || 'bytes');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      if (object.ETag) res.setHeader('ETag', object.ETag);
      if (object.LastModified) res.setHeader('Last-Modified', new Date(object.LastModified).toUTCString());

      if (status === 304) return res.end();
      if (!object.Body) return res.end();

      const body = object.Body;
      if (typeof body?.pipe === 'function') {
        body.pipe(res);
      } else {
        Readable.fromWeb(body as any).pipe(res);
      }
      return;
    }

    return json(res, 404, { error: 'Not Found' });
  } catch (error) {
    console.error('API route error:', error);
    const message = error instanceof Error ? error.message : 'Internal Server Error';
    if (pathname.startsWith('/api/upload') || /^(AUTH_SECRET|SEED_PASSWORD|R2_)/.test(message)) {
      return json(res, 500, { error: message });
    }
    return json(res, 500, { error: 'Internal Server Error' });
  }
}
