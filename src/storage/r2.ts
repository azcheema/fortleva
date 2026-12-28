import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

import type { R2Config } from "@/config";

import {
  assertStorageKey,
  CHECKSUM_HEADER,
  checksumOf,
  type HeadResult,
  type PresignGetOptions,
  type PresignPutOptions,
  type PresignedPut,
  type StorageTransport,
} from "./transport";

/**
 * Cloudflare R2 (EU jurisdiction) over the S3 API (SECURITY.md §5,
 * ARC-01). R2 has no presigned POST — hence no content-length-range
 * policy — so Content-Length, Content-Type and the file's SHA-256 are
 * signed INTO the PUT URL and the service HEAD-verifies the real size
 * before committing.
 * Downloads: response-content-disposition=attachment, always.
 */
export class R2Transport implements StorageTransport {
  readonly name = "r2" as const;
  private readonly client: S3Client;
  private readonly bucket: string;

  constructor(cfg: R2Config) {
    this.bucket = cfg.bucket;
    this.client = new S3Client({
      region: "auto",
      endpoint: cfg.endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId: cfg.accessKeyId, secretAccessKey: cfg.secretAccessKey },
      // Checksums only where S3 REQUIRES one (slice 122's review, before R2's
      // first real use). Since aws-sdk-js-v3 3.729 the default is WHEN_SUPPORTED,
      // which puts the CRC32 of an EMPTY body into every presigned PUT URL — the
      // browser then uploads the real file, and an S3-compatible store refuses
      // it for the mismatch. The one checksum an upload does carry is the file's
      // own (`presignPut`).
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      // A storage that has gone quiet must not hold a job, or a page, for good:
      // half a minute without a byte ends the request. Not `requestTimeout`,
      // which counts a large file's whole way.
      requestHandler: { connectionTimeout: 5_000, socketTimeout: 30_000 },
    });
  }

  async presignPut(key: string, opts: PresignPutOptions): Promise<PresignedPut> {
    assertStorageKey(key);
    const cmd = new PutObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ContentType: opts.contentType,
      ContentLength: opts.contentLength,
      ChecksumSHA256: checksumOf(opts.sha256),
    });
    // signableHeaders forces all three into the signature so a mismatching
    // upload is rejected by R2 itself. The fingerprint is what keeps the address
    // from being used twice: it stays good for its quarter of an hour, and without
    // it whoever holds it could put other bytes of the same length in the place of
    // a file somebody has opened already.
    const url = await getSignedUrl(this.client, cmd, {
      expiresIn: opts.expiresSec,
      signableHeaders: new Set(["content-type", "content-length", CHECKSUM_HEADER]),
      // The SDK moves an `x-amz-…` header into the address otherwise, where nothing R2
      // writes says that it is read. Of the checksum they say that a PUT may carry it
      // (release notes, 2023-06-16): one upload is tried by hand when the bucket is new.
      unhoistableHeaders: new Set([CHECKSUM_HEADER]),
    });
    return {
      url,
      headers: {
        "Content-Type": opts.contentType,
        "Content-Length": String(opts.contentLength),
        [CHECKSUM_HEADER]: checksumOf(opts.sha256),
      },
    };
  }

  async head(key: string): Promise<HeadResult | null> {
    assertStorageKey(key);
    try {
      const res = await this.client.send(new HeadObjectCommand({ Bucket: this.bucket, Key: key }));
      return { sizeBytes: Number(res.ContentLength ?? 0), etag: res.ETag };
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      const name = (e as { name?: string }).name;
      if (status === 404 || name === "NotFound" || name === "NoSuchKey") return null;
      throw e;
    }
  }

  async presignGet(key: string, opts: PresignGetOptions): Promise<string> {
    assertStorageKey(key);
    const cmd = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
      ResponseContentDisposition: opts.responseContentDisposition,
      ResponseContentType: opts.responseContentType,
    });
    return getSignedUrl(this.client, cmd, { expiresIn: opts.expiresSec });
  }

  async delete(key: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: key }));
  }

  async putObject(key: string, body: Uint8Array, contentType: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.byteLength,
      }),
    );
  }

  async getObject(key: string): Promise<Uint8Array | null> {
    assertStorageKey(key);
    try {
      const res = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!res.Body) return null;
      return await res.Body.transformToByteArray();
    } catch (e) {
      const status = (e as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
      const name = (e as { name?: string }).name;
      if (status === 404 || name === "NotFound" || name === "NoSuchKey") return null;
      throw e;
    }
  }

  async abortMultipart(key: string, uploadId: string): Promise<void> {
    assertStorageKey(key);
    await this.client.send(
      new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }),
    );
  }
}
