import { createHash, randomUUID } from "node:crypto";
import {
  access,
  mkdir,
  readFile,
  stat,
  writeFile,
  mkdtemp,
  cp,
  rm,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import ExcelJS from "exceljs";
import PizZip from "pizzip";
import {
  AlignmentType,
  Document,
  PageOrientation,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import type {
  DashboardSnapshot,
  ExportResult,
  ExportedFile,
  Member,
  PreviewTable,
  ReportDraft,
  ReportFileKey,
  ReportFilePreview,
  ReportPreview,
  ScoreEntry,
} from "../../shared/contracts";
import {
  defaultReportDraft,
  reportFileNames,
  scoreTotal,
  suggestedAttendanceScore,
  validateScore,
} from "../../domain/report";
import { hoursLabel, parseTimeToMinutes } from "../../domain/time";
import { DatabaseStore } from "../database";
import { DashboardService } from "./dashboard-service";
import { MemberService } from "./member-service";
import { SettingsService } from "./settings-service";
import { AttendanceService } from "./attendance-service";

const TEMPLATE_NAMES: Partial<Record<ReportFileKey, string>> = {
  workReport: "[mouth]月工作报表-网络中心-[name].docx",
  performance: "[mouth]月绩效考核表网络中心[name][yyyymmdd].docx",
  timeRecord: "网络中心[mouth]月工时记录表.xlsx",
  wageAssessment: "网络中心月工资考核表 --[mouth]月 .docx",
};

const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

function xmlDecode(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function xmlEncode(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function wordText(value: string, opening = "<w:t>"): string {
  const open = opening.includes("xml:space=")
    ? opening
    : opening.replace(/>$/, ' xml:space="preserve">');
  return value
    .split(/\r\n?|\n/)
    .map((line) => `${open}${xmlEncode(line)}</w:t>`)
    .join("<w:br/>");
}

function replaceTextNodes(
  fragment: string,
  transform: (value: string) => string,
): string {
  const expression = /(<w:t\b[^>]*>)([\s\S]*?)(<\/w:t>)/g;
  const matches = [...fragment.matchAll(expression)];
  if (matches.length === 0) return fragment;
  const original = matches.map((match) => xmlDecode(match[2] ?? "")).join("");
  const replacement = transform(original).replace(/\r\n?/g, "\n");
  if (replacement === original) return fragment;
  const lengths = matches.map((match) => xmlDecode(match[2] ?? "").length);
  let cursor = 0;
  let matchIndex = 0;
  return fragment.replace(
    expression,
    (_whole, open: string) => {
      const length =
        matchIndex === matches.length - 1
          ? replacement.length - cursor
          : Math.min(lengths[matchIndex] ?? 0, replacement.length - cursor);
      const part = replacement.slice(cursor, cursor + Math.max(0, length));
      cursor += Math.max(0, length);
      matchIndex += 1;
      return wordText(part, open);
    },
  );
}

function replaceTokens(
  xml: string,
  replacements: Record<string, string>,
): string {
  const ordered = Object.entries(replacements).sort(
    (a, b) => b[0].length - a[0].length,
  );
  return xml.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (paragraph) =>
    replaceTextNodes(paragraph, (text) => {
      let result = text;
      for (const [token, value] of ordered)
        result = result.split(token).join(value);
      return result;
    }),
  );
}

function visibleText(fragment: string): string {
  return [...fragment.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)]
    .map((match) => xmlDecode(match[1] ?? ""))
    .join("");
}

function setCellText(rowXml: string, cellIndex: number, value: string): string {
  const cells = [...rowXml.matchAll(/<w:tc\b[\s\S]*?<\/w:tc>/g)];
  const cell = cells[cellIndex];
  if (!cell || cell.index === undefined) return rowXml;
  const cellXml = cell[0];
  const run = `<w:r>${wordText(value)}</w:r>`;
  const updated = /<w:t\b[^>]*>[\s\S]*?<\/w:t>/.test(cellXml)
    ? replaceTextNodes(cellXml, () => value)
    : value
      ? cellXml.replace(/<w:p\b[^>]*\/>|<\/w:p>/, (paragraph) =>
          paragraph === "</w:p>"
            ? run + paragraph
            : `${paragraph.slice(0, -2)}>${run}</w:p>`,
        )
      : cellXml;
  return (
    rowXml.slice(0, cell.index) +
    updated +
    rowXml.slice(cell.index + cell[0].length)
  );
}

function replaceRepeatedRows(
  xml: string,
  marker: string,
  values: string[][],
): string {
  const rowPattern = /<w:tr\b[\s\S]*?<\/w:tr>/g;
  const rows = [...xml.matchAll(rowPattern)].filter((row) =>
    visibleText(row[0]).includes(marker),
  );
  if (rows.length === 0) throw new Error(`模板中未找到动态行标记 ${marker}`);
  let index = 0;
  return xml.replace(rowPattern, (row) => {
    if (!visibleText(row).includes(marker)) return row;
    const start = index++;
    const end = index === rows.length ? values.length : index;
    return values.slice(start, end)
      .map((cells) => cells.reduce(
        (filled, value, cellIndex) => setCellText(filled, cellIndex, value),
        row,
      ))
      .join("");
  });
}

function chineseDate(value: string, spaced = false): string {
  const [year, month, day] = value.split("-").map(Number);
  return spaced ? `${year} 年 ${month} 月 ${day} 日` : `${year}年${month}月${day}日`;
}

function scoreFor(
  memberId: string,
  draft: ReportDraft,
  summary: DashboardSnapshot["members"][number],
  penalty: number,
): ScoreEntry {
  const existing = draft.scores[memberId];
  if (existing) {
    validateScore(existing);
    return existing;
  }
  return {
    attendance: suggestedAttendanceScore(summary.lateCount, penalty),
    hours: 10,
    self: 10,
    peer: 20,
    supervisor: 30,
    activity: 0,
  };
}

function valueOrBlank(value: number | null): string {
  return value === null ? "" : String(value);
}

function workloadFor(
  memberId: string,
  draft: ReportDraft,
  snapshot: DashboardSnapshot,
): string {
  const custom = draft.wageWorkloads[memberId];
  if (custom !== undefined) return custom;
  const summary = snapshot.members.find((item) => item.memberId === memberId);
  return `${hoursLabel(summary?.totalMinutes ?? 0)}h`;
}

function excelCellText(value: ExcelJS.CellValue, numberFormat?: string): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) {
    const iso = value.toISOString();
    return numberFormat && /h/i.test(numberFormat) && !/[yd]/i.test(numberFormat)
      ? iso.slice(11, 16)
      : iso.slice(0, 10);
  }
  if (typeof value === "number") {
    const decimals = /^0\.(0+)$/.exec(numberFormat ?? "")?.[1];
    return decimals ? value.toFixed(decimals.length) : String(value);
  }
  if (typeof value === "object") {
    if ("richText" in value)
      return value.richText.map((part) => part.text).join("");
    if ("text" in value) return String(value.text);
    if ("result" in value) return excelCellText(value.result, numberFormat);
  }
  return String(value);
}

