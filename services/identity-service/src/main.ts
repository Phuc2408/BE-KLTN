import 'reflect-metadata';
import { RequestMethod, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Response } from 'express';
import helmet from 'helmet';
import { AppModule } from './app.module';
import { GlobalExceptionFilter } from './shared/http/global-exception.filter';
import { RequestIdMiddleware, type RequestWithId } from './shared/http/request-id.middleware';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true });
  const config = app.get(ConfigService);

  // Sessions and audit events record the client address. Behind api-gateway the
  // socket address is the gateway's, so trust exactly the hops configured. With
  // more hops than real proxies, a client could forge its address.
  app.set('trust proxy', config.getOrThrow<number>('trustProxyHops'));

  app.setGlobalPrefix('api', {
    exclude: [
      { path: 'health', method: RequestMethod.GET },
      { path: 'internal/auth/ftisu/resolve', method: RequestMethod.POST },
      { path: 'internal/auth/resolve', method: RequestMethod.POST },
      { path: 'internal/auth/local/resolve', method: RequestMethod.POST },
    ],
  });
  const requestIdMiddleware = new RequestIdMiddleware();
  app.use((request: RequestWithId, response: Response, next: NextFunction) =>
    requestIdMiddleware.use(request, response, next),
  );
  app.use(helmet());
  app.enableCors({
    origin: config.getOrThrow<string[]>('corsOrigins'),
    credentials: true,
  });
  app.useGlobalPipes(
    new ValidationPipe({
      transform: true,
      whitelist: true,
      forbidNonWhitelisted: true,
      stopAtFirstError: false,
    }),
  );
  app.useGlobalFilters(new GlobalExceptionFilter());
  app.enableShutdownHooks();

  await app.listen(config.getOrThrow<number>('port'), '0.0.0.0');
}

void bootstrap();
