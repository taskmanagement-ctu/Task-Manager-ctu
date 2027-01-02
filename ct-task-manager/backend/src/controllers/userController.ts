import { Request, Response } from 'express';
import bcrypt from 'bcrypt';
import User, { PRIMARY_SUPER_ADMIN_ID } from '../models/User';
import StaffAssignment from '../models/StaffAssignment';
import Task from '../models/Task';
import VerifiedUser from '../models/VerifiedUser';
import Department from '../models/Department';
import {
  isValidUniversityId,
  isValidEmail,
  isValidPhone,
  normalizeUniversityId,
  normalizePhone,
} from '../utils/validators';
import {
  areDepartmentsEqual,
  findMatchingDepartment,
  formatDepartmentDisplayName,
  normalizeDepartmentName,
} from '../utils/normalization';
import {
  sendRolePromotionEmail,
  sendRoleDemotionEmail,
  sendSuperAdminPromotionEmail,
  sendSuperAdminTransferEmail,
  sendCrossDeptTaskPermissionGrantedEmail,
  sendCrossDeptTaskPermissionRevokedEmail,
} from '../services/emailService';
import { encryptCredential, decryptCredential } from '../utils/credentialVault';
import {
  findExistingDeptAdminForReplacement,
  getDepartmentAdminHandoffPreview,
  resolveCanonicalDepartmentName,
  transferDepartmentAdminOwnership,
} from '../services/departmentAdminHandoff';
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

