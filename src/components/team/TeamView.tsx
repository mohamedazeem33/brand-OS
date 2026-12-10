import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CircleAlert,
  RotateCcw,
  Search,
  UserPlus,
  UsersRound,
} from 'lucide-react';
import { supabase } from '@/lib/supabase';
import {
  AddEmployeeModal,
  callTeamAdmin,
  ManageEmployeeModal,
  roleLabels,
  TeamConfirmModal,
  teamRoles,
  type TeamConfirmState,
  type TeamProfile,
  type TeamSalesSpecialization,
} from '@/components/team/TeamModals';
import '@/styles/team.css';

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function TeamView({
  profile,
  salesSpecializations,
  specializationLabels,
  friendlyError,
}: {
  profile: TeamProfile;
  salesSpecializations: readonly { id: TeamSalesSpecialization; label: string }[];
  specializationLabels: Record<TeamSalesSpecialization, string>;
  friendlyError: () => string;
}) {
  const isAdmin = profile.role === 'admin';
  const [employees, setEmployees] = useState<TeamProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [query, setQuery] = useState('');
  const [roleFilter, setRoleFilter] = useState('All roles');
  const [statusFilter, setStatusFilter] = useState('All status');
  const [showAdd, setShowAdd] = useState(false);
  const [actionRow, setActionRow] = useState<TeamProfile | null>(null);
  const [confirmState, setConfirmState] = useState<TeamConfirmState | null>(null);
  const [working, setWorking] = useState(false);

  const loadEmployees = async () => {
    setLoading(true);
    setLoadError('');
    const { data, error: err } = await supabase
      .from('profiles')
      .select('id, email, full_name, role, is_active, specialization')
      .order('full_name');
    if (err) setLoadError(friendlyError());
    else setEmployees((data ?? []) as TeamProfile[]);
    setLoading(false);
  };

  useEffect(() => {
    loadEmployees();
  }, []);

  const filtered = useMemo(
    () =>
      employees.filter(
        (e) =>
          [
            e.full_name,
            e.email,
            roleLabels[e.role] ?? e.role,
            e.role === 'sales' && e.specialization ? specializationLabels[e.specialization] : '',
          ]
            .join(' ')
            .toLowerCase()
            .includes(query.toLowerCase()) &&
          (roleFilter === 'All roles' || e.role === roleFilter) &&
          (statusFilter === 'All status' || (statusFilter === 'Active' ? e.is_active : !e.is_active)),
      ),
    [employees, query, roleFilter, statusFilter, specializationLabels],
  );

  const hasActiveFilters =
    query.trim().length > 0 || roleFilter !== 'All roles' || statusFilter !== 'All status';

  const activeCount = useMemo(() => employees.filter((e) => e.is_active).length, [employees]);
  const inactiveCount = employees.length - activeCount;

  const runAction = async () => {
    if (!confirmState) return;
    setWorking(true);
    setActionError('');
    setActionSuccess('');
    try {
      if (confirmState.action === 'set_role' && confirmState.newRole) {
        await callTeamAdmin('set_role', {
          user_id: confirmState.profile.id,
          role: confirmState.newRole,
        });
        setActionSuccess(
          confirmState.newRole !== 'sales' && confirmState.profile.specialization
            ? `Role for ${confirmState.profile.full_name} updated and sales specialization cleared.`
            : `Role for ${confirmState.profile.full_name} updated successfully.`,
        );
      } else if (confirmState.action === 'set_specialization') {
        const res = await callTeamAdmin('set_specialization', {
          user_id: confirmState.profile.id,
          specialization: confirmState.newSpecialization ?? null,
        });
        setActionSuccess(
          res?.message ||
            `Sales specialization for ${confirmState.profile.full_name} updated successfully.`,
        );
      } else if (confirmState.action === 'toggle_active') {
        const res = await callTeamAdmin('toggle_active', {
          user_id: confirmState.profile.id,
          is_active: confirmState.newActive ?? false,
        });
        setActionSuccess(
          res?.message ||
            (confirmState.newActive
              ? `Account for ${confirmState.profile.full_name} activated successfully.`
              : `Account for ${confirmState.profile.full_name} deactivated successfully.`),
        );
      } else if (confirmState.action === 'delete_employee') {
        const res = await callTeamAdmin('delete_employee', {
          user_id: confirmState.profile.id,
        });
        setActionSuccess(
          res?.message || `Account for ${confirmState.profile.full_name} permanently deleted.`,
        );
      }
      setConfirmState(null);
      await loadEmployees();
    } catch (e) {
      setActionError(
        e instanceof Error ? e.message : 'An unexpected error occurred while processing the request.',
      );
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="crm-team">
      <div className="crm-team-inner">
        <header className="crm-team-header">
          <div>
            <span className="crm-team-eyebrow">
              Team · {employees.length} {employees.length === 1 ? 'member' : 'members'}
            </span>
            <h1 className="crm-team-title">Team management</h1>
            <p className="crm-team-subtitle">
              Manage workspace roles, sales routing pools, and account access.
            </p>
          </div>

          {isAdmin && (
            <button
              type="button"
              className="crm-team-primary-btn"
              onClick={() => setShowAdd(true)}
            >
              <UserPlus size={16} />
              <span>Add employee</span>
            </button>
          )}
        </header>

        <div className="crm-team-toolbar">
          <div className="crm-team-search">
            <Search size={15} aria-hidden="true" />
            <input
              type="text"
              placeholder="Search team members by name, email, role or pool..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>

          <select
            className="crm-team-select"
            aria-label="Filter by role"
            value={roleFilter}
            onChange={(e) => setRoleFilter(e.target.value)}
          >
            <option value="All roles">All roles</option>
            {teamRoles.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}
              </option>
            ))}
          </select>

          <select
            className="crm-team-select"
            aria-label="Filter by status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="All status">All status</option>
            <option value="Active">Active</option>
            <option value="Inactive">Inactive</option>
          </select>

          {hasActiveFilters && (
            <button
              type="button"
              className="crm-team-clear-btn"
              onClick={() => {
                setQuery('');
                setRoleFilter('All roles');
                setStatusFilter('All status');
              }}
            >
              <RotateCcw size={13} />
              <span>Clear filters</span>
            </button>
          )}
        </div>

        {actionError && (
          <div className="crm-team-alert error" role="alert">
            <CircleAlert size={16} />
            <div className="crm-team-alert-body">
              <strong>Action failed:</strong> {actionError}
            </div>
            <button
              type="button"
              className="crm-team-alert-dismiss"
              aria-label="Dismiss error"
              onClick={() => setActionError('')}
            >
              &times;
            </button>
          </div>
        )}

        {actionSuccess && (
          <div className="crm-team-alert success" role="status">
            <CheckCircle2 size={16} />
            <div className="crm-team-alert-body">{actionSuccess}</div>
            <button
              type="button"
              className="crm-team-alert-dismiss"
              aria-label="Dismiss message"
              onClick={() => setActionSuccess('')}
            >
              &times;
            </button>
          </div>
        )}

        <section className="crm-team-card">
          {loadError && employees.length === 0 ? (
            <div className="crm-team-state">
              <div className="crm-team-state-icon error">
                <CircleAlert size={22} />
              </div>
              <h3>Something went wrong</h3>
              <p>{loadError}</p>
              <button
                type="button"
                className="crm-team-secondary-btn"
                onClick={() => {
                  setLoadError('');
                  loadEmployees();
                }}
              >
                Try again
              </button>
            </div>
          ) : !loadError && loading && employees.length === 0 ? (
            <div className="crm-team-state">
              <div className="crm-team-spinner" />
              <p>Loading team members…</p>
            </div>
          ) : !loadError && filtered.length === 0 ? (
            <div className="crm-team-state">
              <div className="crm-team-state-icon">
                <UsersRound size={22} />
              </div>
              <h3>{employees.length === 0 ? 'No team members yet' : 'No team members found'}</h3>
              <p>
                {employees.length === 0
                  ? 'Add your first employee to get started.'
                  : 'Adjust your search or selected filters.'}
              </p>
            </div>
          ) : (
            <>
              <div className="crm-team-scroll">
                <table className="crm-team-table">
                  <thead>
                    <tr>
                      <th>Member</th>
                      <th>Role &amp; Pool</th>
                      <th>Status</th>
                      <th className="align-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filtered.map((member, idx) => (
                      <tr key={member.id}>
                        <td>
                          <div className="crm-team-member">
                            <div
                              className={`crm-team-avatar tone-${idx % 5} ${member.is_active ? '' : 'inactive'}`}
                            >
                              {getInitials(member.full_name)}
                            </div>
                            <div>
                              <span className="crm-team-member-name">{member.full_name}</span>
                              <span className="crm-team-member-email">{member.email}</span>
                            </div>
                          </div>
                        </td>

                        <td>
                          <div className="crm-team-role-wrap">
                            <span className={`crm-team-role-pill ${member.role}`}>
                              {member.role === 'admin'
                                ? 'Admin'
                                : roleLabels[member.role] ?? member.role}
                            </span>
                            {member.role === 'sales' && (
                              <span
                                className={`crm-team-pool-pill ${member.specialization ? 'assigned' : 'unassigned'}`}
                                title={
                                  member.specialization
                                    ? `Lead assignment pool: ${specializationLabels[member.specialization]}`
                                    : 'No specialization pool assigned'
                                }
                              >
                                {member.specialization
                                  ? specializationLabels[member.specialization]
                                  : 'No Pool'}
                              </span>
                            )}
                          </div>
                        </td>

                        <td>
                          <span
                            className={`crm-team-status-pill ${member.is_active ? 'active' : 'inactive'}`}
                          >
                            <span className="dot" aria-hidden="true" />
                            {member.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </td>

                        <td className="align-right">
                          {isAdmin && member.role !== 'admin' ? (
                            <button
                              type="button"
                              className="crm-team-manage-btn"
                              aria-label={`Manage ${member.full_name}`}
                              onClick={() => setActionRow(member)}
                            >
                              Manage
                            </button>
                          ) : (
                            <span className="crm-team-dash">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="crm-team-footer">
                <span>
                  Showing {filtered.length} of {employees.length}{' '}
                  {employees.length === 1 ? 'member' : 'members'}
                </span>
                <span>
                  {activeCount} active · {inactiveCount} inactive
                </span>
              </div>
            </>
          )}
        </section>

        {showAdd && isAdmin && (
          <AddEmployeeModal
            salesSpecializations={salesSpecializations}
            friendlyError={friendlyError}
            onClose={() => setShowAdd(false)}
            onCreated={async () => {
              setShowAdd(false);
              await loadEmployees();
            }}
          />
        )}

        {actionRow && isAdmin && (
          <ManageEmployeeModal
            profile={actionRow}
            salesSpecializations={salesSpecializations}
            onClose={() => setActionRow(null)}
            onConfirm={(action, value) => {
              setActionRow(null);
              setConfirmState({
                profile: actionRow,
                action,
                newRole: action === 'set_role' ? (value as string) : undefined,
                newSpecialization:
                  action === 'set_specialization'
                    ? ((value as TeamSalesSpecialization | null) ?? null)
                    : undefined,
                newActive: action === 'toggle_active' ? Boolean(value) : undefined,
              });
            }}
          />
        )}

        {confirmState && (
          <TeamConfirmModal
            state={confirmState}
            specializationLabels={specializationLabels}
            working={working}
            onCancel={() => setConfirmState(null)}
            onConfirm={runAction}
          />
        )}
      </div>
    </div>
  );
}
