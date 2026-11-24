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
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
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
        <div className="today-clock">
          <strong>{formatLocalTime(now)}</strong>
          <AppButton variant="quiet" onClick={onOpenRecords}>
            今日记录 →
          </AppButton>
        </div>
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
  const [changing, setChanging] = useState<{
    slotId: string;
    memberId: string;
  } | null>(null);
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
  const changingSlot = shift.slots.find((slot) => slot.id === changing?.slotId);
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
  async function action(
    input:
      | Omit<AttendanceAction, "operationId" | "shiftId">
      | Record<string, unknown>,
    label: string,
  ) {
    return command.run(
      () =>
        window.checkinApi.attendanceAction({
          ...input,
          operationId: crypto.randomUUID(),
          shiftId: shift.id,
          expectedRevision: shift.revision,
        } as AttendanceAction),
      label,
    );
  }
  async function savePersonChange() {
    if (!changing || !changingSlot) return;
    if (changingSlot.attendanceId) {
      const result = await action(
        {
          type: "correct",
          recordId: changingSlot.attendanceId,
          memberId: changing.memberId,
        },
        "实际人员已更正",
      );
      if (!result) return;
    } else {
      setAssignments((previous) => ({
        ...previous,
        [changingSlot.id]: {
          ...slotAssignment(changingSlot),
          memberId: changing.memberId,
        },
      }));
    }
    setChanging(null);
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
            onClick={() => {
              if (open) setBatchSelection(null);
              setOpen(!open);
            }}
          >
            <span aria-hidden="true">{open ? "⌄" : "›"}</span>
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
        {!open && (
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
            <AppButton
              variant="quiet"
              size="compact"
              onClick={() => setOpen(true)}
            >
              展开查看
            </AppButton>
          </div>
        )}
        {open && (
          <>
            {shift.note && <p>{shift.note}</p>}
            <div className="attendance-people">
              {shift.slots.map((slot) => {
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
                            : "";
                const statusClass = already
                  ? "success-text"
                  : phase === "ended" && !exempt
                    ? "danger-text"
                    : "muted-value";
                return (
                  <div
                    className={`attendance-person${showBatch ? " batch" : ""}`}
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
                      {!showBatch && !already && !exempt && (
                        <AppButton
                          size="compact"
                          variant="primary"
                          className="attendance-row-action"
                          aria-label={`签到 ${personName}`}
                          disabled={phase !== "current" || !canSign || command.pending}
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
                      {!exempt && (
                        <AppButton
                          size="compact"
                          className="attendance-row-action"
                          aria-label={`更改人员 ${personName}`}
                          disabled={
                            command.pending || !!slot.leave || (!already && phase !== "current")
                          }
                          onClick={() => {
                            command.setError("");
                            setChanging({
                              slotId: slot.id,
                              memberId: slot.actualMemberId ?? memberId,
                            });
                          }}
                        >
                          更改人员
                        </AppButton>
                      )}
                      {(already || removable) && (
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
                  </div>
                );
              })}
            </div>
            {command.error && !changingSlot && (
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
                    onClick={() => setAdding(!adding)}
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
                    onClick={() => setBatchSelection(showBatch ? null : new Set())}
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
          </>
        )}
      </div>
      <AppDialog
        open={Boolean(changing && changingSlot)}
        title={changingSlot?.attendanceId ? "更正实际人员" : "选择实际到场人员"}
        onClose={() => {
          if (!command.pending) setChanging(null);
        }}
      >
        {changing && changingSlot && (
          <>
            <MemberCombobox
              members={members}
              value={changing.memberId}
              onChange={(memberId) => setChanging({ ...changing, memberId })}
              disabled={command.pending}
              excluded={[...signedMemberIds].filter(
                (id) => id !== changingSlot.actualMemberId,
              )}
              label="实际到场人员"
            />
            {command.error && (
              <div className="inline-error" role="alert">
                {command.error}
              </div>
            )}
            <div className="dialog-footer">
              <AppButton
                variant="primary"
                className="attendance-row-action"
                disabled={
                  command.pending ||
                  !!changingSlot.leave ||
                  !activeMemberIds.has(changing.memberId) ||
                  signedMemberIds.has(changing.memberId) ||
                  (!changingSlot.attendanceId && phase !== "current")
                }
                onClick={savePersonChange}
              >
                {changingSlot.attendanceId ? "保存更正" : "完成选择"}
              </AppButton>
              <AppButton
                variant="quiet"
                disabled={command.pending}
                onClick={() => setChanging(null)}
              >
                取消
              </AppButton>
            </div>
          </>
        )}
      </AppDialog>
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
