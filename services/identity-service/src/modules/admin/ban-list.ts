import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import Redis from 'ioredis';

/**
 * Publishes banned accounts so api-gateway rejects their access tokens before
 * they expire. Refresh sessions are already revoked, so a key only needs to
 * outlive the tokens issued before the ban. See contracts/authorization.md.
 */
@Injectable()
export class BanList implements OnModuleDestroy {
  private readonly redis: Redis;

  constructor(config: ConfigService) {
    this.redis = new Redis(config.getOrThrow<string>('redisUrl'), {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      commandTimeout: 2_000,
    });
  }

  async add(accountId: string, ttlSeconds: number): Promise<void> {
    await this.redis.set(banKey(accountId), '1', 'EX', ttlSeconds);
  }

  async remove(accountId: string): Promise<void> {
    await this.redis.del(banKey(accountId));
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}

function banKey(accountId: string): string {
  return `identity:banned:${accountId}`;
}
