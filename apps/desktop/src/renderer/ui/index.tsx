import {
  Children,
  createContext,
  createElement,
  isValidElement,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type ButtonHTMLAttributes,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
  type ChangeEvent,
} from "react";
import {
  Button,
  Input,
  TextArea,
  Popover,
  ListBox,
  ListBoxItem,
  ComboBox,
  Checkbox,
  Switch,
  NumberField,
  Group,
  DatePicker,
  DateInput,
  DateSegment,
  Calendar,
  CalendarGrid,
  CalendarCell,
  Heading,
  TimeField,
  ModalOverlay,
  Modal,
  Dialog,
  DialogTrigger,
  MenuTrigger,
  Menu,
  MenuItem,
  I18nProvider,
  type InputProps,
  type TextAreaProps,
} from "react-aria-components";
import "@material/web/ripple/ripple.js";
import "@material/web/select/outlined-select.js";
import "@material/web/select/select-option.js";
import { AdapterDayjs } from "@mui/x-date-pickers/AdapterDayjs";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";
import { TimeClock } from "@mui/x-date-pickers/TimeClock";
import { MonthCalendar } from "@mui/x-date-pickers/MonthCalendar";
import { zhCN } from "@mui/x-date-pickers/locales";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { parseDate, parseDateTime, parseTime } from "@internationalized/date";
import type { Member } from "../../shared/contracts";
import { formatLocalDate } from "../../domain/time";
import { MaterialIcon } from "../material-icons";

const change = <T extends HTMLInputElement | HTMLSelectElement>(
  value: string,
  checked?: boolean,
) =>
  ({
    target: { value, checked },
    currentTarget: { value, checked },
  }) as unknown as ChangeEvent<T>;
export function AppButton({
  variant,
  size = "normal",
  pending = false,
  ripple = true,
  className = "",
  disabled,
  onClick,
  children,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "quiet" | "danger";
  size?: "normal" | "compact";
  pending?: boolean;
  ripple?: boolean;
}) {
  const [running, setRunning] = useState(false);
  const lock = useRef(false);
  const { notify } = useFeedback();
  const kind =
    variant ??
    (className.includes("primary")
      ? "primary"
      : className.includes("danger")
        ? "danger"
        : className.includes("text")
          ? "quiet"
          : "secondary");
  return (
    <Button
      {...(props as import("react-aria-components").ButtonProps)}
      className={`ui-button ${kind} ${size} ${className}`}
      isDisabled={disabled || pending || running}
      isPending={pending || running}
      onPress={async () => {
        if (lock.current) return;
        lock.current = true;
        setRunning(true);
        try {
          await onClick?.({} as React.MouseEvent<HTMLButtonElement>);
        } catch (e) {
          notify(e instanceof Error ? e.message : String(e));
        } finally {
          lock.current = false;
          setRunning(false);
        }
      }}
    >
      {children}
      {ripple && createElement("md-ripple", {
        className: "ui-material-ripple",
        "aria-hidden": true,
        disabled: Boolean(disabled || pending),
      })}
    </Button>
  );
}

type Option = {
  id: string;
  label: string;
  disabled?: boolean;
  description?: string;
};
const labelText = (node: ReactNode): string =>
  Children.toArray(node)
    .map((n) =>
      typeof n === "string" || typeof n === "number"
        ? String(n)
        : isValidElement<{ children?: ReactNode }>(n)
          ? labelText(n.props.children)
          : "",
    )
    .join("");
