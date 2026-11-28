import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  AttendanceAction,
  AttendanceRecordView,
  BootstrapData,
  Member,
  OccurrenceView,
  ShiftSlotView,
  ShiftView,
} from "../../shared/contracts";
import {
  formatLocalDate,
  formatLocalTime,
  hoursLabel,
} from "../../domain/time";
import {
  AppButton,
  AppDialog,
  AppInput,
  MemberCombobox,
  ActionMenu,
  useFeedback,
} from "../ui";
import { EmptyState } from "../components";
import { useCommand } from "../data/commands";
import { errorMessage } from "../App";
import { ManualEntry, RecordDetail } from "./RecordsPage";
import { MaterialIcon } from "../material-icons";
import { FlipClock } from "../components/FlipClock";
import {
  ATTENDANCE_STATE_LABEL,
  ATTENDANCE_STATE_MARK,
  attendanceShiftPhase,
  attendancePersonLabel,
  attendanceSlotVisualState,
  selectAttendanceAgendaTarget,
} from "../../domain/attendance-visual";

function phaseFor(shift: ShiftView, now: Date) {
  return attendanceShiftPhase(shift, now);
}

function countdownTo(endTime: string, now: Date): string {
  const [hour, minute] = endTime.split(":").map(Number);
  const end = new Date(now);
  end.setHours(hour!, minute!, 0, 0);
  const seconds = Math.max(0, Math.ceil((end.getTime() - now.getTime()) / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function CheckInPage({
  data,
  onChanged,
  onOpenData,
  onOpenRecords,
}: {
  data: BootstrapData;
  onChanged(): Promise<void>;
  onOpenData(): void;
  onOpenRecords(): void;
}) {
  const [now, setNow] = useState(new Date());
  const [shifts, setShifts] = useState<OccurrenceView[]>([]);
  const [records, setRecords] = useState<AttendanceRecordView[]>([]);
  const [error, setError] = useState("");
  const date = formatLocalDate(now);
  const token = useRef(0);
  const agendaElements = useRef(new Map<string, HTMLElement>());
  const locatedDate = useRef("");
  const load = useCallback(async () => {
    const request = ++token.current;
    try {
      const [rows, entries] = await Promise.all([
        window.checkinApi.listOccurrences({ startDate: date, endDate: date }),
        window.checkinApi.listRecords({
          startDate: date,
          endDate: date,
          includeRevoked: true,
        }),
      ]);
      if (request === token.current) {
        setShifts(rows);
        setRecords(entries);
        setError("");
      }
    } catch (e) {
      if (request === token.current) setError(errorMessage(e));
      throw e;
    }
  }, [date]);
  useEffect(() => {
    void load().catch(() => undefined);
    return () => {
      token.current++;
    };
  }, [load, data]);
  useEffect(() => {
    let timer: number;
    const tick = () => {
      const current = new Date();
      setNow(current);
      timer = window.setTimeout(tick, 1_000 - current.getMilliseconds());
    };
    tick();
    return () => window.clearTimeout(timer);
  }, []);
  useEffect(() => {
    if (!shifts.length || locatedDate.current === date) return;
    const target = selectAttendanceAgendaTarget(shifts, now);
    if (!target) return;
    locatedDate.current = date;
    const frame = window.requestAnimationFrame(() =>
      agendaElements.current
        .get(target.id)
        ?.scrollIntoView({ block: "center", behavior: "auto" }),
    );
    return () => window.cancelAnimationFrame(frame);
  }, [date, shifts]);
  const refresh = useCallback(async () => {
    await Promise.all([load(), onChanged()]);
  }, [load, onChanged]);
  const completed = records.filter((r) => r.status === "active").length;
  return (
    <div className="page-stack checkin-page">
      <div className="page-header">
        <div>
          <div className="eyebrow">
            {now.toLocaleDateString("zh-CN", {
              month: "long",
              day: "numeric",
              weekday: "long",
            })}
          </div>
          <h1>今日签到</h1>
          <p>
            {shifts.length} 个班次 · 已签到 {completed} 人次
          </p>
        </div>
        <FlipClock time={`${formatLocalTime(now)}:${String(now.getSeconds()).padStart(2, "0")}`} />
        <AppButton className="checkin-records" variant="quiet" onClick={onOpenRecords}>
          今日记录 →
        </AppButton>
      </div>
      {error && (
        <div className="inline-error" role="alert">
          {error}
          <AppButton onClick={() => load().catch(() => undefined)}>
            重新加载
          </AppButton>
        </div>
      )}
      {shifts.length ? (
        <section className="day-agenda">
          {shifts.map((shift) => (
            <ShiftAgenda
              key={shift.id}
              shift={shift}
              members={data.members}
              records={records.filter((r) => r.shiftId === shift.id)}
              now={now}
              refresh={refresh}
              elementRef={(element) => {
                if (element) agendaElements.current.set(shift.id, element);
                else agendaElements.current.delete(shift.id);
              }}
            />
          ))}
        </section>
      ) : (
        <EmptyState
          title="今天没有排班"
          description="导入正式排班后，这里会显示当天班次；也可在日历中添加单次安排。"
          action={
            <AppButton variant="primary" onClick={onOpenData}>
              导入排班
            </AppButton>
          }
        />
      )}
    </div>
  );
}
function slotAssignment(slot: ShiftSlotView) {
  const memberId = slot.leave?.replacementMemberId ?? slot.scheduledMemberId ?? "";
  return { memberId, baseline: `${memberId}:${slot.leave?.id ?? ""}` };
}
type AttendanceInput<T = AttendanceAction> = T extends AttendanceAction
  ? Omit<T, "operationId" | "shiftId" | "expectedRevision">
  : never;
type AttendanceEditor =
  | { kind: "person"; slotId: string; memberId: string }
  | { kind: "leave"; slotId: string; replacementMemberId: string; reason: string };

function ShiftAgenda({
  shift,
  members,
  records,
  now,
  refresh,
  elementRef,
}: {
  shift: OccurrenceView;
  members: Member[];
  records: AttendanceRecordView[];
  now: Date;
  refresh(): Promise<void>;
  elementRef(element: HTMLElement | null): void;
}) {
  const phase = phaseFor(shift, now);
  const [open, setOpen] = useState(phase === "current");
  const [assignments, setAssignments] = useState<
    Record<string, ReturnType<typeof slotAssignment>>
  >({});
  const [batchSelection, setBatchSelection] = useState<Set<string> | null>(null);
  const [adding, setAdding] = useState(false);
  const [staff, setStaff] = useState("");
  const [editor, setEditor] = useState<AttendanceEditor | null>(null);
  const editorSlotId = editor?.slotId;
  const editorKind = editor?.kind;
  const editorPanel = useRef<HTMLDivElement>(null);
  const editorTrigger = useRef<HTMLElement | null>(null);
  const [detail, setDetail] = useState<AttendanceRecordView | null>(null);
  const [history, setHistory] = useState(false);
  const [manual, setManual] = useState(false);
  const { confirm } = useFeedback();
  const command = useCommand(refresh);
  useEffect(() => {
    if (phase === "current") setOpen(true);
    else setBatchSelection(null);
  }, [phase]);
  useEffect(() => {
    if (editorSlotId && editorKind) {
      const field = editorKind === "leave" ? 'input[aria-label="请假原因"]' : 'input[role="combobox"]';
      editorPanel.current?.querySelector<HTMLElement>(field)?.focus();
    }
  }, [editorSlotId, editorKind]);
  useEffect(() => {
    setAssignments((old) =>
      Object.fromEntries(
        shift.slots
          .filter(
            (s) =>
              !s.attendanceId && !(s.leave && !s.leave.replacementMemberId),
          )
          .map((s) => {
            const assignment = slotAssignment(s);
            return [
              s.id,
              old[s.id]?.baseline === assignment.baseline ? old[s.id]! : assignment,
            ];
          }),
      ),
    );
  }, [shift.revision]);
  const activeMemberIds = useMemo(
    () => new Set(members.map((member) => member.id)),
    [members],
  );
  const signedMemberIds = new Set(
    shift.slots.flatMap((slot) =>
      slot.attendanceId && slot.actualMemberId ? [slot.actualMemberId] : [],
    ),
  );
  const signable = shift.slots.flatMap((slot) => {
    const memberId = (assignments[slot.id] ?? slotAssignment(slot)).memberId;
    return !slot.attendanceId &&
      (!slot.leave || slot.leave.replacementMemberId === memberId) &&
      activeMemberIds.has(memberId) && !signedMemberIds.has(memberId)
      ? [{ slotId: slot.id, memberId }]
      : [];
  });
  const selected = signable.filter(({ slotId }) => batchSelection?.has(slotId));
  const signableSlotIds = new Set(signable.map(({ slotId }) => slotId));
  const showBatch = phase === "current" && batchSelection !== null;
  const signed = shift.slots.filter((s) => s.attendanceId).length;
  const exempt = shift.slots.filter(
    (s) => s.leave && !s.leave.replacementMemberId && !s.attendanceId,
  ).length;
  const occupied = shift.slots
    .flatMap((s) => [
      s.scheduledMemberId,
      s.leave?.replacementMemberId,
      s.actualMemberId,
    ])
    .filter((x): x is string => Boolean(x));
  async function action(input: AttendanceInput, label: string) {
    return command.run(
      () =>
        window.checkinApi.attendanceAction({
          ...input,
          operationId: crypto.randomUUID(),
          shiftId: shift.id,
          expectedRevision: shift.revision,
        }),
      label,
    );
  }
  function openEditor(next: AttendanceEditor) {
    command.setError("");
    editorTrigger.current = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    setAdding(false);
    setEditor(next);
  }
  function closeEditor() {
    const trigger = editorTrigger.current;
    setEditor(null);
    command.setError("");
    if (trigger) requestAnimationFrame(() => trigger.focus({ preventScroll: true }));
  }
  async function savePersonChange(slot: ShiftSlotView, memberId: string) {
    if (slot.attendanceId) {
      const result = await action(
        {
          type: "correct",
          recordId: slot.attendanceId,
          memberId,
        },
        "实际人员已更正",
      );
      if (!result) return;
    } else {
      setAssignments((previous) => ({
        ...previous,
        [slot.id]: {
          ...slotAssignment(slot),
          memberId,
        },
      }));
    }
    closeEditor();
  }
  async function saveLeave(slot: ShiftSlotView, edit: Extract<AttendanceEditor, { kind: "leave" }>) {
    const fields = { replacementMemberId: edit.replacementMemberId || null, reason: edit.reason };
    const result = await action(
      slot.leave
        ? { type: "updateLeave", leaveId: slot.leave.id, ...fields }
        : { type: "createLeave", slotId: slot.id, ...fields },
      slot.leave ? "请假已更新" : "请假已登记",
    );
    if (result) closeEditor();
  }
  async function cancelLeave(leaveId: string) {
    if (await action({ type: "cancelLeave", leaveId }, "请假已撤销")) {
      closeEditor();
    }
  }
  async function remove(slot: ShiftSlotView) {
    if (slot.attendanceId) {
      if (
        !(await confirm({
          title: "撤销签到并移除临时席位？",
          message: "两项操作会一起保存。可以从最近操作恢复原席位及签到。",
          confirmLabel: "撤销并移除",
        }))
      )
        return;
      await action(
        {
          type: "revokeAndRemove",
          slotId: slot.id,
          recordId: slot.attendanceId,
        },
        "已撤销签到并移除席位",
      );
    } else
      await action({ type: "removeStaff", slotId: slot.id }, "临时席位已移除");
  }
  return (
    <section className={`agenda-row ${phase}`} ref={elementRef}>
      <div className="agenda-time">
        <strong>{shift.startTime}</strong>
        <span>{shift.endTime}</span>
        <small>{hoursLabel(shift.paidMinutes)}h</small>
      </div>
      <div className="agenda-content">
        <div className="agenda-heading">
          <AppButton
            variant="quiet"
            className="agenda-toggle"
            aria-expanded={open}
            aria-controls={`agenda-people-${shift.id}`}
            onClick={() => {
              if (open) {
                setBatchSelection(null);
                setEditor(null);
                setAdding(false);
                command.setError("");
              }
              setOpen(!open);
            }}
          >
            <MaterialIcon name="chevron" className="agenda-chevron" />
            <h2>{shift.workType === "overtime" ? "加班" : shift.label}</h2>
            <span className={`state-label ${phase}`}>
              {signed + exempt === shift.slots.length
                ? "已处理"
                : phase === "current"
                  ? "进行中"
                  : phase === "upcoming"
                    ? "未开始"
                    : "已结束"}
            </span>
          </AppButton>
          <div className="agenda-meta">
            <span>
              {signed} 已签到{exempt > 0 ? ` · ${exempt} 请假` : ""} /{" "}
              {shift.slots.length} 人
            </span>
            {phase === "current" && (
              <span className="shift-countdown" aria-label="距离当前班结束">
                <strong>{countdownTo(shift.endTime, now)}</strong>
                <span>距离结束</span>
              </span>
            )}
          </div>
        </div>
        <div className="agenda-fold" data-expanded={!open}>
          <div className="agenda-fold-content" inert={open} aria-hidden={open}>
          <div className="agenda-summary">
            <div className="collapsed-attendance" aria-label="折叠签到状态">
              {shift.slots.map((slot) => {
                const state = attendanceSlotVisualState(shift, slot, now);
                return (
                  <span
                    className={state}
                    key={slot.id}
                    title={ATTENDANCE_STATE_LABEL[state]}
                  >
                    <b aria-hidden="true">{ATTENDANCE_STATE_MARK[state]}</b>{" "}
                    {attendancePersonLabel(slot)}
                  </span>
                );
              })}
            </div>
          </div>
          </div>
        </div>
        <div className="agenda-fold" data-expanded={open} id={`agenda-people-${shift.id}`}>
          <div className="agenda-fold-content" inert={!open} aria-hidden={!open}>
            {shift.note && <p>{shift.note}</p>}
            <div className="attendance-people">
              {shift.slots.map((slot) => {
                const activeEdit = editor?.slotId === slot.id ? editor : null;
                const editorId = `attendance-editor-${slot.id}`;
                const already = Boolean(slot.attendanceId);
                const exempt = Boolean(
                  slot.leave && !slot.leave.replacementMemberId,
                );
                const memberId = (assignments[slot.id] ?? slotAssignment(slot))
                  .memberId;
                const personName =
                  (already
                    ? slot.actualMemberName
                    : members.find((member) => member.id === memberId)?.name) ??
                  slot.leave?.replacementMemberName ??
                  slot.scheduledMemberName ??
                  "待选人员";
                const canSign = signableSlotIds.has(slot.id);
                const removable = slot.source === "manual" && slot.role === "staff";
                const canChangePerson = !slot.leave && (already || phase === "current");
                const canManageLeave = shift.workType === "regular" && Boolean(slot.scheduledMemberId);
                const signedTime = slot.punchTime
                  ? ` ${formatLocalTime(new Date(slot.punchTime))}`
                  : "";
                const status = already
                  ? `已签到${signedTime}`
                  : exempt
                    ? "请假豁免"
                    : phase === "ended"
                      ? "未到岗"
                      : phase === "upcoming"
                        ? "等待开班"
                        : memberId && !activeMemberIds.has(memberId)
                          ? "人员已停用"
                          : signedMemberIds.has(memberId)
                            ? "此人已在本班签到"
                            : "待签到";
                const statusClass = already
                  ? "success-text"
                  : phase === "ended" && !exempt
                    ? "danger-text"
                    : "muted-value";
                return (
                  <div
                    className={`attendance-person${showBatch ? " batch" : ""}`}
                    data-slot-id={slot.id}
                    data-signed={already}
                    key={slot.id}
                  >
                    {showBatch && !already && !exempt && (
                      <AppInput
                        type="checkbox"
                        aria-label={`选择 ${personName} 签到`}
                        checked={canSign && Boolean(batchSelection?.has(slot.id))}
                        disabled={!canSign || command.pending}
                        onChange={({ target: { checked } }) => {
                          setBatchSelection((previous) => {
                            if (!previous) return previous;
                            const next = new Set(previous);
                            if (checked) next.add(slot.id);
                            else next.delete(slot.id);
                            return next;
                          });
                        }}
                      />
                    )}
                    <div className="person-label">
                      <div className="person-name-line">
                        {already && (
                          <span className="signed-mark attendance-check-pop" aria-hidden="true">
                            ✓
                          </span>
                        )}
                        <strong key={personName} className="attendance-person-name">
                          {personName}
                        </strong>
                        {status && (
                          <span className={`person-status ${statusClass}`}>
                            {status}
                          </span>
                        )}
                      </div>
                      <small>
                        {slot.role === "responsible"
                          ? "负责人"
                          : slot.role === "overtime"
                            ? "加班人员"
                            : "办公人员"}
                        {slot.scheduledMemberName &&
                          slot.scheduledMemberName !== personName &&
                          ` · 原排班 ${slot.scheduledMemberName}`}
                        {slot.leave?.replacementMemberId && " · 已安排代班"}
                      </small>
                    </div>
                    <div className="attendance-person-actions">
                      {phase === "current" && !showBatch && !already && !exempt && (
                        <AppButton
                          size="compact"
                          variant="primary"
                          className="attendance-row-action"
                          data-attendance-sign="single"
                          data-slot-id={slot.id}
                          aria-label={`签到 ${personName}`}
                          disabled={!canSign || command.pending || Boolean(activeEdit)}
                          onClick={() =>
                            action(
                              { type: "checkin", selections: [{ slotId: slot.id, memberId }] },
                              `${personName} 已签到`,
                            )
                          }
                        >
                          签到
                        </AppButton>
                      )}
                      {!showBatch && canChangePerson && (
                        <AppButton
                          size="compact"
                          className="attendance-row-action"
                          aria-expanded={activeEdit?.kind === "person"}
                          aria-controls={activeEdit?.kind === "person" ? editorId : undefined}
                          aria-label={`更改人员 ${personName}`}
                          disabled={command.pending}
                          onClick={() => {
                            if (activeEdit?.kind === "person") return closeEditor();
                            openEditor({
                              kind: "person",
                              slotId: slot.id,
                              memberId: slot.actualMemberId ?? memberId,
                            });
                          }}
                        >
                          {already ? "更正人员" : "换人"}
                        </AppButton>
                      )}
                      {!showBatch && canManageLeave && !already && (
                        <AppButton
                          size="compact"
                          variant="quiet"
                          className="attendance-row-action"
                          aria-expanded={activeEdit?.kind === "leave"}
                          aria-controls={activeEdit?.kind === "leave" ? editorId : undefined}
                          aria-label={`${slot.leave ? "管理请假" : "办理请假"} ${slot.scheduledMemberName}`}
                          disabled={command.pending}
                          onClick={() => {
                            if (activeEdit?.kind === "leave") return closeEditor();
                            openEditor({
                              kind: "leave",
                              slotId: slot.id,
                              replacementMemberId: slot.leave?.replacementMemberId ?? "",
                              reason: slot.leave?.reason ?? "",
                            });
                          }}
                        >
                          {slot.leave ? "管理请假" : "请假"}
                        </AppButton>
                      )}
                      {!showBatch && (already || removable) && (
                        <ActionMenu
                          label={`${personName}的操作`}
                          items={[
                            ...(already
                              ? [
                                  {
                                    id: "detail",
                                    label: "签到详情与撤销",
                                    action: () => {
                                      const record = records.find((r) => r.id === slot.attendanceId);
                                      if (record) setDetail(record);
                                    },
                                  },
                                ]
                              : []),
                            ...(removable
                              ? [
                                  {
                                    id: "remove",
                                    label: already
                                      ? "撤销签到并移除"
                                      : "移除临时席位",
                                    disabled: command.pending,
                                    danger: true,
                                    action: () => {
                                      void remove(slot);
                                    },
                                  },
                                ]
                              : []),
                          ]}
                        />
                      )}
                    </div>
                    {activeEdit && (
                      <div
                        id={editorId}
                        className="inline-editor attendance-inline-editor"
                        data-attendance-editor={activeEdit.kind}
                        ref={editorPanel}
                      >
                        {activeEdit.kind === "person" ? (
                          <>
                            <div className="attendance-editor-field">
                              <span>实际到场人员</span>
                              <MemberCombobox
                                members={members}
                                value={activeEdit.memberId}
                                onChange={(memberId) => setEditor({ ...activeEdit, memberId })}
                                disabled={command.pending}
                                excluded={[...signedMemberIds].filter((id) => id !== slot.actualMemberId)}
                                label="实际到场人员"
                              />
                            </div>
                            <div className="button-row attendance-editor-actions">
                              <AppButton
                                variant="primary"
                                disabled={command.pending || !canChangePerson || !activeMemberIds.has(activeEdit.memberId) || signedMemberIds.has(activeEdit.memberId)}
                                onClick={() => savePersonChange(slot, activeEdit.memberId)}
                              >
                                {already ? "保存更正" : "确认换人"}
                              </AppButton>
                              <AppButton variant="quiet" disabled={command.pending} onClick={closeEditor}>取消</AppButton>
                            </div>
                          </>
                        ) : (
                          <>
                            <div className="attendance-editor-field">
                              <span>代班人员（可不选）</span>
                              <MemberCombobox
                                members={members}
                                value={activeEdit.replacementMemberId}
                                onChange={(replacementMemberId) => setEditor({ ...activeEdit, replacementMemberId })}
                                disabled={command.pending || phase === "ended"}
                                excluded={shift.slots.flatMap((other) => [other.scheduledMemberId, other.id !== slot.id && other.leave?.replacementMemberId]).filter((id): id is string => typeof id === "string")}
                                label="代班人员（可不选）"
                              />
                            </div>
                            <label className="attendance-editor-field">
                              <span>请假原因（可留空）</span>
                              <AppInput
                                aria-label="请假原因"
                                maxLength={500}
                                value={activeEdit.reason}
                                disabled={command.pending}
                                onChange={(event) => setEditor({ ...activeEdit, reason: event.target.value })}
                              />
                            </label>
                            <div className="button-row attendance-editor-actions">
                              <AppButton
                                variant="primary"
                                disabled={command.pending || already || (phase === "ended" && Boolean(activeEdit.replacementMemberId))}
                                onClick={() => saveLeave(slot, activeEdit)}
                              >
                                {slot.leave ? "保存请假" : "登记请假"}
                              </AppButton>
                              {activeEdit.replacementMemberId && phase !== "ended" && (
                                <AppButton variant="quiet" disabled={command.pending} onClick={() => setEditor({ ...activeEdit, replacementMemberId: "" })}>不安排代班</AppButton>
                              )}
                              {slot.leave && (
                                <AppButton variant="danger" disabled={command.pending || already} onClick={() => cancelLeave(slot.leave!.id)}>撤销请假</AppButton>
                              )}
                              <AppButton variant="quiet" disabled={command.pending} onClick={closeEditor}>取消</AppButton>
                            </div>
                          </>
                        )}
                        {command.error && <div className="inline-error" role="alert">{command.error}</div>}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            {command.error && !editor && (
              <div className="inline-error" role="alert">
                {command.error}
              </div>
            )}
            <div className="agenda-actions">
              <div className="button-row">
                {shift.workType === "regular" && (
                  <AppButton
                    variant="quiet"
                    disabled={command.pending}
                    onClick={() => {
                      setEditor(null);
                      setBatchSelection(null);
                      command.setError("");
                      setAdding(!adding);
                    }}
                  >
                    ＋ 添加办公人员
                  </AppButton>
                )}
                <AppButton variant="quiet" onClick={() => setHistory(true)}>
                  已撤销与已移除（
                  {records.filter((r) => r.status === "revoked").length +
                    shift.removedSlots.length}
                  ）
                </AppButton>
                {phase !== "current" && (
                  <AppButton variant="quiet" onClick={() => setManual(true)}>
                    补记
                  </AppButton>
                )}
              </div>
              {phase === "current" && (
                <div className="button-row agenda-batch-controls">
                  <AppButton
                    variant={showBatch ? "quiet" : "secondary"}
                    className="attendance-row-action"
                    aria-expanded={showBatch}
                    disabled={command.pending || (!showBatch && !signable.length)}
                    onClick={() => {
                      setEditor(null);
                      setAdding(false);
                      command.setError("");
                      setBatchSelection(showBatch ? null : new Set());
                    }}
                  >
                    {showBatch ? "退出批量签到" : "批量签到"}
                  </AppButton>
                  {showBatch && (
                    <>
                      <AppButton
                        variant="quiet"
                        disabled={command.pending || !signable.length}
                        onClick={() => setBatchSelection(signableSlotIds)}
                      >
                        选择全部待签到
                      </AppButton>
                      <AppButton
                        variant="primary"
                        className="attendance-row-action"
                        data-attendance-sign="batch"
                        data-slot-ids={selected.map(({ slotId }) => slotId).join(",")}
                        disabled={command.pending || !selected.length}
                        onClick={async () => {
                          const result = await action(
                            { type: "checkin", selections: selected },
                            `已提交 ${selected.length} 人签到`,
                          );
                          if (result) setBatchSelection(null);
                        }}
                      >
                        为所选 {selected.length} 人签到
                      </AppButton>
                    </>
                  )}
                </div>
              )}
            </div>
            {adding && (
              <div className="inline-editor">
                <MemberCombobox
                  members={members}
                  value={staff}
                  onChange={setStaff}
                  excluded={occupied}
                  label="添加办公人员"
                />
                <AppButton
                  disabled={!staff || command.pending}
                  onClick={async () => {
                    if (
                      await action(
                        { type: "addStaff", memberId: staff },
                        "办公人员已加入本班",
                      )
                    ) {
                      setStaff("");
                      setAdding(false);
                    }
                  }}
                >
                  加入本班
                </AppButton>
                <AppButton variant="quiet" onClick={() => setAdding(false)}>
                  取消
                </AppButton>
              </div>
            )}
          </div>
        </div>
      </div>
      <AppDialog
        open={history}
        title="已撤销与已移除"
        drawer
        onClose={() => setHistory(false)}
      >
        <p>恢复沿用原记录和席位；同班已有同一人员时会阻止重复。</p>
        {shift.removedSlots.map((slot) => (
          <div className="operation-row" key={slot.id}>
            <span>{slot.memberName} · 临时席位</span>
            <AppButton
              disabled={command.pending}
              onClick={() =>
                action(
                  { type: "restoreStaff", slotId: slot.id },
                  "原临时席位已恢复",
                )
              }
            >
              恢复席位
            </AppButton>
          </div>
        ))}
        {records
          .filter((r) => r.status === "revoked")
          .map((r) => (
            <div className="operation-row" key={r.id}>
              <span>{r.actualMemberName} · 已撤销签到</span>
              <AppButton
                onClick={() => {
                  setDetail(r);
                  setHistory(false);
                }}
              >
                详情与恢复
              </AppButton>
            </div>
          ))}
        {command.error && (
          <div className="inline-error" role="alert">
            {command.error}
          </div>
        )}
      </AppDialog>
      {detail && (
        <RecordDetail
          key={detail.id}
          record={detail}
          members={members}
          refresh={refresh}
          onClose={() => setDetail(null)}
        />
      )}
      {manual && (
        <ManualEntry
          initialDate={shift.date}
          shiftId={shift.id}
          members={members}
          refresh={refresh}
          onClose={() => setManual(false)}
        />
      )}
    </section>
  );
}
