import React, { useEffect, useState } from 'react';
import { getAuditLogs, AuditLogQueryParams } from '../api/audit.api';
import { AuditLog, Pagination as PaginationType } from '../types';
import { Pagination } from '../components/Pagination';
import { RefreshCw, AlertCircle, Filter, ShieldAlert } from 'lucide-react';

export const AuditLogPage: React.FC = () => {
  const [logs, setLogs] = useState<AuditLog[]>([]);
  const [pagination, setPagination] = useState<PaginationType>({
    page: 1,
    limit: 15,
    total: 0,
    totalPages: 0,
  });
  const [filters, setFilters] = useState<AuditLogQueryParams>({
    page: 1,
    limit: 15,
    action: '',
    actorId: '',
  });

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchLogs = async (params: AuditLogQueryParams = filters) => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await getAuditLogs(params);
      setLogs(data.logs);
      setPagination(data.pagination);
    } catch (err: any) {
      setError(err.error || 'Failed to fetch audit records');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchLogs(filters);
  }, [filters.page]);

  const handleApplyFilter = (e: React.FormEvent) => {
    e.preventDefault();
    setFilters((prev) => ({ ...prev, page: 1 }));
    fetchLogs({ ...filters, page: 1 });
  };

  const handleResetFilter = () => {
    const reset = { page: 1, limit: 15, action: '', actorId: '' };
    setFilters(reset);
    fetchLogs(reset);
  };

  const handlePageChange = (newPage: number) => {
    setFilters((prev) => ({ ...prev, page: newPage }));
  };

  const getActionBadgeColor = (action: string) => {
    switch (action) {
      case 'USER_APPROVED':
        return 'bg-emerald-950/80 text-emerald-400 border-emerald-800/80';
      case 'USER_REJECTED':
        return 'bg-red-950/80 text-red-400 border-red-800/80';
      case 'GROUP_CREATED':
        return 'bg-blue-950/80 text-blue-400 border-blue-800/80';
      case 'GROUP_MEMBER_ADDED':
        return 'bg-indigo-950/80 text-indigo-400 border-indigo-800/80';
      case 'GROUP_MEMBER_REMOVED':
        return 'bg-amber-950/80 text-amber-400 border-amber-800/80';
      default:
        return 'bg-slate-800 text-slate-300 border-slate-700';
    }
  };

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
            <ShieldAlert className="w-7 h-7 text-blue-400" />
            Immutable Audit Trail
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Append-only chronological record of all administrative transactions, approvals, and membership changes.
          </p>
        </div>
        <button
          onClick={() => fetchLogs()}
          disabled={isLoading}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh Trail
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-red-950/80 border border-red-800/80 text-red-200 text-sm flex items-center gap-3">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Filter Toolbar */}
      <form
        onSubmit={handleApplyFilter}
        className="bg-slate-900 border border-slate-800 p-4 rounded-xl grid grid-cols-1 sm:grid-cols-3 md:grid-cols-4 gap-3 items-end"
      >
        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Action Type
          </label>
          <select
            value={filters.action || ''}
            onChange={(e) => setFilters({ ...filters, action: e.target.value })}
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-500"
          >
            <option value="">All Actions</option>
            <option value="USER_APPROVED">USER_APPROVED</option>
            <option value="USER_REJECTED">USER_REJECTED</option>
            <option value="GROUP_CREATED">GROUP_CREATED</option>
            <option value="GROUP_MEMBER_ADDED">GROUP_MEMBER_ADDED</option>
            <option value="GROUP_MEMBER_REMOVED">GROUP_MEMBER_REMOVED</option>
          </select>
        </div>

        <div>
          <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
            Actor CUID
          </label>
          <input
            type="text"
            value={filters.actorId || ''}
            onChange={(e) => setFilters({ ...filters, actorId: e.target.value })}
            placeholder="Filter by actor ID..."
            className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-500 font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>

        <div className="flex gap-2 sm:col-span-1 md:col-span-2">
          <button
            type="submit"
            className="flex-1 flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
          >
            <Filter className="w-4 h-4" />
            Apply Filter
          </button>
          <button
            type="button"
            onClick={handleResetFilter}
            className="px-3 py-2 text-sm font-medium text-slate-400 hover:text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
          >
            Reset
          </button>
        </div>
      </form>

      {/* Audit Log Table */}
      <div className="bg-slate-900 border border-slate-800 rounded-xl overflow-hidden shadow-xl">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm text-slate-300">
            <thead className="bg-slate-950/60 border-b border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <tr>
                <th scope="col" className="px-6 py-4">Timestamp (UTC/Local)</th>
                <th scope="col" className="px-6 py-4">Action</th>
                <th scope="col" className="px-6 py-4">Actor</th>
                <th scope="col" className="px-6 py-4">Target Resource</th>
                <th scope="col" className="px-6 py-4">Record ID</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {isLoading ? (
                <tr>
                  <td colSpan={5} className="px-6 py-12 text-center text-slate-500">
                    <div className="flex flex-col items-center justify-center gap-2">
                      <RefreshCw className="w-6 h-6 animate-spin text-blue-500" />
                      <span>Fetching audit trail...</span>
                    </div>
                  </td>
                </tr>
              ) : logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-6 py-12 text-center text-slate-500">
                    No audit records match the selected parameters.
                  </td>
                </tr>
              ) : (
                logs.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-800/40 transition-colors">
                    <td className="px-6 py-3.5 text-xs font-mono text-slate-400 whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                    <td className="px-6 py-3.5 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-mono font-semibold border ${getActionBadgeColor(
                          log.action
                        )}`}
                      >
                        {log.action}
                      </span>
                    </td>
                    <td className="px-6 py-3.5">
                      <div className="flex flex-col">
                        <span className="font-semibold text-slate-100">{log.actor?.name || 'System'}</span>
                        <span className="text-xs text-slate-500 font-mono">
                          {log.actor?.phone || log.actorId} ({log.actor?.role || 'SYSTEM'})
                        </span>
                      </div>
                    </td>
                    <td className="px-6 py-3.5 font-mono text-xs text-slate-400">
                      {log.targetId || 'N/A'}
                    </td>
                    <td className="px-6 py-3.5 font-mono text-[11px] text-slate-600 truncate max-w-[140px]">
                      {log.id}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <Pagination pagination={pagination} onPageChange={handlePageChange} />
      </div>
    </div>
  );
};
