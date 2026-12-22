import mongoose from 'mongoose';
import Department from '../models/Department';
import StaffAssignment from '../models/StaffAssignment';
import Task from '../models/Task';
import User, { IUser } from '../models/User';
import VerifiedUser from '../models/VerifiedUser';
import { createNotification } from '../controllers/notificationController';
import {
  areDepartmentsEqual,
  findMatchingDepartment,
  formatDepartmentDisplayName,
} from '../utils/normalization';

export const COMPLETED_TASK_STATUSES = ['completed', 'approved'];
export const ACTIVE_HANDOFF_STATUSES = [
  'pending',
  'in_progress',
  'submitted_for_review',
  'rejected',
  'on_hold',
];

export const resolveCanonicalDepartmentName = async (
  rawDept: string | null | undefined
): Promise<string | null> => {
  if (!rawDept || !rawDept.trim()) return null;
  const departments = await Department.find({}).select('name normalizedName code').lean();
  const matched = findMatchingDepartment(departments, rawDept);
  return matched ? matched.name : formatDepartmentDisplayName(rawDept);
};

export const findActiveDepartmentAdmin = async (
  departmentName: string | null | undefined
): Promise<IUser | null> => {
  if (!departmentName || !departmentName.trim()) return null;
  const activeAdmins = await User.find({
    role: 'department_admin',
    isActive: true,
    department: { $nin: [null, ''] },
  });
  return (
    activeAdmins.find((admin) => areDepartmentsEqual(admin.department, departmentName)) || null
  );
};

export const findExistingDeptAdminForReplacement = async (
  targetDept: string,
  excludeUserId: string | mongoose.Types.ObjectId
): Promise<IUser | null> => {
  const excludeIdStr = excludeUserId.toString();
  const deptAdmins = await User.find({
    role: 'department_admin',
    department: { $nin: [null, ''] },
  });
  return (
    deptAdmins.find(
      (u) =>
        u._id.toString() !== excludeIdStr &&
        areDepartmentsEqual(u.department, targetDept)
    ) || null
  );
};

const getIdStr = (val: any): string => {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val._id) return val._id.toString();
  return val.toString();
};

const loadTaskUserDeptMap = async (tasks: any[]) => {
  const userIds = new Set<string>();
  for (const t of tasks) {
    if (t.assignedTo) userIds.add(getIdStr(t.assignedTo));
    if (t.delegatedTo) userIds.add(getIdStr(t.delegatedTo));
    if (t.createdBy) userIds.add(getIdStr(t.createdBy));
    if (Array.isArray(t.coAssignees)) {
      t.coAssignees.forEach((ca: any) => {
        const id = getIdStr(ca);
        if (id) userIds.add(id);
      });
    }
  }
  const validIds = Array.from(userIds).filter((id) => mongoose.Types.ObjectId.isValid(id));
  const users = validIds.length
    ? await User.find({ _id: { $in: validIds } }).select('_id name role department').lean()
    : [];
  const map = new Map<string, { name: string; role: string; department: string | null }>();
  for (const u of users as any[]) {
    map.set(u._id.toString(), {
      name: u.name || '',
      role: u.role || 'staff',
      department: u.department || null,
    });
  }
  return map;
};

