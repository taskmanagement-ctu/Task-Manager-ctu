const API_URL = import.meta.env.VITE_API_URL || '';

export const isTokenExpired = (token: string | null): boolean => {
  if (!token) return true;
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return true;
    const base64Url = parts[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    const parsed = JSON.parse(jsonPayload);
    if (!parsed || typeof parsed.exp !== 'number') {
      return false;
    }
    // Expire 5 seconds early to avoid edge race conditions
    return parsed.exp * 1000 <= Date.now() + 5000;
  } catch {
    return true;
  }
};

// ─── Token Management ─────────────────────────────────────
export const tokenStorage = {
  getToken: (): string | null => {
    try {
      const token = localStorage.getItem('token');
      if (!token) return null;
      if (isTokenExpired(token)) {
        localStorage.removeItem('token');
        return null;
      }
      return token;
    } catch {
      return null;
    }
  },
  setToken: (token: string) => {
    try {
      localStorage.setItem('token', token);
    } catch {
      // Ignore quota errors
    }
  },
  clearToken: () => {
    try {
      localStorage.removeItem('token');
    } catch {
      // Ignore errors
    }
  },
};

export const parseSafeJson = async (response: Response, defaultErrorMessage: string) => {
  const text = await response.text().catch(() => '');
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }
  if (!response.ok) {
    let errorMsg = json?.message;
    if (!errorMsg) {
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        errorMsg = `Backend server is unavailable (${response.status} Bad Gateway). Please make sure the backend server is running.`;
      } else if (response.status === 404) {
        errorMsg = 'API route not found (404)';
      } else {
        errorMsg = `${defaultErrorMessage} (${response.status})`;
      }
    }
    const err: any = new Error(errorMsg);
    err.status = response.status;
    err.code = json?.code;
    err.canRequestAccess = json?.canRequestAccess;
    throw err;
  }
  return json || {};
};

const fetchWithAuth = async (endpoint: string, options: RequestInit = {}) => {
  const token = tokenStorage.getToken();
  const headers: any = {
    ...options.headers,
  };

  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  let response: Response;
  try {
    response = await fetch(`${API_URL}${endpoint}`, {
      ...options,
      headers,
    });
  } catch (networkError: any) {
    if (networkError?.name === 'AbortError') {
      throw networkError;
    }
    throw new Error('Unable to connect to the server. Please check your connection or verify the backend is running.');
  }

  const text = await response.text().catch(() => '');
  let json: any = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      json = null;
    }
  }

  if (!response.ok) {
    if (response.status === 401 && token) {
      tokenStorage.clearToken();
      if (typeof window !== 'undefined' && !window.location.pathname.includes('/login') && !window.location.pathname.includes('/register')) {
        window.location.href = '/login';
      }
    }
    let errorMsg = json?.message;
    if (!errorMsg) {
      if (response.status === 502 || response.status === 503 || response.status === 504) {
        errorMsg = `Backend server is unavailable (${response.status} Bad Gateway). Please make sure the backend server is running.`;
      } else if (response.status === 404) {
        errorMsg = `API route not found (404): ${endpoint}`;
      } else {
        errorMsg = `API request failed (${response.status})`;
      }
    }
    const err: any = new Error(errorMsg);
    err.status = response.status;
    err.code = json?.code;
    err.canRequestAccess = json?.canRequestAccess;
    throw err;
  }
  return json || {};
};

// ─── Shared Types ─────────────────────────────────────────

interface HealthResponse {
  success: boolean;
  message: string;
  database: string;
}

