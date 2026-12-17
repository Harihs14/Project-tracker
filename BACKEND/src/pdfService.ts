const A4_WIDTH = 595.28;
const A4_HEIGHT = 841.89;
const MARGIN_X = 36;
const CONTENT_W = A4_WIDTH - MARGIN_X * 2; // 523.28 pt
const TOP_Y = A4_HEIGHT - 34;
const FOOTER_Y = 26;

export interface ProgressSummary {
  evaluation_date: string;
  target_pct: number;
  reported_pct: number;
  verified_pct: number;
  variance: number;
  tracking_status: string;
  status_color: string;
  milestones_approved: number;
  milestones_total: number;
  latest_week: number;
  latest_update_at: string;
}

function pdfEscape(text: string): string {
  const safe = String(text ?? '')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  let out = '';
  for (let i = 0; i < safe.length; i += 1) {
    const code = safe.charCodeAt(i);
    out += code >= 32 && code <= 126 ? safe[i] : ' ';
  }
  return out;
}

function wrapText(text: string, maxChars: number, maxLines = 6, allowEmpty = false): string[] {
  const raw = String(text ?? '').trim();
  if (!raw) {
    return allowEmpty ? [''] : ['Not Provided'];
  }
  const paragraphs = raw.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    let current = '';
    for (const word of words) {
      if (!current) {
        if (word.length <= maxChars) {
          current = word;
        } else {
          for (let i = 0; i < word.length; i += maxChars) {
            lines.push(word.slice(i, i + maxChars));
          }
          current = '';
        }
      } else if (current.length + 1 + word.length <= maxChars) {
        current += ' ' + word;
      } else {
        lines.push(current);
        if (word.length <= maxChars) {
          current = word;
        } else {
          for (let i = 0; i < word.length; i += maxChars) {
            lines.push(word.slice(i, i + maxChars));
          }
          current = '';
        }
      }
    }
    if (current) lines.push(current);
  }

  if (lines.length === 0) return allowEmpty ? [''] : ['Not Provided'];
  if (lines.length > maxLines) {
    const clipped = lines.slice(0, maxLines);
    const last = clipped[maxLines - 1];
    clipped[maxLines - 1] = last.length > 3 ? last.slice(0, Math.max(1, maxChars - 3)) + '...' : last + '...';
    return clipped;
  }
  return lines;
}

function np(v: unknown): string {
  const s = String(v ?? '').trim();
  return s || 'Not Provided';
}

function opt(v: unknown): string {
  return String(v ?? '').trim();
}

interface CellSpec {
  width: number;
  text: string;
  bold?: boolean;
  italic?: boolean;
  align?: 'left' | 'center' | 'right';
  bg?: 'navy' | 'header' | 'white' | 'subtle';
  maxLines?: number;
  allowEmpty?: boolean;
  textColor?: [number, number, number];
}

class PageCanvas {
  cmds: string[] = [];
  y: number = TOP_Y;

  rectFill(x: number, bottomY: number, w: number, h: number, r: number, g: number, b: number): void {
    this.cmds.push('q');
    this.cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
    this.cmds.push(`${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re f`);
    this.cmds.push('Q');
  }

  rectStroke(x: number, bottomY: number, w: number, h: number, r = 0.72, g = 0.78, b = 0.85, lineW = 0.55): void {
    this.cmds.push('q');
    this.cmds.push(`${lineW.toFixed(2)} w`);
    this.cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
    this.cmds.push(`${x.toFixed(2)} ${bottomY.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re S`);
    this.cmds.push('Q');
  }

  hLine(x1: number, x2: number, y: number, r = 0.72, g = 0.78, b = 0.85, lineW = 0.7): void {
    this.cmds.push('q');
    this.cmds.push(`${lineW.toFixed(2)} w`);
    this.cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
    this.cmds.push(`${x1.toFixed(2)} ${y.toFixed(2)} m ${x2.toFixed(2)} ${y.toFixed(2)} l S`);
    this.cmds.push('Q');
  }

  text(
    x: number,
    baselineY: number,
    str: string,
    opts: { bold?: boolean; italic?: boolean; size?: number; color?: [number, number, number] } = {}
  ): void {
    const font = opts.bold ? '/F2' : opts.italic ? '/F3' : '/F1';
    const size = opts.size ?? 8.5;
    const [r, g, b] = opts.color ?? [0.10, 0.16, 0.24];
    this.cmds.push('BT');
    this.cmds.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
    this.cmds.push(`${font} ${size.toFixed(1)} Tf`);
    this.cmds.push(`1 0 0 1 ${x.toFixed(2)} ${baselineY.toFixed(2)} Tm`);
    this.cmds.push(`(${pdfEscape(str)}) Tj`);
    this.cmds.push('ET');
  }

  approxTextWidth(str: string, fontSize: number, bold = false): number {
    return str.length * fontSize * (bold ? 0.52 : 0.48);
  }

  sectionHeading(title: string): void {
    this.y -= 10;
    this.text(MARGIN_X, this.y - 9, title, {
      bold: true,
      size: 9.8,
      color: [0.090, 0.227, 0.373], // #173A5E
    });
    this.y -= 14;
  }

  tableRowAt(
    startX: number,
    cells: CellSpec[],
    opts: { fontSize?: number; lineHeight?: number; padY?: number } = {}
  ): number {
    const fontSize = opts.fontSize ?? 7.8;
    const lineHeight = opts.lineHeight ?? 9.8;
    const padY = opts.padY ?? 3.6;
    const charWidth = fontSize * 0.51;

    const wrappedCells = cells.map((c) => {
      const maxChars = Math.max(6, Math.floor((c.width - 10) / charWidth));
      return wrapText(c.text, maxChars, c.maxLines ?? 4, Boolean(c.allowEmpty));
    });
    const maxLines = Math.max(1, ...wrappedCells.map((lines) => lines.length));
    const rowH = maxLines * lineHeight + padY * 2;
    const bottomY = this.y - rowH;

    let curX = startX;
    cells.forEach((c, idx) => {
      if (c.bg === 'navy') {
        this.rectFill(curX, bottomY, c.width, rowH, 0.090, 0.227, 0.373); // #173A5E
      } else if (c.bg === 'header') {
        this.rectFill(curX, bottomY, c.width, rowH, 0.890, 0.929, 0.973);
      } else if (c.bg === 'subtle') {
        this.rectFill(curX, bottomY, c.width, rowH, 0.968, 0.980, 0.992); // #F7FAFD
      } else {
        this.rectFill(curX, bottomY, c.width, rowH, 1, 1, 1);
      }
      this.rectStroke(curX, bottomY, c.width, rowH);

      const lines = wrappedCells[idx];
      const defaultColor: [number, number, number] =
        c.bg === 'navy'
          ? [1, 1, 1]
          : c.bg === 'header'
            ? [0.090, 0.227, 0.373]
            : [0.09, 0.14, 0.20];
      const color = c.textColor ?? defaultColor;
      const isBold = Boolean(c.bold || c.bg === 'navy' || c.bg === 'header');

      lines.forEach((line, lIdx) => {
        if (!line) return;
        const lineY = this.y - padY - fontSize - lIdx * lineHeight + 1;
        let textX = curX + 5;
        if (c.align === 'center') {
          const w = this.approxTextWidth(line, fontSize, isBold);
          textX = curX + Math.max(3, (c.width - w) / 2);
        } else if (c.align === 'right') {
          const w = this.approxTextWidth(line, fontSize, isBold);
          textX = curX + Math.max(3, c.width - w - 5);
        }
        this.text(textX, lineY, line, {
          bold: isBold,
          italic: c.italic,
          size: fontSize,
          color,
        });
      });

      curX += c.width;
    });

    this.y = bottomY;
    return rowH;
  }

