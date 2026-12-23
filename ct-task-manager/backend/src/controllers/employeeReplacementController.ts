import { Request, Response } from 'express';
import mongoose from 'mongoose';
import Task from '../models/Task';
import User, { PRIMARY_SUPER_ADMIN_ID } from '../models/User';
import StaffAssignment from '../models/StaffAssignment';
import EmployeeReplacement, {
  IAffectedTaskSnapshot,
  IAssignmentStateSnapshot,
  IEmployeeSnapshot,
  ReplacementSelectionScope,
  ReplacementTransferMode,
} from '../models/EmployeeReplacement';
import { createNotification } from './notificationController';
import { areDepartmentsEqual, normalizeDepartmentName } from '../utils/normalization';

const toIdStr = (val: any): string => {
  if (!val) return '';
  if (typeof val === 'string') return val;
  if (val._id) return val._id.toString();
  return val.toString();
};

const toObjectId = (val: any): mongoose.Types.ObjectId | null => {
  const s = toIdStr(val);
  if (!s || !mongoose.Types.ObjectId.isValid(s)) return null;
  return new mongoose.Types.ObjectId(s);
};

const dedupeObjectIds = (ids: Array<mongoose.Types.ObjectId | string | null | undefined>): mongoose.Types.ObjectId[] => {
  const seen = new Set<string>();
  const result: mongoose.Types.ObjectId[] = [];
  for (const raw of ids) {
    const s = toIdStr(raw);
    if (!s || !mongoose.Types.ObjectId.isValid(s) || seen.has(s)) continue;
    seen.add(s);
    result.push(new mongoose.Types.ObjectId(s));
  }
  return result;
};

const snapshotUser = (u: any): IEmployeeSnapshot => ({
  universityId: u?.universityId || '',
  name: u?.name || '',
  email: u?.email || '',
  department: u?.department || null,
  role: u?.role || 'staff',
});

const emptyStatusCounts = () => ({
  pending: 0,
  in_progress: 0,
  submitted_for_review: 0,
  completed: 0,
  approved: 0,
  rejected: 0,
  on_hold: 0,
});

const computeStatusCounts = (tasks: Array<{ status?: string; isSubtask?: boolean }>) => {
  const statusCounts = emptyStatusCounts();
  let subtasksCount = 0;
  for (const t of tasks) {
    const s = t.status as keyof ReturnType<typeof emptyStatusCounts>;
    if (s && s in statusCounts) {
      statusCounts[s] += 1;
    }
    if (t.isSubtask) {
      subtasksCount += 1;
    }
  }
  return { statusCounts, subtasksCount };
};

const escapeRegexStr = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const buildDepartmentRegex = (rawDept: string): RegExp => {
  const norm = normalizeDepartmentName(rawDept);
  if (!norm) {
    return new RegExp(`^${escapeRegexStr(rawDept.trim())}$`, 'i');
  }
  const tokens = norm
    .split(' ')
    .filter(Boolean)
    .map((tok) => {
      if (tok === 'and') return '(?:&|and)';
      if (tok === 'department') return '(?:dept\\.?|department)';
      return escapeRegexStr(tok);
    });
  return new RegExp(`^\\s*${tokens.join('[\\s,.-]+')}\\s*$`, 'i');
};

const isProtectedAccountHiddenFrom = (operator: any, target: any): boolean => {
  const isPrimary = operator?.universityId === PRIMARY_SUPER_ADMIN_ID;
  const isExec = operator?.isExecutiveAdmin === true;
  if (!isPrimary && target?.universityId === PRIMARY_SUPER_ADMIN_ID) return true;
  if (!isPrimary && !isExec && target?.isExecutiveAdmin === true) return true;
  return false;
};

/**
 * Checks whether an operator is authorized to manage a specific employee
 * in an employee replacement operation.
 */
const checkOperatorCanAccessEmployee = async (
  operator: any,
  targetUser: any
): Promise<{ allowed: boolean; message?: string }> => {
  if (!operator || !targetUser) {
    return { allowed: false, message: 'Unauthorized.' };
  }

  if (operator.role === 'super_admin') {
    if (isProtectedAccountHiddenFrom(operator, targetUser)) {
      return { allowed: false, message: 'Target user not found.' };
    }
    return { allowed: true };
  }

  if (operator.role === 'department_admin') {
    if (targetUser.role === 'super_admin') {
      return {
        allowed: false,
        message: 'Forbidden. Department Admins cannot replace or assign Super Admin accounts.',
      };
    }

    const isSelf = toIdStr(operator._id) === toIdStr(targetUser._id);
    if (isSelf) {
      return { allowed: true };
    }

    const onMyTeam = await StaffAssignment.exists({
      adminId: operator._id,
      staffId: targetUser._id,
      isActive: true,
    });
    if (onMyTeam) {
      return { allowed: true };
    }

    if (
      operator.department &&
      targetUser.department &&
      areDepartmentsEqual(operator.department, targetUser.department)
    ) {
      return { allowed: true };
    }

    return {
      allowed: false,
      message: 'Forbidden. Department Admins can only replace employees within their own team or department.',
    };
  }

  return {
    allowed: false,
    message: 'Forbidden. Only Super Admins and Department Admins can perform employee replacements.',
  };
};

/**
 * Validates that linking oldEmployeeId -> newEmployeeId will not create a duplicate
 * outgoing active mapping or a circular chain (e.g., A -> B -> A).
 */
