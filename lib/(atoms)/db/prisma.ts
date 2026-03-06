/**
 * Prisma Client Singleton
 *
 * Single shared instance for the entire application.
 * Uses Prisma 6 with native PostgreSQL support.
 * Vector operations (pgvector) use $queryRawUnsafe since Prisma
 * does not natively support the vector type.
 */

import { PrismaClient } from '@prisma/client';

let prismaClient: PrismaClient | null = null;

/**
 * Get or create PrismaClient instance (singleton)
 */
export function getPrismaClient(): PrismaClient {
  if (prismaClient) {
    return prismaClient;
  }

  prismaClient = new PrismaClient({
    log:
      process.env.NODE_ENV === 'development'
        ? ['warn', 'error']
        : ['error'],
  });

  console.log('[Prisma] Client initialized');
  return prismaClient;
}

/**
 * Default Prisma client instance.
 * Use this for most operations.
 */
export const db = getPrismaClient();

/**
 * Gracefully disconnect Prisma
 * Call this during application shutdown.
 */
export async function closePrismaConnection(): Promise<void> {
  if (prismaClient) {
    await prismaClient.$disconnect();
    prismaClient = null;
    console.log('[Prisma] Disconnected');
  }
}

// ============================================================================
// Vector Query Helpers (pgvector via raw SQL)
// ============================================================================

/**
 * Perform a cosine similarity search on a table with a vector column.
 *
 * @param table        - Fully qualified table name (e.g. "portal.user_memories")
 * @param vector       - Query embedding as number[]
 * @param limit        - Max results to return
 * @param filters      - Optional SQL WHERE clause fragment (e.g. `"user_id" = 'abc'`)
 * @param column       - Name of the vector column (default: "embedding")
 * @param selectClause - Explicit columns to SELECT (excluding vector & distance).
 *                        Use SQL aliases for camelCase mapping, e.g. `'id, user_id AS "userId"'`.
 *                        If omitted, falls back to `*` (will fail if Prisma can't deserialize the vector column).
 */
export async function vectorSearch<T = Record<string, unknown>>(
  table: string,
  vector: number[],
  limit: number,
  filters?: string,
  column = 'embedding',
  selectClause?: string,
): Promise<T[]> {
  const vectorStr = `[${vector.join(',')}]`;
  const where = filters ? `WHERE ${filters} AND ${column} IS NOT NULL` : `WHERE ${column} IS NOT NULL`;
  const distanceExpr = `(${column} OPERATOR(public.<=>) '${vectorStr}'::public.vector)`;
  const cols = selectClause ?? '*';

  const sql = `
    SELECT ${cols}, ${distanceExpr} AS distance
    FROM ${table}
    ${where}
    ORDER BY ${distanceExpr}
    LIMIT ${limit}
  `;

  return db.$queryRawUnsafe<T[]>(sql);
}

/**
 * Insert a row with a vector embedding using raw SQL.
 * Prisma cannot write Unsupported("vector") columns, so we use raw INSERT.
 *
 * @param table   - Fully qualified table name
 * @param columns - Object of column_name -> value (embedding excluded)
 * @param vector  - The embedding as number[]
 */
export async function insertWithVector(
  table: string,
  columns: Record<string, unknown>,
  vector: number[],
): Promise<void> {
  const keys = Object.keys(columns);
  const placeholders = keys.map((_, i) => `$${i + 1}`);
  const vectorStr = `[${vector.join(',')}]`;

  const sql = `
    INSERT INTO ${table} (${keys.join(', ')}, embedding)
    VALUES (${placeholders.join(', ')}, '${vectorStr}'::public.vector)
  `;

  await db.$executeRawUnsafe(sql, ...Object.values(columns));
}
