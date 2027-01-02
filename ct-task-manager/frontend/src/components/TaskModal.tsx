import React, { useState, useEffect, useRef } from 'react';
import { Search, ChevronDown, ChevronUp, Paperclip, FileText, Star, Building2, MessageSquare, Video, Plus, Check, X, Layers, ArrowLeft, ExternalLink, Trash2, User, Users, Clock, AlignLeft, FileSpreadsheet, Image as ImageIcon, File as FileIcon, Download, Loader2, CheckCircle2, FolderUp, AlertCircle, Send, Calendar, CalendarPlus, Edit3, CheckCheck, XCircle, Info, Zap, Play, RotateCcw, PauseCircle, PlayCircle } from 'lucide-react';
import { api } from '../services/api';
import { calculateUrgency, getUrgencyColor, getUrgencyLabel } from '../utils/taskUrgency';
import { processMultipleFiles, CompressedFileResult, formatBytes, MAX_FILE_SIZE_BYTES, MAX_FILE_SIZE_MB } from '../utils/fileCompressor';
import { areDepartmentsEqual } from '../utils/normalization';
import ConfirmDeleteModal from './ConfirmDeleteModal';
import { ListRowSkeletons } from './Skeleton';
import {
  IndividualRatingsPicker,
  IndividualRatingsDisplay,
  IndividualRatingsDraftMap,
  getRateableMembers,
  initIndividualRatingsMap,
  toIndividualRatingsPayload,
} from './IndividualRatingsPicker';
import './TaskModal.css';

// Auto-compress image files to ~500KB max
const compressImage = (file: File, maxSizeKB: number = 500): Promise<File> => {
  return new Promise((resolve) => {
    if (!file.type.startsWith('image/')) { resolve(file); return; }
    if (file.size <= maxSizeKB * 1024) { resolve(file); return; }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;
        const maxDim = 1920;
        if (width > maxDim || height > maxDim) {
          const ratio = Math.min(maxDim / width, maxDim / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0, width, height);
        let quality = 0.8;
        const tryCompress = () => {
          canvas.toBlob((blob) => {
            if (!blob) { resolve(file); return; }
            if (blob.size > maxSizeKB * 1024 && quality > 0.1) {
              quality -= 0.1;
              tryCompress();
            } else {
              resolve(new File([blob], file.name, { type: 'image/jpeg', lastModified: Date.now() }));
            }
          }, 'image/jpeg', quality);
        };
        tryCompress();
      };
      img.src = e.target?.result as string;
    };
    reader.readAsDataURL(file);
  });
};

const compressFiles = async (files: File[]): Promise<File[]> => {
  return Promise.all(files.map(f => compressImage(f)));
};

// Date format helper
const formatDateTimeDDMMYYYY = (dateString?: string | Date) => {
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

const formatToLocalDateTimeInput = (dateString?: string | Date) => {
  if (!dateString) return '';
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const year = d.getFullYear();
  const month = pad(d.getMonth() + 1);
  const day = pad(d.getDate());
  const hours = pad(d.getHours());
  const minutes = pad(d.getMinutes());
  return `${year}-${month}-${day}T${hours}:${minutes}`;
};

const EMPTY_ARRAY: any[] = [];

interface AttachmentListProps {
  fileIds: string[];
  title?: string;
  hideCardWrap?: boolean;
  canDelete?: boolean;
  onDelete?: (fileId: string) => void;
  deletingFileId?: string | null;
  uploaderLabel?: string;
}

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
    case 'image': return <ImageIcon size={16} color={color} />;
    case 'video': return <Video size={16} color={color} />;
    case 'pdf': return <FileText size={16} color={color} />;
    case 'sheet': return <FileSpreadsheet size={16} color={color} />;
    case 'doc': return <FileText size={16} color={color} />;
    case 'archive': return <FolderUp size={16} color={color} />;
    default: return <FileIcon size={16} color={color} />;
  }
};

const formatFileSize = (bytes?: number) => {
  if (!bytes || bytes === 0) return '0 KB';
  const k = 1024;
  if (bytes < k * 1024) {
    return `${Math.round(bytes / k)} KB`;
  }
  return `${(bytes / (k * 1024)).toFixed(1)} MB`;
};

