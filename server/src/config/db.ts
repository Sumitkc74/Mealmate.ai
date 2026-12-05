import mongoose from 'mongoose';
import { env } from './env';
import { logger } from './logger';

/** The `hello` fields that prove transaction support. */
export interface MongoHello {
  /** Replica set name — present on replica-set members. */
  setName?: string;
  /** `isdbgrid` on a mongos (sharded cluster router). */
  msg?: string;
}

/**
 * Account deletion, grocery-to-pantry transfer, and backup restore
 * run in transactions, which standalone MongoDB rejects at write
 * time. Fail fast at startup instead of failing those flows later.
 */
export function assertTransactionSupport(hello: MongoHello): void {
  if (!hello.setName && hello.msg !== 'isdbgrid') {
    throw new Error(
      'MongoDB transaction support required: connected to a standalone ' +
        'mongod (no replica set). Account deletion, grocery-to-pantry ' +
        'transfer, and backup restore use transactions. Point MONGO_URI ' +
        'at a replica set (Atlas, docker compose, or ' +
        'server/scripts/dev-mongo.mjs — all single-node replica sets).'
    );
  }
}

export async function connectDB(uri: string = env.MONGO_URI): Promise<typeof mongoose> {
  mongoose.set('strictQuery', true);
  try {
    const conn = await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 10_000,
    });
    const hello = (await conn.connection.db
      ?.admin()
      .command({ hello: 1 })) as MongoHello | undefined;
    assertTransactionSupport(hello ?? {});
    logger.info(`✅ MongoDB connected: ${conn.connection.host}/${conn.connection.name}`);
    return conn;
  } catch (err) {
    logger.error({ err }, '❌ MongoDB connection error');
    // Do not leave a half-open connection behind on the topology
    // check (or any connect failure) — callers treat this as fatal.
    await mongoose.disconnect().catch(() => undefined);
    throw err;
  }
}

export async function disconnectDB(): Promise<void> {
  await mongoose.disconnect();
  logger.info('MongoDB disconnected');
}
