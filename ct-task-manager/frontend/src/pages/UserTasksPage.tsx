import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import {
  ArrowLeft,
  Search,
  Mail,
  Phone,
  Building2,
  Hash,
  Users,
  ShieldAlert,
  Crown,
  Shield,
  ShieldCheck,
  User as UserIcon,
  Maximize2,
  Minimize2,
  SlidersHorizontal,
  ClipboardList,
  Lock,
  RotateCcw,
} from 'lucide-react';
import { api, User } from '../services/api';
import { useAuth } from '../context/AuthContext';
import TaskCard from '../components/TaskCard';
import TaskModal from '../components/TaskModal';
import TaskChatDrawer from '../components/TaskChatDrawer';
import ExportDropdownMenu from '../components/ExportDropdownMenu';
import PageSelector from '../components/PageSelector';
import { TaskCardSkeletonGrid } from '../components/Skeleton';
import {
  calculateUrgency,
  DeadlineSortOption,
  DEADLINE_SORT_OPTIONS,
  sortTasksByDeadline,
} from '../utils/taskUrgency';
import { exportTasks } from '../utils/generalExport';
import './TasksPage.css';
import './UserTasksPage.css';

const PRIORITY_FILTER_OPTIONS = [
  { value: 'All', label: 'Priority: All', dotClass: null },
  { value: 'RED', label: 'High Priority', dotClass: 'tasks-priority-dot--red' },
  { value: 'YELLOW', label: 'Medium Priority', dotClass: 'tasks-priority-dot--yellow' },
  { value: 'GREEN', label: 'Low Priority', dotClass: 'tasks-priority-dot--green' },
  { value: 'OVERDUE', label: 'Overdue', dotClass: 'tasks-priority-dot--overdue' },
] as const;

interface TaskSummary {
  total: number;
  pending: number;
  inProgress: number;
  inReview: number;
  onHold: number;
  completed: number;
  rejected: number;
  overdue: number;
}

const formatRoleLabel = (target: User) => {
  if (target.universityId === '10001') return 'Primary Super Admin';
  if (target.isExecutiveAdmin) return 'Executive Admin';
  if (target.role === 'super_admin') return 'Super Admin';
  if (target.role === 'department_admin') return 'Department Admin';
  return 'Staff';
};

const getRoleIcon = (target: User) => {
  if (target.universityId === '10001') return <Crown size={12} />;
  if (target.isExecutiveAdmin) return <Shield size={12} />;
  if (target.role === 'super_admin') return <ShieldAlert size={12} />;
  if (target.role === 'department_admin') return <ShieldCheck size={12} />;
  return <UserIcon size={12} />;
};

