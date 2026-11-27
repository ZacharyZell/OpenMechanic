import { createHash, createHmac, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { ApiConfig } from './config.js';

export interface MultipartInitInput {
  shopId: string;
  mediaId: string;
  s3Key: string;
  mimeType: string;
  partCount: number;
}

export interface MultipartPartUrl {
  partNumber: number;
  url: string;
}

export interface MultipartInitResult {
  uploadId: string;
  partUrls: MultipartPartUrl[];
}

export interface UploadedPartInfo {
  partNumber: number;
  eTag: string;
  sizeBytes: number;
}

export interface CompletedObjectResult {
  eTag: string;
  byteSize: number;
}

export interface MediaObjectReadResult {
  buffer: Buffer;
  contentType: string;
  eTag: string;
}

export interface MediaStore {
  readonly backend: 'local' | 's3';
  initMultipart(input: MultipartInitInput): Promise<MultipartInitResult>;
  uploadPart(
    uploadId: string,
    partNumber: number,
    data: Buffer,
  ): Promise<{ eTag: string; sizeBytes: number }>;
  listParts(
    s3Key: string,
    uploadId: string,
    mediaId: string,
    totalParts?: number,
  ): Promise<{ uploadedParts: UploadedPartInfo[]; partUrls: MultipartPartUrl[] }>;
  completeMultipart(
    s3Key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; eTag: string }>,
    mimeType: string,
  ): Promise<CompletedObjectResult>;
  putObject(s3Key: string, data: Buffer, contentType: string): Promise<CompletedObjectResult>;
  readObject(s3Key: string): Promise<MediaObjectReadResult>;
  deleteObject(s3Key: string): Promise<void>;
}

interface LocalUploadManifest {
  uploadId: string;
  s3Key: string;
  shopId: string;
  mediaId: string;
  mimeType: string;
  partCount: number;
  parts: Record<string, { eTag: string; sizeBytes: number }>;
}

function sanitizeKeySegment(raw: string): string {
  const normalized = raw.replace(/^\/+/, '');
  if (normalized.includes('..')) {
    throw new Error('Invalid media key path');
  }
  return normalized;
}

/**
 * Embedded local-disk multipart media store implementing the exact S3 multipart
 * lifecycle (init -> PUT part with ETag -> ListParts upload-status -> complete -> blob read)
 * so local dev and Playwright E2E run cleanly with zero Docker/Garage daemon.
 */
export class LocalDiskMediaStore implements MediaStore {
  readonly backend = 'local' as const;
  private readonly rootDir: string;

  constructor(rootDir: string) {
    this.rootDir = resolve(rootDir);
  }

  private uploadDir(uploadId: string): string {
    return join(this.rootDir, 'uploads', sanitizeKeySegment(uploadId));
  }

  private objectPath(s3Key: string): string {
    return join(this.rootDir, 'objects', sanitizeKeySegment(s3Key));
  }

  private metaPath(s3Key: string): string {
    return `${this.objectPath(s3Key)}.meta.json`;
  }

  async initMultipart(input: MultipartInitInput): Promise<MultipartInitResult> {
    const uploadId = randomUUID();
    const dir = this.uploadDir(uploadId);
    await mkdir(dir, { recursive: true });

    const manifest: LocalUploadManifest = {
      uploadId,
      s3Key: input.s3Key,
      shopId: input.shopId,
      mediaId: input.mediaId,
      mimeType: input.mimeType,
      partCount: Math.max(1, input.partCount),
      parts: {},
    };
    await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');

    const partUrls: MultipartPartUrl[] = [];
    for (let p = 1; p <= manifest.partCount; p += 1) {
      partUrls.push({
        partNumber: p,
        url: `/v1/media/multipart/${encodeURIComponent(uploadId)}/${p}`,
      });
    }

    return { uploadId, partUrls };
  }