const doesTaskBelongToDepartment = (
  task: any,
  canonicalDept: string,
  oldAdminIdStr: string | null,
  userMap: Map<string, { name: string; role: string; department: string | null }>
): boolean => {
  if (task.creatorDepartment && task.creatorDepartment.trim() && areDepartmentsEqual(task.creatorDepartment, canonicalDept)) {
    return true;
  }
  if (task.department && task.department.trim()) {
    return areDepartmentsEqual(task.department, canonicalDept);
  }

  // Fallback for legacy tasks where Task.department hasn't been backfilled yet
  const delegatedId = getIdStr(task.delegatedTo);
  if (delegatedId) {
    const delegatedUser = userMap.get(delegatedId);
    if (delegatedUser?.department && delegatedUser.role !== 'super_admin') {
      return areDepartmentsEqual(delegatedUser.department, canonicalDept);
    }
  }

  const assignedId = getIdStr(task.assignedTo);
  if (assignedId && assignedId !== oldAdminIdStr) {
    const assignedUser = userMap.get(assignedId);
    if (assignedUser?.department && assignedUser.role !== 'super_admin') {
      return areDepartmentsEqual(assignedUser.department, canonicalDept);
    }
  }

  if (Array.isArray(task.coAssignees)) {
    const otherCoAssignee = task.coAssignees
      .map(getIdStr)
      .find((id: string) => id && id !== oldAdminIdStr);
    if (otherCoAssignee) {
      const caUser = userMap.get(otherCoAssignee);
      if (caUser?.department && caUser.role !== 'super_admin') {
        return areDepartmentsEqual(caUser.department, canonicalDept);
      }
    }
  }

  return Boolean(
    oldAdminIdStr &&
      (assignedId === oldAdminIdStr ||
        getIdStr(task.createdBy) === oldAdminIdStr ||
        getIdStr(task.currentReviewer) === oldAdminIdStr)
  );
};

export interface HandoffPreviewResult {
  department: string;
  existingAdmin: {
    id: string;
    name: string;
    universityId: string;
    department: string | null;
    baseDepartment: string | null;
    isCrossDeptBase: boolean;
  } | null;
  staffToTransferCount: number;
  activeAssignedCount: number;
  delegatedAssignedCount: number;
  directPendingSelfCount: number;
  pendingReviewsCount: number;
  historicalDeptTasksCount: number;
  orphanedReviewsCount: number;
}

export const getDepartmentAdminHandoffPreview = async (
  department: string,
  newAdminId?: string
): Promise<HandoffPreviewResult> => {
  const canonicalDept = (await resolveCanonicalDepartmentName(department)) || department.trim();
  const existingAdmin = await findExistingDeptAdminForReplacement(
    canonicalDept,
    newAdminId || new mongoose.Types.ObjectId()
  );

  const oldAdminIdStr = existingAdmin ? existingAdmin._id.toString() : null;

  let staffToTransferCount = 0;
  if (existingAdmin) {
    const staffFilter: any = { adminId: existingAdmin._id, isActive: true };
    if (newAdminId && mongoose.Types.ObjectId.isValid(newAdminId)) {
      staffFilter.staffId = { $ne: new mongoose.Types.ObjectId(newAdminId) };
    }
    staffToTransferCount = await StaffAssignment.countDocuments(staffFilter);
  }

  const candidateQueryOr: any[] = [];
  if (existingAdmin) {
    candidateQueryOr.push(
      { createdBy: existingAdmin._id },
      { assignedTo: existingAdmin._id },
      { coAssignees: existingAdmin._id },
      { currentReviewer: existingAdmin._id }
    );
  }
  const escapedDept = canonicalDept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  candidateQueryOr.push(
    { department: { $regex: new RegExp(`^${escapedDept}$`, 'i') } },
    { creatorDepartment: { $regex: new RegExp(`^${escapedDept}$`, 'i') } }
  );

  const allDeptTasksRaw = await Task.find({ $or: candidateQueryOr })
    .select(
      '_id status department creatorDepartment assignedTo delegatedTo coAssignees assignmentMode createdBy reviewStage currentReviewer'
    )
    .lean();

  const userMap = await loadTaskUserDeptMap(allDeptTasksRaw);
  const deptTasks = allDeptTasksRaw.filter((t) =>
    doesTaskBelongToDepartment(t, canonicalDept, oldAdminIdStr, userMap)
  );

  let activeAssignedCount = 0;
  let delegatedAssignedCount = 0;
  let directPendingSelfCount = 0;
  let pendingReviewsCount = 0;
  let historicalDeptTasksCount = 0;
  let orphanedReviewsCount = 0;

  for (const t of deptTasks as any[]) {
    const isCompleted = COMPLETED_TASK_STATUSES.includes(t.status);
    if (isCompleted) {
      historicalDeptTasksCount += 1;
      continue;
    }

    const assignedId = getIdStr(t.assignedTo);
    const delegatedId = getIdStr(t.delegatedTo);
    const reviewerId = getIdStr(t.currentReviewer);
    const inCoAssignees =
      Array.isArray(t.coAssignees) &&
      oldAdminIdStr !== null &&
      t.coAssignees.some((ca: any) => getIdStr(ca) === oldAdminIdStr);

    if (oldAdminIdStr && (assignedId === oldAdminIdStr || inCoAssignees)) {
      if (delegatedId && delegatedId !== oldAdminIdStr) {
        delegatedAssignedCount += 1;
        activeAssignedCount += 1;
      } else {
        directPendingSelfCount += 1;
        activeAssignedCount += 1;
      }
    }

    if (t.status === 'submitted_for_review' && t.reviewStage === 'department_admin') {
      if (oldAdminIdStr && reviewerId === oldAdminIdStr) {
        pendingReviewsCount += 1;
      } else if (newAdminId && reviewerId !== newAdminId) {
        const currentRevUser = userMap.get(reviewerId);
        if (
          !reviewerId ||
          !currentRevUser ||
          currentRevUser.role !== 'department_admin' ||
          !areDepartmentsEqual(currentRevUser.department, canonicalDept)
        ) {
          orphanedReviewsCount += 1;
        }
      }
    }
  }

  const isCrossDeptBase = Boolean(
    existingAdmin?.baseDepartment &&
      !areDepartmentsEqual(existingAdmin.baseDepartment, canonicalDept)
  );

  return {
    department: canonicalDept,
    existingAdmin: existingAdmin
      ? {
          id: existingAdmin._id.toString(),
          name: existingAdmin.name,
          universityId: existingAdmin.universityId,
          department: existingAdmin.department,
          baseDepartment: existingAdmin.baseDepartment || null,
          isCrossDeptBase,
        }
      : null,
    staffToTransferCount,
    activeAssignedCount,
    delegatedAssignedCount,
    directPendingSelfCount,
    pendingReviewsCount: pendingReviewsCount + orphanedReviewsCount,
    historicalDeptTasksCount,
    orphanedReviewsCount,
  };
};

