import ExcelJS from 'exceljs';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from './firebase';
import {
  cleanSafeId,
  isValidHttpUrl,
  makeRecordId,
  normalizeEmail,
  recordAuditLog,
} from './firestoreService';
import type {
  ActiveStatus,
  ApprovalStatus,
  FacultyRecord,
  ProjectRecord,
  ProjectStatus,
  StudentRecord,
  UserAccount,
} from './types';

export type ImportEntityType = 'students' | 'faculty' | 'projects';

export type RowValidationStatus = 'VALID' | 'INVALID' | 'DUPLICATE';

export interface ParsedImportRow {
  rowNumber: number;
  raw: Record<string, string>;
  status: RowValidationStatus;
  errors: string[];
  normalized?: Record<string, unknown>;
}

export interface ImportPreviewResult {
  importType: ImportEntityType;
  fileName: string;
  headers: string[];
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  rows: ParsedImportRow[];
}

export interface ImportExecutionSummary {
  importId: string;
  importType: ImportEntityType;
  fileName: string;
  totalRows: number;
  validCount: number;
  invalidCount: number;
  duplicateCount: number;
  insertedCount: number;
  failedBatches: number;
}

const REQUIRED_COLUMNS: Record<ImportEntityType, string[]> = {
  students: ['register_no', 'student_name', 'email', 'programme', 'year', 'section'],
  faculty: ['faculty_name', 'email', 'designation'],
  projects: ['student_email', 'project_title', 'domain'],
};

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function normHeader(h: unknown): string {
  return String(h ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s\-]+/g, '_');
}

function cellText(val: unknown): string {
  if (val === null || val === undefined) return '';
  if (typeof val === 'object') {
    const obj = val as Record<string, unknown>;
    if (typeof obj.text === 'string') return obj.text.trim();
    if (typeof obj.result === 'string' || typeof obj.result === 'number') return String(obj.result).trim();
    if (Array.isArray(obj.richText)) {
      return obj.richText.map((r: { text?: string }) => r.text || '').join('').trim();
    }
  }
  return String(val).trim();
}

export function parseCsvText(csvText: string): { headers: string[]; rows: Array<Record<string, string>> } {
  const cleanText = csvText.replace(/^\uFEFF/, '');
  const table: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < cleanText.length; i += 1) {
    const ch = cleanText[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleanText[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\r') {
      if (cleanText[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) table.push(row);
      row = [];
      field = '';
    } else if (ch === '\n') {
      row.push(field.trim());
      if (row.some((cell) => cell !== '')) table.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field.trim());
    if (row.some((cell) => cell !== '')) table.push(row);
  }

  if (table.length === 0) {
    throw new Error('The uploaded CSV file is empty.');
  }
  const headers = table[0].map(normHeader);
  const rows: Array<Record<string, string>> = [];
  for (let r = 1; r < table.length; r += 1) {
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) rec[h] = (table[r][idx] || '').trim();
    });
    if (Object.values(rec).some((v) => v !== '')) {
      rows.push(rec);
    }
  }
  return { headers, rows };
}

export async function parseSpreadsheetBuffer(
  fileName: string,
  buffer: ArrayBuffer | Uint8Array
): Promise<{ headers: string[]; rows: Array<Record<string, string>> }> {
  const lower = fileName.toLowerCase();
  if (lower.endsWith('.csv')) {
    const text = new TextDecoder('utf-8').decode(buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer));
    return parseCsvText(text);
  }
  if (!lower.endsWith('.xlsx')) {
    throw new Error('Unsupported file format. Only .csv and .xlsx files are permitted.');
  }

  const workbook = new ExcelJS.Workbook();
  try {
    const loadInput = buffer instanceof Uint8Array ? buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength) : buffer;
    await workbook.xlsx.load(loadInput as ArrayBuffer);
  } catch {
    throw new Error('Invalid or corrupted .xlsx Excel file. Please use the official Excel template.');
  }

  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount === 0) {
    throw new Error('The uploaded Excel workbook contains no rows.');
  }

  const headerRow = sheet.getRow(1);
  const headers: string[] = [];
  headerRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
    headers[colNum - 1] = normHeader(cellText(cell.value));
  });
  if (!headers.some(Boolean)) {
    throw new Error('Header row (Row 1) is missing or empty.');
  }

  const rows: Array<Record<string, string>> = [];
  for (let r = 2; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r);
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      if (h) {
        rec[h] = cellText(row.getCell(idx + 1).value);
      }
    });
    if (Object.values(rec).some((v) => v !== '')) {
      rows.push(rec);
    }
  }

  return { headers: headers.filter(Boolean), rows };
}

