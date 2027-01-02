import { Request, Response } from 'express';
import Task from '../models/Task';
import User, { PRIMARY_SUPER_ADMIN_ID } from '../models/User';
import StaffAssignment from '../models/StaffAssignment';
import mongoose from 'mongoose';
import { createNotification } from './notificationController';
import {
  sendTaskAssignedEmail,
  sendTaskReassignedFromYouEmail,
  sendTaskCollaboratorUpdateEmail,
} from '../services/emailService';
import {
  areDepartmentsEqual,
  findMatchingDepartment,
  formatDepartmentDisplayName,
  normalizeDepartmentName,
} from '../utils/normalization';
import {
  findActiveDepartmentAdmin,
  resolveCanonicalDepartmentName,
} from '../services/departmentAdminHandoff';
import {
  MAX_UPLOAD_FILE_SIZE_BYTES,
  MAX_UPLOAD_FILE_SIZE_MB,
} from '../middleware/upload';
import { getUserRatingFromTask } from '../utils/taskRatings';

const escapeRegexStr = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildDepartmentRegex = (rawDept: string): RegExp => {
  const norm = normalizeDepartmentName(rawDept);
  if (!norm) {
    return new RegExp(`^${escapeRegexStr(rawDept.trim())}$`, 'i');
  }
  const tokens = norm.split(' ').filter(Boolean).map((tok) => {
    if (tok === 'and') return '(?:&|and)';
    if (tok === 'department') return '(?:dept\\.?|department)';
    return escapeRegexStr(tok);
  });
  return new RegExp(`^\\s*${tokens.join('[\\s,.-]+')}\\s*$`, 'i');
};

const getDepartmentFilterCondition = async (rawDept: string | null | undefined) => {
  if (!rawDept || !rawDept.trim()) return null;
  const canonical = await resolveCanonicalDepartmentName(rawDept);
  const regexList: RegExp[] = [buildDepartmentRegex(rawDept)];
  if (canonical && canonical !== rawDept) {
    regexList.push(buildDepartmentRegex(canonical));
  }
  const uniqueStrings = Array.from(new Set([rawDept.trim(), ...(canonical ? [canonical] : [])]));
  return {
    $or: [
      { department: { $in: uniqueStrings } },
      ...regexList.map((rx) => ({ department: { $regex: rx } })),
      { creatorDepartment: { $in: uniqueStrings } },
      ...regexList.map((rx) => ({ creatorDepartment: { $regex: rx } })),
    ],
  };
};

const getExactDeptFieldCondition = async (field: 'department' | 'creatorDepartment', rawDept: string | null | undefined) => {
  if (!rawDept || !rawDept.trim()) return null;
  const canonical = await resolveCanonicalDepartmentName(rawDept);
  const regexList: RegExp[] = [buildDepartmentRegex(rawDept)];
  if (canonical && canonical !== rawDept) {
    regexList.push(buildDepartmentRegex(canonical));
  }
  const uniqueStrings = Array.from(new Set([rawDept.trim(), ...(canonical ? [canonical] : [])]));
  return {
    $or: [
      { [field]: { $in: uniqueStrings } },
      ...regexList.map((rx) => ({ [field]: { $regex: rx } })),
    ],
  };
};

const resolveTaskDepartment = async (
  creator: any,
  assigneeIds: string[],
  parentTask?: any
): Promise<string | null> => {
  const validIds = assigneeIds.filter((id) => mongoose.Types.ObjectId.isValid(id));
  if (validIds.length > 0) {
    const assigneeUsers = await User.find({ _id: { $in: validIds } })
      .select('_id role department')
      .lean();
    const byId = new Map<string, any>();
    for (const u of assigneeUsers as any[]) byId.set(u._id.toString(), u);
    for (const id of validIds) {
      const u = byId.get(id);
      if (u?.department && u.role !== 'super_admin') {
        return resolveCanonicalDepartmentName(u.department);
      }
    }
    for (const id of validIds) {
      const u = byId.get(id);
      if (u?.department) {
        return resolveCanonicalDepartmentName(u.department);
      }
    }
  }
  if (parentTask?.department) {
    return resolveCanonicalDepartmentName(parentTask.department);
  }
  if (creator?.department && creator.role !== 'super_admin') {
    return resolveCanonicalDepartmentName(creator.department);
  }
  if (creator?.department) {
    return resolveCanonicalDepartmentName(creator.department);
  }
  return null;
};

const getTaskCreatorContext = async (task: any) => {
  let creator: any = null;
  if (task?.createdBy && typeof task.createdBy === 'object' && task.createdBy.role) {
    creator = task.createdBy;
  } else if (task?.createdBy) {
    creator = await User.findById(task.createdBy)
      .select('role department universityId email canCreateSuperAdminTasks')
      .lean();
  }
  const isCreatorSuperAdmin = Boolean(
    creator &&
      (creator.role === 'super_admin' ||
        creator.universityId === PRIMARY_SUPER_ADMIN_ID ||
        creator.universityId === '24051' ||
        String(creator.email || '').toLowerCase() === 'vc@ctuniversity.in')
  );
  const creatorDept = task?.creatorDepartment || (creator?.role === 'department_admin' ? creator.department : null);
  const isCrossDeptCreator = Boolean(
    !isCreatorSuperAdmin &&
      creatorDept &&
      task?.department &&
      !areDepartmentsEqual(creatorDept, task.department)
  );
  return { creator, creatorDept, isCreatorSuperAdmin, isCrossDeptCreator };
};

const isCurrentDeptAdminForCreatorDept = (user: any, task: any, creatorDept?: string | null): boolean => {
  if (!user || user.role !== 'department_admin' || !user.department) return false;
  const resolvedCreatorDept = creatorDept ?? task?.creatorDepartment ?? null;
  return Boolean(resolvedCreatorDept && areDepartmentsEqual(user.department, resolvedCreatorDept));
};

const isParentTaskCreatorOwner = async (user: any, task: any): Promise<boolean> => {
  if (!user || !task?.isSubtask || !task?.parentTaskId) return false;
  const parentId = (task.parentTaskId as any)?._id || task.parentTaskId;
  if (!parentId || !mongoose.Types.ObjectId.isValid(parentId.toString())) return false;
  const parentTask = await Task.findById(parentId)
    .select('createdBy creatorDepartment department currentReviewer')
    .lean();
  if (!parentTask) return false;
  if (parentTask.createdBy && parentTask.createdBy.toString() === user._id.toString()) {
    return true;
  }
  const parentCtx = await getTaskCreatorContext(parentTask);
  return isCurrentDeptAdminForCreatorDept(user, parentTask, parentCtx.creatorDept);
};

const isCurrentDeptAdminForInternalTask = async (user: any, task: any): Promise<boolean> => {
  if (!user || user.role !== 'department_admin' || !user.department) return false;
  const { creatorDept, isCreatorSuperAdmin, isCrossDeptCreator } = await getTaskCreatorContext(task);
  if (isCreatorSuperAdmin) return false;
  // Replacement dept admin inherits full management of tasks created by their department's previous admins (including cross-dept tasks)
  if (creatorDept && areDepartmentsEqual(user.department, creatorDept)) return true;
  if (!task?.department || !areDepartmentsEqual(user.department, task.department)) return false;
  if (isCrossDeptCreator || task.workflowType === 'super_admin_direct') return false;
  return true;
};

const resolveCreatorDeptAdminReviewerId = async (
  creatorDept: string | null | undefined,
  fallbackUserId: mongoose.Types.ObjectId | null
): Promise<mongoose.Types.ObjectId | null> => {
  if (creatorDept) {
    const activeAdmin = await findActiveDepartmentAdmin(creatorDept);
    if (activeAdmin) {
      return activeAdmin._id as mongoose.Types.ObjectId;
    }
  }
  return fallbackUserId;
};

const buildDeptAdminPendingReviewFilter = async (user: any) => {
  const activeDeptAdmins = await User.find({
    role: 'department_admin',
    isActive: true,
    _id: { $ne: user._id },
  })
    .select('_id department')
    .lean();

  const otherDeptAdminIds = (activeDeptAdmins as any[])
    .filter(
      (a) =>
        !user.department ||
        !a.department ||
        !areDepartmentsEqual(a.department, user.department)
    )
    .map((a) => a._id);

  const myCreatorDeptCond = await getExactDeptFieldCondition('creatorDepartment', user.department);
  const notOtherCreatorDept: any[] = [];
  if (user.department) {
    const otherDepts = Array.from(
      new Set(
        (activeDeptAdmins as any[])
          .map((a) => a.department)
          .filter((d) => d && !areDepartmentsEqual(d, user.department))
      )
    );
    if (otherDepts.length > 0) {
      notOtherCreatorDept.push({
        $or: [
          { creatorDepartment: null },
          { creatorDepartment: '' },
          { creatorDepartment: { $exists: false } },
          { creatorDepartment: { $nin: otherDepts } },
        ],
      });
    }
  }

  const deptStageClause: any = {
    reviewStage: 'department_admin',
    $or: [
      {
        currentReviewer: user._id,
        $or: [
          {
            $and: [
              { createdBy: { $nin: otherDeptAdminIds } },
              ...notOtherCreatorDept,
            ],
          },
          { delegatedTo: { $ne: null } },
        ],
      },
      {
        $and: [
          { createdBy: { $nin: otherDeptAdminIds } },
          ...notOtherCreatorDept,
          {
            $or: [
              { currentReviewer: null },
              { currentReviewer: { $nin: otherDeptAdminIds } },
            ],
          },
        ],
      },
    ],
  };

  const orClauses: any[] = [deptStageClause];
  if (myCreatorDeptCond) {
    orClauses.push({
      ...myCreatorDeptCond,
      $or: [
        { delegatedTo: null },
        { currentReviewer: user._id },
        { reviewStage: 'super_admin' },
      ],
    });
  }
  if (user.canCreateSuperAdminTasks) {
    orClauses.push({
      createdBy: user._id,
      $or: [
        { delegatedTo: null },
        { currentReviewer: user._id },
        { reviewStage: 'super_admin' },
      ],
    });
  }

  return {
    status: 'submitted_for_review',
    $or: orClauses,
  };
};

const resolveCurrentDeptAdminReviewerId = async (
  task: any,
  fallbackUserId: mongoose.Types.ObjectId | null
): Promise<mongoose.Types.ObjectId | null> => {
  if (task?.department) {
    const activeAdmin = await findActiveDepartmentAdmin(task.department);
    if (activeAdmin) {
      return activeAdmin._id as mongoose.Types.ObjectId;
    }
  }
  return fallbackUserId;
};

/** Helper to check if a Department Admin can assign/manage a specific staff member */
const checkAdminStaffPermission = async (adminId: string, staffId: string) => {
  if (adminId === staffId) return true; // Can assign to self
  
  const assignment = await StaffAssignment.findOne({
    adminId,
    staffId,
    isActive: true
  });
  if (assignment) return true;

  // Also allow if admin and staff belong to the same department
  const [adminUser, staffUser] = await Promise.all([
    User.findById(adminId).select('department role'),
    User.findById(staffId).select('department role')
  ]);
  if (
    adminUser &&
    staffUser &&
    adminUser.role === 'department_admin' &&
    adminUser.department &&
    staffUser.department &&
    adminUser.department.trim().toLowerCase() === staffUser.department.trim().toLowerCase()
  ) {
    return true;
  }

  return false;
};

