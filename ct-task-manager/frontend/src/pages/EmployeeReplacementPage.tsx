import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  ArrowRightLeft,
  Users,
  Search,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
  RotateCcw,
  ShieldCheck,
  Building2,
  Mail,
  Hash,
  ClipboardList,
  Loader2,
  History,
  X,
  Eye,
  Lock,
  ChevronDown,
  Check,
} from 'lucide-react';
import { api, User } from '../services/api';
import { useAuth } from '../context/AuthContext';
import './EmployeeReplacementPage.css';

type TransferMode = 'replace_remove' | 'keep_both';
type SelectionScope = 'all' | 'selected';

interface PreviewData {
  oldEmployee: User;
  newEmployee: User | null;
  totalTasks: number;
  subtasksCount: number;
  statusCounts: {
    pending: number;
    in_progress: number;
    submitted_for_review: number;
    completed: number;
    approved: number;
    rejected: number;
    on_hold: number;
  };
  roleBreakdown: {
    assignedTo: number;
    delegatedTo: number;
    coAssignee: number;
  };
  validationError: string | null;
  tasks: Array<{
    _id: string;
    taskId: string;
    title: string;
    status: string;
    isSubtask: boolean;
    department: string | null;
    assignmentMode: string;
    deadline: string;
    createdByName: string | null;
    submittedByName: string | null;
    inAssignedTo: boolean;
    inDelegatedTo: boolean;
    inCoAssignees: boolean;
  }>;
  tasksTruncated: boolean;
}

const formatStatusLabel = (status: string) =>
  (status || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());

const formatRoleLabel = (role?: string) => {
  if (role === 'super_admin') return 'Super Admin';
  if (role === 'department_admin') return 'Department Admin';
  return 'Staff';
};

