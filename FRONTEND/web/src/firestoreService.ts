import { type User } from 'firebase/auth';
import {
  collection,
  deleteField,
  doc,
  enableNetwork,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  Timestamp,
  updateDoc,
  where,
  writeBatch,
  type QueryConstraint,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAP_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  isFirestoreOfflineError,
  OperationType,
} from './firebase';
import {
  DEFAULT_REVIEW_CALENDAR,
  DEFAULT_SETTINGS,
  formatDisplayDate,
  getActiveReviewCalendar,
  getFirstProjectSubmissionWindowState,
  type ActiveStatus,
  type ApprovalStatus,
  type AuditLogRecord,
  type ClassRecord,
  type DepartmentRecord,
  type DepartmentReportRecord,
  type FacultyRecord,
  type GeneratedReportRecord,
  type ImportLogRecord,
  type InHouseProjectDetails,
  type IndustryProjectDetails,
  type MilestoneStatus,
  type MilestoneSubmissionRecord,
  type PortalSnapshot,
  type PresentationRecord,
  type ProgressUpdateRecord,
  type ProjectRecord,
  type ProjectStatus,
  type ProjectTeamRecord,
  type ProjectType,
  type ResearchProjectDetails,
  type ReviewCalendarMilestoneItem,
  type ReviewRecord,
  type ReviewStatus,
  type SihProjectDetails,
  type StudentMilestoneRecord,
  type StudentRecord,
  type SystemSettingRecord,
  type TeamInvitationItem,
  type TeamMemberDetail,
  type TeamMembershipStatus,
  type UserAccount,
  type UserInvite,
  type UserRole,
} from './types';

function tsToIso(val: unknown): string {
  if (!val) return '';
  if (val instanceof Timestamp) return val.toDate().toISOString();
  if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
    return (val as { toDate: () => Date }).toDate().toISOString();
  }
  return String(val);
}

export function makeRecordId(prefix: string): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase();
  return `${prefix}-${rand}`;
}

export function makeTeamCode(): string {
  const rand = crypto.randomUUID().replace(/-/g, '').slice(0, 6).toUpperCase();
  return `TEAM-${rand}`;
}

export function cleanSafeId(raw: string): string {
  return raw.trim().replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 64);
}

function stripEmpty<T extends Record<string, unknown>>(obj: T): T {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== '') {
      out[k] = v;
    }
  }
  return out as T;
}

function assertMaxLen(label: string, value: string | undefined, max: number): void {
  const len = (value || '').trim().length;
  if (len > max) {
    throw new Error(`${label} cannot exceed ${max} characters (currently ${len} characters).`);
  }
}

async function withFirestoreOfflineRetry<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (err) {
    if (!isFirestoreOfflineError(err)) {
      throw err;
    }
    await enableNetwork(db).catch(() => undefined);
    await new Promise((resolve) => setTimeout(resolve, 900));
    return await operation();
  }
}

export function normalizeEmail(email: string | null | undefined): string {
  return String(email || '').trim().toLowerCase();
}

const API_BASE_URL = String(import.meta.env?.VITE_API_BASE_URL || '')
  .trim()
  .replace(/\/+$/, '');

export function buildApiUrl(apiPath: string): string {
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function normalizeApprovalStatus(val: unknown): ApprovalStatus {
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'approved') return 'Approved';
  if (s === 'submitted') return 'Submitted';
  if (s === 'revision required' || s === 'revision_required' || s === 'revision') {
    return 'Revision Required';
  }
  return 'Draft';
}

export function normalizeProjectStatus(val: unknown): ProjectStatus {
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'completed') return 'Completed';
  if (s === 'in progress' || s === 'in_progress') return 'In Progress';
  return 'Pending';
}

export function normalizeGuideDecision(val: unknown): 'Pending' | 'Approved' | 'Revision Required' {
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'approved') return 'Approved';
  if (s === 'revision required' || s === 'revision_required' || s === 'revision') {
    return 'Revision Required';
  }
  return 'Pending';
}

export function normalizeMilestoneStatus(val: unknown): MilestoneStatus {
  const s = String(val ?? '').trim().toLowerCase();
  if (s === 'approved') return 'Approved';
  if (s === 'submitted') return 'Submitted';
  if (s === 'revision required' || s === 'revision_required' || s === 'revision') {
    return 'Revision Required';
  }
  return 'Pending';
}

export function normalizeSubmissionStatus(val: unknown): 'Pending' | 'Submitted' {
  const s = String(val ?? '').trim().toLowerCase();
  return s === 'pending' ? 'Pending' : 'Submitted';
}

const APPROVAL_RANK: Record<ApprovalStatus, number> = {
  Approved: 4,
  Submitted: 3,
  'Revision Required': 2,
  Draft: 1,
};

export function resolveCanonicalProjectForStudent(
  student: Pick<StudentRecord, 'studentId' | 'studentEmail'>,
  projects: ProjectRecord[],
  preferredAcademicYear?: string
): ProjectRecord | null {
  const sid = (student.studentId || '').trim();
  const sEmail = normalizeEmail(student.studentEmail);
  const matches = projects.filter(
    (p) =>
      (sid && p.studentId === sid) ||
      (sEmail && normalizeEmail(p.studentEmail) === sEmail)
  );
  if (matches.length === 0) return null;
  if (matches.length === 1) return matches[0];

  const prefYear = (preferredAcademicYear || '').trim();
  return [...matches].sort((a, b) => {
    const aInCycle = !prefYear || !a.academicYear?.trim() || a.academicYear.trim() === prefYear ? 1 : 0;
    const bInCycle = !prefYear || !b.academicYear?.trim() || b.academicYear.trim() === prefYear ? 1 : 0;
    if (aInCycle !== bInCycle) return bInCycle - aInCycle;

    const aRank = APPROVAL_RANK[normalizeApprovalStatus(a.approvalStatus)] || 0;
    const bRank = APPROVAL_RANK[normalizeApprovalStatus(b.approvalStatus)] || 0;
    if (aRank !== bRank) return bRank - aRank;

    const aSidMatch = sid && a.studentId === sid ? 1 : 0;
    const bSidMatch = sid && b.studentId === sid ? 1 : 0;
    if (aSidMatch !== bSidMatch) return bSidMatch - aSidMatch;

    const aTs = a.updatedAt || a.createdAt || '';
    const bTs = b.updatedAt || b.createdAt || '';
    return bTs.localeCompare(aTs);
  })[0];
}

export function isValidHttpUrl(url: string | undefined, allowEmpty = true): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return allowEmpty;
  try {
    const parsed = new URL(trimmed);
    return (parsed.protocol === 'http:' || parsed.protocol === 'https:') && Boolean(parsed.host);
  } catch {
    return false;
  }
}

const TAGGED_PROJECT_AREA_RE = /\n?\[\[PROJECT_AREA\]\]([\s\S]*?)\[\[\/PROJECT_AREA\]\]/g;
const TAGGED_PROJECT_DESC_RE = /\n?\[\[PROJECT_DESC\]\]([\s\S]*?)\[\[\/PROJECT_DESC\]\]/g;

export function extractTaggedProjectFields(rawScope?: string, rawProblem?: string): {
  projectArea: string;
  description: string;
  cleanScope: string;
  cleanProblemStatement: string;
} {
  const scopeStr = String(rawScope || '');
  const problemStr = String(rawProblem || '');
  let extractedArea = '';
  let extractedDesc = '';

  const areaFromScope = /\[\[PROJECT_AREA\]\]([\s\S]*?)\[\[\/PROJECT_AREA\]\]/.exec(scopeStr);
  if (areaFromScope?.[1]) extractedArea = areaFromScope[1].trim();
  if (!extractedArea) {
    const areaFromProb = /\[\[PROJECT_AREA\]\]([\s\S]*?)\[\[\/PROJECT_AREA\]\]/.exec(problemStr);
    if (areaFromProb?.[1]) extractedArea = areaFromProb[1].trim();
  }
  const descFromProb = /\[\[PROJECT_DESC\]\]([\s\S]*?)\[\[\/PROJECT_DESC\]\]/.exec(problemStr);
  if (descFromProb?.[1]) extractedDesc = descFromProb[1].trim();

  const cleanScope = scopeStr.replace(TAGGED_PROJECT_AREA_RE, '').trim();
  const cleanProblemStatement = problemStr
    .replace(TAGGED_PROJECT_AREA_RE, '')
    .replace(TAGGED_PROJECT_DESC_RE, '')
    .trim();

  return {
    projectArea: extractedArea,
    description: extractedDesc,
    cleanScope,
    cleanProblemStatement,
  };
}

export function composeTaggedScope(scope: string, projectArea: string, maxLen = 4000): string {
  const cleanScope = String(scope || '').replace(TAGGED_PROJECT_AREA_RE, '').trim();
  const cleanArea = String(projectArea || '').trim();
  if (!cleanArea) return cleanScope.slice(0, maxLen);
  const tag = `[[PROJECT_AREA]]${cleanArea}[[/PROJECT_AREA]]`;
  if (!cleanScope) return tag.slice(0, maxLen);
  const roomForScope = Math.max(0, maxLen - tag.length - 2);
  return `${cleanScope.slice(0, roomForScope)}\n\n${tag}`;
}

export function composeTaggedProblemStatement(
  problemStatement: string,
  projectArea: string,
  description: string,
  maxLen = 4000
): string {
  const cleanProb = String(problemStatement || '')
    .replace(TAGGED_PROJECT_AREA_RE, '')
    .replace(TAGGED_PROJECT_DESC_RE, '')
    .trim();
  const tags: string[] = [];
  if (projectArea.trim()) tags.push(`[[PROJECT_AREA]]${projectArea.trim()}[[/PROJECT_AREA]]`);
  if (description.trim()) tags.push(`[[PROJECT_DESC]]${description.trim()}[[/PROJECT_DESC]]`);
  if (!tags.length) return cleanProb.slice(0, maxLen);
  const tagBlock = tags.join('\n');
  if (!cleanProb) return tagBlock.slice(0, maxLen);
  const room = Math.max(0, maxLen - tagBlock.length - 2);
  return `${cleanProb.slice(0, room)}\n\n${tagBlock}`;
}

export function isPermissionDeniedError(err: unknown): boolean {
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code || '').toLowerCase()
      : '';
  const msg = (err instanceof Error ? err.message : String(err || '')).toLowerCase();
  return code === 'permission-denied' || msg.includes('missing or insufficient permissions');
}

interface AuditActorContext {
  email: string;
  displayName: string;
  role: UserRole;
  departmentId: string;
  departmentName?: string;
}

let activeAuditActor: AuditActorContext | null = null;
let cachedDepartmentNames = new Map<string, string>();

export function setActiveAuditActor(user: UserAccount | null): void {
  if (!user) {
    activeAuditActor = null;
    return;
  }
  activeAuditActor = {
    email: normalizeEmail(user.email),
    displayName: user.displayName,
    role: user.role,
    departmentId: user.departmentId,
    departmentName: user.departmentName,
  };
}

export function resolveDepartmentName(
  departmentId: string | undefined | null,
  departments: DepartmentRecord[] = [],
  fallbackName?: string
): string {
  const id = String(departmentId || '').trim();
  if (!id) return 'Not Available';
  if (id === 'DEPT-ALL') return 'All Departments (Institution-Wide)';
  const matched = departments.find((d) => d.departmentId === id);
  if (matched?.departmentName) return matched.departmentName;
  const cached = cachedDepartmentNames.get(id);
  if (cached) return cached;
  const fb = String(fallbackName || '').trim();
  if (fb && fb !== id) return fb;
  return id;
}