  tableRow(cells: CellSpec[], opts: { fontSize?: number; lineHeight?: number; padY?: number } = {}): number {
    return this.tableRowAt(MARGIN_X, cells, opts);
  }

  fieldHeaderRow4(colWidths: [number, number, number, number]): void {
    this.tableRow(
      [
        { width: colWidths[0], text: 'Field', bg: 'navy' },
        { width: colWidths[1], text: 'Details', bg: 'navy' },
        { width: colWidths[2], text: 'Field', bg: 'navy' },
        { width: colWidths[3], text: 'Details', bg: 'navy' },
      ],
      { fontSize: 7.7, lineHeight: 9.4, padY: 3.4 }
    );
  }

  fieldPairRow4(
    colWidths: [number, number, number, number],
    k1: string,
    v1: string,
    k2: string,
    v2: string,
    maxLines = 2
  ): void {
    this.tableRow(
      [
        { width: colWidths[0], text: k1, bold: true, bg: 'subtle', maxLines },
        { width: colWidths[1], text: v1, maxLines },
        { width: colWidths[2], text: k2, bold: true, bg: 'subtle', maxLines },
        { width: colWidths[3], text: v2, maxLines },
      ],
      { fontSize: 7.7, lineHeight: 9.4, padY: 3.3 }
    );
  }

  fieldSpanRow4(colWidths: [number, number, number, number], k: string, v: string, maxLines = 3): void {
    this.tableRow(
      [
        { width: colWidths[0], text: k, bold: true, bg: 'subtle', maxLines },
        { width: colWidths[1] + colWidths[2] + colWidths[3], text: v, maxLines },
      ],
      { fontSize: 7.7, lineHeight: 9.4, padY: 3.3 }
    );
  }

  mergedTrackBlock(
    trackColW: number,
    rightCols: [number, number, number, number],
    trackLines: string[],
    subRows: Array<
      | { span: true; param: string; val: string }
      | { span: false; p1: string; v1: string; p2: string; v2: string }
    >,
    isActiveTrack: boolean
  ): void {
    const startY = this.y;
    const rightX = MARGIN_X + trackColW;
    subRows.forEach((r) => {
      if (r.span) {
        this.tableRowAt(
          rightX,
          [
            { width: rightCols[0], text: r.param, bold: true, bg: 'white', maxLines: 2 },
            { width: rightCols[1] + rightCols[2] + rightCols[3], text: r.val, allowEmpty: true, maxLines: 2 },
          ],
          { fontSize: 7.4, lineHeight: 9.0, padY: 3.1 }
        );
      } else {
        this.tableRowAt(
          rightX,
          [
            { width: rightCols[0], text: r.p1, bold: true, bg: 'white', maxLines: 2 },
            { width: rightCols[1], text: r.v1, allowEmpty: true, maxLines: 2 },
            { width: rightCols[2], text: r.p2, bold: true, bg: 'white', maxLines: 2 },
            { width: rightCols[3], text: r.v2, allowEmpty: true, maxLines: 2 },
          ],
          { fontSize: 7.4, lineHeight: 9.0, padY: 3.1 }
        );
      }
    });

    const totalH = startY - this.y;
    if (isActiveTrack) {
      this.rectFill(MARGIN_X, this.y, trackColW, totalH, 0.918, 0.949, 0.988);
    } else {
      this.rectFill(MARGIN_X, this.y, trackColW, totalH, 0.976, 0.984, 0.996);
    }
    this.rectStroke(MARGIN_X, this.y, trackColW, totalH);

    const fontSize = 7.6;
    const lineH = 9.5;
    const blockH = trackLines.length * lineH;
    const firstBaseline = this.y + totalH / 2 + blockH / 2 - fontSize + 1;
    trackLines.forEach((line, idx) => {
      const w = this.approxTextWidth(line, fontSize, true);
      const tx = MARGIN_X + Math.max(4, (trackColW - w) / 2);
      const ty = firstBaseline - idx * lineH;
      this.text(tx, ty, line, {
        bold: true,
        size: fontSize,
        color: [0.090, 0.227, 0.373],
      });
    });
  }
}