function optionsOf(nodes: ReactNode): Option[] {
  const options: Option[] = [];
  Children.forEach(nodes, (child) => {
    if (
      !isValidElement<{
        value?: string | number;
        children?: ReactNode;
        disabled?: boolean;
      }>(child)
    )
      return;
    if (child.type === "option")
      options.push({
        id: String(child.props.value ?? labelText(child.props.children)),
        label: labelText(child.props.children),
        disabled: child.props.disabled,
      });
    else options.push(...optionsOf(child.props.children));
  });
  return options;
}
export function AppSelect({
  children,
  value,
  onChange,
  disabled,
  className = "",
  searchable,
  ...props
}: SelectHTMLAttributes<HTMLSelectElement> & { searchable?: boolean }) {
  const options = optionsOf(children);
  const selected = String(value ?? "");
  const search =
    searchable ?? options.some((o) => /^[a-f0-9]{8}-[a-f0-9-]{27}$/.test(o.id));
  const name = props["aria-label"] ?? props.name ?? "选择";
  const invalid =
    props["aria-invalid"] === true || props["aria-invalid"] === "true";
  if (search)
    return (
      <SearchSelect
        options={options}
        value={selected}
        onChange={(v) => onChange?.(change<HTMLSelectElement>(v))}
        disabled={disabled}
        label={name}
        className={className}
        invalid={invalid}
      />
    );
  return (
    <MaterialSelect
      id={props.id}
      label={name}
      name={props.name}
      className={className}
      value={selected}
      options={options}
      disabled={disabled}
      required={props.required}
      invalid={invalid}
      onChange={(next) => onChange?.(change<HTMLSelectElement>(next))}
    />
  );
}

const reducedMotionQuery = "(prefers-reduced-motion: reduce)";
const subscribeReducedMotion = (update: () => void) => {
  const query = window.matchMedia(reducedMotionQuery);
  query.addEventListener("change", update);
  return () => query.removeEventListener("change", update);
};
const reducedMotion = () => window.matchMedia(reducedMotionQuery).matches;

function MaterialSelect({
  id,
  label,
  name,
  className,
  value,
  options,
  disabled,
  required,
  invalid,
  onChange,
}: {
  id?: string;
  label: string;
  name?: string;
  className: string;
  value: string;
  options: Option[];
  disabled?: boolean;
  required?: boolean;
  invalid: boolean;
  onChange(value: string): void;
}) {
  const quick = useSyncExternalStore(
    subscribeReducedMotion,
    reducedMotion,
    () => true,
  );
  const [expanded, setExpanded] = useState(false);
  return createElement(
    "md-outlined-select",
    {
      id,
      name,
      className: `ui-select ui-material-select ${className}`,
      "aria-label": label,
      "data-expanded": expanded || undefined,
      value,
      disabled: Boolean(disabled),
      required: Boolean(required),
      error: invalid,
      quick,
      onopening: () => setExpanded(true),
      onclosing: () => setExpanded(false),
      onchange: (event: Event) => {
        const control = event.currentTarget as
          HTMLElementTagNameMap["md-outlined-select"];
        onChange(control.value);
      },
    },
    <span slot="trailing-icon"><MaterialIcon name="chevron" className="select-chevron" /></span>,
    options.map((option) =>
      createElement(
        "md-select-option",
        {
          key: option.id,
          value: option.id,
          selected: option.id === value,
          disabled: Boolean(option.disabled),
          // Material Web 2.5.0 disables interaction but omits aria-disabled
          // on its internal option. Convey the state through its public label.
          "aria-label": option.disabled ? `${option.label}（不可选）` : undefined,
        },
        <div slot="headline">{option.label}</div>,
      ),
    ),
  );
}