export function validateImportRows(
  importType: ImportEntityType,
  fileName: string,
  headers: string[],
  rawRows: Array<Record<string, string>>,
  existing: {
    students: StudentRecord[];
    faculty: FacultyRecord[];
    projects: ProjectRecord[];
  },
  defaultHodEmail?: string,
  defaultDepartmentId?: string
): ImportPreviewResult {
  const fallbackHod = normalizeEmail(defaultHodEmail);
  const fallbackDept = String(defaultDepartmentId || '').trim();
  const requiredCols = REQUIRED_COLUMNS[importType];
  const missingCols = requiredCols.filter((c) => !headers.includes(c));
  if (missingCols.length > 0) {
    throw new Error(
      `Missing required column(s) for ${importType}: ${missingCols.join(', ')}. Download the official template to see the exact column names.`
    );
  }
  if (rawRows.length === 0) {
    throw new Error('The uploaded file has column headers but zero data rows.');
  }

  const existingStudentIds = new Set(existing.students.map((s) => s.studentId.toUpperCase()));
  const existingRegNos = new Set(existing.students.map((s) => s.registerNo.trim().toUpperCase()));
  const existingStudentEmails = new Set(existing.students.map((s) => normalizeEmail(s.email)));
  const existingFacultyIds = new Set(existing.faculty.map((f) => f.facultyId.toUpperCase()));
  const existingFacultyEmails = new Set(existing.faculty.map((f) => normalizeEmail(f.email)));
  const existingProjectIds = new Set(existing.projects.map((p) => p.projectId.toUpperCase()));
  const existingProjectStudentIds = new Set(existing.projects.map((p) => p.studentId.toUpperCase()));

  const studentByEmail = new Map<string, StudentRecord>();
  for (const s of existing.students) {
    studentByEmail.set(normalizeEmail(s.email), s);
  }
  const facultyByEmail = new Map<string, FacultyRecord>();
  for (const f of existing.faculty) {
    facultyByEmail.set(normalizeEmail(f.email), f);
  }

  const seenIds = new Set<string>();
  const seenEmails = new Set<string>();
  const seenRegNos = new Set<string>();

  const rows: ParsedImportRow[] = rawRows.map((raw, idx) => {
    const rowNumber = idx + 2;
    const errors: string[] = [];
    let isDuplicate = false;

    if (importType === 'students') {
      const regNo = (raw.register_no || '').trim();
      const studentName = (raw.student_name || '').trim();
      const email = normalizeEmail(raw.email);
      const programme = (raw.programme || '').trim();
      const year = (raw.year || '').trim();
      const section = (raw.section || '').trim();
      const departmentId = (raw.department_id || fallbackDept).trim();
      const activeRaw = (raw.active_status || 'ACTIVE').trim().toUpperCase();
      const studentId = cleanSafeId(raw.student_id || `STU-${regNo || makeRecordId('S')}`);
      const facultyEmail = normalizeEmail(raw.faculty_email);
      const hodEmail = normalizeEmail(raw.hod_email) || fallbackHod;

      if (!regNo) errors.push('Register_No is required');
      if (!studentName) errors.push('Student_Name is required');
      if (!email) errors.push('Email is required');
      else if (!EMAIL_REGEX.test(email)) errors.push(`Invalid email format: ${email}`);
      if (!programme) errors.push('Programme is required');
      if (!year) errors.push('Year is required');
      if (!section) errors.push('Section is required');
      if (!departmentId) errors.push('Department_ID is required (in CSV/XLSX or select Default Department)');
      if (!['ACTIVE', 'INACTIVE'].includes(activeRaw)) {
        errors.push(`Active_Status must be ACTIVE or INACTIVE (found '${activeRaw}')`);
      }

      if (regNo && existingRegNos.has(regNo.toUpperCase())) {
        isDuplicate = true;
        errors.push(`Duplicate Register_No already exists in database (${regNo})`);
      } else if (regNo && seenRegNos.has(regNo.toUpperCase())) {
        isDuplicate = true;
        errors.push(`Duplicate Register_No within uploaded file (${regNo})`);
      }

      if (email && existingStudentEmails.has(email)) {
        isDuplicate = true;
        errors.push(`Duplicate Email already exists in database (${email})`);
      } else if (email && seenEmails.has(email)) {
        isDuplicate = true;
        errors.push(`Duplicate Email within uploaded file (${email})`);
      }

      if (studentId && existingStudentIds.has(studentId.toUpperCase())) {
        isDuplicate = true;
        errors.push(`Duplicate Student_ID already exists in database (${studentId})`);
      } else if (studentId && seenIds.has(studentId.toUpperCase())) {
        isDuplicate = true;
        errors.push(`Duplicate Student_ID within uploaded file (${studentId})`);
      }

      if (regNo) seenRegNos.add(regNo.toUpperCase());
      if (email) seenEmails.add(email);
      if (studentId) seenIds.add(studentId.toUpperCase());

      const matchedFaculty = facultyEmail ? facultyByEmail.get(facultyEmail) : undefined;

      const status: RowValidationStatus = isDuplicate ? 'DUPLICATE' : errors.length > 0 ? 'INVALID' : 'VALID';
      return {
        rowNumber,
        raw,
        status,
        errors,
        normalized:
          status === 'VALID'
            ? {
                studentId,
                registerNo: regNo,
                studentName,
                email,
                studentEmail: email,
                programme,
                year,
                section,
                departmentId,
                classId: raw.class_id ? cleanSafeId(raw.class_id) : undefined,
                facultyId: matchedFaculty?.facultyId,
                facultyEmail: facultyEmail || undefined,
                hodEmail: hodEmail || undefined,
                activeStatus: activeRaw as ActiveStatus,
              }
            : undefined,
      };
    }

    if (importType === 'faculty') {
      const facultyName = (raw.faculty_name || '').trim();
      const email = normalizeEmail(raw.email);
      const designation = (raw.designation || '').trim();
      const departmentId = (raw.department_id || fallbackDept).trim();
      const hodEmail = normalizeEmail(raw.hod_email) || fallbackHod;
      const activeRaw = (raw.active_status || 'ACTIVE').trim().toUpperCase();
      const facultyId = cleanSafeId(raw.faculty_id || makeRecordId('FAC'));

      if (!facultyName) errors.push('Faculty_Name is required');
      if (!email) errors.push('Email is required');
      else if (!EMAIL_REGEX.test(email)) errors.push(`Invalid email format: ${email}`);
      if (!designation) errors.push('Designation is required');
      if (!departmentId) errors.push('Department_ID is required (in CSV/XLSX or select Default Department)');
      if (!['ACTIVE', 'INACTIVE'].includes(activeRaw)) {
        errors.push(`Active_Status must be ACTIVE or INACTIVE`);
      }

      if (email && existingFacultyEmails.has(email)) {
        isDuplicate = true;
        errors.push(`Duplicate Faculty Email already exists in database (${email})`);
      } else if (email && seenEmails.has(email)) {
        isDuplicate = true;
        errors.push(`Duplicate Faculty Email within uploaded file (${email})`);
      }
      if (facultyId && existingFacultyIds.has(facultyId.toUpperCase())) {
        isDuplicate = true;
        errors.push(`Duplicate Faculty_ID already exists in database (${facultyId})`);
      } else if (facultyId && seenIds.has(facultyId.toUpperCase())) {
        isDuplicate = true;
        errors.push(`Duplicate Faculty_ID within uploaded file (${facultyId})`);
      }

      if (email) seenEmails.add(email);
      if (facultyId) seenIds.add(facultyId.toUpperCase());

      const status: RowValidationStatus = isDuplicate ? 'DUPLICATE' : errors.length > 0 ? 'INVALID' : 'VALID';
      return {
        rowNumber,
        raw,
        status,
        errors,
        normalized:
          status === 'VALID'
            ? {
                facultyId,
                facultyName,
                email,
                designation,
                departmentId,
                hodEmail: hodEmail || undefined,
                activeStatus: activeRaw as ActiveStatus,
              }
            : undefined,
      };
    }

    // Projects import
    const studentEmail = normalizeEmail(raw.student_email);
    const projectTitle = (raw.project_title || '').trim();
    const domain = (raw.domain || '').trim();
    const githubUrl = (raw.github_url || '').trim();
    const approvalStatus = (raw.approval_status || 'Submitted').trim() as ApprovalStatus;
    const projectStatus = (raw.project_status || 'Pending').trim() as ProjectStatus;
    const verifiedPct = raw.verified_pct ? Number(raw.verified_pct) : 0;
    const projectId = cleanSafeId(raw.project_id || makeRecordId('PRJ'));

    const problemStatement = (raw.problem_statement || '').trim();
    const objectives = (raw.objectives || '').trim();
    const techStack = (raw.tech_stack || '').trim();

    if (!studentEmail) errors.push('Student_Email is required');
    else if (!EMAIL_REGEX.test(studentEmail)) errors.push(`Invalid Student_Email format: ${studentEmail}`);
    if (!projectTitle) errors.push('Project_Title is required');
    else if (projectTitle.length > 240) errors.push('Project_Title cannot exceed 240 characters');
    if (!domain) errors.push('Domain is required');
    else if (domain.length > 120) errors.push('Domain cannot exceed 120 characters');
    if (techStack.length > 500) errors.push('Tech_Stack cannot exceed 500 characters');
    if (problemStatement.length > 4000) errors.push('Problem_Statement cannot exceed 4000 characters');
    if (objectives.length > 4000) errors.push('Objectives cannot exceed 4000 characters');
    if (githubUrl && githubUrl.length > 500) errors.push('GitHub_URL cannot exceed 500 characters');
    if (githubUrl && !isValidHttpUrl(githubUrl, true)) errors.push('GitHub_URL must be a valid http/https link');
    if (!['Draft', 'Submitted', 'Approved', 'Revision Required'].includes(approvalStatus)) {
      errors.push(`Invalid Approval_Status '${approvalStatus}'`);
    }
    if (!['Pending', 'In Progress', 'Completed'].includes(projectStatus)) {
      errors.push(`Invalid Project_Status '${projectStatus}'`);
    }
    if (Number.isNaN(verifiedPct) || verifiedPct < 0 || verifiedPct > 100) {
      errors.push('Verified_Pct must be a number between 0 and 100');
    }

    const matchedStudent = studentEmail ? studentByEmail.get(studentEmail) : undefined;
    if (studentEmail && EMAIL_REGEX.test(studentEmail) && !matchedStudent) {
      errors.push(`No registered student found matching email '${studentEmail}'. Import students first.`);
    }

    if (matchedStudent && existingProjectStudentIds.has(matchedStudent.studentId.toUpperCase())) {
      isDuplicate = true;
      errors.push(`Student ${studentEmail} already has a registered project in database`);
    } else if (studentEmail && seenEmails.has(studentEmail)) {
      isDuplicate = true;
      errors.push(`Duplicate Student_Email in project upload (${studentEmail})`);
    }
    if (projectId && existingProjectIds.has(projectId.toUpperCase())) {
      isDuplicate = true;
      errors.push(`Duplicate Project_ID already exists (${projectId})`);
    } else if (projectId && seenIds.has(projectId.toUpperCase())) {
      isDuplicate = true;
      errors.push(`Duplicate Project_ID within file (${projectId})`);
    }

    if (studentEmail) seenEmails.add(studentEmail);
    if (projectId) seenIds.add(projectId.toUpperCase());

    const facultyEmail = normalizeEmail(raw.faculty_email) || matchedStudent?.facultyEmail;
    const matchedFaculty = facultyEmail ? facultyByEmail.get(facultyEmail) : undefined;
    const hodEmail = normalizeEmail(raw.hod_email) || matchedStudent?.hodEmail;

    const status: RowValidationStatus = isDuplicate ? 'DUPLICATE' : errors.length > 0 ? 'INVALID' : 'VALID';
    return {
      rowNumber,
      raw,
      status,
      errors,
      normalized:
        status === 'VALID' && matchedStudent
          ? {
              projectId,
              studentId: matchedStudent.studentId,
              studentEmail: matchedStudent.studentEmail,
              classId: matchedStudent.classId,
              facultyId: matchedFaculty?.facultyId || matchedStudent.facultyId,
              facultyEmail,
              hodEmail,
              departmentId: matchedStudent.departmentId,
              projectTitle,
              domain,
              problemStatement: (raw.problem_statement || '').trim(),
              objectives: (raw.objectives || '').trim(),
              techStack: (raw.tech_stack || '').trim(),
              githubUrl,
              approvalStatus,
              projectStatus,
              verifiedPct,
              reportedPct: verifiedPct,
              demoReady: projectStatus === 'Completed',
            }
          : undefined,
    };
  });

  const validCount = rows.filter((r) => r.status === 'VALID').length;
  const invalidCount = rows.filter((r) => r.status === 'INVALID').length;
  const duplicateCount = rows.filter((r) => r.status === 'DUPLICATE').length;

  return {
    importType,
    fileName,
    headers,
    totalRows: rows.length,
    validCount,
    invalidCount,
    duplicateCount,
    rows,
  };
}

