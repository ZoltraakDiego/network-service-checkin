const paths = {
  home: "M3 10.5 12 3l9 7.5M5.5 9.5V21h13V9.5M10 21v-6h4v6",
  calendar: "M7.5 3v5m9-5v5M4 10h16m-12 4h2m4 0h2m-8 3.5h2M5.5 5.5h13a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2Z",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0Zm-9-5v5l3 2",
  swap: "M4 8h15m-4-4 4 4-4 4m5 4H5m4-4-4 4 4 4",
  download: "M12 3v12m-4-4 4 4 4-4M5 15v4a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-4",
  folder: "M3 18V6a2 2 0 0 1 2-2h4l2.5 3H19a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z",
  settings: "M10 3l-.6 2.1-1.8 1-2.1-.6-2 3.4 1.6 1.5v2.1l-1.6 1.5 2 3.5 2.1-.6 1.8 1 .6 2.1h4l.6-2.1 1.8-1 2.1.6 2-3.5-1.6-1.5v-2.1l1.6-1.5-2-3.4-2.1.6-1.8-1L14 3ZM15 11.5a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z",
  history: "M3 12a9 9 0 1 1 3 6.7M3 6.5V12h5.5m3.5-4.5v5l3 1.8",
  palette: "M12 3a9 9 0 1 0 0 18h1.4a1.8 1.8 0 0 0 1.4-2.8 1.8 1.8 0 0 1 1.4-2.9h1.3a3.5 3.5 0 0 0 3.5-3.6C21 7 17 3 12 3ZM7.2 10h.01m3.4-3.1h.01m4.3.7h.01m2.3 3.5h.01",
  check: "m5 12 4 4 10-10",
  chevron: "m7 9.5 5 5 5-5",
  bell: "M18.5 9.5a6.5 6.5 0 0 0-13 0c0 6-2 6-2 7.5h17c0-1.5-2-1.5-2-7.5ZM10 20a2.4 2.4 0 0 0 4 0",
  close: "m6.5 6.5 11 11m0-11-11 11",
  rail: "M5 4.5h14a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-11a2 2 0 0 1 2-2ZM8.5 4.5v15",
};

export function MaterialIcon({ name, className = "" }: { name: keyof typeof paths; className?: string }) {
  return (
    <svg className={`material-icon ${className}`} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={paths[name]} />
      {name === "rail" && <path className="rail-toggle-arrow" d="m16.5 8.5-3.5 3.5 3.5 3.5" />}
    </svg>
  );
}
