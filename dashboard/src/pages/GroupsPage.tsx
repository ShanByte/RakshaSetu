import React, { useEffect, useState } from 'react';
import {
  getGroups,
  createGroup,
  addGroupMember,
  removeGroupMember,
  getGroupMemberKey,
} from '../api/groups.api';
import { Group } from '../types';
import { Modal } from '../components/Modal';
import { ConfirmModal } from '../components/ConfirmModal';
import {
  Users,
  Plus,
  UserPlus,
  Trash2,
  Key,
  RefreshCw,
  AlertCircle,
  CheckCircle,
  Search,
  Shield,
  Copy,
  Check,
} from 'lucide-react';

export const GroupsPage: React.FC = () => {
  const [groups, setGroups] = useState<Group[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const [searchTerm, setSearchTerm] = useState('');

  // Create Group Modal State
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupDefaultKey, setNewGroupDefaultKey] = useState('');
  const [isSubmittingGroup, setIsSubmittingGroup] = useState(false);

  // Add Member Modal State (Clarification #2)
  const [addMemberModalOpen, setAddMemberModalOpen] = useState(false);
  const [selectedGroup, setSelectedGroup] = useState<Group | null>(null);
  const [memberUserId, setMemberUserId] = useState('');
  const [memberWrappedKey, setMemberWrappedKey] = useState('');
  const [isSubmittingMember, setIsSubmittingMember] = useState(false);

  // Remove Member Confirm Modal
  const [removeModalOpen, setRemoveModalOpen] = useState(false);
  const [memberToRemove, setMemberToRemove] = useState<{ group: Group; userId: string } | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);

  // Inspect Key Modal (Clarification #1)
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [inspectedKeyData, setInspectedKeyData] = useState<{
    groupId: string;
    userId: string;
    key: string | null;
  } | null>(null);
  const [keyCopied, setKeyCopied] = useState(false);

  const fetchGroups = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await getGroups();
      setGroups(data);
    } catch (err: any) {
      setError(err.error || 'Failed to fetch groups');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchGroups();
  }, []);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newGroupName.trim()) return;
    setIsSubmittingGroup(true);
    setNotification(null);

    try {
      const created = await createGroup(newGroupName, newGroupDefaultKey);
      setNotification({
        type: 'success',
        message: `Tactical Group "${created.name}" created successfully.`,
      });
      setNewGroupName('');
      setNewGroupDefaultKey('');
      setCreateModalOpen(false);
      await fetchGroups();
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.error || 'Failed to create group',
      });
    } finally {
      setIsSubmittingGroup(false);
    }
  };

  const handleOpenAddMember = (group: Group) => {
    setSelectedGroup(group);
    setMemberUserId('');
    // Pre-fill with a valid Base64 dummy key for ease of testing
    setMemberWrappedKey('');
    setAddMemberModalOpen(true);
  };

  const handleInsertDummyKey = () => {
    // Generate valid base64 test string for testing purposes
    const dummyKey = btoa(`test-key-group-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`);
    setMemberWrappedKey(dummyKey);
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedGroup || !memberUserId.trim() || !memberWrappedKey.trim()) return;
    setIsSubmittingMember(true);
    setNotification(null);

    try {
      await addGroupMember(selectedGroup.id, memberUserId.trim(), memberWrappedKey.trim());
      setNotification({
        type: 'success',
        message: `User ${memberUserId} successfully enrolled into "${selectedGroup.name}".`,
      });
      setAddMemberModalOpen(false);
      setMemberUserId('');
      setMemberWrappedKey('');
      await fetchGroups();
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.error || 'Failed to enroll member in group',
      });
    } finally {
      setIsSubmittingMember(false);
    }
  };

  const handleConfirmRemoveMember = async () => {
    if (!memberToRemove) return;
    setIsRemoving(true);
    setNotification(null);

    try {
      await removeGroupMember(memberToRemove.group.id, memberToRemove.userId);
      setNotification({
        type: 'success',
        message: `Member ${memberToRemove.userId} removed from "${memberToRemove.group.name}".`,
      });
      setRemoveModalOpen(false);
      setMemberToRemove(null);
      await fetchGroups();
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.error || 'Failed to remove group member',
      });
    } finally {
      setIsRemoving(false);
    }
  };

  const handleInspectKey = async (groupId: string, userId: string) => {
    if (!userId.trim()) return;
    try {
      const data = await getGroupMemberKey(groupId, userId.trim());
      setInspectedKeyData({
        groupId: data.groupId,
        userId: data.userId,
        key: data.wrappedGroupKey,
      });
      setKeyModalOpen(true);
    } catch (err: any) {
      setNotification({
        type: 'error',
        message: err.error || 'Could not retrieve member key',
      });
    }
  };

  const handleCopyKey = () => {
    if (inspectedKeyData?.key) {
      navigator.clipboard.writeText(inspectedKeyData.key);
      setKeyCopied(true);
      setTimeout(() => setKeyCopied(false), 2000);
    }
  };

  const filteredGroups = groups.filter((g) =>
    g.name.toLowerCase().includes(searchTerm.toLowerCase())
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-white flex items-center gap-2.5">
            <Users className="w-7 h-7 text-blue-400" />
            Tactical Group Management
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Form operational units, manage cryptographic membership, and inspect provisioning.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={fetchGroups}
            disabled={isLoading}
            className="inline-flex items-center gap-2 px-3 py-2 text-sm font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 border border-slate-700 rounded-lg transition-colors disabled:opacity-50"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            onClick={() => setCreateModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg shadow-lg shadow-blue-950/40 transition-colors"
          >
            <Plus className="w-4 h-4" />
            Create Group
          </button>
        </div>
      </div>

      {/* Notifications */}
      {notification && (
        <div
          className={`p-4 rounded-xl border text-sm flex items-start gap-3 ${
            notification.type === 'success'
              ? 'bg-emerald-950/80 border-emerald-800/80 text-emerald-200'
              : 'bg-red-950/80 border-red-800/80 text-red-200'
          }`}
        >
          {notification.type === 'success' ? (
            <CheckCircle className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-5 h-5 text-red-400 shrink-0 mt-0.5" />
          )}
          <span className="font-medium">{notification.message}</span>
        </div>
      )}

      {error && (
        <div className="p-4 rounded-xl bg-red-950/80 border border-red-800/80 text-red-200 text-sm flex items-center gap-3">
          <AlertCircle className="w-5 h-5 text-red-400 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* Search Bar */}
      <div className="bg-slate-900 border border-slate-800 p-4 rounded-xl flex items-center gap-4">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-3 text-slate-500" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search tactical groups by title..."
            className="w-full bg-slate-800/90 border border-slate-700 pl-9 pr-4 py-2 rounded-lg text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
          />
        </div>
        <div className="text-xs font-semibold text-slate-400 px-3 py-2 bg-slate-800 rounded-lg border border-slate-700">
          Total Groups: <span className="text-blue-400 font-bold">{groups.length}</span>
        </div>
      </div>

      {/* Groups Grid / List */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
        {isLoading ? (
          <div className="col-span-full py-16 text-center text-slate-500">
            <RefreshCw className="w-6 h-6 animate-spin mx-auto mb-2 text-blue-500" />
            Loading tactical groups...
          </div>
        ) : filteredGroups.length === 0 ? (
          <div className="col-span-full py-16 text-center text-slate-500 bg-slate-900/40 rounded-xl border border-slate-800/80">
            No tactical groups found. Click "Create Group" to establish one.
          </div>
        ) : (
          filteredGroups.map((group) => (
            <div
              key={group.id}
              className="bg-slate-900 border border-slate-800 rounded-xl p-5 shadow-lg hover:border-slate-700 transition-all flex flex-col justify-between"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div className="p-2 rounded-lg bg-blue-600/15 text-blue-400 border border-blue-500/20">
                    <Shield className="w-5 h-5" />
                  </div>
                  <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-semibold bg-slate-800 text-slate-300 border border-slate-700">
                    {group.memberCount} {group.memberCount === 1 ? 'Member' : 'Members'}
                  </span>
                </div>

                <h3 className="mt-3 text-lg font-bold text-slate-100">{group.name}</h3>
                <p className="text-xs font-mono text-slate-500 truncate mt-0.5">ID: {group.id}</p>

                <div className="mt-4 pt-3 border-t border-slate-800/80 space-y-1.5 text-xs text-slate-400">
                  <div className="flex justify-between">
                    <span>Default Key:</span>
                    <span className="font-mono text-slate-300">
                      {group.groupKeyWrappedDefault ? 'Provisioned (Base64)' : 'None'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Established:</span>
                    <span>{new Date(group.createdAt).toLocaleDateString()}</span>
                  </div>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="mt-5 pt-4 border-t border-slate-800 flex items-center justify-between gap-2">
                <button
                  onClick={() => handleOpenAddMember(group)}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-blue-300 bg-blue-950/60 hover:bg-blue-900/60 border border-blue-800/60 rounded-lg transition-colors"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Add Member
                </button>
                <button
                  onClick={() => {
                    const uid = prompt(`Enter User ID to remove from "${group.name}":`);
                    if (uid && uid.trim()) {
                      setMemberToRemove({ group, userId: uid.trim() });
                      setRemoveModalOpen(true);
                    }
                  }}
                  className="p-1.5 text-slate-400 hover:text-red-400 hover:bg-red-950/40 rounded-lg border border-slate-800 hover:border-red-800/60 transition-colors"
                  title="Remove member from group"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
                <button
                  onClick={() => {
                    const uid = prompt(`Enter Member User ID to inspect key for "${group.name}":`);
                    if (uid && uid.trim()) {
                      handleInspectKey(group.id, uid.trim());
                    }
                  }}
                  className="p-1.5 text-slate-400 hover:text-amber-400 hover:bg-amber-950/40 rounded-lg border border-slate-800 hover:border-amber-800/60 transition-colors"
                  title="Inspect Wrapped Group Key (GET /groups/:id/members/:userId/key)"
                >
                  <Key className="w-4 h-4" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Modal: Create Group */}
      <Modal isOpen={createModalOpen} onClose={() => setCreateModalOpen(false)} title="Establish New Tactical Group">
        <form onSubmit={handleCreateGroup} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
              Group Title / Designation
            </label>
            <input
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="e.g. Northern Command QRT Alpha"
              className="mt-1.5 block w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-100 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div>
            <div className="flex justify-between items-center">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                Default Wrapped Group Key (Optional Base64)
              </label>
              <button
                type="button"
                onClick={() => {
                  setNewGroupDefaultKey(btoa(`default-group-key-${Date.now()}`));
                }}
                className="text-xs text-blue-400 hover:text-blue-300 font-medium"
              >
                Generate Test Key
              </button>
            </div>
            <textarea
              rows={2}
              value={newGroupDefaultKey}
              onChange={(e) => setNewGroupDefaultKey(e.target.value)}
              placeholder="Base64 encoded key buffer..."
              className="mt-1.5 block w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-100 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="mt-1 text-[11px] text-slate-500">
              Optional fallback group key encoded in Base64 format.
            </p>
          </div>

          <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setCreateModalOpen(false)}
              className="px-4 py-2 text-sm text-slate-400 hover:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmittingGroup || !newGroupName.trim()}
              className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg shadow-md disabled:opacity-50"
            >
              {isSubmittingGroup ? 'Creating...' : 'Create Group'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Add Member (Clarification #2) */}
      <Modal
        isOpen={addMemberModalOpen}
        onClose={() => setAddMemberModalOpen(false)}
        title={`Enroll Member: ${selectedGroup?.name || ''}`}
      >
        <form onSubmit={handleAddMember} className="space-y-4">
          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
              User CUID (Approved Personnel)
            </label>
            <input
              type="text"
              required
              value={memberUserId}
              onChange={(e) => setMemberUserId(e.target.value)}
              placeholder="e.g. cmuodiari0001pa1gta6x7hok"
              className="mt-1.5 block w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-100 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              User must be in APPROVED state in the database.
            </p>
          </div>

          <div>
            <div className="flex items-center justify-between">
              <label className="block text-xs font-semibold uppercase tracking-wider text-slate-300">
                Wrapped Group Key (Base64)
              </label>
              <button
                type="button"
                onClick={handleInsertDummyKey}
                className="text-xs text-blue-400 hover:text-blue-300 font-semibold"
              >
                Insert Test Key (Base64)
              </button>
            </div>
            <textarea
              required
              rows={3}
              value={memberWrappedKey}
              onChange={(e) => setMemberWrappedKey(e.target.value)}
              placeholder="e.g. ZHVtbXktZW5jcnlwdGVkLWtleS0xMjM0NQ=="
              className="mt-1.5 block w-full px-3 py-2 bg-slate-800 border border-slate-700 rounded-lg text-slate-100 text-xs font-mono focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              Accepts any valid Base64 string. In production, this is encrypted by the admin's device with the recipient's public identity key.
            </p>
          </div>

          <div className="flex justify-end gap-3 pt-3 border-t border-slate-800">
            <button
              type="button"
              onClick={() => setAddMemberModalOpen(false)}
              className="px-4 py-2 text-sm text-slate-400 hover:text-slate-200"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={isSubmittingMember || !memberUserId.trim() || !memberWrappedKey.trim()}
              className="px-4 py-2 text-sm font-semibold text-white bg-blue-600 hover:bg-blue-500 rounded-lg shadow-md disabled:opacity-50"
            >
              {isSubmittingMember ? 'Enrolling...' : 'Add Member to Group'}
            </button>
          </div>
        </form>
      </Modal>

      {/* Modal: Confirm Member Removal */}
      <ConfirmModal
        isOpen={removeModalOpen}
        title="Confirm Member Revocation"
        message={
          memberToRemove
            ? `Are you sure you want to revoke membership for User "${memberToRemove.userId}" from group "${memberToRemove.group.name}"? This action will immediately invalidate their group access and log an audit trail.`
            : ''
        }
        confirmLabel="Remove Member"
        cancelLabel="Cancel"
        isDestructive={true}
        isLoading={isRemoving}
        onConfirm={handleConfirmRemoveMember}
        onCancel={() => {
          setRemoveModalOpen(false);
          setMemberToRemove(null);
        }}
      />

      {/* Modal: Inspect Member Key (Clarification #1) */}
      <Modal isOpen={keyModalOpen} onClose={() => setKeyModalOpen(false)} title="Inspect Wrapped Group Key">
        <div className="space-y-4">
          <div className="p-3 bg-slate-950 rounded-lg border border-slate-800 space-y-1.5 text-xs">
            <div>
              <span className="text-slate-500">Group ID: </span>
              <span className="font-mono text-slate-300">{inspectedKeyData?.groupId}</span>
            </div>
            <div>
              <span className="text-slate-500">User ID: </span>
              <span className="font-mono text-slate-300">{inspectedKeyData?.userId}</span>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold uppercase tracking-wider text-slate-400 mb-1">
              Stored Wrapped Key (Base64)
            </label>
            <div className="relative">
              <pre className="p-3 bg-slate-950 border border-slate-800 rounded-lg text-xs font-mono text-emerald-400 break-all whitespace-pre-wrap max-h-40 overflow-y-auto">
                {inspectedKeyData?.key || 'No wrapped key found for this member.'}
              </pre>
              {inspectedKeyData?.key && (
                <button
                  onClick={handleCopyKey}
                  className="absolute top-2 right-2 p-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded border border-slate-700 transition-colors"
                  title="Copy to clipboard"
                >
                  {keyCopied ? <Check className="w-4 h-4 text-emerald-400" /> : <Copy className="w-4 h-4" />}
                </button>
              )}
            </div>
          </div>

          <div className="flex justify-end pt-3 border-t border-slate-800">
            <button
              onClick={() => setKeyModalOpen(false)}
              className="px-4 py-2 text-sm font-medium text-slate-300 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
            >
              Close
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
};
