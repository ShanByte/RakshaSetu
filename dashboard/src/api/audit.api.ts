import { apiFetch } from './client';
import { AuditLog, Pagination } from '../types';

export interface AuditLogQueryParams {
  page?: number;
  limit?: number;
  action?: string;
  actorId?: string;
  startDate?: string;
  endDate?: string;
}

export async function getAuditLogs(
  params: AuditLogQueryParams = {}
): Promise<{ logs: AuditLog[]; pagination: Pagination }> {
  const searchParams = new URLSearchParams();
  if (params.page) searchParams.set('page', params.page.toString());
  if (params.limit) searchParams.set('limit', params.limit.toString());
  if (params.action) searchParams.set('action', params.action);
  if (params.actorId) searchParams.set('actorId', params.actorId);
  if (params.startDate) searchParams.set('startDate', params.startDate);
  if (params.endDate) searchParams.set('endDate', params.endDate);

  const queryString = searchParams.toString();
  const endpoint = `/audit-log${queryString ? `?${queryString}` : ''}`;

  const result = await apiFetch<{ logs: AuditLog[]; pagination: Pagination }>(endpoint);
  return result.data;
}