function SearchSelect({
  options,
  value,
  onChange,
  disabled,
  label,
  className = "",
  invalid = false,
}: {
  options: Option[];
  value: string;
  onChange(v: string): void;
  disabled?: boolean;
  label: string;
  className?: string;
  invalid?: boolean;
}) {
  const [query, setQuery] = useState(
    options.find((o) => o.id === value)?.label ?? "",
  );
  const composing = useRef(false);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current || value)
      setQuery(options.find((o) => o.id === value)?.label ?? "");
    editing.current = false;
  }, [value, options.map((o) => o.id + o.label).join("|")]);
  const stableOptions = useMemo(() => options, [JSON.stringify(options)]);
  const matches = useMemo(
    () =>
      stableOptions.filter(
        (o) =>
          !query ||
          query === stableOptions.find((o) => o.id === value)?.label ||
          `${o.label} ${o.description ?? ""}`
            .toLocaleLowerCase()
            .includes(query.toLocaleLowerCase()),
      ),
    [stableOptions, query, value],
  );
  return (
    <ComboBox
      aria-label={label}
      className={`ui-combobox ${className}`}
      items={matches}
      selectedKey={value || null}
      inputValue={query}
      isDisabled={disabled}
      isInvalid={invalid}
      allowsCustomValue
      allowsEmptyCollection
      menuTrigger="focus"
      onInputChange={setQuery}
      onSelectionChange={(key) => {
        if (key !== null) {
          const item = options.find((o) => (o.id || "__empty") === String(key));
          if (item && !item.disabled) {
            onChange(item.id);
            setQuery(item.label);
          }
        }
      }}
    >
      <Group className="ui-select-trigger">
        <Input
          placeholder="搜索并选择人员"
          onChange={(event) => {
            editing.current = true;
            if (
              event.target.value !== options.find((o) => o.id === value)?.label
            )
              onChange("");
          }}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={() => {
            composing.current = false;
          }}
          onKeyDownCapture={(e) => {
            if (
              e.key === "Enter" &&
              (composing.current || e.nativeEvent.isComposing)
            )
              e.stopPropagation();
          }}
        />
        <Button aria-label="显示选项"><MaterialIcon name="chevron" className="select-chevron" /></Button>
      </Group>
      <Popover className="ui-popover material-menu-popover" placement="bottom start">
        <ListBox<Option>
          className="ui-listbox"
          renderEmptyState={() => "没有匹配结果，请换一个关键词"}
        >
          {(item) => (
            <ListBoxItem
              id={item.id || "__empty"}
              textValue={item.label}
              isDisabled={item.disabled}
              className="ui-option"
            >
              {({ isSelected }) => (
                <>
                  <span>
                    {item.label}
                    {item.description && <small>{item.description}</small>}
                  </span>
                  <span aria-hidden="true">{isSelected ? "✓" : ""}</span>
                </>
              )}
            </ListBoxItem>
          )}
        </ListBox>
      </Popover>
    </ComboBox>
  );
}
export function MemberCombobox({
  members,
  value,
  onChange,
  label = "人员",
  disabled,
  excluded = [],
}: {
  members: Member[];
  value: string;
  onChange(v: string): void;
  label?: string;
  disabled?: boolean;
  excluded?: string[];
}) {
  return (
    <SearchSelect
      label={label}
      value={value}
      onChange={onChange}
      disabled={disabled}
      options={members.map((m) => ({
        id: m.id,
        label: m.name,
        description: [
          m.college,
          m.studentId ? `学号尾号 ${m.studentId.slice(-4)}` : "",
          excluded.includes(m.id) ? "已在本班，不可重复加入" : "",
        ]
          .filter(Boolean)
          .join(" · "),
        disabled: excluded.includes(m.id),
      }))}
    />
  );
}

const clockLocale = zhCN.components.MuiLocalizationProvider.defaultProps.localeText;

function MonthField({ label, value, disabled, onChange }: {
  label: string;
  value: string;
  disabled?: boolean;
  onChange(month: string): void;
}) {
  const selected = /^\d{4}-(0[1-9]|1[0-2])$/.test(value) ? dayjs(`${value}-01`) : null;
  const [open, setOpen] = useState(false);
  const [year, setYear] = useState(() => selected?.year() ?? dayjs().year());
  return (
    <DialogTrigger isOpen={open} onOpenChange={(next) => {
      if (next) setYear(selected?.year() ?? dayjs().year());
      setOpen(next);
    }}>
      <Button className="ui-month-trigger" aria-label={label} isDisabled={disabled}>
        <span>{selected ? `${selected.year()} 年 ${selected.month() + 1} 月` : "选择月份"}</span>
        <MaterialIcon name="calendar" />
      </Button>
      <Popover className="ui-popover material-menu-popover ui-month-popover" placement="bottom end">
        <Dialog aria-label={`选择${label}`}>
          <div className="ui-month-heading">
            <AppButton variant="quiet" size="compact" className="month-year-prev" aria-label="上一年" disabled={year <= 1000} onClick={() => setYear(year - 1)}>
              <MaterialIcon name="chevron" />
            </AppButton>
            <strong aria-live="polite">{year} 年</strong>
            <AppButton variant="quiet" size="compact" className="month-year-next" aria-label="下一年" disabled={year >= 9999} onClick={() => setYear(year + 1)}>
              <MaterialIcon name="chevron" />
            </AppButton>
          </div>
          <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="zh-cn" localeText={clockLocale}>
            <MonthCalendar
              key={year}
              monthsPerRow={3}
              value={selected?.year() === year ? selected : null}
              referenceDate={dayjs(`${year}-01-01`)}
              minDate={dayjs("1000-01-01")}
              maxDate={dayjs("9999-12-31")}
              onChange={(next) => { setOpen(false); onChange(next.format("YYYY-MM")); }}
              sx={{
                width: "100%",
                "& .MuiMonthCalendar-button": { color: "var(--text)", '&:hover': { background: "var(--control-hover-fill)" } },
                "& .MuiMonthCalendar-button.Mui-selected, & .MuiMonthCalendar-button.Mui-selected:focus": { color: "var(--on-secondary)", background: "var(--control-fill)" },
              }}
            />
          </LocalizationProvider>
        </Dialog>
      </Popover>
    </DialogTrigger>
  );
}

