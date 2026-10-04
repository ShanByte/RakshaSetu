import { apiFetch } from './client';
import { ApprovedUser, PendingUser } from '../types';

export async function getVerificationQueue(): Promise<PendingUser[]> {
  const result = await apiFetch<{ users: PendingUser[] }>('/admin/verification-queue');
  return result.data.users;
}

export async function getApprovedUsers(): Promise<ApprovedUser[]> {
  const result = await apiFetch<{ users: ApprovedUser[] }>('/admin/users');
  return result.data.users;
}

export async function reviewVerificationRequest(
  userId: string,
  decision: 'APPROVE' | 'REJECT'
): Promise<{ message: string }> {
  const result = await apiFetch<{ message: string }>(`/admin/approve/${userId}`, {
    method: 'POST',
    body: JSON.stringify({ decision }),
  });
  return result.data;
}
