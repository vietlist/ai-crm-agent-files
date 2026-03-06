/**
 * SalonGrader API Client
 * 
 * Client for fetching salon business data from the SalonGrader API.
 * Implements JWT authentication, pagination, and filtering capabilities.
 * 
 * API Base URL: http://10.0.0.190:9019
 * Authentication: JWT Bearer token
 */

import { env } from '../config/env';

const LOG = '[SalonGraderAPI]';

// ── Types ──────────────────────────────────────────────────

export interface SalonGraderQueryParams {
  page?: number;
  limit?: number;
  email?: boolean | string;
  hasWebsite?: boolean;
  ratingMin?: number;
  ratingMax?: number;
  googleReviewCountMin?: number;
  positiveReviewsPercentMin?: number;
  state?: string;
  city?: string;
  search?: string;
  sort?: 'rating' | 'reviewCount' | 'name' | 'updatedAt';
  order?: 'asc' | 'desc';
}

export interface SalonGraderData {
  salonId: number;
  salonName: string;
  city: string;
  state: string;
  email: string | null;
  phone: string | null;
  googleRating: number | null;
  googleReviewCount: number;
  googlePrimaryCategory: string | null;
  hasWebsite: boolean;
  websiteUrl: string | null;
  websiteHttpsEnabled: boolean | null;
  reviewCount: number;
  averageRating: number | null;
  positiveReviewsPercent: number | null;
  operatingHours: string | null;
  dataCompleteness: number;
  lastUpdated: string;
}

export interface SalonGraderPagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasMore: boolean;
}

export interface SalonGraderMeta {
  timestamp: string;
  dataCompleteness: number;
}

export interface SalonGraderResponse {
  success: boolean;
  data: SalonGraderData[];
  pagination: SalonGraderPagination;
  meta: SalonGraderMeta;
}

export interface SalonGraderError {
  success: false;
  error: string;
  message: string;
}

// ── API Client ─────────────────────────────────────────────

/**
 * Fetch salon data from SalonGrader API with filtering and pagination
 */
export async function fetchSalonData(
  params: SalonGraderQueryParams = {}
): Promise<SalonGraderResponse> {
  const apiUrl = env.salonGrader.apiUrl;
  const apiToken = env.salonGrader.apiToken;

  if (!apiUrl) {
    throw new Error('SALON_GRADER_API_URL not configured');
  }

  if (!apiToken) {
    throw new Error('SALON_GRADER_API_TOKEN not configured');
  }

  // Build query string
  const queryParams = new URLSearchParams();
  
  if (params.page) queryParams.append('page', params.page.toString());
  if (params.limit) queryParams.append('limit', params.limit.toString());
  if (params.email !== undefined) {
    queryParams.append('email', typeof params.email === 'boolean' ? params.email.toString() : params.email);
  }
  if (params.hasWebsite !== undefined) queryParams.append('hasWebsite', params.hasWebsite.toString());
  if (params.ratingMin !== undefined) queryParams.append('ratingMin', params.ratingMin.toString());
  if (params.ratingMax !== undefined) queryParams.append('ratingMax', params.ratingMax.toString());
  if (params.googleReviewCountMin !== undefined) {
    queryParams.append('googleReviewCountMin', params.googleReviewCountMin.toString());
  }
  if (params.positiveReviewsPercentMin !== undefined) {
    queryParams.append('positiveReviewsPercentMin', params.positiveReviewsPercentMin.toString());
  }
  if (params.state) queryParams.append('state', params.state);
  if (params.city) queryParams.append('city', params.city);
  if (params.search) queryParams.append('search', params.search);
  if (params.sort) queryParams.append('sort', params.sort);
  if (params.order) queryParams.append('order', params.order);

  const url = `${apiUrl}/api/salon-grader?${queryParams.toString()}`;

  console.log(`${LOG} Fetching salon data: page=${params.page || 1}, limit=${params.limit || 50}`);

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(30000), // 30 second timeout
    });

    if (!response.ok) {
      const errorData = await response.json().catch(() => ({ error: 'Unknown error' }));
      console.error(`${LOG} API error ${response.status}:`, errorData);
      throw new Error(`SalonGrader API error (${response.status}): ${errorData.message || errorData.error || 'Unknown error'}`);
    }

    const data: SalonGraderResponse = await response.json();

    console.log(`${LOG} Fetched ${data.data.length} salons (total: ${data.pagination.total})`);

    return data;
  } catch (error) {
    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        console.error(`${LOG} Request timeout after 30s`);
        throw new Error('SalonGrader API request timeout');
      }
      console.error(`${LOG} Fetch failed:`, error.message);
      throw error;
    }
    throw new Error('SalonGrader API request failed');
  }
}

/**
 * Fetch a single page of salons with specific filters
 * 
 * Example usage for lead sync:
 * ```typescript
 * const salons = await fetchSalonsForOutreach({
 *   state: 'CA',
 *   ratingMax: 4.3,
 *   limit: 30,
 *   page: 1,
 * });
 * ```
 */
export async function fetchSalonsForOutreach(params: {
  state?: string;
  ratingMax?: number;
  limit?: number;
  page?: number;
}): Promise<SalonGraderData[]> {
  const response = await fetchSalonData({
    ...params,
    sort: 'rating',
    order: 'asc', // Lowest ratings first (highest priority)
  });

  return response.data;
}

/**
 * Test connection to SalonGrader API
 */
export async function testSalonGraderConnection(): Promise<boolean> {
  try {
    await fetchSalonData({ limit: 1, page: 1 });
    console.log(`${LOG} Connection test successful ✓`);
    return true;
  } catch (error) {
    console.error(`${LOG} Connection test failed:`, error);
    return false;
  }
}