const formatDateTime = (dateStr?: string) => {
  if (!dateStr) return '—';
  const d = new Date(dateStr);
  if (isNaN(d.getTime())) return '—';
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

interface EmployeeSearchSelectProps {
  label: string;
  placeholder: string;
  emptyPrompt: string;
  options: User[];
  selectedUser: User | null;
  value: string;
  search: string;
  onSearchChange: (val: string) => void;
  onSelect: (id: string) => void;
}

const EmployeeSearchSelect: React.FC<EmployeeSearchSelectProps> = ({
  label,
  placeholder,
  emptyPrompt,
  options,
  selectedUser,
  value,
  search,
  onSearchChange,
  onSelect,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  return (
    <div className="er-combobox" ref={containerRef}>
      <label className="er-label">{label}</label>
      <div className="er-search-input-wrap">
        <Search size={14} />
        <input
          type="text"
          placeholder={placeholder}
          value={search}
          onFocus={() => setIsOpen(true)}
          onChange={(e) => {
            onSearchChange(e.target.value);
            if (!isOpen) setIsOpen(true);
          }}
        />
        {search && (
          <button
            type="button"
            className="er-search-clear-btn"
            onClick={() => {
              onSearchChange('');
              setIsOpen(true);
            }}
            aria-label="Clear filter"
            title="Clear filter"
          >
            <X size={13} />
          </button>
        )}
      </div>

      <button
        type="button"
        className={`er-combo-trigger ${isOpen ? 'open' : ''}`}
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
      >
        <span className={`er-combo-trigger-text ${selectedUser ? '' : 'placeholder'}`}>
          {selectedUser
            ? `${selectedUser.name} (${selectedUser.universityId}) — ${selectedUser.department || 'Unassigned'} [${formatRoleLabel(selectedUser.role)}]${selectedUser.isActive === false ? ' (Inactive)' : ''}`
            : emptyPrompt}
        </span>
        <span className="er-combo-trigger-icons">
          {value && (
            <span
              role="button"
              tabIndex={0}
              className="er-combo-clear"
              title="Clear selection"
              aria-label="Clear selection"
              onClick={(e) => {
                e.stopPropagation();
                onSelect('');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  e.stopPropagation();
                  onSelect('');
                }
              }}
            >
              <X size={13} />
            </span>
          )}
          <ChevronDown size={15} className={`er-combo-chevron ${isOpen ? 'rotated' : ''}`} />
        </span>
      </button>

      {isOpen && (
        <div className="er-combo-menu" role="listbox">
          <div className="er-combo-menu-meta">
            <span>
              {options.length} {options.length === 1 ? 'employee' : 'employees'}
              {search.trim() ? ' matching filter' : ' available'}
            </span>
          </div>
          {options.length === 0 ? (
            <div className="er-combo-empty">
              No employees match &ldquo;{search.trim()}&rdquo;.
            </div>
          ) : (
            <div className="er-combo-list">
              {options.map((u) => {
                const uid = u.id || u._id || '';
                const isSelected = uid === value;
                return (
                  <button
                    key={uid}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className={`er-combo-option ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      onSelect(uid);
                      setIsOpen(false);
                    }}
                  >
                    <div className="er-combo-option-main">
                      <span className="er-combo-option-name">
                        {u.name}
                        {u.isActive === false && (
                          <span className="er-combo-inactive-tag">Inactive</span>
                        )}
                      </span>
                      <span className="er-combo-option-sub">
                        ID: {u.universityId || '—'} • {u.department || 'Unassigned'} • {formatRoleLabel(u.role)}
                      </span>
                    </div>
                    {isSelected && <Check size={15} className="er-combo-check" />}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const EmployeeReplacementPage: React.FC = () => {
  const { currentUser } = useAuth();
  const isSuperAdmin = currentUser?.role === 'super_admin';

  const [candidates, setCandidates] = useState<User[]>([]);
  const [candidatesLoading, setCandidatesLoading] = useState(true);
  const [oldSearch, setOldSearch] = useState('');
  const [newSearch, setNewSearch] = useState('');
  const [oldEmployeeId, setOldEmployeeId] = useState('');
  const [newEmployeeId, setNewEmployeeId] = useState('');

  const [preview, setPreview] = useState<PreviewData | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const [transferMode, setTransferMode] = useState<TransferMode | ''>('');
  const [selectionScope, setSelectionScope] = useState<SelectionScope>('all');
  const [selectedTaskIds, setSelectedTaskIds] = useState<string[]>([]);
  const [taskSearch, setTaskSearch] = useState('');
  const [taskStatusFilter, setTaskStatusFilter] = useState('all');
  const [reason, setReason] = useState('');
  const selectAllCheckboxRef = useRef<HTMLInputElement | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [isExecuting, setIsExecuting] = useState(false);
  const [executionError, setExecutionError] = useState<string | null>(null);
  const [executionResult, setExecutionResult] = useState<{
    message: string;
    totalMatched: number;
    succeeded: number;
    failed: number;
    skipped: number;
  } | null>(null);

  // History & Reversal
  const [activeTab, setActiveTab] = useState<'transfer' | 'history'>('transfer');
  const [history, setHistory] = useState<any[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<any | null>(null);
  const [reversalReason, setReversalReason] = useState('');
  const [isReversing, setIsReversing] = useState(false);
  const [reversalBanner, setReversalBanner] = useState<string | null>(null);
  const [detailTarget, setDetailTarget] = useState<any | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const loadCandidates = useCallback(async () => {
    try {
      setCandidatesLoading(true);
      const res = await api.getReplacementCandidates(true);
      setCandidates(res.data?.users || []);
    } catch (err: any) {
      setPreviewError(err?.message || 'Failed to load employees.');
    } finally {
      setCandidatesLoading(false);
    }
  }, []);

  const loadHistory = useCallback(async () => {
    try {
      setHistoryLoading(true);
      setHistoryError(null);
      const res = await api.getEmployeeReplacements({ limit: 50 });
      setHistory(res.data?.replacements || []);
    } catch (err: any) {
      setHistoryError(err?.message || 'Failed to load reassignment history.');
    } finally {
      setHistoryLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCandidates();
    loadHistory();
  }, [loadCandidates, loadHistory]);

  useEffect(() => {
    if (!oldEmployeeId) {
      setPreview(null);
      setPreviewError(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    setPreviewError(null);
    api
      .previewEmployeeReplacement(oldEmployeeId, newEmployeeId || undefined, selectionScope)
      .then((res) => {
        if (!cancelled) {
          setPreview(res.data);
          const validIds = new Set((res.data?.tasks || []).map((t) => t._id));
          setSelectedTaskIds((prev) => prev.filter((id) => validIds.has(id)));
          if ((res.data?.totalTasks ?? 0) === 0) {
            setSelectionScope('all');
          }
        }
      })
      .catch((err: any) => {
        if (!cancelled) {
          setPreview(null);
          setPreviewError(err?.message || 'Failed to preview affected tasks.');
        }
      })
      .finally(() => {
        if (!cancelled) setPreviewLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [oldEmployeeId, newEmployeeId, selectionScope]);

  const filterUsers = (list: User[], query: string, onlyActive: boolean, excludeId?: string) => {
    const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
    return list.filter((u) => {
      const uid = u.id || u._id || '';
      if (excludeId && uid === excludeId) return false;
      if (onlyActive && u.isActive === false) return false;
      if (tokens.length === 0) return true;
      const haystack = [
        u.name || '',
        u.email || '',
        u.universityId || '',
        u.department || '',
        formatRoleLabel(u.role),
        u.role || '',
      ]
        .join(' ')
        .toLowerCase();
      return tokens.every((tok) => haystack.includes(tok));
    });
  };

  const oldOptions = useMemo(
    () => filterUsers(candidates, oldSearch, false),
    [candidates, oldSearch]
  );
  const newOptions = useMemo(
    () => filterUsers(candidates, newSearch, true, oldEmployeeId),
    [candidates, newSearch, oldEmployeeId]
  );

  const selectedOld = useMemo(
    () => candidates.find((u) => (u.id || u._id) === oldEmployeeId) || null,
    [candidates, oldEmployeeId]
  );
  const selectedNew = useMemo(
    () => candidates.find((u) => (u.id || u._id) === newEmployeeId) || null,
    [candidates, newEmployeeId]
  );

  const selectedTaskIdSet = useMemo(() => new Set(selectedTaskIds), [selectedTaskIds]);

  const filteredPreviewTasks = useMemo(() => {
    if (!preview?.tasks) return [];
    const q = taskSearch.trim().toLowerCase();
    return preview.tasks.filter((t) => {
      if (taskStatusFilter !== 'all' && t.status !== taskStatusFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (t.taskId || '').toLowerCase().includes(q) ||
        (t.title || '').toLowerCase().includes(q) ||
        (t.createdByName || '').toLowerCase().includes(q) ||
        (t.submittedByName || '').toLowerCase().includes(q)
      );
    });
  }, [preview, taskSearch, taskStatusFilter]);

  const selectedSubtasksCount = useMemo(() => {
    if (!preview?.tasks) return 0;
    return preview.tasks.filter((t) => selectedTaskIdSet.has(t._id) && t.isSubtask).length;
  }, [preview, selectedTaskIdSet]);

  const allVisibleSelected = useMemo(
    () =>
      filteredPreviewTasks.length > 0 &&
      filteredPreviewTasks.every((t) => selectedTaskIdSet.has(t._id)),
    [filteredPreviewTasks, selectedTaskIdSet]
  );

  const someVisibleSelected = useMemo(
    () =>
      filteredPreviewTasks.some((t) => selectedTaskIdSet.has(t._id)) && !allVisibleSelected,
    [filteredPreviewTasks, selectedTaskIdSet, allVisibleSelected]
  );

  useEffect(() => {
    if (selectAllCheckboxRef.current) {
      selectAllCheckboxRef.current.indeterminate = someVisibleSelected;
    }
  }, [someVisibleSelected]);

  const toggleTaskSelection = (taskId: string) => {
    setSelectedTaskIds((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId]
    );
  };

  const toggleSelectAllVisible = () => {
    const visibleIds = filteredPreviewTasks.map((t) => t._id);
    if (visibleIds.length === 0) return;
    setSelectedTaskIds((prev) => {
      const next = new Set(prev);
      if (allVisibleSelected) {
        visibleIds.forEach((id) => next.delete(id));
      } else {
        visibleIds.forEach((id) => next.add(id));
      }
      return Array.from(next);
    });
  };

  const hasValidTaskSelection =
    !preview ||
    preview.totalTasks === 0 ||
    selectionScope === 'all' ||
    selectedTaskIds.length > 0;

  const canProceed =
    Boolean(selectedOld && selectedNew) &&
    oldEmployeeId !== newEmployeeId &&
    Boolean(transferMode) &&
    hasValidTaskSelection &&
    reason.trim().length > 0 &&
    !preview?.validationError &&
    !previewError &&
    !previewLoading;

  const handleConfirmExecute = async () => {
    if (!canProceed || !transferMode) return;
    const effectiveScope: SelectionScope =
      preview && preview.totalTasks === 0 ? 'all' : selectionScope;
    try {
      setIsExecuting(true);
      setExecutionError(null);
      const res = await api.executeEmployeeReplacement({
        oldEmployeeId,
        newEmployeeId,
        transferMode,
        reason: reason.trim(),
        selectionScope: effectiveScope,
        ...(effectiveScope === 'selected' ? { selectedTaskIds } : {}),
      });
      setExecutionResult({
        message: res.message,
        ...res.data.result,
      });
      setShowConfirmModal(false);
      setReason('');
      setTransferMode('');
      setSelectedTaskIds([]);
      setSelectionScope('all');
      await Promise.all([
        loadHistory(),
        api
          .previewEmployeeReplacement(oldEmployeeId, newEmployeeId, 'all')
          .then((r) => setPreview(r.data))
          .catch(() => {}),
      ]);
      window.dispatchEvent(new Event('task-updated'));
    } catch (err: any) {
      setExecutionError(err?.message || 'Failed to execute task reassignment.');
    } finally {
      setIsExecuting(false);
    }
  };

  const handleOpenDetails = async (item: any) => {
    try {
      setDetailLoading(true);
      setDetailTarget(item);
      const res = await api.getEmployeeReplacementById(item._id || item.id);
      if (res.data?.replacement) {
        setDetailTarget(res.data.replacement);
      }
    } catch (err: any) {
      alert(err?.message || 'Failed to load reassignment details.');
      setDetailTarget(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleConfirmReverse = async () => {
    if (!reverseTarget) return;
    try {
      setIsReversing(true);
      const res = await api.reverseEmployeeReplacement(
        reverseTarget._id || reverseTarget.id,
        reversalReason.trim() || undefined
      );
      setReversalBanner(res.message);
      setReverseTarget(null);
      setReversalReason('');
      await loadHistory();
      window.dispatchEvent(new Event('task-updated'));
    } catch (err: any) {
      alert(err?.message || 'Failed to reverse task reassignment.');
    } finally {
      setIsReversing(false);
    }
  };

  const renderEmployeeSummary = (emp: User | null, label: string, tone: 'old' | 'new') => {
    if (!emp) {
      return (
        <div className={`er-emp-card empty ${tone}`}>
          <span className="er-emp-label">{label}</span>
          <p className="er-emp-empty-text">No account selected yet.</p>
        </div>
      );
    }
    return (
      <div className={`er-emp-card ${tone}`}>
        <div className="er-emp-card-head">
          <span className="er-emp-label">{label}</span>
          <span className={`er-emp-status ${emp.isActive === false ? 'inactive' : 'active'}`}>
            {emp.isActive === false ? 'Inactive' : 'Active'}
          </span>
        </div>
        <div className="er-emp-name">{emp.name}</div>
        <div className="er-emp-meta">
          <span><Hash size={12} /> ID: {emp.universityId || '—'}</span>
          <span><ShieldCheck size={12} /> {formatRoleLabel(emp.role)}</span>
          <span><Building2 size={12} /> {emp.department || 'Unassigned'}</span>
          {emp.email && <span><Mail size={12} /> {emp.email}</span>}
        </div>
      </div>
    );
  };

  return (
    <div className="er-page">
      <div className="er-header">
        <div>
          <h1 className="er-title">
            <ArrowRightLeft size={24} />
            <span>Reassign Tasks Between Employees</span>
          </h1>
          <p className="er-subtitle">
            {isSuperAdmin
              ? 'Reassign tasks from an outgoing employee account to a target employee account across departments while preserving original creators, submitters, comments, and history.'
              : `Reassign tasks between members of your authorized team or department${currentUser?.department ? ` (${currentUser.department})` : ''} while preserving full task history.`}
          </p>
        </div>
      </div>

      {/* Mode Tabs */}
      <div className="er-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'transfer'}
          className={`er-tab ${activeTab === 'transfer' ? 'active' : ''}`}
          onClick={() => setActiveTab('transfer')}
        >
          <ArrowRightLeft size={15} />
          <span>New Reassignment</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'history'}
          className={`er-tab ${activeTab === 'history' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('history');
            loadHistory();
          }}
        >
          <History size={15} />
          <span>Reassignment History</span>
          <span className="er-tab-badge">{history.length}</span>
        </button>
      </div>

      {reversalBanner && (
        <div className="er-banner success">
          <CheckCircle2 size={18} />
          <span>{reversalBanner}</span>
          <button type="button" className="er-banner-close" onClick={() => setReversalBanner(null)}>
            <X size={14} />
          </button>
        </div>
      )}

      {activeTab === 'transfer' ? (
        <div className="er-transfer-flow">
          {executionResult && (
            <div className="er-banner success">
              <CheckCircle2 size={18} />
              <div>
                <strong>{executionResult.message}</strong>
                <div className="er-result-meta">
                  Matched: {executionResult.totalMatched} • Succeeded: {executionResult.succeeded} • Skipped: {executionResult.skipped} • Failed: {executionResult.failed}
                </div>
              </div>
              <button type="button" className="er-banner-close" onClick={() => setExecutionResult(null)}>
                <X size={14} />
              </button>
            </div>
          )}

          {/* Step 1: Select Accounts */}
          <div className="er-section-card">
            <h2 className="er-section-title">1. Select Employee Accounts</h2>
            <p className="er-section-desc">
              Login credentials, passwords, and sessions remain completely separate. Each employee continues using their own account.
            </p>

            {candidatesLoading ? (
              <div className="er-inline-loading">
                <Loader2 size={18} className="er-spin" />
                <span>Loading eligible employees...</span>
              </div>
            ) : (
              <div className="er-selectors-grid">
                <div className="er-selector-col">
                  <EmployeeSearchSelect
                    label="Old Employee (Outgoing)"
                    placeholder="Filter by name, ID, email, dept..."
                    emptyPrompt="-- Select Old Employee --"
                    options={oldOptions}
                    selectedUser={selectedOld}
                    value={oldEmployeeId}
                    search={oldSearch}
                    onSearchChange={setOldSearch}
                    onSelect={(val) => {
                      setOldEmployeeId(val);
                      if (val === newEmployeeId) setNewEmployeeId('');
                      setSelectionScope('all');
                      setSelectedTaskIds([]);
                      setTaskSearch('');
                      setTaskStatusFilter('all');
                      setExecutionResult(null);
                    }}
                  />
                  {renderEmployeeSummary(selectedOld, 'Outgoing Employee', 'old')}
                </div>

                <div className="er-selector-arrow">
                  <ArrowRightLeft size={20} />
                </div>

                <div className="er-selector-col">
                  <EmployeeSearchSelect
                    label="New Employee (Target Assignee)"
                    placeholder="Filter active employees..."
                    emptyPrompt="-- Select New Employee --"
                    options={newOptions}
                    selectedUser={selectedNew}
                    value={newEmployeeId}
                    search={newSearch}
                    onSearchChange={setNewSearch}
                    onSelect={(val) => {
                      setNewEmployeeId(val);
                      setExecutionResult(null);
                    }}
                  />
                  {renderEmployeeSummary(selectedNew, 'Target Employee', 'new')}
                </div>
              </div>
            )}
          </div>

          {/* Step 2: Affected Tasks Preview */}
          {oldEmployeeId && (
            <div className="er-section-card">
              <h2 className="er-section-title">2. Affected Tasks Preview</h2>
              {previewLoading ? (
                <div className="er-inline-loading">
                  <Loader2 size={18} className="er-spin" />
                  <span>Analyzing assigned tasks &amp; subtasks...</span>
                </div>
              ) : previewError ? (
                <div className="er-banner error">
                  <AlertCircle size={18} />
                  <span>{previewError}</span>
                </div>
              ) : preview ? (
                <>
                  {preview.validationError && (
                    <div className="er-banner warning">
                      <AlertTriangle size={18} />
                      <span>{preview.validationError}</span>
                    </div>
                  )}

                  <div className="er-stats-grid">
                    <div className="er-stat-box total">
                      <span className="er-stat-label">Total Affected Tasks</span>
                      <span className="er-stat-val">{preview.totalTasks}</span>
                      <span className="er-stat-sub">
                        {preview.subtasksCount} subtask{preview.subtasksCount === 1 ? '' : 's'} included
                      </span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">Pending</span>
                      <span className="er-stat-val">{preview.statusCounts.pending}</span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">In Progress</span>
                      <span className="er-stat-val">{preview.statusCounts.in_progress}</span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">Under Review</span>
                      <span className="er-stat-val">{preview.statusCounts.submitted_for_review}</span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">Completed</span>
                      <span className="er-stat-val">{preview.statusCounts.completed}</span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">Approved</span>
                      <span className="er-stat-val">{preview.statusCounts.approved}</span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">Rejected</span>
                      <span className="er-stat-val">{preview.statusCounts.rejected}</span>
                    </div>
                    <div className="er-stat-box">
                      <span className="er-stat-label">On Hold</span>
                      <span className="er-stat-val">{preview.statusCounts.on_hold}</span>
                    </div>
                  </div>

                  {preview.totalTasks === 0 ? (
                    <div className="er-zero-tasks">
                      <ClipboardList size={28} />
                      <p>
                        This employee currently has <strong>0 assigned tasks</strong>. You can still save the task reassignment record for historical reference.
                      </p>
                    </div>
                  ) : (
                    <>
                      {/* Scope Selection: Transfer All vs Specific Tasks */}
                      <div className="er-scope-panel">
                        <div className="er-scope-header">
                          <span className="er-label">Tasks to Transfer</span>
                          {selectionScope === 'selected' && (
                            <span className="er-scope-counter">
                              Selected: <strong>{selectedTaskIds.length}</strong> of {preview.totalTasks}
                              {selectedSubtasksCount > 0 ? ` (${selectedSubtasksCount} subtask${selectedSubtasksCount === 1 ? '' : 's'})` : ''}
                            </span>
                          )}
                        </div>
                        <div className="er-scope-grid">
                          <label className={`er-scope-card ${selectionScope === 'all' ? 'selected' : ''}`}>
                            <input
                              type="radio"
                              name="selectionScope"
                              value="all"
                              checked={selectionScope === 'all'}
                              onChange={() => setSelectionScope('all')}
                            />
                            <div>
                              <div className="er-mode-title">Transfer All Tasks ({preview.totalTasks})</div>
                              <div className="er-mode-desc">
                                Automatically transfer every task and subtask currently assigned to this employee.
                              </div>
                            </div>
                          </label>
                          <label className={`er-scope-card ${selectionScope === 'selected' ? 'selected' : ''}`}>
                            <input
                              type="radio"
                              name="selectionScope"
                              value="selected"
                              checked={selectionScope === 'selected'}
                              onChange={() => setSelectionScope('selected')}
                            />
                            <div>
                              <div className="er-mode-title">Select Specific Tasks</div>
                              <div className="er-mode-desc">
                                Pick individual tasks from the table below; unselected tasks stay with the old employee.
                              </div>
                            </div>
                          </label>
                        </div>

                        <div className="er-task-toolbar">
                          <div className="er-search-input-wrap er-task-search">
                            <Search size={14} />
                            <input
                              type="text"
                              placeholder="Filter tasks by Task #, title, creator..."
                              value={taskSearch}
                              onChange={(e) => setTaskSearch(e.target.value)}
                            />
                          </div>
                          <select
                            className="er-select er-task-status-select"
                            value={taskStatusFilter}
                            onChange={(e) => setTaskStatusFilter(e.target.value)}
                            aria-label="Filter tasks by status"
                          >
                            <option value="all">All Statuses</option>
                            <option value="pending">Pending</option>
                            <option value="in_progress">In Progress</option>
                            <option value="submitted_for_review">Under Review</option>
                            <option value="completed">Completed</option>
                            <option value="approved">Approved</option>
                            <option value="rejected">Rejected</option>
                            <option value="on_hold">On Hold</option>
                          </select>
                          {selectionScope === 'selected' && (
                            <div className="er-selection-actions">
                              <button
                                type="button"
                                className="er-btn-sm"
                                onClick={toggleSelectAllVisible}
                                disabled={filteredPreviewTasks.length === 0}
                              >
                                {allVisibleSelected ? 'Deselect Visible' : 'Select All Visible'}
                              </button>
                              {selectedTaskIds.length > 0 && (
                                <button
                                  type="button"
                                  className="er-btn-sm"
                                  onClick={() => setSelectedTaskIds([])}
                                >
                                  Clear ({selectedTaskIds.length})
                                </button>
                              )}
                            </div>
                          )}
                        </div>

                        {selectionScope === 'selected' && preview.tasksTruncated && (
                          <div className="er-banner warning">
                            <AlertTriangle size={16} />
                            <span>
                              Showing the first {preview.tasks.length} of {preview.totalTasks} tasks. Only loaded tasks can be individually selected; switch to &ldquo;Transfer All Tasks&rdquo; to include all {preview.totalTasks} tasks.
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="er-table-wrap">
                        <table className="er-table">
                          <thead>
                            <tr>
                              {selectionScope === 'selected' && (
                                <th className="er-check-col">
                                  <input
                                    ref={selectAllCheckboxRef}
                                    type="checkbox"
                                    className="er-checkbox"
                                    checked={allVisibleSelected}
                                    disabled={filteredPreviewTasks.length === 0}
                                    onChange={toggleSelectAllVisible}
                                    aria-label="Select all visible tasks"
                                  />
                                </th>
                              )}
                              <th>Task #</th>
                              <th>Title</th>
                              <th>Status</th>
                              <th>Relationship</th>
                              <th>Original Creator</th>
                              <th>Submitted By</th>
                            </tr>
                          </thead>
                          <tbody>
                            {filteredPreviewTasks.length === 0 ? (
                              <tr>
                                <td colSpan={selectionScope === 'selected' ? 7 : 6} className="er-empty-filter-cell">
                                  No tasks match the current search or status filter.
                                </td>
                              </tr>
                            ) : (
                              filteredPreviewTasks.map((t) => {
                                const isSelected = selectedTaskIdSet.has(t._id);
                                return (
                                  <tr
                                    key={t._id}
                                    className={
                                      selectionScope === 'selected'
                                        ? `er-selectable-row ${isSelected ? 'er-row-selected' : ''}`
                                        : undefined
                                    }
                                    onClick={
                                      selectionScope === 'selected'
                                        ? () => toggleTaskSelection(t._id)
                                        : undefined
                                    }
                                  >
                                    {selectionScope === 'selected' && (
                                      <td
                                        className="er-check-col"
                                        onClick={(e) => e.stopPropagation()}
                                      >
                                        <input
                                          type="checkbox"
                                          className="er-checkbox"
                                          checked={isSelected}
                                          onChange={() => toggleTaskSelection(t._id)}
                                          aria-label={`Select task #${t.taskId}`}
                                        />
                                      </td>
                                    )}
                                    <td className="er-mono">
                                      #{t.taskId}
                                      {t.isSubtask && <span className="er-subtask-tag">Sub</span>}
                                    </td>
                                    <td>{t.title}</td>
                                    <td>
                                      <span className={`er-status-pill st-${t.status}`}>
                                        {formatStatusLabel(t.status)}
                                      </span>
                                    </td>
                                    <td className="er-rel-cell">
                                      {[
                                        t.inAssignedTo ? 'Assigned' : null,
                                        t.inDelegatedTo ? 'Delegated' : null,
                                        t.inCoAssignees ? 'Co-Assignee' : null,
                                      ]
                                        .filter(Boolean)
                                        .join(', ')}
                                    </td>
                                    <td>{t.createdByName || '—'}</td>
                                    <td>{t.submittedByName || '—'}</td>
                                  </tr>
                                );
                              })
                            )}
                          </tbody>
                        </table>
                        {preview.tasksTruncated && (
                          <div className="er-table-note">
                            Showing first {preview.tasks.length} of {preview.totalTasks} tasks.
                            {selectionScope === 'all'
                              ? ` All ${preview.totalTasks} tasks will be included in the transfer.`
                              : ''}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </>
              ) : null}
            </div>
          )}

          {/* Step 3: Transfer Mode & Reason */}
          {oldEmployeeId && (
            <div className="er-section-card">
              <h2 className="er-section-title">3. Transfer Mode &amp; Reason</h2>
              <p className="er-section-desc">
                Explicitly select how task assignments should be updated. Original creators, submitters, reviewers, comments, attachments, deadlines, priorities, statuses, and task IDs are always preserved.
              </p>

              <div className="er-modes-grid">
                <label className={`er-mode-card ${transferMode === 'replace_remove' ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name="transferMode"
                    value="replace_remove"
                    checked={transferMode === 'replace_remove'}
                    onChange={() => setTransferMode('replace_remove')}
                  />
                  <div>
                    <div className="er-mode-title">Option A: Replace &amp; Remove Old Employee</div>
                    <div className="er-mode-desc">
                      Replaces the old employee with the new employee across all matching task assignments and removes the old employee from those assignment fields.
                    </div>
                  </div>
                </label>

                <label className={`er-mode-card ${transferMode === 'keep_both' ? 'selected' : ''}`}>
                  <input
                    type="radio"
                    name="transferMode"
                    value="keep_both"
                    checked={transferMode === 'keep_both'}
                    onChange={() => setTransferMode('keep_both')}
                  />
                  <div>
                    <div className="er-mode-title">Option B: Keep Both Employees (Shared Access)</div>
                    <div className="er-mode-desc">
                      Retains the old employee&apos;s assignment and adds the new employee as a shared co-assignee so both accounts can access the tasks according to existing permissions.
                    </div>
                  </div>
                </label>
              </div>

              <div className="er-reason-block">
                <label htmlFor="er-reason" className="er-label">
                  Reassignment Reason <span className="er-required">*</span>
                </label>
                <textarea
                  id="er-reason"
                  className="er-textarea"
                  rows={3}
                  maxLength={1000}
                  placeholder="e.g. Role handover effective immediately following faculty/leadership transition."
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>

              {selectionScope === 'selected' && preview && preview.totalTasks > 0 && selectedTaskIds.length === 0 && (
                <div className="er-banner warning">
                  <AlertTriangle size={16} />
                  <span>Please select at least one task in Step 2, or switch to &ldquo;Transfer All Tasks&rdquo;.</span>
                </div>
              )}

              {executionError && (
                <div className="er-banner error">
                  <AlertCircle size={18} />
                  <span>{executionError}</span>
                </div>
              )}

              <div className="er-actions-row">
                <span className="er-security-note">
                  <Lock size={13} />
                  {isSuperAdmin
                    ? 'Super Admin authority: cross-department task reassignment enabled.'
                    : 'Department Admin authority: restricted to your own team/department.'}
                </span>
                <button
                  type="button"
                  className="er-btn-primary"
                  disabled={!canProceed}
                  onClick={() => {
                    setExecutionError(null);
                    setShowConfirmModal(true);
                  }}
                >
                  <ArrowRightLeft size={16} />
                  <span>Initiate Reassignment</span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* History Tab */
        <div className="er-section-card">
          <div className="er-history-header">
            <h2 className="er-section-title">Reassignment History</h2>
            <button type="button" className="er-btn-secondary" onClick={loadHistory}>
              <RotateCcw size={14} />
              <span>Refresh</span>
            </button>
          </div>

          {historyError && (
            <div className="er-banner error">
              <AlertCircle size={18} />
              <span>{historyError}</span>
            </div>
          )}

          {historyLoading ? (
            <div className="er-inline-loading">
              <Loader2 size={18} className="er-spin" />
              <span>Loading reassignment history...</span>
            </div>
          ) : history.length === 0 ? (
            <div className="er-zero-tasks">
              <Users size={28} />
              <p>No task reassignments recorded yet.</p>
            </div>
          ) : (
            <div className="er-table-wrap">
              <table className="er-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Old Employee</th>
                    <th>New Employee</th>
                    <th>Mode</th>
                    <th>Tasks</th>
                    <th>Status</th>
                    <th>Performed By</th>
                    <th style={{ textAlign: 'right' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((item) => (
                    <tr key={item._id}>
                      <td>{formatDateTime(item.replacementDate)}</td>
                      <td>
                        <div className="er-hist-name">{item.oldEmployeeSnapshot?.name}</div>
                        <div className="er-hist-sub">
                          {item.oldEmployeeSnapshot?.universityId} • {item.oldEmployeeSnapshot?.email || '—'}
                        </div>
                      </td>
                      <td>
                        <div className="er-hist-name">{item.newEmployeeSnapshot?.name}</div>
                        <div className="er-hist-sub">
                          {item.newEmployeeSnapshot?.universityId} • {item.newEmployeeSnapshot?.email || '—'}
                        </div>
                      </td>
                      <td>
                        <div>{item.transferMode === 'replace_remove' ? 'Replace & Remove' : 'Keep Both'}</div>
                        <span className={`er-scope-badge ${item.selectionScope === 'selected' ? 'selected' : 'all'}`}>
                          {item.selectionScope === 'selected' ? 'Selected Tasks' : 'All Tasks'}
                        </span>
                      </td>
                      <td>
                        <strong>{item.summary?.succeeded ?? 0}</strong> / {item.summary?.totalMatched ?? 0}
                      </td>
                      <td>
                        <span className={`er-map-status st-${item.status}`}>
                          {formatStatusLabel(item.status)}
                        </span>
                      </td>
                      <td>
                        <div className="er-hist-name">{item.performedBySnapshot?.name}</div>
                        <div className="er-hist-sub">{formatRoleLabel(item.performedBySnapshot?.role)}</div>
                      </td>
                      <td className="er-hist-actions">
                        <button
                          type="button"
                          className="er-btn-sm"
                          onClick={() => handleOpenDetails(item)}
                          title="Inspect affected tasks"
                        >
                          <Eye size={13} /> Details
                        </button>
                        {item.status === 'active' && (
                          <button
                            type="button"
                            className="er-btn-sm danger"
                            onClick={() => {
                              setReverseTarget(item);
                              setReversalReason('');
                            }}
                            title="Safely reverse unmodified assignments"
                          >
                            <RotateCcw size={13} /> Reverse
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Confirmation Modal */}
      {showConfirmModal && selectedOld && selectedNew && transferMode && (
        <div className="er-modal-overlay" onClick={() => !isExecuting && setShowConfirmModal(false)}>
          <div className="er-modal" onClick={(e) => e.stopPropagation()}>
            <div className="er-modal-head">
              <h3>Confirm Task Reassignment</h3>
              <button
                type="button"
                className="er-modal-close"
                disabled={isExecuting}
                onClick={() => setShowConfirmModal(false)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="er-modal-body">
              <div className="er-confirm-pair">
                <div>
                  <span className="er-confirm-label">From (Old)</span>
                  <strong>{selectedOld.name}</strong>
                  <span>{selectedOld.universityId} • {selectedOld.department || 'Unassigned'}</span>
                </div>
                <ArrowRightLeft size={18} />
                <div>
                  <span className="er-confirm-label">To (New)</span>
                  <strong>{selectedNew.name}</strong>
                  <span>{selectedNew.universityId} • {selectedNew.department || 'Unassigned'}</span>
                </div>
              </div>

              <ul className="er-confirm-list">
                <li>
                  <strong>Tasks to transfer:</strong>{' '}
                  {preview && preview.totalTasks > 0 && selectionScope === 'selected'
                    ? `${selectedTaskIds.length} selected of ${preview.totalTasks} task(s) (${selectedSubtasksCount} subtask${selectedSubtasksCount === 1 ? '' : 's'})`
                    : `All ${preview?.totalTasks ?? 0} task(s) (${preview?.subtasksCount ?? 0} subtask${(preview?.subtasksCount ?? 0) === 1 ? '' : 's'})`}
                </li>
                <li>
                  <strong>Transfer mode:</strong>{' '}
                  {transferMode === 'replace_remove'
                    ? 'Option A — Replace & Remove Old Employee'
                    : 'Option B — Keep Both Employees (Shared Access)'}
                </li>
                <li><strong>Reason:</strong> {reason.trim()}</li>
                <li>Original creators, submitters, reviewers, comments, attachments, deadlines, priorities, statuses, and login credentials remain unchanged.</li>
              </ul>

              {selectionScope === 'selected' && preview && preview.totalTasks > 0 && selectedTaskIds.length === 0 && (
                <div className="er-banner warning">
                  <AlertTriangle size={16} />
                  <span>Please select at least one task in Step 2, or switch to &ldquo;Transfer All Tasks&rdquo;.</span>
                </div>
              )}

              {executionError && (
                <div className="er-banner error">
                  <AlertCircle size={16} />
                  <span>{executionError}</span>
                </div>
              )}
            </div>
            <div className="er-modal-foot">
              <button
                type="button"
                className="er-btn-secondary"
                disabled={isExecuting}
                onClick={() => setShowConfirmModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="er-btn-primary"
                disabled={isExecuting}
                onClick={handleConfirmExecute}
              >
                {isExecuting ? (
                  <>
                    <Loader2 size={15} className="er-spin" />
                    <span>Transferring...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={15} />
                    <span>Confirm &amp; Execute Transfer</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Reversal Modal */}
      {reverseTarget && (
        <div className="er-modal-overlay" onClick={() => !isReversing && setReverseTarget(null)}>
          <div className="er-modal" onClick={(e) => e.stopPropagation()}>
            <div className="er-modal-head">
              <h3>Reverse Task Reassignment</h3>
              <button
                type="button"
                className="er-modal-close"
                disabled={isReversing}
                onClick={() => setReverseTarget(null)}
              >
                <X size={18} />
              </button>
            </div>
            <div className="er-modal-body">
              <p className="er-modal-p">
                Reverting <strong>{reverseTarget.oldEmployeeSnapshot?.name}</strong> → <strong>{reverseTarget.newEmployeeSnapshot?.name}</strong>.
                Tasks whose assignments were modified after reassignment will be safely skipped and left unchanged. The complete reassignment history is preserved.
              </p>
              <label className="er-label">Reversal Reason (optional)</label>
              <textarea
                className="er-textarea"
                rows={3}
                value={reversalReason}
                onChange={(e) => setReversalReason(e.target.value)}
                placeholder="Explain why this reassignment is being reversed..."
              />
            </div>
            <div className="er-modal-foot">
              <button
                type="button"
                className="er-btn-secondary"
                disabled={isReversing}
                onClick={() => setReverseTarget(null)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="er-btn-danger"
                disabled={isReversing}
                onClick={handleConfirmReverse}
              >
                {isReversing ? 'Reversing...' : 'Confirm Safe Reversal'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Detail Modal */}
      {detailTarget && (
        <div className="er-modal-overlay" onClick={() => setDetailTarget(null)}>
          <div className="er-modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="er-modal-head">
              <h3>Task Reassignment Details</h3>
              <button type="button" className="er-modal-close" onClick={() => setDetailTarget(null)}>
                <X size={18} />
              </button>
            </div>
            <div className="er-modal-body">
              <p className="er-modal-p">
                <strong>{detailTarget.oldEmployeeSnapshot?.name}</strong> ({detailTarget.oldEmployeeSnapshot?.universityId}) →{' '}
                <strong>{detailTarget.newEmployeeSnapshot?.name}</strong> ({detailTarget.newEmployeeSnapshot?.universityId}) •{' '}
                {detailTarget.transferMode === 'replace_remove' ? 'Replace & Remove' : 'Keep Both'} •{' '}
                {detailTarget.selectionScope === 'selected' ? 'Selected Tasks' : 'All Tasks'}
              </p>
              <p className="er-modal-p"><strong>Reason:</strong> {detailTarget.reason}</p>
              {detailTarget.reversalSummary && (
                <div className="er-banner warning">
                  <AlertTriangle size={16} />
                  <span>
                    Reversal summary: {detailTarget.reversalSummary.reverted} reverted, {detailTarget.reversalSummary.skippedChanged} skipped (modified/deleted), {detailTarget.reversalSummary.failed} failed.
                  </span>
                </div>
              )}
              {detailLoading ? (
                <div className="er-inline-loading">
                  <Loader2 size={18} className="er-spin" />
                  <span>Loading affected tasks...</span>
                </div>
              ) : (
                <div className="er-table-wrap">
                  <table className="er-table">
                    <thead>
                      <tr>
                        <th>Task #</th>
                        <th>Title</th>
                        <th>Status at Transfer</th>
                        <th>Reversal State</th>
                        <th>Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(detailTarget.affectedTasks || []).map((t: any, idx: number) => (
                        <tr key={`${t.taskId}-${idx}`}>
                          <td className="er-mono">#{t.customTaskId}</td>
                          <td>{t.taskTitle}</td>
                          <td>{formatStatusLabel(t.taskStatus)}</td>
                          <td>{formatStatusLabel(t.reversalState || 'pending')}</td>
                          <td>{t.reversalNote || '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default EmployeeReplacementPage;