function TimeDial({ label, value, disabled, onCommit }: {
  label: string;
  value: string;
  disabled?: boolean;
  onCommit(time: string): void;
}) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(() => dayjs().second(0));
  const [view, setView] = useState<"hours" | "minutes">("hours");
  return <>
    <AppButton
      className="time-dial-trigger"
      size="compact"
      variant="quiet"
      aria-label={`用时钟选择${label}`}
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={() => {
        const now = dayjs().second(0);
        const parts = /(?:^|T)([01]\d|2[0-3]):([0-5]\d)(?:$|:)/.exec(value);
        setDraft(parts ? now.hour(Number(parts[1])).minute(Number(parts[2])) : now);
        setView("hours");
        setOpen(true);
      }}
    >
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
        <circle cx="12" cy="12" r="8.5" /><path d="M12 7.5v5l3 1.8" />
      </svg>
    </AppButton>
    <AppDialog open={open} className="time-dial-dialog" title={`选择${label}`} onClose={() => setOpen(false)}>
      {({ dismiss, requestClose }) => <>
        <div className="time-dial-readout" aria-label="切换小时和分钟">
          <AppButton variant="quiet" aria-label="选择小时" aria-pressed={view === "hours"} onClick={() => setView("hours")}>
            {draft.format("HH")}
          </AppButton>
          <span aria-hidden="true">:</span>
          <AppButton variant="quiet" aria-label="选择分钟" aria-pressed={view === "minutes"} onClick={() => setView("minutes")}>
            {draft.format("mm")}
          </AppButton>
        </div>
        <LocalizationProvider dateAdapter={AdapterDayjs} adapterLocale="zh-cn" localeText={clockLocale}>
          <TimeClock
            className="material-time-clock"
            value={draft}
            view={view}
            onViewChange={(next) => { if (next === "hours" || next === "minutes") setView(next); }}
            onChange={(next) => { if (next) setDraft(next); }}
            views={["hours", "minutes"]}
            ampm={false}
            minutesStep={1}
            sx={{
              "& .MuiClock-clock": { backgroundColor: "var(--sidebar)" },
              "& .MuiClock-pin, & .MuiClockPointer-root, & .MuiClockPointer-thumb": { backgroundColor: "var(--primary)", borderColor: "var(--primary)" },
              "& .MuiClockNumber-root": { color: "var(--text)" },
              "& .MuiClockNumber-root.Mui-selected": { color: "var(--surface)" },
            }}
          />
        </LocalizationProvider>
        <div className="time-dial-actions">
          <AppButton variant="quiet" onClick={requestClose}>取消</AppButton>
          <AppButton variant="primary" onClick={() => dismiss(() => {
            setOpen(false);
            onCommit(draft.format("HH:mm"));
          })}>确定</AppButton>
        </div>
      </>}
    </AppDialog>
  </>;
}