const SCHEDULE_PAGE_MARGIN = 720;
const SCHEDULE_TABLE_WIDTH = 16838 - SCHEDULE_PAGE_MARGIN * 2;

function worksheetArea(worksheet: ExcelJS.Worksheet) {
  const printRange = worksheet.pageSetup.printArea?.split("&&")[0]?.replace(/\$/g, "");
  const printCells = /^[A-Z]{1,3}\d+:[A-Z]{1,3}\d+$/i.test(printRange ?? "")
    ? printRange!.split(":").map((address) => worksheet.getCell(address).fullAddress)
    : [];
  const [printStart, printEnd] = printCells;
  const merges = new Map(worksheet.model.merges.map((range) => {
    const [start, end] = range.split(":");
    return [start, worksheet.getCell(end!).fullAddress] as const;
  }));
  let firstRow = Infinity;
  let firstColumn = Infinity;
  let lastRow = 0;
  let lastColumn = 0;
  worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (row.hidden || rowNumber < (printStart?.row ?? 1) ||
        rowNumber > (printEnd?.row ?? Infinity)) return;
    row.eachCell({ includeEmpty: false }, (cell, columnNumber) => {
      if (
        columnNumber < (printStart?.col ?? 1) ||
        columnNumber > (printEnd?.col ?? Infinity) ||
        worksheet.getColumn(columnNumber).hidden ||
        cell.type === ExcelJS.ValueType.Merge ||
        !excelCellText(cell.value, cell.numFmt).trim()
      ) return;
      const end = merges.get(cell.address);
      firstRow = Math.min(firstRow, rowNumber);
      firstColumn = Math.min(firstColumn, columnNumber);
      lastRow = Math.max(lastRow, end?.row ?? rowNumber);
      lastColumn = Math.max(lastColumn, end?.col ?? columnNumber);
    });
  });
  if (!lastRow) return null;
  lastRow = Math.min(lastRow, printEnd?.row ?? Infinity);
  lastColumn = Math.min(lastColumn, printEnd?.col ?? Infinity);

  const rows = Array.from({ length: lastRow - firstRow + 1 }, (_, index) => firstRow + index)
    .filter((row) => !worksheet.getRow(row).hidden);
  const columns = Array.from({ length: lastColumn - firstColumn + 1 }, (_, index) => firstColumn + index)
    .filter((column) => !worksheet.getColumn(column).hidden);
  return { worksheet, rows, columns, merges };
}

type WorksheetArea = NonNullable<ReturnType<typeof worksheetArea>>;

function worksheetTable({ worksheet, rows, columns, merges }: WorksheetArea): Table {
  const weights = columns.map((column) => Math.max(1, worksheet.getColumn(column).width ?? 12));
  const totalWeight = weights.reduce((total, width) => total + width, 0);
  const widths = weights.map((width) => Math.floor(SCHEDULE_TABLE_WIDTH * width / totalWeight));
  const visibleRows = new Set(rows);
  const visibleColumns = new Set(columns);

  return new Table({
    layout: TableLayoutType.FIXED,
    width: { size: SCHEDULE_TABLE_WIDTH, type: WidthType.DXA },
    columnWidths: widths,
    margins: { top: 30, bottom: 30, left: 50, right: 50 },
    rows: rows.map((row) => new TableRow({
      children: columns.flatMap((column, index) => {
        const cell = worksheet.getCell(row, column);
        const merged = cell.type === ExcelJS.ValueType.Merge;
        if (
          merged && visibleRows.has(cell.master.fullAddress.row) &&
          visibleColumns.has(cell.master.fullAddress.col)
        ) return [];
        const end = merges.get(cell.address);
        const rowSpan = end ? rows.filter((r) => r >= row && r <= end.row).length : 1;
        const columnSpan = end ? columns.filter((c) => c >= column && c <= end.col).length : 1;
        const rgb = cell.fill?.type === "pattern" && cell.fill.pattern === "solid"
          ? cell.fill.fgColor?.argb?.slice(-6)
          : undefined;
        const value = merged ? "" : excelCellText(cell.value, cell.numFmt);
        const width = widths.slice(index, index + columnSpan)
          .reduce((total, columnWidth) => total + columnWidth, 0);
        return [new TableCell({
          rowSpan,
          columnSpan,
          width: { size: width, type: WidthType.DXA },
          shading: rgb ? { fill: rgb } : undefined,
          children: [new Paragraph({
            alignment: cell.alignment?.horizontal === "left" || value.includes("\n")
              ? AlignmentType.LEFT : AlignmentType.CENTER,
            spacing: { after: 0, before: 0 },
            children: value.split(/\r\n?|\n/).map((text, line) => new TextRun({
              text,
              break: line > 0 ? 1 : undefined,
              bold: cell.font?.bold,
              font: "Microsoft YaHei",
              size: columns.length > 9 ? 16 : 18,
            })),
          })],
        })];
      }),
    })),
  });
}

