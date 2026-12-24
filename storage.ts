import { GetObjectCommand, PutObjectCommand, type S3Client } from '@aws-sdk/client-s3';

// Lists of moments, chat messages and users, each kept as one JSON file in Cloudflare R2.

const MAX_WRITE_ATTEMPTS = 7;

interface StoredList {
  items: any[];
  etag?: string;
}

/** Empty only when the file does not exist yet. Any other failure throws, so callers never overwrite data they could not read. */
const readWithEtag = async (client: S3Client, bucket: string, key: string): Promise<StoredList> => {
  let object;
  try {
    object = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error: any) {
    if (error?.name === 'NoSuchKey') return { items: [] };
    throw error;
  }

  if (!object.ETag || !object.Body) throw new Error(`Could not read ${key}.`);
  const raw = (await object.Body.transformToString('utf-8')).trim();
  const items = raw ? JSON.parse(raw) : [];
  if (!Array.isArray(items)) throw new Error(`${key} does not contain a list.`);
  return { items, etag: object.ETag };
};

export const readList = async (client: S3Client, bucket: string, key: string): Promise<any[]> =>
  (await readWithEtag(client, bucket, key)).items;

/**
 * Read, change and write a list. If someone else saved in between, start again from
 * their version instead of overwriting it. Return null from `change` to skip the write.
 */
export const updateList = async (
  client: S3Client,
  bucket: string,
  key: string,
  change: (items: any[]) => any[] | null,
): Promise<void> => {
  for (let attempt = 1; ; attempt += 1) {
    const { items, etag } = await readWithEtag(client, bucket, key);
    const next = change(items);
    if (!next) return;

    try {
      await client.send(new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: JSON.stringify(next, null, 2),
        ContentType: 'application/json',
        ...(etag ? { IfMatch: etag } : { IfNoneMatch: '*' }),
      }));
      return;
    } catch (error: any) {
      // 412 and 409: the file changed since it was read. 429: R2 limits how often one file can be written.
      const canRetry = [409, 412, 429].includes(error?.$metadata?.httpStatusCode);
      if (!canRetry || attempt >= MAX_WRITE_ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 150 * attempt + Math.random() * 250));
    }
  }
};