// POST /api/tasks
export const createTask = async (req: Request, res: Response) => {
  try {
    const { title, description, deadline, assignedTo, priority } = req.body;
    let { requiredCompletionExtensions, isSubtask, parentTaskId } = req.body;
    const user = req.user;

    let normalizedPriority: 'low' | 'medium' | 'high' | null = null;
    if (priority && typeof priority === 'string') {
      const p = priority.toLowerCase().trim();
      if (p === 'low' || p === 'medium' || p === 'high') {
        normalizedPriority = p as 'low' | 'medium' | 'high';
      }
    }

    // Staff cannot create tasks
    if (user.role === 'staff') {
      return res.status(403).json({ success: false, message: 'Forbidden. Staff cannot create tasks.' });
    }

    if (!title || !description || !deadline) {
      return res.status(400).json({ success: false, message: 'Title, description, and deadline are required.' });
    }

    const parsedDeadline = new Date(deadline);
    if (isNaN(parsedDeadline.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid deadline date.' });
    }

    let parsedExtensions: string[] = [];
    if (requiredCompletionExtensions) {
      try {
        parsedExtensions = JSON.parse(requiredCompletionExtensions);
      } catch (e) {
        // If not a JSON string, it might just be a comma-separated string or array
        if (Array.isArray(requiredCompletionExtensions)) {
          parsedExtensions = requiredCompletionExtensions;
        } else if (typeof requiredCompletionExtensions === 'string') {
          parsedExtensions = requiredCompletionExtensions.split(',').map(s => s.trim());
        }
      }
    }

    let parsedIsSubtask = isSubtask === 'true' || isSubtask === true;
    let parentTaskDoc: any = null;

    if (parsedIsSubtask) {
      if (!parentTaskId) {
        return res.status(400).json({ success: false, message: 'Parent Task is required for subtasks.' });
      }
      parentTaskDoc = await Task.findById(parentTaskId);
      if (!parentTaskDoc) {
        return res.status(400).json({ success: false, message: 'Invalid Parent Task.' });
      }
    }

    // Parse assignees (can be single ID string, array of ID strings, JSON array string, or comma-separated)
    let rawAssignees: string[] = [];
    if (Array.isArray(assignedTo)) {
      rawAssignees = assignedTo.flatMap(item => {
        if (typeof item === 'string') {
          const t = item.trim();
          if (t.startsWith('[') && t.endsWith(']')) {
            try { return JSON.parse(t); } catch { return t; }
          }
          if (t.includes(',')) return t.split(',').map(s => s.trim());
          return t;
        }
        return String(item || '').trim();
      });
    } else if (typeof assignedTo === 'string' && assignedTo.trim()) {
      const trimmed = assignedTo.trim();
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        try {
          const parsed = JSON.parse(trimmed);
          rawAssignees = Array.isArray(parsed) ? parsed : [trimmed];
        } catch {
          rawAssignees = trimmed.split(',').map(s => s.trim());
        }
      } else if (trimmed.includes(',')) {
        rawAssignees = trimmed.split(',').map(s => s.trim());
      } else {
        rawAssignees = [trimmed];
      }
    }

    const uniqueAssigneeIds = Array.from(
      new Set(rawAssignees.map(id => String(id || '').trim()).filter(Boolean))
    );

    interface ValidatedAssigneeInfo {
      assigneeId: string | null;
      workflowType?: 'super_admin_direct' | 'department_admin';
    }

    const validatedAssignees: ValidatedAssigneeInfo[] = [];

    if (uniqueAssigneeIds.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'At least one assignee is required to create a task.'
      });
    } else {
      for (const targetId of uniqueAssigneeIds) {
        const targetUser = await User.findById(targetId);
        if (!targetUser || !targetUser.isActive) {
          return res.status(400).json({
            success: false,
            message: `Target assigned user (${targetId}) is invalid or inactive.`
          });
        }

        let workflowType: 'super_admin_direct' | 'department_admin' | undefined = undefined;

        if (user.role === 'super_admin' || user.canCreateSuperAdminTasks) {
          if (targetUser.role === 'department_admin') {
            workflowType = 'department_admin';
          } else {
            workflowType = 'super_admin_direct';
          }
        } else if (user.role === 'department_admin') {
          const hasPermission = await checkAdminStaffPermission(user._id.toString(), targetId);
          if (!hasPermission) {
            return res.status(403).json({
              success: false,
              message: `Forbidden. You can only assign tasks to yourself or your active staff (${targetUser.name}).`
            });
          }
          workflowType = 'department_admin';
        }

        validatedAssignees.push({
          assigneeId: targetId,
          workflowType
        });
      }
    }

    // Handle File Uploads via GridFSBucket (stored once for all task copies)
    const attachmentIds: mongoose.Types.ObjectId[] = [];
    if (req.files && Array.isArray(req.files) && req.files.length > 0) {
      for (const file of req.files as Express.Multer.File[]) {
        if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
          return res.status(400).json({
            success: false,
            message: `File "${file.originalname}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_UPLOAD_FILE_SIZE_MB}MB limit. Please upload files ${MAX_UPLOAD_FILE_SIZE_MB}MB or smaller.`,
          });
        }
      }
      const db = mongoose.connection.db;
      if (db) {
        const bucket = new mongoose.mongo.GridFSBucket(db, {
          bucketName: 'attachments'
        });
        
        for (const file of req.files) {
          await new Promise<void>((resolve, reject) => {
            const uploadStream = bucket.openUploadStream(file.originalname, {
              contentType: file.mimetype
            });
            uploadStream.end(file.buffer);
            uploadStream.on('finish', () => {
              attachmentIds.push(uploadStream.id as mongoose.Types.ObjectId);
              resolve();
            });
            uploadStream.on('error', reject);
          });
        }
      }
    }

    const requestedMode = req.body.assignmentMode === 'shared' ? 'shared' : 'individual';
    const creatorDepartment =
      user.role === 'department_admin' && user.department
        ? await resolveCanonicalDepartmentName(user.department)
        : null;
    const createdTasks = [];

    if (requestedMode === 'shared' && uniqueAssigneeIds.length > 0) {
      const primaryAssignee = validatedAssignees[0]?.assigneeId || null;
      const wfType = validatedAssignees[0]?.workflowType;
      const taskDepartment = await resolveTaskDepartment(user, uniqueAssigneeIds, parentTaskDoc);

      const task = new Task({
        title,
        description,
        deadline: parsedDeadline,
        createdBy: user._id,
        assignedTo: primaryAssignee,
        coAssignees: uniqueAssigneeIds,
        assignmentMode: 'shared',
        workflowType: wfType,
        department: taskDepartment,
        creatorDepartment,
        priority: normalizedPriority,
        attachments: attachmentIds,
        requiredCompletionExtensions: parsedExtensions,
        isSubtask: parsedIsSubtask,
        parentTaskId: parsedIsSubtask ? parentTaskId : null
      });

      await task.save();

      const populatedTask = await Task.findById(task._id)
        .populate('createdBy', 'name role universityId email department')
        .populate('assignedTo', 'name role department universityId email')
        .populate('coAssignees', 'name role department universityId email')
        .populate('parentTaskId', 'taskId title');

      const creatorUser = (populatedTask?.createdBy as any) || user;
      const isVc = (
        creatorUser?.universityId === '24051' || 
        creatorUser?.email?.toLowerCase() === 'vc@ctuniversity.in' || 
        creatorUser?.name?.toLowerCase().includes('nitin') ||
        creatorUser?.name?.toLowerCase().includes('vice chancellor')
      );
      const creatorName = isVc ? "Vice Chancellor's Office" : creatorUser.name;
      const creatorEmail = isVc ? 'vc@ctuniversity.in' : (creatorUser.email || user.email);

      for (const targetId of uniqueAssigneeIds) {
        if (targetId.toString() !== user._id.toString()) {
          createNotification(
            targetId,
            'task_assigned',
            'New Team Task Assigned',
            `Team Task #${populatedTask?.taskId || ''} "${title}" has been assigned to you collaboratively.`,
            task._id,
            user._id
          );

          const targetMember = (populatedTask?.coAssignees as any[])?.find(
            (m: any) => m._id.toString() === targetId.toString()
          );
          if (targetMember?.email) {
            sendTaskAssignedEmail(
              targetMember.email,
              targetMember.name,
              title,
              populatedTask?.taskId || '',
              creatorName,
              creatorUser.role || user.role,
              parsedDeadline,
              description,
              creatorEmail,
              populatedTask?._id?.toString()
            ).catch((err) => console.error('Error sending task assigned email:', err));
          }
        }
      }

      createdTasks.push(populatedTask);
    } else {
      for (const info of validatedAssignees) {
        const taskDepartment = await resolveTaskDepartment(
          user,
          info.assigneeId ? [info.assigneeId] : [],
          parentTaskDoc
        );
        const task = new Task({
          title,
          description,
          deadline: parsedDeadline,
          createdBy: user._id,
          assignedTo: info.assigneeId,
          coAssignees: info.assigneeId ? [info.assigneeId] : [],
          assignmentMode: 'individual',
          workflowType: info.workflowType,
          department: taskDepartment,
          creatorDepartment,
          priority: normalizedPriority,
          attachments: attachmentIds,
          requiredCompletionExtensions: parsedExtensions,
          isSubtask: parsedIsSubtask,
          parentTaskId: parsedIsSubtask ? parentTaskId : null
        });

        await task.save();

        const populatedTask = await Task.findById(task._id)
          .populate('createdBy', 'name role universityId email department')
          .populate('assignedTo', 'name role department universityId email')
          .populate('coAssignees', 'name role department universityId email')
          .populate('parentTaskId', 'taskId title');

        // Notify assignee about new task
        if (info.assigneeId && info.assigneeId.toString() !== user._id.toString()) {
          createNotification(
            info.assigneeId,
            'task_assigned',
            'New Task Assigned',
            `Task #${populatedTask?.taskId || ''} "${title}" has been assigned to you.`,
            task._id,
            user._id
          );

          const targetAssignee = populatedTask?.assignedTo as any;
          if (targetAssignee?.email) {
            const creatorUser = (populatedTask?.createdBy as any) || user;
            const isVc = (
              creatorUser?.universityId === '24051' || 
              creatorUser?.email?.toLowerCase() === 'vc@ctuniversity.in' || 
              creatorUser?.name?.toLowerCase().includes('nitin') ||
              creatorUser?.name?.toLowerCase().includes('vice chancellor')
            );
            const creatorName = isVc ? "Vice Chancellor's Office" : creatorUser.name;
            const creatorEmail = isVc ? 'vc@ctuniversity.in' : (creatorUser.email || user.email);

            sendTaskAssignedEmail(
              targetAssignee.email,
              targetAssignee.name,
              title,
              populatedTask?.taskId || '',
              creatorName,
              creatorUser.role || user.role,
              parsedDeadline,
              description,
              creatorEmail,
              populatedTask?._id?.toString()
            ).catch((err) => console.error('Error sending task assigned email:', err));
          }
        }

        createdTasks.push(populatedTask);
      }
    }

    return res.status(201).json({
      success: true,
      data: {
        task: createdTasks[0],
        tasks: createdTasks
      }
    });
  } catch (error) {
    console.error('Error creating task:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

const COMPLETED_TASK_STATUSES = ['completed', 'approved'];
const OVERDUE_EXCLUDED_STATUSES = [...COMPLETED_TASK_STATUSES, 'on_hold'];

const populateTaskQuery = (taskQuery: any) =>
  taskQuery
    .populate('createdBy', 'name role universityId email department')
    .populate('assignedTo', 'name role department universityId email')
    .populate('delegatedTo', 'name role department universityId email')
    .populate('coAssignees', 'name role department universityId email')
    .populate('reviewRequestedBy', 'name role department universityId email')
    .populate('ratedBy', 'name role universityId')
    .populate('ratedUser', 'name role department universityId')
    .populate('individualRatings.user', 'name role department universityId email')
    .populate('individualRatings.ratedBy', 'name role universityId')
    .populate('pausedBy', 'name role universityId')
    .populate('handedOverFrom', 'name role universityId department')
    .populate('parentTaskId', 'taskId title createdBy creatorDepartment department')
    .populate('extensionRequest.requestedBy', 'name role department universityId email')
    .populate('extensionRequest.deptAdminActionBy', 'name role department universityId email')
    .populate('extensionRequest.decidedBy', 'name role department universityId email');

const appendAndCondition = (query: any, condition: any) => {
  if (query.$and) {
    query.$and.push(condition);
  } else if (query.$or) {
    query.$and = [{ $or: query.$or }, condition];
    delete query.$or;
  } else {
    Object.assign(query, condition);
  }
};

const assembleSubtasksForTasks = async (tasks: any[]) => {
  if (!tasks.length) return [];
  const taskIds = tasks.map(t => t._id);
  const subtaskDocs = await Task.find({ parentTaskId: { $in: taskIds }, isSubtask: true })
    .populate('createdBy', 'name role universityId email department')
    .populate('assignedTo', 'name role department universityId email')
    .populate('delegatedTo', 'name role department universityId email')
    .populate('coAssignees', 'name role department universityId email')
    .populate('ratedBy', 'name role universityId')
    .populate('ratedUser', 'name role department universityId')
    .populate('individualRatings.user', 'name role department universityId email')
    .populate('individualRatings.ratedBy', 'name role universityId')
    .populate('parentTaskId', 'taskId title createdBy creatorDepartment department')
    .sort({ createdAt: 1 });

  const subtaskMap: { [key: string]: any[] } = {};
  for (const st of subtaskDocs) {
    const pId = st.parentTaskId ? st.parentTaskId.toString() : '';
    if (pId) {
      if (!subtaskMap[pId]) subtaskMap[pId] = [];
      subtaskMap[pId].push(st);
    }
  }

  return tasks.map(t => {
    const obj: any = t.toObject ? t.toObject() : t;
    const stList = subtaskMap[obj._id.toString()] || [];
    obj.subtasks = stList;
    obj.subtaskCount = stList.length;
    obj.hasSubtasks = stList.length > 0;
    return obj;
  });
};

const buildSuperAdminVisibility = async (
  user: any,
  options: { teamOnly?: boolean; delegatedAdminOnly?: boolean } = {}
) => {
  const myStaffAssignments = await StaffAssignment.find({ adminId: user._id, isActive: true });
  const myStaffIds = myStaffAssignments.map(a => a.staffId);
  const isPrimarySuperAdmin = user.universityId === PRIMARY_SUPER_ADMIN_ID;

  // Find all delegated super admins (super admins other than 10001)
  const otherSuperAdmins = await User.find({
    role: 'super_admin',
    universityId: { $ne: PRIMARY_SUPER_ADMIN_ID },
  }).select('_id');
  const otherSuperAdminIds = otherSuperAdmins.map(u => u._id);

  let visibilityCond: any;

  if (options.delegatedAdminOnly) {
    visibilityCond = { createdBy: { $in: otherSuperAdminIds } };
  } else if (options.teamOnly) {
    visibilityCond = {
      $or: [
        { assignedTo: { $in: myStaffIds } },
        { delegatedTo: { $in: myStaffIds } },
        { coAssignees: { $in: myStaffIds } },
        { createdBy: user._id, assignedTo: { $in: myStaffIds } }
      ]
    };
  } else {
    visibilityCond = {
      $or: [
        { createdBy: user._id },
        ...(isPrimarySuperAdmin ? [{ createdBy: { $in: otherSuperAdminIds } }] : []),
        { assignedTo: user._id },
        { delegatedTo: user._id },
        { coAssignees: user._id },
        { assignedTo: { $in: myStaffIds } },
        { delegatedTo: { $in: myStaffIds } },
        { coAssignees: { $in: myStaffIds } },
        { reviewStage: 'super_admin' },
        { currentReviewer: user._id }
      ]
    };
  }

  return { visibilityCond, myStaffIds, otherSuperAdminIds, isPrimarySuperAdmin };
};

// GET /api/tasks/dashboard-stats
export const getSuperAdminDashboardStats = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    if (!user || user.role !== 'super_admin') {
      return res.status(403).json({ success: false, message: 'Forbidden. Super Admin access required.' });
    }

    const { visibilityCond, otherSuperAdminIds, isPrimarySuperAdmin } = await buildSuperAdminVisibility(user);
    const now = new Date();
    const delegatedBase = { createdBy: { $in: otherSuperAdminIds } };

    const [
      allVisibleSlim,
      pendingDeadlineRequests,
      recentTasksRaw,
      delegatedCountsAndTasks
    ] = await Promise.all([
      Task.find(visibilityCond)
        .select('status deadline assignedTo delegatedTo')
        .populate('assignedTo', 'department')
        .populate('delegatedTo', 'department')
        .lean(),
      Task.countDocuments({
        extensionRequest: { $ne: null },
        'extensionRequest.status': { $in: ['pending', 'endorsed'] }
      }),
      populateTaskQuery(Task.find(visibilityCond).sort({ createdAt: -1 }).limit(40)),
      isPrimarySuperAdmin
        ? Promise.all([
            Task.countDocuments(delegatedBase),
            Task.countDocuments({ ...delegatedBase, status: 'pending' }),
            Task.countDocuments({ ...delegatedBase, status: 'submitted_for_review' }),
            populateTaskQuery(Task.find(delegatedBase).sort({ createdAt: -1 }).limit(30))
          ])
        : Promise.resolve([0, 0, 0, [] as any[]] as const)
    ]);

    const metrics = {
      total: allVisibleSlim.length,
      pending: 0,
      inProgress: 0,
      inReview: 0,
      onHold: 0,
      completed: 0,
      rejected: 0,
      overdue: 0
    };

    const schoolMap = new Map<
      string,
      { department: string; total: number; active: number; pending: number; inProgress: number; inReview: number; completed: number; overdue: number }
    >();

    for (const task of allVisibleSlim as any[]) {
      const status = task.status;
      const isCompleted = COMPLETED_TASK_STATUSES.includes(status);
      const isHeld = status === 'on_hold';
      const isOverdue = !isCompleted && !isHeld && Boolean(task.deadline) && new Date(task.deadline) < now;

      if (status === 'pending') metrics.pending += 1;
      else if (status === 'in_progress') metrics.inProgress += 1;
      else if (status === 'submitted_for_review') metrics.inReview += 1;
      else if (isHeld) metrics.onHold += 1;
      else if (isCompleted) metrics.completed += 1;
      else if (status === 'rejected') metrics.rejected += 1;

      if (isOverdue) metrics.overdue += 1;

      const dept = (task.assignedTo?.department || task.delegatedTo?.department || '').trim();
      if (!dept || dept === 'Unassigned') continue;

      if (!schoolMap.has(dept)) {
        schoolMap.set(dept, {
          department: dept,
          total: 0,
          active: 0,
          pending: 0,
          inProgress: 0,
          inReview: 0,
          completed: 0,
          overdue: 0
        });
      }

      const entry = schoolMap.get(dept)!;
      entry.total += 1;
      if (isCompleted) {
        entry.completed += 1;
      } else if (!isHeld) {
        entry.active += 1;
        if (status === 'pending') entry.pending += 1;
        else if (status === 'in_progress') entry.inProgress += 1;
        else if (status === 'submitted_for_review') entry.inReview += 1;
        if (isOverdue) entry.overdue += 1;
      }
    }

    const schoolsNeedingAttention = Array.from(schoolMap.values())
      .filter(s => s.active > 0 || s.overdue > 0)
      .sort((a, b) => {
        if (b.overdue !== a.overdue) return b.overdue - a.overdue;
        if (b.active !== a.active) return b.active - a.active;
        return a.department.localeCompare(b.department);
      })
      .slice(0, 5);

    const [delAll, delPending, delInReview, delTasksRaw] = delegatedCountsAndTasks;
    const [recentTasks, delegatedTasks] = await Promise.all([
      assembleSubtasksForTasks(recentTasksRaw),
      isPrimarySuperAdmin ? assembleSubtasksForTasks(delTasksRaw as any[]) : Promise.resolve([])
    ]);

    return res.status(200).json({
      success: true,
      data: {
        metrics,
        pendingDeadlineRequests,
        schoolsNeedingAttention,
        recentTasks,
        delegatedOversight: {
          enabled: isPrimarySuperAdmin,
          counts: {
            all: delAll,
            pending: delPending,
            inReview: delInReview
          },
          tasks: delegatedTasks
        }
      }
    });
  } catch (error) {
    console.error('Error fetching super admin dashboard stats:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/tasks/dept-dashboard-stats
export const getDeptDashboardStats = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    if (!user || !['department_admin', 'super_admin'].includes(user.role)) {
      return res.status(403).json({ success: false, message: 'Forbidden. Admin access required.' });
    }

    const myStaffAssignments = await StaffAssignment.find({ adminId: user._id, isActive: true });
    const myStaffIds = myStaffAssignments.map((a) => a.staffId);
    const deptFilterCond = await getDepartmentFilterCondition(user.department);

    const visibilityQuery: any = {
      $or: [
        { createdBy: user._id },
        { assignedTo: user._id },
        { delegatedTo: user._id },
        { coAssignees: user._id },
        { assignedTo: { $in: myStaffIds } },
        { delegatedTo: { $in: myStaffIds } },
        { coAssignees: { $in: myStaffIds } },
        { currentReviewer: user._id },
        ...(deptFilterCond ? deptFilterCond.$or : []),
      ],
    };

    const myCreatorDeptCond = await getExactDeptFieldCondition('creatorDepartment', user.department);
    const createdByMyDeptOr: any[] = [{ createdBy: user._id }];
    if (myCreatorDeptCond) createdByMyDeptOr.push(...myCreatorDeptCond.$or);

    const rawDeptScope = String(req.query.deptScope || '').trim().toLowerCase();
    const deptScope: 'all' | 'assigned' | 'created' =
      rawDeptScope === 'assigned' || rawDeptScope === 'created' ? rawDeptScope : 'all';

    const scopedQuery: any =
      deptScope === 'assigned'
        ? { $and: [visibilityQuery, { $nor: createdByMyDeptOr }] }
        : deptScope === 'created'
        ? { $and: [visibilityQuery, { $or: createdByMyDeptOr }] }
        : visibilityQuery;

    const [allTasksSlim, pendingReviewTasks, totalAllCount, createdCount] = await Promise.all([
      Task.find(scopedQuery)
        .select('status deadline priority submittedAt completedAt updatedAt createdAt assignedTo delegatedTo coAssignees')
        .lean(),
      user.role === 'department_admin'
        ? buildDeptAdminPendingReviewFilter(user).then((pendingFilter) =>
            Task.countDocuments({ $and: [scopedQuery, pendingFilter] })
          )
        : Task.countDocuments({
            $and: [scopedQuery, { status: 'submitted_for_review', reviewStage: 'super_admin' }],
          }),
      Task.countDocuments(visibilityQuery),
      Task.countDocuments({ $and: [visibilityQuery, { $or: createdByMyDeptOr }] }),
    ]);

    const now = new Date();
    const totalTasks = allTasksSlim.length;
    const assignedCount = Math.max(0, totalAllCount - createdCount);
    let completedTasks = 0;
    let activeTasks = 0;
    let highPriorityTasks = 0;
    let overdueTasks = 0;
    let onHoldTasks = 0;
    let pendingTasks = 0;
    let inProgressTasks = 0;
    let inReviewTasks = 0;
    let rejectedTasks = 0;
    const priorityCounts = {
      overdue: 0,
      high: 0,
      medium: 0,
      low: 0,
    };
    const staffWorkload: Record<string, number> = {};
    const staffStats: Record<string, { active: number; completed: number; overdue: number }> = {};

    // Prepare last 6 calendar-week buckets (Mon–Sun)
    const MS_PER_DAY = 86400000;
    const startOfToday = new Date(now);
    startOfToday.setHours(0, 0, 0, 0);
    const dayOfWeek = (startOfToday.getDay() + 6) % 7; // Monday = 0
    const startOfThisWeek = new Date(startOfToday.getTime() - dayOfWeek * MS_PER_DAY);
    const weeklyBuckets = Array.from({ length: 6 }, (_, idx) => {
      const weekStart = new Date(startOfThisWeek.getTime() - (5 - idx) * 7 * MS_PER_DAY);
      const weekEnd = new Date(weekStart.getTime() + 7 * MS_PER_DAY);
      const label = weekStart.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
      return {
        label,
        startMs: weekStart.getTime(),
        endMs: weekEnd.getTime(),
        created: 0,
        completed: 0,
      };
    });

    const bumpWeekly = (dateVal: any, field: 'created' | 'completed') => {
      if (!dateVal) return;
      const ms = new Date(dateVal).getTime();
      if (isNaN(ms)) return;
      for (const b of weeklyBuckets) {
        if (ms >= b.startMs && ms < b.endMs) {
          b[field] += 1;
          break;
        }
      }
    };

    const getTaskMembers = (t: any): string[] => {
      const memberIds = new Set<string>();
      if (t.delegatedTo) memberIds.add(t.delegatedTo.toString());
      if (t.assignedTo && !t.delegatedTo) memberIds.add(t.assignedTo.toString());
      if (Array.isArray(t.coAssignees)) {
        for (const ca of t.coAssignees) {
          if (ca) memberIds.add(ca.toString());
        }
      }
      return Array.from(memberIds);
    };

    for (const t of allTasksSlim as any[]) {
      bumpWeekly(t.createdAt, 'created');
      const isCompleted = COMPLETED_TASK_STATUSES.includes(t.status);
      const isHeld = t.status === 'on_hold';
      const memberIds = getTaskMembers(t);

      if (isCompleted) {
        completedTasks += 1;
        bumpWeekly(t.completedAt || t.updatedAt, 'completed');
        for (const mId of memberIds) {
          if (!staffStats[mId]) staffStats[mId] = { active: 0, completed: 0, overdue: 0 };
          staffStats[mId].completed += 1;
        }
      } else if (isHeld) {
        onHoldTasks += 1;
      } else {
        activeTasks += 1;
        if (t.status === 'pending') pendingTasks += 1;
        else if (t.status === 'in_progress') inProgressTasks += 1;
        else if (t.status === 'submitted_for_review') inReviewTasks += 1;
        else if (t.status === 'rejected') rejectedTasks += 1;

        const isTaskOverdue = Boolean(t.deadline && new Date(t.deadline) < now);
        if (isTaskOverdue) {
          overdueTasks += 1;
        }

        for (const mId of memberIds) {
          staffWorkload[mId] = (staffWorkload[mId] || 0) + 1;
          if (!staffStats[mId]) staffStats[mId] = { active: 0, completed: 0, overdue: 0 };
          staffStats[mId].active += 1;
          if (isTaskOverdue) staffStats[mId].overdue += 1;
        }

        let isHighOrOverdue = false;
        let bucket: 'overdue' | 'high' | 'medium' | 'low' = 'low';
        if (!t.deadline) {
          const mp = String(t.priority || '').toLowerCase().trim();
          if (mp === 'high' || mp === 'red') {
            isHighOrOverdue = true;
            bucket = 'high';
          } else if (mp === 'medium' || mp === 'yellow') {
            bucket = 'medium';
          } else {
            bucket = 'low';
          }
        } else {
          const deadlineDay = new Date(t.deadline);
          const compDate =
            t.status === 'submitted_for_review' && (t.submittedAt || t.completedAt || t.updatedAt)
              ? new Date(t.submittedAt || t.completedAt || t.updatedAt)
              : now;
          deadlineDay.setHours(0, 0, 0, 0);
          const compDay = new Date(compDate);
          compDay.setHours(0, 0, 0, 0);
          const diffDays = Math.ceil((deadlineDay.getTime() - compDay.getTime()) / MS_PER_DAY);
          const manualPriority = String(t.priority || '').toLowerCase().trim();
          if (diffDays < 0) {
            isHighOrOverdue = true;
            bucket = 'overdue';
          } else if (manualPriority) {
            if (manualPriority === 'high' || manualPriority === 'red') {
              isHighOrOverdue = true;
              bucket = 'high';
            } else if (manualPriority === 'medium' || manualPriority === 'yellow') {
              bucket = 'medium';
            } else {
              bucket = 'low';
            }
          } else if (diffDays <= 5) {
            isHighOrOverdue = true;
            bucket = 'high';
          } else if (diffDays <= 10) {
            bucket = 'medium';
          } else {
            bucket = 'low';
          }
        }
        priorityCounts[bucket] += 1;
        if (isHighOrOverdue) {
          highPriorityTasks += 1;
        }
      }
    }

    const completionRate = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
    const weeklyTrend = weeklyBuckets.map(({ label, created, completed }) => ({
      label,
      created,
      completed,
    }));

    return res.status(200).json({
      success: true,
      data: {
        scope: deptScope,
        totalTasks,
        completedTasks,
        completionRate,
        activeTasks,
        highPriorityTasks,
        pendingReviewTasks,
        overdueTasks,
        onHoldTasks,
        pendingTasks,
        inProgressTasks,
        inReviewTasks,
        rejectedTasks,
        assignedCount,
        createdCount,
        priorityCounts,
        weeklyTrend,
        staffWorkload,
        staffStats,
      },
    });
  } catch (error) {
    console.error('Error fetching department dashboard stats:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

const authorizeTargetUserTasksAccess = async (
  requester: any,
  targetUserId: string
): Promise<{ allowed: true; targetUser: any } | { allowed: false; status: number; message: string }> => {
  if (!mongoose.Types.ObjectId.isValid(targetUserId) || targetUserId.length !== 24) {
    return { allowed: false, status: 400, message: 'Invalid user ID.' };
  }

  const targetUser = await User.findById(targetUserId).select('-passwordHash').lean();
  if (!targetUser) {
    return { allowed: false, status: 404, message: 'User not found.' };
  }

  const requesterId = requester._id.toString();
  const targetId = (targetUser as any)._id.toString();

  if (requester.role === 'super_admin') {
    const isPrimarySuperAdmin = requester.universityId === PRIMARY_SUPER_ADMIN_ID;
    const isExecutiveAdminUser = requester.isExecutiveAdmin === true;
    if (!isPrimarySuperAdmin && (targetUser as any).universityId === PRIMARY_SUPER_ADMIN_ID) {
      return { allowed: false, status: 404, message: 'User not found.' };
    }
    if (!isPrimarySuperAdmin && !isExecutiveAdminUser && (targetUser as any).isExecutiveAdmin === true) {
      return { allowed: false, status: 404, message: 'User not found.' };
    }
    return { allowed: true, targetUser };
  }

  if (requester.role === 'department_admin') {
    if (targetId === requesterId) {
      return { allowed: true, targetUser };
    }
    const isAssignedToMyTeam = await StaffAssignment.exists({
      adminId: requester._id,
      staffId: (targetUser as any)._id,
      isActive: true,
    });
    if (!isAssignedToMyTeam) {
      return {
        allowed: false,
        status: 403,
        message: 'Forbidden. You can only view tasks of members assigned to your own team.',
      };
    }
    return { allowed: true, targetUser };
  }

  // Staff may only query their own tasks
  if (targetId !== requesterId) {
    return {
      allowed: false,
      status: 403,
      message: 'Forbidden. You do not have permission to view another user\'s tasks.',
    };
  }
  return { allowed: true, targetUser };
};

const DEADLINE_SORT_MODES = new Set([
  'deadline_nearest',
  'deadline_farthest',
  'overdue_most',
  'overdue_least',
]);

const getStartOfDayWithTz = (date: Date, tzOffsetMinutes?: number): number => {
  if (typeof tzOffsetMinutes === 'number' && Number.isFinite(tzOffsetMinutes)) {
    // Convert UTC timestamp into user's local clock time (tzOffset = JS getTimezoneOffset(), e.g. -330 for IST)
    const localMs = date.getTime() - tzOffsetMinutes * 60000;
    const local = new Date(localMs);
    local.setUTCHours(0, 0, 0, 0);
    return local.getTime() + tzOffsetMinutes * 60000;
  }
  const d = new Date(date);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

const getDeadlineDayDiffServer = (
  deadlineVal: Date | string | null | undefined,
  todayStartMs: number,
  tzOffsetMinutes?: number
): number | null => {
  if (!deadlineVal) return null;
  const d = new Date(deadlineVal);
  if (isNaN(d.getTime())) return null;
  const deadlineStartMs = getStartOfDayWithTz(d, tzOffsetMinutes);
  return Math.round((deadlineStartMs - todayStartMs) / 86400000);
};

const sortLeanTasksByDeadlineMode = (
  items: Array<{ _id: any; deadline?: any; createdAt?: any }>,
  mode: string,
  tzOffsetMinutes?: number
) => {
  const todayStartMs = getStartOfDayWithTz(new Date(), tzOffsetMinutes);

  const getRank = (diff: number | null) => {
    if (diff === null) return { group: 2, primary: 0 }; // Always bottom
    if (mode === 'deadline_nearest') {
      // Upcoming & Due Today (0, 1, 2, ...) first, then Overdue (-1, -2, -3, ...)
      return diff >= 0
        ? { group: 0, primary: diff }
        : { group: 1, primary: Math.abs(diff) };
    }
    if (mode === 'deadline_farthest') {
      // Upcoming & Due Today descending (30, 10, 1, 0) first, then Overdue (-1, -2, -3, ...)
      return diff >= 0
        ? { group: 0, primary: -diff }
        : { group: 1, primary: Math.abs(diff) };
    }
    if (mode === 'overdue_most') {
      // Most Overdue (-30, -10, -1) first, then Due Today & Upcoming (0, 1, 2, ...)
      return diff < 0
        ? { group: 0, primary: diff }
        : { group: 1, primary: diff };
    }
    // overdue_least: Least Overdue (-1, -2, -10) first, then Due Today & Upcoming (0, 1, 2, ...)
    return diff < 0
      ? { group: 0, primary: -diff }
      : { group: 1, primary: diff };
  };

  return [...items].sort((a, b) => {
    const diffA = getDeadlineDayDiffServer(a.deadline, todayStartMs, tzOffsetMinutes);
    const diffB = getDeadlineDayDiffServer(b.deadline, todayStartMs, tzOffsetMinutes);
    const rankA = getRank(diffA);
    const rankB = getRank(diffB);

    if (rankA.group !== rankB.group) return rankA.group - rankB.group;
    if (rankA.primary !== rankB.primary) return rankA.primary - rankB.primary;

    // Tie-breaker 1: exact deadline timestamp within the same calendar day
    if (diffA !== null && diffB !== null) {
      const tsA = new Date(a.deadline).getTime();
      const tsB = new Date(b.deadline).getTime();
      if (tsA !== tsB) {
        return mode === 'deadline_farthest' ? tsB - tsA : tsA - tsB;
      }
    }

    // Tie-breaker 2: newest createdAt, then _id
    const ca = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const cb = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    if (ca !== cb) return cb - ca;
    return String(b._id).localeCompare(String(a._id));
  });
};

const executeFilteredTasksQuery = async (
  baseQuery: any,
  params: {
    page: number;
    limit: number;
    search?: string;
    status?: string;
    overdue?: string;
    workflow?: string;
    reviewStage?: string;
    taskType?: string;
    sortBy?: string;
    tzOffset?: number;
    myReviewsOnly?: boolean;
    user: any;
  }
) => {
  const { page, limit, search, status, overdue, workflow, reviewStage, taskType, sortBy, tzOffset, myReviewsOnly, user } = params;
  const query: any = { ...baseQuery };

  if (status && status !== 'All') {
    if (status === 'overdue') {
      appendAndCondition(query, {
        status: { $nin: OVERDUE_EXCLUDED_STATUSES },
        deadline: { $lt: new Date() },
      });
    } else {
      const statusList = status.split(',').map(s => s.trim()).filter(Boolean);
      query.status = statusList.length > 1 ? { $in: statusList } : statusList[0];
    }
  }

  if (overdue === 'true' && status !== 'overdue') {
    appendAndCondition(query, {
      status: { $nin: OVERDUE_EXCLUDED_STATUSES },
      deadline: { $lt: new Date() },
    });
  }

  if (workflow && workflow !== 'All') {
    query.workflowType = workflow;
  }

  if (myReviewsOnly && user.role === 'department_admin') {
    const pendingFilter = await buildDeptAdminPendingReviewFilter(user);
    appendAndCondition(query, pendingFilter);
  } else if (reviewStage && reviewStage !== 'All') {
    if (reviewStage === 'Pending Review') {
      query.status = 'submitted_for_review';
    } else {
      query.reviewStage = reviewStage;
    }
  }

  if (taskType === 'main') {
    query.isSubtask = false;
  } else if (taskType === 'subtask') {
    query.isSubtask = true;
  }

  const trimmedSearch = typeof search === 'string' ? search.trim() : '';
  if (trimmedSearch) {
    const escapeRegex = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const searchRegex = new RegExp(escapeRegex(trimmedSearch), 'i');
    const cleanIdTerm = trimmedSearch.startsWith('#') ? trimmedSearch.slice(1).trim() : trimmedSearch;
    const taskIdRegex = cleanIdTerm ? new RegExp(escapeRegex(cleanIdTerm), 'i') : searchRegex;

    const matchingUsers = await User.find({ name: searchRegex }).select('_id');
    const matchingUserIds = matchingUsers.map(u => u._id);

    const searchCond: any = {
      $or: [
        { title: searchRegex },
        { description: searchRegex },
        { taskId: taskIdRegex },
      ],
    };

    if (matchingUserIds.length > 0) {
      searchCond.$or.push({ assignedTo: { $in: matchingUserIds } });
      searchCond.$or.push({ delegatedTo: { $in: matchingUserIds } });
      searchCond.$or.push({ coAssignees: { $in: matchingUserIds } });
    }

    appendAndCondition(query, searchCond);
  }

  const total = await Task.countDocuments(query);

  let sortObj: any = { createdAt: -1 };
  if (sortBy === 'createdAt_desc') sortObj = { createdAt: -1 };
  else if (sortBy === 'createdAt_asc') sortObj = { createdAt: 1 };
  else if (sortBy === 'deadline_asc') sortObj = { deadline: 1, createdAt: -1 };
  else if (sortBy === 'deadline_desc') sortObj = { deadline: -1, createdAt: -1 };
  else if (sortBy === 'title_asc') sortObj = { title: 1 };
  else if (sortBy === 'title_desc') sortObj = { title: -1 };

  const completedSortObj: any =
    !sortBy || sortBy === 'createdAt_desc'
      ? { completedAt: -1, updatedAt: -1, createdAt: -1 }
      : sortObj;

  const fetchBucketedTasks = async (q: any, skipCount: number, takeCount: number) => {
    if (takeCount <= 0) return [];
    if (query.status) {
      const requestedStatuses = Array.isArray((query.status as any)?.$in)
        ? (query.status as any).$in
        : typeof query.status === 'string'
          ? [query.status]
          : [];
      const isAllCompletedStatus =
        requestedStatuses.length > 0 &&
        requestedStatuses.every((s: string) => COMPLETED_TASK_STATUSES.includes(s));
      const activeSort = isAllCompletedStatus ? completedSortObj : sortObj;
      return populateTaskQuery(
        Task.find(q).sort(activeSort).skip(skipCount).limit(takeCount)
      );
    }

    const incompleteQuery = { $and: [q, { status: { $nin: COMPLETED_TASK_STATUSES } }] };
    const completedQuery = { $and: [q, { status: { $in: COMPLETED_TASK_STATUSES } }] };

    const incompleteCount = await Task.countDocuments(incompleteQuery);

    if (skipCount >= incompleteCount) {
      return populateTaskQuery(
        Task.find(completedQuery)
          .sort(completedSortObj)
          .skip(skipCount - incompleteCount)
          .limit(takeCount)
      );
    }

    const incompleteSlice = await populateTaskQuery(
      Task.find(incompleteQuery)
        .sort(sortObj)
        .skip(skipCount)
        .limit(Math.min(takeCount, incompleteCount - skipCount))
    );

    const remaining = takeCount - incompleteSlice.length;
    if (remaining <= 0) {
      return incompleteSlice;
    }

    const completedSlice = await populateTaskQuery(
      Task.find(completedQuery)
        .sort(completedSortObj)
        .skip(0)
        .limit(remaining)
    );

    return [...incompleteSlice, ...completedSlice];
  };

  const cleanSearchId = trimmedSearch.startsWith('#') ? trimmedSearch.slice(1).trim() : trimmedSearch;
  const isNumericSearch = /^\d+$/.test(cleanSearchId);
  const offset = (page - 1) * limit;

  let tasks: any[] = [];
  if (sortBy && DEADLINE_SORT_MODES.has(sortBy)) {
    const slimTasks = await Task.find(query).select('_id deadline createdAt').lean();
    const sortedSlim = sortLeanTasksByDeadlineMode(slimTasks as any[], sortBy, tzOffset);
    const pageIds = sortedSlim.slice(offset, offset + limit).map((t) => t._id);
    if (pageIds.length > 0) {
      const populatedDocs = await populateTaskQuery(Task.find({ _id: { $in: pageIds } }));
      const docById = new Map<string, any>();
      for (const doc of populatedDocs) {
        docById.set(doc._id.toString(), doc);
      }
      tasks = pageIds.map((id) => docById.get(id.toString())).filter(Boolean);
    }
  } else if (isNumericSearch) {
    const candidateIds = Array.from(
      new Set([cleanSearchId, cleanSearchId.padStart(5, '0')])
    );
    const exactIdQuery = { $and: [query, { taskId: { $in: candidateIds } }] };
    const exactIdMatches = await populateTaskQuery(
      Task.find(exactIdQuery).sort(sortObj)
    );

    if (exactIdMatches.length > 0) {
      const exactSlice = exactIdMatches.slice(offset, offset + limit);
      const remainingNeeded = limit - exactSlice.length;

      if (remainingNeeded > 0) {
        const exactObjectIds = exactIdMatches.map((t: any) => t._id);
        const restQuery = { $and: [query, { _id: { $nin: exactObjectIds } }] };
        const restSkip = Math.max(0, offset - exactIdMatches.length);
        const restMatches = await fetchBucketedTasks(restQuery, restSkip, remainingNeeded);
        tasks = [...exactSlice, ...restMatches];
      } else {
        tasks = exactSlice;
      }
    } else {
      tasks = await fetchBucketedTasks(query, offset, limit);
    }
  } else {
    tasks = await fetchBucketedTasks(query, offset, limit);
  }

  const assembledTasks = await assembleSubtasksForTasks(tasks);
  return {
    tasks: assembledTasks,
    pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
  };
};

// GET /api/tasks/user/:userId
export const getUserTasks = async (req: Request, res: Response) => {
  try {
    const { userId } = req.params;
    const access = await authorizeTargetUserTasksAccess(req.user, userId);
    if (!access.allowed) {
      return res.status(access.status).json({ success: false, message: access.message });
    }

    const targetUser: any = access.targetUser;
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 50;
    const search = req.query.search as string;
    const status = req.query.status as string;
    const overdue = req.query.overdue as string;
    const workflow = req.query.workflow as string;
    const reviewStage = req.query.reviewStage as string;
    const taskType = req.query.taskType as string;
    const sortBy = req.query.sortBy as string;
    const parsedTzOffset =
      req.query.tzOffset !== undefined && req.query.tzOffset !== ''
        ? parseInt(req.query.tzOffset as string, 10)
        : undefined;
    const tzOffset =
      typeof parsedTzOffset === 'number' && Number.isFinite(parsedTzOffset)
        ? parsedTzOffset
        : undefined;

    const baseUserQuery: any = {
      $or: [
        { assignedTo: targetUser._id },
        { delegatedTo: targetUser._id },
        { coAssignees: targetUser._id },
      ],
    };

    const [activeAssignment, allUserTasksSlim, result] = await Promise.all([
      StaffAssignment.findOne({ staffId: targetUser._id, isActive: true })
        .populate('adminId', 'name universityId email department role')
        .lean(),
      Task.find(baseUserQuery).select('status deadline').lean(),
      executeFilteredTasksQuery(baseUserQuery, {
        page,
        limit,
        search,
        status,
        overdue,
        workflow,
        reviewStage,
        taskType,
        sortBy,
        tzOffset,
        user: req.user,
      }),
    ]);

    const now = new Date();
    const summary = {
      total: allUserTasksSlim.length,
      pending: 0,
      inProgress: 0,
      inReview: 0,
      onHold: 0,
      completed: 0,
      rejected: 0,
      overdue: 0,
    };

    for (const t of allUserTasksSlim as any[]) {
      const s = t.status;
      const isCompleted = COMPLETED_TASK_STATUSES.includes(s);
      const isHeld = s === 'on_hold';
      if (s === 'pending') summary.pending += 1;
      else if (s === 'in_progress') summary.inProgress += 1;
      else if (s === 'submitted_for_review') summary.inReview += 1;
      else if (isHeld) summary.onHold += 1;
      else if (isCompleted) summary.completed += 1;
      else if (s === 'rejected') summary.rejected += 1;

      if (!isCompleted && !isHeld && t.deadline && new Date(t.deadline) < now) {
        summary.overdue += 1;
      }
    }

    const adminInfo: any = (activeAssignment as any)?.adminId
      ? {
          assignmentId: (activeAssignment as any)._id,
          adminId: (activeAssignment as any).adminId._id,
          adminName: (activeAssignment as any).adminId.name,
          adminUniversityId: (activeAssignment as any).adminId.universityId,
          adminDepartment: (activeAssignment as any).adminId.department,
        }
      : null;

    return res.status(200).json({
      success: true,
      data: {
        user: {
          ...targetUser,
          id: targetUser._id?.toString(),
          isPrimarySuperAdmin: targetUser.universityId === PRIMARY_SUPER_ADMIN_ID,
          isExecutiveAdmin: targetUser.isExecutiveAdmin === true,
          assignedAdmin: adminInfo,
        },
        summary,
        tasks: result.tasks,
        pagination: result.pagination,
      },
    });
  } catch (error) {
    console.error('Error fetching user tasks:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/tasks
export const getTasks = async (req: Request, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const search = req.query.search as string;
    const status = req.query.status as string;
    const assignee = req.query.assignee as string;

    const workflow = req.query.workflow as string;
    const reviewStage = req.query.reviewStage as string;
    const taskType = req.query.taskType as string; // 'All', 'main', 'subtask'
    const sortBy = req.query.sortBy as string;
    const department = req.query.department as string;
    const overdue = req.query.overdue as string;

    const query: any = {};
    const user = req.user;

    // Enforce strict RBAC when querying a specific assignee's tasks
    let specificAssigneeObjectId: mongoose.Types.ObjectId | null = null;
    if (assignee && assignee !== 'All' && assignee !== 'Unassigned') {
      const access = await authorizeTargetUserTasksAccess(user, assignee);
      if (!access.allowed) {
        return res.status(access.status).json({ success: false, message: access.message });
      }
      specificAssigneeObjectId = (access.targetUser as any)._id;
    }

    // Build visibility query based on role
    if (specificAssigneeObjectId) {
      query.$or = [
        { assignedTo: specificAssigneeObjectId },
        { delegatedTo: specificAssigneeObjectId },
        { coAssignees: specificAssigneeObjectId },
      ];
    } else if (user.role === 'staff') {
      // Staff can see tasks assigned to them, delegated to them, or where they are in coAssignees
      query.$or = [
        { assignedTo: user._id },
        { delegatedTo: user._id },
        { coAssignees: user._id }
      ];
    } else if (user.role === 'department_admin') {
      // Department admin sees tasks they created, assigned/delegated to them, assigned/delegated to their active staff,
      // awaiting their review, OR belonging to their department (including historical tasks from previous admins)
      const myStaffAssignments = await StaffAssignment.find({ adminId: user._id, isActive: true });
      const myStaffIds = myStaffAssignments.map(a => a.staffId);
      const deptFilterCond = await getDepartmentFilterCondition(user.department);
      
      query.$or = [
        { createdBy: user._id },
        { assignedTo: user._id },
        { delegatedTo: user._id },
        { coAssignees: user._id },
        { assignedTo: { $in: myStaffIds } },
        { delegatedTo: { $in: myStaffIds } },
        { coAssignees: { $in: myStaffIds } },
        { currentReviewer: user._id },
        ...(deptFilterCond ? deptFilterCond.$or : [])
      ];

      // Segregation filter for Department Admins: 'assigned' (received from Super Admin / other depts) vs 'created' (created by me / my dept)
      const deptScope = String(req.query.deptScope || '').trim().toLowerCase();
      if (deptScope === 'assigned' || deptScope === 'created') {
        const myCreatorDeptCond = await getExactDeptFieldCondition('creatorDepartment', user.department);
        const createdByMyDeptOr: any[] = [{ createdBy: user._id }];
        if (myCreatorDeptCond) createdByMyDeptOr.push(...myCreatorDeptCond.$or);

        if (deptScope === 'assigned') {
          appendAndCondition(query, { $nor: createdByMyDeptOr });
        } else {
          appendAndCondition(query, { $or: createdByMyDeptOr });
        }
      }
    } else if (user.role === 'super_admin') {
      const teamOnly = req.query.teamOnly === 'true';
      const delegatedAdminOnly = req.query.delegatedAdminOnly === 'true';
      const { visibilityCond } = await buildSuperAdminVisibility(user, { teamOnly, delegatedAdminOnly });

      const hasSearch = Boolean(typeof search === 'string' && search.trim());
      if (hasSearch || taskType === 'subtask') {
        // Include subtasks whose parent task is visible to this Super Admin under the active scope
        const visibleParentTasks = await Task.find({
          isSubtask: { $ne: true },
          ...visibilityCond
        }).select('_id').lean();
        const visibleParentIds = visibleParentTasks.map(t => t._id);

        const superAdminOr = visibilityCond.$or ? [...visibilityCond.$or] : [visibilityCond];
        if (visibleParentIds.length > 0) {
          superAdminOr.push({ isSubtask: true, parentTaskId: { $in: visibleParentIds } });
        }
        query.$or = superAdminOr;
      } else {
        Object.assign(query, visibilityCond);
      }
    }

    if (assignee === 'Unassigned') {
      query.assignedTo = null;
      query.delegatedTo = null;
    }

    if (department && department !== 'All') {
      const deptUsers = await User.find({ department }).select('_id');
      const deptUserIds = deptUsers.map(u => u._id);
      const deptCond = {
        $or: [
          { assignedTo: { $in: deptUserIds } },
          { delegatedTo: { $in: deptUserIds } },
          { coAssignees: { $in: deptUserIds } }
        ]
      };
      appendAndCondition(query, deptCond);
    }

    const myReviewsOnly = req.query.myReviewsOnly === 'true';
    const parsedTzOffset =
      req.query.tzOffset !== undefined && req.query.tzOffset !== ''
        ? parseInt(req.query.tzOffset as string, 10)
        : undefined;
    const tzOffset =
      typeof parsedTzOffset === 'number' && Number.isFinite(parsedTzOffset)
        ? parsedTzOffset
        : undefined;
    const result = await executeFilteredTasksQuery(query, {
      page,
      limit,
      search,
      status,
      overdue,
      workflow,
      reviewStage,
      taskType,
      sortBy,
      tzOffset,
      myReviewsOnly,
      user,
    });

    return res.status(200).json({
      success: true,
      data: result
    });
  } catch (error) {
    console.error('Error fetching tasks:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/tasks/:id
export const getTaskById = async (req: Request, res: Response) => {
  try {
    const idParam = req.params.id;
    const isObjectId = mongoose.Types.ObjectId.isValid(idParam) && idParam.length === 24;
    const taskQuery = isObjectId
      ? { $or: [{ _id: idParam }, { taskId: idParam }] }
      : { taskId: idParam };

    const task = await Task.findOne(taskQuery)
      .populate('createdBy', 'name role universityId email department')
      .populate('assignedTo', 'name role department universityId email')
      .populate('delegatedTo', 'name role department universityId email')
      .populate('coAssignees', 'name role department universityId email')
      .populate('reviewRequestedBy', 'name role department universityId email')
      .populate('ratedBy', 'name role universityId')
      .populate('ratedUser', 'name role department universityId')
      .populate('individualRatings.user', 'name role department universityId email')
      .populate('individualRatings.ratedBy', 'name role universityId')
      .populate('pausedBy', 'name role universityId')
      .populate('handedOverFrom', 'name role universityId department')
      .populate('parentTaskId', 'taskId title createdBy creatorDepartment department')
      .populate('extensionRequest.requestedBy', 'name role department universityId email')
      .populate('extensionRequest.deptAdminActionBy', 'name role department universityId email')
      .populate('extensionRequest.decidedBy', 'name role department universityId email')
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .populate('comments.sender', 'name role department universityId employeeId email');
      
    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

    // Enforce visibility
    const user = req.user;
    let allowed = false;

    if (user.role === 'super_admin') {
      const involvesVisibleTeamMember = (t: any) => {
        const candidates = [
          t.assignedTo,
          t.delegatedTo,
          ...(Array.isArray(t.coAssignees) ? t.coAssignees : []),
        ].filter(Boolean);
        return candidates.some((c: any) => c.role === 'staff' || c.role === 'department_admin');
      };

      if (
        user.universityId === PRIMARY_SUPER_ADMIN_ID ||
        task.createdBy._id.toString() === user._id.toString() ||
        (task.assignedTo && task.assignedTo._id.toString() === user._id.toString()) ||
        (task.delegatedTo && task.delegatedTo._id.toString() === user._id.toString()) ||
        (Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString())) ||
        task.reviewStage === 'super_admin' ||
        (task.currentReviewer && task.currentReviewer.toString() === user._id.toString()) ||
        involvesVisibleTeamMember(task)
      ) {
        allowed = true;
      } else if (task.isSubtask && task.parentTaskId) {
        const parentId = (task.parentTaskId as any)._id || task.parentTaskId;
        const parentTask = await Task.findById(parentId).select('createdBy assignedTo delegatedTo coAssignees reviewStage currentReviewer');
        if (
          parentTask &&
          (
            parentTask.createdBy?.toString() === user._id.toString() ||
            parentTask.assignedTo?.toString() === user._id.toString() ||
            parentTask.delegatedTo?.toString() === user._id.toString() ||
            (Array.isArray(parentTask.coAssignees) && parentTask.coAssignees.some((ca: any) => ca.toString() === user._id.toString())) ||
            parentTask.reviewStage === 'super_admin' ||
            parentTask.currentReviewer?.toString() === user._id.toString()
          )
        ) {
          allowed = true;
        }
      }
    } else if (user.role === 'staff') {
      const inCoAssignees = Array.isArray(task.coAssignees) && task.coAssignees.some(
        (ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()
      );
      allowed = Boolean(
        (task.assignedTo && (task.assignedTo._id?.toString() === user._id.toString() || task.assignedTo.toString() === user._id.toString())) ||
        (task.delegatedTo && (task.delegatedTo._id?.toString() === user._id.toString() || task.delegatedTo.toString() === user._id.toString())) ||
        inCoAssignees
      );
    } else if (user.role === 'department_admin') {
      const inCoAssignees = Array.isArray(task.coAssignees) && task.coAssignees.some(
        (ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()
      );
      if (task.createdBy._id?.toString() === user._id.toString() || task.createdBy.toString() === user._id.toString()) allowed = true;
      else if (task.assignedTo && (task.assignedTo._id?.toString() === user._id.toString() || task.assignedTo.toString() === user._id.toString())) allowed = true;
      else if (task.delegatedTo && (task.delegatedTo._id?.toString() === user._id.toString() || task.delegatedTo.toString() === user._id.toString())) allowed = true;
      else if (task.currentReviewer && task.currentReviewer.toString() === user._id.toString()) allowed = true;
      else if (inCoAssignees) allowed = true;
      else if (user.department && task.department && areDepartmentsEqual(user.department, task.department)) allowed = true;
      else if (user.department && task.creatorDepartment && areDepartmentsEqual(user.department, task.creatorDepartment)) allowed = true;
      else if (task.assignedTo) {
        const staffId = task.assignedTo._id ? task.assignedTo._id.toString() : task.assignedTo.toString();
        const hasPerm = await checkAdminStaffPermission(user._id.toString(), staffId);
        if (hasPerm) allowed = true;
      }
      if (!allowed && task.delegatedTo) {
        const staffId = task.delegatedTo._id ? task.delegatedTo._id.toString() : task.delegatedTo.toString();
        const hasPerm = await checkAdminStaffPermission(user._id.toString(), staffId);
        if (hasPerm) allowed = true;
      }
      if (!allowed && Array.isArray(task.coAssignees)) {
        for (const ca of task.coAssignees) {
          const caId = (ca._id || ca).toString();
          const hasPerm = await checkAdminStaffPermission(user._id.toString(), caId);
          if (hasPerm) {
            allowed = true;
            break;
          }
        }
      }
      if (!allowed && task.isSubtask && task.parentTaskId) {
        if (await isParentTaskCreatorOwner(user, task)) {
          allowed = true;
        }
      }
    }

    if (!allowed) {
      return res.status(403).json({ success: false, message: 'Forbidden. You do not have access to this task.' });
    }

    const subtasks = await Task.find({ parentTaskId: task._id, isSubtask: true })
      .populate('createdBy', 'name role universityId email department')
      .populate('assignedTo', 'name role department universityId email')
      .populate('delegatedTo', 'name role department universityId email')
      .populate('coAssignees', 'name role department universityId email')
      .populate('ratedBy', 'name role universityId')
      .populate('ratedUser', 'name role department universityId')
      .populate('individualRatings.user', 'name role department universityId email')
      .populate('individualRatings.ratedBy', 'name role universityId')
      .populate('parentTaskId', 'taskId title createdBy creatorDepartment department')
      .sort({ createdAt: 1 });

    const taskObj: any = task.toObject ? task.toObject() : task;
    taskObj.subtasks = subtasks;
    taskObj.subtaskCount = subtasks.length;
    taskObj.hasSubtasks = subtasks.length > 0;

    return res.status(200).json({ success: true, data: { task: taskObj } });
  } catch (error) {
    console.error('Error fetching task:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/tasks/:id
export const updateTask = async (req: Request, res: Response) => {
  try {
    const { title, description, deadline, priority } = req.body;
    const user = req.user;

    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

    // Authorization
    if (user.role === 'staff') {
      return res.status(403).json({ success: false, message: 'Forbidden. Staff cannot edit task content.' });
    } else if (task.createdBy.toString() !== user._id.toString() && user.role !== 'super_admin') {
      const canManageInternal = await isCurrentDeptAdminForInternalTask(user, task);
      if (!canManageInternal) {
        return res.status(403).json({ success: false, message: 'Forbidden. You cannot edit a task that you did not create.' });
      }
    }

    // Allow editing until task is finished (completed or approved)
    if (task.status === 'completed' || task.status === 'approved') {
      return res.status(400).json({ success: false, message: 'Tasks cannot be edited once finished (completed or approved).' });
    }

    let hasChanges = false;
    if (title && title.trim() && title.trim() !== task.title) {
      task.title = title.trim();
      hasChanges = true;
    }
    if (description !== undefined && description.trim() !== task.description) {
      task.description = description.trim();
      hasChanges = true;
    }
    if (deadline) {
      const pd = new Date(deadline);
      if (!isNaN(pd.getTime()) && pd.getTime() !== new Date(task.deadline).getTime()) {
        task.deadline = pd;
        hasChanges = true;
        if (pd.getTime() > Date.now()) {
          task.dueSoonReminderSent = false;
          task.dueSoonReminderSentAt = null;
          task.lastOverdueReminderSentAt = null;
        }
      }
    }

    if (priority !== undefined) {
      const p = typeof priority === 'string' ? priority.toLowerCase().trim() : null;
      if (p === 'low' || p === 'medium' || p === 'high') {
        if (task.priority !== p) {
          task.priority = p as 'low' | 'medium' | 'high';
          hasChanges = true;
        }
      } else if (p === null || p === '' || p === 'auto') {
        if (task.priority !== null) {
          task.priority = null;
          hasChanges = true;
        }
      }
    }

    if (hasChanges) {
      task.isEdited = true;
      task.editedAt = new Date();
      task.editedBy = user._id;

      // Add audit system message to task comments / discussion
      if (!task.comments) task.comments = [];
      task.comments.push({
        sender: user._id,
        message: `Task details were edited by ${user.name || 'Creator'}.`,
        channel: 'general',
        createdAt: new Date(),
        readBy: [user._id]
      } as any);

      await task.save();

      // Collect all assignees to notify (assignedTo, delegatedTo, coAssignees)
      const recipientIds = new Set<string>();
      if (task.assignedTo) recipientIds.add(task.assignedTo.toString());
      if (task.delegatedTo) recipientIds.add(task.delegatedTo.toString());
      if (Array.isArray(task.coAssignees)) {
        task.coAssignees.forEach((ca: any) => {
          const cid = (ca?._id || ca)?.toString();
          if (cid) recipientIds.add(cid);
        });
      }

      // Notify assignees about the edit
      for (const recipientId of recipientIds) {
        if (recipientId !== user._id.toString()) {
          createNotification(
            recipientId,
            'task_updated',
            'Task Details Edited',
            `Task #${task.taskId || ''} "${task.title}" was updated by ${user.name}.`,
            task._id,
            user._id
          );
        }
      }
    }

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name role universityId email department')
      .populate('assignedTo', 'name role department universityId email')
      .populate('delegatedTo', 'name role department universityId email')
      .populate('coAssignees', 'name role department universityId email')
      .populate('parentTaskId', 'taskId title')
      .populate('editedBy', 'name role universityId');

    return res.status(200).json({ success: true, data: { task: populatedTask || task } });
  } catch (error) {
    console.error('Error updating task:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/tasks/:id/assign
export const assignTask = async (req: Request, res: Response) => {
  try {
    const {
      assignedTo,
      assignmentMode,
      action,
      collaborativeAcknowledged,
    } = req.body;
    const user = req.user;

    if (user.role === 'staff') {
      return res.status(403).json({ success: false, message: 'Forbidden. Staff cannot assign tasks.' });
    }

    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

    if (task.status === 'on_hold') {
      return res.status(400).json({ success: false, message: 'Task is currently On Hold. Resume it before reassigning.' });
    }
    if (task.status === 'completed' || task.status === 'approved') {
      return res.status(400).json({ success: false, message: 'Completed or approved tasks cannot be reassigned.' });
    }

    const creatorCtx = await getTaskCreatorContext(task);
    if (user.role === 'department_admin' && creatorCtx.isCreatorSuperAdmin) {
      return res.status(403).json({
        success: false,
        message: "Forbidden. You cannot change or add assignees for tasks assigned by the Vice Chancellor's Office / Super Admin.",
      });
    }

    const isCreator = task.createdBy.toString() === user._id.toString();
    const canManageInternal = !isCreator && await isCurrentDeptAdminForInternalTask(user, task);
    const hasCrossDeptPrivilege = user.role === 'super_admin' || Boolean(user.canCreateSuperAdminTasks);

    const checkCanTouchTask = async () => {
      if (hasCrossDeptPrivilege || isCreator || canManageInternal) return true;
      if (task.assignedTo && task.assignedTo.toString() === user._id.toString()) return true;
      if (task.assignedTo && await checkAdminStaffPermission(user._id.toString(), task.assignedTo.toString())) return true;
      if (task.assignedTo === null) return true;
      return false;
    };

    const getCurrentMemberIds = (): string[] => {
      const set = new Set<string>();
      if (Array.isArray(task.coAssignees) && task.coAssignees.length > 0) {
        task.coAssignees.forEach((ca: any) => {
          const id = (ca?._id || ca)?.toString();
          if (id) set.add(id);
        });
      }
      if (task.delegatedTo) set.add(task.delegatedTo.toString());
      if (task.assignedTo && (!task.delegatedTo || task.assignmentMode === 'shared' || set.size > 0)) {
        set.add(task.assignedTo.toString());
      }
      return Array.from(set);
    };

    const resolveActorInfo = () => {
      const isVc = (
        user?.universityId === '24051' ||
        user?.email?.toLowerCase() === 'vc@ctuniversity.in' ||
        user?.name?.toLowerCase().includes('nitin') ||
        user?.name?.toLowerCase().includes('vice chancellor')
      );
      return {
        actorName: isVc ? "Vice Chancellor's Office" : user.name,
        actorEmail: isVc ? 'vc@ctuniversity.in' : user.email,
      };
    };

    const populateTaskById = async (id: mongoose.Types.ObjectId) =>
      Task.findById(id)
        .populate('createdBy', 'name role universityId email department')
        .populate('assignedTo', 'name role department universityId email')
        .populate('delegatedTo', 'name role department universityId email')
        .populate('coAssignees', 'name role department universityId email')
        .populate('reviewRequestedBy', 'name role department universityId email')
        .populate('ratedBy', 'name role universityId')
        .populate('ratedUser', 'name role department universityId')
        .populate('individualRatings.user', 'name role department universityId email')
        .populate('individualRatings.ratedBy', 'name role universityId')
        .populate('pausedBy', 'name role universityId')
        .populate('handedOverFrom', 'name role universityId department')
        .populate('parentTaskId', 'taskId title createdBy creatorDepartment department');

    // Collect previous effective members (for replacement notifications / emails)
    const prevAllMemberIds = getCurrentMemberIds();
    const prevAssignedId = task.assignedTo ? task.assignedTo.toString() : null;
    const prevDelegatedId = task.delegatedTo ? task.delegatedTo.toString() : null;
    const prevEffectiveAssigneeId = prevDelegatedId || prevAssignedId;

    // ─── Collaborative Add / Team Update Mode ───
    const isCollaborativeAction =
      action === 'add_collaborative' ||
      action === 'update_collaborators' ||
      (Array.isArray(assignedTo) && assignmentMode === 'shared');

    if (isCollaborativeAction) {
      const canTouch = await checkCanTouchTask();
      if (!canTouch) {
        return res.status(403).json({ success: false, message: 'Forbidden. Cannot modify assignees for a task outside your permission scope.' });
      }

      const rawList = Array.isArray(assignedTo) ? assignedTo : (assignedTo ? [assignedTo] : []);
      const normalizedIncomingIds = Array.from(
        new Set(
          rawList
            .map((v: any) => (typeof v === 'string' ? v.trim() : String(v || '').trim()))
            .filter((v: string) => v.length > 0)
        )
      );

      for (const candidateId of normalizedIncomingIds) {
        if (!mongoose.Types.ObjectId.isValid(candidateId)) {
          return res.status(400).json({ success: false, message: 'One or more selected users are invalid.' });
        }
      }

      const isAddOnly = action === 'add_collaborative';
      const addedIds = normalizedIncomingIds.filter((id) => !prevAllMemberIds.includes(id));
      const finalTeamIds = isAddOnly
        ? Array.from(new Set([...prevAllMemberIds, ...normalizedIncomingIds]))
        : normalizedIncomingIds;
      const removedIds = isAddOnly ? [] : prevAllMemberIds.filter((id) => !finalTeamIds.includes(id));

      if (finalTeamIds.length === 0) {
        return res.status(400).json({ success: false, message: 'Please keep at least one assigned user on this task.' });
      }
      if (isAddOnly && addedIds.length === 0) {
        return res.status(400).json({ success: false, message: 'Selected user(s) are already assigned to this task.' });
      }
      if (addedIds.length > 0 && finalTeamIds.length > 1 && collaborativeAcknowledged !== true) {
        return res.status(400).json({
          success: false,
          message: 'Please confirm that added users will be assigned collaboratively and any one of them can submit this task.',
        });
      }
      if (addedIds.length === 0 && removedIds.length === 0) {
        return res.status(400).json({ success: false, message: 'No assignee changes detected.' });
      }

      // Check permissions on every newly added user
      if (user.role === 'department_admin' && !user.canCreateSuperAdminTasks) {
        for (const newId of addedIds) {
          const hasPerm = await checkAdminStaffPermission(user._id.toString(), newId);
          if (!hasPerm) {
            return res.status(403).json({
              success: false,
              message: 'Forbidden. You can only add yourself or your active staff as collaborators.',
            });
          }
        }
      }

      // Fetch user docs for added, removed, and final team members
      const allRelevantIds = Array.from(new Set([...finalTeamIds, ...removedIds]));
      const relevantUsers = await User.find({ _id: { $in: allRelevantIds } })
        .select('_id name email universityId department role isActive')
        .lean();
      const userMap = new Map<string, any>();
      relevantUsers.forEach((u: any) => userMap.set(u._id.toString(), u));

      for (const newId of addedIds) {
        const u = userMap.get(newId);
        if (!u || !u.isActive) {
          return res.status(400).json({ success: false, message: 'One or more added users are invalid or inactive.' });
        }
      }
      for (const keptId of finalTeamIds) {
        if (!userMap.has(keptId)) {
          return res.status(400).json({ success: false, message: 'One or more selected users were not found.' });
        }
      }

      // Update task assignment fields
      const finalObjectIds = finalTeamIds.map((id) => new mongoose.Types.ObjectId(id));
      if (finalTeamIds.length === 1) {
        // Shrunk back to single assignee
        const soleId = finalObjectIds[0];
        task.assignedTo = soleId;
        task.delegatedTo = null;
        task.coAssignees = [soleId];
        task.assignmentMode = 'individual';
      } else {
        task.assignmentMode = 'shared';
        task.coAssignees = finalObjectIds;
        if (!task.assignedTo || !finalTeamIds.includes(task.assignedTo.toString())) {
          task.assignedTo = finalObjectIds[0];
        }
        if (task.delegatedTo && !finalTeamIds.includes(task.delegatedTo.toString())) {
          task.delegatedTo = null;
        }
      }

      if (!task.workflowType) {
        const primaryUser = userMap.get(task.assignedTo?.toString() || finalTeamIds[0]);
        if (hasCrossDeptPrivilege) {
          task.workflowType = primaryUser?.role === 'department_admin' ? 'department_admin' : 'super_admin_direct';
        } else {
          task.workflowType = 'department_admin';
        }
      }

      if (!task.department) {
        const primaryUser = userMap.get(task.assignedTo?.toString() || finalTeamIds[0]);
        if (primaryUser?.department && primaryUser.role !== 'super_admin') {
          task.department = await resolveCanonicalDepartmentName(primaryUser.department);
        }
      }

      // Audit comment(s)
      const addedNames = addedIds.map((id) => userMap.get(id)?.name || 'Unknown');
      const removedNames = removedIds.map((id) => userMap.get(id)?.name || 'Unknown');
      const remainingNames = finalTeamIds.map((id) => userMap.get(id)?.name || 'Unknown');
      task.comments = task.comments || [];

      if (addedIds.length > 0 && finalTeamIds.length > 1) {
        task.comments.push({
          sender: user._id,
          message: `🤝 [Collaborative Update] Added ${addedNames.join(', ')} as collaborative co-assignee${addedNames.length === 1 ? '' : 's'} by ${user.name}. Any assigned member can work on and submit this task for review.`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date(),
        } as any);
      } else if (addedIds.length > 0) {
        task.comments.push({
          sender: user._id,
          message: `✅ [Task Assigned] Unassigned task assigned to ${addedNames.join(', ')} by ${user.name}.`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date(),
        } as any);
      }

      if (removedIds.length > 0) {
        task.comments.push({
          sender: user._id,
          message: `🔁 [Team Updated] Removed ${removedNames.join(', ')} from this task by ${user.name}. Remaining assignee${remainingNames.length === 1 ? '' : 's'}: ${remainingNames.join(', ')}.`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date(),
        } as any);
      }

      await task.save();
      const populatedTask = await populateTaskById(task._id);
      const { actorName, actorEmail } = resolveActorInfo();

      // Notify & email newly added collaborators
      for (const newId of addedIds) {
        if (newId === user._id.toString()) continue;
        const member = userMap.get(newId);
        if (!member) continue;
        if (finalTeamIds.length > 1) {
          createNotification(
            member._id,
            'task_assigned',
            'Added to Collaborative Task',
            `You were added as a collaborative co-assignee on Task #${populatedTask?.taskId || ''} "${task.title}" by ${actorName}. Any assigned member can submit it for review.`,
            task._id,
            user._id
          );
          if (member.email) {
            sendTaskCollaboratorUpdateEmail({
              toEmail: member.email,
              recipientName: member.name,
              variant: 'added',
              taskTitle: task.title,
              taskId: populatedTask?.taskId || '',
              taskMongoId: populatedTask?._id?.toString() || task._id?.toString(),
              deadline: task.deadline,
              addedNames,
              teamNames: remainingNames,
              updatedByName: actorName,
              updatedByRole: user.role,
              updatedByEmail: actorEmail,
            }).catch((err) => console.error('Error sending collaborative added email:', err));
          }
        } else {
          createNotification(
            member._id,
            'task_assigned',
            'Task Assigned to You',
            `Task #${populatedTask?.taskId || ''} "${task.title}" has been assigned to you.`,
            task._id,
            user._id
          );
          if (member.email) {
            sendTaskAssignedEmail(
              member.email,
              member.name,
              task.title,
              populatedTask?.taskId || '',
              actorName,
              user.role,
              task.deadline,
              task.description,
              actorEmail,
              populatedTask?._id?.toString() || task._id?.toString()
            ).catch((err) => console.error('Error sending task assignment email:', err));
          }
        }
      }

      // Notify & email existing members when new collaborators were added
      if (addedIds.length > 0 && finalTeamIds.length > 1) {
        const keptExistingIds = prevAllMemberIds.filter((id) => finalTeamIds.includes(id));
        for (const existingId of keptExistingIds) {
          if (existingId === user._id.toString()) continue;
          const existingMember = userMap.get(existingId);
          if (!existingMember) continue;
          createNotification(
            existingMember._id,
            'task_updated',
            'Collaborator Added to Task',
            `${addedNames.join(', ')} ${addedNames.length === 1 ? 'was' : 'were'} added collaboratively to Task #${populatedTask?.taskId || ''} "${task.title}" by ${actorName}. Any one of you can submit it for review.`,
            task._id,
            user._id
          );
          if (existingMember.email) {
            sendTaskCollaboratorUpdateEmail({
              toEmail: existingMember.email,
              recipientName: existingMember.name,
              variant: 'existing',
              taskTitle: task.title,
              taskId: populatedTask?.taskId || '',
              taskMongoId: populatedTask?._id?.toString() || task._id?.toString(),
              deadline: task.deadline,
              addedNames,
              teamNames: remainingNames,
              updatedByName: actorName,
              updatedByRole: user.role,
              updatedByEmail: actorEmail,
            }).catch((err) => console.error('Error sending collaborative existing email:', err));
          }
        }
      }

      // Notify & email removed collaborators
      for (const remId of removedIds) {
        if (remId === user._id.toString()) continue;
        const removedMember = userMap.get(remId);
        if (!removedMember) continue;
        createNotification(
          removedMember._id,
          'task_updated',
          'Removed from Task',
          `You have been removed from Task #${populatedTask?.taskId || ''} "${task.title}" by ${actorName}. Remaining assignee${remainingNames.length === 1 ? '' : 's'}: ${remainingNames.join(', ')}.`,
          task._id,
          user._id
        );
        if (removedMember.email) {
          sendTaskReassignedFromYouEmail({
            toEmail: removedMember.email,
            recipientName: removedMember.name,
            taskTitle: task.title,
            taskId: populatedTask?.taskId || '',
            taskMongoId: populatedTask?._id?.toString() || task._id?.toString(),
            newAssigneeName: remainingNames.join(', '),
            reassignedByName: actorName,
            reassignedByRole: user.role,
            reassignedByEmail: actorEmail,
          }).catch((err) => console.error('Error sending removed collaborator email:', err));
        }
      }

      return res.status(200).json({ success: true, data: { task: populatedTask } });
    }

    // ─── Single Assign / Replace / Unassign Mode (Existing Behavior + Multi-Prev Cleanup) ───
    let prevAssigneeUser: any = null;
    if (prevEffectiveAssigneeId && mongoose.Types.ObjectId.isValid(prevEffectiveAssigneeId)) {
      prevAssigneeUser = await User.findById(prevEffectiveAssigneeId)
        .select('_id name email universityId department role')
        .lean();
    }
    let wasDelegationChange = false;
    let newEffectiveAssigneeId: string | null = null;
    let targetUserDoc: any = null;

    if (assignedTo === null) {
      // Unassign
      if (user.role === 'department_admin') {
        const canUnassign =
          isCreator ||
          canManageInternal ||
          (task.assignedTo && task.assignedTo.toString() === user._id.toString()) ||
          (task.assignedTo && await checkAdminStaffPermission(user._id.toString(), task.assignedTo.toString()));

        if (!canUnassign) {
          return res.status(403).json({ success: false, message: 'Forbidden. Cannot unassign this task.' });
        }
      }
      if (task.delegatedTo) {
        task.delegatedTo = null;
      } else {
        task.assignedTo = null;
        task.coAssignees = [];
        task.assignmentMode = 'individual';
      }
    } else {
      const targetIdStr = typeof assignedTo === 'string' ? assignedTo.trim() : String(assignedTo || '').trim();
      if (!mongoose.Types.ObjectId.isValid(targetIdStr)) {
        return res.status(400).json({ success: false, message: 'Target user is invalid.' });
      }
      const targetUser = await User.findById(targetIdStr);
      if (!targetUser || !targetUser.isActive) {
        return res.status(400).json({ success: false, message: 'Target user is invalid or inactive.' });
      }
      targetUserDoc = targetUser;

      if (user.role === 'department_admin' && !user.canCreateSuperAdminTasks) {
        const hasPermission = await checkAdminStaffPermission(user._id.toString(), targetIdStr);
        if (!hasPermission) {
          return res.status(403).json({ success: false, message: 'Forbidden. Can only assign to yourself or your active staff.' });
        }

        const canTouch = await checkCanTouchTask();
        if (!canTouch && task.assignedTo !== null) {
          return res.status(403).json({ success: false, message: 'Forbidden. Cannot manipulate a task outside your permission scope.' });
        }
      } else if (hasCrossDeptPrivilege) {
        if (!task.workflowType) {
          task.workflowType = targetUser.role === 'department_admin' ? 'department_admin' : 'super_admin_direct';
        }
      }

      if (!task.workflowType && (user.role === 'department_admin' || isCreator)) {
        task.workflowType = 'department_admin';
      }

      if (user.role === 'department_admin' && (isCreator || canManageInternal)) {
        task.assignedTo = targetUser._id;
        task.delegatedTo = null;
        task.assignmentMode = 'individual';
        task.coAssignees = [targetUser._id];
        newEffectiveAssigneeId = targetUser._id.toString();
      } else if (
        user.role === 'department_admin' &&
        task.assignedTo &&
        task.assignedTo.toString() === user._id.toString() &&
        targetUser.role === 'staff' &&
        task.assignmentMode !== 'shared'
      ) {
        task.delegatedTo = targetUser._id;
        wasDelegationChange = true;
        newEffectiveAssigneeId = targetUser._id.toString();
      } else {
        task.assignedTo = targetUser._id;
        task.delegatedTo = null;
        task.assignmentMode = 'individual';
        task.coAssignees = [targetUser._id];
        newEffectiveAssigneeId = targetUser._id.toString();
      }

      if (!wasDelegationChange && targetUser.department && targetUser.role !== 'super_admin') {
        task.department = await resolveCanonicalDepartmentName(targetUser.department);
      } else if (!task.department && targetUser.department && targetUser.role !== 'super_admin') {
        task.department = await resolveCanonicalDepartmentName(targetUser.department);
      }

      if (prevAllMemberIds.length === 0) {
        task.comments = task.comments || [];
        task.comments.push({
          sender: user._id,
          message: `✅ [Task Assigned] Unassigned task assigned to ${targetUser.name} by ${user.name}.`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date(),
        } as any);
      } else if (prevAllMemberIds.length > 1 || prevEffectiveAssigneeId !== newEffectiveAssigneeId) {
        const oldUsers = await User.find({ _id: { $in: prevAllMemberIds } }).select('name').lean();
        const oldName = oldUsers.length > 0
          ? oldUsers.map((u: any) => u.name).join(', ')
          : (prevAssigneeUser?.name || 'previous assignee');
        task.comments = task.comments || [];
        task.comments.push({
          sender: user._id,
          message: `🔁 [Task Reassigned] ${wasDelegationChange ? 'Delegation' : 'Assignment'} changed from ${oldName} to ${targetUser.name} by ${user.name}.`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date(),
        } as any);
      }
    }

    await task.save();

    const populatedTask = await populateTaskById(task._id);
    const { actorName, actorEmail } = resolveActorInfo();

    // Notify & email the NEW assigned/delegated user (if not already assigned or if switching from shared -> individual)
    const notifyTarget = task.delegatedTo || (assignedTo ? targetUserDoc?._id : null);
    const wasAlreadySoleAssignee =
      prevAllMemberIds.length === 1 && notifyTarget && prevAllMemberIds[0] === notifyTarget.toString();
    if (notifyTarget && !wasAlreadySoleAssignee && notifyTarget.toString() !== user._id.toString()) {
      const wasInSharedTeam = prevAllMemberIds.length > 1 && prevAllMemberIds.includes(notifyTarget.toString());
      if (!wasInSharedTeam) {
        createNotification(
          notifyTarget,
          task.delegatedTo ? 'task_delegated' : 'task_assigned',
          task.delegatedTo ? 'Task Delegated to You' : 'Task Assigned to You',
          `Task #${populatedTask?.taskId || ''} "${task.title}" has been ${task.delegatedTo ? 'delegated' : 'assigned'} to you.`,
          task._id,
          user._id
        );

        const targetUserObj = (task.delegatedTo ? populatedTask?.delegatedTo : populatedTask?.assignedTo) as any;
        if (targetUserObj?.email) {
          sendTaskAssignedEmail(
            targetUserObj.email,
            targetUserObj.name,
            task.title,
            populatedTask?.taskId || '',
            actorName,
            user.role,
            task.deadline,
            task.description,
            actorEmail,
            populatedTask?._id?.toString() || task._id?.toString()
          ).catch((err) => console.error('Error sending task assignment email:', err));
        }
      }
    }

    // Notify & email ALL PREVIOUS assignees who were replaced
    if (targetUserDoc && newEffectiveAssigneeId) {
      const replacedIds = wasDelegationChange
        ? (prevEffectiveAssigneeId && prevEffectiveAssigneeId !== newEffectiveAssigneeId ? [prevEffectiveAssigneeId] : [])
        : prevAllMemberIds.filter((id) => id !== newEffectiveAssigneeId);

      const filteredReplacedIds = replacedIds.filter((id) => id !== user._id.toString());
      if (filteredReplacedIds.length > 0) {
        const replacedUsers = await User.find({ _id: { $in: filteredReplacedIds } })
          .select('_id name email')
          .lean();
        for (const prevUser of replacedUsers as any[]) {
          createNotification(
            prevUser._id,
            'task_updated',
            'Task Reassigned',
            `Task #${populatedTask?.taskId || ''} "${task.title}" has been reassigned from you to ${targetUserDoc.name} by ${actorName}.`,
            task._id,
            user._id
          );

          if (prevUser.email) {
            sendTaskReassignedFromYouEmail({
              toEmail: prevUser.email,
              recipientName: prevUser.name,
              taskTitle: task.title,
              taskId: populatedTask?.taskId || '',
              taskMongoId: populatedTask?._id?.toString() || task._id?.toString(),
              newAssigneeName: targetUserDoc.name,
              newAssigneeUniversityId: targetUserDoc.universityId,
              newAssigneeDepartment: targetUserDoc.department,
              reassignedByName: actorName,
              reassignedByRole: user.role,
              reassignedByEmail: actorEmail,
            }).catch((err) => console.error('Error sending task reassigned-from-you email:', err));
          }
        }
      }
    }

    return res.status(200).json({ success: true, data: { task: populatedTask } });
  } catch (error) {
    console.error('Error assigning task:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/tasks/:id/status
export const updateTaskStatus = async (req: Request, res: Response) => {
  try {
    const { status } = req.body;
    const user = req.user;

    const validStatuses = ['pending', 'in_progress', 'completed']; // Expandable later
    if (!validStatuses.includes(status)) {
      return res.status(400).json({ success: false, message: 'Invalid status.' });
    }

    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

    if (task.status === 'on_hold') {
      return res.status(400).json({ success: false, message: 'Task is currently On Hold. Resume it before updating status.' });
    }

    // Authorization
    if (user.role === 'staff') {
      const isAssigned = 
        (task.assignedTo && task.assignedTo.toString() === user._id.toString()) ||
        (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) ||
        (Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()));
      if (!isAssigned) {
        return res.status(403).json({ success: false, message: 'Forbidden. Can only change status of your assigned tasks.' });
      }
    } else if (user.role === 'department_admin') {
      const isCoAssignee = Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString());
      const canManageInternal = await isCurrentDeptAdminForInternalTask(user, task);
      const canChange = 
        task.createdBy.toString() === user._id.toString() ||
        canManageInternal ||
        (task.assignedTo && task.assignedTo.toString() === user._id.toString()) ||
        (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) ||
        isCoAssignee ||
        (task.assignedTo && await checkAdminStaffPermission(user._id.toString(), task.assignedTo.toString())) ||
        (task.delegatedTo && await checkAdminStaffPermission(user._id.toString(), task.delegatedTo.toString()));
        
      if (!canChange) {
        return res.status(403).json({ success: false, message: 'Forbidden. Cannot change status of this task.' });
      }
    }
    
    // Subtask check: If marking completed, check if all child subtasks are approved
    if (status === 'completed') {
      const unapprovedSubtasks = await Task.countDocuments({
        parentTaskId: task._id,
        isSubtask: true,
        status: { $ne: 'approved' }
      });
      if (unapprovedSubtasks > 0) {
        return res.status(400).json({ success: false, message: 'All subtasks must be approved before completing this task.' });
      }
    }

    task.status = status;
    if (status === 'completed') {
      task.completedAt = new Date();
    }
    await task.save();

    // Notify creator/admin and co-assignees about status change
    if (status === 'in_progress' || status === 'completed') {
      const notifyUsers: string[] = [];
      if (task.createdBy && task.createdBy.toString() !== user._id.toString()) {
        notifyUsers.push(task.createdBy.toString());
      }
      if (task.assignedTo && task.assignedTo.toString() !== user._id.toString() && !notifyUsers.includes(task.assignedTo.toString())) {
        notifyUsers.push(task.assignedTo.toString());
      }
      if (Array.isArray(task.coAssignees)) {
        task.coAssignees.forEach((ca: any) => {
          const caId = (ca._id || ca).toString();
          if (caId !== user._id.toString() && !notifyUsers.includes(caId)) {
            notifyUsers.push(caId);
          }
        });
      }
      for (const uid of notifyUsers) {
        createNotification(
          uid,
          'task_status_changed',
          status === 'in_progress' ? 'Task Started' : 'Task Completed',
          `Task #${task.taskId || ''} "${task.title}" has been ${status === 'in_progress' ? 'started' : 'completed'} by ${user.name || 'a user'}.`,
          task._id,
          user._id
        );
      }
    }

    return res.status(200).json({ success: true, data: { task } });
  } catch (error) {
    console.error('Error updating task status:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/tasks/:id/submit-review
export const submitReview = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    const task = await Task.findById(req.params.id);
    
    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });
    
    const isPerformer = 
      (task.assignedTo && task.assignedTo.toString() === user._id.toString()) ||
      (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) ||
      (Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()));
    if (!isPerformer) {
      return res.status(403).json({ success: false, message: 'Forbidden. Only the assignee can submit a task for review.' });
    }

    if (task.status !== 'completed' && task.status !== 'in_progress') {
      return res.status(400).json({ success: false, message: 'Task must be in progress or completed before submission.' });
    }

    // Validate required extensions if any
    if (task.requiredCompletionExtensions && task.requiredCompletionExtensions.length > 0) {
      const files = req.files as Express.Multer.File[] || [];
      for (const file of files) {
        if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
          return res.status(400).json({ success: false, message: `File "${file.originalname}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_UPLOAD_FILE_SIZE_MB}MB limit. Please select files ${MAX_UPLOAD_FILE_SIZE_MB}MB or smaller.` });
        }
      }
      const fileExts = files.map(f => {
        const parts = f.originalname.split('.');
        return '.' + parts[parts.length - 1].toLowerCase();
      });

      // Check if all required extensions are met, OR at least the files provided match the required extensions.
      // Usually, it means "If there are required extensions, the uploaded files must have those extensions."
      // Let's ensure every uploaded file has an allowed extension (if restricted) and maybe at least one file is uploaded if required.
      if (files.length === 0) {
        const existingAttachments = task.completionAttachments || [];
        if (existingAttachments.length === 0) {
          return res.status(400).json({ success: false, message: `Attachments required with formats: ${task.requiredCompletionExtensions.join(', ')}` });
        }
      }

      for (const ext of fileExts) {
        if (!task.requiredCompletionExtensions.includes(ext)) {
          return res.status(400).json({ 
            success: false, 
            message: `Invalid file format: ${ext}. Allowed formats are: ${task.requiredCompletionExtensions.join(', ')}` 
          });
        }
      }
    }

    // Handle File Uploads via GridFSBucket for completionAttachments
    const uploadedReviewFiles = (req.files as Express.Multer.File[]) || [];
    for (const file of uploadedReviewFiles) {
      if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
        return res.status(400).json({ success: false, message: `File "${file.originalname}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_UPLOAD_FILE_SIZE_MB}MB limit. Please select files ${MAX_UPLOAD_FILE_SIZE_MB}MB or smaller.` });
      }
    }
    const attachmentIds: mongoose.Types.ObjectId[] = [];
    if (req.files && Array.isArray(req.files) && req.files.length > 0) {
      const db = mongoose.connection.db;
      if (db) {
        const bucket = new mongoose.mongo.GridFSBucket(db, {
          bucketName: 'attachments'
        });
        
        for (const file of req.files) {
          await new Promise<void>((resolve, reject) => {
            const uploadStream = bucket.openUploadStream(file.originalname, {
              contentType: file.mimetype
            });
            uploadStream.end(file.buffer);
            uploadStream.on('finish', () => {
              attachmentIds.push(uploadStream.id as mongoose.Types.ObjectId);
              resolve();
            });
            uploadStream.on('error', reject);
          });
        }
      }
    }

    task.completionAttachments = [...(task.completionAttachments || []), ...attachmentIds];
    task.status = 'submitted_for_review';
    task.submittedAt = new Date();
    task.reviewRequestedBy = user._id;

    const { creatorDept, isCreatorSuperAdmin, isCrossDeptCreator } = await getTaskCreatorContext(task);

    if (task.isSubtask) {
      // Subtasks go directly to their creator (Super Admin or cross-dept creator dept admin), or current dept admin for internal tasks
      if (isCreatorSuperAdmin) {
        task.reviewStage = 'super_admin';
        task.currentReviewer = task.createdBy;
      } else if (isCrossDeptCreator) {
        task.reviewStage = 'department_admin';
        task.currentReviewer = await resolveCreatorDeptAdminReviewerId(creatorDept, task.createdBy);
      } else {
        task.reviewStage = 'department_admin';
        task.currentReviewer = await resolveCurrentDeptAdminReviewerId(task, task.createdBy);
      }
    } else if (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) {
      // Delegated task submitted by staff: goes to current Dept Admin for stage-1 review
      task.reviewStage = 'department_admin';
      task.currentReviewer = await resolveCurrentDeptAdminReviewerId(task, task.assignedTo);
    } else if (isCrossDeptCreator) {
      // Cross-dept task created by a dept's current or former admin -> routes to that department's current admin
      task.reviewStage = 'department_admin';
      task.currentReviewer = await resolveCreatorDeptAdminReviewerId(creatorDept, task.createdBy);
    } else if (!isCreatorSuperAdmin) {
      // Internal dept task -> goes directly to current Dept Admin for review & final approval
      task.reviewStage = 'department_admin';
      task.currentReviewer = await resolveCurrentDeptAdminReviewerId(task, task.createdBy);
    } else {
      // Task created by Super Admin -> goes to Super Admin
      task.reviewStage = 'super_admin';
      task.currentReviewer = task.createdBy;
    }

    await task.save();

    // Notify reviewer about submission
    if (task.currentReviewer && task.currentReviewer.toString() !== user._id.toString()) {
      createNotification(
        task.currentReviewer,
        'task_submitted_for_review',
        'Task Submitted for Review',
        `Task #${task.taskId || ''} "${task.title}" has been submitted for your review.`,
        task._id,
        user._id
      );
    }

    // Also notify other team co-assignees (for shared tasks)
    const reviewerIdStr = task.currentReviewer ? task.currentReviewer.toString() : '';
    if (Array.isArray(task.coAssignees) && task.coAssignees.length > 1) {
      for (const ca of task.coAssignees) {
        const caId = (ca?._id || ca)?.toString();
        if (caId && caId !== user._id.toString() && caId !== reviewerIdStr) {
          createNotification(
            caId,
            'task_status_changed',
            'Team Task Submitted for Review',
            `Task #${task.taskId || ''} "${task.title}" was submitted for review by ${user.name || 'a team member'}.`,
            task._id,
            user._id
          );
        }
      }
    }

    return res.status(200).json({ success: true, data: { task } });
  } catch (error) {
    console.error('Error submitting review:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/tasks/:id/withdraw-review
export const withdrawReview = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    const task = await Task.findById(req.params.id);

    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

    const isPerformer = 
      (task.assignedTo && task.assignedTo.toString() === user._id.toString()) ||
      (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) ||
      (Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()));

    if (!isPerformer) {
      return res.status(403).json({ success: false, message: 'Forbidden. Only the assignee can withdraw review submission.' });
    }

    if (task.status !== 'submitted_for_review') {
      return res.status(400).json({ success: false, message: 'Task is not currently in review.' });
    }

    // Enforce 2-hour grace period limit
    if (task.submittedAt) {
      const elapsed = Date.now() - new Date(task.submittedAt).getTime();
      const twoHoursMs = 2 * 60 * 60 * 1000;
      if (elapsed > twoHoursMs) {
        return res.status(400).json({
          success: false,
          message: 'The 2-hour edit/withdrawal window has expired. Please contact your reviewer if revisions are needed.'
        });
      }
    }

    const previousReviewer = task.currentReviewer;

    task.status = 'in_progress';
    task.reviewStage = 'none';
    task.currentReviewer = null;

    await task.save();

    // Notify previous reviewer that submission was withdrawn to edit documents
    if (previousReviewer && previousReviewer.toString() !== user._id.toString()) {
      createNotification(
        previousReviewer,
        'task_status_changed',
        'Submission Withdrawn by Assignee',
        `Task #${task.taskId || ''} "${task.title}" submission was withdrawn by the assignee to edit/update documents.`,
        task._id,
        user._id
      );
    }

    // Notify other team co-assignees about withdrawal
    const prevRevStr = previousReviewer ? previousReviewer.toString() : '';
    if (Array.isArray(task.coAssignees) && task.coAssignees.length > 1) {
      for (const ca of task.coAssignees) {
        const caId = (ca?._id || ca)?.toString();
        if (caId && caId !== user._id.toString() && caId !== prevRevStr) {
          createNotification(
            caId,
            'task_status_changed',
            'Team Submission Withdrawn',
            `Task #${task.taskId || ''} "${task.title}" submission was withdrawn by ${user.name || 'a team member'} to edit documents.`,
            task._id,
            user._id
          );
        }
      }
    }

    return res.status(200).json({
      success: true,
      message: 'Task submission withdrawn successfully. You can now edit/replace documents and resubmit.',
      data: { task }
    });
  } catch (error) {
    console.error('Error withdrawing review submission:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/tasks/:id/review
export const reviewTask = async (req: Request, res: Response) => {
  try {
    const { decision, reason, rating, feedback, individualRatings } = req.body;
    const user = req.user;

    if (!['approved', 'rejected'].includes(decision)) {
      return res.status(400).json({ success: false, message: 'Invalid decision.' });
    }

    if (decision === 'rejected' && !reason) {
      return res.status(400).json({ success: false, message: 'Reason is required for rejection.' });
    }

    const task = await Task.findById(req.params.id);
    if (!task) return res.status(404).json({ success: false, message: 'Task not found' });

    if (task.status !== 'submitted_for_review') {
      return res.status(400).json({ success: false, message: 'Task is not pending review.' });
    }

    const { creatorDept, isCreatorSuperAdmin, isCrossDeptCreator } = await getTaskCreatorContext(task);
    const isTaskCreator = task.createdBy.toString() === user._id.toString();
    const isCreatorDeptAdmin = isCurrentDeptAdminForCreatorDept(user, task, creatorDept);
    const isCreatorOwner = isTaskCreator || isCreatorDeptAdmin;
    const isParentOwner = await isParentTaskCreatorOwner(user, task);
    const isAssignedReviewer = Boolean(task.currentReviewer && task.currentReviewer.toString() === user._id.toString());
    const isSameDeptAdmin = Boolean(
      user.role === 'department_admin' &&
        user.department &&
        task.department &&
        areDepartmentsEqual(user.department, task.department)
    );
    let forwardedToCreator = false;

    // Authorization
    if (user.role !== 'super_admin') {
      if (isParentOwner) {
        // Parent task creator / creating department admin can review and approve subtasks under their task
      } else if (isCrossDeptCreator) {
        const isStageOneDelegatedReview = Boolean(task.delegatedTo && !isCreatorOwner && task.reviewStage === 'department_admin');
        if (isStageOneDelegatedReview) {
          if (!isAssignedReviewer && !isSameDeptAdmin) {
            return res.status(403).json({ success: false, message: 'Forbidden. You are not the reviewer for this task.' });
          }
        } else if (!isCreatorOwner) {
          return res.status(403).json({ success: false, message: 'Forbidden. Only the task creator department admin or Super Admin can review this cross-department task.' });
        }
      } else if (task.reviewStage === 'super_admin') {
        if (!((user.canCreateSuperAdminTasks && isTaskCreator) || isCreatorDeptAdmin)) {
          return res.status(403).json({ success: false, message: 'Forbidden. Only Super Admin can perform final review.' });
        }
      } else if (task.reviewStage === 'department_admin') {
        if (!isAssignedReviewer && !isSameDeptAdmin && !isCreatorDeptAdmin) {
          return res.status(403).json({ success: false, message: 'Forbidden. You are not the reviewer for this task.' });
        }
      } else {
        return res.status(400).json({ success: false, message: 'Invalid review stage.' });
      }
    }
    
    // Subtask check: If approving a parent task/subtask, check if all child subtasks are approved
    if (decision === 'approved') {
      const unapprovedSubtasks = await Task.countDocuments({
        parentTaskId: task._id,
        isSubtask: true,
        status: { $ne: 'approved' }
      });
      if (unapprovedSubtasks > 0) {
        return res.status(400).json({ success: false, message: 'All subtasks must be approved before completing this task.' });
      }
    }

    const savedIndividualRatingMap = new Map<string, number>();

    if (decision === 'approved') {
      let finalApproved = false;

      // 1. Super Admin is always final reviewer
      if (user.role === 'super_admin') {
        task.status = 'approved';
        task.completedAt = new Date();
        task.reviewStage = 'none';
        task.currentReviewer = null;
        task.rejectionReason = null;
        finalApproved = true;
      }
      // 2. Delegated cross-dept task reviewed by target Dept Admin -> forward to creating department's current admin
      else if (isCrossDeptCreator && task.delegatedTo && !isCreatorOwner && !isParentOwner) {
        task.reviewStage = 'department_admin';
        task.status = 'submitted_for_review';
        task.currentReviewer = await resolveCreatorDeptAdminReviewerId(creatorDept, task.createdBy);
        task.rejectionReason = null;
        forwardedToCreator = true;
      }
      // 3. Cross-dept task approved by its creator or creating department's current admin -> FINAL APPROVED!
      else if (isCreatorOwner && (isCrossDeptCreator || user.canCreateSuperAdminTasks)) {
        task.status = 'approved';
        task.completedAt = new Date();
        task.reviewStage = 'none';
        task.currentReviewer = null;
        task.rejectionReason = null;
        finalApproved = true;
      }
      // 4. Subtasks approved by their creator or the parent task's creator / creating dept admin
      else if (task.isSubtask && (isTaskCreator || isParentOwner)) {
        task.status = 'approved';
        task.completedAt = new Date();
        task.reviewStage = 'none';
        task.currentReviewer = null;
        task.rejectionReason = null;
        finalApproved = true;
      }
      // 5. Dept Admin approving an internal dept task -> FINAL APPROVED!
      else if (!isCreatorSuperAdmin || isTaskCreator) {
        task.status = 'approved';
        task.completedAt = new Date();
        task.reviewStage = 'none';
        task.currentReviewer = null;
        task.rejectionReason = null;
        finalApproved = true;
      }
      // 6. Delegated task that originated from Super Admin -> forward to Super Admin
      else if (isCreatorSuperAdmin && task.delegatedTo) {
        task.reviewStage = 'super_admin';
        task.status = 'submitted_for_review'; // Stays in review, but moved to super admin
        task.currentReviewer = task.createdBy; 
        task.rejectionReason = null;
        forwardedToCreator = true;
      }
      // 7. Fallback for non-super-admin tasks
      else {
        task.status = 'approved';
        task.completedAt = new Date();
        task.reviewStage = 'none';
        task.currentReviewer = null;
        task.rejectionReason = null;
        finalApproved = true;
      }

      if (finalApproved) {
        // Build set of eligible performer IDs on this task/subtask
        const eligiblePerformerIds = new Set<string>();
        if (task.assignedTo) eligiblePerformerIds.add(task.assignedTo.toString());
        if (task.delegatedTo) eligiblePerformerIds.add(task.delegatedTo.toString());
        if (task.reviewRequestedBy) eligiblePerformerIds.add(task.reviewRequestedBy.toString());
        if (Array.isArray(task.coAssignees)) {
          task.coAssignees.forEach((ca: any) => {
            const caId = (ca?._id || ca)?.toString();
            if (caId) eligiblePerformerIds.add(caId);
          });
        }

        // Rating & Completer attribution:
        const completerId = task.delegatedTo || task.reviewRequestedBy || task.assignedTo;
        if (completerId) {
          task.ratedUser = completerId as mongoose.Types.ObjectId;
        }

        const nowRatedAt = new Date();

        if (Array.isArray(individualRatings)) {
          // Validate & deduplicate per-member ratings (rating === 0 / null / undefined skips member)
          const deduped = new Map<
            string,
            {
              user: mongoose.Types.ObjectId;
              rating: number;
              feedback: string | null;
              ratedBy: mongoose.Types.ObjectId;
              ratedAt: Date;
            }
          >();

          for (const entry of individualRatings) {
            const targetId = String(entry?.userId || entry?.user || '').trim();
            if (!targetId || !mongoose.Types.ObjectId.isValid(targetId)) continue;
            if (!eligiblePerformerIds.has(targetId)) {
              return res.status(400).json({
                success: false,
                message: 'Individual rating target must be an assignee of this task.',
              });
            }
            const rawScore = Number(entry?.rating);
            if (!Number.isFinite(rawScore) || rawScore <= 0) {
              // Explicitly skipped / unrated member
              deduped.delete(targetId);
              continue;
            }
            if (rawScore < 1 || rawScore > 5) {
              return res.status(400).json({
                success: false,
                message: 'Individual ratings must be between 1 and 5 stars.',
              });
            }
            deduped.set(targetId, {
              user: new mongoose.Types.ObjectId(targetId),
              rating: Math.round(rawScore),
              feedback: entry?.feedback ? String(entry.feedback).trim() : null,
              ratedBy: user._id,
              ratedAt: nowRatedAt,
            });
          }

          const entries = Array.from(deduped.values());
          task.individualRatings = entries;
          entries.forEach((e) => savedIndividualRatingMap.set(e.user.toString(), e.rating));

          if (entries.length === 1) {
            task.rating = entries[0].rating;
            task.feedback = entries[0].feedback;
            task.ratedUser = entries[0].user;
            task.ratedBy = user._id;
            task.ratedAt = nowRatedAt;
          } else if (entries.length > 1) {
            const avg = entries.reduce((acc, e) => acc + e.rating, 0) / entries.length;
            task.rating = Math.min(5, Math.max(1, Math.round(avg)));
            task.feedback = feedback ? String(feedback).trim() : null;
            task.ratedBy = user._id;
            task.ratedAt = nowRatedAt;
          } else {
            task.rating = null;
            task.feedback = null;
            task.ratedBy = null;
            task.ratedAt = null;
          }
        } else if (rating && typeof rating === 'number' && rating >= 1 && rating <= 5) {
          // Legacy single-rating flow
          task.rating = Math.round(rating);
          task.feedback = feedback ? String(feedback).trim() : null;
          task.ratedBy = user._id;
          task.ratedAt = nowRatedAt;
        }
      }
    } else if (decision === 'rejected') {
      task.status = 'rejected';
      task.rejectionReason = reason;
      // assignedTo remains the same.
    }

    await task.save();

    // Notify relevant users about review decision (including all co-assignees on shared tasks)
    const performerTargets = new Set<string>();
    if (task.delegatedTo) performerTargets.add(task.delegatedTo.toString());
    if (task.assignedTo) performerTargets.add(task.assignedTo.toString());
    if (Array.isArray(task.coAssignees)) {
      task.coAssignees.forEach((ca: any) => {
        const caId = (ca?._id || ca)?.toString();
        if (caId) performerTargets.add(caId);
      });
    }
    performerTargets.delete(user._id.toString());

    const usedIndividualRatings = Array.isArray(individualRatings);

    if (decision === 'approved') {
      // Notify all performers (with their own rating if individual ratings were provided)
      for (const targetId of performerTargets) {
        const personalScore = usedIndividualRatings ? savedIndividualRatingMap.get(targetId) : rating;
        createNotification(
          targetId,
          'task_approved',
          'Task Approved',
          `Task #${task.taskId || ''} "${task.title}" has been approved${personalScore ? ` with a ${personalScore}-star rating` : ''}.`,
          task._id,
          user._id
        );
      }
      // If forwarded to super admin or cross-dept creator, notify the next reviewer
      if ((forwardedToCreator || task.reviewStage === 'super_admin') && task.currentReviewer && task.currentReviewer.toString() !== user._id.toString()) {
        createNotification(
          task.currentReviewer,
          'task_submitted_for_review',
          'Task Forwarded for Final Review',
          `Task #${task.taskId || ''} "${task.title}" has been forwarded to you for final approval.`,
          task._id,
          user._id
        );
      }
      // Notify about rating(s) given
      if (usedIndividualRatings && savedIndividualRatingMap.size > 0) {
        for (const [targetId, score] of savedIndividualRatingMap.entries()) {
          if (targetId !== user._id.toString()) {
            createNotification(
              targetId,
              'task_rated',
              'Task Rated',
              `You received a ${score}-star rating on Task #${task.taskId || ''} "${task.title}".`,
              task._id,
              user._id
            );
          }
        }
      } else if (!usedIndividualRatings && rating && task.ratedUser && task.ratedUser.toString() !== user._id.toString()) {
        createNotification(
          task.ratedUser,
          'task_rated',
          'Task Rated',
          `You received a ${rating}-star rating on Task #${task.taskId || ''} "${task.title}".`,
          task._id,
          user._id
        );
      }
    } else if (decision === 'rejected') {
      for (const targetId of performerTargets) {
        createNotification(
          targetId,
          'task_rejected',
          'Task Needs Revision',
          `Task #${task.taskId || ''} "${task.title}" was returned for revision: ${reason || 'See task details'}.`,
          task._id,
          user._id
        );
      }
    }

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name role universityId email department')
      .populate('assignedTo', 'name role department universityId email')
      .populate('delegatedTo', 'name role department universityId email')
      .populate('coAssignees', 'name role department universityId email')
      .populate('reviewRequestedBy', 'name role department universityId email')
      .populate('ratedBy', 'name role universityId')
      .populate('ratedUser', 'name role department universityId')
      .populate('individualRatings.user', 'name role department universityId email')
      .populate('individualRatings.ratedBy', 'name role universityId')
      .populate('parentTaskId', 'taskId title createdBy creatorDepartment department');

    return res.status(200).json({ success: true, data: { task: populatedTask || task } });
  } catch (error) {
    console.error('Error reviewing task:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// POST /api/tasks/:id/subtasks
export const createSubtask = async (req: Request, res: Response) => {
  try {
    const { title, description, deadline, assignedTo, priority } = req.body;
    const user = req.user;

    let normalizedPriority: 'low' | 'medium' | 'high' | null = null;
    if (priority && typeof priority === 'string') {
      const p = priority.toLowerCase().trim();
      if (p === 'low' || p === 'medium' || p === 'high') {
        normalizedPriority = p as 'low' | 'medium' | 'high';
      }
    }

    if (user.role === 'staff') {
      return res.status(403).json({ success: false, message: 'Forbidden. Staff cannot create subtasks.' });
    }

    if (!title || !description || !deadline) {
      return res.status(400).json({ success: false, message: 'Title, description, and deadline are required.' });
    }

    const parentTask = await Task.findById(req.params.id);
    if (!parentTask) {
      return res.status(404).json({ success: false, message: 'Parent task not found.' });
    }

    if (parentTask.status === 'approved') {
      return res.status(400).json({ success: false, message: 'Cannot add subtasks to an approved task.' });
    }

    if (
      parentTask.status !== 'on_hold' &&
      !COMPLETED_TASK_STATUSES.includes(parentTask.status) &&
      parentTask.deadline
    ) {
      const parentDeadlineDay = new Date(parentTask.deadline);
      const todayStart = new Date();
      parentDeadlineDay.setHours(0, 0, 0, 0);
      todayStart.setHours(0, 0, 0, 0);
      if (parentDeadlineDay.getTime() < todayStart.getTime()) {
        return res.status(400).json({
          success: false,
          message: 'Cannot add subtasks to an overdue task. Please extend the task deadline first.',
        });
      }
    }

    const parsedDeadline = new Date(deadline);
    if (isNaN(parsedDeadline.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid deadline date.' });
    }

    if (parsedDeadline.getTime() > new Date(parentTask.deadline).getTime()) {
      return res.status(400).json({ success: false, message: 'Subtask deadline cannot exceed parent task deadline.' });
    }

    // Check if Dept Admin can create subtasks on this parent
    if (user.role === 'department_admin' && !user.canCreateSuperAdminTasks) {
      const canManageInternal = await isCurrentDeptAdminForInternalTask(user, parentTask);
      const candidateAssigneeIds = Array.from(
        new Set(
          [
            parentTask.assignedTo?.toString(),
            parentTask.delegatedTo?.toString(),
            ...(Array.isArray(parentTask.coAssignees)
              ? parentTask.coAssignees.map((ca: any) => (ca?._id || ca)?.toString())
              : []),
          ].filter(Boolean) as string[]
        )
      );
      let isAssignedToSelfOrTeam = false;
      for (const assigneeId of candidateAssigneeIds) {
        if (assigneeId === user._id.toString() || (await checkAdminStaffPermission(user._id.toString(), assigneeId))) {
          isAssignedToSelfOrTeam = true;
          break;
        }
      }
      const canManageParent =
        parentTask.createdBy.toString() === user._id.toString() ||
        canManageInternal ||
        isAssignedToSelfOrTeam;

      if (!canManageParent) {
        return res.status(403).json({ success: false, message: 'Forbidden. You do not manage this parent task.' });
      }
    }

    // Parse assignees
    let rawAssignees: string[] = [];
    if (Array.isArray(assignedTo)) {
      rawAssignees = assignedTo.flatMap(item => {
        if (typeof item === 'string') {
          const t = item.trim();
          if (t.startsWith('[') && t.endsWith(']')) {
            try { return JSON.parse(t); } catch { return t; }
          }
          if (t.includes(',')) return t.split(',').map(s => s.trim());
          return t;
        }
        return String(item || '').trim();
      });
    } else if (typeof assignedTo === 'string' && assignedTo.trim()) {
      const trimmed = assignedTo.trim();
      if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
        try {
          const parsed = JSON.parse(trimmed);
          rawAssignees = Array.isArray(parsed) ? parsed : [trimmed];
        } catch {
          rawAssignees = trimmed.split(',').map(s => s.trim());
        }
      } else if (trimmed.includes(',')) {
        rawAssignees = trimmed.split(',').map(s => s.trim());
      } else {
        rawAssignees = [trimmed];
      }
    }

    const uniqueAssigneeIds = Array.from(
      new Set(rawAssignees.map(id => String(id || '').trim()).filter(Boolean))
    );

    interface ValidatedAssigneeInfo {
      assigneeId: string | null;
      workflowType?: 'super_admin_direct' | 'department_admin';
    }

    const validatedAssignees: ValidatedAssigneeInfo[] = [];

    if (uniqueAssigneeIds.length === 0) {
      validatedAssignees.push({
        assigneeId: null,
        workflowType:
          user.role === 'super_admin' || user.canCreateSuperAdminTasks
            ? 'super_admin_direct'
            : 'department_admin',
      });
    } else {
      for (const targetId of uniqueAssigneeIds) {
        const targetUser = await User.findById(targetId);
        if (!targetUser || !targetUser.isActive) {
          return res.status(400).json({ success: false, message: `Target assigned user (${targetId}) is invalid or inactive.` });
        }

        let workflowType: 'super_admin_direct' | 'department_admin' | undefined = undefined;

        if (user.role === 'super_admin' || user.canCreateSuperAdminTasks) {
          if (targetUser.role === 'department_admin') {
            workflowType = 'department_admin';
          } else {
            workflowType = 'super_admin_direct';
          }
        } else if (user.role === 'department_admin') {
          const hasPermission = await checkAdminStaffPermission(user._id.toString(), targetId);
          if (!hasPermission) {
            return res.status(403).json({ success: false, message: `Forbidden. Can only assign to yourself or your active staff (${targetUser.name}).` });
          }
          workflowType = 'department_admin';
        }

        validatedAssignees.push({
          assigneeId: targetId,
          workflowType
        });
      }
    }

    const requestedMode = req.body.assignmentMode === 'shared' ? 'shared' : 'individual';
    const subtaskCreatorDepartment =
      user.role === 'department_admin' && user.department
        ? await resolveCanonicalDepartmentName(user.department)
        : null;
    const createdSubtasks = [];

    if (requestedMode === 'shared' && uniqueAssigneeIds.length > 0) {
      const primaryAssignee = validatedAssignees[0]?.assigneeId || null;
      const wfType = validatedAssignees[0]?.workflowType;
      const subtaskDepartment = await resolveTaskDepartment(user, uniqueAssigneeIds, parentTask);

      const subtask = new Task({
        title,
        description,
        deadline: parsedDeadline,
        createdBy: user._id,
        assignedTo: primaryAssignee,
        coAssignees: uniqueAssigneeIds,
        assignmentMode: 'shared',
        workflowType: wfType,
        department: subtaskDepartment,
        creatorDepartment: subtaskCreatorDepartment,
        priority: normalizedPriority,
        isSubtask: true,
        parentTaskId: parentTask._id
      });

      await subtask.save();

      const populatedSubtask = await Task.findById(subtask._id)
        .populate('createdBy', 'name role universityId email department')
        .populate('assignedTo', 'name role department universityId email')
        .populate('coAssignees', 'name role department universityId email')
        .populate('parentTaskId', 'taskId title');

      const creatorUser = user;
      const isVc = (
        creatorUser?.universityId === '24051' || 
        creatorUser?.email?.toLowerCase() === 'vc@ctuniversity.in' || 
        creatorUser?.name?.toLowerCase().includes('nitin') ||
        creatorUser?.name?.toLowerCase().includes('vice chancellor')
      );
      const creatorName = isVc ? "Vice Chancellor's Office" : creatorUser.name;
      const creatorEmail = isVc ? 'vc@ctuniversity.in' : creatorUser.email;

      for (const targetId of uniqueAssigneeIds) {
        if (targetId.toString() !== user._id.toString()) {
          createNotification(
            targetId,
            'task_assigned',
            'New Team Subtask Assigned',
            `Team Subtask #${populatedSubtask?.taskId || ''} "${title}" has been assigned to you collaboratively.`,
            subtask._id,
            user._id
          );

          const targetMember = (populatedSubtask?.coAssignees as any[])?.find(
            (m: any) => m._id.toString() === targetId.toString()
          );
          if (targetMember?.email) {
            sendTaskAssignedEmail(
              targetMember.email,
              targetMember.name,
              title,
              populatedSubtask?.taskId || '',
              creatorName,
              creatorUser.role,
              parsedDeadline,
              description,
              creatorEmail,
              populatedSubtask?._id?.toString()
            ).catch((err) => console.error('Error sending subtask assigned email:', err));
          }
        }
      }

      createdSubtasks.push(populatedSubtask);
    } else {
      for (const info of validatedAssignees) {
        const subtaskDepartment = await resolveTaskDepartment(
          user,
          info.assigneeId ? [info.assigneeId] : [],
          parentTask
        );
        const subtask = new Task({
          title,
          description,
          deadline: parsedDeadline,
          createdBy: user._id,
          assignedTo: info.assigneeId,
          coAssignees: info.assigneeId ? [info.assigneeId] : [],
          assignmentMode: 'individual',
          workflowType: info.workflowType,
          department: subtaskDepartment,
          creatorDepartment: subtaskCreatorDepartment,
          priority: normalizedPriority,
          isSubtask: true,
          parentTaskId: parentTask._id
        });

        await subtask.save();

        const populatedSubtask = await Task.findById(subtask._id)
          .populate('createdBy', 'name role universityId email department')
          .populate('assignedTo', 'name role department universityId email')
          .populate('coAssignees', 'name role department universityId email')
          .populate('parentTaskId', 'taskId title');

        if (info.assigneeId && info.assigneeId.toString() !== user._id.toString()) {
          createNotification(
            info.assigneeId,
            'task_assigned',
            'New Subtask Assigned',
            `Subtask #${populatedSubtask?.taskId || ''} "${title}" has been assigned to you.`,
            subtask._id,
            user._id
          );

          const targetAssignee = populatedSubtask?.assignedTo as any;
          if (targetAssignee?.email) {
            const creatorUser = user;
            const isVc = (
              creatorUser?.universityId === '24051' || 
              creatorUser?.email?.toLowerCase() === 'vc@ctuniversity.in' || 
              creatorUser?.name?.toLowerCase().includes('nitin') ||
              creatorUser?.name?.toLowerCase().includes('vice chancellor')
            );
            const creatorName = isVc ? "Vice Chancellor's Office" : creatorUser.name;
            const creatorEmail = isVc ? 'vc@ctuniversity.in' : creatorUser.email;

            sendTaskAssignedEmail(
              targetAssignee.email,
              targetAssignee.name,
              title,
              populatedSubtask?.taskId || '',
              creatorName,
              creatorUser.role,
              parsedDeadline,
              description,
              creatorEmail,
              populatedSubtask?._id?.toString()
            ).catch((err) => console.error('Error sending subtask assigned email:', err));
          }
        }

        createdSubtasks.push(populatedSubtask);
      }
    }

    return res.status(201).json({
      success: true,
      data: {
        task: createdSubtasks[0],
        tasks: createdSubtasks
      }
    });
  } catch (error) {
    console.error('Error creating subtask:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/tasks/:id/subtasks
export const getSubtasks = async (req: Request, res: Response) => {
  try {
    const parentTaskId = req.params.id;
    const user = req.user;

    const query: any = { parentTaskId, isSubtask: true };

    if (user.role === 'staff') {
      query.$or = [
        { assignedTo: user._id },
        { delegatedTo: user._id },
        { coAssignees: user._id }
      ];
    } else if (user.role === 'department_admin') {
      // Allow the parent task's creator, creating department's current admin, or current reviewer
      // to see ALL subtasks under that parent task (prevents "Subtasks (0)" on cross-dept tasks like #00603)
      let canSeeAllSubtasks = false;
      if (mongoose.Types.ObjectId.isValid(parentTaskId)) {
        const parentTask = await Task.findById(parentTaskId)
          .select('createdBy creatorDepartment department currentReviewer')
          .lean();
        if (parentTask) {
          const parentCtx = await getTaskCreatorContext(parentTask);
          canSeeAllSubtasks = Boolean(
            (parentTask.createdBy && parentTask.createdBy.toString() === user._id.toString()) ||
              (parentTask.currentReviewer && parentTask.currentReviewer.toString() === user._id.toString()) ||
              isCurrentDeptAdminForCreatorDept(user, parentTask, parentCtx.creatorDept)
          );
        }
      }

      if (!canSeeAllSubtasks) {
        const myStaffAssignments = await StaffAssignment.find({ adminId: user._id, isActive: true });
        const myStaffIds = myStaffAssignments.map(a => a.staffId);
        const deptFilterCond = await getDepartmentFilterCondition(user.department);
        
        query.$or = [
          { createdBy: user._id },
          { assignedTo: user._id },
          { delegatedTo: user._id },
          { coAssignees: user._id },
          { assignedTo: { $in: myStaffIds } },
          { delegatedTo: { $in: myStaffIds } },
          { coAssignees: { $in: myStaffIds } },
          { currentReviewer: user._id },
          ...(deptFilterCond ? deptFilterCond.$or : [])
        ];
      }
    }
    // Super Admin sees all

    const subtasks = await Task.find(query)
      .populate('createdBy', 'name role universityId department')
      .populate('assignedTo', 'name role department universityId')
      .populate('delegatedTo', 'name role department universityId')
      .populate('coAssignees', 'name role department universityId email')
      .populate('reviewRequestedBy', 'name role department universityId email')
      .populate('ratedBy', 'name role universityId')
      .populate('ratedUser', 'name role department universityId')
      .populate('individualRatings.user', 'name role department universityId email')
      .populate('individualRatings.ratedBy', 'name role universityId')
      .populate('parentTaskId', 'taskId title createdBy creatorDepartment department')
      .sort({ createdAt: -1 });

    return res.status(200).json({ success: true, data: { subtasks } });
  } catch (error) {
    console.error('Error fetching subtasks:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/tasks/:id/progress
export const getTaskProgress = async (req: Request, res: Response) => {
  try {
    const parentTaskId = req.params.id;
    const subtasks = await Task.find({ parentTaskId, isSubtask: true });

    let total = subtasks.length;
    let pending = 0, inProgress = 0, completed = 0, submittedForReview = 0, rejected = 0, approved = 0;

    subtasks.forEach(st => {
      if (st.status === 'pending') pending++;
      else if (st.status === 'in_progress') inProgress++;
      else if (st.status === 'completed') completed++;
      else if (st.status === 'submitted_for_review') submittedForReview++;
      else if (st.status === 'rejected') rejected++;
      else if (st.status === 'approved') approved++;
    });

    const percentage = total === 0 ? 0 : Math.round((approved / total) * 100);
    const allApproved = total > 0 && total === approved;

    return res.status(200).json({
      success: true,
      data: {
        total,
        pending,
        inProgress,
        completed,
        submittedForReview,
        rejected,
        approved,
        percentage,
        allApproved
      }
    });
  } catch (error) {
    console.error('Error fetching task progress:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/tasks/naac-report
export const getNaacReport = async (req: Request, res: Response) => {
  try {
    const User = require('../models/User').default;
    const StaffAssignment = require('../models/StaffAssignment').default;
    const Department = require('../models/Department').default;
    
    // 1. Fetch all departments from Department model and active users
    const allDepartments = await Department.find({}).sort({ name: 1 });
    const allUsers = await User.find({ isActive: true }).select('_id name role department universityId phone email');

    const deptMap: { [dept: string]: any } = {};

    // Initialize all departments with exact name and code configured by Super Admin
    allDepartments.forEach((d: any) => {
      deptMap[d.name] = {
        department: d.name,
        code: (d.code && d.code.trim()) ? d.code.trim().toUpperCase() : '',
        totalTasksGiven: 0,
        totalTasksPending: 0,
        totalTasksInReview: 0,
        totalTasksCompleted: 0,
        totalRatings: 0,
        averageRating: 0,
        rank: 1,
        users: []
      };
    });

    const allUserIdsToFetchTasks: mongoose.Types.ObjectId[] = [];

    // Map users to their respective department (skip unassigned staff)
    allUsers.forEach((u: any) => {
      if (u.role === 'super_admin') return; // Super admin not counted in department stats
      if (!u.department || !u.department.trim() || u.department === 'Unassigned Department' || u.department === 'No Department Assigned') {
        return; // Unassigned staff do not belong to an institutional department
      }
      
      // Match department using robust normalization (& and and agnostic)
      const matchedDept = findMatchingDepartment(allDepartments, u.department);
      const canonicalDeptName = matchedDept ? matchedDept.name : formatDepartmentDisplayName(u.department.trim());
      const code = (matchedDept && matchedDept.code && matchedDept.code.trim()) ? matchedDept.code.trim().toUpperCase() : '';

      if (!deptMap[canonicalDeptName]) {
        deptMap[canonicalDeptName] = {
          department: canonicalDeptName,
          code,
          totalTasksGiven: 0,
          totalTasksPending: 0,
          totalTasksInReview: 0,
          totalTasksCompleted: 0,
          totalRatings: 0,
          averageRating: 0,
          rank: 1,
          users: []
        };
      }

      deptMap[canonicalDeptName].users.push({
        _id: u._id,
        name: u.name,
        universityId: u.universityId || '',
        role: u.role,
        department: canonicalDeptName,
        email: u.email,
        phone: u.phone,
        tasksGiven: 0,
        tasksPending: 0,
        tasksInReview: 0,
        tasksCompleted: 0,
        totalRatings: 0,
        averageRating: 0,
        onTimeRate: 100,
        rank: 0,
      });
      allUserIdsToFetchTasks.push(u._id);
    });

    // 2. Fetch tasks for all these users
    const tasks = await Task.find({
      $or: [
        { assignedTo: { $in: allUserIdsToFetchTasks } },
        { delegatedTo: { $in: allUserIdsToFetchTasks } },
        { coAssignees: { $in: allUserIdsToFetchTasks } },
        { ratedUser: { $in: allUserIdsToFetchTasks } },
        { 'individualRatings.user': { $in: allUserIdsToFetchTasks } }
      ]
    })
    .select('assignedTo delegatedTo coAssignees ratedUser status rating feedback completedAt deadline ratedBy individualRatings')
    .populate('ratedBy', 'role name')
    .populate('individualRatings.ratedBy', 'role name');

    // 3. Process data and counts
    Object.values(deptMap).forEach((deptObj: any) => {
      let deptSuperAdminRatingsSum = 0;
      let deptSuperAdminRatingsCount = 0;

      deptObj.users.forEach((userObj: any) => {
        const uid = userObj._id.toString();
        const userTasks = tasks.filter(t => {
          const hasIndivEntry = Array.isArray(t.individualRatings) && t.individualRatings.some(
            (ir: any) => (ir?.user?._id || ir?.user)?.toString() === uid
          );
          if (hasIndivEntry) return true;
          const completerId = t.ratedUser ? t.ratedUser.toString() : (t.delegatedTo ? t.delegatedTo.toString() : (t.assignedTo ? t.assignedTo.toString() : null));
          return completerId === uid;
        });

        userObj.tasksGiven = userTasks.length;
        userObj.tasksCompleted = userTasks.filter(t => t.status === 'approved' || t.completedAt).length;
        userObj.tasksPending = userTasks.filter(t => t.status === 'pending' || t.status === 'in_progress' || t.status === 'rejected' || t.status === 'completed').length;
        userObj.tasksInReview = userTasks.filter(t => t.status === 'submitted_for_review').length;

        // User Personal Rating calculation (uses individual rating when present)
        const userExtractedRatings = userTasks
          .map(t => getUserRatingFromTask(t, uid))
          .filter((r): r is NonNullable<typeof r> => r !== null);
        userObj.totalRatings = userExtractedRatings.length;
        const userRatingSum = userExtractedRatings.reduce((acc, r) => acc + r.rating, 0);
        userObj.averageRating = userObj.totalRatings > 0 ? Number((userRatingSum / userObj.totalRatings).toFixed(1)) : 0;

        // On-time calculation
        let onTime = 0;
        let totalFinished = 0;
        userTasks.forEach(t => {
          if (t.completedAt && t.deadline) {
            totalFinished++;
            if (new Date(t.completedAt).getTime() <= new Date(t.deadline).getTime()) {
              onTime++;
            }
          }
        });
        userObj.onTimeRate = totalFinished > 0 ? Math.round((onTime / totalFinished) * 100) : 100;

        // Department Aggregate Rating: ONLY count ratings given by a Super Admin
        const deptSuperAdminRatings = userExtractedRatings.filter(r => r.ratedBy && r.ratedBy.role === 'super_admin');
        const deptSuperAdminRatingSum = deptSuperAdminRatings.reduce((acc, r) => acc + r.rating, 0);
        deptSuperAdminRatingsSum += deptSuperAdminRatingSum;
        deptSuperAdminRatingsCount += deptSuperAdminRatings.length;

        deptObj.totalTasksGiven += userObj.tasksGiven;
        deptObj.totalTasksPending += userObj.tasksPending;
        deptObj.totalTasksInReview += userObj.tasksInReview;
        deptObj.totalTasksCompleted += userObj.tasksCompleted;
      });

      deptObj.totalRatings = deptSuperAdminRatingsCount;
      deptObj.averageRating = deptSuperAdminRatingsCount > 0 ? Number((deptSuperAdminRatingsSum / deptSuperAdminRatingsCount).toFixed(1)) : 0;

      // Sort users inside dept: Department Admin first, then Staff sorted by averageRating (desc), totalRatings (desc), totalCompleted (desc), name
      deptObj.users.sort((a: any, b: any) => {
        if (a.role === 'department_admin' && b.role !== 'department_admin') return -1;
        if (b.role === 'department_admin' && a.role !== 'department_admin') return 1;
        if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
        if (b.totalRatings !== a.totalRatings) return b.totalRatings - a.totalRatings;
        if (b.tasksCompleted !== a.tasksCompleted) return b.tasksCompleted - a.tasksCompleted;
        return a.name.localeCompare(b.name);
      });

      // Assign ranking among staff
      let staffRank = 1;
      deptObj.users.forEach((u: any) => {
        if (u.role === 'staff') {
          u.rank = staffRank++;
        }
      });
    });

    // 4. Sort departments by averageRating (desc), then totalTasksCompleted (desc) and assign department rank
    const deptList = Object.values(deptMap).filter((d: any) => 
      d.department !== 'Unassigned Department' &&
      d.department !== 'No Department Assigned' &&
      (d.users.length > 0 || d.totalTasksGiven > 0)
    );
    deptList.sort((a: any, b: any) => {
      if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
      if (b.totalTasksCompleted !== a.totalTasksCompleted) return b.totalTasksCompleted - a.totalTasksCompleted;
      return a.department.localeCompare(b.department);
    });

    deptList.forEach((d: any, index: number) => {
      d.rank = index + 1;
    });

    return res.status(200).json({ success: true, data: deptList });
  } catch (error) {
    console.error('Error fetching NAAC report:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// POST /api/tasks/:id/comments
// Helper to enrich comment objects with GridFS attachment metadata
const enrichCommentsWithAttachments = async (comments: any[]) => {
  if (!Array.isArray(comments) || comments.length === 0) return [];
  
  const allAttIds: mongoose.Types.ObjectId[] = [];
  comments.forEach((c: any) => {
    if (Array.isArray(c.attachments) && c.attachments.length > 0) {
      c.attachments.forEach((id: any) => {
        const idStr = (id?._id || id)?.toString();
        if (idStr && mongoose.Types.ObjectId.isValid(idStr)) {
          allAttIds.push(new mongoose.Types.ObjectId(idStr));
        }
      });
    }
  });

  const metaMap: Record<string, any> = {};
  if (allAttIds.length > 0) {
    const db = mongoose.connection.db;
    if (db) {
      const filesCollection = db.collection('attachments.files');
      const files = await filesCollection.find({ _id: { $in: allAttIds } }).toArray();
      files.forEach((f: any) => {
        metaMap[f._id.toString()] = {
          _id: f._id.toString(),
          filename: f.filename,
          length: f.length,
          contentType: f.contentType,
          uploadDate: f.uploadDate
        };
      });
    }
  }

  return comments.map((c: any) => {
    const obj = c.toObject ? c.toObject() : { ...c };
    if (Array.isArray(obj.attachments)) {
      obj.attachmentsData = obj.attachments
        .map((id: any) => metaMap[(id?._id || id)?.toString()])
        .filter(Boolean);
    } else {
      obj.attachmentsData = [];
    }
    return obj;
  });
};

// POST /api/tasks/:id/comments
// Add a comment/chat message to a task (supports message + file attachments)
export const addTaskComment = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { message, channel } = req.body;
    const user = req.user;

    const files = (req.files as Express.Multer.File[]) || [];
    const messageText = (message || '').trim();

    if (!messageText && files.length === 0) {
      return res.status(400).json({ success: false, message: 'Message or file attachment is required.' });
    }

    const task = await Task.findById(id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    // Permission check: Super Admin, Creator, Assignee, Delegated, CoAssignees, or Department Admin
    let hasAccess = false;
    const isCoAssignee = Array.isArray(task.coAssignees) && task.coAssignees.some(
      (ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()
    );
    if (user.role === 'super_admin') {
      hasAccess = true;
    } else if (task.createdBy.toString() === user._id.toString()) {
      hasAccess = true;
    } else if (task.assignedTo && task.assignedTo.toString() === user._id.toString()) {
      hasAccess = true;
    } else if (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) {
      hasAccess = true;
    } else if (isCoAssignee) {
      hasAccess = true;
    } else if (user.role === 'department_admin') {
      // Check if task belongs to admin's department (assigned dept OR creating dept)
      if (
        user.department &&
        ((task.department && areDepartmentsEqual(user.department, task.department)) ||
          (task.creatorDepartment && areDepartmentsEqual(user.department, task.creatorDepartment)))
      ) {
        hasAccess = true;
      } else {
        const assignedUser = await User.findById(task.assignedTo || task.delegatedTo);
        if (assignedUser && user.department && areDepartmentsEqual(assignedUser.department, user.department)) {
          hasAccess = true;
        }
      }
    }

    if (!hasAccess) {
      return res.status(403).json({ success: false, message: 'Forbidden. You do not have permission to comment on this task.' });
    }

    if (!task.comments) {
      task.comments = [];
    }

    // Strict 2MB size limit check for chat attachments
    for (const file of files) {
      if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
        return res.status(400).json({
          success: false,
          message: `File "${file.originalname}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_UPLOAD_FILE_SIZE_MB}MB limit. Please upload files ${MAX_UPLOAD_FILE_SIZE_MB}MB or smaller.`,
        });
      }
    }

    // Process file attachments via GridFSBucket
    const attachmentIds: mongoose.Types.ObjectId[] = [];
    if (files.length > 0) {
      const db = mongoose.connection.db;
      if (db) {
        const bucket = new mongoose.mongo.GridFSBucket(db, {
          bucketName: 'attachments'
        });

        for (const file of files) {
          await new Promise<void>((resolve, reject) => {
            const uploadStream = bucket.openUploadStream(file.originalname, {
              contentType: file.mimetype
            });
            uploadStream.end(file.buffer);
            uploadStream.on('finish', () => {
              attachmentIds.push(uploadStream.id as mongoose.Types.ObjectId);
              resolve();
            });
            uploadStream.on('error', reject);
          });
        }
      }
    }

    // Determine chat channel for 3-tier hierarchy:
    // A 3-tier task has a distinct assignedTo (Dept Admin) and delegatedTo (Staff)
    // OR a shared task with coAssignees where assignedTo is Dept Admin
    const isThreeTier = Boolean(
      task.delegatedTo && 
      task.assignedTo && 
      task.delegatedTo.toString() !== task.assignedTo.toString()
    );

    let commentChannel: 'super_admin' | 'staff' | 'general' = 'general';
    if (isThreeTier) {
      if (user.role === 'super_admin') {
        commentChannel = 'super_admin';
      } else if (user.role === 'staff') {
        commentChannel = 'staff';
      } else if (user.role === 'department_admin') {
        // Dept Admin chooses which tab/recipient they are messaging
        commentChannel = channel === 'super_admin' ? 'super_admin' : 'staff';
      }
    }

    const newComment = {
      sender: user._id,
      message: messageText,
      channel: commentChannel,
      attachments: attachmentIds,
      readBy: [user._id],
      createdAt: new Date()
    };

    task.comments.push(newComment as any);
    await task.save();

    // Populate the task comments with sender info
    const updatedTask = await Task.findById(id)
      .populate('comments.sender', 'name role department universityId employeeId email');

    let returnComments = updatedTask?.comments || [];
    if (isThreeTier) {
      if (user.role === 'super_admin') {
        returnComments = returnComments.filter((c: any) => c.channel !== 'staff');
      } else if (user.role === 'staff') {
        returnComments = returnComments.filter((c: any) => c.channel !== 'super_admin');
      }
    }

    // Notify other chat participants
    const chatNotifyTargets = new Set<string>();
    if (isThreeTier) {
      if (commentChannel === 'super_admin') {
        // Notify super admin or dept admin (the other party)
        if (user.role === 'super_admin' && task.assignedTo) chatNotifyTargets.add(task.assignedTo.toString());
        if (user.role === 'department_admin' && task.createdBy) chatNotifyTargets.add(task.createdBy.toString());
      } else if (commentChannel === 'staff') {
        if (task.assignedTo) chatNotifyTargets.add(task.assignedTo.toString());
        if (task.delegatedTo) chatNotifyTargets.add(task.delegatedTo.toString());
        if (Array.isArray(task.coAssignees)) {
          task.coAssignees.forEach((ca: any) => chatNotifyTargets.add((ca._id || ca).toString()));
        }
      }
    } else {
      // 2-tier: notify all other participants
      if (task.createdBy) chatNotifyTargets.add(task.createdBy.toString());
      if (task.assignedTo) chatNotifyTargets.add(task.assignedTo.toString());
      if (task.delegatedTo) chatNotifyTargets.add(task.delegatedTo.toString());
      if (Array.isArray(task.coAssignees)) {
        task.coAssignees.forEach((ca: any) => chatNotifyTargets.add((ca._id || ca).toString()));
      }
    }
    chatNotifyTargets.delete(user._id.toString());

    const fileCount = files.length;
    const notifSnippet = fileCount > 0 
      ? (messageText ? `${messageText} (📎 ${fileCount} file${fileCount > 1 ? 's' : ''})` : `📎 Sent ${fileCount} attachment${fileCount > 1 ? 's' : ''}`)
      : messageText;

    for (const recipientId of chatNotifyTargets) {
      createNotification(
        recipientId,
        'new_chat_message',
        'New Chat Message',
        `${user.name || 'Someone'}: "${notifSnippet.slice(0, 80)}" on Task #${task.taskId || ''} "${task.title}".`,
        task._id,
        user._id
      );
    }

    const enrichedComments = await enrichCommentsWithAttachments(returnComments);

    return res.status(201).json({
      success: true,
      data: enrichedComments,
      message: 'Comment posted successfully.'
    });
  } catch (error: any) {
    console.error('Error adding task comment:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server error.' });
  }
};

// GET /api/tasks/:id/comments
// Fetch all comments for a task
export const getTaskComments = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const user = req.user;

    const task = await Task.findById(id)
      .populate('comments.sender', 'name role department universityId employeeId email');

    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    const isThreeTier = Boolean(
      task.delegatedTo && 
      task.assignedTo && 
      task.delegatedTo.toString() !== task.assignedTo.toString()
    );

    // Filter comments visible to this user
    let visibleComments = task.comments || [];
    if (isThreeTier) {
      if (user.role === 'super_admin') {
        visibleComments = visibleComments.filter((c: any) => c.channel !== 'staff');
      } else if (user.role === 'staff') {
        visibleComments = visibleComments.filter((c: any) => c.channel !== 'super_admin');
      }
    }

    // Mark visible unread comments as read for current user
    let hasUnread = false;
    const now = new Date();
    if (visibleComments.length > 0) {
      visibleComments.forEach((c: any) => {
        const isNotSender = c.sender ? (c.sender._id || c.sender).toString() !== user._id.toString() : true;
        if (isNotSender) {
          if (!c.readBy || !c.readBy.some((uid: any) => (uid?._id || uid).toString() === user._id.toString())) {
            if (!c.readBy) c.readBy = [];
            c.readBy.push(user._id);
            c.readAt = now;
            hasUnread = true;
          }
        }
      });
      if (hasUnread) {
        await task.save();
      }
    }

    const enrichedComments = await enrichCommentsWithAttachments(visibleComments);

    return res.status(200).json({
      success: true,
      data: enrichedComments
    });
  } catch (error: any) {
    console.error('Error fetching task comments:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server error.' });
  }
};

// PATCH /api/tasks/:id/comments/read
// Mark comments as read (optionally for a specific channel)
export const markCommentsAsRead = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const channel = req.body.channel || req.query.channel;
    const user = req.user;
    const now = new Date();

    const task = await Task.findById(id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    if (task.comments && task.comments.length > 0) {
      task.comments.forEach((c: any) => {
        // If channel specified, only mark that channel
        if (channel && c.channel && c.channel !== channel) return;
        if (user.role === 'super_admin' && c.channel === 'staff') return;
        if (user.role === 'staff' && c.channel === 'super_admin') return;

        const isNotSender = c.sender ? (c.sender._id || c.sender).toString() !== user._id.toString() : true;
        if (isNotSender) {
          if (!c.readBy) c.readBy = [];
          if (!c.readBy.some((uid: any) => (uid?._id || uid).toString() === user._id.toString())) {
            c.readBy.push(user._id);
            c.readAt = now;
          }
        }
      });
      await task.save();
    }

    return res.status(200).json({ success: true, message: 'Comments marked as read.' });
  } catch (error: any) {
    console.error('Error marking comments as read:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server error.' });
  }
};

// DELETE /api/tasks/:id/comments/:commentId/attachments/:fileId
// Allows comment sender or super_admin to delete an attachment inside a comment (until approved/completed)
export const deleteTaskCommentAttachment = async (req: Request, res: Response) => {
  try {
    const { id, commentId, fileId } = req.params;
    const user = req.user;

    if (!user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    if (
      !mongoose.Types.ObjectId.isValid(id) ||
      !mongoose.Types.ObjectId.isValid(commentId) ||
      !mongoose.Types.ObjectId.isValid(fileId)
    ) {
      return res.status(400).json({ success: false, message: 'Invalid task, comment, or file ID format.' });
    }

    const task = await Task.findById(id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    if (task.status === 'approved' || task.status === 'completed') {
      return res.status(400).json({
        success: false,
        message: 'Comment attachments cannot be deleted once the task is completed or approved.'
      });
    }

    const commentsList = task.comments || [];
    const commentIndex = commentsList.findIndex(
      (c: any) => c._id && c._id.toString() === commentId
    );
    if (commentIndex === -1) {
      return res.status(404).json({ success: false, message: 'Comment not found.' });
    }

    const targetComment: any = commentsList[commentIndex];
    const senderIdStr = targetComment.sender ? (targetComment.sender._id || targetComment.sender).toString() : '';
    const isSender = senderIdStr === user._id.toString();
    const isSuperAdmin = user.role === 'super_admin';

    if (!isSender && !isSuperAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only the sender of this comment or a Super Admin can delete its attachment.'
      });
    }

    const fileIdStr = fileId.toString();
    const hasFile = (targetComment.attachments || []).some((att: any) => att.toString() === fileIdStr);
    if (!hasFile) {
      return res.status(404).json({ success: false, message: 'Attachment not found in this comment.' });
    }

    const db = mongoose.connection.db;
    if (db) {
      try {
        const bucket = new mongoose.mongo.GridFSBucket(db, {
          bucketName: 'attachments'
        });
        await bucket.delete(new mongoose.Types.ObjectId(fileId));
      } catch (gridFsErr: any) {
        console.warn('GridFS delete warning for comment attachment:', gridFsErr.message);
      }
    }

    targetComment.attachments = (targetComment.attachments || []).filter(
      (att: any) => att.toString() !== fileIdStr
    );

    if ((!targetComment.message || !String(targetComment.message).trim()) && targetComment.attachments.length === 0) {
      commentsList.splice(commentIndex, 1);
      task.comments = commentsList;
    }

    await task.save();

    const updatedTask = await Task.findById(id)
      .populate('comments.sender', 'name role department universityId employeeId email');

    const isThreeTier = Boolean(
      task.delegatedTo &&
      task.assignedTo &&
      task.delegatedTo.toString() !== task.assignedTo.toString()
    );

    let visibleComments = updatedTask?.comments || [];
    if (isThreeTier) {
      if (user.role === 'super_admin') {
        visibleComments = visibleComments.filter((c: any) => c.channel !== 'staff');
      } else if (user.role === 'staff') {
        visibleComments = visibleComments.filter((c: any) => c.channel !== 'super_admin');
      }
    }

    const enrichedComments = await enrichCommentsWithAttachments(visibleComments);

    return res.status(200).json({
      success: true,
      message: 'Comment attachment deleted successfully.',
      data: enrichedComments
    });
  } catch (error: any) {
    console.error('Error deleting comment attachment:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server error.' });
  }
};

// DELETE /api/tasks/:id
// Task creator or any Super Admin (Primary 10001 or Delegated 24051) can delete
export const deleteTask = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const user = req.user;

    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid task ID format.' });
    }

    const task = await Task.findById(id).populate('createdBy', '_id universityId role name email');
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    const isSuperAdmin = user.role === 'super_admin';
    const creatorId = (task.createdBy as any)?._id?.toString() || (task.createdBy as any)?.id?.toString() || task.createdBy?.toString();
    const isCreator = creatorId === user._id.toString() || (task.createdBy as any)?.universityId === user.universityId;
    const isUnassigned = !task.assignedTo && !task.delegatedTo && (!Array.isArray(task.coAssignees) || task.coAssignees.length === 0);
    const isCreatorDeptAdmin = Boolean(
      isUnassigned &&
      user.role === 'department_admin' &&
      user.department &&
      (task.creatorDepartment || task.department) &&
      areDepartmentsEqual(user.department, task.creatorDepartment || task.department)
    );

    if (!isSuperAdmin && !isCreator && !isCreatorDeptAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. You do not have permission to delete this task. Only the task creator or a Super Administrator can delete tasks.'
      });
    }

    // Recursively delete all descendant subtasks (supports nested subtasks)
    const descendantIds: mongoose.Types.ObjectId[] = [];
    const visited = new Set<string>([task._id.toString()]);
    let frontier: mongoose.Types.ObjectId[] = [task._id as mongoose.Types.ObjectId];
    while (frontier.length > 0) {
      const children = await Task.find({ parentTaskId: { $in: frontier } }).select('_id').lean();
      const nextFrontier: mongoose.Types.ObjectId[] = [];
      for (const child of children as any[]) {
        const cid = child._id.toString();
        if (!visited.has(cid)) {
          visited.add(cid);
          descendantIds.push(child._id);
          nextFrontier.push(child._id);
        }
      }
      frontier = nextFrontier;
    }
    if (descendantIds.length > 0) {
      await Task.deleteMany({ _id: { $in: descendantIds } });
    }

    // Delete the task itself
    await Task.findByIdAndDelete(id);

    return res.status(200).json({
      success: true,
      message: 'Task deleted successfully.'
    });
  } catch (error: any) {
    console.error('Error deleting task:', error);
    return res.status(500).json({
      success: false,
      message: 'Internal server error while deleting task.',
      error: error.message
    });
  }
};
 
// POST /api/tasks/:id/attachments
// Allows assignee/staff/admin to upload deliverables/files (<=2MB, any format)
export const uploadTaskAttachments = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const user = req.user;

    if (!user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid task ID format.' });
    }

    const task = await Task.findById(id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    // Only allow uploading deliverables if task is in_progress, pending, or rejected
    if (!['pending', 'in_progress', 'rejected'].includes(task.status)) {
      return res.status(400).json({
        success: false,
        message: 'Deliverable files can only be uploaded while the task is In Progress or Pending.'
      });
    }

    // Permission check: Performer of the task or admin
    const userIdStr = user._id.toString();
    const isSuperAdmin = user.role === 'super_admin';
    const isDeptAdmin = user.role === 'department_admin';
    const isAssigned = task.assignedTo && task.assignedTo.toString() === userIdStr;
    const isDelegated = task.delegatedTo && task.delegatedTo.toString() === userIdStr;
    const isCoAssignee = Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === userIdStr);
    const isPerformer = Boolean(isDelegated || isAssigned || isCoAssignee);

    if (!isPerformer && !isSuperAdmin && !isDeptAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only the assigned staff member can upload deliverables for this task.'
      });
    }

    const files = (req.files as Express.Multer.File[]) || [];
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: 'Please select at least one file to upload.' });
    }

    // Strict 2MB size limit check for each file
    for (const file of files) {
      if (file.size > MAX_UPLOAD_FILE_SIZE_BYTES) {
        return res.status(400).json({
          success: false,
          message: `File "${file.originalname}" (${(file.size / (1024 * 1024)).toFixed(2)} MB) exceeds the ${MAX_UPLOAD_FILE_SIZE_MB}MB limit. Please upload files ${MAX_UPLOAD_FILE_SIZE_MB}MB or smaller.`
        });
      }
    }

    // Upload files to GridFS
    const attachmentIds: mongoose.Types.ObjectId[] = [];
    const db = mongoose.connection.db;
    if (db) {
      const bucket = new mongoose.mongo.GridFSBucket(db, {
        bucketName: 'attachments'
      });

      for (const file of files) {
        await new Promise<void>((resolve, reject) => {
          const uploadStream = bucket.openUploadStream(file.originalname, {
            contentType: file.mimetype
          });
          uploadStream.end(file.buffer);
          uploadStream.on('finish', () => {
            attachmentIds.push(uploadStream.id as mongoose.Types.ObjectId);
            resolve();
          });
          uploadStream.on('error', reject);
        });
      }
    }

    // Append to completionAttachments so they are visible under submitted documents/deliverables
    task.completionAttachments = [...(task.completionAttachments || []), ...attachmentIds];
    await task.save();

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name email role universityId department')
      .populate('assignedTo', 'name email role universityId department')
      .populate('delegatedTo', 'name email role universityId department')
      .populate('coAssignees', 'name email role universityId department')
      .populate('reviewRequestedBy', 'name email role universityId department')
      .populate('comments.sender', 'name role department universityId employeeId email');

    return res.status(200).json({
      success: true,
      message: `${files.length} file${files.length > 1 ? 's' : ''} uploaded successfully.`,
      data: { task: populatedTask }
    });
  } catch (error: any) {
    console.error('Error uploading task attachments:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to upload attachments.',
      error: error.message
    });
  }
};

// DELETE /api/tasks/:id/attachments/:fileId
// Allows assignee/staff/creator/admin to remove a previously uploaded deliverable/work file
// Allowed ONLY when task is 'in_progress', 'pending', or 'rejected'
export const deleteTaskAttachment = async (req: Request, res: Response) => {
  try {
    const { id, fileId } = req.params;
    const user = req.user;

    if (!user) {
      return res.status(401).json({ success: false, message: 'Authentication required' });
    }

    if (!mongoose.Types.ObjectId.isValid(id) || !mongoose.Types.ObjectId.isValid(fileId)) {
      return res.status(400).json({ success: false, message: 'Invalid task or file ID format.' });
    }

    const task = await Task.findById(id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    // Check status: Only allow deletion when task is in_progress, pending, or rejected
    if (!['pending', 'in_progress', 'rejected'].includes(task.status)) {
      return res.status(400).json({
        success: false,
        message: 'Deliverable files can only be removed while the task is In Progress or Pending.'
      });
    }

    // Permission check: Performer of the task or admin
    const userIdStr = user._id.toString();
    const isSuperAdmin = user.role === 'super_admin';
    const isDeptAdmin = user.role === 'department_admin';
    const isAssigned = task.assignedTo && task.assignedTo.toString() === userIdStr;
    const isDelegated = task.delegatedTo && task.delegatedTo.toString() === userIdStr;
    const isCoAssignee = Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === userIdStr);
    const isPerformer = Boolean(isDelegated || isAssigned || isCoAssignee);

    if (!isPerformer && !isSuperAdmin && !isDeptAdmin) {
      return res.status(403).json({
        success: false,
        message: 'Only the assigned staff member can delete deliverables from this task.'
      });
    }

    // Check if file is in completionAttachments
    const fileObjectIdStr = fileId.toString();
    const hasFile = (task.completionAttachments || []).some(att => att.toString() === fileObjectIdStr);
    if (!hasFile) {
      return res.status(404).json({
        success: false,
        message: 'Deliverable file not found on this task.'
      });
    }

    // Delete file from GridFS to free storage
    const db = mongoose.connection.db;
    if (db) {
      try {
        const bucket = new mongoose.mongo.GridFSBucket(db, {
          bucketName: 'attachments'
        });
        await bucket.delete(new mongoose.Types.ObjectId(fileId));
      } catch (gridFsErr: any) {
        console.warn('GridFS delete warning (file might already be deleted):', gridFsErr.message);
      }
    }

    // Remove from task completionAttachments
    task.completionAttachments = (task.completionAttachments || []).filter(
      att => att.toString() !== fileObjectIdStr
    );
    await task.save();

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name email role universityId department')
      .populate('assignedTo', 'name email role universityId department')
      .populate('delegatedTo', 'name email role universityId department')
      .populate('coAssignees', 'name email role universityId department')
      .populate('reviewRequestedBy', 'name email role universityId department')
      .populate('comments.sender', 'name role department universityId employeeId email');

    return res.status(200).json({
      success: true,
      message: 'Deliverable file deleted successfully.',
      data: { task: populatedTask }
    });
  } catch (error: any) {
    console.error('Error deleting task attachment:', error);
    return res.status(500).json({
      success: false,
      message: 'Failed to delete attachment.',
      error: error.message
    });
  }
};

// POST /api/tasks/:id/request-extension
export const requestDeadlineExtension = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    const { requestedDeadline, reason } = req.body;

    if (!requestedDeadline || !reason || !reason.trim()) {
      return res.status(400).json({
        success: false,
        message: 'Requested deadline date and a valid reason are required.'
      });
    }

    const task = await Task.findById(req.params.id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    // Assignee check
    const isPerformer =
      (task.assignedTo && task.assignedTo.toString() === user._id.toString()) ||
      (task.delegatedTo && task.delegatedTo.toString() === user._id.toString()) ||
      (Array.isArray(task.coAssignees) && task.coAssignees.some((ca: any) => (ca._id?.toString() || ca.toString()) === user._id.toString()));

    if (!isPerformer) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Only assigned members can request a deadline extension.'
      });
    }

    if (task.status === 'completed' || task.status === 'approved' || task.status === 'on_hold') {
      return res.status(400).json({
        success: false,
        message: task.status === 'on_hold'
          ? 'Deadline extension cannot be requested while the task is On Hold.'
          : 'Deadline extension cannot be requested for a completed or approved task.'
      });
    }

    const newDate = new Date(requestedDeadline);
    if (isNaN(newDate.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid requested deadline date.' });
    }

    const currentDeadlineTime = new Date(task.deadline).getTime();
    if (newDate.getTime() <= currentDeadlineTime) {
      return res.status(400).json({
        success: false,
        message: 'The requested deadline must be strictly after the current deadline.'
      });
    }

    // Check if there is already a pending or endorsed extension request
    if (task.extensionRequest && (task.extensionRequest.status === 'pending' || task.extensionRequest.status === 'endorsed')) {
      return res.status(400).json({
        success: false,
        message: 'There is already an active deadline extension request pending review.'
      });
    }

    // Determine initial stage
    const { creatorDept, isCreatorSuperAdmin, isCrossDeptCreator } = await getTaskCreatorContext(task);

    let stage: 'department_admin' | 'super_admin' = 'department_admin';
    let targetReviewerId: mongoose.Types.ObjectId | null = null;

    if (isCreatorSuperAdmin) {
      // If user requesting is Dept Admin, it goes directly to Super Admin
      if (user.role === 'department_admin') {
        stage = 'super_admin';
        targetReviewerId = task.createdBy;
      } else {
        // Staff requesting on a Super Admin task
        if (task.delegatedTo && task.delegatedTo.toString() === user._id.toString() && task.assignedTo) {
          // Delegated by Dept Admin: current Dept Admin must endorse first
          stage = 'department_admin';
          targetReviewerId = await resolveCurrentDeptAdminReviewerId(task, task.assignedTo);
        } else {
          // Directly assigned to staff by Super Admin without delegation:
          // Escalates directly to Super Admin!
          stage = 'super_admin';
          targetReviewerId = task.createdBy;
        }
      }
    } else if (isCrossDeptCreator) {
      // Cross-dept task created by a dept's current or former admin
      if (user.role !== 'department_admin' && task.delegatedTo && task.delegatedTo.toString() === user._id.toString() && task.assignedTo) {
        // Delegated staff requests extension -> target Dept Admin endorses first
        stage = 'department_admin';
        targetReviewerId = await resolveCurrentDeptAdminReviewerId(task, task.assignedTo);
      } else {
        // Direct cross-dept task or Dept Admin requesting -> straight to creating dept's current admin
        stage = 'department_admin';
        targetReviewerId = await resolveCreatorDeptAdminReviewerId(creatorDept, task.createdBy);
      }
    } else {
      // Task created by Department Admin (internal dept task) -> notify current Dept Admin
      stage = 'department_admin';
      targetReviewerId = await resolveCurrentDeptAdminReviewerId(task, task.createdBy);
    }

    task.extensionRequest = {
      requestedBy: user._id,
      currentDeadline: task.deadline,
      requestedDeadline: newDate,
      reason: reason.trim(),
      stage,
      status: 'pending',
      deptAdminRemarks: null,
      deptAdminActionBy: null,
      deptAdminActionAt: null,
      decidedBy: null,
      decidedAt: null,
      decisionReason: null,
      createdAt: new Date()
    };

    const pad = (n: number) => String(n).padStart(2, '0');
    const fmtDate = `${pad(newDate.getDate())}/${pad(newDate.getMonth() + 1)}/${newDate.getFullYear()}, ${pad(newDate.getHours())}:${pad(newDate.getMinutes())}`;

    task.comments = task.comments || [];
    task.comments.push({
      sender: user._id,
      message: `⏱️ [Deadline Extension Requested] Requested new deadline: ${fmtDate}. Reason: "${reason.trim()}"`,
      channel: 'general',
      attachments: [],
      readBy: [user._id],
      readAt: null,
      createdAt: new Date()
    });

    await task.save();

    // Send notification to target reviewer
    if (targetReviewerId && targetReviewerId.toString() !== user._id.toString()) {
      createNotification(
        targetReviewerId,
        'deadline_extension_requested',
        'Deadline Extension Requested',
        `${user.name} requested a deadline extension to ${fmtDate} for Task #${task.taskId || ''} "${task.title}".`,
        task._id,
        user._id
      );
    }

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name email role universityId department')
      .populate('assignedTo', 'name email role universityId department')
      .populate('delegatedTo', 'name email role universityId department')
      .populate('coAssignees', 'name email role universityId department')
      .populate('extensionRequest.requestedBy', 'name email role universityId department')
      .populate('extensionRequest.deptAdminActionBy', 'name email role universityId department')
      .populate('extensionRequest.decidedBy', 'name email role universityId department')
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .populate('comments.sender', 'name role department universityId employeeId email');

    return res.status(200).json({
      success: true,
      message: 'Deadline extension requested successfully.',
      data: { task: populatedTask }
    });
  } catch (error: any) {
    console.error('Error requesting deadline extension:', error);
    return res.status(500).json({ success: false, message: 'Server Error', error: error.message });
  }
};

// PATCH /api/tasks/:id/review-extension
export const reviewDeadlineExtension = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    const { action, remarks, approvedDeadline } = req.body;

    if (!['endorse', 'approve', 'reject'].includes(action)) {
      return res.status(400).json({ success: false, message: 'Invalid action. Must be endorse, approve, or reject.' });
    }

    const task = await Task.findById(req.params.id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    if (!task.extensionRequest || (task.extensionRequest.status !== 'pending' && task.extensionRequest.status !== 'endorsed')) {
      return res.status(400).json({ success: false, message: 'No active extension request found on this task.' });
    }

    const { creatorDept, isCreatorSuperAdmin, isCrossDeptCreator } = await getTaskCreatorContext(task);

    const pad = (n: number) => String(n).padStart(2, '0');
    const formatDt = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;

    task.comments = task.comments || [];
    task.deadlineHistory = task.deadlineHistory || [];

    // Review by Department Admin
    if (user.role === 'department_admin') {
      if (task.extensionRequest.stage !== 'department_admin') {
        return res.status(403).json({ success: false, message: 'This extension request is not awaiting Department Admin review.' });
      }

      // Check jurisdiction:
      // A Department Admin can only review/endorse if they created the task, lead the creating department,
      // were assigned/delegated the task, or the staff belongs to their roster or department.
      const userIdStr = user._id.toString();
      const isCreator = task.createdBy && task.createdBy.toString() === userIdStr;
      const isCreatorDeptAdmin = isCurrentDeptAdminForCreatorDept(user, task, creatorDept);
      const isCreatorOwner = Boolean(isCreator || isCreatorDeptAdmin);
      const isAssigned = task.assignedTo && task.assignedTo.toString() === userIdStr;
      if (isCrossDeptCreator && !isCreatorOwner && !task.delegatedTo) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden. Only the creating department admin or Super Admin can review extension requests for this cross-department task.'
        });
      }
      let isAuthorizedDeptAdmin = isCreatorOwner || isAssigned;

      if (!isAuthorizedDeptAdmin) {
        const myStaffAssignments = await StaffAssignment.find({ adminId: user._id, isActive: true });
        const myStaffIds = myStaffAssignments.map((a: any) => a.staffId.toString());
        const reqByStr = task.extensionRequest.requestedBy ? task.extensionRequest.requestedBy.toString() : '';
        const assignedToStr = task.assignedTo ? task.assignedTo.toString() : '';
        const delegatedToStr = task.delegatedTo ? task.delegatedTo.toString() : '';

        if (
          (reqByStr && myStaffIds.includes(reqByStr)) ||
          (assignedToStr && myStaffIds.includes(assignedToStr)) ||
          (delegatedToStr && myStaffIds.includes(delegatedToStr))
        ) {
          isAuthorizedDeptAdmin = true;
        }
      }

      if (!isAuthorizedDeptAdmin && user.department) {
        if (task.department && areDepartmentsEqual(task.department, user.department)) {
          isAuthorizedDeptAdmin = true;
        } else {
          const reqUser = task.extensionRequest.requestedBy 
            ? await User.findById(task.extensionRequest.requestedBy) 
            : null;
          if (reqUser && reqUser.department && areDepartmentsEqual(reqUser.department, user.department)) {
            isAuthorizedDeptAdmin = true;
          }
        }
      }

      if (!isAuthorizedDeptAdmin) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden. You are not authorized to review extension requests for staff outside your department.'
        });
      }

      if (action === 'reject') {
        if (!remarks || !remarks.trim()) {
          return res.status(400).json({ success: false, message: 'Remarks / Reason is required when rejecting an extension request.' });
        }
        task.extensionRequest.status = 'rejected';
        task.extensionRequest.decisionReason = remarks.trim();
        task.extensionRequest.decidedBy = user._id;
        task.extensionRequest.decidedAt = new Date();
        task.extensionRequest.stage = 'none';

        task.comments.push({
          sender: user._id,
          message: `❌ [Extension Rejected] Department Admin (${user.name}) rejected the deadline extension request. Reason: "${remarks.trim()}"`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date()
        });

        await task.save();

        if (task.extensionRequest.requestedBy) {
          createNotification(
            task.extensionRequest.requestedBy,
            'deadline_extension_rejected',
            'Deadline Extension Rejected',
            `Your deadline extension request for Task #${task.taskId || ''} was rejected by Department Admin: "${remarks.trim()}".`,
            task._id,
            user._id
          );
        }

      } else {
        // action === 'endorse' OR 'approve'
        if (isCreatorSuperAdmin || (isCrossDeptCreator && !isCreatorOwner)) {
          // Tasks originating from Super Admin or another Dept Admin (cross-dept creator): endorse & forward
          const targetLabel = isCreatorSuperAdmin ? 'Super Admin' : 'Creating Department Admin';
          const forwardTargetId = isCreatorSuperAdmin
            ? task.createdBy
            : await resolveCreatorDeptAdminReviewerId(creatorDept, task.createdBy);
          task.extensionRequest.stage = isCreatorSuperAdmin ? 'super_admin' : 'department_admin';
          task.extensionRequest.status = 'endorsed';
          task.extensionRequest.deptAdminRemarks = remarks ? remarks.trim() : 'Endorsed by Department Admin';
          task.extensionRequest.deptAdminActionBy = user._id;
          task.extensionRequest.deptAdminActionAt = new Date();

          task.comments.push({
            sender: user._id,
            message: `✅ [Extension Endorsed by Dept Admin] Forwarded to ${targetLabel}. Remarks: "${remarks ? remarks.trim() : 'Endorsed and recommended for extension.'}"`,
            channel: 'general',
            attachments: [],
            readBy: [user._id],
            readAt: null,
            createdAt: new Date()
          });

          await task.save();

          // Notify Super Admin or Creating Dept's current Admin
          if (forwardTargetId) {
            createNotification(
              forwardTargetId,
              'deadline_extension_endorsed',
              'Extension Request Endorsed',
              `${user.name} endorsed the deadline extension request for Task #${task.taskId || ''} "${task.title}".`,
              task._id,
              user._id
            );
          }
          // Task created by Department Admin -> Dept Admin has final authority to approve!
          const newDeadline = approvedDeadline ? new Date(approvedDeadline) : new Date(task.extensionRequest.requestedDeadline);
          if (isNaN(newDeadline.getTime())) {
            return res.status(400).json({ success: false, message: 'Invalid approved deadline date.' });
          }

          const oldDeadline = task.deadline;
          task.deadlineHistory.push({
            oldDeadline,
            newDeadline,
            changedBy: user._id,
            changedAt: new Date(),
            reason: task.extensionRequest.reason || 'Approved extension request',
            type: 'requested'
          });

          task.deadline = newDeadline;
        if (newDeadline.getTime() > Date.now()) {
          task.dueSoonReminderSent = false;
          task.dueSoonReminderSentAt = null;
          task.lastOverdueReminderSentAt = null;
        }
          task.extensionRequest.status = 'approved';
          task.extensionRequest.decidedBy = user._id;
          task.extensionRequest.decidedAt = new Date();
          task.extensionRequest.stage = 'none';

          task.comments.push({
            sender: user._id,
            message: `🎉 [Deadline Extended] Department Admin (${user.name}) approved deadline extension to ${formatDt(newDeadline)}.${remarks ? ` Note: "${remarks.trim()}"` : ''}`,
            channel: 'general',
            attachments: [],
            readBy: [user._id],
            readAt: null,
            createdAt: new Date()
          });

          await task.save();

          // Notify requester
          if (task.extensionRequest.requestedBy) {
            createNotification(
              task.extensionRequest.requestedBy,
              'deadline_extension_approved',
              'Deadline Extension Approved',
              `Your deadline extension for Task #${task.taskId || ''} was approved by Department Admin. New deadline: ${formatDt(newDeadline)}.`,
              task._id,
              user._id
            );
          }
        }
      }
    } 
    // Review by Super Admin
    else if (user.role === 'super_admin') {
      if (action === 'reject') {
        if (!remarks || !remarks.trim()) {
          return res.status(400).json({ success: false, message: 'Remarks / Reason is required when rejecting an extension request.' });
        }
        task.extensionRequest.status = 'rejected';
        task.extensionRequest.decisionReason = remarks.trim();
        task.extensionRequest.decidedBy = user._id;
        task.extensionRequest.decidedAt = new Date();
        task.extensionRequest.stage = 'none';

        task.comments.push({
          sender: user._id,
          message: `❌ [Extension Rejected] Super Admin rejected the deadline extension request. Reason: "${remarks.trim()}"`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date()
        });

        await task.save();

        // Notify requester and dept admin
        const notifyTargets = new Set<string>();
        if (task.extensionRequest.requestedBy) notifyTargets.add(task.extensionRequest.requestedBy.toString());
        if (task.extensionRequest.deptAdminActionBy) notifyTargets.add(task.extensionRequest.deptAdminActionBy.toString());
        notifyTargets.delete(user._id.toString());

        for (const targetId of notifyTargets) {
          createNotification(
            targetId,
            'deadline_extension_rejected',
            'Deadline Extension Rejected',
            `The deadline extension request for Task #${task.taskId || ''} was rejected by Super Admin: "${remarks.trim()}".`,
            task._id,
            user._id
          );
        }
      } else {
        // Super Admin approve (can be requested date or a custom approved date)
        const newDeadline = approvedDeadline ? new Date(approvedDeadline) : new Date(task.extensionRequest.requestedDeadline);
        if (isNaN(newDeadline.getTime())) {
          return res.status(400).json({ success: false, message: 'Invalid approved deadline date.' });
        }

        const oldDeadline = task.deadline;
        task.deadlineHistory.push({
          oldDeadline,
          newDeadline,
          changedBy: user._id,
          changedAt: new Date(),
          reason: task.extensionRequest.reason || 'Approved extension request',
          type: 'requested'
        });

        task.deadline = newDeadline;
        if (newDeadline.getTime() > Date.now()) {
          task.dueSoonReminderSent = false;
          task.dueSoonReminderSentAt = null;
          task.lastOverdueReminderSentAt = null;
        }
        task.extensionRequest.status = 'approved';
        task.extensionRequest.decidedBy = user._id;
        task.extensionRequest.decidedAt = new Date();
        task.extensionRequest.stage = 'none';

        task.comments.push({
          sender: user._id,
          message: `🎉 [Deadline Extended] Super Admin approved deadline extension to ${formatDt(newDeadline)}.${remarks ? ` Note: "${remarks.trim()}"` : ''}`,
          channel: 'general',
          attachments: [],
          readBy: [user._id],
          readAt: null,
          createdAt: new Date()
        });

        await task.save();

        const notifyTargets = new Set<string>();
        if (task.extensionRequest.requestedBy) notifyTargets.add(task.extensionRequest.requestedBy.toString());
        if (task.extensionRequest.deptAdminActionBy) notifyTargets.add(task.extensionRequest.deptAdminActionBy.toString());
        if (task.assignedTo) notifyTargets.add(task.assignedTo.toString());
        notifyTargets.delete(user._id.toString());

        for (const targetId of notifyTargets) {
          createNotification(
            targetId,
            'deadline_extension_approved',
            'Deadline Extension Approved',
            `The deadline extension for Task #${task.taskId || ''} was approved by Super Admin. New deadline: ${formatDt(newDeadline)}.`,
            task._id,
            user._id
          );
        }
      }
    } else {
      return res.status(403).json({ success: false, message: 'Forbidden. Only administrators can review extension requests.' });
    }

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name email role universityId department')
      .populate('assignedTo', 'name email role universityId department')
      .populate('delegatedTo', 'name email role universityId department')
      .populate('coAssignees', 'name email role universityId department')
      .populate('extensionRequest.requestedBy', 'name email role universityId department')
      .populate('extensionRequest.deptAdminActionBy', 'name email role universityId department')
      .populate('extensionRequest.decidedBy', 'name email role universityId department')
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .populate('comments.sender', 'name role department universityId employeeId email');

    return res.status(200).json({
      success: true,
      message: 'Extension review recorded successfully.',
      data: { task: populatedTask }
    });
  } catch (error: any) {
    console.error('Error reviewing deadline extension:', error);
    return res.status(500).json({ success: false, message: 'Server Error', error: error.message });
  }
};

// GET /api/tasks/deadline-requests
export const getDeadlineRequests = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    const { status, search, page = 1, limit = 20 } = req.query;

    if (!user || !['super_admin', 'department_admin'].includes(user.role)) {
      return res.status(403).json({ success: false, message: 'Forbidden. Admin access required.' });
    }

    const baseCondition: any = {
      extensionRequest: { $ne: null }
    };

    // Role-based filtering
    let roleOrCond: any[] | null = null;
    if (user.role === 'department_admin') {
      const myStaffAssignments = await StaffAssignment.find({ adminId: user._id, isActive: true });
      const myStaffIds = myStaffAssignments.map((a: any) => a.staffId);

      // Also include staff in the same department as this Dept Admin (normalized '&' vs 'and')
      const deptUsersAll = user.department
        ? await User.find({ role: 'staff', department: { $nin: [null, ''] } }).select('_id department').lean()
        : [];
      const deptStaffIds = (deptUsersAll as any[])
        .filter((u) => areDepartmentsEqual(u.department, user.department))
        .map((u) => u._id);
      const deptFilterCond = await getDepartmentFilterCondition(user.department);

      const allMyStaffIds = Array.from(new Set([
        ...myStaffIds.map((id: any) => id.toString()),
        ...deptStaffIds.map((id: any) => id.toString())
      ])).map((idStr: string) => new mongoose.Types.ObjectId(idStr));

      roleOrCond = [
        { createdBy: user._id },
        { assignedTo: user._id },
        { delegatedTo: user._id },
        { coAssignees: user._id },
        { assignedTo: { $in: allMyStaffIds } },
        { delegatedTo: { $in: allMyStaffIds } },
        { coAssignees: { $in: allMyStaffIds } },
        { 'extensionRequest.requestedBy': { $in: allMyStaffIds } },
        ...(deptFilterCond ? deptFilterCond.$or : [])
      ];
    }

    // Status filter
    const statusFilter = (status as string) || 'all';
    let statusCond: any = null;
    if (statusFilter === 'pending') {
      statusCond = { 'extensionRequest.status': { $in: ['pending', 'endorsed'] } };
    } else if (statusFilter === 'approved') {
      statusCond = { 'extensionRequest.status': 'approved' };
    } else if (statusFilter === 'rejected') {
      statusCond = { 'extensionRequest.status': 'rejected' };
    }

    // Search filter
    let searchCond: any = null;
    if (search && String(search).trim()) {
      const searchRegex = new RegExp(String(search).trim(), 'i');
      const matchingUsers = await User.find({ name: searchRegex }).select('_id');
      const matchingUserIds = matchingUsers.map((u: any) => u._id);

      searchCond = {
        $or: [
          { title: searchRegex },
          { taskId: searchRegex },
          { 'extensionRequest.reason': searchRegex },
          ...(matchingUserIds.length > 0
            ? [{ 'extensionRequest.requestedBy': { $in: matchingUserIds } }, { assignedTo: { $in: matchingUserIds } }]
            : [])
        ]
      };
    }

    // Compose query
    const andClauses: any[] = [baseCondition];
    if (roleOrCond) andClauses.push({ $or: roleOrCond });
    if (statusCond) andClauses.push(statusCond);
    if (searchCond) andClauses.push(searchCond);

    const query = andClauses.length === 1 ? baseCondition : { $and: andClauses };

    const pageNum = Math.max(1, parseInt(page as string) || 1);
    const limitNum = Math.max(1, parseInt(limit as string) || 20);

    const total = await Task.countDocuments(query);
    const tasks = await Task.find(query)
      .populate('createdBy', 'name role department email universityId')
      .populate('assignedTo', 'name role department email universityId')
      .populate('delegatedTo', 'name role department email universityId')
      .populate('coAssignees', 'name role department email universityId')
      .populate('extensionRequest.requestedBy', 'name role department email universityId')
      .populate('extensionRequest.deptAdminActionBy', 'name role department email universityId')
      .populate('extensionRequest.decidedBy', 'name role department email universityId')
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .sort({ 'extensionRequest.createdAt': -1, updatedAt: -1 })
      .skip((pageNum - 1) * limitNum)
      .limit(limitNum);

    // Compute status counts for tabs
    const countsBaseAnd: any[] = [baseCondition];
    if (roleOrCond) countsBaseAnd.push({ $or: roleOrCond });
    if (searchCond) countsBaseAnd.push(searchCond);
    const countsBaseQuery = countsBaseAnd.length === 1 ? baseCondition : { $and: countsBaseAnd };

    const [pendingCount, approvedCount, rejectedCount, totalCount] = await Promise.all([
      Task.countDocuments({
        $and: [...countsBaseAnd, { 'extensionRequest.status': { $in: ['pending', 'endorsed'] } }]
      }),
      Task.countDocuments({
        $and: [...countsBaseAnd, { 'extensionRequest.status': 'approved' }]
      }),
      Task.countDocuments({
        $and: [...countsBaseAnd, { 'extensionRequest.status': 'rejected' }]
      }),
      Task.countDocuments(countsBaseQuery)
    ]);

    return res.status(200).json({
      success: true,
      data: {
        tasks,
        total,
        page: pageNum,
        totalPages: Math.ceil(total / limitNum),
        counts: {
          pending: pendingCount,
          approved: approvedCount,
          rejected: rejectedCount,
          total: totalCount
        }
      }
    });
  } catch (error: any) {
    console.error('Error fetching deadline requests:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// PATCH /api/tasks/:id/extend-deadline
export const directExtendDeadline = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    const { newDeadline, reason } = req.body;

    if (!newDeadline) {
      return res.status(400).json({ success: false, message: 'New deadline date is required.' });
    }

    const parsedDeadline = new Date(newDeadline);
    if (isNaN(parsedDeadline.getTime())) {
      return res.status(400).json({ success: false, message: 'Invalid deadline date.' });
    }

    const task = await Task.findById(req.params.id);
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found' });
    }

    // Only Super Admin, the task's creator, or the current Dept Admin for an internal dept task can directly extend deadline
    const isSuperAdmin = user.role === 'super_admin';
    const isCreator = task.createdBy.toString() === user._id.toString();
    const canManageInternal = !isSuperAdmin && !isCreator && await isCurrentDeptAdminForInternalTask(user, task);

    if (!isSuperAdmin && !isCreator && !canManageInternal) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Only Super Admin or the Task Creator can directly extend the deadline.'
      });
    }

    const oldDeadline = task.deadline;
    task.deadlineHistory = task.deadlineHistory || [];
    task.deadlineHistory.push({
      oldDeadline,
      newDeadline: parsedDeadline,
      changedBy: user._id,
      changedAt: new Date(),
      reason: reason?.trim() || 'Direct administrative update',
      type: 'direct_admin'
    });

    task.deadline = parsedDeadline;
    if (parsedDeadline.getTime() > Date.now()) {
      task.dueSoonReminderSent = false;
      task.dueSoonReminderSentAt = null;
      task.lastOverdueReminderSentAt = null;
    }

    // If there was an active pending extension request, mark it resolved
    if (task.extensionRequest && (task.extensionRequest.status === 'pending' || task.extensionRequest.status === 'endorsed')) {
      task.extensionRequest.status = 'approved';
      task.extensionRequest.decidedBy = user._id;
      task.extensionRequest.decidedAt = new Date();
      task.extensionRequest.stage = 'none';
      if (reason && !task.extensionRequest.decisionReason) {
        task.extensionRequest.decisionReason = reason.trim();
      }
    }

    const pad = (n: number) => String(n).padStart(2, '0');
    const formatDt = (d: Date) => `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;

    task.comments = task.comments || [];
    task.comments.push({
      sender: user._id,
      message: `⏱️ [Deadline Extended] ${user.role === 'super_admin' ? 'Super Admin' : 'Admin'} (${user.name}) directly updated deadline from ${formatDt(oldDeadline)} to ${formatDt(parsedDeadline)}.${reason?.trim() ? ` Note: "${reason.trim()}"` : ''}`,
      channel: 'general',
      attachments: [],
      readBy: [user._id],
      readAt: null,
      createdAt: new Date()
    });

    await task.save();

    // Notify assignees
    const notifyIds = new Set<string>();
    if (task.assignedTo) notifyIds.add(task.assignedTo.toString());
    if (task.delegatedTo) notifyIds.add(task.delegatedTo.toString());
    if (Array.isArray(task.coAssignees)) {
      task.coAssignees.forEach((ca: any) => notifyIds.add((ca._id || ca).toString()));
    }
    notifyIds.delete(user._id.toString());

    for (const recId of notifyIds) {
      createNotification(
        recId,
        'deadline_extended',
        'Task Deadline Extended',
        `The deadline for Task #${task.taskId || ''} "${task.title}" has been updated to ${formatDt(parsedDeadline)} by ${user.name}.`,
        task._id,
        user._id
      );
    }

    const populatedTask = await Task.findById(task._id)
      .populate('createdBy', 'name email role universityId department')
      .populate('assignedTo', 'name email role universityId department')
      .populate('delegatedTo', 'name email role universityId department')
      .populate('coAssignees', 'name email role universityId department')
      .populate('extensionRequest.requestedBy', 'name email role universityId department')
      .populate('extensionRequest.deptAdminActionBy', 'name email role universityId department')
      .populate('extensionRequest.decidedBy', 'name email role universityId department')
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .populate('comments.sender', 'name role department universityId employeeId email');

    return res.status(200).json({
      success: true,
      message: 'Task deadline updated successfully.',
      data: { task: populatedTask }
    });
  } catch (error: any) {
    console.error('Error extending deadline directly:', error);
    return res.status(500).json({ success: false, message: 'Server Error', error: error.message });
  }
};

