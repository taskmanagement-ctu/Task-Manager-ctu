import { Router } from 'express';
import {
  getUsers,
  getDirectoryPool,
  getUserStats,
  getUserById,
  updateUserAdmin,
  updateUserRole,
  updateUserStatus,
  deleteUser,
  getUserProfile,
  updateUserProfile,
  changeDepartmentAdmin,
  previewDepartmentAdminHandoff,
  transferSuperAdmin,
  toggleSuperTaskPermission,
  createExecutiveAdmin,
  completeProfile,
  getUserPrivacyDetails,
  setUserPrivacyPassword,
} from '../controllers/userController';
import { changePassword } from '../controllers/authController';
import { authenticate, authorizeRoles } from '../middleware/auth';

const router = Router();

router.use(authenticate);

// @route   GET /api/users/profile, GET /api/users/profile/:id
// @desc    Get user profile with rating and performance stats
router.get('/profile', getUserProfile);
router.get('/profile/:id', getUserProfile);

// @route   PATCH /api/users/profile
// @desc    Update current user's profile (e.g. department, phone)
router.patch('/profile', updateUserProfile);

// @route   PATCH /api/users/change-password, POST /api/users/change-password
// @desc    Change password for current user
router.patch('/change-password', changePassword);
router.post('/change-password', changePassword);

// @route   PUT /api/users/complete-profile
// @desc    Complete profile and optionally change password on first login
router.put('/complete-profile', completeProfile);

// @route   GET /api/users/directory-pool
// @desc    Get eligible unassigned active staff for Directory Pool with department-wise and global counts
router.get('/directory-pool', authorizeRoles('super_admin', 'department_admin'), getDirectoryPool);

// @route   GET /api/users
// @desc    Get all registered users with pagination & filtering
router.get('/', authorizeRoles('super_admin', 'department_admin'), getUsers);

// The remaining routes require Super Admin access
router.use(authorizeRoles('super_admin'));

// @route   POST /api/users/executive-admin
// @desc    Create a new Executive Super Admin account (10001 only)
router.post('/executive-admin', createExecutiveAdmin);

// @route   GET /api/users/stats
// @desc    Get user counts by role and status
router.get('/stats', getUserStats);

// @route   GET /api/users/:id/privacy
// @desc    Get full user privacy & security card details (Primary Super Admin 10001 only)
router.get('/:id/privacy', getUserPrivacyDetails);

// @route   PATCH /api/users/:id/privacy-password
// @desc    Set or reset a user's password in encrypted vault (Primary Super Admin 10001 only)
router.patch('/:id/privacy-password', setUserPrivacyPassword);

// @route   GET /api/users/:id
// @desc    Get single user details
router.get('/:id', getUserById);

// @route   PUT /api/users/:id
// @desc    Update user details (name, email, phone, universityId, department, role)
router.put('/:id', updateUserAdmin);

// @route   PATCH /api/users/:id/role
// @desc    Update user's role
router.patch('/:id/role', updateUserRole);

// @route   PATCH /api/users/:id/status
// @desc    Activate/deactivate user
router.patch('/:id/status', updateUserStatus);

// @route   DELETE /api/users/:id
// @desc    Permanently delete user from database
router.delete('/:id', deleteUser);

// @route   GET /api/users/department-admin-handoff-preview
// @desc    Preview team members, active tasks, pending reviews, and history impacted by changing a department's admin
router.get('/department-admin-handoff-preview', previewDepartmentAdminHandoff);

// @route   POST /api/users/change-department-admin
// @desc    Change department admin, transferring active team assignments and setting old admin to unassigned staff
router.post('/change-department-admin', changeDepartmentAdmin);

// @route   POST /api/users/transfer-super-admin
// @desc    Transfer or delegate Super Administrator role to another user
router.post('/transfer-super-admin', transferSuperAdmin);

// @route   PATCH /api/users/:id/super-task-permission
// @desc    Grant or revoke permission to create tasks across all departments as Super Admin
router.patch('/:id/super-task-permission', toggleSuperTaskPermission);

export default router;