export function buildA4PdfBytes(snapshot: Record<string, any>): Buffer {
  const hdr = snapshot.header || {};
  const stu = snapshot.student || {};
  const prj = snapshot.project || {};
  const rev = snapshot.review_details || {};
  const revHist: Array<Record<string, any>> = Array.isArray(snapshot.reviews_history)
    ? snapshot.reviews_history
    : [];
  const prevRev = snapshot.previous_review || null;
  const prog = snapshot.current_progress || {};
  const milestoneRows: Array<Record<string, any>> = Array.isArray(prog.milestone_rows)
    ? prog.milestone_rows
    : [];
  const evid = snapshot.technical_evidence || {};
  const evalSec = snapshot.guide_evaluation || {};
  const tracks = prj.All_Tracks || {};

  const reportId = np(hdr.report_id || rev.Report_ID || rev.reportId);
  const generatedDate = np(hdr.generated_date || rev.Generated_At || rev.Review_Date);
  const reviewCycle = np(hdr.review_cycle || `Review No. ${rev.Review_No || 1}`);
  const academicYear = np(hdr.academic_year || '2026-2027');
  const semester = np(hdr.semester || 'Sixth Semester');
  const deptUpper = opt(hdr.institution_dept) || 'SRCW - DEPARTMENT OF B.SC. COMPUTER SCIENCE';

  const cols4: [number, number, number, number] = [96, 165.64, 96, 165.64];

  /* ==================== PAGE 1 ==================== */
  const p1 = new PageCanvas();

  // Clean White Institutional Header (Reference Image 1)
  p1.text(MARGIN_X, p1.y - 10, deptUpper, {
    bold: true,
    size: 8.6,
    color: [0.16, 0.26, 0.38],
  });
  p1.text(
    MARGIN_X,
    p1.y - 26,
    `Comprehensive Project Review Report (${academicYear} - ${semester})`,
    { bold: true, size: 13.6, color: [0.05, 0.11, 0.19] }
  );
  p1.text(MARGIN_X, p1.y - 40, `Report ID: ${reportId}`, { size: 7.7, color: [0.28, 0.37, 0.46] });
  const genLabel = `Generated: ${generatedDate}`;
  const genW = p1.approxTextWidth(genLabel, 7.7);
  p1.text(MARGIN_X + CONTENT_W - genW, p1.y - 40, genLabel, { size: 7.7, color: [0.28, 0.37, 0.46] });
  p1.text(MARGIN_X, p1.y - 51, `Review Cycle: ${reviewCycle}`, { size: 7.7, color: [0.28, 0.37, 0.46] });
  p1.y -= 57;
  p1.hLine(MARGIN_X, MARGIN_X + CONTENT_W, p1.y, 0.65, 0.73, 0.82, 0.8);
  p1.y -= 4;

  // 1. STUDENT & GUIDE DETAILS
  p1.sectionHeading('1. STUDENT & GUIDE DETAILS');
  p1.fieldHeaderRow4(cols4);
  p1.fieldPairRow4(cols4, 'Student Name', np(stu.Student_Name), 'Register No.', np(stu.Register_No));
  p1.fieldPairRow4(
    cols4,
    'College Email',
    np(stu.College_Email),
    'Assigned Guide',
    np(stu.Assigned_Guide || (stu.Guide_Email && stu.Guide_Email !== 'Not allotted' ? `${stu.Guide_Name} (${stu.Guide_Email})` : 'Not allotted'))
  );
  if (opt(stu.Team_Name) && opt(stu.Team_Name) !== 'Not in a team') {
    p1.fieldPairRow4(
      cols4,
      'Project Team',
      `${stu.Team_Name} [${opt(stu.Team_Code) || '-'}]`,
      'Team Members',
      np(stu.Team_Members),
      2
    );
  }

  // 2. PROJECT OVERVIEW & CLASSIFICATION
  p1.sectionHeading('2. PROJECT OVERVIEW & CLASSIFICATION');
  p1.fieldHeaderRow4(cols4);
  p1.fieldPairRow4(cols4, 'Project ID', np(prj.Project_ID), 'Project Title', np(prj.Project_Title));
  p1.fieldPairRow4(cols4, 'Primary Domain', np(prj.Domain), 'Project Area', np(prj.Project_Area));
  p1.fieldPairRow4(
    cols4,
    'Approval Status',
    np(prj.Approval_Status),
    'Verified Progress',
    `${prog.verified_pct ?? 0}% (Target: ${prog.target_pct ?? 0}%)`
  );
  p1.fieldSpanRow4(cols4, 'Tech Stack', np(prj.Tech_Stack), 3);
  p1.fieldSpanRow4(cols4, 'Description', np(prj.Description), 3);
  p1.fieldSpanRow4(cols4, 'Objectives', np(prj.Objectives), 3);
  const rawSelType = opt(tracks.selectedType || prj.Project_Type);
  const selType =
    rawSelType === 'Industry' || rawSelType === 'In-House' || rawSelType === 'SIH' || rawSelType === 'Research'
      ? rawSelType
      : '';
  const trackLabel =
    selType === 'Industry'
      ? 'Industry Project'
      : selType === 'In-House'
        ? 'In-house Project'
        : selType === 'SIH'
          ? 'SIH Project'
          : selType === 'Research'
            ? 'Research Project'
            : 'None Selected (Optional)';
  p1.fieldSpanRow4(
    cols4,
    'Classification & Problem',
    `Classification: ${trackLabel} (${np(prj.Approval_Status)}) | Problem: ${np(prj.Problem_Statement)}`,
    2
  );

  // Italic instruction line
  p1.y -= 13;
  p1.text(
    MARGIN_X,
    p1.y + 3,
    `Project Track Details - Selected Classification (${trackLabel}):`,
    { italic: true, size: 7.7, color: [0.22, 0.31, 0.42] }
  );
  p1.y -= 4;

  // 5-Column Merged Classification Table (Reference Image 1)
  const trackColW = 76;
  const rightCols: [number, number, number, number] = [108, 128, 96, CONTENT_W - trackColW - 332]; // 115.28
  p1.tableRow(
    [
      { width: trackColW, text: 'Project Track', bg: 'navy' },
      { width: rightCols[0], text: 'Parameter', bg: 'navy' },
      { width: rightCols[1], text: 'Details', bg: 'navy' },
      { width: rightCols[2], text: 'Parameter', bg: 'navy' },
      { width: rightCols[3], text: 'Details', bg: 'navy' },
    ],
    { fontSize: 7.6, lineHeight: 9.2, padY: 3.2 }
  );

  const ind = tracks.industry || {};
  const inh = tracks.inHouse || {};
  const sih = tracks.sih || {};
  const res = tracks.research || {};

  if (selType === 'Industry') {
    p1.mergedTrackBlock(
      trackColW,
      rightCols,
      ['Industry', 'Project'],
      [
        { span: true, param: 'Industry Name', val: np(ind.industryName) },
        { span: true, param: 'Place', val: np(ind.place) },
        {
          span: false,
          p1: 'Industry Website Link',
          v1: np(ind.industryWebsiteLink),
          p2: 'Stipend',
          v2: np(ind.stipend),
        },
        {
          span: false,
          p1: 'Contact Number',
          v1: np(ind.contactNumber),
          p2: 'Stipend Amount',
          v2: np(ind.stipendAmount),
        },
      ],
      true
    );
  } else if (selType === 'In-House') {
    p1.mergedTrackBlock(
      trackColW,
      rightCols,
      ['In-house', 'Project'],
      [
        { span: true, param: 'In-house Department Name', val: np(inh.departmentName) },
        {
          span: false,
          p1: 'Staff In-charge',
          v1: np(inh.staffInCharge),
          p2: 'Staff Sign',
          v2: np(inh.staffSignDetails),
        },
      ],
      true
    );
  } else if (selType === 'SIH') {
    p1.mergedTrackBlock(
      trackColW,
      rightCols,
      ['SIH Project'],
      [
        {
          span: false,
          p1: 'Problem Statement ID',
          v1: np(sih.problemStatementId),
          p2: 'Organization',
          v2: np(sih.organization),
        },
        {
          span: false,
          p1: 'Category',
          v1: np(sih.category),
          p2: 'Theme',
          v2: np(sih.theme),
        },
      ],
      true
    );
  } else if (selType === 'Research') {
    p1.mergedTrackBlock(
      trackColW,
      rightCols,
      ['Research', 'Project'],
      [
        {
          span: false,
          p1: 'Problem Domain',
          v1: np(res.problemDomain),
          p2: 'Link of Base Paper',
          v2: np(res.basePaperLink),
        },
        {
          span: false,
          p1: 'Journal Name',
          v1: np(res.journalName),
          p2: 'Year of Publication',
          v2: np(res.yearOfPublication),
        },
      ],
      true
    );
  } else {
    p1.mergedTrackBlock(
      trackColW,
      rightCols,
      ['Optional', 'None'],
      [
        {
          span: true,
          param: 'Project Classification',
          val: 'None Selected (Optional - basic project details are complete without a classification track)',
        },
      ],
      false
    );
  }

  /* ==================== PAGE 2 ==================== */
  const p2 = new PageCanvas();

  // 3. REVIEW HISTORY & ACTION ITEMS
  p2.sectionHeading('3. REVIEW HISTORY & ACTION ITEMS');
  p2.fieldHeaderRow4(cols4);
  const prevRemarks =
    opt(rev.Previous_Remarks) ||
    opt(prevRev?.guideRemarks) ||
    opt(revHist[0]?.guide_remarks) ||
    'No prior review recorded.';
  const pendingActions =
    opt(rev.Pending_Actions) ||
    opt(prevRev?.nextAction || prevRev?.corrections) ||
    opt(revHist[0]?.next_action) ||
    'None';
  p2.fieldPairRow4(
    cols4,
    'Review No.',
    String(rev.Review_No ?? 1),
    'Review Date',
    np(rev.Review_Date || generatedDate)
  );
  p2.fieldPairRow4(cols4, 'Previous Remarks', prevRemarks, 'Pending Actions', pendingActions, 2);

  // 4. CURRENT PROGRESS & TECHNICAL EVIDENCE
  p2.sectionHeading('4. CURRENT PROGRESS & TECHNICAL EVIDENCE');
  const sumW1 = 132;
  const sumW2 = CONTENT_W - sumW1;
  p2.tableRow(
    [
      { width: sumW1, text: 'Category', bg: 'navy' },
      { width: sumW2, text: 'Summary', bg: 'navy' },
    ],
    { fontSize: 7.7, lineHeight: 9.4, padY: 3.4 }
  );

  const completedSummary =
    opt(prog.completed_milestones_summary) ||
    (Number(prog.milestones_approved ?? 0) > 0
      ? `${prog.milestones_approved} / ${prog.milestones_total ?? 10} approved`
      : 'None approved yet');
  const workSummary = opt(prog.latest_work_completed) || 'No weekly progress update logged yet';
  const chalSummary = opt(prog.latest_challenges) || 'Challenges: None recorded | Next Plan: Not Provided';
  const repoSummary =
    opt(prog.repository_links_summary) ||
    `GitHub: ${opt(evid.github_url) || 'Not provided'} | Canva: ${opt(evid.canva_url) || 'Not provided'} | Demo: ${opt(evid.demo_url) || 'Not provided'}`;
  const projectEvidenceSummary =
    opt(evid.project_evidence_summary) ||
    opt(prog.project_evidence_summary) ||
    'No project evidence links submitted yet';
  const fileRefs =
    opt(prog.file_references) ||
    opt(evid.milestone_evidence_summary) ||
    'No review milestone documents submitted yet';

  const summaryRows: Array<[string, string]> = [
    ['Completed Milestones', completedSummary],
    ['Work Completed', workSummary],
    ['Challenges & Next Plan', chalSummary],
    ['Repository & Links', repoSummary],
    ['Project Evidence', projectEvidenceSummary],
    ['Review Document Refs', fileRefs],
  ];
  summaryRows.forEach(([cat, val]) => {
    p2.tableRow(
      [
        { width: sumW1, text: cat, bold: true, bg: 'subtle', maxLines: 2 },
        {
          width: sumW2,
          text: val,
          maxLines: cat === 'Review Document Refs' || cat === 'Project Evidence' ? 4 : 3,
        },
      ],
      { fontSize: 7.5, lineHeight: 9.1, padY: 2.9 }
    );
  });

  // Compact 10-Milestone Deliverables Table
  if (milestoneRows.length > 0) {
    p2.y -= 5;
    p2.tableRow(
      [
        { width: 20, text: '#', bg: 'navy' },
        { width: 156, text: 'Deliverable / Review Milestone', bg: 'navy' },
        { width: 56, text: 'Due Date', bg: 'navy' },
        { width: 92, text: 'Review Status', bg: 'navy' },
        { width: CONTENT_W - 324, text: 'Submitted Review Doc Link', bg: 'navy' },
      ],
      { fontSize: 7.2, lineHeight: 8.8, padY: 2.8 }
    );
    milestoneRows.slice(0, 10).forEach((m) => {
      const statusDisplay =
        opt(m.status_label) ||
        (m.status === 'Submitted'
          ? 'Submitted / Awaiting Evaluation'
          : m.status === 'Pending'
            ? 'Pending Submission'
            : np(m.status));
      const evidenceDisplay =
        opt(m.evidence_url) && opt(m.evidence_url) !== 'Not Provided'
          ? opt(m.evidence_url)
          : 'Not Submitted';
      const statusColor: [number, number, number] | undefined =
        statusDisplay === 'Approved'
          ? [0.05, 0.42, 0.22]
          : statusDisplay === 'Submitted / Awaiting Evaluation'
            ? [0.65, 0.36, 0.02]
            : statusDisplay === 'Revision Required'
              ? [0.70, 0.12, 0.12]
              : undefined;

      p2.tableRow(
        [
          { width: 20, text: String(m.sequence_no ?? '-'), align: 'center' },
          { width: 156, text: np(m.review_title), maxLines: 2 },
          { width: 56, text: np(m.review_date), maxLines: 1 },
          {
            width: 92,
            text: statusDisplay,
            bold: statusDisplay === 'Approved' || statusDisplay === 'Submitted / Awaiting Evaluation',
            textColor: statusColor,
            maxLines: 2,
          },
          {
            width: CONTENT_W - 324,
            text: evidenceDisplay,
            maxLines: 4,
          },
        ],
        { fontSize: 6.9, lineHeight: 8.5, padY: 2.3 }
      );
    });
  }

  // 5. GUIDE EVALUATION
  p2.sectionHeading('5. GUIDE EVALUATION');
  const hasEval = Boolean(evalSec.Has_Evaluation) || (opt(evalSec.Guide_Remarks) !== '' && opt(evalSec.Guide_Remarks) !== 'Not Provided');
  const evalBoxH = 66;
  const evalBottom = p2.y - evalBoxH;
  p2.rectFill(MARGIN_X, evalBottom, CONTENT_W, evalBoxH, 1, 1, 1);
  p2.rectStroke(MARGIN_X, evalBottom, CONTENT_W, evalBoxH);
  if (hasEval) {
    const line1 = `Decision: ${np(evalSec.Status)}   |   Demo Ready Confirmed: ${evalSec.Demo_Ready_Confirmed ? 'YES' : 'NO'}   |   Next Review: ${np(evalSec.Next_Review_Date)}`;
    p2.text(MARGIN_X + 7, p2.y - 12, line1, { bold: true, size: 7.6, color: [0.090, 0.227, 0.373] });
    const remLines = wrapText(`Guide Remarks: ${np(evalSec.Guide_Remarks)}`, 96, 2);
    remLines.forEach((l, i) => p2.text(MARGIN_X + 7, p2.y - 24 - i * 9.5, l, { size: 7.6 }));
    const extraLines = wrapText(
      `Strengths: ${np(evalSec.Strengths)} | Corrections: ${np(evalSec.Corrections)} | Next Action: ${np(evalSec.Next_Action)}`,
      96,
      2
    );
    extraLines.forEach((l, i) => p2.text(MARGIN_X + 7, p2.y - 45 - i * 9.5, l, { size: 7.4, color: [0.25, 0.34, 0.44] }));
  }
  p2.y = evalBottom;

  // 6. OFFICIAL SIGN-OFF & VERIFICATION
  p2.sectionHeading('6. OFFICIAL SIGN-OFF & VERIFICATION');
  const sigW = CONTENT_W / 3;
  p2.tableRow(
    [
      { width: sigW, text: 'Signature of the Student', bg: 'navy' },
      { width: sigW, text: 'Signature of the Guide', bg: 'navy' },
      { width: CONTENT_W - sigW * 2, text: 'Signature of the HoD', bg: 'navy' },
    ],
    { fontSize: 7.7, lineHeight: 9.2, padY: 3.4 }
  );
  const sigH = 44;
  const sigBottom = p2.y - sigH;
  const sigCols = [
    { name: opt(stu.Student_Name), bottom: 'Date:' },
    { name: opt(stu.Guide_Name) !== 'Not allotted' ? opt(stu.Guide_Name) : '', bottom: 'Date:' },
    { name: opt(stu.HoD_Email) !== 'Not allotted' ? opt(stu.HoD_Email) : '', bottom: 'Department Verification      Date:' },
  ];
  sigCols.forEach((sc, idx) => {
    const sx = MARGIN_X + idx * sigW;
    const w = idx === 2 ? CONTENT_W - sigW * 2 : sigW;
    p2.rectFill(sx, sigBottom, w, sigH, 1, 1, 1);
    p2.rectStroke(sx, sigBottom, w, sigH);
    if (sc.name) {
      p2.text(sx + 6, p2.y - 12, wrapText(sc.name, 28, 1)[0], { size: 7.2, color: [0.35, 0.43, 0.52] });
    }
    p2.text(sx + 6, sigBottom + 7, sc.bottom, { size: 7.4, color: [0.15, 0.22, 0.30] });
  });
  p2.y = sigBottom;

  /* ==================== ASSEMBLE PDF BYTES ==================== */
  const pages = [p1, p2];
  const objects: Buffer[] = [];
  const addObj = (data: Buffer): number => {
    objects.push(data);
    return objects.length;
  };

  const fontRegular = addObj(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'ascii'));
  const fontBold = addObj(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>', 'ascii'));
  const fontItalic = addObj(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >>', 'ascii'));
  const pagesPlaceholderId = addObj(Buffer.alloc(0));
  const pageIds: number[] = [];

  pages.forEach((canvas, idx) => {
    canvas.hLine(MARGIN_X, MARGIN_X + CONTENT_W, FOOTER_Y + 12, 0.78, 0.83, 0.89, 0.6);
    canvas.text(
      MARGIN_X,
      FOOTER_Y,
      `SRCW Comprehensive Project Review Report - ${reportId}`,
      { size: 7.4, color: [0.40, 0.48, 0.56] }
    );
    const pgLabel = `Page ${idx + 1} of ${pages.length}`;
    canvas.text(MARGIN_X + CONTENT_W - 44, FOOTER_Y, pgLabel, {
      bold: true,
      size: 7.4,
      color: [0.22, 0.31, 0.40],
    });

    const content = Buffer.from(canvas.cmds.join('\n') + '\n', 'ascii');
    const contentId = addObj(
      Buffer.concat([
        Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'ascii'),
        content,
        Buffer.from('\nendstream', 'ascii'),
      ])
    );

    const pageId = addObj(
      Buffer.from(
        `<< /Type /Page /Parent ${pagesPlaceholderId} 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R /F3 ${fontItalic} 0 R >> >> /Contents ${contentId} 0 R >>`,
        'ascii'
      )
    );
    pageIds.push(pageId);
  });

  objects[pagesPlaceholderId - 1] = Buffer.from(
    `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
    'ascii'
  );

  const catalogId = addObj(Buffer.from(`<< /Type /Catalog /Pages ${pagesPlaceholderId} 0 R >>`, 'ascii'));

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'ascii')];
  const offsets: number[] = [0];
  let cursor = chunks[0].length;

  objects.forEach((obj, idx) => {
    offsets.push(cursor);
    const head = Buffer.from(`${idx + 1} 0 obj\n`, 'ascii');
    const tail = Buffer.from('\nendobj\n', 'ascii');
    chunks.push(head, obj, tail);
    cursor += head.length + obj.length + tail.length;
  });

  const xrefOffset = cursor;
  const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
  for (let i = 1; i <= objects.length; i += 1) {
    xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = Buffer.from(
    `${xrefLines.join('')}trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
    'ascii'
  );
  chunks.push(trailer);

  return Buffer.concat(chunks);
}

