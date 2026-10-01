import { ApiResponseError } from '../types';

let currentAccessToken: string | null = null;
let onUnauthorizedCallback: (() => void) | null = null;

export function setAccessToken(token: string | null) {
  currentAccessToken = token;
}

export function getAccessToken(): string | null {
  return currentAccessToken;
}

export function setOnUnauthorized(callback: () => void) {
  onUnauthorizedCallback = callback;
}

const BASE_URL = import.meta.env.VITE_API_URL || '/api';

interface RequestOptions extends RequestInit {
  skipAuth?: boolean;
}

let isRefreshing = false;
let failedQueue: Array<{
  resolve: (value: any) => void;
  reject: (reason?: any) => void;
  options: RequestOptions;
  endpoint: string;
}> = [];

function processQueue(error: any, token: string | null = null) {
  failedQueue.forEach((prom) => {
    if (error) {
      prom.reject(error);
    } else {
      prom.options.headers = {
        ...prom.options.headers,
        Authorization: `Bearer ${token}`,
      };
      apiFetch(prom.endpoint, prom.options).then(prom.resolve).catch(prom.reject);
    }
  });

  failedQueue = [];
}

export async function apiFetch<T = any>(endpoint: string, options: RequestOptions = {}): Promise<{ data: T; headers: Headers; status: number }> {
  const url = endpoint.startsWith('http') ? endpoint : `${BASE_URL}${endpoint}`;
  const headers = new Headers(options.headers || {});

  if (!headers.has('Content-Type') && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }

  if (currentAccessToken && !options.skipAuth) {
    headers.set('Authorization', `Bearer ${currentAccessToken}`);
  }

  const fetchOptions: RequestInit = {
    ...options,
    headers,
    credentials: 'include', // Always send httpOnly refresh cookie
  };

  try {
    const response = await fetch(url, fetchOptions);

    // Extract rate limiting headers
    const retryAfter = response.headers.get('retry-after');
    const rateLimitPolicy = response.headers.get('ratelimit-policy') || response.headers.get('ratelimit');

    if (response.status === 401 && !options.skipAuth && !endpoint.includes('/refresh-token') && !endpoint.includes('/login')) {
      if (isRefreshing) {
        return new Promise((resolve, reject) => {
          failedQueue.push({ resolve, reject, options, endpoint });
        });
      }

      isRefreshing = true;

      try {
        const refreshRes = await fetch(`${BASE_URL}/refresh-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
        });

        if (refreshRes.ok) {
          const refreshData = await refreshRes.json();
          const newToken = refreshData.accessToken;
          setAccessToken(newToken);
          processQueue(null, newToken);

          // Retry original request
          headers.set('Authorization', `Bearer ${newToken}`);
          return apiFetch<T>(endpoint, { ...options, headers });
        } else {
          setAccessToken(null);
          const err = new Error('Session expired');
          processQueue(err, null);
          if (onUnauthorizedCallback) onUnauthorizedCallback();
          throw err;
        }
      } catch (refreshErr) {
        setAccessToken(null);
        processQueue(refreshErr, null);
        if (onUnauthorizedCallback) onUnauthorizedCallback();
        throw refreshErr;
      } finally {
        isRefreshing = false;
      }
    }

    if (!response.ok) {
      let errorBody: any = {};
      try {
        errorBody = await response.json();
      } catch {
        errorBody = { error: response.statusText || 'Request failed' };
      }

      const apiError: ApiResponseError = {
        error: errorBody.error || errorBody.message || 'Request failed',
        code: errorBody.code,
        status: response.status,
        retryAfterSeconds: retryAfter ? parseInt(retryAfter, 10) : undefined,
        rateLimitPolicy: rateLimitPolicy || undefined,
      };

      throw apiError;
    }

    const data = await response.json().catch(() => ({} as T));
    return { data, headers: response.headers, status: response.status };
  } catch (error: any) {
    if (error.status) {
      throw error;
    }
    throw {
      error: error.message || 'Network error',
      status: 0,
    } as ApiResponseError;
  }
}
