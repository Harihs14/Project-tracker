import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type NextFunction, type Request, type Response } from 'express';
import ExcelJS from 'exceljs';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import { buildA4PdfBytes, buildDepartmentReportPdfBytes } from './src/pdfService.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const PROJECT_ID = firebaseConfig.projectId;
const FIREBASE_JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export interface VerifiedFirebaseClaims extends JWTPayload {
  user_id?: string;
  email?: string;
  email_verified?: boolean;
  name?: string;
}

class ApiError extends Error {
  status: number;
  code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export async function verifyFirebaseBearerToken(authHeader: string | undefined): Promise<VerifiedFirebaseClaims> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Missing or invalid Authorization Bearer token.');
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) {
    throw new ApiError(401, 'UNAUTHENTICATED', 'Empty Bearer token.');
  }
  try {
    const { payload } = await jwtVerify(token, FIREBASE_JWKS, {
      issuer: `https://securetoken.google.com/${PROJECT_ID}`,
      audience: PROJECT_ID,
    });
    const claims = payload as VerifiedFirebaseClaims;
    if (claims.email_verified !== true || !claims.email) {
      throw new ApiError(403, 'EMAIL_NOT_VERIFIED', 'Verified email claim is required.');
    }
    return claims;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError(401, 'INVALID_TOKEN', 'Firebase ID token verification failed.');
  }
}

async function requireFirebaseAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const claims = await verifyFirebaseBearerToken(req.headers.authorization);
    (req as Request & { authClaims?: VerifiedFirebaseClaims }).authClaims = claims;
    next();
  } catch (err) {
    next(err);
  }
}

function sanitizeFilename(name: string): string {
  const base = path.basename(name || 'report.pdf');
  const cleaned = base.replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '');
  return cleaned || 'report.pdf';
}

export type TemplateType = 'students' | 'faculty' | 'projects';

export interface TemplateSchema {
  sheetName: string;
  headers: string[];
  notes: string[];
}

export const STUDENT_TEMPLATE_HEADERS: string[] = [
  'Student_ID',
  'Register_No',
  'Student_Name',
  'Email',
  'Programme',
  'Year',
  'Section',
  'Department_ID',
  'Class_ID',
  'Faculty_Email',
  'HOD_Email',
  'Active_Status',
];

export const IMPORT_TEMPLATES: Record<TemplateType, TemplateSchema> = {
  students: {
    sheetName: 'Students_Template',
    headers: STUDENT_TEMPLATE_HEADERS,
    notes: [
      'Required: Register_No, Student_Name, Email, Programme, Year, Section. Leave Student_ID blank to auto-generate (or provide e.g. STU-24CS001). Active_Status defaults to ACTIVE.',
    ],
  },
  faculty: {
    sheetName: 'Faculty_Template',
    headers: [
      'Faculty_ID',
      'Faculty_Name',
      'Email',
      'Designation',
      'Department_ID',
      'HOD_Email',
      'Active_Status',
    ],
    notes: [
      'Required: Faculty_Name, Email, Designation. Leave Faculty_ID blank to auto-generate (or provide e.g. FAC-001). Active_Status defaults to ACTIVE.',
    ],
  },
  projects: {
    sheetName: 'Projects_Template',
    headers: [
      'Project_ID',
      'Student_Email',
      'Project_Title',
      'Domain',
      'Problem_Statement',
      'Objectives',
      'Tech_Stack',
      'GitHub_URL',
      'Approval_Status',
      'Project_Status',
      'Verified_Pct',
      'Faculty_Email',
      'HOD_Email',
    ],
    notes: [
      'Required: Student_Email (must match an existing or imported student), Project_Title, Domain. Approval_Status: Draft|Submitted|Approved|Revision Required. Project_Status: Pending|In Progress|Completed.',
    ],
  },
};

function csvEscape(val: unknown): string {
  const s = String(val ?? '');
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export async function generateTemplateBuffer(
  type: TemplateType,
  format: 'csv' | 'xlsx'
): Promise<{ contentType: string; fileName: string; body: Buffer | string }> {
  const spec = IMPORT_TEMPLATES[type];
  if (format === 'csv') {
    const csv = spec.headers.map(csvEscape).join(',') + '\r\n';
    return {
      contentType: 'text/csv; charset=utf-8',
      fileName: `${type}_import_template.csv`,
      body: csv,
    };
  }

  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'SRCW Project Monitoring Portal';
  workbook.created = new Date();
  const sheet = workbook.addWorksheet(spec.sheetName);

  const headerRow = sheet.addRow(spec.headers);
  headerRow.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF123352' },
    };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });

  spec.headers.forEach((h, idx) => {
    const col = sheet.getColumn(idx + 1);
    col.width = Math.max(h.length + 6, 18);
  });

  const guideSheet = workbook.addWorksheet('Instructions');
  guideSheet.addRow(['Template Type', type.toUpperCase()]);
  guideSheet.addRow(['Required & Optional Columns', spec.headers.join(', ')]);
  guideSheet.addRow(['Notes', spec.notes[0]]);
  guideSheet.addRow(['Important', 'Do not include fictional sample rows when uploading. Existing records are never silently overwritten.']);
  guideSheet.getColumn(1).width = 28;
  guideSheet.getColumn(2).width = 90;

  const raw = await workbook.xlsx.writeBuffer();
  return {
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    fileName: `${type}_import_template.xlsx`,
    body: Buffer.from(raw),
  };
}

