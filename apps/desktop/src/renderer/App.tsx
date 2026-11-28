import { BusinessDataContext } from "./data/invalidation";
import { useCallback, useEffect, useRef, useState } from "react";
import { Palette, type PaletteName } from "./material-palette";
import { MaterialIcon } from "./material-icons";
import type {
  AttendanceReminderPayload,
  BootstrapData,
  OperationEntry,
  RecordFilters,
} from "../shared/contracts";
import { CheckInPage } from "./pages/CheckInPage";
import { DashboardPage } from "./pages/DashboardPage";
import { DataPage } from "./pages/DataPage";
import { RecordsPage } from "./pages/RecordsPage";
import { ReportsPage } from "./pages/ReportsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { AdjustmentsPage } from "./pages/AdjustmentsPage";
import { CalendarPage } from "./pages/CalendarPage";
import { AppButton, AppDialog, UiProvider, useFeedback } from "./ui";
import { reportDraftStore } from "./data/draft-store";
import { checkNavigationGuards } from "./data/navigation";
import { formatLocalDate } from "../domain/time";
import emblem from "./assets/jnu-emblem.svg";

export type Page =
  | "checkin"
  | "calendar"
  | "dashboard"
  | "records"
  | "adjustments"
  | "reports"
  | "data"
  | "settings";
const navigation = [
  { key: "checkin", label: "今日签到", short: "签到", icon: "home" },
  { key: "calendar", label: "日历排班", short: "排班", icon: "calendar" },
  { key: "dashboard", label: "工时记录", short: "工时", icon: "clock" },
  { key: "adjustments", label: "请假与加班", short: "调整", icon: "swap" },
  { key: "reports", label: "月度导出", short: "月报", icon: "download" },
  { key: "data", label: "成员与排班源", short: "成员", icon: "folder" },
  { key: "settings", label: "设置", short: "设置", icon: "settings" },
] as const;