const validateMappingGraph = async (
  oldEmployeeId: mongoose.Types.ObjectId,
  newEmployeeId: mongoose.Types.ObjectId,
  selectionScope: ReplacementSelectionScope = 'all'
): Promise<{ valid: true } | { valid: false; message: string }> => {
  const oldStr = oldEmployeeId.toString();
  const newStr = newEmployeeId.toString();

  if (oldStr === newStr) {
    return { valid: false, message: 'Old employee and new employee cannot be the same account.' };
  }

  const activeMappings = await EmployeeReplacement.find({ status: 'active' })
    .select('oldEmployeeId newEmployeeId oldEmployeeSnapshot newEmployeeSnapshot selectionScope')
    .lean();

  // Block duplicate active outgoing link for full transfers, while allowing follow-up
  // partial ("selected") transfers of remaining tasks to the same or different employees
  // as long as no circular chain is created.
  const existingOutgoingList = (activeMappings as any[]).filter(
    (m) => toIdStr(m.oldEmployeeId) === oldStr
  );
  if (existingOutgoingList.length > 0 && selectionScope === 'all') {
    const existingFullMapping = existingOutgoingList.find(
      (m) => m.selectionScope !== 'selected'
    );
    if (existingFullMapping) {
      const targetName = existingFullMapping.newEmployeeSnapshot?.name || 'another employee';
      if (toIdStr(existingFullMapping.newEmployeeId) === newStr) {
        return {
          valid: false,
          message: 'An active replacement mapping already exists between these two employees.',
        };
      }
      return {
        valid: false,
        message: `This employee already has an active replacement mapping to ${targetName}. Reverse the existing mapping before creating a new one.`,
      };
    }
  }

  // BFS from newEmployeeId to ensure it does not already lead back to oldEmployeeId (cycle detection)
  const adjacency = new Map<string, string[]>();
  for (const m of activeMappings as any[]) {
    const from = toIdStr(m.oldEmployeeId);
    const to = toIdStr(m.newEmployeeId);
    if (!adjacency.has(from)) adjacency.set(from, []);
    adjacency.get(from)!.push(to);
  }

  const visited = new Set<string>();
  const queue: string[] = [newStr];
  while (queue.length > 0) {
    const current = queue.shift()!;
    if (current === oldStr) {
      return {
        valid: false,
        message: 'Circular replacement mapping detected. This link would form a cycle in the active replacement chain.',
      };
    }
    if (visited.has(current)) continue;
    visited.add(current);
    const nextNodes = adjacency.get(current) || [];
    for (const n of nextNodes) {
      if (!visited.has(n)) queue.push(n);
    }
  }

  return { valid: true };
};

/**
 * Pure computation of the new assignment state for a single task.
 * NEVER touches createdBy, reviewRequestedBy, currentReviewer, comments, attachments,
 * description, deadline, priority, status, workflowType, reviewStage, taskId, or parentTaskId.
 */
const computeNextAssignmentState = (
  task: any,
  oldId: mongoose.Types.ObjectId,
  newId: mongoose.Types.ObjectId,
  mode: ReplacementTransferMode
): { previous: IAssignmentStateSnapshot; after: IAssignmentStateSnapshot; changed: boolean } => {
  const oldStr = oldId.toString();
  const newStr = newId.toString();

  const prevAssigned = toObjectId(task.assignedTo);
  const prevDelegated = toObjectId(task.delegatedTo);
  const prevCoAssignees = dedupeObjectIds(Array.isArray(task.coAssignees) ? task.coAssignees : []);
  const prevMode: 'individual' | 'shared' = task.assignmentMode === 'shared' ? 'shared' : 'individual';

  const previous: IAssignmentStateSnapshot = {
    assignedTo: prevAssigned,
    delegatedTo: prevDelegated,
    coAssignees: prevCoAssignees,
    assignmentMode: prevMode,
  };

  let nextAssigned = prevAssigned;
  let nextDelegated = prevDelegated;
  let nextCoAssignees = [...prevCoAssignees];
  let nextMode: 'individual' | 'shared' = prevMode;

  if (mode === 'replace_remove') {
    if (prevAssigned && prevAssigned.toString() === oldStr) {
      nextAssigned = newId;
    }
    if (prevDelegated && prevDelegated.toString() === oldStr) {
      nextDelegated = newId;
    }
    const hadOldInCo = prevCoAssignees.some((id) => id.toString() === oldStr);
    if (hadOldInCo) {
      nextCoAssignees = dedupeObjectIds(
        prevCoAssignees.map((id) => (id.toString() === oldStr ? newId : id))
      );
    } else if (
      (nextAssigned && nextAssigned.toString() === newStr) ||
      (nextDelegated && nextDelegated.toString() === newStr)
    ) {
      // Keep coAssignees consistent if the array was populated for single-assignee tasks
      if (prevCoAssignees.length > 0 && nextMode === 'shared') {
        nextCoAssignees = dedupeObjectIds([...prevCoAssignees, newId]);
      }
    }

    // Ensure if assignedTo == delegatedTo after replacing one side, deduplicate cleanly without losing access
    // Keep both fields accurate when old employee held only one of them (e.g. admin assigned + staff delegated)
    if (nextCoAssignees.length === 1 && nextMode === 'shared') {
      nextMode = 'individual';
    }
  } else {
    // Option B: keep_both — preserve old employee and grant access to new employee via shared coAssignees.
    // On delegated tasks where oldId is delegatedTo (not assignedTo), keep delegator in assignedTo
    // without needlessly adding them to the shared performer coAssignees list.
    const includeAssignedInPool = Boolean(
      prevAssigned && (!prevDelegated || prevAssigned.toString() === oldStr || prevMode === 'shared')
    );
    const memberPool = dedupeObjectIds([
      ...prevCoAssignees,
      ...(includeAssignedInPool ? [prevAssigned] : []),
      prevDelegated,
      oldId,
      newId,
    ]);
    nextCoAssignees = memberPool;
    if (memberPool.length > 1) {
      nextMode = 'shared';
    }
    if (!nextAssigned) {
      nextAssigned = newId;
    }
  }

  const after: IAssignmentStateSnapshot = {
    assignedTo: nextAssigned,
    delegatedTo: nextDelegated,
    coAssignees: nextCoAssignees,
    assignmentMode: nextMode,
  };

  const eqId = (a: mongoose.Types.ObjectId | null, b: mongoose.Types.ObjectId | null) =>
    toIdStr(a) === toIdStr(b);
  const eqIdList = (a: mongoose.Types.ObjectId[], b: mongoose.Types.ObjectId[]) => {
    const sA = a.map((x) => x.toString()).sort().join(',');
    const sB = b.map((x) => x.toString()).sort().join(',');
    return sA === sB;
  };

  const changed =
    !eqId(previous.assignedTo, after.assignedTo) ||
    !eqId(previous.delegatedTo, after.delegatedTo) ||
    !eqIdList(previous.coAssignees, after.coAssignees) ||
    previous.assignmentMode !== after.assignmentMode;

  return { previous, after, changed };
};

