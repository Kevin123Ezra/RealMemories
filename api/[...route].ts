import path from 'path';
import { Readable } from 'stream';
import multer from 'multer';
import { BlobNotFoundError, BlobPreconditionFailedError, get, head, put } from '@vercel/blob';
import { handleUpload } from '@vercel/blob/client';
import { createClient } from '@supabase/supabase-js';
import 'dotenv/config';
import { S3Client, PutObjectCommand, GetObjectCommand, HeadObjectCommand, ListObjectsV2Command, DeleteObjectsCommand } from '@aws-sdk/client-s3';
import { login as authLogin, userFromAuthHeader, register as authRegister, defaultUsers, type StoredUser } from '../auth.js';
import { isMediaPathname, isValidMoment } from '../src/validation.js';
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
const BLOB_ACCESS = process.env.BLOB_ACCESS === 'private' ? 'private' : 'public';
const DIRECT_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
const MAX_MEDIA_UPLOAD_BYTES = 250 * 1024 * 1024;
const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
const SUPABASE_BUCKET = process.env.SUPABASE_STORAGE_BUCKET || 'media';
const SUPABASE_STORAGE_QUOTA_BYTES = Number(process.env.SUPABASE_STORAGE_QUOTA_BYTES || 1024 * 1024 * 1024);
const HAS_SUPABASE_STORAGE = !!SUPABASE_URL && !!SUPABASE_SERVICE_KEY;

const R2_ENDPOINT = (process.env.R2_ENDPOINT || '').replace(/\/$/, '');
const R2_ACCESS_KEY_ID = process.env.R2_ACCESS_KEY_ID || '';
const R2_SECRET_ACCESS_KEY = process.env.R2_SECRET_ACCESS_KEY || '';
const R2_BUCKET = process.env.R2_BUCKET_NAME || '';
const R2_PUBLIC_URL = (process.env.R2_PUBLIC_URL || '').replace(/\/$/, '');
const hasR2 = Boolean(R2_ENDPOINT && R2_ACCESS_KEY_ID && R2_SECRET_ACCESS_KEY && R2_BUCKET);
const r2Client = hasR2
  ? new S3Client({
      region: 'auto',
      endpoint: R2_ENDPOINT,
      credentials: { accessKeyId: R2_ACCESS_KEY_ID, secretAccessKey: R2_SECRET_ACCESS_KEY },
    })
  : null;
const R2_STORAGE_QUOTA_BYTES = Number(process.env.R2_STORAGE_QUOTA_BYTES || 10 * 1024 * 1024 * 1024);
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

/** Returns [] only when the file does not exist yet. Any other failure throws, so callers never overwrite data they could not read. */
const readBlobJsonArray = async (pathname: string, { useCache = false } = {}): Promise<any[]> => {
  const result = await get(pathname, {
    access: BLOB_ACCESS,
    token: process.env.BLOB_READ_WRITE_TOKEN,
    useCache,
  });

  if (!result) return [];
  if (result.statusCode !== 200 || !result.stream) {
    throw new Error(`Could not read ${pathname}.`);
  }

  const raw = (await streamToString(result.stream)).trim();
  if (!raw) return [];

  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error(`${pathname} does not contain a list.`);
  return parsed;
};

const currentEtag = async (pathname: string): Promise<string | undefined> => {
  try {
    return (await head(pathname, { token: process.env.BLOB_READ_WRITE_TOKEN })).etag;
  } catch (error) {
    if (error instanceof BlobNotFoundError) return undefined;
    throw error;
  }
};

const MAX_WRITE_ATTEMPTS = 5;

/**
 * Read, change and write a JSON list. If someone else saved in between, start again from
 * their version instead of overwriting it. Return null from `change` to skip the write.
 */
const updateBlobJsonArray = async (pathname: string, change: (items: any[]) => any[] | null) => {
  for (let attempt = 1; ; attempt += 1) {
    // The etag is read first: if the file changes before the read, the write is rejected and retried.
    const etag = BLOB_ACCESS === 'private' ? await currentEtag(pathname) : undefined;
    const next = change(await readBlobJsonArray(pathname));
    if (!next) return;

    try {
      await put(pathname, JSON.stringify(next, null, 2), {
        access: BLOB_ACCESS,
        token: process.env.BLOB_READ_WRITE_TOKEN,
        contentType: 'application/json',
        allowOverwrite: true,
        addRandomSuffix: false,
        ...(etag ? { ifMatch: etag } : {}),
      });
      return;
    } catch (error) {
      if (!(error instanceof BlobPreconditionFailedError) || attempt >= MAX_WRITE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt + Math.random() * 100));
    }
  }
};

