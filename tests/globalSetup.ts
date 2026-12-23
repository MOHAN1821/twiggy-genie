/**
 * Starts a throw-away MongoDB replica set (transactions need a replica set) for the whole test run.
 * Uses MONGOMS_SYSTEM_BINARY if set (offline/CI), otherwise mongodb-memory-server downloads mongod.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MongoMemoryReplSet } from 'mongodb-memory-server-core';

let rs: MongoMemoryReplSet | null = null;
export const URI_FILE = path.join(os.tmpdir(), 'twiggy-test-mongo-uri');

export async function setup() {
  if (process.env.TEST_MONGODB_URI) {
    fs.writeFileSync(URI_FILE, process.env.TEST_MONGODB_URI);
    return;
  }
  rs = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger', configSettings: { electionTimeoutMillis: 5000, heartbeatIntervalMillis: 500 } } });
  fs.writeFileSync(URI_FILE, rs.getUri());
}

export async function teardown() {
  if (rs) await rs.stop();
  try {
    fs.unlinkSync(URI_FILE);
  } catch {
    /* ignore */
  }
}