export interface VerifiedUser {
  _id: string;
  universityId: string;
  name: string;
  email: string;
  phone: string;
  department: string | null;
  userType?: 'staff' | 'student';
  category?: string | null;
  designation?: string | null;
  isRegistered: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface AccessRequest {
  _id: string;
  universityId: string;
  name: string;
  email: string;
  phone: string;
  department: string | null;
  userType: 'teaching' | 'non_teaching' | string;
  category?: string | null;
  reason?: string | null;
  status: 'pending' | 'approved' | 'rejected';
  rejectionReason?: string | null;
  reviewedBy?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccessRequestStats {
  total: number;
  pending: number;
  approved: number;
  rejected: number;
}

export interface SuperAdminInfo {
  id: string;
  _id?: string;
  universityId: string;
  name: string;
  email: string;
  phone?: string;
  department?: string | null;
  isActive: boolean;
  isPrimary: boolean;
  isExecutive?: boolean;
  createdAt?: string;
}

export interface User {
  id: string;
  _id?: string;
  universityId: string;
  name: string;
  email: string;
  phone: string;
  department: string | null;
  baseDepartment?: string | null;
  role: string;
  isExecutiveAdmin?: boolean;
  isProfileComplete?: boolean;
  canCreateSuperAdminTasks?: boolean;
  isActive?: boolean;
  isPrimarySuperAdmin?: boolean;
  rosterStatus?: 'assigned' | 'unassigned' | 'lead' | 'super_admin';
  assignedAdmin?: {
    assignmentId?: string;
    adminId?: string;
    adminName: string;
    adminUniversityId?: string;
    adminDepartment?: string;
  } | null;
  rosterStaffCount?: number;
}

export interface UserPrivacyDetails {
  id: string;
  universityId: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  isPrimarySuperAdmin: boolean;
  isExecutiveAdmin: boolean;
  isProfileComplete: boolean;
  canCreateSuperAdminTasks: boolean;
  isActive: boolean;
  department: string | null;
  baseDepartment: string | null;
  departmentId: string | null;
  departmentCode: string | null;
  plainPassword: string | null;
  hasEncryptedPassword: boolean;
  passwordAlgorithm: string;
  assignedAdmin: {
    id: string;
    name: string;
    universityId: string;
    email: string;
    department: string | null;
  } | null;
  managedStaffCount: number;
  verifiedRecord: {
    id: string;
    userType: string;
    designation: string | null;
    category: string | null;
    createdAt: string;
  } | null;
  taskStats: {
    total: number;
    completed: number;
    inReview: number;
    active: number;
  };
  createdAt: string;
  updatedAt: string;
}

export interface CommentAttachment {
  _id: string;
  filename: string;
  length?: number;
  contentType?: string;
  uploadDate?: string;
}

export interface TaskComment {
  _id: string;
  sender: {
    _id: string;
    name: string;
    role: string;
    department?: string;
    universityId?: string;
    employeeId?: string;
    email?: string;
  };
  message: string;
  channel?: 'super_admin' | 'staff' | 'general';
  attachments?: any[];
  attachmentsData?: CommentAttachment[];
  readBy?: string[];
  readAt?: string | null;
  createdAt: string;
}

export interface IndividualRatingEntry {
  user: any;
  rating: number;
  feedback?: string | null;
  ratedBy?: any;
  ratedAt?: string | null;
}

export interface IndividualRatingPayload {
  userId: string;
  rating: number;
  feedback?: string;
}

export interface Task {
  _id: string;
  id?: string;
  taskId?: string;
  title: string;
  description: string;
  createdBy: any;
  assignedTo: any;
  delegatedTo?: any;
  coAssignees?: any[];
  assignmentMode?: 'individual' | 'shared';
  deadline: string;
  priority?: 'low' | 'medium' | 'high' | null;
  status: 'pending' | 'in_progress' | 'completed' | 'submitted_for_review' | 'approved' | 'rejected' | 'on_hold';
  previousStatus?: 'pending' | 'in_progress' | 'completed' | 'submitted_for_review' | 'approved' | 'rejected' | null;
  pausedAt?: string | null;
  pausedBy?: any;
  pauseReason?: string | null;
  mailNotificationsPaused?: boolean;
  isSubtask?: boolean;
  workflowType?: string;
  department?: string | null;
  creatorDepartment?: string | null;
  handedOverFrom?: any;
  handedOverAt?: string | null;
  reviewStage?: string;
  currentReviewer?: any;
  reviewRequestedBy?: any;
  rejectionReason?: string | null;
  attachments?: string[];
  completionAttachments?: string[];
  requiredCompletionExtensions?: string[];
  submittedAt?: string | null;
  completedAt?: string | null;
  rating?: number | null;
  feedback?: string | null;
  ratedBy?: any;
  ratedAt?: string | null;
  ratedUser?: any;
  individualRatings?: IndividualRatingEntry[];
  parentTaskId?: any;
  comments?: TaskComment[];
  isEdited?: boolean;
  editedAt?: string | null;
  editedBy?: any;
  createdAt: string;
  updatedAt: string;
}

export interface Department {
  _id: string;
  name: string;
  code?: string;
  verifiedUserAccess?: 'none' | 'staff' | 'student' | 'both';
  canAddVerifiedUsers?: boolean;
  canUploadVerifiedUsers?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ImportRowError {
  row: number;
  sheet?: string;
  field: string;
  message: string;
}

export interface ImportResult {
  totalRows: number;
  inserted: number;
  updated: number;
  skipped: number;
  errors: ImportRowError[];
  sheetsProcessed?: string[];
}

export interface VerifiedUserStats {
  total: number;
  registered: number;
  notRegistered: number;
  departments: number;
  categories?: string[];
}

// ─── API Methods ──────────────────────────────────────────

export const api = {
  /**
   * Check backend health status.
   */
  checkHealth: async (): Promise<HealthResponse> => {
    const response = await fetch(`${API_URL}/api/health`);
    return parseSafeJson(response, 'Health check failed');
  },

  // ─── Verified Users ───────────────────────────────────

  /**
   * Upload an Excel/CSV file to import verified users.
   */
  importVerifiedUsers: async (file: File): Promise<{ success: boolean; message: string; data: ImportResult }> => {
    const formData = new FormData();
    formData.append('file', file);

    return fetchWithAuth('/api/verified-users/import', {
      method: 'POST',
      body: formData,
    });
  },

  /**
   * Fetch verified users with pagination, search, and status filter.
   */
  getVerifiedUsers: async (params: {
    page?: number;
    limit?: number;
    search?: string;
    status?: string;
    userType?: string;
    department?: string;
    category?: string;
    sortBy?: string;
    sortOrder?: 'asc' | 'desc';
    export?: boolean;
  }): Promise<{ success: boolean; data: { users: VerifiedUser[]; pagination: Pagination } }> => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.limit) query.set('limit', String(params.limit));
    if (params.search) query.set('search', params.search);
    if (params.status) query.set('status', params.status);
    if (params.userType) query.set('userType', params.userType);
    if (params.department) query.set('department', params.department);
    if (params.category && params.category !== 'All') query.set('category', params.category);
    if (params.sortBy) query.set('sortBy', params.sortBy);
    if (params.sortOrder) query.set('sortOrder', params.sortOrder);
    if (params.export) query.set('export', 'true');

    return fetchWithAuth(`/api/verified-users?${query.toString()}`);
  },

  createVerifiedUser: async (userData: {
    universityId: string;
    name: string;
    email: string;
    phone: string;
    department?: string | null;
    userType?: 'staff' | 'student';
    category?: string | null;
    designation?: string | null;
  }): Promise<{ success: boolean; message: string; data: { user: VerifiedUser } }> => {
    return fetchWithAuth('/api/verified-users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData),
    });
  },

