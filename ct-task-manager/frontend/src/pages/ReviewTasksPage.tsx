import React, { useState, useEffect, useCallback } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { 
  ClipboardCheck, 
  CheckCircle2, 
  Clock, 
  Search, 
  RotateCcw, 
  AlertCircle, 
  Building2, 
  ExternalLink,
  Star,
  Paperclip,
  Download,
  FileText,
  FileSpreadsheet,
  Image as ImageIcon,
  Video,
  FolderUp,
  File as FileIcon,
  Loader2,
  X,
  Users,
  LayoutGrid,
  Inbox,
  Send,
  ArrowLeft
} from 'lucide-react';
import { api } from '../services/api';
import { useAuth } from '../context/AuthContext';
import TaskModal from '../components/TaskModal';
import PageSelector from '../components/PageSelector';
import { ReviewCardSkeletonList, ListRowSkeletons } from '../components/Skeleton';
import { calculateUrgency, getUrgencyCardStyle, getUrgencyColor, getUrgencyLabel } from '../utils/taskUrgency';
import { areDepartmentsEqual } from '../utils/normalization';
import {
  IndividualRatingsPicker,
  IndividualRatingsDisplay,
  IndividualRatingsDraftMap,
  getRateableMembers,
  initIndividualRatingsMap,
  toIndividualRatingsPayload,
} from '../components/IndividualRatingsPicker';
import './ReviewTasksPage.css';

