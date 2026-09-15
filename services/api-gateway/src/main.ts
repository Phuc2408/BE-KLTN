import { existsSync } from 'node:fs';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { configureGateway, createRedisBanCheck } from './gateway';

async function bootstrap(): Promise<void> {
  if (existsSync('.env')) process.loadEnvFile('.env');

  // Bodies are streamed to services untouched, so they must not be parsed here.
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bodyParser: false });
  configureGateway(app, createRedisBanCheck());
  await app.listen(Number(process.env.PORT ?? 3000), '0.0.0.0');
}

void bootstrap();