export function AppInput({
  type = "text",
  onChange,
  value,
  checked,
  disabled,
  className = "",
  showStepper = false,
  ...props
}: Omit<InputHTMLAttributes<HTMLInputElement>, "popover" | "style"> & Pick<InputProps, "style"> & { showStepper?: boolean }) {
  const label =
    props["aria-label"] ??
    props.name ??
    (type === "date"
      ? "日期"
      : type === "time"
        ? "时间"
        : type === "number"
          ? "数值"
          : "选择");
  if (type === "checkbox") {
    const Control = props.role === "switch" ? Switch : Checkbox;
    return (
      <Control
        aria-label={label}
        className={`ui-checkbox ${props.role === "switch" ? "ui-switch" : ""} ${className}`}
        isSelected={checked}
        isDisabled={disabled}
        onChange={(next) => onChange?.(change<HTMLInputElement>("", next))}
      >
        <span className="ui-check-mark" aria-hidden="true">
          {props.role !== "switch" && (
            <svg viewBox="0 0 20 20" fill="none" focusable="false">
              <path pathLength="1" d="m5 10 3.15 3.15L15 6.3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          )}
        </span>
      </Control>
    );
  }
  if (type === "month") {
    return <MonthField label={label} value={String(value ?? "")} disabled={disabled || props.readOnly}
      onChange={(month) => onChange?.(change<HTMLInputElement>(month))} />;
  }
  if (type === "number")
    return (
      <NumberField
        aria-label={label}
        className={`ui-number ${className}`}
        value={value === "" || value == null ? NaN : Number(value)}
        minValue={props.min === undefined ? undefined : Number(props.min)}
        maxValue={props.max === undefined ? undefined : Number(props.max)}
        step={props.step === undefined ? 1 : Number(props.step)}
        isDisabled={disabled}
        isReadOnly={props.readOnly}
        onChange={(n) =>
          onChange?.(change<HTMLInputElement>(Number.isNaN(n) ? "" : String(n)))
        }
      >
        {showStepper ? (
          <Group className="ui-number-stepper">
            <Input className="ui-input" />
            <Button slot="increment" className="ui-number-step" aria-label={`增加 ${label}`}>
              <span aria-hidden="true">▴</span>
            </Button>
            <Button slot="decrement" className="ui-number-step" aria-label={`减少 ${label}`}>
              <span aria-hidden="true">▾</span>
            </Button>
          </Group>
        ) : (
          <Input className="ui-input" />
        )}
      </NumberField>
    );
  if (type === "time") {
    let time;
    try {
      time = value ? parseTime(String(value)) : null;
    } catch {
      time = null;
    }
    return (
      <div className={`ui-time-entry ${className}`}>
      <TimeField
        aria-label={label}
        className="ui-date"
        value={time}
        hourCycle={24}
        granularity="minute"
        isDisabled={disabled}
        isReadOnly={props.readOnly}
        onChange={(v) =>
          onChange?.(
            change<HTMLInputElement>(v ? v.toString().slice(0, 5) : ""),
          )
        }
      >
        <DateInput>{(segment) => <DateSegment segment={segment} />}</DateInput>
      </TimeField>
      <TimeDial label={label} value={String(value ?? "")} disabled={disabled || props.readOnly}
        onCommit={(time) => onChange?.(change<HTMLInputElement>(time))} />
      </div>
    );
  }
  if (type === "date" || type === "datetime-local") {
    let date;
    try {
      date = value
        ? type === "date"
          ? parseDate(String(value))
          : parseDateTime(String(value))
        : null;
    } catch {
      date = null;
    }
    const picker = (
      <DatePicker
        aria-label={label}
        className={`ui-date ${className}`}
        value={date}
        granularity={type === "date" ? "day" : "minute"}
        hourCycle={24}
        isDisabled={disabled}
        isReadOnly={props.readOnly}
        onChange={(v) =>
          onChange?.(change<HTMLInputElement>(v?.toString() ?? ""))
        }
      >
        <Group>
          <DateInput>
            {(segment) => <DateSegment segment={segment} />}
          </DateInput>
          <Button aria-label="打开日期选择"><MaterialIcon name="calendar" /></Button>
        </Group>
        <Popover className="ui-popover material-menu-popover">
          <Dialog>
            <Calendar>
              <header className="ui-calendar-header">
                <Button slot="previous" aria-label="上个月">
                  ‹
                </Button>
                <Heading />
                <Button slot="next" aria-label="下个月">
                  ›
                </Button>
              </header>
              <CalendarGrid>
                {(date) => <CalendarCell date={date} />}
              </CalendarGrid>
            </Calendar>
          </Dialog>
        </Popover>
      </DatePicker>
    );
    if (type === "date") return picker;
    return <div className="ui-time-entry">
      {picker}
      <TimeDial label={label} value={String(value ?? "")} disabled={disabled || props.readOnly}
        onCommit={(time) => {
          const day = date ? date.toString().slice(0, 10) : formatLocalDate(new Date());
          onChange?.(change<HTMLInputElement>(`${day}T${time}:00`));
        }} />
    </div>;
  }
  return (
    <Input
      {...props}
      type={type}
      value={value}
      disabled={disabled}
      onChange={onChange}
      className={`ui-input ${className}`}
    />
  );
}
export function AppTextarea(
  props: Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "popover" | "style"> & Pick<TextAreaProps, "style">,
) {
  return (
    <TextArea
      {...props}
      className={`ui-input ui-textarea ${props.className ?? ""}`}
    />
  );
}
type DialogActions = { dismiss(after?: () => void): void; requestClose(): Promise<void> };

export function AppDialog({
  open,
  title,
  onClose,
  beforeClose,
  children,
  drawer = false,
  className = "",
  role = "dialog",
}: {
  open: boolean;
  title: string;
  onClose(): void;
  beforeClose?(): boolean | Promise<boolean>;
  children: ReactNode | ((actions: DialogActions) => ReactNode);
  drawer?: boolean;
  className?: string;
  role?: "dialog" | "alertdialog";
}) {
  const [closing, setClosing] = useState(false);
  const closeAction = useRef<() => void>(null);
  const checkingClose = useRef(false);
  const modal = useRef<HTMLDivElement>(null);
  const lastContent = useRef<{ title: string; children: ReactNode }>(null);
  const { notify } = useFeedback();
  function dismiss(after = onClose) {
    if (closeAction.current) return;
    closeAction.current = after;
    setClosing(true);
  }
  async function requestClose() {
    if (closeAction.current || checkingClose.current) return;
    checkingClose.current = true;
    try {
      if (!beforeClose || await beforeClose()) dismiss();
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error));
    } finally {
      checkingClose.current = false;
    }
  }
  const content = typeof children === "function" ? children({ dismiss, requestClose }) : children;
  useLayoutEffect(() => {
    if (open) lastContent.current = { title, children: content };
  }, [open, title, content]);
  useLayoutEffect(() => {
    if (!closing) return;
    let canceled = false;
    const animations = modal.current?.getAnimations() ?? [];
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (canceled) return;
      const finish = closeAction.current;
      closeAction.current = null;
      setClosing(false);
      finish?.();
    });
    return () => { canceled = true; };
  }, [closing]);
  const visibleTitle = open ? title : lastContent.current?.title ?? title;
  return (
    <ModalOverlay
      className={`ui-overlay ${drawer ? "drawer" : ""}`}
      data-closing={closing || undefined}
      isOpen={open && !closing}
      isExiting={closing}
      isDismissable
      onOpenChange={(value) => {
        if (!value) void requestClose();
      }}
    >
      <Modal ref={modal} className={`ui-modal ${className}`} data-closing={closing || undefined}>
        <Dialog aria-label={visibleTitle} role={role}>
          <header className="ui-dialog-header">
            <Heading slot="title">{visibleTitle}</Heading>
            <AppButton variant="quiet" className="dialog-close" aria-label="关闭" onClick={requestClose}>
              <MaterialIcon name="close" />
            </AppButton>
          </header>
          {open ? content : lastContent.current?.children}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}
