import { onAuthStateChanged, signInWithPopup, signOut, type User } from 'firebase/auth';
import { auth, googleAuthProvider, isFirestoreOfflineError } from './firebase';
import {
  adminCreateProject,
  adminOrHodEditApprovedTopic,
  assignGuideToStudent,
  buildComprehensiveReportSnapshot,
  buildDepartmentProgressReportSnapshot,
  computeTrackingStatus,
  createOrUpdateClass,
  createOrUpdateDepartment,
  createOrUpdateFaculty,
  createOrUpdateStudent,
  createOrUpdateTeam,
  createStudentTeam,
  decideMilestoneSubmission,
  decideProposal,
  downloadAuthenticatedTemplate,
  ensureUserProfile,
  extractStudentPresentationSummary,
  fetchDepartmentReportPdf,
  fetchPortalData,
  fetchReviewReportPdf,
  fetchStudentReportProfile,
  fetchStudentReportProgressAndEvidence,
  fetchStudentReportProject,
  fetchStudentReportTeam,
  generateAndSaveDepartmentReport,
  generateAndSaveReviewReport,
  getEffectiveMilestoneState,
  getTargetPctForSettings,
  inviteMemberToTeam,
  joinTeamByTeamCode,
  leaveStudentTeam,
  normalizeEmail,
  recordGuideReviewAndStatus,
  renderLiveDepartmentReportPdf,
  renderLiveReviewReportPdf,
  resolveCanonicalProjectForStudent,
  resolveDepartmentName,
  respondToTeamInvitation,
  savePresentationLinks,
  saveProjectEvidenceLink,
  saveStudentProposal,
  saveSystemSettings,
  saveUserAccountRole,
  setActiveAuditActor,
  submitReviewMilestoneDocument,
  submitWeeklyProgress,
  triggerBlobDownload,
  updateProjectStatusDirectly,
} from './firestoreService';
import {
  buildErrorReportCsv,
  buildErrorReportXlsx,
  executeBulkImport,
  parseSpreadsheetBuffer,
  validateImportRows,
  type ImportEntityType,
  type ImportExecutionSummary,
  type ImportPreviewResult,
} from './bulkImport';
import {
  DEFAULT_SETTINGS,
  formatDisplayDate,
  getActiveReviewCalendar,
  getDepartmentMilestones,
  getFirstProjectSubmissionWindowState,
  type ActiveStatus,
  type ApprovalStatus,
  type PortalSnapshot,
  type ProjectRecord,
  type ProjectStatus,
  type ProjectTeamRecord,
  type ProjectType,
  type ReviewStatus,
  type StudentRecord,
  type UserAccount,
  type UserRole,
} from './types';

interface SortState {
  key: 'registerNo' | 'studentName' | 'projectTitle' | 'projectStatus' | 'verifiedPct' | 'milestonesApproved';
  dir: 'asc' | 'desc';
}

interface AppState {
  user: UserAccount | null;
  snapshot: PortalSnapshot | null;
  dbError: string | null;
  activeTab: string;
  studentProjectEditMode: boolean;
  selectedProjectTypeDraft: ProjectType | '' | null;
  leaveTeamConfirm: boolean;
  lastGeneratedPdf: { reportId: string; fileName: string; pdfBlob: Blob } | null;
  lastGeneratedDeptPdf: { reportId: string; fileName: string; pdfBlob: Blob; snapshot: Record<string, unknown> } | null;
  deptReportSnapshot: Record<string, unknown> | null;
  deptReportStatus: string;
  reportFetchStatus: string;
  filters: {
    q: string;
    classId: string;
    facultyId: string;
    projectStatus: string;
    approvalStatus: string;
    trackingStatus: string;
  };
  auditFilters: {
    q: string;
    action: string;
    entityType: string;
  };
  sort: SortState;
  page: number;
  pageSize: number;
  bulkImport: {
    importType: ImportEntityType;
    preview: ImportPreviewResult | null;
    summary: ImportExecutionSummary | null;
    rowFilter: 'ALL' | 'VALID' | 'ISSUES';
    busy: boolean;
  };
}

const state: AppState = {
  user: null,
  snapshot: null,
  dbError: null,
  activeTab: '',
  studentProjectEditMode: false,
  selectedProjectTypeDraft: null,
  leaveTeamConfirm: false,
  lastGeneratedPdf: null,
  lastGeneratedDeptPdf: null,
  deptReportSnapshot: null,
  deptReportStatus: '',
  reportFetchStatus: '',
  filters: {
    q: '',
    classId: '',
    facultyId: '',
    projectStatus: '',
    approvalStatus: '',
    trackingStatus: '',
  },
  auditFilters: {
    q: '',
    action: '',
    entityType: '',
  },
  sort: { key: 'registerNo', dir: 'asc' },
  page: 1,
  pageSize: 10,
  bulkImport: {
    importType: 'students',
    preview: null,
    summary: null,
    rowFilter: 'ALL',
    busy: false,
  },
};

function esc(val: unknown): string {
  return String(val ?? '').replace(/[&<>"']/g, (m) => {
    const map: Record<string, string> = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;',
    };
    return map[m] || m;
  });
}

function safeHref(url: unknown): string | null {
  const raw = String(url ?? '').trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    if (u.protocol === 'http:' || u.protocol === 'https:') {
      return u.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function renderSafeLink(url: unknown, label?: string): string {
  const href = safeHref(url);
  if (!href) return '<span style="color:var(--muted);">Not Provided</span>';
  return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label || href)}</a>`;
}

function renderEvidenceRef(val: unknown, label?: string): string {
  const raw = String(val ?? '').trim();
  if (!raw || raw === 'Not Provided') return '<span style="color:var(--muted);">Not Provided</span>';
  const href = safeHref(raw);
  if (href) {
    return `<a href="${esc(href)}" target="_blank" rel="noopener noreferrer">${esc(label || href)}</a>`;
  }
  return `<span>${esc(raw)}</span>`;
}

function infoTip(text: string): string {
  return `<span class="info-tip-wrap">
    <button type="button" class="info-tip-btn" data-action="toggle-tip" aria-label="Information">i</button>
    <span class="info-tip-pop">${esc(text)}</span>
  </span>`;
}

let toastTimer: number | undefined;
function showToast(msg: string, kind: 'ok' | 'err' = 'ok'): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `toast ${kind}`;
  el.classList.remove('hidden');
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.add('hidden');
  }, 4500);
}

function statusBadge(text: unknown): string {
  const t = String(text || 'Pending');
  let cls = 'neutral';
  if (['Approved', 'On Track', 'ACTIVE', 'Completed', 'VALID', 'Active'].includes(t)) {
    cls = 'green';
  } else if (
    [
      'Submitted',
      'Submitted / Awaiting Evaluation',
      'Submitted by student',
      'Attention',
      'Reviewed',
      'In Progress',
      'DUPLICATE',
      'Pending Minimum Members',
    ].includes(t)
  ) {
    cls = 'amber';
  } else if (['Revision Required', 'Revision required', 'Critical', 'Not ready / absent', 'INACTIVE', 'INVALID', 'Rejected'].includes(t)) {
    cls = 'red';
  }
  return `<span class="badge ${cls}">${esc(t)}</span>`;
}

/* ---------------- Welcome Pop-Up (Student) ---------------- */

function openWelcomeModal(force = false): void {
  if (!state.user || state.user.role !== 'Student') return;
  const key = `srcw_welcome_seen_${state.user.email}`;
  try {
    if (!force && sessionStorage.getItem(key) === '1') return;
  } catch {
    // ignore storage errors
  }

  const cal = getActiveReviewCalendar(state.snapshot?.settings);
  const firstUpcoming = cal[0];
  const finalMilestone = cal[cal.length - 1];
  const body = document.getElementById('welcomeModalBody');
  const modal = document.getElementById('welcomeModal');
  if (!body || !modal) return;
  const deptLabel = resolveDepartmentName(
    state.user.departmentId,
    state.snapshot?.departments,
    state.user.departmentName
  );

  body.innerHTML = `
    <p style="margin-top:0;font-size:14px;">
      Welcome, <strong>${esc(state.user.displayName)}</strong>. This portal tracks your ${esc(deptLabel)} Final-Year Project
      across proposals, team collaboration, milestone deliverables, evidence links, and comprehensive review reports.
    </p>
    <div class="detail-grid" style="margin-bottom:14px;">
      <div class="detail-item"><span class="d-lbl">1. My Profile</span><span class="d-val">View academic details, guide remarks, completion %, and upcoming dates.</span></div>
      <div class="detail-item"><span class="d-lbl">2. Project Details</span><span class="d-val">Enter & save project overview + Industry, In-House, SIH, or Research classification.</span></div>
      <div class="detail-item"><span class="d-lbl">3. Project Team</span><span class="d-val">Create a team, share Team Code, or accept teammate invitations.</span></div>
      <div class="detail-item"><span class="d-lbl">4. Milestones &amp; Evidence</span><span class="d-val">Track the 10 scheduled reviews and submit accessible shareable links.</span></div>
      <div class="detail-item"><span class="d-lbl">5. Progress History</span><span class="d-val">Log weekly progress updates and self-reported completion percentage.</span></div>
      <div class="detail-item"><span class="d-lbl">6. Review Report</span><span class="d-val">Fetch live data, preview, print, and download your 2-page A4 PDF report.</span></div>
    </div>
    <div class="alert info" style="margin-bottom:14px;">
      <strong>Review Schedule Window:</strong> Starts <strong>${esc(formatDisplayDate(firstUpcoming?.reviewDate))}</strong> (${esc(firstUpcoming?.reviewTitle)})
      through Final Demonstration on <strong>${esc(formatDisplayDate(finalMilestone?.reviewDate))}</strong>.
    </div>
    <div style="display:flex;justify-content:flex-end;gap:10px;flex-wrap:wrap;">
      <button class="btn" type="button" data-action="dismiss-welcome">Get Started</button>
    </div>
  `;
  modal.classList.remove('hidden');
}

function closeWelcomeModal(): void {
  if (state.user) {
    try {
      sessionStorage.setItem(`srcw_welcome_seen_${state.user.email}`, '1');
    } catch {
      // ignore
    }
  }
  document.getElementById('welcomeModal')?.classList.add('hidden');
}

/* ---------------- Auth & Data Loading ---------------- */

async function loadPortalData(): Promise<void> {
  if (!state.user) return;
  state.dbError = null;
  state.lastGeneratedPdf = null;
  state.lastGeneratedDeptPdf = null;
  state.deptReportSnapshot = null;
  try {
    state.snapshot = await fetchPortalData(state.user);
    if (state.snapshot?.user) {
      state.user = state.snapshot.user;
      setActiveAuditActor(state.user);
    }
  } catch (err) {
    state.snapshot = null;
    state.dbError = isFirestoreOfflineError(err)
      ? 'Unable to reach Cloud Firestore (client is offline). Check your internet connection or disable any VPN/ad-blocker blocking firestore.googleapis.com, then click Refresh Data.'
      : err instanceof Error
        ? err.message
        : 'Unable to fetch records from Firestore.';
  }
  renderApp();
  if (state.user.role === 'Student' && state.snapshot) {
    openWelcomeModal(false);
  }
}

function showLoginView(message: string, isError = false): void {
  document.getElementById('loginView')?.classList.remove('hidden');
  document.getElementById('appView')?.classList.add('hidden');
  document.getElementById('userPill')?.classList.add('hidden');
  document.getElementById('refreshBtn')?.classList.add('hidden');
  document.getElementById('logoutBtn')?.classList.add('hidden');
  const sub = document.getElementById('brandSub');
  if (sub) {
    sub.textContent = 'SRCW Multi-Department Portal | Academic Year 2026–2027 (Sem VI) | Completion: 28 Feb 2027 | Demo: 1 Mar 2027';
  }
  const box = document.getElementById('authMessage');
  if (box) {
    box.className = `alert ${isError ? 'err' : 'info'}`;
    box.textContent = message;
  }
}

function showAppShell(): void {
  if (!state.user) return;
  document.getElementById('loginView')?.classList.add('hidden');
  document.getElementById('appView')?.classList.remove('hidden');
  const pill = document.getElementById('userPill');
  if (pill) {
    pill.textContent = `${state.user.displayName} | ${state.user.role}`;
    pill.classList.remove('hidden');
  }
  const sub = document.getElementById('brandSub');
  if (sub) {
    const cfg = state.snapshot?.settings || DEFAULT_SETTINGS;
    const deptText =
      state.user.role === 'Administrator' || state.user.role === 'Dean'
        ? 'All SRCW Departments'
        : `${resolveDepartmentName(state.user.departmentId, state.snapshot?.departments, state.user.departmentName)} (${state.user.departmentId})`;
    sub.textContent = `${deptText} | Academic Year ${cfg.academicYear} (${cfg.semester}) | Completion: ${formatDisplayDate(cfg.completionDeadline)} | Demo: ${formatDisplayDate(cfg.finalDemoDate)}`;
  }
  document.getElementById('refreshBtn')?.classList.remove('hidden');
  document.getElementById('logoutBtn')?.classList.remove('hidden');
}

let pendingAuthError: string | null = null;

function setSignInButtonBusy(busy: boolean): void {
  const btn = document.getElementById('googleSignInBtn') as HTMLButtonElement | null;
  if (!btn) return;
  btn.disabled = busy;
  btn.textContent = busy ? 'Signing in...' : 'Sign In with Google';
}

function formatGoogleAuthError(err: unknown): string {
  const code = typeof err === 'object' && err !== null && 'code' in err ? String((err as { code?: unknown }).code || '') : '';
  const rawMsg = err instanceof Error ? err.message : 'Google sign-in failed.';
  if (code === 'auth/unauthorized-domain') {
    const host = window.location.hostname || 'this domain';
    return `Google sign-in blocked: "${host}" is not authorized in Firebase Authentication. Add "${host}" under Firebase Console -> Authentication -> Settings -> Authorized domains (or re-run Firebase setup for this app).`;
  }
  if (code === 'auth/popup-blocked') {
    return 'Google sign-in popup was blocked by your browser. Please allow popups for this site and click "Sign In with Google" again.';
  }
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
    return 'Google sign-in popup was closed before completing sign-in. Click "Sign In with Google" to try again.';
  }
  if (code === 'auth/network-request-failed') {
    return 'Network error while contacting Google/Firebase Authentication. Check your connection and try again.';
  }
  return rawMsg;
}

async function verifyAndEnterPortal(fbUser: User): Promise<void> {
  try {
    setSignInButtonBusy(true);
    showLoginView(`Signed in as ${fbUser.email || 'Google user'}. Verifying portal access...`);
    state.user = await ensureUserProfile(fbUser);
    setActiveAuditActor(state.user);
    setSignInButtonBusy(false);
    await loadPortalData();
  } catch (err) {
    setActiveAuditActor(null);
    setSignInButtonBusy(false);
    if (isFirestoreOfflineError(err)) {
      const offlineMsg =
        'Unable to reach Cloud Firestore (client is offline). Please check your internet connection or any firewall/VPN/ad-blocker blocking Google Firestore, then click "Sign In with Google" to retry.';
      showLoginView(offlineMsg, true);
      showToast(offlineMsg, 'err');
      return;
    }
    const msg = err instanceof Error ? err.message : 'Sign-in rejected.';
    pendingAuthError = msg;
    await signOut(auth);
    showLoginView(msg, true);
    showToast(msg, 'err');
  }
}

async function handleGoogleSignIn(): Promise<void> {
  pendingAuthError = null;
  if (auth.currentUser && !state.user) {
    await verifyAndEnterPortal(auth.currentUser);
    return;
  }
  setSignInButtonBusy(true);
  showLoginView('Opening Google Sign-In popup...');
  try {
    await signInWithPopup(auth, googleAuthProvider);
    showLoginView('Verifying your SRCW portal account...');
  } catch (err) {
    const msg = formatGoogleAuthError(err);
    setSignInButtonBusy(false);
    showLoginView(msg, true);
    showToast(msg, 'err');
  }
}

async function handleSignOut(): Promise<void> {
  pendingAuthError = null;
  await signOut(auth);
  setActiveAuditActor(null);
  state.user = null;
  state.snapshot = null;
  state.dbError = null;
  state.lastGeneratedPdf = null;
  state.lastGeneratedDeptPdf = null;
  state.deptReportSnapshot = null;
  state.deptReportStatus = '';
  document.getElementById('welcomeModal')?.classList.add('hidden');
  setSignInButtonBusy(false);
  showLoginView('Signed out. Click below to sign in with Google.');
}

/* ---------------- Tabs & Role Views ---------------- */

function getTabsForRole(role: UserRole): Array<{ id: string; label: string }> {
  if (role === 'Administrator') {
    return [
      { id: 'dashboard', label: 'Dynamic Dashboard' },
      { id: 'bulk_import', label: 'Bulk Import (CSV / Excel)' },
      { id: 'directory', label: 'Students, Faculty & Classes' },
      { id: 'users', label: 'Users & Roles' },
      { id: 'settings', label: 'Settings & Milestones' },
      { id: 'logs', label: 'Import & Audit Logs' },
    ];
  }
  if (role === 'Dean') {
    return [
      { id: 'dashboard', label: 'Institutional Dashboard (Read-Only)' },
      { id: 'settings', label: 'Review Calendar & Milestones' },
      { id: 'logs', label: 'Import & Audit Logs' },
    ];
  }
  if (role === 'HOD') {
    return [
      { id: 'dashboard', label: 'Department Dashboard' },
      { id: 'directory', label: 'Students & Faculty' },
      { id: 'dept_report', label: 'Department Progress Report' },
      { id: 'settings', label: 'Thresholds & Milestones' },
      { id: 'logs', label: 'Audit Logs' },
    ];
  }
  if (role === 'Faculty') {
    return [
      { id: 'dashboard', label: 'Assigned Students & Projects' },
      { id: 'settings', label: 'Review Calendar & Milestones' },
    ];
  }
  return [
    { id: 'stu_profile', label: 'My Profile' },
    { id: 'stu_project', label: 'Project Details' },
    { id: 'stu_team', label: 'Project Team' },
    { id: 'stu_milestones', label: 'Project Review Milestones' },
    { id: 'stu_evidence', label: 'Evidence Submission' },
    { id: 'stu_progress', label: 'Progress History' },
    { id: 'stu_report', label: 'Review Report' },
  ];
}

function getDepartmentDatalistHtml(snap: PortalSnapshot): string {
  const map = new Map<string, string>();
  snap.departments.forEach((d) => map.set(d.departmentId, d.departmentName));
  [
    ...snap.students.map((s) => s.departmentId),
    ...snap.faculty.map((f) => f.departmentId),
    ...snap.classes.map((c) => c.departmentId),
    ...snap.users.map((u) => u.departmentId),
    ...snap.invites.map((i) => i.departmentId),
  ].forEach((id) => {
    if (id && id !== 'DEPT-ALL' && !map.has(id)) {
      map.set(id, resolveDepartmentName(id, snap.departments));
    }
  });
  return `<datalist id="srcwDeptDatalist">
    ${Array.from(map.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, name]) => `<option value="${esc(id)}">${esc(name)}</option>`)
      .join('')}
  </datalist>`;
}

function renderApp(): void {
  if (!state.user) return;
  showAppShell();

  const errEl = document.getElementById('dbErrorBanner');
  if (errEl) {
    if (state.dbError) {
      errEl.classList.remove('hidden');
      errEl.innerHTML = `<div class="alert err" style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
        <div><strong>Database Request Failed:</strong> ${esc(state.dbError)}</div>
        <button class="btn sm" type="button" data-action="retry-load">Retry</button>
      </div>`;
      document.getElementById('appTabs')!.innerHTML = '';
      document.getElementById('appContent')!.innerHTML = '';
      return;
    }
    errEl.classList.add('hidden');
    errEl.innerHTML = '';
  }

  if (!state.snapshot) {
    document.getElementById('appContent')!.innerHTML = '<div class="card"><p>Loading database records...</p></div>';
    return;
  }

  const tabs = getTabsForRole(state.user.role);
  if (!tabs.some((t) => t.id === state.activeTab)) {
    state.activeTab = tabs[0].id;
  }

  const resolvedDeptName = resolveDepartmentName(
    state.user.departmentId,
    state.snapshot.departments,
    state.user.departmentName
  );
  const banner = document.getElementById('roleBanner');
  if (banner) {
    banner.innerHTML = `<div class="alert info no-print" style="margin-bottom:12px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;">
      <div>Signed in as <strong>${esc(state.user.displayName)}</strong> (<code>${esc(state.user.email)}</code>) | Role: <strong>${esc(state.user.role)}</strong> | Department: <strong>${esc(resolvedDeptName)}</strong> (<code>${esc(state.user.departmentId)}</code>)</div>
      ${
        state.user.role === 'Student'
          ? `<button class="btn sm outline" type="button" data-action="open-welcome">Portal Guide</button>`
          : state.user.role === 'Dean'
            ? `<span class="badge neutral">Read-Only Monitoring Access</span>`
            : state.user.role === 'HOD'
              ? `<span class="badge green">Department Scope: ${esc(state.user.departmentId)}</span>`
              : ''
      }
    </div>`;
  }

  const tabsEl = document.getElementById('appTabs');
  if (tabsEl) {
    tabsEl.innerHTML = tabs
      .map(
        (t) =>
          `<button type="button" class="tab-btn ${t.id === state.activeTab ? 'active' : ''}" data-action="switch-tab" data-tab="${esc(t.id)}">${esc(t.label)}</button>`
      )
      .join('');
  }

  const content = document.getElementById('appContent')!;
  if (state.user.role === 'Student') {
    renderStudentPortal(content, state.activeTab);
    return;
  }

  if (state.activeTab === 'dashboard') {
    renderMonitorDashboard(content);
  } else if (state.activeTab === 'bulk_import') {
    renderBulkImportTab(content);
  } else if (state.activeTab === 'directory') {
    renderDirectoryTab(content);
  } else if (state.activeTab === 'dept_report') {
    renderDepartmentReportTab(content);
  } else if (state.activeTab === 'users') {
    renderUsersTab(content);
  } else if (state.activeTab === 'settings') {
    renderSettingsTab(content);
  } else if (state.activeTab === 'logs') {
    renderLogsTab(content);
  }
}

/* ---------------- Dynamic Monitor Dashboard (Admin / Dean / HOD / Faculty) ---------------- */

interface EnrichedStudentRow {
  student: StudentRecord;
  className: string;
  guideName: string;
  projectId: string;
  projectTitle: string;
  domain: string;
  projectType: string;
  approvalStatus: string;
  projectStatus: ProjectStatus;
  verifiedPct: number;
  reportedPct: number;
  targetPct: number;
  variance: number;
  trackingStatus: string;
  trackingColor: string;
  milestonesApproved: number;
  milestonesTotal: number;
  demoReady: boolean;
  reviewCount: number;
}

function buildEnrichedRows(snap: PortalSnapshot): EnrichedStudentRow[] {
  const { targetPct } = getTargetPctForSettings(snap.settings);
  const calendar = getActiveReviewCalendar(snap.settings);
  const clsMap = new Map(snap.classes.map((c) => [c.classId, c]));
  const facMap = new Map(snap.faculty.map((f) => [f.facultyId, f]));
  const facByEmail = new Map(snap.faculty.map((f) => [normalizeEmail(f.email), f]));

  return snap.students
    .filter((s) => s.activeStatus === 'ACTIVE')
    .map((s) => {
      const cls = s.classId ? clsMap.get(s.classId) : undefined;
      const fac =
        (s.facultyId ? facMap.get(s.facultyId) : undefined) ||
        (s.facultyEmail ? facByEmail.get(normalizeEmail(s.facultyEmail)) : undefined);
      const prj = findProjectForStudent(snap.projects, s) || undefined;
      const sEmail = normalizeEmail(s.studentEmail);
      const matchesStu = (sid?: string, email?: string) =>
        (Boolean(sid) && sid === s.studentId) || (Boolean(email) && normalizeEmail(email) === sEmail);
      const updates = snap.progressUpdates.filter((u) => matchesStu(u.studentId, u.studentEmail));
      const latestUpd = updates.sort((a, b) => b.weekNo - a.weekNo)[0];
      const reviews = snap.reviews.filter((r) => matchesStu(r.studentId, r.studentEmail));

      const milestonesApproved = calendar.filter(
        (m) =>
          getEffectiveMilestoneState(
            m.milestoneId,
            s.studentId,
            snap.milestoneSubmissions,
            snap.studentMilestones,
            s.studentEmail
          ).status === 'Approved'
      ).length;

      const verifiedPct = prj ? prj.verifiedPct : 0;
      const reportedPct = prj ? prj.reportedPct : latestUpd ? latestUpd.studentReportedPct : 0;
      const track = computeTrackingStatus(verifiedPct, targetPct, snap.settings);

      return {
        student: s,
        className: cls ? `${cls.className} (${cls.section})` : `Sec ${s.section}`,
        guideName: fac?.facultyName || s.facultyEmail || 'Unassigned',
        projectId: prj?.projectId || '',
        projectTitle: prj?.projectTitle || 'Not Registered',
        domain: prj?.primaryDomain || prj?.domain || '-',
        projectType: prj?.projectType || '-',
        approvalStatus: prj?.approvalStatus || 'None',
        projectStatus: prj?.projectStatus || 'Pending',
        verifiedPct,
        reportedPct,
        targetPct,
        variance: track.variance,
        trackingStatus: track.label,
        trackingColor: track.color,
        milestonesApproved,
        milestonesTotal: calendar.length,
        demoReady: Boolean(prj?.demoReady),
        reviewCount: reviews.length,
      };
    });
}

function getFilteredSortedRows(snap: PortalSnapshot): { allRows: EnrichedStudentRow[]; sorted: EnrichedStudentRow[] } {
  const allRows = buildEnrichedRows(snap);
  const q = state.filters.q.trim().toLowerCase();
  const filtered = allRows.filter((r) => {
    if (state.filters.classId && r.student.classId !== state.filters.classId) return false;
    if (state.filters.facultyId && r.student.facultyId !== state.filters.facultyId) return false;
    if (state.filters.projectStatus && r.projectStatus !== state.filters.projectStatus) return false;
    if (state.filters.approvalStatus && r.approvalStatus !== state.filters.approvalStatus) return false;
    if (state.filters.trackingStatus && r.trackingStatus !== state.filters.trackingStatus) return false;
    if (q) {
      const hay = `${r.student.registerNo} ${r.student.studentName} ${r.student.email} ${r.projectTitle} ${r.guideName} ${r.projectType}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const sorted = [...filtered].sort((a, b) => {
    const dir = state.sort.dir === 'asc' ? 1 : -1;
    switch (state.sort.key) {
      case 'studentName':
        return a.student.studentName.localeCompare(b.student.studentName) * dir;
      case 'projectTitle':
        return a.projectTitle.localeCompare(b.projectTitle) * dir;
      case 'projectStatus':
        return a.projectStatus.localeCompare(b.projectStatus) * dir;
      case 'verifiedPct':
        return (a.verifiedPct - b.verifiedPct) * dir;
      case 'milestonesApproved':
        return (a.milestonesApproved - b.milestonesApproved) * dir;
      default:
        return a.student.registerNo.localeCompare(b.student.registerNo) * dir;
    }
  });

  return { allRows, sorted };
}

