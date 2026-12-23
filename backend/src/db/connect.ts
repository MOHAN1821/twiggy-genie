import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

mongoose.set('strictQuery', true);

export async function connectDb(uri: string): Promise<typeof mongoose> {
  const conn = await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
  logger.info({ db: conn.connection.name }, 'MongoDB connected');
  // Older databases have a non-sparse unique email index; phone-only users need the partial one.
  try {
    const { User } = await import('../models/User.js');
    await User.syncIndexes();
  } catch (e) {
    logger.warn({ err: e }, 'User index sync failed');
  }
  return conn;
}

export async function disconnectDb(): Promise<void> {
  await mongoose.disconnect();
}
