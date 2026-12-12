import { createPrismaClient } from '../src/infrastructure/database/prisma-client.js';
import { seedAmbulances } from './seed/ambulances.js';

async function main(): Promise<void> {
  const prisma = createPrismaClient(process.env['DATABASE_URL'] ?? '');
  try {
    const result = await seedAmbulances(prisma);
    process.stdout.write(
      `Seeded ambulances: ${String(result.total)} total (${String(result.als)} ALS, ${String(result.bls)} BLS)\n`,
    );
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  process.stderr.write(`Seeding failed: ${message}\n`);
  process.exitCode = 1;
});
