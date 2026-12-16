import { NestFactory } from '@nestjs/core';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { gzipSync } from 'zlib';

// Task 36: background jobs (e-GP sync, auto-read) log unexpected rejections instead of crashing
process.on('unhandledRejection', (e: any) => console.error('Unhandled rejection:', e?.message ?? e));

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // large Excel imports (e.g. a BOQ of a few thousand lines) — default is 100 kB
  app.useBodyParser('json', { limit: '5mb' });

  // Task 35: gzip larger GET responses. The tenders list for a workspace that follows the whole
  // e-GP feed is several MB of JSON; compressed it is roughly a tenth of that, which is most of
  // the wait on a slow connection. Node's own zlib — no extra package.
  app.use((req: any, res: any, next: any) => {
    if (req.method !== 'GET' || !/\bgzip\b/.test(String(req.headers['accept-encoding'] ?? ''))) return next();
    const send = res.send.bind(res);
    res.send = (body: any) => {
      if (typeof body === 'string' && body.length > 2048 && !res.getHeader('Content-Encoding')) {
        const zipped = gzipSync(Buffer.from(body), { level: 6 });
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Vary', 'Accept-Encoding');
        res.removeHeader('Content-Length');
        if (!res.getHeader('Content-Type')) res.setHeader('Content-Type', 'application/json; charset=utf-8');
        return send(zipped);
      }
      return send(body);
    };
    next();
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableCors({
    origin: [
      'http://localhost:4200',
      'https://app.procurenepal.com',
      'https://procurenepal.com',
      'https://www.procurenepal.com',
    ],
    credentials: true,
  });

  const port = process.env.PORT || 3000;
  await app.listen(port);
  console.log(`🚀 ProcureNepal API running on http://localhost:${port}`);
}
bootstrap();
