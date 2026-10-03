export type UserRole = 'ADMIN' | 'USER';
export type UserStatus = 'PENDING' | 'APPROVED' | 'REJECTED';

export interface AuthUser {
  id: string;
  name: string;
  phone: string;
  role: UserRole;
}

export interface PendingUser {
  id: string;
  servicePpoId: string;
  name: string;
  phone: string;
  status: 'PENDING';
  createdAt: string;
}

export interface ApprovedUser {
  id: string;
  servicePpoId: string;
  name: string;
  phone: string;
  role: UserRole;
  status: 'APPROVED';
  createdAt: string;
}

export interface Group {
  id: string;
  name: string;
  createdBy: string;
  groupKeyWrappedDefault: string | null;
  createdAt: string;
  memberCount: number;
}

export interface GroupMember {
  groupId: string;
  userId: string;
  wrappedGroupKey: string | null;
  joinedAt?: string;
}

export interface AuditLogActor {
  id: string;
  name: string;
  phone: string;
  role: string;
}

export interface AuditLog {
  id: string;
  actorId: string;
  action: string;
  targetId: string | null;
  timestamp: string;
  actor: AuditLogActor;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ApiResponseError {
  error: string;
  code?: string;
  status: number;
  retryAfterSeconds?: number;
  rateLimitPolicy?: string;
}
