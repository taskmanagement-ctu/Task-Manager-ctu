import React, { useState, useEffect, useLayoutEffect, useRef } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import TaskCard from '../components/TaskCard';
import TaskModal from '../components/TaskModal';
import CreateTaskView from '../components/CreateTaskView';
import TaskChatDrawer from '../components/TaskChatDrawer';
import { TaskCardSkeletonGrid } from '../components/Skeleton';
import { Search, Plus, SlidersHorizontal, LayoutGrid, Inbox, Send, RotateCcw, ArrowLeft } from 'lucide-react';
import {
  calculateUrgency,
  DeadlineSortOption,
  DEADLINE_SORT_OPTIONS,
  sortTasksByDeadline,
} from '../utils/taskUrgency';
import ExportDropdownMenu from '../components/ExportDropdownMenu';
import PageSelector from '../components/PageSelector';
import { exportTasks } from '../utils/generalExport';
import './TasksPage.css';

const PRIORITY_FILTER_OPTIONS = [
  { value: 'All', label: 'Priority: All', dotClass: null },
  { value: 'RED', label: 'High Priority', dotClass: 'tasks-priority-dot--red' },
  { value: 'YELLOW', label: 'Medium Priority', dotClass: 'tasks-priority-dot--yellow' },
  { value: 'GREEN', label: 'Low Priority', dotClass: 'tasks-priority-dot--green' },
  { value: 'OVERDUE', label: 'Overdue', dotClass: 'tasks-priority-dot--overdue' },
] as const;