  updateVerifiedUser: async (id: string, userData: {
    universityId?: string;
    name?: string;
    email?: string;
    phone?: string;
    department?: string | null;
    userType?: 'staff' | 'student';
    category?: string | null;
    designation?: string | null;
  }): Promise<{ success: boolean; message: string; data: { user: VerifiedUser } }> => {
    return fetchWithAuth(`/api/verified-users/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData),
    });
  },

  deleteVerifiedUser: async (id: string): Promise<{ success: boolean; message: string }> => {
    return fetchWithAuth(`/api/verified-users/${id}`, {
      method: 'DELETE',
    });
  },

  /**
   * Bulk delete verified users.
   */
  bulkDeleteVerifiedUsers: async (ids: string[]): Promise<{ success: boolean; message: string; data?: { deletedCount: number } }> => {
    return fetchWithAuth('/api/verified-users/bulk-delete', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
  },

  /**
   * Get verified user statistics.
   */
  getVerifiedUserStats: async (): Promise<{ success: boolean; data: VerifiedUserStats & { staffCount?: number; studentCount?: number } }> => {
    return fetchWithAuth(`/api/verified-users/stats`);
  },

  /**
   * Download the verified users Excel template.
   */
  downloadTemplate: (): string => {
    return `${API_URL}/api/verified-users/template`;
  },

  // ─── Access Requests ───────────────────────────────────

  /**
   * Submit a new portal access request (Public).
   */
  submitAccessRequest: async (data: {
    universityId: string;
    name: string;
    email: string;
    phone: string;
    department?: string | null;
    userType?: 'teaching' | 'non_teaching' | string;
    reason?: string;
  }): Promise<{ success: boolean; message: string; data: AccessRequest }> => {
    const response = await fetch(`${API_URL}/api/access-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return parseSafeJson(response, 'Failed to submit access request');
  },

  /**
   * Fetch access requests (Admin).
   */
  getAccessRequests: async (params?: {
    page?: number;
    limit?: number;
    status?: string;
    department?: string;
    search?: string;
  }): Promise<{ success: boolean; data: { requests: AccessRequest[]; pagination: Pagination } }> => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.status && params.status !== 'all') query.set('status', params.status);
    if (params?.department && params.department !== 'All') query.set('department', params.department);
    if (params?.search) query.set('search', params.search);

