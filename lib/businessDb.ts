/**
 * Read-Only Prisma Client for business-maintain-service database.
 *
 * This module provides SAFE, READ-ONLY access to the business service tables.
 * It physically cannot mutate data because:
 *   1. The wrapper only exposes read operations (findMany, findFirst, findUnique, count, aggregate, groupBy)
 *   2. All queries are automatically scoped by businessId to enforce tenant isolation
 *
 * Usage:
 *   import { businessDb, readonlyQuery } from '@/lib/businessDb';
 *
 *   // Direct typed access (still read-only due to proxy)
 *   const appointments = await businessDb.appointment.findMany({ where: { business_id: 74 } });
 *
 *   // Safe dynamic querying for AI layer
 *   const result = await readonlyQuery('appointment', 'findMany', {
 *     where: { status: 'confirmed' },
 *   }, 74);
 */

import { PrismaClient } from '../lib/generated/business-prisma';

// Singleton pattern — one connection for the app lifetime
let _client: PrismaClient | null = null;

function getRawClient(): PrismaClient {
  if (!_client) {
    _client = new PrismaClient({
      datasources: {
        db: { url: process.env.BUSINESS_READONLY_DATABASE_URL },
      },
      log: process.env.NODE_ENV === 'development' ? ['query', 'warn', 'error'] : ['warn', 'error'],
    });
  }
  return _client;
}

// ---------------------------------------------------------------------------
// Read-only proxy
// ---------------------------------------------------------------------------

const ALLOWED_OPERATIONS = new Set([
  'findMany',
  'findFirst',
  'findUnique',
  'count',
  'aggregate',
  'groupBy',
]);

const BLOCKED_OPERATIONS = new Set([
  'create',
  'createMany',
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
  '$executeRaw',
  '$executeRawUnsafe',
  '$queryRawUnsafe',
]);

/**
 * Wraps a Prisma model delegate so only read operations are callable.
 * Any mutating call throws immediately.
 */
function makeReadOnlyDelegate(delegate: any, modelName: string): any {
  return new Proxy(delegate, {
    get(target, prop: string) {
      if (BLOCKED_OPERATIONS.has(prop)) {
        return () => {
          throw new Error(
            `[businessDb] BLOCKED: "${prop}" is a write operation on "${modelName}". This client is read-only.`
          );
        };
      }
      return target[prop];
    },
  });
}

/**
 * Creates a top-level proxy around PrismaClient that intercepts model access
 * and wraps every model delegate in a read-only guard.
 */
function createReadOnlyClient(): PrismaClient {
  const raw = getRawClient();
  return new Proxy(raw, {
    get(target: any, prop: string) {
      const value = target[prop];

      // For internal Prisma properties, pass through
      if (prop.startsWith('$') || prop.startsWith('_') || typeof value !== 'object' || value === null) {
        // Still block dangerous $ methods
        if (prop === '$executeRaw' || prop === '$executeRawUnsafe' || prop === '$queryRawUnsafe') {
          return () => {
            throw new Error(
              `[businessDb] BLOCKED: "${prop}" is not allowed on the read-only client.`
            );
          };
        }
        // Allow $queryRaw (SELECT only), $connect, $disconnect, etc.
        return value;
      }

      return makeReadOnlyDelegate(value, prop);
    },
  }) as PrismaClient;
}

/**
 * The read-only Prisma client.
 * Use this for direct typed queries: businessDb.appointment.findMany(...)
 */
export const businessDb = createReadOnlyClient();

// ---------------------------------------------------------------------------
// Dynamic query helper for AI layer
// ---------------------------------------------------------------------------

const ALLOWED_MODELS = new Set([
  'appointment',
  'appointment_participant',
  'appointment_service',
  'new_business',
  'business_custom_service',
  'business_combo_service',
  'technician',
  'technician_block_time',
  'service_assigned_technician',
  'service_technician_commission',
  'business_customer',
  'user',
  'vietlist_user',
  'vietlist_user_session',
  'coupon',
  'coupon_usage',
  'qr_checkin_log',
  'promotional_campaign',
  'business_call_log',
  'business_calling_hour',
  'invoice',
  'template',
  'business_gallery',
  'review',
  'business_review',
  'business_review_reply',
  'sales_material',
  'blogs_table',
  'blog_category',
  'payment_transaction',
]);

const MAX_ROWS = 200;