function buildStatusChartSvg(pendingCount: number, inProgressCount: number, completedCount: number): string {
  const maxVal = Math.max(1, pendingCount, inProgressCount, completedCount);
  const bars = [
    { label: 'Pending', count: pendingCount, color: '#486581' },
    { label: 'In Progress', count: inProgressCount, color: '#9a5700' },
    { label: 'Completed', count: completedCount, color: '#137333' },
  ];
  const w = 480;
  const h = 150;
  const maxBarW = 240;

  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:520px;height:auto;background:#fbfdff;border:1px solid #d8e2ec;border-radius:8px;">
    ${bars
      .map((b, idx) => {
        const y = 22 + idx * 42;
        const barW = Math.max(4, Math.round((b.count / maxVal) * maxBarW));
        return `<text x="14" y="${y + 16}" font-size="12" font-weight="600" fill="#102a43">${esc(b.label)}</text>
          <rect x="118" y="${y}" width="${barW}" height="24" rx="5" fill="${b.color}" />
          <text x="${126 + barW}" y="${y + 16}" font-size="12" font-weight="700" fill="#102a43">${b.count}</text>`;
      })
      .join('')}
  </svg>`;
}

function renderMonitorDashboard(el: HTMLElement): void {
  const snap = state.snapshot!;
  const user = state.user!;
  const { targetPct, evalDate } = getTargetPctForSettings(snap.settings);
  const { allRows, sorted } = getFilteredSortedRows(snap);
  const filtered = sorted;

  const totalStudents = allRows.length;
  const totalProjects = snap.projects.length;
  const pendingCount = snap.projects.filter((p) => p.projectStatus === 'Pending').length;
  const inProgressCount = snap.projects.filter((p) => p.projectStatus === 'In Progress').length;
  const completedCount = snap.projects.filter((p) => p.projectStatus === 'Completed').length;
  const avgCompletion = totalProjects
    ? Math.round((snap.projects.reduce((acc, p) => acc + p.verifiedPct, 0) / totalProjects) * 10) / 10
    : 0;
  const demoReadyCount = snap.projects.filter((p) => p.demoReady).length;

  const totalPages = Math.max(1, Math.ceil(sorted.length / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  const startIdx = (state.page - 1) * state.pageSize;
  const pageRows = sorted.slice(startIdx, startIdx + state.pageSize);

  const sortArrow = (k: SortState['key']) =>
    state.sort.key === k ? (state.sort.dir === 'asc' ? ' ▲' : ' ▼') : '';

  const resolvedDeptName = resolveDepartmentName(user.departmentId, snap.departments, user.departmentName);
  const hodBannerHtml =
    user.role === 'HOD'
      ? `<div class="dept-scope-banner">
          <div>
            <div style="font-size:11.5px;font-weight:700;text-transform:uppercase;color:var(--muted);">Head of Department Monitoring Console</div>
            <div style="font-size:16.5px;font-weight:700;color:var(--navy);">${esc(resolvedDeptName)} (<code>${esc(user.departmentId)}</code>)</div>
            <div style="font-size:12.5px;color:var(--muted);">Assigned HoD: <strong>${esc(user.displayName)}</strong> (${esc(user.email)}) | Academic Year: ${esc(snap.settings.academicYear)} (${esc(snap.settings.semester)})</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button class="btn sm teal" type="button" data-action="switch-tab" data-tab="dept_report">Department Progress Report &amp; PDF</button>
          </div>
        </div>`
      : '';

  const kpiHtml = `<div class="kpi-grid">
    <div class="kpi"><div class="kpi-label">Active Students</div><div class="kpi-val">${totalStudents}</div><div class="kpi-sub">Registered Projects: ${totalProjects}</div></div>
    <div class="kpi"><div class="kpi-label">Pending Projects</div><div class="kpi-val">${pendingCount}</div><div class="kpi-sub">Awaiting kick-off</div></div>
    <div class="kpi amber"><div class="kpi-label">In Progress</div><div class="kpi-val">${inProgressCount}</div><div class="kpi-sub">Active development</div></div>
    <div class="kpi green"><div class="kpi-label">Completed Projects</div><div class="kpi-val">${completedCount}</div><div class="kpi-sub">Demo Ready: ${demoReadyCount}</div></div>
    <div class="kpi teal"><div class="kpi-label">Avg Completion %</div><div class="kpi-val">${avgCompletion}%</div><div class="kpi-sub">Target (${esc(formatDisplayDate(evalDate))}): ${targetPct}%</div></div>
  </div>`;

  const filterHtml = `<div class="card">
    <div class="form-row" style="align-items:end;">
      <div>
        <label for="fltSearch">Search Student / Reg No / Email / Project</label>
        <input id="fltSearch" type="text" value="${esc(state.filters.q)}" placeholder="Type to search..." />
      </div>
      <div>
        <label for="fltClass">Class</label>
        <select id="fltClass">
          <option value="">All Classes</option>
          ${snap.classes.map((c) => `<option value="${esc(c.classId)}" ${state.filters.classId === c.classId ? 'selected' : ''}>${esc(c.className)} (${esc(c.section)})</option>`).join('')}
        </select>
      </div>
      ${
        user.role !== 'Faculty'
          ? `<div>
              <label for="fltFaculty">Faculty Guide</label>
              <select id="fltFaculty">
                <option value="">All Guides</option>
                ${snap.faculty.map((f) => `<option value="${esc(f.facultyId)}" ${state.filters.facultyId === f.facultyId ? 'selected' : ''}>${esc(f.facultyName)}</option>`).join('')}
              </select>
            </div>`
          : ''
      }
      <div>
        <label for="fltProjStatus">Project Status</label>
        <select id="fltProjStatus">
          <option value="">All Statuses</option>
          ${(['Pending', 'In Progress', 'Completed'] as ProjectStatus[])
            .map((st) => `<option value="${st}" ${state.filters.projectStatus === st ? 'selected' : ''}>${st}</option>`)
            .join('')}
        </select>
      </div>
      <div>
        <label for="fltTrack">Schedule Tracking</label>
        <select id="fltTrack">
          <option value="">All</option>
          ${['On Track', 'Attention', 'Critical']
            .map((st) => `<option value="${st}" ${state.filters.trackingStatus === st ? 'selected' : ''}>${st}</option>`)
            .join('')}
        </select>
      </div>
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button class="btn sm" type="button" data-action="apply-filters">Apply Filters</button>
      <button class="btn sm secondary" type="button" data-action="reset-filters">Reset</button>
      <button class="btn sm teal" type="button" data-action="export-filtered-csv">Export Filtered CSV</button>
    </div>
  </div>`;

  const emptyStateHtml =
    allRows.length === 0
      ? `<div class="alert warn">No student records found for your role scope yet. ${
          user.role === 'Administrator'
            ? 'Go to <strong>Bulk Import (CSV / Excel)</strong> or <strong>Students, Faculty &amp; Classes</strong> to add college records.'
            : 'Ask your Administrator or HOD to assign students to your scope.'
        }</div>`
      : '';

  const tableHtml = `<div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:10px;">
      <h3 style="margin:0;">Student Projects (${filtered.length} matching of ${totalStudents})</h3>
      <div style="display:flex;align-items:center;gap:8px;">
        <label for="pageSizeSel" style="margin:0;">Rows:</label>
        <select id="pageSizeSel" style="width:auto;padding:4px 8px;">
          ${[10, 25, 50].map((n) => `<option value="${n}" ${state.pageSize === n ? 'selected' : ''}>${n}</option>`).join('')}
        </select>
      </div>
    </div>
    ${emptyStateHtml}
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th class="sortable" data-action="sort-col" data-sort="registerNo">Reg No${sortArrow('registerNo')}</th>
            <th class="sortable" data-action="sort-col" data-sort="studentName">Student &amp; Class${sortArrow('studentName')}</th>
            <th>Guide</th>
            <th class="sortable" data-action="sort-col" data-sort="projectTitle">Project, Type &amp; Domain${sortArrow('projectTitle')}</th>
            <th class="sortable" data-action="sort-col" data-sort="projectStatus">Project Status${sortArrow('projectStatus')}</th>
            <th>Proposal</th>
            <th class="sortable" data-action="sort-col" data-sort="verifiedPct">Completion %${sortArrow('verifiedPct')}</th>
            <th>Tracking</th>
            <th class="sortable" data-action="sort-col" data-sort="milestonesApproved">Milestones${sortArrow('milestonesApproved')}</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${
            pageRows.length > 0
              ? pageRows
                  .map(
                    (r) => `<tr>
                <td><code>${esc(r.student.registerNo)}</code></td>
                <td><strong>${esc(r.student.studentName)}</strong><br><small>${esc(r.student.email)} | ${esc(r.className)}</small></td>
                <td>${esc(r.guideName)}</td>
                <td><strong>${esc(r.projectTitle)}</strong><br><small>${esc(r.domain)} ${r.projectType !== '-' ? `| <strong>${esc(r.projectType)}</strong>` : ''}</small></td>
                <td>${statusBadge(r.projectStatus)}</td>
                <td>${statusBadge(r.approvalStatus)}</td>
                <td style="min-width:120px;">
                  <strong>${r.verifiedPct}%</strong> / ${r.targetPct}%
                  <div class="progress-track"><div class="progress-fill" style="width:${Math.min(100, Math.max(0, r.verifiedPct))}%"></div></div>
                  <small>Reported: ${r.reportedPct}%</small>
                </td>
                <td>${statusBadge(r.trackingStatus)}</td>
                <td>${r.milestonesApproved} / ${r.milestonesTotal}</td>
                <td><button class="btn sm" type="button" data-action="open-dossier" data-student-id="${esc(r.student.studentId)}">${user.role === 'Dean' ? 'Inspect (Read-Only)' : 'Inspect &amp; Review'}</button></td>
              </tr>`
                  )
                  .join('')
              : `<tr><td colspan="10" style="text-align:center;color:var(--muted);padding:18px;">No records match the current filters.</td></tr>`
          }
        </tbody>
      </table>
    </div>
    <div class="pagination-bar">
      <div>Showing ${filtered.length === 0 ? 0 : startIdx + 1}–${Math.min(startIdx + state.pageSize, filtered.length)} of ${filtered.length}</div>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="btn sm secondary" type="button" data-action="page-prev" ${state.page <= 1 ? 'disabled' : ''}>Prev</button>
        <span>Page ${state.page} of ${totalPages}</span>
        <button class="btn sm secondary" type="button" data-action="page-next" ${state.page >= totalPages ? 'disabled' : ''}>Next</button>
      </div>
    </div>
  </div>`;

  const guideRows = snap.faculty.map((f) => {
    const gStudents = allRows.filter(
      (r) => r.student.facultyId === f.facultyId || normalizeEmail(r.student.facultyEmail) === normalizeEmail(f.email)
    );
    const avgPct = gStudents.length
      ? Math.round((gStudents.reduce((acc, s) => acc + s.verifiedPct, 0) / gStudents.length) * 10) / 10
      : 0;
    const completedByGuide = gStudents.filter((s) => s.projectStatus === 'Completed').length;
    return `<tr>
      <td><strong>${esc(f.facultyName)}</strong><br><small>${esc(f.email)}</small></td>
      <td>${esc(f.designation)}</td>
      <td>${gStudents.length}</td>
      <td>${completedByGuide}</td>
      <td>${avgPct}%</td>
    </tr>`;
  });

  const analyticsHtml = `<div class="grid-2">
    <div class="card">
      <h3>Project Status Breakdown</h3>
      ${buildStatusChartSvg(pendingCount, inProgressCount, completedCount)}
    </div>
    <div class="card">
      <h3>Faculty Guide Workload Summary (${snap.faculty.length})</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Guide</th><th>Designation</th><th>Students</th><th>Completed</th><th>Avg %</th></tr></thead>
          <tbody>
            ${guideRows.length ? guideRows.join('') : '<tr><td colspan="5">No faculty records in scope yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>
  </div>`;

  el.innerHTML = hodBannerHtml + kpiHtml + filterHtml + tableHtml + analyticsHtml;
}

/* ---------------- Bulk Import Tab (Administrator) ---------------- */

function renderBulkImportTab(el: HTMLElement): void {
  const bi = state.bulkImport;
  const preview = bi.preview;
  const summary = bi.summary;

  const templateHtml = `<div class="card">
    <h3>1. Download Official Import Templates</h3>
    <p style="font-size:13px;color:var(--muted);">
      Use the official CSV or Excel (<code>.xlsx</code>) templates. Existing database records and duplicate emails/IDs are detected automatically and are never silently overwritten.
    </p>
    <p style="font-size:12.5px;color:var(--muted);margin-top:6px;">
      <strong>Students Columns:</strong> <code>Student_ID, Register_No, Student_Name, Email, Programme, Year, Section, Department_ID, Class_ID, Faculty_Email, HOD_Email, Active_Status</code>
    </p>
    <div style="display:flex;gap:8px;flex-wrap:wrap;">
      <button class="btn sm outline" type="button" data-action="dl-template" data-type="students" data-format="xlsx">Students Template (.xlsx)</button>
      <button class="btn sm outline" type="button" data-action="dl-template" data-type="students" data-format="csv">Students Template (.csv)</button>
      <button class="btn sm outline" type="button" data-action="dl-template" data-type="faculty" data-format="xlsx">Faculty Template (.xlsx)</button>
      <button class="btn sm outline" type="button" data-action="dl-template" data-type="faculty" data-format="csv">Faculty Template (.csv)</button>
      <button class="btn sm outline" type="button" data-action="dl-template" data-type="projects" data-format="xlsx">Projects Template (.xlsx)</button>
      <button class="btn sm outline" type="button" data-action="dl-template" data-type="projects" data-format="csv">Projects Template (.csv)</button>
    </div>
  </div>`;

  const snap = state.snapshot!;
  const detectedHod =
    snap.users.find((u) => u.role === 'HOD' && u.activeStatus === 'ACTIVE')?.email ||
    snap.invites.find((i) => i.role === 'HOD' && i.activeStatus === 'ACTIVE')?.email ||
    '';

  const uploadHtml = `${getDepartmentDatalistHtml(snap)}<div class="card">
    <h3>2. Upload CSV or Excel (.xlsx) File for Validation Preview</h3>
    <form id="bulkUploadForm" class="import-dropzone">
      <div class="form-row" style="align-items:end;">
        <div>
          <label for="bulkImportType">Import Target Entity</label>
          <select id="bulkImportType" name="importType">
            <option value="students" ${bi.importType === 'students' ? 'selected' : ''}>Bulk Students (students + invites)</option>
            <option value="faculty" ${bi.importType === 'faculty' ? 'selected' : ''}>Bulk Faculty Guides (faculty + invites)</option>
            <option value="projects" ${bi.importType === 'projects' ? 'selected' : ''}>Bulk Projects (projects)</option>
          </select>
        </div>
        <div>
          <label for="bulkDepartmentId">Default Department ID (if blank in file)</label>
          <input id="bulkDepartmentId" type="text" list="srcwDeptDatalist" placeholder="e.g. DEPT-CS, DEPT-IT, DEPT-CA" />
        </div>
        <div>
          <label for="bulkHodEmail">Default HOD Email (if blank in file)</label>
          <input id="bulkHodEmail" type="email" value="${esc(detectedHod)}" placeholder="optional hod@college.edu" />
        </div>
        <div>
          <label for="bulkFileInput">Choose .csv or .xlsx File</label>
          <input id="bulkFileInput" type="file" accept=".csv,.xlsx" required />
        </div>
        <div>
          <button class="btn" type="submit" ${bi.busy ? 'disabled' : ''}>Validate &amp; Preview Rows</button>
        </div>
      </div>
    </form>
  </div>`;

  let previewHtml = '';
  if (preview) {
    const visibleRows = preview.rows.filter((r) => {
      if (bi.rowFilter === 'VALID') return r.status === 'VALID';
      if (bi.rowFilter === 'ISSUES') return r.status !== 'VALID';
      return true;
    });
    const hasIssues = preview.invalidCount + preview.duplicateCount > 0;

    previewHtml = `<div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;margin-bottom:12px;">
        <h3 style="margin:0;">3. Validation Preview — ${esc(preview.fileName)} (${esc(preview.importType)})</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${
            hasIssues
              ? `<button class="btn sm danger" type="button" data-action="dl-err-csv">Download Error Report (.csv)</button>
                 <button class="btn sm danger" type="button" data-action="dl-err-xlsx">Download Error Report (.xlsx)</button>`
              : ''
          }
          <button class="btn teal" type="button" data-action="confirm-bulk-import" ${preview.validCount === 0 || bi.busy ? 'disabled' : ''}>
            ${bi.busy ? 'Importing...' : `Confirm & Import ${preview.validCount} Valid Record(s)`}
          </button>
        </div>
      </div>

      <div class="kpi-grid">
        <div class="kpi"><div class="kpi-label">Total Rows</div><div class="kpi-val">${preview.totalRows}</div></div>
        <div class="kpi green"><div class="kpi-label">Valid Rows</div><div class="kpi-val">${preview.validCount}</div></div>
        <div class="kpi red"><div class="kpi-label">Invalid Rows</div><div class="kpi-val">${preview.invalidCount}</div></div>
        <div class="kpi amber"><div class="kpi-label">Duplicate Rows (Skipped)</div><div class="kpi-val">${preview.duplicateCount}</div></div>
      </div>

      <div style="display:flex;gap:8px;margin-bottom:10px;">
        <button class="btn sm ${bi.rowFilter === 'ALL' ? '' : 'outline'}" type="button" data-action="bulk-filter" data-filter="ALL">All (${preview.totalRows})</button>
        <button class="btn sm ${bi.rowFilter === 'VALID' ? '' : 'outline'}" type="button" data-action="bulk-filter" data-filter="VALID">Valid (${preview.validCount})</button>
        <button class="btn sm ${bi.rowFilter === 'ISSUES' ? '' : 'outline'}" type="button" data-action="bulk-filter" data-filter="ISSUES">Invalid &amp; Duplicates (${preview.invalidCount + preview.duplicateCount})</button>
      </div>

      <div class="table-wrap" style="max-height:420px;overflow:auto;">
        <table>
          <thead>
            <tr>
              <th>Row #</th>
              <th>Status</th>
              <th>Validation / Duplicate Details</th>
              ${preview.headers.slice(0, 6).map((h) => `<th>${esc(h)}</th>`).join('')}
            </tr>
          </thead>
          <tbody>
            ${
              visibleRows.length
                ? visibleRows
                    .slice(0, 250)
                    .map(
                      (r) => `<tr>
                  <td>${r.rowNumber}</td>
                  <td>${statusBadge(r.status)}</td>
                  <td>${r.errors.length ? esc(r.errors.join('; ')) : '<span style="color:var(--green-fg);">Ready to insert</span>'}</td>
                  ${preview.headers.slice(0, 6).map((h) => `<td>${esc(r.raw[h] || '')}</td>`).join('')}
                </tr>`
                    )
                    .join('')
                : `<tr><td colspan="9">No rows in this filter view.</td></tr>`
            }
          </tbody>
        </table>
      </div>
      ${visibleRows.length > 250 ? `<p style="font-size:12px;color:var(--muted);">Showing first 250 of ${visibleRows.length} rows in preview table. All ${preview.validCount} valid rows will be imported upon confirmation.</p>` : ''}
    </div>`;
  }

  const summaryHtml = summary
    ? `<div class="alert ok">
        <strong>Bulk Import Complete (ID: ${esc(summary.importId)}):</strong>
        Inserted <strong>${summary.insertedCount}</strong> new ${esc(summary.importType)} record(s) from <code>${esc(summary.fileName)}</code>.
        Skipped ${summary.invalidCount} invalid and ${summary.duplicateCount} duplicate row(s).
      </div>`
    : '';

  el.innerHTML = summaryHtml + templateHtml + uploadHtml + previewHtml;
}

/* ---------------- Directory Tab (Students, Faculty, Classes, Teams) ---------------- */

function renderDirectoryTab(el: HTMLElement): void {
  const snap = state.snapshot!;
  const isHod = state.user?.role === 'HOD';
  const hodDeptId = isHod ? state.user!.departmentId : '';
  const hodDeptName = isHod
    ? resolveDepartmentName(hodDeptId, snap.departments, state.user?.departmentName)
    : '';
  const hodDefault = isHod ? state.user!.email : '';
  const maxTeamSize = Math.max(2, Number(snap.settings.maxTeamSize || 3));
  const defaultProg = isHod ? hodDeptName.replace(/^Department of\s+/i, '') : '';

  const hodScopeBanner = isHod
    ? `<div class="dept-scope-banner">
        <div>
          <strong>Department Directory Scope:</strong> ${esc(hodDeptName)} (<code>${esc(hodDeptId)}</code>)
          <div style="font-size:12.5px;color:var(--muted);">Showing only students and faculty guides belonging to your assigned department. Class &amp; Section upload and Project Teams upload are restricted to Administrators and Students respectively.</div>
        </div>
      </div>`
    : '';

  const addStudentHtml = `${!isHod ? getDepartmentDatalistHtml(snap) : ''}<div class="card">
    <h3>Add New Student</h3>
    <form id="addStudentForm">
      <div class="form-row">
        <div><label>Student ID (Optional)</label><input name="studentId" type="text" placeholder="Auto if blank (e.g. STU-24CS001)" /></div>
        <div><label>Register No *</label><input name="registerNo" type="text" required /></div>
        <div><label>Student Name *</label><input name="studentName" type="text" required /></div>
        <div><label>Email *</label><input name="email" type="email" required /></div>
      </div>
      <div class="form-row">
        <div><label>Programme *</label><input name="programme" type="text" value="${esc(defaultProg)}" placeholder="e.g. B.Sc. Computer Science" required /></div>
        <div><label>Year *</label><input name="year" type="text" value="III Year" required /></div>
        <div><label>Section *</label><input name="section" type="text" value="A" required /></div>
        <div><label>Department ID *</label><input name="departmentId" type="text" value="${esc(hodDeptId)}" ${isHod ? 'readonly' : 'list="srcwDeptDatalist" placeholder="e.g. DEPT-CS"'} required /></div>
      </div>
      <div class="form-row">
        <div>
          <label>Class (Optional)</label>
          <select name="classId">
            <option value="">None</option>
            ${snap.classes.map((c) => `<option value="${esc(c.classId)}">${esc(c.className)} (${esc(c.section)})</option>`).join('')}
          </select>
        </div>
        <div>
          <label>Assign Faculty Guide (Optional)</label>
          <select name="facultyId">
            <option value="">Unassigned</option>
            ${snap.faculty.map((f) => `<option value="${esc(f.facultyId)}">${esc(f.facultyName)} (${esc(f.email)})</option>`).join('')}
          </select>
        </div>
        <div><label>HOD Email (Optional)</label><input name="hodEmail" type="email" value="${esc(hodDefault)}" /></div>
        <div>
          <label>Active Status</label>
          <select name="activeStatus">
            <option value="ACTIVE">ACTIVE</option>
            <option value="INACTIVE">INACTIVE</option>
          </select>
        </div>
      </div>
      <button class="btn" type="submit">Save Student Record</button>
    </form>
  </div>`;

  const addFacultyHtml = `<div class="card">
    <h3>Add Faculty Guide</h3>
    <form id="addFacultyForm" class="form-row" style="align-items:end;">
      <div><label>Faculty Name *</label><input name="facultyName" type="text" required /></div>
      <div><label>Email *</label><input name="email" type="email" required /></div>
      <div><label>Designation *</label><input name="designation" type="text" value="Assistant Professor" required /></div>
      <div><label>Department ID *</label><input name="departmentId" type="text" value="${esc(hodDeptId)}" ${isHod ? 'readonly' : 'list="srcwDeptDatalist" placeholder="e.g. DEPT-CS"'} required /></div>
      <div><label>HOD Email</label><input name="hodEmail" type="email" value="${esc(hodDefault)}" /></div>
      <div><button class="btn" type="submit">Add Faculty</button></div>
    </form>
  </div>`;

  const addClassHtml = !isHod
    ? `<div class="card">
        <h3>Create Class / Section</h3>
        <form id="addClassForm" class="form-row" style="align-items:end;">
          <div><label>Class Name *</label><input name="className" type="text" placeholder="e.g. III B.Sc CS" required /></div>
          <div><label>Section *</label><input name="section" type="text" placeholder="A" required /></div>
          <div><label>Department ID *</label><input name="departmentId" type="text" list="srcwDeptDatalist" placeholder="e.g. DEPT-CS" required /></div>
          <div>
            <label>Class Advisor / Guide</label>
            <select name="facultyId">
              <option value="">None</option>
              ${snap.faculty.map((f) => `<option value="${esc(f.facultyId)}">${esc(f.facultyName)}</option>`).join('')}
            </select>
          </div>
          <div><label>HOD Email</label><input name="hodEmail" type="email" value="${esc(hodDefault)}" /></div>
          <div><button class="btn" type="submit">Create Class</button></div>
        </form>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Class ID</th><th>Class Name</th><th>Department</th><th>Section</th><th>Advisor Email</th><th>HOD Email</th></tr></thead>
            <tbody>
              ${
                snap.classes.length
                  ? snap.classes
                      .map(
                        (c) => `<tr><td><code>${esc(c.classId)}</code></td><td>${esc(c.className)}</td><td><code>${esc(c.departmentId)}</code></td><td>${esc(c.section)}</td><td>${esc(c.facultyEmail || '-')}</td><td>${esc(c.hodEmail || '-')}</td></tr>`
                      )
                      .join('')
                  : `<tr><td colspan="6">No classes created yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>`
    : '';

  const allotHtml = `<div class="card">
    <h3>Assign Faculty Guide to Student</h3>
    <form id="assignGuideForm" class="form-row" style="align-items:end;">
      <div>
        <label>Student *</label>
        <select name="studentId" required>
          <option value="">Select student...</option>
          ${snap.students.map((s) => `<option value="${esc(s.studentId)}">${esc(s.registerNo)} — ${esc(s.studentName)}</option>`).join('')}
        </select>
      </div>
      <div>
        <label>Faculty Guide *</label>
        <select name="facultyId" required>
          <option value="">Select guide...</option>
          ${snap.faculty.map((f) => `<option value="${esc(f.facultyId)}">${esc(f.facultyName)} (${esc(f.email)})</option>`).join('')}
        </select>
      </div>
      <div><button class="btn" type="submit">Assign Guide</button></div>
    </form>
  </div>`;

  const prjStudentIds = new Set(snap.projects.map((p) => p.studentId));
  const studentsWithoutProject = snap.students.filter((s) => !prjStudentIds.has(s.studentId));

  const addProjectHtml = `<div class="card">
    <h3>Register Project for Student</h3>
    <form id="addProjectForm" class="form-row" style="align-items:end;">
      <div>
        <label>Student *</label>
        <select name="studentId" required>
          <option value="">Select student without project...</option>
          ${studentsWithoutProject.map((s) => `<option value="${esc(s.studentId)}">${esc(s.registerNo)} — ${esc(s.studentName)}</option>`).join('')}
        </select>
      </div>
      <div><label>Project Title *</label><input name="projectTitle" type="text" required /></div>
      <div><label>Domain *</label><input name="domain" type="text" required placeholder="e.g. Web, AI/ML" /></div>
      <div><label>Tech Stack</label><input name="techStack" type="text" placeholder="TypeScript, Firestore" /></div>
      <div>
        <label>Project Status</label>
        <select name="projectStatus">
          <option value="Pending">Pending</option>
          <option value="In Progress">In Progress</option>
          <option value="Completed">Completed</option>
        </select>
      </div>
      <div><button class="btn" type="submit" ${studentsWithoutProject.length === 0 ? 'disabled' : ''}>Register Project</button></div>
    </form>
  </div>`;

  const studentsDirHtml = `<div class="card">
    <h3>Registered Students Directory (${snap.students.length})</h3>
    <div class="table-wrap" style="max-height:360px;overflow:auto;">
      <table>
        <thead><tr><th>ID</th><th>Reg No</th><th>Name</th><th>Email</th><th>Programme / Sec</th><th>Guide</th><th>Status</th><th>Action</th></tr></thead>
        <tbody>
          ${
            snap.students.length
              ? snap.students
                  .map(
                    (s) => `<tr>
                <td><code>${esc(s.studentId)}</code></td>
                <td><code>${esc(s.registerNo)}</code></td>
                <td>${esc(s.studentName)}</td>
                <td>${esc(s.email)}</td>
                <td>${esc(s.programme)} (${esc(s.section)})</td>
                <td>${esc(s.facultyEmail || 'Unassigned')}</td>
                <td>${statusBadge(s.activeStatus)}</td>
                <td><button class="btn sm" type="button" data-action="open-dossier" data-student-id="${esc(s.studentId)}">Inspect</button></td>
              </tr>`
                  )
                  .join('')
              : '<tr><td colspan="8">No students registered yet.</td></tr>'
          }
        </tbody>
      </table>
    </div>
  </div>`;

  const facultyDirHtml = `<div class="card">
    <h3>Faculty Guides Directory (${snap.faculty.length})</h3>
    <div class="table-wrap" style="max-height:300px;overflow:auto;">
      <table>
        <thead><tr><th>Faculty ID</th><th>Name</th><th>Email</th><th>Designation</th><th>Assigned Students</th><th>Status</th></tr></thead>
        <tbody>
          ${
            snap.faculty.length
              ? snap.faculty
                  .map((f) => {
                    const count = snap.students.filter((s) => s.facultyId === f.facultyId || normalizeEmail(s.facultyEmail) === normalizeEmail(f.email)).length;
                    return `<tr><td><code>${esc(f.facultyId)}</code></td><td>${esc(f.facultyName)}</td><td>${esc(f.email)}</td><td>${esc(f.designation)}</td><td>${count}</td><td>${statusBadge(f.activeStatus)}</td></tr>`;
                  })
                  .join('')
              : '<tr><td colspan="6">No faculty guides registered yet.</td></tr>'
          }
        </tbody>
      </table>
    </div>
  </div>`;

  const teamHtml = !isHod
    ? `<div class="card">
        <h3>Project Teams (${snap.teams.length}) — Max Size: ${maxTeamSize}</h3>
        <form id="addTeamForm" class="form-row" style="align-items:end;">
          <div><label>Team Name *</label><input name="teamName" type="text" required /></div>
          <div>
            <label>Project *</label>
            <select name="projectId" required>
              <option value="">Select project...</option>
              ${snap.projects.map((p) => `<option value="${esc(p.projectId)}">${esc(p.projectTitle)} (${esc(p.studentEmail)})</option>`).join('')}
            </select>
          </div>
          <div><label>Member Emails (comma-separated, max ${maxTeamSize}) *</label><input name="memberEmails" type="text" placeholder="stu1@college.edu, stu2@college.edu" required /></div>
          <div><button class="btn" type="submit">Save Team</button></div>
        </form>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Team ID / Code</th><th>Team Name</th><th>Project</th><th>Members</th><th>Status</th></tr></thead>
            <tbody>
              ${
                snap.teams.length
                  ? snap.teams
                      .map(
                        (t) => `<tr><td><code>${esc(t.teamId)}</code><br><small>${esc(t.teamCode || '-')}</small></td><td>${esc(t.teamName)}</td><td>${esc(t.projectTitle || t.projectId)}</td><td>${esc(t.memberEmails.join(', '))}</td><td>${statusBadge(t.membershipStatus || 'Active')}</td></tr>`
                      )
                      .join('')
                  : '<tr><td colspan="5">No project teams created yet.</td></tr>'
              }
            </tbody>
          </table>
        </div>
      </div>`
    : '';

  el.innerHTML =
    hodScopeBanner +
    addStudentHtml +
    addFacultyHtml +
    addClassHtml +
    allotHtml +
    addProjectHtml +
    studentsDirHtml +
    facultyDirHtml +
    teamHtml;
}

/* ---------------- Users & Roles Tab (Administrator) ---------------- */

function renderUsersTab(el: HTMLElement): void {
  const snap = state.snapshot!;
  el.innerHTML = `
    ${getDepartmentDatalistHtml(snap)}
    <div class="card">
      <h3>SRCW Departments Directory (${snap.departments.length})</h3>
      <p style="font-size:13px;color:var(--muted);">Register or update SRCW departments (e.g. <code>DEPT-CS</code>, <code>DEPT-IT</code>, <code>DEPT-CA</code>, <code>DEPT-AI</code>). HoD and Student/Faculty profiles resolve department names dynamically from this directory.</p>
      <form id="addDepartmentForm" class="form-row" style="align-items:end;">
        <div><label>Department ID *</label><input name="departmentId" type="text" placeholder="e.g. DEPT-IT" required /></div>
        <div><label>Department Name *</label><input name="departmentName" type="text" placeholder="e.g. Department of Information Technology" required /></div>
        <div><label>Department Code</label><input name="departmentCode" type="text" placeholder="e.g. IT" /></div>
        <div><label>HoD Email</label><input name="hodEmail" type="email" placeholder="hod.it@srcw.ac.in" /></div>
        <div>
          <label>Status</label>
          <select name="activeStatus">
            <option value="ACTIVE">ACTIVE</option>
            <option value="INACTIVE">INACTIVE</option>
          </select>
        </div>
        <div><button class="btn" type="submit">Save Department</button></div>
      </form>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Department ID</th><th>Department Name</th><th>Code</th><th>HoD Email</th><th>Status</th></tr></thead>
          <tbody>
            ${
              snap.departments.length
                ? snap.departments
                    .map(
                      (d) => `<tr><td><code>${esc(d.departmentId)}</code></td><td><strong>${esc(d.departmentName)}</strong></td><td>${esc(d.departmentCode || '-')}</td><td>${esc(d.hodEmail || '-')}</td><td>${statusBadge(d.activeStatus)}</td></tr>`
                    )
                    .join('')
                : `<tr><td colspan="5">No department directory records created yet. Add each department above.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <h3>Pre-Provision or Update User Role</h3>
      <p style="font-size:13px;color:var(--muted);">Assigning a role by email ensures the user automatically receives that role, department assignment, and access scope upon signing in with Google.</p>
      <form id="saveUserRoleForm" class="form-row" style="align-items:end;">
        <div><label>Google Email *</label><input name="email" type="email" required /></div>
        <div><label>Display Name *</label><input name="displayName" type="text" required /></div>
        <div>
          <label>Role *</label>
          <select name="role" required>
            <option value="Student">Student</option>
            <option value="Faculty">Faculty</option>
            <option value="HOD">HOD</option>
            <option value="Dean">Dean (Read-Only)</option>
            <option value="Administrator">Administrator</option>
          </select>
        </div>
        <div><label>Department ID *</label><input name="departmentId" type="text" list="srcwDeptDatalist" placeholder="e.g. DEPT-CS (or DEPT-ALL for Admin/Dean)" required /></div>
        <div>
          <label>Status</label>
          <select name="activeStatus">
            <option value="ACTIVE">ACTIVE</option>
            <option value="INACTIVE">INACTIVE</option>
          </select>
        </div>
        <div><button class="btn" type="submit">Save Role Assignment</button></div>
      </form>
    </div>
    <div class="grid-2">
      <div class="card">
        <h3>Signed-In User Accounts (${snap.users.length})</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Department</th><th>Status</th></tr></thead>
            <tbody>
              ${
                snap.users.length
                  ? snap.users
                      .map(
                        (u) => `<tr><td>${esc(u.email)}</td><td>${esc(u.displayName)}</td><td><strong>${esc(u.role)}</strong></td><td>${esc(resolveDepartmentName(u.departmentId, snap.departments, u.departmentName))} (<code>${esc(u.departmentId)}</code>)</td><td>${statusBadge(u.activeStatus)}</td></tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5">No users listed.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
      <div class="card">
        <h3>Pre-Provisioned Role Invites (${snap.invites.length})</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Email</th><th>Name</th><th>Role</th><th>Department</th><th>Status</th></tr></thead>
            <tbody>
              ${
                snap.invites.length
                  ? snap.invites
                      .map(
                        (i) => `<tr><td>${esc(i.email)}</td><td>${esc(i.displayName)}</td><td><strong>${esc(i.role)}</strong></td><td>${esc(resolveDepartmentName(i.departmentId, snap.departments, i.departmentName))} (<code>${esc(i.departmentId)}</code>)</td><td>${statusBadge(i.activeStatus)}</td></tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5">No pre-provisioned invites yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>
    </div>`;
}

/* ---------------- Settings & Milestones Tab (Global Single Source of Truth) ---------------- */

function renderSettingsTab(el: HTMLElement): void {
  const snap = state.snapshot!;
  const cfg = snap.settings;
  const canEdit = state.user?.role === 'Administrator' || state.user?.role === 'HOD';
  const calendar = getActiveReviewCalendar(cfg);

  const settingsCard = canEdit
    ? `<div class="card">
        <div class="card-head">
          <h3>Academic Schedule, Team Limits &amp; Tracking Thresholds ${infoTip('Max Team Size is dynamically enforced during Student Team creation, invitations, and Team Code joining.')}</h3>
        </div>
        <form id="settingsForm" class="form-row" style="align-items:end;">
          <div><label>Academic Year</label><input name="academicYear" type="text" value="${esc(cfg.academicYear)}" required /></div>
          <div><label>Semester</label><input name="semester" type="text" value="${esc(cfg.semester)}" required /></div>
          <div><label>Completion Deadline</label><input name="completionDeadline" type="date" value="${esc(cfg.completionDeadline)}" required /></div>
          <div><label>Final Demo Date</label><input name="finalDemoDate" type="date" value="${esc(cfg.finalDemoDate)}" required /></div>
          <div><label>Min Team Size</label><input name="minTeamSize" type="number" min="2" max="10" value="${cfg.minTeamSize ?? 2}" required /></div>
          <div><label>Max Team Size *</label><input name="maxTeamSize" type="number" min="2" max="20" value="${cfg.maxTeamSize ?? 3}" required /></div>
          <div><label>On Track Min Variance (%)</label><input name="onTrackMinVariance" type="number" value="${cfg.onTrackMinVariance}" required /></div>
          <div><label>Attention Min Variance (%)</label><input name="attentionMinVariance" type="number" value="${cfg.attentionMinVariance}" required /></div>
          <div><label>Evaluation Date Override</label><input name="evaluationDateOverride" type="date" value="${esc(cfg.evaluationDateOverride || '')}" /></div>
          <div><button class="btn" type="submit">Save Configuration</button></div>
        </form>
      </div>`
    : `<div class="card">
        <h3>Portal Configuration Summary</h3>
        <div class="detail-grid">
          <div class="detail-item"><span class="d-lbl">Academic Year</span><span class="d-val">${esc(cfg.academicYear)} (${esc(cfg.semester)})</span></div>
          <div class="detail-item"><span class="d-lbl">Team Size Policy</span><span class="d-val">Minimum ${cfg.minTeamSize ?? 2} | Maximum ${cfg.maxTeamSize ?? 3} members</span></div>
          <div class="detail-item"><span class="d-lbl">Completion / Final Demo</span><span class="d-val">${esc(formatDisplayDate(cfg.completionDeadline))} / ${esc(formatDisplayDate(cfg.finalDemoDate))}</span></div>
        </div>
      </div>`;

  const calendarCard = `<div class="card">
    <div class="card-head">
      <h3>Official Review Calendar &amp; Deliverables (${calendar.length} Reviews) ${infoTip('Single central calendar shared across Student, Faculty, HOD, Dean, Admin portals and generated Review PDFs.')}</h3>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>#</th><th>Milestone ID</th><th>Review / Milestone Title</th><th>Scheduled Date</th><th>Expected Deliverable</th><th>Target %</th></tr></thead>
        <tbody>
          ${calendar
            .map(
              (c) => `<tr>
                <td>${c.sequenceNo}</td>
                <td><code>${esc(c.milestoneId)}</code></td>
                <td><strong>${esc(c.reviewTitle)}</strong></td>
                <td><strong>${esc(formatDisplayDate(c.reviewDate))}</strong></td>
                <td>${esc(c.deliverable)}</td>
                <td><strong>${c.targetPct}%</strong></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    </div>
  </div>`;

  el.innerHTML = settingsCard + calendarCard;
}

/* ---------------- Department Progress Report Tab (HoD) ---------------- */

function renderDepartmentReportHtmlPreview(snapshotData: Record<string, any>): string {
  const hdr = snapshotData.header || {};
  const ov = snapshotData.overview || {};
  const prog = snapshotData.progress_summary || {};
  const milestones: Array<Record<string, any>> = Array.isArray(snapshotData.milestone_progress)
    ? snapshotData.milestone_progress
    : [];
  const facultyList: Array<Record<string, any>> = Array.isArray(snapshotData.faculty_overview)
    ? snapshotData.faculty_overview
    : [];
  const studentRows: Array<Record<string, any>> = Array.isArray(snapshotData.student_progress_rows)
    ? snapshotData.student_progress_rows
    : [];
  const deptSummary = snapshotData.department_summary || {};
  const observations: string[] = Array.isArray(deptSummary.key_observations)
    ? deptSummary.key_observations
    : [];
  const naText = (v: unknown) => {
    const s = String(v ?? '').trim();
    return s || 'Not Available';
  };

  return `
    <div class="a4-preview-wrap">
      <div class="a4-sheet a4-auto-flow">
        <div class="a4-doc-header">
          <div class="a4-doc-eyebrow">${esc(hdr.institution_dept || `SRCW — ${naText(hdr.department_name).toUpperCase()}`)}</div>
          <h3 class="a4-doc-title">Department Final-Year Project Progress Report (${esc(naText(hdr.academic_year))} – ${esc(naText(hdr.semester))})</h3>
          <div class="a4-doc-meta">
            <div>
              <div>Department: <strong>${esc(naText(hdr.department_name))}</strong> (<code>${esc(naText(hdr.department_id))}</code>)</div>
              <div>Head of Department: <strong>${esc(naText(hdr.hod_display))}</strong></div>
              <div>Report ID: <strong>${esc(naText(hdr.report_id))}</strong></div>
            </div>
            <div style="text-align:right;">
              <div>Generated: <strong>${esc(naText(hdr.generated_at))}</strong></div>
              <div>Completion Deadline: <strong>${esc(naText(hdr.completion_deadline))}</strong></div>
              <div>Final Demo Date: <strong>${esc(naText(hdr.final_demo_date))}</strong></div>
            </div>
          </div>
        </div>

        <div class="a4-sec-heading">A &amp; B. DEPARTMENT OVERVIEW</div>
        <table class="a4-table">
          <thead><tr><th>Metric</th><th>Count / Details</th><th>Metric</th><th>Count / Details</th></tr></thead>
          <tbody>
            <tr><td class="lbl">Department Name</td><td>${esc(naText(hdr.department_name))}</td><td class="lbl">Department ID</td><td><code>${esc(naText(hdr.department_id))}</code></td></tr>
            <tr><td class="lbl">Total Students</td><td><strong>${ov.total_students ?? 0}</strong> (Active: ${ov.active_students ?? 0}, Inactive: ${ov.inactive_students ?? 0})</td><td class="lbl">Faculty Guides</td><td><strong>${ov.total_faculty ?? 0}</strong></td></tr>
            <tr><td class="lbl">Registered Projects</td><td><strong>${ov.total_projects ?? 0}</strong></td><td class="lbl">Project Teams</td><td><strong>${ov.total_teams ?? 0}</strong></td></tr>
            <tr><td class="lbl">Project Classifications</td><td colspan="3">Industry: <strong>${ov.industry_count ?? 0}</strong> | In-house: <strong>${ov.in_house_count ?? 0}</strong> | SIH: <strong>${ov.sih_count ?? 0}</strong> | Research: <strong>${ov.research_count ?? 0}</strong> | Unclassified: <strong>${ov.unclassified_count ?? 0}</strong></td></tr>
            <tr><td class="lbl">Proposal Approval Breakdown</td><td colspan="3">Approved: <strong>${ov.topics_approved ?? 0}</strong> | Submitted: <strong>${ov.topics_submitted ?? 0}</strong> | Revision Required: <strong>${ov.topics_revision ?? 0}</strong> | Draft: <strong>${ov.topics_draft ?? 0}</strong> | Not Submitted: <strong>${ov.topics_not_submitted ?? 0}</strong></td></tr>
          </tbody>
        </table>

        <div class="a4-sec-heading">C. OVERALL DEPARTMENT PROJECT PROGRESS</div>
        <table class="a4-table">
          <thead><tr><th>Progress Indicator</th><th>Department Value</th><th>Progress Indicator</th><th>Department Value</th></tr></thead>
          <tbody>
            <tr><td class="lbl">Evaluation Date &amp; Target</td><td>${esc(naText(prog.evaluation_date))} (Target: <strong>${prog.target_pct ?? 0}%</strong>)</td><td class="lbl">Average Completion</td><td>Verified: <strong>${prog.avg_verified_pct ?? 0}%</strong> | Self-Reported: <strong>${prog.avg_reported_pct ?? 0}%</strong></td></tr>
            <tr><td class="lbl">Schedule Health</td><td>On Track: <strong>${prog.on_track_count ?? 0}</strong> | Attention: <strong>${prog.attention_count ?? 0}</strong> | Critical: <strong>${prog.critical_count ?? 0}</strong></td><td class="lbl">Project Lifecycle</td><td>Completed: <strong>${prog.completed_projects_count ?? 0}</strong> | In Progress: <strong>${prog.in_progress_projects_count ?? 0}</strong> | Pending: <strong>${prog.pending_projects_count ?? 0}</strong></td></tr>
            <tr><td class="lbl">Demo Ready Projects</td><td><strong>${prog.demo_ready_count ?? 0}</strong> / ${ov.total_students ?? 0}</td><td class="lbl">Logs &amp; Reviews</td><td>Weekly Logs: <strong>${prog.total_weekly_updates ?? 0}</strong> | Guide Reviews: <strong>${prog.total_reviews_recorded ?? 0}</strong></td></tr>
          </tbody>
        </table>

        <div class="a4-sec-heading">D. CENTRALIZED MILESTONE PROGRESS (14-12-2026 TO 28-02-2027)</div>
        <table class="a4-table">
          <thead>
            <tr>
              <th class="num">#</th>
              <th>Milestone &amp; Deliverable</th>
              <th>Due Date</th>
              <th class="num">Approved</th>
              <th class="num">Submitted (Awaiting)</th>
              <th class="num">Revision</th>
              <th class="num">Pending</th>
              <th class="num">Approval Rate</th>
            </tr>
          </thead>
          <tbody>
            ${
              milestones.length
                ? milestones
                    .map(
                      (m) => `<tr>
                        <td class="num">${esc(m.sequence_no)}</td>
                        <td><strong>${esc(naText(m.review_title))}</strong><br><small>${esc(naText(m.deliverable))}</small></td>
                        <td style="white-space:nowrap;">${esc(naText(m.due_date))}</td>
                        <td class="num"><strong>${m.approved_count ?? 0}</strong></td>
                        <td class="num">${m.submitted_count ?? 0}</td>
                        <td class="num">${m.revision_count ?? 0}</td>
                        <td class="num">${m.pending_count ?? 0}</td>
                        <td class="num"><strong>${m.completion_rate_pct ?? 0}%</strong></td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="8" style="text-align:center;">No milestone records available.</td></tr>`
            }
          </tbody>
        </table>

        <div class="a4-sec-heading">E. FACULTY GUIDE OVERVIEW (DEPARTMENT-FILTERED)</div>
        <table class="a4-table">
          <thead>
            <tr>
              <th>Faculty Guide</th>
              <th>Designation</th>
              <th class="num">Mentees</th>
              <th class="num">Approved Topics</th>
              <th class="num">Avg Verified %</th>
              <th class="num">Reviews</th>
              <th class="num">Pending Verifications</th>
            </tr>
          </thead>
          <tbody>
            ${
              facultyList.length
                ? facultyList
                    .map(
                      (f) => `<tr>
                        <td><strong>${esc(naText(f.faculty_name))}</strong><br><small>${esc(naText(f.email))}</small></td>
                        <td>${esc(naText(f.designation))}</td>
                        <td class="num">${f.assigned_students_count ?? 0}</td>
                        <td class="num">${f.approved_topics_count ?? 0}</td>
                        <td class="num"><strong>${f.avg_verified_pct ?? 0}%</strong></td>
                        <td class="num">${f.reviews_conducted_count ?? 0}</td>
                        <td class="num">${f.pending_verifications_count ?? 0}</td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="7" style="text-align:center;">No faculty records available for this department.</td></tr>`
            }
          </tbody>
        </table>

        <div class="a4-sec-heading">F. STUDENT &amp; PROJECT PROGRESS TABLE (${studentRows.length})</div>
        <table class="a4-table">
          <thead>
            <tr>
              <th>Reg. No.</th>
              <th>Student Name</th>
              <th>Guide</th>
              <th>Project Title</th>
              <th>Classification</th>
              <th>Proposal</th>
              <th class="num">Verified %</th>
              <th class="num">Milestones</th>
              <th>Tracking</th>
              <th>Demo</th>
            </tr>
          </thead>
          <tbody>
            ${
              studentRows.length
                ? studentRows
                    .map(
                      (r) => `<tr>
                        <td style="white-space:nowrap;"><code>${esc(naText(r.register_no))}</code></td>
                        <td><strong>${esc(naText(r.student_name))}</strong></td>
                        <td>${esc(naText(r.guide_name))}</td>
                        <td>${esc(naText(r.project_title))}</td>
                        <td>${esc(naText(r.project_type))}</td>
                        <td>${esc(naText(r.approval_status))}</td>
                        <td class="num"><strong>${r.verified_pct ?? 0}%</strong></td>
                        <td class="num">${r.milestones_approved ?? 0}/${r.milestones_total ?? 10}</td>
                        <td>${statusBadge(r.tracking_status)}</td>
                        <td>${esc(naText(r.demo_ready))}</td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="10" style="text-align:center;">No student records registered in this department.</td></tr>`
            }
          </tbody>
        </table>

        <div class="a4-sec-heading">G. DEPARTMENT SUMMARY &amp; VERIFICATION</div>
        <table class="a4-table">
          <tbody>
            <tr>
              <td class="lbl" style="width:24%;">Overall Assessment</td>
              <td>${esc(naText(deptSummary.overall_health_summary))}</td>
            </tr>
            <tr>
              <td class="lbl">Action Highlights</td>
              <td>
                ${
                  observations.length
                    ? `<ul class="a4-obs-list">${observations.map((o) => `<li>${esc(o)}</li>`).join('')}</ul>`
                    : 'Not Available'
                }
              </td>
            </tr>
            <tr>
              <td class="lbl">HoD Verification</td>
              <td>Verified By: <strong>${esc(naText(hdr.hod_display))}</strong> | Department: <strong>${esc(naText(hdr.department_name))} (${esc(naText(hdr.department_id))})</strong></td>
            </tr>
          </tbody>
        </table>
      </div>
    </div>`;
}

function renderDepartmentReportTab(el: HTMLElement): void {
  const snap = state.snapshot!;
  const user = state.user!;
  const deptName = resolveDepartmentName(user.departmentId, snap.departments, user.departmentName);
  const liveSnapshot =
    state.deptReportSnapshot ||
    buildDepartmentProgressReportSnapshot(
      user,
      snap,
      state.lastGeneratedDeptPdf?.reportId || 'PREVIEW-LIVE'
    );
  const savedReports = [...snap.departmentReports].sort((a, b) =>
    (b.generatedAt || '').localeCompare(a.generatedAt || '')
  );

  el.innerHTML = `
    <div class="card no-print">
      <div class="card-head">
        <h3>Department Progress Report — ${esc(deptName)} (<code>${esc(user.departmentId)}</code>) ${infoTip('Inspect live department analytics, generate and save an immutable Department Progress Report snapshot, download a multi-page portrait A4 PDF, or print.')}</h3>
      </div>
      ${state.deptReportStatus ? `<div class="alert ok">${esc(state.deptReportStatus)}</div>` : ''}
      <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;">
        <button class="btn outline" type="button" data-action="hod-inspect-report">Inspect Report</button>
        <button class="btn" type="button" data-action="generate-dept-pdf">Generate Department Progress Report</button>
        <button class="btn teal" type="button" data-action="dl-dept-pdf">Download PDF</button>
        <button class="btn secondary" type="button" data-action="print-report">Print Report</button>
      </div>
    </div>

    ${renderDepartmentReportHtmlPreview(liveSnapshot)}

    <div class="card no-print" style="margin-top:18px;">
      <h3>Saved Department Progress Report Snapshots (${savedReports.length})</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Report ID</th><th>Department</th><th>Academic Year</th><th>Generated By</th><th>Generated At</th><th>File</th><th>Action</th></tr></thead>
          <tbody>
            ${
              savedReports.length
                ? savedReports
                    .map(
                      (r) => `<tr>
                        <td><code>${esc(r.reportId)}</code></td>
                        <td>${esc(r.departmentName)} (<code>${esc(r.departmentId)}</code>)</td>
                        <td>${esc(r.academicYear)} (${esc(r.semester)})</td>
                        <td>${esc(r.generatedByName || r.generatedBy)}</td>
                        <td>${esc(r.generatedAt?.slice(0, 19).replace('T', ' ') || 'Saved')}</td>
                        <td>${esc(r.fileName)}</td>
                        <td style="display:flex;gap:6px;flex-wrap:wrap;">
                          <button class="btn sm outline" type="button" data-action="view-saved-dept-report" data-report-id="${esc(r.reportId)}">Inspect</button>
                          <button class="btn sm teal" type="button" data-action="dl-saved-dept-pdf" data-report-id="${esc(r.reportId)}">Download PDF</button>
                        </td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="7">No department progress reports generated yet. Click "Generate Department Progress Report" above.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>`;
}

/* ---------------- Audit & Import Logs Tab ---------------- */

function renderLogsTab(el: HTMLElement): void {
  const snap = state.snapshot!;
  const user = state.user!;
  const isHod = user.role === 'HOD';
  const resolvedDeptName = resolveDepartmentName(user.departmentId, snap.departments, user.departmentName);

  const sortedImports = [...snap.importLogs].sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  const sortedAudits = [...snap.auditLogs].sort((a, b) => (b.timestamp || '').localeCompare(a.timestamp || ''));

  const uniqueActions = Array.from(new Set(sortedAudits.map((a) => a.action).filter(Boolean))).sort();
  const uniqueEntities = Array.from(new Set(sortedAudits.map((a) => a.entityType).filter(Boolean))).sort();

  const aq = state.auditFilters.q.trim().toLowerCase();
  const filteredAudits = sortedAudits.filter((a) => {
    if (state.auditFilters.action && a.action !== state.auditFilters.action) return false;
    if (state.auditFilters.entityType && a.entityType !== state.auditFilters.entityType) return false;
    if (aq) {
      const hay = `${a.actorEmail} ${a.actorName || ''} ${a.actorRole || ''} ${a.departmentId || ''} ${a.departmentName || ''} ${a.action} ${a.entityType} ${a.entityId} ${a.summary}`.toLowerCase();
      if (!hay.includes(aq)) return false;
    }
    return true;
  });

  el.innerHTML = `
    ${
      isHod
        ? `<div class="dept-scope-banner">
            <div>
              <strong>Department Audit Scope:</strong> ${esc(resolvedDeptName)} (<code>${esc(user.departmentId)}</code>)
              <div style="font-size:12.5px;color:var(--muted);">Displaying activity and import logs strictly associated with your department or your HoD account actions.</div>
            </div>
          </div>`
        : ''
    }
    <div class="card">
      <h3>Bulk Import History (${sortedImports.length})</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Import ID</th><th>Date</th><th>Actor</th><th>Department</th><th>Type</th><th>File</th><th>Total</th><th>Inserted</th><th>Invalid</th><th>Duplicates</th></tr></thead>
          <tbody>
            ${
              sortedImports.length
                ? sortedImports
                    .map(
                      (l) => `<tr><td><code>${esc(l.importId)}</code></td><td>${esc(l.createdAt?.slice(0, 19).replace('T', ' ') || '-')}</td><td>${esc(l.importedBy)}</td><td><code>${esc(l.departmentId || '-')}</code></td><td>${esc(l.importType)}</td><td>${esc(l.fileName)}</td><td>${l.totalRows}</td><td><strong>${l.insertedCount}</strong></td><td>${l.invalidCount}</td><td>${l.duplicateCount}</td></tr>`
                    )
                    .join('')
                : `<tr><td colspan="10" style="text-align:center;color:var(--muted);">No bulk imports recorded in this scope yet.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>
    <div class="card">
      <h3>Security &amp; Activity Audit Trail (${filteredAudits.length} of ${sortedAudits.length})</h3>
      <div class="audit-filter-bar">
        <div>
          <label for="auditSearchInput">Search Actor / Summary / Entity</label>
          <input id="auditSearchInput" type="text" value="${esc(state.auditFilters.q)}" placeholder="Search email, action, summary..." />
        </div>
        <div>
          <label for="auditActionFilter">Action Type</label>
          <select id="auditActionFilter">
            <option value="">All Actions</option>
            ${uniqueActions.map((act) => `<option value="${esc(act)}" ${state.auditFilters.action === act ? 'selected' : ''}>${esc(act)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label for="auditEntityFilter">Entity Type</label>
          <select id="auditEntityFilter">
            <option value="">All Entities</option>
            ${uniqueEntities.map((ent) => `<option value="${esc(ent)}" ${state.auditFilters.entityType === ent ? 'selected' : ''}>${esc(ent)}</option>`).join('')}
          </select>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <button class="btn sm" type="button" data-action="apply-audit-filters">Filter Logs</button>
          <button class="btn sm secondary" type="button" data-action="reset-audit-filters">Reset</button>
        </div>
      </div>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Timestamp</th><th>Actor Name &amp; Email</th><th>Role</th><th>Department</th><th>Action</th><th>Entity</th><th>Summary</th></tr></thead>
          <tbody>
            ${
              filteredAudits.length
                ? filteredAudits
                    .slice(0, 150)
                    .map(
                      (a) => `<tr>
                        <td style="white-space:nowrap;">${esc(a.timestamp?.slice(0, 19).replace('T', ' ') || '-')}</td>
                        <td>${a.actorName ? `<strong>${esc(a.actorName)}</strong><br>` : ''}<small>${esc(a.actorEmail)}</small></td>
                        <td>${a.actorRole ? statusBadge(a.actorRole) : '<span style="color:var(--muted);">-</span>'}</td>
                        <td>${a.departmentId ? `${esc(a.departmentName || resolveDepartmentName(a.departmentId, snap.departments))}<br><small><code>${esc(a.departmentId)}</code></small>` : '<span style="color:var(--muted);">-</span>'}</td>
                        <td><code>${esc(a.action)}</code></td>
                        <td>${esc(a.entityType)}:<br><small><code>${esc(a.entityId)}</code></small></td>
                        <td>${esc(a.summary)}</td>
                      </tr>`
                    )
                    .join('')
                : `<tr><td colspan="7" style="text-align:center;color:var(--muted);padding:16px;">${
                    sortedAudits.length === 0
                      ? 'No audit log entries recorded for your department scope yet.'
                      : 'No audit log entries match the current search/filter criteria.'
                  }</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>`;
}

/* ---------------- Student Portal Helpers ---------------- */

function buildProgressChartSvg(
  snap: PortalSnapshot,
  verifiedPct: number,
  reportedPct: number
): string {
  const calendar = getActiveReviewCalendar(snap.settings);
  const w = 680;
  const h = 215;
  const padL = 42;
  const padR = 24;
  const padT = 24;
  const padB = 34;
  const plotW = w - padL - padR;
  const plotH = h - padT - padB;
  const n = calendar.length;
  const xOf = (i: number) => padL + (i / Math.max(1, n - 1)) * plotW;
  const yOf = (pct: number) => padT + (1 - Math.min(100, Math.max(0, pct)) / 100) * plotH;

  const targetPts = calendar.map((c, i) => `${xOf(i).toFixed(1)},${yOf(c.targetPct).toFixed(1)}`).join(' ');
  const grid = [0, 25, 50, 75, 100]
    .map((v) => {
      const y = yOf(v).toFixed(1);
      return `<line x1="${padL}" y1="${y}" x2="${w - padR}" y2="${y}" stroke="#e2e8f0" />
        <text x="${padL - 8}" y="${Number(y) + 4}" font-size="10" fill="#52677a" text-anchor="end">${v}%</text>`;
    })
    .join('');

  const labels = calendar
    .map((c, i) => {
      const x = xOf(i).toFixed(1);
      const y = yOf(c.targetPct).toFixed(1);
      const shortDate = formatDisplayDate(c.reviewDate).slice(0, 5);
      return `<circle cx="${x}" cy="${y}" r="4" fill="#1f5f99" />
        <text x="${x}" y="${h - 10}" font-size="9.5" fill="#334e68" text-anchor="middle">${esc(shortDate)}</text>`;
    })
    .join('');

  return `<svg viewBox="0 0 ${w} ${h}" style="width:100%;max-width:720px;height:auto;background:#fbfdff;border:1px solid #d8e2ec;border-radius:8px;">
    ${grid}
    <polyline fill="none" stroke="#1f5f99" stroke-width="2.5" points="${targetPts}" />
    <line x1="${padL}" y1="${yOf(verifiedPct).toFixed(1)}" x2="${w - padR}" y2="${yOf(verifiedPct).toFixed(1)}" stroke="#137333" stroke-width="2" stroke-dasharray="5,4" />
    <line x1="${padL}" y1="${yOf(reportedPct).toFixed(1)}" x2="${w - padR}" y2="${yOf(reportedPct).toFixed(1)}" stroke="#b06000" stroke-width="1.5" stroke-dasharray="2,3" />
    ${labels}
    <text x="${w - padR}" y="14" font-size="10.5" fill="#1f5f99" text-anchor="end">Blue: Target Schedule | Green: Guide Verified (${verifiedPct}%) | Amber: Self-Reported (${reportedPct}%)</text>
  </svg>`;
}

const PROJECT_CLASSIFICATIONS: Array<{ value: ProjectType; title: string; subtitle: string }> = [
  {
    value: 'Industry',
    title: '1. Industry Project',
    subtitle: 'Company / internship project with place, website, stipend & contact details',
  },
  {
    value: 'In-House',
    title: '2. In-house Project',
    subtitle: 'Departmental project guided by internal department & staff in-charge',
  },
  {
    value: 'SIH',
    title: '3. SIH Project',
    subtitle: 'Smart India Hackathon problem statement ID, organization, category & theme',
  },
  {
    value: 'Research',
    title: '4. Research Project',
    subtitle: 'Research work with problem domain, journal, base paper link & year',
  },
];

function formatClassificationDisplayLabel(pType: string | undefined): string {
  switch (pType) {
    case 'Industry':
      return 'Industry Project';
    case 'In-House':
      return 'In-house Project';
    case 'SIH':
      return 'SIH Project';
    case 'Research':
      return 'Research Project';
    default:
      return 'None Selected (Optional)';
  }
}

function renderClassificationFieldsView(p: ProjectRecord | null): string {
  if (!p?.projectType) {
    return `<div class="detail-item"><span class="d-lbl">Project Classification</span><span class="d-val">None Selected (Optional)</span></div>`;
  }
  if (p.projectType === 'Industry') {
    const d = p.industryDetails || {};
    return `
      <div class="classification-box">
        <h4>Industry Project Classification Details</h4>
        <div class="detail-grid">
          <div class="detail-item"><span class="d-lbl">Industry Name</span><span class="d-val">${esc(d.industryName || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Place</span><span class="d-val">${esc(d.place || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Industry Website Link</span><span class="d-val">${renderEvidenceRef(d.industryWebsiteLink)}</span></div>
          <div class="detail-item"><span class="d-lbl">Stipend</span><span class="d-val">${esc(d.stipend || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Contact Number</span><span class="d-val">${esc(d.contactNumber || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Stipend Amount</span><span class="d-val">${esc(d.stipendAmount || 'Not Provided')}</span></div>
        </div>
      </div>`;
  }
  if (p.projectType === 'In-House') {
    const d = p.inHouseDetails || {};
    return `
      <div class="classification-box">
        <h4>In-house Project Classification Details</h4>
        <div class="detail-grid">
          <div class="detail-item"><span class="d-lbl">In-house Department Name</span><span class="d-val">${esc(d.departmentName || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Staff In-charge</span><span class="d-val">${esc(d.staffInCharge || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Staff Sign</span><span class="d-val">${esc(d.staffSignDetails || 'Not Provided')}</span></div>
        </div>
      </div>`;
  }
  if (p.projectType === 'SIH') {
    const d = p.sihDetails || {};
    return `
      <div class="classification-box">
        <h4>SIH Project Classification Details</h4>
        <div class="detail-grid">
          <div class="detail-item"><span class="d-lbl">Problem Statement ID</span><span class="d-val">${esc(d.problemStatementId || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Organization</span><span class="d-val">${esc(d.organization || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Category</span><span class="d-val">${esc(d.category || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Theme</span><span class="d-val">${esc(d.theme || 'Not Provided')}</span></div>
        </div>
      </div>`;
  }
  const d = p.researchDetails || {};
  return `
    <div class="classification-box">
      <h4>Research Project Classification Details</h4>
      <div class="detail-grid">
        <div class="detail-item"><span class="d-lbl">Problem Domain</span><span class="d-val">${esc(d.problemDomain || 'Not Provided')}</span></div>
        <div class="detail-item"><span class="d-lbl">Journal Name</span><span class="d-val">${esc(d.journalName || 'Not Provided')}</span></div>
        <div class="detail-item"><span class="d-lbl">Link of Base Paper</span><span class="d-val">${renderEvidenceRef(d.basePaperLink)}</span></div>
        <div class="detail-item"><span class="d-lbl">Year of Publication</span><span class="d-val">${esc(d.yearOfPublication || 'Not Provided')}</span></div>
      </div>
    </div>`;
}

function renderA4ReportHtmlPreview(snapshotData: Record<string, any>): string {
  const hdr = snapshotData.header || {};
  const stu = snapshotData.student || {};
  const prj = snapshotData.project || {};
  const rev = snapshotData.review_details || {};
  const prevRev = snapshotData.previous_review || null;
  const revHist: Array<Record<string, any>> = Array.isArray(snapshotData.reviews_history) ? snapshotData.reviews_history : [];
  const prog = snapshotData.current_progress || {};
  const milestoneRows: Array<Record<string, any>> = Array.isArray(prog.milestone_rows) ? prog.milestone_rows : [];
  const evid = snapshotData.technical_evidence || {};
  const evalSec = snapshotData.guide_evaluation || {};
  const tracks = prj.All_Tracks || {};
  const selType = String(tracks.selectedType || prj.Project_Type || '').trim();
  const ind = tracks.industry || {};
  const inh = tracks.inHouse || {};
  const sih = tracks.sih || {};
  const res = tracks.research || {};

  const prevRemarks =
    String(rev.Previous_Remarks || prevRev?.guideRemarks || revHist[0]?.guide_remarks || '').trim() ||
    'No prior review recorded.';
  const pendingActions =
    String(rev.Pending_Actions || prevRev?.nextAction || prevRev?.corrections || revHist[0]?.next_action || '').trim() ||
    'None';
  const hasEval =
    Boolean(evalSec.Has_Evaluation) ||
    (String(evalSec.Guide_Remarks || '').trim() !== '' && String(evalSec.Guide_Remarks || '').trim() !== 'Not Provided');

  const assignedGuideText =
    stu.Assigned_Guide ||
    (stu.Guide_Email && stu.Guide_Email !== 'Not allotted' ? `${stu.Guide_Name} (${stu.Guide_Email})` : 'Not allotted');

  return `
    <div class="a4-preview-wrap">
      <!-- PAGE 1 -->
      <div class="a4-sheet">
        <div class="a4-doc-header">
          <div class="a4-doc-eyebrow">${esc(hdr.institution_dept || `SRCW — ${String(hdr.department || stu.Department || 'FINAL-YEAR PROJECT').toUpperCase()}`)}</div>
          <h3 class="a4-doc-title">Comprehensive Project Review Report (${esc(hdr.academic_year || '2026-2027')} – ${esc(hdr.semester || 'Sixth Semester')})</h3>
          <div class="a4-doc-meta">
            <div>
              <div>Report ID: <strong>${esc(hdr.report_id)}</strong></div>
              <div>Review Cycle: ${esc(hdr.review_cycle)}</div>
            </div>
            <div>Generated: <strong>${esc(hdr.generated_date)}</strong></div>
          </div>
        </div>

        <div class="a4-sec-heading">1. STUDENT &amp; GUIDE DETAILS</div>
        <table class="a4-table">
          <thead>
            <tr><th>Field</th><th>Details</th><th>Field</th><th>Details</th></tr>
          </thead>
          <tbody>
            <tr><td class="lbl">Student Name</td><td>${esc(stu.Student_Name)}</td><td class="lbl">Register No.</td><td>${esc(stu.Register_No)}</td></tr>
            <tr><td class="lbl">College Email</td><td>${esc(stu.College_Email)}</td><td class="lbl">Assigned Guide</td><td>${esc(assignedGuideText)}</td></tr>
            ${
              stu.Team_Name && stu.Team_Name !== 'Not in a team'
                ? `<tr><td class="lbl">Project Team</td><td>${esc(stu.Team_Name)} [${esc(stu.Team_Code)}]</td><td class="lbl">Team Members</td><td>${esc(stu.Team_Members)}</td></tr>`
                : ''
            }
          </tbody>
        </table>

        <div class="a4-sec-heading">2. PROJECT OVERVIEW &amp; CLASSIFICATION</div>
        <table class="a4-table">
          <thead>
            <tr><th>Field</th><th>Details</th><th>Field</th><th>Details</th></tr>
          </thead>
          <tbody>
            <tr><td class="lbl">Project ID</td><td>${esc(prj.Project_ID)}</td><td class="lbl">Project Title</td><td>${esc(prj.Project_Title)}</td></tr>
            <tr><td class="lbl">Primary Domain</td><td>${esc(prj.Domain)}</td><td class="lbl">Project Area</td><td>${esc(prj.Project_Area || 'Not Provided')}</td></tr>
            <tr><td class="lbl">Tech Stack</td><td>${esc(prj.Tech_Stack)}</td><td class="lbl">Verified Progress</td><td>${prog.verified_pct ?? 0}% (Target: ${prog.target_pct ?? 0}%)</td></tr>
            <tr><td class="lbl">Project Description</td><td colspan="3">${esc(prj.Description || 'Not Provided')}</td></tr>
            <tr><td class="lbl">Project Objectives</td><td colspan="3">${esc(prj.Objectives)}</td></tr>
            <tr><td class="lbl">Problem &amp; Classification</td><td colspan="3">Problem: ${esc(prj.Problem_Statement || 'Not Provided')} | Classification: ${esc(formatClassificationDisplayLabel(selType || prj.Project_Type))} (${esc(prj.Approval_Status)})</td></tr>
          </tbody>
        </table>

        <div class="a4-track-note">Project Track Details — Selected Classification (${esc(formatClassificationDisplayLabel(selType))}):</div>
        <table class="a4-table">
          <thead>
            <tr>
              <th>Project Track</th>
              <th>Parameter</th>
              <th>Details</th>
              <th>Parameter</th>
              <th>Details</th>
            </tr>
          </thead>
          <tbody>
            ${
              selType === 'Industry'
                ? `<tr>
                    <td class="track-merged active-track" rowspan="4">Industry<br>Project</td>
                    <td class="param-lbl">Industry Name</td>
                    <td colspan="3">${esc(ind.industryName || 'Not Provided')}</td>
                  </tr>
                  <tr>
                    <td class="param-lbl">Place</td>
                    <td colspan="3">${esc(ind.place || 'Not Provided')}</td>
                  </tr>
                  <tr>
                    <td class="param-lbl">Industry Website Link</td>
                    <td>${renderEvidenceRef(ind.industryWebsiteLink)}</td>
                    <td class="param-lbl">Stipend</td>
                    <td>${esc(ind.stipend || 'Not Provided')}</td>
                  </tr>
                  <tr>
                    <td class="param-lbl">Contact Number</td>
                    <td>${esc(ind.contactNumber || 'Not Provided')}</td>
                    <td class="param-lbl">Stipend Amount</td>
                    <td>${esc(ind.stipendAmount || 'Not Provided')}</td>
                  </tr>`
                : selType === 'In-House'
                  ? `<tr>
                      <td class="track-merged active-track" rowspan="2">In-house<br>Project</td>
                      <td class="param-lbl">In-house Department Name</td>
                      <td colspan="3">${esc(inh.departmentName || 'Not Provided')}</td>
                    </tr>
                    <tr>
                      <td class="param-lbl">Staff In-charge</td>
                      <td>${esc(inh.staffInCharge || 'Not Provided')}</td>
                      <td class="param-lbl">Staff Sign</td>
                      <td>${esc(inh.staffSignDetails || 'Not Provided')}</td>
                    </tr>`
                  : selType === 'SIH'
                    ? `<tr>
                        <td class="track-merged active-track" rowspan="2">SIH<br>Project</td>
                        <td class="param-lbl">Problem Statement ID</td>
                        <td>${esc(sih.problemStatementId || 'Not Provided')}</td>
                        <td class="param-lbl">Organization</td>
                        <td>${esc(sih.organization || 'Not Provided')}</td>
                      </tr>
                      <tr>
                        <td class="param-lbl">Category</td>
                        <td>${esc(sih.category || 'Not Provided')}</td>
                        <td class="param-lbl">Theme</td>
                        <td>${esc(sih.theme || 'Not Provided')}</td>
                      </tr>`
                    : selType === 'Research'
                      ? `<tr>
                          <td class="track-merged active-track" rowspan="2">Research<br>Project</td>
                          <td class="param-lbl">Problem Domain</td>
                          <td>${esc(res.problemDomain || 'Not Provided')}</td>
                          <td class="param-lbl">Link of Base Paper</td>
                          <td>${renderEvidenceRef(res.basePaperLink)}</td>
                        </tr>
                        <tr>
                          <td class="param-lbl">Journal Name</td>
                          <td>${esc(res.journalName || 'Not Provided')}</td>
                          <td class="param-lbl">Year of Publication</td>
                          <td>${esc(res.yearOfPublication || 'Not Provided')}</td>
                        </tr>`
                      : `<tr>
                          <td class="track-merged">Optional</td>
                          <td class="param-lbl">Project Classification</td>
                          <td colspan="3">None Selected (Optional — basic project details are complete without a classification track)</td>
                        </tr>`
            }
          </tbody>
        </table>

        <div class="a4-footer"><span>SRCW Comprehensive Project Review Report — ${esc(hdr.report_id)}</span><span>Page 1 of 2</span></div>
      </div>

      <!-- PAGE 2 -->
      <div class="a4-sheet">
        <div class="a4-sec-heading" style="margin-top:0;">3. REVIEW HISTORY &amp; ACTION ITEMS</div>
        <table class="a4-table">
          <thead>
            <tr><th>Field</th><th>Details</th><th>Field</th><th>Details</th></tr>
          </thead>
          <tbody>
            <tr><td class="lbl">Review No.</td><td>${esc(rev.Review_No ?? 1)}</td><td class="lbl">Review Date</td><td>${esc(rev.Review_Date || hdr.generated_date)}</td></tr>
            <tr><td class="lbl">Previous Remarks</td><td>${esc(prevRemarks)}</td><td class="lbl">Pending Actions</td><td>${esc(pendingActions)}</td></tr>
          </tbody>
        </table>

        <div class="a4-sec-heading">4. CURRENT PROGRESS &amp; TECHNICAL EVIDENCE</div>
        <table class="a4-table">
          <thead>
            <tr><th style="width:24%;">Category</th><th>Summary</th></tr>
          </thead>
          <tbody>
            <tr><td class="lbl">Completed Milestones</td><td>${esc(prog.completed_milestones_summary || 'None approved yet')}</td></tr>
            <tr><td class="lbl">Work Completed</td><td>${esc(prog.latest_work_completed || 'No weekly progress update logged yet')}</td></tr>
            <tr><td class="lbl">Challenges &amp; Next Plan</td><td>${esc(prog.latest_challenges || 'None recorded')}</td></tr>
            <tr><td class="lbl">Repository &amp; Links</td><td>GitHub: ${evid.github_url !== 'Not Provided' ? renderEvidenceRef(evid.github_url) : 'Not provided'} | Canva: ${evid.canva_url !== 'Not Provided' ? renderEvidenceRef(evid.canva_url) : 'Not provided'} | Demo: ${evid.demo_url !== 'Not Provided' ? renderEvidenceRef(evid.demo_url) : 'Not provided'}</td></tr>
            <tr><td class="lbl">Project Evidence</td><td>${esc(evid.project_evidence_summary || prog.project_evidence_summary || 'No project evidence links submitted yet')}</td></tr>
            <tr><td class="lbl">Review Document Refs</td><td>${esc(prog.file_references || evid.milestone_evidence_summary || 'No review milestone documents submitted yet')}</td></tr>
          </tbody>
        </table>

        <table class="a4-table">
          <thead><tr><th>#</th><th>Deliverable / Review Milestone</th><th>Due Date</th><th>Review Status</th><th>Submitted Review Doc Link</th></tr></thead>
          <tbody>
            ${milestoneRows
              .map(
                (m) => `<tr>
                  <td>${esc(m.sequence_no)}</td>
                  <td>${esc(m.review_title)}</td>
                  <td style="white-space:nowrap;">${esc(m.review_date)}</td>
                  <td>${statusBadge(
                    m.status_label ||
                      (m.status === 'Submitted'
                        ? 'Submitted / Awaiting Evaluation'
                        : m.status === 'Pending'
                          ? 'Pending Submission'
                          : m.status)
                  )}</td>
                  <td>${m.evidence_url !== 'Not Provided' ? renderEvidenceRef(m.evidence_url) : 'Not Submitted'}</td>
                </tr>`
              )
              .join('')}
          </tbody>
        </table>

        <div class="a4-sec-heading">5. GUIDE EVALUATION</div>
        <div class="a4-eval-box">
          ${
            hasEval
              ? `<div><strong>Decision:</strong> ${esc(evalSec.Status)} | <strong>Demo Ready Confirmed:</strong> ${evalSec.Demo_Ready_Confirmed ? 'YES' : 'NO'} | <strong>Next Review Date:</strong> ${esc(evalSec.Next_Review_Date || 'Not Provided')}</div>
                 <div style="margin-top:6px;"><strong>Guide Remarks:</strong> ${esc(evalSec.Guide_Remarks)}</div>
                 <div style="margin-top:4px;"><strong>Strengths:</strong> ${esc(evalSec.Strengths || 'Not Provided')} | <strong>Corrections:</strong> ${esc(evalSec.Corrections || 'Not Provided')} | <strong>Next Action:</strong> ${esc(evalSec.Next_Action || 'Not Provided')}</div>`
              : ''
          }
        </div>

        <div class="a4-sec-heading">6. OFFICIAL SIGN-OFF &amp; VERIFICATION</div>
        <table class="a4-table">
          <thead>
            <tr>
              <th style="width:33.3%;">Signature of the Student</th>
              <th style="width:33.3%;">Signature of the Guide</th>
              <th style="width:33.4%;">Signature of the HoD</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td><div class="a4-sign-cell"><span style="color:#52677a;font-size:10.5px;">${esc(stu.Student_Name)}</span><span>Date:</span></div></td>
              <td><div class="a4-sign-cell"><span style="color:#52677a;font-size:10.5px;">${stu.Guide_Name && stu.Guide_Name !== 'Not allotted' ? esc(stu.Guide_Name) : ''}</span><span>Date:</span></div></td>
              <td><div class="a4-sign-cell"><span style="color:#52677a;font-size:10.5px;">${stu.HoD_Email && stu.HoD_Email !== 'Not allotted' ? esc(stu.HoD_Email) : ''}</span><span>Department Verification &nbsp;&nbsp;&nbsp; Date:</span></div></td>
            </tr>
          </tbody>
        </table>
        <div class="a4-footer"><span>SRCW Comprehensive Project Review Report — ${esc(hdr.report_id)}</span><span>Page 2 of 2</span></div>
      </div>
    </div>`;
}

/* ---------------- Student Portal (7 Navigation Views) ---------------- */

function findProjectForStudent(projects: ProjectRecord[], stu: StudentRecord): ProjectRecord | null {
  return resolveCanonicalProjectForStudent(stu, projects, state.snapshot?.settings.academicYear);
}

function renderStudentPortal(el: HTMLElement, tab: string): void {
  const snap = state.snapshot!;
  const stu = snap.students[0];
  if (!stu) {
    el.innerHTML = `<div class="card">
      <h3>Student Profile Not Registered Yet</h3>
      <p>No student master record exists for <strong>${esc(state.user?.email)}</strong>. Please ask your department Administrator to import or register your student profile.</p>
    </div>`;
    return;
  }

  const project = findProjectForStudent(snap.projects, stu);
  const activeTeam: ProjectTeamRecord | null =
    snap.teams.find((t) => t.teamId === stu.activeTeamId || t.memberEmails.includes(stu.studentEmail)) || null;
  const pendingInvitations = snap.teams.filter(
    (t) =>
      !t.memberEmails.includes(stu.studentEmail) &&
      (t.invitedEmails || []).includes(stu.studentEmail)
  );
  const updates = [...snap.progressUpdates].sort((a, b) => b.weekNo - a.weekNo);
  const reviews = [...snap.reviews].sort((a, b) => b.reviewNo - a.reviewNo);
  const presSummary = extractStudentPresentationSummary(snap.presentations, stu.studentId, stu.studentEmail);
  const reports = [...snap.generatedReports].sort((a, b) => (b.generatedAt || '').localeCompare(a.generatedAt || ''));

  const calendar = getActiveReviewCalendar(snap.settings);
  const milestones = getDepartmentMilestones(snap.settings);
  const { targetPct, evalDate } = getTargetPctForSettings(snap.settings);
  const verifiedPct = project?.verifiedPct ?? 0;
  const reportedPct = project?.reportedPct ?? (updates[0]?.studentReportedPct ?? 0);
  const track = computeTrackingStatus(verifiedPct, targetPct, snap.settings);

  const milestoneStates = milestones.map((m) => ({
    def: m,
    eff: getEffectiveMilestoneState(m.milestoneId, stu.studentId, snap.milestoneSubmissions, snap.studentMilestones, stu.studentEmail),
  }));
  const completedMilestones = milestoneStates.filter((x) => x.eff.status === 'Approved').length;
  const submittedMilestones = milestoneStates.filter((x) => x.eff.status === 'Submitted').length;
  const pendingMilestones = milestoneStates.filter((x) => x.eff.status === 'Pending' || x.eff.status === 'Revision Required').length;

  const todayIso = new Date().toISOString().slice(0, 10);
  const upcomingReviews = calendar.filter((c) => c.reviewDate >= todayIso).slice(0, 3);
  const latestRev = reviews[0];
  const maxTeamSize = Math.max(2, Number(snap.settings.maxTeamSize || 3));
  const minTeamSize = Math.max(2, Number(snap.settings.minTeamSize || 2));
  const submissionWindow = getFirstProjectSubmissionWindowState(snap.settings);
  const submissionWindowBanner = submissionWindow.isOpen
    ? `<div class="alert info"><strong>First-Project Submission &amp; Update Window Open:</strong> New registrations and updates to existing first-project details remain open through <strong>${esc(submissionWindow.cutoffLabelIst)}</strong> (${esc(submissionWindow.reviewTitle)}).</div>`
    : `<div class="alert err"><strong>First-Project Submission Window Closed:</strong> The extended submission deadline (${esc(submissionWindow.cutoffLabelIst)} — ${esc(submissionWindow.reviewTitle)}) has passed. Creating or modifying first-project details is now closed; contact your Faculty Guide or HoD if needed.</div>`;

  /* ---------- 1. MY PROFILE (STUDENT DASHBOARD) ---------- */
  if (tab === 'stu_profile') {
    const evCount = milestoneStates.filter((m) => Boolean(m.eff.evidenceUrl)).length;
    el.innerHTML = `
      ${submissionWindowBanner}
      <div class="kpi-grid">
        <div class="kpi ${track.color}">
          <div class="kpi-label">Completion &amp; Tracking ${infoTip('Guide Verified % compared against central review schedule target.')}</div>
          <div class="kpi-val">${verifiedPct}%</div>
          <div class="kpi-sub">${esc(track.label)} (Target: ${targetPct}%, Reported: ${reportedPct}%)</div>
        </div>
        <div class="kpi green">
          <div class="kpi-label">Completed Milestones</div>
          <div class="kpi-val">${completedMilestones} / ${milestones.length}</div>
          <div class="kpi-sub">Submitted for Review: ${submittedMilestones}</div>
        </div>
        <div class="kpi amber">
          <div class="kpi-label">Pending Milestones</div>
          <div class="kpi-val">${pendingMilestones} / ${milestones.length}</div>
          <div class="kpi-sub">Deadline: ${esc(formatDisplayDate(snap.settings.completionDeadline))}</div>
        </div>
        <div class="kpi teal">
          <div class="kpi-label">Review Docs &amp; Project Evidence ${infoTip('Review Milestone Docs are tracked independently from supporting Project Evidence links.')}</div>
          <div class="kpi-val">${evCount} / ${milestones.length}</div>
          <div class="kpi-sub">Project Evidence: ${presSummary.projectEvidenceItems.length} | GitHub: ${project?.githubUrl ? 'Linked' : 'Missing'} | Canva: ${presSummary.latestCanvaUrl ? 'Linked' : 'Missing'}</div>
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h3>Student Profile &amp; Academic Details ${infoTip('Master student details verified by your department Administrator.')}</h3></div>
          <div class="detail-grid">
            <div class="detail-item"><span class="d-lbl">Student Name</span><span class="d-val"><strong>${esc(stu.studentName)}</strong></span></div>
            <div class="detail-item"><span class="d-lbl">Register Number</span><span class="d-val"><code>${esc(stu.registerNo)}</code></span></div>
            <div class="detail-item"><span class="d-lbl">College Email</span><span class="d-val">${esc(stu.studentEmail)}</span></div>
            <div class="detail-item"><span class="d-lbl">Department</span><span class="d-val">${esc(stu.departmentId)}</span></div>
            <div class="detail-item"><span class="d-lbl">Academic Year</span><span class="d-val">${esc(snap.settings.academicYear)} (${esc(stu.programme)} - ${esc(stu.year)}, Sec ${esc(stu.section)})</span></div>
            <div class="detail-item"><span class="d-lbl">Assigned Faculty Guide</span><span class="d-val">${esc(stu.facultyEmail || 'Unassigned')}</span></div>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3>Project, Team &amp; Faculty Guide Remarks</h3></div>
          <div class="detail-grid" style="margin-bottom:10px;">
            <div class="detail-item"><span class="d-lbl">Project Title</span><span class="d-val"><strong>${esc(project?.projectTitle || 'Not Registered')}</strong> ${project ? statusBadge(project.approvalStatus) : ''}</span></div>
            <div class="detail-item"><span class="d-lbl">Project Domain &amp; Type</span><span class="d-val">${esc(project?.primaryDomain || project?.domain || 'Not Provided')} ${project?.projectType ? `(${esc(project.projectType)})` : ''}</span></div>
            <div class="detail-item"><span class="d-lbl">Project Team</span><span class="d-val">${activeTeam ? `${esc(activeTeam.teamName)} (<code>${esc(activeTeam.teamCode || activeTeam.teamId)}</code>) — ${activeTeam.memberEmails.length} member(s)` : 'Not in a team yet'}</span></div>
            <div class="detail-item"><span class="d-lbl">Team Status</span><span class="d-val">${activeTeam ? statusBadge(activeTeam.membershipStatus || 'Active') : '<span class="badge neutral">No Active Team</span>'}</span></div>
          </div>
          ${
            latestRev
              ? `<div class="alert info" style="margin-bottom:8px;"><strong>Latest Faculty Guide Remarks (Review #${latestRev.reviewNo} — ${esc(latestRev.status)}):</strong><br>${esc(latestRev.guideRemarks)}</div>`
              : project?.approvalRemarks
                ? `<div class="alert info" style="margin-bottom:8px;"><strong>Proposal Remarks:</strong> ${esc(project.approvalRemarks)}</div>`
                : `<p style="color:var(--muted);margin:0;">No Faculty Guide review remarks recorded yet.</p>`
          }
        </div>
      </div>

      <div class="grid-2">
        <div class="card">
          <div class="card-head"><h3>Upcoming Review Dates</h3></div>
          <div class="table-wrap">
            <table>
              <thead><tr><th>#</th><th>Review Title</th><th>Date</th><th>Deliverable</th></tr></thead>
              <tbody>
                ${
                  upcomingReviews.length
                    ? upcomingReviews
                        .map(
                          (u) => `<tr><td>${u.sequenceNo}</td><td><strong>${esc(u.reviewTitle)}</strong></td><td>${esc(formatDisplayDate(u.reviewDate))}</td><td>${esc(u.deliverable)}</td></tr>`
                        )
                        .join('')
                    : `<tr><td colspan="4">All scheduled review dates have elapsed (${esc(formatDisplayDate(evalDate))}).</td></tr>`
                }
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-head"><h3>Cumulative Progress Graph ${infoTip('Blue line shows scheduled review targets; dashed lines show your self-reported vs guide-verified percentage.')}</h3></div>
          ${buildProgressChartSvg(snap, verifiedPct, reportedPct)}
        </div>
      </div>`;
    return;
  }

  /* ---------- 2. PROJECT DETAILS & 4 OPTIONAL CLASSIFICATIONS ---------- */
  if (tab === 'stu_project') {
    const p = project;
    const isApproved = p?.approvalStatus === 'Approved';
    const isEditMode = (!p || state.studentProjectEditMode) && submissionWindow.isOpen;
    const classificationLocked = isApproved && Boolean(p?.projectType);
    const selectedType: ProjectType | '' = classificationLocked
      ? (p!.projectType as ProjectType)
      : state.selectedProjectTypeDraft !== null
        ? state.selectedProjectTypeDraft
        : p?.projectType || '';

    if (!p && !submissionWindow.isOpen) {
      el.innerHTML = `<div class="card">
        <div class="card-head"><h3>Project Details</h3></div>
        ${submissionWindowBanner}
        <p style="color:var(--muted);margin:0;">No project details were registered before the extended Review 2 deadline (${esc(submissionWindow.cutoffLabelIst)}).</p>
      </div>`;
      return;
    }

    if (!isEditMode && p) {
      el.innerHTML = `<div class="card">
        <div class="card-head">
          <h3>Project Details (${statusBadge(p.approvalStatus)} | ${statusBadge(p.projectStatus)}) ${infoTip('Approved topic fields cannot be altered by students or faculty; only HoD and Admin can modify approved topics.')}</h3>
          ${
            submissionWindow.isOpen
              ? `<button class="btn sm" type="button" data-action="toggle-project-edit">${isApproved ? 'Edit Basic &amp; Execution Details' : 'Edit Project Details'}</button>`
              : `<span class="badge red">Submission Window Closed (${esc(submissionWindow.deadlineDisplay)})</span>`
          }
        </div>
        ${submissionWindowBanner}
        ${isApproved ? `<div class="alert info"><strong>Approved Topic Locked:</strong> Your project topic is Approved. ${p.projectType ? 'Only HoD or Administrator can change the approved project title, domain, or classification.' : 'You may update your Project Area, Project Description, Tech Stack, execution details, or optionally choose a Project Classification.'}</div>` : ''}
        ${p.approvalRemarks ? `<div class="alert warn"><strong>Faculty Guide Remarks:</strong> ${esc(p.approvalRemarks)}</div>` : ''}

        <div style="margin-bottom:14px;">
          <label style="margin-bottom:4px;">Project Classification (Optional) ${classificationLocked ? '(Locked — Approved Topic)' : submissionWindow.isOpen ? '(Optional — click to select or edit)' : '(Closed)'}</label>
          <div class="classification-picker" role="group" aria-label="Project Classification Options">
            ${PROJECT_CLASSIFICATIONS.map((c) => {
              const isSel = selectedType === c.value;
              const pickDisabled = classificationLocked || !submissionWindow.isOpen;
              return `<button type="button" class="classification-card ${isSel ? 'selected' : ''} ${pickDisabled ? 'disabled' : ''}" ${pickDisabled ? 'disabled' : `data-action="pick-project-type" data-project-type="${c.value}"`} aria-pressed="${isSel ? 'true' : 'false'}">
                <span style="font-size:15px;font-weight:700;color:var(--navy);">${isSel ? '&#9679;' : '&#9675;'}</span>
                <span>
                  <span class="cc-title">${esc(c.title)}</span>
                  <span class="cc-sub">${esc(c.subtitle)}</span>
                </span>
              </button>`;
            }).join('')}
          </div>
        </div>

        <div class="detail-grid" style="margin-bottom:14px;">
          <div class="detail-item"><span class="d-lbl">Project ID</span><span class="d-val"><code>${esc(p.projectId)}</code></span></div>
          <div class="detail-item"><span class="d-lbl">Project Title</span><span class="d-val"><strong>${esc(p.projectTitle)}</strong></span></div>
          <div class="detail-item"><span class="d-lbl">Primary Domain</span><span class="d-val">${esc(p.primaryDomain || p.domain)}</span></div>
          <div class="detail-item"><span class="d-lbl">Project Area</span><span class="d-val">${esc(p.projectArea || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Selected Classification</span><span class="d-val"><strong>${esc(formatClassificationDisplayLabel(p.projectType))}</strong></span></div>
          <div class="detail-item"><span class="d-lbl">Technologies / Tech Stack</span><span class="d-val">${esc(p.technologyStack || p.techStack || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Academic Year / Dept</span><span class="d-val">${esc(p.academicYear || snap.settings.academicYear)} | ${esc(p.departmentId)}</span></div>
          <div class="detail-item"><span class="d-lbl">Team ID / GitHub URL</span><span class="d-val"><code>${esc(p.teamId || stu.activeTeamId || 'Not Linked')}</code> | ${renderSafeLink(p.githubUrl)}</span></div>
        </div>
        <div class="detail-item" style="margin-bottom:14px;"><span class="d-lbl">Project Description</span><span class="d-val">${esc(p.description || 'Not Provided')}</span></div>
        <div class="detail-grid" style="margin-bottom:14px;">
          <div class="detail-item"><span class="d-lbl">Project Objectives</span><span class="d-val">${esc(p.objectives || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Problem Statement</span><span class="d-val">${esc(p.problemStatement || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Existing System</span><span class="d-val">${esc(p.existingSystem || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Proposed Solution</span><span class="d-val">${esc(p.proposedSolution || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Scope</span><span class="d-val">${esc(p.scope || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Limitations</span><span class="d-val">${esc(p.limitations || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Methodology</span><span class="d-val">${esc(p.methodology || 'Not Provided')}</span></div>
          <div class="detail-item"><span class="d-lbl">Project Modules</span><span class="d-val">${esc(p.projectModules || 'Not Provided')}</span></div>
        </div>
        ${renderClassificationFieldsView(p)}
      </div>`;
      return;
    }

    const ind = p?.industryDetails || {};
    const inh = p?.inHouseDetails || {};
    const sih = p?.sihDetails || {};
    const res = p?.researchDetails || {};

    el.innerHTML = `<div class="card">
      <div class="card-head">
        <h3>${p ? 'Edit Project Details' : 'Register Project Details'} ${infoTip('Enter the 6 basic project fields to submit. Project Classification and extended academic fields are optional.')}</h3>
        ${p ? `<button class="btn sm secondary" type="button" data-action="cancel-project-edit">Cancel &amp; View</button>` : ''}
      </div>
      ${submissionWindowBanner}
      ${isApproved ? `<div class="alert warn"><strong>Approved Project Topic Lock:</strong> Topic fields (Title, Primary Domain, ${p?.projectType ? 'Classification, ' : ''}Problem Statement, Objectives) are read-only. You can still update Project Area, Project Description, Technologies / Tech Stack, and optional execution details${!p?.projectType ? ' or optionally choose a Project Classification' : ''}.</div>` : ''}
      <form id="studentProposalForm">
        <div class="form-row">
          <div><label>Project ID</label><input type="text" readonly value="${esc(p?.projectId || 'Auto-Generated on Save')}" /></div>
          <div><label>Academic Year</label><input name="academicYear" type="text" maxlength="32" readonly value="${esc(p?.academicYear || snap.settings.academicYear)}" /></div>
          <div><label>Department ID</label><input type="text" readonly value="${esc(p?.departmentId || stu.departmentId)}" /></div>
          <div><label>Linked Team ID</label><input name="teamId" type="text" maxlength="64" readonly value="${esc(p?.teamId || stu.activeTeamId || '')}" placeholder="Link via Project Team tab" /></div>
        </div>

        <div class="form-row">
          <div><label>Project Title * <span style="font-weight:400;color:var(--muted);">(max 240 chars)</span></label><input name="projectTitle" type="text" maxlength="240" required value="${esc(p?.projectTitle || '')}" ${isApproved ? 'readonly' : ''} /></div>
          <div><label>Primary Domain * <span style="font-weight:400;color:var(--muted);">(max 120 chars)</span></label><input name="primaryDomain" type="text" maxlength="120" required placeholder="e.g. AI/ML, Cyber Security, Web Application" value="${esc(p?.primaryDomain || p?.domain || '')}" ${isApproved ? 'readonly' : ''} /></div>
          <div><label>Project Area * <span style="font-weight:400;color:var(--muted);">(max 240 chars)</span></label><input name="projectArea" type="text" maxlength="240" required placeholder="e.g. Healthcare Diagnostics, Campus Automation, FinTech" value="${esc(p?.projectArea || '')}" /></div>
        </div>

        <div class="form-row">
          <div><label>Project Description * <span style="font-weight:400;color:var(--muted);">(max 4000 chars)</span></label><textarea name="description" maxlength="4000" required placeholder="Summarize what the project builds, who it helps, and its core workflow.">${esc(p?.description || '')}</textarea></div>
          <div><label>Project Objectives * <span style="font-weight:400;color:var(--muted);">(max 4000 chars)</span></label><textarea name="objectives" maxlength="4000" required ${isApproved ? 'readonly' : ''} placeholder="List the main measurable objectives of your project.">${esc(p?.objectives || '')}</textarea></div>
        </div>

        <div class="form-row">
          <div><label>Technologies / Tech Stack * <span style="font-weight:400;color:var(--muted);">(max 500 chars)</span></label><input name="technologyStack" type="text" maxlength="500" required placeholder="e.g. TypeScript, React, Firebase, Node.js" value="${esc(p?.technologyStack || p?.techStack || '')}" /></div>
          <div><label>GitHub Repository URL <span style="font-weight:400;color:var(--muted);">(optional)</span></label><input name="githubUrl" type="url" maxlength="500" placeholder="https://github.com/..." value="${esc(p?.githubUrl || '')}" /></div>
        </div>

        <fieldset style="border:none;padding:0;margin:8px 0 12px;">
          <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;margin-bottom:6px;">
            <legend style="font-size:12px;font-weight:700;color:#334e68;padding:0;margin:0;">
              Project Classification (Optional) ${infoTip('Optional. You can submit and update basic project details without selecting any classification, or choose one of the four tracks below to include category details.')}
            </legend>
            ${!classificationLocked ? `<button id="clearClassificationBtn" class="btn sm outline ${selectedType ? '' : 'hidden'}" type="button" data-action="clear-project-type">Clear / None Selected</button>` : ''}
          </div>
          <div class="classification-picker" id="projectClassificationPicker">
            ${PROJECT_CLASSIFICATIONS.map((c) => {
              const isSel = selectedType === c.value;
              return `<label class="classification-card ${isSel ? 'selected' : ''} ${classificationLocked ? 'disabled' : ''}">
                <input type="radio" name="projectType" value="${c.value}" ${isSel ? 'checked' : ''} ${classificationLocked ? 'disabled' : ''} />
                <span>
                  <span class="cc-title">${esc(c.title)}</span>
                  <span class="cc-sub">${esc(c.subtitle)}</span>
                </span>
              </label>`;
            }).join('')}
          </div>
          ${classificationLocked && p?.projectType ? `<input type="hidden" name="projectType" value="${esc(p.projectType)}" />` : ''}
          <div id="classificationEmptyHint" class="helper-text ${selectedType ? 'hidden' : ''}" style="margin-bottom:8px;">
            Optional: You may save and submit basic Project Details without selecting a classification, or pick Industry, In-house, SIH, or Research above if applicable.
          </div>
        </fieldset>

        <!-- CONDITIONAL CLASSIFICATION SUB-FORMS (OPTIONAL) -->
        <div id="class_Industry" class="classification-box ${selectedType === 'Industry' ? '' : 'hidden'}">
          <h4>Industry Project Details (Optional)</h4>
          <div class="form-row">
            <div><label>Industry Name</label><input name="ind_industryName" type="text" value="${esc(ind.industryName || '')}" /></div>
            <div><label>Place</label><input name="ind_place" type="text" value="${esc(ind.place || '')}" /></div>
            <div><label>Industry Website Link</label><input name="ind_industryWebsiteLink" type="url" placeholder="https://company.example.com" value="${esc(ind.industryWebsiteLink || '')}" /></div>
          </div>
          <div class="form-row">
            <div>
              <label>Stipend</label>
              <select name="ind_stipend">
                <option value="">Select...</option>
                <option value="Yes" ${ind.stipend === 'Yes' ? 'selected' : ''}>Yes</option>
                <option value="No" ${ind.stipend === 'No' ? 'selected' : ''}>No</option>
              </select>
            </div>
            <div><label>Contact Number</label><input name="ind_contactNumber" type="tel" value="${esc(ind.contactNumber || '')}" /></div>
            <div><label>Stipend Amount</label><input name="ind_stipendAmount" type="text" placeholder="e.g. INR 10,000 / month" value="${esc(ind.stipendAmount || '')}" /></div>
          </div>
        </div>

        <div id="class_In-House" class="classification-box ${selectedType === 'In-House' ? '' : 'hidden'}">
          <h4>In-house Project Details (Optional)</h4>
          <div class="form-row">
            <div><label>In-house Department Name</label><input name="inh_departmentName" type="text" placeholder="e.g. Department of B.Sc. Computer Science" value="${esc(inh.departmentName || '')}" /></div>
            <div><label>Staff In-charge</label><input name="inh_staffInCharge" type="text" value="${esc(inh.staffInCharge || '')}" /></div>
            <div><label>Staff Sign</label><input name="inh_staffSignDetails" type="text" placeholder="Designation / Verification Note" value="${esc(inh.staffSignDetails || '')}" /></div>
          </div>
        </div>

        <div id="class_SIH" class="classification-box ${selectedType === 'SIH' ? '' : 'hidden'}">
          <h4>SIH Project Details (Optional)</h4>
          <div class="form-row">
            <div><label>Problem Statement ID</label><input name="sih_problemStatementId" type="text" placeholder="e.g. SIH1642" value="${esc(sih.problemStatementId || '')}" /></div>
            <div><label>Organization</label><input name="sih_organization" type="text" value="${esc(sih.organization || '')}" /></div>
            <div><label>Category</label><input name="sih_category" type="text" placeholder="Software / Hardware" value="${esc(sih.category || '')}" /></div>
            <div><label>Theme</label><input name="sih_theme" type="text" placeholder="e.g. Smart Automation" value="${esc(sih.theme || '')}" /></div>
          </div>
        </div>

        <div id="class_Research" class="classification-box ${selectedType === 'Research' ? '' : 'hidden'}">
          <h4>Research Project Details (Optional)</h4>
          <div class="form-row">
            <div><label>Problem Domain</label><input name="res_problemDomain" type="text" value="${esc(res.problemDomain || '')}" /></div>
            <div><label>Journal Name</label><input name="res_journalName" type="text" value="${esc(res.journalName || '')}" /></div>
            <div><label>Link of Base Paper</label><input name="res_basePaperLink" type="url" placeholder="https://ieeexplore.ieee.org/..." value="${esc(res.basePaperLink || '')}" /></div>
            <div><label>Year of Publication</label><input name="res_yearOfPublication" type="text" placeholder="e.g. 2025" value="${esc(res.yearOfPublication || '')}" /></div>
          </div>
        </div>

        <div class="form-row">
          <div><label>Problem Statement <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="problemStatement" maxlength="4000" ${isApproved ? 'readonly' : ''}>${esc(p?.problemStatement || '')}</textarea></div>
          <div><label>Methodology <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="methodology" maxlength="4000">${esc(p?.methodology || '')}</textarea></div>
        </div>
        <div class="form-row">
          <div><label>Existing System <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="existingSystem" maxlength="4000">${esc(p?.existingSystem || '')}</textarea></div>
          <div><label>Proposed Solution <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="proposedSolution" maxlength="4000">${esc(p?.proposedSolution || '')}</textarea></div>
        </div>
        <div class="form-row">
          <div><label>Scope <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="scope" maxlength="4000">${esc(p?.scope || '')}</textarea></div>
          <div><label>Limitations <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="limitations" maxlength="4000">${esc(p?.limitations || '')}</textarea></div>
        </div>
        <div class="form-row">
          <div><label>Project Modules <span style="font-weight:400;color:var(--muted);">(optional)</span></label><textarea name="projectModules" maxlength="4000" placeholder="Module 1: Auth, Module 2: Analytics...">${esc(p?.projectModules || '')}</textarea></div>
        </div>

        <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px;">
          ${!isApproved ? `<button class="btn outline" type="submit" data-submit-mode="Draft" formnovalidate ${!submissionWindow.isOpen ? 'disabled' : ''}>Save Draft</button>` : ''}
          <button class="btn" type="submit" data-submit-mode="Submitted" ${!submissionWindow.isOpen ? 'disabled' : ''}>${isApproved ? 'Save Execution Details' : 'Save &amp; Submit Project Details'}</button>
        </div>
      </form>
    </div>`;
    return;
  }

  /* ---------- 3. PROJECT TEAM MANAGEMENT ---------- */
  if (tab === 'stu_team') {
    const invitationsHtml = pendingInvitations.length
      ? `<div class="card" style="border-left:4px solid var(--amber-fg);">
          <h3>Pending Team Invitations (${pendingInvitations.length})</h3>
          <div class="table-wrap">
            <table>
              <thead><tr><th>Team Name</th><th>Team Code</th><th>Department / Year</th><th>Project</th><th>Size</th><th>Action</th></tr></thead>
              <tbody>
                ${pendingInvitations
                  .map(
                    (inv) => `<tr>
                    <td><strong>${esc(inv.teamName)}</strong></td>
                    <td><code>${esc(inv.teamCode || inv.teamId)}</code></td>
                    <td>${esc(inv.departmentId)} | ${esc(inv.academicYear || snap.settings.academicYear)}</td>
                    <td>${esc(inv.projectTitle || inv.projectId)}</td>
                    <td>${inv.memberEmails.length} / ${inv.maxTeamSize || maxTeamSize}</td>
                    <td style="display:flex;gap:6px;flex-wrap:wrap;">
                      <button class="btn sm" type="button" data-action="accept-team-invite" data-team-id="${esc(inv.teamId)}" ${activeTeam ? 'disabled' : ''}>Accept</button>
                      <button class="btn sm danger" type="button" data-action="reject-team-invite" data-team-id="${esc(inv.teamId)}">Reject</button>
                    </td>
                  </tr>`
                  )
                  .join('')}
              </tbody>
            </table>
          </div>
          ${activeTeam ? `<p class="helper-text">You already belong to an active team and cannot accept another invitation unless you leave your current team.</p>` : ''}
        </div>`
      : '';

    if (activeTeam) {
      const currentSize = activeTeam.memberEmails.length;
      const teamMax = Math.max(2, Number(snap.settings.maxTeamSize || activeTeam.maxTeamSize || 3));
      const isFull = currentSize >= teamMax;
      const leaderRec = (activeTeam.memberDetails || []).find((m) => m.studentId === activeTeam.leaderStudentId);
      const pendingList = (activeTeam.pendingInvites || []).filter((i) => i.status === 'Pending');

      el.innerHTML = `${invitationsHtml}
        <div class="card">
          <div class="card-head">
            <h3>Current Project Team ${statusBadge(activeTeam.membershipStatus || (currentSize >= minTeamSize ? 'Active' : 'Pending Minimum Members'))} ${infoTip(`Configured team policy: minimum ${minTeamSize} members, maximum ${teamMax} members (Admin configurable). Only same-department and same-academic-year students can join.`)}</h3>
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              ${
                state.leaveTeamConfirm
                  ? `<button class="btn sm danger" type="button" data-action="confirm-leave-team" data-team-id="${esc(activeTeam.teamId)}">Confirm Leave Team</button>
                     <button class="btn sm secondary" type="button" data-action="cancel-leave-team">Cancel</button>`
                  : `<button class="btn sm outline" type="button" data-action="ask-leave-team">Leave Team</button>`
              }
            </div>
          </div>

          ${
            currentSize < minTeamSize
              ? `<div class="alert warn"><strong>Pending Minimum Members:</strong> Teams require at least <strong>${minTeamSize}</strong> members to become Active. Share Team Code <code>${esc(activeTeam.teamCode || activeTeam.teamId)}</code> or invite a classmate below.</div>`
              : ''
          }
          ${
            isFull
              ? `<div class="alert info"><strong>Configured Team Limit Reached:</strong> This team has ${currentSize} / ${teamMax} members. No additional members can be added.</div>`
              : ''
          }

          <div class="detail-grid" style="margin-bottom:14px;">
            <div class="detail-item"><span class="d-lbl">Team ID</span><span class="d-val"><code>${esc(activeTeam.teamId)}</code></span></div>
            <div class="detail-item"><span class="d-lbl">Team Join Code</span><span class="d-val"><code>${esc(activeTeam.teamCode || 'N/A')}</code></span></div>
            <div class="detail-item"><span class="d-lbl">Team Name</span><span class="d-val"><strong>${esc(activeTeam.teamName)}</strong></span></div>
            <div class="detail-item"><span class="d-lbl">Team Leader</span><span class="d-val">${esc(leaderRec ? `${leaderRec.studentName} (${leaderRec.registerNo})` : activeTeam.leaderStudentId)}</span></div>
            <div class="detail-item"><span class="d-lbl">Department &amp; Year</span><span class="d-val">${esc(activeTeam.departmentId)} | ${esc(activeTeam.academicYear || snap.settings.academicYear)}</span></div>
            <div class="detail-item"><span class="d-lbl">Linked Project</span><span class="d-val">${esc(project?.projectTitle || activeTeam.projectTitle || activeTeam.projectId)}</span></div>
            <div class="detail-item"><span class="d-lbl">Team Size</span><span class="d-val"><strong>${currentSize} / ${teamMax}</strong> (Min: ${minTeamSize})</span></div>
            <div class="detail-item"><span class="d-lbl">Created Date</span><span class="d-val">${esc(formatDisplayDate(activeTeam.createdAt?.slice(0, 10)))}</span></div>
          </div>

          <h4>Team Members (${currentSize})</h4>
          <div class="table-wrap" style="margin-bottom:14px;">
            <table>
              <thead><tr><th>Name</th><th>Register No</th><th>College Email</th><th>Role</th></tr></thead>
              <tbody>
                ${activeTeam.memberEmails
                  .map((em) => {
                    const md = (activeTeam.memberDetails || []).find((m) => normalizeEmail(m.email) === normalizeEmail(em));
                    const isLeader = md ? md.studentId === activeTeam.leaderStudentId : false;
                    return `<tr>
                      <td>${esc(md?.studentName || em.split('@')[0])}</td>
                      <td><code>${esc(md?.registerNo || '-')}</code></td>
                      <td>${esc(em)}</td>
                      <td>${isLeader ? '<span class="badge green">Team Leader</span>' : '<span class="badge neutral">Member</span>'}</td>
                    </tr>`;
                  })
                  .join('')}
              </tbody>
            </table>
          </div>

          <form id="inviteMemberForm" class="form-row" style="align-items:end;">
            <div>
              <label>Invite Classmate by College Email (Same Dept &amp; Academic Year)</label>
              <input name="inviteEmail" type="email" placeholder="teammate@srcw.ac.in" ${isFull ? 'disabled' : 'required'} />
            </div>
            <div><button class="btn" type="submit" ${isFull ? 'disabled' : ''}>Send Team Invitation</button></div>
          </form>

          ${
            pendingList.length
              ? `<h4 style="margin-top:12px;">Pending Invitations Sent (${pendingList.length})</h4>
                 <div class="table-wrap"><table><thead><tr><th>Email</th><th>Invited By</th><th>Status</th></tr></thead><tbody>
                 ${pendingList.map((i) => `<tr><td>${esc(i.email)}</td><td>${esc(i.invitedBy)}</td><td>${statusBadge(i.status)}</td></tr>`).join('')}
                 </tbody></table></div>`
              : ''
          }
        </div>`;
      return;
    }

    el.innerHTML = `${invitationsHtml}
      <div class="alert info">
        <strong>Team Policy ${infoTip('Team limits are controlled by the portal Administrator. Duplicate active team membership is blocked automatically.')}:</strong>
        Minimum team size is <strong>${minTeamSize}</strong> members and current maximum team size is <strong>${maxTeamSize}</strong> members.
        Only students in <strong>${esc(stu.departmentId)}</strong> (${esc(snap.settings.academicYear)}) may join the same team.
      </div>
      <div class="grid-2">
        <div class="card">
          <h3>Create a New Project Team</h3>
          <form id="studentCreateTeamForm">
            <div class="form-group">
              <label>Team Name *</label>
              <input name="teamName" type="text" maxlength="120" required placeholder="e.g. Innovators CS-A" />
            </div>
            <div class="form-row">
              <div><label>Team Leader</label><input type="text" readonly value="${esc(stu.studentName)} (${esc(stu.registerNo)})" /></div>
              <div><label>Associated Project</label><input name="projectTitle" type="text" maxlength="240" ${project ? 'readonly' : ''} value="${esc(project?.projectTitle || '')}" placeholder="Project title (optional if not registered yet)" /></div>
            </div>
            <div class="form-group">
              <label>Invite Teammate Emails (comma-separated, max ${maxTeamSize - 1})</label>
              <input name="inviteEmailsRaw" type="text" placeholder="member2@srcw.ac.in, member3@srcw.ac.in" />
              <div class="helper-text">A unique Team Code will be generated automatically after creation.</div>
            </div>
            <button class="btn" type="submit">Create Team &amp; Generate Team Code</button>
          </form>
        </div>

        <div class="card">
          <h3>Join an Existing Team via Team Code</h3>
          <form id="studentJoinTeamForm">
            <div class="form-group">
              <label>Enter Team Code *</label>
              <input name="teamCode" type="text" required placeholder="e.g. TEAM-AB12CD" style="text-transform:uppercase;" />
              <div class="helper-text">Ask your Team Leader for their <code>TEAM-XXXXXX</code> code. Department, academic year, and maximum size (${maxTeamSize}) are verified automatically.</div>
            </div>
            <button class="btn teal" type="submit">Join Team</button>
          </form>
        </div>
      </div>`;
    return;
  }

  /* ---------- 4. PROJECT REVIEW MILESTONES (EXACT 10 ITEMS – REFERENCE IMAGE 2) ---------- */
  if (tab === 'stu_milestones') {
    const stuEmailNorm = normalizeEmail(stu.studentEmail);
    const allHistory = [...snap.milestoneSubmissions]
      .filter(
        (s) =>
          s.submissionKind !== 'PROJECT_EVIDENCE' &&
          (s.studentId === stu.studentId || normalizeEmail(s.studentEmail) === stuEmailNorm)
      )
      .sort((a, b) => (b.submittedAt || b.updatedAt || b.submissionDate || '').localeCompare(a.submittedAt || a.updatedAt || a.submissionDate || ''));

    const splitTopic = (title: string): { main: string; sub: string } => {
      const dashParts = title.split(/\s+[\u2013\u2014-]\s+/);
      if (dashParts.length >= 2) {
        return { main: dashParts[0].trim(), sub: dashParts.slice(1).join(' – ').trim() };
      }
      const parenMatch = /^(.*?)\s+(\([^)]+\))$/.exec(title);
      if (parenMatch) {
        return { main: parenMatch[1].trim(), sub: parenMatch[2].trim() };
      }
      return { main: title, sub: '' };
    };

    el.innerHTML = `<div class="alert info">
        <strong>Completed Review Document Submission:</strong> Submit the Google Drive link to your <strong>completed review document</strong> for each milestone after following your Faculty Guide&rsquo;s instructions. General Project Evidence links uploaded in the <em>Evidence Submission</em> tab do <strong>not</strong> mark review milestones as submitted.
      </div>
      <div class="card">
      <div class="card-head">
        <h3>Project Review Milestones &amp; Deliverables ${infoTip('Track all 10 scheduled departmental review dates, required deliverables, submission status, guide decisions, and submit completed review document Drive links.')}</h3>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th style="width:42px;">#</th>
              <th>Deliverable / Topic</th>
              <th style="width:116px;">Due Date</th>
              <th>Required Evidence</th>
              <th style="width:175px;">Review Status</th>
              <th style="width:270px;">Submit Review Document</th>
            </tr>
          </thead>
          <tbody>
            ${milestoneStates
              .map(({ def, eff }) => {
                const { main, sub } = splitTopic(def.milestoneName);
                return `<tr>
                  <td><strong>${def.sequenceNo}</strong></td>
                  <td>
                    <div class="ms-topic-title">${esc(main)}</div>
                    ${sub ? `<div class="ms-topic-sub">${esc(sub)}</div>` : ''}
                  </td>
                  <td style="white-space:nowrap;">${esc(formatDisplayDate(def.dueDate))}</td>
                  <td>${esc(def.requiredEvidence)}</td>
                  <td>
                    ${statusBadge(eff.statusLabel)}
                    ${eff.status === 'Submitted' && eff.submissionDate ? `<div style="font-size:11.5px;color:var(--teal);margin-top:3px;">Submitted: ${esc(formatDisplayDate(eff.submissionDate))}</div>` : ''}
                    ${eff.guideRemarks ? `<div style="font-size:11.5px;color:var(--muted);margin-top:3px;">${esc(eff.guideRemarks)}</div>` : ''}
                  </td>
                  <td>
                    <form class="stu-ms-form ms-inline-form" data-milestone-id="${esc(def.milestoneId)}">
                      <input name="ev" type="url" value="${esc(eff.evidenceUrl)}" placeholder="https://drive.google.com/..." maxlength="500" required />
                      <button class="btn sm outline" type="submit">Submit Doc</button>
                    </form>
                    ${eff.evidenceUrl ? `<div style="margin-top:4px;font-size:11.5px;color:var(--muted);">Saved Review Doc: ${renderEvidenceRef(eff.evidenceUrl, 'Open / View')}</div>` : ''}
                  </td>
                </tr>`;
              })
              .join('')}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <h3>Review Milestone Document Submission History (${allHistory.length})</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Submission ID</th><th>Milestone</th><th>Submitted Date</th><th>Type</th><th>Review Document Link</th><th>Guide Decision</th><th>Remarks</th></tr></thead>
          <tbody>
            ${
              allHistory.length
                ? allHistory
                    .map((h) => {
                      const isLegacyUnclassified =
                        !h.submissionKind &&
                        !['Milestone Deliverable', 'Review Milestone Document', 'Guide Evaluation'].includes(
                          h.evidenceType || ''
                        );
                      return `<tr>
                        <td><code>${esc(h.submissionId)}</code></td>
                        <td><code>${esc(h.milestoneId)}</code></td>
                        <td>${esc(formatDisplayDate(h.submissionDate))}</td>
                        <td>${esc(h.evidenceType || 'Review Milestone Document')}${isLegacyUnclassified ? ' <span class="badge neutral">Legacy pre-separation entry</span>' : ''}</td>
                        <td>${renderEvidenceRef(h.evidenceUrl)}</td>
                        <td>${statusBadge(h.guideDecision)}</td>
                        <td>${esc(h.guideRemarks || '-')}</td>
                      </tr>`;
                    })
                    .join('')
                : `<tr><td colspan="7">No review milestone documents submitted yet.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>`;
    return;
  }

  /* ---------- 5. EVIDENCE SUBMISSION (INDEPENDENT PROJECT EVIDENCE LINKS) ---------- */
  if (tab === 'stu_evidence') {
    const today = new Date().toISOString().slice(0, 10);
    el.innerHTML = `
      <div class="alert info">
        <strong>Independent Project Evidence Note ${infoTip('Project Evidence links store supporting documents, screenshots, and demos. Completed review milestone documents must be submitted separately in Project Review Milestones.')}:</strong>
        Submit supporting <strong>Project Evidence Links</strong> (screenshots, implementation artifacts, demonstrations) here. These appear in the <em>Project Evidence</em> section of your Review Report and do <strong>not</strong> mark any Review Milestone as submitted.
      </div>
      <div class="grid-2">
        <div class="card">
          <h3>Submit Project Evidence Link</h3>
          <form id="studentEvidenceForm">
            <div class="form-row">
              <div>
                <label>Evidence Title / Label</label>
                <input name="evidenceTitle" type="text" placeholder="e.g. Module Screenshots / Demo Folder" maxlength="200" />
              </div>
              <div>
                <label>Evidence Type *</label>
                <select name="projectEvidenceType" required>
                  <option value="Document">Project Document / Artifact</option>
                  <option value="Screenshots / UI">Screenshots / Implementation Proof</option>
                  <option value="Code / Prototype">System Design / Code Repo</option>
                  <option value="Testing Evidence">Testing Report &amp; Bug Fixes</option>
                  <option value="Demo / Walkthrough">Project Demonstration Link</option>
                  <option value="Other">Other Supporting Evidence</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div><label>Submission Date *</label><input name="submissionDate" type="date" value="${today}" required /></div>
              <div>
                <label>Shareable Project Evidence URL *</label>
                <input name="projectEvidenceUrl" type="url" placeholder="https://drive.google.com/file/d/..." maxlength="500" required />
              </div>
            </div>
            <p class="helper-text" style="color:#103b66;font-weight:600;margin-bottom:12px;">
              Enter a shareable http/https link to your supporting project evidence. To submit a completed review document for a review milestone, use the <em>Project Review Milestones</em> tab.
            </p>
            <button class="btn" type="submit">Save Project Evidence Link</button>
          </form>
        </div>

        <div class="card">
          <h3>Canva Presentation &amp; Live Demo Links (Versioned)</h3>
          <form id="studentLinksForm">
            <div class="form-group">
              <label>Canva Presentation URL</label>
              <input name="canvaUrl" type="url" maxlength="500" placeholder="https://www.canva.com/..." value="${esc(presSummary.latestCanvaUrl)}" />
            </div>
            <div class="form-group">
              <label>Live Application Demo URL</label>
              <input name="demoUrl" type="url" maxlength="500" placeholder="https://..." value="${esc(presSummary.latestDemoUrl)}" />
            </div>
            <div class="form-group">
              <label>Demo Video URL</label>
              <input name="videoUrl" type="url" maxlength="500" placeholder="https://..." value="${esc(presSummary.latestVideoUrl)}" />
            </div>
            <p class="helper-text">
              Enter shareable presentation and demo links. Make sure your assigned Faculty Guide has permission to access them.
            </p>
            <button class="btn teal" type="submit">Save Presentation &amp; Demo Links (New Version)</button>
          </form>
        </div>
      </div>

      <div class="card">
        <h3>Submitted Project Evidence History (${presSummary.projectEvidenceItems.length})</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Record ID</th><th>Title / Label</th><th>Evidence Type</th><th>Submitted Date</th><th>Project Evidence Link</th></tr></thead>
            <tbody>
              ${
                presSummary.projectEvidenceItems.length
                  ? presSummary.projectEvidenceItems
                      .map(
                        (e) => `<tr>
                          <td><code>${esc(e.presentationId)}</code></td>
                          <td>${esc(e.evidenceTitle || 'Supporting Project Evidence')}</td>
                          <td>${esc(e.projectEvidenceType || 'Project Evidence')}</td>
                          <td>${esc(formatDisplayDate(e.submissionDate || e.updatedAt || ''))}</td>
                          <td>${renderEvidenceRef(e.projectEvidenceUrl)}</td>
                        </tr>`
                      )
                      .join('')
                  : `<tr><td colspan="5">No supporting project evidence links submitted yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>`;
    return;
  }

  /* ---------- 6. PROGRESS HISTORY ---------- */
  if (tab === 'stu_progress') {
    const nextWeek = (updates[0]?.weekNo ?? 0) + 1;
    const today = new Date().toISOString().slice(0, 10);
    el.innerHTML = `<div class="card">
      <h3>Submit Weekly Progress Update</h3>
      <form id="studentProgressForm">
        <div class="form-row">
          <div><label>Week Number *</label><input name="weekNo" type="number" min="1" max="52" value="${Math.min(52, Math.max(1, nextWeek))}" required /></div>
          <div><label>Reporting Date *</label><input name="reportingDate" type="date" value="${today}" required /></div>
          <div><label>Stage *</label><input name="stage" type="text" maxlength="120" required placeholder="e.g. Development Phase 1" /></div>
          <div><label>Self-Reported Completion (%) *</label><input name="studentReportedPct" type="number" min="0" max="100" step="0.5" value="${reportedPct}" required /></div>
        </div>
        <div class="form-group"><label>Work Completed *</label><textarea name="workCompleted" maxlength="4000" required></textarea></div>
        <div class="form-row">
          <div><label>Challenges</label><input name="challenges" type="text" maxlength="2000" /></div>
          <div><label>Plan for Next Week *</label><input name="nextPlan" type="text" maxlength="2000" required /></div>
        </div>
        <div class="form-row">
          <div><label>GitHub / Commit URL</label><input name="githubUrl" type="url" maxlength="500" value="${esc(project?.githubUrl || '')}" /></div>
          <div><label>Evidence Reference</label><input name="evidenceReference" type="text" maxlength="500" /></div>
        </div>
        <button class="btn" type="submit">Submit Progress Update</button>
      </form>
    </div>
    <div class="card">
      <h3>Progress History (${updates.length})</h3>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Week</th><th>Date</th><th>Stage</th><th>Work Completed</th><th>Reported %</th><th>Guide Verified %</th><th>Next Plan</th></tr></thead>
          <tbody>
            ${
              updates.length
                ? updates
                    .map(
                      (u) => `<tr><td>Week ${u.weekNo}</td><td>${esc(formatDisplayDate(u.reportingDate))}</td><td>${esc(u.stage)}</td><td>${esc(u.workCompleted)}</td><td>${u.studentReportedPct}%</td><td>${u.guideVerifiedPct !== undefined ? `${u.guideVerifiedPct}%` : '-'}</td><td>${esc(u.nextPlan)}</td></tr>`
                    )
                    .join('')
                : `<tr><td colspan="7">No weekly progress submitted yet.</td></tr>`
            }
          </tbody>
        </table>
      </div>
    </div>`;
    return;
  }

  /* ---------- 7. REVIEW REPORT (TWO-PAGE A4 PREVIEW, FETCH, PDF, PRINT) ---------- */
  if (tab === 'stu_report') {
    const nextRevNo = (reviews[0]?.reviewNo ?? 0) + 1;
    const previewReportId = state.lastGeneratedPdf?.reportId || 'PREVIEW-LIVE';
    const previewSnapshot = buildComprehensiveReportSnapshot(
      state.user?.email || stu.studentEmail,
      snap,
      stu,
      nextRevNo,
      previewReportId
    );

    el.innerHTML = `
      <div class="card no-print">
        <div class="card-head">
          <h3>Comprehensive Project Review Report (Two-Page A4) ${infoTip('Use the Fetch buttons to pull live Firestore sections, then Generate Review Report, Download PDF, or Print Report.')}</h3>
        </div>
        ${state.reportFetchStatus ? `<div class="alert ok">${esc(state.reportFetchStatus)}</div>` : ''}
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px;">
          <button class="btn sm outline" type="button" data-action="rpt-fetch-student">Fetch Student Information</button>
          <button class="btn sm outline" type="button" data-action="rpt-fetch-project">Fetch Project Information</button>
          <button class="btn sm outline" type="button" data-action="rpt-fetch-team">Fetch Team Information</button>
          <button class="btn sm outline" type="button" data-action="rpt-fetch-progress">Fetch Progress &amp; Evidence</button>
        </div>
        <div style="display:flex;gap:10px;align-items:end;flex-wrap:wrap;border-top:1px solid var(--border);padding-top:12px;">
          <div style="width:140px;"><label>Review Cycle #</label><input id="stuPdfReviewNo" type="number" min="1" max="20" value="${nextRevNo}" /></div>
          <button class="btn" type="button" data-action="generate-pdf" data-student-id="${esc(stu.studentId)}">Generate Review Report</button>
          <button class="btn teal" type="button" data-action="download-generated-pdf">Download PDF</button>
          <button class="btn secondary" type="button" data-action="print-report">Print Report</button>
        </div>
      </div>

      ${renderA4ReportHtmlPreview(previewSnapshot)}

      <div class="card no-print" style="margin-top:18px;">
        <h3>Saved Review Report Snapshots (${reports.length})</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Report ID</th><th>Review</th><th>File</th><th>Action</th></tr></thead>
            <tbody>
              ${
                reports.length
                  ? reports.map((r) => `<tr><td><code>${esc(r.reportId)}</code></td><td>Review #${r.reviewNo}</td><td>${esc(r.fileName)}</td><td><button class="btn sm teal" type="button" data-action="dl-saved-pdf" data-report-id="${esc(r.reportId)}">Download PDF</button></td></tr>`).join('')
                  : `<tr><td colspan="4">No review PDFs saved yet. Click "Generate Review Report" above.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>

      <div class="card no-print">
        <h3>Guide Review History (${reviews.length})</h3>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Review</th><th>Date</th><th>Status</th><th>Verified %</th><th>Guide Remarks</th></tr></thead>
            <tbody>
              ${
                reviews.length
                  ? reviews.map((r) => `<tr><td>Review #${r.reviewNo}</td><td>${esc(formatDisplayDate(r.reviewDate))}</td><td>${statusBadge(r.status)}</td><td>${r.verifiedPct ?? '-'}%</td><td>${esc(r.guideRemarks)}</td></tr>`).join('')
                  : `<tr><td colspan="5">No formal guide reviews recorded yet.</td></tr>`
              }
            </tbody>
          </table>
        </div>
      </div>`;
  }
}

/* ---------------- Dossier Modal (Admin / HOD / Faculty / Dean Read-Only) ---------------- */

let activeModalStudentId: string | null = null;

function openStudentDossierModal(studentId: string): void {
  const snap = state.snapshot;
  const user = state.user;
  if (!snap || !user) return;
  const stu = snap.students.find((s) => s.studentId === studentId);
  if (!stu) return;

  activeModalStudentId = studentId;
  const stuEmail = normalizeEmail(stu.studentEmail);
  const matchesStu = (sid?: string, email?: string) =>
    (Boolean(sid) && sid === studentId) || (Boolean(email) && normalizeEmail(email) === stuEmail);

  const prj = findProjectForStudent(snap.projects, stu);
  const team =
    snap.teams.find(
      (t) =>
        (Boolean(stu.activeTeamId) && t.teamId === stu.activeTeamId) ||
        (Boolean(prj?.teamId) && t.teamId === prj?.teamId) ||
        (Array.isArray(t.memberEmails) && t.memberEmails.map(normalizeEmail).includes(stuEmail))
    ) || null;
  const updates = snap.progressUpdates
    .filter((u) => matchesStu(u.studentId, u.studentEmail))
    .sort((a, b) => b.weekNo - a.weekNo);
  const reviews = snap.reviews
    .filter((r) => matchesStu(r.studentId, r.studentEmail))
    .sort((a, b) => b.reviewNo - a.reviewNo);
  const presSummary = extractStudentPresentationSummary(snap.presentations, studentId, stu.studentEmail);
  const reports = snap.generatedReports.filter((r) => matchesStu(r.studentId, r.studentEmail));
  const milestones = getDepartmentMilestones(snap.settings);

  const isDean = user.role === 'Dean' || user.role === 'Student';
  const canOverrideApprovedTopic = user.role === 'Administrator' || user.role === 'HOD';
  const isApproved = prj?.approvalStatus === 'Approved';

  document.getElementById('modalTitle')!.textContent = `${stu.registerNo} — ${stu.studentName}`;

  const teamHtml = team
    ? `<div class="alert info">
        <strong>Project Team:</strong> ${esc(team.teamName)} (<code>${esc(team.teamCode || team.teamId)}</code>) |
        ${statusBadge(team.membershipStatus || 'Active')} | Members (${team.memberEmails.length}): ${esc(team.memberEmails.join(', '))}
      </div>`
    : '';

  const proposalCard = prj
    ? `<div class="card">
        <h4>Project Details &amp; Proposal (${statusBadge(prj.approvalStatus)} | ${statusBadge(prj.projectStatus)})</h4>
        <p>
          <strong>${esc(prj.projectTitle)}</strong> (${esc(prj.primaryDomain || prj.domain)}) | <strong>Project Area:</strong> ${esc(prj.projectArea || 'Not Provided')} | <strong>Type:</strong> ${esc(prj.projectType || 'None Selected (Optional)')}<br>
          <strong>Description:</strong> ${esc(prj.description || 'Not Provided')}<br>
          <strong>Objectives:</strong> ${esc(prj.objectives || 'Not Provided')}<br>
          <strong>Problem:</strong> ${esc(prj.problemStatement || 'Not Provided')}<br>
          <strong>Tech Stack:</strong> ${esc(prj.technologyStack || prj.techStack || 'Not Provided')} | <strong>GitHub:</strong> ${renderSafeLink(prj.githubUrl)}
        </p>
        ${renderClassificationFieldsView(prj)}
        ${
          !isDean
            ? `<div class="form-row" style="align-items:end;margin-top:10px;">
                <div><label>Remarks</label><input id="modalPropRemarks" type="text" value="${esc(prj.approvalRemarks || '')}" /></div>
                <div style="display:flex;gap:8px;flex-wrap:wrap;">
                  ${
                    !isApproved || canOverrideApprovedTopic
                      ? `<button class="btn sm" type="button" data-action="decide-proposal" data-decision="Approved">Approve Proposal</button>
                         <button class="btn sm danger" type="button" data-action="decide-proposal" data-decision="Revision Required">Request Revision</button>`
                      : `<span class="badge green">Approved Topic Locked (HoD / Admin Only)</span>`
                  }
                  <button class="btn sm teal" type="button" data-action="generate-pdf" data-student-id="${esc(stu.studentId)}">Generate Review PDF</button>
                </div>
              </div>
              ${
                isApproved && canOverrideApprovedTopic
                  ? `<form id="modalHodTopicOverrideForm" class="form-row" style="align-items:end;margin-top:10px;border-top:1px dashed var(--border);padding-top:10px;">
                      <div><label>HoD/Admin Topic Override — Title *</label><input name="projectTitle" type="text" required value="${esc(prj.projectTitle)}" /></div>
                      <div><label>Primary Domain *</label><input name="primaryDomain" type="text" required value="${esc(prj.primaryDomain || prj.domain)}" /></div>
                      <div>
                        <label>Classification</label>
                        <select name="projectType">
                          <option value="">Keep Current (${esc(prj.projectType || 'None')})</option>
                          ${PROJECT_CLASSIFICATIONS.map((c) => `<option value="${c.value}" ${prj.projectType === c.value ? 'selected' : ''}>${esc(c.title)}</option>`).join('')}
                        </select>
                      </div>
                      <div>
                        <label>Approval Status</label>
                        <select name="approvalStatus">
                          ${(['Approved', 'Revision Required', 'Submitted', 'Draft'] as ApprovalStatus[]).map((st) => `<option value="${st}" ${prj.approvalStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
                        </select>
                      </div>
                      <div><label>Override Remarks</label><input name="approvalRemarks" type="text" value="${esc(prj.approvalRemarks || '')}" /></div>
                      <div><button class="btn sm danger" type="submit">Update Approved Topic</button></div>
                    </form>`
                  : ''
              }
              <form id="modalQuickStatusForm" class="form-row" style="align-items:end;margin-top:10px;border-top:1px solid var(--border);padding-top:10px;">
                <div>
                  <label>Project Status</label>
                  <select name="projectStatus">
                    ${(['Pending', 'In Progress', 'Completed'] as ProjectStatus[]).map((st) => `<option value="${st}" ${prj.projectStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
                  </select>
                </div>
                <div><label>Verified Completion (%)</label><input name="verifiedPct" type="number" min="0" max="100" step="0.5" value="${prj.verifiedPct}" /></div>
                <div>
                  <label>Demo Ready</label>
                  <select name="demoReady">
                    <option value="false" ${!prj.demoReady ? 'selected' : ''}>No</option>
                    <option value="true" ${prj.demoReady ? 'selected' : ''}>Yes</option>
                  </select>
                </div>
                <div><button class="btn sm" type="submit">Update Status</button></div>
              </form>`
            : ''
        }
      </div>`
    : `<div class="card"><h4>No Project Registered</h4><p>This student has not registered project details yet.</p></div>`;

  const reviewFormHtml = !isDean
    ? `<div class="card" style="background:#f8fbff;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h4 style="margin:0;">Record Guide Review &amp; Verification (Review and Remarks)</h4>
          <button class="btn sm teal" type="button" data-action="generate-pdf" data-review-source="modal" data-student-id="${esc(stu.studentId)}">Generate Review PDF</button>
        </div>
        <form id="modalReviewForm">
          <div class="form-row">
            <div><label>Review #</label><input id="modalReviewNo" name="reviewNo" type="number" min="1" value="${(reviews[0]?.reviewNo ?? 0) + 1}" required /></div>
            <div><label>Date</label><input name="reviewDate" type="date" value="${new Date().toISOString().slice(0, 10)}" required /></div>
            <div>
              <label>Review Decision</label>
              <select name="status">
                ${(['Approved', 'Reviewed', 'Revision required', 'Pending', 'Not ready / absent'] as ReviewStatus[]).map((st) => `<option value="${st}">${st}</option>`).join('')}
              </select>
            </div>
            <div>
              <label>Project Status</label>
              <select name="projectStatus">
                ${(['Pending', 'In Progress', 'Completed'] as ProjectStatus[]).map((st) => `<option value="${st}" ${prj?.projectStatus === st ? 'selected' : ''}>${st}</option>`).join('')}
              </select>
            </div>
            <div><label>Verified %</label><input name="verifiedPct" type="number" min="0" max="100" step="0.5" value="${prj?.verifiedPct ?? 0}" required /></div>
          </div>
          <div class="form-group"><label>Guide Remarks *</label><textarea name="guideRemarks" required></textarea></div>
          <div class="form-row">
            <div><label>Corrections / Action Items</label><input name="corrections" type="text" /></div>
            <div><label>Next Review Date</label><input name="nextReviewDate" type="date" /></div>
          </div>
          <div class="form-group"><label style="display:flex;align-items:center;gap:8px;"><input name="demoReadyConfirmed" type="checkbox" style="width:auto;" ${prj?.demoReady ? 'checked' : ''} /> Demo Ready Confirmed</label></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <button class="btn" type="submit">Save Review</button>
            <button class="btn teal" type="button" data-action="generate-pdf" data-review-source="modal" data-student-id="${esc(stu.studentId)}">Generate Review Report PDF</button>
          </div>
        </form>
      </div>`
    : '';

  const msRows = milestones
    .map((m) => {
      const eff = getEffectiveMilestoneState(m.milestoneId, stu.studentId, snap.milestoneSubmissions, snap.studentMilestones, stu.studentEmail);
      return `<tr>
        <td>${m.sequenceNo}. <strong>${esc(m.milestoneName)}</strong><br><small>${esc(formatDisplayDate(m.dueDate))}</small></td>
        <td>${eff.evidenceUrl ? renderEvidenceRef(eff.evidenceUrl) : '-'}</td>
        <td>${statusBadge(eff.statusLabel)}</td>
        <td>${
          !isDean
            ? `<button class="btn sm" type="button" data-action="decide-milestone" data-milestone-id="${esc(m.milestoneId)}" data-decision="Approved">Approve</button>
               <button class="btn sm danger" type="button" data-action="decide-milestone" data-milestone-id="${esc(m.milestoneId)}" data-decision="Revision Required">Revision</button>`
            : '-'
        }</td>
      </tr>`;
    })
    .join('');

  document.getElementById('modalBody')!.innerHTML = `
    <div class="alert info">
      <strong>Email:</strong> ${esc(stu.email)} | <strong>Guide:</strong> ${esc(stu.facultyEmail || 'Unassigned')} |
      <strong>Canva:</strong> ${renderSafeLink(presSummary.latestCanvaUrl, 'Open Canva')} |
      <strong>Demo:</strong> ${renderSafeLink(presSummary.latestDemoUrl, 'Open Demo')}
    </div>
    ${teamHtml}
    ${proposalCard}
    ${reviewFormHtml}
    <div class="card">
      <h4>Review Milestones (${milestones.length} Scheduled Reviews — Completed Review Documents Only)</h4>
      <div class="table-wrap"><table><thead><tr><th>Milestone</th><th>Review Doc Link</th><th>Status</th><th>Decision</th></tr></thead><tbody>${msRows}</tbody></table></div>
    </div>
    <div class="card">
      <h4>Supporting Project Evidence Links (${presSummary.projectEvidenceItems.length})</h4>
      ${
        presSummary.projectEvidenceItems.length
          ? `<div class="table-wrap"><table><thead><tr><th>Title / Label</th><th>Type</th><th>Date</th><th>Link</th></tr></thead><tbody>${presSummary.projectEvidenceItems
              .map(
                (e) => `<tr><td>${esc(e.evidenceTitle || 'Supporting Project Evidence')}</td><td>${esc(e.projectEvidenceType || 'Project Evidence')}</td><td>${esc(formatDisplayDate(e.submissionDate || e.updatedAt || ''))}</td><td>${renderEvidenceRef(e.projectEvidenceUrl)}</td></tr>`
              )
              .join('')}</tbody></table></div>`
          : `<p style="color:var(--muted);margin:0;">No supporting project evidence links submitted yet.</p>`
      }
    </div>
    <div class="card">
      <h4>Weekly Progress (${updates.length}) &amp; Generated PDFs (${reports.length})</h4>
      ${
        updates.length
          ? `<div class="table-wrap"><table><thead><tr><th>Week</th><th>Date</th><th>Stage</th><th>Work</th><th>Reported %</th></tr></thead><tbody>${updates.map((u) => `<tr><td>Week ${u.weekNo}</td><td>${esc(formatDisplayDate(u.reportingDate))}</td><td>${esc(u.stage)}</td><td>${esc(u.workCompleted)}</td><td>${u.studentReportedPct}%</td></tr>`).join('')}</tbody></table></div>`
          : `<p style="color:var(--muted);">No weekly progress submitted yet.</p>`
      }
      ${
        reports.length
          ? `<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">${reports.map((r) => `<button class="btn sm teal" type="button" data-action="dl-saved-pdf" data-report-id="${esc(r.reportId)}">PDF: ${esc(r.fileName)}</button>`).join('')}</div>`
          : ''
      }
    </div>`;

  document.getElementById('dossierModal')?.classList.remove('hidden');
}

function closeDossierModal(): void {
  activeModalStudentId = null;
  document.getElementById('dossierModal')?.classList.add('hidden');
}

/* ---------------- Event Delegation ---------------- */

function exportFilteredCsv(): void {
  const snap = state.snapshot;
  if (!snap) return;
  const { sorted: rows } = getFilteredSortedRows(snap);
  const headers = ['Register_No', 'Student_Name', 'Email', 'Class', 'Guide', 'Project_Title', 'Project_Type', 'Project_Status', 'Proposal_Status', 'Verified_Pct', 'Target_Pct', 'Tracking_Status'];
  const escCsv = (v: unknown) => {
    const s = String(v ?? '');
    return s.includes(',') || s.includes('"') || s.includes('\n') ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const lines = [headers.map(escCsv).join(',')];
  for (const r of rows) {
    lines.push([r.student.registerNo, r.student.studentName, r.student.email, r.className, r.guideName, r.projectTitle, r.projectType, r.projectStatus, r.approvalStatus, r.verifiedPct, r.targetPct, r.trackingStatus].map(escCsv).join(','));
  }
  triggerBlobDownload('srcw_project_progress_export.csv', new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/csv;charset=utf-8' }));
}

document.addEventListener('click', async (ev) => {
  const tipBtn = (ev.target as HTMLElement | null)?.closest('[data-action="toggle-tip"]') as HTMLElement | null;
  if (tipBtn) {
    const wrap = tipBtn.closest('.info-tip-wrap');
    document.querySelectorAll('.info-tip-wrap.open').forEach((el) => {
      if (el !== wrap) el.classList.remove('open');
    });
    wrap?.classList.toggle('open');
    return;
  }
  if (!(ev.target as HTMLElement | null)?.closest('.info-tip-wrap')) {
    document.querySelectorAll('.info-tip-wrap.open').forEach((el) => el.classList.remove('open'));
  }

  const target = (ev.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
  if (!target) return;
  const action = target.getAttribute('data-action');

  try {
    if (action === 'retry-load') {
      await loadPortalData();
    } else if (action === 'open-welcome') {
      openWelcomeModal(true);
    } else if (action === 'dismiss-welcome') {
      closeWelcomeModal();
    } else if (action === 'switch-tab') {
      state.activeTab = target.getAttribute('data-tab') || '';
      state.studentProjectEditMode = false;
      state.selectedProjectTypeDraft = null;
      state.leaveTeamConfirm = false;
      renderApp();
    } else if (action === 'toggle-project-edit') {
      state.selectedProjectTypeDraft = null;
      state.studentProjectEditMode = true;
      renderApp();
    } else if (action === 'cancel-project-edit') {
      state.selectedProjectTypeDraft = null;
      state.studentProjectEditMode = false;
      renderApp();
    } else if (action === 'clear-project-type') {
      state.selectedProjectTypeDraft = '';
      document.querySelectorAll('#projectClassificationPicker .classification-card').forEach((card) => {
        const radio = card.querySelector<HTMLInputElement>('input[name="projectType"]');
        if (radio) radio.checked = false;
        card.classList.remove('selected');
      });
      document.getElementById('classificationEmptyHint')?.classList.remove('hidden');
      document.getElementById('clearClassificationBtn')?.classList.add('hidden');
      (['Industry', 'In-House', 'SIH', 'Research'] as ProjectType[]).forEach((t) => {
        document.getElementById(`class_${t}`)?.classList.add('hidden');
      });
    } else if (action === 'pick-project-type' && state.snapshot) {
      const picked = target.getAttribute('data-project-type') as ProjectType | null;
      const stu = state.snapshot.students[0];
      const prj = stu ? findProjectForStudent(state.snapshot.projects, stu) : null;
      if (!picked) return;
      if (prj?.approvalStatus === 'Approved' && prj.projectType) {
        showToast('Approved topic classification is locked. Only HoD or Admin can change it.', 'err');
        return;
      }
      if (!getFirstProjectSubmissionWindowState(state.snapshot.settings).isOpen) {
        showToast('First-project submission window is closed.', 'err');
        return;
      }
      state.selectedProjectTypeDraft = picked;
      state.studentProjectEditMode = true;
      renderApp();
    } else if (action === 'ask-leave-team') {
      state.leaveTeamConfirm = true;
      renderApp();
    } else if (action === 'cancel-leave-team') {
      state.leaveTeamConfirm = false;
      renderApp();
    } else if (action === 'confirm-leave-team' && state.user && state.snapshot) {
      const stu = state.snapshot.students[0];
      const teamId = target.getAttribute('data-team-id');
      if (!stu || !teamId) return;
      await leaveStudentTeam(state.user, stu, teamId);
      state.leaveTeamConfirm = false;
      showToast('Left project team.');
      await loadPortalData();
    } else if (action === 'accept-team-invite' && state.user && state.snapshot) {
      const stu = state.snapshot.students[0];
      const teamId = target.getAttribute('data-team-id');
      const team = state.snapshot.teams.find((t) => t.teamId === teamId);
      if (!stu || !team) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      await respondToTeamInvitation(state.user, stu, prj, state.snapshot.settings, team, true);
      showToast(`Joined team '${team.teamName}'.`);
      await loadPortalData();
    } else if (action === 'reject-team-invite' && state.user && state.snapshot) {
      const stu = state.snapshot.students[0];
      const teamId = target.getAttribute('data-team-id');
      const team = state.snapshot.teams.find((t) => t.teamId === teamId);
      if (!stu || !team) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      await respondToTeamInvitation(state.user, stu, prj, state.snapshot.settings, team, false);
      showToast('Team invitation rejected.');
      await loadPortalData();
    } else if (action === 'rpt-fetch-student' && state.snapshot && state.user) {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const latestStu = await fetchStudentReportProfile(stu.studentEmail, state.user, stu.studentId);
      if (latestStu) {
        state.snapshot.students = [latestStu];
      }
      state.lastGeneratedPdf = null;
      state.reportFetchStatus = `Fetched live student profile for ${latestStu?.registerNo || stu.registerNo}.`;
      showToast('Student information refreshed from Firestore.');
      renderApp();
    } else if (action === 'rpt-fetch-project' && state.snapshot && state.user) {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const existingPrj = findProjectForStudent(state.snapshot.projects, stu);
      const latestPrj = await fetchStudentReportProject(
        stu.studentEmail,
        state.user,
        stu.studentId,
        existingPrj?.projectId
      );
      if (latestPrj) {
        state.snapshot.projects = [latestPrj];
      }
      state.lastGeneratedPdf = null;
      state.reportFetchStatus = latestPrj
        ? `Fetched live project record: ${latestPrj.projectTitle} (${latestPrj.projectType || 'General'}).`
        : 'No project record registered in Firestore yet.';
      showToast('Project information refreshed.');
      renderApp();
    } else if (action === 'rpt-fetch-team' && state.snapshot && state.user) {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const existingPrj = findProjectForStudent(state.snapshot.projects, stu);
      const teams = await fetchStudentReportTeam(
        stu.studentEmail,
        state.user,
        stu.activeTeamId,
        existingPrj?.teamId
      );
      state.snapshot.teams = teams;
      state.lastGeneratedPdf = null;
      state.reportFetchStatus = teams.length
        ? `Fetched live team record: ${teams[0].teamName} (${teams[0].memberEmails.length} member(s)).`
        : 'Student is not currently in an active project team.';
      showToast('Team information refreshed.');
      renderApp();
    } else if (action === 'rpt-fetch-progress' && state.snapshot && state.user) {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const res = await fetchStudentReportProgressAndEvidence(stu.studentEmail, state.user, stu.studentId);
      state.snapshot.progressUpdates = res.progressUpdates;
      state.snapshot.reviews = res.reviews;
      state.snapshot.milestoneSubmissions = res.milestoneSubmissions;
      state.snapshot.studentMilestones = res.studentMilestones;
      state.snapshot.presentations = res.presentations;
      state.lastGeneratedPdf = null;
      state.reportFetchStatus = `Fetched ${res.progressUpdates.length} weekly update(s), ${res.milestoneSubmissions.length} milestone submission(s), and ${res.reviews.length} review(s).`;
      showToast('Progress & evidence refreshed.');
      renderApp();
    } else if (action === 'print-report') {
      window.print();
    } else if (action === 'download-generated-pdf' && state.user && state.snapshot) {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const revInput = document.getElementById('stuPdfReviewNo') as HTMLInputElement | null;
      const revNo = revInput ? Number(revInput.value) || 1 : 1;
      const res = await renderLiveReviewReportPdf(state.user, state.snapshot, stu, revNo);
      state.snapshot = res.refreshedSnapshot;
      state.lastGeneratedPdf = { reportId: res.reportId, fileName: res.fileName, pdfBlob: res.pdfBlob };
      triggerBlobDownload(res.fileName, res.pdfBlob);
      showToast(`Downloaded live Review Report (${res.fileName}).`);
      renderApp();
    } else if (action === 'apply-filters') {
      state.filters.q = (document.getElementById('fltSearch') as HTMLInputElement | null)?.value || '';
      state.filters.classId = (document.getElementById('fltClass') as HTMLSelectElement | null)?.value || '';
      state.filters.facultyId = (document.getElementById('fltFaculty') as HTMLSelectElement | null)?.value || '';
      state.filters.projectStatus = (document.getElementById('fltProjStatus') as HTMLSelectElement | null)?.value || '';
      state.filters.trackingStatus = (document.getElementById('fltTrack') as HTMLSelectElement | null)?.value || '';
      state.page = 1;
      renderApp();
    } else if (action === 'reset-filters') {
      state.filters = { q: '', classId: '', facultyId: '', projectStatus: '', approvalStatus: '', trackingStatus: '' };
      state.page = 1;
      renderApp();
    } else if (action === 'sort-col') {
      const col = target.getAttribute('data-sort') as SortState['key'];
      if (state.sort.key === col) {
        state.sort.dir = state.sort.dir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sort = { key: col, dir: 'asc' };
      }
      renderApp();
    } else if (action === 'page-prev') {
      state.page = Math.max(1, state.page - 1);
      renderApp();
    } else if (action === 'page-next') {
      state.page += 1;
      renderApp();
    } else if (action === 'export-filtered-csv') {
      exportFilteredCsv();
    } else if (action === 'open-dossier') {
      const sid = target.getAttribute('data-student-id');
      if (sid) openStudentDossierModal(sid);
    } else if (action === 'dl-template') {
      const t = target.getAttribute('data-type') as ImportEntityType;
      const f = target.getAttribute('data-format') as 'csv' | 'xlsx';
      await downloadAuthenticatedTemplate(t, f);
    } else if (action === 'bulk-filter') {
      state.bulkImport.rowFilter = (target.getAttribute('data-filter') as 'ALL' | 'VALID' | 'ISSUES') || 'ALL';
      renderApp();
    } else if (action === 'dl-err-csv' && state.bulkImport.preview) {
      const csv = buildErrorReportCsv(state.bulkImport.preview);
      triggerBlobDownload(`import_errors_${state.bulkImport.preview.importType}.csv`, new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    } else if (action === 'dl-err-xlsx' && state.bulkImport.preview) {
      const blob = await buildErrorReportXlsx(state.bulkImport.preview);
      triggerBlobDownload(`import_errors_${state.bulkImport.preview.importType}.xlsx`, blob);
    } else if (action === 'confirm-bulk-import' && state.bulkImport.preview && state.user) {
      state.bulkImport.busy = true;
      renderApp();
      try {
        const res = await executeBulkImport(state.user, state.bulkImport.preview);
        state.bulkImport.summary = res;
        state.bulkImport.preview = null;
        showToast(`Imported ${res.insertedCount} ${res.importType} record(s).`);
        await loadPortalData();
      } finally {
        state.bulkImport.busy = false;
        renderApp();
      }
    } else if (action === 'decide-proposal' && activeModalStudentId && state.user && state.snapshot) {
      const stu = state.snapshot.students.find((s) => s.studentId === activeModalStudentId);
      const prj = stu ? findProjectForStudent(state.snapshot.projects, stu) : null;
      if (!prj) return;
      const decision = target.getAttribute('data-decision') as 'Approved' | 'Revision Required';
      const remarks = (document.getElementById('modalPropRemarks') as HTMLInputElement | null)?.value || decision;
      await decideProposal(state.user, prj, decision, remarks);
      showToast(`Proposal marked ${decision}.`);
      await loadPortalData();
      openStudentDossierModal(activeModalStudentId);
    } else if (action === 'decide-milestone' && activeModalStudentId && state.user && state.snapshot) {
      const stu = state.snapshot.students.find((s) => s.studentId === activeModalStudentId);
      const mid = target.getAttribute('data-milestone-id');
      const decision = target.getAttribute('data-decision') as 'Approved' | 'Revision Required';
      if (!stu || !mid) return;
      const eff = getEffectiveMilestoneState(mid, stu.studentId, state.snapshot.milestoneSubmissions, state.snapshot.studentMilestones, stu.studentEmail);
      const legacySm = state.snapshot.studentMilestones.find((sm) => sm.studentId === stu.studentId && sm.milestoneId === mid);
      await decideMilestoneSubmission(state.user, stu, mid, decision, decision, eff.latestSubmission, legacySm);
      showToast(`Milestone ${mid} -> ${decision}`);
      await loadPortalData();
      openStudentDossierModal(activeModalStudentId);
    } else if (action === 'generate-pdf' && state.user && state.snapshot) {
      const sid = target.getAttribute('data-student-id') || activeModalStudentId;
      const stu = state.snapshot.students.find((s) => s.studentId === sid);
      if (!stu) return;
      const modalRevInput = document.getElementById('modalReviewNo') as HTMLInputElement | null;
      const stuRevInput = document.getElementById('stuPdfReviewNo') as HTMLInputElement | null;
      const stuReviews = state.snapshot.reviews
        .filter((r) => r.studentId === stu.studentId || normalizeEmail(r.studentEmail) === normalizeEmail(stu.studentEmail))
        .sort((a, b) => b.reviewNo - a.reviewNo);
      const rawModalRev = modalRevInput ? Number(modalRevInput.value) : NaN;
      const revNo =
        target.getAttribute('data-review-source') === 'modal' || activeModalStudentId
          ? Number.isFinite(rawModalRev) && rawModalRev >= 1
            ? rawModalRev
            : stuReviews[0]?.reviewNo || 1
          : stuRevInput
            ? Number(stuRevInput.value) || 1
            : stuReviews[0]?.reviewNo || 1;
      state.lastGeneratedPdf = null;
      const res = await generateAndSaveReviewReport(state.user, state.snapshot, stu, revNo);
      state.snapshot = res.refreshedSnapshot;
      state.lastGeneratedPdf = { reportId: res.reportId, fileName: res.fileName, pdfBlob: res.pdfBlob };
      state.reportFetchStatus = `Generated & saved Review Report ${res.reportId} (${res.fileName}).`;
      triggerBlobDownload(res.fileName, res.pdfBlob);
      showToast(`Generated ${res.fileName}`);
      await loadPortalData();
      if (activeModalStudentId) {
        openStudentDossierModal(activeModalStudentId);
      }
    } else if (action === 'dl-saved-pdf' && state.snapshot) {
      const rptId = target.getAttribute('data-report-id');
      const rpt = state.snapshot.generatedReports.find((r) => r.reportId === rptId);
      if (!rpt) return;
      const blob = await fetchReviewReportPdf(rpt);
      triggerBlobDownload(rpt.fileName, blob);
    } else if (action === 'hod-inspect-report' && state.user && state.snapshot) {
      state.snapshot = await fetchPortalData(state.user);
      if (state.snapshot?.user) {
        state.user = state.snapshot.user;
        setActiveAuditActor(state.user);
      }
      state.lastGeneratedDeptPdf = null;
      state.deptReportSnapshot = buildDepartmentProgressReportSnapshot(state.user, state.snapshot, 'PREVIEW-LIVE');
      state.deptReportStatus = `Inspected live department progress data for ${state.user.departmentId}.`;
      showToast('Department report preview refreshed from live Firestore data.');
      renderApp();
    } else if (action === 'generate-dept-pdf' && state.user && state.snapshot) {
      const res = await generateAndSaveDepartmentReport(state.user, state.snapshot);
      state.snapshot = res.refreshedSnapshot;
      if (state.snapshot?.user) {
        state.user = state.snapshot.user;
        setActiveAuditActor(state.user);
      }
      state.lastGeneratedDeptPdf = {
        reportId: res.reportId,
        fileName: res.fileName,
        pdfBlob: res.pdfBlob,
        snapshot: res.reportSnapshot,
      };
      state.deptReportSnapshot = res.reportSnapshot;
      state.deptReportStatus = `Generated & saved Department Progress Report ${res.reportId} (${res.fileName}).`;
      triggerBlobDownload(res.fileName, res.pdfBlob);
      showToast(`Generated ${res.fileName}`);
      renderApp();
    } else if (action === 'dl-dept-pdf' && state.user && state.snapshot) {
      const activeHeader =
        state.deptReportSnapshot && typeof state.deptReportSnapshot.header === 'object'
          ? (state.deptReportSnapshot.header as Record<string, unknown>)
          : null;
      const activeReportId = String(activeHeader?.report_id || '');
      if (activeReportId.startsWith('DRPT-') && !activeReportId.startsWith('DRPT-LIVE-')) {
        const savedRpt = state.snapshot.departmentReports.find((r) => r.reportId === activeReportId);
        if (savedRpt) {
          const blob = await fetchDepartmentReportPdf(savedRpt);
          triggerBlobDownload(savedRpt.fileName, blob);
          return;
        }
      }
      const res = await renderLiveDepartmentReportPdf(state.user);
      state.snapshot = res.refreshedSnapshot;
      if (state.snapshot?.user) {
        state.user = state.snapshot.user;
        setActiveAuditActor(state.user);
      }
      state.lastGeneratedDeptPdf = {
        reportId: res.reportId,
        fileName: res.fileName,
        pdfBlob: res.pdfBlob,
        snapshot: res.reportSnapshot,
      };
      state.deptReportSnapshot = res.reportSnapshot;
      state.deptReportStatus = `Downloaded live Department Progress Report (${res.fileName}).`;
      triggerBlobDownload(res.fileName, res.pdfBlob);
      showToast(`Downloaded ${res.fileName}`);
      renderApp();
    } else if (action === 'view-saved-dept-report' && state.snapshot) {
      const rptId = target.getAttribute('data-report-id');
      const rpt = state.snapshot.departmentReports.find((r) => r.reportId === rptId);
      if (!rpt) return;
      state.deptReportSnapshot = rpt.snapshot;
      state.deptReportStatus = `Viewing saved Department Progress Report ${rpt.reportId} (${rpt.fileName}).`;
      renderApp();
    } else if (action === 'dl-saved-dept-pdf' && state.snapshot) {
      const rptId = target.getAttribute('data-report-id');
      const rpt = state.snapshot.departmentReports.find((r) => r.reportId === rptId);
      if (!rpt) return;
      const blob = await fetchDepartmentReportPdf(rpt);
      triggerBlobDownload(rpt.fileName, blob);
    } else if (action === 'apply-audit-filters') {
      state.auditFilters.q = (document.getElementById('auditSearchInput') as HTMLInputElement | null)?.value || '';
      state.auditFilters.action = (document.getElementById('auditActionFilter') as HTMLSelectElement | null)?.value || '';
      state.auditFilters.entityType = (document.getElementById('auditEntityFilter') as HTMLSelectElement | null)?.value || '';
      renderApp();
    } else if (action === 'reset-audit-filters') {
      state.auditFilters = { q: '', action: '', entityType: '' };
      renderApp();
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : 'Action failed.', 'err');
  }
});

document.addEventListener('change', (ev) => {
  const target = ev.target as HTMLElement | null;
  if (!target) return;
  if (target.id === 'pageSizeSel') {
    state.pageSize = Number((target as HTMLSelectElement).value) || 10;
    state.page = 1;
    renderApp();
  } else if (target.id === 'bulkImportType') {
    state.bulkImport.importType = (target as HTMLSelectElement).value as ImportEntityType;
    state.bulkImport.preview = null;
    state.bulkImport.summary = null;
    renderApp();
  } else if (target instanceof HTMLInputElement && target.name === 'projectType') {
    const val = target.value as ProjectType | '';
    state.selectedProjectTypeDraft = val;
    document.querySelectorAll('#projectClassificationPicker .classification-card').forEach((card) => {
      const radio = card.querySelector<HTMLInputElement>('input[name="projectType"]');
      card.classList.toggle('selected', Boolean(radio && radio.value === val));
    });
    const hint = document.getElementById('classificationEmptyHint');
    if (hint) hint.classList.toggle('hidden', Boolean(val));
    const clearBtn = document.getElementById('clearClassificationBtn');
    if (clearBtn) clearBtn.classList.toggle('hidden', !val);
    (['Industry', 'In-House', 'SIH', 'Research'] as ProjectType[]).forEach((t) => {
      const box = document.getElementById(`class_${t}`);
      if (box) {
        box.classList.toggle('hidden', val !== t);
      }
    });
  }
});

document.addEventListener('submit', async (ev) => {
  const form = ev.target as HTMLFormElement | null;
  if (!form) return;
  ev.preventDefault();
  const submitter = (ev as SubmitEvent).submitter as HTMLButtonElement | null;

  try {
    if (form.id === 'bulkUploadForm' && state.snapshot) {
      const fileInput = document.getElementById('bulkFileInput') as HTMLInputElement | null;
      const file = fileInput?.files?.[0];
      if (!file) throw new Error('Please choose a CSV or Excel (.xlsx) file.');
      const importType = ((document.getElementById('bulkImportType') as HTMLSelectElement | null)?.value || 'students') as ImportEntityType;
      state.bulkImport.busy = true;
      state.bulkImport.summary = null;
      renderApp();
      const defaultHod = (document.getElementById('bulkHodEmail') as HTMLInputElement | null)?.value || '';
      const defaultDept = (document.getElementById('bulkDepartmentId') as HTMLInputElement | null)?.value || '';
      try {
        const buf = await file.arrayBuffer();
        const parsed = await parseSpreadsheetBuffer(file.name, buf);
        const preview = validateImportRows(
          importType,
          file.name,
          parsed.headers,
          parsed.rows,
          {
            students: state.snapshot.students,
            faculty: state.snapshot.faculty,
            projects: state.snapshot.projects,
          },
          defaultHod,
          defaultDept
        );
        state.bulkImport.importType = importType;
        state.bulkImport.preview = preview;
        state.bulkImport.rowFilter = 'ALL';
        showToast(`Validated ${preview.totalRows} row(s): ${preview.validCount} valid, ${preview.invalidCount} invalid, ${preview.duplicateCount} duplicate.`);
      } finally {
        state.bulkImport.busy = false;
        renderApp();
      }
      return;
    }

    if (!state.user || !state.snapshot) return;
    const fd = new FormData(form);
    const val = (k: string) => String(fd.get(k) || '').trim();

    if (form.id === 'addStudentForm') {
      const regNo = val('registerNo');
      const email = normalizeEmail(val('email'));
      const sidInput = val('studentId');
      if (state.snapshot.students.some((s) => s.registerNo.toUpperCase() === regNo.toUpperCase())) {
        throw new Error(`Duplicate Register No '${regNo}' already exists. Existing records are never overwritten.`);
      }
      if (state.snapshot.students.some((s) => normalizeEmail(s.email) === email)) {
        throw new Error(`Duplicate student email '${email}' already exists.`);
      }
      if (sidInput && state.snapshot.students.some((s) => s.studentId.toUpperCase() === sidInput.toUpperCase())) {
        throw new Error(`Duplicate Student ID '${sidInput}' already exists.`);
      }
      const fid = val('facultyId');
      const fac = fid ? state.snapshot.faculty.find((f) => f.facultyId === fid) : undefined;
      await createOrUpdateStudent(
        state.user,
        {
          studentId: sidInput || undefined,
          registerNo: regNo,
          studentName: val('studentName'),
          email,
          programme: val('programme'),
          year: val('year'),
          section: val('section'),
          departmentId: val('departmentId'),
          classId: val('classId') || undefined,
          facultyId: fac?.facultyId,
          facultyEmail: fac?.email,
          hodEmail: val('hodEmail') || undefined,
          activeStatus: (val('activeStatus') as ActiveStatus) || 'ACTIVE',
        },
        true
      );
      showToast('Student added successfully.');
      await loadPortalData();
    } else if (form.id === 'addFacultyForm') {
      const email = normalizeEmail(val('email'));
      if (state.snapshot.faculty.some((f) => normalizeEmail(f.email) === email)) {
        throw new Error(`Duplicate faculty email '${email}' already exists.`);
      }
      await createOrUpdateFaculty(
        state.user,
        {
          facultyName: val('facultyName'),
          email,
          designation: val('designation'),
          departmentId: val('departmentId'),
          hodEmail: val('hodEmail') || undefined,
          activeStatus: 'ACTIVE',
        },
        true
      );
      showToast('Faculty added successfully.');
      await loadPortalData();
    } else if (form.id === 'addProjectForm') {
      const stu = state.snapshot.students.find((s) => s.studentId === val('studentId'));
      if (!stu) throw new Error('Select a valid student.');
      if (state.snapshot.projects.some((p) => p.studentId === stu.studentId)) {
        throw new Error('This student already has a registered project.');
      }
      const pStatus = (val('projectStatus') as ProjectStatus) || 'Pending';
      await adminCreateProject(state.user, stu, {
        projectTitle: val('projectTitle'),
        domain: val('domain'),
        techStack: val('techStack'),
        approvalStatus: (pStatus === 'Pending' ? 'Submitted' : 'Approved') as ApprovalStatus,
        projectStatus: pStatus,
        verifiedPct: pStatus === 'Completed' ? 100 : pStatus === 'In Progress' ? 25 : 0,
      });
      showToast('Project registered for student.');
      await loadPortalData();
    } else if (form.id === 'addClassForm') {
      if (state.user.role === 'HOD') {
        throw new Error('Class & Section upload is disabled in the HoD Portal.');
      }
      const fid = val('facultyId');
      const fac = fid ? state.snapshot.faculty.find((f) => f.facultyId === fid) : undefined;
      await createOrUpdateClass(
        state.user,
        {
          className: val('className'),
          departmentId: val('departmentId'),
          section: val('section'),
          facultyId: fac?.facultyId,
          facultyEmail: fac?.email,
          hodEmail: val('hodEmail') || undefined,
        },
        true
      );
      showToast('Class created successfully.');
      await loadPortalData();
    } else if (form.id === 'assignGuideForm') {
      const stu = state.snapshot.students.find((s) => s.studentId === val('studentId'));
      const fac = state.snapshot.faculty.find((f) => f.facultyId === val('facultyId'));
      if (!stu || !fac) throw new Error('Select both student and faculty.');
      const prj = findProjectForStudent(state.snapshot.projects, stu) || undefined;
      await assignGuideToStudent(state.user, stu, fac, prj);
      showToast('Guide assigned.');
      await loadPortalData();
    } else if (form.id === 'addTeamForm') {
      if (state.user.role === 'HOD') {
        throw new Error('Project Teams upload is disabled in the HoD Portal.');
      }
      const prj = state.snapshot.projects.find((p) => p.projectId === val('projectId'));
      if (!prj) throw new Error('Select a project.');
      const emails = val('memberEmails').split(',').map((e) => e.trim()).filter(Boolean);
      await createOrUpdateTeam(
        state.user,
        {
          projectId: prj.projectId,
          projectTitle: prj.projectTitle,
          teamName: val('teamName'),
          classId: prj.classId,
          facultyId: prj.facultyId,
          facultyEmail: prj.facultyEmail,
          hodEmail: prj.hodEmail,
          departmentId: prj.departmentId,
          academicYear: state.snapshot.settings.academicYear,
          leaderStudentId: prj.studentId,
          memberEmails: emails,
          maxTeamSize: state.snapshot.settings.maxTeamSize,
        },
        true
      );
      showToast('Project team saved.');
      await loadPortalData();
    } else if (form.id === 'addDepartmentForm') {
      const deptId = val('departmentId');
      const exists = state.snapshot.departments.some((d) => d.departmentId === deptId);
      await createOrUpdateDepartment(
        state.user,
        {
          departmentId: deptId,
          departmentName: val('departmentName'),
          departmentCode: val('departmentCode') || undefined,
          hodEmail: val('hodEmail') || undefined,
          activeStatus: (val('activeStatus') as ActiveStatus) || 'ACTIVE',
        },
        !exists
      );
      showToast(exists ? `Department ${deptId} updated.` : `Department ${deptId} added.`);
      await loadPortalData();
    } else if (form.id === 'saveUserRoleForm') {
      const email = normalizeEmail(val('email'));
      const deptId = val('departmentId');
      const deptName = resolveDepartmentName(deptId, state.snapshot.departments);
      const existingUser = state.snapshot.users.find((u) => u.email === email);
      await saveUserAccountRole(state.user, {
        email,
        displayName: val('displayName'),
        role: val('role') as UserRole,
        departmentId: deptId,
        departmentName: deptId === 'DEPT-ALL' ? 'All Departments (Institution-Wide)' : deptName,
        activeStatus: (val('activeStatus') as ActiveStatus) || 'ACTIVE',
        existingUid: existingUser?.uid,
      });
      showToast('User role assignment saved.');
      await loadPortalData();
    } else if (form.id === 'settingsForm') {
      await saveSystemSettings(state.user, {
        academicYear: val('academicYear'),
        semester: val('semester'),
        completionDeadline: val('completionDeadline'),
        finalDemoDate: val('finalDemoDate'),
        minTeamSize: Number(val('minTeamSize') || 2),
        maxTeamSize: Number(val('maxTeamSize') || 3),
        onTrackMinVariance: Number(val('onTrackMinVariance')),
        attentionMinVariance: Number(val('attentionMinVariance')),
        evaluationDateOverride: val('evaluationDateOverride'),
        reviewCalendar: getActiveReviewCalendar(state.snapshot.settings),
      });
      showToast('Portal configuration saved.');
      await loadPortalData();
    } else if (form.id === 'modalHodTopicOverrideForm' && activeModalStudentId) {
      const stu = state.snapshot.students.find((s) => s.studentId === activeModalStudentId);
      const prj = stu ? findProjectForStudent(state.snapshot.projects, stu) : null;
      if (!prj) return;
      await adminOrHodEditApprovedTopic(state.user, prj, {
        projectTitle: val('projectTitle'),
        primaryDomain: val('primaryDomain'),
        projectType: (val('projectType') as ProjectType | '') || undefined,
        approvalStatus: val('approvalStatus') as ApprovalStatus,
        approvalRemarks: val('approvalRemarks'),
      });
      showToast('Approved topic updated by HoD/Admin.');
      await loadPortalData();
      openStudentDossierModal(activeModalStudentId);
    } else if (form.id === 'modalQuickStatusForm' && activeModalStudentId) {
      const stu = state.snapshot.students.find((s) => s.studentId === activeModalStudentId);
      const prj = stu ? findProjectForStudent(state.snapshot.projects, stu) : null;
      if (!prj) return;
      await updateProjectStatusDirectly(
        state.user,
        prj,
        val('projectStatus') as ProjectStatus,
        Number(val('verifiedPct')),
        val('demoReady') === 'true'
      );
      showToast('Project status updated.');
      await loadPortalData();
      openStudentDossierModal(activeModalStudentId);
    } else if (form.id === 'modalReviewForm' && activeModalStudentId) {
      if (!['Administrator', 'HOD', 'Faculty'].includes(state.user.role)) {
        throw new Error('Only Faculty Guides, HoDs, or Administrators can record reviews.');
      }
      const stu = state.snapshot.students.find((s) => s.studentId === activeModalStudentId);
      if (!stu) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      await recordGuideReviewAndStatus(state.user, stu, prj, {
        reviewNo: Number(val('reviewNo')),
        reviewDate: val('reviewDate'),
        status: val('status') as ReviewStatus,
        guideRemarks: val('guideRemarks'),
        corrections: val('corrections'),
        nextReviewDate: val('nextReviewDate'),
        verifiedPct: Number(val('verifiedPct')),
        projectStatus: val('projectStatus') as ProjectStatus,
        demoReadyConfirmed: form.querySelector<HTMLInputElement>('[name="demoReadyConfirmed"]')?.checked || false,
      });
      showToast('Review & project completion saved.');
      await loadPortalData();
      openStudentDossierModal(activeModalStudentId);
    } else if (form.id === 'studentProposalForm') {
      const stu =
        state.snapshot.students.find((s) => normalizeEmail(s.studentEmail) === normalizeEmail(state.user!.email)) ||
        state.snapshot.students[0];
      if (!stu) return;
      const windowState = getFirstProjectSubmissionWindowState(state.snapshot.settings);
      if (!windowState.isOpen) {
        throw new Error(
          `First-project submission and update window closed after ${windowState.cutoffLabelIst} (${windowState.reviewTitle}).`
        );
      }
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      const mode = submitter?.getAttribute('data-submit-mode');
      const isApprovedPrj = prj?.approvalStatus === 'Approved';
      const effectiveTitle = isApprovedPrj ? prj.projectTitle : val('projectTitle');
      const effectiveDomain = isApprovedPrj ? prj.primaryDomain || prj.domain : val('primaryDomain');
      const effectiveArea = val('projectArea');
      const effectiveDescription = val('description');
      const effectiveObjectives = isApprovedPrj ? prj.objectives || '' : val('objectives');
      const effectiveTechStack = val('technologyStack');

      if (!effectiveTitle) {
        throw new Error('Project Title is required.');
      }
      if (!effectiveDomain) {
        throw new Error('Primary Domain is required.');
      }
      if (mode !== 'Draft') {
        if (!effectiveArea) throw new Error('Project Area is required.');
        if (!effectiveDescription) throw new Error('Project Description is required.');
        if (!isApprovedPrj && !effectiveObjectives) throw new Error('Project Objectives is required.');
        if (!effectiveTechStack) throw new Error('Technologies / Tech Stack is required.');
      }

      const checkedRadio = form.querySelector<HTMLInputElement>('input[name="projectType"]:checked');
      const pType = (
        isApprovedPrj && prj?.projectType
          ? prj.projectType
          : checkedRadio?.value || (state.selectedProjectTypeDraft ?? '')
      ) as ProjectType | '';

      await saveStudentProposal(
        state.user,
        stu,
        prj,
        {
          projectTitle: effectiveTitle,
          primaryDomain: effectiveDomain,
          projectArea: effectiveArea,
          problemStatement: isApprovedPrj ? prj.problemStatement || '' : val('problemStatement'),
          objectives: effectiveObjectives,
          existingSystem: val('existingSystem'),
          proposedSolution: val('proposedSolution'),
          scope: val('scope'),
          limitations: val('limitations'),
          methodology: val('methodology'),
          technologyStack: effectiveTechStack,
          projectModules: val('projectModules'),
          description: effectiveDescription,
          githubUrl: val('githubUrl'),
          academicYear: val('academicYear') || state.snapshot.settings.academicYear,
          teamId: val('teamId') || stu.activeTeamId,
          projectType: pType,
          industryDetails:
            pType === 'Industry'
              ? {
                  industryName: val('ind_industryName'),
                  place: val('ind_place'),
                  industryWebsiteLink: val('ind_industryWebsiteLink'),
                  stipend: val('ind_stipend') as 'Yes' | 'No' | '',
                  contactNumber: val('ind_contactNumber'),
                  stipendAmount: val('ind_stipendAmount'),
                }
              : undefined,
          inHouseDetails:
            pType === 'In-House'
              ? {
                  departmentName: val('inh_departmentName'),
                  staffInCharge: val('inh_staffInCharge'),
                  staffSignDetails: val('inh_staffSignDetails'),
                }
              : undefined,
          sihDetails:
            pType === 'SIH'
              ? {
                  problemStatementId: val('sih_problemStatementId'),
                  organization: val('sih_organization'),
                  category: val('sih_category'),
                  theme: val('sih_theme'),
                }
              : undefined,
          researchDetails:
            pType === 'Research'
              ? {
                  problemDomain: val('res_problemDomain'),
                  journalName: val('res_journalName'),
                  basePaperLink: val('res_basePaperLink'),
                  yearOfPublication: val('res_yearOfPublication'),
                }
              : undefined,
          saveAsDraft: mode === 'Draft',
        },
        state.snapshot.settings
      );
      state.selectedProjectTypeDraft = null;
      state.studentProjectEditMode = false;
      showToast(mode === 'Draft' ? 'Project draft saved.' : 'Project details submitted.');
      await loadPortalData();
    } else if (form.id === 'studentCreateTeamForm') {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      const res = await createStudentTeam(state.user, stu, prj, state.snapshot.settings, {
        teamName: val('teamName'),
        projectTitle: val('projectTitle'),
        inviteEmailsRaw: val('inviteEmailsRaw'),
      });
      showToast(`Team created! Share Team Code: ${res.teamCode}`);
      await loadPortalData();
    } else if (form.id === 'studentJoinTeamForm') {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      await joinTeamByTeamCode(state.user, stu, prj, state.snapshot.settings, val('teamCode'));
      showToast('Successfully joined project team.');
      await loadPortalData();
    } else if (form.id === 'inviteMemberForm') {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      const team = state.snapshot.teams.find((t) => t.teamId === stu.activeTeamId || t.memberEmails.includes(stu.studentEmail));
      if (!team) throw new Error('Active team not found.');
      await inviteMemberToTeam(state.user, team, state.snapshot.settings, val('inviteEmail'));
      showToast('Team invitation sent.');
      await loadPortalData();
    } else if (form.id === 'studentProgressForm') {
      const stu =
        state.snapshot.students.find((s) => normalizeEmail(s.studentEmail) === normalizeEmail(state.user!.email)) ||
        state.snapshot.students[0];
      if (!stu) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      await submitWeeklyProgress(state.user, stu, prj, {
        weekNo: Number(val('weekNo')),
        reportingDate: val('reportingDate'),
        stage: val('stage'),
        workCompleted: val('workCompleted'),
        challenges: val('challenges'),
        nextPlan: val('nextPlan'),
        githubUrl: val('githubUrl'),
        evidenceReference: val('evidenceReference'),
        studentReportedPct: Number(val('studentReportedPct')),
      });
      showToast('Weekly progress submitted.');
      await loadPortalData();
    } else if (form.classList.contains('stu-ms-form')) {
      const stu = state.snapshot.students[0];
      const mid = form.getAttribute('data-milestone-id');
      if (!stu || !mid) return;
      const prj = findProjectForStudent(state.snapshot.projects, stu);
      await submitReviewMilestoneDocument(state.user, stu, prj, {
        milestoneId: mid,
        evidenceUrl: val('ev'),
        evidenceType: 'Review Milestone Document',
      });
      showToast(`Review milestone document submitted for ${mid}.`);
      await loadPortalData();
    } else if (form.id === 'studentEvidenceForm') {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      await saveProjectEvidenceLink(state.user, stu, state.snapshot.presentations, {
        projectEvidenceUrl: val('projectEvidenceUrl'),
        projectEvidenceType: val('projectEvidenceType'),
        evidenceTitle: val('evidenceTitle'),
        submissionDate: val('submissionDate'),
      });
      showToast('Project evidence link saved independently of review milestones.');
      await loadPortalData();
    } else if (form.id === 'studentLinksForm') {
      const stu = state.snapshot.students[0];
      if (!stu) return;
      await savePresentationLinks(state.user, stu, state.snapshot.presentations, {
        canvaUrl: val('canvaUrl'),
        demoUrl: val('demoUrl'),
        videoUrl: val('videoUrl'),
      });
      showToast('Presentation & demo links saved.');
      await loadPortalData();
    }
  } catch (err) {
    const rawMsg = err instanceof Error ? err.message : 'Operation failed.';
    const friendlyMsg = rawMsg.includes('Missing or insufficient permissions')
      ? `Save blocked by Firestore permissions. Please verify all fields stay within character limits (Title <= 240, Domain <= 120, Tech Stack <= 500, Textareas <= 4000) and your account (${state.user?.email || 'signed-in email'}) matches your Student Master Record.`
      : rawMsg;
    showToast(friendlyMsg, 'err');
  }
});

/* ---------------- Boot & Listeners ---------------- */

document.getElementById('googleSignInBtn')?.addEventListener('click', () => void handleGoogleSignIn());
document.getElementById('logoutBtn')?.addEventListener('click', () => void handleSignOut());
document.getElementById('refreshBtn')?.addEventListener('click', () => void loadPortalData());
document.getElementById('closeModalBtn')?.addEventListener('click', () => closeDossierModal());
document.getElementById('closeWelcomeBtn')?.addEventListener('click', () => closeWelcomeModal());

onAuthStateChanged(auth, async (fbUser) => {
  if (!fbUser) {
    setActiveAuditActor(null);
    state.user = null;
    state.snapshot = null;
    state.lastGeneratedPdf = null;
    state.lastGeneratedDeptPdf = null;
    state.deptReportSnapshot = null;
    state.deptReportStatus = '';
    setSignInButtonBusy(false);
    if (pendingAuthError) {
      const errMsg = pendingAuthError;
      pendingAuthError = null;
      showLoginView(errMsg, true);
    } else {
      showLoginView('Sign in with your Google account to access the portal.');
    }
    return;
  }
  await verifyAndEnterPortal(fbUser);
});
