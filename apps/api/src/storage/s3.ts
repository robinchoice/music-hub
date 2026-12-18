import {
  S3Client,
  PutObjectCommand,
  CreateMultipartUploadCommand,
  UploadPartCommand,
  CompleteMultipartUploadCommand,
  AbortMultipartUploadCommand,
  ListMultipartUploadsCommand,
  ListPartsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  PutBucketCorsCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';

const s3 = new S3Client({
  region: 'eu-central-1',
  ...(process.env.S3_ENDPOINT && { endpoint: process.env.S3_ENDPOINT }),
  credentials: {
    accessKeyId: process.env.S3_ACCESS_KEY!,
    secretAccessKey: process.env.S3_SECRET_KEY!,
  },
  forcePathStyle: true,
  requestChecksumCalculation: 'WHEN_REQUIRED',
});

const bucket = process.env.S3_BUCKET!;

// The signed Content-Length and Content-Type make the bucket reject uploads of any
// other size or type, so what was checked when issuing the URL is what gets stored.
export async function createUploadUrl(
  key: string,
  contentType: string,
  contentLength: number,
): Promise<string> {
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    ContentType: contentType,
    ContentLength: contentLength,
  });
  return getSignedUrl(s3, command, { expiresIn: 900, signableHeaders: new Set(['content-type']) }); // 15 min
}

// contentType replaces the type stored with the object, which the uploading client chose
export async function createDownloadUrl(key: string, expiresIn = 3600, downloadName?: string, contentType?: string): Promise<string> {
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: key,
    // Makes the browser save the file instead of playing it in a new tab
    ResponseContentDisposition: downloadName
      ? `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`
      : undefined,
    ResponseContentType: contentType,
  });
  return getSignedUrl(s3, command, { expiresIn });
}

export async function getObjectBuffer(key: string): Promise<Uint8Array<ArrayBuffer>> {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const response = await s3.send(command);
  return response.Body!.transformToByteArray() as Promise<Uint8Array<ArrayBuffer>>;
}

// Reads the object chunk by chunk, for files too large to hold in memory
export async function getObjectStream(key: string): Promise<ReadableStream<Uint8Array>> {
  const command = new GetObjectCommand({ Bucket: bucket, Key: key });
  const response = await s3.send(command);
  return response.Body!.transformToWebStream();
}

export async function putObject(key: string, body: string | Uint8Array, contentType: string): Promise<void> {
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: key,
    Body: body,
    ContentType: contentType,
  });
  await s3.send(command);
}

export async function putObjectFile(key: string, path: string, contentType: string): Promise<void> {
  const { size } = await stat(path);
  await s3.send(new PutObjectCommand({
    Bucket: bucket, Key: key, Body: createReadStream(path), ContentLength: size, ContentType: contentType,
  }));
}

// Size of a stored object, or null if there is none.
export async function getObjectSize(key: string, signal?: AbortSignal): Promise<number | null> {
  const command = new HeadObjectCommand({ Bucket: bucket, Key: key });
  try {
    const head = await s3.send(command, signal ? { abortSignal: signal } : {});
    return head.ContentLength ?? null;
  } catch (err) {
    if ((err as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode === 404) return null;
    throw err;
  }
}

// Browsers upload to and stream from presigned URLs directly, so the bucket
// must allow the app's origin. Replaces any existing CORS rules.
export async function allowBrowserAccess(origins: string[]): Promise<void> {
  const command = new PutBucketCorsCommand({
    Bucket: bucket,
    CORSConfiguration: {
      CORSRules: [
        {
          AllowedOrigins: origins,
          AllowedMethods: ['GET', 'HEAD', 'PUT'],
          AllowedHeaders: ['*'],
          ExposeHeaders: ['ETag'],
        },
      ],
    },
  });
  await s3.send(command);
}

// Every object below the prefix, a page of up to 1000 at a time
export async function* listObjects(prefix: string): AsyncGenerator<{ key: string; size: number; lastModified: Date }[]> {
  let token: string | undefined;
  do {
    const page = await s3.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token }));
    yield (page.Contents ?? []).flatMap((o) => (o.Key && o.LastModified ? [{ key: o.Key, size: o.Size ?? 0, lastModified: o.LastModified }] : []));
    token = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (token);
}

export async function deleteObject(key: string): Promise<void> {
  const command = new DeleteObjectCommand({
    Bucket: bucket,
    Key: key,
  });
  await s3.send(command);
}

export async function beginMultipart(key: string) {
  const result = await s3.send(new CreateMultipartUploadCommand({ Bucket: bucket, Key: key, ContentType: 'application/zip' }), { abortSignal: AbortSignal.timeout(30_000) });
  if (!result.UploadId) throw new Error('Missing multipart ID');
  return result.UploadId;
}

export function partUrl(key: string, uploadId: string, partNumber: number, size: number, expiresIn: number) {
  return getSignedUrl(s3, new UploadPartCommand({
    Bucket: bucket, Key: key, UploadId: uploadId, PartNumber: partNumber, ContentLength: size,
  }), { expiresIn, signableHeaders: new Set(['content-length']) });
}

export async function finishMultipart(key: string, uploadId: string, parts: { partNumber: number; etag: string }[], signal: AbortSignal) {
  try {
    await s3.send(new CompleteMultipartUploadCommand({
      Bucket: bucket, Key: key, UploadId: uploadId,
      MultipartUpload: { Parts: parts.map(({ partNumber, etag }) => ({ PartNumber: partNumber, ETag: etag })) },
    }), { abortSignal: signal });
  } catch (error) {
    // A previous request may have finished in S3 before the database transaction committed.
    if (!(error instanceof Error && error.name === 'NoSuchUpload')) throw error;
  }
}

export async function discardMultipart(key: string, uploadId: string | null) {
  // A crash between CreateMultipartUpload and saving the ID leaves only the unique key.
  const ids = uploadId ? [uploadId] : (await s3.send(new ListMultipartUploadsCommand({ Bucket: bucket, Prefix: key })))
    .Uploads?.flatMap((u) => u.Key === key && u.UploadId ? [u.UploadId] : []) ?? [];
  for (const id of ids) {
    try {
      await s3.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: id }));
    } catch (error) {
      if (!(error instanceof Error && error.name === 'NoSuchUpload')) throw error;
    }
  }
  // S3 may already have completed the upload without a corresponding database commit.
  await deleteObject(key);
}

// Sync sends each part straight to the bucket. At most 256 entries fit in one S3 page.
export async function finishArchive(key: string, uploadId: string, size: number, partSize: number) {
  const signal = AbortSignal.timeout(45_000);
  try {
    const { Parts } = await s3.send(new ListPartsCommand({ Bucket: bucket, Key: key, UploadId: uploadId }), { abortSignal: signal });
    if (Parts?.length !== Math.ceil(size / partSize)) return false;
    const parts: { partNumber: number; etag: string }[] = [];
    for (const [i, part] of Parts.entries()) {
      if (part.PartNumber !== i + 1 || part.Size !== Math.min(partSize, size - i * partSize) || !part.ETag) return false;
      parts.push({ partNumber: part.PartNumber, etag: part.ETag });
    }
    await finishMultipart(key, uploadId, parts, signal);
  } catch (error) {
    if (error instanceof Error && error.name === 'InvalidPart') return false;
    if (!(error instanceof Error && error.name === 'NoSuchUpload')) throw error;
  }
  return await getObjectSize(key, signal) === size;
}