const collectTaskParticipantIds = (task: any, excludeUserId?: string): string[] => {
  const ids = new Set<string>();
  const addId = (val: any) => {
    const idStr = (val?._id || val)?.toString();
    if (idStr) ids.add(idStr);
  };
  addId(task.createdBy);
  addId(task.assignedTo);
  addId(task.delegatedTo);
  if (Array.isArray(task.coAssignees)) {
    task.coAssignees.forEach(addId);
  }
  if (excludeUserId) ids.delete(excludeUserId);
  return Array.from(ids);
};

// PATCH /api/tasks/:id/hold
export const holdTask = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { reason, holdSubtasks = true } = req.body || {};
    const user = req.user;

    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid task ID format.' });
    }

    const task = await Task.findById(id).populate('createdBy', '_id universityId role name');
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    const isSuperAdmin = user.role === 'super_admin';
    const creatorId = (task.createdBy as any)?._id?.toString() || task.createdBy?.toString();
    const isCreator =
      creatorId === user._id.toString() ||
      Boolean((task.createdBy as any)?.universityId && (task.createdBy as any).universityId === user.universityId);
    const canManageInternal = !isSuperAdmin && !isCreator && await isCurrentDeptAdminForInternalTask(user, task);

    if (!isSuperAdmin && !isCreator && !canManageInternal) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Only the task creator or a Super Administrator can place this task On Hold.'
      });
    }

    if (task.status === 'on_hold') {
      return res.status(400).json({ success: false, message: 'Task is already On Hold.' });
    }
    if (COMPLETED_TASK_STATUSES.includes(task.status)) {
      return res.status(400).json({ success: false, message: 'Completed or approved tasks cannot be put On Hold.' });
    }

    const now = new Date();
    const trimmedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;

    task.previousStatus = task.status as any;
    task.status = 'on_hold';
    task.pausedAt = now;
    task.pausedBy = user._id;
    task.pauseReason = trimmedReason;
    task.mailNotificationsPaused = true;

    task.comments = task.comments || [];
    task.comments.push({
      sender: user._id,
      message: `⏸️ [Task On Hold] ${user.role === 'super_admin' ? 'Super Admin' : 'Admin'} (${user.name}) placed this task On Hold. Automated reminder emails for this task are paused.${trimmedReason ? ` Reason: "${trimmedReason}"` : ''}`,
      channel: 'general',
      attachments: [],
      readBy: [user._id],
      readAt: null,
      createdAt: now
    });

    await task.save();

    // Optionally cascade hold to active subtasks (including nested subtasks) so automated mails pause across the full deck
    if (holdSubtasks) {
      const visitedHold = new Set<string>([task._id.toString()]);
      let holdFrontier: mongoose.Types.ObjectId[] = [task._id as mongoose.Types.ObjectId];
      while (holdFrontier.length > 0) {
        const childSubtasks = await Task.find({
          parentTaskId: { $in: holdFrontier },
          isSubtask: true
        });
        const nextFrontier: mongoose.Types.ObjectId[] = [];
        for (const st of childSubtasks) {
          const sid = st._id.toString();
          if (visitedHold.has(sid)) continue;
          visitedHold.add(sid);
          nextFrontier.push(st._id as mongoose.Types.ObjectId);
          if (!COMPLETED_TASK_STATUSES.includes(st.status) && st.status !== 'on_hold') {
            st.previousStatus = st.status as any;
            st.status = 'on_hold';
            st.pausedAt = now;
            st.pausedBy = user._id;
            st.pauseReason = trimmedReason;
            st.mailNotificationsPaused = true;
            await st.save();
          }
        }
        holdFrontier = nextFrontier;
      }
    }

    for (const recId of collectTaskParticipantIds(task, user._id.toString())) {
      createNotification(
        recId,
        'task_status_changed',
        'Task Placed On Hold',
        `Task #${task.taskId || ''} "${task.title}" was placed On Hold by ${user.name}.${trimmedReason ? ` Reason: ${trimmedReason}` : ''}`,
        task._id,
        user._id
      );
    }

    const populated = await populateTaskQuery(Task.findById(task._id))
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .populate('comments.sender', 'name role department universityId employeeId email');
    const [assembled] = populated ? await assembleSubtasksForTasks([populated]) : [null];

    return res.status(200).json({
      success: true,
      message: 'Task placed On Hold and automated reminder mails paused.',
      data: { task: assembled }
    });
  } catch (error: any) {
    console.error('Error putting task on hold:', error);
    return res.status(500).json({ success: false, message: 'Server Error', error: error.message });
  }
};