export function ActionMenu({
  label = "更多操作",
  items,
}: {
  label?: string;
  items: Array<{
    id: string;
    label: string;
    disabled?: boolean;
    danger?: boolean;
    action(): void;
  }>;
}) {
  return (
    <MenuTrigger>
      <Button className="ui-button quiet compact" aria-label={label}>
        •••
      </Button>
      <Popover className="ui-popover material-menu-popover">
        <Menu
          aria-label={label}
          className="ui-listbox"
          onAction={(id) => items.find((i) => i.id === id)?.action()}
        >
          {items.map((item) => (
            <MenuItem
              key={item.id}
              id={item.id}
              isDisabled={item.disabled}
              className={`ui-option ${item.danger ? "danger-text" : ""}`}
            >
              {item.label}
            </MenuItem>
          ))}
        </Menu>
      </Popover>
    </MenuTrigger>
  );
}
type Notice = {
  id: number;
  text: string;
  phase: "entering" | "ready" | "leaving";
  actionLabel?: string;
  action?: () => Promise<void>;
};
type ConfirmRequest = {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
};
const Feedback = createContext<{
  notify(
    text: string,
    action?: () => Promise<void>,
    actionLabel?: string,
  ): void;
  confirm(input: ConfirmRequest): Promise<boolean>;
}>({ notify() {}, confirm: async () => false });
export const useFeedback = () => useContext(Feedback);
const noticeDuration = 1_000;
export function UiProvider({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const nextNoticeId = useRef(0);
  const toast = useRef<HTMLDivElement>(null);
  const timerState = useRef({ id: 0, remaining: noticeDuration });
  const [confirmation, setConfirmation] = useState<
    (ConfirmRequest & { resolve(v: boolean): void }) | null
  >(null);
  const dismissNotice = useCallback((id: number) => {
    setNotice((current) => current?.id === id && current.phase !== "leaving" ? { ...current, phase: "leaving" } : current);
  }, []);
  useLayoutEffect(() => {
    if (!notice || notice.phase === "ready") return;
    let canceled = false;
    const animations = toast.current?.getAnimations() ?? [];
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (canceled) return;
      setNotice((current) => {
        if (current?.id !== notice.id || current.phase !== notice.phase) return current;
        return notice.phase === "entering" ? { ...current, phase: "ready" } : null;
      });
    });
    return () => { canceled = true; };
  }, [notice]);
  useEffect(() => {
    if (!notice || notice.phase !== "ready") return;
    if (timerState.current.id !== notice.id)
      timerState.current = { id: notice.id, remaining: noticeDuration };
    if (hovered || focused) return;
    const state = timerState.current;
    const start = performance.now();
    const t = setTimeout(() => dismissNotice(notice.id), state.remaining);
    return () => {
      clearTimeout(t);
      state.remaining = Math.max(
        0,
        state.remaining - (performance.now() - start),
      );
    };
  }, [notice, hovered, focused, dismissNotice]);
  const notify = useCallback(
    (text: string, action?: () => Promise<void>, actionLabel = "撤销") => {
      setHovered(false);
      setFocused(false);
      setNotice({ id: ++nextNoticeId.current, text, action, actionLabel, phase: "entering" });
    },
    [],
  );
  const confirm = useCallback(
    (input: ConfirmRequest) =>
      new Promise<boolean>((resolve) =>
        setConfirmation((previous) => {
          previous?.resolve(false);
          return { ...input, resolve };
        }),
      ),
    [],
  );
  return (
    <I18nProvider locale="zh-CN">
      <Feedback.Provider value={{ notify, confirm }}>
        {children}
        {notice && (
          <div
            key={notice.id}
            ref={toast}
            className="ui-toast"
            data-phase={notice.phase}
            inert={notice.phase === "leaving"}
            role="status"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false);
            }}
          >
            <span>{notice.text}</span>
            {notice.action && (
              <AppButton
                variant="quiet"
                onClick={async () => {
                  try {
                    await notice.action!();
                    dismissNotice(notice.id);
                  } catch (e) {
                    notify(e instanceof Error ? e.message : String(e));
                  }
                }}
              >
                {notice.actionLabel}
              </AppButton>
            )}
            <AppButton
              variant="quiet"
              aria-label="关闭提示"
              onClick={() => dismissNotice(notice.id)}
            >
              ×
            </AppButton>
          </div>
        )}
        <AppDialog
          open={Boolean(confirmation)}
          title={confirmation?.title ?? "确认"}
          onClose={() => {
            confirmation?.resolve(false);
            setConfirmation(null);
          }}
        >
          {({ dismiss, requestClose }) => <>
          <p>{confirmation?.message}</p>
          <div className="button-row">
            <AppButton
              variant="primary"
              onClick={() => dismiss(() => {
                confirmation?.resolve(true);
                setConfirmation(null);
              })}
            >
              {confirmation?.confirmLabel ?? "确认"}
            </AppButton>
            <AppButton
              onClick={requestClose}
            >
              {confirmation?.cancelLabel ?? "取消"}
            </AppButton>
          </div>
          </>}
        </AppDialog>
      </Feedback.Provider>
    </I18nProvider>
  );
}
