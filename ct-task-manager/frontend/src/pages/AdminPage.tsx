import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  CheckCircle2,
  AlertCircle,
  ClipboardCheck,
  ArrowRight,
  Plus,
  CalendarClock,
  Users,
  RefreshCw,
  AlertTriangle,
  TrendingUp,
  PieChart as PieChartIcon,
  LayoutList,
  LayoutGrid,
  MessageSquare,
  Search,
  Layers,
  Flame,
  Inbox,
  Send,
} from 'lucide-react';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
} from 'recharts';
import { Link, useNavigate } from 'react-router-dom';
import { api, Task } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { calculateUrgency, getUrgencyColor } from '../utils/taskUrgency';
import TaskCard from '../components/TaskCard';
import TaskModal from '../components/TaskModal';
import TaskChatDrawer from '../components/TaskChatDrawer';
import { TaskCardSkeletonGrid, ListRowSkeletons, SkeletonBlock } from '../components/Skeleton';
import './AdminPage.css';

interface DeptStats {
  totalTasks: number;
  completedTasks: number;
  completionRate: number;
  activeTasks: number;
  highPriorityTasks: number;
  pendingReviewTasks: number;
  overdueTasks?: number;
  onHoldTasks?: number;
  pendingTasks?: number;
  inProgressTasks?: number;
  inReviewTasks?: number;
  rejectedTasks?: number;
  assignedCount?: number;
  createdCount?: number;
  priorityCounts?: {
    overdue: number;
    high: number;
    medium: number;
    low: number;
  };
  weeklyTrend?: Array<{
    label: string;
    created: number;
    completed: number;
  }>;
  staffWorkload?: Record<string, number>;
  staffStats?: Record<string, { active: number; completed: number; overdue: number }>;
}

type TaskTab = 'all' | 'active' | 'review' | 'overdue' | 'completed';
type StatsView = 'assigned' | 'created';

const buildTasksUrl = (scope: StatsView, extra?: Record<string, string>) => {
  const qs = new URLSearchParams({ scope, ...(extra || {}) }).toString();
  return `/admin/tasks?${qs}`;
};

const buildReviewUrl = (scope: StatsView) => `/admin/review-tasks?scope=${scope}`;

const formatStatusLabel = (status?: string) => {
  if (!status) return 'Pending';
  if (status === 'submitted_for_review') return 'In Review';
  return status.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
};