// PATCH /api/tasks/:id/resume
export const resumeTask = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { newDeadline, reason, resumeSubtasks = true } = req.body || {};
    const user = req.user;

    if (!user) {
      return res.status(401).json({ success: false, message: 'Unauthorized' });
    }
    if (!mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({ success: false, message: 'Invalid task ID format.' });
    }

    const task = await Task.findById(id).populate('createdBy', '_id universityId role name');
    if (!task) {
      return res.status(404).json({ success: false, message: 'Task not found.' });
    }

    const isSuperAdmin = user.role === 'super_admin';
    const creatorId = (task.createdBy as any)?._id?.toString() || task.createdBy?.toString();
    const isCreator =
      creatorId === user._id.toString() ||
      Boolean((task.createdBy as any)?.universityId && (task.createdBy as any).universityId === user.universityId);
    const canManageInternal = !isSuperAdmin && !isCreator && await isCurrentDeptAdminForInternalTask(user, task);

    if (!isSuperAdmin && !isCreator && !canManageInternal) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Only the task creator or a Super Administrator can resume this task.'
      });
    }

    if (task.status !== 'on_hold') {
      return res.status(400).json({ success: false, message: 'Task is not currently On Hold.' });
    }

    const now = new Date();
    const oldDeadline = new Date(task.deadline);
    let parsedNewDeadline = oldDeadline;
    let deadlineDeltaMs = 0;
    let deadlineUpdated = false;

    if (newDeadline) {
      const candidate = new Date(newDeadline);
      if (isNaN(candidate.getTime())) {
        return res.status(400).json({ success: false, message: 'Invalid deadline date provided.' });
      }
      if (candidate.getTime() !== oldDeadline.getTime()) {
        parsedNewDeadline = candidate;
        deadlineDeltaMs = parsedNewDeadline.getTime() - oldDeadline.getTime();
        deadlineUpdated = true;
      }
    }

    const restoredStatus =
      task.previousStatus && !COMPLETED_TASK_STATUSES.includes(task.previousStatus)
        ? task.previousStatus
        : 'pending';

    const trimmedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
    const pad = (n: number) => String(n).padStart(2, '0');
    const formatDt = (d: Date) =>
      `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}, ${pad(d.getHours())}:${pad(d.getMinutes())}`;

    if (deadlineUpdated) {
      task.deadlineHistory = task.deadlineHistory || [];
      task.deadlineHistory.push({
        oldDeadline,
        newDeadline: parsedNewDeadline,
        changedBy: user._id,
        changedAt: now,
        reason: trimmedReason || 'Deadline updated upon resuming from On Hold',
        type: 'direct_admin'
      });
      task.deadline = parsedNewDeadline;
      if (parsedNewDeadline.getTime() > now.getTime()) {
        task.dueSoonReminderSent = false;
        task.dueSoonReminderSentAt = null;
        task.lastOverdueReminderSentAt = null;
      }
    }

    task.status = restoredStatus;
    task.previousStatus = null;
    task.pausedAt = null;
    task.pausedBy = null;
    task.pauseReason = null;
    task.mailNotificationsPaused = false;

    const statusLabel = restoredStatus.replace(/_/g, ' ').toUpperCase();
    const deadlineNote = deadlineUpdated
      ? ` Deadline updated from ${formatDt(oldDeadline)} to ${formatDt(parsedNewDeadline)}.`
      : '';

    task.comments = task.comments || [];
    task.comments.push({
      sender: user._id,
      message: `▶️ [Task Resumed] ${user.role === 'super_admin' ? 'Super Admin' : 'Admin'} (${user.name}) resumed this task to ${statusLabel}.${deadlineNote} Automated reminder emails are active again.${trimmedReason ? ` Note: "${trimmedReason}"` : ''}`,
      channel: 'general',
      attachments: [],
      readBy: [user._id],
      readAt: null,
      createdAt: now
    });

    await task.save();

    if (resumeSubtasks) {
      const visitedResume = new Set<string>([task._id.toString()]);
      let resumeFrontier: mongoose.Types.ObjectId[] = [task._id as mongoose.Types.ObjectId];
      while (resumeFrontier.length > 0) {
        const childSubtasks = await Task.find({
          parentTaskId: { $in: resumeFrontier },
          isSubtask: true
        });
        const nextFrontier: mongoose.Types.ObjectId[] = [];
        for (const st of childSubtasks) {
          const sid = st._id.toString();
          if (visitedResume.has(sid)) continue;
          visitedResume.add(sid);
          nextFrontier.push(st._id as mongoose.Types.ObjectId);
          if (st.status !== 'on_hold') continue;
          const stRestored =
            st.previousStatus && !COMPLETED_TASK_STATUSES.includes(st.previousStatus)
              ? st.previousStatus
              : 'pending';
          if (deadlineDeltaMs !== 0 && st.deadline) {
            const stOld = new Date(st.deadline);
            const shifted = new Date(Math.min(parsedNewDeadline.getTime(), stOld.getTime() + deadlineDeltaMs));
            if (shifted.getTime() !== stOld.getTime()) {
              st.deadlineHistory = st.deadlineHistory || [];
              st.deadlineHistory.push({
                oldDeadline: stOld,
                newDeadline: shifted,
                changedBy: user._id,
                changedAt: now,
                reason: trimmedReason || 'Shifted proportionally on parent resume',
                type: 'direct_admin'
              });
              st.deadline = shifted;
              if (shifted.getTime() > now.getTime()) {
                st.dueSoonReminderSent = false;
                st.dueSoonReminderSentAt = null;
                st.lastOverdueReminderSentAt = null;
              }
            }
          }
          st.status = stRestored;
          st.previousStatus = null;
          st.pausedAt = null;
          st.pausedBy = null;
          st.pauseReason = null;
          st.mailNotificationsPaused = false;
          await st.save();
        }
        resumeFrontier = nextFrontier;
      }
    }

    for (const recId of collectTaskParticipantIds(task, user._id.toString())) {
      createNotification(
        recId,
        'task_status_changed',
        'Task Resumed',
        `Task #${task.taskId || ''} "${task.title}" has been resumed (${statusLabel}) by ${user.name}.${deadlineUpdated ? ` New deadline: ${formatDt(parsedNewDeadline)}.` : ''}`,
        task._id,
        user._id
      );
    }

    const populated = await populateTaskQuery(Task.findById(task._id))
      .populate('deadlineHistory.changedBy', 'name role department universityId email')
      .populate('comments.sender', 'name role department universityId employeeId email');
    const [assembled] = populated ? await assembleSubtasksForTasks([populated]) : [null];

    return res.status(200).json({
      success: true,
      message: 'Task resumed and automated reminder mails restored.',
      data: { task: assembled }
    });
  } catch (error: any) {
    console.error('Error resuming task:', error);
    return res.status(500).json({ success: false, message: 'Server Error', error: error.message });
  }
};

/**
 * Manually trigger task deadline checks (3-day reminders and daily overdue alerts)
 */
export const triggerDeadlineCheck = async (_req: any, res: Response) => {
  try {
    const { checkAndSendTaskDeadlines } = await import('../services/taskScheduler');
    const stats = await checkAndSendTaskDeadlines();
    return res.status(200).json({
      success: true,
      message: 'Task deadline check executed successfully',
      data: stats,
    });
  } catch (error: any) {
    console.error('Error triggering deadline check:', error);
    return res.status(500).json({
      success: false,
      message: error.message || 'Failed to trigger deadline check',
    });
  }
};



