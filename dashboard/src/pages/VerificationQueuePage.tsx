import React, { useEffect, useState } from 'react';
import { getVerificationQueue, reviewVerificationRequest } from '../api/admin.api';
import { PendingUser } from '../types';
import { StatusBadge } from '../components/StatusBadge';
import { ConfirmModal } from '../components/ConfirmModal';
import { UserCheck, UserX, RefreshCw, AlertCircle, CheckCircle, Search, ShieldCheck } from 'lucide-react';

export const VerificationQueuePage: React.FC = () => {
  const [users, setUsers] = useState<PendingUser[]>([]);
  const [searchTerm, setSearchTerm] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Rejection confirmation modal state
  const [rejectModalOpen, setRejectModalOpen] = useState(false);
  const [userToReject, setUserToReject] = useState<PendingUser | null>(null);
  const [isProcessingAction, setIsProcessingAction] = useState(false);

  const fetchQueue = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await getVerificationQueue();
      setUsers(data);
    } catch (err: any) {
      setError(err.error || 'Failed to fetch verification queue');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchQueue();
  }, []);

  const handleApprove = async (user: PendingUser) => {
    setIsProcessingAction(true);
    setActionMessage(null);
    try {
      const res = await reviewVerificationRequest(user.id, 'APPROVE');
      setActionMessage({
        type: 'success',
        text: `Officer ${user.name} (${user.servicePpoId}) successfully approved. ${res.message}`,
      });
      await fetchQueue();
    } catch (err: any) {
      setActionMessage({
        type: 'error',
        text: err.error || `Failed to approve officer ${user.name}`,
      });
    } finally {
      setIsProcessingAction(false);
    }
  };

  const openRejectModal = (user: PendingUser) => {
    setUserToReject(user);
    setRejectModalOpen(true);
  };

  const handleConfirmReject = async () => {
    if (!userToReject) return;
    setIsProcessingAction(true);
    try {
      const res = await reviewVerificationRequest(userToReject.id, 'REJECT');
      setActionMessage({
        type: 'success',
        text: `Officer ${userToReject.name} (${userToReject.servicePpoId}) rejected. ${res.message}`,
      });
      setRejectModalOpen(false);
      setUserToReject(null);
      await fetchQueue();
    } catch (err: any) {
      setActionMessage({
        type: 'error',
        text: err.error || `Failed to reject officer ${userToReject.name}`,
      });
    } finally {
      setIsProcessingAction(false);
    }
  };

  const filteredUsers = users.filter(
    (u) =>
      u.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.servicePpoId.toLowerCase().includes(searchTerm.toLowerCase()) ||
      u.phone.includes(searchTerm)
  );

  return (
    <div className="space-y-6">
      {/* Top Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
            <ShieldCheck className="w-7 h-7 text-blue-400" />
            Personnel Verification Queue
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Review and vet defence personnel registrations awaiting HQ cryptographic clearance.
          </p>
        </div>
        <button
          onClick={fetchQueue}
          disabled={isLoading}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Queue
        </button>
      </div>

      {/* Notifications */}
      {actionMessage && (
        <div
          className={`p-4 rounded-xl border text-sm flex items-start gap-3 ${
            actionMessage.type === 'success'
              ? 'bg-emerald-950/80 border-emerald-800/80 text-emerald-200'
              : 'bg-red-950/80 border-red-800/80 text-red-200'
          }`}
        >
          {actionMessage.type === 'success' ? (
            <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          )}
          <span className="font-medium">{actionMessage.text}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-red-950/80 border border-red-800/80 text-red-200 text-sm flex items-center gap-3">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Search and Filters Bar */}
      <div className="bg-slate-900 border border-slate-800 p-4 rounded-xl flex items-center gap-4">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-3 text-slate-500" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filter by officer name, PPO ID, or phone number..."
            className="w-full bg-slate-800/90 border border-slate-700 pl-9 pr-4 py-2 rounded-lg text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="text-xs font-semibold text-slate-400 px-3 py-2 bg-slate-800 rounded-lg border border-slate-700 whitespace-nowrap">
          Pending: <span className="text-amber-400 font-bold">{users.length}</span>
        </div>
      </div>

      {/* Verification Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-300">
            <thead className="bg-slate-950/60 border-b border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <tr>
                <th scope="col" className="px-6 py-4">Service / PPO ID</th>
                <th scope="col" className="px-6 py-4">Officer Name</th>
                <th scope="col" className="px-6 py-4">Phone Number</th>
                <th scope="col" className="px-6 py-4">Status</th>
                <th scope="col" className="px-6 py-4">Registered At</th>
                <th scope="col" className="px-6 py-4 text-right">HQ Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {isLoading ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <RefreshCw className="w-6 h-6 animate-spin text-blue-500" />
                      <span>Loading pending registrations...</span>
                    </div>
                  </td>
                </tr>
              ) : filteredUsers.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-6 py-12 text-center text-slate-500">
                    {searchTerm ? 'No officers match your search query.' : 'No pending registrations in queue.'}
                  </td>
                </tr>
              ) : (
                filteredUsers.map((user) => (
                  <tr key={user.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="px-6 py-4 font-mono font-medium text-blue-400">
                      {user.servicePpoId}
                    </td>
                    <td className="px-6 py-4 font-semibold text-slate-100">
                      {user.name}
                    </td>
                    <td className="px-6 py-4 font-mono text-slate-400">
                      {user.phone}
                    </td>
                    <td className="px-6 py-4">
                      <StatusBadge status={user.status} />
                    </td>
                    <td className="px-6 py-4 text-xs text-slate-400 whitespace-nowrap">
                      {new Date(user.createdAt).toLocaleString()}
                    </td>
                    <td className="px-6 py-4 text-right whitespace-nowrap">
                      <div className="flex items-center justify-end gap-2">
                        <button
                          onClick={() => handleApprove(user)}
                          disabled={isProcessingAction}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-emerald-600/20 text-emerald-300 border border-emerald-500/30 hover:bg-emerald-600/40 transition-colors disabled:opacity-50"
                        >
                          <UserCheck className="w-3.5 h-3.5" />
                          Approve
                        </button>
                        <button
                          onClick={() => openRejectModal(user)}
                          disabled={isProcessingAction}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-600/20 text-red-300 border border-red-500/30 hover:bg-red-600/40 transition-colors disabled:opacity-50"
                        >
                          <UserX className="w-3.5 h-3.5" />
                          Reject
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Confirmation Modal for Reject Action (Clarification #4) */}
      <ConfirmModal
        isOpen={rejectModalOpen}
        title="Confirm Personnel Rejection"
        message={
          userToReject
            ? `Are you sure you want to REJECT officer "${userToReject.name}" (Service ID: ${userToReject.servicePpoId})? This will mark their status as REJECTED in the database and write an immutable audit log entry. This action cannot be undone.`
            : ''
        }
        confirmLabel="Confirm Rejection"
        cancelLabel="Cancel"
        isDestructive={true}
        isLoading={isProcessingAction}
        onConfirm={handleConfirmReject}
        onCancel={() => {
          setRejectModalOpen(false);
          setUserToReject(null);
        }}
      />
    </div>
  );
};
