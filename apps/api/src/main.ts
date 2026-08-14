import { Logger, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    // Meta signs the exact bytes it sent; the signature guard needs them intact.
    rawBody: true,
    logger: ['error', 'warn', 'log'],
  });

  // Versioned from day one: /api/v1/... costs nothing now and saves a painful
  // migration once web, admin and the bot all depend on these endpoints.
  app.setGlobalPrefix('api');
  app.enableVersioning({ type: VersioningType.URI, defaultVersion: '1' });

  app.enableCors({
    origin: process.env.NODE_ENV === 'production' ? [/\.espaciosconpiscina\.com$/] : true,
    credentials: true,
    exposedHeaders: ['x-correlation-id'],
  });

  if (process.env.NODE_ENV !== 'production') {
    const config = new DocumentBuilder()
      .setTitle('Espacios Con Piscina API')
      .setDescription('Public site, admin panel and WhatsApp bot backend')
      .setVersion('1.0')
      .addBearerAuth()
      .build();
    SwaggerModule.setup('docs', app, SwaggerModule.createDocument(app, config));
  }

  const port = Number(process.env.API_PORT ?? 3333);
  await app.listen(port);

  const logger = new Logger('Bootstrap');
  logger.log(`API listening on http://localhost:${port}/api/v1`);
  if (process.env.NODE_ENV !== 'production') {
    logger.log(`Swagger docs on http://localhost:${port}/docs`);
  }
}

void bootstrap();