  async uploadPart(
    uploadId: string,
    partNumber: number,
    data: Buffer,
  ): Promise<{ eTag: string; sizeBytes: number }> {
    if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      throw new Error(`Invalid partNumber ${partNumber}`);
    }
    const dir = this.uploadDir(uploadId);
    const manifestPath = join(dir, 'manifest.json');
    const manifestRaw = await readFile(manifestPath, 'utf8');
    const manifest = JSON.parse(manifestRaw) as LocalUploadManifest;

    const partFilename = `part-${String(partNumber).padStart(5, '0')}`;
    await writeFile(join(dir, partFilename), data);

    const md5 = createHash('md5').update(data).digest('hex');
    const eTag = `"${md5}"`;

    manifest.parts[String(partNumber)] = {
      eTag,
      sizeBytes: data.length,
    };
    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');

    return { eTag, sizeBytes: data.length };
  }

  async listParts(
    _s3Key: string,
    uploadId: string,
    _mediaId: string,
    totalParts?: number,
  ): Promise<{ uploadedParts: UploadedPartInfo[]; partUrls: MultipartPartUrl[] }> {
    const dir = this.uploadDir(uploadId);
    const manifestRaw = await readFile(join(dir, 'manifest.json'), 'utf8');
    const manifest = JSON.parse(manifestRaw) as LocalUploadManifest;

    const uploadedParts: UploadedPartInfo[] = Object.entries(manifest.parts)
      .map(([partKey, info]) => ({
        partNumber: Number.parseInt(partKey, 10),
        eTag: info.eTag,
        sizeBytes: info.sizeBytes,
      }))
      .sort((a, b) => a.partNumber - b.partNumber);

    const maxParts = Math.max(manifest.partCount, totalParts ?? 1);
    const partUrls: MultipartPartUrl[] = [];
    for (let p = 1; p <= maxParts; p += 1) {
      partUrls.push({
        partNumber: p,
        url: `/v1/media/multipart/${encodeURIComponent(uploadId)}/${p}`,
      });
    }

    return { uploadedParts, partUrls };
  }

  async completeMultipart(
    s3Key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; eTag: string }>,
    mimeType: string,
  ): Promise<CompletedObjectResult> {
    const dir = this.uploadDir(uploadId);
    const files = await readdir(dir);
    const partNums =
      parts.length > 0
        ? [...parts].sort((a, b) => a.partNumber - b.partNumber).map((p) => p.partNumber)
        : files
            .filter((f) => f.startsWith('part-'))
            .map((f) => Number.parseInt(f.slice(5), 10))
            .sort((a, b) => a - b);

    if (partNums.length === 0) {
      throw new Error('Cannot complete multipart upload with 0 uploaded parts');
    }

    const buffers: Buffer[] = [];
    for (const partNumber of partNums) {
      const partFilename = `part-${String(partNumber).padStart(5, '0')}`;
      const chunk = await readFile(join(dir, partFilename));
      buffers.push(chunk);
    }

    const combined = Buffer.concat(buffers);
    const objPath = this.objectPath(s3Key);
    await mkdir(dirname(objPath), { recursive: true });
    await writeFile(objPath, combined);

    const eTag = `"${createHash('md5').update(combined).digest('hex')}-${partNums.length}"`;
    await writeFile(
      this.metaPath(s3Key),
      JSON.stringify({ contentType: mimeType, eTag, byteSize: combined.length }),
      'utf8',
    );

    await rm(dir, { recursive: true, force: true });

    return { eTag, byteSize: combined.length };
  }

  async putObject(
    s3Key: string,
    data: Buffer,
    contentType: string,
  ): Promise<CompletedObjectResult> {
    const objPath = this.objectPath(s3Key);
    await mkdir(dirname(objPath), { recursive: true });
    await writeFile(objPath, data);
    const eTag = `"${createHash('md5').update(data).digest('hex')}"`;
    await writeFile(
      this.metaPath(s3Key),
      JSON.stringify({ contentType, eTag, byteSize: data.length }),
      'utf8',
    );
    return { eTag, byteSize: data.length };
  }

  async deleteObject(s3Key: string): Promise<void> {
    await Promise.allSettled([
      rm(this.objectPath(s3Key), { force: true }),
      rm(this.metaPath(s3Key), { force: true }),
    ]);
  }

  async readObject(s3Key: string): Promise<MediaObjectReadResult> {
    const objPath = this.objectPath(s3Key);
    const buffer = await readFile(objPath);
    let contentType = 'application/octet-stream';
    let eTag = `"${createHash('md5').update(buffer).digest('hex')}"`;

    try {
      const metaRaw = await readFile(this.metaPath(s3Key), 'utf8');
      const meta = JSON.parse(metaRaw) as { contentType?: string; eTag?: string };
      if (meta.contentType) contentType = meta.contentType;
      if (meta.eTag) eTag = meta.eTag;
    } catch {
      const st = await stat(objPath);
      if (st.size === 0) {
        contentType = 'application/octet-stream';
      }
    }

    return { buffer, contentType, eTag };
  }
}