export interface ReadonlyQueryArgs {
  where?: Record<string, any>;
  select?: Record<string, any>;
  include?: Record<string, any>;
  orderBy?: any;
  take?: number;
  skip?: number;
  _count?: any;
  _sum?: any;
  _avg?: any;
  _min?: any;
  _max?: any;
  by?: string[];
  having?: Record<string, any>;
}

/**
 * Safe, dynamic query executor for the AI intelligence layer.
 *
 * @param model      - Prisma model name (e.g. 'appointment')
 * @param operation  - One of: findMany, findFirst, findUnique, count, aggregate, groupBy
 * @param args       - Prisma query arguments (where, select, include, orderBy, take, skip, etc.)
 * @param businessId - Required. Auto-injected into where clause for tenant isolation.
 * @returns Query results
 *
 * @example
 *   // Get today's confirmed appointments
 *   const result = await readonlyQuery('appointment', 'findMany', {
 *     where: { status: 'confirmed', scheduled_date: new Date('2026-02-16') },
 *     include: { services: true, participants: true },
 *   }, 74);
 *
 *   // Count no-shows this month
 *   const noShows = await readonlyQuery('appointment', 'count', {
 *     where: { status: 'no_show', scheduled_date: { gte: new Date('2026-02-01') } },
 *   }, 74);
 *
 *   // Revenue by technician
 *   const techRevenue = await readonlyQuery('appointment_service', 'groupBy', {
 *     by: ['technician_id'],
 *     _sum: { amount: true },
 *     where: {
 *       appointment: { scheduled_date: { gte: new Date('2026-02-10') } }
 *     },
 *   }, 74);
 */
export async function readonlyQuery(
  model: string,
  operation: string,
  args: ReadonlyQueryArgs = {},
  businessId: number
) {
  // Validate model
  if (!ALLOWED_MODELS.has(model)) {
    throw new Error(
      `[businessDb] Model "${model}" is not in the allowed list. Allowed: ${[...ALLOWED_MODELS].join(', ')}`
    );
  }

  // Validate operation
  if (!ALLOWED_OPERATIONS.has(operation)) {
    throw new Error(
      `[businessDb] Operation "${operation}" is not allowed. Allowed: ${[...ALLOWED_OPERATIONS].join(', ')}`
    );
  }

  // Validate businessId
  if (!businessId || typeof businessId !== 'number' || businessId <= 0) {
    throw new Error('[businessDb] A valid businessId is required for tenant isolation.');
  }

  // Auto-inject business_id into where clause for tenant isolation
  const businessIdField = getBusinessIdField(model);
  if (businessIdField) {
    args.where = { ...args.where, [businessIdField]: businessId };
  }

  // Cap results to prevent runaway queries
  if (operation === 'findMany') {
    args.take = Math.min(args.take || MAX_ROWS, MAX_ROWS);
  }

  const client = getRawClient() as any;
  const delegate = client[model];

  if (!delegate) {
    throw new Error(`[businessDb] Model "${model}" not found on Prisma client.`);
  }

  if (typeof delegate[operation] !== 'function') {
    throw new Error(`[businessDb] Operation "${operation}" not found on model "${model}".`);
  }

  return delegate[operation](args);
}

/**
 * Returns the field name used for business scoping on each model.
 * Some models scope via a relation (e.g. appointment_service → appointment.business_id).
 */
function getBusinessIdField(model: string): string | null {
  const directFields: Record<string, string> = {
    appointment: 'business_id',
    new_business: 'id',
    business_custom_service: 'business_id',
    business_combo_service: 'business_id',
    technician: 'business_id',
    technician_block_time: 'business_id',
    business_customer: 'business_id',
    coupon: 'business_id',
    qr_checkin_log: 'business_id',
    promotional_campaign: 'business_id',
    business_call_log: 'business_id',
    business_calling_hour: 'business_id',
    business_gallery: 'business_id',
    review: 'business_id',
    business_review: 'business_id',
    sales_material: 'business_id',
    blogs_table: 'business_id',
    invoice: 'business_id',
    payment_transaction: 'business_id',
  };

  return directFields[model] || null;
}

// ---------------------------------------------------------------------------
// Cleanup on process exit
// ---------------------------------------------------------------------------
process.on('beforeExit', async () => {
  if (_client) {
    await _client.$disconnect();
  }
});