function na(v: unknown): string {
  const s = String(v ?? '').trim();
  return s || 'Not Available';
}

const DEPT_BOTTOM_LIMIT = FOOTER_Y + 26;

class MultiPagePdfBuilder {
  pages: PageCanvas[] = [];
  current: PageCanvas;

  constructor() {
    this.current = new PageCanvas();
    this.pages.push(this.current);
  }

  newPage(): void {
    this.current = new PageCanvas();
    this.pages.push(this.current);
  }

  ensureSpace(neededHeight: number, onNewPage?: () => void): void {
    if (this.current.y - neededHeight < DEPT_BOTTOM_LIMIT) {
      this.newPage();
      if (onNewPage) onNewPage();
    }
  }

  estimateRowHeight(
    cells: CellSpec[],
    opts: { fontSize?: number; lineHeight?: number; padY?: number } = {}
  ): number {
    const fontSize = opts.fontSize ?? 7.6;
    const lineHeight = opts.lineHeight ?? 9.4;
    const padY = opts.padY ?? 3.2;
    const charWidth = fontSize * 0.51;
    let maxLines = 1;
    for (const c of cells) {
      const maxChars = Math.max(6, Math.floor((c.width - 10) / charWidth));
      const lines = wrapText(c.text, maxChars, c.maxLines ?? 4, Boolean(c.allowEmpty));
      if (lines.length > maxLines) maxLines = lines.length;
    }
    return maxLines * lineHeight + padY * 2;
  }

