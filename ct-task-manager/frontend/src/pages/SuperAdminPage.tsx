import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Plus,
  ClipboardCheck,
  CalendarClock,
  ClipboardList,
  Clock,
  CheckCircle2,
  AlertTriangle,
  Filter,
  ChevronDown,
  ShieldAlert,
  ArrowRight,
  Building2,
  Layers
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { calculateUrgency, getUrgencyColor } from '../utils/taskUrgency';
import TaskModal from '../components/TaskModal';
import TaskChatDrawer from '../components/TaskChatDrawer';
import { SkeletonBlock, ListRowSkeletons, TableSkeletonRows } from '../components/Skeleton';
import './SuperAdminDashboard.css';

interface DashboardMetrics {
  total: number;
  pending: number;
  inProgress: number;
  inReview: number;
  onHold?: number;
  completed: number;
  rejected: number;
  overdue: number;
}

interface SchoolAttentionItem {
  department: string;
  total: number;
  active: number;
  pending: number;
  inProgress: number;
  inReview: number;
  completed: number;
  overdue: number;
}

const DEFAULT_METRICS: DashboardMetrics = {
  total: 0,
  pending: 0,
  inProgress: 0,
  inReview: 0,
  onHold: 0,
  completed: 0,
  rejected: 0,
  overdue: 0
};

const formatStatusLabel = (status?: string) => {
  switch (status) {
    case 'submitted_for_review':
      return 'In Review';
    case 'in_progress':
      return 'In Progress';
    case 'pending':
      return 'Pending';
    case 'completed':
      return 'Completed';
    case 'approved':
      return 'Approved';
    case 'rejected':
      return 'Rejected';
    case 'on_hold':
      return 'On Hold';
    default:
      return (status || 'Pending').replace(/_/g, ' ');
  }
};

