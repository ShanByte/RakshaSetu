import { apiFetch } from './client';
import { AuthUser } from '../types';

export interface RequestOtpResponse {
  message: string;
  retryAfterSeconds?: number;
  rateLimitPolicy?: string;
  devOtp?: string;
}

export interface LoginResponse {
  accessToken: string;
  user: AuthUser;
}

export async function requestOtp(phone: string): Promise<RequestOtpResponse> {
  const result = await apiFetch<{ message: string; devOtp?: string }>('/request-otp', {
    method: 'POST',
    body: JSON.stringify({ phone }),
    skipAuth: true,
  });

  const retryAfter = result.headers.get('retry-after');
  const rateLimitPolicy = result.headers.get('ratelimit-policy') || result.headers.get('ratelimit');

  return {
    message: result.data.message,
    retryAfterSeconds: retryAfter ? parseInt(retryAfter, 10) : undefined,
    rateLimitPolicy: rateLimitPolicy || undefined,
    devOtp: result.data.devOtp,
  };
}

export async function login(phone: string, otp: string): Promise<LoginResponse> {
  const result = await apiFetch<LoginResponse>('/login', {
    method: 'POST',
    body: JSON.stringify({ phone, otp }),
    skipAuth: true,
  });

  return result.data;
}

export interface RefreshTokenResponse {
  accessToken: string;
  user?: AuthUser;
}

export async function refreshToken(): Promise<RefreshTokenResponse> {
  const result = await apiFetch<RefreshTokenResponse>('/refresh-token', {
    method: 'POST',
    skipAuth: true,
  });

  return result.data;
}

export async function logout(): Promise<{ message: string }> {
  const result = await apiFetch<{ message: string }>('/logout', {
    method: 'POST',
  });

  return result.data;
}