export function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '5mb' }));

  const rawCorsOrigins = String(process.env.CORS_ORIGIN || '')
    .split(',')
    .map((o) => o.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  app.use('/api', (req, res, next) => {
    const reqOrigin = String(req.headers.origin || '').trim().replace(/\/+$/, '');
    let allowedOrigin = '';
    if (rawCorsOrigins.includes('*')) {
      allowedOrigin = '*';
    } else if (reqOrigin && rawCorsOrigins.includes(reqOrigin)) {
      allowedOrigin = reqOrigin;
    } else if (
      reqOrigin &&
      rawCorsOrigins.length === 0 &&
      process.env.NODE_ENV !== 'production' &&
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(reqOrigin)
    ) {
      allowedOrigin = reqOrigin;
    }

    if (allowedOrigin) {
      res.setHeader('Access-Control-Allow-Origin', allowedOrigin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
    }

    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.setHeader('Pragma', 'no-cache');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      projectId: firebaseConfig.projectId,
      firestoreDatabaseId: firebaseConfig.firestoreDatabaseId,
    });
  });

  app.get('/api/templates/:type/:format', requireFirebaseAuth, async (req, res, next) => {
    try {
      const type = String(req.params.type || '').toLowerCase() as TemplateType;
      const format = String(req.params.format || '').toLowerCase() as 'csv' | 'xlsx';
      if (!['students', 'faculty', 'projects'].includes(type)) {
        throw new ApiError(400, 'INVALID_TEMPLATE_TYPE', 'Template type must be students, faculty, or projects.');
      }
      if (!['csv', 'xlsx'].includes(format)) {
        throw new ApiError(400, 'INVALID_TEMPLATE_FORMAT', 'Template format must be csv or xlsx.');
      }
      const result = await generateTemplateBuffer(type, format);
      res.setHeader('Content-Type', result.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${result.fileName}"`);
      res.send(result.body);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/reports/pdf', requireFirebaseAuth, (req, res, next) => {
    try {
      const snapshot = req.body?.snapshot;
      if (!snapshot || typeof snapshot !== 'object') {
        throw new ApiError(400, 'INVALID_SNAPSHOT', 'Missing report snapshot payload.');
      }
      const fileName = sanitizeFilename(String(req.body?.fileName || 'SRCW_Review_Report.pdf'));
      const pdfBytes = buildA4PdfBytes(snapshot);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(pdfBytes);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/reports/department-pdf', requireFirebaseAuth, (req, res, next) => {
    try {
      const snapshot = req.body?.snapshot;
      if (!snapshot || typeof snapshot !== 'object') {
        throw new ApiError(400, 'INVALID_SNAPSHOT', 'Missing department report snapshot payload.');
      }
      const fileName = sanitizeFilename(String(req.body?.fileName || 'SRCW_Department_Progress_Report.pdf'));
      const pdfBytes = buildDepartmentReportPdfBytes(snapshot);
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.send(pdfBytes);
    } catch (err) {
      next(err);
    }
  });

  app.use('/api', (_req, _res, next) => {
    next(new ApiError(404, 'NOT_FOUND', 'API endpoint not found.'));
  });

  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (req.path.startsWith('/api')) {
      if (err instanceof ApiError) {
        res.status(err.status).json({ error: true, code: err.code, message: err.message });
        return;
      }
      const msg = err instanceof Error ? err.message : 'Internal server error';
      res.status(500).json({ error: true, code: 'INTERNAL_ERROR', message: msg });
      return;
    }
    next(err);
  });

  return app;
}

async function startServer() {
  const app = createApp();
  const isProd = process.env.NODE_ENV === 'production';
  const distClient = process.env.FRONTEND_DIST_DIR
    ? path.resolve(process.env.FRONTEND_DIST_DIR)
    : path.resolve(__dirname, 'dist', 'client');

  if (isProd && fs.existsSync(path.join(distClient, 'index.html'))) {
    app.use(express.static(distClient));
    app.use((_req, res) => {
      res.sendFile(path.join(distClient, 'index.html'));
    });
  } else {
    app.get('/', (_req, res) => {
      res.json({
        ok: true,
        service: 'SRCW Final-Year Project Monitoring Portal API',
        health: '/api/health',
      });
    });
  }

  app.listen(PORT, HOST, () => {
    console.log(`SRCW Project Monitoring Portal API listening on http://${HOST}:${PORT}`);
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
