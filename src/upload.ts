import { apiFetch } from './api';

export const DIRECT_UPLOAD_MAX_BYTES = 3 * 1024 * 1024;
export const CHUNK_UPLOAD_BYTES = 3 * 1024 * 1024;
export const MAX_MEDIA_UPLOAD_BYTES = 250 * 1024 * 1024;

const createUploadId = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }

  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
};

interface UploadResult {
  url: string;
  provider?: string;
  path?: string;
  bucket?: string;
}

export const uploadMediaFile = async (
  file: File,
  folder: string,
  onProgress?: (percent: number) => void,
): Promise<UploadResult> => {
  if (file.size > MAX_MEDIA_UPLOAD_BYTES) {
    throw new Error(`File is too large. Maximum upload size is ${Math.round(MAX_MEDIA_UPLOAD_BYTES / (1024 * 1024))}MB.`);
  }

  if (file.size <= DIRECT_UPLOAD_MAX_BYTES) {
    const formData = new FormData();
    formData.append('file', file);
    formData.append('folder', folder);

    const result = await apiFetch<UploadResult>('/api/upload', { method: 'POST', body: formData });
    onProgress?.(100);
    return result;
  }

  const uploadId = createUploadId();
  const totalChunks = Math.ceil(file.size / CHUNK_UPLOAD_BYTES);

  for (let chunkIndex = 0; chunkIndex < totalChunks; chunkIndex += 1) {
    const start = chunkIndex * CHUNK_UPLOAD_BYTES;
    const end = Math.min(file.size, start + CHUNK_UPLOAD_BYTES);
    const chunk = file.slice(start, end);
    const formData = new FormData();
    formData.append('file', chunk, `${file.name}.part-${chunkIndex}`);
    formData.append('folder', folder);
    formData.append('uploadId', uploadId);
    formData.append('chunkIndex', String(chunkIndex));
    formData.append('totalChunks', String(totalChunks));
    formData.append('originalName', file.name);
    formData.append('mimeType', file.type || 'application/octet-stream');
    formData.append('totalSize', String(file.size));

    await apiFetch('/api/upload/chunk', { method: 'POST', body: formData });

    onProgress?.(Math.round(((chunkIndex + 1) / totalChunks) * 100));
  }

  return apiFetch<UploadResult>('/api/upload/complete', {
    method: 'POST',
    body: JSON.stringify({
      folder,
      uploadId,
      totalChunks,
      originalName: file.name,
      mimeType: file.type || 'application/octet-stream',
      totalSize: file.size,
    }),
  });
};