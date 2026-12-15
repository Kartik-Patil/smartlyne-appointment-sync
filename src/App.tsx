import { useEffect, useState } from "react";
import {
  Activity, CalendarDays, CheckCircle2, Clock3, LayoutDashboard, Link2,
  LogOut, Mail, Play, RefreshCw, ShieldCheck, TriangleAlert, XCircle
} from "lucide-react";

type Dashboard = {
  counts: { scheduled: number; conflicts: number; failed: number; upcoming: number };
  lastRun: any;
  account: { email: string } | null;
  authError: string | null;
  lastScanAt: string | null;
};
type FailedEmail = {
  id: number; gmail_message_id: string; sender: string | null;
  subject: string | null; received_at: string | null; status: string; error_message: string | null;
};
type CalendarEvent = {
  id: string; summary: string; start: string | null; end: string | null;
  isAllDay: boolean; location: string | null; meetingLink: string | null; busy: boolean;
};
type Appointment = {
  id: number; client_name: string; company_name: string | null;
  client_email: string | null; client_phone: string | null; appointment_type: string;
  starts_at: string; ends_at: string; status: string; meeting_link: string | null;
  conflict_event_summary: string | null;
};

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "include", ...init });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status})`);
  return data as T;
}

function formatDate(value?: string | null) {
  if (!value) return "—";
  return new Intl.DateTimeFormat("en-IN", {
    dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kolkata"
  }).format(new Date(value));
}

function Login({ onLogin }: { onLogin: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      await api("/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password }) });
      onLogin();
    } catch (err: any) { setError(err.message); }
    finally { setBusy(false); }
  }
  return <main className="login-shell">
    <div className="login-card">
      <div className="brand-mark">S</div>
      <p className="eyebrow">SMARTLYNE AUTOMATION</p>
      <h1>Appointment Sync</h1>
      <p className="muted">Sign in to monitor your Gmail and Calendar automation.</p>
      <form onSubmit={submit}>
        <label>Administrator password</label>
        <input type="password" value={password} onChange={e => setPassword(e.target.value)} autoFocus required />
        {error && <p className="error-text">{error}</p>}
        <button className="primary full" disabled={busy}>{busy ? "Signing in…" : "Sign in"}</button>
      </form>
      <p className="tiny muted">Private dashboard · Asia/Kolkata</p>
    </div>
  </main>;
}

function Stat({ label, value, icon: Icon, tone }: any) {
  return <div className="stat-card">
    <div className={`stat-icon ${tone}`}><Icon size={19} /></div>
    <div><div className="stat-value">{value ?? 0}</div><div className="stat-label">{label}</div></div>
  </div>;
}

export default function App() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(null);
  const [dashboard, setDashboard] = useState<Dashboard | null>(null);
  const [appointments, setAppointments] = useState<Appointment[]>([]);
  const [failedEmails, setFailedEmails] = useState<FailedEmail[]>([]);
  const [calendarEvents, setCalendarEvents] = useState<CalendarEvent[]>([]);
  const [runs, setRuns] = useState<any[]>([]);
  const [tab, setTab] = useState("overview");
  const [loading, setLoading] = useState(false);
  const [scanMessage, setScanMessage] = useState("");
  const [error, setError] = useState("");

  async function checkSession() {
    try {
      const result = await api<{ authenticated: boolean }>("/api/auth/session");
      setAuthenticated(result.authenticated);
    } catch { setAuthenticated(false); }
  }
  async function loadData() {
    setLoading(true); setError("");
    try {
      const [d, a, r] = await Promise.all([
        api<Dashboard>("/api/dashboard"),
        api<{ appointments: Appointment[]; failedEmails?: FailedEmail[]; calendarEvents?: CalendarEvent[] }>("/api/appointments"),
        api<{ runs: any[] }>("/api/runs")
      ]);
      setDashboard(d); setAppointments(a.appointments); setFailedEmails(a.failedEmails || []); setCalendarEvents(a.calendarEvents || []); setRuns(r.runs);
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }
  useEffect(() => { checkSession(); }, []);
  useEffect(() => { if (authenticated) loadData(); }, [authenticated]);

  async function scanNow() {
    setLoading(true); setScanMessage(""); setError("");
    try {
      const result: any = await api("/api/scan-now", { method: "POST" });
      setScanMessage(result.status === "skipped" ? result.reason : `Scan finished: ${result.scanned ?? 0} messages checked, ${result.scheduled ?? 0} scheduled, ${result.conflicts ?? 0} conflicts.`);
      await loadData();
    } catch (err: any) { setError(err.message); }
    finally { setLoading(false); }
  }
  async function logout() {
    await api("/api/auth/logout", { method: "POST" });
    setAuthenticated(false);
  }

  if (authenticated === null) return <div className="loading-screen">Loading SmartLyne Sync…</div>;
  if (!authenticated) return <Login onLogin={() => setAuthenticated(true)} />;

  const nav = [
    ["overview", LayoutDashboard, "Overview"],
    ["appointments", CalendarDays, "Appointments"],
    ["history", Activity, "Scan history"],
    ["integrations", Link2, "Integrations"]
  ] as const;

  return <div className="app-shell">
    <aside className="sidebar">
      <div className="brand"><div className="brand-mark small">S</div><div><strong>SmartLyne</strong><span>Appointment Sync</span></div></div>
      <div className="nav-caption">WORKSPACE</div>
      {nav.map(([id, Icon, label]) => <button key={id} className={`nav-item ${tab === id ? "active" : ""}`} onClick={() => setTab(id)}><Icon size={18}/>{label}</button>)}
      <div className="sidebar-bottom">
        <div className="sidebar-status"><span className={`status-dot ${dashboard?.account ? "online" : ""}`}></span><span>{dashboard?.account ? "Google connected" : "Google not connected"}</span></div>
        <button className="nav-item" onClick={logout}><LogOut size={18}/>Sign out</button>
      </div>
    </aside>

    <main className="main-area">
      <header className="topbar">
        <div><div className="eyebrow">SMARTLYNE / AUTOMATION</div><h1>{nav.find(n => n[0] === tab)?.[2]}</h1></div>
        <div className="top-actions">
          <button className="icon-button" onClick={loadData} title="Refresh"><RefreshCw size={17}/></button>
          <button className="primary" onClick={scanNow} disabled={loading}><Play size={15}/>{loading ? "Working…" : "Scan now"}</button>
        </div>
      </header>

      {error && <div className="alert danger"><TriangleAlert size={17}/>{error}</div>}
      {dashboard?.authError && <div className="alert danger"><TriangleAlert size={17}/><span>{dashboard.authError}</span></div>}
      {scanMessage && <div className="alert success"><CheckCircle2 size={17}/>{scanMessage}</div>}

      {tab === "overview" && <>
        <div className="welcome-row"><div><h2>Automation overview</h2><p className="muted">Your appointment pipeline at a glance.</p></div><span className="timezone-pill"><Clock3 size={14}/> Asia/Kolkata</span></div>
        <section className="stats-grid">
          <Stat label="Upcoming appointments" value={dashboard?.counts.upcoming} icon={CalendarDays} tone="blue"/>
          <Stat label="Scheduled" value={dashboard?.counts.scheduled} icon={CheckCircle2} tone="green"/>
          <Stat label="Calendar conflicts" value={dashboard?.counts.conflicts} icon={TriangleAlert} tone="amber"/>
          <Stat label="Processing failures" value={dashboard?.counts.failed} icon={XCircle} tone="red"/>
        </section>
        <section className="content-grid">
          <div className="panel">
            <div className="panel-heading"><div><h3>System status</h3><p className="muted">Integration and scheduler health</p></div><span className="live-pill">● Live</span></div>
            <div className="status-row"><div className="status-icon"><Mail size={18}/></div><div className="status-copy"><strong>Gmail</strong><span>{dashboard?.account?.email || "Not connected"}</span></div><span className={`tag ${dashboard?.account ? "tag-green" : "tag-amber"}`}>{dashboard?.account ? "Connected" : "Setup needed"}</span></div>
            <div className="status-row"><div className="status-icon"><CalendarDays size={18}/></div><div className="status-copy"><strong>Google Calendar</strong><span>Primary calendar · 45-minute events</span></div><span className={`tag ${dashboard?.account ? "tag-green" : "tag-amber"}`}>{dashboard?.account ? "Ready" : "Pending"}</span></div>
            <div className="status-row"><div className="status-icon"><ShieldCheck size={18}/></div><div className="status-copy"><strong>Hourly schedule</strong><span>Vercel Schedules · every hour</span></div><span className="tag tag-blue">Configured</span></div>
          </div>
          <div className="panel">
            <div className="panel-heading"><div><h3>Latest scan</h3><p className="muted">Most recent processing run</p></div><Activity size={18} className="muted-icon"/></div>
            <div className="latest-time">{formatDate(dashboard?.lastRun?.started_at)}</div>
            <div className="latest-meta"><span className={`tag ${dashboard?.lastRun?.status === "completed" ? "tag-green" : "tag-amber"}`}>{dashboard?.lastRun?.status || "No scans yet"}</span><span className="muted tiny">{dashboard?.lastRun?.trigger_source || "—"} trigger</span></div>
            <div className="mini-metrics"><div><strong>{dashboard?.lastRun?.messages_found ?? 0}</strong><span>Emails</span></div><div><strong>{dashboard?.lastRun?.appointments_created ?? 0}</strong><span>Events</span></div><div><strong>{dashboard?.lastRun?.conflicts_found ?? 0}</strong><span>Conflicts</span></div></div>
          </div>
        </section>
        <section className="panel">
          <div className="panel-heading"><div><h3>Recent appointments</h3><p className="muted">Latest appointments from matching emails</p></div><button className="text-button" onClick={() => setTab("appointments")}>View all →</button></div>
          <AppointmentTable rows={appointments.slice(0, 5)}/>
        </section>
      </>}

      {tab === "appointments" && <>
        <section className="panel"><div className="panel-heading"><div><h3>Synced email appointments</h3><p className="muted">Latest 100 processed appointment messages</p></div></div><AppointmentTable rows={appointments}/></section>
        <section className="panel">
          <div className="panel-heading"><div><h3>Google Calendar events</h3><p className="muted">Existing primary calendar events (last 7 days to next 60 days)</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>Event</th><th>Start (IST)</th><th>End (IST)</th><th>Availability</th></tr></thead><tbody>
            {calendarEvents.map(ev => <tr key={ev.id}>
              <td><strong>{ev.summary}</strong><small>{ev.meetingLink || ev.location || "Primary calendar"}</small></td>
              <td>{ev.isAllDay ? `${ev.start} (All day)` : formatDate(ev.start)}</td>
              <td>{ev.isAllDay ? `${ev.end}` : formatDate(ev.end)}</td>
              <td><span className={`tag ${ev.busy ? "tag-amber" : "tag-blue"}`}>{ev.busy ? "Busy" : "Free"}</span></td>
            </tr>)}
            {!calendarEvents.length && <EmptyRow text="No existing Google Calendar events found in this window." cols={4}/>}
          </tbody></table></div>
        </section>
        {failedEmails.length > 0 && <section className="panel">
          <div className="panel-heading"><div><h3>Needs review / failed emails</h3><p className="muted">Messages that could not be parsed or scheduled</p></div></div>
          <div className="table-wrap"><table><thead><tr><th>Subject</th><th>Received (IST)</th><th>Error</th></tr></thead><tbody>
            {failedEmails.map(item => <tr key={item.id}>
              <td><strong>{item.subject || "(No subject)"}</strong><small>{item.sender || "Unknown sender"}</small></td>
              <td>{formatDate(item.received_at)}</td>
              <td><StatusTag status={item.status}/><small className="conflict-hint">{item.error_message || "Processing failed"}</small></td>
            </tr>)}
          </tbody></table></div>
        </section>}
      </>}
      {tab === "history" && <section className="panel"><div className="panel-heading"><div><h3>Scan history</h3><p className="muted">Scheduled and manual processing runs</p></div></div>
        <div className="table-wrap"><table><thead><tr><th>Started</th><th>Trigger</th><th>Status</th><th>Emails</th><th>Events</th><th>Conflicts</th><th>Errors</th></tr></thead><tbody>
          {runs.map(run => <tr key={run.id}><td>{formatDate(run.started_at)}</td><td>{run.trigger_source}</td><td><StatusTag status={run.status}/></td><td>{run.messages_found}</td><td>{run.appointments_created}</td><td>{run.conflicts_found}</td><td>{run.errors}</td></tr>)}
          {!runs.length && <EmptyRow text="No scan runs recorded yet." cols={7}/>}
        </tbody></table></div>
      </section>}
      {tab === "integrations" && <section className="panel integration-panel">
        <div className="panel-heading"><div><h3>Google account connection</h3><p className="muted">Connect the mailbox used for SmartLyne appointment assignments.</p></div></div>
        <div className="integration-card"><div className="integration-logo"><Mail size={24}/></div><div className="integration-info"><strong>Gmail + Google Calendar</strong><span>{dashboard?.account?.email || "No Google account connected"}</span><small>Read appointment emails, check calendar availability, create events and send conflict notifications.</small></div><span className={`tag ${dashboard?.account ? "tag-green" : "tag-amber"}`}>{dashboard?.account ? "Connected" : "Not connected"}</span></div>
        <a className="primary link-button" href="/api/auth/google"><Link2 size={16}/> {dashboard?.account ? "Reconnect Google account" : "Connect Google account"}</a>
        <div className="note"><ShieldCheck size={17}/><span>Google refresh tokens are encrypted before storage. The browser never receives OAuth tokens.</span></div>
        <div className="note"><Clock3 size={17}/><span>Hourly scans run in Vercel's managed schedule service. Your computer does not need to remain on.</span></div>
      </section>}
      <footer>SmartLyne Appointment Sync <span>·</span> Private operations dashboard</footer>
    </main>
  </div>;
}

function StatusTag({ status }: { status: string }) {
  const cls = status === "scheduled" || status === "completed" ? "tag-green" : status === "conflict" || status === "partial" ? "tag-amber" : status === "failed" ? "tag-red" : "tag-blue";
  return <span className={`tag ${cls}`}>{status}</span>;
}
function AppointmentTable({ rows }: { rows: Appointment[] }) {
  return <div className="table-wrap"><table><thead><tr><th>Client</th><th>Appointment</th><th>Date & time (IST)</th><th>Contact</th><th>Status</th></tr></thead><tbody>
    {rows.map(row => <tr key={row.id}>
      <td><strong>{row.client_name}</strong><small>{row.company_name || "Company not provided"}</small></td>
      <td>{row.appointment_type}</td><td>{formatDate(row.starts_at)}</td>
      <td><span>{row.client_email || "—"}</span><small>{row.client_phone || ""}</small></td>
      <td><StatusTag status={row.status}/>{row.conflict_event_summary && <small className="conflict-hint">{row.conflict_event_summary}</small>}</td>
    </tr>)}
    {!rows.length && <EmptyRow text="No appointments found yet." cols={5}/>}
  </tbody></table></div>;
}
function EmptyRow({ text, cols }: { text: string; cols: number }) {
  return <tr><td colSpan={cols} className="empty-cell">{text}</td></tr>;
}