export class ReportService {
  private exports = new Map<string, Promise<ExportResult>>();
  private exportRequests = new Map<string, string>();
  constructor(
    private readonly store: DatabaseStore,
    private readonly dashboard: DashboardService,
    private readonly members: MemberService,
    private readonly settings: SettingsService,
    private readonly templateDirectory: string,
  ) {}

  getDraft(year: number, month: number): ReportDraft {
    const defaults = {
      ...defaultReportDraft(year, month),
      outputDirectory: this.settings.getStorage().defaultOutputDirectory,
    };
    const row = this.store
      .prepare(
        "SELECT payload_json, revision FROM report_drafts WHERE year = ? AND month = ?",
      )
      .get(year, month) as
      | { payload_json: string; revision: number }
      | undefined;
    if (!row) return { ...defaults, revision: 0 };
    try {
      const draft = {
        ...defaults,
        ...(JSON.parse(row.payload_json) as ReportDraft),
      };
      return {
        ...draft,
        revision: row.revision,
        outputDirectory: draft.outputDirectory || defaults.outputDirectory,
      };
    } catch {
      return defaults;
    }
  }

  saveDraft(draft: ReportDraft): ReportDraft {
    this.validateDraft(draft);
    const current = this.getDraft(draft.year, draft.month);
    if (draft.revision !== undefined && draft.revision !== current.revision)
      throw new Error("草稿已被其他保存更新，请重新读取后合并");
    const now = new Date().toISOString();
    this.store
      .prepare(
        `
        INSERT INTO report_drafts(id, year, month, payload_json, updated_at, revision) VALUES (?, ?, ?, ?, ?, 1)
        ON CONFLICT(year, month) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at, revision = report_drafts.revision + 1
      `,
      )
      .run(randomUUID(), draft.year, draft.month, JSON.stringify(draft), now);
    return this.getDraft(draft.year, draft.month);
  }

  async preview(draft: ReportDraft): Promise<ReportPreview> {
    return (await this.preparePreview(draft)).preview;
  }

  private async preparePreview(draft: ReportDraft) {
    this.validateDraft(draft);
    const dataRevision = this.store.dataRevision();
    const snapshot = this.dashboard.snapshot({
      startDate: draft.startDate,
      endDate: draft.endDate,
      kind: "all",
    });
    const members = this.reportMembers(snapshot);
    const names = reportFileNames(draft);
    const schedule = await this.readScheduleArea(draft);
    const warnings = this.buildWarnings(snapshot, members, draft);
    if (schedule.warning) warnings.push(schedule.warning);
    const files: ReportFilePreview[] = [
      {
        key: "workReport",
        fileName: names.workReport,
        type: "docx",
        title: `${draft.month}月工作报表`,
        paragraphs: [
          `部门：${draft.department}`,
          `填表人：${draft.filler || "未填写"}`,
          `日期：${chineseDate(draft.fillDate)}`,
        ],
        tables: [
          {
            title: "部门工作情况",
            headers: ["字段", "内容"],
            rows: [
              ...draft.workItems.map((value, index) => [
                `完成的工作 ${index + 1}`,
                value,
              ]),
              ...draft.questions.map((value, index) => [
                `问题 ${index + 1}`,
                `${value}\n${draft.reflections[index]}`,
              ]),
              ...draft.plans.map((value, index) => [
                `下月计划 ${index + 1}`,
                value,
              ]),
              ["意见建议", draft.advice],
            ],
          },
        ],
        warnings: [],
      },
      {
        key: "performance",
        fileName: names.performance,
        type: "docx",
        title: `${draft.month}月份绩效考核表`,
        paragraphs: [
          `统计人：${draft.filler || "未填写"}`,
          `时间：${chineseDate(draft.fillDate)}`,
        ],
        tables: [this.performancePreview(draft, snapshot)],
        warnings: [],
      },
      {
        key: "timeRecord",
        fileName: names.timeRecord,
        type: "xlsx",
        title: `${draft.month}月工时记录表`,
        paragraphs: [],
        tables: [
          {
            title: "计薪记录",
            headers: [
              "姓名",
              "日期",
              "班次",
              "类型",
              "角色",
              "开始",
              "结束",
              "计薪工时（h）",
            ],
            rows: snapshot.records.map((record) => [
              record.actualMemberName,
              record.date,
              record.label,
              record.workType === "overtime" ? "加班" : "正式班",
              record.slotRole === "staff"
                ? "办公人员"
                : record.slotRole === "overtime"
                  ? "加班人员"
                  : "负责人",
              record.startTime,
              record.endTime,
              `${hoursLabel(record.paidMinutes)}h`,
            ]),
          },
        ],
        warnings: snapshot.metrics.manualUnjudgedCount
          ? [`有 ${snapshot.metrics.manualUnjudgedCount} 条人工补记未判定迟到`]
          : [],
      },
      {
        key: "schedule",
        fileName: names.schedule,
        type: "docx",
        title: "正式排班表",
        paragraphs: [],
        tables: schedule.area ? [this.schedulePreview(schedule.area)] : [],
        warnings: schedule.warning ? [schedule.warning] : [],
      },
      {
        key: "wageAssessment",
        fileName: names.wageAssessment,
        type: "docx",
        title: `${draft.year}年${draft.month}月工资考核表`,
        paragraphs: [
          `考核时间：${chineseDate(draft.startDate)} 至 ${chineseDate(draft.endDate)}`,
          `统计者：${draft.filler || "未填写"}`,
        ],
        tables: [
          {
            title: "工资考核",
            headers: [
              "序号",
              "工号",
              "姓名",
              "工作量",
              "所属学院",
              "职务",
              "短号",
              "备注",
            ],
            rows: members.map((member, index) => {
              return [
                index + 1,
                member.employeeNo,
                member.name,
                workloadFor(member.id, draft, snapshot),
                member.college,
                member.role,
                member.phone,
                draft.wageNotes[member.id] ?? "",
              ];
            }),
          },
        ],
        warnings: [],
      },
    ];
    const preview: ReportPreview = {
      files,
      snapshot,
      warnings,
      draftRevision: draft.revision ?? 0,
      dataRevision,
    };
    return { preview, schedule };
  }

