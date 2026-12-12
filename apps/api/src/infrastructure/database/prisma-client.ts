import { PrismaPg } from '@prisma/adapter-pg';

import { PrismaClient } from '../../generated/prisma/client.js';

/** Creates a Prisma Client using the node-postgres driver adapter required by Prisma 7. */
export function createPrismaClient(connectionString: string): PrismaClient {
  if (connectionString.length === 0) {
    throw new Error('A database connection string is required.');
  }
  return new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
}