// Helpers: File Type and Size
const getFileInfo = (filename: string) => {
  const ext = (filename || '').split('.').pop()?.toLowerCase() || '';
  if (['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
    return { type: 'image', label: ext.toUpperCase(), color: '#7c3aed', bg: '#f5f3ff', border: '#ddd6fe' };
  }
  if (['mp4', 'mov', 'webm', 'mkv', 'avi'].includes(ext)) {
    return { type: 'video', label: ext.toUpperCase(), color: '#9333ea', bg: '#faf5ff', border: '#f3e8ff' };
  }
  if (['pdf'].includes(ext)) {
    return { type: 'pdf', label: 'PDF', color: '#dc2626', bg: '#fef2f2', border: '#fecaca' };
  }
  if (['xls', 'xlsx', 'csv'].includes(ext)) {
    return { type: 'sheet', label: ext.toUpperCase(), color: '#16a34a', bg: '#f0fdf4', border: '#bbf7d0' };
  }
  if (['doc', 'docx', 'txt', 'rtf', 'odt'].includes(ext)) {
    return { type: 'doc', label: ext.toUpperCase(), color: '#2563eb', bg: '#eff6ff', border: '#bfdbfe' };
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) {
    return { type: 'archive', label: ext.toUpperCase(), color: '#d97706', bg: '#fffbeb', border: '#fde68a' };
  }
  return { type: 'other', label: ext ? ext.toUpperCase() : 'FILE', color: '#475569', bg: '#f8fafc', border: '#e2e8f0' };
};

const renderFileTypeIcon = (type: string, color: string) => {
  switch (type) {
    case 'image': return <ImageIcon size={14} color={color} />;
    case 'video': return <Video size={14} color={color} />;
    case 'pdf': return <FileText size={14} color={color} />;
    case 'sheet': return <FileSpreadsheet size={14} color={color} />;
    case 'doc': return <FileText size={14} color={color} />;
    case 'archive': return <FolderUp size={14} color={color} />;
    default: return <FileIcon size={14} color={color} />;
  }
};

const formatFileSize = (bytes?: number) => {
  if (!bytes || bytes === 0) return '0 KB';
  const k = 1024;
  if (bytes < k * 1024) return `${Math.round(bytes / k)} KB`;
  return `${(bytes / (k * 1024)).toFixed(1)} MB`;
};

const formatDateTime = (dateString?: string | Date) => {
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

// Deliverables Sub-component for each card
const TaskDeliverablesList: React.FC<{ fileIds?: string[] }> = ({ fileIds }) => {
  const [files, setFiles] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    let isMounted = true;
    const fetchMetadata = async () => {
      try {
        setLoading(true);
        const resolved = await Promise.all(
          (fileIds || []).map(async (id: any) => {
            const rawId = typeof id === 'object' && id ? (id._id || id.id) : id;
            if (!rawId) return null;
            try {
              const res = await api.getFileMetadata(rawId.toString());
              return res.data?.file || null;
            } catch {
              return null;
            }
          })
        );
        if (isMounted) {
          setFiles(resolved.filter(Boolean));
        }
      } catch (e) {
        console.error(e);
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    if (fileIds && fileIds.length > 0) {
      fetchMetadata();
    } else {
      setFiles([]);
      setLoading(false);
    }
    return () => { isMounted = false; };
  }, [fileIds]);

  const apiUrl = import.meta.env.VITE_API_URL !== undefined 
    ? import.meta.env.VITE_API_URL 
    : (import.meta.env.DEV ? 'http://localhost:5000' : '');

  if (loading) {
    return (
      <div style={{ padding: '0.35rem 0' }}>
        <ListRowSkeletons count={2} avatar={false} compact />
      </div>
    );
  }

  if (files.length === 0) {
    return (
      <div className="rt-deliv-empty">
        <Paperclip size={13} />
        <span>No deliverable files attached</span>
      </div>
    );
  }

  return (
    <div className="rt-deliv-grid">
      {files.map((file, idx) => {
        const info = getFileInfo(file.filename);
        return (
          <div key={file._id || idx} className="rt-deliv-chip">
            <span className="rt-deliv-chip-icon" style={{ color: info.color, backgroundColor: info.bg }}>
              {renderFileTypeIcon(info.type, info.color)}
            </span>
            <div className="rt-deliv-chip-text">
              <span className="rt-deliv-chip-name" title={file.filename}>{file.filename}</span>
              <span className="rt-deliv-chip-meta">{info.label} • {formatFileSize(file.length)}</span>
            </div>
            <div className="rt-deliv-chip-actions">
              <a 
                href={`${apiUrl}/api/files/${file._id}`} 
                download={file.filename}
                target="_blank" 
                rel="noopener noreferrer"
                className="rt-deliv-action-icon-btn"
                title="Download file"
              >
                <Download size={13} />
              </a>
              <a 
                href={`${apiUrl}/api/files/${file._id}`} 
                target="_blank" 
                rel="noopener noreferrer"
                className="rt-deliv-action-icon-btn"
                title="Open file in new tab"
              >
                <ExternalLink size={13} />
              </a>
            </div>
          </div>
        );
      })}
    </div>
  );
};

const ReviewTasksPage: React.FC = () => {
  const { currentUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const dashboardPath = currentUser?.role === 'super_admin' ? '/super-admin' : '/admin';
  
  const [tasks, setTasks] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successBanner, setSuccessBanner] = useState<string | null>(null);

  const [deptScope, setDeptScope] = useState<'all' | 'assigned' | 'created'>(() => {
    const raw = searchParams.get('scope');
    return raw === 'assigned' || raw === 'created' ? raw : 'all';
  });
  const [scopePendingCounts, setScopePendingCounts] = useState<{
    all: number;
    assigned: number;
    created: number;
  } | null>(null);

  const [activeTab, setActiveTab] = useState<'pending' | 'approved' | 'rejected' | 'all'>('pending');
  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('All');
  const [departments, setDepartments] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  
  const [counts, setCounts] = useState({
    pending: 0,
    approved: 0,
    rejected: 0,
    total: 0
  });

  // TaskModal viewing state
  const [selectedTaskForModal, setSelectedTaskForModal] = useState<any | null>(null);

  // Quick Approval Modal State
  const [approvingTask, setApprovingTask] = useState<any | null>(null);
  const [approvalRating, setApprovalRating] = useState<number>(5);
  const [approvalFeedback, setApprovalFeedback] = useState<string>('');
  const [approvalIndividualDrafts, setApprovalIndividualDrafts] = useState<IndividualRatingsDraftMap>({});
  const [isSubmittingApproval, setIsSubmittingApproval] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);

  // Quick Rejection / Request Revision Modal State
  const [rejectingTask, setRejectingTask] = useState<any | null>(null);
  const [rejectionReason, setRejectionReason] = useState<string>('');
  const [isSubmittingRejection, setIsSubmittingRejection] = useState(false);
  const [rejectionError, setRejectionError] = useState<string | null>(null);

  // Fetch count stats
  const fetchCounts = useCallback(async () => {
    try {
      const isDeptAdmin = currentUser?.role === 'department_admin';
      const scopeParam = isDeptAdmin && deptScope !== 'all' ? deptScope : undefined;
      const [pendRes, appRes, rejRes, allPendRes, assignedPendRes, createdPendRes] = await Promise.all([
        api.getTasks({
          status: 'submitted_for_review',
          myReviewsOnly: isDeptAdmin ? 'true' : undefined,
          deptScope: scopeParam,
          limit: 1
        }),
        api.getTasks({ status: 'approved', deptScope: scopeParam, limit: 1 }),
        api.getTasks({ status: 'rejected', deptScope: scopeParam, limit: 1 }),
        isDeptAdmin
          ? api.getTasks({ status: 'submitted_for_review', myReviewsOnly: 'true', limit: 1 })
          : Promise.resolve(null),
        isDeptAdmin
          ? api.getTasks({ status: 'submitted_for_review', myReviewsOnly: 'true', deptScope: 'assigned', limit: 1 })
          : Promise.resolve(null),
        isDeptAdmin
          ? api.getTasks({ status: 'submitted_for_review', myReviewsOnly: 'true', deptScope: 'created', limit: 1 })
          : Promise.resolve(null),
      ]);

      const pendCount = pendRes.success ? (pendRes.data?.pagination?.total || 0) : 0;
      const appCount = appRes.success ? (appRes.data?.pagination?.total || 0) : 0;
      const rejCount = rejRes.success ? (rejRes.data?.pagination?.total || 0) : 0;

      setCounts({
        pending: pendCount,
        approved: appCount,
        rejected: rejCount,
        total: pendCount + appCount + rejCount
      });

      if (isDeptAdmin && allPendRes && assignedPendRes && createdPendRes) {
        setScopePendingCounts({
          all: allPendRes.success ? (allPendRes.data?.pagination?.total || 0) : 0,
          assigned: assignedPendRes.success ? (assignedPendRes.data?.pagination?.total || 0) : 0,
          created: createdPendRes.success ? (createdPendRes.data?.pagination?.total || 0) : 0,
        });
      }
    } catch (e) {
      console.error('Failed to load review counts', e);
    }
  }, [currentUser?.role, deptScope]);

  // Fetch tasks for the current tab and filters
  const fetchTasks = useCallback(async (
    tab = activeTab, 
    searchTerm = search, 
    dept = departmentFilter, 
    pageNum = page,
    scope = deptScope
  ) => {
    try {
      setLoading(true);
      setError(null);

      let statusParam: string | undefined = undefined;
      if (tab === 'pending') statusParam = 'submitted_for_review';
      else if (tab === 'approved') statusParam = 'approved';
      else if (tab === 'rejected') statusParam = 'rejected';

      const isDeptAdmin = currentUser?.role === 'department_admin';
      const isDeptAdminPending = tab === 'pending' && isDeptAdmin;

      const res = await api.getTasks({
        status: statusParam,
        myReviewsOnly: isDeptAdminPending ? 'true' : undefined,
        deptScope: isDeptAdmin && scope !== 'all' ? scope : undefined,
        search: searchTerm || undefined,
        department: dept !== 'All' ? dept : undefined,
        page: pageNum,
        limit: 12
      });

      if (res.success && res.data) {
        setTasks(res.data.tasks || []);
        setTotalPages(res.data.pagination?.totalPages || 1);
      } else {
        setTasks([]);
        setError('Failed to fetch tasks for review.');
      }
    } catch (err: any) {
      console.error('Error fetching review tasks:', err);
      setError(err?.message || 'Error communicating with server.');
    } finally {
      setLoading(false);
    }
  }, [activeTab, search, departmentFilter, page, deptScope, currentUser?.role]);

  const getTaskReviewMeta = useCallback((task: any) => {
    const myId = (currentUser?.id || currentUser?._id || '').toString();
    const myRole = currentUser?.role;
    const creatorId = (task.createdBy?._id || task.createdBy?.id || (typeof task.createdBy === 'string' ? task.createdBy : '')).toString();
    const reviewerId = (task.currentReviewer?._id || task.currentReviewer?.id || (typeof task.currentReviewer === 'string' ? task.currentReviewer : '')).toString();
    const isTaskCreator = Boolean(
      (creatorId && myId && creatorId === myId) ||
      (task.createdBy?.universityId && currentUser?.universityId && task.createdBy.universityId === currentUser.universityId)
    );
    const isCreatorSuperAdmin = Boolean(task.createdBy?.role === 'super_admin' || task.createdBy?.universityId === '10001');
    const creatorDept = task.creatorDepartment || (task.createdBy?.role === 'department_admin' ? task.createdBy?.department : null);
    const isCrossDeptCreator = Boolean(
      !isCreatorSuperAdmin &&
      creatorDept &&
      task.department &&
      !areDepartmentsEqual(creatorDept, task.department)
    );
    const isCreatorDeptAdmin = Boolean(
      myRole === 'department_admin' &&
      currentUser?.department &&
      creatorDept &&
      areDepartmentsEqual(currentUser.department, creatorDept)
    );
    const isCreatorOwner = isTaskCreator || isCreatorDeptAdmin;
    const isSameDeptAdmin = Boolean(
      myRole === 'department_admin' &&
      currentUser?.department &&
      task.department &&
      areDepartmentsEqual(currentUser.department, task.department)
    );

    if (task.status !== 'submitted_for_review') {
      return { canReview: false, isStageOneForward: false, isCreatorSuperAdmin, isCrossDeptCreator };
    }

    if (myRole === 'super_admin') {
      return { canReview: true, isStageOneForward: false, isCreatorSuperAdmin, isCrossDeptCreator };
    }

    if (myRole === 'department_admin') {
      const parentRef = task.isSubtask && task.parentTaskId && typeof task.parentTaskId === 'object' ? task.parentTaskId : null;
      const parentCreatorId = (parentRef?.createdBy?._id || parentRef?.createdBy?.id || (typeof parentRef?.createdBy === 'string' ? parentRef.createdBy : '')).toString();
      const parentCreatorDept = parentRef?.creatorDepartment || (parentRef?.createdBy?.role === 'department_admin' ? parentRef?.createdBy?.department : null);
      const isParentOwner = Boolean(
        task.isSubtask &&
        parentRef &&
        (
          (parentCreatorId && myId && parentCreatorId === myId) ||
          (currentUser?.department && parentCreatorDept && areDepartmentsEqual(currentUser.department, parentCreatorDept))
        )
      );

      if (isParentOwner) {
        return { canReview: true, isStageOneForward: false, isCreatorSuperAdmin, isCrossDeptCreator };
      }

      if (isCrossDeptCreator) {
        if (task.delegatedTo && !isCreatorOwner && task.reviewStage === 'department_admin') {
          const canStageOne = Boolean((reviewerId && reviewerId === myId) || isSameDeptAdmin);
          return { canReview: canStageOne, isStageOneForward: canStageOne, isCreatorSuperAdmin, isCrossDeptCreator };
        }
        return { canReview: isCreatorOwner, isStageOneForward: false, isCreatorSuperAdmin, isCrossDeptCreator };
      }

      if (task.reviewStage === 'super_admin') {
        const canCreatorOverride = Boolean((currentUser?.canCreateSuperAdminTasks && isTaskCreator) || isCreatorDeptAdmin);
        return { canReview: canCreatorOverride, isStageOneForward: false, isCreatorSuperAdmin, isCrossDeptCreator };
      }

      if (task.reviewStage === 'department_admin') {
        const isAssignedReviewer = Boolean(!reviewerId || (myId && reviewerId === myId));
        const canReview = Boolean(isAssignedReviewer || isCreatorOwner || isSameDeptAdmin);
        const isStageOneForward = Boolean(isCreatorSuperAdmin && task.delegatedTo && !isCreatorOwner);
        return { canReview, isStageOneForward, isCreatorSuperAdmin, isCrossDeptCreator };
      }
    }

    return { canReview: false, isStageOneForward: false, isCreatorSuperAdmin, isCrossDeptCreator };
  }, [currentUser]);

  // Load departments if super admin
  useEffect(() => {
    if (currentUser?.role === 'super_admin') {
      api.getDepartments().then(res => {
        if (res.success && res.data?.departments) {
          setDepartments(res.data.departments);
        }
      }).catch(() => {});
    }
  }, [currentUser]);

  // Initial load & listeners
  useEffect(() => {
    fetchCounts();
    fetchTasks(activeTab, search, departmentFilter, page);

    const handleUpdate = () => {
      fetchCounts();
      fetchTasks(activeTab, search, departmentFilter, page);
    };

    window.addEventListener('task-review-updated', handleUpdate);
    window.addEventListener('task-updated', handleUpdate);

    return () => {
      window.removeEventListener('task-review-updated', handleUpdate);
      window.removeEventListener('task-updated', handleUpdate);
    };
  }, [fetchCounts, fetchTasks, activeTab, search, departmentFilter, page]);

  const handleScopeChange = (nextScope: 'all' | 'assigned' | 'created') => {
    setDeptScope(nextScope);
    setPage(1);
    const nextParams = new URLSearchParams(searchParams);
    if (nextScope === 'all') {
      nextParams.delete('scope');
    } else {
      nextParams.set('scope', nextScope);
    }
    setSearchParams(nextParams, { replace: true });
    fetchTasks(activeTab, search, departmentFilter, 1, nextScope);
  };

  const handleTabChange = (newTab: 'pending' | 'approved' | 'rejected' | 'all') => {
    setActiveTab(newTab);
    setPage(1);
    fetchTasks(newTab, search, departmentFilter, 1);
  };

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchTasks(activeTab, search, departmentFilter, 1);
  };

  // Submit Quick Approval
  const handleConfirmApproval = async () => {
    if (!approvingTask) return;
    try {
      setIsSubmittingApproval(true);
      setApprovalError(null);

      const approvingMembers = getRateableMembers(approvingTask);
      const useIndiv = approvingMembers.length > 1;

      const res = await api.reviewTask(
        approvingTask._id,
        'approved',
        undefined,
        useIndiv ? undefined : approvalRating,
        useIndiv ? undefined : (approvalFeedback.trim() || undefined),
        useIndiv ? toIndividualRatingsPayload(approvingMembers, approvalIndividualDrafts) : undefined
      );

      if (res.success) {
        setSuccessBanner(`Task #${approvingTask.taskId || approvingTask._id.slice(-6)} has been approved and marked complete! ⭐`);
        setTimeout(() => setSuccessBanner(null), 4000);
        setApprovingTask(null);
        setApprovalFeedback('');
        setApprovalRating(5);
        setApprovalIndividualDrafts({});
        window.dispatchEvent(new Event('task-review-updated'));
        fetchCounts();
        fetchTasks(activeTab, search, departmentFilter, page);
      } else {
        setApprovalError((res as any).message || 'Failed to approve task.');
      }
    } catch (err: any) {
      setApprovalError(err?.message || 'Error occurred while approving task.');
    } finally {
      setIsSubmittingApproval(false);
    }
  };

  // Submit Quick Rejection / Request Revision
  const handleConfirmRejection = async () => {
    if (!rejectingTask) return;
    if (!rejectionReason.trim()) {
      setRejectionError('Please provide clear revision instructions so the assignee knows what to fix.');
      return;
    }

    try {
      setIsSubmittingRejection(true);
      setRejectionError(null);

      const res = await api.reviewTask(
        rejectingTask._id,
        'rejected',
        rejectionReason.trim()
      );

      if (res.success) {
        setSuccessBanner(`Task #${rejectingTask.taskId || rejectingTask._id.slice(-6)} sent back for revision.`);
        setTimeout(() => setSuccessBanner(null), 4000);
        setRejectingTask(null);
        setRejectionReason('');
        window.dispatchEvent(new Event('task-review-updated'));
        fetchCounts();
        fetchTasks(activeTab, search, departmentFilter, page);
      } else {
        setRejectionError((res as any).message || 'Failed to reject task.');
      }
    } catch (err: any) {
      setRejectionError(err?.message || 'Error occurred while requesting revisions.');
    } finally {
      setIsSubmittingRejection(false);
    }
  };

  const getRatingLabel = (stars: number) => {
    switch (stars) {
      case 5: return '5 Stars — Exceptional / Outstanding';
      case 4: return '4 Stars — Very Good Work';
      case 3: return '3 Stars — Met Requirements';
      case 2: return '2 Stars — Below Expectations';
      case 1: return '1 Star — Major Quality Issues';
      default: return '';
    }
  };

  return (
    <div className="rt-container">
      {/* Page Header */}
      <div className="rt-header">
        <div className="rt-title-area">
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
          <h1>
            <ClipboardCheck size={26} color="#021c3b" />
            <span>Task Reviews & Approvals</span>
          </h1>
          <p>
            Review work submissions, inspect deliverables, rate performance, and approve or request revisions for assigned tasks.
          </p>
        </div>
      </div>

      {/* Success Notification Banner */}
      {successBanner && (
        <div className="rt-alert-banner success">
          <CheckCircle2 size={18} />
          <span>{successBanner}</span>
          <button 
            type="button" 
            className="rt-alert-close" 
            onClick={() => setSuccessBanner(null)}
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Department Admin Segregation Tabs: Super Admin Tasks vs My Team Tasks */}
      {currentUser?.role === 'department_admin' && (
        <div className="rt-scope-tabs" role="tablist" aria-label="Separate Super Admin tasks from team tasks">
          <button
            type="button"
            role="tab"
            aria-selected={deptScope === 'all'}
            className={`rt-scope-tab ${deptScope === 'all' ? 'active' : ''}`}
            onClick={() => handleScopeChange('all')}
          >
            <LayoutGrid size={14} />
            <span>All Tasks</span>
            {scopePendingCounts && (
              <span className="rt-scope-count">{scopePendingCounts.all}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={deptScope === 'assigned'}
            className={`rt-scope-tab ${deptScope === 'assigned' ? 'active' : ''}`}
            onClick={() => handleScopeChange('assigned')}
            title="Tasks assigned to you or your department by Super Admin / VC or other departments"
          >
            <Inbox size={14} />
            <span>From Super Admin</span>
            {scopePendingCounts && (
              <span className="rt-scope-count">{scopePendingCounts.assigned}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={deptScope === 'created'}
            className={`rt-scope-tab ${deptScope === 'created' ? 'active' : ''}`}
            onClick={() => handleScopeChange('created')}
            title="Tasks created by you / your department for your team"
          >
            <Send size={14} />
            <span>Given to My Team</span>
            {scopePendingCounts && (
              <span className="rt-scope-count">{scopePendingCounts.created}</span>
            )}
          </button>
        </div>
      )}

      {/* Filter Tabs & Search Controls */}
      <div className="rt-controls-bar">
        <div className="rt-tabs">
          <button 
            type="button"
            className={`rt-tab ${activeTab === 'pending' ? 'active' : ''}`}
            onClick={() => handleTabChange('pending')}
          >
            <span className="rt-tab-label-full">Pending Review</span>
            <span className="rt-tab-label-short">Pending</span>
            <span className={`rt-tab-badge ${counts.pending > 0 ? 'pending' : ''}`}>
              {counts.pending}
            </span>
          </button>

          <button 
            type="button"
            className={`rt-tab ${activeTab === 'approved' ? 'active' : ''}`}
            onClick={() => handleTabChange('approved')}
          >
            <span className="rt-tab-label-full">Approved</span>
            <span className="rt-tab-label-short">Approved</span>
            <span className="rt-tab-badge">{counts.approved}</span>
          </button>

          <button 
            type="button"
            className={`rt-tab ${activeTab === 'rejected' ? 'active' : ''}`}
            onClick={() => handleTabChange('rejected')}
          >
            <span className="rt-tab-label-full">Revisions Requested</span>
            <span className="rt-tab-label-short">Revisions</span>
            <span className="rt-tab-badge">{counts.rejected}</span>
          </button>

          <button 
            type="button"
            className={`rt-tab ${activeTab === 'all' ? 'active' : ''}`}
            onClick={() => handleTabChange('all')}
          >
            <span className="rt-tab-label-full">All Tasks</span>
            <span className="rt-tab-label-short">All</span>
            <span className="rt-tab-badge">{counts.total}</span>
          </button>
        </div>

        <div className="rt-filter-controls">
          {currentUser?.role === 'super_admin' && departments.length > 0 && (
            <div className="rt-dept-select-wrap">
              <Building2 size={14} className="rt-filter-icon" />
              <select
                className="rt-dept-select"
                value={departmentFilter}
                onChange={(e) => {
                  setDepartmentFilter(e.target.value);
                  setPage(1);
                  fetchTasks(activeTab, search, e.target.value, 1);
                }}
              >
                <option value="All">All Departments</option>
                {departments.map((d: any) => (
                  <option key={d._id || d.name} value={d.name}>{d.name}</option>
                ))}
              </select>
            </div>
          )}

          <form className="rt-search-box" onSubmit={handleSearchSubmit}>
            <Search size={15} />
            <input 
              type="text"
              className="rt-search-input"
              placeholder="Search by Task #, title, assignee..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </form>
        </div>
      </div>

      {/* Error Notice */}
      {error && (
        <div className="rt-alert-banner error">
          <AlertCircle size={18} />
          <span>{error}</span>
        </div>
      )}

      {/* Review Tasks List */}
      <div className="rt-list">
        {loading && tasks.length === 0 ? (
          <ReviewCardSkeletonList count={3} />
        ) : tasks.length === 0 ? (
          <div className="rt-empty-state">
            <div className="rt-empty-icon">
              <ClipboardCheck size={32} />
            </div>
            <h3 className="rt-empty-title">
              {activeTab === 'pending' ? 'All caught up!' : 'No tasks found'}
            </h3>
            <p className="rt-empty-desc">
              {activeTab === 'pending'
                ? 'Great job! There are currently no task submissions waiting for your review.'
                : 'No tasks match the selected filter criteria.'}
            </p>
          </div>
        ) : (
          tasks.map((task) => {
            const { canReview: canReviewThisTask, isStageOneForward, isCrossDeptCreator } = getTaskReviewMeta(task);
            const isSharedTask = task.assignmentMode === 'shared' || (Array.isArray(task.coAssignees) && task.coAssignees.length > 1);
            const submittedByUser = task.reviewRequestedBy || task.delegatedTo || task.assignedTo;
            const creatorUser = task.createdBy && typeof task.createdBy === 'object' ? task.createdBy : null;
            const isCreatorVc = Boolean(
              creatorUser &&
              (creatorUser.universityId === '24051' || creatorUser.email?.toLowerCase() === 'vc@ctuniversity.in')
            );
            const creatorDisplayName = isCreatorVc
              ? "Vice Chancellor's Office"
              : (creatorUser?.name || 'Unknown Creator');
            const creatorRoleLabel =
              creatorUser?.role === 'super_admin'
                ? 'Super Admin'
                : creatorUser?.role === 'department_admin'
                ? 'Dept Admin'
                : creatorUser?.role === 'staff'
                ? 'Staff'
                : 'Creator';
            const urgency = calculateUrgency(task);
            const cardStyle = getUrgencyCardStyle(urgency);
            const urgencyColor = getUrgencyColor(urgency);
            const urgencyLabel = getUrgencyLabel(urgency);

            // Turnaround delta
            let turnaroundBadge = null;
            if (task.submittedAt && task.deadline) {
              const subTime = new Date(task.submittedAt).getTime();
              const deadTime = new Date(task.deadline).getTime();
              if (!isNaN(subTime) && !isNaN(deadTime)) {
                const diffMs = deadTime - subTime;
                const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
                if (diffMs >= 0) {
                  turnaroundBadge = (
                    <span className="rt-turnaround-badge on-time">
                      ✓ Submitted on time {diffDays > 0 ? `(${diffDays}d before deadline)` : ''}
                    </span>
                  );
                } else {
                  turnaroundBadge = (
                    <span className="rt-turnaround-badge late">
                      ⚠ Submitted after deadline ({Math.abs(diffDays)}d late)
                    </span>
                  );
                }
              }
            }

            return (
              <div 
                key={task._id} 
                className="rt-card"
                style={cardStyle}
              >
                {/* Card Top Header */}
                <div className="rt-card-header">
                  <div className="rt-card-top-meta">
                    <div className="rt-card-id-dept">
                      <span 
                        className="rt-task-id" 
                        onClick={() => setSelectedTaskForModal(task)}
                        title="Click to view full task"
                      >
                        #{task.taskId || task._id.slice(-6)}
                      </span>
                      {task.department && (
                        <span className="rt-dept-badge">
                          <Building2 size={11} />
                          <span>{task.department}</span>
                        </span>
                      )}
                      <span 
                        className="rt-urgency-badge" 
                        style={{ color: urgencyColor, borderColor: `${urgencyColor}40`, backgroundColor: `${urgencyColor}15` }}
                      >
                        {urgencyLabel}
                      </span>
                    </div>

                    <div className="rt-status-pill-wrap">
                      {task.status === 'submitted_for_review' && (
                        <span className="rt-status-pill pending">
                          <Clock size={12} />
                          <span>
                            {canReviewThisTask
                              ? 'Awaiting Your Review'
                              : task.reviewStage === 'super_admin'
                              ? 'Awaiting Super Admin Approval'
                              : isCrossDeptCreator
                              ? 'Awaiting Creator Approval'
                              : 'Awaiting Dept Admin Review'}
                          </span>
                        </span>
                      )}
                      {task.status === 'approved' && (
                        <span className="rt-status-pill approved">
                          <CheckCircle2 size={12} />
                          <span>Approved & Completed</span>
                        </span>
                      )}
                      {task.status === 'rejected' && (
                        <span className="rt-status-pill rejected">
                          <RotateCcw size={12} />
                          <span>Revision Requested</span>
                        </span>
                      )}
                      {!['submitted_for_review', 'approved', 'rejected'].includes(task.status) && (
                        <span className="rt-status-pill other">
                          <span>{task.status?.replace('_', ' ').toUpperCase()}</span>
                        </span>
                      )}
                    </div>
                  </div>

                  <h3 
                    className="rt-task-title" 
                    onClick={() => setSelectedTaskForModal(task)}
                    title="Click to view full task details"
                  >
                    {task.title}
                  </h3>

                  {task.description && (
                    <p className="rt-task-desc">
                      {task.description.length > 220 
                        ? `${task.description.slice(0, 220)}...` 
                        : task.description}
                    </p>
                  )}
                </div>

                {/* Assignee & Creator Info Grid */}
                <div className="rt-card-people-grid">
                  <div className="rt-person-col">
                    <span className="rt-col-label">
                      {isSharedTask ? 'SUBMITTED BY (SHARED TEAM)' : 'SUBMITTED BY (ASSIGNEE)'}
                    </span>
                    <div className="rt-person-card">
                      <div className="rt-avatar-circle">
                        {submittedByUser?.name ? submittedByUser.name.charAt(0).toUpperCase() : 'U'}
                      </div>
                      <div className="rt-person-details">
                        <span className="rt-person-name">
                          {submittedByUser?.name || 'Unassigned'}
                          {isSharedTask && (
                            <span style={{ marginLeft: '0.45rem', fontSize: '0.7rem', fontWeight: 700, background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '0.1rem 0.4rem', borderRadius: '4px', display: 'inline-flex', alignItems: 'center', gap: '0.2rem', verticalAlign: 'middle' }}>
                              <Users size={10} /> Team ({task.coAssignees?.length || 2})
                            </span>
                          )}
                        </span>
                        <span className="rt-person-sub">
                          {submittedByUser?.universityId ? `ID: ${submittedByUser.universityId}` : ''}
                          {submittedByUser?.department ? ` • ${submittedByUser.department}` : ''}
                          {isSharedTask && task.coAssignees?.length > 1 ? ` • Team: ${task.coAssignees.map((c: any) => c.name?.split(' ')[0] || c.universityId).join(', ')}` : ''}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="rt-person-col">
                    <span className="rt-col-label">TASK CREATOR</span>
                    <div className="rt-person-card creator">
                      <div className="rt-avatar-circle creator">
                        {creatorDisplayName.charAt(0).toUpperCase()}
                      </div>
                      <div className="rt-person-details">
                        <span className="rt-person-name">{creatorDisplayName}</span>
                        <span className="rt-person-sub">
                          {creatorRoleLabel}
                          {creatorUser?.department ? ` • ${creatorUser.department}` : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>

                {/* Timeline & Turnaround Section */}
                <div className="rt-card-timeline-row">
                  <div className="rt-timeline-item">
                    <span className="rt-timeline-label">SUBMITTED AT</span>
                    <span className="rt-timeline-val">{formatDateTime(task.submittedAt)}</span>
                  </div>

                  <div className="rt-timeline-item">
                    <span className="rt-timeline-label">DEADLINE</span>
                    <span className="rt-timeline-val">{formatDateTime(task.deadline)}</span>
                  </div>

                  {turnaroundBadge && (
                    <div className="rt-timeline-item delta">
                      <span className="rt-timeline-label">TIMELINESS</span>
                      {turnaroundBadge}
                    </div>
                  )}
                </div>

                {/* Deliverables & Work Files Section */}
                <div className="rt-card-deliverables-section">
                  <div className="rt-deliv-header">
                    <div className="rt-deliv-title-group">
                      <Paperclip size={14} className="rt-deliv-icon" />
                      <span className="rt-deliv-title">Submitted Deliverables & Proofs</span>
                      {task.completionAttachments && task.completionAttachments.length > 0 && (
                        <span className="rt-deliv-count">
                          {task.completionAttachments.length} {task.completionAttachments.length === 1 ? 'file' : 'files'}
                        </span>
                      )}
                    </div>
                  </div>

                  <TaskDeliverablesList fileIds={task.completionAttachments} />
                </div>

                {/* Rejection / Revision History if applicable */}
                {task.rejectionReason && (
                  <div className="rt-rejection-box">
                    <div className="rt-rejection-header">
                      <RotateCcw size={13} />
                      <span>Revision Instructions Provided to Assignee</span>
                    </div>
                    <p className="rt-rejection-text">"{task.rejectionReason}"</p>
                  </div>
                )}

                {/* Rating & Feedback Banner if approved */}
                {task.status === 'approved' && Array.isArray(task.individualRatings) && task.individualRatings.length > 0 ? (
                  <IndividualRatingsDisplay
                    ratings={task.individualRatings}
                    ratedByFallback={task.ratedBy}
                    compact
                  />
                ) : task.status === 'approved' && (task.rating || task.feedback) ? (
                  <div className="rt-rating-box">
                    <div className="rt-rating-stars">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <Star 
                          key={s} 
                          size={15} 
                          fill={s <= (task.rating || 5) ? '#eab308' : 'none'} 
                          color={s <= (task.rating || 5) ? '#eab308' : '#cbd5e1'} 
                        />
                      ))}
                      <span className="rt-rating-score">
                        {task.rating ? `${task.rating}/5 Stars` : 'Approved'}
                      </span>
                    </div>
                    {task.feedback && (
                      <p className="rt-rating-feedback">"{task.feedback}"</p>
                    )}
                  </div>
                ) : null}

                {/* Card Bottom Actions */}
                <div className="rt-card-footer">
                  <button 
                    type="button" 
                    className="rt-btn rt-btn-view"
                    onClick={() => setSelectedTaskForModal(task)}
                    title="View complete task with full discussion and details"
                  >
                    <ExternalLink size={13} />
                    <span className="rt-btn-label-full">View Full Task</span>
                    <span className="rt-btn-label-short">View Task</span>
                  </button>

                  {task.status === 'submitted_for_review' && canReviewThisTask && (
                    <div className="rt-actions-right">
                      <button 
                        type="button" 
                        className="rt-btn rt-btn-reject"
                        onClick={() => {
                          setRejectingTask(task);
                          setRejectionReason('');
                          setRejectionError(null);
                        }}
                        title="Request changes and return task to assignee"
                      >
                        <RotateCcw size={13} />
                        <span className="rt-btn-label-full">Request Changes</span>
                        <span className="rt-btn-label-short">Revise</span>
                      </button>

                      <button 
                        type="button" 
                        className="rt-btn rt-btn-approve"
                        onClick={async () => {
                          if (isStageOneForward) {
                            try {
                              setError(null);
                              const res = await api.reviewTask(task._id, 'approved');
                              if (res.success) {
                                setSuccessBanner(
                                  `Task #${task.taskId || task._id.slice(-6)} verified and forwarded to ${isCrossDeptCreator ? 'Task Creator' : 'Super Admin'} for final approval.`
                                );
                                setTimeout(() => setSuccessBanner(null), 4000);
                                window.dispatchEvent(new Event('task-review-updated'));
                                fetchCounts();
                                fetchTasks(activeTab, search, departmentFilter, page);
                              } else {
                                setError((res as any).message || 'Failed to forward task.');
                              }
                            } catch (err: any) {
                              setError(err?.message || 'Error forwarding task for final review.');
                            }
                            return;
                          }
                          setApprovingTask(task);
                          setApprovalRating(5);
                          setApprovalFeedback('');
                          const members = getRateableMembers(task);
                          setApprovalIndividualDrafts(
                            members.length > 1 ? initIndividualRatingsMap(members, 5) : {}
                          );
                          setApprovalError(null);
                        }}
                        title={
                          isStageOneForward
                            ? `Verify submission and forward to ${isCrossDeptCreator ? 'Task Creator' : 'Super Admin'} for final approval`
                            : 'Approve submission, rate work quality, and close task'
                        }
                      >
                        <CheckCircle2 size={14} />
                        <span className="rt-btn-label-full">
                          {isStageOneForward
                            ? (isCrossDeptCreator ? 'Approve & Forward' : 'Approve & Send to Super Admin')
                            : 'Approve & Rate'}
                        </span>
                        <span className="rt-btn-label-short">{isStageOneForward ? 'Forward' : 'Approve'}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Pagination Bar */}
      <PageSelector
        currentPage={page}
        totalPages={totalPages}
        onPageChange={(selectedPage) => {
          setPage(selectedPage);
          fetchTasks(activeTab, search, departmentFilter, selectedPage);
        }}
        className="rt-pagination"
      />

      {/* Quick Approval Modal Dialog */}
      {approvingTask && (() => {
        const approvingMembers = getRateableMembers(approvingTask);
        const useIndiv = approvingMembers.length > 1;
        return (
        <div className="rt-modal-overlay">
          <div className="rt-modal-card" style={useIndiv ? { maxWidth: '640px', width: '100%' } : undefined}>
            <div className="rt-modal-header approve">
              <div className="rt-modal-header-left">
                <CheckCircle2 size={20} color="#15803d" />
                <h3>{useIndiv ? 'Approve & Rate Members Individually' : 'Approve Task Submission'}</h3>
              </div>
              <button 
                type="button" 
                className="rt-modal-close" 
                onClick={() => setApprovingTask(null)}
                disabled={isSubmittingApproval}
              >
                <X size={18} />
              </button>
            </div>

            <div className="rt-modal-body">
              <div className="rt-modal-task-summary">
                <span className="rt-summary-id">#{approvingTask.taskId || approvingTask._id.slice(-6)}</span>
                <span className="rt-summary-title">{approvingTask.title}</span>
              </div>

              {approvalError && (
                <div className="rt-modal-error">
                  <AlertCircle size={15} />
                  <span>{approvalError}</span>
                </div>
              )}

              {useIndiv ? (
                <IndividualRatingsPicker
                  members={approvingMembers}
                  values={approvalIndividualDrafts}
                  onChange={setApprovalIndividualDrafts}
                  disabled={isSubmittingApproval}
                />
              ) : (
                <>
                  <div className="rt-modal-field">
                    <label className="rt-field-label">Rate Quality of Work (1 - 5 Stars):</label>
                    <div className="rt-stars-picker">
                      {[1, 2, 3, 4, 5].map((s) => (
                        <button
                          key={s}
                          type="button"
                          className={`rt-star-btn ${s <= approvalRating ? 'filled' : ''}`}
                          onClick={() => setApprovalRating(s)}
                          aria-label={`${s} star`}
                        >
                          <Star 
                            size={26} 
                            fill={s <= approvalRating ? '#eab308' : 'none'} 
                            color={s <= approvalRating ? '#eab308' : '#cbd5e1'} 
                          />
                        </button>
                      ))}
                    </div>
                    <span className="rt-rating-hint">{getRatingLabel(approvalRating)}</span>
                  </div>

                  <div className="rt-modal-field">
                    <label className="rt-field-label">
                      Commendation / Feedback Note <span className="rt-optional">(Optional)</span>:
                    </label>
                    <textarea 
                      className="rt-textarea"
                      rows={3}
                      placeholder="e.g. Excellent attention to detail and completed on schedule. Well done!"
                      value={approvalFeedback}
                      onChange={(e) => setApprovalFeedback(e.target.value)}
                      maxLength={1000}
                    />
                  </div>
                </>
              )}
            </div>

            <div className="rt-modal-footer">
              <button 
                type="button" 
                className="rt-btn-cancel" 
                onClick={() => setApprovingTask(null)}
                disabled={isSubmittingApproval}
              >
                Cancel
              </button>
              <button 
                type="button" 
                className="rt-btn-confirm-approve" 
                onClick={handleConfirmApproval}
                disabled={isSubmittingApproval}
              >
                {isSubmittingApproval ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Approving...</span>
                  </>
                ) : (
                  <>
                    <CheckCircle2 size={16} />
                    <span>Confirm Approval & Complete</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
        );
      })()}

      {/* Quick Rejection / Request Revision Modal Dialog */}
      {rejectingTask && (
        <div className="rt-modal-overlay">
          <div className="rt-modal-card">
            <div className="rt-modal-header reject">
              <div className="rt-modal-header-left">
                <RotateCcw size={20} color="#b91c1c" />
                <h3>Request Changes / Revisions</h3>
              </div>
              <button 
                type="button" 
                className="rt-modal-close" 
                onClick={() => setRejectingTask(null)}
                disabled={isSubmittingRejection}
              >
                <X size={18} />
              </button>
            </div>

            <div className="rt-modal-body">
              <div className="rt-modal-task-summary">
                <span className="rt-summary-id">#{rejectingTask.taskId || rejectingTask._id.slice(-6)}</span>
                <span className="rt-summary-title">{rejectingTask.title}</span>
              </div>

              <div className="rt-reject-notice-box">
                <AlertCircle size={15} />
                <span>
                  This task will be returned to the assignee as <strong>In Progress</strong>. Please specify clearly what corrections or deliverables are needed.
                </span>
              </div>

              {rejectionError && (
                <div className="rt-modal-error">
                  <AlertCircle size={15} />
                  <span>{rejectionError}</span>
                </div>
              )}

              <div className="rt-modal-field">
                <label className="rt-field-label">
                  Revision Requirements <span className="rt-required">*</span>:
                </label>
                <textarea 
                  className="rt-textarea"
                  rows={4}
                  placeholder="e.g. Please update the summary section in the Excel sheet and re-upload the signed approval document before resubmitting."
                  value={rejectionReason}
                  onChange={(e) => setRejectionReason(e.target.value)}
                  maxLength={1000}
                />
              </div>
            </div>

            <div className="rt-modal-footer">
              <button 
                type="button" 
                className="rt-btn-cancel" 
                onClick={() => setRejectingTask(null)}
                disabled={isSubmittingRejection}
              >
                Cancel
              </button>
              <button 
                type="button" 
                className="rt-btn-confirm-reject" 
                onClick={handleConfirmRejection}
                disabled={isSubmittingRejection}
              >
                {isSubmittingRejection ? (
                  <>
                    <Loader2 size={15} className="animate-spin" />
                    <span>Sending Back...</span>
                  </>
                ) : (
                  <>
                    <RotateCcw size={16} />
                    <span>Send Back for Revision</span>
                  </>
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Full Task Modal View */}
      {selectedTaskForModal && (
        <TaskModal
          task={selectedTaskForModal}
          currentUser={currentUser}
          onClose={() => setSelectedTaskForModal(null)}
          onRefresh={() => {
            fetchCounts();
            fetchTasks(activeTab, search, departmentFilter, page);
            setSelectedTaskForModal(null);
          }}
        />
      )}
    </div>
  );
};

export default ReviewTasksPage;