export interface TransferHandoffOptions {
  oldAdmin: IUser | null;
  newAdmin: IUser;
  targetDepartment: string;
  actorId: mongoose.Types.ObjectId;
  transferDirectPending?: boolean;
}

export interface TransferHandoffSummary {
  canonicalDepartment: string;
  transferredStaffCount: number;
  transferredAssignedTasksCount: number;
  transferredReviewsCount: number;
  historicalTasksLinkedCount: number;
}

/**
 * Audit-safe handoff for department admin transitions:
 * - Preserves original `createdBy`, `ratedBy`, `ratedUser`, and completed/approved history.
 * - Transfers active staff roster assignments from oldAdmin to newAdmin.
 * - Stamps `department` on department tasks so the new admin sees all old cards (active + read-only history).
 * - Transfers active management (`assignedTo` / `coAssignees`) and `currentReviewer` on non-completed tasks.
 */
export const transferDepartmentAdminOwnership = async ({
  oldAdmin,
  newAdmin,
  targetDepartment,
  actorId,
  transferDirectPending = true,
}: TransferHandoffOptions): Promise<TransferHandoffSummary> => {
  const canonicalDept =
    (await resolveCanonicalDepartmentName(targetDepartment)) || targetDepartment.trim();
  const newAdminId = newAdmin._id as mongoose.Types.ObjectId;
  const newAdminIdStr = newAdminId.toString();
  const oldAdminId = oldAdmin && oldAdmin._id.toString() !== newAdminIdStr ? (oldAdmin._id as mongoose.Types.ObjectId) : null;
  const oldAdminIdStr = oldAdminId ? oldAdminId.toString() : null;

  let transferredStaffCount = 0;

  // 1. Deactivate new admin's own subordinate staff assignment (cannot report to self)
  await StaffAssignment.updateMany(
    { staffId: newAdminId, isActive: true },
    { $set: { isActive: false } }
  );

  // 2. Transfer roster from old admin and reset old admin's elevated permissions
  if (oldAdmin && oldAdminId) {
    if (oldAdmin.canCreateSuperAdminTasks) {
      oldAdmin.canCreateSuperAdminTasks = false;
    }
    const targetBase =
      oldAdmin.baseDepartment ||
      (await VerifiedUser.findOne({ universityId: oldAdmin.universityId }).select('department').lean())
        ?.department ||
      oldAdmin.department;
    if (targetBase) {
      oldAdmin.department = targetBase;
      if (!oldAdmin.baseDepartment) {
        oldAdmin.baseDepartment = targetBase;
      }
    }
    oldAdmin.role = 'staff';
    await oldAdmin.save();

    const transferResult = await StaffAssignment.updateMany(
      { adminId: oldAdminId, staffId: { $ne: newAdminId }, isActive: true },
      { $set: { adminId: newAdminId, assignedBy: actorId } }
    );
    transferredStaffCount = transferResult.modifiedCount;

    // Former admin becomes unassigned staff in their base department
    await StaffAssignment.updateMany(
      { staffId: oldAdminId, isActive: true },
      { $set: { isActive: false } }
    );
  }

  // 3. Collect all candidate tasks (belonging to oldAdmin OR tagged with canonicalDept)
  const candidateOr: any[] = [];
  if (oldAdminId) {
    candidateOr.push(
      { createdBy: oldAdminId },
      { assignedTo: oldAdminId },
      { coAssignees: oldAdminId },
      { currentReviewer: oldAdminId }
    );
  }
  const escapedDept = canonicalDept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  candidateOr.push(
    { department: { $regex: new RegExp(`^${escapedDept}$`, 'i') } },
    { creatorDepartment: { $regex: new RegExp(`^${escapedDept}$`, 'i') } }
  );

  const candidateTasks = await Task.find({ $or: candidateOr });
  const userMap = await loadTaskUserDeptMap(candidateTasks);

  let transferredAssignedTasksCount = 0;
  let transferredReviewsCount = 0;
  let historicalTasksLinkedCount = 0;
  const now = new Date();

  for (const task of candidateTasks) {
    if (!doesTaskBelongToDepartment(task, canonicalDept, oldAdminIdStr, userMap)) {
      continue;
    }

    let modified = false;
    let handedOverOwnership = false;
    let handedOverReview = false;
    const isCompleted = COMPLETED_TASK_STATUSES.includes(task.status);

    // Always stamp canonical department (without overwriting another dept on cross-dept tasks created by oldAdmin)
    const isCreatedByOldAdmin = Boolean(oldAdminIdStr && getIdStr(task.createdBy) === oldAdminIdStr);
    if (isCreatedByOldAdmin && !task.creatorDepartment) {
      task.creatorDepartment = canonicalDept;
      modified = true;
    }
    if (!task.department || (!isCreatedByOldAdmin && areDepartmentsEqual(task.department, canonicalDept) && task.department !== canonicalDept)) {
      if (!task.department) {
        task.department = canonicalDept;
        modified = true;
      } else if (task.department !== canonicalDept) {
        task.department = canonicalDept;
        modified = true;
      }
    }

    if (isCompleted) {
      historicalTasksLinkedCount += 1;
      if (modified) {
        await task.save();
      }
      continue;
    }

    // Active / non-completed task handoff (never overwrite createdBy!)
    const currentReviewerIdStr = getIdStr(task.currentReviewer);
    if (task.status === 'submitted_for_review' && task.reviewStage === 'department_admin') {
      const reviewerInfo = currentReviewerIdStr ? userMap.get(currentReviewerIdStr) : null;
      const isOldAdminReviewer = Boolean(oldAdminIdStr && currentReviewerIdStr === oldAdminIdStr);
      const isOrphanedReviewer =
        !currentReviewerIdStr ||
        (currentReviewerIdStr !== newAdminIdStr &&
          (!reviewerInfo ||
            reviewerInfo.role !== 'department_admin' ||
            !areDepartmentsEqual(reviewerInfo.department, canonicalDept)));

      if (isOldAdminReviewer || isOrphanedReviewer) {
        task.currentReviewer = newAdminId;
        handedOverReview = true;
        transferredReviewsCount += 1;
        modified = true;
      }
    }

    if (oldAdminIdStr) {
      const assignedIdStr = getIdStr(task.assignedTo);
      const delegatedIdStr = getIdStr(task.delegatedTo);
      const isDelegatedToStaff = Boolean(delegatedIdStr && delegatedIdStr !== oldAdminIdStr);
      const hasOldAdminInCoAssignees =
        Array.isArray(task.coAssignees) &&
        task.coAssignees.some((ca: any) => getIdStr(ca) === oldAdminIdStr);

      const shouldTransferAssignment = isDelegatedToStaff || transferDirectPending;

      if (shouldTransferAssignment && (assignedIdStr === oldAdminIdStr || hasOldAdminInCoAssignees)) {
        if (assignedIdStr === oldAdminIdStr) {
          task.assignedTo = newAdminId;
          handedOverOwnership = true;
        }
        if (hasOldAdminInCoAssignees) {
          const updatedCoAssignees: mongoose.Types.ObjectId[] = [];
          const seen = new Set<string>();
          for (const ca of task.coAssignees || []) {
            const caStr = getIdStr(ca);
            if (!caStr) continue;
            const replacementId = caStr === oldAdminIdStr ? newAdminId : (ca as mongoose.Types.ObjectId);
            const repStr = replacementId.toString();
            if (!seen.has(repStr)) {
              seen.add(repStr);
              updatedCoAssignees.push(replacementId);
            }
          }
          task.coAssignees = updatedCoAssignees;
          handedOverOwnership = true;
        }
        if (handedOverOwnership) {
          transferredAssignedTasksCount += 1;
          modified = true;
        }
      }
    }

    if (handedOverOwnership || handedOverReview) {
      if (oldAdminId) {
        task.handedOverFrom = oldAdminId;
      }
      task.handedOverAt = now;

      const auditParts: string[] = [];
      if (handedOverOwnership) auditParts.push('active ownership');
      if (handedOverReview) auditParts.push('pending review');

      task.comments = task.comments || [];
      task.comments.push({
        sender: actorId,
        message: oldAdmin
          ? `🔄 [Admin Handover] Department Admin for ${canonicalDept} changed from ${oldAdmin.name} to ${newAdmin.name}. Transferred ${auditParts.join(' & ')}; original creator and history preserved.`
          : `🔄 [Admin Handover] ${newAdmin.name} appointed Department Admin for ${canonicalDept}. Assigned ${auditParts.join(' & ')}; original creator and history preserved.`,
        channel: 'general',
        attachments: [],
        readBy: [actorId],
        readAt: null,
        createdAt: now,
      } as any);
      modified = true;
    }

    if (modified) {
      await task.save();
    }
  }

  // 4. Send summary notifications (avoid per-task notification spam)
  const hasHandoverActivity =
    transferredStaffCount > 0 ||
    transferredAssignedTasksCount > 0 ||
    transferredReviewsCount > 0;

  if (hasHandoverActivity) {
    const details: string[] = [];
    if (transferredStaffCount > 0) details.push(`${transferredStaffCount} team member(s)`);
    if (transferredAssignedTasksCount > 0) details.push(`${transferredAssignedTasksCount} active task(s)`);
    if (transferredReviewsCount > 0) details.push(`${transferredReviewsCount} pending review(s)`);

    createNotification(
      newAdminId,
      'task_updated',
      'Department Handover Complete',
      `You are now Department Admin for ${canonicalDept}. Handed over: ${details.join(', ')}. All historical department tasks are visible in read-only history.`,
      undefined,
      actorId
    );

    if (oldAdminId) {
      createNotification(
        oldAdminId,
        'task_updated',
        'Department Admin Responsibility Handed Over',
        `Active management for ${canonicalDept} (${details.join(', ')}) has been handed over to ${newAdmin.name}. Historical authorship and completed ratings remain preserved.`,
        undefined,
        actorId
      );
    }
  }

  return {
    canonicalDepartment: canonicalDept,
    transferredStaffCount,
    transferredAssignedTasksCount,
    transferredReviewsCount,
    historicalTasksLinkedCount,
  };
};