function cleanObj(obj: Record<string, unknown>): Record<string, unknown> {
  const res: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined && v !== null && v !== '') res[k] = v;
  }
  return res;
}

export async function executeBulkImport(
  actor: UserAccount,
  preview: ImportPreviewResult
): Promise<ImportExecutionSummary> {
  const validRows = preview.rows.filter((r) => r.status === 'VALID' && r.normalized);
  if (validRows.length === 0) {
    throw new Error('There are zero valid rows to import.');
  }

  // Chunk into transactional writeBatches (150 records * max 2 ops = 300 ops < 500 Firestore batch cap)
  const CHUNK_SIZE = 150;
  let insertedCount = 0;
  let failedBatches = 0;

  for (let i = 0; i < validRows.length; i += CHUNK_SIZE) {
    const chunk = validRows.slice(i, i + CHUNK_SIZE);
    const batch = writeBatch(db);

    for (const row of chunk) {
      const norm = row.normalized!;
      if (preview.importType === 'students') {
        const studentId = String(norm.studentId);
        const email = String(norm.email);
        batch.set(
          doc(db, 'students', studentId),
          cleanObj({
            ...norm,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        batch.set(
          doc(db, 'user_invites', email),
          cleanObj({
            inviteId: email,
            email,
            displayName: String(norm.studentName),
            role: 'Student',
            departmentId: String(norm.departmentId),
            activeStatus: String(norm.activeStatus || 'ACTIVE'),
            studentId,
            classId: norm.classId ? String(norm.classId) : undefined,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      } else if (preview.importType === 'faculty') {
        const facultyId = String(norm.facultyId);
        const email = String(norm.email);
        batch.set(
          doc(db, 'faculty', facultyId),
          cleanObj({
            ...norm,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
        batch.set(
          doc(db, 'user_invites', email),
          cleanObj({
            inviteId: email,
            email,
            displayName: String(norm.facultyName),
            role: 'Faculty',
            departmentId: String(norm.departmentId),
            activeStatus: String(norm.activeStatus || 'ACTIVE'),
            facultyId,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        const projectId = String(norm.projectId);
        batch.set(doc(db, 'projects', projectId), {
          ...cleanObj(norm),
          verifiedPct: Number(norm.verifiedPct ?? 0),
          reportedPct: Number(norm.reportedPct ?? 0),
          demoReady: Boolean(norm.demoReady),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
    }

    try {
      await batch.commit();
      insertedCount += chunk.length;
    } catch (err) {
      failedBatches += 1;
      handleFirestoreError(err, OperationType.WRITE, preview.importType);
    }
  }

  const importId = makeRecordId('IMP');
  const importedDepts = Array.from(
    new Set(validRows.map((r) => String(r.normalized?.departmentId || '')).filter(Boolean))
  );
  const importDeptId = importedDepts.length === 1 ? importedDepts[0] : actor.departmentId;
  try {
    const logBatch = writeBatch(db);
    logBatch.set(
      doc(db, 'import_logs', importId),
      cleanObj({
        importId,
        importedBy: normalizeEmail(actor.email),
        departmentId: importDeptId,
        importType: preview.importType,
        fileName: preview.fileName.slice(0, 240),
        totalRows: preview.totalRows,
        validCount: preview.validCount,
        invalidCount: preview.invalidCount,
        duplicateCount: preview.duplicateCount,
        insertedCount,
        createdAt: serverTimestamp(),
      })
    );
    await logBatch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `import_logs/${importId}`);
  }

  await recordAuditLog(
    actor.email,
    'BULK_IMPORT',
    preview.importType,
    importId,
    `Imported ${insertedCount}/${preview.totalRows} ${preview.importType} from ${preview.fileName} (Invalid: ${preview.invalidCount}, Duplicates: ${preview.duplicateCount}).`,
    { departmentId: importDeptId }
  );

  return {
    importId,
    importType: preview.importType,
    fileName: preview.fileName,
    totalRows: preview.totalRows,
    validCount: preview.validCount,
    invalidCount: preview.invalidCount,
    duplicateCount: preview.duplicateCount,
    insertedCount,
    failedBatches,
  };
}

export function buildErrorReportCsv(preview: ImportPreviewResult): string {
  const badRows = preview.rows.filter((r) => r.status !== 'VALID');
  const headers = ['Row_Number', 'Status', 'Validation_Errors', ...preview.headers];
  const escCsv = (val: unknown): string => {
    const s = String(val ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) {
      return `"${s.replace(/"/g, '""')}"`;
    }
    return s;
  };
  const lines = [headers.map(escCsv).join(',')];
  for (const r of badRows) {
    lines.push(
      [
        r.rowNumber,
        r.status,
        r.errors.join(' | '),
        ...preview.headers.map((h) => r.raw[h] || ''),
      ]
        .map(escCsv)
        .join(',')
    );
  }
  return lines.join('\r\n') + '\r\n';
}

export async function buildErrorReportXlsx(preview: ImportPreviewResult): Promise<Blob> {
  const badRows = preview.rows.filter((r) => r.status !== 'VALID');
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Import_Errors');
  const headers = ['Row_Number', 'Status', 'Validation_Errors', ...preview.headers];
  const hdrRow = sheet.addRow(headers);
  hdrRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFC5221F' } };
  });
  for (const r of badRows) {
    sheet.addRow([
      r.rowNumber,
      r.status,
      r.errors.join(' | '),
      ...preview.headers.map((h) => r.raw[h] || ''),
    ]);
  }
  sheet.columns.forEach((col, i) => {
    col.width = i === 2 ? 48 : 20;
  });
  const buf = await workbook.xlsx.writeBuffer();
  return new Blob([buf], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
}
