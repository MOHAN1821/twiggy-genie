import { rateLimitMessage } from './utils/errors.js';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { rateLimit } from 'express-rate-limit';
import { pinoHttp } from 'pino-http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import { env, resolvedLlmProvider } from './config/env.js';
import { logger } from './utils/logger.js';
import { authRouter, evalRouter, profileRouter } from './routes/auth.js';
import { dishRouter, metaRouter, restaurantRouter } from './routes/catalog.js';
import { cartRouter, groupRouter, notificationRouter, orderRouter } from './routes/orders.js';
import { startNotificationListener } from './services/notificationService.js';
import { adminRouter } from './routes/admin.js';
import { genieRouter } from './routes/genie.js';
import { geoRouter } from './routes/geo.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { mcpRouter } from '../../mcp-server/src/server.js';
import { ALL_TOOLS, mcpTools } from '../../mcp-server/src/tools.js';

export function createApp() {
  const app = express();
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
  const origins = env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
  app.use(
    cors({
      origin: origins.includes('*') ? true : origins,
      credentials: false,
      exposedHeaders: ['Mcp-Session-Id', 'WWW-Authenticate'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Mcp-Session-Id', 'Mcp-Protocol-Version', 'X-Admin-Key'],
    }),
  );
  app.use(express.json({ limit: '200kb' }));
  if (env.NODE_ENV !== 'test') app.use(pinoHttp({ logger, autoLogging: { ignore: (req: any) => req.url === '/api/health' } }));
  app.use(['/api', '/mcp'], rateLimit({ windowMs: 60_000, limit: env.NODE_ENV === 'test' ? 100_000 : env.RATE_LIMIT_PER_MIN, standardHeaders: 'draft-7', legacyHeaders: false, handler: rateLimitMessage('Too many requests. Please wait a minute and try again.') }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      service: 'Twiggy + Genie',
      db: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
      llmProvider: resolvedLlmProvider(),
      mcp: { endpoint: '/mcp', transport: 'streamable-http', tools: mcpTools().map((t) => t.name), genieTools: ALL_TOOLS.map((t) => t.name) },
    });
  });

  app.use('/api/auth', authRouter);
  app.use('/api/profile', profileRouter);
  app.use('/api/eval', evalRouter);
  app.use('/api/meta', metaRouter);
  app.use('/api/restaurants', restaurantRouter);
  app.use('/api/dishes', dishRouter);
  app.use('/api/cart', cartRouter);
  app.use('/api/group', groupRouter);
  app.use('/api/notifications', notificationRouter);
  startNotificationListener();
  app.use('/api/orders', orderRouter);
  app.use('/api/genie', genieRouter);
  app.use('/api/geo', geoRouter);
  app.use('/api/admin', adminRouter);
  app.use('/mcp', mcpRouter());
  app.use('/api', notFound);

  // Optional: serve the built frontend from the same origin (single Render service).
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.resolve(here, '../../frontend/dist'), path.resolve(here, '../../../frontend/dist')];
  const dist = candidates.find((p) => fs.existsSync(path.join(p, 'index.html')));
  if (dist) {
    app.use(express.static(dist, { index: false, maxAge: '1h' }));
    app.get(/^(?!\/api|\/mcp).*/, (_req, res) => res.sendFile(path.join(dist, 'index.html')));
  }
  app.use(notFound);
  app.use(errorHandler);
  return app;
}
