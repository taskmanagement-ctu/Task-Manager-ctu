import React, { useState, useRef, useEffect } from 'react';
import { History, Clock, UploadCloud, Plus, ArrowRight, ChevronDown, ChevronUp, ArrowLeft, X, Search, Building2, Users, AlertTriangle, CheckCircle2, RotateCcw } from 'lucide-react';
import { api } from '../services/api';
import { getAutoPriorityFromDeadline } from '../utils/taskUrgency';
import './CreateTaskView.css';

// Auto-compress image files to ~500KB max
const compressImage = (file: File, maxSizeKB: number = 500): Promise<File> => {
  return new Promise((resolve) => {
    // Only compress image files
    if (!file.type.startsWith('image/')) {
      resolve(file);
      return;
    }
    // If already small enough, skip
    if (file.size <= maxSizeKB * 1024) {
      resolve(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (e) => {
      const img = new Image();
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let { width, height } = img;

        // Scale down if very large
        const maxDimension = 1920;
        if (width > maxDimension || height > maxDimension) {
          const ratio = Math.min(maxDimension / width, maxDimension / height);
          width = Math.round(width * ratio);
          height = Math.round(height * ratio);
        }

        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d')!;
        ctx.drawImage(img, 0, 0, width, height);

        // Try progressively lower quality
        let quality = 0.8;
        const tryCompress = () => {
          canvas.toBlob(
            (blob) => {
              if (!blob) { resolve(file); return; }
              if (blob.size > maxSizeKB * 1024 && quality > 0.1) {
                quality -= 0.1;
                tryCompress();
              } else {
                const compressed = new File([blob], file.name, {
                  type: 'image/jpeg',
                  lastModified: Date.now(),
                });
                resolve(compressed);
              }
            },
            'image/jpeg',
            quality
          );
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

const formatDateTimeDDMMYYYY = (dateString?: string | Date) => {
  if (!dateString) return '';
  const d = new Date(dateString);
  if (isNaN(d.getTime())) return '';
  const day = String(d.getDate()).padStart(2, '0');
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const year = d.getFullYear();
  const hours = String(d.getHours()).padStart(2, '0');
  const mins = String(d.getMinutes()).padStart(2, '0');
  return `${day}/${month}/${year}, ${hours}:${mins}`;
};

interface CreateTaskViewProps {
  onSubmit: (taskData: any) => Promise<any>;
  onCancel: () => void;
  availableAssignees: any[];
  departments?: any[];
  preselectedParentTask?: string | null;
  currentUser?: any;
}

const CreateTaskView: React.FC<CreateTaskViewProps> = ({ onSubmit, onCancel, availableAssignees, departments = [], preselectedParentTask, currentUser }) => {
  const [loading, setLoading] = useState(false);
  const [isSubtaskMode, setIsSubtaskMode] = useState(!!preselectedParentTask);
  const [parentTaskId, setParentTaskId] = useState(preselectedParentTask || '');
  
  const [tasksToCreate, setTasksToCreate] = useState<Array<{
    title: string;
    description: string;
    deadline: string;
    assignedTo: string[];
    assignmentMode?: 'individual' | 'shared';
    files: File[];
    requiredExtensions: string[];
    priority?: 'low' | 'medium' | 'high';
    isPriorityOverridden?: boolean;
  }>>([
    {
      title: '',
      description: '',
      deadline: '',
      assignedTo: [],
      assignmentMode: 'individual',
      files: [],
      requiredExtensions: [],
      priority: undefined,
      isPriorityOverridden: false
    }
  ]);
  const [activeTab, setActiveTab] = useState(0);
  const [assigneeError, setAssigneeError] = useState('');

  // Standard document, sheet, slide, and image formats
  const availableExtensions = [
    '.pdf', '.docx', '.xlsx', '.pptx', '.csv', 
    '.jpg', '.png', 
    '.zip'
  ];

  // Inline subtasks for Main Task creation matching Screenshot 2
  const [inlineSubtasks, setInlineSubtasks] = useState<Array<{
    title: string;
    description: string;
    deadline: string;
    assignedTo: string[];
    assignmentMode?: 'individual' | 'shared';
  }>>([
    {
      title: '',
      description: '',
      deadline: '',
      assignedTo: [],
      assignmentMode: 'individual'
    }
  ]);
  const [activeInlineSubtaskTab, setActiveInlineSubtaskTab] = useState(0);

  // State for inline subtask assignee dropdown
  const [isInlineAssignDropdownOpen, setIsInlineAssignDropdownOpen] = useState(false);
  const [inlineAssignSearchQuery, setInlineAssignSearchQuery] = useState('');
  const [inlineAssignRoleFilter, setInlineAssignRoleFilter] = useState<'all' | 'admin' | 'staff' | 'team'>('all');
  const [inlineAssignDeptFilter, setInlineAssignDeptFilter] = useState<string>('all');
  const [isInlineChipsExpanded, setIsInlineChipsExpanded] = useState(false);
  const [isSubtasksExpanded, setIsSubtasksExpanded] = useState(false);
  const [fileSizeError, setFileSizeError] = useState('');
  const inlineAssignDropdownRef = useRef<HTMLDivElement>(null);

  const handleAddInlineSubtask = () => {
    const parentDeadline = tasksToCreate[activeTab]?.deadline || '';
    setInlineSubtasks(prev => [
      ...prev,
      {
        title: '',
        description: '',
        deadline: parentDeadline,
        assignedTo: [],
        assignmentMode: 'individual'
      }
    ]);
    setActiveInlineSubtaskTab(inlineSubtasks.length);
    setIsSubtasksExpanded(true);
  };

  const handleRemoveInlineSubtask = (index: number) => {
    setInlineSubtasks(prev => {
      const updated = prev.filter((_, i) => i !== index);
      if (activeInlineSubtaskTab >= updated.length) {
        setActiveInlineSubtaskTab(Math.max(0, updated.length - 1));
      }
      return updated;
    });
  };

  const handleSelectPriority = (chosen: 'low' | 'medium' | 'high') => {
    setTasksToCreate(prev => {
      const n = [...prev];
      const t = { ...n[activeTab] };
      t.priority = chosen;
      t.isPriorityOverridden = true;
      n[activeTab] = t;
      return n;
    });
  };

  const handleResetPriorityToAuto = () => {
    setTasksToCreate(prev => {
      const n = [...prev];
      const t = { ...n[activeTab] };
      t.isPriorityOverridden = false;
      t.priority = t.deadline ? getAutoPriorityFromDeadline(t.deadline) : undefined;
      n[activeTab] = t;
      return n;
    });
  };

  const currentTask = tasksToCreate[activeTab] || tasksToCreate[0];
  const effectivePriority: 'low' | 'medium' | 'high' | undefined = currentTask?.isPriorityOverridden && currentTask?.priority
    ? currentTask.priority
    : (currentTask?.deadline ? getAutoPriorityFromDeadline(currentTask.deadline) : currentTask?.priority);
  
  const toggleExtension = (ext: string) => {
    setTasksToCreate(prev => {
      const newTasks = [...prev];
      const task = { ...newTasks[activeTab] };
      task.requiredExtensions = task.requiredExtensions.includes(ext) 
        ? task.requiredExtensions.filter(e => e !== ext)
        : [...task.requiredExtensions, ext];
      newTasks[activeTab] = task;
      return newTasks;
    });
  };

  const [mainTasks, setMainTasks] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [isDropdownOpen, setIsDropdownOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  
  const [isAssignDropdownOpen, setIsAssignDropdownOpen] = useState(false);
  const [isChipsExpanded, setIsChipsExpanded] = useState(false);
  const [assignSearchQuery, setAssignSearchQuery] = useState('');
  const [assignRoleFilter, setAssignRoleFilter] = useState<'all' | 'team' | 'admin' | 'staff'>('all');
  const [assignDeptFilter, setAssignDeptFilter] = useState<string>('all');
  const [departmentList, setDepartmentList] = useState<string[]>([]);
  const assignDropdownRef = useRef<HTMLDivElement>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Load / build department list for filtering
  useEffect(() => {
    const updateDeptList = async () => {
      let depts: string[] = [];
      if (departments && departments.length > 0) {
        depts = departments.map(d => typeof d === 'string' ? d : d.name).filter(Boolean);
      } else if (currentUser?.role === 'super_admin' || currentUser?.canCreateSuperAdminTasks) {
        try {
          const res = await api.getDepartments();
          if (res.success && res.data?.departments) {
            depts = res.data.departments.map((d: any) => d.name).filter(Boolean);
          }
        } catch (err) {
          console.error('Failed to load departments', err);
        }
      }
      const assigneeDepts = availableAssignees.map(a => a.department).filter(Boolean);
      const unique = Array.from(new Set([...depts, ...assigneeDepts])).sort((a, b) => a.localeCompare(b));
      setDepartmentList(unique);
    };

    updateDeptList();
  }, [departments, availableAssignees, currentUser]);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsDropdownOpen(false);
      }
      if (assignDropdownRef.current && !assignDropdownRef.current.contains(event.target as Node)) {
        setIsAssignDropdownOpen(false);
      }
      if (inlineAssignDropdownRef.current && !inlineAssignDropdownRef.current.contains(event.target as Node)) {
        setIsInlineAssignDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    const fetchMainTasks = async () => {
      try {
        const res = await api.getTasks({ taskType: 'main', limit: 1000 });
        setMainTasks(res.data.tasks || []);
      } catch (error) {
        console.error('Failed to fetch main tasks:', error);
      }
    };
    fetchMainTasks();
  }, []);

  // Helpers for multi-assignee selection
  const currentAssignedIds: string[] = Array.isArray(tasksToCreate[activeTab]?.assignedTo)
    ? (tasksToCreate[activeTab]?.assignedTo as string[])
    : (tasksToCreate[activeTab]?.assignedTo ? [tasksToCreate[activeTab]?.assignedTo as string] : []);

  const toggleAssignee = (userId: string) => {
    setTasksToCreate(prev => {
      const copy = [...prev];
      const cur = { ...copy[activeTab] };
      const list = Array.isArray(cur.assignedTo) ? [...cur.assignedTo] : (cur.assignedTo ? [cur.assignedTo] : []);
      const idx = list.indexOf(userId);
      if (idx >= 0) {
        list.splice(idx, 1);
      } else {
        list.push(userId);
        setAssigneeError('');
      }
      cur.assignedTo = list;
      copy[activeTab] = cur;
      return copy;
    });
  };

  const clearAssignees = () => {
    setTasksToCreate(prev => {
      const copy = [...prev];
      const cur = { ...copy[activeTab] };
      cur.assignedTo = [];
      copy[activeTab] = cur;
      return copy;
    });
  };

  const setAssignmentMode = (mode: 'individual' | 'shared') => {
    setTasksToCreate(prev => {
      const copy = [...prev];
      if (!copy[activeTab]) return prev;
      const cur = { ...copy[activeTab] };
      cur.assignmentMode = mode;
      copy[activeTab] = cur;
      return copy;
    });
  };

  const setInlineAssignmentMode = (mode: 'individual' | 'shared') => {
    setInlineSubtasks(prev => {
      const copy = [...prev];
      if (!copy[activeInlineSubtaskTab]) return prev;
      const cur = { ...copy[activeInlineSubtaskTab] };
      cur.assignmentMode = mode;
      copy[activeInlineSubtaskTab] = cur;
      return copy;
    });
  };

  // Multi-assignee selection helpers for Inline Subtasks (Screenshot 2 parity)
  const currentInlineAssignedIds: string[] = inlineSubtasks[activeInlineSubtaskTab]?.assignedTo || [];

  const selectedInlineAssignees = availableAssignees.filter(a =>
    currentInlineAssignedIds.includes(a._id || a.id)
  );

  const filteredInlineAssignees = availableAssignees.filter(a => {
    if (inlineAssignRoleFilter === 'team') {
      if (!a.isSuperAdminTeamMember) return false;
    } else {
      if (inlineAssignRoleFilter === 'admin' && !a.role?.includes('admin')) return false;
      if (inlineAssignRoleFilter === 'staff' && a.role !== 'staff') return false;
      
      if ((currentUser?.role === 'super_admin' || currentUser?.canCreateSuperAdminTasks) && inlineAssignDeptFilter !== 'all') {
        if (!a.department || a.department.toLowerCase() !== inlineAssignDeptFilter.toLowerCase()) return false;
      }
    }

    if (inlineAssignSearchQuery.trim()) {
      const q = inlineAssignSearchQuery.toLowerCase();
      const matchName = a.name && a.name.toLowerCase().includes(q);
      const matchId = a.universityId && a.universityId.toLowerCase().includes(q);
      const matchDept = a.department && a.department.toLowerCase().includes(q);
      return matchName || matchId || matchDept;
    }

    return true;
  });

  const isAllFilteredInlineSelected = filteredInlineAssignees.length > 0 && 
    filteredInlineAssignees.every(a => currentInlineAssignedIds.includes(a._id || a.id));

  const toggleInlineAssignee = (userId: string) => {
    setInlineSubtasks(prev => {
      const copy = [...prev];
      if (!copy[activeInlineSubtaskTab]) return prev;
      const cur = { ...copy[activeInlineSubtaskTab] };
      const list = [...(cur.assignedTo || [])];
      const idx = list.indexOf(userId);
      if (idx >= 0) {
        list.splice(idx, 1);
      } else {
        list.push(userId);
        setAssigneeError('');
      }
      cur.assignedTo = list;
      copy[activeInlineSubtaskTab] = cur;
      return copy;
    });
  };

  const selectAllFilteredInline = () => {
    setInlineSubtasks(prev => {
      const copy = [...prev];
      if (!copy[activeInlineSubtaskTab]) return prev;
      const cur = { ...copy[activeInlineSubtaskTab] };
      const curList = cur.assignedTo || [];
      const filteredIds = filteredInlineAssignees.map(a => a._id || a.id);
      let updated: string[];
      if (isAllFilteredInlineSelected) {
        updated = curList.filter(id => !filteredIds.includes(id));
      } else {
        updated = Array.from(new Set([...curList, ...filteredIds]));
      }
      cur.assignedTo = updated;
      copy[activeInlineSubtaskTab] = cur;
      return copy;
    });
  };

  const clearInlineAssignees = () => {
    setInlineSubtasks(prev => {
      const copy = [...prev];
      if (!copy[activeInlineSubtaskTab]) return prev;
      const cur = { ...copy[activeInlineSubtaskTab] };
      cur.assignedTo = [];
      copy[activeInlineSubtaskTab] = cur;
      return copy;
    });
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const missingIndex = tasksToCreate.findIndex(t => {
      const list = Array.isArray(t.assignedTo)
        ? t.assignedTo
        : (t.assignedTo ? [t.assignedTo] : []);
      return list.filter(Boolean).length === 0;
    });
    if (missingIndex !== -1) {
      setActiveTab(missingIndex);
      setAssigneeError('Please select at least one assignee before creating this task.');
      setIsAssignDropdownOpen(true);
      assignDropdownRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setAssigneeError('');
    setLoading(true);
    try {
      const forms = tasksToCreate.map(task => {
        const formData = new FormData();
        formData.append('title', task.title);
        formData.append('description', task.description);
        formData.append('deadline', task.deadline);
        formData.append('isSubtask', String(isSubtaskMode));
        if (isSubtaskMode && parentTaskId) {
          formData.append('parentTaskId', parentTaskId);
        }
        formData.append('assignmentMode', task.assignmentMode || 'individual');
        const assignees = Array.isArray(task.assignedTo)
          ? task.assignedTo
          : (task.assignedTo ? [task.assignedTo] : []);

        if (assignees.length > 0) {
          assignees.forEach(id => {
            formData.append('assignedTo', id);
          });
        }
        task.files.forEach(file => {
          formData.append('attachments', file);
        });
        formData.append('requiredCompletionExtensions', JSON.stringify(task.requiredExtensions));

        const effectiveTaskPriority = task.isPriorityOverridden && task.priority
          ? task.priority
          : (task.deadline ? getAutoPriorityFromDeadline(task.deadline) : (task.priority || 'medium'));
        formData.append('priority', effectiveTaskPriority);

        return formData;
      });

      const result: any = await onSubmit(isSubtaskMode ? forms : forms[0]);

      // If creating main task and user defined inline subtasks downwards:
      if (!isSubtaskMode && inlineSubtasks.length > 0) {
        let parentId = result?.data?.task?._id || result?.data?.tasks?.[0]?._id || result?._id || result?.id;
        if (!parentId) {
          try {
            const latest = await api.getTasks({ taskType: 'main', limit: 1, sortBy: 'createdAt_desc' });
            if (latest.data?.tasks?.length > 0) {
              parentId = latest.data.tasks[0]._id;
            }
          } catch (err) {
            console.error('Failed to locate parent task ID for subtasks', err);
          }
        }

        if (parentId) {
          const mainDeadline = tasksToCreate[activeTab]?.deadline;
          for (const st of inlineSubtasks) {
            if (st.title.trim()) {
              try {
                const subAssignees = Array.isArray(st.assignedTo)
                  ? st.assignedTo.filter(Boolean)
                  : [];
                await api.createSubtask(parentId, {
                  title: st.title.trim(),
                  description: st.description.trim() || st.title.trim(),
                  deadline: st.deadline || mainDeadline,
                  assignedTo: subAssignees.length > 0 ? subAssignees : '',
                  assignmentMode: st.assignmentMode || 'individual',
                  priority: getAutoPriorityFromDeadline(st.deadline || mainDeadline)
                });
              } catch (stErr) {
                console.error('Error creating inline subtask from CreateTaskView:', stErr);
              }
            }
          }
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const filteredMainTasks = mainTasks.filter(mt => {
    const q = searchQuery.toLowerCase();
    return (mt.taskId && mt.taskId.toLowerCase().includes(q)) || 
           (mt.title && mt.title.toLowerCase().includes(q));
  });

  const selectedTask = mainTasks.find(mt => mt._id === parentTaskId);

  const getDisplayName = (u: any) => {
    if (!u) return 'Unassigned';
    if (u.universityId === '24051' || u.email === 'vc@ctuniversity.in' || u.name?.toLowerCase().includes('nitin')) {
      return "Vice Chancellor's Office";
    }
    return u.name;
  };

  const formatNameString = (userObj: any) => {
    if (!userObj) return 'Unassigned';
    const isMe = currentUser && (userObj._id === currentUser.id || userObj.id === currentUser.id);
    const rawName = getDisplayName(userObj);
    const name = isMe ? (rawName === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : rawName;
    const staffId = userObj.universityId ? ` (ID: ${userObj.universityId})` : '';
    const dept = userObj.isSuperAdminTeamMember ? ' • Super Admin Team' : (userObj.department ? ` • ${userObj.department}` : '');
    return `${name}${staffId}${dept}`;
  };

  const filteredAssignees = availableAssignees.filter(a => {
    // Role / Team filter
    if (assignRoleFilter === 'team') {
      if (!a.isSuperAdminTeamMember) return false;
    } else {
      if (assignRoleFilter === 'admin' && !a.role?.includes('admin')) return false;
      if (assignRoleFilter === 'staff' && a.role !== 'staff') return false;
      
      // Department filter (only applies when not in My Team)
      if ((currentUser?.role === 'super_admin' || currentUser?.canCreateSuperAdminTasks) && assignDeptFilter !== 'all') {
        if (!a.department || a.department.trim().toLowerCase() !== assignDeptFilter.trim().toLowerCase()) {
          return false;
        }
      }
    }

    // Search query filter
    if (assignSearchQuery) {
      const q = assignSearchQuery.toLowerCase();
      return (a.name && a.name.toLowerCase().includes(q)) || 
             (a.role && a.role.toLowerCase().includes(q)) || 
             (a.department && a.department.toLowerCase().includes(q)) ||
             (a.universityId && a.universityId.toLowerCase().includes(q));
    }
    return true;
  });

  const selectedAssignees = availableAssignees.filter(a =>
    currentAssignedIds.includes(a.id || a._id)
  );

  const isAllFilteredSelected = filteredAssignees.length > 0 && filteredAssignees.every(a => currentAssignedIds.includes(a.id || a._id));

  const selectAllFiltered = () => {
    setTasksToCreate(prev => {
      const copy = [...prev];
      const cur = { ...copy[activeTab] };
      const currentSet = new Set(Array.isArray(cur.assignedTo) ? cur.assignedTo : (cur.assignedTo ? [cur.assignedTo] : []));
      
      if (isAllFilteredSelected) {
        filteredAssignees.forEach(a => currentSet.delete(a.id || a._id));
      } else {
        filteredAssignees.forEach(a => currentSet.add(a.id || a._id));
      }
      cur.assignedTo = Array.from(currentSet);
      if (cur.assignedTo.length > 0) setAssigneeError('');
      copy[activeTab] = cur;
      return copy;
    });
  };

  return (
    <div className="create-task-view">
      <div className="ct-header">
        <div className="ct-title-area">
          <button type="button" className="ct-back-btn" onClick={onCancel}>
            <ArrowLeft size={16} /> Back to Tasks
          </button>
          <h1>Create Task</h1>
          <p>Deploy new administrative or faculty assignments.</p>
        </div>
        <button className="ct-recent-btn">
          <History size={16} /> RECENT ACTIVITY
        </button>
      </div>

      <form className="ct-content-grid" onSubmit={handleSubmit}>
        
        {/* Left Form Section */}
        <div className="ct-form-section">
          
          <label className="ct-label">TASK CLASSIFICATION</label>
          <div className="ct-classification">
            <button 
              type="button"
              className={`ct-class-btn ${!isSubtaskMode ? 'active' : ''}`}
              onClick={() => setIsSubtaskMode(false)}
            >
              Main Task
            </button>
            <button 
              type="button"
              className={`ct-class-btn ${isSubtaskMode ? 'active' : ''}`}
              onClick={() => setIsSubtaskMode(true)}
            >
              Subtask
            </button>
          </div>

          {isSubtaskMode && (
            <div className="ct-subtask-tabs-container">
              <div className="ct-subtask-tabs">
                {tasksToCreate.map((task, idx) => (
                  <div 
                    key={idx} 
                    className={`ct-subtask-tab ${activeTab === idx ? 'active' : ''}`}
                    onClick={() => setActiveTab(idx)}
                  >
                    <span>
                      {task.title || `Subtask ${idx + 1}`}
                    </span>
                    {tasksToCreate.length > 1 && (
                      <button 
                        type="button"
                        className="ct-tab-close"
                        onClick={(e) => {
                          e.stopPropagation();
                          const n = tasksToCreate.filter((_, i) => i !== idx);
                          setTasksToCreate(n);
                          if (activeTab >= n.length) setActiveTab(n.length - 1);
                        }}
                      >
                        <X size={12} />
                      </button>
                    )}
                  </div>
                ))}
                <button 
                  type="button" 
                  className="ct-add-tab-btn"
                  onClick={() => {
                    setTasksToCreate([...tasksToCreate, {
                      title: '', description: '', deadline: '', assignedTo: [], assignmentMode: 'individual', files: [], requiredExtensions: [], priority: undefined, isPriorityOverridden: false
                    }]);
                    setActiveTab(tasksToCreate.length);
                  }}
                  title="Add another subtask"
                >
                  <Plus size={16} />
                </button>
              </div>
            </div>
          )}

          {isSubtaskMode && (
            <div className="ct-input-group" ref={dropdownRef}>
              <label className="ct-label">SELECT PARENT TASK</label>
              <div className="ct-custom-select-wrapper">
                <div 
                  className={`ct-custom-select ${isDropdownOpen ? 'open' : ''}`}
                  onClick={() => setIsDropdownOpen(!isDropdownOpen)}
                >
                  {selectedTask ? `#${selectedTask.taskId} - ${selectedTask.title}` : <span className="placeholder">Select a main task...</span>}
                  <ChevronDown className="ct-select-icon" size={16} />
                </div>
                
                {isDropdownOpen && (
                  <div className="ct-dropdown-menu">
                    <div className="ct-dropdown-search">
                      <Search size={14} className="ct-search-icon" />
                      <input 
                        type="text" 
                        placeholder="Search ID or Title..." 
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        autoFocus
                      />
                    </div>
                    <ul className="ct-dropdown-list">
                      <li 
                        className={`ct-dropdown-item ${!parentTaskId ? 'selected' : ''}`}
                        onClick={() => {
                          setParentTaskId('');
                          setIsDropdownOpen(false);
                        }}
                      >
                        None
                      </li>
                      {filteredMainTasks.length === 0 && (
                        <li className="ct-dropdown-item empty">No tasks found</li>
                      )}
                      {filteredMainTasks.map(mt => (
                        <li 
                          key={mt._id}
                          className={`ct-dropdown-item ${parentTaskId === mt._id ? 'selected' : ''}`}
                          onClick={() => {
                            setParentTaskId(mt._id);
                            setIsDropdownOpen(false);
                            setSearchQuery('');
                          }}
                        >
                          <span className="ct-dropdown-task-id">#{mt.taskId}</span>
                          <span className="ct-dropdown-task-title">{mt.title}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
              {/* Hidden input for HTML5 validation if needed */}
              <input type="hidden" required={isSubtaskMode} value={parentTaskId} />
            </div>
          )}

          <div className="ct-input-group">
            <label className="ct-label">TASK TITLE</label>
            <input 
              type="text" 
              className="ct-title-input" 
              placeholder="e.g., Finalize Q3 Departmental Budget" 
              required
              value={tasksToCreate[activeTab].title}
              onChange={e => setTasksToCreate(prev => { const n = [...prev]; const t = {...n[activeTab]}; t.title = e.target.value; n[activeTab] = t; return n; })}
            />
          </div>

          <div className="ct-input-group">
            <label className="ct-label">DESCRIPTION</label>
            <textarea 
              className="ct-desc-input" 
              placeholder="Detailed requirements and context for the assignee..."
              required
              value={tasksToCreate[activeTab].description}
              onChange={e => setTasksToCreate(prev => { const n = [...prev]; const t = {...n[activeTab]}; t.description = e.target.value; n[activeTab] = t; return n; })}
            />
          </div>


          <div className="ct-row">
            <div className="ct-input-group">
              <div className="ct-label-between">
                <label className="ct-label">ASSIGN TO <span style={{ color: '#ef4444' }}>*</span></label>
                {currentAssignedIds.length > 0 && (
                  <span className="ct-assignee-counter-tag">
                    {currentAssignedIds.length} {currentAssignedIds.length === 1 ? 'person' : 'people'} selected
                  </span>
                )}
              </div>
              <div className="ct-custom-select-wrapper" ref={assignDropdownRef}>
                <div 
                  className={`ct-custom-select ct-multi-select ${isAssignDropdownOpen ? 'open' : ''}`}
                  style={assigneeError && currentAssignedIds.length === 0 ? { borderColor: '#ef4444', boxShadow: '0 0 0 2px rgba(239, 68, 68, 0.15)' } : undefined}
                  onClick={() => setIsAssignDropdownOpen(!isAssignDropdownOpen)}
                >
                  {selectedAssignees.length === 0 ? (
                    <span className="placeholder">Select at least one assignee...</span>
                  ) : (
                    <div className="ct-selected-chips-container">
                      {(isChipsExpanded ? selectedAssignees : selectedAssignees.slice(0, 2)).map(u => (
                        <span key={u._id || u.id} className="ct-selected-chip" title={formatNameString(u)} onClick={(e) => e.stopPropagation()}>
                          <span className="ct-chip-name">{currentUser && ((u._id || u.id) === currentUser.id || (u._id || u.id) === currentUser._id) ? (getDisplayName(u) === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : getDisplayName(u)}</span>
                          {u.universityId && <span className="ct-chip-id">({u.universityId})</span>}
                          <button
                            type="button"
                            className="ct-chip-remove"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleAssignee(u._id || u.id);
                            }}
                            title="Remove assignee"
                          >
                            <X size={12} />
                          </button>
                        </span>
                      ))}
                      {selectedAssignees.length > 2 && (
                        isChipsExpanded ? (
                          <button
                            type="button"
                            className="ct-selected-count-badge clickable collapse-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              setIsChipsExpanded(false);
                            }}
                            title="Click to collapse"
                          >
                            Show less ▴
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="ct-selected-count-badge clickable"
                            onClick={(e) => {
                              e.stopPropagation();
                              setIsChipsExpanded(true);
                            }}
                            title="Click to view all selected assignees"
                          >
                            +{selectedAssignees.length - 2} more
                          </button>
                        )
                      )}
                    </div>
                  )}
                  <ChevronDown className="ct-select-icon" size={16} />
                </div>
                
                {isAssignDropdownOpen && (
                  <div className="ct-dropdown-menu">
                    <div className="ct-dropdown-search-container">
                      <div className="ct-dropdown-search">
                        <Search size={14} className="ct-search-icon" />
                        <input 
                          type="text" 
                          placeholder="Search users..." 
                          value={assignSearchQuery}
                          onChange={(e) => setAssignSearchQuery(e.target.value)}
                          onClick={(e) => e.stopPropagation()}
                          autoFocus
                        />
                      </div>
                      
                      {(currentUser?.role === 'super_admin' || currentUser?.canCreateSuperAdminTasks) && (
                        <div className="ct-dropdown-filter-controls">
                          <div className="ct-dept-filter-wrapper">
                            <Building2 size={13} className="ct-dept-filter-icon" />
                            <select 
                              className="ct-dept-filter-select"
                              value={assignRoleFilter === 'team' ? 'all' : assignDeptFilter}
                              onChange={(e) => {
                                e.stopPropagation();
                                setAssignDeptFilter(e.target.value);
                              }}
                              onClick={(e) => e.stopPropagation()}
                              disabled={assignRoleFilter === 'team'}
                              style={assignRoleFilter === 'team' ? { opacity: 0.55, cursor: 'not-allowed', backgroundColor: '#f1f5f9' } : {}}
                              title={assignRoleFilter === 'team' ? 'Department filter is disabled for My Team' : undefined}
                            >
                              <option value="all">
                                {assignRoleFilter === 'team' ? 'Department: N/A (My Team)' : `All Departments (${availableAssignees.length})`}
                              </option>
                              {assignRoleFilter !== 'team' && departmentList.map(dept => {
                                const count = availableAssignees.filter(a => a.department && a.department.toLowerCase() === dept.toLowerCase()).length;
                                return (
                                  <option key={dept} value={dept}>
                                    {dept} {count > 0 ? `(${count})` : ''}
                                  </option>
                                );
                              })}
                            </select>
                          </div>

                          <div className="ct-role-filters">
                            <button 
                              type="button"
                              className={`ct-role-filter-btn ${assignRoleFilter === 'all' ? 'active' : ''}`}
                              onClick={(e) => { e.stopPropagation(); setAssignRoleFilter('all'); }}
                            >All</button>
                            <button 
                              type="button"
                              className={`ct-role-filter-btn ${assignRoleFilter === 'team' ? 'active' : ''}`}
                              onClick={(e) => { 
                                e.stopPropagation(); 
                                setAssignRoleFilter('team'); 
                                setAssignDeptFilter('all'); 
                              }}
                            >My Team</button>
                            <button 
                              type="button"
                              className={`ct-role-filter-btn ${assignRoleFilter === 'admin' ? 'active' : ''}`}
                              onClick={(e) => { e.stopPropagation(); setAssignRoleFilter('admin'); }}
                            >Admins</button>
                            <button 
                              type="button"
                              className={`ct-role-filter-btn ${assignRoleFilter === 'staff' ? 'active' : ''}`}
                              onClick={(e) => { e.stopPropagation(); setAssignRoleFilter('staff'); }}
                            >Staff</button>
                          </div>
                        </div>
                      )}

                      {/* Multi-Select Toolbar */}
                      <div className="ct-dropdown-toolbar">
                        <span className="ct-dropdown-toolbar-count">{filteredAssignees.length} matching users</span>
                        {filteredAssignees.length > 0 && (
                          <button
                            type="button"
                            className="ct-quick-action-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              selectAllFiltered();
                            }}
                          >
                            {isAllFilteredSelected ? 'Deselect Filtered' : 'Select All Filtered'}
                          </button>
                        )}
                      </div>
                    </div>

                    <ul className="ct-dropdown-list">
                      <li 
                        className={`ct-dropdown-item ${currentAssignedIds.length === 0 ? 'selected' : ''}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          clearAssignees();
                        }}
                      >
                        <input
                          type="checkbox"
                          className="ct-checkbox"
                          checked={currentAssignedIds.length === 0}
                          readOnly
                        />
                        <span className="placeholder">Unassigned (Clear all assignees)</span>
                      </li>
                      {filteredAssignees.length === 0 && (
                        <li className="ct-dropdown-item empty">No users found</li>
                      )}
                      {filteredAssignees.map(a => {
                        const userId = a.id || a._id;
                        const isSelected = currentAssignedIds.includes(userId);
                        return (
                          <li 
                            key={userId}
                            className={`ct-dropdown-item ${isSelected ? 'selected' : ''} ct-assignee-item`}
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleAssignee(userId);
                            }}
                          >
                            <input
                              type="checkbox"
                              className="ct-checkbox"
                              checked={isSelected}
                              onChange={() => {}}
                              onClick={(e) => e.stopPropagation()}
                            />
                            <div className="ct-assignee-info">
                              <div className="ct-assignee-primary">
                                <span className="ct-assignee-name">{currentUser && (userId === currentUser.id || userId === currentUser._id) ? (getDisplayName(a) === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : getDisplayName(a)}</span>
                                {a.isSuperAdminTeamMember && (
                                  <span className="ct-role-tag" style={{ background: '#eff6ff', color: '#2563eb', borderColor: '#bfdbfe' }}>
                                    Team
                                  </span>
                                )}
                                {a.role?.includes('admin') && <span className="ct-role-tag admin">Admin</span>}
                                {a.role === 'staff' && !a.isSuperAdminTeamMember && <span className="ct-role-tag staff">Staff</span>}
                              </div>
                              <span className="ct-assignee-dept">
                                {a.isSuperAdminTeamMember ? 'Super Admin Team' : (a.department || '')}
                              </span>
                            </div>
                            <span className="ct-assignee-role">ID: {a.universityId || 'N/A'}</span>
                          </li>
                        );
                      })}
                    </ul>

                    <div className="ct-dropdown-footer">
                      <div className="ct-dropdown-footer-left">
                        <span className="ct-dropdown-footer-text">
                          {currentAssignedIds.length} {currentAssignedIds.length === 1 ? 'assignee' : 'assignees'} chosen
                        </span>
                        {currentAssignedIds.length > 0 && (
                          <button
                            type="button"
                            className="ct-footer-clear-btn"
                            onClick={(e) => {
                              e.stopPropagation();
                              clearAssignees();
                            }}
                          >
                            Clear all
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        className="ct-dropdown-done-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          setIsAssignDropdownOpen(false);
                          setAssignSearchQuery('');
                        }}
                      >
                        Done
                      </button>
                    </div>
                  </div>
                )}
                {assigneeError && currentAssignedIds.length === 0 && (
                  <div style={{ marginTop: '0.4rem', fontSize: '0.78rem', fontWeight: 600, color: '#dc2626' }}>
                    {assigneeError}
                  </div>
                )}
                {currentAssignedIds.length > 1 && (
                  <div style={{
                    marginTop: '0.65rem',
                    padding: '0.75rem 0.85rem',
                    backgroundColor: '#f8fafc',
                    border: '1px solid #cbd5e1',
                    borderRadius: '8px',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '0.45rem'
                  }}>
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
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
                        border: `1.5px solid ${tasksToCreate[activeTab]?.assignmentMode !== 'shared' ? '#2563eb' : '#e2e8f0'}`,
                        backgroundColor: tasksToCreate[activeTab]?.assignmentMode !== 'shared' ? '#eff6ff' : '#ffffff',
                        borderRadius: '6px',
                        cursor: 'pointer'
                      }}>
                        <input 
                          type="radio"
                          name={`assign-mode-${activeTab}`}
                          checked={tasksToCreate[activeTab]?.assignmentMode !== 'shared'}
                          onChange={() => setAssignmentMode('individual')}
                          style={{ marginTop: '0.15rem' }}
                        />
                        <div>
                          <strong style={{ display: 'block', fontSize: '0.78rem', color: '#1e293b' }}>Individual Tasks</strong>
                          <span style={{ fontSize: '0.7rem', color: '#64748b', lineHeight: 1.25, display: 'block' }}>
                            Separate task copy for each person
                          </span>
                        </div>
                      </label>

                      <label style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: '0.5rem',
                        padding: '0.55rem 0.65rem',
                        border: `1.5px solid ${tasksToCreate[activeTab]?.assignmentMode === 'shared' ? '#2563eb' : '#e2e8f0'}`,
                        backgroundColor: tasksToCreate[activeTab]?.assignmentMode === 'shared' ? '#eff6ff' : '#ffffff',
                        borderRadius: '6px',
                        cursor: 'pointer'
                      }}>
                        <input 
                          type="radio"
                          name={`assign-mode-${activeTab}`}
                          checked={tasksToCreate[activeTab]?.assignmentMode === 'shared'}
                          onChange={() => setAssignmentMode('shared')}
                          style={{ marginTop: '0.15rem' }}
                        />
                        <div>
                          <strong style={{ display: 'block', fontSize: '0.78rem', color: '#1e293b' }}>Shared Team Task</strong>
                          <span style={{ fontSize: '0.7rem', color: '#64748b', lineHeight: 1.25, display: 'block' }}>
                            1 joint task with team deliverables & group chat
                          </span>
                        </div>
                      </label>
                    </div>
                  </div>
                )}
              </div>
            </div>

            <div className="ct-input-group">
              <label className="ct-label">DEADLINE</label>
              <input 
                type="datetime-local" 
                className="ct-date" 
                required
                value={tasksToCreate[activeTab].deadline}
                onChange={e => {
                  const val = e.target.value;
                  setTasksToCreate(prev => {
                    const n = [...prev];
                    const t = { ...n[activeTab] };
                    t.deadline = val;
                    if (!t.isPriorityOverridden) {
                      t.priority = val ? getAutoPriorityFromDeadline(val) : undefined;
                    }
                    n[activeTab] = t;
                    return n;
                  });
                }}
              />
            </div>
            </div>

          {/* ── Subtasks Section (Below Assign To & Deadline) ── */}
          {!isSubtaskMode && (
            <div className={`ct-subtasks-inline-section ${isSubtasksExpanded ? 'expanded' : 'minimized'}`}>
              <div 
                className="ct-subtasks-header-row"
                style={{ 
                  display: 'flex', 
                  justifyContent: 'space-between', 
                  alignItems: 'center', 
                  marginBottom: isSubtasksExpanded ? '1rem' : '0',
                  cursor: 'pointer',
                  userSelect: 'none'
                }}
                onClick={() => setIsSubtasksExpanded(!isSubtasksExpanded)}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem' }}>
                  <label className="ct-label" style={{ margin: 0, cursor: 'pointer' }}>SUBTASKS</label>
                  {inlineSubtasks.filter(st => st.title.trim()).length > 0 && (
                    <span style={{ 
                      fontSize: '0.74rem', 
                      fontWeight: 600, 
                      backgroundColor: '#eff6ff', 
                      color: '#2563eb', 
                      border: '1px solid #bfdbfe',
                      padding: '0.12rem 0.55rem', 
                      borderRadius: '12px' 
                    }}>
                      {inlineSubtasks.filter(st => st.title.trim()).length} defined
                    </span>
                  )}
                </div>

                <button 
                  type="button"
                  className="ct-toggle-subtasks-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    setIsSubtasksExpanded(!isSubtasksExpanded);
                  }}
                  style={{
                    background: isSubtasksExpanded ? '#f1f5f9' : '#ffffff',
                    border: '1px solid #cbd5e1',
                    borderRadius: '6px',
                    padding: '0.35rem 0.75rem',
                    fontSize: '0.8rem',
                    fontWeight: 600,
                    color: '#334155',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.35rem',
                    transition: 'all 0.15s ease'
                  }}
                  title={isSubtasksExpanded ? 'Minimize subtasks' : 'Maximize subtasks'}
                >
                  {isSubtasksExpanded ? (
                    <>
                      <ChevronUp size={15} /> Minimize
                    </>
                  ) : (
                    <>
                      <ChevronDown size={15} /> Maximize
                    </>
                  )}
                </button>
              </div>

              {isSubtasksExpanded && (
                <>
                  {/* Subtask Tabs matching Screenshot 2 */}
                  <div className="ct-subtask-tabs-container">
                <div className="ct-subtask-tabs">
                  {inlineSubtasks.map((st, idx) => (
                    <div 
                      key={idx} 
                      className={`ct-subtask-tab ${activeInlineSubtaskTab === idx ? 'active' : ''}`}
                      onClick={() => setActiveInlineSubtaskTab(idx)}
                    >
                      <span>
                        {st.title ? (st.title.length > 20 ? st.title.substring(0, 18) + '...' : st.title) : `Subtask ${idx + 1}`}
                      </span>
                      {inlineSubtasks.length > 1 && (
                        <button 
                          type="button"
                          className="ct-tab-close"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleRemoveInlineSubtask(idx);
                          }}
                          title="Remove subtask"
                        >
                          <X size={12} />
                        </button>
                      )}
                    </div>
                  ))}
                  <button 
                    type="button" 
                    className="ct-add-tab-btn"
                    onClick={handleAddInlineSubtask}
                    title="Add another subtask"
                  >
                    <Plus size={16} />
                  </button>
                </div>
              </div>

              {/* Active Subtask Fields matching Screenshot 2 */}
              {inlineSubtasks.length > 0 && activeInlineSubtaskTab < inlineSubtasks.length && (
                <div className="ct-inline-subtask-fields">
                  <div className="ct-input-group">
                    <label className="ct-label">TASK TITLE</label>
                    <input 
                      type="text" 
                      className="ct-title-input" 
                      placeholder="e.g., Finalize Q3 Departmental Budget" 
                      value={inlineSubtasks[activeInlineSubtaskTab].title}
                      onChange={(e) => {
                        const val = e.target.value;
                        setInlineSubtasks(prev => prev.map((st, i) => i === activeInlineSubtaskTab ? { ...st, title: val } : st));
                      }}
                    />
                  </div>

                  <div className="ct-input-group">
                    <label className="ct-label">DESCRIPTION</label>
                    <textarea 
                      className="ct-desc-input" 
                      placeholder="Detailed requirements and context for the assignee..."
                      value={inlineSubtasks[activeInlineSubtaskTab].description}
                      onChange={(e) => {
                        const val = e.target.value;
                        setInlineSubtasks(prev => prev.map((st, i) => i === activeInlineSubtaskTab ? { ...st, description: val } : st));
                      }}
                    />
                  </div>

                  <div className="ct-row">
                    <div className="ct-input-group">
                      <div className="ct-label-between">
                        <label className="ct-label">ASSIGN TO</label>
                        {currentInlineAssignedIds.length > 0 && (
                          <span className="ct-assignee-counter-tag">
                            {currentInlineAssignedIds.length} {currentInlineAssignedIds.length === 1 ? 'person' : 'people'} selected
                          </span>
                        )}
                      </div>
                      <div className="ct-custom-select-wrapper" ref={inlineAssignDropdownRef}>
                        <div 
                          className={`ct-custom-select ct-multi-select ${isInlineAssignDropdownOpen ? 'open' : ''}`}
                          onClick={() => setIsInlineAssignDropdownOpen(!isInlineAssignDropdownOpen)}
                        >
                          {selectedInlineAssignees.length === 0 ? (
                            <span className="placeholder">Unassigned (Click to select assignees)</span>
                          ) : (
                            <div className="ct-selected-chips-container">
                              {(isInlineChipsExpanded ? selectedInlineAssignees : selectedInlineAssignees.slice(0, 2)).map(u => (
                                <span key={u._id || u.id} className="ct-selected-chip" title={formatNameString(u)} onClick={(e) => e.stopPropagation()}>
                                  <span className="ct-chip-name">{currentUser && ((u._id || u.id) === currentUser.id || (u._id || u.id) === currentUser._id) ? (getDisplayName(u) === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : getDisplayName(u)}</span>
                                  {u.universityId && <span className="ct-chip-id">({u.universityId})</span>}
                                  <button
                                    type="button"
                                    className="ct-chip-remove"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleInlineAssignee(u._id || u.id);
                                    }}
                                    title="Remove assignee"
                                  >
                                    <X size={12} />
                                  </button>
                                </span>
                              ))}
                              {selectedInlineAssignees.length > 2 && (
                                isInlineChipsExpanded ? (
                                  <button
                                    type="button"
                                    className="ct-selected-count-badge clickable collapse-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setIsInlineChipsExpanded(false);
                                    }}
                                    title="Click to collapse"
                                  >
                                    Show less ▴
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    className="ct-selected-count-badge clickable"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setIsInlineChipsExpanded(true);
                                    }}
                                    title="Click to view all selected assignees"
                                  >
                                    +{selectedInlineAssignees.length - 2} more
                                  </button>
                                )
                              )}
                            </div>
                          )}
                          <ChevronDown className="ct-select-icon" size={16} />
                        </div>
                        
                        {isInlineAssignDropdownOpen && (
                          <div className="ct-dropdown-menu">
                            <div className="ct-dropdown-search-container">
                              <div className="ct-dropdown-search">
                                <Search size={14} className="ct-search-icon" />
                                <input 
                                  type="text" 
                                  placeholder="Search users..." 
                                  value={inlineAssignSearchQuery}
                                  onChange={(e) => setInlineAssignSearchQuery(e.target.value)}
                                  onClick={(e) => e.stopPropagation()}
                                  autoFocus
                                />
                              </div>
                              
                              {(currentUser?.role === 'super_admin' || currentUser?.canCreateSuperAdminTasks) && (
                                <div className="ct-dropdown-filter-controls">
                                  <div className="ct-dept-filter-wrapper">
                                    <Building2 size={13} className="ct-dept-filter-icon" />
                                    <select 
                                      className="ct-dept-filter-select"
                                      value={inlineAssignRoleFilter === 'team' ? 'all' : inlineAssignDeptFilter}
                                      onChange={(e) => {
                                        e.stopPropagation();
                                        setInlineAssignDeptFilter(e.target.value);
                                      }}
                                      onClick={(e) => e.stopPropagation()}
                                      disabled={inlineAssignRoleFilter === 'team'}
                                      style={inlineAssignRoleFilter === 'team' ? { opacity: 0.55, cursor: 'not-allowed', backgroundColor: '#f1f5f9' } : {}}
                                      title={inlineAssignRoleFilter === 'team' ? 'Department filter is disabled for My Team' : undefined}
                                    >
                                      <option value="all">
                                        {inlineAssignRoleFilter === 'team' ? 'Department: N/A (My Team)' : `All Departments (${availableAssignees.length})`}
                                      </option>
                                      {inlineAssignRoleFilter !== 'team' && departmentList.map(dept => {
                                        const count = availableAssignees.filter(a => a.department && a.department.toLowerCase() === dept.toLowerCase()).length;
                                        return (
                                          <option key={dept} value={dept}>
                                            {dept} {count > 0 ? `(${count})` : ''}
                                          </option>
                                        );
                                      })}
                                    </select>
                                  </div>

                                  <div className="ct-role-filters">
                                    <button 
                                      type="button"
                                      className={`ct-role-filter-btn ${inlineAssignRoleFilter === 'all' ? 'active' : ''}`}
                                      onClick={(e) => { e.stopPropagation(); setInlineAssignRoleFilter('all'); }}
                                    >All</button>
                                    <button 
                                      type="button"
                                      className={`ct-role-filter-btn ${inlineAssignRoleFilter === 'team' ? 'active' : ''}`}
                                      onClick={(e) => { 
                                        e.stopPropagation(); 
                                        setInlineAssignRoleFilter('team'); 
                                        setInlineAssignDeptFilter('all'); 
                                      }}
                                    >My Team</button>
                                    <button 
                                      type="button"
                                      className={`ct-role-filter-btn ${inlineAssignRoleFilter === 'admin' ? 'active' : ''}`}
                                      onClick={(e) => { e.stopPropagation(); setInlineAssignRoleFilter('admin'); }}
                                    >Admins</button>
                                    <button 
                                      type="button"
                                      className={`ct-role-filter-btn ${inlineAssignRoleFilter === 'staff' ? 'active' : ''}`}
                                      onClick={(e) => { e.stopPropagation(); setInlineAssignRoleFilter('staff'); }}
                                    >Staff</button>
                                  </div>
                                </div>
                              )}

                              {/* Multi-Select Toolbar */}
                              <div className="ct-dropdown-toolbar">
                                <span className="ct-dropdown-toolbar-count">{filteredInlineAssignees.length} matching users</span>
                                {filteredInlineAssignees.length > 0 && (
                                  <button
                                    type="button"
                                    className="ct-quick-action-btn"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      selectAllFilteredInline();
                                    }}
                                  >
                                    {isAllFilteredInlineSelected ? 'Deselect Filtered' : 'Select All Filtered'}
                                  </button>
                                )}
                              </div>
                            </div>

                            <ul className="ct-dropdown-list">
                              <li 
                                className={`ct-dropdown-item ${currentInlineAssignedIds.length === 0 ? 'selected' : ''}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  clearInlineAssignees();
                                }}
                              >
                                <input
                                  type="checkbox"
                                  className="ct-checkbox"
                                  checked={currentInlineAssignedIds.length === 0}
                                  readOnly
                                />
                                <span style={{ color: '#94a3b8' }}>Unassigned</span>
                              </li>
                              {filteredInlineAssignees.length === 0 && (
                                <li className="ct-dropdown-item empty">No users found</li>
                              )}
                              {filteredInlineAssignees.map(a => {
                                const userId = a.id || a._id;
                                const isSelected = currentInlineAssignedIds.includes(userId);
                                return (
                                  <li 
                                    key={userId}
                                    className={`ct-dropdown-item ${isSelected ? 'selected' : ''}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      toggleInlineAssignee(userId);
                                    }}
                                  >
                                    <input
                                      type="checkbox"
                                      className="ct-checkbox"
                                      checked={isSelected}
                                      onChange={() => {}}
                                    />
                                    <div className="ct-assignee-info">
                                      <div className="ct-assignee-primary">
                                        <span className="ct-assignee-name">{currentUser && (userId === currentUser.id || userId === currentUser._id) ? (getDisplayName(a) === "Vice Chancellor's Office" ? "me (Vice Chancellor's Office)" : 'me') : getDisplayName(a)}</span>
                                        {a.isSuperAdminTeamMember && <span className="ct-role-tag team">Team</span>}
                                        {a.role?.includes('admin') && <span className="ct-role-tag admin">Admin</span>}
                                        {a.role === 'staff' && <span className="ct-role-tag staff">Staff</span>}
                                      </div>
                                      {a.department && (
                                        <span className="ct-assignee-dept">{a.department}</span>
                                      )}
                                    </div>
                                    <span className="ct-assignee-role">ID: {a.universityId || 'N/A'}</span>
                                  </li>
                                );
                              })}
                            </ul>

                            <div className="ct-dropdown-footer">
                              <button
                                type="button"
                                className="ct-btn-done"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setIsInlineAssignDropdownOpen(false);
                                  setInlineAssignSearchQuery('');
                                }}
                              >
                                Done
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                      {currentInlineAssignedIds.length > 1 && (
                        <div style={{
                          marginTop: '0.65rem',
                          padding: '0.75rem 0.85rem',
                          backgroundColor: '#f8fafc',
                          border: '1px solid #cbd5e1',
                          borderRadius: '8px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: '0.45rem'
                        }}>
                          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem' }}>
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
                              border: `1.5px solid ${inlineSubtasks[activeInlineSubtaskTab]?.assignmentMode !== 'shared' ? '#2563eb' : '#e2e8f0'}`,
                              backgroundColor: inlineSubtasks[activeInlineSubtaskTab]?.assignmentMode !== 'shared' ? '#eff6ff' : '#ffffff',
                              borderRadius: '6px',
                              cursor: 'pointer'
                            }}>
                              <input 
                                type="radio"
                                name={`inline-assign-mode-${activeInlineSubtaskTab}`}
                                checked={inlineSubtasks[activeInlineSubtaskTab]?.assignmentMode !== 'shared'}
                                onChange={() => setInlineAssignmentMode('individual')}
                                style={{ marginTop: '0.15rem' }}
                              />
                              <div>
                                <strong style={{ display: 'block', fontSize: '0.78rem', color: '#1e293b' }}>Individual Subtasks</strong>
                                <span style={{ fontSize: '0.7rem', color: '#64748b', lineHeight: 1.25, display: 'block' }}>
                                  Separate subtask for each person
                                </span>
                              </div>
                            </label>

                            <label style={{
                              display: 'flex',
                              alignItems: 'flex-start',
                              gap: '0.5rem',
                              padding: '0.55rem 0.65rem',
                              border: `1.5px solid ${inlineSubtasks[activeInlineSubtaskTab]?.assignmentMode === 'shared' ? '#2563eb' : '#e2e8f0'}`,
                              backgroundColor: inlineSubtasks[activeInlineSubtaskTab]?.assignmentMode === 'shared' ? '#eff6ff' : '#ffffff',
                              borderRadius: '6px',
                              cursor: 'pointer'
                            }}>
                              <input 
                                type="radio"
                                name={`inline-assign-mode-${activeInlineSubtaskTab}`}
                                checked={inlineSubtasks[activeInlineSubtaskTab]?.assignmentMode === 'shared'}
                                onChange={() => setInlineAssignmentMode('shared')}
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
                    </div>

                    <div className="ct-input-group">
                      <label className="ct-label">
                        DEADLINE {tasksToCreate[activeTab]?.deadline ? `(Max: ${formatDateTimeDDMMYYYY(tasksToCreate[activeTab].deadline)})` : ''}
                      </label>
                      <input 
                        type="datetime-local" 
                        className="ct-date" 
                        max={tasksToCreate[activeTab]?.deadline || undefined}
                        value={inlineSubtasks[activeInlineSubtaskTab].deadline}
                        onChange={(e) => {
                          const val = e.target.value;
                          setInlineSubtasks(prev => prev.map((st, i) => i === activeInlineSubtaskTab ? { ...st, deadline: val } : st));
                        }}
                      />
                    </div>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
        </div>

        {/* Right Sidebar Section */}
        <div className="ct-sidebar">
          
          {/* ── Priority Selector & Preview ── */}
          <div className="ct-priority-section">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.75rem' }}>
              <label className="ct-label" style={{ margin: 0 }}>PRIORITY PREVIEW</label>
              {currentTask?.isPriorityOverridden ? (
                <span className="ct-priority-mode-tag custom" title="Priority overridden manually">
                  Custom
                </span>
              ) : currentTask?.deadline ? (
                <span className="ct-priority-mode-tag auto" title="Priority auto-calculated from due date">
                  Auto (Date)
                </span>
              ) : null}
            </div>

            {/* 3 Clickable Priority Pills */}
            <div className="ct-priority-button-group">
              <button
                type="button"
                className={`ct-priority-btn low ${effectivePriority === 'low' ? 'active' : ''}`}
                onClick={() => handleSelectPriority('low')}
                title="Low Priority (Green)"
              >
                <span className="ct-priority-dot dot-low" />
                <span className="ct-priority-name">Low</span>
              </button>

              <button
                type="button"
                className={`ct-priority-btn medium ${effectivePriority === 'medium' ? 'active' : ''}`}
                onClick={() => handleSelectPriority('medium')}
                title="Medium Priority (Yellow)"
              >
                <span className="ct-priority-dot dot-medium" />
                <span className="ct-priority-name">Medium</span>
              </button>

              <button
                type="button"
                className={`ct-priority-btn high ${effectivePriority === 'high' ? 'active' : ''}`}
                onClick={() => handleSelectPriority('high')}
                title="High Priority (Red)"
              >
                <span className="ct-priority-dot dot-high" />
                <span className="ct-priority-name">High</span>
              </button>
            </div>

            {/* Priority Status Card */}
            <div className={`ct-priority-status-box ${effectivePriority || 'default'}`}>
              <div className="ct-priority-status-content">
                <div className="ct-priority-status-icon">
                  {effectivePriority === 'high' ? (
                    <AlertTriangle size={18} color="#dc2626" />
                  ) : effectivePriority === 'medium' ? (
                    <Clock size={18} color="#d97706" />
                  ) : effectivePriority === 'low' ? (
                    <CheckCircle2 size={18} color="#059669" />
                  ) : (
                    <Clock size={18} color="#64748b" />
                  )}
                </div>
                <div className="ct-priority-status-text">
                  {currentTask?.isPriorityOverridden ? (
                    <>
                      <h4>
                        Priority: <strong style={{ textTransform: 'capitalize', color: effectivePriority === 'high' ? '#dc2626' : effectivePriority === 'medium' ? '#d97706' : '#059669' }}>{effectivePriority}</strong>
                      </h4>
                      <p>
                        Custom priority chosen by you.
                      </p>
                      <button
                        type="button"
                        className="ct-priority-reset-link"
                        onClick={handleResetPriorityToAuto}
                        title="Revert back to automatic date calculation"
                      >
                        <RotateCcw size={12} style={{ marginRight: '4px' }} />
                        Reset to date-based auto
                      </button>
                    </>
                  ) : currentTask?.deadline ? (
                    <>
                      <h4>
                        Priority: <strong style={{ textTransform: 'capitalize', color: effectivePriority === 'high' ? '#dc2626' : effectivePriority === 'medium' ? '#d97706' : '#059669' }}>{effectivePriority}</strong>
                      </h4>
                      <p>
                        Automatically assigned based on deadline. Click any button above to change.
                      </p>
                    </>
                  ) : (
                    <>
                      <h4>Set deadline</h4>
                      <p>
                        Priority is automatically calculated based on the due date. You can also pick manually above.
                      </p>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '1rem' }}>
            <label className="ct-label" style={{ margin: 0 }}>SUPPORTING MATERIALS</label>
            <Plus size={16} color="#64748b" />
          </div>
          
          <div className="ct-upload-area" onClick={() => fileInputRef.current?.click()}>
            <UploadCloud size={24} />
            <p>Drag and drop files or click<br/>to browse <span style={{ display: 'block', fontSize: '0.72rem', color: '#64748b', marginTop: '0.2rem' }}>(Max 2 MB per file)</span></p>
            <input 
              type="file" 
              multiple 
              style={{ display: 'none' }} 
              ref={fileInputRef}
              onChange={async (e) => {
                if (e.target.files) {
                  const rawFiles = Array.from(e.target.files!);
                  const compressed = await compressFiles(rawFiles);
                  const MAX_SIZE = 2 * 1024 * 1024;
                  const valid = compressed.filter(f => f.size <= MAX_SIZE);
                  const oversized = compressed.filter(f => f.size > MAX_SIZE);
                  if (oversized.length > 0) {
                    setFileSizeError(`"${oversized[0].name}" (${(oversized[0].size / (1024 * 1024)).toFixed(2)} MB) exceeds the 2MB limit. Only files 2MB or smaller are allowed.`);
                  } else {
                    setFileSizeError('');
                  }
                  if (valid.length > 0) {
                    setTasksToCreate(prev => {
                      const n = [...prev];
                      const task = { ...n[activeTab] };
                      task.files = valid;
                      n[activeTab] = task;
                      return n;
                    });
                  }
                  e.target.value = '';
                }
              }}
            />
          </div>
          {fileSizeError && (
            <div style={{ marginTop: '0.45rem', padding: '0.45rem 0.65rem', background: '#fef2f2', border: '1px solid #fecaca', borderRadius: '6px', color: '#b91c1c', fontSize: '0.76rem', fontWeight: 500 }}>
              {fileSizeError}
            </div>
          )}
          {tasksToCreate[activeTab].files.length > 0 && (
            <div className="ct-files-list">
              {tasksToCreate[activeTab].files.map((file, i) => (
                <div key={i} className="ct-file-item">
                  <span className="ct-file-name">{file.name}</span>
                  <button type="button" onClick={(e) => { 
                    e.stopPropagation(); 
                    setTasksToCreate(prev => {
                      const n = [...prev];
                      const task = { ...n[activeTab] };
                      task.files = task.files.filter((_, idx) => idx !== i);
                      n[activeTab] = task;
                      return n;
                    });
                  }}>
                    <X size={14} />
                  </button>
                </div>
              ))}
            </div>
          )}

          <label className="ct-label" style={{ marginTop: '2rem', marginBottom: '1rem' }}>REQUIRED COMPLETION FORMATS</label>
          <div className="ct-extensions-grid">
            {availableExtensions.map(ext => (
              <button
                key={ext}
                type="button"
                className={`ct-ext-btn ${tasksToCreate[activeTab].requiredExtensions.includes(ext) ? 'active' : ''}`}
                onClick={() => toggleExtension(ext)}
              >
                {ext}
              </button>
            ))}
          </div>
          
        </div>

        {/* Footer Actions */}
        <div className="ct-actions">
          <button type="button" className="ct-btn-cancel" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="ct-btn-submit" disabled={loading}>
            Create Task{tasksToCreate.length > 1 ? 's' : ''} <ArrowRight size={16} />
          </button>
        </div>

      </form>
    </div>
  );
};

export default CreateTaskView;