// GET /api/users
export const getUsers = async (req: Request, res: Response) => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 10;
    const search = req.query.search as string;
    const role = req.query.role as string;
    const department = req.query.department as string;
    const status = req.query.status as string;
    const unassignedOnly = req.query.unassignedOnly === 'true';
    const operator = (req as any).user;

    const query: any = {};

    // Backend RBAC: Department Admins (without cross-dept task delegation privilege)
    // may only list users belonging to their own department.
    const isRestrictedDeptAdmin =
      operator?.role === 'department_admin' && !operator?.canCreateSuperAdminTasks;

    let effectiveDepartment = department;
    if (isRestrictedDeptAdmin) {
      const adminDept = (operator?.department || '').trim();
      if (!adminDept) {
        return res.status(200).json({
          success: true,
          data: {
            users: [],
            pagination: { page, limit, total: 0, totalPages: 0 },
          },
        });
      }
      if (
        department &&
        department !== 'All' &&
        !areDepartmentsEqual(department, adminDept)
      ) {
        return res.status(403).json({
          success: false,
          message: 'Forbidden. You can only view users belonging to your own department.',
        });
      }
      effectiveDepartment = adminDept;
    }

    // Search
    if (search) {
      const searchRegex = new RegExp(escapeRegexStr(search.trim()), 'i');
      query.$or = [
        { name: searchRegex },
        { email: searchRegex },
        { universityId: searchRegex },
      ];
    }

    // Role filter
    if (role && role !== 'All') {
      if (role.includes(',')) {
        query.role = { $in: role.split(',') };
      } else {
        query.role = role;
      }
    }

    // Department filter (normalized for '&' vs 'and', 'Dept.' vs 'Department', spacing)
    if (effectiveDepartment && effectiveDepartment !== 'All') {
      if (effectiveDepartment === 'Unassigned' || effectiveDepartment === 'None') {
        const unassignedCondition = {
          $or: [
            { department: null },
            { department: '' },
            { department: { $exists: false } },
          ],
        };
        appendAndCondition(query, unassignedCondition);
      } else {
        const canonical = await resolveCanonicalDepartmentName(effectiveDepartment);
        const deptStrings = Array.from(
          new Set([effectiveDepartment.trim(), ...(canonical ? [canonical] : [])])
        );
        const regexList: RegExp[] = [buildDepartmentRegex(effectiveDepartment)];
        if (canonical && canonical !== effectiveDepartment) {
          regexList.push(buildDepartmentRegex(canonical));
        }
        appendAndCondition(query, {
          $or: [
            { department: { $in: deptStrings } },
            ...regexList.map((rx) => ({ department: { $regex: rx } })),
          ],
        });
      }
    }

    // Status filter
    if (status && status !== 'All') {
      query.isActive = status === 'Active';
    }

    // Unassigned only filter & Roster status filter
    const rosterStatus = req.query.rosterStatus as string;
    if (unassignedOnly || rosterStatus === 'unassigned') {
      const activeAssignments = await StaffAssignment.find({ isActive: true }).select('staffId');
      const assignedStaffIds = activeAssignments.map(a => a.staffId);
      query._id = { $nin: assignedStaffIds };
      if (rosterStatus === 'unassigned') {
        query.role = 'staff';
      }
    } else if (rosterStatus === 'assigned') {
      const activeAssignments = await StaffAssignment.find({ isActive: true }).select('staffId');
      const assignedStaffIds = activeAssignments.map(a => a.staffId);
      query._id = { $in: assignedStaffIds };
    }

    // Protection: Hide Primary Super Admin (10001) and Executive Admins from non-primary/unauthorized users
    const isPrimarySuperAdmin = operator?.universityId === PRIMARY_SUPER_ADMIN_ID;
    const isExecutiveAdminUser = operator?.isExecutiveAdmin === true;

    const exclusionConditions: any[] = [];
    if (!isPrimarySuperAdmin) {
      exclusionConditions.push({ universityId: { $ne: PRIMARY_SUPER_ADMIN_ID } });
      if (!isExecutiveAdminUser) {
        exclusionConditions.push({ isExecutiveAdmin: { $ne: true } });
      }
    }

    if (exclusionConditions.length > 0) {
      for (const cond of exclusionConditions) {
        appendAndCondition(query, cond);
      }
    }

    const total = await User.countDocuments(query);
    const users = await User.find(query)
      .select('-passwordHash')
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit);

    // Fetch roster assignments for these fetched users
    const userIds = users.map((u) => u._id);
    const activeAssignments = await StaffAssignment.find({
      staffId: { $in: userIds },
      isActive: true,
    }).populate('adminId', 'name universityId email department role');

    // Also count assigned staff for department admins among fetched users
    const adminIds = users.filter((u) => u.role === 'department_admin').map((u) => u._id);
    const rosterCounts: Record<string, number> = {};
    if (adminIds.length > 0) {
      const counts = await StaffAssignment.aggregate([
        { $match: { adminId: { $in: adminIds }, isActive: true } },
        { $group: { _id: '$adminId', count: { $sum: 1 } } },
      ]);
      counts.forEach((c: any) => {
        rosterCounts[c._id.toString()] = c.count;
      });
    }

    const assignmentMap = new Map<string, any>();
    activeAssignments.forEach((assign: any) => {
      if (assign.staffId && assign.adminId) {
        const staffKey = assign.staffId._id ? assign.staffId._id.toString() : assign.staffId.toString();
        assignmentMap.set(staffKey, {
          assignmentId: assign._id,
          adminId: assign.adminId._id,
          adminName: assign.adminId.name,
          adminUniversityId: assign.adminId.universityId,
          adminDepartment: assign.adminId.department,
        });
      }
    });

    const enrichedUsers = users.map((u) => {
      const uObj: any = u.toObject();
      const assignInfo = assignmentMap.get(u._id.toString());
      if (u.role === 'staff') {
        uObj.rosterStatus = assignInfo ? 'assigned' : 'unassigned';
        uObj.assignedAdmin = assignInfo || null;
      } else if (u.role === 'department_admin') {
        uObj.rosterStatus = 'lead';
        uObj.rosterStaffCount = rosterCounts[u._id.toString()] || 0;
      } else if (u.role === 'super_admin') {
        uObj.rosterStatus = 'super_admin';
      }
      uObj.isPrimarySuperAdmin = u.universityId === PRIMARY_SUPER_ADMIN_ID;
      uObj.isExecutiveAdmin = u.isExecutiveAdmin === true;
      return uObj;
    });

    console.log('GET /api/users query:', query);
    console.log('GET /api/users result length:', enrichedUsers.length);

    return res.status(200).json({
      success: true,
      data: {
        users: enrichedUsers,
        pagination: {
          page,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
      },
    });
  } catch (error) {
    console.error('Error fetching users:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/users/directory-pool
// Returns eligible unassigned active staff with DB-backed global & per-department counts.
// Read-only visibility across departments for pool browsing; recruiting (POST /api/staff-assignments)
// remains strictly restricted to the Department Admin's own department.
export const getDirectoryPool = async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, parseInt(req.query.page as string, 10) || 1);
    const rawLimit = parseInt(req.query.limit as string, 10) || 24;
    const limit = Math.min(Math.max(1, rawLimit), 1000);
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const department = typeof req.query.department === 'string' ? req.query.department.trim() : 'All';
    const operator = (req as any).user;

    // 1. Exclude anyone who currently holds an active StaffAssignment
    const activeAssignments = await StaffAssignment.find({ isActive: true }).select('staffId').lean();
    const assignedStaffIds = activeAssignments.map((a: any) => a.staffId);

    const baseEligibleQuery: any = {
      role: 'staff',
      isActive: true,
      _id: { $nin: assignedStaffIds },
    };

    // Hide Primary Super Admin / Executive Admins defensively
    if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
      appendAndCondition(baseEligibleQuery, { universityId: { $ne: PRIMARY_SUPER_ADMIN_ID } });
      if (!operator?.isExecutiveAdmin) {
        appendAndCondition(baseEligibleQuery, { isExecutiveAdmin: { $ne: true } });
      }
    }

    // 2. Load canonical departments and compute accurate DB-backed global & per-department counts
    const [allDepts, eligibleSlim] = await Promise.all([
      Department.find({}).select('name normalizedName code').lean(),
      User.find(baseEligibleQuery).select('_id department').lean(),
    ]);

    const byDepartment: Record<string, number> = {};
    const deptNameSet = new Set<string>();
    for (const d of allDepts as any[]) {
      if (d.name && d.name.trim()) {
        deptNameSet.add(d.name.trim());
        byDepartment[d.name.trim()] = 0;
      }
    }

    let unassignedDeptCount = 0;
    for (const u of eligibleSlim as any[]) {
      const rawDept = (u.department || '').trim();
      if (!rawDept || rawDept.toLowerCase() === 'unassigned') {
        unassignedDeptCount += 1;
        continue;
      }
      const matched = findMatchingDepartment(allDepts as any[], rawDept);
      const canonical = matched ? matched.name : formatDepartmentDisplayName(rawDept);
      deptNameSet.add(canonical);
      byDepartment[canonical] = (byDepartment[canonical] || 0) + 1;
    }

    const globalTotal = eligibleSlim.length;
    const sortedDepartments = Array.from(deptNameSet).sort((a, b) => a.localeCompare(b));

    // 3. Apply department & search filters to the eligible pool query
    const filteredQuery: any = {
      ...baseEligibleQuery,
      ...(baseEligibleQuery.$and ? { $and: [...baseEligibleQuery.$and] } : {}),
    };

    if (department && department !== 'All') {
      if (department === 'Unassigned' || department === 'None') {
        appendAndCondition(filteredQuery, {
          $or: [
            { department: null },
            { department: '' },
            { department: { $exists: false } },
            { department: { $regex: /^\s*unassigned\s*$/i } },
          ],
        });
      } else {
        const matched = findMatchingDepartment(allDepts as any[], department);
        const canonical = matched ? matched.name : formatDepartmentDisplayName(department);
        const deptStrings = Array.from(new Set([department, canonical].filter(Boolean)));
        const regexList: RegExp[] = [buildDepartmentRegex(department)];
        if (canonical && canonical !== department) {
          regexList.push(buildDepartmentRegex(canonical));
        }
        appendAndCondition(filteredQuery, {
          $or: [
            { department: { $in: deptStrings } },
            ...regexList.map((rx) => ({ department: { $regex: rx } })),
          ],
        });
      }
    }

    if (search) {
      const rx = new RegExp(escapeRegexStr(search), 'i');
      appendAndCondition(filteredQuery, {
        $or: [
          { name: rx },
          { email: rx },
          { universityId: rx },
          { department: rx },
        ],
      });
    }

    const total = await User.countDocuments(filteredQuery);
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);

    const rawUsers = await User.find(filteredQuery)
      .select('_id universityId name email phone department role isActive createdAt')
      .sort({ name: 1, universityId: 1 })
      .skip((safePage - 1) * limit)
      .limit(limit)
      .lean();

    const isSuperAdmin = operator?.role === 'super_admin';
    const operatorDept = (operator?.department || '').trim();

    const users = (rawUsers as any[]).map((u) => ({
      ...u,
      id: u._id.toString(),
      rosterStatus: 'unassigned',
      canRecruit:
        isSuperAdmin ||
        Boolean(operatorDept && u.department && areDepartmentsEqual(operatorDept, u.department)),
    }));

    return res.status(200).json({
      success: true,
      data: {
        users,
        pagination: {
          page: safePage,
          limit,
          total,
          totalPages: Math.ceil(total / limit),
        },
        counts: {
          globalTotal,
          unassignedDeptCount,
          byDepartment,
        },
        departments: sortedDepartments,
      },
    });
  } catch (error) {
    console.error('Error fetching directory pool:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/users/stats
export const getUserStats = async (req: Request, res: Response) => {
  try {
    const operator = (req as any).user;
    const isPrimarySuperAdmin = operator?.universityId === PRIMARY_SUPER_ADMIN_ID;
    const isExecutiveAdminUser = operator?.isExecutiveAdmin === true;

    const baseFilter: any = {};
    if (!isPrimarySuperAdmin) {
      const exclusions: any[] = [{ universityId: { $ne: PRIMARY_SUPER_ADMIN_ID } }];
      if (!isExecutiveAdminUser) {
        exclusions.push({ isExecutiveAdmin: { $ne: true } });
      }
      baseFilter.$and = exclusions;
    }

    const totalUsers = await User.countDocuments(baseFilter);
    const activeUsers = await User.countDocuments({ ...baseFilter, isActive: true });
    const inactiveUsers = await User.countDocuments({ ...baseFilter, isActive: false });
    const superAdmins = await User.countDocuments({ ...baseFilter, role: 'super_admin' });
    const departmentAdmins = await User.countDocuments({ ...baseFilter, role: 'department_admin' });
    const staff = await User.countDocuments({ ...baseFilter, role: 'staff' });

    const superAdminUsers = await User.find({ ...baseFilter, role: 'super_admin' })
      .select('universityId name email phone department isActive createdAt isExecutiveAdmin')
      .lean();

    const superAdminList = superAdminUsers.map((sa: any) => ({
      id: sa._id?.toString(),
      _id: sa._id?.toString(),
      universityId: sa.universityId,
      name: sa.name,
      email: sa.email,
      phone: sa.phone,
      department: sa.department,
      isActive: sa.isActive,
      isPrimary: sa.universityId === PRIMARY_SUPER_ADMIN_ID,
      isExecutive: sa.isExecutiveAdmin === true,
      createdAt: sa.createdAt,
    }));

    return res.status(200).json({
      success: true,
      data: {
        totalUsers,
        activeUsers,
        inactiveUsers,
        superAdmins,
        departmentAdmins,
        staff,
        superAdminList,
      },
    });
  } catch (error) {
    console.error('Error fetching user stats:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// GET /api/users/:id
export const getUserById = async (req: Request, res: Response) => {
  try {
    const isPrimarySuperAdmin = (req as any).user?.universityId === PRIMARY_SUPER_ADMIN_ID;
    const user = await User.findById(req.params.id).select('-passwordHash');
    if (!user || (!isPrimarySuperAdmin && user.universityId === PRIMARY_SUPER_ADMIN_ID)) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }
    return res.status(200).json({ success: true, data: { user } });
  } catch (error) {
    console.error('Error fetching user by id:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/users/:id/role
export const updateUserRole = async (req: Request, res: Response) => {
  try {
    const { role, department, transferDirectPending } = req.body;
    const shouldTransferDirectPending = transferDirectPending !== false;
    const userId = req.params.id;
    const operator = (req as any).user;

    // Validate role
    const validRoles = ['super_admin', 'department_admin', 'staff'];
    if (!validRoles.includes(role)) {
      return res.status(400).json({ success: false, message: 'Invalid role.' });
    }

    const userToUpdate = await User.findById(userId);
    if (!userToUpdate) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Safety 1: Primary Super Admin (10001) cannot be demoted or removed
    if (userToUpdate.universityId === PRIMARY_SUPER_ADMIN_ID) {
      if (role !== 'super_admin') {
        return res.status(400).json({
          success: false,
          message: `Primary Super Admin (${PRIMARY_SUPER_ADMIN_ID}) cannot be demoted or removed.`,
        });
      }
      if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        return res.status(403).json({
          success: false,
          message: 'Only the Primary Super Admin can modify their own account.',
        });
      }
    }

    // Safety 1b: Executive Admin cannot be demoted or modified by delegated super admins
    if (userToUpdate.isExecutiveAdmin) {
      if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID && operator?._id?.toString() !== userToUpdate._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Executive Admin accounts can only be managed by the Primary Super Admin.',
        });
      }
    }

    // Safety 2: Prevent removing the last super admin & secondary admin cannot unilaterally demote another super admin
    if (userToUpdate.role === 'super_admin' && role !== 'super_admin') {
      const superAdminCount = await User.countDocuments({ role: 'super_admin' });
      if (superAdminCount <= 1) {
        return res.status(400).json({
          success: false,
          message: 'At least one Super Admin must remain.',
        });
      }
      if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID && operator?._id?.toString() !== userToUpdate._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Only the Primary Super Admin can change another Super Admin\'s role.',
        });
      }
    }

    const oldRole = userToUpdate.role;
    let demotedSuperAdminInfo: any = null;

    // 3. Super Admin promotion logic:
    // If promoting a user to super_admin:
    if (role === 'super_admin' && userToUpdate.role !== 'super_admin') {
      // If the operator who makes this change is NOT 10001 (e.g. 26214):
      // The operator steps down from super_admin to staff, transferring the mantle to userToUpdate!
      // But if operator IS 10001, 10001 stays super_admin AND userToUpdate also becomes super_admin!
      if (operator && operator.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        const promoterUser = await User.findById(operator._id);
        if (promoterUser && promoterUser.role === 'super_admin' && promoterUser.universityId !== userToUpdate.universityId) {
          promoterUser.role = 'staff';
          if (promoterUser.baseDepartment && promoterUser.department !== promoterUser.baseDepartment) {
            promoterUser.department = promoterUser.baseDepartment;
          }
          await promoterUser.save();
          demotedSuperAdminInfo = promoterUser;

          sendSuperAdminTransferEmail(
            promoterUser.email,
            promoterUser.name,
            promoterUser.universityId,
            userToUpdate.name
          ).catch((err) => console.error('Error sending Super Admin transfer email:', err));
        }
      }

      // Deactivate any subordinate staff assignment for userToUpdate
      await StaffAssignment.updateMany(
        { staffId: userToUpdate._id, isActive: true },
        { $set: { isActive: false } }
      );
    }

    userToUpdate.role = role;
    
    // Check candidate's current active staff assignment to see who their admin is
    const candidateAssignment = await StaffAssignment.findOne({ staffId: userToUpdate._id, isActive: true });
    let previousAdminFromAssignment: any = null;
    if (candidateAssignment) {
      previousAdminFromAssignment = await User.findById(candidateAssignment.adminId);
    }

    // If promoting to department_admin, preserve their current baseDepartment first
    if (role === 'department_admin' && !userToUpdate.baseDepartment) {
      userToUpdate.baseDepartment = userToUpdate.department || null;
    }

    // Update department if provided or infer from previous admin if promoting to department_admin
    if (department !== undefined && department !== null && String(department).trim() !== '') {
      const canonical = await resolveCanonicalDepartmentName(String(department).trim());
      userToUpdate.department = canonical || String(department).trim();
    } else if (role === 'department_admin' && !userToUpdate.department && previousAdminFromAssignment?.department) {
      const canonical = await resolveCanonicalDepartmentName(previousAdminFromAssignment.department);
      userToUpdate.department = canonical || previousAdminFromAssignment.department;
    }
    
    await userToUpdate.save();

    let existingAdmin: any = null;
    let handoffSummary: any = null;

    // Handle Single Admin Per Department rule, Team Transfer, and Audit-Safe Active Task Handoff
    if (role === 'department_admin') {
      const targetDept = userToUpdate.department;

      if (targetDept) {
        existingAdmin = await findExistingDeptAdminForReplacement(targetDept, userToUpdate._id);
      }

      if (!existingAdmin && previousAdminFromAssignment && previousAdminFromAssignment.role === 'department_admin' && previousAdminFromAssignment._id.toString() !== userToUpdate._id.toString()) {
        existingAdmin = previousAdminFromAssignment;
      }

      const resolvedTargetDept = targetDept || existingAdmin?.department || null;

      if (resolvedTargetDept) {
        handoffSummary = await transferDepartmentAdminOwnership({
          oldAdmin: existingAdmin,
          newAdmin: userToUpdate,
          targetDepartment: resolvedTargetDept,
          actorId: (req as any).user?._id || userToUpdate._id,
          transferDirectPending: shouldTransferDirectPending,
        });
      } else {
        // Deactivate new admin's own subordinate staff assignment if promoted without a department
        await StaffAssignment.updateMany(
          { staffId: userToUpdate._id, isActive: true },
          { $set: { isActive: false } }
        );
      }

      if (existingAdmin) {
        // Send demotion notification to the replaced admin
        sendRoleDemotionEmail(
          existingAdmin.email,
          existingAdmin.name,
          existingAdmin.universityId,
          existingAdmin.department
        ).catch((err) => console.error('Error sending demotion email to previous admin:', err));
      }
    }

    // Cascading side-effects for Staff Assignment
    if (oldRole === 'department_admin' && role !== 'department_admin') {
      if (userToUpdate.canCreateSuperAdminTasks) {
        userToUpdate.canCreateSuperAdminTasks = false;
      }
      // If manually demoted without replacement, revert department to baseDepartment
      if (userToUpdate.baseDepartment && userToUpdate.department !== userToUpdate.baseDepartment) {
        userToUpdate.department = userToUpdate.baseDepartment;
        await userToUpdate.save();
      }

      // Deactivate all staff assignments where this user was the admin
      await StaffAssignment.updateMany(
        { adminId: userId, isActive: true },
        { $set: { isActive: false } }
      );
    } else if (oldRole === 'staff' && role !== 'staff') {
      // Deactivate any active staff assignment for this staff
      await StaffAssignment.updateMany(
        { staffId: userId, isActive: true },
        { $set: { isActive: false } }
      );
    }

    // Trigger promotion email if user was promoted to super_admin or department_admin
    if (oldRole !== 'super_admin' && role === 'super_admin') {
      sendSuperAdminPromotionEmail(
        userToUpdate.email,
        userToUpdate.name,
        userToUpdate.universityId,
        (req as any).user?.name || ((req as any).user?.universityId === PRIMARY_SUPER_ADMIN_ID ? 'Primary Super Admin (10001)' : 'Super Admin')
      ).catch((err) => console.error('Error sending super admin promotion email:', err));
    } else if (oldRole !== 'department_admin' && role === 'department_admin') {
      sendRolePromotionEmail(
        userToUpdate.email,
        userToUpdate.name,
        userToUpdate.universityId,
        userToUpdate.department,
        (req as any).user?.name
      ).catch((err) => console.error('Error sending promotion email:', err));
    } else if (oldRole === 'department_admin' && role === 'staff') {
      // Trigger demotion email if user was directly demoted to staff
      sendRoleDemotionEmail(
        userToUpdate.email,
        userToUpdate.name,
        userToUpdate.universityId,
        userToUpdate.department
      ).catch((err) => console.error('Error sending demotion email:', err));
    }

    let successMessage = 'User role updated successfully.';
    if (role === 'super_admin') {
      if (demotedSuperAdminInfo) {
        successMessage = `Successfully promoted ${userToUpdate.name} (${userToUpdate.universityId}) to Super Admin. Your Super Admin privileges were transferred to them, and your account has reverted to Staff.`;
      } else {
        successMessage = `Successfully appointed ${userToUpdate.name} (${userToUpdate.universityId}) as Super Admin. Primary Super Admin (${PRIMARY_SUPER_ADMIN_ID}) remains active.`;
      }
    } else if (existingAdmin) {
      const taskSummaryParts: string[] = [];
      if (handoffSummary?.transferredStaffCount) taskSummaryParts.push(`${handoffSummary.transferredStaffCount} team member(s)`);
      if (handoffSummary?.transferredAssignedTasksCount) taskSummaryParts.push(`${handoffSummary.transferredAssignedTasksCount} active task(s)`);
      if (handoffSummary?.transferredReviewsCount) taskSummaryParts.push(`${handoffSummary.transferredReviewsCount} pending review(s)`);
      const summaryText = taskSummaryParts.length > 0 ? ` Handed over ${taskSummaryParts.join(', ')}.` : '';
      successMessage = `Successfully promoted ${userToUpdate.name} to Department Admin. Replaced previous admin ${existingAdmin.name}.${summaryText}`;
    }

    return res.status(200).json({
      success: true,
      message: successMessage,
      data: {
        user: await User.findById(userId).select('-passwordHash'),
        handoff: handoffSummary,
      },
    });
  } catch (error) {
    console.error('Error updating user role:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/users/:id/status
export const updateUserStatus = async (req: Request, res: Response) => {
  try {
    const { isActive } = req.body;
    const userId = req.params.id;

    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ success: false, message: 'Invalid status value.' });
    }

    const userToUpdate = await User.findById(userId);
    if (!userToUpdate) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Safety 1: Primary Super Admin (10001) cannot be deactivated
    if (userToUpdate.universityId === PRIMARY_SUPER_ADMIN_ID) {
      if (!isActive) {
        return res.status(400).json({
          success: false,
          message: `Primary Super Admin (${PRIMARY_SUPER_ADMIN_ID}) account cannot be deactivated.`,
        });
      }
      if ((req as any).user?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        return res.status(403).json({
          success: false,
          message: 'Only the Primary Super Admin can modify their own status.',
        });
      }
    }

    // Safety 1b: Executive Admin accounts cannot be deactivated by delegated super admins
    if (userToUpdate.isExecutiveAdmin) {
      if ((req as any).user?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        return res.status(403).json({
          success: false,
          message: 'Executive Admin accounts can only be deactivated by the Primary Super Admin.',
        });
      }
    }

    // Safety 2: Prevent deactivating the last active super admin & secondary admin cannot deactivate super admins
    if (userToUpdate.role === 'super_admin' && !isActive) {
      const superAdminCount = await User.countDocuments({ role: 'super_admin', isActive: true });
      if (superAdminCount <= 1) {
        return res.status(400).json({
          success: false,
          message: 'At least one active Super Admin must remain.',
        });
      }
      if ((req as any).user?.universityId !== PRIMARY_SUPER_ADMIN_ID && (req as any).user?._id?.toString() !== userToUpdate._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Only the Primary Super Admin can deactivate another Super Admin.',
        });
      }
    }

    userToUpdate.isActive = isActive;
    await userToUpdate.save();

    // Cascading side-effects
    if (!isActive) {
      if (userToUpdate.role === 'department_admin') {
        await StaffAssignment.updateMany(
          { adminId: userId, isActive: true },
          { $set: { isActive: false } }
        );
      } else if (userToUpdate.role === 'staff') {
        await StaffAssignment.updateMany(
          { staffId: userId, isActive: true },
          { $set: { isActive: false } }
        );
      }
    }

    return res.status(200).json({
      success: true,
      message: `User ${isActive ? 'activated' : 'deactivated'} successfully.`,
      data: { user: await User.findById(userId).select('-passwordHash') },
    });
  } catch (error) {
    console.error('Error updating user status:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// DELETE /api/users/:id
// Permanently delete user from the database
export const deleteUser = async (req: Request, res: Response) => {
  try {
    const userId = req.params.id;
    const requestingUser = req.user;

    // Prevent deleting own account
    if (requestingUser && (requestingUser._id?.toString() === userId || requestingUser.id === userId)) {
      return res.status(400).json({
        success: false,
        message: 'You cannot delete your own account.',
      });
    }

    const userToDelete = await User.findById(userId);
    if (!userToDelete) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    // Safety 1: Primary Super Admin (10001) cannot be deleted
    if (userToDelete.universityId === PRIMARY_SUPER_ADMIN_ID) {
      return res.status(400).json({
        success: false,
        message: `Primary Super Admin (${PRIMARY_SUPER_ADMIN_ID}) account cannot be deleted.`,
      });
    }

    // Safety 1b: Executive Admin accounts can only be deleted by Primary Super Admin (10001)
    if (userToDelete.isExecutiveAdmin) {
      if (requestingUser?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        return res.status(403).json({
          success: false,
          message: 'Executive Admin accounts can only be deleted by the Primary Super Admin.',
        });
      }
    }

    // Safety 2: Prevent deleting the last active Super Admin & secondary admin cannot delete another super admin
    if (userToDelete.role === 'super_admin') {
      const superAdminCount = await User.countDocuments({ role: 'super_admin' });
      if (superAdminCount <= 1) {
        return res.status(400).json({
          success: false,
          message: 'Cannot delete the last remaining Super Admin account.',
        });
      }
      if (requestingUser?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        return res.status(403).json({
          success: false,
          message: 'Only the Primary Super Admin can delete a Super Admin account.',
        });
      }
    }

    // Cascading cleanups:
    // 1. Staff assignments: delete assignments associated with this user
    await StaffAssignment.deleteMany({
      $or: [{ staffId: userId }, { adminId: userId }],
    });

    // 2. VerifiedUser: mark as unregistered so pre-authorization record remains accurate
    await VerifiedUser.updateMany(
      { $or: [{ registeredUserId: userId }, { universityId: userToDelete.universityId }] },
      { $set: { isRegistered: false, registeredUserId: null } }
    );

    // 3. Delete user document from database
    await User.findByIdAndDelete(userId);

    return res.status(200).json({
      success: true,
      message: `User "${userToDelete.name}" was permanently deleted from the database.`,
    });
  } catch (error: any) {
    console.error('Error deleting user:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// GET /api/users/profile or GET /api/users/profile/:id
export const getUserProfile = async (req: Request, res: Response) => {
  try {
    const targetUserId = req.params.id || req.user._id;
    const user = await User.findById(targetUserId).select('-passwordHash');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Find all tasks where this user was the performer/credited completer
    const completedTasks = await Task.find({
      $or: [
        { ratedUser: user._id },
        { 'individualRatings.user': user._id },
        { assignedTo: user._id, status: 'approved' },
        { delegatedTo: user._id, status: 'approved' },
        { coAssignees: user._id, status: 'approved' }
      ]
    })
    .populate('ratedBy', 'name role universityId')
    .populate('individualRatings.ratedBy', 'name role universityId')
    .sort({ ratedAt: -1, completedAt: -1, updatedAt: -1 });

    // Deduplicate tasks by _id
    const taskMap = new Map();
    completedTasks.forEach(t => {
      taskMap.set(t._id.toString(), t);
    });
    const allUserTasks = Array.from(taskMap.values());

    const totalCompleted = allUserTasks.filter(t => t.status === 'approved' || t.completedAt).length;
    
    // On-time calculation
    let onTimeCount = 0;
    let overdueCount = 0;
    allUserTasks.forEach(t => {
      if (t.completedAt && t.deadline) {
        const completedTime = new Date(t.completedAt).getTime();
        const deadlineTime = new Date(t.deadline).getTime();
        if (completedTime <= deadlineTime) {
          onTimeCount++;
        } else {
          overdueCount++;
        }
      }
    });

    // Rating calculations (individual per-member rating when present, else legacy attribution)
    const userIdStr = user._id.toString();
    const ratedEntries = allUserTasks
      .map(t => ({ task: t, extracted: getUserRatingFromTask(t, userIdStr) }))
      .filter((item): item is { task: any; extracted: NonNullable<ReturnType<typeof getUserRatingFromTask>> } => item.extracted !== null);
    const totalRatings = ratedEntries.length;
    const ratingSum = ratedEntries.reduce((acc, item) => acc + item.extracted.rating, 0);
    const averageRating = totalRatings > 0 ? Number((ratingSum / totalRatings).toFixed(1)) : 0;

    const ratingDistribution = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
    ratedEntries.forEach(({ extracted }) => {
      const r = Math.min(5, Math.max(1, Math.round(extracted.rating)));
      if (ratingDistribution[r as keyof typeof ratingDistribution] !== undefined) {
        ratingDistribution[r as keyof typeof ratingDistribution]++;
      }
    });

    const reviews = ratedEntries.map(({ task: t, extracted }) => ({
      taskId: t._id,
      customTaskId: t.taskId,
      title: t.title,
      rating: extracted.rating,
      feedback: extracted.feedback || '',
      ratedAt: extracted.ratedAt || t.completedAt || t.updatedAt,
      ratedBy: extracted.ratedBy ? {
        name: (extracted.ratedBy as any).name,
        role: (extracted.ratedBy as any).role,
        universityId: (extracted.ratedBy as any).universityId
      } : null
    }));

    // Department Stats and Leaderboard Calculation (if user belongs to a department)
    let departmentStats: any = null;
    if (user.department && user.role !== 'super_admin') {
      try {
        const allDeptUsers = await User.find({ isActive: true }).select('_id name role department universityId phone email');
        const deptMembers = allDeptUsers.filter((u: any) => areDepartmentsEqual(u.department, user.department));
        
        // Fetch tasks for all active department users across the university to compute rankings
        const allActiveUserIds = allDeptUsers.map((u: any) => u._id);
        const deptTasks = await Task.find({
          $or: [
            { assignedTo: { $in: allActiveUserIds } },
            { delegatedTo: { $in: allActiveUserIds } },
            { coAssignees: { $in: allActiveUserIds } },
            { ratedUser: { $in: allActiveUserIds } },
            { 'individualRatings.user': { $in: allActiveUserIds } }
          ]
        }).select('assignedTo delegatedTo coAssignees ratedUser status rating completedAt deadline individualRatings');

        // Group ratings by department for rank calculation
        const allDeptScores: { [dept: string]: { sum: number, count: number, completed: number } } = {};
        allDeptUsers.forEach((u: any) => {
          if (u.role === 'super_admin' || !u.department) return;
          if (!allDeptScores[u.department]) {
            allDeptScores[u.department] = { sum: 0, count: 0, completed: 0 };
          }
        });

        // Compute member stats for current user's department
        const memberStatsList: any[] = [];
        let curDeptRatingSum = 0;
        let curDeptRatingCount = 0;
        let curDeptCompleted = 0;

        deptMembers.forEach((member: any) => {
          const mid = member._id.toString();
          const mTasks = deptTasks.filter(t => {
            const hasIndivEntry = Array.isArray(t.individualRatings) && t.individualRatings.some(
              (ir: any) => (ir?.user?._id || ir?.user)?.toString() === mid
            );
            if (hasIndivEntry) return true;
            const completerId = t.ratedUser ? t.ratedUser.toString() : (t.delegatedTo ? t.delegatedTo.toString() : (t.assignedTo ? t.assignedTo.toString() : null));
            return completerId === mid;
          });

          const mCompleted = mTasks.filter(t => t.status === 'approved' || t.completedAt).length;
          const mRatings = mTasks
            .map(t => getUserRatingFromTask(t, mid))
            .filter((r): r is NonNullable<typeof r> => r !== null);
          const mRatingSum = mRatings.reduce((acc, r) => acc + r.rating, 0);
          const mRatingCount = mRatings.length;
          const mAvg = mRatingCount > 0 ? Number((mRatingSum / mRatingCount).toFixed(1)) : 0;

          let onTime = 0;
          let finished = 0;
          mTasks.forEach(t => {
            if (t.completedAt && t.deadline) {
              finished++;
              if (new Date(t.completedAt).getTime() <= new Date(t.deadline).getTime()) {
                onTime++;
              }
            }
          });

          memberStatsList.push({
            _id: member._id,
            name: member.name,
            universityId: member.universityId || '',
            role: member.role,
            department: member.department,
            totalCompleted: mCompleted,
            totalRatings: mRatingCount,
            averageRating: mAvg,
            onTimePercentage: finished > 0 ? Math.round((onTime / finished) * 100) : 100,
            rank: 0
          });

          curDeptRatingSum += mRatingSum;
          curDeptRatingCount += mRatingCount;
          curDeptCompleted += mCompleted;
        });

        // Sort department members: Admin on top, then Staff by rating desc, totalRatings desc, totalCompleted desc
        memberStatsList.sort((a: any, b: any) => {
          if (a.role === 'department_admin' && b.role !== 'department_admin') return -1;
          if (b.role === 'department_admin' && a.role !== 'department_admin') return 1;
          if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
          if (b.totalRatings !== a.totalRatings) return b.totalRatings - a.totalRatings;
          if (b.totalCompleted !== a.totalCompleted) return b.totalCompleted - a.totalCompleted;
          return a.name.localeCompare(b.name);
        });

        let staffRank = 1;
        memberStatsList.forEach((m: any) => {
          if (m.role === 'staff') {
            m.rank = staffRank++;
          }
        });

        // Compute scores for all departments to get current department rank
        allDeptUsers.forEach((u: any) => {
          if (u.role === 'super_admin' || !u.department) return;
          const uid = u._id.toString();
          const uTasks = deptTasks.filter(t => {
            const hasIndivEntry = Array.isArray(t.individualRatings) && t.individualRatings.some(
              (ir: any) => (ir?.user?._id || ir?.user)?.toString() === uid
            );
            if (hasIndivEntry) return true;
            const completerId = t.ratedUser ? t.ratedUser.toString() : (t.delegatedTo ? t.delegatedTo.toString() : (t.assignedTo ? t.assignedTo.toString() : null));
            return completerId === uid;
          });
          const uRatings = uTasks
            .map(t => getUserRatingFromTask(t, uid))
            .filter((r): r is NonNullable<typeof r> => r !== null);
          const uSum = uRatings.reduce((acc, r) => acc + r.rating, 0);
          const uCount = uRatings.length;
          const uComp = uTasks.filter(t => t.status === 'approved' || t.completedAt).length;

          if (allDeptScores[u.department]) {
            allDeptScores[u.department].sum += uSum;
            allDeptScores[u.department].count += uCount;
            allDeptScores[u.department].completed += uComp;
          }
        });

        const deptRankings = Object.keys(allDeptScores).map(dName => {
          const s = allDeptScores[dName];
          return {
            department: dName,
            averageRating: s.count > 0 ? Number((s.sum / s.count).toFixed(1)) : 0,
            completed: s.completed
          };
        });

        deptRankings.sort((a, b) => {
          if (b.averageRating !== a.averageRating) return b.averageRating - a.averageRating;
          return b.completed - a.completed;
        });

        const rankIndex = deptRankings.findIndex(d => areDepartmentsEqual(d.department, user.department));
        const deptRank = rankIndex !== -1 ? rankIndex + 1 : 1;

        departmentStats = {
          department: user.department,
          averageRating: curDeptRatingCount > 0 ? Number((curDeptRatingSum / curDeptRatingCount).toFixed(1)) : 0,
          totalRatings: curDeptRatingCount,
          totalMembers: deptMembers.length,
          totalCompleted: curDeptCompleted,
          rank: deptRank,
          totalDepartments: deptRankings.length,
          leaderboard: memberStatsList
        };
      } catch (deptErr) {
        console.error('Error computing department stats:', deptErr);
      }
    }

    return res.status(200).json({
      success: true,
      data: {
        user,
        performance: {
          totalCompleted,
          onTimeCount,
          overdueCount,
          onTimePercentage: totalCompleted > 0 ? Math.round((onTimeCount / totalCompleted) * 100) : 100,
          totalRatings,
          averageRating,
          ratingDistribution,
          reviews
        },
        departmentStats
      }
    });
  } catch (error) {
    console.error('Error fetching user profile:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PATCH /api/users/profile
export const updateUserProfile = async (req: Request, res: Response) => {
  try {
    const { department, phone, name } = req.body;
    const userId = req.user._id;

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    if (department !== undefined) {
      if (department) {
        const allDepts = await Department.find({}).lean();
        const matched = findMatchingDepartment(allDepts, String(department).trim());
        user.department = matched ? matched.name : formatDepartmentDisplayName(String(department).trim());
      } else {
        user.department = null;
      }
    }
    if (phone !== undefined && phone) user.phone = String(phone).trim();
    if (name !== undefined && name) user.name = String(name).trim();

    await user.save();

    return res.status(200).json({
      success: true,
      message: 'Profile updated successfully',
      data: { user: await User.findById(userId).select('-passwordHash') }
    });
  } catch (error) {
    console.error('Error updating user profile:', error);
    return res.status(500).json({ success: false, message: 'Server Error' });
  }
};

// PUT /api/users/:id
// Super Admin updates a registered user's details
export const updateUserAdmin = async (req: Request, res: Response) => {
  try {
    const userId = req.params.id;
    let { name, email, phone, universityId, department, role } = req.body;

    const user = await User.findById(userId);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const previousUniversityId = user.universityId;
    const operator = (req as any).user;

    // Safety: Protect Primary Super Admin (10001)
    if (user.universityId === PRIMARY_SUPER_ADMIN_ID) {
      if (role && role !== 'super_admin') {
        return res.status(400).json({
          success: false,
          message: `Primary Super Admin (${PRIMARY_SUPER_ADMIN_ID}) cannot be demoted or removed.`,
        });
      }
      if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
        return res.status(403).json({
          success: false,
          message: 'Only the Primary Super Admin can modify their own account details.',
        });
      }
    }

    // Safety: Protect Executive Admin
    if (user.isExecutiveAdmin) {
      if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID && operator?._id?.toString() !== user._id.toString()) {
        return res.status(403).json({
          success: false,
          message: 'Executive Admin accounts can only be modified by the Primary Super Admin.',
        });
      }
    }

    // Validate universityId if changed
    if (universityId) {
      universityId = normalizeUniversityId(universityId);
      if (!isValidUniversityId(universityId)) {
        return res.status(400).json({
          success: false,
          message: 'University ID must contain between 3 and 5 digits.',
        });
      }
      if (universityId !== user.universityId) {
        const existingUser = await User.findOne({ universityId, _id: { $ne: userId } });
        if (existingUser) {
          return res.status(400).json({
            success: false,
            message: `Another user with University ID "${universityId}" already exists.`,
          });
        }
      }
      user.universityId = universityId;
    }

    // Validate email if changed
    if (email) {
      const normalizedEmail = String(email).toLowerCase().trim();
      if (!isValidEmail(normalizedEmail)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid email address format.',
        });
      }
      if (normalizedEmail !== user.email) {
        const existingEmail = await User.findOne({ email: normalizedEmail, _id: { $ne: userId } });
        if (existingEmail) {
          return res.status(400).json({
            success: false,
            message: `Another user with email "${normalizedEmail}" already exists.`,
          });
        }
      }
      user.email = normalizedEmail;
    }

    // Validate phone if provided
    if (phone !== undefined) {
      const normalizedPhone = normalizePhone(phone);
      if (normalizedPhone !== '-' && !isValidPhone(normalizedPhone)) {
        return res.status(400).json({
          success: false,
          message: 'Invalid phone number format. Must contain 10 digits.',
        });
      }
      user.phone = normalizedPhone;
    }

    if (name) {
      user.name = String(name).trim();
    }

    // Department
    if (department !== undefined) {
      if (department) {
        const allDepts = await Department.find({}).lean();
        const matched = findMatchingDepartment(allDepts, String(department).trim());
        user.department = matched ? matched.name : formatDepartmentDisplayName(String(department).trim());
      } else {
        user.department = null;
      }
    }

    // Role
    let roleChanged = false;
    const oldRole = user.role;
    let demotedSuperAdminInfo: any = null;

    if (role && role !== user.role) {
      const validRoles = ['super_admin', 'department_admin', 'staff'];
      if (!validRoles.includes(role)) {
        return res.status(400).json({ success: false, message: 'Invalid role.' });
      }

      // Prevent removing the last super admin & secondary admin cannot unilaterally demote another super admin
      if (user.role === 'super_admin' && role !== 'super_admin') {
        const superAdminCount = await User.countDocuments({ role: 'super_admin' });
        if (superAdminCount <= 1) {
          return res.status(400).json({
            success: false,
            message: 'At least one Super Admin must remain.',
          });
        }
        if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID && operator?._id?.toString() !== user._id.toString()) {
          return res.status(403).json({
            success: false,
            message: 'Only the Primary Super Admin can change another Super Admin\'s role.',
          });
        }
      }

      // If promoting to super_admin
      if (role === 'super_admin' && user.role !== 'super_admin') {
        if (operator && operator.universityId !== PRIMARY_SUPER_ADMIN_ID) {
          const promoterUser = await User.findById(operator._id);
          if (promoterUser && promoterUser.role === 'super_admin' && promoterUser.universityId !== user.universityId) {
            promoterUser.role = 'staff';
            if (promoterUser.baseDepartment && promoterUser.department !== promoterUser.baseDepartment) {
              promoterUser.department = promoterUser.baseDepartment;
            }
            await promoterUser.save();
            demotedSuperAdminInfo = promoterUser;

            sendSuperAdminTransferEmail(
              promoterUser.email,
              promoterUser.name,
              promoterUser.universityId,
              user.name
            ).catch((err) => console.error('Error sending Super Admin transfer email:', err));
          }
        }

        // Clean up staff assignments
        await StaffAssignment.updateMany(
          { staffId: user._id, isActive: true },
          { $set: { isActive: false } }
        );
        if (user.role === 'department_admin') {
          await StaffAssignment.updateMany(
            { adminId: user._id, isActive: true },
            { $set: { isActive: false } }
          );
        }
      }

      user.role = role;
      roleChanged = true;
    }

    await user.save();

    if (roleChanged) {
      if (oldRole !== 'super_admin' && user.role === 'super_admin') {
        sendSuperAdminPromotionEmail(
          user.email,
          user.name,
          user.universityId,
          operator?.name || (operator?.universityId === PRIMARY_SUPER_ADMIN_ID ? 'Primary Super Admin (10001)' : 'Super Admin')
        ).catch((err) => console.error('Error sending super admin promotion email in updateUserAdmin:', err));
      } else if (oldRole !== 'department_admin' && user.role === 'department_admin') {
        sendRolePromotionEmail(
          user.email,
          user.name,
          user.universityId,
          user.department,
          (req as any).user?.name
        ).catch((err) => console.error('Error sending promotion email in updateUserAdmin:', err));
      } else if (oldRole === 'department_admin' && user.role === 'staff') {
        sendRoleDemotionEmail(
          user.email,
          user.name,
          user.universityId,
          user.department
        ).catch((err) => console.error('Error sending demotion email in updateUserAdmin:', err));
      }
    }

    // Sync with VerifiedUser collection if entry exists
    const verifiedEntry = await VerifiedUser.findOne({
      $or: [
        { registeredUserId: user._id },
        { universityId: previousUniversityId },
        { email: user.email },
      ],
    });

    if (verifiedEntry) {
      verifiedEntry.universityId = user.universityId;
      verifiedEntry.name = user.name;
      verifiedEntry.email = user.email;
      verifiedEntry.phone = user.phone;
      if (user.department) verifiedEntry.department = user.department;
      verifiedEntry.isRegistered = true;
      verifiedEntry.registeredUserId = user._id;
      await verifiedEntry.save();
    }

    const updatedUser = await User.findById(userId).select('-passwordHash');

    let successMessage = 'User details updated successfully';
    if (roleChanged && user.role === 'super_admin') {
      if (demotedSuperAdminInfo) {
        successMessage = `Successfully promoted ${user.name} (${user.universityId}) to Super Admin. Your Super Admin privileges were transferred to them, and your account has reverted to Staff.`;
      } else {
        successMessage = `Successfully appointed ${user.name} (${user.universityId}) as Super Admin. Primary Super Admin (${PRIMARY_SUPER_ADMIN_ID}) remains active.`;
      }
    }

    return res.status(200).json({
      success: true,
      message: successMessage,
      data: { user: updatedUser },
    });
  } catch (error: any) {
    console.error('Error updating user:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server error' });
  }
};

// GET /api/users/department-admin-handoff-preview
export const previewDepartmentAdminHandoff = async (req: Request, res: Response) => {
  try {
    const { department, newAdminId } = req.query;
    if (!department || !String(department).trim()) {
      return res.status(400).json({ success: false, message: 'department query parameter is required.' });
    }

    const preview = await getDepartmentAdminHandoffPreview(
      String(department).trim(),
      newAdminId ? String(newAdminId).trim() : undefined
    );

    return res.status(200).json({
      success: true,
      data: preview,
    });
  } catch (error: any) {
    console.error('Error previewing department admin handoff:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// POST /api/users/change-department-admin
export const changeDepartmentAdmin = async (req: Request, res: Response) => {
  try {
    const { newAdminId, department, transferDirectPending } = req.body;
    const shouldTransferDirectPending = transferDirectPending !== false;

    if (!newAdminId) {
      return res.status(400).json({ success: false, message: 'newAdminId is required.' });
    }

    const newAdmin = await User.findById(newAdminId);
    if (!newAdmin) {
      return res.status(404).json({ success: false, message: 'Selected user not found.' });
    }

    if (!newAdmin.isActive) {
      return res.status(400).json({ success: false, message: 'Selected user is deactivated.' });
    }

    // 1. Check if newAdmin is currently assigned to a department admin
    const candidateAssignment = await StaffAssignment.findOne({ staffId: newAdmin._id, isActive: true });
    let previousAdminFromAssignment: any = null;
    if (candidateAssignment) {
      previousAdminFromAssignment = await User.findById(candidateAssignment.adminId);
    }

    // 2. Resolve canonical target department
    const rawTargetDept = (department && String(department).trim()) ||
      (newAdmin.department && String(newAdmin.department).trim()) ||
      (previousAdminFromAssignment?.department && String(previousAdminFromAssignment.department).trim());

    if (!rawTargetDept) {
      return res.status(400).json({ success: false, message: 'Department is required.' });
    }

    const targetDept = (await resolveCanonicalDepartmentName(rawTargetDept)) || rawTargetDept;

    // 3. Find current department admin for this department
    let currentAdmin = await findExistingDeptAdminForReplacement(targetDept, newAdmin._id);

    if (!currentAdmin && previousAdminFromAssignment && previousAdminFromAssignment.role === 'department_admin' && previousAdminFromAssignment._id.toString() !== newAdmin._id.toString()) {
      currentAdmin = previousAdminFromAssignment;
    }

    // Step A: Promote newAdmin to department_admin (preserve their base department)
    if (!newAdmin.baseDepartment) {
      newAdmin.baseDepartment = newAdmin.department || targetDept;
    }
    newAdmin.role = 'department_admin';
    newAdmin.department = targetDept;
    await newAdmin.save();

    // Step B: Run shared audit-safe handoff (roster, active ownership, pending reviews, dept tagging)
    const handoffSummary = await transferDepartmentAdminOwnership({
      oldAdmin: currentAdmin,
      newAdmin,
      targetDepartment: targetDept,
      actorId: (req as any).user?._id || newAdmin._id,
      transferDirectPending: shouldTransferDirectPending,
    });

    if (currentAdmin) {
      // Send demotion notification to the replaced admin
      sendRoleDemotionEmail(
        currentAdmin.email,
        currentAdmin.name,
        currentAdmin.universityId,
        currentAdmin.department
      ).catch((err) => console.error('Error sending demotion email to previous admin:', err));
    }

    // Send promotion notification to the new department admin
    sendRolePromotionEmail(
      newAdmin.email,
      newAdmin.name,
      newAdmin.universityId,
      newAdmin.department,
      (req as any).user?.name
    ).catch((err) => console.error('Error sending promotion email to new admin:', err));

    const previousAdminName = currentAdmin ? currentAdmin.name : 'Previous admin';
    const transferredCount = handoffSummary.transferredStaffCount;

    return res.status(200).json({
      success: true,
      message: `Department Admin changed successfully. ${transferredCount} team member(s), ${handoffSummary.transferredAssignedTasksCount} active task(s), and ${handoffSummary.transferredReviewsCount} pending review(s) handed over to ${newAdmin.name}. ${currentAdmin ? `${previousAdminName} reverted to staff in ${currentAdmin.department}.` : ''}`,
      data: {
        newAdmin: await User.findById(newAdmin._id).select('-passwordHash'),
        previousAdmin: currentAdmin ? await User.findById(currentAdmin._id).select('-passwordHash') : null,
        transferredCount,
        handoff: handoffSummary,
      },
    });
  } catch (error: any) {
    console.error('Error changing department admin:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// POST /api/users/transfer-super-admin
export const transferSuperAdmin = async (req: Request, res: Response) => {
  try {
    const { targetUserId } = req.body;
    const operator = (req as any).user;

    if (!targetUserId) {
      return res.status(400).json({ success: false, message: 'targetUserId is required.' });
    }

    const targetUser = await User.findById(targetUserId);
    if (!targetUser) {
      return res.status(404).json({ success: false, message: 'Target user not found.' });
    }

    if (!targetUser.isActive) {
      return res.status(400).json({ success: false, message: 'Cannot transfer Super Admin privileges to a deactivated account.' });
    }

    if (targetUser.universityId === PRIMARY_SUPER_ADMIN_ID) {
      return res.status(400).json({ success: false, message: 'User is already the Primary Super Admin.' });
    }

    if (targetUser.role === 'super_admin') {
      return res.status(400).json({ success: false, message: 'Selected user is already a Super Admin.' });
    }

    if (targetUser.isExecutiveAdmin) {
      return res.status(400).json({ success: false, message: 'Cannot transfer Super Admin privileges to an Executive Admin.' });
    }

    if (operator?.isExecutiveAdmin) {
      return res.status(403).json({ success: false, message: 'Executive Admin accounts cannot transfer Super Admin privileges.' });
    }

    if (operator?._id?.toString() === targetUser._id.toString()) {
      return res.status(400).json({ success: false, message: 'Cannot transfer privileges to yourself.' });
    }

    const isOperatorPrimary = operator?.universityId === PRIMARY_SUPER_ADMIN_ID;
    let operatorDemoted = false;
    let demotedUserInfo: any = null;

    if (!isOperatorPrimary) {
      // Operator is a delegated super admin: they transfer the mantle and step down to staff!
      const operatorUser = await User.findById(operator._id);
      if (operatorUser && operatorUser.role === 'super_admin') {
        operatorUser.role = 'staff';
        const targetBase = operatorUser.baseDepartment ||
          (await VerifiedUser.findOne({ universityId: operatorUser.universityId }))?.department ||
          operatorUser.department;
        if (targetBase) {
          operatorUser.department = targetBase;
          if (!operatorUser.baseDepartment) {
            operatorUser.baseDepartment = targetBase;
          }
        }
        await operatorUser.save();
        operatorDemoted = true;
        demotedUserInfo = operatorUser;

        sendSuperAdminTransferEmail(
          operatorUser.email,
          operatorUser.name,
          operatorUser.universityId,
          targetUser.name
        ).catch((err) => console.error('Error sending Super Admin transfer email to previous admin:', err));
      }
    }

    // Step down any existing subordinate staff assignment for targetUser (cannot report to someone else)
    await StaffAssignment.updateMany(
      { staffId: targetUser._id, isActive: true },
      { $set: { isActive: false } }
    );

    // Promote targetUser to super_admin
    targetUser.role = 'super_admin';
    await targetUser.save();

    // Send promotion notification to the new super admin
    sendSuperAdminPromotionEmail(
      targetUser.email,
      targetUser.name,
      targetUser.universityId,
      operator?.name
    ).catch((err) => console.error('Error sending promotion email to new Super Admin:', err));

    const message = isOperatorPrimary
      ? `Super Admin privileges granted to ${targetUser.name} (${targetUser.universityId}). As Primary Super Admin (10001), your root access remains active.`
      : `Super Admin privileges transferred successfully to ${targetUser.name} (${targetUser.universityId}). Your account has stepped down to Staff.`;

    return res.status(200).json({
      success: true,
      message,
      data: {
        promotedUser: await User.findById(targetUser._id).select('-passwordHash'),
        operatorDemoted,
        demotedUser: demotedUserInfo ? await User.findById(demotedUserInfo._id).select('-passwordHash') : null,
      },
    });
  } catch (error: any) {
    console.error('Error transferring super admin:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

/**
 * Grant or revoke permission for a Department Admin to create tasks across all departments as Super Admin
 */
export const toggleSuperTaskPermission = async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { enabled } = req.body;
    const operator = (req as any).user;

    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    if (user.role !== 'department_admin') {
      return res.status(400).json({
        success: false,
        message: 'Cross-department task privileges can only be granted to Department Admins.',
      });
    }

    const previousStatus = !!user.canCreateSuperAdminTasks;
    const newStatus = typeof enabled === 'boolean' ? enabled : !previousStatus;
    user.canCreateSuperAdminTasks = newStatus;
    await user.save();

    const operatorDisplayName =
      operator?.name ||
      (operator?.universityId === PRIMARY_SUPER_ADMIN_ID
        ? 'Primary Super Admin (10001)'
        : 'Super Admin');

    // In-app Notification for the target user
    try {
      const Notification = (await import('../models/Notification')).default;
      await Notification.create({
        recipient: user._id,
        type: 'task_updated',
        title: newStatus
          ? 'Cross-Department Task Access Granted'
          : 'Cross-Department Task Access Revoked',
        message: newStatus
          ? `You have been authorized by ${operatorDisplayName} to create and assign tasks university-wide across all departments.`
          : `Your cross-department task creation privileges have been revoked by ${operatorDisplayName}.`,
        triggeredBy: operator?._id || null,
      });
    } catch (notifErr) {
      console.error('Error creating notification for super task permission:', notifErr);
    }

    // Send email notification on grant or revocation
    if (newStatus !== previousStatus || typeof enabled !== 'boolean') {
      if (newStatus) {
        sendCrossDeptTaskPermissionGrantedEmail(
          user.email,
          user.name,
          user.universityId,
          user.department,
          operatorDisplayName
        ).catch((err) =>
          console.error('Error sending cross-dept task permission granted email:', err)
        );
      } else {
        sendCrossDeptTaskPermissionRevokedEmail(
          user.email,
          user.name,
          user.universityId,
          user.department,
          operatorDisplayName
        ).catch((err) =>
          console.error('Error sending cross-dept task permission revoked email:', err)
        );
      }
    }

    const updatedUser = await User.findById(user._id).select('-passwordHash');

    return res.status(200).json({
      success: true,
      message: newStatus
        ? `Cross-department task access granted to ${user.name}.`
        : `Cross-department task access revoked from ${user.name}.`,
      data: {
        user: updatedUser,
      },
    });
  } catch (error: any) {
    console.error('Error toggling super task permission:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// POST /api/users/executive-admin
// Dedicated creation of an Executive Super Admin (e.g. Managing Director)
// Only Permanent Super Admin (10001) can create this.
export const createExecutiveAdmin = async (req: Request, res: Response) => {
  try {
    const operator = (req as any).user;
    if (operator?.universityId !== PRIMARY_SUPER_ADMIN_ID) {
      return res.status(403).json({
        success: false,
        message: 'Only the Primary Super Admin can create Executive Admin accounts.',
      });
    }

    let { universityId, password } = req.body;

    if (!universityId || !password) {
      return res.status(400).json({
        success: false,
        message: 'University ID and Password are required.',
      });
    }

    universityId = normalizeUniversityId(universityId);
    if (!isValidUniversityId(universityId)) {
      return res.status(400).json({
        success: false,
        message: 'University ID must be between 3 and 5 digits.',
      });
    }

    if (password.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters.',
      });
    }

    // Check if user already exists
    const existingUser = await User.findOne({ universityId });
    if (existingUser) {
      return res.status(409).json({
        success: false,
        message: `An account with University ID ${universityId} already exists.`,
      });
    }

    const saltRounds = 10;
    const passwordHash = await bcrypt.hash(password, saltRounds);
    const encryptedPassword = encryptCredential(password);

    const newUser = new User({
      universityId,
      name: 'Pending Setup',
      phone: '',
      passwordHash,
      encryptedPassword,
      role: 'super_admin',
      isExecutiveAdmin: true,
      isProfileComplete: false,
      canCreateSuperAdminTasks: true,
      isActive: true,
      department: null,
      baseDepartment: null,
    } as any);

    await newUser.save();

    // Upsert into VerifiedUser so institutional registry is synced
    await VerifiedUser.findOneAndUpdate(
      { universityId },
      {
        universityId,
        name: 'Executive Admin',
        email: '-',
        phone: '-',
        userType: 'staff',
        department: null,
        designation: 'Executive Admin',
        isRegistered: true,
        registeredUserId: newUser._id,
      },
      { upsert: true, new: true }
    );

    const userObj = await User.findById(newUser._id).select('-passwordHash');

    return res.status(201).json({
      success: true,
      message: `Executive Admin account (${universityId}) created successfully. They can now log in with this ID and set their details.`,
      data: { user: userObj },
    });
  } catch (error: any) {
    console.error('Error creating executive admin:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// PUT /api/users/complete-profile
// First-time profile completion for Executive Admin (or users requiring setup)
export const completeProfile = async (req: Request, res: Response) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ success: false, message: 'Not authenticated.' });
    }

    const { name, email, phone, newPassword } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: 'Name is required.' });
    }

    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!isValidEmail(cleanEmail)) {
      return res.status(400).json({ success: false, message: 'Please provide a valid email address.' });
    }

    const cleanPhone = normalizePhone(phone);
    if (!isValidPhone(cleanPhone)) {
      return res.status(400).json({ success: false, message: 'Phone number must be exactly 10 digits.' });
    }

    // Check if email is used by another user
    const existingEmail = await User.findOne({ email: cleanEmail, _id: { $ne: user._id } });
    if (existingEmail) {
      return res.status(409).json({ success: false, message: 'This email is already in use by another user.' });
    }

    // Find user in DB
    const dbUser = await User.findById(user._id);
    if (!dbUser) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    dbUser.name = name.trim();
    dbUser.email = cleanEmail;
    dbUser.phone = cleanPhone;
    dbUser.isProfileComplete = true;

    // Optional password change
    if (newPassword && newPassword.trim()) {
      if (newPassword.trim().length < 6) {
        return res.status(400).json({ success: false, message: 'New password must be at least 6 characters.' });
      }
      const saltRounds = 10;
      dbUser.passwordHash = await bcrypt.hash(newPassword.trim(), saltRounds);
      dbUser.encryptedPassword = encryptCredential(newPassword.trim());
    }

    await dbUser.save();

    // Sync VerifiedUser
    await VerifiedUser.findOneAndUpdate(
      { universityId: dbUser.universityId },
      {
        name: dbUser.name,
        email: dbUser.email,
        phone: dbUser.phone,
        isRegistered: true,
        registeredUserId: dbUser._id,
      }
    );

    const updatedUser = await User.findById(dbUser._id).select('-passwordHash');

    return res.status(200).json({
      success: true,
      message: 'Profile completed successfully!',
      data: {
        user: {
          id: updatedUser?._id,
          universityId: updatedUser?.universityId,
          name: updatedUser?.name,
          email: updatedUser?.email,
          phone: updatedUser?.phone,
          department: updatedUser?.department,
          role: updatedUser?.role,
          isActive: updatedUser?.isActive,
          isExecutiveAdmin: updatedUser?.isExecutiveAdmin || false,
          isProfileComplete: true,
          canCreateSuperAdminTasks: updatedUser?.canCreateSuperAdminTasks || false,
        },
      },
    });
  } catch (error: any) {
    console.error('Error completing profile:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// GET /api/users/:id/privacy
// Restricted EXCLUSIVELY to Primary Super Admin (10001) — no other Super Admin allowed
export const getUserPrivacyDetails = async (req: Request, res: Response) => {
  try {
    const operator = (req as any).user;
    if (!operator || operator.universityId !== PRIMARY_SUPER_ADMIN_ID) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. User privacy records are strictly restricted to the Primary Super Admin (10001).',
      });
    }

    const user = await User.findById(req.params.id).select('+encryptedPassword');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const [
      allDepartments,
      verifiedRecord,
      staffAssignment,
      managedStaffCount,
      assignedTasksCount,
      completedTasksCount,
      inReviewTasksCount,
    ] = await Promise.all([
      Department.find({}).lean(),
      VerifiedUser.findOne({ universityId: user.universityId }).lean(),
      StaffAssignment.findOne({ staffId: user._id, isActive: true })
        .populate('adminId', 'name universityId email department')
        .lean(),
      user.role === 'department_admin'
        ? StaffAssignment.countDocuments({ adminId: user._id, isActive: true })
        : Promise.resolve(0),
      Task.countDocuments({
        $or: [{ assignedTo: user._id }, { delegatedTo: user._id }, { coAssignees: user._id }],
      }),
      Task.countDocuments({
        $or: [{ assignedTo: user._id }, { delegatedTo: user._id }, { coAssignees: user._id }],
        status: { $in: ['completed', 'approved'] },
      }),
      Task.countDocuments({
        $or: [{ assignedTo: user._id }, { delegatedTo: user._id }, { coAssignees: user._id }],
        status: 'submitted_for_review',
      }),
    ]);

    const matchedDept = user.department ? findMatchingDepartment(allDepartments, user.department) : null;
    const plainPassword = decryptCredential(user.encryptedPassword);

    const assignedAdminObj = staffAssignment && (staffAssignment as any).adminId
      ? {
          id: (staffAssignment as any).adminId._id,
          name: (staffAssignment as any).adminId.name,
          universityId: (staffAssignment as any).adminId.universityId,
          email: (staffAssignment as any).adminId.email,
          department: (staffAssignment as any).adminId.department,
        }
      : null;

    return res.status(200).json({
      success: true,
      data: {
        privacy: {
          id: user._id,
          universityId: user.universityId,
          name: user.name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          isPrimarySuperAdmin: user.universityId === PRIMARY_SUPER_ADMIN_ID,
          isExecutiveAdmin: Boolean(user.isExecutiveAdmin),
          isProfileComplete: user.isProfileComplete !== false,
          canCreateSuperAdminTasks: Boolean(user.canCreateSuperAdminTasks),
          isActive: user.isActive,
          department: user.department || null,
          baseDepartment: user.baseDepartment || null,
          departmentId: matchedDept ? String(matchedDept._id) : null,
          departmentCode: matchedDept?.code || null,
          plainPassword,
          hasEncryptedPassword: Boolean(plainPassword),
          passwordAlgorithm: 'Bcrypt (10 rounds)',
          assignedAdmin: assignedAdminObj,
          managedStaffCount,
          verifiedRecord: verifiedRecord
            ? {
                id: verifiedRecord._id,
                userType: verifiedRecord.userType,
                designation: verifiedRecord.designation || null,
                category: verifiedRecord.category || null,
                createdAt: verifiedRecord.createdAt,
              }
            : null,
          taskStats: {
            total: assignedTasksCount,
            completed: completedTasksCount,
            inReview: inReviewTasksCount,
            active: Math.max(0, assignedTasksCount - completedTasksCount),
          },
          createdAt: user.createdAt,
          updatedAt: user.updatedAt,
        },
      },
    });
  } catch (error: any) {
    console.error('Error fetching user privacy details:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};

// PATCH /api/users/:id/privacy-password
// Allows ONLY Primary Super Admin (10001) to set/reset a user's password and record it in the encrypted vault
export const setUserPrivacyPassword = async (req: Request, res: Response) => {
  try {
    const operator = (req as any).user;
    if (!operator || operator.universityId !== PRIMARY_SUPER_ADMIN_ID) {
      return res.status(403).json({
        success: false,
        message: 'Forbidden. Only the Primary Super Admin (10001) can perform this action.',
      });
    }

    const { newPassword } = req.body;
    const cleanPassword = String(newPassword || '').trim();
    if (cleanPassword.length < 6) {
      return res.status(400).json({
        success: false,
        message: 'Password must be at least 6 characters long.',
      });
    }

    const user = await User.findById(req.params.id).select('+encryptedPassword');
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found.' });
    }

    const saltRounds = 10;
    user.passwordHash = await bcrypt.hash(cleanPassword, saltRounds);
    user.encryptedPassword = encryptCredential(cleanPassword);
    await user.save();

    return res.status(200).json({
      success: true,
      message: `Password updated and stored in encrypted vault for ${user.name} (${user.universityId}).`,
      data: {
        plainPassword: cleanPassword,
        hasEncryptedPassword: true,
        updatedAt: user.updatedAt,
      },
    });
  } catch (error: any) {
    console.error('Error setting user privacy password:', error);
    return res.status(500).json({ success: false, message: error.message || 'Server Error' });
  }
};
