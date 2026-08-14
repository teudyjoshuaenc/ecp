import {
  CreateBucketCommand,
  HeadBucketCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * S3-compatible storage (MinIO locally, S3/R2 in production). Falls back to the
 * local filesystem when no credentials are configured, so the WhatsApp flow is
 * fully testable offline.
 */
@Injectable()
export class MediaStorageService implements OnModuleInit {
  private readonly logger = new Logger(MediaStorageService.name);
  private client?: S3Client;
  private readonly localRoot = path.resolve(process.cwd(), '.local-media');

  constructor(private readonly config: ConfigService) {}

  async onModuleInit() {
    const accessKeyId = this.config.get<string>('S3_ACCESS_KEY_ID');
    const secretAccessKey = this.config.get<string>('S3_SECRET_ACCESS_KEY');

    if (!accessKeyId || !secretAccessKey) {
      this.logger.warn('S3 credentials not set — media falls back to local disk');
      return;
    }

    this.client = new S3Client({
      region: this.config.get<string>('S3_REGION', 'us-east-1'),
      endpoint: this.config.get<string>('S3_ENDPOINT') || undefined,
      // Env validation already coerced this to a boolean, so comparing against
      // the string 'true' silently disabled it — and MinIO then gets addressed
      // virtual-host style as bucket.localhost, which does not resolve.
      forcePathStyle: this.config.get<boolean>('S3_FORCE_PATH_STYLE') === true,
      credentials: { accessKeyId, secretAccessKey },
    });

    await this.ensureBucket();
  }

  /**
   * A fresh MinIO volume has no buckets, so the first upload fails with a
   * NoSuchBucket that reads like a credentials problem. Create it once on boot.
   */
  private async ensureBucket() {
    const Bucket = this.config.get<string>('S3_BUCKET', 'ecp-media');
    try {
      await this.client!.send(new HeadBucketCommand({ Bucket }));
    } catch {
      try {
        await this.client!.send(new CreateBucketCommand({ Bucket }));
        this.logger.log(`Created media bucket "${Bucket}"`);
      } catch (error) {
        this.logger.error(
          `Could not create bucket "${Bucket}": ${error instanceof Error ? error.message : error}`,
        );
      }
    }
  }

  async put(key: string, body: Buffer, contentType: string): Promise<string> {
    const finalKey = `${key}${this.extensionFor(contentType)}`;

    if (!this.client) {
      const target = path.join(this.localRoot, finalKey);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, body);
      return `file://${target}`;
    }

    await this.client.send(
      new PutObjectCommand({
        Bucket: this.config.getOrThrow<string>('S3_BUCKET'),
        Key: finalKey,
        Body: body,
        ContentType: contentType,
      }),
    );

    return finalKey;
  }

  private extensionFor(contentType: string): string {
    const map: Record<string, string> = {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
      'video/mp4': '.mp4',
      'application/pdf': '.pdf',
      'audio/ogg': '.ogg',
    };
    return map[contentType] ?? '';
  }
}