  sectionHeading(title: string, repeatSubHeight = 28): void {
    this.ensureSpace(26 + repeatSubHeight);
    this.current.sectionHeading(title);
  }

  tableRow(
    cells: CellSpec[],
    opts: { fontSize?: number; lineHeight?: number; padY?: number } = {},
    repeatHeader?: () => void
  ): void {
    const estH = this.estimateRowHeight(cells, opts);
    if (this.current.y - estH < DEPT_BOTTOM_LIMIT) {
      this.newPage();
      if (repeatHeader) repeatHeader();
    }
    this.current.tableRow(cells, opts);
  }

  toPdfBuffer(footerPrefix: string): Buffer {
    const objects: Buffer[] = [];
    const addObj = (data: Buffer): number => {
      objects.push(data);
      return objects.length;
    };

    const fontRegular = addObj(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', 'ascii'));
    const fontBold = addObj(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>', 'ascii'));
    const fontItalic = addObj(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >>', 'ascii'));
    const pagesPlaceholderId = addObj(Buffer.alloc(0));
    const pageIds: number[] = [];

    this.pages.forEach((canvas, idx) => {
      canvas.hLine(MARGIN_X, MARGIN_X + CONTENT_W, FOOTER_Y + 12, 0.78, 0.83, 0.89, 0.6);
      canvas.text(MARGIN_X, FOOTER_Y, footerPrefix, {
        size: 7.4,
        color: [0.40, 0.48, 0.56],
      });
      const pgLabel = `Page ${idx + 1} of ${this.pages.length}`;
      const pgW = canvas.approxTextWidth(pgLabel, 7.4, true);
      canvas.text(MARGIN_X + CONTENT_W - pgW - 2, FOOTER_Y, pgLabel, {
        bold: true,
        size: 7.4,
        color: [0.22, 0.31, 0.40],
      });

      const content = Buffer.from(canvas.cmds.join('\n') + '\n', 'ascii');
      const contentId = addObj(
        Buffer.concat([
          Buffer.from(`<< /Length ${content.length} >>\nstream\n`, 'ascii'),
          content,
          Buffer.from('\nendstream', 'ascii'),
        ])
      );

      const pageId = addObj(
        Buffer.from(
          `<< /Type /Page /Parent ${pagesPlaceholderId} 0 R /MediaBox [0 0 ${A4_WIDTH} ${A4_HEIGHT}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R /F3 ${fontItalic} 0 R >> >> /Contents ${contentId} 0 R >>`,
          'ascii'
        )
      );
      pageIds.push(pageId);
    });

    objects[pagesPlaceholderId - 1] = Buffer.from(
      `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
      'ascii'
    );

    const catalogId = addObj(Buffer.from(`<< /Type /Catalog /Pages ${pagesPlaceholderId} 0 R >>`, 'ascii'));
    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n', 'ascii')];
    const offsets: number[] = [0];
    let cursor = chunks[0].length;

    objects.forEach((obj, idx) => {
      offsets.push(cursor);
      const head = Buffer.from(`${idx + 1} 0 obj\n`, 'ascii');
      const tail = Buffer.from('\nendobj\n', 'ascii');
      chunks.push(head, obj, tail);
      cursor += head.length + obj.length + tail.length;
    });

    const xrefOffset = cursor;
    const xrefLines = [`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`];
    for (let i = 1; i <= objects.length; i += 1) {
      xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    chunks.push(
      Buffer.from(
        `${xrefLines.join('')}trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`,
        'ascii'
      )
    );
    return Buffer.concat(chunks);
  }
}

export function buildDepartmentReportPdfBytes(snapshot: Record<string, any>): Buffer {
  const hdr = snapshot.header || {};
  const ov = snapshot.overview || {};
  const prog = snapshot.progress_summary || {};
  const milestones: Array<Record<string, any>> = Array.isArray(snapshot.milestone_progress)
    ? snapshot.milestone_progress
    : [];
  const facultyList: Array<Record<string, any>> = Array.isArray(snapshot.faculty_overview)
    ? snapshot.faculty_overview
    : [];
  const studentRows: Array<Record<string, any>> = Array.isArray(snapshot.student_progress_rows)
    ? snapshot.student_progress_rows
    : [];
  const deptSummary = snapshot.department_summary || {};

  const reportId = na(hdr.report_id);
  const deptName = na(hdr.department_name);
  const deptId = na(hdr.department_id);
  const academicYear = na(hdr.academic_year);
  const semester = na(hdr.semester);
  const generatedAt = na(hdr.generated_at);
  const hodDisplay = na(hdr.hod_display || hdr.generated_by_email);

  const builder = new MultiPagePdfBuilder();
  const c1 = builder.current;

  // Section A: Institutional & Department Header
  c1.text(MARGIN_X, c1.y - 10, `SRI RAMAKRISHNA COLLEGE OF ARTS & SCIENCE FOR WOMEN (SRCW) - ${deptName.toUpperCase()}`, {
    bold: true,
    size: 8.4,
    color: [0.16, 0.26, 0.38],
  });
  c1.text(MARGIN_X, c1.y - 26, `Department Final-Year Project Progress Report`, {
    bold: true,
    size: 13.8,
    color: [0.05, 0.11, 0.19],
  });
  c1.text(MARGIN_X, c1.y - 40, `Department: ${deptName} (${deptId})   |   Academic Year: ${academicYear} (${semester})`, {
    size: 8.0,
    color: [0.22, 0.31, 0.42],
  });
  c1.text(MARGIN_X, c1.y - 52, `Report ID: ${reportId}   |   HoD / Generated By: ${hodDisplay}`, {
    size: 7.7,
    color: [0.28, 0.37, 0.46],
  });
  const genLabel = `Generated: ${generatedAt}`;
  const genW = c1.approxTextWidth(genLabel, 7.7);
  c1.text(MARGIN_X + CONTENT_W - genW, c1.y - 52, genLabel, {
    size: 7.7,
    color: [0.28, 0.37, 0.46],
  });
  c1.y -= 59;
  c1.hLine(MARGIN_X, MARGIN_X + CONTENT_W, c1.y, 0.65, 0.73, 0.82, 0.85);
  c1.y -= 4;

  const cols4: [number, number, number, number] = [110, 151.64, 110, 151.64];
  const pairOpts = { fontSize: 7.6, lineHeight: 9.2, padY: 3.1 };

  // Section B: Department Overview
  builder.sectionHeading('A & B. DEPARTMENT HEADER & OVERVIEW');
  const drawOverviewHeader = () =>
    builder.current.tableRow(
      [
        { width: cols4[0], text: 'Metric', bg: 'navy' },
        { width: cols4[1], text: 'Value', bg: 'navy' },
        { width: cols4[2], text: 'Metric', bg: 'navy' },
        { width: cols4[3], text: 'Value', bg: 'navy' },
      ],
      pairOpts
    );
  drawOverviewHeader();
  const overviewPairs: Array<[string, string, string, string]> = [
    ['Department Name', deptName, 'Department ID', deptId],
    ['Completion Deadline', na(hdr.completion_deadline), 'Final Demo Date', na(hdr.final_demo_date)],
    ['Total Students', `${ov.total_students ?? 0} (Active: ${ov.active_students ?? 0})`, 'Total Faculty Guides', String(ov.total_faculty ?? 0)],
    ['Total Projects', String(ov.total_projects ?? 0), 'Project Teams', String(ov.total_teams ?? 0)],
    ['Industry Projects', String(ov.industry_count ?? 0), 'In-house Projects', String(ov.in_house_count ?? 0)],
    ['SIH Projects', String(ov.sih_count ?? 0), 'Research Projects', String(ov.research_count ?? 0)],
    [
      'Topics Approved / Submitted',
      `Approved: ${ov.topics_approved ?? 0} | Submitted: ${ov.topics_submitted ?? 0}`,
      'Revision / Draft / Missing',
      `Revision: ${ov.topics_revision ?? 0} | Draft: ${ov.topics_draft ?? 0} | Missing: ${ov.topics_not_submitted ?? 0}`,
    ],
  ];
  overviewPairs.forEach(([k1, v1, k2, v2]) => {
    builder.tableRow(
      [
        { width: cols4[0], text: k1, bold: true, bg: 'subtle', maxLines: 2 },
        { width: cols4[1], text: v1, maxLines: 2 },
        { width: cols4[2], text: k2, bold: true, bg: 'subtle', maxLines: 2 },
        { width: cols4[3], text: v2, maxLines: 2 },
      ],
      pairOpts,
      drawOverviewHeader
    );
  });

  // Section C: Overall Project Progress
  builder.sectionHeading('C. OVERALL DEPARTMENT PROJECT PROGRESS');
  const drawProgressHeader = () =>
    builder.current.tableRow(
      [
        { width: cols4[0], text: 'Progress Indicator', bg: 'navy' },
        { width: cols4[1], text: 'Department Metric', bg: 'navy' },
        { width: cols4[2], text: 'Progress Indicator', bg: 'navy' },
        { width: cols4[3], text: 'Department Metric', bg: 'navy' },
      ],
      pairOpts
    );
  drawProgressHeader();
  const progressPairs: Array<[string, string, string, string]> = [
    [
      'Evaluation Date & Target',
      `${na(prog.evaluation_date)} (Target: ${prog.target_pct ?? 0}%)`,
      'Average Verified / Reported',
      `Verified: ${prog.avg_verified_pct ?? 0}% | Reported: ${prog.avg_reported_pct ?? 0}%`,
    ],
    [
      'Schedule Health Counts',
      `On Track: ${prog.on_track_count ?? 0} | Attention: ${prog.attention_count ?? 0} | Critical: ${prog.critical_count ?? 0}`,
      'Project Lifecycle Status',
      `Completed: ${prog.completed_projects_count ?? 0} | In Progress: ${prog.in_progress_projects_count ?? 0} | Pending: ${prog.pending_projects_count ?? 0}`,
    ],
    [
      'Demo Ready Projects',
      `${prog.demo_ready_count ?? 0} / ${ov.total_students ?? 0}`,
      'Updates & Reviews Logged',
      `Weekly Logs: ${prog.total_weekly_updates ?? 0} | Reviews: ${prog.total_reviews_recorded ?? 0}`,
    ],
  ];
  progressPairs.forEach(([k1, v1, k2, v2]) => {
    builder.tableRow(
      [
        { width: cols4[0], text: k1, bold: true, bg: 'subtle', maxLines: 2 },
        { width: cols4[1], text: v1, maxLines: 2 },
        { width: cols4[2], text: k2, bold: true, bg: 'subtle', maxLines: 2 },
        { width: cols4[3], text: v2, maxLines: 2 },
      ],
      pairOpts,
      drawProgressHeader
    );
  });

  // Section D: Centralized Milestone Progress (All 10 Milestones)
  builder.sectionHeading('D. CENTRALIZED MILESTONE PROGRESS (14-12-2026 TO 28-02-2027)');
  const msWidths = [22, 162, 58, 48, 52, 52, 52, CONTENT_W - 446]; // last = 77.28
  const msOpts = { fontSize: 7.0, lineHeight: 8.6, padY: 2.6 };
  const drawMilestoneHeader = () =>
    builder.current.tableRow(
      [
        { width: msWidths[0], text: '#', bg: 'navy', align: 'center' },
        { width: msWidths[1], text: 'Review Milestone & Deliverable', bg: 'navy' },
        { width: msWidths[2], text: 'Due Date', bg: 'navy' },
        { width: msWidths[3], text: 'Approved', bg: 'navy', align: 'center' },
        { width: msWidths[4], text: 'Submitted', bg: 'navy', align: 'center' },
        { width: msWidths[5], text: 'Revision', bg: 'navy', align: 'center' },
        { width: msWidths[6], text: 'Pending', bg: 'navy', align: 'center' },
        { width: msWidths[7], text: 'Approval %', bg: 'navy', align: 'center' },
      ],
      msOpts
    );
  drawMilestoneHeader();
  if (milestones.length === 0) {
    builder.tableRow(
      [{ width: CONTENT_W, text: 'No centralized milestones found.', align: 'center' }],
      msOpts,
      drawMilestoneHeader
    );
  } else {
    milestones.forEach((m) => {
      builder.tableRow(
        [
          { width: msWidths[0], text: String(m.sequence_no ?? '-'), align: 'center' },
          {
            width: msWidths[1],
            text: `${na(m.review_title)} (${na(m.deliverable)})`,
            maxLines: 2,
          },
          { width: msWidths[2], text: na(m.due_date) },
          { width: msWidths[3], text: String(m.approved_count ?? 0), align: 'center', bold: Number(m.approved_count) > 0 },
          { width: msWidths[4], text: String(m.submitted_count ?? 0), align: 'center' },
          { width: msWidths[5], text: String(m.revision_count ?? 0), align: 'center' },
          { width: msWidths[6], text: String(m.pending_count ?? 0), align: 'center' },
          { width: msWidths[7], text: `${m.completion_rate_pct ?? 0}%`, align: 'center', bold: true },
        ],
        msOpts,
        drawMilestoneHeader
      );
    });
  }

  // Section E: Faculty Guide Overview (Department-Filtered)
  builder.sectionHeading('E. FACULTY GUIDE OVERVIEW (DEPARTMENT-FILTERED)');
  const facWidths = [132, 86, 48, 52, 54, 54, CONTENT_W - 426]; // last = 97.28
  const facOpts = { fontSize: 7.0, lineHeight: 8.6, padY: 2.7 };
  const drawFacultyHeader = () =>
    builder.current.tableRow(
      [
        { width: facWidths[0], text: 'Faculty Guide & Email', bg: 'navy' },
        { width: facWidths[1], text: 'Designation', bg: 'navy' },
        { width: facWidths[2], text: 'Mentees', bg: 'navy', align: 'center' },
        { width: facWidths[3], text: 'Approved', bg: 'navy', align: 'center' },
        { width: facWidths[4], text: 'Avg %', bg: 'navy', align: 'center' },
        { width: facWidths[5], text: 'Reviews', bg: 'navy', align: 'center' },
        { width: facWidths[6], text: 'Pending Verify', bg: 'navy', align: 'center' },
      ],
      facOpts
    );
  drawFacultyHeader();
  if (facultyList.length === 0) {
    builder.tableRow(
      [{ width: CONTENT_W, text: 'No faculty records available for this department.', align: 'center' }],
      facOpts,
      drawFacultyHeader
    );
  } else {
    facultyList.forEach((f) => {
      builder.tableRow(
        [
          { width: facWidths[0], text: `${na(f.faculty_name)} (${na(f.email)})`, maxLines: 2 },
          { width: facWidths[1], text: na(f.designation), maxLines: 2 },
          { width: facWidths[2], text: String(f.assigned_students_count ?? 0), align: 'center' },
          { width: facWidths[3], text: String(f.approved_topics_count ?? 0), align: 'center' },
          { width: facWidths[4], text: `${f.avg_verified_pct ?? 0}%`, align: 'center', bold: true },
          { width: facWidths[5], text: String(f.reviews_conducted_count ?? 0), align: 'center' },
          { width: facWidths[6], text: String(f.pending_verifications_count ?? 0), align: 'center' },
        ],
        facOpts,
        drawFacultyHeader
      );
    });
  }

  // Section F: Student & Project Progress Table
  builder.sectionHeading('F. STUDENT & PROJECT PROGRESS TABLE');
  const stuWidths = [54, 78, 68, 114, 48, 52, 34, 34, CONTENT_W - 482]; // last = 41.28
  const stuOpts = { fontSize: 6.7, lineHeight: 8.3, padY: 2.5 };
  const drawStudentHeader = () =>
    builder.current.tableRow(
      [
        { width: stuWidths[0], text: 'Reg. No.', bg: 'navy' },
        { width: stuWidths[1], text: 'Student Name', bg: 'navy' },
        { width: stuWidths[2], text: 'Guide', bg: 'navy' },
        { width: stuWidths[3], text: 'Project Title', bg: 'navy' },
        { width: stuWidths[4], text: 'Type', bg: 'navy' },
        { width: stuWidths[5], text: 'Approval', bg: 'navy' },
        { width: stuWidths[6], text: 'Ver %', bg: 'navy', align: 'center' },
        { width: stuWidths[7], text: 'MS', bg: 'navy', align: 'center' },
        { width: stuWidths[8], text: 'Track', bg: 'navy', align: 'center' },
      ],
      stuOpts
    );
  drawStudentHeader();
  if (studentRows.length === 0) {
    builder.tableRow(
      [{ width: CONTENT_W, text: 'No student project records found in this department.', align: 'center' }],
      stuOpts,
      drawStudentHeader
    );
  } else {
    studentRows.forEach((r) => {
      builder.tableRow(
        [
          { width: stuWidths[0], text: na(r.register_no), maxLines: 2 },
          { width: stuWidths[1], text: na(r.student_name), maxLines: 2 },
          { width: stuWidths[2], text: na(r.guide_name), maxLines: 2 },
          { width: stuWidths[3], text: na(r.project_title), maxLines: 3 },
          { width: stuWidths[4], text: na(r.project_type), maxLines: 2 },
          { width: stuWidths[5], text: na(r.approval_status), maxLines: 2 },
          { width: stuWidths[6], text: `${r.verified_pct ?? 0}%`, align: 'center', bold: true },
          {
            width: stuWidths[7],
            text: `${r.milestones_approved ?? 0}/${r.milestones_total ?? 10}`,
            align: 'center',
          },
          { width: stuWidths[8], text: na(r.tracking_status), align: 'center', maxLines: 2 },
        ],
        stuOpts,
        drawStudentHeader
      );
    });
  }

  // Section G: Department Summary & Official Sign-off
  builder.sectionHeading('G. DEPARTMENT SUMMARY & ACTION HIGHLIGHTS', 70);
  const sumW1 = 148;
  const sumW2 = CONTENT_W - sumW1;
  const observations: string[] = Array.isArray(deptSummary.key_observations)
    ? deptSummary.key_observations
    : [];
  const obsText = observations.length > 0 ? observations.join(' | ') : 'Not Available';
  const drawSummaryHeader = () =>
    builder.current.tableRow(
      [
        { width: sumW1, text: 'Summary Category', bg: 'navy' },
        { width: sumW2, text: 'Department Assessment', bg: 'navy' },
      ],
      pairOpts
    );
  drawSummaryHeader();
  builder.tableRow(
    [
      { width: sumW1, text: 'Overall Progress Summary', bold: true, bg: 'subtle', maxLines: 2 },
      { width: sumW2, text: na(deptSummary.overall_health_summary), maxLines: 4 },
    ],
    pairOpts,
    drawSummaryHeader
  );
  builder.tableRow(
    [
      { width: sumW1, text: 'Action Items & Bottlenecks', bold: true, bg: 'subtle', maxLines: 2 },
      { width: sumW2, text: obsText, maxLines: 5 },
    ],
    pairOpts,
    drawSummaryHeader
  );
  builder.tableRow(
    [
      { width: sumW1, text: 'HoD Sign-Off & Date', bold: true, bg: 'subtle', maxLines: 2 },
      {
        width: sumW2,
        text: `Verified By: ${hodDisplay}   |   Department: ${deptName} (${deptId})   |   Signature: ______________________`,
        maxLines: 2,
      },
    ],
    pairOpts,
    drawSummaryHeader
  );

  return builder.toPdfBuffer(`SRCW Department Progress Report (${deptId}) - ${reportId}`);
}