const formatDateTime = (dateString?: string) => {
  if (!dateString) return '—';
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return '—';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year}, ${hours}:${mins}`;
};

const formatShortDate = (dateString?: string) => {
  if (!dateString) return '—';
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return '—';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  return `${day}/${month}/${year}`;
};

const getStatusBadgeClass = (status?: string) => {
  switch (status) {
    case 'completed':
    case 'approved':
      return 'approved';
    case 'rejected':
      return 'rejected';
    case 'submitted_for_review':
      return 'inreview';
    case 'in_progress':
      return 'inprogress';
    case 'on_hold':
      return 'onhold';
    default:
      return 'pending';
  }
};

const SuperAdminPage: React.FC = () => {
  const navigate = useNavigate();
  const { currentUser } = useAuth();

  const [metrics, setMetrics] = useState<DashboardMetrics>(DEFAULT_METRICS);
  const [pendingDeadlineRequests, setPendingDeadlineRequests] = useState(0);
  const [schoolsAttention, setSchoolsAttention] = useState<SchoolAttentionItem[]>([]);
  const [recentTasks, setRecentTasks] = useState<any[]>([]);
  const [delegatedEnabled, setDelegatedEnabled] = useState(false);
  const [delegatedCounts, setDelegatedCounts] = useState({ all: 0, pending: 0, inReview: 0 });
  const [delegatedTasks, setDelegatedTasks] = useState<any[]>([]);
  const [delegatedFallbackTasks, setDelegatedFallbackTasks] = useState<Record<string, any[]>>({});
  const [delegatedTab, setDelegatedTab] = useState<'all' | 'pending' | 'submitted_for_review'>('all');

  const [loading, setLoading] = useState(true);
  const [departments, setDepartments] = useState<any[]>([]);
  const [selectedDept, setSelectedDept] = useState<string>('All');
  const [isDeptDropdownOpen, setIsDeptDropdownOpen] = useState(false);
  const deptDropdownRef = useRef<HTMLDivElement>(null);

  const [selectedTask, setSelectedTask] = useState<any | null>(null);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [chatTask, setChatTask] = useState<any | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      const [statsRes, deptRes] = await Promise.all([
        api.getSuperAdminDashboardStats(),
        api.getDepartments().catch(() => ({ success: false, data: { departments: [] } }))
      ]);

      if (statsRes?.success && statsRes.data) {
        setMetrics(statsRes.data.metrics || DEFAULT_METRICS);
        setPendingDeadlineRequests(statsRes.data.pendingDeadlineRequests || 0);
        setSchoolsAttention(statsRes.data.schoolsNeedingAttention || []);
        setRecentTasks(statsRes.data.recentTasks || []);

        const del = statsRes.data.delegatedOversight;
        setDelegatedEnabled(Boolean(del?.enabled));
        setDelegatedCounts(del?.counts || { all: 0, pending: 0, inReview: 0 });
        setDelegatedTasks(del?.tasks || []);
        setDelegatedFallbackTasks({});
      }

      if (deptRes?.success && deptRes.data?.departments) {
        setDepartments(deptRes.data.departments);
      }
    } catch (error) {
      console.error('Error loading Super Admin dashboard:', error);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const handleExternalUpdate = () => loadDashboard();
    window.addEventListener('task-review-updated', handleExternalUpdate);
    window.addEventListener('task-updated', handleExternalUpdate);
    return () => {
      window.removeEventListener('task-review-updated', handleExternalUpdate);
      window.removeEventListener('task-updated', handleExternalUpdate);
    };
  }, [loadDashboard]);

  useEffect(() => {
    if (!isDeptDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (deptDropdownRef.current && !deptDropdownRef.current.contains(e.target as Node)) {
        setIsDeptDropdownOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsDeptDropdownOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [isDeptDropdownOpen]);

  // Ensure filtered delegated tab has items when matching tasks exist outside top 30
  const handleDelegatedTabChange = async (tab: 'all' | 'pending' | 'submitted_for_review') => {
    setDelegatedTab(tab);
    if (tab === 'all') return;

    const expectedCount = tab === 'pending' ? delegatedCounts.pending : delegatedCounts.inReview;
    const localMatches = delegatedTasks.filter(t => t.status === tab);

    if (expectedCount > 0 && localMatches.length < 3 && !delegatedFallbackTasks[tab]) {
      try {
        const res = await api.getTasks({
          delegatedAdminOnly: 'true',
          status: tab,
          limit: 5
        });
        if (res.success && res.data?.tasks) {
          setDelegatedFallbackTasks(prev => ({ ...prev, [tab]: res.data.tasks }));
        }
      } catch (err) {
        console.error('Failed to fetch delegated oversight slice:', err);
      }
    }
  };

  const handleTaskClick = (task: any) => {
    setSelectedTask(task);
    setIsTaskModalOpen(true);
  };

  const visibleDelegatedTasks = (() => {
    const source =
      delegatedTab === 'all'
        ? delegatedTasks
        : delegatedFallbackTasks[delegatedTab] || delegatedTasks.filter(t => t.status === delegatedTab);

    const parentIds = new Set(
      source.filter((t: any) => !t.isSubtask).map((t: any) => (t._id || t.id)?.toString())
    );
    return source
      .filter((t: any) => {
        if (!t.isSubtask) return true;
        const pId = (t.parentTaskId?._id || t.parentTaskId)?.toString();
        return !parentIds.has(pId);
      })
      .slice(0, 3);
  })();

  const recentRowCap = delegatedEnabled ? 6 : 8;
  const filteredRecentTasks = (
    selectedDept === 'All'
      ? recentTasks
      : recentTasks.filter(t => {
          const assigneeDept = t.assignedTo?.department || t.delegatedTo?.department;
          return assigneeDept === selectedDept;
        })
  ).slice(0, recentRowCap);

  const completionRate = metrics.total > 0 ? Math.round((metrics.completed / metrics.total) * 100) : 0;
  const pendingRate = metrics.total > 0 ? Math.round((metrics.pending / metrics.total) * 100) : 0;
  const maxSchoolLoad = schoolsAttention.reduce((max, s) => Math.max(max, s.active), 1);

  // SVG Donut Breakdown
  const breakdownItems = [
    {
      key: 'pending',
      label: 'Pending',
      value: metrics.pending,
      color: '#f59e0b',
      route: '/super-admin/tasks?status=pending'
    },
    {
      key: 'in_progress',
      label: 'In Progress',
      value: metrics.inProgress,
      color: '#6366f1',
      route: '/super-admin/tasks?status=in_progress'
    },
    {
      key: 'in_review',
      label: 'In Review',
      value: metrics.inReview,
      color: '#8b5cf6',
      route: '/super-admin/review-tasks'
    },
    {
      key: 'completed',
      label: 'Completed & Approved',
      value: metrics.completed,
      color: '#10b981',
      route: '/super-admin/tasks?status=completed,approved'
    },
    ...(metrics.onHold && metrics.onHold > 0
      ? [
          {
            key: 'on_hold',
            label: 'On Hold',
            value: metrics.onHold,
            color: '#14b8a6',
            route: '/super-admin/tasks?status=on_hold'
          }
        ]
      : []),
    ...(metrics.rejected > 0
      ? [
          {
            key: 'rejected',
            label: 'Rejected',
            value: metrics.rejected,
            color: '#ef4444',
            route: '/super-admin/tasks?status=rejected'
          }
        ]
      : [])
  ];

  const segmentTotal = breakdownItems.reduce((sum, item) => sum + item.value, 0);
  const nonZeroCount = breakdownItems.filter(item => item.value > 0).length;
  const donutRadius = 52;
  const donutCircumference = 2 * Math.PI * donutRadius;

  let runningOffset = 0;
  const donutSegments = breakdownItems
    .filter(item => item.value > 0)
    .map(item => {
      const segLength = segmentTotal > 0 ? (item.value / segmentTotal) * donutCircumference : 0;
      const gap = nonZeroCount > 1 ? 2.5 : 0;
      const dashLength = Math.max(2, segLength - gap);
      const offset = runningOffset;
      runningOffset += segLength;
      return {
        ...item,
        dashLength,
        offset
      };
    });

  return (
    <div className="sa-dashboard-container">
      {/* HEADER BAR */}
      <header className="sa-header">
        <div className="sa-header-copy">
          <h1 className="sa-page-title">Super Admin Dashboard</h1>
          <p className="sa-page-subtitle">
            Institutional task overview, approvals, and school workload
          </p>
        </div>

        <div className="sa-header-actions">
          <button
            type="button"
            className="sa-action-btn sa-action-primary"
            onClick={() => navigate('/super-admin/tasks?create=true')}
          >
            <Plus size={16} />
            <span>Create Task</span>
          </button>

          <button
            type="button"
            className="sa-action-btn sa-action-secondary"
            onClick={() => navigate('/super-admin/review-tasks')}
          >
            <ClipboardCheck size={16} />
            <span>Review Tasks</span>
            <span className={`sa-action-pill ${metrics.inReview > 0 ? 'highlight' : ''}`}>
              {loading ? <SkeletonBlock width={18} height={12} pill /> : metrics.inReview}
            </span>
          </button>

          <button
            type="button"
            className="sa-action-btn sa-action-secondary"
            onClick={() => navigate('/super-admin/deadline-requests')}
          >
            <CalendarClock size={16} />
            <span>Deadline Requests</span>
            <span className={`sa-action-pill ${pendingDeadlineRequests > 0 ? 'warning' : ''}`}>
              {loading ? <SkeletonBlock width={18} height={12} pill /> : pendingDeadlineRequests}
            </span>
          </button>
        </div>
      </header>

      {/* TOP 5-CARD CLICKABLE KPI STRIP */}
      <section className="sa-kpi-grid" aria-label="Task metrics">
        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate('/super-admin/tasks')}
        >
          <div className="sa-kpi-top">
            <span className="sa-kpi-label">Total Tasks</span>
            <span className="sa-kpi-icon indigo">
              <ClipboardList size={18} />
            </span>
          </div>
          <div className="sa-kpi-value">{loading ? <SkeletonBlock width={54} height={28} /> : metrics.total}</div>
          <div className="sa-kpi-meta">{loading ? <SkeletonBlock width={92} height={11} /> : `${metrics.inProgress} in progress`}</div>
        </button>

        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate('/super-admin/tasks?status=pending')}
        >
          <div className="sa-kpi-top">
            <span className="sa-kpi-label">Pending</span>
            <span className="sa-kpi-icon amber">
              <Clock size={18} />
            </span>
          </div>
          <div className="sa-kpi-value">{loading ? <SkeletonBlock width={48} height={28} /> : metrics.pending}</div>
          <div className="sa-kpi-meta">{loading ? <SkeletonBlock width={82} height={11} /> : `${pendingRate}% of total`}</div>
        </button>

        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate('/super-admin/review-tasks')}
        >
          <div className="sa-kpi-top">
            <span className="sa-kpi-label">In Review</span>
            <span className="sa-kpi-icon violet">
              <ClipboardCheck size={18} />
            </span>
          </div>
          <div className="sa-kpi-value">{loading ? <SkeletonBlock width={48} height={28} /> : metrics.inReview}</div>
          <div className="sa-kpi-meta">
            {loading ? <SkeletonBlock width={96} height={11} /> : metrics.inReview > 0 ? 'Awaiting sign-off' : 'All caught up'}
          </div>
        </button>

        <button
          type="button"
          className="sa-kpi-card"
          onClick={() => navigate('/super-admin/tasks?status=completed,approved')}
        >
          <div className="sa-kpi-top">
            <span className="sa-kpi-label">Completed &amp; Approved</span>
            <span className="sa-kpi-icon emerald">
              <CheckCircle2 size={18} />
            </span>
          </div>
          <div className="sa-kpi-value">{loading ? <SkeletonBlock width={54} height={28} /> : metrics.completed}</div>
          <div className="sa-kpi-meta">{loading ? <SkeletonBlock width={92} height={11} /> : `${completionRate}% completion`}</div>
        </button>

        <button
          type="button"
          className={`sa-kpi-card ${metrics.overdue >= 1 ? 'overdue' : ''}`}
          onClick={() => navigate('/super-admin/tasks?status=overdue')}
        >
          <div className="sa-kpi-top">
            <span className="sa-kpi-label">Overdue</span>
            <span className="sa-kpi-icon muted">
              <AlertTriangle size={18} />
            </span>
          </div>
          <div className="sa-kpi-value">{loading ? <SkeletonBlock width={44} height={28} /> : metrics.overdue}</div>
          <div className="sa-kpi-meta">
            {loading ? <SkeletonBlock width={94} height={11} /> : metrics.overdue >= 1 ? 'Needs attention' : 'No overdue tasks'}
          </div>
        </button>
      </section>

      {/* 2-COLUMN MAIN WORKSPACE */}
      <div className="sa-workspace-grid">
        {/* LEFT COLUMN */}
        <div className="sa-workspace-main">
          {delegatedEnabled && (
            <section className="sa-card sa-delegated-card">
              <div className="sa-card-header sa-delegated-header">
                <div className="sa-card-title-row">
                  <ShieldAlert size={18} className="sa-delegated-icon" />
                  <h2 className="sa-card-title">Tasks by Other Super Admins</h2>
                  <span className="sa-count-pill">{loading ? <SkeletonBlock width={20} height={12} pill /> : delegatedCounts.all}</span>
                </div>

                <div className="sa-segmented-tabs" role="tablist" aria-label="Filter delegated tasks">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={delegatedTab === 'all'}
                    className={`sa-seg-tab ${delegatedTab === 'all' ? 'active' : ''}`}
                    onClick={() => handleDelegatedTabChange('all')}
                  >
                    All ({delegatedCounts.all})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={delegatedTab === 'pending'}
                    className={`sa-seg-tab ${delegatedTab === 'pending' ? 'active' : ''}`}
                    onClick={() => handleDelegatedTabChange('pending')}
                  >
                    Pending ({delegatedCounts.pending})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={delegatedTab === 'submitted_for_review'}
                    className={`sa-seg-tab ${delegatedTab === 'submitted_for_review' ? 'active' : ''}`}
                    onClick={() => handleDelegatedTabChange('submitted_for_review')}
                  >
                    In Review ({delegatedCounts.inReview})
                  </button>
                </div>
              </div>

              <div className="sa-delegated-list">
                {loading ? (
                  <div style={{ padding: '0.5rem 0' }}>
                    <ListRowSkeletons count={3} avatar={false} compact />
                  </div>
                ) : visibleDelegatedTasks.length === 0 ? (
                  <div className="sa-empty-state">
                    {delegatedTab === 'all'
                      ? 'No tasks have been created by delegated Super Admins yet.'
                      : `No ${delegatedTab === 'pending' ? 'pending' : 'in-review'} delegated tasks right now.`}
                  </div>
                ) : (
                  visibleDelegatedTasks.map(task => {
                    const urgency = calculateUrgency(task);
                    const urgencyColor = getUrgencyColor(urgency);
                    const subCount = task.subtasks?.length || task.subtaskCount || 0;
                    const assigneeName = task.assignedTo?.name || 'Unassigned';
                    const dept = task.assignedTo?.department || task.delegatedTo?.department;

                    return (
                      <div
                        key={task._id}
                        className="sa-delegated-row"
                        style={{ borderLeftColor: urgencyColor }}
                        onClick={() => handleTaskClick(task)}
                      >
                        <div className="sa-delegated-row-main">
                          <div className="sa-delegated-row-title">
                            {task.taskId && <span className="sa-task-id">#{task.taskId}</span>}
                            <span className="sa-task-title-text">{task.title}</span>
                            {subCount > 0 && (
                              <span className="sa-subtask-tag">
                                <Layers size={11} /> {subCount} subtasks
                              </span>
                            )}
                          </div>
                          <div className="sa-delegated-row-meta">
                            <span>By {task.createdBy?.name || 'Delegated Admin'}</span>
                            <span className="sa-meta-sep">•</span>
                            <span>
                              To {assigneeName}
                              {dept ? ` (${dept})` : ''}
                            </span>
                            <span className="sa-meta-sep">•</span>
                            <span style={{ color: urgencyColor, fontWeight: 500 }}>
                              Due {formatShortDate(task.deadline)}
                            </span>
                          </div>
                        </div>

                        <span className={`sa-status-badge ${getStatusBadgeClass(task.status)}`}>
                          {formatStatusLabel(task.status)}
                        </span>
                      </div>
                    );
                  })
                )}
              </div>

              <div className="sa-card-footer">
                <button
                  type="button"
                  className="sa-text-link violet"
                  onClick={() => navigate('/super-admin/tasks?delegatedAdminOnly=true')}
                >
                  <span>View all {delegatedCounts.all} tasks by other Super Admins</span>
                  <ArrowRight size={14} />
                </button>
              </div>
            </section>
          )}

          {/* RECENT ACTIVITY CARD */}
          <section className="sa-card sa-activity-card">
            <div className="sa-card-header">
              <div>
                <h2 className="sa-card-title">Recent Activity</h2>
              </div>

              <div className="sa-activity-controls">
                <div className="sa-dept-filter-wrap" ref={deptDropdownRef}>
                  <button
                    type="button"
                    className={`sa-filter-btn ${selectedDept !== 'All' ? 'active' : ''}`}
                    onClick={() => setIsDeptDropdownOpen(prev => !prev)}
                  >
                    <Filter size={13} />
                    <span>{selectedDept !== 'All' ? selectedDept : 'School'}</span>
                    <ChevronDown
                      size={13}
                      className={isDeptDropdownOpen ? 'rotated' : ''}
                    />
                  </button>

                  {isDeptDropdownOpen && (
                    <div className="sa-dept-dropdown" role="listbox" aria-label="Filter recent activity by school">
                      <button
                        type="button"
                        className={`sa-dept-option ${selectedDept === 'All' ? 'selected' : ''}`}
                        onClick={() => {
                          setSelectedDept('All');
                          setIsDeptDropdownOpen(false);
                        }}
                      >
                        All Schools
                      </button>
                      {departments.map(dept => (
                        <button
                          type="button"
                          key={dept._id}
                          className={`sa-dept-option ${selectedDept === dept.name ? 'selected' : ''}`}
                          onClick={() => {
                            setSelectedDept(dept.name);
                            setIsDeptDropdownOpen(false);
                          }}
                        >
                          {dept.name}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  className="sa-text-link"
                  onClick={() => navigate('/super-admin/tasks')}
                >
                  <span>View all</span>
                  <ArrowRight size={14} />
                </button>
              </div>
            </div>

            <div className="sa-table-scroll">
              <table className="sa-activity-table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Assignee</th>
                    <th>Status</th>
                    <th>Deadline</th>
                  </tr>
                </thead>
                <tbody>
                  {loading ? (
                    <tr>
                      <td colSpan={4} style={{ padding: 0, border: 'none' }}>
                        <TableSkeletonRows rows={5} cols={4} />
                      </td>
                    </tr>
                  ) : filteredRecentTasks.length > 0 ? (
                    filteredRecentTasks.map(task => {
                      const urgency = calculateUrgency(task);
                      const urgencyColor = getUrgencyColor(urgency);
                      return (
                        <tr key={task._id} onClick={() => handleTaskClick(task)}>
                          <td>
                            <div className="sa-task-cell">
                              <span
                                className="sa-urgency-bar"
                                style={{ backgroundColor: urgencyColor }}
                                aria-hidden="true"
                              />
                              <div className="sa-task-cell-text">
                                {task.isSubtask ? (
                                  <span className="sa-subtask-chip">SUB #{task.taskId}</span>
                                ) : task.taskId ? (
                                  <span className="sa-task-id">#{task.taskId}</span>
                                ) : null}
                                <span className="sa-table-task-title">{task.title}</span>
                              </div>
                            </div>
                          </td>
                          <td>
                            <div className="sa-assignee-cell">
                              <span className="sa-assignee-avatar">
                                {task.assignedTo?.name ? task.assignedTo.name.charAt(0).toUpperCase() : '?'}
                              </span>
                              <span className="sa-assignee-name">
                                {task.assignedTo?.name || 'Unassigned'}
                              </span>
                            </div>
                          </td>
                          <td>
                            <span className={`sa-status-badge ${getStatusBadgeClass(task.status)}`}>
                              {formatStatusLabel(task.status)}
                            </span>
                          </td>
                          <td className="sa-date-cell">{formatDateTime(task.deadline)}</td>
                        </tr>
                      );
                    })
                  ) : (
                    <tr>
                      <td colSpan={4} className="sa-empty-table">
                        {selectedDept !== 'All'
                          ? `No recent tasks found for ${selectedDept}.`
                          : 'No recent tasks found.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>

        {/* RIGHT SIDEBAR COLUMN */}
        <aside className="sa-workspace-side">
          {/* SCHOOLS NEEDING ATTENTION */}
          <section className="sa-card">
            <div className="sa-card-header">
              <div className="sa-card-title-row">
                <Building2 size={17} className="sa-side-icon" />
                <h2 className="sa-card-title">Schools Needing Attention</h2>
              </div>
            </div>

            {loading ? (
              <div style={{ padding: '0.25rem 0' }}>
                <ListRowSkeletons count={4} avatar={false} compact />
              </div>
            ) : schoolsAttention.length === 0 ? (
              <div className="sa-empty-state">
                All schools are caught up on active tasks.
              </div>
            ) : (
              <div className="sa-school-list">
                {schoolsAttention.slice(0, 4).map(school => {
                  const totalPct = Math.min(100, Math.round((school.active / maxSchoolLoad) * 100));
                  const overduePct =
                    school.active > 0 ? Math.round((school.overdue / maxSchoolLoad) * 100) : 0;

                  return (
                    <button
                      type="button"
                      key={school.department}
                      className="sa-school-item"
                      onClick={() =>
                        navigate(`/super-admin/tasks?department=${encodeURIComponent(school.department)}`)
                      }
                    >
                      <div className="sa-school-top">
                        <span className="sa-school-name">{school.department}</span>
                        <span className="sa-school-counts">
                          {school.overdue > 0 && (
                            <span className="sa-school-overdue">{school.overdue} overdue</span>
                          )}
                          <span>{school.active} active</span>
                        </span>
                      </div>
                      <div className="sa-school-bar-track">
                        <div
                          className="sa-school-bar-active"
                          style={{ width: `${Math.max(6, totalPct)}%` }}
                        />
                        {overduePct > 0 && (
                          <div
                            className="sa-school-bar-overdue"
                            style={{ width: `${Math.max(4, overduePct)}%` }}
                          />
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* TASK STATUS BREAKDOWN */}
          <section className="sa-card">
            <div className="sa-card-header">
              <h2 className="sa-card-title">Task Status Breakdown</h2>
              <span className="sa-subtle-label">{loading ? <SkeletonBlock width={52} height={12} /> : `${metrics.total} total`}</span>
            </div>

            <div className="sa-breakdown-body">
              <div className="sa-donut-wrap">
                <svg width="136" height="136" viewBox="0 0 136 136" aria-hidden="true">
                  <circle
                    cx="68"
                    cy="68"
                    r={donutRadius}
                    fill="none"
                    stroke="#f1f5f9"
                    strokeWidth="14"
                  />
                  {donutSegments.map(seg => (
                    <circle
                      key={seg.key}
                      cx="68"
                      cy="68"
                      r={donutRadius}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth="14"
                      strokeDasharray={`${seg.dashLength} ${donutCircumference - seg.dashLength}`}
                      strokeDashoffset={-seg.offset}
                      transform="rotate(-90 68 68)"
                    />
                  ))}
                </svg>
                <div className="sa-donut-center">
                  <span className="sa-donut-pct">{loading ? <SkeletonBlock width={46} height={22} /> : `${completionRate}%`}</span>
                  <span className="sa-donut-sub">Completed</span>
                </div>
              </div>

              <div className="sa-legend-list">
                {breakdownItems.map(item => (
                  <button
                    type="button"
                    key={item.key}
                    className="sa-legend-row"
                    onClick={() => navigate(item.route)}
                  >
                    <span className="sa-legend-left">
                      <span
                        className="sa-legend-dot"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="sa-legend-label">{item.label}</span>
                    </span>
                    <span className="sa-legend-count">{loading ? <SkeletonBlock width={26} height={13} /> : item.value}</span>
                  </button>
                ))}
                {metrics.overdue > 0 && (
                  <button
                    type="button"
                    className="sa-legend-row sa-legend-row-overdue"
                    onClick={() => navigate('/super-admin/tasks?status=overdue')}
                  >
                    <span className="sa-legend-left">
                      <span
                        className="sa-legend-dot"
                        style={{ backgroundColor: '#708090' }}
                      />
                      <span className="sa-legend-label">Overdue</span>
                    </span>
                    <span className="sa-legend-count sa-legend-count-overdue">
                      {loading ? <SkeletonBlock width={24} height={13} /> : metrics.overdue}
                    </span>
                  </button>
                )}
              </div>
            </div>
          </section>
        </aside>
      </div>

      {/* TASK DETAIL MODAL */}
      {isTaskModalOpen && selectedTask && (
        <TaskModal
          task={selectedTask}
          onClose={() => {
            setIsTaskModalOpen(false);
            setSelectedTask(null);
          }}
          onRefresh={() => {
            loadDashboard();
          }}
          currentUser={currentUser}
          departments={departments}
          onOpenChat={t => setChatTask(t)}
        />
      )}

      {/* TASK CHAT DRAWER */}
      <TaskChatDrawer
        task={chatTask}
        currentUser={currentUser}
        isOpen={!!chatTask}
        onClose={() => setChatTask(null)}
      />
    </div>
  );
};

export default SuperAdminPage;
