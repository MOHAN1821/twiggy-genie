import { env, resolvedLlmProvider } from './config/env.js';
import { connectDb, disconnectDb } from './db/connect.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';
import { recoverKitchenQueue, startOrderSimulator, stopOrderSimulator } from './services/orderService.js';
import { Restaurant } from './models/Restaurant.js';
import { ensureStoreCatalog, removeLegacyDemoKitchens } from './services/storeCatalog.js';

async function main() {
  await connectDb(env.MONGODB_URI);
  const restaurants = await Restaurant.estimatedDocumentCount();
  if (!restaurants) logger.warn('No restaurants in the database. Run `npm run dataset:import` (see README).');
  await removeLegacyDemoKitchens();
  await ensureStoreCatalog();
  // warm the in-memory catalogue in the background so the first searches don't wait for the database
  void import('./services/catalogCache.js').then((m) => m.warmCatalog()).then((r) => logger.info(r, 'catalogue cache warmed')).catch((e) => logger.warn({ err: (e as Error).message }, 'catalogue warm-up failed (searches will load on demand)'));
  const requeued = await recoverKitchenQueue();
  if (requeued) logger.info({ requeued }, 'kitchen queue restored after restart');
  startOrderSimulator();
  const app = createApp();
  const server = app.listen(env.PORT, () => {
    logger.info({ port: env.PORT, llm: resolvedLlmProvider(), restaurants }, `Twiggy + Genie API listening on :${env.PORT} (MCP at /mcp)`);
  });
  const shutdown = async (sig: string) => {
    logger.info({ sig }, 'shutting down');
    stopOrderSimulator();
    server.close();
    await disconnectDb();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((e) => {
  logger.fatal({ err: e }, 'failed to start');
  process.exit(1);
});
