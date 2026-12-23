import React, { useEffect, useState, useMemo, useCallback, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Users, 
  Award, 
  ClipboardList, 
  Search,
  UserPlus,
  Mail,
  Phone,
  Building2,
  X,
  RotateCcw,
  Lock
} from 'lucide-react';
import { api, User, Department } from '../services/api';
import { useAuth } from '../context/AuthContext';
import { ListRowSkeletons, CardGridSkeleton } from '../components/Skeleton';
import PageSelector from '../components/PageSelector';
import './DeptAdminStaffPage.css';

type DirectoryPoolUser = User & { canRecruit?: boolean };

const DIRECTORY_PAGE_SIZE = 24;

const DeptAdminStaffPage: React.FC = () => {
  const navigate = useNavigate();
  const { currentUser: user } = useAuth();
  const [roster, setRoster] = useState<any[]>([]);
  const [directory, setDirectory] = useState<DirectoryPoolUser[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [poolDepartments, setPoolDepartments] = useState<string[]>([]);
  const [directoryGlobalTotal, setDirectoryGlobalTotal] = useState<number>(0);
  const [directoryTotal, setDirectoryTotal] = useState<number>(0);
  const [directoryPage, setDirectoryPage] = useState<number>(1);
  const [directoryTotalPages, setDirectoryTotalPages] = useState<number>(1);
  const [loading, setLoading] = useState(true);
  const [directoryLoading, setDirectoryLoading] = useState(true);
  const [addingStaffId, setAddingStaffId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [rosterSearch, setRosterSearch] = useState('');
  const [directorySearch, setDirectorySearch] = useState('');
  const [debouncedDirectorySearch, setDebouncedDirectorySearch] = useState('');
  const [rosterDeptFilter, setRosterDeptFilter] = useState('All');
  const [directoryDeptFilter, setDirectoryDeptFilter] = useState('All');
  const latestPoolRequestRef = useRef(0);

  useEffect(() => {
    const trimmed = directorySearch.trim();
    if (!trimmed) {
      setDebouncedDirectorySearch('');
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedDirectorySearch(trimmed);
    }, 250);
    return () => clearTimeout(timer);
  }, [directorySearch]);

  const fetchRosterAndDepartments = useCallback(async () => {
    try {
      if (!user) return;
      const assignmentsRes = await api.getAdminAssignments(user.id);
      const assignments = assignmentsRes.data.assignments || [];
      setRoster(assignments.map((a: any) => a.staffId).filter(Boolean));

      try {
        const deptRes = await api.getDepartments();
        if (deptRes.success && deptRes.data?.departments) {
          setDepartments(deptRes.data.departments);
        }
      } catch (deptErr) {
        console.error('Failed to load departments', deptErr);
      }
    } catch (err: any) {
      console.error('Failed to load roster data', err);
      setErrorMsg(err.message || 'Failed to load staff data');
    } finally {
      setLoading(false);
    }
  }, [user]);

  const fetchDirectoryPool = useCallback(async () => {
    if (!user) return;
    const requestId = ++latestPoolRequestRef.current;
    try {
      setDirectoryLoading(true);
      setErrorMsg(null);
      const poolRes = await api.getDirectoryPool({
        department: directoryDeptFilter,
        search: debouncedDirectorySearch || undefined,
        page: directoryPage,
        limit: DIRECTORY_PAGE_SIZE,
      });
      if (requestId !== latestPoolRequestRef.current) return;

      const data = poolRes.data;
      setDirectory(data?.users || []);
      setDirectoryTotal(data?.pagination?.total ?? 0);
      setDirectoryTotalPages(data?.pagination?.totalPages ?? 1);
      setDirectoryGlobalTotal(data?.counts?.globalTotal ?? 0);
      if (Array.isArray(data?.departments)) {
        setPoolDepartments(data.departments);
      }
    } catch (err: any) {
      if (requestId !== latestPoolRequestRef.current) return;
      console.error('Failed to load directory pool', err);
      setErrorMsg(err.message || 'Failed to load directory pool');
    } finally {
      if (requestId === latestPoolRequestRef.current) {
        setDirectoryLoading(false);
      }
    }
  }, [user, directoryDeptFilter, debouncedDirectorySearch, directoryPage]);

  useEffect(() => {
    fetchRosterAndDepartments();
  }, [fetchRosterAndDepartments]);

  useEffect(() => {
    fetchDirectoryPool();
  }, [fetchDirectoryPool]);

  const handleAddStaff = async (staffId: string) => {
    if (!user) return;
    try {
      setAddingStaffId(staffId);
      await api.createAssignment(user.id, staffId);
      await Promise.all([fetchRosterAndDepartments(), fetchDirectoryPool()]);
    } catch (err: any) {
      console.error('Failed to add staff', err);
      alert(err?.message || 'Failed to add staff to roster.');
    } finally {
      setAddingStaffId(null);
    }
  };

  // Unique sorted list of ALL university departments for Directory Pool filter
  const availableDirectoryDepartments = useMemo(() => {
    const set = new Set<string>();
    departments.forEach(d => {
      if (d.name && d.name.trim()) set.add(d.name.trim());
    });
    poolDepartments.forEach(name => {
      if (name && name.trim()) set.add(name.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [departments, poolDepartments]);

  // Unique sorted list of departments for roster filter
  const availableRosterDepartments = useMemo(() => {
    const set = new Set<string>();
    departments.forEach(d => {
      if (d.name && d.name.trim()) set.add(d.name.trim());
    });
    roster.forEach(r => {
      if (r.department && r.department.trim()) set.add(r.department.trim());
    });
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [departments, roster]);

  const filteredRoster = roster.filter(r => {
    const term = rosterSearch.trim().toLowerCase();
    const matchesSearch = !term || (
      (r.name && r.name.toLowerCase().includes(term)) ||
      (r.email && r.email.toLowerCase().includes(term)) ||
      (r.universityId && r.universityId.toLowerCase().includes(term)) ||
      (r.department && r.department.toLowerCase().includes(term))
    );

    const matchesDept = 
      rosterDeptFilter === 'All'
        ? true
        : rosterDeptFilter === 'Unassigned'
          ? (!r.department || r.department.trim() === '' || r.department.toLowerCase() === 'unassigned')
          : (r.department && r.department.toLowerCase() === rosterDeptFilter.toLowerCase());

    return matchesSearch && matchesDept;
  });

  // Defensive dedupe against current roster (backend already excludes active StaffAssignments)
  const rosterIdSet = useMemo(
    () => new Set(roster.map((r) => String(r._id || r.id))),
    [roster]
  );

  const filteredDirectory = useMemo(
    () => directory.filter((u) => !rosterIdSet.has(String(u._id || u.id))),
    [directory, rosterIdSet]
  );

  const activeCount = roster.filter(r => r.isActive !== false).length;
  const directoryStart = directoryTotal > 0 ? (directoryPage - 1) * DIRECTORY_PAGE_SIZE + 1 : 0;
  const directoryEnd = Math.min(directoryPage * DIRECTORY_PAGE_SIZE, directoryTotal);

  return (
    <div className="dept-staff-container">
      {/* Main Content */}
      <div className="dept-staff-main">
        
        {/* Page Header */}
        <div className="dept-staff-header">
          <div>
            <h1 className="dept-staff-title">Manage Team</h1>
            <p className="dept-staff-subtitle">Oversee department roster, assign roles, and recruit university staff.</p>
          </div>
        </div>

        {/* Overview Widgets */}
        <div className="dept-staff-overview">
          <div className="overview-card">
            <div className="overview-card-header">
              <Users className="overview-icon" size={20} />
              <div className="overview-title">Total Staff</div>
            </div>
            <div className="overview-value">
              {roster.length}
            </div>
            <div className="overview-sub">Total assigned</div>
          </div>

          <div className="overview-card">
            <div className="overview-card-header">
              <Award className="overview-icon" size={20} />
              <div className="overview-title">Active Members</div>
            </div>
            <div className="overview-value">
              {activeCount}
            </div>
            <div className="overview-sub">Currently Active</div>
          </div>

          <div className="overview-card">
            <div className="overview-card-header">
              <ClipboardList className="overview-icon" size={20} />
              <div className="overview-title">Directory Pool</div>
            </div>
            <div className="overview-value">
              {directoryGlobalTotal}
            </div>
            <div className="overview-sub">Available to recruit</div>
          </div>
        </div>

        {/* Current Roster Section */}
        <div className="roster-section">
          <div className="roster-header">
            <div>
              <h2 className="roster-title">
                Current Roster
                <span style={{ fontSize: '0.85rem', fontWeight: 500, color: '#64748b', marginLeft: '0.5rem' }}>
                  ({filteredRoster.length}{filteredRoster.length !== roster.length ? ` of ${roster.length}` : ''})
                </span>
              </h2>
            </div>
            <div className="roster-controls">
              {availableRosterDepartments.length > 0 && (
                <div className="roster-filter-select-wrapper">
                  <Building2 size={15} className="roster-filter-icon" />
                  <select
                    className="roster-dept-select"
                    value={rosterDeptFilter}
                    onChange={(e) => setRosterDeptFilter(e.target.value)}
                    title="Filter roster by Department"
                  >
                    <option value="All">All Departments</option>
                    {availableRosterDepartments.map((dept) => (
                      <option key={dept} value={dept}>
                        {dept}
                      </option>
                    ))}
                    <option value="Unassigned">Unassigned (No Dept)</option>
                  </select>
                </div>
              )}

              <div className="roster-search">
                <Search className="roster-search-icon" size={16} />
                <input 
                  type="text" 
                  placeholder="Filter roster..." 
                  value={rosterSearch}
                  onChange={(e) => setRosterSearch(e.target.value)}
                />
                {rosterSearch && (
                  <button
                    type="button"
                    className="roster-search-clear-btn"
                    onClick={() => setRosterSearch('')}
                    title="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {(rosterDeptFilter !== 'All' || rosterSearch) && (
                <button
                  type="button"
                  className="roster-clear-filter-btn"
                  onClick={() => {
                    setRosterDeptFilter('All');
                    setRosterSearch('');
                  }}
                  title="Reset filters"
                >
                  <RotateCcw size={13} />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          {loading ? (
            <div style={{ padding: '1.25rem 1.5rem' }}>
              <ListRowSkeletons count={5} />
            </div>
          ) : filteredRoster.length === 0 ? (
            <div className="roster-empty-state">
              <Users size={40} className="roster-empty-icon" />
              <p className="roster-empty-text">
                {roster.length === 0 
                  ? 'No staff assigned to your department yet. Recruit members from the Directory Pool below.'
                  : 'No staff members match the selected filters.'}
              </p>
            </div>
          ) : (
            <div className="roster-table-container">
              <table className="roster-table">
                <thead>
                  <tr>
                    <th>Staff Member</th>
                    <th>Role / Dept</th>
                    <th>Status</th>
                    <th style={{ textAlign: 'right', width: '140px' }}>Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredRoster.map((staff) => {
                    const staffId = staff._id || staff.id;
                    return (
                    <tr key={staffId}>
                      <td>
                        <div className="staff-member-col">
                          <div 
                            className="staff-avatar" 
                            style={{ backgroundImage: `url(https://ui-avatars.com/api/?name=${encodeURIComponent(staff.name)}&background=e2e8f0)` }}
                          ></div>
                          <div>
                            <div className="staff-name">{staff.name}</div>
                            <div className="staff-id">ID: {staff.universityId || staff._id?.toString().substring(0,6)}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div className="role-title">Staff</div>
                        {staff.department ? (
                          <span className="dir-card-dept-badge">
                            <Building2 size={11} /> {staff.department}
                          </span>
                        ) : (
                          <span className="dir-card-no-dept-badge">
                            No Dept
                          </span>
                        )}
                      </td>
                      <td>
                        <span className={`status-badge ${staff.isActive !== false ? 'active' : 'sabbatical'}`}>
                          <div className="status-dot"></div> {staff.isActive !== false ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      <td className="roster-actions-cell">
                        <button
                          type="button"
                          className="roster-view-tasks-btn"
                          onClick={() => navigate(`/admin/staff/${staffId}/tasks`)}
                          title={`View all tasks assigned to ${staff.name}`}
                          aria-label={`View tasks for ${staff.name}`}
                        >
                          <ClipboardList size={15} />
                          <span>View Tasks</span>
                        </button>
                      </td>
                    </tr>
                  );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        {/* Directory Pool Section */}
        <div className="roster-section" style={{ marginTop: '2rem' }}>
          <div className="roster-header">
            <div>
              <h2 className="roster-title">
                Directory Pool
                <span style={{ fontSize: '0.85rem', fontWeight: 500, color: '#64748b', marginLeft: '0.5rem' }}>
                  ({directoryTotal})
                </span>
              </h2>
              <p style={{ color: '#64748b', fontSize: '0.875rem', marginTop: '0.25rem' }}>
                {directoryTotal > 0
                  ? `Showing ${directoryStart}-${directoryEnd} of ${directoryTotal} eligible unassigned staff across ${directoryDeptFilter === 'All' ? 'all departments' : directoryDeptFilter === 'Unassigned' ? 'unassigned (no dept)' : directoryDeptFilter}.`
                  : 'Available unassigned active staff across the university.'}
              </p>
            </div>
            <div className="roster-controls">
              {/* Department Filter */}
              <div className="roster-filter-select-wrapper">
                <Building2 size={15} className="roster-filter-icon" />
                <select
                  className="roster-dept-select"
                  value={directoryDeptFilter}
                  onChange={(e) => {
                    setDirectoryDeptFilter(e.target.value);
                    setDirectoryPage(1);
                  }}
                  title="Filter directory by Department"
                >
                  <option value="All">All Departments</option>
                  {availableDirectoryDepartments.map((dept) => (
                    <option key={dept} value={dept}>
                      {dept}
                    </option>
                  ))}
                  <option value="Unassigned">Unassigned (No Dept)</option>
                </select>
              </div>

              {/* Search */}
              <div className="roster-search">
                <Search className="roster-search-icon" size={16} />
                <input 
                  type="text" 
                  placeholder="Search university staff..." 
                  value={directorySearch}
                  onChange={(e) => {
                    setDirectorySearch(e.target.value);
                    setDirectoryPage(1);
                  }}
                />
                {directorySearch && (
                  <button
                    type="button"
                    className="roster-search-clear-btn"
                    onClick={() => {
                      setDirectorySearch('');
                      setDebouncedDirectorySearch('');
                      setDirectoryPage(1);
                    }}
                    title="Clear search"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>

              {/* Reset Button */}
              {(directoryDeptFilter !== 'All' || directorySearch) && (
                <button
                  type="button"
                  className="roster-clear-filter-btn"
                  onClick={() => {
                    setDirectoryDeptFilter('All');
                    setDirectorySearch('');
                    setDebouncedDirectorySearch('');
                    setDirectoryPage(1);
                  }}
                  title="Reset directory filters"
                >
                  <RotateCcw size={13} />
                  <span>Reset</span>
                </button>
              )}
            </div>
          </div>

          <div className="dir-card-list" style={{ 
            display: 'grid', 
            gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))',
            gap: '1.5rem',
            padding: '1.5rem',
            backgroundColor: 'white'
          }}>
            {errorMsg ? (
              <div style={{ gridColumn: '1 / -1', padding: '1rem', background: '#fee2e2', color: '#ef4444', borderRadius: '0.5rem' }}>
                <strong>Error: </strong> {errorMsg}
              </div>
            ) : directoryLoading ? (
              <div style={{ gridColumn: '1 / -1' }}>
                <CardGridSkeleton count={6} />
              </div>
            ) : filteredDirectory.length === 0 ? (
              <p style={{ gridColumn: '1 / -1', textAlign: 'center', color: '#64748b' }}>
                {directoryGlobalTotal === 0 
                  ? 'No available staff found.'
                  : (directoryDeptFilter !== 'All' || directorySearch)
                    ? 'No eligible unassigned staff match the selected filters.'
                    : 'No staff members match your search.'}
              </p>
            ) : (
              filteredDirectory.map(u => (
                <div key={u.id || u._id} className="dir-card" style={{ 
                  display: 'flex', flexDirection: 'column', height: '100%',
                  border: '1px solid #e2e8f0', borderRadius: '0.75rem',
                  overflow: 'hidden', backgroundColor: '#fff', boxShadow: '0 1px 3px rgba(0,0,0,0.05)'
                }}>
                  <div className="dir-card-header" style={{ padding: '1.25rem', paddingBottom: '1rem', borderBottom: '1px solid #e2e8f0' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                      <div className="user-avatar" style={{ 
                        width: '40px', 
                        height: '40px',
                        borderRadius: '50%',
                        backgroundImage: `url(https://ui-avatars.com/api/?name=${encodeURIComponent(u.name)}&background=e2e8f0&color=1e293b)`,
                        backgroundSize: 'cover'
                      }}></div>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <strong style={{ display: 'block', fontSize: '1rem', color: '#0f172a', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.name}</strong>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
                          <span style={{ 
                            fontSize: '0.75rem', padding: '0.125rem 0.5rem', 
                            borderRadius: '9999px', backgroundColor: '#e2e8f0', 
                            color: '#475569', display: 'inline-block',
                            fontWeight: 600
                          }}>ID: {u.universityId || u._id?.toString().substring(0,6)}</span>
                          {u.department ? (
                            <span className="dir-card-dept-badge">
                              <Building2 size={11} /> {u.department}
                            </span>
                          ) : (
                            <span className="dir-card-no-dept-badge">
                              No Dept
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                  <div className="dir-card-body" style={{ flexGrow: 1, padding: '1.25rem' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem', color: '#4b5563', fontSize: '0.875rem' }}>
                      <Mail size={14} style={{ flexShrink: 0 }} /> 
                      <span style={{ wordBreak: 'break-all' }}>{u.email}</span>
                    </div>
                    {u.phone && (
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem', color: '#4b5563', fontSize: '0.875rem' }}>
                        <Phone size={14} style={{ flexShrink: 0 }} /> {u.phone}
                      </div>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', color: '#4b5563', fontSize: '0.875rem' }}>
                      <Building2 size={14} style={{ flexShrink: 0 }} /> 
                      <span style={{ color: u.department ? '#1e293b' : '#94a3b8', fontWeight: u.department ? 500 : 400 }}>
                        {u.department || 'No department assigned'}
                      </span>
                    </div>
                  </div>
                  <div style={{ padding: '1rem', borderTop: '1px solid #e2e8f0', backgroundColor: '#f8fafc' }}>
                    {u.canRecruit !== false ? (
                      <button 
                        className="btn btn-primary" 
                        style={{ 
                          width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center', 
                          gap: '0.5rem', padding: '0.625rem', backgroundColor: '#3b82f6', 
                          color: 'white', border: 'none', borderRadius: '0.375rem', fontWeight: 600,
                          cursor: addingStaffId === (u.id || u._id) ? 'not-allowed' : 'pointer',
                          opacity: addingStaffId === (u.id || u._id) ? 0.7 : 1
                        }}
                        disabled={addingStaffId === (u.id || u._id)}
                        onClick={() => handleAddStaff(u.id || u._id || '')}
                      >
                        <UserPlus size={16} /> 
                        {addingStaffId === (u.id || u._id) ? 'Adding...' : 'Add to Team'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled
                        title="You can only recruit staff belonging to your own department"
                        style={{
                          width: '100%', display: 'flex', justifyContent: 'center', alignItems: 'center',
                          gap: '0.45rem', padding: '0.625rem', backgroundColor: '#e2e8f0',
                          color: '#64748b', border: '1px solid #cbd5e1', borderRadius: '0.375rem',
                          fontWeight: 600, fontSize: '0.85rem', cursor: 'not-allowed'
                        }}
                      >
                        <Lock size={14} />
                        <span>Different Department</span>
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>

          {!directoryLoading && directoryTotalPages > 1 && (
            <div style={{ padding: '1rem 1.5rem', borderTop: '1px solid #e2e8f0', backgroundColor: '#f8fafc', display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.75rem' }}>
              <span style={{ fontSize: '0.85rem', color: '#64748b' }}>
                Showing {directoryStart}-{directoryEnd} of {directoryTotal} eligible staff
              </span>
              <PageSelector
                currentPage={directoryPage}
                totalPages={directoryTotalPages}
                onPageChange={(selectedPage) => setDirectoryPage(selectedPage)}
                compact
              />
            </div>
          )}
        </div>

      </div>
    </div>
  );
};

export default DeptAdminStaffPage;
