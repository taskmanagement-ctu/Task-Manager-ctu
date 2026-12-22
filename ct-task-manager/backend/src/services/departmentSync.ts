import Department from '../models/Department';
import User from '../models/User';
import VerifiedUser from '../models/VerifiedUser';
import Task from '../models/Task';
import {
  normalizeDepartmentName,
  formatDepartmentDisplayName,
  findMatchingDepartment,
} from '../utils/normalization';

/**
 * Scans the database and reconciles any historical data conflicts where
 * '&' and 'and', abbreviations, or irregular spacing created duplicate or mismatched
 * department records across Department, User, VerifiedUser, and Task collections.
 */
export const syncAndNormalizeDepartments = async (): Promise<void> => {
  try {
    const departments = await Department.find({});
    if (!departments || departments.length === 0) {
      return;
    }

    // 1. Ensure all departments have normalizedName and merge any existing duplicates
    const canonicalMap = new Map<string, typeof departments[0]>();

    for (const dept of departments) {
      const norm = normalizeDepartmentName(dept.name);
      
      if (!dept.normalizedName || dept.normalizedName !== norm) {
        dept.normalizedName = norm;
        dept.name = formatDepartmentDisplayName(dept.name);
        await dept.save();
      }

      if (!canonicalMap.has(norm)) {
        canonicalMap.set(norm, dept);
      } else {
        // A duplicate department already exists with equivalent '&' vs 'and' variation
        const canonical = canonicalMap.get(norm)!;
        console.log(
          `[DepartmentSync] Merging duplicate department "${dept.name}" into canonical "${canonical.name}"`
        );

        // Reassign all associated users, verified users, and tasks to the canonical department
        await User.updateMany(
          { department: dept.name },
          { $set: { department: canonical.name } }
        );
        await VerifiedUser.updateMany(
          { department: dept.name },
          { $set: { department: canonical.name } }
        );
        await Task.updateMany(
          { department: dept.name },
          { $set: { department: canonical.name } }
        );
        await Task.updateMany(
          { creatorDepartment: dept.name },
          { $set: { creatorDepartment: canonical.name } }
        );

        // Delete the redundant department record
        await Department.deleteOne({ _id: dept._id });
      }
    }

    // Refresh active canonical departments list after merging
    const activeDepts = await Department.find({});

    // 2. Reconcile all users whose department differs only by '&' vs 'and' or spacing
    const usersWithDept = await User.find({ department: { $ne: null } });
    for (const u of usersWithDept) {
      if (u.department) {
        const matched = findMatchingDepartment(activeDepts, u.department);
        if (matched && matched.name !== u.department) {
          console.log(
            `[DepartmentSync] Reconciled User "${u.name}" department: "${u.department}" -> "${matched.name}"`
          );
          u.department = matched.name;
          await u.save();
        }
      }
    }

    // 3. Reconcile verified users
    const verifiedUsersWithDept = await VerifiedUser.find({ department: { $ne: null } });
    for (const vu of verifiedUsersWithDept) {
      if (vu.department) {
        const matched = findMatchingDepartment(activeDepts, vu.department);
        if (matched && matched.name !== vu.department) {
          console.log(
            `[DepartmentSync] Reconciled VerifiedUser "${vu.universityId}" department: "${vu.department}" -> "${matched.name}"`
          );
          vu.department = matched.name;
          await vu.save();
        }
      }
    }

    // 4. Reconcile verified users designation & category (Faculty -> Teaching, Admin -> Non-Teaching, move job titles to designation)
    const allVerifiedUsers = await VerifiedUser.find({});
    for (const vu of allVerifiedUsers) {
      let changed = false;
      const currentCat = (vu.category || '').trim();
      const currentDesig = (vu.designation || '').trim();

      // If category has a known designation title (e.g. Professor, Trainer, etc.) and designation is empty
      if (currentCat && !currentDesig) {
        const lower = currentCat.toLowerCase();
        if (
          lower !== 'teaching' &&
          lower !== 'non-teaching' &&
          lower !== 'faculty' &&
          lower !== 'admin' &&
          lower !== 'staff' &&
          lower !== 'student'
        ) {
          // This category was actually a designation
          vu.designation = currentCat;
          if (
            lower.includes('professor') ||
            lower.includes('lecturer') ||
            lower.includes('faculty') ||
            lower.includes('teacher') ||
            lower.includes('trainer') ||
            lower.includes('instructor') ||
            lower.includes('dean') ||
            lower.includes('hod') ||
            lower.includes('chancellor')
          ) {
            vu.category = 'Teaching';
          } else {
            vu.category = 'Non-Teaching';
          }
          changed = true;
        }
      }

      // Convert legacy "Faculty" -> "Teaching", "Admin" / "Staff" -> "Non-Teaching"
      if (vu.category) {
        const lower = vu.category.trim().toLowerCase();
        if (lower === 'faculty' || lower === 'teaching') {
          if (vu.category !== 'Teaching') {
            vu.category = 'Teaching';
            changed = true;
          }
        } else if (lower === 'admin' || lower === 'staff' || lower === 'non-teaching' || lower === 'non_teaching') {
          if (vu.category !== 'Non-Teaching') {
            vu.category = 'Non-Teaching';
            changed = true;
          }
        }
      }

      if (changed) {
        await vu.save();
      }
    }

    // 5. Reconcile & backfill Task.department for historical department-wide visibility and handoffs
    const canonicalizeDept = (rawDept: string | null | undefined): string | null => {
      if (!rawDept || !rawDept.trim()) return null;
      const matched = findMatchingDepartment(activeDepts, rawDept);
      return matched ? matched.name : formatDepartmentDisplayName(rawDept);
    };

    const allUsersLean = await User.find({}).select('_id department role').lean();
    const userDeptMap = new Map<string, { department: string | null; role: string }>();
    for (const u of allUsersLean as any[]) {
      userDeptMap.set(u._id.toString(), {
        department: u.department ? canonicalizeDept(u.department) : null,
        role: u.role,
      });
    }

    const pickUserDept = (idVal: any, preferNonSuperAdmin = true): string | null => {
      if (!idVal) return null;
      const info = userDeptMap.get(idVal.toString());
      if (!info || !info.department) return null;
      if (preferNonSuperAdmin && info.role === 'super_admin') return null;
      return info.department;
    };

    const tasksToCheck = await Task.find({
      $or: [
        { department: null },
        { department: '' },
        { department: { $exists: false } },
      ],
    })
      .select('_id assignedTo delegatedTo coAssignees createdBy isSubtask parentTaskId department')
      .lean();

    if (tasksToCheck.length > 0) {
      const parentDeptMap = new Map<string, string>();
      const existingDeptTasks = await Task.find({
        isSubtask: { $ne: true },
        department: { $nin: [null, ''] },
      })
        .select('_id department')
        .lean();
      for (const et of existingDeptTasks as any[]) {
        const canon = canonicalizeDept(et.department);
        if (canon) parentDeptMap.set(et._id.toString(), canon);
      }

      const bulkOps: any[] = [];
      const resolveFromUsers = (t: any): string | null => {
        const candidates: any[] = [];
        if (t.delegatedTo) candidates.push(t.delegatedTo);
        if (t.assignedTo) candidates.push(t.assignedTo);
        if (Array.isArray(t.coAssignees)) candidates.push(...t.coAssignees);
        if (t.createdBy) candidates.push(t.createdBy);

        for (const cid of candidates) {
          const d = pickUserDept(cid, true);
          if (d) return d;
        }
        for (const cid of candidates) {
          const d = pickUserDept(cid, false);
          if (d) return d;
        }
        return null;
      };

      // Pass 1: main tasks
      for (const t of tasksToCheck as any[]) {
        if (t.isSubtask) continue;
        const resolved = resolveFromUsers(t);
        if (resolved) {
          parentDeptMap.set(t._id.toString(), resolved);
          bulkOps.push({
            updateOne: {
              filter: { _id: t._id },
              update: { $set: { department: resolved } },
            },
          });
        }
      }

      // Pass 2: subtasks (prefer assignee's dept, fallback to parent task dept)
      for (const t of tasksToCheck as any[]) {
        if (!t.isSubtask) continue;
        const userDept = resolveFromUsers(t);
        const parentDept = t.parentTaskId ? parentDeptMap.get(t.parentTaskId.toString()) || null : null;
        const resolved = userDept || parentDept;
        if (resolved) {
          bulkOps.push({
            updateOne: {
              filter: { _id: t._id },
              update: { $set: { department: resolved } },
            },
          });
        }
      }

      if (bulkOps.length > 0) {
        await Task.bulkWrite(bulkOps);
        console.log(`[DepartmentSync] Backfilled department on ${bulkOps.length} task(s).`);
      }
    }

    // Reconcile any existing Task.department values that differ only by '&' vs 'and' or spacing
    const tasksWithDept = await Task.find({ department: { $nin: [null, ''] } }).select('_id department').lean();
    const taskCanonOps: any[] = [];
    for (const t of tasksWithDept as any[]) {
      const matched = findMatchingDepartment(activeDepts, t.department);
      if (matched && matched.name !== t.department) {
        taskCanonOps.push({
          updateOne: {
            filter: { _id: t._id },
            update: { $set: { department: matched.name } },
          },
        });
      }
    }
    if (taskCanonOps.length > 0) {
      await Task.bulkWrite(taskCanonOps);
      console.log(`[DepartmentSync] Normalized department on ${taskCanonOps.length} task(s).`);
    }

    // 6. Backfill & normalize Task.creatorDepartment so replacement admins retain visibility & control
    // over all tasks created by their department's previous admins (including cross-department tasks).
    const tasksMissingCreatorDept = await Task.find({
      $or: [
        { creatorDepartment: null },
        { creatorDepartment: '' },
        { creatorDepartment: { $exists: false } },
      ],
    })
      .select('_id createdBy')
      .lean();

    if (tasksMissingCreatorDept.length > 0) {
      const creatorBackfillOps: any[] = [];
      for (const t of tasksMissingCreatorDept as any[]) {
        if (!t.createdBy) continue;
        const creatorInfo = userDeptMap.get(t.createdBy.toString());
        if (!creatorInfo || creatorInfo.role === 'super_admin' || !creatorInfo.department) continue;
        creatorBackfillOps.push({
          updateOne: {
            filter: { _id: t._id },
            update: { $set: { creatorDepartment: creatorInfo.department } },
          },
        });
      }
      if (creatorBackfillOps.length > 0) {
        await Task.bulkWrite(creatorBackfillOps);
        console.log(`[DepartmentSync] Backfilled creatorDepartment on ${creatorBackfillOps.length} task(s).`);
      }
    }

    const tasksWithCreatorDept = await Task.find({ creatorDepartment: { $nin: [null, ''] } })
      .select('_id creatorDepartment')
      .lean();
    const creatorDeptCanonOps: any[] = [];
    for (const t of tasksWithCreatorDept as any[]) {
      const matched = findMatchingDepartment(activeDepts, t.creatorDepartment);
      if (matched && matched.name !== t.creatorDepartment) {
        creatorDeptCanonOps.push({
          updateOne: {
            filter: { _id: t._id },
            update: { $set: { creatorDepartment: matched.name } },
          },
        });
      }
    }
    if (creatorDeptCanonOps.length > 0) {
      await Task.bulkWrite(creatorDeptCanonOps);
      console.log(`[DepartmentSync] Normalized creatorDepartment on ${creatorDeptCanonOps.length} task(s).`);
    }

    console.log('✅ [DepartmentSync] Department and Verified User category normalization complete.');
  } catch (err: any) {
    console.error('⚠️ [DepartmentSync] Error syncing department normalization:', err.message || err);
  }
};
