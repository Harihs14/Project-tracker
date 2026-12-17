export type UserRole = 'Administrator' | 'Dean' | 'HOD' | 'Faculty' | 'Student';
export type ActiveStatus = 'ACTIVE' | 'INACTIVE';
export type ApprovalStatus = 'Draft' | 'Submitted' | 'Approved' | 'Revision Required';
export type ProjectStatus = 'Pending' | 'In Progress' | 'Completed';
export type ProjectType = 'Industry' | 'In-House' | 'SIH' | 'Research';
export type ReviewStatus =
  | 'Pending'
  | 'Submitted by student'
  | 'Reviewed'
  | 'Revision required'
  | 'Approved'
  | 'Not ready / absent';
export type MilestoneStatus = 'Pending' | 'Submitted' | 'Approved' | 'Revision Required';
export type TeamMembershipStatus = 'Pending Minimum Members' | 'Active';

export interface IndustryProjectDetails {
  industryName?: string;
  place?: string;
  industryWebsiteLink?: string;
  stipend?: 'Yes' | 'No' | '';
  contactNumber?: string;
  stipendAmount?: string;
}

export interface InHouseProjectDetails {
  departmentName?: string;
  staffInCharge?: string;
  staffSignDetails?: string;
}

export interface SihProjectDetails {
  problemStatementId?: string;
  organization?: string;
  category?: string;
  theme?: string;
}

export interface ResearchProjectDetails {
  problemDomain?: string;
  journalName?: string;
  basePaperLink?: string;
  yearOfPublication?: string;
}

export interface TeamMemberDetail {
  studentId: string;
  registerNo: string;
  studentName: string;
  email: string;
}

export interface TeamInvitationItem {
  email: string;
  studentId?: string;
  registerNo?: string;
  studentName?: string;
  invitedBy: string;
  invitedAt: string;
  status: 'Pending' | 'Accepted' | 'Rejected';
}