const TasksPage: React.FC = () => {
  const { currentUser: user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const dashboardPath =
    user?.role === 'super_admin'
      ? '/super-admin'
      : user?.role === 'department_admin'
      ? '/admin'
      : '/staff';

  const [tasks, setTasks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [pendingReviewsCount, setPendingReviewsCount] = useState<number | null>(null);

  // Filters
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const abortControllerRef = useRef<AbortController | null>(null);
  const latestRequestIdRef = useRef(0);
  const [statusFilter, setStatusFilter] = useState<string>(
    () => searchParams.get('status') || 'All'
  );
  const [priorityFilter, setPriorityFilter] = useState<string>(
    () => searchParams.get('priority') || 'All'
  ); // Color/Priority filter
  const [schoolFilter, setSchoolFilter] = useState<string>(
    () => searchParams.get('department') || 'All'
  ); // Department/School filter
  const [taskTypeFilter, setTaskTypeFilter] = useState('All');
  const [deadlineSort, setDeadlineSort] = useState<DeadlineSortOption>(() => {
    const raw = searchParams.get('sortBy');
    return raw && DEADLINE_SORT_OPTIONS.some((o) => o.value === raw)
      ? (raw as DeadlineSortOption)
      : 'default';
  });
  const [teamOnlyFilter, setTeamOnlyFilter] = useState(false); // Super Admin Team Tasks toggle
  const [delegatedAdminOnlyFilter, setDelegatedAdminOnlyFilter] = useState<boolean>(
    () => searchParams.get('delegatedAdminOnly') === 'true'
  );
  const [deptScope, setDeptScope] = useState<'all' | 'assigned' | 'created'>(() => {
    const raw = searchParams.get('scope');
    return raw === 'assigned' || raw === 'created' ? raw : 'all';
  });
  const [deptScopeCounts, setDeptScopeCounts] = useState<{
    all: number;
    assigned: number;
    created: number;
  } | null>(null);
  const scopeTabsRef = useRef<HTMLDivElement>(null);
  const scopeTabBtnRefs = useRef<Record<'all' | 'assigned' | 'created', HTMLButtonElement | null>>({
    all: null,
    assigned: null,
    created: null,
  });
  const [scopeIndicator, setScopeIndicator] = useState<{ left: number; width: number; ready: boolean; animate: boolean }>({
    left: 0,
    width: 0,
    ready: false,
    animate: false,
  });

  // View & Mobile Filter Controls
  const [showMobileFilters, setShowMobileFilters] = useState<boolean>(false);
  const [isPriorityMenuOpen, setIsPriorityMenuOpen] = useState<boolean>(false);
  const priorityDropdownRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!isPriorityMenuOpen) return;
    const handleOutsideClick = (e: MouseEvent) => {
      if (priorityDropdownRef.current && !priorityDropdownRef.current.contains(e.target as Node)) {
        setIsPriorityMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPriorityMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isPriorityMenuOpen]);

  // Departments list for school filter
  const [departments, setDepartments] = useState<any[]>([]);

  // Available Assignees (for Dept Admin & Super Admin)
  const [availableAssignees, setAvailableAssignees] = useState<any[]>([]);

  // Modals & Views
  const [selectedTask, setSelectedTask] = useState<any | null>(null);
  const [chatTask, setChatTask] = useState<any | null>(null);
  const [isCreatingTask, setIsCreatingTask] = useState<boolean>(
    () => searchParams.get('create') === 'true'
  );

  useLayoutEffect(() => {
    if (user?.role !== 'department_admin' || isCreatingTask) return;
    const container = scopeTabsRef.current;
    const activeBtn = scopeTabBtnRefs.current[deptScope];
    if (!container || !activeBtn) return;

    const updateIndicator = (shouldAnimate: boolean) => {
      setScopeIndicator((prev) => ({
        left: activeBtn.offsetLeft,
        width: activeBtn.offsetWidth,
        ready: true,
        animate: shouldAnimate && prev.ready,
      }));
    };

    updateIndicator(true);

    if (typeof ResizeObserver !== 'undefined') {
      let isInitialObserve = true;
      const ro = new ResizeObserver(() => {
        if (isInitialObserve) {
          isInitialObserve = false;
          return;
        }
        updateIndicator(false);
      });
      ro.observe(container);
      ro.observe(activeBtn);
      return () => ro.disconnect();
    }
    const onResize = () => updateIndicator(false);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [deptScope, deptScopeCounts, user?.role, isCreatingTask]);
  const syncedUrlFiltersRef = useRef({
    status: searchParams.get('status') || 'All',
    priority: searchParams.get('priority') || 'All',
    department: searchParams.get('department') || 'All',
    delegatedAdminOnly: searchParams.get('delegatedAdminOnly') === 'true',
    scope: (searchParams.get('scope') === 'assigned' || searchParams.get('scope') === 'created' ? searchParams.get('scope') : 'all') as 'all' | 'assigned' | 'created',
  });

  useEffect(() => {
    const nextStatus = searchParams.get('status') || 'All';
    const nextPriority = searchParams.get('priority') || 'All';
    const nextDept = searchParams.get('department') || 'All';
    const nextDelegated = searchParams.get('delegatedAdminOnly') === 'true';
    const rawScope = searchParams.get('scope');
    const nextScope = (rawScope === 'assigned' || rawScope === 'created' ? rawScope : 'all') as 'all' | 'assigned' | 'created';
    const shouldCreate = searchParams.get('create') === 'true';

    const prev = syncedUrlFiltersRef.current;
    if (nextStatus !== prev.status) {
      setStatusFilter(nextStatus);
      setPage(1);
    }
    if (nextPriority !== prev.priority) {
      setPriorityFilter(nextPriority);
      setPage(1);
    }
    if (nextDept !== prev.department) {
      setSchoolFilter(nextDept);
      setPage(1);
    }
    if (nextDelegated !== prev.delegatedAdminOnly) {
      setDelegatedAdminOnlyFilter(nextDelegated);
      if (nextDelegated) setTeamOnlyFilter(false);
      setPage(1);
    }
    if (nextScope !== prev.scope) {
      setDeptScope(nextScope);
      setPage(1);
    }
    syncedUrlFiltersRef.current = {
      status: nextStatus,
      priority: nextPriority,
      department: nextDept,
      delegatedAdminOnly: nextDelegated,
      scope: nextScope,
    };

    if (shouldCreate) {
      setIsCreatingTask(true);
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('create');
      setSearchParams(nextParams, { replace: true });
    }
  }, [searchParams]);
  const [creatingSubtaskFor, setCreatingSubtaskFor] = useState<string | null>(null);
  const [isExporting, setIsExporting] = useState(false);
  const [openEditOnSelect, setOpenEditOnSelect] = useState(false);

  const handleExportTasks = async (format: 'excel' | 'pdf' | 'csv') => {
    try {
      setIsExporting(true);
      let dataToExport = tasks;
      try {
        const commonParams = {
          limit: 2000,
          search,
          status: statusFilter !== 'All' ? statusFilter : undefined,
          department: (!teamOnlyFilter && schoolFilter !== 'All') ? schoolFilter : undefined,
          deptScope: user?.role === 'department_admin' && deptScope !== 'all' ? deptScope : undefined,
          teamOnly: teamOnlyFilter ? 'true' : undefined,
          delegatedAdminOnly: delegatedAdminOnlyFilter ? 'true' : undefined,
          overdue: priorityFilter === 'OVERDUE' ? 'true' : undefined,
          sortBy: deadlineSort === 'default' ? 'createdAt_desc' : deadlineSort,
          tzOffset: String(new Date().getTimezoneOffset()),
        };

        if (taskTypeFilter === 'All') {
          const [fullRes, subRes] = await Promise.all([
            api.getTasks({ ...commonParams }),
            api.getTasks({ ...commonParams, taskType: 'subtask' }).catch(() => ({ data: { tasks: [] } })),
          ]);

          const topTasks = fullRes.data?.tasks || [];
          const explicitSubtasks = subRes.data?.tasks || [];

          const seenIds = new Set<string>();
          const mainTasks: any[] = [];
          const subtasksByParent = new Map<string, any[]>();
          const allSubtasks: any[] = [];

          const registerSubtask = (st: any, fallbackParent?: any) => {
            const id = String(st._id || st.id || '');
            if (!id || seenIds.has(id)) return;
            seenIds.add(id);

            const normalized =
              !st.parentTaskId?.taskId && fallbackParent
                ? { ...st, parentTaskId: { _id: fallbackParent._id, taskId: fallbackParent.taskId, title: fallbackParent.title } }
                : st;

            allSubtasks.push(normalized);
            const pId = String(normalized.parentTaskId?._id || normalized.parentTaskId || '');
            if (pId) {
              if (!subtasksByParent.has(pId)) subtasksByParent.set(pId, []);
              subtasksByParent.get(pId)!.push(normalized);
            }
          };

          topTasks.forEach((t: any) => {
            if (!t.isSubtask) {
              const id = String(t._id || t.id || '');
              if (id && !seenIds.has(id)) {
                seenIds.add(id);
                mainTasks.push(t);
              }
            }
          });

          // Prefer backend-filtered subtasks first so active status/department/search filters are respected
          explicitSubtasks.forEach((st: any) => registerSubtask(st));
          topTasks.forEach((t: any) => {
            if (t.isSubtask) {
              registerSubtask(t);
            } else if (
              statusFilter === 'All' &&
              schoolFilter === 'All' &&
              !search.trim() &&
              Array.isArray(t.subtasks)
            ) {
              t.subtasks.forEach((st: any) => registerSubtask(st, t));
            }
          });

          const combined: any[] = [];
          const addedCombined = new Set<string>();

          mainTasks.forEach((mt: any) => {
            const mtId = String(mt._id || mt.id || '');
            if (!addedCombined.has(mtId)) {
              addedCombined.add(mtId);
              combined.push(mt);
            }
            const children = subtasksByParent.get(mtId) || [];
            children.forEach((st: any) => {
              const stId = String(st._id || st.id || '');
              if (!addedCombined.has(stId)) {
                addedCombined.add(stId);
                combined.push(st);
              }
            });
          });

          // Append any remaining subtasks whose parent main task was filtered out
          allSubtasks.forEach((st: any) => {
            const stId = String(st._id || st.id || '');
            if (!addedCombined.has(stId)) {
              addedCombined.add(stId);
              combined.push(st);
            }
          });

          if (combined.length > 0) {
            dataToExport = combined;
          }
        } else {
          const fullRes = await api.getTasks({
            ...commonParams,
            taskType: taskTypeFilter,
          });
          if (fullRes.data?.tasks && fullRes.data.tasks.length > 0) {
            dataToExport = fullRes.data.tasks;
          }
        }
      } catch (err) {
        console.warn('Could not fetch all tasks for export, falling back to current page', err);
      }
      await exportTasks(dataToExport, format, {
        status: statusFilter,
        department: schoolFilter,
        search,
        taskType: taskTypeFilter,
      });
    } catch (err: any) {
      console.error('Export error', err);
      alert('Failed to export tasks: ' + (err.message || 'Unknown error'));
    } finally {
      setIsExporting(false);
    }
  };

  useEffect(() => {
    const trimmed = search.trim();
    if (!trimmed) {
      setDebouncedSearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedSearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [search]);

  const loadTasks = async (targetPage?: number, overrideSearch?: string) => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
    }
    const controller = new AbortController();
    abortControllerRef.current = controller;
    const requestId = ++latestRequestIdRef.current;

    try {
      setLoading(true);
      setError('');
      const p = targetPage !== undefined ? targetPage : page;
      const activeSearch = overrideSearch !== undefined ? overrideSearch : debouncedSearch;
      const res = await api.getTasks({
        page: p,
        limit: 50, // Fetch a larger batch to support client-side priority/sorting
        search: activeSearch,
        status: statusFilter !== 'All' ? statusFilter : undefined,
        taskType: taskTypeFilter !== 'All' ? taskTypeFilter : undefined,
        department: (!teamOnlyFilter && schoolFilter !== 'All') ? schoolFilter : undefined,
        deptScope: user?.role === 'department_admin' && deptScope !== 'all' ? deptScope : undefined,
        teamOnly: teamOnlyFilter ? 'true' : undefined,
        delegatedAdminOnly: delegatedAdminOnlyFilter ? 'true' : undefined,
        overdue: priorityFilter === 'OVERDUE' ? 'true' : undefined,
        sortBy: deadlineSort === 'default' ? 'createdAt_desc' : deadlineSort,
        tzOffset: String(new Date().getTimezoneOffset()),
        signal: controller.signal,
      });
      if (requestId !== latestRequestIdRef.current) return;
      setTasks(res.data.tasks);
      setTotalPages(res.data.pagination.totalPages);
    } catch (err: any) {
      if (err?.name === 'AbortError' || requestId !== latestRequestIdRef.current) return;
      setError(err.message);
    } finally {
      if (requestId === latestRequestIdRef.current) {
        setLoading(false);
      }
    }
  };

  const loadPendingCount = async () => {
    if (!user) return;
    try {
      if (user.role === 'staff') {
        const res = await api.getTasks({ limit: 1, status: 'submitted_for_review' });
        setPendingReviewsCount(res.data.pagination.total);
      } else if (user.role === 'department_admin') {
        const res = await api.getTasks({ limit: 1, status: 'submitted_for_review', myReviewsOnly: 'true' });
        setPendingReviewsCount(res.data.pagination.total);
      } else {
        const res = await api.getTasks({ limit: 1, status: 'submitted_for_review', reviewStage: user.role });
        setPendingReviewsCount(res.data.pagination.total);
      }
    } catch (err) {
      console.error('Failed to load pending reviews count', err);
    }
  };

  const loadAssignees = async () => {
    if (user?.role === 'staff') return;

    try {
      if (user?.role === 'super_admin' || user?.canCreateSuperAdminTasks) {
        const [usersRes, teamRes] = await Promise.all([
          api.getUsers({ limit: 1000, status: 'Active' }),
          api.getAdminAssignments(user.id).catch(() => ({ data: { assignments: [] } }))
        ]);

        const myTeamStaffIds = new Set(
          (teamRes.data?.assignments || []).map((a: any) => a.staffId?._id || a.staffId?.id)
        );

        const allUsers = usersRes.data.users.filter((u: any) => u._id !== user.id && u.id !== user.id);

        const prioritized = allUsers.map((u: any) => {
          const isTeam = myTeamStaffIds.has(u._id || u.id);
          return {
            ...u,
            isSuperAdminTeamMember: isTeam
          };
        }).sort((a: any, b: any) => {
          if (a.isSuperAdminTeamMember && !b.isSuperAdminTeamMember) return -1;
          if (!a.isSuperAdminTeamMember && b.isSuperAdminTeamMember) return 1;
          return 0;
        });

        setAvailableAssignees(prioritized);
      } else if (user?.role === 'department_admin') {
        const [res, deptStaffRes] = await Promise.all([
          api.getAdminAssignments(user.id).catch(() => ({ data: { assignments: [] } })),
          user.department ? api.getUsers({ department: user.department, role: 'staff', status: 'Active', limit: 1000 }).catch(() => ({ data: { users: [] } })) : Promise.resolve({ data: { users: [] } })
        ]);
        const myStaffFromAssignments = (res.data?.assignments || []).map((a: any) => a.staffId).filter(Boolean);
        const deptStaff = (deptStaffRes.data?.users || []).filter(Boolean);

        const staffMap = new Map();
        [...myStaffFromAssignments, ...deptStaff].forEach((s: any) => {
          const sId = s._id || s.id;
          if (sId && sId !== user.id && sId !== user._id) {
            staffMap.set(sId, s);
          }
        });
        setAvailableAssignees(Array.from(staffMap.values()));
      }
    } catch (err) {
      console.error('Failed to load assignees', err);
    }
  };

  const loadDepartments = async () => {
    if (user?.role !== 'super_admin' && !user?.canCreateSuperAdminTasks) return;
    try {
      const res = await api.getDepartments();
      if (res.success) {
        setDepartments(res.data.departments || []);
      }
    } catch (err) {
      console.error('Failed to load departments', err);
    }
  };

  const loadDeptScopeCounts = async () => {
    if (user?.role !== 'department_admin') return;
    try {
      const res = await api.getDeptDashboardStats();
      if (res.success && res.data) {
        setDeptScopeCounts({
          all: res.data.totalTasks,
          assigned: res.data.assignedCount ?? 0,
          created: res.data.createdCount ?? 0,
        });
      }
    } catch (err) {
      console.error('Failed to load dept scope counts', err);
    }
  };

  const handleDeptScopeChange = (nextScope: 'all' | 'assigned' | 'created') => {
    setDeptScope(nextScope);
    setPage(1);
    const nextParams = new URLSearchParams(searchParams);
    if (nextScope === 'all') {
      nextParams.delete('scope');
    } else {
      nextParams.set('scope', nextScope);
    }
    setSearchParams(nextParams, { replace: true });
  };

  useEffect(() => {
    if (user) {
      loadAssignees();
      loadPendingCount();
      loadDepartments();
      loadDeptScopeCounts();
    }
  }, [user]);

  const isOverduePriorityFilter = priorityFilter === 'OVERDUE';

  useEffect(() => {
    if (user && !isCreatingTask) {
      loadTasks();
      if (user.role === 'department_admin') {
        loadDeptScopeCounts();
      }
    }
  }, [page, statusFilter, schoolFilter, taskTypeFilter, teamOnlyFilter, delegatedAdminOnlyFilter, deptScope, isOverduePriorityFilter, deadlineSort, user, debouncedSearch, isCreatingTask]);

  // Handle openTask / openChat from notification popup click
  useEffect(() => {
    const openTaskId = searchParams.get('openTask');
    const openChat = searchParams.get('openChat') === 'true';

    if (openTaskId) {
      const found = tasks.find(t => t._id === openTaskId || t.taskId === openTaskId);
      if (found) {
        if (openChat) {
          setChatTask(found);
        } else {
          setSelectedTask(found);
        }
        searchParams.delete('openTask');
        searchParams.delete('openChat');
        setSearchParams(searchParams, { replace: true });
      } else {
        api.getTaskById(openTaskId)
          .then(res => {
            if (res.data?.task) {
              if (openChat) {
                setChatTask(res.data.task);
              } else {
                setSelectedTask(res.data.task);
              }
            }
          })
          .catch(err => console.error('Error fetching target task from notification:', err))
          .finally(() => {
            searchParams.delete('openTask');
            searchParams.delete('openChat');
            setSearchParams(searchParams, { replace: true });
          });
      }
    }
  }, [searchParams, tasks]);

  // Client-side filtering & sorting
  const getFilteredAndSortedTasks = () => {
    let filtered = [...tasks];

    // Priority/Color filter ('OVERDUE' is filtered server-side via overdue=true)
    if (priorityFilter !== 'All' && priorityFilter !== 'OVERDUE') {
      filtered = filtered.filter(t => {
        const urgency = calculateUrgency(t);
        return urgency === priorityFilter;
      });
    }

    // School/Department filter fallback
    if (schoolFilter !== 'All') {
      filtered = filtered.filter(t => {
        const dept = t.assignedTo?.department || t.delegatedTo?.department;
        const inCoAssigneesDept = Array.isArray(t.coAssignees) && t.coAssignees.some((ca: any) => ca?.department === schoolFilter);
        return dept === schoolFilter || inCoAssigneesDept;
      });
    }

    // Assemble subtasks into their parent task's card deck
    if (taskTypeFilter === 'All' || taskTypeFilter === 'main') {
      const parentTaskIds = new Set(filtered.filter(t => !t.isSubtask).map(t => (t._id || t.id)?.toString()));
      filtered = filtered.filter(t => {
        if (!t.isSubtask) return true;
        const pId = (t.parentTaskId?._id || t.parentTaskId)?.toString();
        // If parent task is in this list, subtask is assembled inside parent's card deck
        return !parentTaskIds.has(pId);
      });
    } else if (taskTypeFilter === 'subtask') {
      filtered = filtered.filter(t => t.isSubtask);
    }

    // Relevance scoring when searching (exact taskId match always ranks first)
    const activeSearchQuery = (debouncedSearch || search).trim().toLowerCase();
    const cleanSearchId = activeSearchQuery.startsWith('#') ? activeSearchQuery.slice(1).trim() : activeSearchQuery;
    const isNumericQuery = /^\d+$/.test(cleanSearchId);
    const paddedSearchId = isNumericQuery ? cleanSearchId.padStart(5, '0') : cleanSearchId;

    const getSearchRelevanceRank = (t: any): number => {
      if (!activeSearchQuery) return 0;
      const tid = (t.taskId || '').toLowerCase();
      if (tid && (tid === cleanSearchId || (isNumericQuery && tid === paddedSearchId))) {
        return 0; // Exact taskId match
      }
      if (tid && cleanSearchId && tid.includes(cleanSearchId)) {
        return 1; // Partial taskId match
      }
      if ((t.title || '').toLowerCase().includes(activeSearchQuery)) {
        return 2; // Title match
      }
      return 3; // Description / assignee match
    };

    // Default sort: Search relevance first (when searching), then either deadline sort (across all statuses) or Incomplete first
    if (deadlineSort !== 'default') {
      return sortTasksByDeadline(filtered, deadlineSort);
    }

    const completedStatuses = ['completed', 'approved'];

    filtered.sort((a, b) => {
      if (activeSearchQuery) {
        const rankDiff = getSearchRelevanceRank(a) - getSearchRelevanceRank(b);
        if (rankDiff !== 0) return rankDiff;
      }

      const aCompleted = completedStatuses.includes(a.status);
      const bCompleted = completedStatuses.includes(b.status);

      // Incomplete tasks come before completed
      if (!aCompleted && bCompleted) return -1;
      if (aCompleted && !bCompleted) return 1;

      // If both are completed: sort by completedAt or updatedAt/createdAt descending (latest completed first)
      if (aCompleted && bCompleted) {
        const aTime = a.completedAt ? new Date(a.completedAt).getTime() : new Date(a.updatedAt || a.createdAt).getTime();
        const bTime = b.completedAt ? new Date(b.completedAt).getTime() : new Date(b.updatedAt || b.createdAt).getTime();
        return bTime - aTime;
      }

      // If both are incomplete: sort by createdAt descending (newest tasks first)
      const aCreated = new Date(a.createdAt).getTime();
      const bCreated = new Date(b.createdAt).getTime();
      return bCreated - aCreated;
    });

    return filtered;
  };

  const displayTasks = getFilteredAndSortedTasks();

  const handleCreateTaskSubmit = async (taskData: FormData | FormData[]) => {
    setError('');
    try {
      let result;
      if (Array.isArray(taskData)) {
        result = await Promise.all(taskData.map(data => api.createTask(data)));
      } else {
        result = await api.createTask(taskData);
      }
      setPage(1);
      setSearch('');
      setDebouncedSearch('');
      await loadTasks(1, '');
      setIsCreatingTask(false);
      setCreatingSubtaskFor(null);
      return result;
    } catch (err: any) {
      setError(err.message);
      throw err;
    }
  };

  const handleCreateSubtaskForTask = (taskId: string) => {
    setCreatingSubtaskFor(taskId);
    setIsCreatingTask(true);
    setSelectedTask(null);
  };

  if (isCreatingTask) {
    return (
      <CreateTaskView
        onSubmit={handleCreateTaskSubmit}
        onCancel={() => {
          setIsCreatingTask(false);
          setCreatingSubtaskFor(null);
        }}
        availableAssignees={availableAssignees}
        departments={departments}
        preselectedParentTask={creatingSubtaskFor}
        currentUser={user}
      />
    );
  }

  return (
    <>
      <div className="tasks-page-container" style={{ maxWidth: '1200px' }}>

        {/* Desktop Header */}
        <div className="tasks-page-header">
          <div className="tasks-page-title">
            <button
              type="button"
              onClick={() => navigate(dashboardPath)}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: '0.4rem',
                padding: '0.35rem 0.75rem',
                marginBottom: '0.65rem',
                borderRadius: '8px',
                border: '1px solid #e2e8f0',
                background: '#ffffff',
                color: '#334155',
                fontSize: '0.8rem',
                fontWeight: 600,
                cursor: 'pointer',
                boxShadow: '0 1px 2px rgba(15, 23, 42, 0.04)',
              }}
            >
              <ArrowLeft size={14} />
              <span>Back to Dashboard</span>
            </button>
            <h1>Task Management</h1>
            <p>Monitor and assign tasks across the university network. Track urgency, manage workloads, and ensure timely completion of critical institutional objectives.</p>
          </div>

          <div className="tasks-header-actions" style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
            <ExportDropdownMenu
              onExport={handleExportTasks}
              isExporting={isExporting}
              align="left"
            />
            {user?.role !== 'staff' && (
              <button className="tasks-create-btn" onClick={() => setIsCreatingTask(true)}>
                <Plus size={18} /> CREATE TASK
              </button>
            )}
          </div>
        </div>

        {/* Department Admin Task Segregation Tabs */}
        {user?.role === 'department_admin' && (
          <div
            ref={scopeTabsRef}
            className="tasks-dept-scope-tabs"
            role="tablist"
            aria-label="Filter department tasks by direction"
          >
            <span
              className={`tasks-dept-scope-indicator ${scopeIndicator.animate ? 'animate' : ''}`}
              aria-hidden="true"
              style={{
                width: `${scopeIndicator.width}px`,
                transform: `translate3d(${scopeIndicator.left}px, 0, 0)`,
                opacity: scopeIndicator.ready ? 1 : 0,
              }}
            />
            <button
              ref={(el) => { scopeTabBtnRefs.current.all = el; }}
              type="button"
              role="tab"
              aria-selected={deptScope === 'all'}
              className={`tasks-dept-scope-tab ${deptScope === 'all' ? 'active' : ''}`}
              onClick={() => handleDeptScopeChange('all')}
            >
              <LayoutGrid size={14} className="tasks-dept-scope-icon" />
              <span>All Tasks</span>
              {deptScopeCounts && (
                <span className="tasks-dept-scope-count">{deptScopeCounts.all}</span>
              )}
            </button>
            <button
              ref={(el) => { scopeTabBtnRefs.current.assigned = el; }}
              type="button"
              role="tab"
              aria-selected={deptScope === 'assigned'}
              className={`tasks-dept-scope-tab ${deptScope === 'assigned' ? 'active' : ''}`}
              onClick={() => handleDeptScopeChange('assigned')}
              title="Tasks assigned to you or your department by Super Admin or other departments"
            >
              <Inbox size={14} className="tasks-dept-scope-icon" />
              <span>Assigned to You</span>
              {deptScopeCounts && (
                <span className="tasks-dept-scope-count">{deptScopeCounts.assigned}</span>
              )}
            </button>
            <button
              ref={(el) => { scopeTabBtnRefs.current.created = el; }}
              type="button"
              role="tab"
              aria-selected={deptScope === 'created'}
              className={`tasks-dept-scope-tab ${deptScope === 'created' ? 'active' : ''}`}
              onClick={() => handleDeptScopeChange('created')}
              title="Tasks created by you or your department's previous admins"
            >
              <Send size={14} className="tasks-dept-scope-icon" />
              <span>Created by You</span>
              {deptScopeCounts && (
                <span className="tasks-dept-scope-count">{deptScopeCounts.created}</span>
              )}
            </button>
          </div>
        )}

        {/* Mobile Filter Pills */}
        <div className="mobile-filter-pills d-md-none">
          <button className={`mobile-pill ${statusFilter === 'All' ? 'active' : ''}`} onClick={() => setStatusFilter('All')}>All Tasks</button>
          <button className={`mobile-pill ${statusFilter === 'pending' ? 'active' : ''}`} onClick={() => setStatusFilter('pending')}>Pending Action</button>
          <button className={`mobile-pill ${statusFilter === 'submitted_for_review' ? 'active' : ''}`} onClick={() => setStatusFilter('submitted_for_review')}>In Review</button>
          <button className={`mobile-pill ${statusFilter === 'on_hold' ? 'active' : ''}`} onClick={() => setStatusFilter('on_hold')}>On Hold</button>
        </div>

        {/* Mobile Action Required Section */}
        {pendingReviewsCount !== null && pendingReviewsCount > 0 && (
          <div className="mobile-action-header d-md-none">
            <div className="mobile-action-title">
              Action Required <span className="mobile-badge">{pendingReviewsCount}</span>
            </div>
            <a href="#" className="mobile-mark-read" onClick={(e) => { e.preventDefault(); setStatusFilter('submitted_for_review'); }}>
              View all
            </a>
          </div>
        )}

        {/* Desktop & Mobile Filters Bar */}
        <div className="tasks-filters-bar">
          <div className="tasks-search-row">
            <div className="tasks-search-wrapper">
              <Search className="tasks-search-icon" size={18} />
              <input
                type="text"
                className="tasks-search-input"
                placeholder="Search by title, ID, or content..."
                value={search}
                onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              />
            </div>

            {/* Mobile Filter Toggle Button */}
            <button
              type="button"
              className={`mobile-filter-toggle-btn ${showMobileFilters ? 'active' : ''}`}
              onClick={() => setShowMobileFilters(!showMobileFilters)}
              aria-label="Toggle secondary filters"
            >
              <SlidersHorizontal size={14} />
              <span>Filters</span>
              {(
                (priorityFilter !== 'All' ? 1 : 0) +
                (schoolFilter !== 'All' ? 1 : 0) +
                (taskTypeFilter !== 'All' ? 1 : 0) +
                (deadlineSort !== 'default' ? 1 : 0) +
                (teamOnlyFilter ? 1 : 0)
              ) > 0 && (
                  <span className="mobile-filter-badge">
                    {(priorityFilter !== 'All' ? 1 : 0) + (schoolFilter !== 'All' ? 1 : 0) + (taskTypeFilter !== 'All' ? 1 : 0) + (deadlineSort !== 'default' ? 1 : 0) + (teamOnlyFilter ? 1 : 0)}
                  </span>
                )}
            </button>
          </div>

          <div className={`tasks-dropdowns-group ${showMobileFilters ? 'mobile-show' : 'mobile-hide'}`}>
            {/* Scope Selector: All Tasks vs My Team Tasks (Super Admin) */}
            {user?.role === 'super_admin' && (
              <select
                className="tasks-filter-select"
                value={delegatedAdminOnlyFilter ? 'delegated' : teamOnlyFilter ? 'team' : 'all'}
                onChange={e => {
                  const val = e.target.value;
                  if (val === 'delegated') {
                    setDelegatedAdminOnlyFilter(true);
                    setTeamOnlyFilter(false);
                    setSearchParams({ delegatedAdminOnly: 'true' });
                  } else if (val === 'team') {
                    setDelegatedAdminOnlyFilter(false);
                    setTeamOnlyFilter(true);
                    setSearchParams({});
                  } else {
                    setDelegatedAdminOnlyFilter(false);
                    setTeamOnlyFilter(false);
                    setSearchParams({});
                  }
                  setPage(1);
                }}
              >
                <option value="all">All Tasks</option>
                <option value="team">My Team</option>
                {user?.universityId === '10001' && (
                  <option value="delegated">🛡️ Other Super Admins' Tasks</option>
                )}
              </select>
            )}

            {/* 1. Color / Priority Filter */}
            {(() => {
              const selectedPriorityOption =
                PRIORITY_FILTER_OPTIONS.find(opt => opt.value === priorityFilter) || PRIORITY_FILTER_OPTIONS[0];
              return (
                <div className="tasks-priority-dropdown" ref={priorityDropdownRef}>
                  <button
                    type="button"
                    className="tasks-filter-select tasks-priority-trigger"
                    onClick={() => setIsPriorityMenuOpen(prev => !prev)}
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
                      {PRIORITY_FILTER_OPTIONS.map(opt => (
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
              );
            })()}

            {/* 2. School / Department Filter (Only for Super Admin) */}
            {user?.role === 'super_admin' && (
              <select
                className="tasks-filter-select"
                value={teamOnlyFilter ? 'All' : schoolFilter}
                onChange={e => { setSchoolFilter(e.target.value); setPage(1); }}
                disabled={teamOnlyFilter}
                style={teamOnlyFilter ? { opacity: 0.55, cursor: 'not-allowed', backgroundColor: '#f1f5f9' } : {}}
                title={teamOnlyFilter ? 'Department filter is disabled for My Team' : undefined}
              >
                <option value="All">{teamOnlyFilter ? 'Department: N/A (My Team)' : 'School: All'}</option>
                {!teamOnlyFilter && departments.map(dept => (
                  <option key={dept._id} value={dept.name}>{dept.name}</option>
                ))}
              </select>
            )}

            {/* 3. Status Filter */}
            <select className="tasks-filter-select" value={statusFilter} onChange={e => { setStatusFilter(e.target.value); setPage(1); }}>
              <option value="All">Status: All</option>
              <option value="pending,in_progress,submitted_for_review,rejected">Active Tasks</option>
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

            {/* 4. Type Filter: Main / Subtask */}
            <select className="tasks-filter-select" value={taskTypeFilter} onChange={e => { setTaskTypeFilter(e.target.value); setPage(1); }}>
              <option value="All">Type: All</option>
              <option value="main">Main Task</option>
              <option value="subtask">Subtask</option>
            </select>

            {/* 5. Sort by Deadline (Days Remaining / Overdue) */}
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

            {deadlineSort !== 'default' && (
              <button
                type="button"
                className="tasks-view-toggle-btn"
                onClick={() => {
                  setDeadlineSort('default');
                  setPage(1);
                }}
                title="Reset to default task order"
              >
                <RotateCcw size={13} />
                <span>Reset Sort</span>
              </button>
            )}
          </div>
        </div>

        {/* Warning Notice for Any Unassigned Tasks Visible on This Page */}
        {!loading && (() => {
          const unassignedList = tasks.filter(
            (t: any) => !t.assignedTo && !t.delegatedTo && (!Array.isArray(t.coAssignees) || t.coAssignees.length === 0)
          );
          if (unassignedList.length === 0) return null;
          return (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                flexWrap: 'wrap',
                gap: '0.75rem',
                padding: '0.7rem 0.95rem',
                marginBottom: '1rem',
                backgroundColor: '#fef2f2',
                border: '1px solid #fecaca',
                borderLeft: '4px solid #dc2626',
                borderRadius: '8px',
                color: '#991b1b',
                fontSize: '0.84rem',
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.5rem', fontWeight: 600 }}>
                <span className="tc-unassigned-dot" aria-hidden="true" />
                {unassignedList.length} unassigned task{unassignedList.length > 1 ? 's' : ''} found — please assign or delete {unassignedList.length > 1 ? 'them' : 'it'}.
              </span>
              <button
                type="button"
                onClick={() => setSelectedTask(unassignedList[0])}
                style={{
                  backgroundColor: '#dc2626',
                  color: '#ffffff',
                  border: 'none',
                  borderRadius: '6px',
                  padding: '0.35rem 0.75rem',
                  fontSize: '0.78rem',
                  fontWeight: 700,
                  cursor: 'pointer',
                }}
              >
                Open #{unassignedList[0].taskId}
              </button>
            </div>
          );
        })()}

        {error && <div className="error-message" style={{ marginBottom: '1rem' }}>{error}</div>}

        {loading ? (
          <TaskCardSkeletonGrid count={6} />
        ) : displayTasks.length === 0 ? (
          <div className="card" style={{ textAlign: 'center', padding: '3rem 1rem' }}>
            <h3 style={{ color: '#666' }}>No tasks found</h3>
            <p>Try adjusting your filters or create a new task.</p>
          </div>
        ) : (
          <>
            {/* Action Required Header for Desktop */}
            {pendingReviewsCount !== null && pendingReviewsCount > 0 && statusFilter === 'All' && (
              <div style={{ marginBottom: '1rem', color: '#1e40af', fontWeight: 'bold' }}>
                {pendingReviewsCount} tasks require your attention.
              </div>
            )}

            {/* View Controls Toolbar (Task count) */}
            <div className="tasks-toolbar">
              <span className="tasks-count-badge">
                Showing <strong>{displayTasks.length}</strong> tasks
              </span>
            </div>

            <div key={deptScope} className="tasks-grid tasks-grid-animated">
              {displayTasks.map(task => (
                <TaskCard
                  key={task._id}
                  task={task}
                  currentUser={user}
                  forceOverdueStyle={statusFilter === 'overdue' || priorityFilter === 'OVERDUE'}
                  availableAssignees={availableAssignees}
                  onSubtaskCreated={loadTasks}
                  onTaskDeleted={loadTasks}
                  onTaskUpdated={loadTasks}
                  onClick={() => { setOpenEditOnSelect(false); setSelectedTask(task); }}
                  onEdit={() => { setOpenEditOnSelect(true); setSelectedTask(task); }}
                  onCreateSubtask={() => handleCreateSubtaskForTask(task._id)}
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
          currentUser={user}
          availableAssignees={availableAssignees}
          departments={departments}
          initialEditMode={openEditOnSelect}
          onClose={() => { setSelectedTask(null); setOpenEditOnSelect(false); }}
          onRefresh={() => {
            loadTasks();
            loadPendingCount();
            api.getTaskById(selectedTask._id).then(res => setSelectedTask(res.data.task)).catch(() => setSelectedTask(null));
          }}
          onCreateSubtask={() => handleCreateSubtaskForTask(selectedTask._id)}
          onOpenChat={(t) => setChatTask(t)}
        />
      )}

      {/* Task-Specific Chat Drawer */}
      <TaskChatDrawer
        task={chatTask}
        currentUser={user}
        isOpen={!!chatTask}
        onClose={() => setChatTask(null)}
        onMessageSent={() => {
          loadTasks();
        }}
      />
    </>
  );
};

export default TasksPage;