const formatShortDate = (dateStr?: string) => {
  if (!dateStr) return 'No due date';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

const formatRelativeDue = (task: any) => {
  if (!task?.deadline) return 'No deadline';
  const isDone = task.status === 'completed' || task.status === 'approved';
  if (isDone) return `Done • ${formatShortDate(task.completedAt || task.deadline)}`;
  const d = new Date(task.deadline);
  const now = new Date();
  d.setHours(0, 0, 0, 0);
  now.setHours(0, 0, 0, 0);
  const diff = Math.round((d.getTime() - now.getTime()) / 86400000);
  if (diff < 0) return `${Math.abs(diff)}d overdue`;
  if (diff === 0) return 'Due today';
  if (diff === 1) return 'Due tomorrow';
  return `Due in ${diff}d`;
};

const AdminPage: React.FC = () => {
  const navigate = useNavigate();
  const { currentUser: user } = useAuth();

  const [tasks, setTasks] = useState<Task[]>([]);
  const [team, setTeam] = useState<any[]>([]);
  const [stats, setStats] = useState<DeptStats | null>(null);
  const [pendingDeadlineRequests, setPendingDeadlineRequests] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [statsError, setStatsError] = useState<string | null>(null);

  // Primary Stats View Switch: My Assigned Stats (Super Admin → Dept Admin) vs My Team Stats (Dept Admin → Team)
  const [statsView, setStatsView] = useState<StatsView>('assigned');
  const [viewCounts, setViewCounts] = useState<{ assigned: number; created: number }>({
    assigned: 0,
    created: 0,
  });

  // Interactive UI controls
  const [activeTaskTab, setActiveTaskTab] = useState<TaskTab>('all');
  const [taskViewMode, setTaskViewMode] = useState<'list' | 'cards'>('list');
  const [teamSearch, setTeamSearch] = useState('');
  const [selectedTask, setSelectedTask] = useState<any>(null);
  const [chatTask, setChatTask] = useState<any | null>(null);
  const [openEditOnSelect, setOpenEditOnSelect] = useState(false);

  const completedUrl = buildTasksUrl(statsView, { status: 'completed,approved' });
  const activeUrl = buildTasksUrl(statsView, { status: 'pending,in_progress,submitted_for_review,rejected' });
  const reviewUrl = buildReviewUrl(statsView);
  const overdueUrl = buildTasksUrl(statsView, { status: 'overdue' });

  const fetchData = useCallback(
    async (targetScope: StatsView = statsView) => {
      if (!user) return;
      try {
        setStatsError(null);
        const adminId = user.id || (user as any)._id || '';
        const [tasksRes, teamRes, statsRes, deadlineRes] = await Promise.all([
          api.getTasks({ limit: 30, deptScope: targetScope }),
          adminId
            ? api
                .getAdminAssignments(adminId)
                .catch(() => ({ success: false, data: { assignments: [] } }))
            : Promise.resolve({ success: true, data: { assignments: [] } }),
          api.getDeptDashboardStats({ deptScope: targetScope }),
          api.getDeadlineRequests({ status: 'pending', limit: 1 }).catch(() => null),
        ]);

        setTasks(tasksRes?.data?.tasks || []);

        if (statsRes?.success && statsRes.data) {
          setStats(statsRes.data);
          setViewCounts({
            assigned: statsRes.data.assignedCount ?? 0,
            created: statsRes.data.createdCount ?? 0,
          });
        } else {
          setStats(null);
          setStatsError('Unable to load live department KPI statistics.');
        }

        if (deadlineRes?.success && typeof deadlineRes.data?.counts?.pending === 'number') {
          setPendingDeadlineRequests(deadlineRes.data.counts.pending);
        }

        const assignments = teamRes?.data?.assignments || [];
        setTeam(assignments.map((a: any) => a.staffId).filter(Boolean));
      } catch (err: any) {
        console.error('Failed to fetch dashboard data', err);
        setStats(null);
        setStatsError(err?.message || 'Unable to load live department statistics.');
      } finally {
        setLoading(false);
      }
    },
    [user, statsView]
  );

  useEffect(() => {
    fetchData(statsView);
    const handleRefreshEvent = () => fetchData(statsView);
    window.addEventListener('task-updated', handleRefreshEvent);
    window.addEventListener('task-review-updated', handleRefreshEvent);
    return () => {
      window.removeEventListener('task-updated', handleRefreshEvent);
      window.removeEventListener('task-review-updated', handleRefreshEvent);
    };
  }, [fetchData, statsView]);

  const handleStatsViewChange = (nextView: StatsView) => {
    if (nextView === statsView) return;
    setStatsView(nextView);
    setActiveTaskTab('all');
    setLoading(true);
  };

  // Derived metrics directly from backend stats
  const totalTasks = stats?.totalTasks ?? 0;
  const completedTasks = stats?.completedTasks ?? 0;
  const completionRate = stats?.completionRate ?? 0;
  const activeTaskCount = stats?.activeTasks ?? 0;
  const highPriorityCount = stats?.highPriorityTasks ?? 0;
  const pendingReviewCount = stats?.pendingReviewTasks ?? 0;
  const overdueCount = stats?.overdueTasks ?? 0;
  const onHoldCount = stats?.onHoldTasks ?? 0;
  const pendingCount = stats?.pendingTasks ?? 0;
  const inProgressCount = stats?.inProgressTasks ?? 0;
  const inReviewCount = stats?.inReviewTasks ?? pendingReviewCount;
  const rejectedCount = stats?.rejectedTasks ?? 0;

  const highPriorityPct =
    activeTaskCount > 0 ? Math.min(100, Math.round((highPriorityCount / activeTaskCount) * 100)) : 0;

  // Status Donut Data
  const statusChartData = useMemo(
    () =>
      [
        {
          key: 'completed',
          name: 'Completed & Approved',
          value: completedTasks,
          color: '#10b981',
          url: buildTasksUrl(statsView, { status: 'completed,approved' }),
        },
        {
          key: 'in_progress',
          name: 'In Progress',
          value: inProgressCount,
          color: '#3b82f6',
          url: buildTasksUrl(statsView, { status: 'in_progress' }),
        },
        {
          key: 'pending',
          name: 'Pending',
          value: pendingCount,
          color: '#f59e0b',
          url: buildTasksUrl(statsView, { status: 'pending' }),
        },
        {
          key: 'review',
          name: 'In Review',
          value: inReviewCount,
          color: '#8b5cf6',
          url: buildReviewUrl(statsView),
        },
        {
          key: 'rejected',
          name: 'Rejected',
          value: rejectedCount,
          color: '#ef4444',
          url: buildTasksUrl(statsView, { status: 'rejected' }),
        },
        {
          key: 'on_hold',
          name: 'On Hold',
          value: onHoldCount,
          color: '#14b8a6',
          url: buildTasksUrl(statsView, { status: 'on_hold' }),
        },
      ].filter((item) => item.value > 0),
    [completedTasks, inProgressCount, pendingCount, inReviewCount, rejectedCount, onHoldCount, statsView]
  );

  // Weekly Trend Data
  const weeklyTrend = useMemo(() => stats?.weeklyTrend || [], [stats?.weeklyTrend]);

  // Team Member Stats helper
  const getMemberStats = useCallback(
    (member: any) => {
      const mId = String(member?._id || member?.id || '');
      if (!mId) return { active: 0, completed: 0, overdue: 0 };
      if (stats?.staffStats?.[mId]) return stats.staffStats[mId];
      return {
        active: stats?.staffWorkload?.[mId] || 0,
        completed: 0,
        overdue: 0,
      };
    },
    [stats?.staffStats, stats?.staffWorkload]
  );

  const maxStaffActive = useMemo(
    () => Math.max(1, ...team.map((m: any) => getMemberStats(m).active)),
    [team, getMemberStats]
  );

  const activeTeamCount = useMemo(
    () => team.filter((m: any) => m.isActive !== false).length,
    [team]
  );

  const filteredTeam = useMemo(() => {
    const q = teamSearch.trim().toLowerCase();
    if (!q) return team;
    return team.filter(
      (m: any) =>
        String(m.name || '').toLowerCase().includes(q) ||
        String(m.universityId || '').toLowerCase().includes(q)
    );
  }, [team, teamSearch]);

  // Assembled tasks & interactive tab filter
  const assembledTasks = useMemo(() => {
    const parentTaskIds = new Set(
      tasks
        .filter((t: any) => !t.isSubtask && !t.parentTaskId)
        .map((t: any) => (t._id || t.id)?.toString())
    );
    return tasks.filter((t: any) => {
      const isSub = Boolean(t.isSubtask || t.parentTaskId);
      if (!isSub) return true;
      const pId = (t.parentTaskId?._id || t.parentTaskId)?.toString();
      return !parentTaskIds.has(pId);
    });
  }, [tasks]);

  const filteredDashboardTasks = useMemo(() => {
    const now = new Date();
    return assembledTasks.filter((t: any) => {
      const isDone = t.status === 'completed' || t.status === 'approved';
      if (activeTaskTab === 'active') return !isDone && t.status !== 'on_hold';
      if (activeTaskTab === 'review') return t.status === 'submitted_for_review';
      if (activeTaskTab === 'overdue') {
        return !isDone && t.status !== 'on_hold' && t.deadline && new Date(t.deadline) < now;
      }
      if (activeTaskTab === 'completed') return isDone;
      return true;
    });
  }, [assembledTasks, activeTaskTab]);

  const tabMoreUrl =
    activeTaskTab === 'active'
      ? activeUrl
      : activeTaskTab === 'review'
      ? reviewUrl
      : activeTaskTab === 'overdue'
      ? overdueUrl
      : activeTaskTab === 'completed'
      ? completedUrl
      : buildTasksUrl(statsView);

  const getAssigneeLabel = (t: any) => {
    if (t.assignmentMode === 'shared' || (Array.isArray(t.coAssignees) && t.coAssignees.length > 1)) {
      return `Team (${t.coAssignees.length})`;
    }
    const person = t.delegatedTo || t.assignedTo;
    return person?.name || 'Unassigned';
  };

  return (
    <div className="admin-dashboard">
      {/* Header Bar */}
      <header className="admin-header">
        <div className="admin-header-copy">
          <div className="admin-title-row">
            <h1 className="admin-page-title">Department Dashboard</h1>
            {user?.department && <span className="admin-dept-pill">{user.department}</span>}
          </div>
          <p className="admin-page-subtitle">
            Analytics, workload balance, approvals, and live progress across your department
          </p>
        </div>

        <div className="admin-header-actions">
          <button
            type="button"
            className="admin-action-btn admin-action-primary"
            onClick={() => navigate('/admin/tasks?create=true')}
          >
            <Plus size={16} />
            <span>Create Task</span>
          </button>

          <button
            type="button"
            className="admin-action-btn admin-action-secondary"
            onClick={() => navigate(reviewUrl)}
          >
            <ClipboardCheck size={16} />
            <span>Review Tasks</span>
            <span className={`admin-action-pill ${pendingReviewCount > 0 ? 'amber' : ''}`}>
              {loading ? <SkeletonBlock width={18} height={12} pill /> : pendingReviewCount}
            </span>
          </button>

          <button
            type="button"
            className="admin-action-btn admin-action-secondary"
            onClick={() => navigate('/admin/deadline-requests')}
          >
            <CalendarClock size={16} />
            <span>Deadlines</span>
            <span className={`admin-action-pill ${pendingDeadlineRequests > 0 ? 'warning' : ''}`}>
              {loading ? <SkeletonBlock width={18} height={12} pill /> : pendingDeadlineRequests}
            </span>
          </button>
        </div>
      </header>

      {/* Dual Stats View Switcher */}
      <nav className="admin-stats-switcher" aria-label="Dashboard Stats View">
        <button
          type="button"
          className={`admin-stats-switch-btn ${statsView === 'assigned' ? 'active' : ''}`}
          aria-pressed={statsView === 'assigned'}
          onClick={() => handleStatsViewChange('assigned')}
        >
          <span className="admin-switch-icon assigned">
            <Inbox size={16} />
          </span>
          <span className="admin-switch-text">
            <span className="admin-switch-title">My Assigned Stats</span>
            <span className="admin-switch-sub">Super Admin → Department Admin</span>
          </span>
          <span className="admin-switch-badge">{viewCounts.assigned}</span>
        </button>

        <button
          type="button"
          className={`admin-stats-switch-btn ${statsView === 'created' ? 'active' : ''}`}
          aria-pressed={statsView === 'created'}
          onClick={() => handleStatsViewChange('created')}
        >
          <span className="admin-switch-icon team">
            <Send size={16} />
          </span>
          <span className="admin-switch-text">
            <span className="admin-switch-title">My Team Stats</span>
            <span className="admin-switch-sub">Department Admin → Team Members</span>
          </span>
          <span className="admin-switch-badge">{viewCounts.created}</span>
        </button>
      </nav>

      {/* Error Banner */}
      {statsError && !loading && (
        <div className="admin-error-banner" role="alert">
          <div className="admin-error-copy">
            <AlertTriangle size={16} />
            <span>{statsError}</span>
          </div>
          <button type="button" className="admin-retry-btn" onClick={() => fetchData(statsView)}>
            <RefreshCw size={13} />
            <span>Retry</span>
          </button>
        </div>
      )}

      {/* 4 Clickable KPI Cards */}
      <section className="admin-kpi-grid" aria-label="Department KPIs">
        {/* 1. Completion Rate */}
        <button
          type="button"
          className="admin-widget admin-widget--emerald"
          onClick={() => navigate(completedUrl)}
          aria-label={`Completion Rate ${completionRate}%. Click to open completed tasks.`}
        >
          <div className="admin-widget-header">
            <span className="admin-widget-title">Completion Rate</span>
            <span className="admin-widget-icon-wrap emerald">
              <CheckCircle2 size={18} />
            </span>
          </div>
          <div className="admin-widget-value">
            {loading ? <SkeletonBlock width={68} height={32} /> : `${completionRate}%`}
          </div>
          <div className="admin-widget-sub">
            {loading ? (
              <SkeletonBlock width={120} height={12} />
            ) : (
              <span>
                <strong>{completedTasks}</strong> of <strong>{totalTasks}</strong>{' '}
                {statsView === 'assigned' ? 'targets completed' : 'team tasks done'}
              </span>
            )}
          </div>
          <div className="admin-progress-track" aria-hidden="true">
            <div
              className="admin-progress-fill emerald"
              style={{ width: `${Math.max(0, Math.min(100, completionRate))}%` }}
            />
          </div>
          <div className="admin-widget-footer">
            <span>View completed tasks</span>
            <ArrowRight size={14} className="admin-widget-arrow" />
          </div>
        </button>

        {/* 2. Active Tasks */}
        <button
          type="button"
          className="admin-widget admin-widget--blue"
          onClick={() => navigate(activeUrl)}
          aria-label={`Active Tasks ${activeTaskCount}. Click to open active tasks.`}
        >
          <div className="admin-widget-header">
            <span className="admin-widget-title">Active Tasks</span>
            <span className={`admin-widget-icon-wrap ${highPriorityCount > 0 ? 'red' : 'blue'}`}>
              <AlertCircle size={18} />
            </span>
          </div>
          <div className="admin-widget-value">
            {loading ? <SkeletonBlock width={50} height={32} /> : activeTaskCount}
          </div>
          <div className="admin-widget-sub">
            {loading ? (
              <SkeletonBlock width={118} height={12} />
            ) : (
              <span>
                <span className={highPriorityCount > 0 ? 'text-danger-strong' : ''}>
                  {pendingCount} pending
                </span>{' '}
                • {inProgressCount} in progress
              </span>
            )}
          </div>
          <div className="admin-widget-bars" aria-hidden="true">
            {highPriorityCount > 0 && (
              <div className="admin-widget-bar red" style={{ width: `${highPriorityPct}%` }} />
            )}
            <div className="admin-widget-bar blue" style={{ flex: 1 }} />
          </div>
          <div className="admin-widget-footer">
            <span>View active tasks</span>
            <ArrowRight size={14} className="admin-widget-arrow" />
          </div>
        </button>

        {/* 3. Awaiting Review */}
        <button
          type="button"
          className="admin-widget admin-widget--amber"
          onClick={() => navigate(reviewUrl)}
          aria-label={`Awaiting Review ${pendingReviewCount}. Click to review pending tasks.`}
        >
          <div className="admin-widget-header">
            <span className="admin-widget-title">Awaiting Review</span>
            <span
              className={`admin-widget-icon-wrap ${pendingReviewCount > 0 ? 'amber' : 'muted'}`}
            >
              <ClipboardCheck size={18} />
            </span>
          </div>
          <div className="admin-widget-value">
            {loading ? <SkeletonBlock width={50} height={32} /> : pendingReviewCount}
          </div>
          <div className="admin-widget-sub">
            {loading ? (
              <SkeletonBlock width={114} height={12} />
            ) : pendingReviewCount > 0 ? (
              <span className="text-amber-strong">Needs your approval</span>
            ) : (
              <span>All reviews caught up</span>
            )}
          </div>
          <div className="admin-progress-track" aria-hidden="true">
            <div
              className="admin-progress-fill amber"
              style={{
                width: `${
                  activeTaskCount > 0
                    ? Math.min(100, Math.round((pendingReviewCount / activeTaskCount) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
          <div className="admin-widget-footer">
            <span>Review pending tasks</span>
            <ArrowRight size={14} className="admin-widget-arrow" />
          </div>
        </button>

        {/* 4. Overdue Tasks */}
        <button
          type="button"
          className={`admin-widget admin-widget--overdue ${overdueCount > 0 ? 'has-overdue' : ''}`}
          onClick={() => navigate(overdueUrl)}
          aria-label={`Overdue Tasks ${overdueCount}. Click to view overdue tasks.`}
        >
          <div className="admin-widget-header">
            <span className="admin-widget-title">Overdue Tasks</span>
            <span className={`admin-widget-icon-wrap ${overdueCount > 0 ? 'danger-solid' : 'muted'}`}>
              <Flame size={18} />
            </span>
          </div>
          <div className="admin-widget-value">
            {loading ? <SkeletonBlock width={50} height={32} /> : overdueCount}
          </div>
          <div className="admin-widget-sub">
            {loading ? (
              <SkeletonBlock width={110} height={12} />
            ) : overdueCount > 0 ? (
              <span>Requires immediate follow-up</span>
            ) : (
              <span>Everything is on schedule</span>
            )}
          </div>
          <div className="admin-progress-track" aria-hidden="true">
            <div
              className="admin-progress-fill danger"
              style={{
                width: `${
                  activeTaskCount > 0
                    ? Math.min(100, Math.round((overdueCount / activeTaskCount) * 100))
                    : 0
                }%`,
              }}
            />
          </div>
          <div className="admin-widget-footer">
            <span>View overdue tasks</span>
            <ArrowRight size={14} className="admin-widget-arrow" />
          </div>
        </button>
      </section>

      {/* Analytics Row: Status Donut + Weekly Activity Trend */}
      <section className="admin-analytics-grid" aria-label="Department Analytics">
        {/* Status Distribution Donut */}
        <div className="admin-card">
          <div className="admin-card-head">
            <div className="admin-card-title-row">
              <span className="admin-card-icon indigo">
                <PieChartIcon size={17} />
              </span>
              <div>
                <h2 className="admin-card-title">Task Status Overview</h2>
                <p className="admin-card-subtitle">Click any status to filter tasks</p>
              </div>
            </div>
            <span className="admin-count-badge">{totalTasks} total</span>
          </div>

          {loading ? (
            <div className="admin-chart-skeleton">
              <SkeletonBlock width={180} height={180} />
            </div>
          ) : statusChartData.length === 0 ? (
            <div className="admin-chart-empty">No tasks available to chart yet.</div>
          ) : (
            <div className="admin-donut-layout">
              <div className="admin-donut-box">
                <ResponsiveContainer width="100%" height={210}>
                  <PieChart>
                    <Pie
                      data={statusChartData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={58}
                      outerRadius={86}
                      paddingAngle={2}
                      strokeWidth={0}
                      onClick={(entry: any) => {
                        if (entry?.url) navigate(entry.url);
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      {statusChartData.map((entry) => (
                        <Cell key={entry.key} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(val: any, name: any) => [
                        `${val} (${totalTasks > 0 ? Math.round((Number(val) / totalTasks) * 100) : 0}%)`,
                        name,
                      ]}
                      contentStyle={{
                        borderRadius: '10px',
                        border: '1px solid #e2e8f0',
                        boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
                        fontSize: '0.8rem',
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
                <div className="admin-donut-center">
                  <span className="admin-donut-pct">{completionRate}%</span>
                  <span className="admin-donut-lbl">Done</span>
                </div>
              </div>

              <div className="admin-donut-legend">
                {statusChartData.map((item) => {
                  const pct = totalTasks > 0 ? Math.round((item.value / totalTasks) * 100) : 0;
                  return (
                    <button
                      type="button"
                      key={item.key}
                      className="admin-legend-row"
                      onClick={() => navigate(item.url)}
                    >
                      <span className="admin-legend-dot" style={{ backgroundColor: item.color }} />
                      <span className="admin-legend-name">{item.name}</span>
                      <span className="admin-legend-val">{item.value}</span>
                      <span className="admin-legend-pct">{pct}%</span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        {/* 6-Week Activity Trend */}
        <div className="admin-card">
          <div className="admin-card-head">
            <div className="admin-card-title-row">
              <span className="admin-card-icon emerald">
                <TrendingUp size={17} />
              </span>
              <div>
                <h2 className="admin-card-title">Task Activity Trend</h2>
                <p className="admin-card-subtitle">Created vs completed over the last 6 weeks</p>
              </div>
            </div>
            <div className="admin-mini-legend">
              <span>
                <i style={{ background: '#3b82f6' }} /> Created
              </span>
              <span>
                <i style={{ background: '#10b981' }} /> Completed
              </span>
            </div>
          </div>

          {loading ? (
            <div className="admin-chart-skeleton">
              <SkeletonBlock width="100%" height={200} />
            </div>
          ) : weeklyTrend.length === 0 ? (
            <div className="admin-chart-empty">No recent activity data.</div>
          ) : (
            <div className="admin-area-box">
              <ResponsiveContainer width="100%" height={215}>
                <AreaChart data={weeklyTrend} margin={{ top: 10, right: 12, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gradCreated" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.25} />
                      <stop offset="95%" stopColor="#3b82f6" stopOpacity={0.02} />
                    </linearGradient>
                    <linearGradient id="gradCompleted" x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor="#10b981" stopOpacity={0.28} />
                      <stop offset="95%" stopColor="#10b981" stopOpacity={0.02} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 11, fill: '#64748b' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      borderRadius: '10px',
                      border: '1px solid #e2e8f0',
                      boxShadow: '0 8px 20px rgba(15, 23, 42, 0.08)',
                      fontSize: '0.8rem',
                    }}
                  />
                  <Area
                    type="monotone"
                    dataKey="created"
                    name="Created"
                    stroke="#3b82f6"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#gradCreated)"
                  />
                  <Area
                    type="monotone"
                    dataKey="completed"
                    name="Completed"
                    stroke="#10b981"
                    strokeWidth={2.2}
                    fillOpacity={1}
                    fill="url(#gradCompleted)"
                  />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </section>

      {/* Bottom Interactive Workspace: Focus Task Feed + Team Availability */}
      <div className="admin-workspace">
        {/* Left: Compact Task Focus Feed */}
        <section className="admin-card admin-focus-card" aria-label="Department Tasks">
          <div className="admin-focus-header">
            <div>
              <h2 className="admin-card-title">
                {statsView === 'assigned' ? 'Assigned Tasks (Super Admin)' : 'Team Tasks (Assigned by You)'}
              </h2>
              <p className="admin-card-subtitle">
                {statsView === 'assigned'
                  ? 'Targets and tasks assigned to you by Super Admin'
                  : 'Tasks delegated by your department to team members'}
              </p>
            </div>

            <div className="admin-focus-controls">
              <div className="admin-seg-tabs" role="tablist" aria-label="Filter recent tasks">
                {(
                  [
                    { key: 'all', label: 'All' },
                    { key: 'active', label: 'Active' },
                    { key: 'review', label: 'Review' },
                    { key: 'overdue', label: 'Overdue' },
                    { key: 'completed', label: 'Done' },
                  ] as Array<{ key: TaskTab; label: string }>
                ).map((tab) => (
                  <button
                    key={tab.key}
                    type="button"
                    role="tab"
                    aria-selected={activeTaskTab === tab.key}
                    className={`admin-seg-tab ${activeTaskTab === tab.key ? 'active' : ''}`}
                    onClick={() => setActiveTaskTab(tab.key)}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              <div className="admin-view-switch" role="group" aria-label="Task view mode">
                <button
                  type="button"
                  className={`admin-view-btn ${taskViewMode === 'list' ? 'active' : ''}`}
                  onClick={() => setTaskViewMode('list')}
                  title="Compact list view"
                  aria-label="Compact list view"
                >
                  <LayoutList size={14} />
                </button>
                <button
                  type="button"
                  className={`admin-view-btn ${taskViewMode === 'cards' ? 'active' : ''}`}
                  onClick={() => setTaskViewMode('cards')}
                  title="Card deck view"
                  aria-label="Card deck view"
                >
                  <LayoutGrid size={14} />
                </button>
              </div>
            </div>
          </div>

          {loading ? (
            taskViewMode === 'cards' ? (
              <TaskCardSkeletonGrid count={4} />
            ) : (
              <div style={{ padding: '0.5rem 0' }}>
                <ListRowSkeletons count={5} avatar={false} compact />
              </div>
            )
          ) : filteredDashboardTasks.length === 0 ? (
            <div className="admin-empty-card">
              <p className="admin-empty-title">No tasks in this view</p>
              <p className="admin-empty-sub">
                {activeTaskTab === 'all'
                  ? 'Create a task to get started with your department.'
                  : 'Try switching tabs or open the full tasks page.'}
              </p>
              <button
                type="button"
                className="admin-action-btn admin-action-primary"
                onClick={() => navigate('/admin/tasks?create=true')}
              >
                <Plus size={15} />
                <span>Create Task</span>
              </button>
            </div>
          ) : taskViewMode === 'list' ? (
            <div className="admin-task-rows">
              {filteredDashboardTasks.slice(0, 7).map((task: any) => {
                const urgency = calculateUrgency(task);
                const urgencyColor = getUrgencyColor(urgency);
                const subCount = task.subtasks?.length || task.subtaskCount || 0;
                const isOverdueRow =
                  task.status !== 'completed' &&
                  task.status !== 'approved' &&
                  task.status !== 'on_hold' &&
                  task.deadline &&
                  new Date(task.deadline) < new Date();
                return (
                  <div
                    key={task._id || task.id}
                    className="admin-task-row"
                    style={{ borderLeftColor: isOverdueRow ? '#dc2626' : urgencyColor }}
                    onClick={() => {
                      setOpenEditOnSelect(false);
                      setSelectedTask(task);
                    }}
                  >
                    <div className="admin-task-row-main">
                      <div className="admin-task-row-title-line">
                        {task.taskId && <span className="admin-task-id">#{task.taskId}</span>}
                        <span className="admin-task-row-title">{task.title}</span>
                        {subCount > 0 && (
                          <span className="admin-subtask-chip">
                            <Layers size={10} /> {subCount}
                          </span>
                        )}
                      </div>
                      <div className="admin-task-row-meta">
                        <span>{getAssigneeLabel(task)}</span>
                        <span className="admin-dot-sep">•</span>
                        <span className={isOverdueRow ? 'text-danger-strong' : ''}>
                          {formatRelativeDue(task)}
                        </span>
                      </div>
                    </div>

                    <div className="admin-task-row-right">
                      <span className={`admin-status-badge st-${task.status}`}>
                        {formatStatusLabel(task.status)}
                      </span>
                      <button
                        type="button"
                        className="admin-row-chat-btn"
                        title="Open task chat"
                        aria-label={`Open chat for ${task.title}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setChatTask(task);
                        }}
                      >
                        <MessageSquare size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="admin-tasks-deck-grid">
              {filteredDashboardTasks.slice(0, 6).map((task: any) => (
                <TaskCard
                  key={task._id || task.id}
                  task={task}
                  currentUser={user}
                  onClick={() => {
                    setOpenEditOnSelect(false);
                    setSelectedTask(task);
                  }}
                  onEdit={() => {
                    setOpenEditOnSelect(true);
                    setSelectedTask(task);
                  }}
                  onOpenChat={(t) => setChatTask(t)}
                  onSubtaskCreated={() => fetchData()}
                  onTaskDeleted={() => fetchData()}
                  onTaskUpdated={() => fetchData()}
                />
              ))}
            </div>
          )}

          <div className="admin-focus-footer">
            <Link to={tabMoreUrl} className="admin-view-all">
              <span>Open full {activeTaskTab === 'all' ? 'tasks' : activeTaskTab} list</span>
              <ArrowRight size={14} />
            </Link>
          </div>
        </section>

        {/* Right: Interactive Team Availability Card */}
        <aside className="admin-side-column" aria-label="Team Availability">
          <div className="admin-card admin-team-card">
            <div className="admin-team-header">
              <div className="admin-team-header-left">
                <span className="admin-card-icon indigo">
                  <Users size={16} />
                </span>
                <h2 className="admin-card-title">
                  {statsView === 'assigned' ? 'Team Support Load' : 'Team Performance'}
                </h2>
              </div>
              {!loading && (
                <span className="admin-team-count-pill">
                  {activeTeamCount}/{team.length} active
                </span>
              )}
            </div>

            {team.length > 4 && (
              <div className="admin-team-search">
                <Search size={13} />
                <input
                  type="text"
                  placeholder="Search team member..."
                  value={teamSearch}
                  onChange={(e) => setTeamSearch(e.target.value)}
                />
              </div>
            )}

            <div className="admin-team-list">
              {loading ? (
                <div style={{ padding: '0.25rem 0' }}>
                  <ListRowSkeletons count={4} compact />
                </div>
              ) : filteredTeam.length === 0 ? (
                <div className="admin-team-empty">
                  <p>
                    {team.length === 0
                      ? 'No staff members assigned yet.'
                      : 'No matching team members.'}
                  </p>
                </div>
              ) : (
                filteredTeam.map((member: any) => {
                  const memberId = member._id || member.id;
                  const ms = getMemberStats(member);
                  const isActive = member.isActive !== false;
                  const loadPct = Math.round((ms.active / maxStaffActive) * 100);
                  const loadClass =
                    ms.active >= 5 ? 'load-high' : ms.active > 0 ? 'load-medium' : 'load-zero';

                  return (
                    <button
                      type="button"
                      className="admin-team-item"
                      key={memberId}
                      onClick={() => navigate(`/admin/staff/${memberId}/tasks`)}
                      title={`View tasks for ${member.name}`}
                    >
                      <div
                        className="admin-team-avatar"
                        style={{
                          backgroundImage: `url(https://ui-avatars.com/api/?name=${encodeURIComponent(
                            member.name || 'User'
                          )}&background=eef2ff&color=3730a3)`,
                        }}
                      >
                        <span
                          className={`admin-team-status ${isActive ? 'status-green' : 'status-red'}`}
                        />
                      </div>
                      <div className="admin-team-info">
                        <div className="admin-team-top-line">
                          <span className="admin-team-name">{member.name}</span>
                          <span className={`admin-team-load ${loadClass}`}>
                            {ms.active} active
                          </span>
                        </div>
                        <div className="admin-team-role">
                          ID: {member.universityId || '—'} • {ms.completed} done
                          {ms.overdue > 0 && (
                            <span className="admin-team-overdue"> • {ms.overdue} overdue</span>
                          )}
                        </div>
                        <div className="admin-team-bar-track" aria-hidden="true">
                          <div
                            className={`admin-team-bar-fill ${loadClass}`}
                            style={{ width: `${ms.active > 0 ? Math.max(8, loadPct) : 0}%` }}
                          />
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>

            <button
              type="button"
              className="admin-btn-full"
              onClick={() => navigate('/admin/staff')}
            >
              <span>Manage My Team</span>
              <ArrowRight size={14} />
            </button>
          </div>
        </aside>
      </div>

      {selectedTask && (
        <TaskModal
          task={selectedTask}
          currentUser={user}
          initialEditMode={openEditOnSelect}
          onClose={() => {
            setSelectedTask(null);
            setOpenEditOnSelect(false);
          }}
          onRefresh={() => {
            fetchData();
            api
              .getTaskById(selectedTask._id || selectedTask.id)
              .then((res) => setSelectedTask(res.data.task))
              .catch(() => setSelectedTask(null));
          }}
          onOpenChat={(t) => setChatTask(t)}
        />
      )}

      <TaskChatDrawer
        task={chatTask}
        currentUser={user}
        isOpen={!!chatTask}
        onClose={() => setChatTask(null)}
        onMessageSent={() => {
          fetchData();
          if (selectedTask) {
            api
              .getTaskById(selectedTask._id || selectedTask.id)
              .then((res) => setSelectedTask(res.data.task))
              .catch(() => setSelectedTask(null));
          }
        }}
      />
    </div>
  );
};

export default AdminPage;