export interface DepartmentRecord {
  departmentId: string;
  departmentName: string;
  departmentCode?: string;
  hodEmail?: string;
  activeStatus: ActiveStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserAccount {
  uid: string;
  email: string;
  displayName: string;
  role: UserRole;
  departmentId: string;
  departmentName?: string;
  activeStatus: ActiveStatus;
  studentId?: string;
  facultyId?: string;
  classId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserInvite {
  inviteId: string;
  email: string;
  displayName: string;
  role: UserRole;
  departmentId: string;
  departmentName?: string;
  activeStatus: ActiveStatus;
  studentId?: string;
  facultyId?: string;
  classId?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface ClassRecord {
  classId: string;
  className: string;
  departmentId: string;
  academicYear?: string;
  semester?: string;
  section: string;
  facultyId?: string;
  facultyEmail?: string;
  hodEmail?: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface FacultyRecord {
  facultyId: string;
  facultyName: string;
  email: string;
  designation: string;
  departmentId: string;
  hodEmail?: string;
  activeStatus: ActiveStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface StudentRecord {
  studentId: string;
  registerNo: string;
  studentName: string;
  email: string;
  studentEmail: string;
  programme: string;
  year: string;
  section: string;
  departmentId: string;
  classId?: string;
  facultyId?: string;
  facultyEmail?: string;
  hodEmail?: string;
  activeTeamId?: string;
  activeStatus: ActiveStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProjectRecord {
  projectId: string;
  studentId: string;
  studentEmail: string;
  classId?: string;
  facultyId?: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId: string;
  academicYear?: string;
  teamId?: string;
  projectTitle: string;
  domain: string;
  primaryDomain?: string;
  projectArea?: string;
  problemStatement?: string;
  objectives?: string;
  existingSystem?: string;
  proposedSolution?: string;
  scope?: string;
  limitations?: string;
  methodology?: string;
  techStack?: string;
  technologyStack?: string;
  projectModules?: string;
  description?: string;
  githubUrl?: string;
  projectType?: ProjectType;
  industryDetails?: IndustryProjectDetails;
  inHouseDetails?: InHouseProjectDetails;
  sihDetails?: SihProjectDetails;
  researchDetails?: ResearchProjectDetails;
  approvalStatus: ApprovalStatus;
  projectStatus: ProjectStatus;
  approvalRemarks?: string;
  verifiedPct: number;
  reportedPct: number;
  demoReady: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProjectTeamRecord {
  teamId: string;
  teamCode?: string;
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
  teamLeaderId?: string;
  memberStudentIds?: string[];
  memberEmails: string[];
  memberDetails?: TeamMemberDetail[];
  invitedEmails?: string[];
  pendingInvites?: TeamInvitationItem[];
  teamSize?: number;
  minTeamSize?: number;
  maxTeamSize?: number;
  membershipStatus?: TeamMembershipStatus;
  createdAt?: string;
  updatedAt?: string;
}

export interface ProgressUpdateRecord {
  updateId: string;
  projectId?: string;
  studentId: string;
  studentEmail: string;
  facultyId?: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId?: string;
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
  guideVerifiedPct?: number;
  verifiedBy?: string;
  submittedAt?: string;
}

export interface ReviewRecord {
  reviewId: string;
  studentId: string;
  studentEmail: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId?: string;
  reviewNo: number;
  reviewDate: string;
  status: ReviewStatus;
  guideRemarks: string;
  strengths?: string;
  corrections?: string;
  nextAction?: string;
  nextReviewDate?: string;
  verifiedPct?: number;
  demoReadyConfirmed?: boolean;
  reviewedBy: string;
  reviewedAt?: string;
}

export interface MilestoneSubmissionRecord {
  submissionId: string;
  studentId: string;
  teamId?: string;
  projectId?: string;
  milestoneId: string;
  studentEmail: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId?: string;
  evidenceUrl: string;
  evidenceType?: string;
  submissionKind?: 'REVIEW_MILESTONE' | 'PROJECT_EVIDENCE';
  submissionDate: string;
  submissionStatus: 'Pending' | 'Submitted';
  guideDecision: 'Pending' | 'Approved' | 'Revision Required';
  guideRemarks?: string;
  reviewedBy?: string;
  submittedAt?: string;
  verifiedAt?: string;
  updatedAt?: string;
}

export interface StudentMilestoneRecord {
  smId: string;
  studentId: string;
  studentEmail: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId?: string;
  milestoneId: string;
  evidenceReference?: string;
  status: MilestoneStatus;
  guideRemarks?: string;
  reviewedBy?: string;
  submittedAt?: string;
  updatedAt?: string;
}

export interface PresentationRecord {
  presentationId: string;
  studentId: string;
  studentEmail: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId?: string;
  canvaUrl?: string;
  demoUrl?: string;
  videoUrl?: string;
  projectEvidenceUrl?: string;
  projectEvidenceType?: string;
  evidenceTitle?: string;
  submissionDate?: string;
  versionNo: number;
  updatedAt?: string;
}

export interface GeneratedReportRecord {
  reportId: string;
  studentId: string;
  studentEmail: string;
  facultyEmail?: string;
  hodEmail?: string;
  departmentId?: string;
  reviewNo: number;
  generatedAt?: string;
  generatedBy: string;
  fileName: string;
  snapshot: Record<string, unknown>;
}

export interface DepartmentReportRecord {
  reportId: string;
  departmentId: string;
  departmentName: string;
  academicYear: string;
  semester: string;
  generatedAt?: string;
  generatedBy: string;
  generatedByName?: string;
  fileName: string;
  snapshot: Record<string, unknown>;
}

export interface ImportLogRecord {
  importId: string;
  importedBy: string;
  departmentId?: string;
  importType: 'students' | 'faculty' | 'projects';
  fileName: string;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  insertedCount: number;
  createdAt?: string;
}

export interface AuditLogRecord {
  auditId: string;
  actorEmail: string;
  actorName?: string;
  actorRole?: string;
  departmentId?: string;
  departmentName?: string;
  action: string;
  entityType: string;
  entityId: string;
  summary: string;
  timestamp?: string;
}

export interface ReviewCalendarMilestoneItem {
  milestoneId: string;
  sequenceNo: number;
  reviewTitle: string;
  reviewDate: string; // YYYY-MM-DD
  deliverable: string;
  targetPct: number;
}

export interface SystemSettingRecord {
  settingKey: string;
  academicYear: string;
  semester: string;
  completionDeadline: string;
  finalDemoDate: string;
  onTrackMinVariance: number;
  attentionMinVariance: number;
  minTeamSize: number;
  maxTeamSize: number;
  reviewCalendar?: ReviewCalendarMilestoneItem[];
  evaluationDateOverride?: string;
  updatedBy: string;
  updatedAt?: string;
}

export interface PortalSnapshot {
  user: UserAccount;
  settings: SystemSettingRecord;
  departments: DepartmentRecord[];
  users: UserAccount[];
  invites: UserInvite[];
  classes: ClassRecord[];
  faculty: FacultyRecord[];
  students: StudentRecord[];
  projects: ProjectRecord[];
  teams: ProjectTeamRecord[];
  progressUpdates: ProgressUpdateRecord[];
  reviews: ReviewRecord[];
  milestoneSubmissions: MilestoneSubmissionRecord[];
  studentMilestones: StudentMilestoneRecord[];
  presentations: PresentationRecord[];
  generatedReports: GeneratedReportRecord[];
  departmentReports: DepartmentReportRecord[];
  importLogs: ImportLogRecord[];
  auditLogs: AuditLogRecord[];
}

export interface MilestoneDefinition {
  milestoneId: string;
  sequenceNo: number;
  milestoneName: string;
  description: string;
  dueDate: string;
  requiredEvidence: string;
  targetPct: number;
}

export interface ReviewCalendarEntry {
  milestoneId: string;
  sequenceNo: number;
  reviewTitle: string;
  reviewDate: string;
  expectedTargetPct: number;
  deliverable: string;
}

export const DEFAULT_REVIEW_CALENDAR: ReviewCalendarMilestoneItem[] = [
  {
    milestoneId: 'MS-01',
    sequenceNo: 1,
    reviewTitle: 'Review 1 – Topic & Guide Discussion',
    reviewDate: '2026-12-14',
    deliverable: 'Project title and guide discussion',
    targetPct: 10,
  },
  {
    milestoneId: 'MS-02',
    sequenceNo: 2,
    reviewTitle: 'Review 2 – Requirement Analysis',
    reviewDate: '2026-12-23',
    deliverable: 'Requirement analysis document',
    targetPct: 20,
  },
  {
    milestoneId: 'MS-03',
    sequenceNo: 3,
    reviewTitle: 'Review 3 (Development Phase 1)',
    reviewDate: '2027-01-13',
    deliverable: 'System design document and prototype',
    targetPct: 35,
  },
  {
    milestoneId: 'MS-04',
    sequenceNo: 4,
    reviewTitle: 'Review PPT',
    reviewDate: '2027-01-19',
    deliverable: 'PPT presentation',
    targetPct: 45,
  },
  {
    milestoneId: 'MS-05',
    sequenceNo: 5,
    reviewTitle: 'Review 4 (Development Phase 2)',
    reviewDate: '2027-02-01',
    deliverable: 'Implementation module',
    targetPct: 60,
  },
  {
    milestoneId: 'MS-06',
    sequenceNo: 6,
    reviewTitle: 'Review PPT',
    reviewDate: '2027-02-03',
    deliverable: 'PPT presentation',
    targetPct: 70,
  },
  {
    milestoneId: 'MS-07',
    sequenceNo: 7,
    reviewTitle: 'Review 5 (Development Phase 3)',
    reviewDate: '2027-02-14',
    deliverable: 'Testing report and bug fixes',
    targetPct: 80,
  },
  {
    milestoneId: 'MS-08',
    sequenceNo: 8,
    reviewTitle: 'Review PPT',
    reviewDate: '2027-02-17',
    deliverable: 'PPT presentation',
    targetPct: 85,
  },
  {
    milestoneId: 'MS-09',
    sequenceNo: 9,
    reviewTitle: 'Review 6 – Final Internal Review, Documentation Completion',
    reviewDate: '2027-02-24',
    deliverable: 'Final documentation',
    targetPct: 95,
  },
  {
    milestoneId: 'MS-10',
    sequenceNo: 10,
    reviewTitle: 'Review 7 – Final Mock Viva, Project Demonstration',
    reviewDate: '2027-02-28',
    deliverable: 'Project demonstration',
    targetPct: 100,
  },
];

export const DEFAULT_SETTINGS: SystemSettingRecord = {
  settingKey: 'portal_config',
  academicYear: '2026-2027',
  semester: 'Sixth Semester (Sem VI)',
  completionDeadline: '2027-02-28',
  finalDemoDate: '2027-03-01',
  onTrackMinVariance: -5,
  attentionMinVariance: -15,
  minTeamSize: 2,
  maxTeamSize: 3,
  reviewCalendar: DEFAULT_REVIEW_CALENDAR,
  evaluationDateOverride: '',
  updatedBy: 'system',
};

export function getActiveReviewCalendar(settings?: SystemSettingRecord | null): ReviewCalendarMilestoneItem[] {
  const raw = settings?.reviewCalendar;
  if (Array.isArray(raw) && raw.length === DEFAULT_REVIEW_CALENDAR.length) {
    return raw.map((item, idx) => ({
      milestoneId: String(item.milestoneId || DEFAULT_REVIEW_CALENDAR[idx].milestoneId),
      sequenceNo: Number(item.sequenceNo || idx + 1),
      reviewTitle: String(item.reviewTitle || DEFAULT_REVIEW_CALENDAR[idx].reviewTitle),
      reviewDate: String(item.reviewDate || DEFAULT_REVIEW_CALENDAR[idx].reviewDate),
      deliverable: String(item.deliverable || DEFAULT_REVIEW_CALENDAR[idx].deliverable),
      targetPct: Number(item.targetPct ?? DEFAULT_REVIEW_CALENDAR[idx].targetPct),
    }));
  }
  return DEFAULT_REVIEW_CALENDAR;
}

export function getDepartmentMilestones(settings?: SystemSettingRecord | null): MilestoneDefinition[] {
  return getActiveReviewCalendar(settings).map((c) => ({
    milestoneId: c.milestoneId,
    sequenceNo: c.sequenceNo,
    milestoneName: c.reviewTitle,
    description: c.deliverable,
    dueDate: c.reviewDate,
    requiredEvidence: c.deliverable,
    targetPct: c.targetPct,
  }));
}

export function formatDisplayDate(isoDate: string | undefined | null): string {
  const s = String(isoDate || '').trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) {
    return `${m[3]}-${m[2]}-${m[1]}`;
  }
  return s || 'Not Provided';
}

export const DEFAULT_SECOND_PROJECT_DEADLINE_ISO = '2026-12-23';

export interface FirstProjectSubmissionWindowState {
  isOpen: boolean;
  deadlineIso: string;
  deadlineDisplay: string;
  cutoffLabelIst: string;
  currentIstDate: string;
  milestoneId: string;
  reviewTitle: string;
}

export function getFirstProjectExtendedDeadline(settings?: SystemSettingRecord | null): {
  deadlineIso: string;
  milestoneId: string;
  reviewTitle: string;
} {
  const calendar = getActiveReviewCalendar(settings);
  const secondReview =
    calendar.find((item) => item.milestoneId === 'MS-02') ||
    calendar.find((item) => Number(item.sequenceNo) === 2) ||
    calendar[1];
  const rawDate = String(secondReview?.reviewDate || DEFAULT_SECOND_PROJECT_DEADLINE_ISO).trim();
  const validIso = /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : DEFAULT_SECOND_PROJECT_DEADLINE_ISO;
  return {
    deadlineIso: validIso,
    milestoneId: secondReview?.milestoneId || 'MS-02',
    reviewTitle: secondReview?.reviewTitle || 'Review 2 – Requirement Analysis',
  };
}

export function getCurrentIstDateIso(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const year = parts.find((p) => p.type === 'year')?.value;
    const month = parts.find((p) => p.type === 'month')?.value;
    const day = parts.find((p) => p.type === 'day')?.value;
    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  } catch {
    // Fallback below using fixed UTC+05:30 offset if Intl timeZone is unavailable
  }
  const istMs = now.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

export function getFirstProjectSubmissionWindowState(
  settings?: SystemSettingRecord | null,
  now: Date = new Date()
): FirstProjectSubmissionWindowState {
  const { deadlineIso, milestoneId, reviewTitle } = getFirstProjectExtendedDeadline(settings);
  const currentIstDate = getCurrentIstDateIso(now);
  const cutoffMs = Date.parse(`${deadlineIso}T23:59:59+05:30`);
  const isOpen = Number.isFinite(cutoffMs)
    ? now.getTime() <= cutoffMs
    : currentIstDate <= deadlineIso;
  const deadlineDisplay = formatDisplayDate(deadlineIso);
  return {
    isOpen,
    deadlineIso,
    deadlineDisplay,
    cutoffLabelIst: `${deadlineDisplay}, 11:59 PM IST`,
    currentIstDate,
    milestoneId,
    reviewTitle,
  };
}

export const DEPARTMENT_MILESTONES: MilestoneDefinition[] = getDepartmentMilestones(DEFAULT_SETTINGS);

export const REVIEW_CALENDAR: ReviewCalendarEntry[] = DEFAULT_REVIEW_CALENDAR.map((c) => ({
  milestoneId: c.milestoneId,
  sequenceNo: c.sequenceNo,
  reviewTitle: c.reviewTitle,
  reviewDate: c.reviewDate,
  expectedTargetPct: c.targetPct,
  deliverable: c.deliverable,
}));

export const TARGET_CHECKPOINTS: Array<{ date: string; targetPct: number; evidence: string }> =
  DEFAULT_REVIEW_CALENDAR.map((c) => ({
    date: c.reviewDate,
    targetPct: c.targetPct,
    evidence: c.deliverable,
  }));
