import jwt from 'jsonwebtoken';

const BUSINESS_BACKEND_URL = process.env.BUSINESS_BACKEND_URL || 'http://localhost:9000';
const JWT_SECRET = process.env.JWT_SECRET || '';
const SERVICE_BASE = '/api/v0/services/business-services';
const LOG = '[ServiceAPI]';

// ── Types ──────────────────────────────────────────────────

export interface UpdateServiceInput {
  businessId: number;
  serviceId: number;
  advertisedPrice?: number;
  realPrice?: number;
  name?: string;
  description?: string;
  pricingType?: string;
  duration?: number;
  isActive?: boolean;
  [key: string]: unknown;
}

export interface UpdateServiceResult {
  success: boolean;
  serviceId?: number;
  serviceName?: string;
  message: string;
  errorCode?: string;
}

export interface ListServicesResult {
  success: boolean;
  total?: number;
  services?: Array<{
    serviceId: number;
    name: string;
    advertisedPrice: number;
    realPrice: number;
    [key: string]: unknown;
  }>;
  message: string;
  errorCode?: string;
}

export interface CreateServiceInput {
  businessId: number;
  name: string;
  advertisedPrice?: number;
  realPrice?: number;
  duration?: number;
  category?: string;
  description?: string;
  [key: string]: unknown;
}

export interface CreateServiceResult {
  success: boolean;
  serviceId?: number;
  serviceName?: string;
  message: string;
  errorCode?: string;
}

// ── JWT ────────────────────────────────────────────────────

function signServiceToken(): string {
  if (!JWT_SECRET) throw new Error('JWT_SECRET not set — cannot call service API');
  return jwt.sign(
    { service: 'seo-service', action: 'service-management' },
    JWT_SECRET,
    { algorithm: 'HS256', expiresIn: '5m' },
  );
}

function authHeaders(): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    'Authorization': `Bearer ${signServiceToken()}`,
  };
}

// ── Update ─────────────────────────────────────────────────

export async function updateService(input: UpdateServiceInput): Promise<UpdateServiceResult> {
  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${SERVICE_BASE}/update`, {
      method: 'PUT',
      headers: authHeaders(),
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await res.json();

    if (res.ok && data.success) {
      console.log(`${LOG} Updated service ${data.data.serviceId} (${data.data.name}) for biz ${input.businessId}`);
      return {
        success: true,
        serviceId: data.data.serviceId,
        serviceName: data.data.name,
        message: `Service "${data.data.name}" updated successfully.`,
      };
    }

    console.warn(`${LOG} Update failed ${res.status}:`, data);
    return {
      success: false,
      message: data.error || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: any) {
    console.error(`${LOG} Update fetch failed:`, err.message);
    return { success: false, message: `Service API unreachable: ${err.message}` };
  }
}

// ── Create ──────────────────────────────────────────────────

export async function createService(input: CreateServiceInput): Promise<CreateServiceResult> {
  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${SERVICE_BASE}/create`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await res.json();

    if (res.ok && data.success) {
      console.log(`${LOG} Created service ${data.data?.serviceId ?? data.data?.id} for biz ${input.businessId}`);
      return {
        success: true,
        serviceId: data.data?.serviceId ?? data.data?.id,
        serviceName: data.data?.name ?? input.name,
        message: `Service "${input.name}" created successfully.`,
      };
    }

    console.warn(`${LOG} Create failed ${res.status}:`, data);
    return {
      success: false,
      message: data.error || data.message || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(`${LOG} Create fetch failed:`, msg);
    return { success: false, message: `Service API unreachable: ${msg}` };
  }
}

// ── List ────────────────────────────────────────────────────

export async function listServices(businessId: number): Promise<ListServicesResult> {
  try {
    const res = await fetch(`${BUSINESS_BACKEND_URL}${SERVICE_BASE}/list/${businessId}`, {
      method: 'GET',
      headers: authHeaders(),
      signal: AbortSignal.timeout(10_000),
    });

    const data = await res.json();

    if (res.ok && data.success) {
      return {
        success: true,
        total: data.total,
        services: data.data,
        message: `Found ${data.total} services.`,
      };
    }

    console.warn(`${LOG} List failed ${res.status}:`, data);
    return {
      success: false,
      message: data.error || `API returned ${res.status}`,
      errorCode: data.errorCode,
    };
  } catch (err: any) {
    console.error(`${LOG} List fetch failed:`, err.message);
    return { success: false, message: `Service API unreachable: ${err.message}` };
  }
}