    return fetchWithAuth(`/api/access-requests?${query.toString()}`);
  },

  /**
   * Fetch access request stats.
   */
  getAccessRequestStats: async (): Promise<{ success: boolean; data: AccessRequestStats }> => {
    return fetchWithAuth('/api/access-requests/stats');
  },

  /**
   * Approve an access request.
   */
  approveAccessRequest: async (id: string): Promise<{ success: boolean; message: string; data: AccessRequest }> => {
    return fetchWithAuth(`/api/access-requests/${id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
    });
  },

  /**
   * Reject an access request.
   */
  rejectAccessRequest: async (id: string, reason?: string): Promise<{ success: boolean; message: string; data: AccessRequest }> => {
    return fetchWithAuth(`/api/access-requests/${id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  },

  // ─── Departments ──────────────────────────────────────

  getDepartments: async (): Promise<{ success: boolean; data: { departments: Department[] } }> => {
    // Public endpoint for registration form
    const response = await fetch(`${API_URL}/api/departments`);
    return parseSafeJson(response, 'Failed to fetch departments');
  },

  getMyDepartmentPermissions: async (): Promise<{
    success: boolean;
    data: {
      department: string | null;
      verifiedUserAccess: 'none' | 'staff' | 'student' | 'both';
      canAddVerifiedUsers: boolean;
      canUploadVerifiedUsers: boolean;
    };
  }> => {
    return fetchWithAuth('/api/departments/my-permissions');
  },

  createDepartment: async (name: string, code?: string): Promise<{ success: boolean; message: string; data: { department: Department } }> => {
    return fetchWithAuth('/api/departments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, code }),
    });
  },

  updateDepartment: async (id: string, data: { name?: string; code?: string }): Promise<{ success: boolean; message: string; data: { department: Department } }> => {
    return fetchWithAuth(`/api/departments/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  updateDepartmentPermissions: async (
    id: string,
    permissions: {
      verifiedUserAccess?: 'none' | 'staff' | 'student' | 'both';
      canAddVerifiedUsers?: boolean;
      canUploadVerifiedUsers?: boolean;
    }
  ): Promise<{ success: boolean; message: string; data: { department: Department } }> => {
    return fetchWithAuth(`/api/departments/${id}/permissions`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(permissions),
    });
  },

  deleteDepartment: async (id: string): Promise<{ success: boolean; message: string }> => {
    return fetchWithAuth(`/api/departments/${id}`, {
      method: 'DELETE',
    });
  },

  // ─── Authentication ───────────────────────────────────

  /**
   * Send OTP to email for registration or password reset.
   */
  sendOTP: async (data: { email?: string; identifier?: string; purpose: 'registration' | 'forgot_password'; universityId?: string; name?: string }): Promise<{ success: boolean; message: string; email?: string; maskedEmail?: string; universityId?: string }> => {
    const response = await fetch(`${API_URL}/api/auth/send-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return parseSafeJson(response, 'Failed to send verification code.');
  },

  /**
   * Verify an OTP code.
   */
  verifyOTP: async (data: { email?: string; identifier?: string; otp: string; purpose: 'registration' | 'forgot_password' }): Promise<{ success: boolean; message: string }> => {
    const response = await fetch(`${API_URL}/api/auth/verify-otp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return parseSafeJson(response, 'Failed to verify code.');
  },

  /**
   * Reset password with verified OTP.
   */
  resetPassword: async (data: { email?: string; identifier?: string; otp: string; newPassword: string; confirmNewPassword: string }): Promise<{ success: boolean; message: string; universityId?: string }> => {
    const response = await fetch(`${API_URL}/api/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    return parseSafeJson(response, 'Failed to reset password.');
  },

  /**
   * Change password for the current authenticated user.
   */
  changePassword: async (data: { currentPassword: string; newPassword: string; confirmPassword: string }): Promise<{ success: boolean; message: string }> => {
    return fetchWithAuth('/api/users/change-password', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  /**
   * Register a new user.
   */
  register: async (userData: any): Promise<{ success: boolean; message: string; data?: { user: User } }> => {
    const response = await fetch(`${API_URL}/api/auth/register`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(userData),
    });

    return parseSafeJson(response, 'Registration failed');
  },

  /**
   * Login user and return token + user info.
   */
  login: async (credentials: any): Promise<{ success: boolean; message: string; data: { token: string; user: User } }> => {
    const response = await fetch(`${API_URL}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(credentials),
    });

    return parseSafeJson(response, 'Invalid University ID or password.');
  },

  /**
   * Get the current authenticated user's profile from the database.
   */
  logout: async (activeToken?: string | null): Promise<void> => {
    const tokenToRevoke = activeToken || tokenStorage.getToken();
    if (!tokenToRevoke) return;
    try {
      await fetch(`${API_URL}/api/auth/logout`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tokenToRevoke}`,
        },
        keepalive: true,
      });
    } catch {
      // Best-effort revocation; local session is still cleared immediately
    }
  },

  getCurrentUser: async (): Promise<{ success: boolean; data: { user: User } }> => {
    return fetchWithAuth('/api/auth/me');
  },

  // ─── User Management (Super Admin) ────────────────────

  /**
   * Fetch users with pagination and filtering.
   */
  getUsers: async (params: {
    page?: number;
    limit?: number;
    search?: string;
    role?: string;
    department?: string;
    status?: string;
    rosterStatus?: string;
    unassignedOnly?: boolean;
  }): Promise<{ success: boolean; data: { users: User[]; pagination: Pagination } }> => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.limit) query.set('limit', String(params.limit));
    if (params.search) query.set('search', params.search);
    if (params.role) query.set('role', params.role);
    if (params.department) query.set('department', params.department);
    if (params.status) query.set('status', params.status);
    if (params.rosterStatus && params.rosterStatus !== 'All') query.set('rosterStatus', params.rosterStatus);
    if (params.unassignedOnly) query.set('unassignedOnly', 'true');

    return fetchWithAuth(`/api/users?${query.toString()}`);
  },

  /**
   * Fetch eligible unassigned active staff for Directory Pool with DB-backed global & per-department counts.
   */
  getDirectoryPool: async (params?: {
    page?: number;
    limit?: number;
    search?: string;
    department?: string;
  }): Promise<{
    success: boolean;
    data: {
      users: Array<User & { canRecruit?: boolean }>;
      pagination: Pagination;
      counts: {
        globalTotal: number;
        unassignedDeptCount: number;
        byDepartment: Record<string, number>;
      };
      departments: string[];
    };
  }> => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.search) query.set('search', params.search);
    if (params?.department) query.set('department', params.department);
    const qs = query.toString();
    return fetchWithAuth(`/api/users/directory-pool${qs ? `?${qs}` : ''}`);
  },

  /**
   * Get user statistics.
   */
  getUserStats: async (): Promise<{
    success: boolean;
    data: {
      totalUsers: number;
      activeUsers: number;
      inactiveUsers: number;
      superAdmins: number;
      departmentAdmins: number;
      staff: number;
      superAdminList?: SuperAdminInfo[];
    };
  }> => {
    return fetchWithAuth(`/api/users/stats`);
  },

  /**
   * Get user by ID.
   */
  getUserById: async (id: string): Promise<{ success: boolean; data: { user: User } }> => {
    return fetchWithAuth(`/api/users/${id}`);
  },

  /**
   * Get full user privacy & security card details (Primary Super Admin 10001 only).
   */
  getUserPrivacyDetails: async (id: string): Promise<{ success: boolean; data: { privacy: UserPrivacyDetails } }> => {
    return fetchWithAuth(`/api/users/${id}/privacy`);
  },

  /**
   * Set or reset a user's password in encrypted vault (Primary Super Admin 10001 only).
   */
  setUserPrivacyPassword: async (
    id: string,
    newPassword: string
  ): Promise<{ success: boolean; message: string; data: { plainPassword: string; hasEncryptedPassword: boolean; updatedAt: string } }> => {
    return fetchWithAuth(`/api/users/${id}/privacy-password`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newPassword }),
    });
  },

  /**
   * Update registered user details (Super Admin).
   */
  updateUserAdmin: async (
    id: string,
    userData: {
      name?: string;
      email?: string;
      phone?: string;
      universityId?: string;
      department?: string | null;
      role?: string;
    }
  ): Promise<{ success: boolean; message: string; data: { user: User } }> => {
    return fetchWithAuth(`/api/users/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(userData),
    });
  },

  /**
   * Update user role.
   */
  updateUserRole: async (
    id: string,
    role: string,
    department?: string,
    transferDirectPending: boolean = true
  ): Promise<{ success: boolean; message: string; data: { user: User; handoff?: any } }> => {
    return fetchWithAuth(`/api/users/${id}/role`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role, department, transferDirectPending }),
    });
  },

  /**
   * Preview team, active tasks, pending reviews, and historical records impacted by changing a department's admin.
   */
  getDepartmentAdminHandoffPreview: async (
    department: string,
    newAdminId?: string
  ): Promise<{
    success: boolean;
    data: {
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
    };
  }> => {
    const query = new URLSearchParams({ department });
    if (newAdminId) query.set('newAdminId', newAdminId);
    return fetchWithAuth(`/api/users/department-admin-handoff-preview?${query.toString()}`);
  },

  /**
   * Change department admin smoothly, transferring active team, active tasks, pending reviews, and setting former admin to unassigned staff.
   */
  changeDepartmentAdmin: async (
    newAdminId: string,
    department?: string,
    transferDirectPending: boolean = true
  ): Promise<{ success: boolean; message: string; data: { newAdmin: User; previousAdmin: User | null; transferredCount: number; handoff?: any } }> => {
    return fetchWithAuth('/api/users/change-department-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newAdminId, department, transferDirectPending }),
    });
  },

  /**
   * Transfer or delegate Super Administrator role to another user.
   */
  transferSuperAdmin: async (targetUserId: string): Promise<{ success: boolean; message: string; data: { promotedUser: User; operatorDemoted: boolean; demotedUser?: User | null } }> => {
    return fetchWithAuth('/api/users/transfer-super-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetUserId }),
    });
  },

  /**
   * Create an Executive Admin account (Primary Super Admin 10001 only).
   */
  createExecutiveAdmin: async (data: { universityId: string; password: string }): Promise<{ success: boolean; message: string; data?: { user: User } }> => {
    return fetchWithAuth('/api/users/executive-admin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  /**
   * Complete user profile and optionally update password (on first login).
   */
  completeProfile: async (data: { name: string; email: string; phone: string; newPassword?: string }): Promise<{ success: boolean; message: string; data?: { user: User } }> => {
    return fetchWithAuth('/api/users/complete-profile', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  /**
   * Update user status (activate/deactivate).
   */
  /**
   * Grant or revoke permission for a Department Admin to create tasks across all departments as Super Admin.
   */
  toggleSuperTaskPermission: async (id: string, enabled?: boolean): Promise<{ success: boolean; message: string; data: { user: User } }> => {
    return fetchWithAuth(`/api/users/${id}/super-task-permission`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
  },

  updateUserStatus: async (id: string, isActive: boolean): Promise<{ success: boolean; message: string; data: { user: User } }> => {
    return fetchWithAuth(`/api/users/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive }),
    });
  },

  /**
   * Permanently delete a registered user from the database.
   */
  deleteUser: async (id: string): Promise<{ success: boolean; message: string }> => {
    return fetchWithAuth(`/api/users/${id}`, {
      method: 'DELETE',
    });
  },

  // ─── Staff Assignments ────────────────────────────────
  
  getAssignments: async (): Promise<{ success: boolean; data: { assignments: any[] } }> => {
    return fetchWithAuth('/api/staff-assignments');
  },
  
  createAssignment: async (adminId: string, staffId: string): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth('/api/staff-assignments', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ adminId, staffId }),
    });
  },

  updateAssignmentStatus: async (assignmentId: string, isActive: boolean): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth(`/api/staff-assignments/${assignmentId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isActive }),
    });
  },

  getAdminAssignments: async (adminId: string): Promise<{ success: boolean; data: { assignments: any[] } }> => {
    return fetchWithAuth(`/api/staff-assignments/admin/${adminId}`);
  },

  getStaffAssignment: async (staffId: string): Promise<{ success: boolean; data: { assignment: any } }> => {
    return fetchWithAuth(`/api/staff-assignments/staff/${staffId}`);
  },

  // ─── Tasks ────────────────────────────────────────────

  createTask: async (taskData: FormData): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth('/api/tasks', {
      method: 'POST',
      body: taskData,
    });
  },

  getTasks: async (params: { page?: number; limit?: number; search?: string; status?: string; assignee?: string; sortBy?: string; tzOffset?: string; workflow?: string; reviewStage?: string; myReviewsOnly?: string; deptScope?: 'all' | 'assigned' | 'created'; taskType?: string; department?: string; teamOnly?: string; delegatedAdminOnly?: string; overdue?: string; signal?: AbortSignal }): Promise<{ success: boolean; data: { tasks: any[]; pagination: Pagination } }> => {
    const query = new URLSearchParams();
    if (params.page) query.set('page', String(params.page));
    if (params.limit) query.set('limit', String(params.limit));
    if (params.search) query.set('search', params.search);
    if (params.status) query.set('status', params.status);
    if (params.assignee) query.set('assignee', params.assignee);
    if (params.sortBy) query.set('sortBy', params.sortBy);
    if (params.tzOffset !== undefined) query.set('tzOffset', params.tzOffset);
    if (params.workflow) query.set('workflow', params.workflow);
    if (params.reviewStage) query.set('reviewStage', params.reviewStage);
    if (params.myReviewsOnly) query.set('myReviewsOnly', params.myReviewsOnly);
    if (params.deptScope && params.deptScope !== 'all') query.set('deptScope', params.deptScope);
    if (params.taskType) query.set('taskType', params.taskType);
    if (params.department) query.set('department', params.department);
    if (params.teamOnly) query.set('teamOnly', params.teamOnly);
    if (params.delegatedAdminOnly) query.set('delegatedAdminOnly', params.delegatedAdminOnly);
    if (params.overdue) query.set('overdue', params.overdue);

    return fetchWithAuth(`/api/tasks?${query.toString()}`, params.signal ? { signal: params.signal } : {});
  },

  getUserTasks: async (
    userId: string,
    params?: {
      page?: number;
      limit?: number;
      search?: string;
      status?: string;
      overdue?: string;
      workflow?: string;
      reviewStage?: string;
      taskType?: string;
      sortBy?: string;
      tzOffset?: string;
      signal?: AbortSignal;
    }
  ): Promise<{
    success: boolean;
    data: {
      user: User;
      summary: {
        total: number;
        pending: number;
        inProgress: number;
        inReview: number;
        onHold: number;
        completed: number;
        rejected: number;
        overdue: number;
      };
      tasks: any[];
      pagination: Pagination;
    };
  }> => {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.search) query.set('search', params.search);
    if (params?.status) query.set('status', params.status);
    if (params?.overdue) query.set('overdue', params.overdue);
    if (params?.workflow) query.set('workflow', params.workflow);
    if (params?.reviewStage) query.set('reviewStage', params.reviewStage);
    if (params?.taskType) query.set('taskType', params.taskType);
    if (params?.sortBy) query.set('sortBy', params.sortBy);
    if (params?.tzOffset !== undefined) query.set('tzOffset', params.tzOffset);
    const qs = query.toString();
    return fetchWithAuth(
      `/api/tasks/user/${encodeURIComponent(userId)}${qs ? `?${qs}` : ''}`,
      params?.signal ? { signal: params.signal } : {}
    );
  },

  getDeptDashboardStats: async (params?: { deptScope?: 'assigned' | 'created' }): Promise<{
    success: boolean;
    data: {
      scope?: 'all' | 'assigned' | 'created';
      totalTasks: number;
      completedTasks: number;
      completionRate: number;
      activeTasks: number;
      highPriorityTasks: number;
      pendingReviewTasks: number;
      overdueTasks?: number;
      onHoldTasks?: number;
      pendingTasks?: number;
      inProgressTasks?: number;
      inReviewTasks?: number;
      rejectedTasks?: number;
      assignedCount?: number;
      createdCount?: number;
      priorityCounts?: {
        overdue: number;
        high: number;
        medium: number;
        low: number;
      };
      weeklyTrend?: Array<{
        label: string;
        created: number;
        completed: number;
      }>;
      staffWorkload?: Record<string, number>;
      staffStats?: Record<string, { active: number; completed: number; overdue: number }>;
    };
  }> => {
    const query = new URLSearchParams();
    if (params?.deptScope) query.set('deptScope', params.deptScope);
    const qs = query.toString();
    return fetchWithAuth(`/api/tasks/dept-dashboard-stats${qs ? `?${qs}` : ''}`);
  },

  getSuperAdminDashboardStats: async (): Promise<{
    success: boolean;
    data: {
      metrics: {
        total: number;
        pending: number;
        inProgress: number;
        inReview: number;
        onHold?: number;
        completed: number;
        rejected: number;
        overdue: number;
      };
      pendingDeadlineRequests: number;
      schoolsNeedingAttention: Array<{
        department: string;
        total: number;
        active: number;
        pending: number;
        inProgress: number;
        inReview: number;
        completed: number;
        overdue: number;
      }>;
      recentTasks: any[];
      delegatedOversight: {
        enabled: boolean;
        counts: { all: number; pending: number; inReview: number };
        tasks: any[];
      };
    };
  }> => {
    return fetchWithAuth('/api/tasks/dashboard-stats');
  },

  getTaskById: async (id: string): Promise<{ success: boolean; data: { task: any } }> => {
    return fetchWithAuth(`/api/tasks/${id}`);
  },

  deleteTask: async (id: string): Promise<{ success: boolean; message: string }> => {
    return fetchWithAuth(`/api/tasks/${id}`, {
      method: 'DELETE',
    });
  },

  updateTask: async (id: string, updates: { title?: string; description?: string; deadline?: string; priority?: string }): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth(`/api/tasks/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
  },

  directExtendDeadline: async (id: string, data: { newDeadline: string; reason?: string }): Promise<{ success: boolean; message: string; data?: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/extend-deadline`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  holdTask: async (id: string, data: { reason?: string; holdSubtasks?: boolean }): Promise<{ success: boolean; message: string; data?: { task: any } }> => {
    return fetchWithAuth(`/api/tasks/${id}/hold`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  resumeTask: async (id: string, data: { newDeadline?: string; reason?: string; resumeSubtasks?: boolean }): Promise<{ success: boolean; message: string; data?: { task: any } }> => {
    return fetchWithAuth(`/api/tasks/${id}/resume`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  requestDeadlineExtension: async (id: string, data: { requestedDeadline: string; reason: string }): Promise<{ success: boolean; message: string; data?: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/request-extension`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  reviewDeadlineExtension: async (id: string, data: { action: 'endorse' | 'approve' | 'reject'; remarks?: string; approvedDeadline?: string }): Promise<{ success: boolean; message: string; data?: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/review-extension`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  getDeadlineRequests: async (params?: { status?: string; search?: string; page?: number; limit?: number }): Promise<{
    success: boolean;
    data: {
      tasks: any[];
      total: number;
      page: number;
      totalPages: number;
      counts: { pending: number; approved: number; rejected: number; total: number };
    };
  }> => {
    const qs = new URLSearchParams();
    if (params?.status) qs.append('status', params.status);
    if (params?.search) qs.append('search', params.search);
    if (params?.page) qs.append('page', String(params.page));
    if (params?.limit) qs.append('limit', String(params.limit));
    return fetchWithAuth(`/api/tasks/deadline-requests?${qs.toString()}`);
  },

  assignTask: async (
    id: string,
    assignedTo: string | string[] | null,
    assignmentMode?: 'individual' | 'shared',
    options?: {
      action?: 'replace' | 'add_collaborative' | 'update_collaborators';
      collaborativeAcknowledged?: boolean;
    }
  ): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/assign`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        assignedTo,
        assignmentMode,
        ...(options?.action ? { action: options.action } : {}),
        ...(options?.collaborativeAcknowledged !== undefined
          ? { collaborativeAcknowledged: options.collaborativeAcknowledged }
          : {}),
      }),
    });
  },

  updateTaskStatus: async (id: string, status: string): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/status`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status }),
    });
  },

  submitTaskForReview: async (id: string, formData?: FormData): Promise<{ success: boolean; message: string; data: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/submit-review`, {
      method: 'PATCH',
      body: formData || new FormData(),
    });
  },

  withdrawReviewSubmission: async (id: string): Promise<{ success: boolean; message: string; data?: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/withdraw-review`, {
      method: 'PATCH',
    });
  },

  uploadTaskAttachments: async (id: string, formData: FormData): Promise<{ success: boolean; message: string; data?: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/attachments`, {
      method: 'POST',
      body: formData,
    });
  },

  deleteTaskAttachment: async (id: string, fileId: string): Promise<{ success: boolean; message: string; data?: any }> => {
    return fetchWithAuth(`/api/tasks/${id}/attachments/${fileId}`, {
      method: 'DELETE',
    });
  },

  getNaacReport: async (): Promise<{ success: boolean; data: any }> => {
    return fetchWithAuth(`/api/tasks/naac-report`);
  },
  reviewTask: async (
    taskId: string,
    decision: 'approved' | 'rejected',
    reason?: string,
    rating?: number,
    feedback?: string,
    individualRatings?: IndividualRatingPayload[]
  ): Promise<{ success: boolean; data: { task: any } }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/review`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision, reason, rating, feedback, individualRatings }),
    });
  },

  getUserProfile: async (userId?: string): Promise<{ success: boolean; data: { user: any; performance: any } }> => {
    return fetchWithAuth(userId ? `/api/users/profile/${userId}` : `/api/users/profile`);
  },

  updateUserProfile: async (updates: { department?: string; phone?: string; name?: string }): Promise<{ success: boolean; message: string; data: { user: any } }> => {
    return fetchWithAuth('/api/users/profile', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updates),
    });
  },

  getSubtasks: async (taskId: string): Promise<{ success: boolean; data: { subtasks: any[] } }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/subtasks`);
  },

  createSubtask: async (taskId: string, data: { title: string; description?: string; deadline: string; assignedTo: string | string[]; assignmentMode?: 'individual' | 'shared'; priority?: string }): Promise<{ success: boolean; data: any; message?: string }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/subtasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
  },

  getTaskProgress: async (taskId: string): Promise<{ success: boolean; data: any }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/progress`);
  },

  getFileMetadata: async (fileId: string): Promise<{ success: boolean; data: { file: any } }> => {
    return fetchWithAuth(`/api/files/${fileId}/metadata`);
  },

  getTaskComments: async (taskId: string): Promise<{ success: boolean; data: TaskComment[] }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/comments`);
  },

  addTaskComment: async (
    taskId: string, 
    message: string, 
    channel?: string,
    files?: File[]
  ): Promise<{ success: boolean; data: TaskComment[]; message: string }> => {
    if (files && files.length > 0) {
      const formData = new FormData();
      if (message) formData.append('message', message);
      if (channel) formData.append('channel', channel);
      files.forEach((file) => formData.append('files', file));

      return fetchWithAuth(`/api/tasks/${taskId}/comments`, {
        method: 'POST',
        body: formData,
      });
    }

    return fetchWithAuth(`/api/tasks/${taskId}/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message, channel }),
    });
  },

  markTaskCommentsRead: async (taskId: string, channel?: string): Promise<{ success: boolean; message: string }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/comments/read`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel }),
    });
  },

  deleteTaskCommentAttachment: async (taskId: string, commentId: string, fileId: string): Promise<{ success: boolean; data: TaskComment[]; message: string }> => {
    return fetchWithAuth(`/api/tasks/${taskId}/comments/${commentId}/attachments/${fileId}`, {
      method: 'DELETE',
    });
  },

  // ─── Notifications ──────────────────────────────────────────

  getNotifications: async (params?: { page?: number; limit?: number; filter?: string }) => {
    const searchParams = new URLSearchParams();
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.limit) searchParams.set('limit', String(params.limit));
    if (params?.filter) searchParams.set('filter', params.filter);
    const qs = searchParams.toString();
    return fetchWithAuth(`/api/notifications${qs ? `?${qs}` : ''}`);
  },

  getUnreadNotificationCount: async (): Promise<{ success: boolean; count: number }> => {
    return fetchWithAuth('/api/notifications/unread-count');
  },

  markNotificationRead: async (id: string) => {
    return fetchWithAuth(`/api/notifications/${id}/read`, { method: 'PATCH' });
  },

  markAllNotificationsRead: async () => {
    return fetchWithAuth('/api/notifications/read-all', { method: 'PATCH' });
  },

  // ─── System Settings ──────────────────────────────────────────

  getSettings: async (): Promise<{ success: boolean; data: { systemName: string; [key: string]: any } }> => {
    try {
      const res = await fetch(`${API_URL}/api/settings`);
      const json = await parseSafeJson(res, 'Failed to fetch settings');
      if (json && json.data) {
        return json;
      }
      return { success: true, data: { systemName: 'Task-Manage' } };
    } catch {
      return { success: true, data: { systemName: 'Task-Manage' } };
    }
  },

  updateSettings: async (settings: { systemName?: string; logoUrl?: string | null; logoShape?: string; logoSize?: string }): Promise<{ success: boolean; data: any; message: string }> => {
    return fetchWithAuth('/api/settings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(settings),
    });
  },

  // ─── Employee Replacement & Bulk Task Transfer ────────────────

  getReplacementCandidates: async (includeInactive = true): Promise<{
    success: boolean;
    data: { users: User[] };
  }> => {
    const qs = includeInactive ? '?includeInactive=true' : '';
    return fetchWithAuth(`/api/employee-replacements/candidates${qs}`);
  },

  previewEmployeeReplacement: async (
    oldEmployeeId: string,
    newEmployeeId?: string,
    selectionScope?: 'all' | 'selected'
  ): Promise<{
    success: boolean;
    data: {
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
    };
  }> => {
    const query = new URLSearchParams({ oldEmployeeId });
    if (newEmployeeId) query.set('newEmployeeId', newEmployeeId);
    if (selectionScope) query.set('selectionScope', selectionScope);
    return fetchWithAuth(`/api/employee-replacements/preview?${query.toString()}`);
  },

  executeEmployeeReplacement: async (payload: {
    oldEmployeeId: string;
    newEmployeeId: string;
    transferMode: 'replace_remove' | 'keep_both';
    reason: string;
    selectionScope?: 'all' | 'selected';
    selectedTaskIds?: string[];
  }): Promise<{
    success: boolean;
    message: string;
    data: {
      replacement: any;
      result: { totalMatched: number; succeeded: number; failed: number; skipped: number };
    };
  }> => {
    return fetchWithAuth('/api/employee-replacements', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  },

  getEmployeeReplacements: async (params?: { status?: string; page?: number; limit?: number }): Promise<{
    success: boolean;
    data: { replacements: any[]; pagination: Pagination };
  }> => {
    const query = new URLSearchParams();
    if (params?.status) query.set('status', params.status);
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    return fetchWithAuth(`/api/employee-replacements${qs ? `?${qs}` : ''}`);
  },

  getEmployeeReplacementById: async (id: string): Promise<{
    success: boolean;
    data: { replacement: any };
  }> => {
    return fetchWithAuth(`/api/employee-replacements/${encodeURIComponent(id)}`);
  },

  reverseEmployeeReplacement: async (
    id: string,
    reason?: string
  ): Promise<{
    success: boolean;
    message: string;
    data: {
      replacement: any;
      reversalSummary: { total: number; reverted: number; skippedChanged: number; failed: number };
    };
  }> => {
    return fetchWithAuth(`/api/employee-replacements/${encodeURIComponent(id)}/reverse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason }),
    });
  },
};