/**
 * Minimal SigV4 S3/Garage client using Node's native crypto & fetch
 * so Compose deployments talk directly to Garage without heavy SDK bloat.
 */
export class S3MediaStore implements MediaStore {
  readonly backend = 's3' as const;
  private readonly endpoint: string;
  private readonly publicEndpoint: string;
  private readonly region: string;
  private readonly bucket: string;
  private readonly accessKeyId: string;
  private readonly secretAccessKey: string;

  constructor(config: {
    endpoint: string;
    publicEndpoint: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    secretAccessKey: string;
  }) {
    this.endpoint = config.endpoint.replace(/\/+$/, '');
    this.publicEndpoint = config.publicEndpoint.replace(/\/+$/, '');
    this.region = config.region;
    this.bucket = config.bucket;
    this.accessKeyId = config.accessKeyId;
    this.secretAccessKey = config.secretAccessKey;
  }

  private sha256Hex(data: Buffer | string): string {
    return createHash('sha256').update(data).digest('hex');
  }

  private hmac(key: Buffer | string, data: string): Buffer {
    return createHmac('sha256', key).update(data).digest();
  }

  private signingKey(dateStamp: string): Buffer {
    const kDate = this.hmac(`AWS4${this.secretAccessKey}`, dateStamp);
    const kRegion = this.hmac(kDate, this.region);
    const kService = this.hmac(kRegion, 's3');
    return this.hmac(kService, 'aws4_request');
  }

  private signHeaders(
    method: string,
    urlStr: string,
    extraHeaders: Record<string, string>,
    payloadHash: string,
  ): Record<string, string> {
    const url = new URL(urlStr);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);

    const headers: Record<string, string> = {
      host: url.host,
      'x-amz-date': amzDate,
      'x-amz-content-sha256': payloadHash,
      ...extraHeaders,
    };

    const sortedKeys = Object.keys(headers)
      .map((k) => k.toLowerCase())
      .sort();
    const canonicalHeaders = sortedKeys
      .map((k) => `${k}:${headers[k] ?? headers[Object.keys(headers).find((orig) => orig.toLowerCase() === k) ?? k] ?? ''}`.trim())
      .join('\n');
    const signedHeaders = sortedKeys.join(';');

    const queryPairs = Array.from(url.searchParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const canonicalRequest = [
      method.toUpperCase(),
      url.pathname,
      queryPairs,
      `${canonicalHeaders}\n`,
      signedHeaders,
      payloadHash,
    ].join('\n');

    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;
    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      this.sha256Hex(canonicalRequest),
    ].join('\n');

    const signature = createHmac('sha256', this.signingKey(dateStamp))
      .update(stringToSign)
      .digest('hex');