const UserTasksPage: React.FC = () => {
  const { userId } = useParams<{ userId: string }>();
  const navigate = useNavigate();
  const { currentUser } = useAuth();

  const isSuperAdmin = currentUser?.role === 'super_admin';
  const backPath = isSuperAdmin ? '/super-admin/users' : '/admin/staff';
  const backLabel = isSuperAdmin ? 'Back to Users' : 'Back to My Team';

  const [targetUser, setTargetUser] = useState<User | null>(null);
  const [summary, setSummary] = useState<TaskSummary | null>(null);
  const [tasks, setTasks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [accessDenied, setAccessDenied] = useState<string | null>(null);
  const [notFoundMsg, setNotFoundMsg] = useState<string | null>(null);
  const [error, setError] = useState('');

  // Filters & Pagination
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalFiltered, setTotalFiltered] = useState(0);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('All');
  const [priorityFilter, setPriorityFilter] = useState('All');
  const [taskTypeFilter, setTaskTypeFilter] = useState('All');
  const [deadlineSort, setDeadlineSort] = useState<DeadlineSortOption>('default');

  // UI state
  const [forceExpandedAll, setForceExpandedAll] = useState<boolean | null>(null);
  const [showMobileFilters, setShowMobileFilters] = useState(false);
  const [isPriorityMenuOpen, setIsPriorityMenuOpen] = useState(false);
  const priorityDropdownRef = useRef<HTMLDivElement>(null);

  // Modals & Chat
  const [selectedTask, setSelectedTask] = useState<any | null>(null);
  const [chatTask, setChatTask] = useState<any | null>(null);
  const [openEditOnSelect, setOpenEditOnSelect] = useState(false);
  const [availableAssignees, setAvailableAssignees] = useState<any[]>([]);
  const [departments, setDepartments] = useState<any[]>([]);
  const [isExporting, setIsExporting] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const latestRequestIdRef = useRef(0);

  useEffect(() => {
    if (!isPriorityMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (priorityDropdownRef.current && !priorityDropdownRef.current.contains(e.target as Node)) {
        setIsPriorityMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsPriorityMenuOpen(false);
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPriorityMenuOpen]);

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => setDebouncedSearch(trimmed), 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadAssigneesAndDepartments = useCallback(async () => {
    if (!currentUser || currentUser.role === 'staff') return;
    try {
      if (currentUser.role === 'super_admin' || currentUser.canCreateSuperAdminTasks) {
        const [usersRes, teamRes, deptRes] = await Promise.all([
          api.getUsers({ limit: 1000, status: 'Active' }).catch(() => ({ data: { users: [] } })),
          api.getAdminAssignments(currentUser.id).catch(() => ({ data: { assignments: [] } })),
          api.getDepartments().catch(() => ({ success: false, data: { departments: [] } })),
        ]);
        const myTeamStaffIds = new Set(
          (teamRes.data?.assignments || []).map((a: any) => a.staffId?._id || a.staffId?.id)
        );
        const allUsers = (usersRes.data?.users || []).filter(
          (u: any) => u._id !== currentUser.id && u.id !== currentUser.id
        );
        const prioritized = allUsers
          .map((u: any) => ({ ...u, isSuperAdminTeamMember: myTeamStaffIds.has(u._id || u.id) }))
          .sort((a: any, b: any) => {
            if (a.isSuperAdminTeamMember && !b.isSuperAdminTeamMember) return -1;
            if (!a.isSuperAdminTeamMember && b.isSuperAdminTeamMember) return 1;
            return 0;
          });
        setAvailableAssignees(prioritized);
        if (deptRes?.data?.departments) setDepartments(deptRes.data.departments);
      } else if (currentUser.role === 'department_admin') {
        const res = await api.getAdminAssignments(currentUser.id).catch(() => ({ data: { assignments: [] } }));
        const myStaff = (res.data?.assignments || []).map((a: any) => a.staffId).filter(Boolean);
        setAvailableAssignees(myStaff);
      }
    } catch (err) {
      console.error('Failed to load assignees/departments', err);
    }
  }, [currentUser]);

  useEffect(() => {
    loadAssigneesAndDepartments();
  }, [loadAssigneesAndDepartments]);

  const loadUserTasks = useCallback(
    async (targetPage?: number) => {
      if (!userId) return;
      if (abortControllerRef.current) {
        abortControllerRef.current.abort();
      }
      const controller = new AbortController();
      abortControllerRef.current = controller;
      const requestId = ++latestRequestIdRef.current;

      try {
        setLoading(true);
        setError('');
        setAccessDenied(null);
        setNotFoundMsg(null);
        const p = targetPage !== undefined ? targetPage : page;
        const res = await api.getUserTasks(userId, {
          page: p,
          limit: 50,
          search: debouncedSearch || undefined,
          status: statusFilter !== 'All' ? statusFilter : undefined,
          taskType: taskTypeFilter !== 'All' ? taskTypeFilter : undefined,
          overdue: priorityFilter === 'OVERDUE' ? 'true' : undefined,
          sortBy: deadlineSort === 'default' ? 'createdAt_desc' : deadlineSort,
          tzOffset: String(new Date().getTimezoneOffset()),
          signal: controller.signal,
        });
        if (requestId !== latestRequestIdRef.current) return;
        setTargetUser(res.data.user);
        setSummary(res.data.summary);
        setTasks(res.data.tasks || []);
        setTotalPages(res.data.pagination?.totalPages || 1);
        setTotalFiltered(res.data.pagination?.total || 0);
      } catch (err: any) {
        if (err?.name === 'AbortError' || requestId !== latestRequestIdRef.current) return;
        if (err?.status === 403) {
          setAccessDenied(err.message || 'You do not have permission to view this user\'s tasks.');
          setTargetUser(null);
          setTasks([]);
        } else if (err?.status === 404 || err?.status === 400) {
          setNotFoundMsg(err.message || 'User not found.');
          setTargetUser(null);
          setTasks([]);
        } else {
          setError(err.message || 'Failed to load user tasks.');
        }
      } finally {
        if (requestId === latestRequestIdRef.current) {
          setLoading(false);
        }
      }
    },
    [userId, page, debouncedSearch, statusFilter, taskTypeFilter, priorityFilter, deadlineSort]
  );

  useEffect(() => {
    loadUserTasks();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [loadUserTasks]);

  // Reset to page 1 when switching users
  useEffect(() => {
    setPage(1);
    setSearch('');
    setDebouncedSearch('');
    setStatusFilter('All');
    setPriorityFilter('All');
    setTaskTypeFilter('All');
    setDeadlineSort('default');
    setAccessDenied(null);
    setNotFoundMsg(null);
  }, [userId]);

  const handleResetFilters = () => {
    setSearch('');
    setDebouncedSearch('');
    setStatusFilter('All');
    setPriorityFilter('All');
    setTaskTypeFilter('All');
    setDeadlineSort('default');
    setPage(1);
  };

  const hasActiveFilters =
    Boolean(search.trim()) ||
    statusFilter !== 'All' ||
    priorityFilter !== 'All' ||
    taskTypeFilter !== 'All' ||
    deadlineSort !== 'default';

  const getFilteredAndSortedTasks = () => {
    let filtered = [...tasks];

    if (priorityFilter !== 'All' && priorityFilter !== 'OVERDUE') {
      filtered = filtered.filter((t) => calculateUrgency(t) === priorityFilter);
    }

    if (taskTypeFilter === 'All' || taskTypeFilter === 'main') {
      const parentTaskIds = new Set(
        filtered.filter((t) => !t.isSubtask).map((t) => (t._id || t.id)?.toString())
      );
      filtered = filtered.filter((t) => {
        if (!t.isSubtask) return true;
        const pId = (t.parentTaskId?._id || t.parentTaskId)?.toString();
        return !parentTaskIds.has(pId);
      });
    } else if (taskTypeFilter === 'subtask') {
      filtered = filtered.filter((t) => t.isSubtask);
    }

    if (deadlineSort !== 'default') {
      return sortTasksByDeadline(filtered, deadlineSort);
    }

    const completedStatuses = ['completed', 'approved'];
    filtered.sort((a, b) => {
      const aCompleted = completedStatuses.includes(a.status);
      const bCompleted = completedStatuses.includes(b.status);
      if (!aCompleted && bCompleted) return -1;
      if (aCompleted && !bCompleted) return 1;
      if (aCompleted && bCompleted) {
        const aTime = a.completedAt ? new Date(a.completedAt).getTime() : new Date(a.updatedAt || a.createdAt).getTime();
        const bTime = b.completedAt ? new Date(b.completedAt).getTime() : new Date(b.updatedAt || b.createdAt).getTime();
        return bTime - aTime;
      }
      return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
    });

    return filtered;
  };

  const displayTasks = getFilteredAndSortedTasks();

  const handleExport = async (format: 'excel' | 'pdf' | 'csv') => {
    if (!userId) return;
    try {
      setIsExporting(true);
      let dataToExport = displayTasks;
      try {
        const res = await api.getUserTasks(userId, {
          limit: 2000,
          search: debouncedSearch || undefined,
          status: statusFilter !== 'All' ? statusFilter : undefined,
          taskType: taskTypeFilter !== 'All' ? taskTypeFilter : undefined,
          overdue: priorityFilter === 'OVERDUE' ? 'true' : undefined,
          sortBy: deadlineSort === 'default' ? 'createdAt_desc' : deadlineSort,
          tzOffset: String(new Date().getTimezoneOffset()),
        });
        if (res.data?.tasks) {
          dataToExport = res.data.tasks;
        }
      } catch (err) {
        console.warn('Could not fetch all user tasks for export, falling back to current page', err);
      }
      await exportTasks(dataToExport, format, {
        status: statusFilter,
        search: debouncedSearch,
        taskType: taskTypeFilter,
      });
    } catch (err: any) {
      console.error('Export error', err);
      alert('Failed to export tasks: ' + (err.message || 'Unknown error'));
    } finally {
      setIsExporting(false);
    }
  };

  const handleStatusPillClick = (nextStatus: string) => {
    setStatusFilter(nextStatus);
    if (nextStatus === 'overdue') {
      setPriorityFilter('All');
    }
    setPage(1);
  };

  if (accessDenied) {
    return (
      <div className="tasks-page-container" style={{ maxWidth: '1200px' }}>
        <div className="ut-back-row">
          <button type="button" className="ut-back-btn" onClick={() => navigate(backPath)}>
            <ArrowLeft size={16} />
            <span>{backLabel}</span>
          </button>
        </div>
        <div className="ut-state-card ut-state-denied">
          <div className="ut-state-icon denied">
            <Lock size={28} />
          </div>
          <h2>Access Denied</h2>
          <p>{accessDenied}</p>
          <button type="button" className="ut-state-btn" onClick={() => navigate(backPath)}>
            <ArrowLeft size={15} />
            <span>{backLabel}</span>
          </button>
        </div>
      </div>
    );
  }

  if (notFoundMsg) {
    return (
      <div className="tasks-page-container" style={{ maxWidth: '1200px' }}>
        <div className="ut-back-row">
          <button type="button" className="ut-back-btn" onClick={() => navigate(backPath)}>
            <ArrowLeft size={16} />
            <span>{backLabel}</span>
          </button>
        </div>
        <div className="ut-state-card">
          <div className="ut-state-icon not-found">
            <UserIcon size={28} />
          </div>
          <h2>User Not Found</h2>
          <p>{notFoundMsg}</p>
          <button type="button" className="ut-state-btn" onClick={() => navigate(backPath)}>
            <ArrowLeft size={15} />
            <span>{backLabel}</span>
          </button>
        </div>
      </div>
    );
  }

  const selectedPriorityOption =
    PRIORITY_FILTER_OPTIONS.find((opt) => opt.value === priorityFilter) || PRIORITY_FILTER_OPTIONS[0];

  const activeSecondaryFilterCount =
    (priorityFilter !== 'All' ? 1 : 0) +
    (taskTypeFilter !== 'All' ? 1 : 0) +
    (deadlineSort !== 'default' ? 1 : 0);

  return (
    <>
      <div className="tasks-page-container" style={{ maxWidth: '1200px' }}>
        {/* Back link row */}
        <div className="ut-back-row">
          <button type="button" className="ut-back-btn" onClick={() => navigate(backPath)}>
            <ArrowLeft size={16} />
            <span>{backLabel}</span>
          </button>
        </div>

        {/* Selected User Details Card */}
        {targetUser && (
          <div className="ut-user-card">
            <div className="ut-user-card-top">
              <div className="ut-user-identity">
                <div
                  className="ut-user-avatar"
                  style={{
                    backgroundImage: `url(https://ui-avatars.com/api/?name=${encodeURIComponent(
                      targetUser.name
                    )}&background=0f172a&color=ffffff&bold=true)`,
                  }}
                />
                <div className="ut-user-meta-main">
                  <div className="ut-user-name-row">
                    <h1 className="ut-user-name">{targetUser.name}</h1>
                    <span className={`ut-role-badge role-${targetUser.role}`}>
                      {getRoleIcon(targetUser)}
                      <span>{formatRoleLabel(targetUser)}</span>
                    </span>
                    <span
                      className={`ut-status-chip ${
                        targetUser.isActive !== false ? 'active' : 'inactive'
                      }`}
                    >
                      <span className="ut-status-dot" />
                      {targetUser.isActive !== false ? 'Active' : 'Inactive'}
                    </span>
                  </div>

                  <div className="ut-user-details-row">
                    <span className="ut-detail-item">
                      <Hash size={13} />
                      <span>ID: {targetUser.universityId || '—'}</span>
                    </span>
                    {targetUser.email && (
                      <span className="ut-detail-item">
                        <Mail size={13} />
                        <span>{targetUser.email}</span>
                      </span>
                    )}
                    {targetUser.phone && (
                      <span className="ut-detail-item">
                        <Phone size={13} />
                        <span>{targetUser.phone}</span>
                      </span>
                    )}
                    <span className="ut-detail-item">
                      <Building2 size={13} />
                      <span>{targetUser.department || 'Unassigned Department'}</span>
                    </span>
                    {targetUser.assignedAdmin?.adminName && (
                      <span className="ut-detail-item ut-team-chip">
                        <Users size={13} />
                        <span>Team Lead: {targetUser.assignedAdmin.adminName}</span>
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="ut-user-card-actions">
                <ExportDropdownMenu
                  onExport={handleExport}
                  isExporting={isExporting}
                  align="left"
                />
              </div>
            </div>

            {/* Summary Pills (clickable to filter) */}
            {summary && (
              <div className="ut-summary-strip" role="group" aria-label="Task status summary">
                <button
                  type="button"
                  className={`ut-summary-pill ${statusFilter === 'All' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('All')}
                >
                  <span className="ut-summary-label">All Tasks</span>
                  <span className="ut-summary-count">{summary.total}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-pending ${statusFilter === 'pending' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('pending')}
                >
                  <span className="ut-summary-label">Pending</span>
                  <span className="ut-summary-count">{summary.pending}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-progress ${statusFilter === 'in_progress' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('in_progress')}
                >
                  <span className="ut-summary-label">In Progress</span>
                  <span className="ut-summary-count">{summary.inProgress}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-review ${statusFilter === 'submitted_for_review' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('submitted_for_review')}
                >
                  <span className="ut-summary-label">Under Review</span>
                  <span className="ut-summary-count">{summary.inReview}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-overdue ${statusFilter === 'overdue' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('overdue')}
                >
                  <span className="ut-summary-label">Overdue</span>
                  <span className="ut-summary-count">{summary.overdue}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-hold ${statusFilter === 'on_hold' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('on_hold')}
                >
                  <span className="ut-summary-label">On Hold</span>
                  <span className="ut-summary-count">{summary.onHold}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-completed ${
                    statusFilter === 'completed,approved' ? 'active' : ''
                  }`}
                  onClick={() => handleStatusPillClick('completed,approved')}
                >
                  <span className="ut-summary-label">Completed</span>
                  <span className="ut-summary-count">{summary.completed}</span>
                </button>
                <button
                  type="button"
                  className={`ut-summary-pill pill-rejected ${statusFilter === 'rejected' ? 'active' : ''}`}
                  onClick={() => handleStatusPillClick('rejected')}
                >
                  <span className="ut-summary-label">Rejected</span>
                  <span className="ut-summary-count">{summary.rejected}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* Filters Bar (reusing TasksPage classes) */}
        <div className="tasks-filters-bar">
          <div className="tasks-search-row">
            <div className="tasks-search-wrapper">
              <Search className="tasks-search-icon" size={18} />
              <input
                type="text"
                className="tasks-search-input"
                placeholder="Search by title, ID, or content..."
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
            </div>

            <button
              type="button"
              className={`mobile-filter-toggle-btn ${showMobileFilters ? 'active' : ''}`}
              onClick={() => setShowMobileFilters(!showMobileFilters)}
              aria-label="Toggle secondary filters"
            >
              <SlidersHorizontal size={14} />
              <span>Filters</span>
              {activeSecondaryFilterCount > 0 && (
                <span className="mobile-filter-badge">{activeSecondaryFilterCount}</span>
              )}
            </button>
          </div>

          <div className={`tasks-dropdowns-group ${showMobileFilters ? 'mobile-show' : 'mobile-hide'}`}>
            {/* Priority / Urgency Filter */}
            <div className="tasks-priority-dropdown" ref={priorityDropdownRef}>
              <button
                type="button"
                className="tasks-filter-select tasks-priority-trigger"
                onClick={() => setIsPriorityMenuOpen((prev) => !prev)}
                aria-haspopup="listbox"
                aria-expanded={isPriorityMenuOpen}
                aria-label="Filter by priority"
              >
                {selectedPriorityOption.dotClass && (
                  <span
                    className={`tasks-priority-dot ${selectedPriorityOption.dotClass}`}
                    aria-hidden="true"
                  />
                )}
                <span className="tasks-priority-label">{selectedPriorityOption.label}</span>
              </button>
              {isPriorityMenuOpen && (
                <div className="tasks-priority-menu" role="listbox" aria-label="Priority filter options">
                  {PRIORITY_FILTER_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      role="option"
                      aria-selected={priorityFilter === opt.value}
                      className={`tasks-priority-option ${priorityFilter === opt.value ? 'selected' : ''}`}
                      onClick={() => {
                        setPriorityFilter(opt.value);
                        setPage(1);
                        setIsPriorityMenuOpen(false);
                      }}
                    >
                      {opt.dotClass && (
                        <span
                          className={`tasks-priority-dot ${opt.dotClass}`}
                          aria-hidden="true"
                        />
                      )}
                      <span>{opt.label}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            {/* Status Filter */}
            <select
              className="tasks-filter-select"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="All">Status: All</option>
              <option value="pending">Pending</option>
              <option value="in_progress">In Progress</option>
              <option value="submitted_for_review">In Review</option>
              <option value="on_hold">On Hold</option>
              <option value="overdue">Overdue</option>
              <option value="completed,approved">Completed &amp; Approved</option>
              <option value="completed">Completed</option>
              <option value="approved">Approved</option>
              <option value="rejected">Rejected</option>
            </select>

            {/* Task Type Filter */}
            <select
              className="tasks-filter-select"
              value={taskTypeFilter}
              onChange={(e) => {
                setTaskTypeFilter(e.target.value);
                setPage(1);
              }}
            >
              <option value="All">Type: All</option>
              <option value="main">Main Task</option>
              <option value="subtask">Subtask</option>
            </select>

            {/* Sort by Deadline */}
            <select
              className="tasks-filter-select"
              aria-label="Sort by Deadline"
              value={deadlineSort}
              onChange={(e) => {
                setDeadlineSort(e.target.value as DeadlineSortOption);
                setPage(1);
              }}
              style={{ maxWidth: '210px' }}
            >
              {DEADLINE_SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>

            {hasActiveFilters && (
              <button
                type="button"
                className="ut-reset-btn"
                onClick={handleResetFilters}
                title="Reset filters"
              >
                <RotateCcw size={13} />
                <span>Reset</span>
              </button>
            )}
          </div>
        </div>

        {error && (
          <div className="error-message" style={{ marginBottom: '1rem' }}>
            {error}
          </div>
        )}

        {loading ? (
          <TaskCardSkeletonGrid count={6} />
        ) : displayTasks.length === 0 ? (
          <div className="ut-empty-card">
            <ClipboardList size={40} className="ut-empty-icon" />
            <h3>{hasActiveFilters ? 'No tasks match your filters' : 'No tasks found for this user.'}</h3>
            <p>
              {hasActiveFilters
                ? 'Try adjusting or resetting your search and status filters.'
                : `${targetUser?.name || 'This user'} currently has no assigned tasks.`}
            </p>
            {hasActiveFilters && (
              <button type="button" className="ut-state-btn secondary" onClick={handleResetFilters}>
                <RotateCcw size={14} />
                <span>Reset Filters</span>
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="tasks-toolbar">
              <span className="tasks-count-badge">
                Showing <strong>{displayTasks.length}</strong>
                {totalFiltered > displayTasks.length ? ` of ${totalFiltered}` : ''} task
                {displayTasks.length === 1 ? '' : 's'}
              </span>

              <div className="tasks-view-actions">
                <button
                  type="button"
                  className="tasks-view-toggle-btn"
                  onClick={() => setForceExpandedAll((prev) => (prev === true ? false : true))}
                  title={forceExpandedAll === true ? 'Collapse all task cards' : 'Expand all task cards'}
                >
                  {forceExpandedAll === true ? (
                    <>
                      <Minimize2 size={13} />
                      <span>Collapse All</span>
                    </>
                  ) : (
                    <>
                      <Maximize2 size={13} />
                      <span>Expand All</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            <div className="tasks-grid tasks-grid-animated">
              {displayTasks.map((task) => (
                <TaskCard
                  key={task._id}
                  task={task}
                  currentUser={currentUser}
                  forceExpanded={forceExpandedAll}
                  forceOverdueStyle={statusFilter === 'overdue' || priorityFilter === 'OVERDUE'}
                  availableAssignees={availableAssignees}
                  onSubtaskCreated={() => loadUserTasks()}
                  onTaskDeleted={() => loadUserTasks()}
                  onTaskUpdated={() => loadUserTasks()}
                  onClick={() => {
                    setOpenEditOnSelect(false);
                    setSelectedTask(task);
                  }}
                  onEdit={() => {
                    setOpenEditOnSelect(true);
                    setSelectedTask(task);
                  }}
                  onOpenChat={(t) => setChatTask(t)}
                />
              ))}
            </div>

            <PageSelector
              currentPage={page}
              totalPages={totalPages}
              onPageChange={(selectedPage) => setPage(selectedPage)}
              style={{ marginTop: '2.5rem' }}
            />
          </>
        )}
      </div>

      {selectedTask && (
        <TaskModal
          task={selectedTask}
          currentUser={currentUser}
          availableAssignees={availableAssignees}
          departments={departments}
          initialEditMode={openEditOnSelect}
          onClose={() => {
            setSelectedTask(null);
            setOpenEditOnSelect(false);
          }}
          onRefresh={() => {
            loadUserTasks();
            api
              .getTaskById(selectedTask._id)
              .then((res) => setSelectedTask(res.data.task))
              .catch(() => setSelectedTask(null));
          }}
          onOpenChat={(t) => setChatTask(t)}
        />
      )}

      <TaskChatDrawer
        task={chatTask}
        currentUser={currentUser}
        isOpen={!!chatTask}
        onClose={() => setChatTask(null)}
        onMessageSent={() => {
          loadUserTasks();
        }}
      />
    </>
  );
};

export default UserTasksPage;
