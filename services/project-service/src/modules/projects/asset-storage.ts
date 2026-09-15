import type { Readable } from 'node:stream';
import {
  CopyObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Injectable } from '@nestjs/common';
import { readEnv } from '../../shared/env';

/**
 * Asset bytes in S3-compatible storage (MinIO locally). An object is named by
 * its node id, so renaming or moving a node never touches storage.
 */
@Injectable()
export class AssetStorage {
  private readonly bucket = readEnv('ASSETS_BUCKET');
  private readonly s3 = new S3Client({
    endpoint: readEnv('S3_ENDPOINT'),
    region: process.env.S3_REGION ?? 'us-east-1',
    forcePathStyle: true, // MinIO serves buckets as paths, not subdomains
    credentials: {
      accessKeyId: readEnv('S3_ACCESS_KEY'),
      secretAccessKey: readEnv('S3_SECRET_KEY'),
    },
  });

  async put(nodeId: string, bytes: Buffer, contentType: string): Promise<void> {
    await this.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: nodeId,
        Body: bytes,
        ContentType: contentType,
      }),
    );
  }

  /** Returns `null` when the object is missing. */
  async get(nodeId: string): Promise<Readable | null> {
    try {
      const object = await this.s3.send(new GetObjectCommand({ Bucket: this.bucket, Key: nodeId }));
      return object.Body as Readable;
    } catch (error) {
      if (error instanceof NoSuchKey) return null;
      throw error;
    }
  }

  /**
   * A short-lived GET URL on the storage endpoint this service uses, which is
   * only reachable from the backend network.
   */
  downloadUrl(nodeId: string, expiresInSeconds: number): Promise<string> {
    return getSignedUrl(this.s3, new GetObjectCommand({ Bucket: this.bucket, Key: nodeId }), {
      expiresIn: expiresInSeconds,
    });
  }

  async copy(pairs: { from: string; to: string }[]): Promise<void> {
    for (const { from, to } of pairs) {
      await this.s3.send(
        new CopyObjectCommand({
          Bucket: this.bucket,
          CopySource: `${this.bucket}/${from}`,
          Key: to,
        }),
      );
    }
  }

  /**
   * Best effort: the nodes are already gone, so a failure only leaves an
   * unreachable object behind and must not fail the request.
   */
  async remove(nodeIds: string[]): Promise<void> {
    if (nodeIds.length === 0) return;
    try {
      await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: this.bucket,
          Delete: { Objects: nodeIds.map((Key) => ({ Key })), Quiet: true },
        }),
      );
    } catch (error) {
      console.error('Failed to remove asset objects', nodeIds, error);
    }
  }
}