    return {
      ...headers,
      Authorization: `AWS4-HMAC-SHA256 Credential=${this.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
    };
  }

  private presignPutPart(s3Key: string, uploadId: string, partNumber: number): string {
    const base = new URL(`${this.publicEndpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(s3Key))}`);
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const dateStamp = amzDate.slice(0, 8);
    const credentialScope = `${dateStamp}/${this.region}/s3/aws4_request`;

    base.searchParams.set('partNumber', String(partNumber));
    base.searchParams.set('uploadId', uploadId);
    base.searchParams.set('X-Amz-Algorithm', 'AWS4-HMAC-SHA256');
    base.searchParams.set('X-Amz-Credential', `${this.accessKeyId}/${credentialScope}`);
    base.searchParams.set('X-Amz-Date', amzDate);
    base.searchParams.set('X-Amz-Expires', '900');
    base.searchParams.set('X-Amz-SignedHeaders', 'host');

    const queryPairs = Array.from(base.searchParams.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
      .join('&');

    const canonicalRequest = [
      'PUT',
      base.pathname,
      queryPairs,
      `host:${base.host}\n`,
      'host',
      'UNSIGNED-PAYLOAD',
    ].join('\n');

    const stringToSign = [
      'AWS4-HMAC-SHA256',
      amzDate,
      credentialScope,
      this.sha256Hex(canonicalRequest),
    ].join('\n');

    const signature = createHmac('sha256', this.signingKey(dateStamp))
      .update(stringToSign)
      .digest('hex');

    base.searchParams.set('X-Amz-Signature', signature);
    return base.toString();
  }

  async initMultipart(input: MultipartInitInput): Promise<MultipartInitResult> {
    const targetUrl = `${this.endpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(input.s3Key))}?uploads=`;
    const headers = this.signHeaders(
      'POST',
      targetUrl,
      { 'content-type': input.mimeType },
      this.sha256Hex(''),
    );
    const res = await fetch(targetUrl, { method: 'POST', headers });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`S3 CreateMultipartUpload failed (${res.status}): ${xml}`);
    }
    const match = /<UploadId>([^<]+)<\/UploadId>/.exec(xml);
    if (!match?.[1]) {
      throw new Error(`S3 CreateMultipartUpload missing UploadId: ${xml}`);
    }
    const uploadId = match[1];
    const partUrls: MultipartPartUrl[] = [];
    for (let p = 1; p <= Math.max(1, input.partCount); p += 1) {
      partUrls.push({
        partNumber: p,
        url: this.presignPutPart(input.s3Key, uploadId, p),
      });
    }
    return { uploadId, partUrls };
  }

  async uploadPart(): Promise<{ eTag: string; sizeBytes: number }> {
    throw new Error('Direct browser PUT uses presigned S3 URLs when MEDIA_BACKEND=s3');
  }

  async listParts(
    s3Key: string,
    uploadId: string,
    _mediaId: string,
    totalParts = 1,
  ): Promise<{ uploadedParts: UploadedPartInfo[]; partUrls: MultipartPartUrl[] }> {
    const targetUrl = `${this.endpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(s3Key))}?uploadId=${encodeURIComponent(uploadId)}`;
    const headers = this.signHeaders('GET', targetUrl, {}, this.sha256Hex(''));
    const res = await fetch(targetUrl, { method: 'GET', headers });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`S3 ListParts failed (${res.status}): ${xml}`);
    }

    const uploadedParts: UploadedPartInfo[] = [];
    const partRegex = /<Part>([\s\S]*?)<\/Part>/g;
    let partMatch: RegExpExecArray | null;
    while ((partMatch = partRegex.exec(xml)) !== null) {
      const block = partMatch[1] ?? '';
      const num = /<PartNumber>(\d+)<\/PartNumber>/.exec(block)?.[1];
      const eTag = /<ETag>([^<]+)<\/ETag>/.exec(block)?.[1];
      const size = /<Size>(\d+)<\/Size>/.exec(block)?.[1];
      if (num && eTag) {
        uploadedParts.push({
          partNumber: Number.parseInt(num, 10),
          eTag,
          sizeBytes: size ? Number.parseInt(size, 10) : 0,
        });
      }
    }

    const partUrls: MultipartPartUrl[] = [];
    for (let p = 1; p <= Math.max(1, totalParts); p += 1) {
      partUrls.push({
        partNumber: p,
        url: this.presignPutPart(s3Key, uploadId, p),
      });
    }

    return { uploadedParts, partUrls };
  }

  async completeMultipart(
    s3Key: string,
    uploadId: string,
    parts: Array<{ partNumber: number; eTag: string }>,
    _mimeType: string,
  ): Promise<CompletedObjectResult> {
    const sorted = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    const bodyXml = `<CompleteMultipartUpload>${sorted
      .map((p) => `<Part><PartNumber>${p.partNumber}</PartNumber><ETag>${p.eTag}</ETag></Part>`)
      .join('')}</CompleteMultipartUpload>`;
    const targetUrl = `${this.endpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(s3Key))}?uploadId=${encodeURIComponent(uploadId)}`;
    const headers = this.signHeaders(
      'POST',
      targetUrl,
      { 'content-type': 'application/xml' },
      this.sha256Hex(bodyXml),
    );
    const res = await fetch(targetUrl, { method: 'POST', headers, body: bodyXml });
    const xml = await res.text();
    if (!res.ok) {
      throw new Error(`S3 CompleteMultipartUpload failed (${res.status}): ${xml}`);
    }
    const eTag = /<ETag>([^<]+)<\/ETag>/.exec(xml)?.[1] ?? '"completed"';
    return { eTag, byteSize: 0 };
  }

  async putObject(
    s3Key: string,
    data: Buffer,
    contentType: string,
  ): Promise<CompletedObjectResult> {
    const targetUrl = `${this.endpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(s3Key))}`;
    const headers = this.signHeaders(
      'PUT',
      targetUrl,
      { 'content-type': contentType },
      this.sha256Hex(data),
    );
    const res = await fetch(targetUrl, { method: 'PUT', headers, body: new Uint8Array(data) });
    if (!res.ok) {
      throw new Error(`S3 PutObject failed (${res.status})`);
    }
    const eTag = res.headers.get('etag') ?? `"${createHash('md5').update(data).digest('hex')}"`;
    return { eTag, byteSize: data.length };
  }

  async deleteObject(s3Key: string): Promise<void> {
    const targetUrl = `${this.endpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(s3Key))}`;
    const headers = this.signHeaders('DELETE', targetUrl, {}, this.sha256Hex(''));
    await fetch(targetUrl, { method: 'DELETE', headers }).catch(() => undefined);
  }

  async readObject(s3Key: string): Promise<MediaObjectReadResult> {
    const targetUrl = `${this.endpoint}/${this.bucket}/${encodeURI(sanitizeKeySegment(s3Key))}`;
    const headers = this.signHeaders('GET', targetUrl, {}, this.sha256Hex(''));
    const res = await fetch(targetUrl, { method: 'GET', headers });
    if (!res.ok) {
      throw new Error(`S3 GetObject failed (${res.status})`);
    }
    const arrBuf = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrBuf),
      contentType: res.headers.get('content-type') ?? 'application/octet-stream',
      eTag: res.headers.get('etag') ?? '""',
    };
  }
}

export function createMediaStore(config: ApiConfig): MediaStore {
  if (
    config.mediaBackend === 's3' &&
    config.s3Endpoint &&
    config.s3AccessKeyId &&
    config.s3SecretAccessKey
  ) {
    return new S3MediaStore({
      endpoint: config.s3Endpoint,
      publicEndpoint: config.s3PublicEndpoint ?? config.s3Endpoint,
      region: config.s3Region,
      bucket: config.s3Bucket,
      accessKeyId: config.s3AccessKeyId,
      secretAccessKey: config.s3SecretAccessKey,
    });
  }
  return new LocalDiskMediaStore(config.mediaStorageDir);
}