const AttachmentList: React.FC<AttachmentListProps> = ({ 
  fileIds, 
  title, 
  hideCardWrap = false,
  canDelete = false,
  onDelete,
  deletingFileId,
  uploaderLabel
}) => {
  const [files, setFiles] = useState<any[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const fileIdsKey = Array.isArray(fileIds) ? fileIds.join(',') : '';

  useEffect(() => {
    let isMounted = true;
    const fetchFiles = async () => {
      setLoading(true);
      try {
        const fetchedFiles = await Promise.all(
          (fileIds || []).map(async (id) => {
            try {
              const res = await api.getFileMetadata(id);
              return res.data?.file;
            } catch (e) {
              return null;
            }
          })
        );
        if (isMounted) {
          setFiles(fetchedFiles.filter(Boolean));
        }
      } catch (err) {
        console.error(err);
      } finally {
        if (isMounted) setLoading(false);
      }
    };
    if (fileIds && fileIds.length > 0) {
      fetchFiles();
    } else if (isMounted) {
      setFiles([]);
      setLoading(false);
    }
    return () => { isMounted = false; };
  }, [fileIdsKey]);

  if (!fileIds || fileIds.length === 0) return null;

  const apiUrl = import.meta.env.VITE_API_URL !== undefined ? import.meta.env.VITE_API_URL : (import.meta.env.DEV ? 'http://localhost:5000' : '');

  const content = (
    <div className="tm-file-items-list">
      {loading ? (
        <div style={{ padding: '0.25rem 0' }}>
          <ListRowSkeletons count={2} avatar={false} compact />
        </div>
      ) : files.length === 0 ? (
        <span style={{ color: '#94a3b8', fontSize: '0.82rem' }}>No file details available</span>
      ) : (
        files.map((file, i) => {
          const info = getFileInfo(file.filename);
          return (
            <div key={file._id || i} className="tm-file-item-card">
              <div className="tm-file-item-left">
                <div 
                  className="tm-file-type-icon-box"
                  style={{ backgroundColor: info.bg, borderColor: info.border, color: info.color }}
                >
                  {renderFileTypeIcon(info.type, info.color)}
                </div>
                <div className="tm-file-info-col">
                  <span className="tm-file-name" title={file.filename}>
                    {file.filename}
                  </span>
                  <div className="tm-file-meta-row">
                    <span className="tm-file-badge" style={{ color: info.color, backgroundColor: info.bg, borderColor: info.border }}>
                      {info.label}
                    </span>
                    <span className="tm-file-size">
                      {formatFileSize(file.length)}
                    </span>
                    {uploaderLabel && (
                      <span className="tm-file-uploader-tag">
                        • {uploaderLabel}
                      </span>
                    )}
                    {file.uploadDate && (
                      <span className="tm-file-upload-date">
                        • {formatDateTimeDDMMYYYY(file.uploadDate)}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div className="tm-file-actions-row">
                <a
                  href={`${apiUrl}/api/files/${file._id}`}
                  download={file.filename}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tm-file-action-btn tm-file-download-btn"
                  title="Download file directly"
                >
                  <Download size={13} />
                  <span>Download</span>
                </a>
                <a
                  href={`${apiUrl}/api/files/${file._id}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tm-file-action-btn tm-file-view-btn"
                  title="Open file in new tab"
                >
                  <ExternalLink size={13} />
                </a>
                {canDelete && onDelete && (
                  <button
                    type="button"
                    className="tm-file-action-btn tm-file-delete-btn"
                    onClick={() => onDelete(file._id)}
                    disabled={deletingFileId === file._id}
                    title="Remove this work file"
                    aria-label={`Remove ${file.filename}`}
                  >
                    {deletingFileId === file._id ? (
                      <Loader2 size={13} className="tm-spin" />
                    ) : (
                      <Trash2 size={13} />
                    )}
                  </button>
                )}
              </div>
            </div>
          );
        })
      )}
    </div>
  );

  if (hideCardWrap) {
    return content;
  }

  return (
    <div className="tm-attachments-card">
      {title && (
        <div className="tm-attachments-header">
          <Paperclip size={14} className="tm-attachments-icon" />
          <span>{title}</span>
          {files.length > 0 && (
            <span className="tm-attachments-count">{files.length}</span>
          )}
        </div>
      )}
      <div style={{ padding: '0.85rem 1rem' }}>
        {content}
      </div>
    </div>
  );
};

interface TaskModalProps {
  task: any | null;
  onClose: () => void;
  onRefresh: () => void;
  currentUser: any;
  availableAssignees?: any[];
  departments?: any[];
  onCreateSubtask?: () => void;
  onOpenChat?: (task: any) => void;
  initialEditMode?: boolean;
}

const TaskModal: React.FC<TaskModalProps> = ({ 
  task: initialTask, 
  onClose, 
  onRefresh, 
  currentUser, 
  availableAssignees = EMPTY_ARRAY, 
  departments = EMPTY_ARRAY, 
  onCreateSubtask: _onCreateSubtask, 
  onOpenChat,
  initialEditMode = false
}) => {
  const [task, setTask] = useState<any>(initialTask);
  const [parentMainTask, setParentMainTask] = useState<any>(!initialTask.isSubtask ? initialTask : null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [subtasks, setSubtasks] = useState<any[]>(initialTask.subtasks || []);
  
  // Compact Metadata Details Toggle
  const [showMoreDetails, setShowMoreDetails] = useState<boolean>(false);

  // Assignee Direct Work File Upload (<=2MB, Any format)
  const [isUploadingWorkFile, setIsUploadingWorkFile] = useState(false);
  const [workFileError, setWorkFileError] = useState('');
  const [workFileSuccess, setWorkFileSuccess] = useState('');
  const workFileInputRef = useRef<HTMLInputElement>(null);

  const handleWorkFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files || e.target.files.length === 0) return;
    const files = Array.from(e.target.files);
    setWorkFileError('');
    setWorkFileSuccess('');

    // Strict 2MB limit check per file
    const oversizedFiles = files.filter(f => f.size > MAX_FILE_SIZE_BYTES);
    if (oversizedFiles.length > 0) {
      setWorkFileError(
        `File "${oversizedFiles[0].name}" (${(oversizedFiles[0].size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_FILE_SIZE_MB}MB limit. Please select files ${MAX_FILE_SIZE_MB}MB or smaller.`
      );
      if (workFileInputRef.current) workFileInputRef.current.value = '';
      return;
    }

    try {
      setIsUploadingWorkFile(true);
      const formData = new FormData();
      files.forEach(f => formData.append('attachments', f));
      const res = await api.uploadTaskAttachments(task._id, formData);
      if (res.success) {
        const updatedAttachments = res.data?.task?.completionAttachments;
        // Smart Auto-Transition: If task was pending, automatically mark in_progress upon work upload
        if (canPerformStaffActions && task.status === 'pending') {
          try {
            await api.updateTaskStatus(task._id, 'in_progress');
            setTask((prev: any) => ({
              ...prev,
              status: 'in_progress',
              completionAttachments: updatedAttachments ?? prev.completionAttachments
            }));
            setWorkFileSuccess(`${files.length} file${files.length > 1 ? 's' : ''} uploaded! Task automatically marked In Progress.`);
          } catch (statusErr) {
            console.error('Auto status transition failed', statusErr);
            if (updatedAttachments) {
              setTask((prev: any) => ({ ...prev, completionAttachments: updatedAttachments }));
            }
            setWorkFileSuccess(`${files.length} file${files.length > 1 ? 's' : ''} sent successfully!`);
          }
        } else {
          if (updatedAttachments) {
            setTask((prev: any) => ({ ...prev, completionAttachments: updatedAttachments }));
          }
          setWorkFileSuccess(`${files.length} file${files.length > 1 ? 's' : ''} sent successfully!`);
        }
        refreshTaskData();
        setTimeout(() => setWorkFileSuccess(''), 4000);
      } else {
        setWorkFileError(res.message || 'Failed to upload files.');
      }
    } catch (err: any) {
      setWorkFileError(err.message || 'Failed to upload files.');
    } finally {
      setIsUploadingWorkFile(false);
      if (workFileInputRef.current) workFileInputRef.current.value = '';
    }
  };

  const [deletingWorkFileId, setDeletingWorkFileId] = useState<string | null>(null);

  const handleDeleteWorkFile = async (fileId: string) => {
    if (!window.confirm('Are you sure you want to delete this deliverable file?')) {
      return;
    }
    setWorkFileError('');
    setWorkFileSuccess('');
    setDeletingWorkFileId(fileId);
    try {
      const res = await api.deleteTaskAttachment(task._id, fileId);
      if (res.success) {
        setWorkFileSuccess('File removed successfully.');
        setTask((prev: any) => ({
          ...prev,
          completionAttachments: (prev.completionAttachments || []).filter(
            (id: any) => (id?._id || id?.id || id)?.toString() !== fileId
          )
        }));
        refreshTaskData();
        setTimeout(() => setWorkFileSuccess(''), 3000);
      } else {
        setWorkFileError(res.message || 'Failed to delete file.');
      }
    } catch (err: any) {
      setWorkFileError(err.message || 'Failed to delete file.');
    } finally {
      setDeletingWorkFileId(null);
    }
  };

  // Inline Assignee Comments & Work Notes
  const [taskComments, setTaskComments] = useState<any[]>(initialTask.comments || []);
  const [newCommentText, setNewCommentText] = useState('');
  const [isPostingComment, setIsPostingComment] = useState(false);
  const [commentError, setCommentError] = useState('');
  const [deletingCommentFileId, setDeletingCommentFileId] = useState<string | null>(null);

  const fetchComments = async (taskIdToFetch?: string) => {
    const tId = taskIdToFetch || task?._id;
    if (!tId) return;
    try {
      const res = await api.getTaskComments(tId);
      if (res.success && res.data) {
        setTaskComments(res.data);
      }
    } catch (err) {
      console.error('Failed to load comments in TaskModal:', err);
    }
  };

  const handleDeleteCommentAttachment = async (commentId: string, fileId: string) => {
    if (!commentId || !fileId) return;
    if (!window.confirm('Are you sure you want to delete this comment attachment?')) {
      return;
    }
    setCommentError('');
    setDeletingCommentFileId(fileId);
    try {
      const res = await api.deleteTaskCommentAttachment(task._id, commentId, fileId);
      if (res.success && Array.isArray(res.data)) {
        setTaskComments(res.data);
        refreshTaskData();
      } else {
        setCommentError(res.message || 'Failed to delete comment attachment.');
      }
    } catch (err: any) {
      setCommentError(err.message || 'Failed to delete comment attachment.');
    } finally {
      setDeletingCommentFileId(null);
    }
  };

  const [modalCommentFiles, setModalCommentFiles] = useState<CompressedFileResult[]>([]);
  const [isModalCompressing, setIsModalCompressing] = useState(false);
  const modalCommentFileInputRef = useRef<HTMLInputElement>(null);

  const handleModalCommentFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    try {
      setIsModalCompressing(true);
      const results = await processMultipleFiles(files);
      const valid = results.filter(r => r.file.size <= MAX_FILE_SIZE_BYTES);
      const oversized = results.filter(r => r.file.size > MAX_FILE_SIZE_BYTES);
      if (oversized.length > 0) {
        setCommentError(`File "${oversized[0].file.name}" (${formatBytes(oversized[0].file.size)}) exceeds the ${MAX_FILE_SIZE_MB}MB limit.`);
        oversized.forEach(o => { if (o.previewUrl) URL.revokeObjectURL(o.previewUrl); });
      } else {
        setCommentError('');
      }
      if (valid.length > 0) {
        setModalCommentFiles(prev => [...prev, ...valid]);
      }
    } catch (err) {
      console.error('Failed to compress modal comment files:', err);
    } finally {
      setIsModalCompressing(false);
      if (modalCommentFileInputRef.current) modalCommentFileInputRef.current.value = '';
    }
  };

  const handleRemoveModalCommentFile = (index: number) => {
    setModalCommentFiles(prev => {
      const target = prev[index];
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  };

  const handleAddComment = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if ((!newCommentText.trim() && modalCommentFiles.length === 0) || isPostingComment || isModalCompressing) return;

    try {
      setIsPostingComment(true);
      setCommentError('');
      const channelToSend = (currentUser?.role === 'super_admin' ? 'super_admin' : currentUser?.role === 'staff' ? 'staff' : 'general');
      const filesToSend = modalCommentFiles.map(cf => cf.file);
      const res = await api.addTaskComment(task._id, newCommentText.trim(), channelToSend, filesToSend);
      if (res.success) {
        setTaskComments(res.data || []);
        setNewCommentText('');
        setModalCommentFiles([]);
        setTask((prev: any) => ({
          ...prev,
          comments: res.data || []
        }));
        // Smart Auto-Transition: If task was pending, automatically mark in_progress upon posting work notes
        if (canPerformStaffActions && task.status === 'pending') {
          try {
            await api.updateTaskStatus(task._id, 'in_progress');
            setTask((prev: any) => ({ ...prev, status: 'in_progress' }));
            refreshTaskData();
          } catch (statusErr) {
            console.error('Auto status transition failed', statusErr);
          }
        }
        if (onRefresh) onRefresh();
      } else {
        setCommentError(res.message || 'Failed to post comment.');
      }
    } catch (err: any) {
      setCommentError(err.message || 'Failed to post comment.');
    } finally {
      setIsPostingComment(false);
    }
  };
  
  // Edit mode
  const [isEditing, setIsEditing] = useState(initialEditMode);
  const [editData, setEditData] = useState({
    title: task.title,
    description: task.description,
    deadline: new Date(task.deadline).toISOString().slice(0, 16),
    priority: task.priority || ''
  });

  // Assign / Collaborative Manage mode
  const [isAssigning, setIsAssigning] = useState(false);
  const [isAddingSubtaskModal, setIsAddingSubtaskModal] = useState(false);
  const [assignMode, setAssignMode] = useState<'replace' | 'collaborate'>('replace');
  const [assignTarget, setAssignTarget] = useState(task.delegatedTo ? (task.delegatedTo._id || task.delegatedTo.id) : (task.assignedTo ? (task.assignedTo._id || task.assignedTo.id) : ''));
  const [keptExistingIds, setKeptExistingIds] = useState<string[]>([]);
  const [selectedNewCollabIds, setSelectedNewCollabIds] = useState<string[]>([]);
  const [collaborativeAck, setCollaborativeAck] = useState(false);
  const [assignModalError, setAssignModalError] = useState('');
  const [fetchedAssignees, setFetchedAssignees] = useState<any[]>([]);
  const effectiveAssignees = availableAssignees.length > 0 ? availableAssignees : fetchedAssignees;
  
  // Custom Assign Filter State (Main Task)
  const [assignSearchQuery, setAssignSearchQuery] = useState('');
  const [assignRoleFilter, setAssignRoleFilter] = useState<'all' | 'staff' | 'department_admin'>('all');
  const [assignDeptFilter, setAssignDeptFilter] = useState<string>('all');
  const [departmentList, setDepartmentList] = useState<string[]>([]);

  // Stable keys for dependencies to avoid infinite loops from re-created array references
  const deptPropKey = Array.isArray(departments)
    ? departments.map(d => (typeof d === 'string' ? d : d?.name || '')).filter(Boolean).join(',')
    : '';
  const assigneesDeptKey = Array.isArray(effectiveAssignees)
    ? effectiveAssignees.map(a => a?.department || '').filter(Boolean).join(',')
    : '';
  const currentUserRole = currentUser?.role;

  // Self-fetch assignees if TaskModal was opened from a page that did not pass availableAssignees
  useEffect(() => {
    if ((!isAssigning && !isAddingSubtaskModal) || availableAssignees.length > 0 || fetchedAssignees.length > 0) return;
    if (!currentUser || currentUser.role === 'staff') return;
    let mounted = true;
    const loadFallbackAssignees = async () => {
      try {
        if (currentUser.role === 'super_admin' || currentUser.canCreateSuperAdminTasks) {
          const res = await api.getUsers({ limit: 1000, status: 'Active' });
          if (mounted && res.data?.users) setFetchedAssignees(res.data.users);
        } else if (currentUser.role === 'department_admin') {
          const myId = currentUser.id || currentUser._id;
          const [teamRes, deptRes] = await Promise.all([
            myId ? api.getAdminAssignments(myId).catch(() => ({ data: { assignments: [] } })) : Promise.resolve({ data: { assignments: [] } }),
            currentUser.department
              ? api.getUsers({ department: currentUser.department, role: 'staff', status: 'Active', limit: 1000 }).catch(() => ({ data: { users: [] } }))
              : Promise.resolve({ data: { users: [] } }),
          ]);
          const map = new Map<string, any>();
          [...(teamRes.data?.assignments || []).map((a: any) => a.staffId), ...(deptRes.data?.users || [])]
            .filter(Boolean)
            .forEach((u: any) => {
              const id = u._id || u.id;
              if (id && id !== myId) map.set(id, u);
            });
          if (mounted) setFetchedAssignees(Array.from(map.values()));
        }
      } catch (err) {
        console.error('Failed to load fallback assignees in TaskModal', err);
      }
    };
    loadFallbackAssignees();
    return () => { mounted = false; };
  }, [isAssigning, isAddingSubtaskModal, availableAssignees.length, fetchedAssignees.length, currentUser]);

  // Load / build department list for filtering
  useEffect(() => {
    let isMounted = true;
    const updateDeptList = async () => {
      let depts: string[] = [];
      if (departments && departments.length > 0) {
        depts = departments.map(d => typeof d === 'string' ? d : d?.name).filter(Boolean);
      } else if (currentUserRole === 'super_admin') {
        try {
          const res = await api.getDepartments();
          if (isMounted && res.success && res.data?.departments) {
            depts = res.data.departments.map((d: any) => d.name).filter(Boolean);
          }
        } catch (err) {
          console.error('Failed to load departments', err);
        }
      }
      const assigneeDepts = (effectiveAssignees || []).map(a => a?.department).filter(Boolean);
      const unique = Array.from(new Set([...depts, ...assigneeDepts])).sort((a, b) => a.localeCompare(b));
      if (isMounted) {
        setDepartmentList(prev => {
          if (prev.length === unique.length && prev.every((v, i) => v === unique[i])) {
            return prev; // Bail out to avoid triggering a component re-render
          }
          return unique;
        });
      }
    };

    updateDeptList();
    return () => { isMounted = false; };
  }, [deptPropKey, assigneesDeptKey, currentUserRole]);

  const getFilteredAssignees = (query: string, role: string, dept: string = 'all') => {
    return effectiveAssignees.filter(a => {
      // Role filter
      if (role === 'department_admin' && !a.role?.includes('admin')) return false;
      if (role === 'staff' && a.role !== 'staff') return false;
      if (role !== 'all' && role !== 'department_admin' && role !== 'staff' && a.role !== role) return false;

      // Department filter
      if ((currentUser?.role === 'super_admin' || currentUser?.canCreateSuperAdminTasks) && dept !== 'all') {
        if (!a.department || a.department.trim().toLowerCase() !== dept.trim().toLowerCase()) {
          return false;
        }
      }

      // Search query filter
      if (query) {
        const q = query.toLowerCase();
        return (a.name && a.name.toLowerCase().includes(q)) || 
               (a.role && a.role.toLowerCase().includes(q)) || 
               (a.department && a.department.toLowerCase().includes(q)) ||
               (a.universityId && a.universityId.toLowerCase().includes(q));
      }
      return true;
    });
  };

  // Review mode
  const [isRejecting, setIsRejecting] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');

  const resolveUserName = (userObj: any) => {
    if (!userObj) return '';
    if (userObj.universityId === '24051' || userObj.email === 'vc@ctuniversity.in' || userObj.name?.toLowerCase().includes('nitin')) {
      return "Vice Chancellor's Office";
    }
    return userObj.name || '';
  };

  const formatName = (userObj: any) => {
    if (!userObj) return <span style={{ color: '#94a3b8' }}>Unassigned</span>;
    const isMe = userObj._id === currentUser.id || userObj.id === currentUser.id;
    const resolved = resolveUserName(userObj);
    const name = isMe ? (resolved === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : resolved;
    const staffId = userObj.universityId || 'N/A';
    const dept = userObj.department ? ` • ${userObj.department}` : '';
    return <>{name} <span style={{ color: '#64748b', fontSize: '0.85rem' }}>(ID: {staffId}{dept})</span></>;
  };

  const formatNameString = (userObj: any) => {
    if (!userObj) return 'Unassigned';
    const isMe = userObj._id === currentUser.id || userObj.id === currentUser.id;
    const resolved = resolveUserName(userObj);
    const name = isMe ? (resolved === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : resolved;
    const staffId = userObj.universityId ? ` (ID: ${userObj.universityId})` : '';
    const dept = userObj.department ? ` • ${userObj.department}` : '';
    return `${name}${staffId}${dept}`;
  };

  // Submit Review mode
  const [isSubmittingReview, setIsSubmittingReview] = useState(false);
  const [reviewFiles, setReviewFiles] = useState<File[]>([]);
  const [fileError, setFileError] = useState('');
  const reviewFileInputRef = useRef<HTMLInputElement>(null);

  // Approval Rating mode
  const [isApproving, setIsApproving] = useState(false);
  const [reviewRating, setReviewRating] = useState<number>(5);
  const [hoverRating, setHoverRating] = useState<number>(0);
  const [reviewFeedback, setReviewFeedback] = useState<string>('');
  const [individualRatingDrafts, setIndividualRatingDrafts] = useState<IndividualRatingsDraftMap>({});

  // Inline Subtask Creation in Modal
  const [modalSubtaskTitle, setModalSubtaskTitle] = useState('');
  const [modalSubtaskDesc, setModalSubtaskDesc] = useState('');
  const [modalSubtaskDeadline, setModalSubtaskDeadline] = useState('');
  const [modalSubtaskAssignees, setModalSubtaskAssignees] = useState<string[]>([]);
  const [modalSubtaskMode, setModalSubtaskMode] = useState<'individual' | 'shared'>('individual');
  const [modalSubtaskLoading, setModalSubtaskLoading] = useState(false);
  const [modalSubtaskError, setModalSubtaskError] = useState('');
  const [modalSubtaskSuccess, setModalSubtaskSuccess] = useState('');
  const [deletingSubtaskId, setDeletingSubtaskId] = useState<string | null>(null);

  // ─── Deadline Extension States & Handlers ──────────────────
  const [isDirectExtendOpen, setIsDirectExtendOpen] = useState(false);
  const [directExtendDeadline, setDirectExtendDeadline] = useState('');
  const [directExtendReason, setDirectExtendReason] = useState('');
  const [directExtendLoading, setDirectExtendLoading] = useState(false);
  const [directExtendError, setDirectExtendError] = useState('');

  const [isRequestExtensionOpen, setIsRequestExtensionOpen] = useState(false);
  const [reqExtDeadline, setReqExtDeadline] = useState('');
  const [reqExtReason, setReqExtReason] = useState('');
  const [reqExtLoading, setReqExtLoading] = useState(false);
  const [reqExtError, setReqExtError] = useState('');

  const [isReviewExtensionOpen, setIsReviewExtensionOpen] = useState(false);
  const [reviewAction, setReviewAction] = useState<'endorse' | 'approve' | 'reject' | null>(null);
  const [reviewRemarks, setReviewRemarks] = useState('');
  const [reviewCustomDeadline, setReviewCustomDeadline] = useState('');
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState('');

  const [extensionNotice, setExtensionNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // ─── Review Grace Period / Withdraw Submission States ───
  const [isConfirmWithdrawOpen, setIsConfirmWithdrawOpen] = useState(false);
  const [isWithdrawingReview, setIsWithdrawingReview] = useState(false);
  const [withdrawError, setWithdrawError] = useState('');
  const [graceTimeRemainingMs, setGraceTimeRemainingMs] = useState<number>(0);

  // Calculate & update 2-hour grace period timer
  useEffect(() => {
    const calculateRemaining = () => {
      if (task.status !== 'submitted_for_review' || !task.submittedAt) {
        setGraceTimeRemainingMs(0);
        return;
      }
      const subTime = new Date(task.submittedAt).getTime();
      if (isNaN(subTime)) {
        setGraceTimeRemainingMs(0);
        return;
      }
      const twoHoursMs = 2 * 60 * 60 * 1000;
      const remaining = (subTime + twoHoursMs) - Date.now();
      setGraceTimeRemainingMs(Math.max(0, remaining));
    };

    calculateRemaining();
    if (task.status === 'submitted_for_review') {
      const interval = setInterval(calculateRemaining, 1000);
      return () => clearInterval(interval);
    }
  }, [task.status, task.submittedAt]);

  const formatGraceRemaining = (ms: number) => {
    if (ms <= 0) return '0s';
    const totalSecs = Math.floor(ms / 1000);
    const hrs = Math.floor(totalSecs / 3600);
    const mins = Math.floor((totalSecs % 3600) / 60);
    const secs = totalSecs % 60;
    if (hrs > 0) {
      return `${hrs}h ${mins}m ${secs}s`;
    }
    return `${mins}m ${secs}s`;
  };

  const handleWithdrawReviewSubmission = async () => {
    try {
      setIsWithdrawingReview(true);
      setWithdrawError('');
      const res = await api.withdrawReviewSubmission(task._id);
      if (res.success) {
        setIsConfirmWithdrawOpen(false);
        setWorkFileSuccess('Submission withdrawn successfully! Task is now In Progress. You can edit your documents and resubmit.');
        setTask((prev: any) => ({ ...prev, status: 'in_progress', reviewStage: 'none', currentReviewer: null }));
        refreshTaskData();
      } else {
        setWithdrawError(res.message || 'Failed to withdraw review submission.');
      }
    } catch (err: any) {
      setWithdrawError(err.message || 'Failed to withdraw review submission.');
    } finally {
      setIsWithdrawingReview(false);
    }
  };

  const addDaysToDeadline = (baseDate: Date | string, days: number) => {
    const d = new Date(baseDate);
    if (isNaN(d.getTime())) return '';
    d.setDate(d.getDate() + days);
    return formatToLocalDateTimeInput(d);
  };

  const handleOpenDirectExtend = () => {
    setDirectExtendDeadline(addDaysToDeadline(task.deadline, 3));
    setDirectExtendReason('');
    setDirectExtendError('');
    setIsDirectExtendOpen(true);
  };

  const handleSubmitDirectExtend = async () => {
    if (!directExtendDeadline) {
      setDirectExtendError('Please select a new deadline.');
      return;
    }
    const newD = new Date(directExtendDeadline);
    if (isNaN(newD.getTime())) {
      setDirectExtendError('Invalid deadline date.');
      return;
    }
    try {
      setDirectExtendLoading(true);
      setDirectExtendError('');
      const res = await api.directExtendDeadline(task._id, {
        newDeadline: directExtendDeadline,
        reason: directExtendReason.trim()
      });
      if (res.success) {
        setIsDirectExtendOpen(false);
        setExtensionNotice({ type: 'success', message: 'Task deadline updated successfully!' });
        setTimeout(() => setExtensionNotice(null), 4000);
        refreshTaskData();
      } else {
        setDirectExtendError(res.message || 'Failed to update deadline.');
      }
    } catch (err: any) {
      setDirectExtendError(err.message || 'Failed to update deadline.');
    } finally {
      setDirectExtendLoading(false);
    }
  };

  const handleOpenRequestExtension = () => {
    setReqExtDeadline(addDaysToDeadline(task.deadline, 3));
    setReqExtReason('');
    setReqExtError('');
    setIsRequestExtensionOpen(true);
  };

  const handleSubmitRequestExtension = async () => {
    if (!reqExtDeadline) {
      setReqExtError('Please choose a requested deadline date.');
      return;
    }
    if (!reqExtReason.trim()) {
      setReqExtError('Please provide a reason or justification for the extension.');
      return;
    }
    const newD = new Date(reqExtDeadline);
    if (isNaN(newD.getTime())) {
      setReqExtError('Invalid requested deadline date.');
      return;
    }
    if (newD.getTime() <= new Date(task.deadline).getTime()) {
      setReqExtError('Requested deadline must be after the current deadline.');
      return;
    }
    try {
      setReqExtLoading(true);
      setReqExtError('');
      const res = await api.requestDeadlineExtension(task._id, {
        requestedDeadline: reqExtDeadline,
        reason: reqExtReason.trim()
      });
      if (res.success) {
        setIsRequestExtensionOpen(false);
        setExtensionNotice({ type: 'success', message: 'Deadline extension requested successfully!' });
        setTimeout(() => setExtensionNotice(null), 4000);
        refreshTaskData();
      } else {
        setReqExtError(res.message || 'Failed to request extension.');
      }
    } catch (err: any) {
      setReqExtError(err.message || 'Failed to request extension.');
    } finally {
      setReqExtLoading(false);
    }
  };

  const handleOpenReviewModal = (action: 'endorse' | 'approve' | 'reject') => {
    setReviewAction(action);
    setReviewRemarks('');
    setReviewCustomDeadline(
      task.extensionRequest?.requestedDeadline
        ? formatToLocalDateTimeInput(task.extensionRequest.requestedDeadline)
        : ''
    );
    setReviewError('');
    setIsReviewExtensionOpen(true);
  };

  const handleQuickApproveExtension = async () => {
    const targetDate = task.extensionRequest?.requestedDeadline
      ? formatDateTimeDDMMYYYY(task.extensionRequest.requestedDeadline)
      : 'the requested date';
    if (!window.confirm(`Approve deadline extension to ${targetDate}?`)) {
      return;
    }
    try {
      setReviewLoading(true);
      const res = await api.reviewDeadlineExtension(task._id, {
        action: 'approve'
      });
      if (res.success) {
        setExtensionNotice({ type: 'success', message: 'Deadline extension approved!' });
        setTimeout(() => setExtensionNotice(null), 4000);
        refreshTaskData();
      } else {
        alert(res.message || 'Failed to approve extension.');
      }
    } catch (err: any) {
      alert(err.message || 'Failed to approve extension.');
    } finally {
      setReviewLoading(false);
    }
  };

  const handleSubmitReviewAction = async () => {
    if (!reviewAction) return;
    if (reviewAction === 'reject' && !reviewRemarks.trim()) {
      setReviewError('Please specify a rejection reason.');
      return;
    }
    try {
      setReviewLoading(true);
      setReviewError('');
      const res = await api.reviewDeadlineExtension(task._id, {
        action: reviewAction,
        remarks: reviewRemarks.trim(),
        approvedDeadline: reviewAction === 'approve' && reviewCustomDeadline ? reviewCustomDeadline : undefined
      });
      if (res.success) {
        setIsReviewExtensionOpen(false);
        setExtensionNotice({
          type: 'success',
          message:
            reviewAction === 'reject'
              ? 'Extension request rejected.'
              : reviewAction === 'endorse'
              ? 'Extension request endorsed and forwarded to Super Admin!'
              : 'Deadline extension approved!'
        });
        setTimeout(() => setExtensionNotice(null), 4000);
        refreshTaskData();
      } else {
        setReviewError(res.message || 'Failed to process extension review.');
      }
    } catch (err: any) {
      setReviewError(err.message || 'Failed to process extension review.');
    } finally {
      setReviewLoading(false);
    }
  };

  const refreshTaskData = async () => {
    try {
      const res = await api.getTaskById(task._id);
      if (res.success) {
        setTask(res.data.task);
        fetchComments(task._id);
      }
    } catch (err) {
      console.error("Failed to refresh task data:", err);
    }
    if (onRefresh) {
      onRefresh();
    }
  };

  // Reset local state when task changes
  useEffect(() => {
    setTask(initialTask);
    setIsEditing(initialEditMode || false);
    setIsAssigning(false);
    setAssignMode('replace');
    setKeptExistingIds([]);
    setSelectedNewCollabIds([]);
    setCollaborativeAck(false);
    setAssignModalError('');
    setIsRejecting(false);
    setRejectionReason('');
    setIsApproving(false);
    setReviewRating(5);
    setHoverRating(0);
    setReviewFeedback('');
    setIndividualRatingDrafts({});
    setIsSubmittingReview(false);
    setReviewFiles([]);
    setFileError('');
    setTaskComments(initialTask.comments || []);
    setNewCommentText('');
    setCommentError('');
    if (initialTask?._id) {
      fetchComments(initialTask._id);
    }
    setEditData({
      title: initialTask.title,
      description: initialTask.description,
      deadline: new Date(initialTask.deadline).toISOString().slice(0, 16),
      priority: initialTask.priority || ''
    });
    setAssignTarget(initialTask.delegatedTo ? initialTask.delegatedTo._id : (initialTask.assignedTo ? initialTask.assignedTo._id : ''));
    setIsAddingSubtaskModal(false);
    setModalSubtaskTitle('');
    setModalSubtaskDesc('');
    setModalSubtaskDeadline('');
    setModalSubtaskAssignees([]);
    setModalSubtaskMode('individual');
    setModalSubtaskError('');
    setModalSubtaskSuccess('');

    if (initialTask) {
      if (initialTask.subtasks && initialTask.subtasks.length > 0) {
        setSubtasks(initialTask.subtasks);
      }
      fetchSubtasks();
    }
  }, [initialTask, initialEditMode]);

  const fetchSubtasks = async () => {
    try {
      const res = await api.getSubtasks(task._id);
      setSubtasks(res.data.subtasks);
    } catch (err) {
      console.error('Failed to fetch subtasks', err);
    }
  };

  const handleModalCreateSubtask = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isTaskOverdue) {
      setModalSubtaskError('Task is overdue. Please extend the task deadline before adding subtasks.');
      return;
    }
    if (!modalSubtaskTitle.trim()) {
      setModalSubtaskError('Subtask title is required.');
      return;
    }
    if (!modalSubtaskDeadline) {
      setModalSubtaskError('Please specify a deadline.');
      return;
    }

    const parentDeadlineTime = new Date(task.deadline).getTime();
    const chosenDeadlineTime = new Date(modalSubtaskDeadline).getTime();
    if (chosenDeadlineTime > parentDeadlineTime) {
      setModalSubtaskError('Subtask deadline cannot exceed main task deadline.');
      return;
    }

    setModalSubtaskLoading(true);
    setModalSubtaskError('');
    setModalSubtaskSuccess('');

    try {
      const res = await api.createSubtask(task._id, {
        title: modalSubtaskTitle.trim(),
        description: modalSubtaskDesc.trim() || modalSubtaskTitle.trim(),
        deadline: new Date(modalSubtaskDeadline).toISOString(),
        assignedTo: modalSubtaskAssignees,
        assignmentMode: modalSubtaskMode
      });

      if (res.success) {
        setModalSubtaskSuccess(modalSubtaskMode === 'shared' ? 'Shared team subtask created successfully!' : 'Subtask(s) created successfully!');
        await fetchSubtasks();
        refreshTaskData();
        setModalSubtaskTitle('');
        setModalSubtaskDesc('');
        setModalSubtaskAssignees([]);
        setModalSubtaskMode('individual');
        setTimeout(() => {
          setIsAddingSubtaskModal(false);
          setModalSubtaskSuccess('');
        }, 1200);
      } else {
        setModalSubtaskError(res.message || 'Failed to create subtask.');
      }
    } catch (err: any) {
      setModalSubtaskError(err.message || 'Error creating subtask.');
    } finally {
      setModalSubtaskLoading(false);
    }
  };

  const handleDeleteSubtask = async (subtaskId: string, subtaskTitle: string) => {
    if (!window.confirm(`Are you sure you want to delete subtask "${subtaskTitle}"?`)) {
      return;
    }
    try {
      setDeletingSubtaskId(subtaskId);
      const res = await api.deleteTask(subtaskId);
      if (res.success) {
        await fetchSubtasks();
        refreshTaskData();
      } else {
        alert(res.message || 'Failed to delete subtask.');
      }
    } catch (err: any) {
      console.error('Failed to delete subtask:', err);
      alert(err.message || 'Error deleting subtask.');
    } finally {
      setDeletingSubtaskId(null);
    }
  };

  const currentUserId = (currentUser.id || currentUser._id)?.toString();
  const isCoAssignee = Boolean(
    task.coAssignees && task.coAssignees.some((ca: any) => (ca?._id || ca?.id || ca)?.toString() === currentUserId)
  );
  const isAssignedToMe = Boolean(
    task.assignedTo && ((task.assignedTo._id || task.assignedTo.id || task.assignedTo)?.toString() === currentUserId)
  );
  const isDelegatedToMe = Boolean(
    task.delegatedTo && ((task.delegatedTo._id || task.delegatedTo.id || task.delegatedTo)?.toString() === currentUserId)
  );
  const isAssignedStaff = currentUser.role === 'staff' && (isAssignedToMe || isDelegatedToMe || isCoAssignee);
  const isPerformerAdmin = currentUser.role === 'department_admin' && (isAssignedToMe || isDelegatedToMe || isCoAssignee);
  const isPerformerSuperAdmin = currentUser.role === 'super_admin' && (isAssignedToMe || isDelegatedToMe || isCoAssignee);
  const canPerformStaffActions = isAssignedStaff || isPerformerAdmin || isPerformerSuperAdmin;

  const isCreator = Boolean(
    (task.createdBy?._id && (task.createdBy._id === currentUser.id || task.createdBy._id === currentUser._id)) ||
    (task.createdBy?.id && (task.createdBy.id === currentUser.id || task.createdBy.id === currentUser._id)) ||
    (typeof task.createdBy === 'string' && (task.createdBy === currentUser.id || task.createdBy === currentUser._id)) ||
    (task.createdBy?.universityId && currentUser?.universityId && task.createdBy.universityId === currentUser.universityId)
  );

  const isSuperAdmin = currentUser?.role === 'super_admin';
  const isCreatorSuperAdmin = Boolean(
    task.createdBy?.role === 'super_admin' ||
    task.createdBy?.universityId === '10001' ||
    task.createdBy?.universityId === '24051' ||
    String(task.createdBy?.email || '').toLowerCase() === 'vc@ctuniversity.in'
  );
  const creatorDept = task.creatorDepartment || (task.createdBy?.role === 'department_admin' ? task.createdBy?.department : null);
  const isCrossDeptCreator = Boolean(
    !isCreatorSuperAdmin &&
    creatorDept &&
    task.department &&
    !areDepartmentsEqual(creatorDept, task.department)
  );
  const isCreatorDeptAdmin = Boolean(
    currentUser?.role === 'department_admin' &&
    currentUser?.department &&
    creatorDept &&
    areDepartmentsEqual(currentUser.department, creatorDept)
  );
  const isCreatorOwner = isCreator || isCreatorDeptAdmin;
  const isSameDepartment = Boolean(
    currentUser?.department &&
    task.department &&
    areDepartmentsEqual(currentUser.department, task.department)
  );
  const isDeptAdminForInternalTask =
    currentUser?.role === 'department_admin' &&
    !isCreatorSuperAdmin &&
    (isCreatorDeptAdmin || (!isCrossDeptCreator && task.workflowType !== 'super_admin_direct' && isSameDepartment));

  const isUnassigned =
    !task.assignedTo &&
    !task.delegatedTo &&
    (!Array.isArray(task.coAssignees) || task.coAssignees.length === 0);

  // Creator, current Dept Admin (for internal department tasks), or Super Admin can edit task details until finished
  const canEdit = (isCreator || isDeptAdminForInternalTask || isSuperAdmin) && task.status !== 'completed' && task.status !== 'approved';
  
  const isSuperAdminAssignedToDeptAdmin = Boolean(
    currentUser?.role === 'department_admin' && isCreatorSuperAdmin
  );

  const canAssign =
    !isSuperAdminAssignedToDeptAdmin &&
    (isSuperAdmin || isCreator || isCreatorDeptAdmin || isDeptAdminForInternalTask || (currentUser.role === 'department_admin' && isAssignedToMe)) &&
    task.status !== 'submitted_for_review' &&
    task.status !== 'completed' &&
    task.status !== 'approved' &&
    task.status !== 'on_hold';

  const teamAssigneeIdSet = new Set(
    effectiveAssignees
      .map((u: any) => (u?._id || u?.id)?.toString())
      .filter(Boolean)
  );
  const taskAssigneesList = [
    task.assignedTo,
    task.delegatedTo,
    ...(Array.isArray(task.coAssignees) ? task.coAssignees : []),
  ].filter(Boolean);
  const isAssignedToMyTeam = Boolean(
    currentUser?.role === 'department_admin' &&
    taskAssigneesList.some((assignee: any) => {
      const aId = (assignee?._id || assignee?.id || assignee)?.toString();
      if (aId && teamAssigneeIdSet.has(aId)) return true;
      if (
        assignee &&
        typeof assignee === 'object' &&
        assignee.role !== 'super_admin' &&
        currentUser?.department &&
        assignee.department &&
        areDepartmentsEqual(currentUser.department, assignee.department)
      ) {
        return true;
      }
      return false;
    })
  );

  const isTaskOverdue =
    task.status !== 'completed' &&
    task.status !== 'approved' &&
    task.status !== 'on_hold' &&
    task.status !== 'submitted_for_review' &&
    calculateUrgency(task) === 'OVERDUE';

  const canAddSubtask =
    (isSuperAdmin ||
      isCreator ||
      isCreatorDeptAdmin ||
      isDeptAdminForInternalTask ||
      (currentUser?.role === 'department_admin' &&
        (isAssignedToMe || isDelegatedToMe || isCoAssignee || isAssignedToMyTeam))) &&
    task.status !== 'completed' &&
    task.status !== 'approved';
  
  const canDelete = isSuperAdmin || isCreator || (isUnassigned && isCreatorDeptAdmin);
  const isOnHold = task.status === 'on_hold';
  const canHoldResume = (isCreator || isDeptAdminForInternalTask || isSuperAdmin) && task.status !== 'completed' && task.status !== 'approved';
  // Only the assigned performer can upload, add or delete deliverables, and only while task is in-progress/pending/rejected
  const canManageDeliverables = canPerformStaffActions && ['pending', 'in_progress', 'rejected'].includes(task.status);
  const isWithinGracePeriod = task.status === 'submitted_for_review' && graceTimeRemainingMs > 0;
  
  const currentPerformer = task.delegatedTo || task.assignedTo;
  const performerName = resolveUserName(currentPerformer) || currentPerformer?.name || '';
  const deliverablesSectionTitle = canPerformStaffActions 
    ? 'YOUR DELIVERABLES & WORK FILES' 
    : 'ASSIGNEE SUBMISSIONS & WORK PROOFS';

  // Deadline extension permissions
  const canDirectExtend = isSuperAdmin || isCreator || isDeptAdminForInternalTask;
  const hasPendingExtension = Boolean(
    task.extensionRequest &&
    task.extensionRequest.requestedDeadline &&
    task.extensionRequest.requestedBy &&
    (task.extensionRequest.status === 'pending' || task.extensionRequest.status === 'endorsed')
  );
  const canRequestExtension = canPerformStaffActions && !hasPendingExtension && !isOnHold && task.status !== 'completed' && task.status !== 'approved';

  const [showDeleteConfirm, setShowDeleteConfirm] = useState<boolean>(false);
  const [showHoldModal, setShowHoldModal] = useState<boolean>(false);
  const [holdReason, setHoldReason] = useState<string>('');
  const [holdSubtasks, setHoldSubtasks] = useState<boolean>(true);
  const [isHoldingTask, setIsHoldingTask] = useState<boolean>(false);
  const [holdError, setHoldError] = useState<string>('');

  const [showResumeModal, setShowResumeModal] = useState<boolean>(false);
  const [resumeDeadlineMode, setResumeDeadlineMode] = useState<'auto_shift' | 'keep' | 'manual'>('auto_shift');
  const [resumeDeadlineInput, setResumeDeadlineInput] = useState<string>('');
  const [resumeReason, setResumeReason] = useState<string>('');
  const [resumeSubtasks, setResumeSubtasks] = useState<boolean>(true);
  const [isResumingTask, setIsResumingTask] = useState<boolean>(false);
  const [resumeError, setResumeError] = useState<string>('');

  const getHoldMetrics = () => {
    const pausedAt = task.pausedAt ? new Date(task.pausedAt) : null;
    const holdMs = pausedAt && !isNaN(pausedAt.getTime()) ? Math.max(0, Date.now() - pausedAt.getTime()) : 0;
    const totalHours = Math.floor(holdMs / (1000 * 60 * 60));
    const totalDays = Math.floor(holdMs / (1000 * 60 * 60 * 24));
    const shiftDays = holdMs >= 12 * 60 * 60 * 1000 ? Math.max(1, Math.round(holdMs / (1000 * 60 * 60 * 24))) : 0;

    const oldDeadline = new Date(task.deadline);
    const autoShiftedDate = !isNaN(oldDeadline.getTime())
      ? new Date(
          shiftDays > 0
            ? new Date(oldDeadline.getTime()).setDate(oldDeadline.getDate() + shiftDays)
            : oldDeadline.getTime() + holdMs
        )
      : new Date();

    const durationLabel =
      totalDays >= 1
        ? `${totalDays} day${totalDays !== 1 ? 's' : ''}${totalHours % 24 > 0 ? `, ${totalHours % 24} hr${totalHours % 24 !== 1 ? 's' : ''}` : ''}`
        : totalHours >= 1
          ? `${totalHours} hr${totalHours !== 1 ? 's' : ''}`
          : 'Less than 1 hour';

    return {
      holdMs,
      shiftDays,
      durationLabel,
      originalInput: formatToLocalDateTimeInput(task.deadline),
      autoShiftedInput: formatToLocalDateTimeInput(autoShiftedDate)
    };
  };

  const handleOpenHoldModal = () => {
    if (!canHoldResume || loading || isOnHold) return;
    setHoldReason('');
    setHoldSubtasks(true);
    setHoldError('');
    setShowHoldModal(true);
  };

  const handleConfirmHoldTask = async () => {
    try {
      setIsHoldingTask(true);
      setHoldError('');
      const res = await api.holdTask(task._id, {
        reason: holdReason.trim() || undefined,
        holdSubtasks
      });
      if (res.success && res.data?.task) {
        setTask(res.data.task);
        fetchSubtasks();
        setShowHoldModal(false);
        refreshTaskData();
      } else {
        setHoldError(res.message || 'Failed to put task on hold.');
      }
    } catch (err: any) {
      setHoldError(err.message || 'Failed to put task on hold.');
    } finally {
      setIsHoldingTask(false);
    }
  };

  const handleOpenResumeModal = () => {
    if (!canHoldResume || loading || !isOnHold) return;
    const { shiftDays, originalInput, autoShiftedInput } = getHoldMetrics();
    const shouldAutoShift = shiftDays > 0;
    setResumeDeadlineMode(shouldAutoShift ? 'auto_shift' : 'keep');
    setResumeDeadlineInput(shouldAutoShift ? autoShiftedInput : originalInput);
    setResumeReason('');
    setResumeSubtasks(true);
    setResumeError('');
    setShowResumeModal(true);
  };

  const handleConfirmResumeTask = async () => {
    if (!resumeDeadlineInput) {
      setResumeError('Please select a deadline or choose Keep Original Deadline.');
      return;
    }
    const parsed = new Date(resumeDeadlineInput);
    if (isNaN(parsed.getTime())) {
      setResumeError('Please enter a valid deadline date and time.');
      return;
    }
    try {
      setIsResumingTask(true);
      setResumeError('');
      const { originalInput } = getHoldMetrics();
      const deadlineChanged = resumeDeadlineInput !== originalInput;
      const res = await api.resumeTask(task._id, {
        newDeadline: deadlineChanged ? parsed.toISOString() : undefined,
        reason: resumeReason.trim() || undefined,
        resumeSubtasks
      });
      if (res.success && res.data?.task) {
        setTask(res.data.task);
        fetchSubtasks();
        setShowResumeModal(false);
        refreshTaskData();
      } else {
        setResumeError(res.message || 'Failed to resume task.');
      }
    } catch (err: any) {
      setResumeError(err.message || 'Failed to resume task.');
    } finally {
      setIsResumingTask(false);
    }
  };

  const handleDeleteTaskModal = () => {
    if (!canDelete || loading) return;
    setShowDeleteConfirm(true);
  };

  const handleConfirmDeleteModal = async () => {
    try {
      setLoading(true);
      await api.deleteTask(task._id);
      setShowDeleteConfirm(false);
      onClose();
      onRefresh();
    } catch (err: any) {
      console.error('Failed to delete task', err);
      alert(`Error deleting task: ${err.message || 'Unknown error'}`);
    } finally {
      setLoading(false);
    }
  };

  const parentRef =
    task.isSubtask
      ? (parentMainTask && String(parentMainTask._id) === String(task.parentTaskId?._id || task.parentTaskId)
          ? parentMainTask
          : (task.parentTaskId && typeof task.parentTaskId === 'object' ? task.parentTaskId : null))
      : null;
  const parentCreatorId = (parentRef?.createdBy?._id || parentRef?.createdBy?.id || (typeof parentRef?.createdBy === 'string' ? parentRef.createdBy : '')).toString();
  const parentCreatorDept = parentRef?.creatorDepartment || (parentRef?.createdBy?.role === 'department_admin' ? parentRef?.createdBy?.department : null);
  const isParentOwner = Boolean(
    task.isSubtask &&
    parentRef &&
    (
      (parentCreatorId && currentUserId && parentCreatorId === currentUserId) ||
      (parentRef?.createdBy?.universityId && currentUser?.universityId && parentRef.createdBy.universityId === currentUser.universityId) ||
      (currentUser?.role === 'department_admin' && currentUser?.department && parentCreatorDept && areDepartmentsEqual(currentUser.department, parentCreatorDept))
    )
  );

  const canRateOnApproval =
    currentUser.role === 'super_admin' ||
    (currentUser.role === 'department_admin' && (isCreatorOwner || isDeptAdminForInternalTask || isParentOwner));

  const reviewerIdStr = (task.currentReviewer?._id || task.currentReviewer?.id || (typeof task.currentReviewer === 'string' ? task.currentReviewer : '')).toString();
  const isAssignedReviewer = Boolean(!reviewerIdStr || reviewerIdStr === (currentUser.id || currentUser._id || '').toString());
  const isStageOneForward = Boolean(
    currentUser.role === 'department_admin' &&
    !isCreatorOwner &&
    !isParentOwner &&
    ((isCreatorSuperAdmin && task.delegatedTo) || (isCrossDeptCreator && task.delegatedTo))
  );

  const canReview =
    task.status === 'submitted_for_review' && (
      currentUser.role === 'super_admin' ||
      (currentUser.role === 'department_admin' && (
        isParentOwner
          ? true
          : isCrossDeptCreator
          ? (task.delegatedTo && !isCreatorOwner && task.reviewStage === 'department_admin'
              ? (isAssignedReviewer || isSameDepartment)
              : isCreatorOwner)
          : task.reviewStage === 'super_admin'
          ? Boolean((currentUser.canCreateSuperAdminTasks && isCreator) || isCreatorDeptAdmin)
          : (task.reviewStage === 'department_admin' && (isAssignedReviewer || isCreatorOwner || isSameDepartment))
      ))
    );

  const rateableMembers = getRateableMembers(task);
  const useIndividualRatings = rateableMembers.length > 1;

  const handleUpdate = async () => {
    try {
      setLoading(true);
      setError('');
      await api.updateTask(task._id, {
        title: editData.title,
        description: editData.description,
        deadline: editData.deadline,
        priority: editData.priority || 'auto'
      });
      setIsEditing(false);
      refreshTaskData();
    } catch (err: any) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const getCurrentTaskMembers = (t: any = task) => {
    const map = new Map<string, any>();
    const pushMember = (obj: any, tag?: string) => {
      if (!obj) return;
      const id = (obj._id || obj.id || obj)?.toString();
      if (!id) return;
      if (!map.has(id)) {
        const userObj = typeof obj === 'object' ? obj : effectiveAssignees.find(a => (a._id || a.id) === id) || { _id: id, name: 'Assigned User' };
        map.set(id, { ...userObj, _id: id, _roleHint: tag });
      }
    };
    if (Array.isArray(t?.coAssignees) && t.coAssignees.length > 0) {
      t.coAssignees.forEach((ca: any) => pushMember(ca));
    }
    if (t?.delegatedTo) pushMember(t.delegatedTo, 'Delegated');
    if (t?.assignedTo && (!t?.delegatedTo || t?.assignmentMode === 'shared' || map.size > 0)) {
      pushMember(t.assignedTo, t?.delegatedTo ? 'Lead' : undefined);
    }
    return Array.from(map.values());
  };

  const openAssignModal = (initialMode: 'replace' | 'collaborate' = 'replace') => {
    const members = getCurrentTaskMembers(task);
    const memberIds = members.map((m) => m._id);
    setKeptExistingIds(memberIds);
    setSelectedNewCollabIds([]);
    setCollaborativeAck(false);
    setAssignModalError('');
    setAssignSearchQuery('');
    setAssignDeptFilter('all');
    setAssignRoleFilter('all');
    setAssignTarget(
      task.delegatedTo
        ? (task.delegatedTo._id || task.delegatedTo.id)
        : (task.assignedTo ? (task.assignedTo._id || task.assignedTo.id) : '')
    );
    setAssignMode(memberIds.length === 0 ? 'replace' : initialMode);
    setIsAssigning(true);
  };

  const handleAssign = async () => {
    setAssignModalError('');
    const currentMembers = getCurrentTaskMembers(task);
    const currentMemberIds = currentMembers.map((m) => m._id);

    if (assignMode === 'replace') {
      if (!assignTarget) {
        setAssignModalError('Please select a user to assign this task to.');
        return;
      }
      if (currentMemberIds.length === 1 && currentMemberIds[0] === assignTarget) {
        setAssignModalError('This user is already the sole assignee on this task.');
        return;
      }
      try {
        setLoading(true);
        setError('');
        await api.assignTask(task._id, assignTarget, 'individual', { action: 'replace' });
        setIsAssigning(false);
        refreshTaskData();
      } catch (err: any) {
        setAssignModalError(err.message || 'Failed to update assignee.');
      } finally {
        setLoading(false);
      }
      return;
    }

    // Collaborative / team update mode
    const finalTeamIds = Array.from(new Set([...keptExistingIds, ...selectedNewCollabIds]));
    const addedIds = selectedNewCollabIds.filter((id) => !currentMemberIds.includes(id));
    const removedIds = currentMemberIds.filter((id) => !finalTeamIds.includes(id));

    if (finalTeamIds.length === 0) {
      setAssignModalError('Please keep or select at least one user for this task.');
      return;
    }
    if (addedIds.length === 0 && removedIds.length === 0) {
      setAssignModalError('Select at least one new collaborator to add, or remove an existing member.');
      return;
    }
    const needsAck = addedIds.length > 0 && finalTeamIds.length > 1;
    if (needsAck && !collaborativeAck) {
      setAssignModalError('Please check the confirmation box acknowledging that this task will be collaborative and any member can submit it.');
      return;
    }

    try {
      setLoading(true);
      setError('');
      if (removedIds.length === 0 && addedIds.length > 0) {
        await api.assignTask(task._id, addedIds, 'shared', {
          action: 'add_collaborative',
          collaborativeAcknowledged: collaborativeAck,
        });
      } else {
        await api.assignTask(task._id, finalTeamIds, finalTeamIds.length > 1 ? 'shared' : 'individual', {
          action: 'update_collaborators',
          collaborativeAcknowledged: needsAck ? collaborativeAck : undefined,
        });
      }
      setIsAssigning(false);
      refreshTaskData();
    } catch (err: any) {
      setAssignModalError(err.message || 'Failed to update collaborative assignees.');
    } finally {
      setLoading(false);
    }
  };

  const handleStatusChange = async (status: string) => {
    try {
      setLoading(true);
      setError('');
      await api.updateTaskStatus(task._id, status);
      refreshTaskData();
    } catch (err: any) {
      setError(err.message);
      alert(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitReview = async () => {
    try {
      setLoading(true);
      setError('');

      if (task.requiredCompletionExtensions && task.requiredCompletionExtensions.length > 0) {
        const existingAttachmentsCount = task.completionAttachments?.length || 0;
        if (reviewFiles.length === 0 && existingAttachmentsCount === 0) {
          setFileError(`Please upload required documents. Formats allowed: ${task.requiredCompletionExtensions.join(', ')}`);
          setLoading(false);
          return;
        }

        const invalidFiles = reviewFiles.filter(f => {
          const parts = f.name.split('.');
          if (parts.length < 2) return true;
          const ext = '.' + parts.pop()?.toLowerCase();
          return !task.requiredCompletionExtensions.includes(ext);
        });

        if (invalidFiles.length > 0) {
          setFileError(`Invalid file format: ${invalidFiles.map(f=>f.name).join(', ')}. Allowed: ${task.requiredCompletionExtensions.join(', ')}`);
          setLoading(false);
          return;
        }
      }

      const oversized = reviewFiles.filter(f => f.size > MAX_FILE_SIZE_BYTES);
      if (oversized.length > 0) {
        setFileError(`File "${oversized[0].name}" exceeds the ${MAX_FILE_SIZE_MB}MB limit. Please select files ${MAX_FILE_SIZE_MB}MB or smaller.`);
        setLoading(false);
        return;
      }

      let formData: FormData | undefined = undefined;
      if (reviewFiles.length > 0) {
        formData = new FormData();
        reviewFiles.forEach(f => formData!.append('attachments', f));
      }
      await api.submitTaskForReview(task._id, formData);
      setIsSubmittingReview(false);
      setReviewFiles([]);
      refreshTaskData();
    } catch (err: any) {
      setError(err.message);
      alert(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitTaskClick = () => {
    // Submit directly when deliverables are already uploaded; only prompt if none are attached yet
    if (task.completionAttachments && task.completionAttachments.length > 0) {
      handleSubmitReview();
    } else {
      setIsSubmittingReview(true);
    }
  };

  const handleReviewAction = async (decision: 'approved' | 'rejected') => {
    try {
      setLoading(true);
      setError('');
      if (decision === 'rejected' && !rejectionReason.trim()) {
        setError('Rejection reason is required.');
        setLoading(false);
        return;
      }
      await api.reviewTask(
        task._id,
        decision,
        decision === 'rejected' ? rejectionReason : undefined,
        decision === 'approved' && !useIndividualRatings && reviewRating ? reviewRating : undefined,
        decision === 'approved' && !useIndividualRatings && reviewFeedback ? reviewFeedback : undefined,
        decision === 'approved' && useIndividualRatings
          ? toIndividualRatingsPayload(rateableMembers, individualRatingDrafts)
          : undefined
      );
      setIsRejecting(false);
      setIsApproving(false);
      refreshTaskData();
    } catch (err: any) {
      setError(err.message);
      alert(`Error: ${err.message}`);
    } finally {
      setLoading(false);
    }
  };

  const urgency = calculateUrgency(task);

  const getStatusColor = (status: string) => {
    switch(status) {
      case 'pending': return { bg: '#fef3c7', color: '#92400e', text: 'PENDING' };
      case 'in_progress': return { bg: '#dbeafe', color: '#1e40af', text: 'IN PROGRESS' };
      case 'completed': return { bg: '#d1fae5', color: '#065f46', text: 'COMPLETED' };
      case 'submitted_for_review': return { bg: '#e0e7ff', color: '#3730a3', text: 'SUBMITTED FOR REVIEW' };
      case 'approved': return { bg: '#d1fae5', color: '#065f46', text: 'APPROVED' };
      case 'rejected': return { bg: '#fee2e2', color: '#991b1b', text: 'REJECTED' };
      case 'on_hold': return { bg: '#ccfbf1', color: '#0f766e', text: 'ON HOLD' };
      default: return { bg: '#f1f5f9', color: '#475569', text: status.replace(/_/g, ' ').toUpperCase() };
    }
  };

  const statusStyle = getStatusColor(task.status);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" style={{ maxWidth: '720px', width: '100%', maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <button className="modal-close" onClick={onClose}>&times;</button>
        
        {error && <div className="error-message" style={{ marginBottom: '1rem' }}>{error}</div>}

        {!isEditing ? (
          <>
            {parentMainTask && task.isSubtask && (
              <button
                type="button"
                onClick={() => setTask(parentMainTask)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: '0.4rem',
                  backgroundColor: '#ede9fe',
                  color: '#6d28d9',
                  border: '1px solid #ddd6fe',
                  padding: '0.35rem 0.75rem',
                  borderRadius: '6px',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  marginBottom: '0.85rem'
                }}
              >
                <ArrowLeft size={14} /> Back to Main Task #{parentMainTask.taskId} Deck
              </button>
            )}
            <div className="tm-top-header-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '0.75rem', paddingRight: '2.75rem', flexWrap: 'wrap', gap: '0.5rem' }}>
              <div style={{ flex: 1, minWidth: '240px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', marginBottom: '0.45rem', flexWrap: 'wrap' }}>
                  <span className="tm-task-id-tag">#{task.taskId}</span>
                  
                  {/* Priority / Urgency Badge */}
                  <span style={{ 
                    background: getUrgencyColor(urgency) + '20', 
                    color: getUrgencyColor(urgency), 
                    border: `1px solid ${getUrgencyColor(urgency)}40`, 
                    padding: '0.18rem 0.55rem', 
                    borderRadius: '6px', 
                    fontSize: '0.72rem',
                    textTransform: 'uppercase',
                    fontWeight: 700,
                    letterSpacing: '0.04em',
                    whiteSpace: 'nowrap'
                  }}>
                    {getUrgencyLabel(urgency)}
                  </span>

                  {/* Status Badge in Header */}
                  <span style={{ 
                    display: 'inline-flex', 
                    alignItems: 'center',
                    padding: '0.18rem 0.6rem', 
                    borderRadius: '6px', 
                    fontSize: '0.72rem', 
                    fontWeight: 700, 
                    backgroundColor: statusStyle.bg, 
                    color: statusStyle.color,
                    letterSpacing: '0.04em',
                    textTransform: 'uppercase'
                  }}>
                    {statusStyle.text}
                  </span>

                  {/* WhatsApp-style Edited Badge with SVG icon */}
                  {task.isEdited && (
                    <span 
                      style={{ 
                        fontSize: '0.72rem', 
                        backgroundColor: '#f8fafc', 
                        color: '#475569', 
                        border: '1px solid #cbd5e1', 
                        padding: '0.18rem 0.55rem', 
                        borderRadius: '6px', 
                        fontWeight: 600, 
                        display: 'inline-flex', 
                        alignItems: 'center', 
                        gap: '0.3rem' 
                      }}
                      title={task.editedAt ? `Edited on ${formatDateTimeDDMMYYYY(task.editedAt)}` : 'Task details were edited by creator'}
                    >
                      <Edit3 size={12} color="#64748b" />
                      <span>Edited</span>
                    </span>
                  )}

                  {task.isSubtask && <span style={{ fontSize: '0.72rem', backgroundColor: '#e2e8f0', color: '#475569', padding: '0.18rem 0.55rem', borderRadius: '6px', fontWeight: 600 }}>SUBTASK</span>}
                  {(task.assignmentMode === 'shared' || (task.coAssignees && task.coAssignees.length > 1)) && (
                    <span style={{ fontSize: '0.72rem', backgroundColor: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '0.18rem 0.55rem', borderRadius: '6px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                      <Users size={13} /> Team Task ({task.coAssignees?.length || 2} Members)
                    </span>
                  )}
                  {subtasks.length > 0 && (
                    <span className="tm-deck-badge-pill" title={`Assembled Card Deck with ${subtasks.length} subtasks`}>
                      <Layers size={12} /> Card Deck ({subtasks.length} Subtasks)
                    </span>
                  )}
                </div>

                <h2 style={{ margin: '0.15rem 0 0 0', fontSize: '1.35rem', fontWeight: 700, color: '#0f172a', lineHeight: '1.35' }}>
                  {task.title}
                </h2>
              </div>
              <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {canEdit && (
                  <button
                    type="button"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      backgroundColor: '#2563eb',
                      color: '#ffffff',
                      border: 'none',
                      padding: '0.45rem 0.85rem',
                      borderRadius: '8px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      boxShadow: '0 2px 4px rgba(37, 99, 235, 0.25)',
                      transition: 'all 0.15s ease'
                    }}
                    onClick={() => setIsEditing(true)}
                    title="Edit Task Details"
                  >
                    <Edit3 size={14} />
                    <span>Edit Task</span>
                  </button>
                )}
                {onOpenChat && (
                  <button
                    type="button"
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: '0.4rem',
                      backgroundColor: '#021c3b',
                      color: '#ffffff',
                      border: 'none',
                      padding: '0.45rem 0.85rem',
                      borderRadius: '8px',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      boxShadow: '0 2px 4px rgba(2, 28, 59, 0.2)'
                    }}
                    onClick={() => onOpenChat(task)}
                    title="Open Task Discussion Thread"
                  >
                    <MessageSquare size={14} />
                    <span>Chat / Discussion</span>
                    {((taskComments && taskComments.length > 0) || (task.comments && task.comments.length > 0)) && (
                      <span style={{ backgroundColor: '#0284c7', padding: '0.05rem 0.4rem', borderRadius: '10px', fontSize: '0.7rem' }}>
                        {taskComments && taskComments.length > 0 ? taskComments.length : task.comments.length}
                      </span>
                    )}
                  </button>
                )}
                {canHoldResume && (
                  isOnHold ? (
                    <button
                      type="button"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.4rem",
                        backgroundColor: "#14b8a6",
                        color: "#ffffff",
                        border: "none",
                        padding: "0.45rem 0.85rem",
                        borderRadius: "8px",
                        fontSize: "0.82rem",
                        fontWeight: 600,
                        cursor: "pointer",
                        boxShadow: "0 2px 4px rgba(20, 184, 166, 0.25)",
                        transition: "all 0.15s ease"
                      }}
                      onClick={handleOpenResumeModal}
                      title="Resume task and re-enable reminder mails"
                      disabled={loading || isResumingTask}
                    >
                      <PlayCircle size={14} />
                      <span>Resume Task</span>
                    </button>
                  ) : (
                    <button
                      type="button"
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "0.4rem",
                        backgroundColor: "#f0fdfa",
                        color: "#0f766e",
                        border: "1px solid #99f6e4",
                        padding: "0.45rem 0.85rem",
                        borderRadius: "8px",
                        fontSize: "0.82rem",
                        fontWeight: 600,
                        cursor: "pointer",
                        boxShadow: "0 1px 2px rgba(13, 148, 136, 0.08)",
                        transition: "all 0.15s ease"
                      }}
                      onClick={handleOpenHoldModal}
                      title="Put task On Hold and pause reminder mails"
                      disabled={loading || isHoldingTask}
                    >
                      <PauseCircle size={14} />
                      <span>Put on Hold</span>
                    </button>
                  )
                )}
                {canDelete && (
                  <button
                    type="button"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.4rem",
                      backgroundColor: "#fef2f2",
                      color: "#b91c1c",
                      border: "1px solid #fecaca",
                      padding: "0.45rem 0.85rem",
                      borderRadius: "8px",
                      fontSize: "0.82rem",
                      fontWeight: 600,
                      cursor: "pointer",
                      boxShadow: "0 1px 2px rgba(185, 28, 28, 0.08)",
                      transition: "all 0.15s ease"
                    }}
                    onClick={handleDeleteTaskModal}
                    title="Delete this task (Creator or Super Admin)"
                    disabled={loading}
                  >
                    <Trash2 size={14} />
                    <span>Delete Task</span>
                  </button>
                )}
              </div>
            </div>

            {task.isSubtask && task.parentTaskId && (
              <div style={{ fontSize: '0.85rem', color: '#64748b', marginBottom: '1rem', display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
                <span style={{ fontWeight: 600 }}>Subtask of:</span> #{task.parentTaskId.taskId} - {task.parentTaskId.title}
              </div>
            )}

            {isOnHold && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: '0.75rem',
                  backgroundColor: '#f2fcfb',
                  border: '1px solid #99f6e4',
                  borderLeft: '4px solid #2dd4bf',
                  borderRadius: '10px',
                  padding: '0.9rem 1rem',
                  marginBottom: '1rem'
                }}
              >
                <PauseCircle size={20} color="#0d9488" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div style={{ flex: 1 }}>
                  <div style={{ fontWeight: 700, color: '#0f766e', fontSize: '0.92rem' }}>
                    Task is currently On Hold
                  </div>
                  <div style={{ fontSize: '0.82rem', color: '#115e59', marginTop: '0.2rem', lineHeight: 1.45 }}>
                    Automated 3-day and daily overdue reminder mails for this task are paused until it is resumed.
                    {task.previousStatus && (
                      <> Previous status: <strong>{task.previousStatus.replace(/_/g, ' ').toUpperCase()}</strong>.</>
                    )}
                    {task.pausedAt && (
                      <> Held since {formatDateTimeDDMMYYYY(task.pausedAt)}{task.pausedBy?.name ? ` by ${task.pausedBy.name}` : ''}.</>
                    )}
                  </div>
                  {task.pauseReason && (
                    <div style={{ fontSize: '0.82rem', color: '#0f766e', marginTop: '0.35rem', fontWeight: 500 }}>
                      <strong>Reason:</strong> {task.pauseReason}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* Unmissable Hero Banner for Assignee when task is Pending */}
            {canPerformStaffActions && task.status === 'pending' && (
              <div className="tm-pending-hero-banner">
                <div className="tm-pending-hero-left">
                  <div className="tm-pending-hero-pulse-icon">
                    <Play size={18} fill="#2563eb" color="#2563eb" />
                  </div>
                  <div className="tm-pending-hero-text">
                    <span className="tm-pending-hero-title">This task is awaiting your action</span>
                    <span className="tm-pending-hero-desc">Click "Start Task" to mark it in progress and notify the assigner.</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="tm-pending-hero-cta"
                  onClick={() => handleStatusChange('in_progress')}
                  disabled={loading}
                >
                  <Play size={15} fill="currentColor" />
                  <span>Start Task Now</span>
                </button>
              </div>
            )}

            {/* Unmissable Hero Banner for Assignee when task is Rejected */}
            {canPerformStaffActions && task.status === 'rejected' && (
              <div className="tm-pending-hero-banner rejected">
                <div className="tm-pending-hero-left">
                  <div className="tm-pending-hero-pulse-icon rejected">
                    <RotateCcw size={18} color="#dc2626" />
                  </div>
                  <div className="tm-pending-hero-text">
                    <span className="tm-pending-hero-title" style={{ color: '#991b1b' }}>Changes were requested on this task</span>
                    <span className="tm-pending-hero-desc">Review the feedback below and click "Start Again" to resume work.</span>
                  </div>
                </div>
                <button
                  type="button"
                  className="tm-pending-hero-cta rejected"
                  onClick={() => handleStatusChange('in_progress')}
                  disabled={loading}
                >
                  <RotateCcw size={15} />
                  <span>Start Again</span>
                </button>
              </div>
            )}
            
            {/* Task Description Section */}
            <div className="tm-desc-container">
              <div className="tm-desc-header">
                <AlignLeft size={14} className="tm-desc-icon" />
                <span>TASK DESCRIPTION</span>
              </div>
              <div className="tm-desc-body">
                {task.description ? task.description : <span style={{ color: '#94a3b8', fontStyle: 'italic' }}>No additional description provided.</span>}
              </div>
            </div>

            {task.attachments && task.attachments.length > 0 && (
                <AttachmentList fileIds={task.attachments} title="Initial Attachments" />
            )}

            {task.rejectionReason && (
              <div style={{ backgroundColor: '#fee2e2', color: '#991b1b', padding: '1rem', borderRadius: '8px', margin: '1rem 0', borderLeft: '4px solid #ef4444' }}>
                <strong>Rejection Reason:</strong> {task.rejectionReason}
              </div>
            )}

            {/* Feedback / Alert Notice for Extension Actions */}
            {extensionNotice && (
              <div className={`tm-ext-feedback-notice ${extensionNotice.type}`}>
                <CheckCircle2 size={16} />
                <span>{extensionNotice.message}</span>
              </div>
            )}

            {/* Deadline Extension Review Banner (Visible when an extension is pending) */}
            {hasPendingExtension && task.extensionRequest && (
              <div className="tm-ext-banner">
                <div className="tm-ext-banner-header">
                  <div className="tm-ext-banner-title">
                    <div className="tm-ext-banner-icon-box">
                      <Clock size={15} />
                    </div>
                    <span className="tm-ext-banner-title-text">Deadline Extension Request</span>
                    <span className={`tm-ext-status-badge ${task.extensionRequest.status}`}>
                      <span className="tm-ext-dot"></span>
                      {task.extensionRequest.status === 'endorsed' ? 'Endorsed by HOD' : 'Pending Review'}
                    </span>
                  </div>
                  <div className="tm-ext-banner-stage">
                    <span className="tm-ext-stage-lbl">Review Stage:</span>{' '}
                    <strong>{task.extensionRequest.stage === 'super_admin' ? 'Super Admin Approval' : 'Department Admin Review'}</strong>
                  </div>
                </div>

                <div className="tm-ext-banner-body">
                  <div className="tm-ext-banner-grid">
                    <div className="tm-ext-grid-item">
                      <span className="tm-ext-label">Requested By</span>
                      <span className="tm-ext-val">{formatName(task.extensionRequest.requestedBy) || 'Assignee'}</span>
                    </div>
                    <div className="tm-ext-grid-item">
                      <span className="tm-ext-label">Current Deadline</span>
                      <span className="tm-ext-val">{formatDateTimeDDMMYYYY(task.deadline)}</span>
                    </div>
                    <div className="tm-ext-grid-item">
                      <span className="tm-ext-label">Proposed Deadline</span>
                      <span className="tm-ext-val tm-ext-val-highlight">
                        {formatDateTimeDDMMYYYY(task.extensionRequest.requestedDeadline)}
                      </span>
                    </div>
                    {task.extensionRequest.createdAt && (
                      <div className="tm-ext-grid-item">
                        <span className="tm-ext-label">Requested On</span>
                        <span className="tm-ext-val">{formatDateTimeDDMMYYYY(task.extensionRequest.createdAt)}</span>
                      </div>
                    )}
                  </div>

                  <div className="tm-ext-reason-box">
                    <div className="tm-ext-reason-heading">Assignee Justification</div>
                    <div className="tm-ext-reason-content">"{task.extensionRequest.reason}"</div>
                  </div>

                  {task.extensionRequest.deptAdminRemarks && (
                    <div className="tm-ext-endorsement-box">
                      <div className="tm-ext-endorsement-heading">
                        Dept Admin Endorsement ({formatName(task.extensionRequest.deptAdminActionBy)}):
                      </div>
                      <div className="tm-ext-endorsement-content">"{task.extensionRequest.deptAdminRemarks}"</div>
                    </div>
                  )}
                </div>

                {/* Actions for Dept Admin */}
                {currentUser?.role === 'department_admin' && (
                  isCreator ||
                  (task.assignedTo?._id || task.assignedTo) === (currentUser?._id || currentUser?.id) ||
                  (task.delegatedTo?._id || task.delegatedTo) === (currentUser?._id || currentUser?.id) ||
                  Boolean(currentUser?.department && (
                    (task.department && areDepartmentsEqual(task.department, currentUser.department)) ||
                    (task.assignedTo?.department && areDepartmentsEqual(task.assignedTo.department, currentUser.department)) ||
                    (task.extensionRequest?.requestedBy?.department && areDepartmentsEqual(task.extensionRequest.requestedBy.department, currentUser.department))
                  ))
                ) && task.extensionRequest.stage === 'department_admin' && (
                  <div className="tm-ext-banner-actions">
                    {isCreatorSuperAdmin ? (
                      <button 
                        type="button" 
                        className="tm-ext-btn tm-ext-btn-endorse"
                        onClick={() => handleOpenReviewModal('endorse')}
                        disabled={reviewLoading}
                      >
                        <CheckCheck size={14} /> Endorse to Super Admin
                      </button>
                    ) : (
                      <button 
                        type="button" 
                        className="tm-ext-btn tm-ext-btn-approve"
                        onClick={() => handleOpenReviewModal('approve')}
                        disabled={reviewLoading}
                      >
                        <Check size={14} /> Approve Extension
                      </button>
                    )}
                    <button 
                      type="button" 
                      className="tm-ext-btn tm-ext-btn-reject"
                      onClick={() => handleOpenReviewModal('reject')}
                      disabled={reviewLoading}
                    >
                      <X size={14} /> Reject Request
                    </button>
                  </div>
                )}

                {/* Actions for Super Admin */}
                {currentUser?.role === 'super_admin' && (
                  <div className="tm-ext-banner-actions">
                    <button 
                      type="button" 
                      className="tm-ext-btn tm-ext-btn-approve"
                      onClick={handleQuickApproveExtension}
                      disabled={reviewLoading}
                      title="Approve requested deadline"
                    >
                      <Check size={14} /> {task.extensionRequest.requestedDeadline ? `Approve Proposed (${formatDateTimeDDMMYYYY(task.extensionRequest.requestedDeadline)})` : 'Approve Request'}
                    </button>
                    <button 
                      type="button" 
                      className="tm-ext-btn tm-ext-btn-custom"
                      onClick={() => handleOpenReviewModal('approve')}
                      disabled={reviewLoading}
                      title="Approve with a different custom date"
                    >
                      <Edit3 size={14} /> Approve Custom Date
                    </button>
                    <button 
                      type="button" 
                      className="tm-ext-btn tm-ext-btn-reject"
                      onClick={() => handleOpenReviewModal('reject')}
                      disabled={reviewLoading}
                    >
                      <X size={14} /> Reject Request
                    </button>
                  </div>
                )}

                {/* Info for Assignee */}
                {canPerformStaffActions && !['super_admin', 'department_admin'].includes(currentUser?.role) && (
                  <div className="tm-ext-waiting-note">
                    <Clock size={13} /> Your deadline extension request is currently under review by {task.extensionRequest.stage === 'super_admin' ? 'Super Admin' : 'Department Admin'}.
                  </div>
                )}
              </div>
            )}

            {/* Prominent Red Warning Banner for Unassigned Tasks */}
            {isUnassigned && (
              <div
                style={{
                  backgroundColor: '#fef2f2',
                  border: '1px solid #fecaca',
                  borderLeft: '4px solid #dc2626',
                  borderRadius: '10px',
                  padding: '0.85rem 1rem',
                  marginBottom: '0.9rem',
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: '0.75rem',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.6rem', flex: '1 1 260px' }}>
                  <span className="tc-unassigned-dot" style={{ marginTop: '0.35rem' }} aria-hidden="true" />
                  <div>
                    <div style={{ fontWeight: 700, fontSize: '0.88rem', color: '#991b1b' }}>
                      Unassigned Task — Action Required
                    </div>
                    <div style={{ fontSize: '0.78rem', color: '#7f1d1d', marginTop: '0.15rem', lineHeight: 1.4 }}>
                      This task has no assignee yet. Please assign it to someone or delete it.
                    </div>
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                  {canAssign && (
                    <button
                      type="button"
                      onClick={() => openAssignModal('replace')}
                      style={{
                        backgroundColor: '#dc2626',
                        color: '#ffffff',
                        border: 'none',
                        borderRadius: '6px',
                        padding: '0.42rem 0.78rem',
                        fontSize: '0.78rem',
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      Assign Now
                    </button>
                  )}
                  {canDelete && (
                    <button
                      type="button"
                      onClick={() => setShowDeleteConfirm(true)}
                      style={{
                        backgroundColor: '#ffffff',
                        color: '#b91c1c',
                        border: '1px solid #fecaca',
                        borderRadius: '6px',
                        padding: '0.42rem 0.72rem',
                        fontSize: '0.78rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                      }}
                    >
                      Delete Task
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Compact Metadata Summary Bar (Assigned By, Deadline + Details toggle) */}
            <div className="tm-compact-summary-bar">
              <div className="tm-summary-primary-row">
                {/* Assigned By */}
                <div className="tm-summary-item">
                  <div className="tm-summary-label">
                    <User size={13} className="tm-summary-icon" />
                    <span>ASSIGNED BY</span>
                  </div>
                  <div className="tm-summary-val">{formatName(task.createdBy)}</div>
                  {task.handedOverFrom && (
                    <div style={{ fontSize: '0.68rem', color: '#64748b', marginTop: '0.15rem' }}>
                      Handed over from {formatName(task.handedOverFrom)}
                    </div>
                  )}
                </div>

                {/* Deadline */}
                <div 
                  className={`tm-summary-item ${canDirectExtend ? 'tm-summary-item-clickable' : ''}`}
                  onClick={canDirectExtend ? handleOpenDirectExtend : undefined}
                  title={canDirectExtend ? "Click to extend deadline" : undefined}
                  role={canDirectExtend ? "button" : undefined}
                  tabIndex={canDirectExtend ? 0 : undefined}
                >
                  <div className="tm-summary-label">
                    <Clock size={13} className="tm-summary-icon" />
                    <span>DEADLINE</span>
                    {canDirectExtend && (
                      <span className="tm-summary-edit-pill">
                        <Edit3 size={10} /> Extend
                      </span>
                    )}
                  </div>
                  <div className="tm-summary-val deadline-val">
                    {formatDateTimeDDMMYYYY(task.deadline)}
                  </div>
                  {/* Extension requested status or request extension button */}
                  {hasPendingExtension ? (
                    <div className="tm-deadline-sub-badge pending">
                      <Clock size={11} /> Extension Requested
                    </div>
                  ) : canRequestExtension ? (
                    <button
                      type="button"
                      className="tm-request-ext-trigger-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleOpenRequestExtension();
                      }}
                      title="Request a deadline extension"
                    >
                      <CalendarPlus size={11} /> Request Extension
                    </button>
                  ) : null}
                </div>

                {/* Details Button */}
                <div className="tm-summary-action">
                  <button 
                    type="button" 
                    className={`tm-details-pill-btn ${showMoreDetails ? 'active' : ''}`}
                    onClick={() => setShowMoreDetails(!showMoreDetails)}
                    title={showMoreDetails ? "Hide full metadata" : "Show full metadata"}
                  >
                    <span>{showMoreDetails ? 'Hide Details' : 'Details'}</span>
                    {showMoreDetails ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                  </button>
                </div>
              </div>

              {/* Collapsible Expanded Details */}
              {showMoreDetails && (
                <div className="tm-expanded-meta-grid">
                  <div>
                    <div className="tm-sub-label">Created Date</div>
                    <div className="tm-sub-val">{formatDateTimeDDMMYYYY(task.createdAt)}</div>
                  </div>

                  {task.assignmentMode === 'shared' || (task.coAssignees && task.coAssignees.length > 1) ? (
                    <>
                      <div>
                        <div className="tm-sub-label">Assigned Team (Shared Task)</div>
                        <div className="tm-sub-val" style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginTop: '0.2rem' }}>
                          {task.coAssignees && task.coAssignees.length > 0 ? (
                            task.coAssignees.map((ca: any) => (
                              <span key={ca._id || ca.id || ca} style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '0.15rem 0.45rem', borderRadius: '4px', fontSize: '0.78rem', fontWeight: 600, display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                                <Users size={12} /> {formatName(ca)}
                              </span>
                            ))
                          ) : (
                            formatName(task.assignedTo)
                          )}
                        </div>
                      </div>
                      {task.delegatedTo && (
                        <div>
                          <div className="tm-sub-label">Delegated Staff</div>
                          <div className="tm-sub-val">{formatName(task.delegatedTo)}</div>
                        </div>
                      )}
                    </>
                  ) : currentUser.role === 'super_admin' ? (
                    <div>
                      <div className="tm-sub-label">Assigned To</div>
                      <div className="tm-sub-val">{formatName(task.assignedTo)}</div>
                    </div>
                  ) : (
                    <>
                      <div>
                        <div className="tm-sub-label">
                          {task.delegatedTo ? 'Assigned Staff' : 'Assigned To'}
                        </div>
                        <div className="tm-sub-val">
                          {task.delegatedTo ? formatName(task.delegatedTo) : formatName(task.assignedTo)}
                        </div>
                      </div>
                      
                      {task.delegatedTo && (
                        <div>
                          <div className="tm-sub-label">Assigned Dept Admin</div>
                          <div className="tm-sub-val">{formatName(task.assignedTo)}</div>
                        </div>
                      )}
                    </>
                  )}

                  <div>
                    <div className="tm-sub-label">Completion Date</div>
                    <div className="tm-sub-val">
                      {task.completedAt 
                        ? formatDateTimeDDMMYYYY(task.completedAt) 
                        : (task.status === 'completed' || task.status === 'approved' ? 'Completed' : 'Not completed yet')}
                    </div>
                  </div>

                  {task.requiredCompletionExtensions && task.requiredCompletionExtensions.length > 0 && (
                    <div style={{ gridColumn: '1 / -1' }}>
                      <div className="tm-sub-label">Required Completion Formats</div>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.2rem' }}>
                        {task.requiredCompletionExtensions.map((ext: string) => (
                          <span key={ext} style={{ fontSize: '0.75rem', backgroundColor: '#e2e8f0', padding: '0.15rem 0.45rem', borderRadius: '4px', color: '#475569', fontWeight: 600 }}>{ext}</span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Completion Timeline Delta */}
                  {(task.status === 'completed' || task.status === 'approved') && task.completedAt && (() => {
                    const completedDate = new Date(task.completedAt);
                    const deadlineDate = new Date(task.deadline);
                    const diffTime = deadlineDate.getTime() - completedDate.getTime();
                    const diffDays = Math.round(diffTime / (1000 * 60 * 60 * 24));
                    let timelineText = '';
                    let timelineColor = '';
                    let timelineIcon = '';
                    if (diffDays > 0) {
                      timelineText = `Completed ${diffDays} day${diffDays !== 1 ? 's' : ''} before deadline`;
                      timelineColor = '#10b981';
                      timelineIcon = '✅';
                    } else if (diffDays < 0) {
                      timelineText = `Completed ${Math.abs(diffDays)} day${Math.abs(diffDays) !== 1 ? 's' : ''} after deadline (overdue)`;
                      timelineColor = '#ef4444';
                      timelineIcon = '⚠️';
                    } else {
                      timelineText = 'Completed exactly on deadline';
                      timelineColor = '#f59e0b';
                      timelineIcon = '✅';
                    }
                    return (
                      <div style={{ gridColumn: '1 / -1', marginTop: '0.25rem' }}>
                        <div style={{ 
                          display: 'inline-flex', 
                          alignItems: 'center', 
                          gap: '0.4rem',
                          padding: '0.35rem 0.75rem', 
                          borderRadius: '6px', 
                          fontSize: '0.82rem', 
                          fontWeight: 600,
                          backgroundColor: timelineColor + '15',
                          color: timelineColor,
                          border: `1px solid ${timelineColor}30`
                        }}>
                          {timelineIcon} {timelineText}
                        </div>
                      </div>
                    );
                  })()}
                </div>
              )}
            </div>

            {/* Performance Rating & Feedback Banner on Rated Task */}
            {Array.isArray(task.individualRatings) && task.individualRatings.length > 0 ? (
              <IndividualRatingsDisplay
                ratings={task.individualRatings}
                ratedByFallback={task.ratedBy}
              />
            ) : task.rating ? (
              <div style={{ margin: '1.25rem 0', padding: '1rem 1.25rem', backgroundColor: '#fefce8', border: '1px solid #fef08a', borderRadius: '8px' }}>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.35rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                    <span style={{ fontSize: '0.75rem', fontWeight: 700, color: '#854d0e', textTransform: 'uppercase', letterSpacing: '0.05em' }}>
                      Performance Rating
                    </span>
                    <span style={{ display: 'inline-flex', gap: '2px', color: '#eab308' }}>
                      {[1, 2, 3, 4, 5].map(s => (
                        <Star key={s} size={16} fill={s <= (task.rating || 0) ? '#eab308' : 'none'} color="#eab308" />
                      ))}
                    </span>
                    <span style={{ fontSize: '0.9rem', fontWeight: 700, color: '#a16207' }}>
                      ({task.rating}/5)
                    </span>
                  </div>
                  {task.ratedBy && (
                    <span style={{ fontSize: '0.75rem', color: '#a16207', fontWeight: 500 }}>
                      Rated by {task.ratedBy.name}
                    </span>
                  )}
                </div>
                {task.feedback && (
                  <p style={{ margin: '0.35rem 0 0 0', fontSize: '0.875rem', color: '#713f12', fontStyle: 'italic' }}>
                    "{task.feedback}"
                  </p>
                )}
                {task.ratedUser && (
                  <span style={{ fontSize: '0.75rem', color: '#a16207', display: 'block', marginTop: '0.35rem' }}>
                    Awarded to: <strong>{task.ratedUser.name || 'Performer'}</strong> (ID: {task.ratedUser.universityId || 'N/A'})
                  </span>
                )}
              </div>
            ) : null}

            {/* Assignee Deliverables & Work Files (Compact Direct Upload <=2MB) & Inline Comments */}
            <div className="tm-deliverables-card">
              {/* Deliverables Header */}
              <div className="tm-deliverables-header">
                <div className="tm-deliv-title-group">
                  <div className="tm-deliv-header-icon-box">
                    <FolderUp size={14} />
                  </div>
                  <span className="tm-deliv-title">
                    {deliverablesSectionTitle}
                  </span>
                  {task.completionAttachments && task.completionAttachments.length > 0 && (
                    <span className="tm-deliv-count-badge">
                      {task.completionAttachments.length} {task.completionAttachments.length === 1 ? 'file' : 'files'}
                    </span>
                  )}
                  {canPerformStaffActions && (
                    <span className="tm-deliv-spec-inline">
                      Max 2 MB • Any format
                    </span>
                  )}
                </div>

                {/* Hidden file input for deliverable uploads */}
                {canManageDeliverables && (
                  <input 
                    type="file" 
                    multiple 
                    ref={workFileInputRef} 
                    style={{ display: 'none' }} 
                    accept="*/*"
                    onChange={handleWorkFileUpload} 
                  />
                )}
              </div>

              {workFileError && (
                <div className="tm-file-alert error">
                  <div className="tm-alert-content">
                    <AlertCircle size={13} className="tm-alert-icon" />
                    <span>{workFileError}</span>
                  </div>
                  <button type="button" onClick={() => setWorkFileError('')} aria-label="Dismiss">&times;</button>
                </div>
              )}
              {workFileSuccess && (
                <div className="tm-file-alert success">
                  <div className="tm-alert-content">
                    <CheckCircle2 size={13} className="tm-alert-icon" />
                    <span>{workFileSuccess}</span>
                  </div>
                  <button type="button" onClick={() => setWorkFileSuccess('')} aria-label="Dismiss">&times;</button>
                </div>
              )}

              {/* Uploaded Files List OR Compact Drop Area */}
              {task.completionAttachments && task.completionAttachments.length > 0 ? (
                <div className="tm-deliv-content-loaded">
                  <AttachmentList 
                    fileIds={task.completionAttachments} 
                    hideCardWrap={true} 
                    canDelete={canManageDeliverables}
                    onDelete={handleDeleteWorkFile}
                    deletingFileId={deletingWorkFileId}
                    uploaderLabel={!canPerformStaffActions && performerName ? `Uploaded by ${performerName}` : ''}
                  />
                  
                  {canManageDeliverables && (
                    <div className="tm-deliv-add-more-row">
                      <button
                        type="button"
                        className="tm-deliv-add-more-btn"
                        onClick={() => workFileInputRef.current?.click()}
                        disabled={isUploadingWorkFile || loading}
                      >
                        {isUploadingWorkFile ? (
                          <>
                            <Loader2 size={12} className="tm-spin" />
                            <span>Uploading...</span>
                          </>
                        ) : (
                          <>
                            <Plus size={12} />
                            <span>Add another file</span>
                          </>
                        )}
                      </button>
                    </div>
                  )}
                </div>
              ) : (
                canManageDeliverables ? (
                  <div 
                    className="tm-deliv-compact-dropzone"
                    onClick={() => !isUploadingWorkFile && workFileInputRef.current?.click()}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && !isUploadingWorkFile) workFileInputRef.current?.click(); }}
                    title="Click here to upload files (max 2 MB each)"
                  >
                    <div className="tm-compact-dropzone-left">
                      <div className="tm-compact-drop-icon">
                        <FolderUp size={14} />
                      </div>
                      <div className="tm-compact-drop-text">
                        <span className="tm-compact-drop-main">Click to attach deliverable files or proofs</span>
                        <span className="tm-compact-drop-sub">(PDF, Docs, Excel, Images, ZIP — max 2 MB)</span>
                      </div>
                    </div>
                    <span className="tm-compact-browse-btn">
                      {isUploadingWorkFile ? (
                        <>
                          <Loader2 size={11} className="tm-spin" />
                          <span>Uploading...</span>
                        </>
                      ) : (
                        <>
                          <Plus size={11} />
                          <span>Attach Files</span>
                        </>
                      )}
                    </span>
                  </div>
                ) : (
                  <div className="tm-deliv-empty-readonly">
                    <Paperclip size={14} className="tm-empty-ro-icon" />
                    <span>Assignee has not uploaded any deliverables or work proofs yet.</span>
                  </div>
                )
              )}

              {/* Review Grace Period Banner (Assignee Edit Window) */}
              {task.status === 'submitted_for_review' && canPerformStaffActions && !canReview && (
                <div className={`tm-review-grace-banner ${isWithinGracePeriod ? 'active' : 'expired'}`}>
                  <div className="tm-review-grace-info">
                    <Clock size={16} className="tm-review-grace-icon" />
                    <div className="tm-review-grace-text-block">
                      <div className="tm-review-grace-header-row">
                        <span className="tm-review-grace-title">
                          {isWithinGracePeriod ? '2-Hour Edit Window Active' : 'Task In Review (Edit Window Closed)'}
                        </span>
                        {isWithinGracePeriod && (
                          <span className="tm-review-grace-timer-badge">
                            ⏱️ {formatGraceRemaining(graceTimeRemainingMs)} left
                          </span>
                        )}
                      </div>
                      <p className="tm-review-grace-desc">
                        {isWithinGracePeriod
                          ? 'Need to replace or modify your uploaded documents? You can withdraw your submission to make changes and submit again.'
                          : 'The 2-hour edit window has expired. The reviewer will evaluate your submitted documents.'}
                      </p>
                    </div>
                  </div>
                  {isWithinGracePeriod && (
                    <button
                      type="button"
                      className="btn tm-btn-withdraw-review"
                      onClick={() => { setWithdrawError(''); setIsConfirmWithdrawOpen(true); }}
                      disabled={isWithdrawingReview}
                    >
                      <RotateCcw size={13} />
                      <span>Withdraw &amp; Edit Documents</span>
                    </button>
                  )}
                </div>
              )}

              {/* Divider between files and comments */}
              <div className="tm-deliv-comments-divider" />

              {/* Assignee Comment & Work Notes Section */}
              <div className="tm-comments-section">
                <div className="tm-comments-header">
                  <div className="tm-comments-title-wrap">
                    <MessageSquare size={13} className="tm-comments-title-icon" />
                    <span className="tm-comments-title">
                      {canPerformStaffActions ? 'Assignee Comments & Work Notes' : 'Task Discussion & Notes'}
                    </span>
                    {taskComments && taskComments.length > 0 && (
                      <span className="tm-comments-count-pill">{taskComments.length}</span>
                    )}
                  </div>
                </div>

                {/* Recent comments list */}
                {taskComments && taskComments.length > 0 ? (
                  <div className="tm-comments-list">
                    {taskComments.slice(-3).map((cmt: any, idx: number) => {
                      const senderObj = cmt.sender || {};
                      const senderIdStr = (senderObj._id || senderObj.id || senderObj)?.toString();
                      const isMe = senderIdStr === currentUserId;
                      const canDeleteCmtAtt = Boolean(cmt._id) && (isMe || isSuperAdmin) && task.status !== 'approved' && task.status !== 'completed';
                      const senderName = isMe ? 'You' : (resolveUserName(senderObj) || senderObj.name || 'Assignee');
                      const roleLabel = senderObj.role === 'super_admin' ? 'Super Admin' : senderObj.role === 'department_admin' ? 'Admin' : senderObj.role === 'staff' ? 'Staff' : '';
                      
                      return (
                        <div key={cmt._id || idx} className={`tm-comment-bubble-item ${isMe ? 'mine' : ''}`}>
                          <div className="tm-comment-meta">
                            <span className="tm-comment-author">{senderName}</span>
                            {roleLabel && <span className={`tm-comment-role-tag ${senderObj.role}`}>{roleLabel}</span>}
                            <span className="tm-comment-date">{formatDateTimeDDMMYYYY(cmt.createdAt)}</span>
                          </div>
                          <div className="tm-comment-text">{cmt.message}</div>
                          {cmt.attachmentsData && cmt.attachmentsData.length > 0 && (
                            <div className="tm-comment-att-list">
                              {cmt.attachmentsData.map((att: any, aIdx: number) => (
                                <div key={att._id || aIdx} className="tm-comment-att-chip-wrap">
                                  <a
                                    href={`/api/files/${att._id}`}
                                    download={att.filename}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="tm-comment-att-chip"
                                    title={`Download ${att.filename} (${formatBytes(att.length)})`}
                                  >
                                    <Paperclip size={11} />
                                    <span className="tm-comment-att-name">{att.filename}</span>
                                    <span className="tm-comment-att-size">({formatBytes(att.length)})</span>
                                  </a>
                                  {canDeleteCmtAtt && att._id && (
                                    <button
                                      type="button"
                                      className="tm-comment-att-del-btn"
                                      onClick={() => handleDeleteCommentAttachment(cmt._id, att._id)}
                                      disabled={deletingCommentFileId === att._id}
                                      title={`Delete ${att.filename}`}
                                      aria-label={`Delete ${att.filename}`}
                                    >
                                      {deletingCommentFileId === att._id ? <Loader2 size={10} className="tm-spin" /> : <Trash2 size={10} />}
                                    </button>
                                  )}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                    {taskComments.length > 3 && (
                      <div className="tm-comments-more-hint" onClick={() => onOpenChat && onOpenChat(task)}>
                        View all {taskComments.length} messages in Discussion &rarr;
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="tm-comments-empty-notice">
                    {canPerformStaffActions 
                      ? 'No comments yet. Assignee can add work notes, queries, or remarks below.' 
                      : 'No notes or discussion yet. You can add feedback or remarks for the assignee below.'}
                  </div>
                )}

                {/* Inline Comment Input Box */}
                <div className="tm-comment-box-wrap">
                  {/* Staged files for modal comment */}
                  {modalCommentFiles.length > 0 && (
                    <div className="tm-comment-staged-tray">
                      {modalCommentFiles.map((sf, idx) => (
                        <div key={idx} className="tm-comment-staged-chip">
                          <Paperclip size={10} />
                          <span className="tm-comment-staged-name" title={sf.file.name}>{sf.file.name}</span>
                          {sf.isCompressed ? (
                            <span className="tm-comment-staged-saved" title={`Original: ${formatBytes(sf.originalSize)}`}>
                              <Zap size={9} /> {formatBytes(sf.compressedSize)} (-{sf.percentSaved}%)
                            </span>
                          ) : (
                            <span className="tm-comment-staged-size">{formatBytes(sf.compressedSize)}</span>
                          )}
                          <button
                            type="button"
                            className="tm-comment-staged-remove"
                            onClick={() => handleRemoveModalCommentFile(idx)}
                            title="Remove attachment"
                          >
                            <X size={10} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {isModalCompressing && (
                    <div className="tm-comment-compressing-notice">
                      <Loader2 size={11} className="tm-spin" />
                      <span>Optimizing & compressing attachment...</span>
                    </div>
                  )}

                  <div className="tm-comment-input-row">
                    <input
                      type="file"
                      ref={modalCommentFileInputRef}
                      multiple
                      style={{ display: 'none' }}
                      accept="image/*,.pdf,.doc,.docx,.xls,.xlsx,.csv,.txt,.zip,.rar"
                      onChange={handleModalCommentFileSelect}
                    />
                    <button
                      type="button"
                      className="tm-comment-attach-btn"
                      onClick={() => modalCommentFileInputRef.current?.click()}
                      disabled={isPostingComment || isModalCompressing}
                      title="Attach file / image (auto-compressed, max 2 MB)"
                    >
                      <Paperclip size={13} />
                    </button>
                    <textarea
                      className="tm-comment-textarea"
                      rows={1}
                      placeholder={canPerformStaffActions 
                        ? 'Add a comment or work update (e.g. script draft ready, please review)...' 
                        : 'Add a remark, query, or feedback for the assignee...'}
                      value={newCommentText}
                      onChange={(e) => setNewCommentText(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          handleAddComment();
                        }
                      }}
                      disabled={isPostingComment}
                    />
                    <button
                      type="button"
                      className="tm-comment-submit-btn"
                      onClick={() => handleAddComment()}
                      disabled={isPostingComment || isModalCompressing || (!newCommentText.trim() && modalCommentFiles.length === 0)}
                      title="Post comment (Enter)"
                    >
                      {isPostingComment ? (
                        <Loader2 size={12} className="tm-spin" />
                      ) : (
                        <>
                          <Send size={11} />
                          <span>Send</span>
                        </>
                      )}
                    </button>
                  </div>
                  {commentError && (
                    <div className="tm-comment-inline-error">
                      <AlertCircle size={11} />
                      <span>{commentError}</span>
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Subtasks Section */}
            {(canAddSubtask || subtasks.length > 0) && (
              <div style={{ marginTop: '2rem', borderTop: '1px solid #e2e8f0', paddingTop: '1.25rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem', flexWrap: 'wrap', gap: '0.5rem' }}>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                    Subtasks ({subtasks.length})
                  </h3>
                  {canAddSubtask && (
                    <button 
                      className="btn btn-primary" 
                      disabled={isTaskOverdue}
                      title={isTaskOverdue ? 'Task is overdue. Extend the task deadline to add subtasks.' : 'Add a new subtask'}
                      style={{
                        padding: '0.4rem 0.85rem',
                        fontSize: '0.82rem',
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: '0.35rem',
                        ...(isTaskOverdue ? { opacity: 0.6, cursor: 'not-allowed', backgroundColor: '#94a3b8', borderColor: '#94a3b8' } : {})
                      }} 
                      onClick={() => {
                        if (isTaskOverdue) return;
                        const next = !isAddingSubtaskModal;
                        setIsAddingSubtaskModal(next);
                        if (next) {
                          setModalSubtaskTitle('');
                          setModalSubtaskDesc('');
                          setModalSubtaskDeadline(formatToLocalDateTimeInput(task.deadline));
                          setModalSubtaskAssignees([]);
                          setModalSubtaskMode('individual');
                          setModalSubtaskError('');
                          setModalSubtaskSuccess('');
                        }
                      }}
                    >
                      {isAddingSubtaskModal ? <><X size={14} /> Cancel</> : <><Plus size={14} /> Add Subtask</>}
                    </button>
                  )}
                </div>

                {canAddSubtask && isTaskOverdue && (
                  <div style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.45rem',
                    padding: '0.5rem 0.75rem',
                    marginBottom: '0.85rem',
                    borderRadius: '8px',
                    backgroundColor: '#fef2f2',
                    border: '1px solid #fecaca',
                    color: '#b91c1c',
                    fontSize: '0.78rem',
                    fontWeight: 500
                  }}>
                    <AlertCircle size={14} />
                    <span>This task is overdue. Extend the main task deadline to enable adding subtasks.</span>
                  </div>
                )}

                {/* Inline Subtask Form in Modal */}
                {isAddingSubtaskModal && (
                  <div style={{
                    backgroundColor: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    padding: '1rem',
                    marginBottom: '1.25rem'
                  }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
                      <strong style={{ fontSize: '0.85rem', color: '#0f172a' }}>➕ Add New Subtask</strong>
                      <button 
                        type="button" 
                        onClick={() => setIsAddingSubtaskModal(false)}
                        style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer' }}
                      >
                        <X size={14} />
                      </button>
                    </div>

                    {modalSubtaskError && (
                      <div style={{ padding: '0.45rem 0.75rem', backgroundColor: '#fee2e2', border: '1px solid #fca5a5', color: '#991b1b', borderRadius: '6px', fontSize: '0.78rem', marginBottom: '0.65rem' }}>
                        {modalSubtaskError}
                      </div>
                    )}
                    {modalSubtaskSuccess && (
                      <div style={{ padding: '0.45rem 0.75rem', backgroundColor: '#d1fae5', border: '1px solid #86efac', color: '#065f46', borderRadius: '6px', fontSize: '0.78rem', marginBottom: '0.65rem' }}>
                        {modalSubtaskSuccess}
                      </div>
                    )}

                    <div style={{ marginBottom: '0.65rem' }}>
                      <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: '#475569', marginBottom: '0.25rem' }}>
                        Subtask Title *
                      </label>
                      <input 
                        type="text" 
                        className="form-control"
                        placeholder="e.g. Prepare curriculum proposal document"
                        value={modalSubtaskTitle}
                        onChange={(e) => setModalSubtaskTitle(e.target.value)}
                        style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                        autoFocus
                      />
                    </div>

                    <div style={{ marginBottom: '0.65rem' }}>
                      <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: '#475569', marginBottom: '0.25rem' }}>
                        Description / Instructions
                      </label>
                      <textarea 
                        className="form-control"
                        placeholder="Specific instructions or notes for this subtask..."
                        rows={2}
                        value={modalSubtaskDesc}
                        onChange={(e) => setModalSubtaskDesc(e.target.value)}
                        style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box', fontFamily: 'inherit' }}
                      />
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '0.75rem', marginBottom: '0.75rem' }}>
                      <div>
                        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: '#475569', marginBottom: '0.25rem' }}>
                          Assign To (Optional) ({modalSubtaskAssignees.length} selected)
                        </label>
                        {modalSubtaskAssignees.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.45rem' }}>
                            {modalSubtaskAssignees.map(uid => {
                              const u = effectiveAssignees.find(a => (a._id || a.id) === uid);
                              const uName = u ? (resolveUserName(u) || u.name) : 'User';
                              return (
                                <span key={uid} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', backgroundColor: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '0.2rem 0.5rem', borderRadius: '16px', fontSize: '0.76rem', fontWeight: 600 }}>
                                  👤 {uName}
                                  <button
                                    type="button"
                                    onClick={() => setModalSubtaskAssignees(prev => prev.filter(id => id !== uid))}
                                    style={{ background: 'none', border: 'none', color: '#64748b', cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center' }}
                                  >
                                    <X size={12} />
                                  </button>
                                </span>
                              );
                            })}
                          </div>
                        )}
                        <select 
                          className="form-control"
                          value=""
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val && !modalSubtaskAssignees.includes(val)) {
                              setModalSubtaskAssignees(prev => [...prev, val]);
                            }
                          }}
                          style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                        >
                          <option value="">+ Add Assignee to Subtask...</option>
                          {effectiveAssignees.map(u => {
                            const uid = u._id || u.id;
                            const isSelected = modalSubtaskAssignees.includes(uid);
                            return (
                              <option key={uid} value={uid} disabled={isSelected}>
                                {isSelected ? '✓ ' : ''}{u.name} {u.universityId ? `(${u.universityId})` : ''} - {u.role === 'department_admin' ? 'Admin' : 'Staff'}{u.department ? ` [${u.department}]` : ''}
                              </option>
                            );
                          })}
                        </select>
                      </div>

                      <div>
                        <label style={{ display: 'block', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', color: '#475569', marginBottom: '0.25rem' }}>
                          Deadline * (Max: {formatDateTimeDDMMYYYY(task.deadline)})
                        </label>
                        <input 
                          type="datetime-local" 
                          className="form-control"
                          value={modalSubtaskDeadline}
                          max={formatToLocalDateTimeInput(task.deadline)}
                          onChange={(e) => setModalSubtaskDeadline(e.target.value)}
                          style={{ width: '100%', padding: '0.5rem 0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', boxSizing: 'border-box' }}
                        />
                      </div>
                    </div>

                    {modalSubtaskAssignees.length > 1 && (
                      <div style={{
                        marginTop: '0.45rem',
                        padding: '0.75rem 0.85rem',
                        backgroundColor: '#ffffff',
                        border: '1px solid #cbd5e1',
                        borderRadius: '8px',
                        marginBottom: '0.75rem'
                      }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.45rem' }}>
                          <span style={{ fontSize: '0.74rem', fontWeight: 700, color: '#334155', textTransform: 'uppercase', letterSpacing: '0.03em', display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                            <Users size={13} /> Multiple Assignees Selected
                          </span>
                          <span style={{ fontSize: '0.72rem', color: '#64748b' }}>Choose mode:</span>
                        </div>

                        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.5rem' }}>
                          <label style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '0.5rem',
                            padding: '0.55rem 0.65rem',
                            border: `1.5px solid ${modalSubtaskMode !== 'shared' ? '#2563eb' : '#e2e8f0'}`,
                            backgroundColor: modalSubtaskMode !== 'shared' ? '#eff6ff' : '#ffffff',
                            borderRadius: '6px',
                            cursor: 'pointer'
                          }}>
                            <input 
                              type="radio"
                              name="modal-subtask-mode"
                              checked={modalSubtaskMode !== 'shared'}
                              onChange={() => setModalSubtaskMode('individual')}
                              style={{ marginTop: '0.15rem' }}
                            />
                            <div>
                              <strong style={{ display: 'block', fontSize: '0.78rem', color: '#1e293b' }}>Individual Subtasks</strong>
                              <span style={{ fontSize: '0.7rem', color: '#64748b', lineHeight: 1.25, display: 'block' }}>
                                Separate subtask copy for each staff
                              </span>
                            </div>
                          </label>

                          <label style={{
                            display: 'flex',
                            alignItems: 'flex-start',
                            gap: '0.5rem',
                            padding: '0.55rem 0.65rem',
                            border: `1.5px solid ${modalSubtaskMode === 'shared' ? '#2563eb' : '#e2e8f0'}`,
                            backgroundColor: modalSubtaskMode === 'shared' ? '#eff6ff' : '#ffffff',
                            borderRadius: '6px',
                            cursor: 'pointer'
                          }}>
                            <input 
                              type="radio"
                              name="modal-subtask-mode"
                              checked={modalSubtaskMode === 'shared'}
                              onChange={() => setModalSubtaskMode('shared')}
                              style={{ marginTop: '0.15rem' }}
                            />
                            <div>
                              <strong style={{ display: 'block', fontSize: '0.78rem', color: '#1e293b' }}>Shared Team Subtask</strong>
                              <span style={{ fontSize: '0.7rem', color: '#64748b', lineHeight: 1.25, display: 'block' }}>
                                1 joint subtask with team deliverables & group chat
                              </span>
                            </div>
                          </label>
                        </div>
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
                      <button 
                        type="button" 
                        className="btn btn-secondary"
                        onClick={() => setIsAddingSubtaskModal(false)}
                        disabled={modalSubtaskLoading}
                      >
                        Cancel
                      </button>
                      <button 
                        type="button" 
                        className="btn btn-primary"
                        onClick={handleModalCreateSubtask}
                        disabled={modalSubtaskLoading}
                        style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}
                      >
                        {modalSubtaskLoading ? 'Creating...' : <><Check size={14} /> Create Subtask</>}
                      </button>
                    </div>
                  </div>
                )}

                {subtasks.length === 0 ? (
                  <p style={{ color: '#888', fontStyle: 'italic' }}>No subtasks created yet.</p>
                ) : (
                  <div style={{ display: 'grid', gap: '0.85rem' }}>
                    {subtasks.map(st => {
                      const isSubtaskCreator = Boolean(
                        (st.createdBy?._id && ((st.createdBy._id === currentUser.id || st.createdBy._id === currentUser._id))) ||
                        (st.createdBy?.id && ((st.createdBy.id === currentUser.id || st.createdBy.id === currentUser._id))) ||
                        (typeof st.createdBy === 'string' && (st.createdBy === currentUser.id || st.createdBy === currentUser._id)) ||
                        (st.createdBy?.universityId && currentUser?.universityId && st.createdBy.universityId === currentUser.universityId)
                      );
                      const canDeleteSubtask = isSuperAdmin || isSubtaskCreator;

                      return (
                        <div 
                          key={st._id} 
                          id={`subtask-card-${st._id}`}
                          className="tm-subtask-deck-card"
                          style={{ 
                            padding: '1rem', 
                            backgroundColor: '#ffffff', 
                            borderRadius: '8px', 
                            border: '1px solid #e2e8f0',
                            borderLeft: `4px solid ${st.status === 'approved' ? '#10b981' : st.status === 'rejected' ? '#ef4444' : st.status === 'on_hold' ? '#2dd4bf' : st.status === 'submitted_for_review' ? '#f59e0b' : '#3b82f6'}`,
                            boxShadow: '0 2px 4px rgba(15, 23, 42, 0.04)',
                            display: 'flex',
                            flexDirection: 'column',
                            gap: '0.5rem'
                          }}
                        >
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', flexWrap: 'wrap' }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                              <span style={{ fontWeight: 800, color: '#3b82f6', fontSize: '0.85rem' }}>#{st.taskId}</span>
                              <strong style={{ fontSize: '0.98rem', color: '#0f172a' }}>{st.title}</strong>
                              {(st.assignmentMode === 'shared' || (st.coAssignees && st.coAssignees.length > 1)) && (
                                <span style={{ fontSize: '0.7rem', backgroundColor: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', padding: '0.15rem 0.45rem', borderRadius: '4px', fontWeight: 700, display: 'inline-flex', alignItems: 'center', gap: '0.25rem' }}>
                                  <Users size={12} /> Team Subtask
                                </span>
                              )}
                            </div>
                            <span className={`tm-status-pill status-${st.status}`} style={{ fontSize: '0.72rem', padding: '0.2rem 0.55rem', borderRadius: '12px', fontWeight: 600, textTransform: 'capitalize', backgroundColor: st.status === 'approved' ? '#dcfce7' : st.status === 'rejected' ? '#fee2e2' : st.status === 'on_hold' ? '#ccfbf1' : '#e0e7ff', color: st.status === 'approved' ? '#166534' : st.status === 'rejected' ? '#991b1b' : st.status === 'on_hold' ? '#0f766e' : '#3730a3' }}>
                              {st.status?.replace(/_/g, ' ')}
                            </span>
                          </div>

                          {st.description && st.description !== st.title && (
                            <p style={{ margin: 0, fontSize: '0.84rem', color: '#64748b', lineHeight: 1.4 }}>
                              {st.description}
                            </p>
                          )}

                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.82rem', color: '#475569', flexWrap: 'wrap', gap: '0.5rem', borderTop: '1px solid #f1f5f9', paddingTop: '0.5rem', marginTop: '0.25rem' }}>
                            {(st.assignmentMode === 'shared' || (st.coAssignees && st.coAssignees.length > 1)) ? (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                                <Users size={12} /> <strong>Team:</strong> {st.coAssignees.map((ca: any) => ca.name || ca.universityId || 'Staff').join(', ')}
                              </span>
                            ) : (
                              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                                <User size={12} /> <strong>Assigned:</strong> {formatNameString(st.delegatedTo || st.assignedTo)}
                              </span>
                            )}
                            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem' }}>
                              📅 <strong>Due:</strong> {formatDateTimeDDMMYYYY(st.deadline)}
                            </span>
                            <div style={{ display: 'flex', gap: '0.4rem' }}>
                              {onOpenChat && (
                                <button
                                  type="button"
                                  onClick={() => onOpenChat(st)}
                                  style={{
                                    padding: '0.25rem 0.6rem',
                                    backgroundColor: '#f1f5f9',
                                    border: '1px solid #cbd5e1',
                                    borderRadius: '6px',
                                    fontSize: '0.75rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.3rem'
                                  }}
                                  title="Chat regarding this subtask"
                                >
                                  <MessageSquare size={12} /> Chat
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setParentMainTask(task);
                                  setTask(st);
                                  setIsApproving(false);
                                  setIsRejecting(false);
                                  setIndividualRatingDrafts({});
                                }}
                                style={{
                                  padding: '0.25rem 0.6rem',
                                  backgroundColor: st.status === 'submitted_for_review' ? '#15803d' : '#021c3b',
                                  color: '#ffffff',
                                  border: 'none',
                                  borderRadius: '6px',
                                  fontSize: '0.75rem',
                                  fontWeight: 600,
                                  cursor: 'pointer',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: '0.3rem'
                                }}
                                title={st.status === 'submitted_for_review' ? 'Open subtask to review and rate' : 'View full details and manage this subtask'}
                              >
                                <ExternalLink size={12} /> {st.status === 'submitted_for_review' ? 'Review & Rate' : 'View Details'}
                              </button>
                              {canDeleteSubtask && (
                                <button
                                  type="button"
                                  onClick={() => handleDeleteSubtask(st._id, st.title)}
                                  disabled={deletingSubtaskId === st._id}
                                  style={{
                                    padding: '0.25rem 0.6rem',
                                    backgroundColor: '#fef2f2',
                                    color: '#dc2626',
                                    border: '1px solid #fecaca',
                                    borderRadius: '6px',
                                    fontSize: '0.75rem',
                                    fontWeight: 600,
                                    cursor: 'pointer',
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: '0.3rem'
                                  }}
                                  title="Delete this subtask"
                                >
                                  <Trash2 size={12} /> {deletingSubtaskId === st._id ? '...' : 'Delete'}
                                </button>
                              )}
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* Rejection Feedback Box */}
            {isRejecting && (
              <div style={{ backgroundColor: '#fef2f2', border: '1px solid #fecaca', padding: '1.25rem', borderRadius: '8px', margin: '1rem 0' }}>
                <h4 style={{ margin: '0 0 0.5rem 0', color: '#991b1b', fontSize: '0.95rem', fontWeight: 600 }}>Reject Task & Request Changes</h4>
                <textarea 
                  className="form-control" 
                  placeholder="Provide reason or feedback for rejection..." 
                  value={rejectionReason} 
                  onChange={e => setRejectionReason(e.target.value)}
                  style={{ width: '100%', minHeight: '80px', padding: '0.75rem', borderRadius: '6px', border: '1px solid #cbd5e1', marginBottom: '0.75rem', boxSizing: 'border-box', fontFamily: 'inherit' }}
                />
                <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                  <button className="btn btn-danger" onClick={() => handleReviewAction('rejected')} disabled={loading || !rejectionReason.trim()}>
                    Submit Rejection
                  </button>
                  <button className="btn btn-secondary" onClick={() => setIsRejecting(false)}>
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Super Admin & Department Admin (Creator) Approval & Performance Rating Prompt */}
            {isApproving && canRateOnApproval && (
              <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', padding: '1.25rem', borderRadius: '8px', margin: '1rem 0' }}>
                <h4 style={{ margin: '0 0 0.25rem 0', color: '#166534', fontSize: '1rem', fontWeight: 700 }}>
                  {useIndividualRatings
                    ? `Approve ${task.isSubtask ? 'Subtask' : 'Task'} & Rate Members Individually`
                    : `Approve ${task.isSubtask ? 'Subtask' : 'Task'} & Rate Performance`}
                </h4>
                <p style={{ margin: '0 0 1rem 0', fontSize: '0.85rem', color: '#15803d' }}>
                  {useIndividualRatings
                    ? 'Assign an individual star rating and optional feedback for each member. Each person’s profile and NAAC score will only reflect their own rating.'
                    : 'Rate the quality of work for the completer. This rating will be added to their profile.'}
                </p>

                {useIndividualRatings ? (
                  <IndividualRatingsPicker
                    members={rateableMembers}
                    values={individualRatingDrafts}
                    onChange={setIndividualRatingDrafts}
                    disabled={loading}
                  />
                ) : (
                  <>
                    {/* Interactive Star Rating */}
                    <div style={{ marginBottom: '1rem' }}>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: '#166534', letterSpacing: '0.05em', marginBottom: '0.4rem' }}>
                        Star Rating (1 to 5 Stars)
                      </label>
                      <div 
                        style={{ display: 'flex', gap: '0.2rem', alignItems: 'center' }}
                        onMouseLeave={() => setHoverRating(0)}
                      >
                        {[1, 2, 3, 4, 5].map((star) => {
                          const activeValue = hoverRating || reviewRating || 0;
                          const isFilled = activeValue >= star;
                          const isHoveredTarget = hoverRating === star;
                          return (
                            <button
                              key={star}
                              type="button"
                              onClick={() => setReviewRating(star)}
                              onMouseEnter={() => setHoverRating(star)}
                              style={{
                                background: 'transparent',
                                border: 'none',
                                cursor: 'pointer',
                                padding: '0',
                                width: '32px',
                                height: '32px',
                                display: 'inline-flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                                color: isFilled ? '#eab308' : '#cbd5e1',
                              }}
                            >
                              <Star 
                                size={26} 
                                fill={isFilled ? '#eab308' : 'none'} 
                                style={{
                                  pointerEvents: 'none',
                                  transition: 'transform 0.12s ease, fill 0.12s ease, color 0.12s ease',
                                  transform: isHoveredTarget ? 'scale(1.2)' : isFilled ? 'scale(1.05)' : 'scale(1)',
                                }}
                              />
                            </button>
                          );
                        })}
                        <span style={{ marginLeft: '0.5rem', fontWeight: 700, fontSize: '0.95rem', color: '#854d0e' }}>
                          {hoverRating || reviewRating || 0} / 5 Stars
                        </span>
                      </div>
                    </div>

                    {/* Feedback comment */}
                    <div style={{ marginBottom: '1rem' }}>
                      <label style={{ display: 'block', fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', color: '#166534', letterSpacing: '0.05em', marginBottom: '0.4rem' }}>
                        Feedback & Commendations (Optional)
                      </label>
                      <textarea 
                        className="form-control" 
                        placeholder="e.g. Excellent work, delivered ahead of schedule with high quality..." 
                        value={reviewFeedback} 
                        onChange={e => setReviewFeedback(e.target.value)}
                        style={{ width: '100%', minHeight: '75px', padding: '0.75rem', borderRadius: '6px', border: '1px solid #86efac', boxSizing: 'border-box', fontFamily: 'inherit', fontSize: '0.9rem' }}
                      />
                    </div>
                  </>
                )}

                <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'flex-end' }}>
                  <button 
                    className="btn btn-success" 
                    style={{ backgroundColor: '#16a34a', color: 'white', fontWeight: 600, padding: '0.6rem 1.25rem' }}
                    onClick={() => handleReviewAction('approved')} 
                    disabled={loading}
                  >
                    {task.isSubtask ? 'Confirm & Approve Subtask' : 'Confirm & Approve Task'}
                  </button>
                  <button 
                    className="btn btn-secondary" 
                    onClick={() => setIsApproving(false)}
                    disabled={loading}
                  >
                    Cancel
                  </button>
                </div>
              </div>
            )}

            {/* Sticky Modal Bottom Action Bar */}
            <div className="tm-sticky-bottom-bar">
              
              {/* Left Actions: Edit Details / Assign Staff */}
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', flexWrap: 'wrap' }}>
                {canEdit && (
                  <button className="btn btn-secondary" onClick={() => setIsEditing(true)}>
                    Edit Details
                  </button>
                )}

                {canAssign && (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => openAssignModal('replace')}
                    style={
                      isUnassigned
                        ? { backgroundColor: '#dc2626', color: '#ffffff', borderColor: '#dc2626', fontWeight: 700 }
                        : { display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }
                    }
                  >
                    <Users size={14} />
                    <span>{isUnassigned ? 'Assign Task' : 'Change / Add Assignee'}</span>
                  </button>
                )}
              </div>

              {/* Right Actions: Review / Staff Actions */}
              <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center', marginLeft: 'auto' }}>
                
                {/* Review Actions (Approve / Reject) */}
                {canReview && !isRejecting && !isApproving && (
                  <div style={{ display: 'flex', gap: '0.5rem' }}>
                    <button 
                      className="btn btn-success" 
                      style={{ backgroundColor: '#10b981', color: 'white', fontWeight: 600, padding: '0.6rem 1.25rem' }} 
                      onClick={() => {
                        if (canRateOnApproval) {
                          if (useIndividualRatings) {
                            setIndividualRatingDrafts(initIndividualRatingsMap(rateableMembers, 5));
                          }
                          setIsApproving(true);
                        } else {
                          handleReviewAction('approved');
                        }
                      }} 
                      disabled={loading}
                    >
                      {isStageOneForward
                        ? (isCrossDeptCreator ? 'Approve & Send to Creator' : 'Approve & Send to Super Admin')
                        : 'Approve'}
                    </button>
                    <button 
                      className="btn btn-danger" 
                      style={{ backgroundColor: '#fee2e2', color: '#b91c1c', border: '1px solid #fca5a5', fontWeight: 600, padding: '0.6rem 1.25rem' }}
                      onClick={() => setIsRejecting(true)} 
                      disabled={loading}
                    >
                      Reject
                    </button>
                  </div>
                )}

                {/* Performer Staff Actions */}
                {canPerformStaffActions && !isAssigning && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', alignItems: 'flex-end' }}>
                    <div style={{ display: 'flex', gap: '0.5rem' }}>
                      {task.status === 'pending' && <button className="btn btn-primary" onClick={() => handleStatusChange('in_progress')} disabled={loading}>Start Task</button>}
                      {task.status === 'rejected' && <button className="btn btn-primary" onClick={() => handleStatusChange('in_progress')} disabled={loading}>Start Again</button>}
                      {task.status === 'in_progress' && (
                        <button 
                          className="btn btn-success tm-btn-submit-task" 
                          onClick={handleSubmitTaskClick} 
                          disabled={loading}
                        >
                          <CheckCircle2 size={16} />
                          <span>Submit Task</span>
                        </button>
                      )}
                      {task.status === 'completed' && (
                        <button 
                          className="btn btn-success tm-btn-submit-task" 
                          onClick={handleSubmitTaskClick} 
                          disabled={loading}
                        >
                          <CheckCircle2 size={16} />
                          <span>Submit for Review</span>
                        </button>
                      )}
                      {task.status === 'submitted_for_review' && !canReview && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                          <span style={{ color: '#d97706', fontWeight: 'bold' }}>Waiting for Review</span>
                          {isWithinGracePeriod && (
                            <button 
                              type="button" 
                              className="btn tm-btn-withdraw-pill"
                              onClick={() => { setWithdrawError(''); setIsConfirmWithdrawOpen(true); }}
                              disabled={isWithdrawingReview}
                              title="Withdraw submission to edit uploaded documents"
                            >
                              <RotateCcw size={13} />
                              <span>Withdraw &amp; Edit ({formatGraceRemaining(graceTimeRemainingMs)})</span>
                            </button>
                          )}
                        </div>
                      )}
                      {task.status === 'approved' && <span style={{ color: '#059669', fontWeight: 'bold' }}>Approved</span>}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </>
        ) : (
          <div className="tm-edit-form">
            <div className="tm-edit-header">
              <h3 className="tm-edit-title">Edit Task</h3>
              <p className="tm-edit-subtitle">Modify task details while it is in pending status.</p>
            </div>

            <div className="tm-edit-group">
              <label className="tm-edit-label">Title</label>
              <input 
                type="text" 
                className="tm-edit-input"
                placeholder="Enter task title..."
                value={editData.title}
                onChange={e => setEditData({...editData, title: e.target.value})}
              />
            </div>
            
            <div className="tm-edit-group">
              <label className="tm-edit-label">Description</label>
              <textarea 
                className="tm-edit-textarea"
                rows={4}
                placeholder="Enter task description..."
                value={editData.description}
                onChange={e => setEditData({...editData, description: e.target.value})}
              />
            </div>

            <div className="tm-edit-group">
              <label className="tm-edit-label">Deadline</label>
              <input 
                type="datetime-local" 
                className="tm-edit-input"
                value={editData.deadline}
                onChange={e => setEditData({...editData, deadline: e.target.value})}
              />
            </div>

            <div className="tm-edit-group">
              <label className="tm-edit-label">Priority</label>
              <select 
                className="tm-edit-input"
                value={editData.priority}
                onChange={e => setEditData({...editData, priority: e.target.value})}
              >
                <option value="">Auto (Calculate from due date)</option>
                <option value="high">🔴 High Priority</option>
                <option value="medium">🟡 Medium Priority</option>
                <option value="low">🟢 Low Priority</option>
              </select>
            </div>

            <div className="tm-edit-actions">
              <button className="tm-btn-save" onClick={handleUpdate} disabled={loading}>
                {loading ? 'Saving...' : 'Save Changes'}
              </button>
              <button className="tm-btn-cancel" onClick={() => setIsEditing(false)} disabled={loading}>
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ─── Modal 0: Change Assignee / Add Collaborators Modal ─── */}
      {isAssigning && canAssign && (() => {
        const currentMembers = getCurrentTaskMembers(task);
        const currentMemberIds = currentMembers.map((m) => m._id);
        const removedExistingCount = currentMemberIds.filter((id) => !keptExistingIds.includes(id)).length;
        const addedNewCount = selectedNewCollabIds.filter((id) => !currentMemberIds.includes(id)).length;
        const finalCollabTotal = new Set([...keptExistingIds, ...selectedNewCollabIds]).size;
        const requiresCollabAck = assignMode === 'collaborate' && addedNewCount > 0 && finalCollabTotal > 1;
        const canSubmitAssign =
          assignMode === 'replace'
            ? Boolean(assignTarget) && !(currentMemberIds.length === 1 && currentMemberIds[0] === assignTarget)
            : finalCollabTotal > 0 &&
              (addedNewCount > 0 || removedExistingCount > 0) &&
              (!requiresCollabAck || collaborativeAck);
        const filteredList = getFilteredAssignees(assignSearchQuery, assignRoleFilter, assignDeptFilter);
        const showAdvancedFilters = currentUser.role === 'super_admin' || Boolean(currentUser.canCreateSuperAdminTasks);

        return (
          <div className="tm-subtask-modal-overlay" onClick={() => !loading && setIsAssigning(false)}>
            <div
              className="tm-dialog-card"
              style={{ maxWidth: '580px', width: '95%' }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="tm-dialog-header">
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <div className="tm-dialog-icon-wrap" style={{ background: '#eef2ff', color: '#4338ca' }}>
                    <Users size={18} />
                  </div>
                  <div>
                    <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                      {isUnassigned ? 'Assign Task' : 'Change or Add Assignee'}
                    </h3>
                    <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>
                      Task #{task.taskId || ''} • {task.title}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  className="tm-dialog-close"
                  onClick={() => !loading && setIsAssigning(false)}
                >
                  &times;
                </button>
              </div>

              <div className="tm-dialog-body" style={{ gap: '0.85rem' }}>
                {/* Segmented Mode Switch */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: '0.4rem',
                    background: '#f1f5f9',
                    padding: '0.3rem',
                    borderRadius: '10px',
                    border: '1px solid #e2e8f0',
                  }}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setAssignMode('replace');
                      setAssignModalError('');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.4rem',
                      padding: '0.52rem 0.7rem',
                      borderRadius: '7px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: assignMode === 'replace' ? '#0f172a' : 'transparent',
                      color: assignMode === 'replace' ? '#ffffff' : '#475569',
                      transition: 'all 0.16s ease',
                    }}
                  >
                    <User size={14} />
                    <span>{isUnassigned ? 'Assign to One' : 'Replace Assignee'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setAssignMode('collaborate');
                      setAssignModalError('');
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: '0.4rem',
                      padding: '0.52rem 0.7rem',
                      borderRadius: '7px',
                      border: 'none',
                      fontSize: '0.82rem',
                      fontWeight: 700,
                      cursor: 'pointer',
                      background: assignMode === 'collaborate' ? '#4338ca' : 'transparent',
                      color: assignMode === 'collaborate' ? '#ffffff' : '#475569',
                      transition: 'all 0.16s ease',
                    }}
                  >
                    <Users size={14} />
                    <span>{isUnassigned ? 'Assign Collaboratively' : 'Add Collaborator'}</span>
                  </button>
                </div>

                {/* Current Assignees Box */}
                {currentMembers.length > 0 && (
                  <div
                    style={{
                      background: '#f8fafc',
                      border: '1px solid #e2e8f0',
                      borderRadius: '9px',
                      padding: '0.65rem 0.85rem',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: '0.4rem',
                      }}
                    >
                      <span style={{ fontSize: '0.73rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', letterSpacing: '0.03em' }}>
                        Currently Assigned ({currentMembers.length})
                      </span>
                      {assignMode === 'collaborate' && removedExistingCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setKeptExistingIds(currentMemberIds)}
                          style={{
                            border: 'none',
                            background: 'none',
                            color: '#4338ca',
                            fontSize: '0.73rem',
                            fontWeight: 600,
                            cursor: 'pointer',
                            padding: 0,
                          }}
                        >
                          Restore all
                        </button>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem' }}>
                      {currentMembers.map((m) => {
                        const isKept = assignMode !== 'collaborate' || keptExistingIds.includes(m._id);
                        const canRemoveThis = assignMode === 'collaborate' && isKept && finalCollabTotal > 1;
                        return (
                          <span
                            key={m._id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: '0.35rem',
                              padding: '0.24rem 0.55rem',
                              borderRadius: '999px',
                              fontSize: '0.77rem',
                              fontWeight: 600,
                              background: isKept ? '#eff6ff' : '#fef2f2',
                              color: isKept ? '#1d4ed8' : '#b91c1c',
                              border: `1px solid ${isKept ? '#bfdbfe' : '#fecaca'}`,
                              textDecoration: isKept ? 'none' : 'line-through',
                              opacity: isKept ? 1 : 0.78,
                            }}
                          >
                            <span>{resolveUserName(m) || m.name || 'User'}</span>
                            {m._roleHint && (
                              <span style={{ fontSize: '0.67rem', opacity: 0.75 }}>({m._roleHint})</span>
                            )}
                            {canRemoveThis && (
                              <button
                                type="button"
                                title={`Remove ${resolveUserName(m) || m.name}`}
                                onClick={() => {
                                  setKeptExistingIds((prev) => prev.filter((id) => id !== m._id));
                                  setAssignModalError('');
                                }}
                                style={{
                                  border: 'none',
                                  background: 'transparent',
                                  color: '#1d4ed8',
                                  cursor: 'pointer',
                                  padding: 0,
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                }}
                              >
                                <X size={12} />
                              </button>
                            )}
                            {assignMode === 'collaborate' && !isKept && (
                              <button
                                type="button"
                                title="Restore member"
                                onClick={() => setKeptExistingIds((prev) => [...prev, m._id])}
                                style={{
                                  border: 'none',
                                  background: 'transparent',
                                  color: '#b91c1c',
                                  cursor: 'pointer',
                                  padding: 0,
                                  fontSize: '0.7rem',
                                  fontWeight: 700,
                                }}
                              >
                                ↩
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}

                {/* Mode Guidance Banner */}
                {assignMode === 'replace' && currentMembers.length > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '0.5rem',
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: '8px',
                      padding: '0.55rem 0.75rem',
                      fontSize: '0.78rem',
                      color: '#92400e',
                      lineHeight: 1.4,
                    }}
                  >
                    <Info size={14} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                    <span>
                      Selecting a new user will <strong>replace</strong> the current assignee{currentMembers.length > 1 ? 's' : ''}. Previously assigned member{currentMembers.length > 1 ? 's' : ''} will receive a reassignment notice email.
                    </span>
                  </div>
                )}

                {/* Newly Selected Collaborators Chips */}
                {assignMode === 'collaborate' && selectedNewCollabIds.length > 0 && (
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                    <span style={{ fontSize: '0.73rem', fontWeight: 700, color: '#4338ca', marginRight: '0.2rem' }}>
                      Adding ({selectedNewCollabIds.length}):
                    </span>
                    {selectedNewCollabIds.map((uid) => {
                      const u = effectiveAssignees.find((a) => (a.id || a._id) === uid);
                      return (
                        <span
                          key={uid}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '0.3rem',
                            background: '#eef2ff',
                            color: '#4338ca',
                            border: '1px solid #c7d2fe',
                            borderRadius: '999px',
                            padding: '0.2rem 0.5rem',
                            fontSize: '0.76rem',
                            fontWeight: 600,
                          }}
                        >
                          <span>{u ? (resolveUserName(u) || u.name) : 'Selected User'}</span>
                          <button
                            type="button"
                            onClick={() => setSelectedNewCollabIds((prev) => prev.filter((id) => id !== uid))}
                            style={{ border: 'none', background: 'none', color: '#4338ca', cursor: 'pointer', padding: 0, display: 'inline-flex' }}
                          >
                            <X size={12} />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}

                {/* Search + Filter Controls */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  <div className="tm-dropdown-search" style={{ margin: 0 }}>
                    <Search size={14} className="tm-search-icon" />
                    <input
                      type="text"
                      placeholder={assignMode === 'collaborate' ? 'Search users to add collaboratively...' : 'Search user by name, ID, or department...'}
                      value={assignSearchQuery}
                      onChange={(e) => setAssignSearchQuery(e.target.value)}
                      style={{ padding: '0.55rem 0.75rem 0.55rem 2.1rem', borderRadius: '8px', borderColor: '#cbd5e1' }}
                      autoFocus
                    />
                  </div>
                  {showAdvancedFilters && (
                    <div className="tm-dropdown-filter-controls" style={{ padding: 0 }}>
                      <div className="tm-dept-filter-wrapper">
                        <Building2 size={13} className="tm-dept-filter-icon" />
                        <select
                          className="tm-dept-filter-select"
                          value={assignDeptFilter}
                          onChange={(e) => setAssignDeptFilter(e.target.value)}
                        >
                          <option value="all">All Departments ({effectiveAssignees.length})</option>
                          {departmentList.map((dept) => {
                            const count = effectiveAssignees.filter((a) => a.department && a.department.toLowerCase() === dept.toLowerCase()).length;
                            return (
                              <option key={dept} value={dept}>
                                {dept} {count > 0 ? `(${count})` : ''}
                              </option>
                            );
                          })}
                        </select>
                      </div>
                      <div className="tm-role-filters">
                        <button
                          type="button"
                          className={`tm-role-filter-btn ${assignRoleFilter === 'all' ? 'active' : ''}`}
                          onClick={() => setAssignRoleFilter('all')}
                        >All</button>
                        <button
                          type="button"
                          className={`tm-role-filter-btn ${assignRoleFilter === 'department_admin' ? 'active' : ''}`}
                          onClick={() => setAssignRoleFilter('department_admin')}
                        >Admins</button>
                        <button
                          type="button"
                          className={`tm-role-filter-btn ${assignRoleFilter === 'staff' ? 'active' : ''}`}
                          onClick={() => setAssignRoleFilter('staff')}
                        >Staff</button>
                      </div>
                    </div>
                  )}
                </div>

                {/* User Selection List */}
                <div
                  style={{
                    border: '1px solid #e2e8f0',
                    borderRadius: '10px',
                    maxHeight: '220px',
                    overflowY: 'auto',
                    background: '#ffffff',
                  }}
                >
                  {filteredList.length === 0 ? (
                    <div style={{ padding: '1.25rem', textAlign: 'center', color: '#64748b', fontSize: '0.84rem' }}>
                      No eligible users found.
                    </div>
                  ) : (
                    <ul className="tm-dropdown-list" style={{ maxHeight: 'none' }}>
                      {filteredList.map((a) => {
                        const userId = (a.id || a._id)?.toString();
                        const isOriginalMember = assignMode === 'collaborate' && currentMemberIds.includes(userId);
                        const isExistingKept = isOriginalMember && keptExistingIds.includes(userId);
                        const isExistingRemoved = isOriginalMember && !keptExistingIds.includes(userId);
                        const isSelected =
                          assignMode === 'replace'
                            ? assignTarget === userId
                            : selectedNewCollabIds.includes(userId);
                        const isMe = userId === currentUser.id || userId === currentUser._id;

                        return (
                          <li
                            key={userId}
                            className={`tm-dropdown-item ${isSelected ? 'selected' : ''}`}
                            style={{
                              opacity: isExistingKept ? 0.65 : isExistingRemoved ? 0.8 : 1,
                              cursor: isExistingKept ? 'default' : 'pointer',
                              background: isSelected
                                ? (assignMode === 'collaborate' ? '#eef2ff' : '#f1f5f9')
                                : isExistingRemoved
                                ? '#fef2f2'
                                : undefined,
                            }}
                            onClick={() => {
                              setAssignModalError('');
                              if (assignMode === 'replace') {
                                setAssignTarget(userId);
                              } else if (isExistingRemoved) {
                                setKeptExistingIds((prev) => [...prev, userId]);
                              } else {
                                if (isExistingKept) return;
                                setSelectedNewCollabIds((prev) =>
                                  prev.includes(userId)
                                    ? prev.filter((id) => id !== userId)
                                    : [...prev, userId]
                                );
                              }
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flex: 1, minWidth: 0 }}>
                              <input
                                type={assignMode === 'replace' ? 'radio' : 'checkbox'}
                                checked={isSelected || isExistingKept}
                                disabled={isExistingKept}
                                readOnly
                                style={{ accentColor: assignMode === 'collaborate' ? '#4338ca' : '#0f172a', cursor: isExistingKept ? 'default' : 'pointer' }}
                              />
                              <div className="tm-assignee-info">
                                <div className="tm-assignee-primary">
                                  <span className="tm-assignee-name">{isMe ? 'me' : a.name}</span>
                                  {a.role?.includes('admin') && <span className="tm-role-tag admin">Admin</span>}
                                  {a.role === 'staff' && <span className="tm-role-tag staff">Staff</span>}
                                  {isExistingKept && (
                                    <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#1d4ed8', background: '#dbeafe', padding: '0.1rem 0.4rem', borderRadius: '999px' }}>
                                      Assigned
                                    </span>
                                  )}
                                  {isExistingRemoved && (
                                    <span style={{ fontSize: '0.68rem', fontWeight: 700, color: '#b91c1c', background: '#fee2e2', padding: '0.1rem 0.4rem', borderRadius: '999px' }}>
                                      Removed (click to restore)
                                    </span>
                                  )}
                                </div>
                                {a.department && <span className="tm-assignee-dept">{a.department}</span>}
                              </div>
                            </div>
                            <span className="tm-assignee-role">ID: {a.universityId || 'N/A'}</span>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>

                {/* Mandatory Collaborative Notice & Acknowledgement */}
                {assignMode === 'collaborate' && (requiresCollabAck || currentMembers.length === 0) && (
                  <div
                    style={{
                      background: '#eef2ff',
                      border: `1.5px solid ${collaborativeAck ? '#4338ca' : '#a5b4fc'}`,
                      borderRadius: '10px',
                      padding: '0.75rem 0.9rem',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: '0.5rem',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.5rem', fontSize: '0.8rem', color: '#312e81', lineHeight: 1.45 }}>
                      <Users size={15} style={{ flexShrink: 0, marginTop: '0.12rem', color: '#4338ca' }} />
                      <span>
                        <strong>Collaborative (Shared) Task:</strong> Adding more than one person makes this task collaborative. <strong>Any one of the assigned members</strong> can upload deliverables and <strong>submit it for review</strong>.
                      </span>
                    </div>
                    {requiresCollabAck && (
                      <label
                        style={{
                          display: 'flex',
                          alignItems: 'flex-start',
                          gap: '0.5rem',
                          fontSize: '0.8rem',
                          fontWeight: 600,
                          color: '#1e1b4b',
                          cursor: 'pointer',
                          paddingTop: '0.2rem',
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={collaborativeAck}
                          onChange={(e) => {
                            setCollaborativeAck(e.target.checked);
                            if (e.target.checked) setAssignModalError('');
                          }}
                          style={{ marginTop: '0.15rem', accentColor: '#4338ca', cursor: 'pointer' }}
                        />
                        <span>
                          I confirm that added member{addedNewCount === 1 ? '' : 's'} will be assigned collaboratively and any one of them can submit this task for review.
                        </span>
                      </label>
                    )}
                  </div>
                )}

                {assignMode === 'collaborate' && !requiresCollabAck && removedExistingCount > 0 && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'flex-start',
                      gap: '0.5rem',
                      background: '#fffbeb',
                      border: '1px solid #fde68a',
                      borderRadius: '8px',
                      padding: '0.55rem 0.75rem',
                      fontSize: '0.78rem',
                      color: '#92400e',
                      lineHeight: 1.4,
                    }}
                  >
                    <Info size={14} style={{ flexShrink: 0, marginTop: '0.1rem' }} />
                    <span>
                      {removedExistingCount} removed member{removedExistingCount === 1 ? '' : 's'} will receive a reassignment notice email.
                      {finalCollabTotal === 1 ? ' This task will switch back to an individual assignment.' : ''}
                    </span>
                  </div>
                )}

                {assignModalError && (
                  <div className="tm-dialog-error">
                    <AlertCircle size={14} /> {assignModalError}
                  </div>
                )}
              </div>

              <div className="tm-dialog-footer">
                <button
                  type="button"
                  className="tm-btn-cancel"
                  onClick={() => setIsAssigning(false)}
                  disabled={loading}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="tm-btn-primary"
                  style={{
                    backgroundColor: assignMode === 'collaborate' ? '#4338ca' : '#0f172a',
                    borderColor: assignMode === 'collaborate' ? '#4338ca' : '#0f172a',
                    color: '#ffffff',
                  }}
                  onClick={handleAssign}
                  disabled={!canSubmitAssign || loading}
                >
                  {loading ? <Loader2 size={14} className="tm-spin" /> : <Check size={14} />}
                  <span>
                    {assignMode === 'replace'
                      ? (isUnassigned ? 'Assign Task' : 'Replace Assignee')
                      : (addedNewCount > 0
                          ? `Add ${addedNewCount} Collaborator${addedNewCount === 1 ? '' : 's'}`
                          : 'Save Team Changes')}
                  </span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ─── Modal 1: Super Admin Direct Extend Deadline Modal ─── */}
      {isDirectExtendOpen && (
        <div className="tm-subtask-modal-overlay" onClick={() => !directExtendLoading && setIsDirectExtendOpen(false)}>
          <div className="tm-dialog-card" onClick={e => e.stopPropagation()}>
            <div className="tm-dialog-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <div className="tm-dialog-icon-wrap" style={{ background: '#eff6ff', color: '#2563eb' }}>
                  <Calendar size={18} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>Extend Task Deadline</h3>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>Task #{task.taskId || ''} • {task.title}</p>
                </div>
              </div>
              <button 
                type="button" 
                className="tm-dialog-close" 
                onClick={() => !directExtendLoading && setIsDirectExtendOpen(false)}
              >
                &times;
              </button>
            </div>

            <div className="tm-dialog-body">
              <div className="tm-dialog-current-deadline-box">
                <span className="tm-dialog-meta-label">Current Deadline:</span>
                <span className="tm-dialog-meta-val">{formatDateTimeDDMMYYYY(task.deadline)}</span>
              </div>

              <div>
                <label className="tm-dialog-field-label">Quick Presets</label>
                <div className="tm-preset-chips-row">
                  {[
                    { label: '+1 Day', days: 1 },
                    { label: '+3 Days', days: 3 },
                    { label: '+1 Week', days: 7 },
                    { label: '+2 Weeks', days: 14 }
                  ].map(preset => (
                    <button
                      key={preset.label}
                      type="button"
                      className="tm-preset-chip"
                      onClick={() => setDirectExtendDeadline(addDaysToDeadline(task.deadline, preset.days))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="tm-dialog-field-label">New Deadline *</label>
                <input
                  type="datetime-local"
                  className="tm-dialog-input"
                  value={directExtendDeadline}
                  onChange={(e) => setDirectExtendDeadline(e.target.value)}
                />
              </div>

              <div>
                <label className="tm-dialog-field-label">Reason / Remarks (Optional)</label>
                <textarea
                  className="tm-dialog-input"
                  rows={2}
                  value={directExtendReason}
                  onChange={(e) => setDirectExtendReason(e.target.value)}
                  placeholder="e.g., Extension granted for university NAAC audit preparation"
                />
              </div>

              {directExtendError && (
                <div className="tm-dialog-error">
                  <AlertCircle size={14} /> {directExtendError}
                </div>
              )}
            </div>

            <div className="tm-dialog-footer">
              <button
                type="button"
                className="tm-btn-cancel"
                onClick={() => setIsDirectExtendOpen(false)}
                disabled={directExtendLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                className="tm-btn-primary tm-btn-update-deadline"
                onClick={handleSubmitDirectExtend}
                disabled={directExtendLoading || !directExtendDeadline}
              >
                {directExtendLoading ? <Loader2 size={14} className="tm-spin" /> : <Check size={14} />}
                Update Deadline
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Modal 2: Assignee Request Extension Modal ─── */}
      {isRequestExtensionOpen && (
        <div className="tm-subtask-modal-overlay" onClick={() => !reqExtLoading && setIsRequestExtensionOpen(false)}>
          <div className="tm-dialog-card" onClick={e => e.stopPropagation()}>
            <div className="tm-dialog-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <div className="tm-dialog-icon-wrap" style={{ background: '#eef2ff', color: '#4f46e5' }}>
                  <CalendarPlus size={18} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>Request Deadline Extension</h3>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>Task #{task.taskId || ''} • {task.title}</p>
                </div>
              </div>
              <button 
                type="button" 
                className="tm-dialog-close" 
                onClick={() => !reqExtLoading && setIsRequestExtensionOpen(false)}
              >
                &times;
              </button>
            </div>

            <div className="tm-dialog-body">
              <div className="tm-dialog-info-box" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                <Info size={16} style={{ flexShrink: 0, color: '#0284c7' }} />
                <span>Your request will be reviewed by your Department Admin and forwarded to Super Admin for final approval.</span>
              </div>

              <div className="tm-dialog-current-deadline-box">
                <span className="tm-dialog-meta-label">Current Deadline:</span>
                <span className="tm-dialog-meta-val">{formatDateTimeDDMMYYYY(task.deadline)}</span>
              </div>

              <div>
                <label className="tm-dialog-field-label">Quick Presets</label>
                <div className="tm-preset-chips-row">
                  {[
                    { label: '+1 Day', days: 1 },
                    { label: '+3 Days', days: 3 },
                    { label: '+1 Week', days: 7 }
                  ].map(preset => (
                    <button
                      key={preset.label}
                      type="button"
                      className="tm-preset-chip"
                      onClick={() => setReqExtDeadline(addDaysToDeadline(task.deadline, preset.days))}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="tm-dialog-field-label">Proposed New Deadline *</label>
                <input
                  type="datetime-local"
                  className="tm-dialog-input"
                  value={reqExtDeadline}
                  min={formatToLocalDateTimeInput(task.deadline)}
                  onChange={(e) => setReqExtDeadline(e.target.value)}
                />
              </div>

              <div>
                <label className="tm-dialog-field-label">Reason / Justification *</label>
                <textarea
                  className="tm-dialog-input"
                  rows={3}
                  value={reqExtReason}
                  onChange={(e) => setReqExtReason(e.target.value)}
                  placeholder="Explain why you need an extension (e.g., waiting for external vendor API, additional data collection required...)"
                />
              </div>

              {reqExtError && (
                <div className="tm-dialog-error">
                  <AlertCircle size={14} /> {reqExtError}
                </div>
              )}
            </div>

            <div className="tm-dialog-footer">
              <button
                type="button"
                className="tm-btn-cancel"
                onClick={() => setIsRequestExtensionOpen(false)}
                disabled={reqExtLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                className="tm-btn-primary tm-btn-submit-req"
                onClick={handleSubmitRequestExtension}
                disabled={reqExtLoading || !reqExtDeadline || !reqExtReason.trim()}
              >
                {reqExtLoading ? <Loader2 size={14} className="tm-spin" /> : <Send size={14} />}
                Submit Request
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ─── Modal 3: Review / Endorse / Custom Date Modal ─── */}
      {isReviewExtensionOpen && (
        <div className="tm-subtask-modal-overlay" onClick={() => !reviewLoading && setIsReviewExtensionOpen(false)}>
          <div className="tm-dialog-card" onClick={e => e.stopPropagation()}>
            <div className="tm-dialog-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <div className="tm-dialog-icon-wrap" style={{
                  background: reviewAction === 'reject' ? '#fee2e2' : reviewAction === 'endorse' ? '#eff6ff' : '#ecfdf5',
                  color: reviewAction === 'reject' ? '#dc2626' : reviewAction === 'endorse' ? '#2563eb' : '#059669'
                }}>
                  {reviewAction === 'reject' ? <XCircle size={18} /> : reviewAction === 'endorse' ? <CheckCheck size={18} /> : <CheckCircle2 size={18} />}
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                    {reviewAction === 'reject' ? 'Reject Extension Request' : reviewAction === 'endorse' ? 'Endorse & Forward to Super Admin' : 'Approve Deadline Extension'}
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>Task #{task.taskId || ''} • {task.title}</p>
                </div>
              </div>
              <button 
                type="button" 
                className="tm-dialog-close" 
                onClick={() => !reviewLoading && setIsReviewExtensionOpen(false)}
              >
                &times;
              </button>
            </div>

            <div className="tm-dialog-body">
              {reviewAction === 'approve' && (
                <div>
                  <label className="tm-dialog-field-label">Approved Deadline *</label>
                  <input
                    type="datetime-local"
                    className="tm-dialog-input"
                    value={reviewCustomDeadline}
                    onChange={(e) => setReviewCustomDeadline(e.target.value)}
                  />
                  <span style={{ fontSize: '0.75rem', color: '#64748b', display: 'block', marginTop: '0.25rem' }}>
                    Assignee requested: {formatDateTimeDDMMYYYY(task.extensionRequest?.requestedDeadline)}
                  </span>
                </div>
              )}

              <div>
                <label className="tm-dialog-field-label">
                  {reviewAction === 'reject' ? 'Rejection Reason *' : 'Remarks / Recommendation Note (Optional)'}
                </label>
                <textarea
                  className="tm-dialog-input"
                  rows={3}
                  value={reviewRemarks}
                  onChange={(e) => setReviewRemarks(e.target.value)}
                  placeholder={
                    reviewAction === 'reject'
                      ? 'Specify why this extension request cannot be approved...'
                      : 'Add any recommendation notes or context for the Super Admin...'
                  }
                />
              </div>

              {reviewError && (
                <div className="tm-dialog-error">
                  <AlertCircle size={14} /> {reviewError}
                </div>
              )}
            </div>

            <div className="tm-dialog-footer">
              <button
                type="button"
                className="tm-btn-cancel"
                onClick={() => setIsReviewExtensionOpen(false)}
                disabled={reviewLoading}
              >
                Cancel
              </button>
              <button
                type="button"
                className={`tm-btn-primary ${reviewAction === 'reject' ? 'tm-btn-danger' : reviewAction === 'endorse' ? 'tm-btn-endorse' : 'tm-btn-approve'}`}
                onClick={handleSubmitReviewAction}
                disabled={reviewLoading || (reviewAction === 'reject' && !reviewRemarks.trim())}
              >
                {reviewLoading ? <Loader2 size={14} className="tm-spin" /> : <Check size={14} />}
                {reviewAction === 'reject' ? 'Confirm Rejection' : reviewAction === 'endorse' ? 'Forward to Super Admin' : 'Confirm Approval'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Submit Task for Review Confirmation Dialog Modal */}
      {isSubmittingReview && (
        <div className="tm-subtask-modal-overlay" onClick={() => { setIsSubmittingReview(false); setReviewFiles([]); setFileError(''); }}>
          <div className="tm-dialog-card" style={{ maxWidth: '540px', width: '100%' }} onClick={(e) => e.stopPropagation()}>
            <div className="tm-dialog-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <div className="tm-dialog-icon-wrap" style={{ backgroundColor: '#d1fae5', color: '#059669' }}>
                  <CheckCircle2 size={20} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                    Submit Task for Review
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>Task #{task.taskId} • {task.title}</p>
                </div>
              </div>
              <button 
                type="button" 
                className="tm-dialog-close" 
                onClick={() => { setIsSubmittingReview(false); setReviewFiles([]); setFileError(''); }}
              >
                &times;
              </button>
            </div>

            <div className="tm-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              {/* Summary of attached deliverables */}
              {task.completionAttachments && task.completionAttachments.length > 0 ? (
                <div style={{ backgroundColor: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: '8px', padding: '0.75rem 0.95rem', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <CheckCircle2 size={16} color="#059669" style={{ flexShrink: 0 }} />
                  <span style={{ fontSize: '0.84rem', color: '#166534', fontWeight: 600 }}>
                    {task.completionAttachments.length} deliverable file{task.completionAttachments.length !== 1 ? 's' : ''} already attached and will be submitted for review.
                  </span>
                </div>
              ) : (
                <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fef3c7', borderRadius: '8px', padding: '0.75rem 0.95rem', display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
                  <AlertCircle size={16} color="#d97706" style={{ flexShrink: 0 }} />
                  <span style={{ fontSize: '0.82rem', color: '#92400e' }}>
                    No deliverables attached yet. You can attach proofs below or submit directly.
                  </span>
                </div>
              )}

              {task.requiredCompletionExtensions && task.requiredCompletionExtensions.length > 0 && (
                <div style={{ fontSize: '0.78rem', color: '#64748b' }}>
                  Required file formats: <strong>{task.requiredCompletionExtensions.join(', ')}</strong>
                </div>
              )}

              {/* Upload input for additional files */}
              <div>
                <label className="tm-dialog-field-label" style={{ marginBottom: '0.35rem' }}>
                  Attach Additional Completion File (Optional)
                </label>
                <input 
                  type="file" 
                  multiple 
                  ref={reviewFileInputRef}
                  style={{ display: 'none' }}
                  accept={task.requiredCompletionExtensions?.length ? task.requiredCompletionExtensions.join(',') : '*/*'}
                  onChange={async (e) => {
                    if (e.target.files) {
                      const selected = Array.from(e.target.files);
                      const compressed = await compressFiles(selected);
                      const oversized = compressed.filter(f => f.size > MAX_FILE_SIZE_BYTES);
                      if (oversized.length > 0) {
                        setFileError(`File "${oversized[0].name}" (${(oversized[0].size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_FILE_SIZE_MB}MB limit. Please select files ${MAX_FILE_SIZE_MB}MB or smaller.`);
                        if (reviewFileInputRef.current) reviewFileInputRef.current.value = '';
                        return;
                      }
                      if (task.requiredCompletionExtensions?.length) {
                        const invalid = compressed.filter(f => {
                          const parts = f.name.split('.');
                          if (parts.length < 2) return true;
                          const ext = '.' + parts.pop()?.toLowerCase();
                          return !task.requiredCompletionExtensions.includes(ext);
                        });
                        if (invalid.length > 0) {
                          setFileError(`Invalid format: ${invalid.map(f=>f.name).join(', ')}. Allowed: ${task.requiredCompletionExtensions.join(', ')}`);
                          if (reviewFileInputRef.current) reviewFileInputRef.current.value = '';
                          return;
                        }
                      }
                      setFileError('');
                      setReviewFiles(prev => [...prev, ...compressed]);
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => reviewFileInputRef.current?.click()}
                  style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '0.45rem', padding: '0.55rem' }}
                >
                  <FolderUp size={14} />
                  <span>{reviewFiles.length > 0 ? 'Add Another File' : 'Choose Files to Attach'}</span>
                </button>

                {reviewFiles.length > 0 && (
                  <div style={{ marginTop: '0.6rem', display: 'flex', flexDirection: 'column', gap: '0.35rem' }}>
                    {reviewFiles.map((f, i) => (
                      <div key={i} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.4rem 0.65rem', backgroundColor: '#f1f5f9', borderRadius: '6px', fontSize: '0.8rem' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '340px' }}>{f.name}</span>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                          <span style={{ color: '#64748b', fontSize: '0.74rem' }}>({(f.size / 1024).toFixed(0)} KB)</span>
                          <button
                            type="button"
                            onClick={() => setReviewFiles(prev => prev.filter((_, idx) => idx !== i))}
                            style={{ background: 'none', border: 'none', color: '#dc2626', cursor: 'pointer', fontSize: '1rem', lineHeight: 1 }}
                          >&times;</button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {fileError && (
                  <div className="tm-dialog-error" style={{ marginTop: '0.5rem' }}>
                    <AlertCircle size={14} /> <span>{fileError}</span>
                  </div>
                )}
              </div>
            </div>

            <div className="tm-dialog-footer">
              <button 
                type="button" 
                className="tm-btn-cancel" 
                onClick={() => { setIsSubmittingReview(false); setReviewFiles([]); setFileError(''); }}
                disabled={loading}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-success"
                style={{ backgroundColor: '#10b981', color: '#ffffff', fontWeight: 700, padding: '0.6rem 1.25rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem', borderRadius: '8px', cursor: 'pointer' }}
                onClick={handleSubmitReview}
                disabled={loading}
              >
                {loading ? <Loader2 size={14} className="tm-spin" /> : <CheckCircle2 size={14} />}
                <span>Confirm &amp; Submit Task</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Confirm Withdraw Review Submission Modal */}
      {isConfirmWithdrawOpen && (
        <div className="tm-subtask-modal-overlay" onClick={() => { if (!isWithdrawingReview) { setIsConfirmWithdrawOpen(false); setWithdrawError(''); } }}>
          <div className="tm-dialog-card" style={{ maxWidth: '480px', width: '100%' }} onClick={(e) => e.stopPropagation()}>
            <div className="tm-dialog-header">
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                <div className="tm-dialog-icon-wrap" style={{ backgroundColor: '#fef3c7', color: '#d97706' }}>
                  <RotateCcw size={20} />
                </div>
                <div>
                  <h3 style={{ margin: 0, fontSize: '1.05rem', fontWeight: 700, color: '#0f172a' }}>
                    Withdraw Submission to Edit?
                  </h3>
                  <p style={{ margin: 0, fontSize: '0.78rem', color: '#64748b' }}>Task #{task.taskId} • {task.title}</p>
                </div>
              </div>
              <button 
                type="button" 
                className="tm-dialog-close" 
                onClick={() => { if (!isWithdrawingReview) { setIsConfirmWithdrawOpen(false); setWithdrawError(''); } }}
                disabled={isWithdrawingReview}
              >
                &times;
              </button>
            </div>

            <div className="tm-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
              <div style={{ backgroundColor: '#fffbeb', border: '1px solid #fef3c7', borderRadius: '8px', padding: '0.85rem 1rem', display: 'flex', alignItems: 'flex-start', gap: '0.65rem' }}>
                <Clock size={18} color="#d97706" style={{ flexShrink: 0, marginTop: '2px' }} />
                <div style={{ fontSize: '0.84rem', color: '#92400e', lineHeight: 1.45 }}>
                  You have <strong>{formatGraceRemaining(graceTimeRemainingMs)}</strong> remaining in your 2-hour edit window.
                </div>
              </div>

              <p style={{ margin: 0, fontSize: '0.88rem', color: '#334155', lineHeight: 1.5 }}>
                Withdrawing will return this task back to <strong>In Progress</strong>. You will be able to remove uploaded files, upload new or corrected documents, and submit for review again.
              </p>

              {withdrawError && (
                <div className="tm-file-alert error">
                  <div className="tm-alert-content">
                    <AlertCircle size={13} className="tm-alert-icon" />
                    <span>{withdrawError}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="tm-dialog-footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
              <button
                type="button"
                className="tm-btn-cancel"
                onClick={() => { setIsConfirmWithdrawOpen(false); setWithdrawError(''); }}
                disabled={isWithdrawingReview}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-warning"
                style={{ backgroundColor: '#d97706', color: '#ffffff', fontWeight: 700, padding: '0.6rem 1.25rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                onClick={handleWithdrawReviewSubmission}
                disabled={isWithdrawingReview}
              >
                {isWithdrawingReview ? <Loader2 size={14} className="tm-spin" /> : <RotateCcw size={14} />}
                <span>Confirm &amp; Withdraw</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Put on Hold Confirmation Dialog */}
      {showHoldModal && (
        <div className="tm-dialog-overlay" onClick={() => !isHoldingTask && setShowHoldModal(false)}>
          <div className="tm-dialog-box" style={{ maxWidth: '470px', width: '92%' }} onClick={e => e.stopPropagation()}>
            <div className="tm-dialog-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                <PauseCircle size={18} color="#0d9488" />
                <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700, color: '#0f172a' }}>
                  Put Task On Hold
                </h3>
              </div>
              <button
                type="button"
                className="tm-dialog-close-btn"
                onClick={() => setShowHoldModal(false)}
                disabled={isHoldingTask}
              >
                <X size={16} />
              </button>
            </div>

            <div className="tm-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
              <div style={{ backgroundColor: '#f2fcfb', border: '1px solid #99f6e4', borderRadius: '8px', padding: '0.75rem', fontSize: '0.84rem', color: '#115e59', lineHeight: 1.45 }}>
                Task <strong>#{task.taskId}</strong> will move from <strong>{task.status.replace(/_/g, ' ').toUpperCase()}</strong> to <strong>ON HOLD</strong>. Automated 3-day and daily overdue reminder mails will stop until resumed.
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: '#334155', marginBottom: '0.35rem' }}>
                  Reason / Note (Optional)
                </label>
                <textarea
                  rows={2}
                  value={holdReason}
                  onChange={e => setHoldReason(e.target.value)}
                  placeholder="e.g., Awaiting committee approval or schedule confirmation..."
                  style={{ width: '100%', padding: '0.55rem 0.7rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem', fontFamily: 'inherit', resize: 'vertical' }}
                />
              </div>

              {subtasks.some(st => !['completed', 'approved', 'on_hold'].includes(st.status)) && (
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.83rem', color: '#334155', cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={holdSubtasks}
                    onChange={e => setHoldSubtasks(e.target.checked)}
                  />
                  <span>Also place active subtasks On Hold (stops their reminder mails too)</span>
                </label>
              )}

              {holdError && (
                <div className="tm-file-alert error">
                  <div className="tm-alert-content">
                    <AlertCircle size={13} className="tm-alert-icon" />
                    <span>{holdError}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="tm-dialog-footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
              <button
                type="button"
                className="tm-btn-cancel"
                onClick={() => setShowHoldModal(false)}
                disabled={isHoldingTask}
              >
                Cancel
              </button>
              <button
                type="button"
                style={{ backgroundColor: '#14b8a6', color: '#ffffff', fontWeight: 700, padding: '0.6rem 1.2rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                onClick={handleConfirmHoldTask}
                disabled={isHoldingTask}
              >
                {isHoldingTask ? <Loader2 size={14} className="tm-spin" /> : <PauseCircle size={14} />}
                <span>Confirm Put on Hold</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Resume Task Dialog (Auto-Shift Deadline + Manual Override) */}
      {showResumeModal && (() => {
        const { shiftDays, durationLabel, originalInput, autoShiftedInput } = getHoldMetrics();
        const isDeadlineModified = Boolean(resumeDeadlineInput && resumeDeadlineInput !== originalInput);

        return (
          <div className="tm-dialog-overlay" onClick={() => !isResumingTask && setShowResumeModal(false)}>
            <div className="tm-dialog-box" style={{ maxWidth: '500px', width: '92%' }} onClick={e => e.stopPropagation()}>
              <div className="tm-dialog-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <PlayCircle size={18} color="#0d9488" />
                  <h3 style={{ margin: 0, fontSize: '1.02rem', fontWeight: 700, color: '#0f172a' }}>
                    Resume Task #{task.taskId}
                  </h3>
                </div>
                <button
                  type="button"
                  className="tm-dialog-close-btn"
                  onClick={() => setShowResumeModal(false)}
                  disabled={isResumingTask}
                >
                  <X size={16} />
                </button>
              </div>

              <div className="tm-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
                <div style={{ backgroundColor: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: '8px', padding: '0.75rem', fontSize: '0.83rem', color: '#334155', lineHeight: 1.5 }}>
                  <div>
                    <strong>Hold Duration:</strong> {durationLabel} • <strong>Will Restore To:</strong>{' '}
                    <span style={{ color: '#0f766e', fontWeight: 700 }}>
                      {(task.previousStatus || 'pending').replace(/_/g, ' ').toUpperCase()}
                    </span>
                  </div>
                  <div style={{ marginTop: '0.2rem', color: '#64748b' }}>
                    Original Deadline: <strong>{formatDateTimeDDMMYYYY(task.deadline)}</strong>
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: '#334155', marginBottom: '0.45rem' }}>
                    Deadline Adjustment
                  </label>
                  <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.65rem' }}>
                    <button
                      type="button"
                      onClick={() => {
                        setResumeDeadlineMode('auto_shift');
                        setResumeDeadlineInput(autoShiftedInput);
                      }}
                      style={{
                        flex: '1 1 auto',
                        padding: '0.45rem 0.7rem',
                        borderRadius: '7px',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        border: resumeDeadlineMode === 'auto_shift' ? '1px solid #14b8a6' : '1px solid #cbd5e1',
                        backgroundColor: resumeDeadlineMode === 'auto_shift' ? '#f0fdfa' : '#ffffff',
                        color: resumeDeadlineMode === 'auto_shift' ? '#0f766e' : '#475569'
                      }}
                    >
                      Auto-Shift ({shiftDays > 0 ? `+${shiftDays}d` : 'exact hold'})
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        setResumeDeadlineMode('keep');
                        setResumeDeadlineInput(originalInput);
                      }}
                      style={{
                        flex: '1 1 auto',
                        padding: '0.45rem 0.7rem',
                        borderRadius: '7px',
                        fontSize: '0.8rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        border: resumeDeadlineMode === 'keep' ? '1px solid #14b8a6' : '1px solid #cbd5e1',
                        backgroundColor: resumeDeadlineMode === 'keep' ? '#f0fdfa' : '#ffffff',
                        color: resumeDeadlineMode === 'keep' ? '#0f766e' : '#475569'
                      }}
                    >
                      Keep Original Deadline
                    </button>
                  </div>

                  <label style={{ display: 'block', fontSize: '0.78rem', fontWeight: 600, color: '#475569', marginBottom: '0.3rem' }}>
                    Resumed Deadline (Manual Input / Edit)
                  </label>
                  <input
                    type="datetime-local"
                    value={resumeDeadlineInput}
                    onChange={e => {
                      setResumeDeadlineInput(e.target.value);
                      setResumeDeadlineMode('manual');
                    }}
                    style={{ width: '100%', padding: '0.55rem 0.7rem', borderRadius: '8px', border: '1px solid #99f6e4', fontSize: '0.86rem', backgroundColor: '#ffffff' }}
                  />
                  <div style={{ fontSize: '0.76rem', color: isDeadlineModified ? '#0d9488' : '#64748b', marginTop: '0.3rem', fontWeight: 500 }}>
                    {isDeadlineModified
                      ? `Updated deadline: ${formatDateTimeDDMMYYYY(new Date(resumeDeadlineInput))}`
                      : 'Original deadline will be kept unchanged.'}
                  </div>
                </div>

                <div>
                  <label style={{ display: 'block', fontSize: '0.82rem', fontWeight: 600, color: '#334155', marginBottom: '0.35rem' }}>
                    Resume Note (Optional)
                  </label>
                  <input
                    type="text"
                    value={resumeReason}
                    onChange={e => setResumeReason(e.target.value)}
                    placeholder="e.g., Approval received, resuming work"
                    style={{ width: '100%', padding: '0.55rem 0.7rem', borderRadius: '8px', border: '1px solid #cbd5e1', fontSize: '0.85rem' }}
                  />
                </div>

                {subtasks.some(st => st.status === 'on_hold') && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.83rem', color: '#334155', cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={resumeSubtasks}
                      onChange={e => setResumeSubtasks(e.target.checked)}
                    />
                    <span>Also resume held subtasks (adjusting their deadlines proportionally)</span>
                  </label>
                )}

                {resumeError && (
                  <div className="tm-file-alert error">
                    <div className="tm-alert-content">
                      <AlertCircle size={13} className="tm-alert-icon" />
                      <span>{resumeError}</span>
                    </div>
                  </div>
                )}
              </div>

              <div className="tm-dialog-footer" style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
                <button
                  type="button"
                  className="tm-btn-cancel"
                  onClick={() => setShowResumeModal(false)}
                  disabled={isResumingTask}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  style={{ backgroundColor: '#14b8a6', color: '#ffffff', fontWeight: 700, padding: '0.6rem 1.25rem', display: 'inline-flex', alignItems: 'center', gap: '0.45rem', borderRadius: '8px', border: 'none', cursor: 'pointer' }}
                  onClick={handleConfirmResumeTask}
                  disabled={isResumingTask}
                >
                  {isResumingTask ? <Loader2 size={14} className="tm-spin" /> : <PlayCircle size={14} />}
                  <span>Resume Task</span>
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* In-App Verification Modal to Delete Task */}
      <ConfirmDeleteModal 
        isOpen={showDeleteConfirm}
        taskId={task.taskId}
        taskTitle={task.title}
        subtaskCount={subtasks?.length || 0}
        isDeleting={loading}
        onConfirm={handleConfirmDeleteModal}
        onCancel={() => setShowDeleteConfirm(false)}
      />
    </div>
  );
};

export default TaskModal;
