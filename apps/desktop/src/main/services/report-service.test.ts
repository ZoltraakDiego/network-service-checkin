import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import ExcelJS from "exceljs";
import PizZip from "pizzip";
import { afterEach, describe, expect, it } from "vitest";
import { defaultReportDraft } from "../../domain/report";
import type { ReportDraft } from "../../shared/contracts";
import { DatabaseStore } from "../database";
import { AttendanceService } from "./attendance-service";
import { AdjustmentService } from "./adjustment-service";
import { DashboardService } from "./dashboard-service";
import { MemberService } from "./member-service";
import { ReportService } from "./report-service";
import { SettingsService } from "./settings-service";
import { addScheduleImport, addShift } from "./test-helpers.test-util";

const temporaryDirectories: string[] = [];
afterEach(async () => Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))));

describe("ReportService", () => {
  it("从同一工时快照生成五类可打开文件且不残留占位符", async () => {
    const directory = await mkdtemp(join(tmpdir(), "checkin-report-"));
    temporaryDirectories.push(directory);
    const store = new DatabaseStore(":memory:");
    try {
      const members = new MemberService(store);
      const settings = new SettingsService(store);
      const attendance = new AttendanceService(store, members);
      const adjustments = new AdjustmentService(store, members, attendance);
      const dashboard = new DashboardService(store, attendance, members);
      const importId = addScheduleImport(store);
      const scheduleSource = join(directory, "客户正式排班.xlsx");
      const scheduleWorkbook = new ExcelJS.Workbook();
      const scheduleWorksheet = scheduleWorkbook.addWorksheet("原始排班表");
      scheduleWorksheet.getCell("B3").value = "正式排班有效区";
      scheduleWorksheet.mergeCells("B3:C3");
      scheduleWorksheet.getCell("B4").value = "星期";
      scheduleWorksheet.getCell("C4").value = "负责人";
      scheduleWorksheet.getCell("B5").value = "周一";
      scheduleWorksheet.getCell("C5").value = "甲";
      scheduleWorksheet.getCell("C6").value = "乙";
      scheduleWorksheet.mergeCells("B5:B6");
      scheduleWorksheet.getCell("B7").value = "隐藏校对项";
      scheduleWorksheet.getRow(7).hidden = true;
      scheduleWorksheet.getCell("B9").value = "打印区域以外的逐人明细";
      scheduleWorksheet.pageSetup.printArea = "B3:C7";
      scheduleWorkbook.addWorksheet("逐人明细").addRow(["额外工作表"]);
      await scheduleWorkbook.xlsx.writeFile(scheduleSource);
      store.prepare("UPDATE schedule_imports SET source_path = ?, source_name = ? WHERE id = ?").run(scheduleSource, "客户正式排班.xlsx", importId);
      const oldScheduleSource = join(directory, "上月正式排班.xlsx");
      const oldSchedule = new ExcelJS.Workbook();
      oldSchedule.addWorksheet("上月").addRow(["上月排班有效区"]);
      await oldSchedule.xlsx.writeFile(oldScheduleSource);
      const oldImportId = addScheduleImport(store, "2026-08");
      store.prepare("UPDATE schedule_imports SET source_path = ? WHERE id = ?").run(oldScheduleSource, oldImportId);
      const desk = addShift(store, members, { importId, date: "2026-09-07", kind: "desk", startTime: "16:15", endTime: "17:30", paidMinutes: 75, people: ["甲"] });
      const maintenance = addShift(store, members, { importId, date: "2026-09-07", kind: "maintenance", startTime: "17:00", endTime: "19:00", paidMinutes: 120, people: ["甲", "乙", null] });
      const weekend = addShift(store, members, { importId, date: "2026-09-06", kind: "weekend", startTime: "08:00", endTime: "12:00", paidMinutes: 240, people: ["甲"] });
      attendance.checkIn(weekend.shiftId, [{ slotId: weekend.slotIds[0]!, memberId: weekend.memberIds.甲! }], "2026-09-06T09:00:00+08:00");
      attendance.checkIn(desk.shiftId, [{ slotId: desk.slotIds[0]!, memberId: desk.memberIds.甲! }], "2026-09-07T17:10:00+08:00");
      attendance.checkIn(maintenance.shiftId, [
        { slotId: maintenance.slotIds[0]!, memberId: maintenance.memberIds.甲! },
        { slotId: maintenance.slotIds[1]!, memberId: maintenance.memberIds.乙! },
      ], "2026-09-07T17:10:00+08:00");
      const overtime = adjustments.createOvertime({ memberId: desk.memberIds.甲!, date: "2026-09-07", startTime: "20:00", endTime: "22:00", note: "晚间维护" });
      attendance.addManual({ slotId: overtime.slotId, memberId: desk.memberIds.甲!, historicalPunchTime: "2026-09-07T20:00:00+08:00" });
      members.save({ id: desk.memberIds.甲!, name: "甲", employeeNo: "00123" });
      members.save({ id: maintenance.memberIds.乙!, name: "乙", employeeNo: "00456" });
      members.setActive(maintenance.memberIds.乙!, false);
      members.save({ name: "当期没有工时的停用成员", active: false });
      const service = new ReportService(store, dashboard, members, settings, resolve("resources/templates"));
      const draft: ReportDraft = {
        ...defaultReportDraft(2026, 9),
        filler: "张三",
        outputDirectory: directory,
        workItems: ["完成网络巡检\n复核日志", "处理报修", "整理设备"],
        questions: ["问题一", "问题二", "问题三"] as [string, string, string],
        reflections: ["对策一", "对策二", "对策三"] as [string, string, string],
        plans: ["计划一", "计划二", "计划三"] as [string, string, string],
        advice: "无",
        recommendations: [
          { memberId: desk.memberIds.甲!, reason: "第一组推荐理由" },
          { memberId: maintenance.memberIds.乙!, reason: "第二组推荐理由" },
        ],
        wageWorkloads: { [desk.memberIds.甲!]: "4h" },
      };
      const result = await service.export(draft);
      expect(result.files).toHaveLength(5);
      expect(result.warnings.filter((warning) => warning.includes("生成失败"))).toEqual([]);

      const workbookFile = result.files.find((file) => file.key === "timeRecord")!;
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.readFile(workbookFile.path);
      expect(workbook.worksheets.map((sheet) => sheet.name)).toEqual(["工时记录", "签到明细"]);
      expect(workbook.getWorksheet("签到明细")?.rowCount).toBe(6);
      expect(workbook.getWorksheet("工时记录")?.getCell("D2").value).toBe("工时（h）");
      const memberTitles = Array.from({ length: 15 }, (_, index) => String(workbook.getWorksheet("工时记录")?.getCell(1, 1 + index * 9).value ?? ""));
      expect(memberTitles.some((title) => title.includes("甲") && title.includes("工时：9.25h"))).toBe(true);
      expect(memberTitles.some((title) => title.includes("乙") && title.includes("工时：2h"))).toBe(true);
      const firstColumn = 1 + memberTitles.findIndex((title) => title.includes("甲")) * 9;
      const firstSheet = workbook.getWorksheet("工时记录")!;
      expect(firstSheet.getCell(3, firstColumn).value).toEqual(new Date("2026-09-06T00:00:00Z"));
      expect(firstSheet.getCell(3, firstColumn).numFmt).toBe("m/d");
      expect(firstSheet.getCell(3, firstColumn + 1).value).toBeInstanceOf(Date);
      expect(firstSheet.getCell(3, firstColumn + 1).numFmt).toBe("h:mm");
      expect(workbook.getWorksheet("签到明细")?.getCell("L1").value).toBe("计薪工时（h）");
      const detailRows = workbook.getWorksheet("签到明细")!.getRows(2, 5) ?? [];
      const overtimeRow = detailRows.find((row) => row.getCell(3).value === "加班");
      expect(overtimeRow?.getCell(4).value).toBe("加班人员");
      expect(overtimeRow?.getCell(12).value).toBe(2);
      expect(overtimeRow?.getCell(12).numFmt).toBe('0.##"h"');

      for (const file of result.files.filter((item) => item.fileName.endsWith(".docx"))) {
        const zip = new PizZip(await readFile(file.path));
        const xml = zip.file("word/document.xml")?.asText() ?? "";
        expect(xml).not.toMatch(/\[(?:mouth|name|date|work\d|question\d|think\d|plan\d|advice|int<|student_id|reason|time|year|mm|hours)/i);
      }
      const scheduleFile = result.files.find((file) => file.key === "schedule")!;
      const scheduleXml = new PizZip(await readFile(scheduleFile.path)).file("word/document.xml")?.asText() ?? "";
      expect(scheduleXml.match(/<w:tbl\b/g)).toHaveLength(1);
      expect(scheduleXml).toContain('w:orient="landscape"');
      expect(scheduleXml).toContain('<w:gridSpan w:val="2"');
      expect(scheduleXml).toContain('<w:vMerge w:val="restart"');
      expect(scheduleXml).toContain("正式排班有效区");
      expect(scheduleXml).toContain("周一");
      expect(scheduleXml).not.toMatch(/2026-\d{2}-\d{2}|值班日期/);
      for (const extra of ["原始排班表", "上月排班有效区", "隐藏校对项", "打印区域以外的逐人明细", "额外工作表", "加班"])
        expect(scheduleXml).not.toContain(extra);
      const workFile = result.files.find((file) => file.key === "workReport")!;
      const workXml = new PizZip(await readFile(workFile.path)).file("word/document.xml")?.asText() ?? "";
      expect(workXml).toMatch(/完成网络巡检[\s\S]*?<w:br\/>[\s\S]*?复核日志/);
      const performanceFile = result.files.find((file) => file.key === "performance")!;
      const performanceXml = new PizZip(await readFile(performanceFile.path)).file("word/document.xml")?.asText() ?? "";
      const performanceText = [...performanceXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((match) => match[1]).join("");
      expect(performanceText).toMatch(/00123\d*推荐原因第一组推荐理由姓名学号年级专业工号绩效总分[\s\S]*00456\d*推荐原因第二组推荐理由/);
      const wageFile = result.files.find((file) => file.key === "wageAssessment")!;
      const wageXml = new PizZip(await readFile(wageFile.path)).file("word/document.xml")?.asText() ?? "";
      const wageText = [...wageXml.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/g)].map((match) => match[1]).join("");
      expect(wageText).toContain("4h");
      expect(wageText).toContain("乙");
      expect(wageText).not.toContain("备注：加班情况");
      expect(wageText).toContain("2026 年 8 月 26 日");
      expect(wageText).toContain("第1页");
      expect(wageText).not.toContain("共1页");

      const systemDefaultPreview = await service.preview({ ...draft, wageWorkloads: {} });
      const schedulePreview = systemDefaultPreview.files.find((file) => file.key === "schedule")!;
      expect(schedulePreview.tables[0]).toMatchObject({
        headers: [],
        rows: [["正式排班有效区", ""], ["星期", "负责人"], ["周一", "甲"], ["", "乙"]],
      });
      const wageRows = systemDefaultPreview.files.find((file) => file.key === "wageAssessment")?.tables[0]?.rows ?? [];
      expect(wageRows.some((row) => row.includes("甲") && row.includes("9.25h"))).toBe(true);
      expect(wageRows.some((row) => row.includes("乙") && row.includes("2h"))).toBe(true);
      expect(systemDefaultPreview.snapshot.members.map((member) => member.memberName)).toEqual(["甲", "乙"]);

      const snapshot = JSON.parse(
        (store.prepare("SELECT snapshot_json FROM export_batches WHERE id = ?").get(result.batchId) as { snapshot_json: string }).snapshot_json,
      ) as { dashboard: { metrics: { paidMinutes: number } } };
      expect(snapshot.dashboard.metrics.paidMinutes).toBe(675);

      await rm(scheduleSource);
      const missingSource = await service.export({ ...draft, selectedFiles: ["schedule", "workReport"] });
      expect(missingSource.files.map((file) => file.key)).toEqual(["workReport"]);
      expect(missingSource.warnings).toContain("正式排班 Excel 无法读取，请重新导入源文件");
    } finally {
      store.close();
    }
  }, 20_000);

  it("文件名重名时创建新批次目录而不覆盖", async () => {
    const directory = await mkdtemp(join(tmpdir(), "checkin-report-"));
    temporaryDirectories.push(directory);
    const store = new DatabaseStore(":memory:");
    try {
      const members = new MemberService(store);
      const settings = new SettingsService(store);
      const attendance = new AttendanceService(store, members);
      const dashboard = new DashboardService(store, attendance, members);
      const service = new ReportService(store, dashboard, members, settings, resolve("resources/templates"));
      const draft = { ...defaultReportDraft(2026, 9), filler: "张三", outputDirectory: directory, selectedFiles: ["workReport"] as const };
      const first = await service.export({ ...draft, selectedFiles: [...draft.selectedFiles] });
      const second = await service.export({ ...draft, selectedFiles: [...draft.selectedFiles] });
      expect(second.directory).not.toBe(first.directory);
    } finally {
      store.close();
    }
  });

  it("未签到的未来加班不计入工时表与工资考核，补记后计入", async () => {
    const store = new DatabaseStore(":memory:");
    try {
      const members = new MemberService(store);
      const settings = new SettingsService(store);
      const attendance = new AttendanceService(store, members);
      const adjustments = new AdjustmentService(store, members, attendance);
      const dashboard = new DashboardService(store, attendance, members);
      const importId = addScheduleImport(store);
      const desk = addShift(store, members, { importId, date: "2026-09-07", kind: "desk", startTime: "08:00", endTime: "10:00", paidMinutes: 120, people: ["甲"] });
      attendance.checkIn(desk.shiftId, [{ slotId: desk.slotIds[0]!, memberId: desk.memberIds.甲! }], "2026-09-07T08:30:00+08:00");
      const booked = adjustments.createOvertime({ memberId: desk.memberIds.甲!, date: "2026-09-20", startTime: "18:00", endTime: "20:00", note: "预约加班" });
      const service = new ReportService(store, dashboard, members, settings, resolve("resources/templates"));
      const draft = { ...defaultReportDraft(2026, 9), filler: "张三" };

      // 仍未签到时：工时表只剩正式班，工资考核工作量不含加班（120min = 2h）
      let preview = await service.preview(draft);
      const timeRecordRows = preview.files.find((file) => file.key === "timeRecord")?.tables[0]?.rows ?? [];
      expect(timeRecordRows.some((row) => row[3] === "加班")).toBe(false);
      const wageRows = preview.files.find((file) => file.key === "wageAssessment")?.tables[0]?.rows ?? [];
      expect(wageRows.find((row) => row.includes("甲"))?.[3]).toBe("2h");

      // 人工补记后：工时表与工资考核均计入（120+120min = 4h）
      attendance.addManual({ slotId: booked.slotId, memberId: desk.memberIds.甲!, historicalPunchTime: "2026-09-20T18:00:00+08:00" });
      preview = await service.preview(draft);
      const timeRecordRows2 = preview.files.find((file) => file.key === "timeRecord")?.tables[0]?.rows ?? [];
      expect(timeRecordRows2.some((row) => row[3] === "加班")).toBe(true);
      const wageRows2 = preview.files.find((file) => file.key === "wageAssessment")?.tables[0]?.rows ?? [];
      expect(wageRows2.find((row) => row.includes("甲"))?.[3]).toBe("4h");
    } finally {
      store.close();
    }
  });
});