  async export(
    draft: ReportDraft,
    expectedDataRevision?: number,
    operationId: string = randomUUID(),
  ): Promise<ExportResult> {
    const request = JSON.stringify({ draft, expectedDataRevision });
    const previous = this.store
      .prepare(
        "SELECT request_json,result_json FROM export_requests WHERE id=?",
      )
      .get(operationId) as
      | { request_json: string; result_json: string }
      | undefined;
    if (previous) {
      if (previous.request_json !== request)
        throw new Error("导出标识已被不同请求使用");
      return JSON.parse(previous.result_json);
    }
    const pending = this.exports.get(operationId);
    if (pending) {
      if (this.exportRequests.get(operationId) !== request)
        throw new Error("导出标识已被不同请求使用");
      return pending;
    }
    if (this.exports.size) throw new Error("已有导出正在进行，请等待完成");
    const work = this.exportSnapshot(
      draft,
      expectedDataRevision,
      operationId,
      request,
    );
    this.exports.set(operationId, work);
    this.exportRequests.set(operationId, request);
    try {
      return await work;
    } finally {
      this.exports.delete(operationId);
      this.exportRequests.delete(operationId);
    }
  }

  private async exportSnapshot(
    draft: ReportDraft,
    expected: number | undefined,
    id: string,
    request: string,
  ): Promise<ExportResult> {
    const directory = await mkdtemp(join(tmpdir(), "checkin-report-snapshot-"));
    let frozen: DatabaseStore | undefined;
    try {
      if (!draft.selectedFiles.length)
        throw new Error("请至少选择一个导出文件");
      if (expected !== undefined && expected !== this.store.dataRevision())
        throw new Error("考勤数据已变化，请刷新预览后导出");
      if (
        draft.revision !== undefined &&
        this.getDraft(draft.year, draft.month).revision !== draft.revision
      )
        throw new Error("草稿版本已变化，请先保存并刷新预览");
      const revision = this.store.dataRevision();
      const databasePath = join(directory, "snapshot.sqlite3");
      this.store.backupTo(databasePath);
      frozen = new DatabaseStore(databasePath);
      const templates = join(directory, "templates");
      await cp(this.templateDirectory, templates, { recursive: true });
      const sources = frozen
        .prepare(
          "SELECT id,source_path FROM schedule_imports WHERE source_type='file'",
        )
        .all() as Array<{ id: string; source_path: string }>;
      for (const source of sources) {
        const destination = join(directory, source.id + ".xlsx");
        try {
          await cp(source.source_path, destination);
          frozen
            .prepare("UPDATE schedule_imports SET source_path=? WHERE id=?")
            .run(destination, source.id);
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
        }
      }
      frozen
        .prepare("UPDATE data_version SET revision=? WHERE id=1")
        .run(revision);
      const members = new MemberService(frozen);
      const settings = new SettingsService(frozen, {
        defaultOutputDirectory: draft.outputDirectory,
        backupDirectory: directory,
      });
      const dashboard = new DashboardService(
        frozen,
        new AttendanceService(frozen, members),
        members,
      );
      const generator = new ReportService(
        frozen,
        dashboard,
        members,
        settings,
        templates,
      );
      const result = await generator.exportFrozen(structuredClone(draft));
      this.store.transaction(() => {
        for (const table of ["export_batches", "export_files"]) {
          const rows = frozen!.prepare(`SELECT * FROM ${table}`).all();
          for (const row of rows) {
            if (
              table === "export_batches"
                ? row.id !== result.batchId
                : row.batch_id !== result.batchId
            )
              continue;
            if (table === "export_batches") {
              const manifest = JSON.parse(
                String(row.template_manifest_json),
              ) as Record<string, { path: string; sha256: string }>;
              for (const [key, item] of Object.entries(manifest)) {
                const name = TEMPLATE_NAMES[key as keyof typeof TEMPLATE_NAMES];
                if (name) item.path = join(this.templateDirectory, name);
              }
              row.template_manifest_json = JSON.stringify(manifest);
            }
            const keys = Object.keys(row);
            this.store
              .prepare(
                `INSERT INTO ${table}(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`,
              )
              .run(...keys.map((key) => row[key]!));
          }
        }
        this.store
          .prepare(
            "INSERT INTO export_requests(id,request_json,result_json) VALUES(?,?,?)",
          )
          .run(id, request, JSON.stringify(result));
      });
      return result;
    } finally {
      frozen?.close();
      await rm(directory, { recursive: true, force: true });
    }
  }