function mapDepartmentRow(d: Record<string, unknown>): DepartmentRecord {
  const rec: DepartmentRecord = {
    departmentId: String(d.departmentId),
    departmentName: String(d.departmentName || d.departmentId),
    departmentCode: d.departmentCode ? String(d.departmentCode) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
  cachedDepartmentNames.set(rec.departmentId, rec.departmentName);
  return rec;
}

export async function recordAuditLog(
  actorEmail: string,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  meta?: {
    actorName?: string;
    actorRole?: string;
    departmentId?: string;
    departmentName?: string;
  }
): Promise<void> {
  const auditId = makeRecordId('AUD');
  const path = `audit_logs/${auditId}`;
  const cleanEmail = normalizeEmail(actorEmail);
  const deptId = meta?.departmentId || activeAuditActor?.departmentId || undefined;
  const deptName =
    meta?.departmentName ||
    (deptId ? cachedDepartmentNames.get(deptId) : undefined) ||
    (deptId && deptId === activeAuditActor?.departmentId ? activeAuditActor.departmentName : undefined);

  try {
    await setDoc(
      doc(db, 'audit_logs', auditId),
      stripEmpty({
        auditId,
        actorEmail: cleanEmail,
        actorName: (meta?.actorName || activeAuditActor?.displayName || '').slice(0, 160) || undefined,
        actorRole: (meta?.actorRole || activeAuditActor?.role || '').slice(0, 40) || undefined,
        departmentId: deptId ? deptId.slice(0, 64) : undefined,
        departmentName: deptName ? deptName.slice(0, 160) : undefined,
        action: action.slice(0, 80),
        entityType: entityType.slice(0, 80),
        entityId: entityId.slice(0, 120),
        summary: summary.slice(0, 1000),
        timestamp: serverTimestamp(),
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
}

async function safeRecordAuditLog(
  actorEmail: string,
  action: string,
  entityType: string,
  entityId: string,
  summary: string,
  meta?: {
    actorName?: string;
    actorRole?: string;
    departmentId?: string;
    departmentName?: string;
  }
): Promise<void> {
  try {
    await recordAuditLog(actorEmail, action, entityType, entityId, summary, meta);
  } catch (err) {
    console.warn('Non-blocking audit log write failure:', err);
  }
}

async function lookupDepartmentDoc(departmentId: string): Promise<DepartmentRecord | null> {
  const cleanId = departmentId.trim();
  if (!cleanId || cleanId === 'DEPT-ALL') return null;
  try {
    const snap = await getDoc(doc(db, 'departments', cleanId));
    if (snap.exists()) {
      return mapDepartmentRow(snap.data() as Record<string, unknown>);
    }
  } catch {
    // Department doc might not exist yet in legacy setups
  }
  return null;
}

async function detectUnmappedRoleHint(email: string): Promise<string | null> {
  try {
    const [hodStudents, hodFaculty, facMatches] = await Promise.all([
      listCollection<StudentRecord>('students', [where('hodEmail', '==', email)], mapStudentRow).catch(() => []),
      listCollection<FacultyRecord>('faculty', [where('hodEmail', '==', email)], (d) => ({
        facultyId: String(d.facultyId),
        facultyName: String(d.facultyName),
        email: normalizeEmail(String(d.email)),
        designation: String(d.designation),
        departmentId: String(d.departmentId),
        hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
        activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
      })).catch(() => []),
      listCollection<FacultyRecord>('faculty', [where('email', '==', email)], (d) => ({
        facultyId: String(d.facultyId),
        facultyName: String(d.facultyName),
        email: normalizeEmail(String(d.email)),
        designation: String(d.designation),
        departmentId: String(d.departmentId),
        hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
        activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
      })).catch(() => []),
    ]);
    if (hodStudents.length > 0 || hodFaculty.length > 0) {
      const deptHint = hodStudents[0]?.departmentId || hodFaculty[0]?.departmentId || 'your department';
      return `Your email (${email}) is referenced as an HoD email in ${deptHint} records, but does not have an active HoD user role assignment in Users & Roles. Ask an Administrator to assign the HOD role and Department ID for ${email} before signing in.`;
    }
    if (facMatches.length > 0) {
      return `Your email (${email}) is listed in Faculty records (${facMatches[0].departmentId}), but does not have an active Faculty user role assignment yet. Ask an Administrator to save your Faculty role in Users & Roles.`;
    }
  } catch {
    // ignore lookup fallback errors
  }
  return null;
}

export async function ensureUserProfile(firebaseUser: User): Promise<UserAccount> {
  const email = normalizeEmail(firebaseUser.email);
  if (!email || !firebaseUser.emailVerified) {
    throw new Error('Verified Google account email is required.');
  }

  const uid = firebaseUser.uid;
  const userPath = `users/${uid}`;
  const isBootstrap = email === BOOTSTRAP_ADMIN_EMAIL;

  let existingSnap;
  try {
    existingSnap = await withFirestoreOfflineRetry(() => getDoc(doc(db, 'users', uid)));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, userPath);
  }

  let inviteData: Record<string, unknown> | null = null;
  try {
    const invSnap = await withFirestoreOfflineRetry(() => getDoc(doc(db, 'user_invites', email)));
    if (invSnap.exists()) {
      inviteData = invSnap.data() as Record<string, unknown>;
    }
  } catch (err) {
    if (isFirestoreOfflineError(err)) {
      handleFirestoreError(err, OperationType.GET, `user_invites/${email}`);
    }
    inviteData = null;
  }

  let matchedActiveStudents: StudentRecord[] = [];
  if (!isBootstrap) {
    try {
      const stuRows = await withFirestoreOfflineRetry(() =>
        listCollection<StudentRecord>('students', [where('studentEmail', '==', email)], mapStudentRow)
      );
      matchedActiveStudents = stuRows.filter((s) => s.activeStatus === 'ACTIVE');
    } catch (err) {
      if (isFirestoreOfflineError(err)) {
        throw err;
      }
      matchedActiveStudents = [];
    }
  }

  let resolvedProfile: UserAccount;

  if (existingSnap.exists()) {
    const data = existingSnap.data();
    const currentRole = data.role as UserRole;
    const currentStatus = data.activeStatus as ActiveStatus;
    const currentDeptId = String(data.departmentId || '').trim();
    const currentDeptName = data.departmentName ? String(data.departmentName) : undefined;

    if (isBootstrap) {
      resolvedProfile = {
        uid: String(data.uid),
        email,
        displayName: String(data.displayName || firebaseUser.displayName || email.split('@')[0]),
        role: 'Administrator',
        departmentId: currentDeptId || 'DEPT-ALL',
        departmentName: currentDeptName || 'All Departments (Institution-Wide)',
        activeStatus: 'ACTIVE',
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    } else if (inviteData && currentRole !== 'Administrator') {
      const inviteRole = inviteData.role as UserRole;
      const inviteStatus = (inviteData.activeStatus as ActiveStatus) || 'ACTIVE';
      const inviteDeptId = String(inviteData.departmentId || '').trim();
      const inviteDeptName = inviteData.departmentName ? String(inviteData.departmentName) : undefined;
      const inviteDisplayName = String(
        inviteData.displayName || data.displayName || firebaseUser.displayName || email.split('@')[0]
      ).slice(0, 160);
      const inviteStudentId = inviteData.studentId ? String(inviteData.studentId) : undefined;
      const inviteFacultyId = inviteData.facultyId ? String(inviteData.facultyId) : undefined;
      const inviteClassId = inviteData.classId ? String(inviteData.classId) : undefined;

      if (inviteStatus !== 'ACTIVE') {
        throw new Error('Your portal account is marked INACTIVE. Contact an Administrator.');
      }

      const needsSync =
        inviteRole !== currentRole ||
        inviteDeptId !== currentDeptId ||
        inviteStatus !== currentStatus ||
        (inviteDeptName && inviteDeptName !== currentDeptName) ||
        (inviteStudentId && inviteStudentId !== data.studentId) ||
        (inviteFacultyId && inviteFacultyId !== data.facultyId) ||
        (inviteClassId && inviteClassId !== data.classId);

      if (needsSync) {
        try {
          await updateDoc(
            doc(db, 'users', uid),
            stripEmpty({
              displayName: inviteDisplayName,
              role: inviteRole,
              departmentId: inviteDeptId,
              departmentName: inviteDeptName,
              activeStatus: inviteStatus,
              studentId: inviteStudentId,
              facultyId: inviteFacultyId,
              classId: inviteClassId,
              updatedAt: serverTimestamp(),
            })
          );
        } catch (err) {
          handleFirestoreError(err, OperationType.UPDATE, userPath);
        }
      }

      resolvedProfile = {
        uid: String(data.uid),
        email,
        displayName: inviteDisplayName,
        role: inviteRole,
        departmentId: inviteDeptId,
        departmentName: inviteDeptName || currentDeptName,
        activeStatus: inviteStatus,
        studentId: inviteStudentId || (data.studentId ? String(data.studentId) : undefined),
        facultyId: inviteFacultyId || (data.facultyId ? String(data.facultyId) : undefined),
        classId: inviteClassId || (data.classId ? String(data.classId) : undefined),
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    } else {
      if (currentStatus !== 'ACTIVE') {
        throw new Error('Your portal account is marked INACTIVE. Contact an Administrator.');
      }
      if (currentRole === 'Student' && matchedActiveStudents.length === 0) {
        const hint = await detectUnmappedRoleHint(email);
        throw new Error(
          hint ||
            `Your Google account (${email}) is currently stored as Student, but no active Student record or role assignment exists for your email. Contact an Administrator to assign your correct role.`
        );
      }
      resolvedProfile = {
        uid: String(data.uid),
        email: normalizeEmail(String(data.email || email)),
        displayName: String(data.displayName || firebaseUser.displayName || email.split('@')[0]),
        role: currentRole,
        departmentId: currentDeptId,
        departmentName: currentDeptName,
        activeStatus: currentStatus,
        studentId: data.studentId ? String(data.studentId) : undefined,
        facultyId: data.facultyId ? String(data.facultyId) : undefined,
        classId: data.classId ? String(data.classId) : undefined,
        createdAt: tsToIso(data.createdAt),
        updatedAt: tsToIso(data.updatedAt),
      };
    }
  } else {
    let assignedRole: UserRole;
    let assignedStatus: ActiveStatus = 'ACTIVE';
    let displayName: string;
    let departmentId: string;
    let departmentName: string | undefined;
    let studentId: string | undefined;
    let facultyId: string | undefined;
    let classId: string | undefined;

    if (isBootstrap) {
      assignedRole = 'Administrator';
      displayName = String(inviteData?.displayName || firebaseUser.displayName || email.split('@')[0]).slice(0, 160);
      departmentId = String(inviteData?.departmentId || 'DEPT-ALL').trim();
      departmentName = inviteData?.departmentName ? String(inviteData.departmentName) : 'All Departments (Institution-Wide)';
    } else if (inviteData) {
      assignedRole = inviteData.role as UserRole;
      assignedStatus = (inviteData.activeStatus as ActiveStatus) || 'ACTIVE';
      if (assignedStatus !== 'ACTIVE') {
        throw new Error('Your pre-provisioned account is marked INACTIVE. Contact an Administrator.');
      }
      displayName = String(inviteData.displayName || firebaseUser.displayName || email.split('@')[0]).slice(0, 160);
      departmentId = String(inviteData.departmentId || '').trim();
      departmentName = inviteData.departmentName ? String(inviteData.departmentName) : undefined;
      studentId = inviteData.studentId ? String(inviteData.studentId) : undefined;
      facultyId = inviteData.facultyId ? String(inviteData.facultyId) : undefined;
      classId = inviteData.classId ? String(inviteData.classId) : undefined;
    } else if (matchedActiveStudents.length > 0) {
      const stu = matchedActiveStudents[0];
      assignedRole = 'Student';
      assignedStatus = 'ACTIVE';
      displayName = String(stu.studentName || firebaseUser.displayName || email.split('@')[0]).slice(0, 160);
      departmentId = stu.departmentId;
      studentId = stu.studentId;
      classId = stu.classId;
    } else {
      const hint = await detectUnmappedRoleHint(email);
      throw new Error(
        hint ||
          `Access denied: your verified Google account (${email}) is not registered as an active Student and does not have an assigned role in Users & Roles. Please contact an Administrator.`
      );
    }

    if (assignedRole === 'HOD' && (!departmentId || departmentId === 'DEPT-ALL')) {
      throw new Error(
        `Your HoD account (${email}) does not have an assigned Department ID. Contact an Administrator to configure your department.`
      );
    }
    if (!departmentId) {
      throw new Error(`Account profile for ${email} is missing a Department ID. Contact an Administrator.`);
    }

    const payload = stripEmpty({
      uid,
      email,
      displayName,
      role: assignedRole,
      departmentId,
      departmentName,
      activeStatus: assignedStatus,
      studentId,
      facultyId,
      classId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    try {
      await setDoc(doc(db, 'users', uid), payload);
    } catch (err) {
      handleFirestoreError(err, OperationType.CREATE, userPath);
    }

    resolvedProfile = {
      uid,
      email,
      displayName,
      role: assignedRole,
      departmentId,
      departmentName,
      activeStatus: assignedStatus,
      studentId,
      facultyId,
      classId,
    };
  }

  if (resolvedProfile.role === 'HOD') {
    if (!resolvedProfile.departmentId || resolvedProfile.departmentId === 'DEPT-ALL') {
      throw new Error(
        `Your HoD account (${email}) is missing a valid assigned Department ID. Ask an Administrator to assign your specific Department in Users & Roles.`
      );
    }
  }

  const deptDoc = await lookupDepartmentDoc(resolvedProfile.departmentId);
  if (deptDoc) {
    if (resolvedProfile.role === 'HOD' && deptDoc.activeStatus !== 'ACTIVE') {
      throw new Error(
        `Your assigned department (${deptDoc.departmentName} / ${deptDoc.departmentId}) is currently INACTIVE. Contact an Administrator.`
      );
    }
    resolvedProfile.departmentName = deptDoc.departmentName;
  } else if (!resolvedProfile.departmentName) {
    resolvedProfile.departmentName =
      resolvedProfile.departmentId === 'DEPT-ALL' ? 'All Departments (Institution-Wide)' : resolvedProfile.departmentId;
  }

  setActiveAuditActor(resolvedProfile);
  return resolvedProfile;
}

async function listCollection<T>(
  colName: string,
  constraints: QueryConstraint[],
  mapRow: (data: Record<string, unknown>) => T
): Promise<T[]> {
  try {
    const ref = collection(db, colName);
    const q = constraints.length ? query(ref, ...constraints) : query(ref);
    const snap = await getDocs(q);
    return snap.docs.map((d) => mapRow(d.data() as Record<string, unknown>));
  } catch (err) {
    handleFirestoreError(err, OperationType.LIST, colName);
  }
}

function mapStudentRow(d: Record<string, unknown>): StudentRecord {
  return {
    studentId: String(d.studentId),
    registerNo: String(d.registerNo),
    studentName: String(d.studentName),
    email: normalizeEmail(String(d.email)),
    studentEmail: normalizeEmail(String(d.studentEmail)),
    programme: String(d.programme),
    year: String(d.year),
    section: String(d.section),
    departmentId: String(d.departmentId),
    classId: d.classId ? String(d.classId) : undefined,
    facultyId: d.facultyId ? String(d.facultyId) : undefined,
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    activeTeamId: d.activeTeamId ? String(d.activeTeamId) : undefined,
    activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function mapProjectRow(d: Record<string, unknown>): ProjectRecord {
  const rawScope = d.scope ? String(d.scope) : '';
  const rawProblem = d.problemStatement ? String(d.problemStatement) : '';
  const extracted = extractTaggedProjectFields(rawScope, rawProblem);
  const rawType = d.projectType ? String(d.projectType).trim() : '';
  return {
    projectId: String(d.projectId),
    studentId: String(d.studentId),
    studentEmail: normalizeEmail(String(d.studentEmail)),
    classId: d.classId ? String(d.classId) : undefined,
    facultyId: d.facultyId ? String(d.facultyId) : undefined,
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: String(d.departmentId),
    academicYear: d.academicYear ? String(d.academicYear) : undefined,
    teamId: d.teamId ? String(d.teamId) : undefined,
    projectTitle: String(d.projectTitle),
    domain: String(d.domain),
    primaryDomain: d.primaryDomain ? String(d.primaryDomain) : String(d.domain || ''),
    projectArea: d.projectArea ? String(d.projectArea) : extracted.projectArea,
    problemStatement: extracted.cleanProblemStatement,
    objectives: d.objectives ? String(d.objectives) : '',
    existingSystem: d.existingSystem ? String(d.existingSystem) : '',
    proposedSolution: d.proposedSolution ? String(d.proposedSolution) : '',
    scope: extracted.cleanScope,
    limitations: d.limitations ? String(d.limitations) : '',
    methodology: d.methodology ? String(d.methodology) : '',
    techStack: d.techStack ? String(d.techStack) : '',
    technologyStack: d.technologyStack ? String(d.technologyStack) : String(d.techStack || ''),
    projectModules: d.projectModules ? String(d.projectModules) : '',
    description: d.description ? String(d.description) : extracted.description,
    githubUrl: d.githubUrl ? String(d.githubUrl) : '',
    projectType: rawType ? (rawType as ProjectType) : undefined,
    industryDetails: d.industryDetails ? (d.industryDetails as IndustryProjectDetails) : undefined,
    inHouseDetails: d.inHouseDetails ? (d.inHouseDetails as InHouseProjectDetails) : undefined,
    sihDetails: d.sihDetails ? (d.sihDetails as SihProjectDetails) : undefined,
    researchDetails: d.researchDetails ? (d.researchDetails as ResearchProjectDetails) : undefined,
    approvalStatus: normalizeApprovalStatus(d.approvalStatus),
    projectStatus: normalizeProjectStatus(d.projectStatus),
    approvalRemarks: d.approvalRemarks ? String(d.approvalRemarks) : '',
    verifiedPct: Number(d.verifiedPct ?? 0),
    reportedPct: Number(d.reportedPct ?? 0),
    demoReady: Boolean(d.demoReady),
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function mapTeamRow(d: Record<string, unknown>): ProjectTeamRecord {
  const members = Array.isArray(d.memberEmails) ? d.memberEmails.map((m) => normalizeEmail(String(m))) : [];
  const teamSize = Number(d.teamSize ?? members.length);
  const minSize = Number(d.minTeamSize ?? 2);
  return {
    teamId: String(d.teamId),
    teamCode: d.teamCode ? String(d.teamCode) : undefined,
    projectId: String(d.projectId),
    projectTitle: d.projectTitle ? String(d.projectTitle) : undefined,
    teamName: String(d.teamName),
    classId: d.classId ? String(d.classId) : undefined,
    facultyId: d.facultyId ? String(d.facultyId) : undefined,
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: String(d.departmentId),
    academicYear: d.academicYear ? String(d.academicYear) : undefined,
    leaderStudentId: String(d.leaderStudentId),
    teamLeaderId: d.teamLeaderId ? String(d.teamLeaderId) : String(d.leaderStudentId),
    memberStudentIds: Array.isArray(d.memberStudentIds) ? d.memberStudentIds.map(String) : undefined,
    memberEmails: members,
    memberDetails: Array.isArray(d.memberDetails) ? (d.memberDetails as TeamMemberDetail[]) : undefined,
    invitedEmails: Array.isArray(d.invitedEmails) ? d.invitedEmails.map((m) => normalizeEmail(String(m))) : [],
    pendingInvites: Array.isArray(d.pendingInvites) ? (d.pendingInvites as TeamInvitationItem[]) : [],
    teamSize,
    minTeamSize: minSize,
    maxTeamSize: d.maxTeamSize !== undefined ? Number(d.maxTeamSize) : undefined,
    membershipStatus:
      (d.membershipStatus as TeamMembershipStatus) ||
      (teamSize >= minSize ? 'Active' : 'Pending Minimum Members'),
    createdAt: tsToIso(d.createdAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function mapMilestoneSubmissionRow(d: Record<string, unknown>): MilestoneSubmissionRecord {
  return {
    submissionId: String(d.submissionId),
    studentId: String(d.studentId || ''),
    teamId: d.teamId ? String(d.teamId) : undefined,
    projectId: d.projectId ? String(d.projectId) : undefined,
    milestoneId: String(d.milestoneId || '').trim(),
    studentEmail: normalizeEmail(String(d.studentEmail || '')),
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    evidenceUrl: String(d.evidenceUrl || d.evidenceReference || d.driveUrl || ''),
    evidenceType: d.evidenceType ? String(d.evidenceType) : 'Link',
    submissionKind:
      d.submissionKind === 'REVIEW_MILESTONE' || d.submissionKind === 'PROJECT_EVIDENCE'
        ? d.submissionKind
        : undefined,
    submissionDate: String(d.submissionDate || ''),
    submissionStatus: normalizeSubmissionStatus(d.submissionStatus),
    guideDecision: normalizeGuideDecision(d.guideDecision),
    guideRemarks: d.guideRemarks ? String(d.guideRemarks) : '',
    reviewedBy: d.reviewedBy ? String(d.reviewedBy) : '',
    submittedAt: tsToIso(d.submittedAt),
    verifiedAt: tsToIso(d.verifiedAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function mapStudentMilestoneRow(d: Record<string, unknown>): StudentMilestoneRecord {
  return {
    smId: String(d.smId),
    studentId: String(d.studentId || ''),
    studentEmail: normalizeEmail(String(d.studentEmail || '')),
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    milestoneId: String(d.milestoneId || '').trim(),
    evidenceReference: d.evidenceReference ? String(d.evidenceReference) : '',
    status: normalizeMilestoneStatus(d.status),
    guideRemarks: d.guideRemarks ? String(d.guideRemarks) : '',
    reviewedBy: d.reviewedBy ? String(d.reviewedBy) : '',
    submittedAt: tsToIso(d.submittedAt),
    updatedAt: tsToIso(d.updatedAt),
  };
}

function mapProgressRow(d: Record<string, unknown>): ProgressUpdateRecord {
  return {
    updateId: String(d.updateId),
    projectId: d.projectId ? String(d.projectId) : undefined,
    studentId: String(d.studentId),
    studentEmail: normalizeEmail(String(d.studentEmail)),
    facultyId: d.facultyId ? String(d.facultyId) : undefined,
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    weekNo: Number(d.weekNo ?? 1),
    reportingDate: String(d.reportingDate || ''),
    stage: String(d.stage || ''),
    workCompleted: String(d.workCompleted || ''),
    modulesCompleted: d.modulesCompleted ? String(d.modulesCompleted) : '',
    challenges: d.challenges ? String(d.challenges) : '',
    resolution: d.resolution ? String(d.resolution) : '',
    nextPlan: String(d.nextPlan || ''),
    githubUrl: d.githubUrl ? String(d.githubUrl) : '',
    evidenceReference: d.evidenceReference ? String(d.evidenceReference) : '',
    aiToolsUsed: d.aiToolsUsed ? String(d.aiToolsUsed) : 'None',
    studentReportedPct: Number(d.studentReportedPct ?? 0),
    guideVerifiedPct: d.guideVerifiedPct !== undefined ? Number(d.guideVerifiedPct) : undefined,
    verifiedBy: d.verifiedBy ? String(d.verifiedBy) : undefined,
    submittedAt: tsToIso(d.submittedAt),
  };
}

function mapReviewRow(d: Record<string, unknown>): ReviewRecord {
  return {
    reviewId: String(d.reviewId),
    studentId: String(d.studentId),
    studentEmail: normalizeEmail(String(d.studentEmail)),
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    reviewNo: Number(d.reviewNo ?? 1),
    reviewDate: String(d.reviewDate || ''),
    status: (d.status as ReviewStatus) || 'Pending',
    guideRemarks: String(d.guideRemarks || ''),
    strengths: d.strengths ? String(d.strengths) : '',
    corrections: d.corrections ? String(d.corrections) : '',
    nextAction: d.nextAction ? String(d.nextAction) : '',
    nextReviewDate: d.nextReviewDate ? String(d.nextReviewDate) : '',
    verifiedPct: d.verifiedPct !== undefined ? Number(d.verifiedPct) : undefined,
    demoReadyConfirmed: Boolean(d.demoReadyConfirmed),
    reviewedBy: String(d.reviewedBy || ''),
    reviewedAt: tsToIso(d.reviewedAt),
  };
}

function mapPresentationRow(d: Record<string, unknown>): PresentationRecord {
  return {
    presentationId: String(d.presentationId),
    studentId: String(d.studentId),
    studentEmail: normalizeEmail(String(d.studentEmail)),
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    canvaUrl: d.canvaUrl ? String(d.canvaUrl) : '',
    demoUrl: d.demoUrl ? String(d.demoUrl) : '',
    videoUrl: d.videoUrl ? String(d.videoUrl) : '',
    projectEvidenceUrl: d.projectEvidenceUrl ? String(d.projectEvidenceUrl) : '',
    projectEvidenceType: d.projectEvidenceType ? String(d.projectEvidenceType) : '',
    evidenceTitle: d.evidenceTitle ? String(d.evidenceTitle) : '',
    submissionDate: d.submissionDate ? String(d.submissionDate) : '',
    versionNo: Number(d.versionNo ?? 1),
    updatedAt: tsToIso(d.updatedAt),
  };
}

async function listMergedByQueries<T>(
  colName: string,
  constraintSets: QueryConstraint[][],
  mapRow: (data: Record<string, unknown>) => T,
  getKey: (item: T) => string
): Promise<T[]> {
  const results = await Promise.all(
    constraintSets.map((c) => listCollection<T>(colName, c, mapRow))
  );
  const merged = new Map<string, T>();
  for (const list of results) {
    for (const row of list) {
      merged.set(getKey(row), row);
    }
  }
  return Array.from(merged.values());
}

export async function fetchPortalData(user: UserAccount): Promise<PortalSnapshot> {
  const email = normalizeEmail(user.email);
  const isHod = user.role === 'HOD';
  const hodDeptId = (user.departmentId || '').trim();

  if (isHod && (!hodDeptId || hodDeptId === 'DEPT-ALL')) {
    throw new Error(
      `HoD configuration error: your account (${email}) has no valid assigned Department ID.`
    );
  }

  let settings: SystemSettingRecord = { ...DEFAULT_SETTINGS };
  try {
    const cfgSnap = await withFirestoreOfflineRetry(() => getDoc(doc(db, 'settings', 'portal_config')));
    if (cfgSnap.exists()) {
      const d = cfgSnap.data();
      settings = {
        settingKey: String(d.settingKey || 'portal_config'),
        academicYear: String(d.academicYear || DEFAULT_SETTINGS.academicYear),
        semester: String(d.semester || DEFAULT_SETTINGS.semester),
        completionDeadline: String(d.completionDeadline || DEFAULT_SETTINGS.completionDeadline),
        finalDemoDate: String(d.finalDemoDate || DEFAULT_SETTINGS.finalDemoDate),
        onTrackMinVariance: Number(d.onTrackMinVariance ?? DEFAULT_SETTINGS.onTrackMinVariance),
        attentionMinVariance: Number(d.attentionMinVariance ?? DEFAULT_SETTINGS.attentionMinVariance),
        minTeamSize: Math.max(2, Number(d.minTeamSize ?? DEFAULT_SETTINGS.minTeamSize)),
        maxTeamSize: Math.max(2, Number(d.maxTeamSize ?? DEFAULT_SETTINGS.maxTeamSize)),
        reviewCalendar: getActiveReviewCalendar({
          ...DEFAULT_SETTINGS,
          reviewCalendar: Array.isArray(d.reviewCalendar)
            ? (d.reviewCalendar as ReviewCalendarMilestoneItem[])
            : DEFAULT_REVIEW_CALENDAR,
        }),
        evaluationDateOverride: d.evaluationDateOverride ? String(d.evaluationDateOverride) : '',
        updatedBy: String(d.updatedBy || 'system'),
        updatedAt: tsToIso(d.updatedAt),
      };
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, 'settings/portal_config');
  }

  const departments = await listCollection<DepartmentRecord>('departments', [], mapDepartmentRow);
  const resolvedDeptName = resolveDepartmentName(user.departmentId, departments, user.departmentName);
  const enrichedUser: UserAccount = {
    ...user,
    departmentName: resolvedDeptName,
  };
  setActiveAuditActor(enrichedUser);

  if (isHod) {
    const deptDoc = departments.find((d) => d.departmentId === hodDeptId);
    if (deptDoc && deptDoc.activeStatus !== 'ACTIVE') {
      throw new Error(
        `Department ${deptDoc.departmentName} (${deptDoc.departmentId}) is currently INACTIVE. Contact an Administrator.`
      );
    }
  }

  const scopeFilter = (collectionRoleMode: 'standard' | 'faculty' | 'team'): QueryConstraint[] => {
    if (user.role === 'Administrator' || user.role === 'Dean') return [];
    if (isHod) {
      return [where('departmentId', '==', hodDeptId)];
    }
    if (user.role === 'Faculty') {
      if (collectionRoleMode === 'faculty') return [where('email', '==', email)];
      return [where('facultyEmail', '==', email)];
    }
    if (collectionRoleMode === 'team') return [where('memberEmails', 'array-contains', email)];
    return [where('studentEmail', '==', email)];
  };

  const studentsPromise = isHod
    ? listMergedByQueries(
        'students',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapStudentRow,
        (r) => r.studentId
      )
    : listCollection<StudentRecord>('students', scopeFilter('standard'), mapStudentRow);

  const facultyPromise =
    user.role === 'Student'
      ? Promise.resolve<FacultyRecord[]>([])
      : listCollection<FacultyRecord>('faculty', scopeFilter('faculty'), (d) => ({
          facultyId: String(d.facultyId),
          facultyName: String(d.facultyName),
          email: normalizeEmail(String(d.email)),
          designation: String(d.designation),
          departmentId: String(d.departmentId),
          hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
          activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
          createdAt: tsToIso(d.createdAt),
          updatedAt: tsToIso(d.updatedAt),
        }));

  const classesPromise =
    user.role === 'Student'
      ? Promise.resolve<ClassRecord[]>([])
      : listCollection<ClassRecord>('classes', scopeFilter('standard'), (d) => ({
          classId: String(d.classId),
          className: String(d.className),
          departmentId: String(d.departmentId),
          academicYear: d.academicYear ? String(d.academicYear) : undefined,
          semester: d.semester ? String(d.semester) : undefined,
          section: String(d.section),
          facultyId: d.facultyId ? String(d.facultyId) : undefined,
          facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
          hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
          createdAt: tsToIso(d.createdAt),
          updatedAt: tsToIso(d.updatedAt),
        }));

  const projectsPromise = isHod
    ? listMergedByQueries(
        'projects',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapProjectRow,
        (r) => r.projectId
      )
    : listCollection<ProjectRecord>('projects', scopeFilter('standard'), mapProjectRow);

  const teamsPromise =
    user.role === 'Student'
      ? Promise.all([
          listCollection<ProjectTeamRecord>('project_teams', [where('memberEmails', 'array-contains', email)], mapTeamRow),
          listCollection<ProjectTeamRecord>('project_teams', [where('invitedEmails', 'array-contains', email)], mapTeamRow),
        ]).then(([memberTeams, invitedTeams]) => {
          const merged = new Map<string, ProjectTeamRecord>();
          for (const t of [...memberTeams, ...invitedTeams]) {
            merged.set(t.teamId, t);
          }
          return Array.from(merged.values());
        })
      : listCollection<ProjectTeamRecord>('project_teams', scopeFilter('team'), mapTeamRow);

  const updatesPromise = isHod
    ? listMergedByQueries(
        'progress_updates',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapProgressRow,
        (r) => r.updateId
      )
    : listCollection<ProgressUpdateRecord>('progress_updates', scopeFilter('standard'), mapProgressRow);

  const reviewsPromise = isHod
    ? listMergedByQueries(
        'reviews',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapReviewRow,
        (r) => r.reviewId
      )
    : listCollection<ReviewRecord>('reviews', scopeFilter('standard'), mapReviewRow);

  const msSubPromise = isHod
    ? listMergedByQueries(
        'milestone_submissions',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapMilestoneSubmissionRow,
        (r) => r.submissionId
      )
    : listCollection<MilestoneSubmissionRecord>(
        'milestone_submissions',
        scopeFilter('standard'),
        mapMilestoneSubmissionRow
      );

  const smPromise = isHod
    ? listMergedByQueries(
        'student_milestones',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapStudentMilestoneRow,
        (r) => r.smId
      )
    : listCollection<StudentMilestoneRecord>('student_milestones', scopeFilter('standard'), mapStudentMilestoneRow);

  const presPromise = isHod
    ? listMergedByQueries(
        'presentations',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapPresentationRow,
        (r) => r.presentationId
      )
    : listCollection<PresentationRecord>('presentations', scopeFilter('standard'), mapPresentationRow);

  const mapGenReportRow = (d: Record<string, unknown>): GeneratedReportRecord => ({
    reportId: String(d.reportId),
    studentId: String(d.studentId),
    studentEmail: normalizeEmail(String(d.studentEmail)),
    facultyEmail: d.facultyEmail ? normalizeEmail(String(d.facultyEmail)) : undefined,
    hodEmail: d.hodEmail ? normalizeEmail(String(d.hodEmail)) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    reviewNo: Number(d.reviewNo ?? 1),
    generatedAt: tsToIso(d.generatedAt),
    generatedBy: String(d.generatedBy || ''),
    fileName: String(d.fileName || ''),
    snapshot: (d.snapshot as Record<string, unknown>) || {},
  });

  const reportsPromise = isHod
    ? listMergedByQueries(
        'generated_reports',
        [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', email)]],
        mapGenReportRow,
        (r) => r.reportId
      )
    : listCollection<GeneratedReportRecord>('generated_reports', scopeFilter('standard'), mapGenReportRow);

  const deptReportsPromise =
    user.role === 'Administrator' || user.role === 'Dean' || isHod
      ? listCollection<DepartmentReportRecord>(
          'department_reports',
          isHod ? [where('departmentId', '==', hodDeptId)] : [],
          (d) => ({
            reportId: String(d.reportId),
            departmentId: String(d.departmentId),
            departmentName: String(d.departmentName || d.departmentId),
            academicYear: String(d.academicYear || ''),
            semester: String(d.semester || ''),
            generatedAt: tsToIso(d.generatedAt),
            generatedBy: normalizeEmail(String(d.generatedBy || '')),
            generatedByName: d.generatedByName ? String(d.generatedByName) : undefined,
            fileName: String(d.fileName || ''),
            snapshot: (d.snapshot as Record<string, unknown>) || {},
          })
        )
      : Promise.resolve<DepartmentReportRecord[]>([]);

  const usersPromise =
    user.role === 'Administrator'
      ? listCollection<UserAccount>('users', [], (d) => ({
          uid: String(d.uid),
          email: normalizeEmail(String(d.email)),
          displayName: String(d.displayName),
          role: d.role as UserRole,
          departmentId: String(d.departmentId || ''),
          departmentName: d.departmentName ? String(d.departmentName) : undefined,
          activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
          studentId: d.studentId ? String(d.studentId) : undefined,
          facultyId: d.facultyId ? String(d.facultyId) : undefined,
          classId: d.classId ? String(d.classId) : undefined,
          createdAt: tsToIso(d.createdAt),
          updatedAt: tsToIso(d.updatedAt),
        }))
      : Promise.resolve<UserAccount[]>([]);

  const invitesPromise =
    user.role === 'Administrator'
      ? listCollection<UserInvite>('user_invites', [], (d) => ({
          inviteId: String(d.inviteId),
          email: normalizeEmail(String(d.email)),
          displayName: String(d.displayName),
          role: d.role as UserRole,
          departmentId: String(d.departmentId || ''),
          departmentName: d.departmentName ? String(d.departmentName) : undefined,
          activeStatus: (d.activeStatus as ActiveStatus) || 'ACTIVE',
          studentId: d.studentId ? String(d.studentId) : undefined,
          facultyId: d.facultyId ? String(d.facultyId) : undefined,
          classId: d.classId ? String(d.classId) : undefined,
          createdAt: tsToIso(d.createdAt),
          updatedAt: tsToIso(d.updatedAt),
        }))
      : Promise.resolve<UserInvite[]>([]);

  const mapImportLogRow = (d: Record<string, unknown>): ImportLogRecord => ({
    importId: String(d.importId),
    importedBy: String(d.importedBy),
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    importType: d.importType as 'students' | 'faculty' | 'projects',
    fileName: String(d.fileName),
    totalRows: Number(d.totalRows ?? 0),
    validCount: Number(d.validCount ?? 0),
    invalidCount: Number(d.invalidCount ?? 0),
    duplicateCount: Number(d.duplicateCount ?? 0),
    insertedCount: Number(d.insertedCount ?? 0),
    createdAt: tsToIso(d.createdAt),
  });

  const importLogsPromise =
    user.role === 'Administrator' || user.role === 'Dean'
      ? listCollection<ImportLogRecord>('import_logs', [], mapImportLogRow)
      : isHod
        ? listMergedByQueries(
            'import_logs',
            [[where('departmentId', '==', hodDeptId)], [where('importedBy', '==', email)]],
            mapImportLogRow,
            (r) => r.importId
          )
        : Promise.resolve<ImportLogRecord[]>([]);

  const mapAuditRow = (d: Record<string, unknown>): AuditLogRecord => ({
    auditId: String(d.auditId),
    actorEmail: normalizeEmail(String(d.actorEmail)),
    actorName: d.actorName ? String(d.actorName) : undefined,
    actorRole: d.actorRole ? String(d.actorRole) : undefined,
    departmentId: d.departmentId ? String(d.departmentId) : undefined,
    departmentName: d.departmentName ? String(d.departmentName) : undefined,
    action: String(d.action),
    entityType: String(d.entityType),
    entityId: String(d.entityId),
    summary: String(d.summary),
    timestamp: tsToIso(d.timestamp),
  });

  const auditLogsPromise =
    user.role === 'Administrator' || user.role === 'Dean'
      ? listCollection<AuditLogRecord>('audit_logs', [], mapAuditRow)
      : isHod
        ? listMergedByQueries(
            'audit_logs',
            [[where('departmentId', '==', hodDeptId)], [where('actorEmail', '==', email)]],
            mapAuditRow,
            (r) => r.auditId
          )
        : Promise.resolve<AuditLogRecord[]>([]);

  const [
    rawStudents,
    faculty,
    classes,
    rawProjects,
    teams,
    rawProgressUpdates,
    rawReviews,
    rawMilestoneSubmissions,
    rawStudentMilestones,
    rawPresentations,
    rawGeneratedReports,
    departmentReports,
    users,
    invites,
    importLogs,
    rawAuditLogs,
  ] = await Promise.all([
    studentsPromise,
    facultyPromise,
    classesPromise,
    projectsPromise,
    teamsPromise,
    updatesPromise,
    reviewsPromise,
    msSubPromise,
    smPromise,
    presPromise,
    reportsPromise,
    deptReportsPromise,
    usersPromise,
    invitesPromise,
    importLogsPromise,
    auditLogsPromise,
  ]);

  const students = isHod
    ? rawStudents.filter((s) => s.departmentId === hodDeptId || (!s.departmentId && normalizeEmail(s.hodEmail) === email))
    : rawStudents;
  const deptStudentIdSet = new Set(students.map((s) => s.studentId).filter(Boolean));
  const deptStudentEmailSet = new Set(students.map((s) => normalizeEmail(s.studentEmail)).filter(Boolean));
  const belongToHodDept = (row: { studentId?: string; studentEmail?: string; departmentId?: string }) =>
    !isHod ||
    row.departmentId === hodDeptId ||
    (Boolean(row.studentId) && deptStudentIdSet.has(row.studentId!)) ||
    (Boolean(row.studentEmail) && deptStudentEmailSet.has(normalizeEmail(row.studentEmail)));

  const projects = rawProjects.filter(belongToHodDept);
  const progressUpdates = rawProgressUpdates.filter(belongToHodDept);
  const reviews = rawReviews.filter(belongToHodDept);
  const milestoneSubmissions = rawMilestoneSubmissions.filter(belongToHodDept);
  const studentMilestones = rawStudentMilestones.filter(belongToHodDept);
  const presentations = rawPresentations.filter(belongToHodDept);
  const generatedReports = rawGeneratedReports.filter(belongToHodDept);
  const auditLogs = isHod
    ? rawAuditLogs.filter((a) => a.departmentId === hodDeptId || (!a.departmentId && a.actorEmail === email))
    : rawAuditLogs;

  return {
    user: enrichedUser,
    settings,
    departments,
    users,
    invites,
    classes,
    faculty,
    students,
    projects,
    teams,
    progressUpdates,
    reviews,
    milestoneSubmissions,
    studentMilestones,
    presentations,
    generatedReports,
    departmentReports,
    importLogs,
    auditLogs,
  };
}

export interface ReportQueryFilterSpec {
  field: string;
  op: '==' | 'array-contains';
  value: string;
}

export function getReportQueryFilterSpec(
  role: UserRole,
  actorEmail: string,
  hodDeptId: string,
  studentEmail: string,
  collectionMode: 'standard' | 'team'
): ReportQueryFilterSpec {
  const cleanActor = normalizeEmail(actorEmail);
  const cleanStudent = normalizeEmail(studentEmail);
  if (role === 'Faculty') {
    return { field: 'facultyEmail', op: '==', value: cleanActor };
  }
  if (role === 'HOD') {
    return { field: 'departmentId', op: '==', value: hodDeptId.trim() };
  }
  if (collectionMode === 'team') {
    return { field: 'memberEmails', op: 'array-contains', value: cleanStudent };
  }
  return { field: 'studentEmail', op: '==', value: cleanStudent };
}

function buildReportQueryConstraints(
  actor: Pick<UserAccount, 'role' | 'email' | 'departmentId'> | null | undefined,
  studentEmail: string,
  collectionMode: 'standard' | 'team'
): QueryConstraint[] {
  const role: UserRole = actor?.role || 'Student';
  const spec = getReportQueryFilterSpec(
    role,
    actor?.email || studentEmail,
    actor?.departmentId || '',
    studentEmail,
    collectionMode
  );
  if (!spec.value) {
    return [where(collectionMode === 'team' ? 'memberEmails' : 'studentEmail', spec.op, normalizeEmail(studentEmail))];
  }
  return [where(spec.field, spec.op, spec.value)];
}

async function tryGetDocById<T>(
  colName: string,
  docId: string | undefined | null,
  mapRow: (data: Record<string, unknown>) => T
): Promise<T | null> {
  const cleanId = String(docId || '').trim();
  if (!cleanId) return null;
  try {
    const snap = await withFirestoreOfflineRetry(() => getDoc(doc(db, colName, cleanId)));
    if (snap.exists()) {
      return mapRow(snap.data() as Record<string, unknown>);
    }
  } catch {
    // Fall back to scoped collection query if direct doc lookup is unavailable
  }
  return null;
}

export async function fetchStudentReportProfile(
  studentEmail: string,
  actor?: Pick<UserAccount, 'role' | 'email' | 'departmentId'> | null,
  studentId?: string
): Promise<StudentRecord | null> {
  const email = normalizeEmail(studentEmail);
  const direct = await tryGetDocById<StudentRecord>('students', studentId, mapStudentRow);
  if (direct) return direct;
  const rows = await listCollection<StudentRecord>(
    'students',
    buildReportQueryConstraints(actor, email, 'standard'),
    mapStudentRow
  );
  return (
    (studentId ? rows.find((r) => r.studentId === studentId) : undefined) ||
    rows.find((r) => normalizeEmail(r.studentEmail) === email) ||
    null
  );
}

export async function fetchStudentReportProject(
  studentEmail: string,
  actor?: Pick<UserAccount, 'role' | 'email' | 'departmentId'> | null,
  studentId?: string,
  projectId?: string
): Promise<ProjectRecord | null> {
  const email = normalizeEmail(studentEmail);
  const direct = await tryGetDocById<ProjectRecord>('projects', projectId, mapProjectRow);
  if (direct) return direct;
  const rows = await listCollection<ProjectRecord>(
    'projects',
    buildReportQueryConstraints(actor, email, 'standard'),
    mapProjectRow
  );
  return (
    (studentId ? rows.find((r) => r.studentId === studentId) : undefined) ||
    rows.find((r) => normalizeEmail(r.studentEmail) === email) ||
    null
  );
}

export async function fetchStudentReportTeam(
  studentEmail: string,
  actor?: Pick<UserAccount, 'role' | 'email' | 'departmentId'> | null,
  activeTeamId?: string,
  projectTeamId?: string
): Promise<ProjectTeamRecord[]> {
  const email = normalizeEmail(studentEmail);
  const rows = await listCollection<ProjectTeamRecord>(
    'project_teams',
    buildReportQueryConstraints(actor, email, 'team'),
    mapTeamRow
  );
  return rows.filter(
    (t) =>
      (Boolean(activeTeamId) && t.teamId === activeTeamId) ||
      (Boolean(projectTeamId) && t.teamId === projectTeamId) ||
      (Array.isArray(t.memberEmails) && t.memberEmails.map(normalizeEmail).includes(email))
  );
}

export async function fetchStudentReportProgressAndEvidence(
  studentEmail: string,
  actor?: Pick<UserAccount, 'role' | 'email' | 'departmentId'> | null,
  studentId?: string
): Promise<{
  progressUpdates: ProgressUpdateRecord[];
  reviews: ReviewRecord[];
  milestoneSubmissions: MilestoneSubmissionRecord[];
  studentMilestones: StudentMilestoneRecord[];
  presentations: PresentationRecord[];
}> {
  const email = normalizeEmail(studentEmail);
  const matchesTargetStudent = (sid?: string, sEmail?: string): boolean =>
    (Boolean(studentId) && sid === studentId) ||
    (Boolean(sEmail) && normalizeEmail(sEmail) === email);

  const isHod = actor?.role === 'HOD' && Boolean((actor.departmentId || '').trim());
  const hodDeptId = (actor?.departmentId || '').trim();
  const actorEmail = normalizeEmail(actor?.email);
  const stdConstraints = buildReportQueryConstraints(actor, email, 'standard');

  const [rawUpdates, rawReviews, rawSubmissions, rawStudentMilestones, rawPresentations] = await Promise.all([
    isHod
      ? listMergedByQueries(
          'progress_updates',
          [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', actorEmail)]],
          mapProgressRow,
          (r) => r.updateId
        )
      : listCollection<ProgressUpdateRecord>('progress_updates', stdConstraints, mapProgressRow),
    isHod
      ? listMergedByQueries(
          'reviews',
          [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', actorEmail)]],
          mapReviewRow,
          (r) => r.reviewId
        )
      : listCollection<ReviewRecord>('reviews', stdConstraints, mapReviewRow),
    isHod
      ? listMergedByQueries(
          'milestone_submissions',
          [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', actorEmail)]],
          mapMilestoneSubmissionRow,
          (r) => r.submissionId
        )
      : listCollection<MilestoneSubmissionRecord>('milestone_submissions', stdConstraints, mapMilestoneSubmissionRow),
    isHod
      ? listMergedByQueries(
          'student_milestones',
          [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', actorEmail)]],
          mapStudentMilestoneRow,
          (r) => r.smId
        )
      : listCollection<StudentMilestoneRecord>('student_milestones', stdConstraints, mapStudentMilestoneRow),
    isHod
      ? listMergedByQueries(
          'presentations',
          [[where('departmentId', '==', hodDeptId)], [where('hodEmail', '==', actorEmail)]],
          mapPresentationRow,
          (r) => r.presentationId
        )
      : listCollection<PresentationRecord>('presentations', stdConstraints, mapPresentationRow),
  ]);

  return {
    progressUpdates: rawUpdates.filter((r) => matchesTargetStudent(r.studentId, r.studentEmail)),
    reviews: rawReviews.filter((r) => matchesTargetStudent(r.studentId, r.studentEmail)),
    milestoneSubmissions: rawSubmissions.filter((r) => matchesTargetStudent(r.studentId, r.studentEmail)),
    studentMilestones: rawStudentMilestones.filter((r) => matchesTargetStudent(r.studentId, r.studentEmail)),
    presentations: rawPresentations.filter((r) => matchesTargetStudent(r.studentId, r.studentEmail)),
  };
}

export async function refreshLiveStudentReportSnapshot(
  snapshot: PortalSnapshot,
  student: StudentRecord,
  actor?: UserAccount
): Promise<{ snapshot: PortalSnapshot; student: StudentRecord }> {
  const effectiveActor = actor || snapshot.user;
  const email = normalizeEmail(student.studentEmail);
  const existingPrj = snapshot.projects.find(
    (p) => p.studentId === student.studentId || normalizeEmail(p.studentEmail) === email
  );

  const [freshProfile, freshProject, freshTeams, freshProgress] = await Promise.all([
    fetchStudentReportProfile(email, effectiveActor, student.studentId),
    fetchStudentReportProject(email, effectiveActor, student.studentId, existingPrj?.projectId),
    fetchStudentReportTeam(email, effectiveActor, student.activeTeamId, existingPrj?.teamId),
    fetchStudentReportProgressAndEvidence(email, effectiveActor, student.studentId),
  ]);

  const liveStudent = freshProfile || student;
  const liveEmail = normalizeEmail(liveStudent.studentEmail);
  const matchesStudent = (sid?: string, sEmail?: string): boolean =>
    (Boolean(sid) && sid === liveStudent.studentId) ||
    (Boolean(sEmail) && normalizeEmail(sEmail) === liveEmail);

  const nextStudents = snapshot.students.some((s) => matchesStudent(s.studentId, s.studentEmail))
    ? snapshot.students.map((s) => (matchesStudent(s.studentId, s.studentEmail) ? liveStudent : s))
    : [...snapshot.students, liveStudent];

  const remainingProjects = snapshot.projects.filter((p) => !matchesStudent(p.studentId, p.studentEmail));
  const resolvedProject = freshProject || existingPrj || null;
  const nextProjects = resolvedProject ? [...remainingProjects, resolvedProject] : remainingProjects;

  const remainingTeams = snapshot.teams.filter(
    (t) =>
      t.teamId !== liveStudent.activeTeamId &&
      t.teamId !== resolvedProject?.teamId &&
      !(Array.isArray(t.memberEmails) && t.memberEmails.map(normalizeEmail).includes(liveEmail))
  );
  const nextTeams = [...remainingTeams, ...freshTeams];

  const nextUpdates = [
    ...snapshot.progressUpdates.filter((u) => !matchesStudent(u.studentId, u.studentEmail)),
    ...freshProgress.progressUpdates,
  ];
  const nextReviews = [
    ...snapshot.reviews.filter((r) => !matchesStudent(r.studentId, r.studentEmail)),
    ...freshProgress.reviews,
  ];
  const nextSubmissions = [
    ...snapshot.milestoneSubmissions.filter((m) => !matchesStudent(m.studentId, m.studentEmail)),
    ...freshProgress.milestoneSubmissions,
  ];
  const nextStudentMilestones = [
    ...snapshot.studentMilestones.filter((m) => !matchesStudent(m.studentId, m.studentEmail)),
    ...freshProgress.studentMilestones,
  ];
  const nextPresentations = [
    ...snapshot.presentations.filter((p) => !matchesStudent(p.studentId, p.studentEmail)),
    ...freshProgress.presentations,
  ];

  return {
    student: liveStudent,
    snapshot: {
      ...snapshot,
      students: nextStudents,
      projects: nextProjects,
      teams: nextTeams,
      progressUpdates: nextUpdates,
      reviews: nextReviews,
      milestoneSubmissions: nextSubmissions,
      studentMilestones: nextStudentMilestones,
      presentations: nextPresentations,
    },
  };
}

export function getEffectiveMilestoneState(
  milestoneId: string,
  studentId: string,
  submissions: MilestoneSubmissionRecord[],
  legacyMilestones: StudentMilestoneRecord[],
  studentEmail?: string
): {
  status: MilestoneStatus;
  statusLabel: string;
  latestSubmission: MilestoneSubmissionRecord | null;
  allSubmissions: MilestoneSubmissionRecord[];
  evidenceUrl: string;
  guideRemarks: string;
  submissionDate: string;
  reviewedBy: string;
} {
  const targetMs = milestoneId.trim().toUpperCase();
  const targetSid = studentId.trim();
  const targetEmail = studentEmail ? normalizeEmail(studentEmail) : '';

  const matchesRecord = (recSid?: string, recEmail?: string, recMs?: string): boolean => {
    if ((recMs || '').trim().toUpperCase() !== targetMs) return false;
    if (targetSid && (recSid || '').trim() === targetSid) return true;
    if (targetEmail && recEmail && normalizeEmail(recEmail) === targetEmail) return true;
    return false;
  };

  const sortTimestamp = (s: MilestoneSubmissionRecord): string =>
    s.submittedAt || s.updatedAt || s.submissionDate || '';

  const allSubmissions = submissions
    .filter(
      (s) =>
        s.submissionKind !== 'PROJECT_EVIDENCE' &&
        matchesRecord(s.studentId, s.studentEmail, s.milestoneId)
    )
    .sort((a, b) => sortTimestamp(b).localeCompare(sortTimestamp(a)));

  if (allSubmissions.length > 0) {
    const latest = allSubmissions[0];
    const resolvedUrl =
      latest.evidenceUrl.trim() ||
      allSubmissions.find((s) => s.evidenceUrl.trim().length > 0)?.evidenceUrl.trim() ||
      '';
    const effectiveStatus: MilestoneStatus =
      latest.guideDecision === 'Approved'
        ? 'Approved'
        : latest.guideDecision === 'Revision Required'
          ? 'Revision Required'
          : 'Submitted';
    const statusLabel =
      effectiveStatus === 'Approved'
        ? 'Approved'
        : effectiveStatus === 'Revision Required'
          ? 'Revision Required'
          : 'Submitted / Awaiting Evaluation';
    return {
      status: effectiveStatus,
      statusLabel,
      latestSubmission: latest,
      allSubmissions,
      evidenceUrl: resolvedUrl,
      guideRemarks: latest.guideRemarks || '',
      submissionDate: latest.submissionDate || latest.submittedAt?.slice(0, 10) || latest.updatedAt?.slice(0, 10) || '',
      reviewedBy: latest.reviewedBy || '',
    };
  }

  const legacy = legacyMilestones.find((sm) => matchesRecord(sm.studentId, sm.studentEmail, sm.milestoneId));
  if (legacy) {
    const hasEvidence = Boolean((legacy.evidenceReference || '').trim());
    const effectiveStatus: MilestoneStatus =
      legacy.status === 'Pending' && hasEvidence ? 'Submitted' : legacy.status;
    const statusLabel =
      effectiveStatus === 'Approved'
        ? 'Approved'
        : effectiveStatus === 'Revision Required'
          ? 'Revision Required'
          : effectiveStatus === 'Submitted' || hasEvidence
            ? 'Submitted / Awaiting Evaluation'
            : 'Pending Submission';
    return {
      status: effectiveStatus,
      statusLabel,
      latestSubmission: null,
      allSubmissions: [],
      evidenceUrl: legacy.evidenceReference || '',
      guideRemarks: legacy.guideRemarks || '',
      submissionDate: legacy.submittedAt?.slice(0, 10) || legacy.updatedAt?.slice(0, 10) || '',
      reviewedBy: legacy.reviewedBy || '',
    };
  }

  return {
    status: 'Pending',
    statusLabel: 'Pending Submission',
    latestSubmission: null,
    allSubmissions: [],
    evidenceUrl: '',
    guideRemarks: '',
    submissionDate: '',
    reviewedBy: '',
  };
}

export function getTargetPctForSettings(settings: SystemSettingRecord): { targetPct: number; evalDate: string } {
  const override = (settings.evaluationDateOverride || '').trim();
  const evalDate = override || new Date().toISOString().slice(0, 10);
  const calendar = getActiveReviewCalendar(settings);
  let targetPct = 0;
  for (const cp of calendar) {
    if (evalDate >= cp.reviewDate) {
      targetPct = cp.targetPct;
    }
  }
  return { targetPct, evalDate };
}

export function computeTrackingStatus(
  verifiedPct: number,
  targetPct: number,
  settings: SystemSettingRecord
): { label: string; color: string; variance: number } {
  const variance = Math.round((verifiedPct - targetPct) * 100) / 100;
  if (variance >= settings.onTrackMinVariance) {
    return { label: 'On Track', color: 'green', variance };
  }
  if (variance >= settings.attentionMinVariance) {
    return { label: 'Attention', color: 'amber', variance };
  }
  return { label: 'Critical', color: 'red', variance };
}

/* ---------------- CRUD & Workflow Mutations ---------------- */

export async function createOrUpdateDepartment(
  actor: UserAccount,
  input: {
    departmentId: string;
    departmentName: string;
    departmentCode?: string;
    hodEmail?: string;
    activeStatus: ActiveStatus;
  },
  isNew: boolean
): Promise<string> {
  if (actor.role !== 'Administrator') {
    throw new Error('Only Administrators can create or update departments.');
  }
  const departmentId = cleanSafeId(input.departmentId);
  const departmentName = input.departmentName.trim();
  if (!departmentId || !departmentName) {
    throw new Error('Department ID and Department Name are required.');
  }
  const path = `departments/${departmentId}`;
  const docData = stripEmpty({
    departmentId,
    departmentName,
    departmentCode: input.departmentCode?.trim() || undefined,
    hodEmail: input.hodEmail ? normalizeEmail(input.hodEmail) : undefined,
    activeStatus: input.activeStatus || 'ACTIVE',
    updatedAt: serverTimestamp(),
  });
  try {
    if (isNew) {
      await setDoc(doc(db, 'departments', departmentId), {
        ...docData,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'departments', departmentId), docData);
    }
    cachedDepartmentNames.set(departmentId, departmentName);
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }
  await recordAuditLog(
    actor.email,
    isNew ? 'CREATE_DEPARTMENT' : 'UPDATE_DEPARTMENT',
    'departments',
    departmentId,
    `${isNew ? 'Created' : 'Updated'} department ${departmentName} (${departmentId}).`,
    { departmentId, departmentName }
  );
  return departmentId;
}

export async function createOrUpdateStudent(
  actor: UserAccount,
  input: {
    studentId?: string;
    registerNo: string;
    studentName: string;
    email: string;
    programme: string;
    year: string;
    section: string;
    departmentId: string;
    classId?: string;
    facultyId?: string;
    facultyEmail?: string;
    hodEmail?: string;
    activeStatus: ActiveStatus;
  },
  isNew: boolean
): Promise<string> {
  const email = normalizeEmail(input.email);
  const studentId = cleanSafeId(input.studentId || makeRecordId('STU'));
  const path = `students/${studentId}`;
  const departmentId =
    actor.role === 'HOD' ? actor.departmentId : input.departmentId.trim();
  if (!departmentId) {
    throw new Error('Department ID is required.');
  }
  if (actor.role === 'HOD' && input.departmentId.trim() && input.departmentId.trim() !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only manage students in ${actor.departmentId}.`);
  }

  const docData = stripEmpty({
    studentId,
    registerNo: input.registerNo.trim(),
    studentName: input.studentName.trim(),
    email,
    studentEmail: email,
    programme: input.programme.trim(),
    year: input.year.trim(),
    section: input.section.trim(),
    departmentId,
    classId: input.classId?.trim() || undefined,
    facultyId: input.facultyId?.trim() || undefined,
    facultyEmail: input.facultyEmail ? normalizeEmail(input.facultyEmail) : undefined,
    hodEmail: input.hodEmail ? normalizeEmail(input.hodEmail) : undefined,
    activeStatus: input.activeStatus,
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    if (isNew) {
      batch.set(doc(db, 'students', studentId), {
        ...docData,
        createdAt: serverTimestamp(),
      });
    } else {
      batch.update(doc(db, 'students', studentId), docData);
    }

    const inviteRef = doc(db, 'user_invites', email);
    const invSnap = await getDoc(inviteRef);
    if (invSnap.exists()) {
      batch.update(inviteRef, stripEmpty({
        displayName: input.studentName.trim(),
        role: 'Student',
        departmentId,
        activeStatus: input.activeStatus,
        studentId,
        classId: input.classId?.trim() || undefined,
        updatedAt: serverTimestamp(),
      }));
    } else {
      batch.set(inviteRef, stripEmpty({
        inviteId: email,
        email,
        displayName: input.studentName.trim(),
        role: 'Student',
        departmentId,
        activeStatus: input.activeStatus,
        studentId,
        classId: input.classId?.trim() || undefined,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      }));
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }

  await recordAuditLog(
    actor.email,
    isNew ? 'CREATE_STUDENT' : 'UPDATE_STUDENT',
    'students',
    studentId,
    `${isNew ? 'Added' : 'Updated'} student ${input.registerNo} (${email}) in ${departmentId}.`,
    { departmentId }
  );
  return studentId;
}

export async function createOrUpdateFaculty(
  actor: UserAccount,
  input: {
    facultyId?: string;
    facultyName: string;
    email: string;
    designation: string;
    departmentId: string;
    hodEmail?: string;
    activeStatus: ActiveStatus;
  },
  isNew: boolean
): Promise<string> {
  const email = normalizeEmail(input.email);
  const facultyId = cleanSafeId(input.facultyId || makeRecordId('FAC'));
  const path = `faculty/${facultyId}`;
  const departmentId =
    actor.role === 'HOD' ? actor.departmentId : input.departmentId.trim();
  if (!departmentId) {
    throw new Error('Department ID is required.');
  }
  if (actor.role === 'HOD' && input.departmentId.trim() && input.departmentId.trim() !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only manage faculty in ${actor.departmentId}.`);
  }

  const docData = stripEmpty({
    facultyId,
    facultyName: input.facultyName.trim(),
    email,
    designation: input.designation.trim(),
    departmentId,
    hodEmail: input.hodEmail ? normalizeEmail(input.hodEmail) : undefined,
    activeStatus: input.activeStatus,
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    if (isNew) {
      batch.set(doc(db, 'faculty', facultyId), {
        ...docData,
        createdAt: serverTimestamp(),
      });
    } else {
      batch.update(doc(db, 'faculty', facultyId), docData);
    }

    const inviteRef = doc(db, 'user_invites', email);
    const invSnap = await getDoc(inviteRef);
    if (invSnap.exists()) {
      batch.update(inviteRef, {
        displayName: input.facultyName.trim(),
        role: 'Faculty',
        departmentId,
        activeStatus: input.activeStatus,
        facultyId,
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.set(inviteRef, {
        inviteId: email,
        email,
        displayName: input.facultyName.trim(),
        role: 'Faculty',
        departmentId,
        activeStatus: input.activeStatus,
        facultyId,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }

  await recordAuditLog(
    actor.email,
    isNew ? 'CREATE_FACULTY' : 'UPDATE_FACULTY',
    'faculty',
    facultyId,
    `${isNew ? 'Added' : 'Updated'} faculty ${input.facultyName} (${email}) in ${departmentId}.`,
    { departmentId }
  );
  return facultyId;
}

export async function createOrUpdateClass(
  actor: UserAccount,
  input: {
    classId?: string;
    className: string;
    departmentId: string;
    academicYear?: string;
    semester?: string;
    section: string;
    facultyId?: string;
    facultyEmail?: string;
    hodEmail?: string;
  },
  isNew: boolean
): Promise<string> {
  if (actor.role === 'HOD') {
    throw new Error('Class & Section upload is disabled in the HoD Portal.');
  }
  const departmentId = input.departmentId.trim();
  if (!departmentId) {
    throw new Error('Department ID is required when creating a class.');
  }
  const classId = cleanSafeId(input.classId || makeRecordId('CLS'));
  const path = `classes/${classId}`;

  const docData = stripEmpty({
    classId,
    className: input.className.trim(),
    departmentId,
    academicYear: input.academicYear?.trim() || '2026-2027',
    semester: input.semester?.trim() || 'Sem VI',
    section: input.section.trim(),
    facultyId: input.facultyId?.trim() || undefined,
    facultyEmail: input.facultyEmail ? normalizeEmail(input.facultyEmail) : undefined,
    hodEmail: input.hodEmail ? normalizeEmail(input.hodEmail) : undefined,
    updatedAt: serverTimestamp(),
  });

  try {
    if (isNew) {
      await setDoc(doc(db, 'classes', classId), {
        ...docData,
        createdAt: serverTimestamp(),
      });
    } else {
      await updateDoc(doc(db, 'classes', classId), docData);
    }
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }

  await recordAuditLog(
    actor.email,
    isNew ? 'CREATE_CLASS' : 'UPDATE_CLASS',
    'classes',
    classId,
    `${isNew ? 'Created' : 'Updated'} class ${input.className} (Sec ${input.section}).`,
    { departmentId }
  );
  return classId;
}

export async function assignGuideToStudent(
  actor: UserAccount,
  student: StudentRecord,
  faculty: FacultyRecord,
  project?: ProjectRecord
): Promise<void> {
  if (actor.role === 'HOD' && (student.departmentId !== actor.departmentId || faculty.departmentId !== actor.departmentId)) {
    throw new Error(`Department access restricted: HoD can only assign guides within ${actor.departmentId}.`);
  }
  try {
    const batch = writeBatch(db);
    batch.update(doc(db, 'students', student.studentId), {
      facultyId: faculty.facultyId,
      facultyEmail: faculty.email,
      updatedAt: serverTimestamp(),
    });
    if (project) {
      batch.update(doc(db, 'projects', project.projectId), {
        facultyId: faculty.facultyId,
        facultyEmail: faculty.email,
        updatedAt: serverTimestamp(),
      });
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `students/${student.studentId}`);
  }
  await recordAuditLog(
    actor.email,
    'ASSIGN_GUIDE',
    'students',
    student.studentId,
    `Assigned guide ${faculty.facultyName} (${faculty.email}) to ${student.studentName}.`,
    { departmentId: student.departmentId }
  );
}

export async function createOrUpdateTeam(
  actor: UserAccount,
  input: {
    teamId?: string;
    projectId: string;
    projectTitle?: string;
    teamName: string;
    classId?: string;
    facultyId?: string;
    facultyEmail?: string;
    hodEmail?: string;
    departmentId: string;
    academicYear?: string;
    leaderStudentId: string;
    memberEmails: string[];
    maxTeamSize?: number;
  },
  isNew: boolean
): Promise<string> {
  if (actor.role === 'HOD') {
    throw new Error('Project Teams upload is disabled in the HoD Portal.');
  }
  const departmentId = input.departmentId.trim();
  if (!departmentId) {
    throw new Error('Department ID is required for project teams.');
  }
  const teamId = cleanSafeId(input.teamId || makeRecordId('TEAM'));
  const teamCode = makeTeamCode();
  const path = `project_teams/${teamId}`;
  const maxLimit = Math.max(2, Number(input.maxTeamSize || 3));
  const cleanMembers = Array.from(new Set(input.memberEmails.map(normalizeEmail).filter(Boolean)));
  if (cleanMembers.length === 0) {
    throw new Error('At least one team member email is required.');
  }
  if (cleanMembers.length > maxLimit) {
    throw new Error(`Team cannot exceed configured maximum team size of ${maxLimit} members.`);
  }

  const docData = stripEmpty({
    teamId,
    teamCode,
    projectId: input.projectId,
    projectTitle: input.projectTitle?.trim() || undefined,
    teamName: input.teamName.trim(),
    classId: input.classId?.trim() || undefined,
    facultyId: input.facultyId?.trim() || undefined,
    facultyEmail: input.facultyEmail ? normalizeEmail(input.facultyEmail) : undefined,
    hodEmail: input.hodEmail ? normalizeEmail(input.hodEmail) : undefined,
    departmentId,
    academicYear: input.academicYear?.trim() || DEFAULT_SETTINGS.academicYear,
    leaderStudentId: input.leaderStudentId,
    teamLeaderId: input.leaderStudentId,
    memberEmails: cleanMembers,
    teamSize: cleanMembers.length,
    minTeamSize: 2,
    maxTeamSize: maxLimit,
    membershipStatus: (cleanMembers.length >= 2 ? 'Active' : 'Pending Minimum Members') as TeamMembershipStatus,
    updatedAt: serverTimestamp(),
  });

  try {
    const batch = writeBatch(db);
    if (isNew) {
      batch.set(doc(db, 'project_teams', teamId), {
        ...docData,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'team_codes', teamCode), {
        teamCode,
        teamId,
        departmentId,
        academicYear: input.academicYear?.trim() || DEFAULT_SETTINGS.academicYear,
        active: true,
        createdByEmail: normalizeEmail(actor.email),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } else {
      batch.update(doc(db, 'project_teams', teamId), docData);
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, isNew ? OperationType.CREATE : OperationType.UPDATE, path);
  }

  await recordAuditLog(
    actor.email,
    isNew ? 'CREATE_TEAM' : 'UPDATE_TEAM',
    'project_teams',
    teamId,
    `${isNew ? 'Created' : 'Updated'} team ${input.teamName} (${teamCode}) for project ${input.projectId}.`,
    { departmentId }
  );
  return teamId;
}

export async function createStudentTeam(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  settings: SystemSettingRecord,
  input: {
    teamName: string;
    projectTitle?: string;
    inviteEmailsRaw?: string;
  }
): Promise<{ teamId: string; teamCode: string }> {
  if (student.activeTeamId) {
    throw new Error('You already belong to an active team. Leave your current team before creating a new one.');
  }

  const maxLimit = Math.max(2, Number(settings.maxTeamSize || 3));
  const minSize = Math.max(2, Number(settings.minTeamSize || 2));
  const teamName = input.teamName.trim();
  if (!teamName) throw new Error('Team Name is required.');
  assertMaxLen('Team Name', teamName, 120);
  assertMaxLen('Associated Project Title', input.projectTitle, 240);

  const inviteList = Array.from(
    new Set(
      String(input.inviteEmailsRaw || '')
        .split(/[,\n]+/)
        .map((e) => normalizeEmail(e))
        .filter((e) => e && e !== student.studentEmail)
    )
  );

  if (1 + inviteList.length > maxLimit) {
    throw new Error(
      `Configured maximum team size is ${maxLimit} members (including Team Leader). Remove ${1 + inviteList.length - maxLimit} invitation(s).`
    );
  }

  const teamId = makeRecordId('TEAM');
  const teamCode = makeTeamCode();
  const nowIso = new Date().toISOString();
  const academicYear = settings.academicYear || DEFAULT_SETTINGS.academicYear;

  const memberDetails: TeamMemberDetail[] = [
    {
      studentId: student.studentId,
      registerNo: student.registerNo,
      studentName: student.studentName,
      email: student.studentEmail,
    },
  ];

  const pendingInvites: TeamInvitationItem[] = inviteList.map((email) => ({
    email,
    invitedBy: student.studentEmail,
    invitedAt: nowIso,
    status: 'Pending',
  }));

  const studentDeptId = student.departmentId?.trim();
  if (!studentDeptId) {
    throw new Error('Student record is missing a valid Department ID.');
  }

  try {
    await runTransaction(db, async (tx) => {
      const stuRef = doc(db, 'students', student.studentId);
      const stuSnap = await tx.get(stuRef);
      if (!stuSnap.exists()) throw new Error('Student master record not found.');
      const stuData = stuSnap.data();
      if (stuData.activeTeamId) {
        throw new Error('You already belong to an active team.');
      }

      const teamRef = doc(db, 'project_teams', teamId);
      tx.set(
        teamRef,
        stripEmpty({
          teamId,
          teamCode,
          projectId: project?.projectId || 'UNASSIGNED',
          projectTitle: project?.projectTitle || input.projectTitle?.trim() || 'Not Provided',
          teamName,
          classId: student.classId,
          facultyId: student.facultyId,
          facultyEmail: student.facultyEmail,
          hodEmail: student.hodEmail,
          departmentId: studentDeptId,
          academicYear,
          leaderStudentId: student.studentId,
          teamLeaderId: student.studentId,
          memberStudentIds: [student.studentId],
          memberEmails: [student.studentEmail],
          memberDetails,
          invitedEmails: inviteList,
          pendingInvites,
          teamSize: 1,
          minTeamSize: minSize,
          maxTeamSize: maxLimit,
          membershipStatus: 'Pending Minimum Members',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      tx.set(doc(db, 'team_codes', teamCode), {
        teamCode,
        teamId,
        departmentId: studentDeptId,
        academicYear,
        active: true,
        createdByEmail: student.studentEmail,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.update(stuRef, {
        activeTeamId: teamId,
        updatedAt: serverTimestamp(),
      });

      if (project) {
        tx.update(doc(db, 'projects', project.projectId), {
          teamId,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `project_teams/${teamId}`);
  }

  await recordAuditLog(
    actor.email,
    'STUDENT_CREATE_TEAM',
    'project_teams',
    teamId,
    `Created team ${teamName} (${teamCode}).`,
    { departmentId: studentDeptId }
  );
  return { teamId, teamCode };
}

export async function inviteMemberToTeam(
  actor: UserAccount,
  team: ProjectTeamRecord,
  settings: SystemSettingRecord,
  rawInviteEmail: string
): Promise<void> {
  const email = normalizeEmail(rawInviteEmail);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Enter a valid college email address to invite.');
  }
  const maxLimit = Math.max(2, Number(settings.maxTeamSize || team.maxTeamSize || 3));
  if (team.memberEmails.includes(email)) {
    throw new Error(`${email} is already an active member of this team.`);
  }
  const currentMembers = team.memberEmails.length;
  if (currentMembers >= maxLimit) {
    throw new Error(`Maximum team size (${maxLimit}) has been reached. No additional members can be added.`);
  }
  const pendingList = (team.pendingInvites || []).filter((i) => i.status === 'Pending');
  if (pendingList.some((i) => normalizeEmail(i.email) === email)) {
    throw new Error(`An invitation is already pending for ${email}.`);
  }
  if (currentMembers + pendingList.length >= maxLimit) {
    throw new Error(
      `Team slots are full (${currentMembers} active + ${pendingList.length} pending = configured limit ${maxLimit}).`
    );
  }

  const nextInvitedEmails = Array.from(new Set([...(team.invitedEmails || []), email]));
  const nextPendingInvites: TeamInvitationItem[] = [
    ...(team.pendingInvites || []),
    {
      email,
      invitedBy: normalizeEmail(actor.email),
      invitedAt: new Date().toISOString(),
      status: 'Pending',
    },
  ];

  try {
    await updateDoc(doc(db, 'project_teams', team.teamId), {
      invitedEmails: nextInvitedEmails,
      pendingInvites: nextPendingInvites,
      maxTeamSize: maxLimit,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `project_teams/${team.teamId}`);
  }

  await recordAuditLog(
    actor.email,
    'INVITE_TEAM_MEMBER',
    'project_teams',
    team.teamId,
    `Invited ${email} to team ${team.teamName}.`,
    { departmentId: team.departmentId }
  );
}

async function joinTeamTransactional(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  settings: SystemSettingRecord,
  teamId: string
): Promise<void> {
  if (student.activeTeamId) {
    throw new Error('You already belong to an active team. Duplicate active team membership is not permitted.');
  }

  const currentAcademicYear = settings.academicYear || DEFAULT_SETTINGS.academicYear;

  try {
    await runTransaction(db, async (tx) => {
      const stuRef = doc(db, 'students', student.studentId);
      const teamRef = doc(db, 'project_teams', teamId);
      const cfgRef = doc(db, 'settings', 'portal_config');

      const [stuSnap, teamSnap, cfgSnap] = await Promise.all([
        tx.get(stuRef),
        tx.get(teamRef),
        tx.get(cfgRef),
      ]);

      if (!stuSnap.exists()) throw new Error('Student master record not found.');
      if (!teamSnap.exists()) throw new Error('Project team not found.');

      const stuData = stuSnap.data();
      if (stuData.activeTeamId) {
        throw new Error('You already belong to an active team.');
      }

      const t = mapTeamRow(teamSnap.data() as Record<string, unknown>);
      const liveMaxTeamSize = cfgSnap.exists() && cfgSnap.data().maxTeamSize
        ? Math.max(2, Number(cfgSnap.data().maxTeamSize))
        : Math.max(2, Number(settings.maxTeamSize || 3));
      const minSize = Math.max(2, Number(t.minTeamSize || settings.minTeamSize || 2));

      if (t.departmentId !== student.departmentId) {
        throw new Error(`Department mismatch: only students from ${t.departmentId} can join this team.`);
      }
      if (t.academicYear && t.academicYear !== currentAcademicYear) {
        throw new Error(`Academic year mismatch: team belongs to ${t.academicYear}.`);
      }
      if (t.memberEmails.includes(student.studentEmail)) {
        throw new Error('You are already a member of this team.');
      }
      if (t.memberEmails.length >= liveMaxTeamSize) {
        throw new Error(`Maximum team size (${liveMaxTeamSize}) reached. Cannot join this team.`);
      }

      const nextEmails = [...t.memberEmails, student.studentEmail];
      const nextStudentIds = Array.from(new Set([...(t.memberStudentIds || [t.leaderStudentId]), student.studentId]));
      const nextDetails: TeamMemberDetail[] = [
        ...(t.memberDetails || []),
        {
          studentId: student.studentId,
          registerNo: student.registerNo,
          studentName: student.studentName,
          email: student.studentEmail,
        },
      ];
      const nextInvited = (t.invitedEmails || []).filter((e) => e !== student.studentEmail);
      const nextPendingInvites = (t.pendingInvites || []).map((inv) =>
        normalizeEmail(inv.email) === student.studentEmail
          ? {
              ...inv,
              studentId: student.studentId,
              registerNo: student.registerNo,
              studentName: student.studentName,
              status: 'Accepted' as const,
            }
          : inv
      );
      const nextSize = nextEmails.length;
      const nextStatus: TeamMembershipStatus = nextSize >= minSize ? 'Active' : 'Pending Minimum Members';

      tx.update(teamRef, {
        memberEmails: nextEmails,
        memberStudentIds: nextStudentIds,
        memberDetails: nextDetails,
        invitedEmails: nextInvited,
        pendingInvites: nextPendingInvites,
        teamSize: nextSize,
        maxTeamSize: liveMaxTeamSize,
        membershipStatus: nextStatus,
        updatedAt: serverTimestamp(),
      });

      tx.update(stuRef, {
        activeTeamId: teamId,
        updatedAt: serverTimestamp(),
      });

      if (project) {
        tx.update(doc(db, 'projects', project.projectId), {
          teamId,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `project_teams/${teamId}`);
  }

  await recordAuditLog(
    actor.email,
    'JOIN_TEAM',
    'project_teams',
    teamId,
    `${student.registerNo} joined team ${teamId}.`,
    { departmentId: student.departmentId }
  );
}

export async function joinTeamByTeamCode(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  settings: SystemSettingRecord,
  rawCode: string
): Promise<string> {
  const teamCode = rawCode.trim().toUpperCase();
  if (!teamCode) throw new Error('Enter a valid Team Code (e.g. TEAM-AB12CD).');

  let codeSnap;
  try {
    codeSnap = await getDoc(doc(db, 'team_codes', teamCode));
  } catch (err) {
    handleFirestoreError(err, OperationType.GET, `team_codes/${teamCode}`);
  }
  if (!codeSnap.exists() || !codeSnap.data().active) {
    throw new Error(`No active team found matching code '${teamCode}'.`);
  }
  const codeData = codeSnap.data();
  if (String(codeData.departmentId) !== student.departmentId) {
    throw new Error(`Department mismatch: Team ${teamCode} belongs to ${codeData.departmentId}.`);
  }

  const teamId = String(codeData.teamId);
  await joinTeamTransactional(actor, student, project, settings, teamId);
  return teamId;
}

export async function respondToTeamInvitation(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  settings: SystemSettingRecord,
  team: ProjectTeamRecord,
  accept: boolean
): Promise<void> {
  if (accept) {
    await joinTeamTransactional(actor, student, project, settings, team.teamId);
    return;
  }

  const nextInvited = (team.invitedEmails || []).filter((e) => e !== student.studentEmail);
  const nextPendingInvites = (team.pendingInvites || []).map((inv) =>
    normalizeEmail(inv.email) === student.studentEmail
      ? {
          ...inv,
          studentId: student.studentId,
          registerNo: student.registerNo,
          studentName: student.studentName,
          status: 'Rejected' as const,
        }
      : inv
  );

  try {
    await updateDoc(doc(db, 'project_teams', team.teamId), {
      invitedEmails: nextInvited,
      pendingInvites: nextPendingInvites,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `project_teams/${team.teamId}`);
  }

  await recordAuditLog(
    actor.email,
    'REJECT_TEAM_INVITE',
    'project_teams',
    team.teamId,
    `${student.registerNo} declined invitation to ${team.teamName}.`,
    { departmentId: team.departmentId }
  );
}

export async function leaveStudentTeam(
  actor: UserAccount,
  student: StudentRecord,
  teamId: string
): Promise<void> {
  try {
    await runTransaction(db, async (tx) => {
      const stuRef = doc(db, 'students', student.studentId);
      const teamRef = doc(db, 'project_teams', teamId);
      const [stuSnap, teamSnap] = await Promise.all([tx.get(stuRef), tx.get(teamRef)]);
      if (!stuSnap.exists() || !teamSnap.exists()) throw new Error('Team or student record not found.');

      const t = mapTeamRow(teamSnap.data() as Record<string, unknown>);
      const remainingEmails = t.memberEmails.filter((e) => e !== student.studentEmail);
      const remainingIds = (t.memberStudentIds || []).filter((id) => id !== student.studentId);
      const remainingDetails = (t.memberDetails || []).filter((m) => m.email !== student.studentEmail);
      const minSize = Math.max(2, Number(t.minTeamSize || 2));

      if (remainingEmails.length > 0) {
        const nextLeaderId =
          t.leaderStudentId === student.studentId
            ? remainingIds[0] || remainingDetails[0]?.studentId || t.leaderStudentId
            : t.leaderStudentId;
        tx.update(teamRef, {
          memberEmails: remainingEmails,
          memberStudentIds: remainingIds,
          memberDetails: remainingDetails,
          leaderStudentId: nextLeaderId,
          teamLeaderId: nextLeaderId,
          teamSize: remainingEmails.length,
          membershipStatus: remainingEmails.length >= minSize ? 'Active' : 'Pending Minimum Members',
          updatedAt: serverTimestamp(),
        });
      }

      tx.update(stuRef, {
        activeTeamId: '',
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `project_teams/${teamId}`);
  }

  await recordAuditLog(
    actor.email,
    'LEAVE_TEAM',
    'project_teams',
    teamId,
    `${student.registerNo} left team ${teamId}.`,
    { departmentId: student.departmentId }
  );
}

export async function adminCreateProject(
  actor: UserAccount,
  student: StudentRecord,
  input: {
    projectTitle: string;
    domain: string;
    techStack?: string;
    githubUrl?: string;
    approvalStatus: ApprovalStatus;
    projectStatus: ProjectStatus;
    verifiedPct: number;
  }
): Promise<string> {
  if (!isValidHttpUrl(input.githubUrl, true)) {
    throw new Error('GitHub URL must be a valid http/https link.');
  }
  assertMaxLen('Project Title', input.projectTitle, 240);
  assertMaxLen('Domain', input.domain, 120);
  assertMaxLen('Technology Stack', input.techStack, 500);
  assertMaxLen('GitHub URL', input.githubUrl, 500);
  const studentDeptId = student.departmentId?.trim();
  if (!studentDeptId) {
    throw new Error('Student record is missing a valid Department ID.');
  }
  if (actor.role === 'HOD' && studentDeptId !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only manage projects in ${actor.departmentId}.`);
  }
  const projectId = makeRecordId('PRJ');
  const path = `projects/${projectId}`;
  const docData = stripEmpty({
    projectId,
    studentId: student.studentId.trim().slice(0, 64),
    studentEmail: normalizeEmail(student.studentEmail).slice(0, 200),
    classId: student.classId?.trim().slice(0, 64) || undefined,
    facultyId: student.facultyId?.trim().slice(0, 64) || undefined,
    facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
    hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
    departmentId: studentDeptId.slice(0, 64),
    teamId: student.activeTeamId?.trim().slice(0, 64) || undefined,
    projectTitle: input.projectTitle.trim(),
    domain: input.domain.trim(),
    primaryDomain: input.domain.trim(),
    techStack: input.techStack?.trim() || undefined,
    technologyStack: input.techStack?.trim() || undefined,
    githubUrl: input.githubUrl?.trim() || undefined,
    approvalStatus: input.approvalStatus,
    projectStatus: input.projectStatus,
    verifiedPct: Number(input.verifiedPct),
    reportedPct: Number(input.verifiedPct),
    demoReady: input.projectStatus === 'Completed',
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  try {
    await setDoc(doc(db, 'projects', projectId), docData);
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  await recordAuditLog(
    actor.email,
    'ADMIN_CREATE_PROJECT',
    'projects',
    projectId,
    `Registered project '${input.projectTitle}' for ${student.registerNo} (${studentDeptId}).`,
    { departmentId: studentDeptId }
  );
  return projectId;
}

async function resolveActivePortalSettings(providedSettings?: SystemSettingRecord | null): Promise<SystemSettingRecord> {
  if (providedSettings) return providedSettings;
  try {
    const cfgSnap = await withFirestoreOfflineRetry(() => getDoc(doc(db, 'settings', 'portal_config')));
    if (cfgSnap.exists()) {
      const d = cfgSnap.data();
      return {
        settingKey: String(d.settingKey || 'portal_config'),
        academicYear: String(d.academicYear || DEFAULT_SETTINGS.academicYear),
        semester: String(d.semester || DEFAULT_SETTINGS.semester),
        completionDeadline: String(d.completionDeadline || DEFAULT_SETTINGS.completionDeadline),
        finalDemoDate: String(d.finalDemoDate || DEFAULT_SETTINGS.finalDemoDate),
        onTrackMinVariance: Number(d.onTrackMinVariance ?? DEFAULT_SETTINGS.onTrackMinVariance),
        attentionMinVariance: Number(d.attentionMinVariance ?? DEFAULT_SETTINGS.attentionMinVariance),
        minTeamSize: Math.max(2, Number(d.minTeamSize ?? DEFAULT_SETTINGS.minTeamSize)),
        maxTeamSize: Math.max(2, Number(d.maxTeamSize ?? DEFAULT_SETTINGS.maxTeamSize)),
        reviewCalendar: getActiveReviewCalendar({
          ...DEFAULT_SETTINGS,
          reviewCalendar: Array.isArray(d.reviewCalendar)
            ? (d.reviewCalendar as ReviewCalendarMilestoneItem[])
            : DEFAULT_REVIEW_CALENDAR,
        }),
        evaluationDateOverride: d.evaluationDateOverride ? String(d.evaluationDateOverride) : '',
        updatedBy: String(d.updatedBy || 'system'),
        updatedAt: tsToIso(d.updatedAt),
      };
    }
  } catch {
    // Fall back to default schedule if settings doc is unreadable or offline
  }
  return DEFAULT_SETTINGS;
}

export async function saveStudentProposal(
  actor: UserAccount,
  student: StudentRecord,
  existingProjectInput: ProjectRecord | null,
  input: {
    projectTitle: string;
    primaryDomain: string;
    projectArea?: string;
    problemStatement?: string;
    objectives: string;
    existingSystem?: string;
    proposedSolution?: string;
    scope?: string;
    limitations?: string;
    methodology?: string;
    technologyStack: string;
    projectModules?: string;
    description: string;
    githubUrl?: string;
    academicYear?: string;
    teamId?: string;
    projectType?: ProjectType | '';
    industryDetails?: IndustryProjectDetails;
    inHouseDetails?: InHouseProjectDetails;
    sihDetails?: SihProjectDetails;
    researchDetails?: ResearchProjectDetails;
    saveAsDraft?: boolean;
  },
  portalSettings?: SystemSettingRecord | null
): Promise<string> {
  const effectiveSettings = await resolveActivePortalSettings(portalSettings);
  const windowState = getFirstProjectSubmissionWindowState(effectiveSettings);
  if (actor.role === 'Student' && !windowState.isOpen) {
    throw new Error(
      `First-project submission and update window closed after ${windowState.cutoffLabelIst} (${windowState.reviewTitle}). Contact your Faculty Guide or HoD.`
    );
  }

  if (!isValidHttpUrl(input.githubUrl, true)) {
    throw new Error('GitHub URL must be a valid http/https link.');
  }

  const cleanTitle = (input.projectTitle || '').trim();
  const cleanDomain = (input.primaryDomain || '').trim();
  const cleanArea = (input.projectArea || '').trim();
  const cleanProblem = (input.problemStatement || '').trim();
  const cleanObjectives = (input.objectives || '').trim();
  const cleanExisting = (input.existingSystem || '').trim();
  const cleanProposed = (input.proposedSolution || '').trim();
  const cleanScope = (input.scope || '').trim();
  const cleanLimitations = (input.limitations || '').trim();
  const cleanMethodology = (input.methodology || '').trim();
  const cleanTechStack = (input.technologyStack || '').trim();
  const cleanModules = (input.projectModules || '').trim();
  const cleanDescription = (input.description || '').trim();
  const cleanGithub = (input.githubUrl || '').trim();

  assertMaxLen('Project Title', cleanTitle, 240);
  assertMaxLen('Primary Domain', cleanDomain, 120);
  assertMaxLen('Project Area', cleanArea, 240);
  assertMaxLen('Problem Statement', cleanProblem, 4000);
  assertMaxLen('Project Objectives', cleanObjectives, 4000);
  assertMaxLen('Existing System', cleanExisting, 4000);
  assertMaxLen('Proposed Solution', cleanProposed, 4000);
  assertMaxLen('Scope', cleanScope, 4000);
  assertMaxLen('Limitations', cleanLimitations, 4000);
  assertMaxLen('Methodology', cleanMethodology, 4000);
  assertMaxLen('Technologies / Tech Stack', cleanTechStack, 500);
  assertMaxLen('Project Modules', cleanModules, 4000);
  assertMaxLen('Project Description', cleanDescription, 4000);
  assertMaxLen('GitHub Repository URL', cleanGithub, 500);
  assertMaxLen('Academic Year', input.academicYear, 32);
  assertMaxLen('Linked Team ID', input.teamId, 64);

  const fbUser = auth.currentUser;
  if (!fbUser || !fbUser.email) {
    throw new Error('Your Google sign-in session is not active. Please sign in again before saving project details.');
  }
  if (!fbUser.emailVerified) {
    throw new Error('A verified Google email address is required to save project details.');
  }

  const actorEmail = normalizeEmail(fbUser.email || actor.email);
  const recordStudentEmail = normalizeEmail(student.studentEmail);
  if (actor.role === 'Student' && recordStudentEmail && recordStudentEmail !== actorEmail) {
    throw new Error(`Student profile email (${recordStudentEmail}) does not match signed-in account (${actorEmail}).`);
  }
  const effectiveStudentEmail = (actor.role === 'Student' ? actorEmail : recordStudentEmail).slice(0, 200);

  let existingProject = existingProjectInput;
  if (!existingProject && effectiveStudentEmail) {
    try {
      const existingSnap = await withFirestoreOfflineRetry(() =>
        getDocs(query(collection(db, 'projects'), where('studentEmail', '==', effectiveStudentEmail)))
      );
      if (!existingSnap.empty) {
        const matchedDoc =
          existingSnap.docs.find((d) => String(d.data().studentId || '') === student.studentId) ||
          existingSnap.docs[0];
        existingProject = mapProjectRow(matchedDoc.data() as Record<string, unknown>);
      }
    } catch {
      // Proceed cleanly if pre-lookup query is unavailable
    }
  }

  const isApproved = existingProject?.approvalStatus === 'Approved';
  if (!input.saveAsDraft && !isApproved) {
    if (!cleanTitle) throw new Error('Project Title is required.');
    if (!cleanDomain) throw new Error('Primary Domain is required.');
    if (!cleanArea) throw new Error('Project Area is required.');
    if (!cleanDescription) throw new Error('Project Description is required.');
    if (!cleanObjectives) throw new Error('Project Objectives is required.');
    if (!cleanTechStack) throw new Error('Technologies / Tech Stack is required.');
  } else if (input.saveAsDraft && !isApproved) {
    if (!cleanTitle) throw new Error('Project Title is required even when saving a draft.');
    if (!cleanDomain) throw new Error('Primary Domain is required even when saving a draft.');
  } else if (isApproved && !input.saveAsDraft) {
    if (!cleanArea) throw new Error('Project Area is required.');
    if (!cleanDescription) throw new Error('Project Description is required.');
    if (!cleanTechStack) throw new Error('Technologies / Tech Stack is required.');
  }

  const rawRequestedType =
    input.projectType !== undefined ? (input.projectType || undefined) : existingProject?.projectType;
  const effectiveType: ProjectType | undefined =
    isApproved && existingProject?.projectType ? existingProject.projectType : rawRequestedType;

  if (effectiveType === 'Industry' && !isValidHttpUrl(input.industryDetails?.industryWebsiteLink, true)) {
    throw new Error('Industry Website Link must be a valid http/https URL.');
  }
  if (effectiveType === 'Research' && !isValidHttpUrl(input.researchDetails?.basePaperLink, true)) {
    throw new Error('Research Base Paper Link must be a valid http/https URL.');
  }

  const nextApproval: ApprovalStatus = input.saveAsDraft ? 'Draft' : 'Submitted';
  const classificationFields: Record<string, unknown> = {};
  if (effectiveType) {
    classificationFields.projectType = effectiveType;
    if (effectiveType === 'Industry') {
      classificationFields.industryDetails = stripEmpty({
        industryName: input.industryDetails?.industryName?.trim(),
        place: input.industryDetails?.place?.trim(),
        industryWebsiteLink: input.industryDetails?.industryWebsiteLink?.trim(),
        stipend: input.industryDetails?.stipend || '',
        contactNumber: input.industryDetails?.contactNumber?.trim(),
        stipendAmount: input.industryDetails?.stipendAmount?.trim(),
      });
    } else if (effectiveType === 'In-House') {
      classificationFields.inHouseDetails = stripEmpty({
        departmentName: input.inHouseDetails?.departmentName?.trim(),
        staffInCharge: input.inHouseDetails?.staffInCharge?.trim(),
        staffSignDetails: input.inHouseDetails?.staffSignDetails?.trim(),
      });
    } else if (effectiveType === 'SIH') {
      classificationFields.sihDetails = stripEmpty({
        problemStatementId: input.sihDetails?.problemStatementId?.trim(),
        organization: input.sihDetails?.organization?.trim(),
        category: input.sihDetails?.category?.trim(),
        theme: input.sihDetails?.theme?.trim(),
      });
    } else if (effectiveType === 'Research') {
      classificationFields.researchDetails = stripEmpty({
        problemDomain: input.researchDetails?.problemDomain?.trim(),
        journalName: input.researchDetails?.journalName?.trim(),
        basePaperLink: input.researchDetails?.basePaperLink?.trim(),
        yearOfPublication: input.researchDetails?.yearOfPublication?.trim(),
      });
    }
  }

  const cleanupOldTracks: Record<string, unknown> = {};
  if (existingProject && existingProject.approvalStatus !== 'Approved') {
    if (!effectiveType && existingProject.projectType) cleanupOldTracks.projectType = deleteField();
    if (effectiveType !== 'Industry' && existingProject.industryDetails) cleanupOldTracks.industryDetails = deleteField();
    if (effectiveType !== 'In-House' && existingProject.inHouseDetails) cleanupOldTracks.inHouseDetails = deleteField();
    if (effectiveType !== 'SIH' && existingProject.sihDetails) cleanupOldTracks.sihDetails = deleteField();
    if (effectiveType !== 'Research' && existingProject.researchDetails) cleanupOldTracks.researchDetails = deleteField();
  }

  const resolvedTeamId = (input.teamId?.trim() || student.activeTeamId?.trim() || '').slice(0, 64);

  if (existingProject) {
    const path = `projects/${existingProject.projectId}`;
    const ref = doc(db, 'projects', existingProject.projectId);
    const safeReportedPct = Number.isFinite(Number(existingProject.reportedPct))
      ? Math.min(100, Math.max(0, Number(existingProject.reportedPct)))
      : 0;

    const buildUpdatePayload = (mode: 'primary' | 'scope_fallback' | 'legacy_fallback'): Record<string, unknown> => {
      if (existingProject!.approvalStatus === 'Approved') {
        if (mode === 'legacy_fallback') {
          return stripEmpty({
            techStack: cleanTechStack,
            githubUrl: cleanGithub,
            updatedAt: serverTimestamp(),
          });
        }
        const approvedPayload: Record<string, unknown> = {
          teamId: resolvedTeamId,
          ...(mode === 'primary' ? { projectArea: cleanArea } : {}),
          existingSystem: cleanExisting,
          proposedSolution: cleanProposed,
          scope: mode === 'scope_fallback' ? composeTaggedScope(cleanScope, cleanArea) : cleanScope,
          limitations: cleanLimitations,
          methodology: cleanMethodology,
          techStack: cleanTechStack,
          technologyStack: cleanTechStack,
          projectModules: cleanModules,
          description: cleanDescription,
          githubUrl: cleanGithub,
          reportedPct: safeReportedPct,
          updatedAt: serverTimestamp(),
        };
        if (!existingProject!.projectType && effectiveType) {
          approvedPayload.projectType = effectiveType;
        }
        if (effectiveType === 'Industry' && classificationFields.industryDetails) {
          approvedPayload.industryDetails = classificationFields.industryDetails;
        }
        if (effectiveType === 'In-House' && classificationFields.inHouseDetails) {
          approvedPayload.inHouseDetails = classificationFields.inHouseDetails;
        }
        if (effectiveType === 'SIH' && classificationFields.sihDetails) {
          approvedPayload.sihDetails = classificationFields.sihDetails;
        }
        if (effectiveType === 'Research' && classificationFields.researchDetails) {
          approvedPayload.researchDetails = classificationFields.researchDetails;
        }
        return approvedPayload;
      }

      if (mode === 'legacy_fallback') {
        return {
          projectTitle: cleanTitle,
          domain: cleanDomain,
          problemStatement: composeTaggedProblemStatement(cleanProblem, cleanArea, cleanDescription),
          objectives: cleanObjectives,
          techStack: cleanTechStack,
          githubUrl: cleanGithub,
          ...(effectiveType ? { projectType: effectiveType } : {}),
          approvalStatus: nextApproval,
          updatedAt: serverTimestamp(),
        };
      }

      return {
        academicYear: (input.academicYear || effectiveSettings.academicYear || DEFAULT_SETTINGS.academicYear).trim().slice(0, 32),
        teamId: resolvedTeamId,
        projectTitle: cleanTitle,
        domain: cleanDomain,
        primaryDomain: cleanDomain,
        ...(mode === 'primary' ? { projectArea: cleanArea } : {}),
        problemStatement: cleanProblem,
        objectives: cleanObjectives,
        existingSystem: cleanExisting,
        proposedSolution: cleanProposed,
        scope: mode === 'scope_fallback' ? composeTaggedScope(cleanScope, cleanArea) : cleanScope,
        limitations: cleanLimitations,
        methodology: cleanMethodology,
        techStack: cleanTechStack,
        technologyStack: cleanTechStack,
        projectModules: cleanModules,
        description: cleanDescription,
        githubUrl: cleanGithub,
        ...classificationFields,
        ...cleanupOldTracks,
        reportedPct: safeReportedPct,
        approvalStatus: nextApproval,
        updatedAt: serverTimestamp(),
      };
    };

    const primaryPayload = buildUpdatePayload('primary');
    try {
      try {
        await withFirestoreOfflineRetry(() => updateDoc(ref, primaryPayload));
      } catch (err) {
        if (!isPermissionDeniedError(err)) throw err;
        try {
          await withFirestoreOfflineRetry(() => updateDoc(ref, buildUpdatePayload('scope_fallback')));
        } catch (err2) {
          if (!isPermissionDeniedError(err2)) throw err2;
          await withFirestoreOfflineRetry(() => updateDoc(ref, buildUpdatePayload('legacy_fallback')));
        }
      }
    } catch (err) {
      if (isPermissionDeniedError(err)) {
        console.error(
          'Student project update permission diagnostic:',
          JSON.stringify({
            operation: 'update',
            existingApprovalStatus: existingProject.approvalStatus,
            existingProjectStatus: existingProject.projectStatus,
            hasStudentId: Boolean(existingProject.studentId && existingProject.studentId !== 'undefined'),
            hasDepartmentId: Boolean(existingProject.departmentId && existingProject.departmentId !== 'undefined'),
            sameEmail: normalizeEmail(existingProject.studentEmail) === actorEmail,
            nextApproval,
            projectType: effectiveType || 'None',
            emailVerified: Boolean(fbUser.emailVerified),
            payloadKeys: Object.keys(primaryPayload),
          })
        );
      }
      handleFirestoreError(err, OperationType.UPDATE, path);
    }

    await safeRecordAuditLog(
      actor.email,
      'UPDATE_PROJECT_DETAILS',
      'projects',
      existingProject.projectId,
      `Updated project details (${existingProject.approvalStatus === 'Approved' ? 'Approved topic locked' : nextApproval}, classification=${effectiveType || 'Optional/None'}).`,
      { departmentId: student.departmentId }
    );
    return existingProject.projectId;
  }

  const studentDeptId = student.departmentId?.trim();
  if (!studentDeptId) {
    throw new Error('Student record is missing a valid Department ID.');
  }

  const projectId = makeRecordId('PRJ');
  const path = `projects/${projectId}`;
  const ref = doc(db, 'projects', projectId);

  const buildCreatePayload = (mode: 'primary' | 'scope_fallback' | 'legacy_fallback'): Record<string, unknown> => {
    if (mode === 'legacy_fallback') {
      return stripEmpty({
        projectId,
        studentId: student.studentId.trim().slice(0, 64),
        studentEmail: effectiveStudentEmail,
        classId: student.classId?.trim().slice(0, 64) || undefined,
        facultyId: student.facultyId?.trim().slice(0, 64) || undefined,
        facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
        hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
        departmentId: studentDeptId.slice(0, 64),
        projectTitle: cleanTitle,
        domain: cleanDomain,
        problemStatement: composeTaggedProblemStatement(cleanProblem, cleanArea, cleanDescription),
        objectives: cleanObjectives,
        techStack: cleanTechStack,
        githubUrl: cleanGithub,
        ...(effectiveType ? { projectType: effectiveType } : {}),
        approvalStatus: nextApproval,
        projectStatus: 'Pending' as ProjectStatus,
        verifiedPct: 0,
        reportedPct: 0,
        demoReady: false,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }

    return stripEmpty({
      projectId,
      studentId: student.studentId.trim().slice(0, 64),
      studentEmail: effectiveStudentEmail,
      classId: student.classId?.trim().slice(0, 64) || undefined,
      facultyId: student.facultyId?.trim().slice(0, 64) || undefined,
      facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
      hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
      departmentId: studentDeptId.slice(0, 64),
      academicYear: (input.academicYear || effectiveSettings.academicYear || DEFAULT_SETTINGS.academicYear).trim().slice(0, 32),
      teamId: resolvedTeamId || undefined,
      projectTitle: cleanTitle,
      domain: cleanDomain,
      primaryDomain: cleanDomain,
      ...(mode === 'primary' ? { projectArea: cleanArea } : {}),
      problemStatement: cleanProblem,
      objectives: cleanObjectives,
      existingSystem: cleanExisting,
      proposedSolution: cleanProposed,
      scope: mode === 'scope_fallback' ? composeTaggedScope(cleanScope, cleanArea) : cleanScope,
      limitations: cleanLimitations,
      methodology: cleanMethodology,
      techStack: cleanTechStack,
      technologyStack: cleanTechStack,
      projectModules: cleanModules,
      description: cleanDescription,
      githubUrl: cleanGithub,
      ...classificationFields,
      approvalStatus: nextApproval,
      projectStatus: 'Pending' as ProjectStatus,
      verifiedPct: 0,
      reportedPct: 0,
      demoReady: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  };

  const primaryCreatePayload = buildCreatePayload('primary');
  try {
    try {
      await withFirestoreOfflineRetry(() => setDoc(ref, primaryCreatePayload));
    } catch (err) {
      if (!isPermissionDeniedError(err)) throw err;
      try {
        await withFirestoreOfflineRetry(() => setDoc(ref, buildCreatePayload('scope_fallback')));
      } catch (err2) {
        if (!isPermissionDeniedError(err2)) throw err2;
        await withFirestoreOfflineRetry(() => setDoc(ref, buildCreatePayload('legacy_fallback')));
      }
    }
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      console.error(
        'Student project create permission diagnostic:',
        JSON.stringify({
          operation: 'create',
          nextApproval,
          projectType: effectiveType || 'None',
          emailVerified: Boolean(fbUser.emailVerified),
          payloadKeys: Object.keys(primaryCreatePayload),
        })
      );
    }
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  await safeRecordAuditLog(
    actor.email,
    'CREATE_PROJECT_DETAILS',
    'projects',
    projectId,
    `Created project (${nextApproval}, classification=${effectiveType || 'Optional/None'}).`,
    { departmentId: studentDeptId }
  );
  return projectId;
}

export async function adminOrHodEditApprovedTopic(
  actor: UserAccount,
  project: ProjectRecord,
  input: {
    projectTitle: string;
    primaryDomain: string;
    projectType?: ProjectType | '';
    approvalStatus: ApprovalStatus;
    approvalRemarks: string;
  }
): Promise<void> {
  if (actor.role !== 'Administrator' && actor.role !== 'HOD') {
    throw new Error('Once a project topic is approved, only HoD or Administrator can change the approved topic.');
  }
  if (actor.role === 'HOD' && project.departmentId !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only override topics in ${actor.departmentId}.`);
  }
  assertMaxLen('Project Title', input.projectTitle, 240);
  assertMaxLen('Primary Domain', input.primaryDomain, 120);
  assertMaxLen('Approval Remarks', input.approvalRemarks, 1000);
  try {
    await updateDoc(doc(db, 'projects', project.projectId), {
      projectTitle: input.projectTitle.trim(),
      domain: input.primaryDomain.trim(),
      primaryDomain: input.primaryDomain.trim(),
      ...(input.projectType ? { projectType: input.projectType } : {}),
      approvalStatus: input.approvalStatus,
      approvalRemarks: input.approvalRemarks.trim(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `projects/${project.projectId}`);
  }
  await recordAuditLog(
    actor.email,
    'HOD_ADMIN_OVERRIDE_TOPIC',
    'projects',
    project.projectId,
    `Updated topic/approval status -> ${input.approvalStatus}.`,
    { departmentId: project.departmentId }
  );
}

export async function decideProposal(
  actor: UserAccount,
  project: ProjectRecord,
  decision: 'Approved' | 'Revision Required',
  remarks: string,
  projectStatus?: ProjectStatus
): Promise<void> {
  if (project.approvalStatus === 'Approved' && actor.role !== 'Administrator' && actor.role !== 'HOD') {
    throw new Error('This topic is already Approved. Only HoD or Administrator can modify or re-approve an approved topic.');
  }
  if (actor.role === 'HOD' && project.departmentId !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only review proposals in ${actor.departmentId}.`);
  }
  assertMaxLen('Proposal Remarks', remarks, 1000);
  const path = `projects/${project.projectId}`;
  const nextStatus: ProjectStatus =
    projectStatus || (decision === 'Approved' && project.projectStatus === 'Pending' ? 'In Progress' : project.projectStatus);
  try {
    await updateDoc(doc(db, 'projects', project.projectId), {
      approvalStatus: decision,
      approvalRemarks: remarks.trim(),
      projectStatus: nextStatus,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  await recordAuditLog(
    actor.email,
    'PROPOSAL_DECISION',
    'projects',
    project.projectId,
    `Set proposal to ${decision}.`,
    { departmentId: project.departmentId }
  );
}

export async function submitWeeklyProgress(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  input: {
    weekNo: number;
    reportingDate: string;
    stage: string;
    workCompleted: string;
    modulesCompleted?: string;
    challenges?: string;
    resolution?: string;
    nextPlan: string;
    githubUrl?: string;
    evidenceReference?: string;
    aiToolsUsed?: string;
    studentReportedPct: number;
  }
): Promise<string> {
  if (!isValidHttpUrl(input.githubUrl, true)) {
    throw new Error('GitHub URL must be a valid http/https link.');
  }
  const weekNo = Number(input.weekNo);
  const reportedPct = Number(input.studentReportedPct);
  if (!Number.isFinite(weekNo) || weekNo < 1 || weekNo > 52) {
    throw new Error('Week Number must be between 1 and 52.');
  }
  if (!Number.isFinite(reportedPct) || reportedPct < 0 || reportedPct > 100) {
    throw new Error('Self-Reported Completion (%) must be between 0 and 100.');
  }

  const cleanReportingDate = (input.reportingDate || '').trim().slice(0, 20);
  const cleanStage = (input.stage || '').trim();
  const cleanWorkCompleted = (input.workCompleted || '').trim();
  const cleanNextPlan = (input.nextPlan || '').trim();
  const cleanGithub = (input.githubUrl || '').trim();

  if (cleanReportingDate.length < 4) {
    throw new Error('Reporting Date is required.');
  }
  if (!cleanStage) {
    throw new Error('Stage is required.');
  }
  if (!cleanWorkCompleted) {
    throw new Error('Work Completed is required.');
  }
  if (!cleanNextPlan) {
    throw new Error('Plan for Next Week is required.');
  }
  if (!student.studentId?.trim()) {
    throw new Error('Student Master Record is missing a valid Student ID.');
  }

  assertMaxLen('Stage', cleanStage, 120);
  assertMaxLen('Work Completed', cleanWorkCompleted, 4000);
  assertMaxLen('Modules Completed', input.modulesCompleted, 1000);
  assertMaxLen('Challenges', input.challenges, 2000);
  assertMaxLen('Resolution', input.resolution, 2000);
  assertMaxLen('Plan for Next Week', cleanNextPlan, 2000);
  assertMaxLen('GitHub URL', cleanGithub, 500);
  assertMaxLen('Evidence Reference', input.evidenceReference, 500);
  assertMaxLen('AI Tools Used', input.aiToolsUsed, 500);

  const actorEmail = normalizeEmail(auth.currentUser?.email || actor.email);
  const recordStudentEmail = normalizeEmail(student.studentEmail);
  if (actor.role === 'Student' && recordStudentEmail && recordStudentEmail !== actorEmail) {
    throw new Error(`Student profile email (${recordStudentEmail}) does not match signed-in account (${actorEmail}).`);
  }
  const effectiveStudentEmail = (actor.role === 'Student' ? actorEmail : recordStudentEmail).slice(0, 200);
  if (effectiveStudentEmail.length < 3) {
    throw new Error('A valid student email is required to submit weekly progress.');
  }

  const updateId = makeRecordId('UPD');
  const path = `progress_updates/${updateId}`;

  const docData = stripEmpty({
    updateId,
    projectId: project?.projectId?.trim().slice(0, 64),
    studentId: student.studentId.trim().slice(0, 64),
    studentEmail: effectiveStudentEmail,
    facultyId: student.facultyId?.trim().slice(0, 64),
    facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
    hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
    departmentId: student.departmentId?.trim().slice(0, 64),
    weekNo,
    reportingDate: cleanReportingDate,
    stage: cleanStage,
    workCompleted: cleanWorkCompleted,
    modulesCompleted: input.modulesCompleted?.trim() || undefined,
    challenges: input.challenges?.trim() || undefined,
    resolution: input.resolution?.trim() || undefined,
    nextPlan: cleanNextPlan,
    githubUrl: cleanGithub || undefined,
    evidenceReference: input.evidenceReference?.trim() || undefined,
    aiToolsUsed: input.aiToolsUsed?.trim() || 'None',
    studentReportedPct: reportedPct,
    submittedAt: serverTimestamp(),
  });

  try {
    await withFirestoreOfflineRetry(() => setDoc(doc(db, 'progress_updates', updateId), docData));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  const canSyncProject =
    Boolean(project?.projectId) &&
    ['Draft', 'Submitted', 'Approved', 'Revision Required'].includes(project!.approvalStatus) &&
    (actor.role !== 'Student' || normalizeEmail(project!.studentEmail) === effectiveStudentEmail);

  if (canSyncProject && project) {
    try {
      await withFirestoreOfflineRetry(() =>
        updateDoc(doc(db, 'projects', project.projectId), {
          reportedPct,
          ...(cleanGithub ? { githubUrl: cleanGithub } : {}),
          updatedAt: serverTimestamp(),
        })
      );
    } catch (syncErr) {
      console.warn(`Secondary project reportedPct sync skipped for ${project.projectId}:`, syncErr);
    }
  }

  await safeRecordAuditLog(
    actor.email,
    'SUBMIT_PROGRESS',
    'progress_updates',
    updateId,
    `Submitted Week ${weekNo} progress (${reportedPct}%).`,
    { departmentId: student.departmentId }
  );
  return updateId;
}

export async function recordGuideReviewAndStatus(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  input: {
    reviewNo: number;
    reviewDate: string;
    status: ReviewStatus;
    guideRemarks: string;
    strengths?: string;
    corrections?: string;
    nextAction?: string;
    nextReviewDate?: string;
    verifiedPct: number;
    projectStatus: ProjectStatus;
    demoReadyConfirmed: boolean;
  }
): Promise<string> {
  const actorEmail = normalizeEmail(auth.currentUser?.email || actor.email);
  if (!['Administrator', 'HOD', 'Faculty'].includes(actor.role)) {
    throw new Error('Permission denied: only Faculty Guides, HoDs, or Administrators can record reviews.');
  }
  const studentDept = (student.departmentId || project?.departmentId || '').trim();
  const studentHod = normalizeEmail(student.hodEmail || project?.hodEmail);
  if (actor.role === 'HOD' && studentDept !== actor.departmentId && studentHod !== actorEmail) {
    throw new Error(`Department access restricted: HoD can only record reviews in ${actor.departmentId}.`);
  }

  const assignedGuideEmail = normalizeEmail(student.facultyEmail || project?.facultyEmail);
  if (actor.role === 'Faculty' && assignedGuideEmail && assignedGuideEmail !== actorEmail) {
    throw new Error(
      `Permission denied: only the assigned Faculty Guide (${assignedGuideEmail}) can record reviews for this student.`
    );
  }

  const reviewNo = Number(input.reviewNo);
  if (!Number.isFinite(reviewNo) || reviewNo < 1 || reviewNo > 50) {
    throw new Error('Review Number must be between 1 and 50.');
  }
  const verifiedPct = Number(input.verifiedPct);
  if (!Number.isFinite(verifiedPct) || verifiedPct < 0 || verifiedPct > 100) {
    throw new Error('Verified Completion (%) must be between 0 and 100.');
  }
  const cleanReviewDate = (input.reviewDate || '').trim().slice(0, 20);
  if (cleanReviewDate.length < 4) {
    throw new Error('Review Date is required.');
  }
  const cleanRemarks = (input.guideRemarks || '').trim();
  if (!cleanRemarks) {
    throw new Error('Guide Remarks are required.');
  }
  const cleanNextDate = (input.nextReviewDate || '').trim().slice(0, 20);

  assertMaxLen('Guide Remarks', cleanRemarks, 4000);
  assertMaxLen('Strengths', input.strengths, 2000);
  assertMaxLen('Corrections', input.corrections, 2000);
  assertMaxLen('Next Action', input.nextAction, 2000);
  const reviewId = makeRecordId('REV');
  const path = `reviews/${reviewId}`;

  const docData = stripEmpty({
    reviewId,
    studentId: student.studentId.trim().slice(0, 64),
    studentEmail: normalizeEmail(student.studentEmail).slice(0, 200),
    facultyEmail: (assignedGuideEmail || (actor.role === 'Faculty' ? actorEmail : '')).slice(0, 200) || undefined,
    hodEmail: (studentHod || (actor.role === 'HOD' ? actorEmail : '')).slice(0, 200) || undefined,
    departmentId: (studentDept || actor.departmentId || '').trim().slice(0, 64) || undefined,
    reviewNo,
    reviewDate: cleanReviewDate,
    status: input.status,
    guideRemarks: cleanRemarks,
    strengths: input.strengths?.trim() || undefined,
    corrections: input.corrections?.trim() || undefined,
    nextAction: input.nextAction?.trim() || undefined,
    nextReviewDate: cleanNextDate || undefined,
    verifiedPct,
    demoReadyConfirmed: Boolean(input.demoReadyConfirmed),
    reviewedBy: actorEmail.slice(0, 200),
    reviewedAt: serverTimestamp(),
  });

  try {
    await withFirestoreOfflineRetry(() => setDoc(doc(db, 'reviews', reviewId), docData));
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  if (project) {
    try {
      await withFirestoreOfflineRetry(() =>
        updateDoc(doc(db, 'projects', project.projectId), {
          verifiedPct,
          projectStatus: input.projectStatus,
          demoReady: Boolean(input.demoReadyConfirmed),
          updatedAt: serverTimestamp(),
        })
      );
    } catch (syncErr) {
      console.warn(`Secondary project status sync skipped for ${project.projectId}:`, syncErr);
    }
  }

  await safeRecordAuditLog(
    actorEmail,
    'RECORD_REVIEW',
    'reviews',
    reviewId,
    `Recorded Review #${reviewNo} for ${student.studentId}: ${verifiedPct}%, status=${input.projectStatus}.`,
    { departmentId: studentDept || actor.departmentId }
  );
  return reviewId;
}

export async function updateProjectStatusDirectly(
  actor: UserAccount,
  project: ProjectRecord,
  projectStatus: ProjectStatus,
  verifiedPct: number,
  demoReady: boolean
): Promise<void> {
  if (actor.role === 'HOD' && project.departmentId !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only update projects in ${actor.departmentId}.`);
  }
  const path = `projects/${project.projectId}`;
  try {
    await updateDoc(doc(db, 'projects', project.projectId), {
      projectStatus,
      verifiedPct: Number(verifiedPct),
      demoReady,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, path);
  }
  await recordAuditLog(
    actor.email,
    'UPDATE_PROJECT_STATUS',
    'projects',
    project.projectId,
    `Updated project ${project.projectId} status to ${projectStatus} (${verifiedPct}%).`,
    { departmentId: project.departmentId }
  );
}

export async function submitReviewMilestoneDocument(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  input: {
    milestoneId: string;
    evidenceUrl: string;
    evidenceType?: string;
    submissionDate?: string;
  }
): Promise<string> {
  if (actor.role === 'Student' && normalizeEmail(actor.email) !== normalizeEmail(student.studentEmail)) {
    throw new Error('Permission denied: signed-in student account does not match this student profile.');
  }
  const milestoneId = input.milestoneId.trim().slice(0, 32);
  if (!milestoneId) {
    throw new Error('Please choose a valid review milestone.');
  }
  const cleanUrl = input.evidenceUrl.trim();
  if (!cleanUrl || cleanUrl.length > 500 || !isValidHttpUrl(cleanUrl, false)) {
    throw new Error('Please enter a valid http:// or https:// Google Drive or document URL (up to 500 characters).');
  }

  const submissionId = makeRecordId('SUB');
  const path = `milestone_submissions/${submissionId}`;
  const submissionDate = (input.submissionDate || new Date().toISOString().slice(0, 10)).trim().slice(0, 32);
  const effectiveStudentEmail = (
    actor.role === 'Student' ? normalizeEmail(actor.email) : normalizeEmail(student.studentEmail)
  ).slice(0, 200);

  try {
    await setDoc(
      doc(db, 'milestone_submissions', submissionId),
      stripEmpty({
        submissionId,
        studentId: student.studentId.trim().slice(0, 64),
        teamId: (student.activeTeamId || project?.teamId || '').trim().slice(0, 64) || undefined,
        projectId: project?.projectId?.trim().slice(0, 64) || undefined,
        milestoneId,
        studentEmail: effectiveStudentEmail,
        facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
        hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
        departmentId: student.departmentId?.trim().slice(0, 64),
        evidenceUrl: cleanUrl,
        evidenceType: (input.evidenceType || 'Review Milestone Document').trim().slice(0, 64),
        submissionKind: 'REVIEW_MILESTONE',
        submissionDate,
        submissionStatus: 'Submitted',
        guideDecision: 'Pending',
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }

  await recordAuditLog(
    actor.email,
    'SUBMIT_REVIEW_MILESTONE_DOCUMENT',
    'milestone_submissions',
    submissionId,
    `Submitted review milestone document for ${milestoneId}: ${cleanUrl}`,
    { departmentId: student.departmentId }
  );
  return submissionId;
}

export async function submitMilestoneEvidence(
  actor: UserAccount,
  student: StudentRecord,
  project: ProjectRecord | null,
  input: {
    milestoneId: string;
    evidenceUrl: string;
    evidenceType?: string;
    submissionDate?: string;
  }
): Promise<string> {
  return submitReviewMilestoneDocument(actor, student, project, input);
}

export async function decideMilestoneSubmission(
  actor: UserAccount,
  student: StudentRecord,
  milestoneId: string,
  decision: 'Approved' | 'Revision Required',
  remarks: string,
  latestSubmission: MilestoneSubmissionRecord | null,
  legacySm?: StudentMilestoneRecord
): Promise<string> {
  if (actor.role === 'HOD' && student.departmentId !== actor.departmentId) {
    throw new Error(`Department access restricted: HoD can only decide milestones in ${actor.departmentId}.`);
  }
  if (latestSubmission) {
    const path = `milestone_submissions/${latestSubmission.submissionId}`;
    try {
      await updateDoc(doc(db, 'milestone_submissions', latestSubmission.submissionId), {
        guideDecision: decision,
        guideRemarks: remarks.trim() || decision,
        reviewedBy: normalizeEmail(actor.email),
        verifiedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
    await recordAuditLog(
      actor.email,
      'MILESTONE_DECISION',
      'milestone_submissions',
      latestSubmission.submissionId,
      `${milestoneId} -> ${decision}.`,
      { departmentId: student.departmentId }
    );
    return latestSubmission.submissionId;
  }

  if (legacySm) {
    const path = `student_milestones/${legacySm.smId}`;
    try {
      await updateDoc(doc(db, 'student_milestones', legacySm.smId), {
        status: decision,
        guideRemarks: remarks.trim() || decision,
        reviewedBy: normalizeEmail(actor.email),
        updatedAt: serverTimestamp(),
      });
    } catch (err) {
      handleFirestoreError(err, OperationType.UPDATE, path);
    }
    await recordAuditLog(
      actor.email,
      'MILESTONE_DECISION',
      'student_milestones',
      legacySm.smId,
      `${milestoneId} -> ${decision}.`,
      { departmentId: student.departmentId }
    );
    return legacySm.smId;
  }

  const submissionId = makeRecordId('SUB');
  const path = `milestone_submissions/${submissionId}`;
  try {
    await setDoc(
      doc(db, 'milestone_submissions', submissionId),
      stripEmpty({
        submissionId,
        studentId: student.studentId,
        teamId: student.activeTeamId || undefined,
        milestoneId,
        studentEmail: student.studentEmail,
        facultyEmail: student.facultyEmail,
        hodEmail: student.hodEmail,
        departmentId: student.departmentId,
        evidenceUrl: 'Verified directly by guide',
        evidenceType: 'Guide Evaluation',
        submissionDate: new Date().toISOString().slice(0, 10),
        submissionStatus: 'Submitted',
        guideDecision: decision,
        guideRemarks: remarks.trim() || decision,
        reviewedBy: normalizeEmail(actor.email),
        submittedAt: serverTimestamp(),
        verifiedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  await recordAuditLog(
    actor.email,
    'MILESTONE_DECISION',
    'milestone_submissions',
    submissionId,
    `${milestoneId} -> ${decision}.`,
    { departmentId: student.departmentId }
  );
  return submissionId;
}

export function extractStudentPresentationSummary(
  presentations: PresentationRecord[],
  studentId?: string,
  studentEmail?: string
): {
  ordered: PresentationRecord[];
  latestCanvaUrl: string;
  latestDemoUrl: string;
  latestVideoUrl: string;
  projectEvidenceItems: PresentationRecord[];
} {
  const sid = (studentId || '').trim();
  const sEmail = normalizeEmail(studentEmail);
  const ordered = presentations
    .filter(
      (p) =>
        (Boolean(sid) && p.studentId === sid) ||
        (Boolean(sEmail) && normalizeEmail(p.studentEmail) === sEmail)
    )
    .sort((a, b) => {
      if (b.versionNo !== a.versionNo) return b.versionNo - a.versionNo;
      return (b.updatedAt || '').localeCompare(a.updatedAt || '');
    });

  const latestCanvaUrl = ordered.find((p) => (p.canvaUrl || '').trim().length > 0)?.canvaUrl?.trim() || '';
  const latestDemoUrl = ordered.find((p) => (p.demoUrl || '').trim().length > 0)?.demoUrl?.trim() || '';
  const latestVideoUrl = ordered.find((p) => (p.videoUrl || '').trim().length > 0)?.videoUrl?.trim() || '';
  const projectEvidenceItems = ordered.filter((p) => (p.projectEvidenceUrl || '').trim().length > 0);

  return {
    ordered,
    latestCanvaUrl,
    latestDemoUrl,
    latestVideoUrl,
    projectEvidenceItems,
  };
}

export async function saveProjectEvidenceLink(
  actor: UserAccount,
  student: StudentRecord,
  existingVersions: PresentationRecord[],
  input: {
    projectEvidenceUrl: string;
    projectEvidenceType?: string;
    evidenceTitle?: string;
    submissionDate?: string;
  }
): Promise<string> {
  if (actor.role === 'Student' && normalizeEmail(actor.email) !== normalizeEmail(student.studentEmail)) {
    throw new Error('Permission denied: signed-in student account does not match this student profile.');
  }
  const cleanUrl = input.projectEvidenceUrl.trim();
  if (!cleanUrl || cleanUrl.length > 500 || !isValidHttpUrl(cleanUrl, false)) {
    throw new Error('Please enter a valid http:// or https:// Google Drive or shareable evidence URL (up to 500 characters).');
  }
  assertMaxLen('Evidence Title / Label', input.evidenceTitle, 200);
  const latestVer = existingVersions.reduce((mx, p) => Math.max(mx, p.versionNo), 0);
  const versionNo = Math.min(1000, latestVer + 1);
  const presentationId = makeRecordId('PRS');
  const path = `presentations/${presentationId}`;
  const effectiveStudentEmail = (
    actor.role === 'Student' ? normalizeEmail(actor.email) : normalizeEmail(student.studentEmail)
  ).slice(0, 200);
  const submissionDate = (input.submissionDate || new Date().toISOString().slice(0, 10)).trim().slice(0, 32);

  try {
    await setDoc(
      doc(db, 'presentations', presentationId),
      stripEmpty({
        presentationId,
        studentId: student.studentId.trim().slice(0, 64),
        studentEmail: effectiveStudentEmail,
        facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
        hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
        departmentId: student.departmentId?.trim().slice(0, 64),
        projectEvidenceUrl: cleanUrl,
        projectEvidenceType: (input.projectEvidenceType || 'Project Evidence').trim().slice(0, 64),
        evidenceTitle: input.evidenceTitle?.trim().slice(0, 200) || undefined,
        submissionDate,
        versionNo,
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  await recordAuditLog(
    actor.email,
    'SUBMIT_PROJECT_EVIDENCE',
    'presentations',
    presentationId,
    `Saved project evidence link v${versionNo}: ${cleanUrl}`,
    { departmentId: student.departmentId }
  );
  return presentationId;
}

export async function savePresentationLinks(
  actor: UserAccount,
  student: StudentRecord,
  existingVersions: PresentationRecord[],
  input: { canvaUrl?: string; demoUrl?: string; videoUrl?: string }
): Promise<string> {
  if (actor.role === 'Student' && normalizeEmail(actor.email) !== normalizeEmail(student.studentEmail)) {
    throw new Error('Permission denied: signed-in student account does not match this student profile.');
  }
  if (!isValidHttpUrl(input.canvaUrl, true) || !isValidHttpUrl(input.demoUrl, true) || !isValidHttpUrl(input.videoUrl, true)) {
    throw new Error('Presentation and demo links must be valid http/https URLs.');
  }
  assertMaxLen('Canva Presentation URL', input.canvaUrl, 500);
  assertMaxLen('Live Application Demo URL', input.demoUrl, 500);
  assertMaxLen('Demo Video URL', input.videoUrl, 500);
  const latestVer = existingVersions.reduce((mx, p) => Math.max(mx, p.versionNo), 0);
  const versionNo = Math.min(1000, latestVer + 1);
  const presentationId = makeRecordId('PRS');
  const path = `presentations/${presentationId}`;
  const effectiveStudentEmail = (
    actor.role === 'Student' ? normalizeEmail(actor.email) : normalizeEmail(student.studentEmail)
  ).slice(0, 200);
  try {
    await setDoc(
      doc(db, 'presentations', presentationId),
      stripEmpty({
        presentationId,
        studentId: student.studentId.trim().slice(0, 64),
        studentEmail: effectiveStudentEmail,
        facultyEmail: student.facultyEmail ? normalizeEmail(student.facultyEmail).slice(0, 200) : undefined,
        hodEmail: student.hodEmail ? normalizeEmail(student.hodEmail).slice(0, 200) : undefined,
        departmentId: student.departmentId?.trim().slice(0, 64),
        canvaUrl: input.canvaUrl?.trim() || undefined,
        demoUrl: input.demoUrl?.trim() || undefined,
        videoUrl: input.videoUrl?.trim() || undefined,
        versionNo,
        updatedAt: serverTimestamp(),
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, path);
  }
  await recordAuditLog(
    actor.email,
    'UPDATE_PRESENTATION',
    'presentations',
    presentationId,
    `Saved links v${versionNo}.`,
    { departmentId: student.departmentId }
  );
  return presentationId;
}

export async function saveUserAccountRole(
  actor: UserAccount,
  input: {
    email: string;
    displayName: string;
    role: UserRole;
    departmentId: string;
    departmentName?: string;
    activeStatus: ActiveStatus;
    existingUid?: string;
    studentId?: string;
    facultyId?: string;
    classId?: string;
  }
): Promise<void> {
  const email = normalizeEmail(input.email);
  const departmentId = input.departmentId.trim();
  if (!departmentId) {
    throw new Error('Department ID is required when saving user roles.');
  }
  if (input.role === 'HOD' && departmentId === 'DEPT-ALL') {
    throw new Error('HOD accounts must be assigned to a specific Department ID (cannot use DEPT-ALL).');
  }

  let resolvedDeptName = input.departmentName?.trim() || '';
  if (!resolvedDeptName && departmentId !== 'DEPT-ALL') {
    const deptDoc = await lookupDepartmentDoc(departmentId);
    resolvedDeptName = deptDoc?.departmentName || resolveDepartmentName(departmentId);
  } else if (departmentId === 'DEPT-ALL') {
    resolvedDeptName = 'All Departments (Institution-Wide)';
  }

  try {
    const batch = writeBatch(db);
    const invRef = doc(db, 'user_invites', email);
    const invSnap = await getDoc(invRef);
    const inviteFields = stripEmpty({
      displayName: input.displayName.trim(),
      role: input.role,
      departmentId,
      departmentName: resolvedDeptName || undefined,
      activeStatus: input.activeStatus,
      studentId: input.studentId?.trim() || undefined,
      facultyId: input.facultyId?.trim() || undefined,
      classId: input.classId?.trim() || undefined,
      updatedAt: serverTimestamp(),
    });
    if (invSnap.exists()) {
      batch.update(invRef, inviteFields);
    } else {
      batch.set(invRef, {
        inviteId: email,
        email,
        ...inviteFields,
        createdAt: serverTimestamp(),
      });
    }

    if (input.existingUid) {
      batch.update(
        doc(db, 'users', input.existingUid),
        stripEmpty({
          displayName: input.displayName.trim(),
          role: input.role,
          departmentId,
          departmentName: resolvedDeptName || undefined,
          activeStatus: input.activeStatus,
          studentId: input.studentId?.trim() || undefined,
          facultyId: input.facultyId?.trim() || undefined,
          classId: input.classId?.trim() || undefined,
          updatedAt: serverTimestamp(),
        })
      );
    }
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `user_invites/${email}`);
  }
  await recordAuditLog(
    actor.email,
    'SAVE_USER_ROLE',
    'user_invites',
    email,
    `Set role=${input.role}, department=${departmentId}, status=${input.activeStatus}.`,
    { departmentId, departmentName: resolvedDeptName || undefined }
  );
}

export async function saveSystemSettings(
  actor: UserAccount,
  input: {
    academicYear: string;
    semester: string;
    completionDeadline: string;
    finalDemoDate: string;
    onTrackMinVariance: number;
    attentionMinVariance: number;
    minTeamSize?: number;
    maxTeamSize?: number;
    reviewCalendar?: ReviewCalendarMilestoneItem[];
    evaluationDateOverride?: string;
  }
): Promise<void> {
  const minTeamSize = Math.max(2, Number(input.minTeamSize ?? 2));
  const maxTeamSize = Math.max(minTeamSize, Number(input.maxTeamSize ?? 3));
  const path = 'settings/portal_config';
  try {
    const ref = doc(db, 'settings', 'portal_config');
    const snap = await getDoc(ref);
    const payload = stripEmpty({
      settingKey: 'portal_config',
      academicYear: input.academicYear.trim(),
      semester: input.semester.trim(),
      completionDeadline: input.completionDeadline.trim(),
      finalDemoDate: input.finalDemoDate.trim(),
      onTrackMinVariance: Number(input.onTrackMinVariance),
      attentionMinVariance: Number(input.attentionMinVariance),
      minTeamSize,
      maxTeamSize,
      reviewCalendar: input.reviewCalendar || DEFAULT_REVIEW_CALENDAR,
      evaluationDateOverride: input.evaluationDateOverride?.trim() || undefined,
      updatedBy: normalizeEmail(actor.email),
      updatedAt: serverTimestamp(),
    });
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, payload);
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
  await recordAuditLog(
    actor.email,
    'UPDATE_SETTINGS',
    'settings',
    'portal_config',
    `Updated portal settings (maxTeamSize=${maxTeamSize}).`,
    { departmentId: actor.departmentId }
  );
}

export function buildComprehensiveReportSnapshot(
  actorEmail: string,
  snapshot: PortalSnapshot,
  student: StudentRecord,
  reviewNo: number,
  reportId: string
): Record<string, unknown> {
  const stuEmail = normalizeEmail(student.studentEmail);
  const matchesStu = (sid?: string, sEmail?: string): boolean =>
    (Boolean(sid) && sid === student.studentId) ||
    (Boolean(sEmail) && normalizeEmail(sEmail) === stuEmail);

  const project = snapshot.projects.find((p) => matchesStu(p.studentId, p.studentEmail)) || null;
  const guide =
    (student.facultyId ? snapshot.faculty.find((f) => f.facultyId === student.facultyId) : undefined) ||
    (student.facultyEmail
      ? snapshot.faculty.find((f) => normalizeEmail(f.email) === normalizeEmail(student.facultyEmail))
      : undefined) ||
    (project?.facultyEmail
      ? snapshot.faculty.find((f) => normalizeEmail(f.email) === normalizeEmail(project.facultyEmail))
      : undefined);
  const team =
    snapshot.teams.find(
      (t) =>
        (Boolean(student.activeTeamId) && t.teamId === student.activeTeamId) ||
        (Boolean(project?.teamId) && t.teamId === project?.teamId) ||
        (Array.isArray(t.memberEmails) && t.memberEmails.map(normalizeEmail).includes(stuEmail))
    ) || null;
  const updates = snapshot.progressUpdates
    .filter((u) => matchesStu(u.studentId, u.studentEmail))
    .sort((a, b) => b.weekNo - a.weekNo);
  const reviews = snapshot.reviews
    .filter((r) => matchesStu(r.studentId, r.studentEmail))
    .sort((a, b) => b.reviewNo - a.reviewNo);
  const presSummary = extractStudentPresentationSummary(
    snapshot.presentations,
    student.studentId,
    stuEmail
  );

  const calendar = getActiveReviewCalendar(snapshot.settings);
  const { targetPct } = getTargetPctForSettings(snapshot.settings);
  const verifiedPct = project?.verifiedPct ?? 0;
  const reportedPct = project?.reportedPct ?? (updates[0]?.studentReportedPct ?? 0);
  const track = computeTrackingStatus(verifiedPct, targetPct, snapshot.settings);

  const milestoneRows = calendar.map((item) => {
    const eff = getEffectiveMilestoneState(
      item.milestoneId,
      student.studentId,
      snapshot.milestoneSubmissions,
      snapshot.studentMilestones,
      stuEmail
    );
    return {
      milestone_id: item.milestoneId,
      sequence_no: item.sequenceNo,
      review_title: item.reviewTitle,
      review_date: formatDisplayDate(item.reviewDate),
      deliverable: item.deliverable,
      status: eff.status,
      status_label: eff.statusLabel,
      submission_date: eff.submissionDate ? formatDisplayDate(eff.submissionDate) : 'Not Provided',
      evidence_url: eff.evidenceUrl || 'Not Provided',
      guide_remarks: eff.guideRemarks || 'Not Provided',
    };
  });

  const approvedList = milestoneRows.filter((m) => m.status === 'Approved');
  const submittedList = milestoneRows.filter((m) => m.status === 'Submitted');
  const revisionList = milestoneRows.filter((m) => m.status === 'Revision Required');
  const pendingList = milestoneRows.filter((m) => m.status === 'Pending');

  const approvedMilestones = approvedList.length;
  const submittedMilestones = submittedList.length;
  const revisionMilestones = revisionList.length;
  const pendingMilestones = pendingList.length;

  const np = (val: unknown) => {
    const s = String(val ?? '').trim();
    return s || 'Not Provided';
  };
  const opt = (val: unknown) => String(val ?? '').trim();

  const ind = project?.industryDetails || {};
  const inh = project?.inHouseDetails || {};
  const sih = project?.sihDetails || {};
  const res = project?.researchDetails || {};

  let classificationRows: Array<{ label: string; value: string }> = [];
  if (project?.projectType === 'Industry') {
    classificationRows = [
      { label: 'Industry Name', value: np(ind.industryName) },
      { label: 'Place', value: np(ind.place) },
      { label: 'Industry Website Link', value: np(ind.industryWebsiteLink) },
      { label: 'Stipend', value: np(ind.stipend) },
      { label: 'Contact Number', value: np(ind.contactNumber) },
      { label: 'Stipend Amount', value: np(ind.stipendAmount) },
    ];
  } else if (project?.projectType === 'In-House') {
    classificationRows = [
      { label: 'Department Name', value: np(inh.departmentName) },
      { label: 'Staff In-Charge', value: np(inh.staffInCharge) },
      { label: 'Staff Sign Details', value: np(inh.staffSignDetails) },
    ];
  } else if (project?.projectType === 'SIH') {
    classificationRows = [
      { label: 'Problem Statement ID', value: np(sih.problemStatementId) },
      { label: 'Organization', value: np(sih.organization) },
      { label: 'Category', value: np(sih.category) },
      { label: 'Theme', value: np(sih.theme) },
    ];
  } else if (project?.projectType === 'Research') {
    classificationRows = [
      { label: 'Problem Domain', value: np(res.problemDomain) },
      { label: 'Journal Name', value: np(res.journalName) },
      { label: 'Base Paper Link', value: np(res.basePaperLink) },
      { label: 'Year of Publication', value: np(res.yearOfPublication) },
    ];
  }

  const allTracks = {
    selectedType: project?.projectType || '',
    industry: {
      industryName: opt(ind.industryName),
      place: opt(ind.place),
      industryWebsiteLink: opt(ind.industryWebsiteLink),
      stipend: opt(ind.stipend),
      contactNumber: opt(ind.contactNumber),
      stipendAmount: opt(ind.stipendAmount),
    },
    inHouse: {
      departmentName: opt(inh.departmentName),
      staffInCharge: opt(inh.staffInCharge),
      staffSignDetails: opt(inh.staffSignDetails),
    },
    sih: {
      problemStatementId: opt(sih.problemStatementId),
      organization: opt(sih.organization),
      category: opt(sih.category),
      theme: opt(sih.theme),
    },
    research: {
      problemDomain: opt(res.problemDomain),
      journalName: opt(res.journalName),
      basePaperLink: opt(res.basePaperLink),
      yearOfPublication: opt(res.yearOfPublication),
    },
  };

  const now = new Date();
  const nowIso = now.toISOString();
  const formattedGeneratedAt = now.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
    timeZone: 'Asia/Kolkata',
  }) + ' IST';

  const latestUpd = updates[0];
  const latestRev = reviews.find((r) => r.reviewNo === reviewNo) || reviews[0] || null;
  const prevRev =
    reviews.find((r) => r.reviewNo < (latestRev?.reviewNo ?? reviewNo)) ||
    (reviews.length > 1 ? reviews[1] : null);

  const teamMembersFormatted = team
    ? (team.memberDetails?.length
        ? team.memberDetails.map((m) => `${m.studentName} (${m.registerNo})`)
        : team.memberEmails
      ).join(', ')
    : 'Not allotted';

  const uploadedDocs = milestoneRows
    .filter((m) => m.evidence_url !== 'Not Provided')
    .map((m) => `${m.milestone_id}: ${m.evidence_url}`);
  const fileReferencesText = uploadedDocs.length
    ? uploadedDocs.join(' | ')
    : 'No review milestone documents submitted yet';

  const projectEvidenceSummary = presSummary.projectEvidenceItems.length
    ? presSummary.projectEvidenceItems
        .map((e) => {
          const label = opt(e.evidenceTitle) || opt(e.projectEvidenceType) || 'Project Evidence';
          return `${label}: ${opt(e.projectEvidenceUrl)}`;
        })
        .join(' | ')
    : 'No project evidence links submitted yet';

  const completedMilestonesSummary =
    approvedMilestones > 0
      ? `${approvedMilestones} / ${calendar.length} approved (${approvedList.map((m) => m.milestone_id).join(', ')})`
      : submittedMilestones > 0
        ? `None approved yet (${submittedMilestones} submitted / awaiting evaluation)`
        : 'None approved yet';

  const workCompletedSummary = latestUpd
    ? `Week ${latestUpd.weekNo}: ${latestUpd.workCompleted}`
    : 'No weekly progress update logged yet';

  const challengesAndNextSummary = latestUpd
    ? `Challenges: ${opt(latestUpd.challenges) || 'None'} | Next Plan: ${opt(latestUpd.nextPlan) || 'Not Provided'}`
    : 'Challenges: None recorded | Next Plan: Not Provided';

  const repoLinksSummary = `GitHub: ${opt(project?.githubUrl || latestUpd?.githubUrl) || 'Not provided'} | Canva: ${presSummary.latestCanvaUrl || 'Not provided'} | Demo: ${presSummary.latestDemoUrl || 'Not provided'}${presSummary.latestVideoUrl ? ` | Video: ${presSummary.latestVideoUrl}` : ''}`;

  const resolvedGuideEmail = opt(student.facultyEmail || project?.facultyEmail || guide?.email);
  const assignedGuideDisplay = guide?.facultyName
    ? `${guide.facultyName}${resolvedGuideEmail ? ` (${resolvedGuideEmail})` : ''}`
    : resolvedGuideEmail || 'Not allotted';

  const resolvedDeptLabel = resolveDepartmentName(
    student.departmentId,
    snapshot.departments,
    student.programme ? `Department of ${student.programme}` : undefined
  );

  return {
    header: {
      institution: 'Sri Ramakrishna College of Arts & Science for Women (SRCW)',
      institution_dept: `SRCW — ${resolvedDeptLabel.toUpperCase()}`,
      department: resolvedDeptLabel,
      academic_year: snapshot.settings.academicYear,
      semester: snapshot.settings.semester,
      completion_deadline: snapshot.settings.completionDeadline,
      final_demo_date: snapshot.settings.finalDemoDate,
      report_title: 'Comprehensive Project Review Report',
      report_id: reportId,
      generated_date: formattedGeneratedAt,
      review_cycle: `Review No. ${reviewNo} (${latestRev?.reviewDate || nowIso.slice(0, 10)})`,
    },
    student: {
      Student_Name: np(student.studentName),
      Register_No: np(student.registerNo),
      College_Email: np(student.studentEmail),
      Department: np(student.departmentId),
      Programme: np(student.programme),
      Year: np(student.year),
      Section: np(student.section),
      Guide_Name: np(guide?.facultyName || resolvedGuideEmail || 'Not allotted'),
      Guide_Email: resolvedGuideEmail || 'Not allotted',
      Assigned_Guide: assignedGuideDisplay,
      HoD_Email: opt(student.hodEmail) || 'Not allotted',
      Team_ID: opt(team?.teamId) || 'Not allotted',
      Team_Name: opt(team?.teamName) || 'Not in a team',
      Team_Code: opt(team?.teamCode) || '-',
      Team_Status: opt(team?.membershipStatus) || 'No Team',
      Team_Members: teamMembersFormatted,
    },
    project: project
      ? {
          Project_ID: np(project.projectId),
          Project_Title: np(project.projectTitle),
          Domain: np(project.primaryDomain || project.domain),
          Project_Area: np(project.projectArea),
          Project_Type: opt(project.projectType) || 'None Selected (Optional)',
          Approval_Status: np(project.approvalStatus),
          Project_Status: np(project.projectStatus),
          Problem_Statement: np(project.problemStatement),
          Objectives: np(project.objectives),
          Existing_System: np(project.existingSystem),
          Proposed_Solution: np(project.proposedSolution),
          Scope: np(project.scope),
          Limitations: np(project.limitations),
          Tech_Stack: np(project.technologyStack || project.techStack),
          Methodology: np(project.methodology),
          Project_Modules: np(project.projectModules),
          Description: np(project.description),
          Classification_Rows: classificationRows,
          All_Tracks: allTracks,
        }
      : {
          Project_ID: 'Not Provided',
          Project_Title: 'Not Provided',
          Domain: 'Not Provided',
          Project_Area: 'Not Provided',
          Project_Type: 'None Selected (Optional)',
          Approval_Status: 'Not Provided',
          Project_Status: 'Not Provided',
          Problem_Statement: 'Not Provided',
          Objectives: 'Not Provided',
          Tech_Stack: 'Not Provided',
          Description: 'Not Provided',
          Classification_Rows: [],
          All_Tracks: allTracks,
        },
    review_details: {
      Report_ID: reportId,
      Review_No: reviewNo,
      Review_Date: latestRev?.reviewDate || nowIso.slice(0, 10),
      Generated_At: formattedGeneratedAt,
      Generated_By: actorEmail,
      Previous_Remarks: prevRev ? opt(prevRev.guideRemarks) : latestRev ? opt(latestRev.guideRemarks) : 'No prior review recorded.',
      Pending_Actions: prevRev
        ? opt(prevRev.nextAction || prevRev.corrections) || 'None'
        : latestRev
          ? opt(latestRev.nextAction || latestRev.corrections) || 'None'
          : 'None',
    },
    previous_review: prevRev,
    reviews_history: reviews.slice(0, 4).map((r) => ({
      review_no: r.reviewNo,
      review_date: formatDisplayDate(r.reviewDate),
      status: r.status,
      verified_pct: r.verifiedPct ?? 0,
      guide_remarks: np(r.guideRemarks),
      next_action: np(r.nextAction || r.corrections),
    })),
    current_progress: {
      target_pct: targetPct,
      reported_pct: reportedPct,
      verified_pct: verifiedPct,
      tracking_status: track.label,
      milestones_approved: approvedMilestones,
      milestones_submitted: submittedMilestones,
      milestones_revision: revisionMilestones,
      milestones_pending: pendingMilestones,
      milestones_total: calendar.length,
      milestone_rows: milestoneRows,
      completed_milestones_summary: completedMilestonesSummary,
      latest_work_completed: workCompletedSummary,
      latest_challenges: challengesAndNextSummary,
      latest_next_plan: np(latestUpd?.nextPlan),
      repository_links_summary: repoLinksSummary,
      project_evidence_summary: projectEvidenceSummary,
      file_references: fileReferencesText,
    },
    technical_evidence: {
      github_url: np(project?.githubUrl || latestUpd?.githubUrl),
      canva_url: np(presSummary.latestCanvaUrl),
      demo_url: np(presSummary.latestDemoUrl),
      video_url: np(presSummary.latestVideoUrl),
      project_evidence_summary: projectEvidenceSummary,
      project_evidence_items: presSummary.projectEvidenceItems.map((e) => ({
        presentation_id: e.presentationId,
        title: opt(e.evidenceTitle) || opt(e.projectEvidenceType) || 'Project Evidence',
        evidence_type: opt(e.projectEvidenceType) || 'Project Evidence',
        submission_date: e.submissionDate ? formatDisplayDate(e.submissionDate) : 'Not Provided',
        url: opt(e.projectEvidenceUrl),
      })),
      milestone_evidence_summary: fileReferencesText,
    },
    guide_evaluation: latestRev
      ? {
          Has_Evaluation: true,
          Status: np(latestRev.status),
          Guide_Remarks: np(latestRev.guideRemarks),
          Strengths: opt(latestRev.strengths),
          Corrections: opt(latestRev.corrections),
          Next_Action: opt(latestRev.nextAction),
          Next_Review_Date: latestRev.nextReviewDate ? formatDisplayDate(latestRev.nextReviewDate) : 'Not Provided',
          Demo_Ready_Confirmed: Boolean(latestRev.demoReadyConfirmed),
        }
      : {
          Has_Evaluation: false,
          Status: 'Pending',
          Guide_Remarks: '',
          Strengths: '',
          Corrections: '',
          Next_Action: '',
          Next_Review_Date: '',
          Demo_Ready_Confirmed: false,
        },
  };
}

export async function generateAndSaveReviewReport(
  actor: UserAccount,
  snapshot: PortalSnapshot,
  student: StudentRecord,
  reviewNo: number
): Promise<{
  reportId: string;
  fileName: string;
  pdfBlob: Blob;
  reportSnapshot: Record<string, unknown>;
  refreshedSnapshot: PortalSnapshot;
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Authentication required to generate Review PDF.');
  }

  const { snapshot: liveSnapshot, student: liveStudent } = await refreshLiveStudentReportSnapshot(
    snapshot,
    student,
    actor
  );

  const liveEmail = normalizeEmail(liveStudent.studentEmail);
  const liveProject =
    liveSnapshot.projects.find(
      (p) => p.studentId === liveStudent.studentId || normalizeEmail(p.studentEmail) === liveEmail
    ) || null;
  const actorEmail = normalizeEmail(auth.currentUser?.email || actor.email);
  const resolvedFacultyEmail =
    normalizeEmail(liveStudent.facultyEmail || liveProject?.facultyEmail || (actor.role === 'Faculty' ? actorEmail : '')) ||
    undefined;
  const resolvedHodEmail =
    normalizeEmail(liveStudent.hodEmail || liveProject?.hodEmail || (actor.role === 'HOD' ? actorEmail : '')) ||
    undefined;
  const resolvedDeptId = (liveStudent.departmentId || liveProject?.departmentId || actor.departmentId || '').trim() || undefined;

  const reportId = makeRecordId('RPT');
  const fileName = `${reportId}_${cleanSafeId(liveStudent.registerNo)}_Review${reviewNo}.pdf`;
  const reportSnapshot = buildComprehensiveReportSnapshot(actorEmail, liveSnapshot, liveStudent, reviewNo, reportId);

  const resp = await fetch(buildApiUrl('/api/reports/pdf'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fileName, snapshot: reportSnapshot }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(errText || `PDF generation failed (${resp.status})`);
  }
  const pdfBlob = await resp.blob();

  try {
    await withFirestoreOfflineRetry(() =>
      setDoc(
        doc(db, 'generated_reports', reportId),
        stripEmpty({
          reportId,
          studentId: liveStudent.studentId,
          studentEmail: liveEmail,
          facultyEmail: resolvedFacultyEmail,
          hodEmail: resolvedHodEmail,
          departmentId: resolvedDeptId,
          reviewNo,
          generatedAt: serverTimestamp(),
          generatedBy: actorEmail,
          fileName,
          snapshot: reportSnapshot,
        })
      )
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `generated_reports/${reportId}`);
  }

  await safeRecordAuditLog(
    actorEmail,
    'GENERATE_REVIEW_PDF',
    'generated_reports',
    reportId,
    `Generated ${fileName}.`,
    { departmentId: resolvedDeptId }
  );

  const savedRecord: GeneratedReportRecord = {
    reportId,
    studentId: liveStudent.studentId,
    studentEmail: liveEmail,
    facultyEmail: resolvedFacultyEmail,
    hodEmail: resolvedHodEmail,
    departmentId: resolvedDeptId,
    reviewNo,
    generatedAt: new Date().toISOString(),
    generatedBy: actorEmail,
    fileName,
    snapshot: reportSnapshot,
  };
  const updatedSnapshot: PortalSnapshot = {
    ...liveSnapshot,
    generatedReports: [savedRecord, ...liveSnapshot.generatedReports],
  };

  return { reportId, fileName, pdfBlob, reportSnapshot, refreshedSnapshot: updatedSnapshot };
}

export async function renderLiveReviewReportPdf(
  actor: UserAccount,
  snapshot: PortalSnapshot,
  student: StudentRecord,
  reviewNo: number
): Promise<{
  reportId: string;
  fileName: string;
  pdfBlob: Blob;
  reportSnapshot: Record<string, unknown>;
  refreshedSnapshot: PortalSnapshot;
}> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Authentication required to download Review PDF.');
  }

  const { snapshot: liveSnapshot, student: liveStudent } = await refreshLiveStudentReportSnapshot(
    snapshot,
    student,
    actor
  );
  const reportId = `RPT-LIVE-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
  const fileName = `SRCW_Review_Report_${cleanSafeId(liveStudent.registerNo)}_Review${reviewNo}.pdf`;
  const reportSnapshot = buildComprehensiveReportSnapshot(actor.email, liveSnapshot, liveStudent, reviewNo, reportId);

  const resp = await fetch(buildApiUrl('/api/reports/pdf'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fileName, snapshot: reportSnapshot }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(errText || `PDF generation failed (${resp.status})`);
  }
  const pdfBlob = await resp.blob();
  return { reportId, fileName, pdfBlob, reportSnapshot, refreshedSnapshot: liveSnapshot };
}

export async function fetchReviewReportPdf(report: GeneratedReportRecord): Promise<Blob> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('Authentication required.');
  const resp = await fetch(buildApiUrl('/api/reports/pdf'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fileName: report.fileName, snapshot: report.snapshot }),
  });
  if (!resp.ok) {
    throw new Error(`Failed to render PDF (${resp.status})`);
  }
  return await resp.blob();
}

export function buildDepartmentProgressReportSnapshot(
  actor: UserAccount,
  snapshot: PortalSnapshot,
  reportId: string
): Record<string, unknown> {
  const deptId = actor.departmentId?.trim();
  if (!deptId || deptId === 'DEPT-ALL') {
    throw new Error('A valid single Department ID is required to generate a Department Progress Report.');
  }
  const actorEmail = normalizeEmail(actor.email);

  const deptStudents = snapshot.students
    .filter((s) => s.departmentId === deptId || (!s.departmentId && normalizeEmail(s.hodEmail) === actorEmail))
    .sort((a, b) => a.registerNo.localeCompare(b.registerNo));
  const deptStudentIds = new Set(deptStudents.map((s) => s.studentId).filter(Boolean));
  const deptStudentEmails = new Set(deptStudents.map((s) => normalizeEmail(s.studentEmail)).filter(Boolean));

  const belongsToDept = (row: { departmentId?: string; studentId?: string; studentEmail?: string }): boolean =>
    row.departmentId === deptId ||
    (Boolean(row.studentId) && deptStudentIds.has(row.studentId!)) ||
    (Boolean(row.studentEmail) && deptStudentEmails.has(normalizeEmail(row.studentEmail)));

  const deptFaculty = snapshot.faculty
    .filter((f) => f.departmentId === deptId || (!f.departmentId && normalizeEmail(f.hodEmail) === actorEmail))
    .sort((a, b) => a.facultyName.localeCompare(b.facultyName));
  const deptProjects = snapshot.projects.filter(belongsToDept);
  const deptTeams = snapshot.teams.filter((t) => t.departmentId === deptId);
  const deptUpdates = snapshot.progressUpdates.filter(belongsToDept);
  const deptReviews = snapshot.reviews.filter(belongsToDept);
  const deptSubmissions = snapshot.milestoneSubmissions.filter(belongsToDept);
  const deptLegacyMilestones = snapshot.studentMilestones.filter(belongsToDept);

  const deptName = resolveDepartmentName(
    deptId,
    snapshot.departments,
    actor.departmentName || (deptStudents[0]?.programme ? `Department of ${deptStudents[0].programme}` : undefined)
  );

  const calendar = getActiveReviewCalendar(snapshot.settings);
  const { targetPct, evalDate } = getTargetPctForSettings(snapshot.settings);

  const now = new Date();
  const formattedGeneratedAt =
    now.toLocaleString('en-IN', {
      day: '2-digit',
      month: 'short',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: true,
      timeZone: 'Asia/Kolkata',
    }) + ' IST';

  const resolvedByStudent = deptStudents.map((s) => ({
    student: s,
    project: resolveCanonicalProjectForStudent(s, deptProjects, snapshot.settings.academicYear),
  }));
  const resolvedProjects = resolvedByStudent
    .map((entry) => entry.project)
    .filter((p): p is ProjectRecord => Boolean(p));

  const activeStudentsCount = deptStudents.filter((s) => s.activeStatus === 'ACTIVE').length;
  const inactiveStudentsCount = deptStudents.length - activeStudentsCount;

  const industryCount = resolvedProjects.filter((p) => p.projectType === 'Industry').length;
  const inHouseCount = resolvedProjects.filter((p) => p.projectType === 'In-House').length;
  const sihCount = resolvedProjects.filter((p) => p.projectType === 'SIH').length;
  const researchCount = resolvedProjects.filter((p) => p.projectType === 'Research').length;
  const unclassifiedCount = Math.max(
    0,
    resolvedProjects.length - (industryCount + inHouseCount + sihCount + researchCount)
  );

  const topicsApproved = resolvedProjects.filter((p) => normalizeApprovalStatus(p.approvalStatus) === 'Approved').length;
  const topicsSubmitted = resolvedProjects.filter((p) => normalizeApprovalStatus(p.approvalStatus) === 'Submitted').length;
  const topicsRevision = resolvedProjects.filter(
    (p) => normalizeApprovalStatus(p.approvalStatus) === 'Revision Required'
  ).length;
  const topicsDraft = resolvedProjects.filter((p) => normalizeApprovalStatus(p.approvalStatus) === 'Draft').length;
  const topicsNotSubmitted = Math.max(0, deptStudents.length - resolvedProjects.length);

  const completedCount = resolvedProjects.filter((p) => normalizeProjectStatus(p.projectStatus) === 'Completed').length;
  const inProgressCount = resolvedProjects.filter((p) => normalizeProjectStatus(p.projectStatus) === 'In Progress').length;
  const pendingStatusCount = resolvedProjects.filter((p) => normalizeProjectStatus(p.projectStatus) === 'Pending').length;
  const demoReadyCount = resolvedProjects.filter((p) => Boolean(p.demoReady)).length;

  let totalVerifiedPct = 0;
  let totalReportedPct = 0;
  let onTrackCount = 0;
  let attentionCount = 0;
  let criticalCount = 0;
  let unassignedGuideCount = 0;
  let pendingVerificationTotal = 0;

  const studentRows = resolvedByStudent.map(({ student: s, project: prj }) => {
    const sEmail = normalizeEmail(s.studentEmail);
    const guide = s.facultyId
      ? deptFaculty.find((f) => f.facultyId === s.facultyId)
      : deptFaculty.find((f) => normalizeEmail(f.email) === normalizeEmail(s.facultyEmail));
    const guideDisplay = guide
      ? `${guide.facultyName}`
      : s.facultyEmail
        ? s.facultyEmail
        : 'Not Available';
    if (!guide && !s.facultyEmail) {
      unassignedGuideCount += 1;
    }

    const stuUpdates = deptUpdates
      .filter((u) => u.studentId === s.studentId || (sEmail && normalizeEmail(u.studentEmail) === sEmail))
      .sort((a, b) => b.weekNo - a.weekNo);
    const verifiedPct = prj ? Number(prj.verifiedPct ?? 0) : 0;
    const reportedPct = prj
      ? Number(prj.reportedPct ?? (stuUpdates[0]?.studentReportedPct ?? 0))
      : stuUpdates[0]?.studentReportedPct ?? 0;
    totalVerifiedPct += verifiedPct;
    totalReportedPct += reportedPct;

    const track = computeTrackingStatus(verifiedPct, targetPct, snapshot.settings);
    if (track.label === 'On Track') onTrackCount += 1;
    else if (track.label === 'Attention') attentionCount += 1;
    else criticalCount += 1;

    let msApproved = 0;
    let msSubmitted = 0;
    let msRevision = 0;
    calendar.forEach((m) => {
      const eff = getEffectiveMilestoneState(
        m.milestoneId,
        s.studentId,
        deptSubmissions,
        deptLegacyMilestones,
        s.studentEmail
      );
      if (eff.status === 'Approved') msApproved += 1;
      else if (eff.status === 'Submitted') msSubmitted += 1;
      else if (eff.status === 'Revision Required') msRevision += 1;
    });
    pendingVerificationTotal += msSubmitted;

    return {
      student_id: s.studentId,
      register_no: s.registerNo || 'Not Available',
      student_name: s.studentName || 'Not Available',
      email: s.studentEmail || 'Not Available',
      programme: s.programme || 'Not Available',
      year_section: [s.year, s.section].filter(Boolean).join(' / ') || 'Not Available',
      guide_name: guideDisplay,
      project_id: prj?.projectId || 'Not Available',
      project_title: prj?.projectTitle || 'Not Available',
      project_type: prj?.projectType || 'Not Available',
      approval_status: prj ? normalizeApprovalStatus(prj.approvalStatus) : 'Not Available',
      project_status: prj ? normalizeProjectStatus(prj.projectStatus) : 'Not Available',
      verified_pct: verifiedPct,
      reported_pct: reportedPct,
      milestones_approved: msApproved,
      milestones_submitted: msSubmitted,
      milestones_revision: msRevision,
      milestones_total: calendar.length,
      tracking_status: prj ? track.label : 'Critical',
      latest_week: stuUpdates[0]?.weekNo ?? 0,
      demo_ready: prj?.demoReady ? 'Yes' : 'No',
    };
  });

  const avgVerifiedPct =
    deptStudents.length > 0 ? Math.round((totalVerifiedPct / deptStudents.length) * 10) / 10 : 0;
  const avgReportedPct =
    deptStudents.length > 0 ? Math.round((totalReportedPct / deptStudents.length) * 10) / 10 : 0;

  const milestoneRows = calendar.map((m) => {
    let approvedCount = 0;
    let submittedCount = 0;
    let revisionCount = 0;
    let pendingCount = 0;
    deptStudents.forEach((s) => {
      const eff = getEffectiveMilestoneState(
        m.milestoneId,
        s.studentId,
        deptSubmissions,
        deptLegacyMilestones,
        s.studentEmail
      );
      if (eff.status === 'Approved') approvedCount += 1;
      else if (eff.status === 'Submitted') submittedCount += 1;
      else if (eff.status === 'Revision Required') revisionCount += 1;
      else pendingCount += 1;
    });
    const completionRatePct =
      deptStudents.length > 0 ? Math.round((approvedCount / deptStudents.length) * 1000) / 10 : 0;
    return {
      milestone_id: m.milestoneId,
      sequence_no: m.sequenceNo,
      review_title: m.reviewTitle,
      due_date: formatDisplayDate(m.reviewDate),
      deliverable: m.deliverable,
      target_pct: m.targetPct,
      approved_count: approvedCount,
      submitted_count: submittedCount,
      revision_count: revisionCount,
      pending_count: pendingCount,
      total_students: deptStudents.length,
      completion_rate_pct: completionRatePct,
    };
  });

  const facultyOverview = deptFaculty.map((f) => {
    const fEmail = normalizeEmail(f.email);
    const assigned = deptStudents.filter(
      (s) => s.facultyId === f.facultyId || normalizeEmail(s.facultyEmail) === fEmail
    );
    const assignedRows = studentRows.filter((sr) =>
      assigned.some((s) => s.studentId === sr.student_id)
    );
    const approvedTopics = assignedRows.filter((r) => r.approval_status === 'Approved').length;
    const completedProjects = assignedRows.filter((r) => r.project_status === 'Completed').length;
    const avgPct =
      assignedRows.length > 0
        ? Math.round(
            (assignedRows.reduce((sum, r) => sum + r.verified_pct, 0) / assignedRows.length) * 10
          ) / 10
        : 0;
    const pendingVerifications = assignedRows.reduce((sum, r) => sum + r.milestones_submitted, 0);
    const reviewsConducted = deptReviews.filter(
      (rv) => normalizeEmail(rv.reviewedBy) === fEmail || normalizeEmail(rv.facultyEmail) === fEmail
    ).length;

    return {
      faculty_id: f.facultyId,
      faculty_name: f.facultyName || 'Not Available',
      email: f.email || 'Not Available',
      designation: f.designation || 'Not Available',
      active_status: f.activeStatus || 'ACTIVE',
      assigned_students_count: assigned.length,
      approved_topics_count: approvedTopics,
      completed_count: completedProjects,
      avg_verified_pct: avgPct,
      pending_verifications_count: pendingVerifications,
      reviews_conducted_count: reviewsConducted,
    };
  });

  const revisionMilestonesTotal = milestoneRows.reduce((sum, m) => sum + m.revision_count, 0);
  const keyObservations: string[] = [];
  if (deptStudents.length === 0) {
    keyObservations.push(`No students are currently registered under ${deptName} (${deptId}).`);
  } else {
    keyObservations.push(
      `${topicsApproved} of ${deptStudents.length} student(s) have Approved project topics (${topicsSubmitted} Submitted awaiting approval); ${topicsNotSubmitted} student(s) have not yet saved a project proposal.`
    );
    if (unassignedGuideCount > 0) {
      keyObservations.push(`${unassignedGuideCount} student(s) do not have an assigned faculty guide.`);
    }
    if (pendingVerificationTotal > 0) {
      keyObservations.push(
        `${pendingVerificationTotal} milestone evidence submission(s) are currently awaiting faculty guide verification.`
      );
    }
    if (topicsRevision + revisionMilestonesTotal > 0) {
      keyObservations.push(
        `${topicsRevision} project proposal(s) and ${revisionMilestonesTotal} milestone submission(s) are marked Revision Required.`
      );
    }
    if (criticalCount > 0) {
      keyObservations.push(
        `${criticalCount} student(s) are in Critical schedule variance relative to the current evaluation target (${targetPct}%).`
      );
    }
    keyObservations.push(
      `${demoReadyCount} of ${deptStudents.length} student project(s) are confirmed Demo Ready.`
    );
  }

  return {
    header: {
      institution: 'Sri Ramakrishna College of Arts & Science for Women (SRCW)',
      institution_dept: `SRCW — ${deptName.toUpperCase()}`,
      report_title: 'Department Final-Year Project Progress Report',
      department_id: deptId,
      department_name: deptName,
      academic_year: snapshot.settings.academicYear,
      semester: snapshot.settings.semester,
      completion_deadline: formatDisplayDate(snapshot.settings.completionDeadline),
      final_demo_date: formatDisplayDate(snapshot.settings.finalDemoDate),
      report_id: reportId,
      generated_at: formattedGeneratedAt,
      generated_by_name: actor.displayName || actor.email,
      generated_by_email: actor.email,
      hod_display: `${actor.displayName || 'Not Available'} (${actor.email})`,
    },
    overview: {
      total_students: deptStudents.length,
      active_students: activeStudentsCount,
      inactive_students: inactiveStudentsCount,
      total_faculty: deptFaculty.length,
      total_projects: resolvedProjects.length,
      total_teams: deptTeams.length,
      industry_count: industryCount,
      in_house_count: inHouseCount,
      sih_count: sihCount,
      research_count: researchCount,
      unclassified_count: unclassifiedCount,
      topics_approved: topicsApproved,
      topics_submitted: topicsSubmitted,
      topics_revision: topicsRevision,
      topics_draft: topicsDraft,
      topics_not_submitted: topicsNotSubmitted,
    },
    progress_summary: {
      evaluation_date: formatDisplayDate(evalDate),
      target_pct: targetPct,
      avg_verified_pct: avgVerifiedPct,
      avg_reported_pct: avgReportedPct,
      completed_projects_count: completedCount,
      in_progress_projects_count: inProgressCount,
      pending_projects_count: pendingStatusCount,
      demo_ready_count: demoReadyCount,
      on_track_count: onTrackCount,
      attention_count: attentionCount,
      critical_count: criticalCount,
      total_weekly_updates: deptUpdates.length,
      total_reviews_recorded: deptReviews.length,
    },
    milestone_progress: milestoneRows,
    faculty_overview: facultyOverview,
    student_progress_rows: studentRows,
    department_summary: {
      overall_health_summary:
        deptStudents.length > 0
          ? `${deptName} (${deptId}) tracks ${deptStudents.length} student(s) and ${deptFaculty.length} faculty guide(s). Average verified progress is ${avgVerifiedPct}% against the ${targetPct}% schedule target (${onTrackCount} On Track, ${attentionCount} Attention, ${criticalCount} Critical).`
          : `No student records found for ${deptName} (${deptId}).`,
      unassigned_guides_count: unassignedGuideCount,
      missing_proposals_count: topicsNotSubmitted,
      pending_milestone_verifications_count: pendingVerificationTotal,
      revision_required_total: topicsRevision + revisionMilestonesTotal,
      key_observations: keyObservations,
    },
  };
}

export async function generateAndSaveDepartmentReport(
  actor: UserAccount,
  _snapshot?: PortalSnapshot
): Promise<{
  reportId: string;
  fileName: string;
  pdfBlob: Blob;
  reportSnapshot: Record<string, unknown>;
  record: DepartmentReportRecord;
  refreshedSnapshot: PortalSnapshot;
}> {
  if (actor.role !== 'HOD' && actor.role !== 'Administrator') {
    throw new Error('Only HoD or Administrator can generate a Department Progress Report.');
  }
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Authentication required to generate Department Progress Report PDF.');
  }

  const liveSnapshot = await fetchPortalData(actor);
  const reportId = makeRecordId('DRPT');
  const deptId = actor.departmentId?.trim();
  const reportSnapshot = buildDepartmentProgressReportSnapshot(actor, liveSnapshot, reportId);
  const hdr = reportSnapshot.header as Record<string, string>;
  const fileName = `${reportId}_${cleanSafeId(deptId)}_Department_Progress_Report.pdf`;

  const resp = await fetch(buildApiUrl('/api/reports/department-pdf'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fileName, snapshot: reportSnapshot }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(errText || `Department PDF generation failed (${resp.status})`);
  }
  const pdfBlob = await resp.blob();

  try {
    await setDoc(
      doc(db, 'department_reports', reportId),
      stripEmpty({
        reportId,
        departmentId: deptId,
        departmentName: hdr.department_name || deptId,
        academicYear: hdr.academic_year || liveSnapshot.settings.academicYear,
        semester: hdr.semester || liveSnapshot.settings.semester,
        generatedAt: serverTimestamp(),
        generatedBy: normalizeEmail(actor.email),
        generatedByName: actor.displayName || actor.email,
        fileName,
        snapshot: reportSnapshot,
      })
    );
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `department_reports/${reportId}`);
  }

  await recordAuditLog(
    actor.email,
    'GENERATE_DEPARTMENT_REPORT_PDF',
    'department_reports',
    reportId,
    `Generated department progress report ${fileName} for ${hdr.department_name || deptId}.`,
    { departmentId: deptId, departmentName: hdr.department_name || deptId }
  );

  const record: DepartmentReportRecord = {
    reportId,
    departmentId: deptId,
    departmentName: hdr.department_name || deptId,
    academicYear: hdr.academic_year || liveSnapshot.settings.academicYear,
    semester: hdr.semester || liveSnapshot.settings.semester,
    generatedAt: new Date().toISOString(),
    generatedBy: normalizeEmail(actor.email),
    generatedByName: actor.displayName || actor.email,
    fileName,
    snapshot: reportSnapshot,
  };

  const refreshedSnapshot: PortalSnapshot = {
    ...liveSnapshot,
    departmentReports: [record, ...liveSnapshot.departmentReports],
  };

  return { reportId, fileName, pdfBlob, reportSnapshot, record, refreshedSnapshot };
}

export async function renderLiveDepartmentReportPdf(actor: UserAccount): Promise<{
  reportId: string;
  fileName: string;
  pdfBlob: Blob;
  reportSnapshot: Record<string, unknown>;
  refreshedSnapshot: PortalSnapshot;
}> {
  if (actor.role !== 'HOD' && actor.role !== 'Administrator') {
    throw new Error('Only HoD or Administrator can download a Department Progress Report.');
  }
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) {
    throw new Error('Authentication required to download Department Progress Report PDF.');
  }

  const liveSnapshot = await fetchPortalData(actor);
  const deptId = actor.departmentId?.trim();
  const reportId = `DRPT-LIVE-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}`;
  const reportSnapshot = buildDepartmentProgressReportSnapshot(actor, liveSnapshot, reportId);
  const fileName = `SRCW_${cleanSafeId(deptId)}_Department_Progress_Report.pdf`;

  const resp = await fetch(buildApiUrl('/api/reports/department-pdf'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fileName, snapshot: reportSnapshot }),
  });
  if (!resp.ok) {
    const errText = await resp.text();
    throw new Error(errText || `Department PDF generation failed (${resp.status})`);
  }
  const pdfBlob = await resp.blob();
  return { reportId, fileName, pdfBlob, reportSnapshot, refreshedSnapshot: liveSnapshot };
}

export async function fetchDepartmentReportPdf(report: DepartmentReportRecord): Promise<Blob> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('Authentication required.');
  const resp = await fetch(buildApiUrl('/api/reports/department-pdf'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ fileName: report.fileName, snapshot: report.snapshot }),
  });
  if (!resp.ok) {
    throw new Error(`Failed to render Department PDF (${resp.status})`);
  }
  return await resp.blob();
}

export async function downloadAuthenticatedTemplate(
  type: 'students' | 'faculty' | 'projects',
  format: 'csv' | 'xlsx'
): Promise<void> {
  const idToken = await auth.currentUser?.getIdToken();
  if (!idToken) throw new Error('Sign in required to download import templates.');
  const resp = await fetch(buildApiUrl(`/api/templates/${type}/${format}`), {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${idToken}` },
  });
  if (!resp.ok) {
    throw new Error(`Template download failed (${resp.status})`);
  }
  const blob = await resp.blob();
  triggerBlobDownload(`${type}_import_template.${format}`, blob);
}

export function triggerBlobDownload(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}