const statesMatch = (a: IAssignmentStateSnapshot, b: IAssignmentStateSnapshot): boolean => {
  const eqId = (x: any, y: any) => toIdStr(x) === toIdStr(y);
  const listA = dedupeObjectIds(a.coAssignees || []).map((id) => id.toString()).sort().join(',');
  const listB = dedupeObjectIds(b.coAssignees || []).map((id) => id.toString()).sort().join(',');
  return (
    eqId(a.assignedTo, b.assignedTo) &&
    eqId(a.delegatedTo, b.delegatedTo) &&
    listA === listB &&
    (a.assignmentMode === 'shared' ? 'shared' : 'individual') ===
      (b.assignmentMode === 'shared' ? 'shared' : 'individual')
  );
};

const isTransactionNotSupportedError = (err: any): boolean => {
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.code === 20 ||
    err?.codeName === 'IllegalOperation' ||
    msg.includes('transaction numbers are only allowed') ||
    msg.includes('does not support retryable writes') ||
    msg.includes('replica set')
  );
};

// GET /api/employee-replacements/candidates
// Returns selectable employee accounts scoped strictly to the operator's authority.
export const getReplacementCandidates = async (req: Request, res: Response) => {
  try {
    const operator = req.user;
    const includeInactive = req.query.includeInactive === 'true';

    const query: any = {};
    if (!includeInactive) {
      query.isActive = true;
    }

    if (operator.role === 'super_admin') {
      const isPrimary = operator.universityId === PRIMARY_SUPER_ADMIN_ID;
      const isExec = operator.isExecutiveAdmin === true;
      if (!isPrimary) {
        query.$and = [{ universityId: { $ne: PRIMARY_SUPER_ADMIN_ID } }];
        if (!isExec) {
          query.$and.push({ isExecutiveAdmin: { $ne: true } });
        }
      }
    } else if (operator.role === 'department_admin') {
      const myTeamAssignments = await StaffAssignment.find({
        adminId: operator._id,
        isActive: true,
      })
        .select('staffId')
        .lean();
      const teamIds = myTeamAssignments.map((a: any) => a.staffId);

      const orClauses: any[] = [{ _id: operator._id }];
      if (teamIds.length > 0) {
        orClauses.push({ _id: { $in: teamIds } });
      }
      if (operator.department && operator.department.trim()) {
        orClauses.push({
          department: { $regex: buildDepartmentRegex(operator.department) },
          role: { $ne: 'super_admin' },
        });
      }
      query.$and = [{ role: { $ne: 'super_admin' } }, { $or: orClauses }];
    } else {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Only Super Admins and Department Admins can access employee replacement.',
      });
    }

    const users = await User.find(query)
      .select('_id universityId name email phone department role isActive')
      .sort({ name: 1, universityId: 1 })
      .lean();

    const mapped = (users as any[]).map((u) => ({
      ...u,
      id: u._id.toString(),
    }));

    return res.status(200).json({
      success: true,
      data: { users: mapped },
    });
  } catch (error) {
    console.error('Error fetching replacement candidates:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/employee-replacements/preview?oldEmployeeId=...&newEmployeeId=...&selectionScope=...
export const previewEmployeeReplacement = async (req: Request, res: Response) => {
  try {
    const operator = req.user;
    const oldEmployeeId = String(req.query.oldEmployeeId || '').trim();
    const newEmployeeId = String(req.query.newEmployeeId || '').trim();
    const rawScope = String(req.query.selectionScope || '').trim();
    const selectionScope: ReplacementSelectionScope =
      rawScope === 'selected' ? 'selected' : 'all';

    if (!oldEmployeeId || !mongoose.Types.ObjectId.isValid(oldEmployeeId)) {
      return res.status(400).json({ success: false, message: 'A valid oldEmployeeId is required.' });
    }
    if (newEmployeeId && !mongoose.Types.ObjectId.isValid(newEmployeeId)) {
      return res.status(400).json({ success: false, message: 'A valid newEmployeeId is required.' });
    }

    const oldEmployee = await User.findById(oldEmployeeId)
      .select('_id universityId name email phone department role isActive isExecutiveAdmin')
      .lean();
    if (!oldEmployee || isProtectedAccountHiddenFrom(operator, oldEmployee)) {
      return res.status(404).json({ success: false, message: 'Old employee account not found.' });
    }

    const oldAccess = await checkOperatorCanAccessEmployee(operator, oldEmployee);
    if (!oldAccess.allowed) {
      return res.status(403).json({ success: false, message: oldAccess.message });
    }

    let newEmployee: any = null;
    let validationError: string | null = null;
    if (newEmployeeId) {
      newEmployee = await User.findById(newEmployeeId)
        .select('_id universityId name email phone department role isActive isExecutiveAdmin')
        .lean();
      if (!newEmployee || isProtectedAccountHiddenFrom(operator, newEmployee)) {
        return res.status(404).json({ success: false, message: 'New employee account not found.' });
      }
      const newAccess = await checkOperatorCanAccessEmployee(operator, newEmployee);
      if (!newAccess.allowed) {
        return res.status(403).json({ success: false, message: newAccess.message });
      }

      if (!newEmployee.isActive) {
        validationError = 'The selected new employee account is inactive. Please select an active account.';
      } else {
        const graphCheck = await validateMappingGraph(
          new mongoose.Types.ObjectId(oldEmployeeId),
          new mongoose.Types.ObjectId(newEmployeeId),
          selectionScope
        );
        if (!graphCheck.valid) {
          validationError = graphCheck.message;
        }
      }
    }

    const oldObjId = new mongoose.Types.ObjectId(oldEmployeeId);
    const affectedTasks = await Task.find({
      $or: [
        { assignedTo: oldObjId },
        { delegatedTo: oldObjId },
        { coAssignees: oldObjId },
      ],
    })
      .select(
        '_id taskId title status isSubtask parentTaskId department assignedTo delegatedTo coAssignees assignmentMode deadline createdBy reviewRequestedBy'
      )
      .populate('createdBy', 'name universityId role')
      .populate('reviewRequestedBy', 'name universityId role')
      .sort({ createdAt: -1 })
      .lean();

    const { statusCounts, subtasksCount } = computeStatusCounts(affectedTasks as any[]);

    // Role breakdown of how oldEmployee is linked to each task
    const roleBreakdown = {
      assignedTo: 0,
      delegatedTo: 0,
      coAssignee: 0,
    };
    for (const t of affectedTasks as any[]) {
      if (toIdStr(t.assignedTo) === oldEmployeeId) roleBreakdown.assignedTo += 1;
      if (toIdStr(t.delegatedTo) === oldEmployeeId) roleBreakdown.delegatedTo += 1;
      if (Array.isArray(t.coAssignees) && t.coAssignees.some((c: any) => toIdStr(c) === oldEmployeeId)) {
        roleBreakdown.coAssignee += 1;
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        oldEmployee: { ...oldEmployee, id: (oldEmployee as any)._id.toString() },
        newEmployee: newEmployee ? { ...newEmployee, id: newEmployee._id.toString() } : null,
        totalTasks: affectedTasks.length,
        subtasksCount,
        statusCounts,
        roleBreakdown,
        validationError,
        tasks: (affectedTasks as any[]).slice(0, 1000).map((t) => ({
          _id: t._id,
          taskId: t.taskId,
          title: t.title,
          status: t.status,
          isSubtask: Boolean(t.isSubtask),
          department: t.department || null,
          assignmentMode: t.assignmentMode || 'individual',
          deadline: t.deadline,
          createdByName: t.createdBy?.name || null,
          submittedByName: t.reviewRequestedBy?.name || null,
          inAssignedTo: toIdStr(t.assignedTo) === oldEmployeeId,
          inDelegatedTo: toIdStr(t.delegatedTo) === oldEmployeeId,
          inCoAssignees:
            Array.isArray(t.coAssignees) && t.coAssignees.some((c: any) => toIdStr(c) === oldEmployeeId),
        })),
        tasksTruncated: affectedTasks.length > 1000,
      },
    });
  } catch (error) {
    console.error('Error previewing employee replacement:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// POST /api/employee-replacements
export const executeEmployeeReplacement = async (req: Request, res: Response) => {
  try {
    const operator = req.user;
    const {
      oldEmployeeId,
      newEmployeeId,
      transferMode,
      reason,
      selectionScope: rawScope,
      selectedTaskIds: rawSelectedTaskIds,
    } = req.body || {};

    if (!oldEmployeeId || !mongoose.Types.ObjectId.isValid(String(oldEmployeeId))) {
      return res.status(400).json({ success: false, message: 'A valid oldEmployeeId is required.' });
    }
    if (!newEmployeeId || !mongoose.Types.ObjectId.isValid(String(newEmployeeId))) {
      return res.status(400).json({ success: false, message: 'A valid newEmployeeId is required.' });
    }
    if (transferMode !== 'replace_remove' && transferMode !== 'keep_both') {
      return res.status(400).json({
        success: false,
        message: 'Invalid transferMode. Must be "replace_remove" or "keep_both".',
      });
    }
    const selectionScope: ReplacementSelectionScope =
      rawScope === 'selected' ? 'selected' : 'all';

    let selectedObjectIds: mongoose.Types.ObjectId[] | null = null;
    if (selectionScope === 'selected') {
      if (!Array.isArray(rawSelectedTaskIds) || rawSelectedTaskIds.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Please select at least one task to transfer.',
        });
      }
      const uniqueIds = new Set<string>();
      for (const rawId of rawSelectedTaskIds) {
        const s = String(rawId || '').trim();
        if (!mongoose.Types.ObjectId.isValid(s)) {
          return res.status(400).json({
            success: false,
            message: 'One or more selected task IDs are invalid.',
          });
        }
        uniqueIds.add(s);
      }
      selectedObjectIds = Array.from(uniqueIds).map((id) => new mongoose.Types.ObjectId(id));
    }
    const cleanReason = typeof reason === 'string' ? reason.trim() : '';
    if (!cleanReason) {
      return res.status(400).json({ success: false, message: 'A replacement reason is required.' });
    }
    if (cleanReason.length > 1000) {
      return res.status(400).json({ success: false, message: 'Replacement reason cannot exceed 1000 characters.' });
    }

    const oldObjId = new mongoose.Types.ObjectId(String(oldEmployeeId));
    const newObjId = new mongoose.Types.ObjectId(String(newEmployeeId));

    const [oldEmployee, newEmployee] = await Promise.all([
      User.findById(oldObjId).select('_id universityId name email department role isActive isExecutiveAdmin').lean(),
      User.findById(newObjId).select('_id universityId name email department role isActive isExecutiveAdmin').lean(),
    ]);

    if (!oldEmployee || isProtectedAccountHiddenFrom(operator, oldEmployee)) {
      return res.status(404).json({ success: false, message: 'Old employee account not found.' });
    }
    if (!newEmployee || isProtectedAccountHiddenFrom(operator, newEmployee)) {
      return res.status(404).json({ success: false, message: 'New employee account not found.' });
    }

    // Strict RBAC on both accounts
    const oldAccess = await checkOperatorCanAccessEmployee(operator, oldEmployee);
    if (!oldAccess.allowed) {
      return res.status(403).json({ success: false, message: oldAccess.message });
    }
    const newAccess = await checkOperatorCanAccessEmployee(operator, newEmployee);
    if (!newAccess.allowed) {
      return res.status(403).json({ success: false, message: newAccess.message });
    }

    if (!(newEmployee as any).isActive) {
      return res.status(400).json({
        success: false,
        message: 'Cannot transfer tasks to an inactive employee account.',
      });
    }

    const graphCheck = await validateMappingGraph(oldObjId, newObjId, selectionScope);
    if (!graphCheck.valid) {
      return res.status(409).json({ success: false, message: graphCheck.message });
    }

    const now = new Date();
    const modeLabel =
      transferMode === 'replace_remove'
        ? 'Replace & Remove Old Employee'
        : 'Keep Both Employees (Shared)';

    const baseTaskFilter: any = {
      $or: [
        { assignedTo: oldObjId },
        { delegatedTo: oldObjId },
        { coAssignees: oldObjId },
      ],
    };
    if (selectedObjectIds) {
      baseTaskFilter._id = { $in: selectedObjectIds };
    }

    const performWrite = async (session?: mongoose.ClientSession) => {
      const taskQuery = Task.find(baseTaskFilter).select(
        '_id taskId title status isSubtask assignedTo delegatedTo coAssignees assignmentMode'
      );
      if (session) taskQuery.session(session);
      const tasksToProcess = await taskQuery.lean();

      if (selectionScope === 'selected' && tasksToProcess.length === 0) {
        const err: any = new Error(
          'None of the selected tasks are currently assigned to the outgoing employee. Please refresh the preview and try again.'
        );
        err.statusCode = 409;
        throw err;
      }

      const { statusCounts, subtasksCount } = computeStatusCounts(tasksToProcess as any[]);
      const affectedSnapshots: IAffectedTaskSnapshot[] = [];
      const bulkOps: any[] = [];
      let skipped = 0;

      for (const t of tasksToProcess as any[]) {
        const { previous, after, changed } = computeNextAssignmentState(
          t,
          oldObjId,
          newObjId,
          transferMode as ReplacementTransferMode
        );

        if (!changed) {
          skipped += 1;
          continue;
        }

        const auditMessage = `🔁 [Employee Replacement] Mode: ${modeLabel}. Previous assignee: ${(oldEmployee as any).name} (${(oldEmployee as any).universityId || 'N/A'}). New assignee: ${(newEmployee as any).name} (${(newEmployee as any).universityId || 'N/A'}). Performed by: ${operator.name} (${operator.universityId || operator.role}). Timestamp: ${now.toISOString()}. Reason: ${cleanReason}`;

        bulkOps.push({
          updateOne: {
            filter: { _id: t._id },
            update: {
              $set: {
                assignedTo: after.assignedTo,
                delegatedTo: after.delegatedTo,
                coAssignees: after.coAssignees,
                assignmentMode: after.assignmentMode,
              },
              $push: {
                comments: {
                  sender: operator._id,
                  message: auditMessage,
                  channel: 'general',
                  attachments: [],
                  readBy: [operator._id],
                  readAt: null,
                  createdAt: now,
                },
              },
            },
          },
        });

        affectedSnapshots.push({
          taskId: t._id,
          customTaskId: t.taskId || '',
          taskTitle: t.title || '',
          taskStatus: t.status || '',
          isSubtask: Boolean(t.isSubtask),
          previous,
          after,
          reversalState: 'pending',
          reversalNote: null,
        });
      }

      if (bulkOps.length > 0) {
        const bulkOptions: any = { ordered: true };
        if (session) bulkOptions.session = session;
        await Task.bulkWrite(bulkOps, bulkOptions);
      }

      const replacementDoc = new EmployeeReplacement({
        oldEmployeeId: oldObjId,
        newEmployeeId: newObjId,
        oldEmployeeSnapshot: snapshotUser(oldEmployee),
        newEmployeeSnapshot: snapshotUser(newEmployee),
        performedBy: operator._id,
        performedBySnapshot: snapshotUser(operator),
        replacementDate: now,
        transferMode,
        selectionScope,
        reason: cleanReason,
        status: 'active',
        summary: {
          totalMatched: tasksToProcess.length,
          succeeded: affectedSnapshots.length,
          failed: 0,
          skipped,
          subtasksCount,
          statusCounts,
        },
        affectedTasks: affectedSnapshots,
      });

      if (session) {
        await replacementDoc.save({ session });
      } else {
        await replacementDoc.save();
      }

      return { replacementDoc, succeeded: affectedSnapshots.length, skipped, totalMatched: tasksToProcess.length };
    };

    let result: { replacementDoc: any; succeeded: number; skipped: number; totalMatched: number };

    // Prefer ACID MongoDB transaction; fall back safely to manual rollback if topology lacks transactions
    const session = await mongoose.startSession();
    try {
      let txResult: typeof result | null = null;
      await session.withTransaction(async () => {
        txResult = await performWrite(session);
      });
      result = txResult!;
    } catch (txErr: any) {
      if (!isTransactionNotSupportedError(txErr)) {
        throw txErr;
      }
      // Fallback for standalone MongoDB deployments
      result = await executeWithManualRollback(
        oldObjId,
        newObjId,
        oldEmployee,
        newEmployee,
        operator,
        transferMode as ReplacementTransferMode,
        selectionScope,
        selectedObjectIds,
        cleanReason,
        now,
        modeLabel
      );
    } finally {
      await session.endSession();
    }

    // Send summary notifications asynchronously (never fail a committed transfer)
    if (result.succeeded > 0) {
      createNotification(
        newObjId,
        'task_assigned',
        'Tasks Transferred to You',
        `${result.succeeded} task(s) from ${(oldEmployee as any).name} have been transferred to your account (${modeLabel}). Reason: ${cleanReason}`,
        undefined,
        operator._id
      );

      if (toIdStr(oldObjId) !== toIdStr(operator._id)) {
        createNotification(
          oldObjId,
          'task_updated',
          'Task Assignments Transferred',
          `${result.succeeded} task(s) assigned to you have been linked/transferred to ${(newEmployee as any).name} (${modeLabel}) by ${operator.name}.`,
          undefined,
          operator._id
        );
      }
    }

    return res.status(201).json({
      success: true,
      message:
        result.totalMatched === 0
          ? 'Employee replacement mapping saved. No tasks were assigned to the old employee.'
          : `Successfully transferred ${result.succeeded} of ${result.totalMatched} task(s).`,
      data: {
        replacement: {
          ...result.replacementDoc.toObject(),
          affectedTasks: undefined,
          affectedTaskCount: result.replacementDoc.affectedTasks.length,
        },
        result: {
          totalMatched: result.totalMatched,
          succeeded: result.succeeded,
          failed: 0,
          skipped: result.skipped,
        },
      },
    });
  } catch (error: any) {
    console.error('Error executing employee replacement:', error);
    const statusCode = typeof error?.statusCode === 'number' ? error.statusCode : 500;
    return res.status(statusCode).json({ success: false, message: error?.message || 'Server Error' });
  }
};

async function executeWithManualRollback(
  oldObjId: mongoose.Types.ObjectId,
  newObjId: mongoose.Types.ObjectId,
  oldEmployee: any,
  newEmployee: any,
  operator: any,
  transferMode: ReplacementTransferMode,
  selectionScope: ReplacementSelectionScope,
  selectedObjectIds: mongoose.Types.ObjectId[] | null,
  cleanReason: string,
  now: Date,
  modeLabel: string
) {
  const filter: any = {
    $or: [
      { assignedTo: oldObjId },
      { delegatedTo: oldObjId },
      { coAssignees: oldObjId },
    ],
  };
  if (selectedObjectIds) {
    filter._id = { $in: selectedObjectIds };
  }
  const tasksToProcess = await Task.find(filter)
    .select('_id taskId title status isSubtask assignedTo delegatedTo coAssignees assignmentMode')
    .lean();

  if (selectionScope === 'selected' && tasksToProcess.length === 0) {
    const err: any = new Error(
      'None of the selected tasks are currently assigned to the outgoing employee. Please refresh the preview and try again.'
    );
    err.statusCode = 409;
    throw err;
  }

  const { statusCounts, subtasksCount } = computeStatusCounts(tasksToProcess as any[]);
  const appliedRollbacks: Array<{ _id: mongoose.Types.ObjectId; previous: IAssignmentStateSnapshot; commentCreatedAt: Date }> = [];
  const affectedSnapshots: IAffectedTaskSnapshot[] = [];
  let skipped = 0;

  try {
    for (const t of tasksToProcess as any[]) {
      const { previous, after, changed } = computeNextAssignmentState(
        t,
        oldObjId,
        newObjId,
        transferMode
      );
      if (!changed) {
        skipped += 1;
        continue;
      }

      const auditMessage = `🔁 [Employee Replacement] Mode: ${modeLabel}. Previous assignee: ${oldEmployee.name} (${oldEmployee.universityId || 'N/A'}). New assignee: ${newEmployee.name} (${newEmployee.universityId || 'N/A'}). Performed by: ${operator.name} (${operator.universityId || operator.role}). Timestamp: ${now.toISOString()}. Reason: ${cleanReason}`;

      await Task.updateOne(
        { _id: t._id },
        {
          $set: {
            assignedTo: after.assignedTo,
            delegatedTo: after.delegatedTo,
            coAssignees: after.coAssignees,
            assignmentMode: after.assignmentMode,
          },
          $push: {
            comments: {
              sender: operator._id,
              message: auditMessage,
              channel: 'general',
              attachments: [],
              readBy: [operator._id],
              readAt: null,
              createdAt: now,
            },
          },
        }
      );

      appliedRollbacks.push({ _id: t._id, previous, commentCreatedAt: now });
      affectedSnapshots.push({
        taskId: t._id,
        customTaskId: t.taskId || '',
        taskTitle: t.title || '',
        taskStatus: t.status || '',
        isSubtask: Boolean(t.isSubtask),
        previous,
        after,
        reversalState: 'pending',
        reversalNote: null,
      });
    }

    const replacementDoc = new EmployeeReplacement({
      oldEmployeeId: oldObjId,
      newEmployeeId: newObjId,
      oldEmployeeSnapshot: snapshotUser(oldEmployee),
      newEmployeeSnapshot: snapshotUser(newEmployee),
      performedBy: operator._id,
      performedBySnapshot: snapshotUser(operator),
      replacementDate: now,
      transferMode,
      selectionScope,
      reason: cleanReason,
      status: 'active',
      summary: {
        totalMatched: tasksToProcess.length,
        succeeded: affectedSnapshots.length,
        failed: 0,
        skipped,
        subtasksCount,
        statusCounts,
      },
      affectedTasks: affectedSnapshots,
    });
    await replacementDoc.save();

    return { replacementDoc, succeeded: affectedSnapshots.length, skipped, totalMatched: tasksToProcess.length };
  } catch (err) {
    // Roll back any applied task updates
    for (const rb of appliedRollbacks) {
      try {
        await Task.updateOne(
          { _id: rb._id },
          {
            $set: {
              assignedTo: rb.previous.assignedTo,
              delegatedTo: rb.previous.delegatedTo,
              coAssignees: rb.previous.coAssignees,
              assignmentMode: rb.previous.assignmentMode,
            },
            $pull: {
              comments: {
                sender: operator._id,
                createdAt: rb.commentCreatedAt,
              },
            },
          }
        );
      } catch (rbErr) {
        console.error('Rollback failed for task', rb._id, rbErr);
      }
    }
    throw err;
  }
}

// GET /api/employee-replacements
export const getEmployeeReplacements = async (req: Request, res: Response) => {
  try {
    const operator = req.user;
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const limit = Math.min(Math.max(1, parseInt(req.query.limit as string, 10) || 20), 100);

    const query: any = {};
    if (status && ['active', 'reversed', 'partially_reversed'].includes(status)) {
      query.status = status;
    }

    if (operator.role === 'department_admin') {
      const myTeamAssignments = await StaffAssignment.find({
        adminId: operator._id,
        isActive: true,
      })
        .select('staffId')
        .lean();
      const allowedIds = dedupeObjectIds([
        operator._id,
        ...myTeamAssignments.map((a: any) => a.staffId),
      ]);

      const deptClauses: any[] = [
        { performedBy: operator._id },
        { oldEmployeeId: { $in: allowedIds }, newEmployeeId: { $in: allowedIds } },
      ];
      if (operator.department && operator.department.trim()) {
        const deptRx = buildDepartmentRegex(operator.department);
        deptClauses.push({
          'oldEmployeeSnapshot.department': { $regex: deptRx },
          'newEmployeeSnapshot.department': { $regex: deptRx },
        });
      }
      query.$or = deptClauses;
    }

    const total = await EmployeeReplacement.countDocuments(query);
    const docs = await EmployeeReplacement.find(query)
      .select('-affectedTasks')
      .sort({ replacementDate: -1, createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    return res.status(200).json({
      success: true,
      data: {
        replacements: docs,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error('Error listing employee replacements:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/employee-replacements/:id
export const getEmployeeReplacementById = async (req: Request, res: Response) => {
  try {
    const operator = req.user;
    const mappingId = req.params.id;
    if (!mongoose.Types.ObjectId.isValid(mappingId)) {
      return res.status(400).json({ success: false, message: 'Invalid replacement mapping ID.' });
    }
    const mapping = await EmployeeReplacement.findById(mappingId).lean();
    if (!mapping) {
      return res.status(404).json({ success: false, message: 'Replacement mapping not found.' });
    }
    if (operator.role === 'super_admin') {
      if (
        isProtectedAccountHiddenFrom(operator, (mapping as any).oldEmployeeSnapshot) ||
        isProtectedAccountHiddenFrom(operator, (mapping as any).newEmployeeSnapshot)
      ) {
        return res.status(404).json({ success: false, message: 'Replacement mapping not found.' });
      }
    } else if (operator.role === 'department_admin') {
      const [oldUser, newUser] = await Promise.all([
        User.findById((mapping as any).oldEmployeeId).select('_id role department').lean(),
        User.findById((mapping as any).newEmployeeId).select('_id role department').lean(),
      ]);
      const oldOk = oldUser
        ? (await checkOperatorCanAccessEmployee(operator, oldUser)).allowed
        : Boolean(
            operator.department &&
              (mapping as any).oldEmployeeSnapshot?.department &&
              areDepartmentsEqual(operator.department, (mapping as any).oldEmployeeSnapshot.department)
          );
      const newOk = newUser
        ? (await checkOperatorCanAccessEmployee(operator, newUser)).allowed
        : Boolean(
            operator.department &&
              (mapping as any).newEmployeeSnapshot?.department &&
              areDepartmentsEqual(operator.department, (mapping as any).newEmployeeSnapshot.department)
          );
      if (!oldOk || !newOk) {
        return res.status(403).json({ success: false, message: 'Forbidden. You do not have access to this replacement mapping.' });
      }
    }
    return res.status(200).json({ success: true, data: { replacement: mapping } });
  } catch (error) {
    console.error('Error fetching replacement mapping detail:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// POST /api/employee-replacements/:id/reverse
// Safe reversal: only reverts tasks whose current assignment still matches the recorded `after` state.
export const reverseEmployeeReplacement = async (req: Request, res: Response) => {
  try {
    const operator = req.user;
    const mappingId = req.params.id;
    const reversalReason =
      typeof req.body?.reason === 'string' && req.body.reason.trim()
        ? req.body.reason.trim().slice(0, 1000)
        : 'Replacement reversed by administrator.';

    if (!mongoose.Types.ObjectId.isValid(mappingId)) {
      return res.status(400).json({ success: false, message: 'Invalid replacement mapping ID.' });
    }

    const mapping = await EmployeeReplacement.findById(mappingId);
    if (!mapping) {
      return res.status(404).json({ success: false, message: 'Replacement mapping not found.' });
    }

    if (mapping.status !== 'active') {
      return res.status(400).json({
        success: false,
        message: `This replacement mapping is already ${mapping.status.replace('_', ' ')}.`,
      });
    }

    // RBAC check
    if (operator.role === 'super_admin') {
      if (
        isProtectedAccountHiddenFrom(operator, mapping.oldEmployeeSnapshot) ||
        isProtectedAccountHiddenFrom(operator, mapping.newEmployeeSnapshot)
      ) {
        return res.status(404).json({ success: false, message: 'Replacement mapping not found.' });
      }
    } else if (operator.role === 'department_admin') {
      const [oldUser, newUser] = await Promise.all([
        User.findById(mapping.oldEmployeeId).select('_id role department').lean(),
        User.findById(mapping.newEmployeeId).select('_id role department').lean(),
      ]);
      const oldOk = oldUser
        ? (await checkOperatorCanAccessEmployee(operator, oldUser)).allowed
        : Boolean(
            operator.department &&
              mapping.oldEmployeeSnapshot?.department &&
              areDepartmentsEqual(operator.department, mapping.oldEmployeeSnapshot.department)
          );
      const newOk = newUser
        ? (await checkOperatorCanAccessEmployee(operator, newUser)).allowed
        : Boolean(
            operator.department &&
              mapping.newEmployeeSnapshot?.department &&
              areDepartmentsEqual(operator.department, mapping.newEmployeeSnapshot.department)
          );
      if (!oldOk || !newOk) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden. You do not have permission to reverse this replacement mapping.',
        });
      }
    }

    const now = new Date();
    const taskIds = mapping.affectedTasks.map((t) => t.taskId);
    const currentTasks = taskIds.length
      ? await Task.find({ _id: { $in: taskIds } })
          .select('_id assignedTo delegatedTo coAssignees assignmentMode')
          .lean()
      : [];
    const currentTaskMap = new Map<string, any>();
    for (const ct of currentTasks as any[]) {
      currentTaskMap.set(ct._id.toString(), ct);
    }

    let reverted = 0;
    let skippedChanged = 0;
    let failed = 0;
    const bulkOps: any[] = [];

    for (const snap of mapping.affectedTasks) {
      const current = currentTaskMap.get(snap.taskId.toString());
      if (!current) {
        snap.reversalState = 'skipped_changed';
        snap.reversalNote = 'Task no longer exists.';
        skippedChanged += 1;
        continue;
      }

      const currentState: IAssignmentStateSnapshot = {
        assignedTo: toObjectId(current.assignedTo),
        delegatedTo: toObjectId(current.delegatedTo),
        coAssignees: dedupeObjectIds(Array.isArray(current.coAssignees) ? current.coAssignees : []),
        assignmentMode: current.assignmentMode === 'shared' ? 'shared' : 'individual',
      };

      if (!statesMatch(currentState, snap.after)) {
        snap.reversalState = 'skipped_changed';
        snap.reversalNote = 'Task assignment was modified after replacement; left unchanged for safety.';
        skippedChanged += 1;
        continue;
      }

      const auditMessage = `↩️ [Employee Replacement Reversed] Reverted assignment from ${mapping.newEmployeeSnapshot.name} (${mapping.newEmployeeSnapshot.universityId || 'N/A'}) back to ${mapping.oldEmployeeSnapshot.name} (${mapping.oldEmployeeSnapshot.universityId || 'N/A'}). Performed by: ${operator.name} (${operator.universityId || operator.role}). Timestamp: ${now.toISOString()}. Reason: ${reversalReason}`;

      bulkOps.push({
        updateOne: {
          filter: { _id: snap.taskId },
          update: {
            $set: {
              assignedTo: snap.previous.assignedTo,
              delegatedTo: snap.previous.delegatedTo,
              coAssignees: snap.previous.coAssignees,
              assignmentMode: snap.previous.assignmentMode,
            },
            $push: {
              comments: {
                sender: operator._id,
                message: auditMessage,
                channel: 'general',
                attachments: [],
                readBy: [operator._id],
                readAt: null,
                createdAt: now,
              },
            },
          },
        },
      });

      snap.reversalState = 'reverted';
      snap.reversalNote = null;
      reverted += 1;
    }

    const executeReversalWrites = async (session?: mongoose.ClientSession) => {
      if (bulkOps.length > 0) {
        const opts: any = { ordered: true };
        if (session) opts.session = session;
        await Task.bulkWrite(bulkOps, opts);
      }

      mapping.status = skippedChanged > 0 || failed > 0 ? 'partially_reversed' : 'reversed';
      mapping.reversedBy = operator._id;
      mapping.reversedBySnapshot = snapshotUser(operator);
      mapping.reversedAt = now;
      mapping.reversalReason = reversalReason;
      mapping.reversalSummary = {
        total: mapping.affectedTasks.length,
        reverted,
        skippedChanged,
        failed,
      };
      mapping.markModified('affectedTasks');

      if (session) {
        await mapping.save({ session });
      } else {
        await mapping.save();
      }
    };

    const session = await mongoose.startSession();
    try {
      await session.withTransaction(async () => {
        await executeReversalWrites(session);
      });
    } catch (txErr: any) {
      if (!isTransactionNotSupportedError(txErr)) {
        throw txErr;
      }
      await executeReversalWrites();
    } finally {
      await session.endSession();
    }

    return res.status(200).json({
      success: true,
      message:
        skippedChanged > 0
          ? `Reversed ${reverted} task(s); skipped ${skippedChanged} task(s) that were modified after replacement.`
          : `Successfully reversed replacement and restored ${reverted} task(s).`,
      data: {
        replacement: {
          ...mapping.toObject(),
          affectedTasks: undefined,
          affectedTaskCount: mapping.affectedTasks.length,
        },
        reversalSummary: mapping.reversalSummary,
      },
    });
  } catch (error: any) {
    console.error('Error reversing employee replacement:', error);
    return res.status(500).json({ success: false, message: error?.message || 'Server Error' });
  }
};