  private async exportFrozen(draft: ReportDraft): Promise<ExportResult> {
    if (!draft.outputDirectory) throw new Error("请先选择输出目录");
    await access(draft.outputDirectory);
    const { preview, schedule } = await this.preparePreview(draft);
    const batchId = randomUUID();
    const batchDirectory = await this.createBatchDirectory(draft);
    const selected = new Set(draft.selectedFiles);
    const files: ExportedFile[] = [];
    const warnings = [...preview.warnings];
    const templates = await this.templateManifest();

    for (const file of preview.files.filter((item) => selected.has(item.key))) {
      const outputPath = join(batchDirectory, file.fileName);
      try {
        if (file.key === "workReport")
          await this.buildWorkReport(draft, outputPath);
        else if (file.key === "performance")
          await this.buildPerformanceReport(
            draft,
            preview.snapshot,
            outputPath,
          );
        else if (file.key === "timeRecord")
          await this.buildTimeRecord(preview.snapshot, outputPath);
        else if (file.key === "schedule") {
          if (!schedule.area) throw new Error(schedule.warning);
          await this.buildScheduleReport(schedule.area, outputPath);
        } else await this.buildWageReport(draft, preview.snapshot, outputPath);
        await this.validateGeneratedFile(outputPath, file.type);
        files.push({
          key: file.key,
          fileName: file.fileName,
          path: outputPath,
          templateSha256: templates[file.key]?.sha256 ?? null,
        });
      } catch (error) {
        warnings.push(
          `${file.fileName} 生成失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (files.length === 0)
      throw new Error(warnings.join("；") || "没有生成任何文件");

    const createdAt = new Date().toISOString();
    this.store.transaction(() => {
      this.store
        .prepare(
          `
          INSERT INTO export_batches(
            id, year, month, start_date, end_date, filler, fill_date, output_directory,
            snapshot_json, template_manifest_json, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `,
        )
        .run(
          batchId,
          draft.year,
          draft.month,
          draft.startDate,
          draft.endDate,
          draft.filler,
          draft.fillDate,
          batchDirectory,
          JSON.stringify({ draft, dashboard: preview.snapshot, warnings }),
          JSON.stringify(templates),
          createdAt,
        );
      for (const file of files) {
        this.store
          .prepare(
            `
            INSERT INTO export_files(id, batch_id, file_key, file_name, file_path, template_sha256, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `,
          )
          .run(
            randomUUID(),
            batchId,
            file.key,
            file.fileName,
            file.path,
            file.templateSha256,
            createdAt,
          );
      }
    });
    return { batchId, directory: batchDirectory, files, warnings };
  }

  private validateDraft(draft: ReportDraft): void {
    if (!Number.isInteger(draft.year) || draft.year < 2000 || draft.year > 2200)
      throw new Error("所属年份无效");
    if (!Number.isInteger(draft.month) || draft.month < 1 || draft.month > 12)
      throw new Error("所属月份无效");
    if (draft.startDate > draft.endDate)
      throw new Error("统计开始日期不能晚于结束日期");
    for (const score of Object.values(draft.scores)) validateScore(score);
    for (const workload of Object.values(draft.wageWorkloads)) {
      if (workload.length > 100)
        throw new Error("工资考核表工作量不能超过 100 个字符");
    }
  }

  private performancePreview(
    draft: ReportDraft,
    snapshot: DashboardSnapshot,
  ): PreviewTable {
    const penalty = this.settings.get().latePenaltyPoints;
    return {
      title: "全员绩效",
      headers: [
        "成员",
        "考勤",
        "工时",
        "自评",
        "互评",
        "负责人",
        "活动",
        "总分",
      ],
      rows: snapshot.members.map((summary) => {
        const score = scoreFor(summary.memberId, draft, summary, penalty);
        return [
          summary.memberName,
          valueOrBlank(score.attendance),
          valueOrBlank(score.hours),
          valueOrBlank(score.self),
          valueOrBlank(score.peer),
          valueOrBlank(score.supervisor),
          valueOrBlank(score.activity),
          valueOrBlank(scoreTotal(score)),
        ];
      }),
    };
  }

  private schedulePreview({ worksheet, rows, columns }: WorksheetArea): PreviewTable {
    return {
      title: "原始排班表",
      headers: [],
      rows: rows.map((row) => columns.map((column) => {
        const cell = worksheet.getCell(row, column);
        return cell.type === ExcelJS.ValueType.Merge
          ? ""
          : excelCellText(cell.value, cell.numFmt);
      })),
    };
  }

  private reportMembers(snapshot: DashboardSnapshot): Member[] {
    const memberIds = new Set(
      snapshot.members.map((summary) => summary.memberId),
    );
    return this.members.list(false).filter((member) => memberIds.has(member.id));
  }

  private buildWarnings(
    snapshot: DashboardSnapshot,
    members: Member[],
    draft: ReportDraft,
  ): string[] {
    const warnings: string[] = [];
    if (!draft.filler.trim()) warnings.push("尚未填写统计者姓名");
    if (snapshot.metrics.manualUnjudgedCount)
      warnings.push(
        `有 ${snapshot.metrics.manualUnjudgedCount} 条人工补记未判定迟到`,
      );
    const incomplete = members.filter(
      (member) => !member.college || !member.role || !member.phone,
    );
    if (incomplete.length)
      warnings.push(
        `${incomplete.length} 名成员的学院、职务或短号资料不完整，可留空导出`,
      );
    return warnings;
  }

  private async readScheduleArea(draft: ReportDraft): Promise<{
    area: WorksheetArea | null;
    warning?: string;
  }> {
    const month = `${draft.year}-${String(draft.month).padStart(2, "0")}`;
    const source = this.store
      .prepare(
        `SELECT si.source_path
         FROM schedule_imports si
         LEFT JOIN schedule_import_periods p ON p.import_id = si.id
         WHERE si.source_type = 'file'
           AND (p.id IS NOT NULL OR si.effective_date <= date(si.month || '-01', '+1 month', '-1 day'))
           AND COALESCE(p.effective_date, MAX(si.effective_date, si.month || '-01')) <= ?
           AND COALESCE(p.expiry_date, date(si.month || '-01', '+1 month', '-1 day')) >= ?
         ORDER BY (COALESCE(p.expiry_date, date(si.month || '-01', '+1 month', '-1 day')) >= ?) DESC,
           COALESCE(p.applied_at, si.imported_at) DESC, (si.month = ?) DESC, p.id DESC, si.rowid DESC LIMIT 1`,
      )
      .get(draft.endDate, draft.startDate, draft.endDate, month) as
      | { source_path: string }
      | undefined;
    if (!source) return { area: null, warning: "统计范围内没有导入正式排班 Excel" };
    try {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(source.source_path);
      const worksheet = workbook.worksheets[0];
      const area = worksheet ? worksheetArea(worksheet) : null;
      return area
        ? { area }
        : { area: null, warning: "正式排班 Excel 首个工作表没有可复制的内容" };
    } catch {
      return { area: null, warning: "正式排班 Excel 无法读取，请重新导入源文件" };
    }
  }

  private async templateManifest(): Promise<
    Record<string, { path: string; sha256: string }>
  > {
    const manifest: Record<string, { path: string; sha256: string }> = {};
    for (const [key, name] of Object.entries(TEMPLATE_NAMES)) {
      if (!name) continue;
      const path = join(this.templateDirectory, name);
      try {
        const bytes = await readFile(path);
        manifest[key] = {
          path,
          sha256: createHash("sha256").update(bytes).digest("hex"),
        };
      } catch {
        // Each selected generator reports its own missing template error.
      }
    }
    return manifest;
  }

  private async createBatchDirectory(draft: ReportDraft): Promise<string> {
    const now = new Date();
    const stamp = `${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}${String(now.getSeconds()).padStart(2, "0")}`;
    const base = `${draft.year}-${String(draft.month).padStart(2, "0")}_${draft.fillDate}_${stamp}`;
    for (let index = 1; index < 1000; index += 1) {
      const directory = join(
        draft.outputDirectory,
        index === 1 ? base : `${base}-${index}`,
      );
      try {
        await mkdir(directory);
        return directory;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code !== "EEXIST") throw error;
      }
    }
    throw new Error("无法创建唯一导出批次目录");
  }

  private async buildWorkReport(
    draft: ReportDraft,
    outputPath: string,
  ): Promise<void> {
    const template = join(this.templateDirectory, TEMPLATE_NAMES.workReport!);
    const zip = new PizZip(await readFile(template));
    const document = zip.file("word/document.xml");
    if (!document) throw new Error("工作报表模板缺少 word/document.xml");
    const replacements: Record<string, string> = {
      "[mouth]": String(draft.month),
      "[name]": draft.filler,
      "[date]": chineseDate(draft.fillDate),
      "[work1]": draft.workItems[0],
      "[work2]": draft.workItems[1],
      "[work3]": draft.workItems[2],
      "[question1]": draft.questions[0],
      "[question2]": draft.questions[1],
      "[question3]": draft.questions[2],
      "[think1]": draft.reflections[0],
      "[think2]": draft.reflections[1],
      "[think3]": draft.reflections[2],
      "[plan1]": draft.plans[0],
      "[plan2]": draft.plans[1],
      "[plan3]": draft.plans[2],
      "[advice]": draft.advice,
    };
    zip.file(
      "word/document.xml",
      replaceTokens(document.asText(), replacements),
    );
    await writeFile(
      outputPath,
      zip.generate({
        type: "nodebuffer",
        compression: "DEFLATE",
        mimeType: DOCX_MIME,
      }),
    );
  }

  private async buildPerformanceReport(
    draft: ReportDraft,
    snapshot: DashboardSnapshot,
    outputPath: string,
  ): Promise<void> {
    const template = join(this.templateDirectory, TEMPLATE_NAMES.performance!);
    const zip = new PizZip(await readFile(template));
    const document = zip.file("word/document.xml");
    if (!document) throw new Error("绩效模板缺少 word/document.xml");
    const penalty = this.settings.get().latePenaltyPoints;
    let xml = replaceRepeatedRows(
      document.asText(),
      "[int<30]",
      snapshot.members.map((summary) => {
        const score = scoreFor(summary.memberId, draft, summary, penalty);
        return [
          summary.memberName,
          valueOrBlank(score.attendance),
          valueOrBlank(score.hours),
          valueOrBlank(score.self),
          valueOrBlank(score.peer),
          valueOrBlank(score.supervisor),
          valueOrBlank(score.activity),
          valueOrBlank(scoreTotal(score)),
        ];
      }),
    );
    const membersById = new Map(
      this.reportMembers(snapshot).map((member) => [member.id, member]),
    );
    const recommendationRows = draft.recommendations.map((recommendation) => {
      const member = recommendation.memberId
        ? membersById.get(recommendation.memberId)
        : undefined;
      const summary = recommendation.memberId
        ? snapshot.members.find(
            (item) => item.memberId === recommendation.memberId,
          )
        : undefined;
      const score =
        member && summary ? scoreFor(member.id, draft, summary, penalty) : null;
      return [
        member?.name ?? "",
        member?.studentId ?? "",
        member?.grade ?? "",
        member?.major ?? "",
        member?.employeeNo ?? "",
        valueOrBlank(score ? scoreTotal(score) : null),
      ];
    });
    xml = replaceRepeatedRows(xml, "[student_id]", recommendationRows);
    const reasons = draft.recommendations.map(
      (recommendation) => recommendation.reason,
    );
    let reasonIndex = 0;
    xml = xml.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (paragraph) => {
      if (!visibleText(paragraph).includes("[reason]")) return paragraph;
      const reason = reasons[reasonIndex] ?? "";
      reasonIndex += 1;
      return replaceTokens(paragraph, { "[reason]": reason });
    });
    xml = replaceTokens(xml, {
      "[mouth]": String(draft.month),
      "[name]": draft.filler,
      "[yyyy年mm月dd日]": chineseDate(draft.fillDate),
    });
    zip.file("word/document.xml", xml);
    await writeFile(
      outputPath,
      zip.generate({
        type: "nodebuffer",
        compression: "DEFLATE",
        mimeType: DOCX_MIME,
      }),
    );
  }

  private async buildWageReport(
    draft: ReportDraft,
    snapshot: DashboardSnapshot,
    outputPath: string,
  ): Promise<void> {
    const template = join(
      this.templateDirectory,
      TEMPLATE_NAMES.wageAssessment!,
    );
    const zip = new PizZip(await readFile(template));
    const document = zip.file("word/document.xml");
    if (!document) throw new Error("工资考核模板缺少 word/document.xml");
    const members = this.reportMembers(snapshot);
    let xml = replaceRepeatedRows(
      document.asText(),
      "[time]",
      members.map((member, index) => {
        return [
          String(index + 1),
          member.employeeNo,
          member.name,
          workloadFor(member.id, draft, snapshot),
          member.college,
          member.role,
          member.phone,
          draft.wageNotes[member.id] ?? "",
          "",
        ];
      }),
    );
    xml = xml.replace(/<w:p\b[\s\S]*?<\/w:p>/g, (paragraph) => {
      const text = visibleText(paragraph).trim();
      if (text === "备注：加班情况" || text === "[name]:[hours]") return "";
      return text === "第1页（共1页）"
        ? replaceTextNodes(paragraph, () => "第1页")
        : paragraph;
    });
    xml = replaceTokens(xml, {
      "[year]": String(draft.year),
      "[mm]": String(draft.month),
      "[mouth]": String(draft.month),
      "[begin:yyyy 年 mm 月 dd 日]": chineseDate(draft.startDate, true),
      "[end:yyyy 年 mm 月 dd 日]": chineseDate(draft.endDate, true),
      "[mm月dd日]": `${Number(draft.fillDate.slice(5, 7))}月${Number(draft.fillDate.slice(8, 10))}日`,
      "[name]": draft.filler,
    });
    zip.file("word/document.xml", xml);
    await writeFile(
      outputPath,
      zip.generate({
        type: "nodebuffer",
        compression: "DEFLATE",
        mimeType: DOCX_MIME,
      }),
    );
  }

  private async buildTimeRecord(
    snapshot: DashboardSnapshot,
    outputPath: string,
  ): Promise<void> {
    const template = join(this.templateDirectory, TEMPLATE_NAMES.timeRecord!);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.readFile(template);
    workbook.creator = "网络服务小组签到与月报";
    const summary = workbook.worksheets[0];
    if (!summary) throw new Error("工时记录模板没有工作表");
    summary.name = "工时记录";
    for (const extra of workbook.worksheets.slice(1))
      workbook.removeWorksheet(extra.id);
    const records = [...snapshot.records].sort(
      (a, b) =>
        a.actualMemberName.localeCompare(b.actualMemberName, "zh-CN") ||
        a.date.localeCompare(b.date) ||
        a.startTime.localeCompare(b.startTime),
    );
    const members = this.reportMembers(snapshot);
    const blockCount = 15;
    const dataRows = 37;
    for (let memberIndex = 0; memberIndex < blockCount; memberIndex += 1) {
      const member = members[memberIndex];
      const startColumn = 1 + memberIndex * 9;
      const memberRecords = member
        ? records.filter((record) => record.actualMemberId === member.id)
        : [];
      const totalMinutes = memberRecords.reduce(
        (total, record) => total + record.paidMinutes,
        0,
      );
      summary.getCell(1, startColumn).value = member
        ? `员工姓名：${member.name}  工时：${hoursLabel(totalMinutes)}h`
        : "";
      const headers = [
        "日期",
        "计划开始",
        "计划结束",
        "工时（h）",
        "日期",
        "计划开始",
        "计划结束",
        "工时（h）",
      ];
      headers.forEach((header, offset) => {
        summary.getCell(2, startColumn + offset).value = header;
      });
      for (let rowNumber = 3; rowNumber <= dataRows + 2; rowNumber += 1) {
        for (let offset = 0; offset < 8; offset += 1)
          summary.getCell(rowNumber, startColumn + offset).value = null;
      }
      memberRecords.slice(0, dataRows * 2).forEach((record, recordIndex) => {
        const rowNumber = 3 + Math.floor(recordIndex / 2);
        const offset = recordIndex % 2 === 0 ? 0 : 4;
        const dateCell = summary.getCell(rowNumber, startColumn + offset);
        dateCell.value = new Date(`${record.date}T00:00:00Z`);
        dateCell.style = { ...dateCell.style, numFmt: "m/d" };
        const startCell = summary.getCell(rowNumber, startColumn + offset + 1);
        startCell.value = parseTimeToMinutes(record.startTime) / 1440;
        startCell.style = { ...startCell.style, numFmt: "h:mm" };
        const endCell = summary.getCell(rowNumber, startColumn + offset + 2);
        endCell.value = parseTimeToMinutes(record.endTime) / 1440;
        endCell.style = { ...endCell.style, numFmt: "h:mm" };
        const hoursCell = summary.getCell(rowNumber, startColumn + offset + 3);
        hoursCell.value = record.paidMinutes / 60;
        hoursCell.style = { ...hoursCell.style, numFmt: '0.##"h"' };
      });
    }
    summary.views = [{ state: "frozen", ySplit: 2 }];

    const details = workbook.addWorksheet("签到明细", {
      views: [{ state: "frozen", ySplit: 1 }],
    });
    details.addRow([
      "班次日期",
      "班次",
      "工时类型",
      "人员角色",
      "计划开始",
      "计划结束",
      "原排班人",
      "实际人员",
      "真实打卡时间",
      "迟到状态",
      "来源",
      "计薪工时（h）",
    ]);
    for (const record of records) {
      const punch = record.punchTime ? new Date(record.punchTime) : null;
      details.addRow([
        new Date(`${record.date}T00:00:00Z`),
        record.label,
        record.workType === "overtime" ? "加班" : "正式班",
        record.slotRole === "staff"
          ? "办公人员"
          : record.slotRole === "overtime"
            ? "加班人员"
            : "负责人",
        parseTimeToMinutes(record.startTime) / 1440,
        parseTimeToMinutes(record.endTime) / 1440,
        record.scheduledMemberName ?? "空位",
        record.actualMemberName,
        // Excel serial dates have no time zone. Store the local clock time.
        punch ? new Date(punch.getTime() - punch.getTimezoneOffset() * 60_000) : "",
        record.workType === "overtime"
          ? "不参与迟到"
          : record.lateStatus === "late"
            ? "迟到"
            : record.lateStatus === "manual_unjudged"
              ? "人工补记/未判定"
              : "正常",
        record.source === "manual" ? "人工补记" : "普通签到",
        record.paidMinutes / 60,
      ]);
    }
    details.eachRow((row) => {
      row.font = { ...row.font, name: "Microsoft YaHei", size: 10 };
      row.alignment = { vertical: "middle", wrapText: true };
    });
    details.getRow(1).font = {
      name: "Microsoft YaHei",
      bold: true,
      color: { argb: "FFFFFFFF" },
    };
    details.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF1A73E8" },
    };
    details.columns.forEach((column, index) => {
      column.width =
        [14, 18, 12, 14, 12, 12, 16, 16, 20, 18, 14, 14][index] ?? 14;
    });
    details.getColumn(12).numFmt = '0.##"h"';
    details.pageSetup = {
      orientation: "landscape",
      fitToPage: true,
      fitToWidth: 1,
      fitToHeight: 0,
    };
    details.pageSetup.printArea = `A1:L${details.rowCount}`;
    details.getColumn(1).numFmt = "yyyy-mm-dd";
    details.getColumn(5).numFmt = "h:mm";
    details.getColumn(6).numFmt = "h:mm";
    details.getColumn(9).numFmt = "yyyy-mm-dd hh:mm";
    await workbook.xlsx.writeFile(outputPath);
  }

  private async buildScheduleReport(
    area: WorksheetArea,
    outputPath: string,
  ): Promise<void> {
    const document = new Document({
      sections: [
        {
          properties: {
            page: {
              size: { width: 11906, height: 16838, orientation: PageOrientation.LANDSCAPE },
              margin: {
                top: SCHEDULE_PAGE_MARGIN,
                bottom: SCHEDULE_PAGE_MARGIN,
                left: SCHEDULE_PAGE_MARGIN,
                right: SCHEDULE_PAGE_MARGIN,
              },
            },
          },
          children: [worksheetTable(area)],
        },
      ],
    });
    await writeFile(outputPath, await Packer.toBuffer(document));
  }

  private async validateGeneratedFile(
    path: string,
    type: "docx" | "xlsx",
  ): Promise<void> {
    const info = await stat(path);
    if (info.size < 1_000) throw new Error("生成文件过小或为空");
    if (type === "xlsx") {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(path);
      if (workbook.worksheets.length < 2)
        throw new Error("工时表缺少签到明细工作表");
      return;
    }
    const zip = new PizZip(await readFile(path));
    const document = zip.file("word/document.xml");
    if (!document) throw new Error("DOCX 结构无效");
    const text = visibleText(document.asText());
    if (
      /\[(?:mouth|name|date|work\d|question\d|think\d|plan\d|advice|int<|sum|student_id|grade|major|reason|time|college name|phone_number|year|mm|begin:|end:|hours)/i.test(
        text,
      )
    ) {
      throw new Error("生成文件仍包含未替换占位符");
    }
  }
}
