import { apiFetch } from './client';
import { Group, GroupMember } from '../types';

export async function getGroups(): Promise<Group[]> {
  const result = await apiFetch<{ groups: Group[] }>('/groups');
  return result.data.groups;
}

export async function createGroup(name: string, groupKeyWrappedDefault?: string): Promise<Group> {
  const body: { name: string; groupKeyWrappedDefault?: string } = { name };
  if (groupKeyWrappedDefault && groupKeyWrappedDefault.trim().length > 0) {
    body.groupKeyWrappedDefault = groupKeyWrappedDefault.trim();
  }

  const result = await apiFetch<{ group: Group }>('/groups', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return result.data.group;
}

export async function addGroupMember(
  groupId: string,
  userId: string,
  wrappedGroupKey: string
): Promise<GroupMember> {
  const result = await apiFetch<{ member: GroupMember }>(`/groups/${groupId}/members`, {
    method: 'POST',
    body: JSON.stringify({ userId, wrappedGroupKey }),
  });
  return result.data.member;
}

export async function removeGroupMember(groupId: string, userId: string): Promise<{ message: string }> {
  const result = await apiFetch<{ message: string }>(`/groups/${groupId}/members/${userId}`, {
    method: 'DELETE',
  });
  return result.data;
}

export async function getGroupMemberKey(
  groupId: string,
  userId: string
): Promise<{ groupId: string; userId: string; wrappedGroupKey: string | null }> {
  const result = await apiFetch<{ groupId: string; userId: string; wrappedGroupKey: string | null }>(
    `/groups/${groupId}/members/${userId}/key`
  );
  return result.data;
}