const readUsers = async (): Promise<StoredUser[]> => {
  const data = await readBlobJsonArray(DATA_USERS);
  if (data.length > 0) return data as StoredUser[];
  const seeded = defaultUsers();
  await updateBlobJsonArray(DATA_USERS, (users) => (users.length > 0 ? null : seeded));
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

const uploadToR2 = async (objectPath: string, fileBuffer: Buffer, contentType: string) => {
  if (!r2Client) throw new Error('R2 is not configured.');
  await r2Client.send(new PutObjectCommand({
    Bucket: R2_BUCKET,
    Key: objectPath,
    Body: fileBuffer,
    ContentType: contentType || 'application/octet-stream',
  }));

  const url = R2_PUBLIC_URL
    ? `${R2_PUBLIC_URL}/${objectPath}`
    : `/api/r2?pathname=${encodeURIComponent(objectPath)}`;

  return { url, provider: 'r2', path: objectPath, bucket: R2_BUCKET };
};

const getR2UsageBytes = async () => {
  if (!r2Client) throw new Error('R2 is not configured.');
  let usageBytes = 0;
  let continuationToken: string | undefined;
  do {
    const res: any = await r2Client.send(new ListObjectsV2Command({ Bucket: R2_BUCKET, ContinuationToken: continuationToken }));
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
    // Browsers cannot send a token from <img> and <video>, so the media proxies stay open.
    // Client-upload checks the token itself because Vercel also calls it without one.
    const isPublicRoute = pathname.startsWith('/api/auth/')
      || ['/api/blob', '/api/r2', '/api/client-upload'].includes(pathname);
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
      await updateBlobJsonArray(DATA_USERS, (users) => {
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
      return json(res, 200, await readBlobJsonArray(DATA_MOMENTS, { useCache: true }));
    }

    if (method === 'POST' && pathname === '/api/moments') {
      const newMoment = createMoment(await parseBody(req), authUser!);
      if (!isValidMoment(newMoment)) return json(res, 400, { error: 'Invalid moment.' });
      await updateBlobJsonArray(DATA_MOMENTS, (moments) => [newMoment, ...moments]);
      return json(res, 200, { success: true });
    }

    if (method === 'POST' && pathname === '/api/client-upload') {
      const body = await parseBody(req);
      const result = await handleUpload({
        token: process.env.BLOB_READ_WRITE_TOKEN,
        request: req,
        body,
        onBeforeGenerateToken: async (uploadPath) => {
          if (!authUser) throw new Error('Not authenticated.');
          if (!isMediaPathname(uploadPath)) throw new Error('Invalid upload path.');
          return {
            allowedContentTypes: ['video/*', 'image/*'],
            maximumSizeInBytes: 1024 * 1024 * 1024,
          };
        },
        onUploadCompleted: async () => {
          // Upload completion webhook is optional for this app.
        },
      });

      return json(res, 200, result);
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

      if (hasR2) {
        const objectPath = buildMediaObjectPath(folder, req.file.originalname);
        return json(res, 200, await uploadToR2(
          objectPath,
          req.file.buffer,
          req.file.mimetype || 'application/octet-stream',
        ));
      }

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
      if (!supabase && !hasR2) {
        return json(res, 400, { error: 'Chunked uploads require Supabase or R2 Storage configuration.' });
      }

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

      const chunkPath = chunkObjectPath(uploadId, chunkIndex);
      if (hasR2) {
        await r2Client!.send(new PutObjectCommand({ Bucket: R2_BUCKET, Key: chunkPath, Body: req.file.buffer, ContentType: 'application/octet-stream' }));
      } else {
        await ensureSupabaseBucket();
        const uploadResult = await supabase!.storage
          .from(SUPABASE_BUCKET)
          .upload(chunkPath, req.file.buffer, {
            contentType: 'application/octet-stream',
            upsert: true,
          });
        if (uploadResult.error) {
          throw new Error(`Chunk upload failed: ${uploadResult.error.message}`);
        }
      }

      return json(res, 200, { success: true, chunkIndex, totalChunks });
    }

    if (method === 'POST' && pathname === '/api/upload/complete') {
      if (!supabase && !hasR2) {
        return json(res, 400, { error: 'Chunked uploads require Supabase or R2 Storage configuration.' });
      }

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

      const chunks: Buffer[] = [];
      const chunkPaths: string[] = [];
      for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
        const chunkPath = chunkObjectPath(uploadId, chunkIndex);
        chunkPaths.push(chunkPath);

        if (hasR2) {
          const obj = await r2Client!.send(new GetObjectCommand({ Bucket: R2_BUCKET, Key: chunkPath }));
          const body = obj.Body as any;
          const arr = await (body?.transformToByteArray ? body.transformToByteArray() : body.arrayBuffer());
          chunks.push(Buffer.from(arr));
        } else {
          const { data, error } = await supabase!.storage.from(SUPABASE_BUCKET).download(chunkPath);
          if (error || !data) {
            return json(res, 400, { error: `Missing chunk ${chunkIndex + 1} of ${totalChunks}.` });
          }
          chunks.push(Buffer.from(await data.arrayBuffer()));
        }
      }

      const finalBuffer = Buffer.concat(chunks);
      const objectPath = buildMediaObjectPath(folder, originalName);
      const result = hasR2
        ? await uploadToR2(objectPath, finalBuffer, mimeType)
        : await uploadToSupabase(objectPath, finalBuffer, mimeType);
      if (hasR2) {
        await r2Client!.send(new DeleteObjectsCommand({ Bucket: R2_BUCKET, Delete: { Objects: chunkPaths.map((Key) => ({ Key })) } }));
      } else {
        await supabase!.storage.from(SUPABASE_BUCKET).remove(chunkPaths);
      }

      return json(res, 200, result);
    }

    if (method === 'GET' && pathname === '/api/storage/usage') {
      if (hasR2) {
        const usedBytes = await getR2UsageBytes();
        const quotaBytes = Number.isFinite(R2_STORAGE_QUOTA_BYTES)
          ? Math.max(usedBytes, R2_STORAGE_QUOTA_BYTES)
          : usedBytes;
        return json(res, 200, {
          provider: 'r2',
          bucket: R2_BUCKET,
          usedBytes,
          quotaBytes,
          remainingBytes: Math.max(0, quotaBytes - usedBytes),
        });
      }

      if (!supabase) {
        return json(res, 400, { error: 'Storage is not configured.' });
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
      // The app polls this. Uncached reads would use up the free Vercel Blob allowance within hours.
      return json(res, 200, await readBlobJsonArray(DATA_CHAT, { useCache: true }));
    }

    if (method === 'POST' && pathname === '/api/chat/messages') {
      const message = createChatMessage(await parseBody(req), authUser!);
      if (!message.id) return json(res, 400, { error: 'A message needs an id.' });
      await updateBlobJsonArray(DATA_CHAT, (messages) => [...messages, message]);
      return json(res, 200, { success: true });
    }

    if (method === 'POST' && pathname === '/api/chat/seen') {
      const body = await parseBody(req);
      let found = false;
      await updateBlobJsonArray(DATA_CHAT, (messages) => {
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
      await updateBlobJsonArray(DATA_CHAT, (messages) => {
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
      await updateBlobJsonArray(DATA_MOMENTS, (moments) => {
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
      await updateBlobJsonArray(DATA_MOMENTS, (moments) => {
        const target = moments.find((m: any) => m.id === id);
        const error = target ? deleteMomentError(target, authUser!.name) : 'Moment not found';
        failure = error ? { status: target ? 403 : 404, error } : null;
        return failure ? null : moments.filter((m: any) => m.id !== id);
      });
      if (failure) return json(res, (failure as any).status, { error: (failure as any).error });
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
      if (!isMediaPathname(blobPathname)) return json(res, 400, { error: 'Invalid blob pathname.' });

      // Use head() for metadata, then fetch the private blob URL directly
      // with the Authorization header that the SDK would use internally.
      // This approach supports Range/206 natively unlike the SDK's get().
      const metadata = await head(blobPathname, {
        token: process.env.BLOB_READ_WRITE_TOKEN,
      }).catch((error) => {
        if (error instanceof BlobNotFoundError) return null;
        throw error;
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
    if (pathname.startsWith('/api/upload') || /^(AUTH_SECRET|SEED_PASSWORD)/.test(message)) {
      return json(res, 500, { error: message });
    }
    return json(res, 500, { error: 'Internal Server Error' });
  }
}