function playReminderTone(): void {
  try {
    const context = new AudioContext();
    const gain = context.createGain();
    gain.gain.setValueAtTime(0.0001, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.16, context.currentTime + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, context.currentTime + 0.62);
    gain.connect(context.destination);
    for (const [frequency, offset] of [
      [660, 0],
      [880, 0.2],
    ] as const) {
      const oscillator = context.createOscillator();
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      oscillator.connect(gain);
      oscillator.start(context.currentTime + offset);
      oscillator.stop(context.currentTime + offset + 0.24);
    }
    window.setTimeout(() => void context.close(), 800);
  } catch {
    // 音频设备不可用时仍保留视觉和系统提醒。
  }
}
export function App() {
  return (
    <UiProvider>
      <Workspace />
    </UiProvider>
  );
}
function Workspace() {
  const [page, setPage] = useState<Page>("checkin");
  const [data, setData] = useState<BootstrapData | null>(null);
  const [error, setError] = useState("");
  const [collapsed, setCollapsed] = useState(
    () => window.matchMedia("(max-width: 860px)").matches,
  );
  useEffect(() => {
    const media = window.matchMedia("(max-width: 860px)");
    const resize = () => setCollapsed(media.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);
  const [filters, setFilters] = useState<RecordFilters>({});
  const [history, setHistory] = useState<OperationEntry[] | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [palette, setPalette] = useState<PaletteName>(() => {
    try {
      const saved = localStorage.getItem("network-service-material-palette");
      if (saved === "lavender" || saved === "salt") return saved;
    } catch { /* The palette works without access to browser storage. */ }
    return "citron";
  });
  useEffect(() => {
    document.documentElement.dataset.theme = palette;
    try {
      localStorage.setItem("network-service-material-palette", palette);
    } catch { /* Palette selection still works for this session. */ }
  }, [palette]);
  const [attendanceReminder, setAttendanceReminder] =
    useState<AttendanceReminderPayload | null>(null);
  const [scrolling, setScrolling] = useState(false);
  const scrollIdleTimer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(scrollIdleTimer.current), []);
  const { notify, confirm } = useFeedback();
  const refresh = useCallback(async () => {
    try {
      setData(await window.checkinApi.bootstrap());
      setError("");
    } catch (e) {
      setError(errorMessage(e));
      throw e;
    }
  }, []);
  useEffect(() => {
    void refresh().catch(() => undefined);
  }, [refresh]);
  useEffect(() => {
    document.querySelector(".app-main")?.scrollTo({ top: 0, left: 0 });
  }, [page]);
  const canLeave = useCallback(async () => {
    if (!(await checkNavigationGuards())) return false;
    try {
      await reportDraftStore().flushAll();
      return true;
    } catch (e) {
      const discard = await confirm({
        title: "草稿尚未保存",
        message:
          errorMessage(e) +
          "。当前输入仍保留，可留在页面重试；放弃后只保留上次已保存内容。",
        confirmLabel: "放弃未保存内容",
        cancelLabel: "留在当前页面",
      });
      if (discard) reportDraftStore().discardAll();
      return discard;
    }
  }, [confirm]);
  useEffect(() => window.checkinApi.onCloseRequested(canLeave), [canLeave]);
  useEffect(
    () =>
      window.checkinApi.onAttendanceReminder((payload) => {
        setAttendanceReminder((current) => {
          if (!current) return payload;
          const shifts = new Map(
            [...current.shifts, ...payload.shifts].map((shift) => [
              shift.id,
              shift,
            ]),
          );
          const values = [...shifts.values()];
          return {
            triggeredAt: payload.triggeredAt,
            shifts: values,
            totalPending: values.reduce(
              (count, shift) => count + shift.pendingNames.length,
              0,
            ),
          };
        });
        playReminderTone();
      }),
    [],
  );
  async function navigate(next: Page, context?: RecordFilters) {
    if (!(await canLeave())) return;
    if (context) setFilters(context);
    setPage(next);
  }
  const openRecords = (context?: RecordFilters) => {
    void navigate("records", context);
  };
  const title = navigation.find(
    (n) => n.key === (page === "records" ? "dashboard" : page),
  )!.label;
  async function openHistory() {
    try {
      setHistory(await window.checkinApi.listOperations());
    } catch (e) {
      notify(errorMessage(e));
    }
  }
  async function undo(id: string) {
    await window.checkinApi.undoOperation(id);
    try {
      await refresh();
      setHistory(await window.checkinApi.listOperations());
      notify("操作已撤销");
    } catch {
      notify("已撤销，页面未能刷新。请重新加载。");
    }
  }
  return (
    <BusinessDataContext.Provider value={data}>
      <div
        className={"app-shell workspace " + (collapsed ? "nav-collapsed" : "")}
      >
        <aside className="app-sidebar" id="app-sidebar">
          <AppButton
            variant="quiet"
            className="brand"
            ripple={false}
            onClick={() => navigate("checkin")}
            aria-label="返回签到首页"
          >
            <span
              className="brand-emblem"
              role="img"
              aria-label="暨南大学校徽"
              style={{ maskImage: `url("${emblem}")` }}
            />
            <span className="brand-copy">
              <strong>网络服务小组</strong>
              <small>暨南大学 · 签到与月报</small>
            </span>
          </AppButton>
          <nav aria-label="主导航">
            {navigation.map((item) => (
              <AppButton
                key={item.key}
                variant="quiet"
                ripple={false}
                aria-label={item.label}
                aria-current={
                  page === item.key ||
                  (page === "records" && item.key === "dashboard")
                    ? "page"
                    : undefined
                }
                className={
                  page === item.key ||
                  (page === "records" && item.key === "dashboard")
                    ? "active"
                    : ""
                }
                onClick={() => navigate(item.key)}
              >
                <span className="nav-state" aria-hidden="true" />
                <span className="nav-icon" aria-hidden="true">
                  <MaterialIcon name={item.icon} />
                </span>
                <span className="nav-label"><span>{item.label}</span><span>{item.short}</span></span>
              </AppButton>
            ))}
          </nav>
          <footer>
            <span className="local-state">
              <i />
              {data ? `本地数据 · v${data.updateState.currentVersion}` : "本地数据"}
            </span>
            <AppButton
              variant="quiet"
              className="rail-toggle"
              aria-label={collapsed ? "展开导航" : "收起导航"}
              aria-controls="app-sidebar"
              aria-expanded={!collapsed}
              onClick={() => setCollapsed(!collapsed)}
            >
              <MaterialIcon name="rail" />
            </AppButton>
          </footer>
        </aside>
        <div className="workspace-body">
          <header className="workspace-header">
            <span>
              网络服务小组 <i>/</i> <strong>{title}</strong>
            </span>
            <div className="material-header-actions">
              <AppButton variant="quiet" onClick={openHistory}><MaterialIcon name="history" />最近操作</AppButton>
              <AppButton variant="quiet" className="material-palette-trigger" aria-label="切换配色" onClick={() => setPaletteOpen(true)}><MaterialIcon name="palette" /></AppButton>
            </div>
          </header>
          <AppDialog open={paletteOpen} title="界面配色" onClose={() => setPaletteOpen(false)}>
            <Palette value={palette} onChange={setPalette} />
          </AppDialog>
          {error && (
            <div className="error-banner" role="alert">
              <span>{error}</span>
              <AppButton onClick={() => refresh().catch(() => undefined)}>
                重新加载
              </AppButton>
            </div>
          )}
          <main
            className="app-main"
            data-scrolling={scrolling || undefined}
            onScroll={() => {
              if (scrollIdleTimer.current === undefined) setScrolling(true);
              window.clearTimeout(scrollIdleTimer.current);
              scrollIdleTimer.current = window.setTimeout(() => {
                scrollIdleTimer.current = undefined;
                setScrolling(false);
              }, 650);
            }}
          >
            {!data && !error && (
              <div className="page-loading">正在读取本地数据…</div>
            )}
            {data && (
              <div className="page-transition" key={page}>
                {page === "checkin" && (
                  <CheckInPage
                    data={data}
                    onChanged={refresh}
                    onOpenData={() => {
                      void navigate("data");
                    }}
                    onOpenRecords={() => {
                      const date = formatLocalDate(new Date());
                      openRecords({ startDate: date, endDate: date });
                    }}
                  />
                )}
                {page === "calendar" && (
                  <CalendarPage
                    members={data.members}
                    onChanged={refresh}
                    onOpenRecords={openRecords}
                  />
                )}
                {(page === "dashboard" || page === "records") && (
                  <div className="workspace-tabs" aria-label="工时视图">
                    <AppButton
                      variant="quiet"
                      className={page === "dashboard" ? "active" : ""}
                      aria-pressed={page === "dashboard"}
                      onClick={() => navigate("dashboard")}
                    >
                      工时汇总
                    </AppButton>
                    <AppButton
                      variant="quiet"
                      className={page === "records" ? "active" : ""}
                      aria-pressed={page === "records"}
                      onClick={() => navigate("records")}
                    >
                      签到明细
                    </AppButton>
                  </div>
                )}
                {page === "dashboard" && (
                  <DashboardPage
                    members={data.memberDirectory}
                    onOpenRecords={openRecords}
                    context={filters}
                    onContextChange={setFilters}
                  />
                )}
                {page === "records" && (
                  <RecordsPage
                    members={data.members}
                    memberDirectory={data.memberDirectory}
                    onChanged={refresh}
                    context={filters}
                    onContextChange={setFilters}
                  />
                )}
                {page === "adjustments" && (
                  <AdjustmentsPage
                    members={data.members}
                    onChanged={refresh}
                    onOpenRecords={() => openRecords()}
                  />
                )}
                {page === "reports" && (
                  <ReportsPage members={data.memberDirectory} />
                )}
                {page === "data" && (
                  <DataPage data={data} onChanged={refresh} />
                )}
                {page === "settings" && (
                  <SettingsPage data={data} onChanged={refresh} />
                )}
              </div>
            )}
          </main>
        </div>
        <AppDialog
          open={attendanceReminder !== null}
          role="alertdialog"
          title={attendanceReminder ? `${attendanceReminder.totalPending} 人尚未签到` : "签到提醒"}
          className="attendance-reminder-dialog"
          onClose={() => setAttendanceReminder((current) => current === attendanceReminder ? null : current)}
        >
          {({ dismiss, requestClose }) => attendanceReminder && <>
            <p className="reminder-summary"><MaterialIcon name="bell" />开班已满 15 分钟</p>
            <ul className="attendance-reminder-shifts">
              {attendanceReminder.shifts.map((shift) => (
                <li key={shift.id}>
                  <strong>{shift.label}</strong>
                  <time>{shift.startTime}–{shift.endTime}</time>
                  <span>{shift.pendingNames.join("、")}</span>
                </li>
              ))}
            </ul>
            <div className="attendance-reminder-actions">
              <AppButton variant="quiet" onClick={requestClose}>关闭提醒</AppButton>
              <AppButton variant="primary" onClick={() => dismiss(() => {
                setAttendanceReminder((current) => current === attendanceReminder ? null : current);
                void navigate("checkin");
              })}>去签到</AppButton>
            </div>
          </>}
        </AppDialog>
        <AppDialog
          open={history !== null}
          title="最近操作"
          drawer
          onClose={() => setHistory(null)}
        >
          <p>本机最近 100 次操作。后续数据变化时，请从对应记录详情更正。</p>
          <div className="operation-list">
            {history?.map((op) => (
              <div className="operation-row" key={op.id}>
                <div>
                  <strong>{op.label}</strong>
                  <small>
                    {new Date(op.createdAt).toLocaleString("zh-CN")}
                  </small>
                </div>
                <AppButton disabled={!op.canUndo} onClick={() => undo(op.id)}>
                  {op.undoneAt
                    ? "已撤销"
                    : op.canUndo
                      ? "撤销"
                      : "后续数据已变化"}
                </AppButton>
              </div>
            ))}
          </div>
        </AppDialog>
      </div>
    </BusinessDataContext.Provider>
  );
}
export function errorMessage(cause: unknown): string {
  return cause instanceof Error
    ? cause.message.replace(/^Error invoking remote method '[^']+':\s*/, "")
    : String(cause);
}
