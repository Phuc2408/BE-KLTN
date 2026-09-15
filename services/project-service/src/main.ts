import 'reflect-metadata';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './shared/http';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // File saves carry whole .tex files; Express's 100 KB default is too small.
  app.useBodyParser('json', { limit: '5mb' });
  // Only /api is proxied by the gateway; /internal stays reachable to services alone.
  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'internal/projects/:projectId/members/:userId', method: RequestMethod.GET },
      { path: 'internal/projects/:projectId/compile-source', method: RequestMethod.GET },
      { path: 'internal/projects/:projectId/compile-result', method: RequestMethod.PUT },
    ],
  });
  app.useGlobalPipes(
    new ValidationPipe({ transform: true, whitelist: true, forbidNonWhitelisted: true }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.enableShutdownHooks();

  await app.listen(Number(process.env.PORT ?? 3002), '0.0.0.0');
}

void bootstrap();
