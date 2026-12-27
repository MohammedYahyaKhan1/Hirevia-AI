import React, { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  BarChart3,
  Bell,
  BookOpenCheck,
  BriefcaseBusiness,
  Building2,
  CalendarDays,
  Clock3,
  Columns3,
  FileSearch,
  FileText,
  GraduationCap,
  LayoutDashboard,
  LogOut,
  Menu,
  Mic,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Puzzle,
  Settings,
  ShieldCheck,
  Sparkles,
  Sun,
  Trophy,
  UserRound,
  X,
} from "lucide-react";
import { BrandLogo } from "./brand-logo.jsx";
import { GlobalSearch } from "./global-search.jsx";
import { saveThemePreference } from "./appearance.jsx";

const PAGE_LABELS = {
  applications: "Dashboard",
  campus: "Campus Placements",
  officer: "Placement Officer Dashboard",
  admin: "Admin Dashboard",
  prep: "Interview Preparation",
  mockInterviews: "AI Mock Interviews",
  coverLetters: "Cover Letter Generator",
  skillGap: "Skill Gap Analysis",
  careerFeedback: "AI Career Feedback",
  analyzer: "AI Resume Analyzer",
  documents: "Document Management",
  emailUpdates: "Email Application Updates",
  notifications: "Notifications",
  reminders: "Reminders",
  interviews: "Interview Calendar",
  goals: "Application Goals",
  analytics: "Placement Analytics",
  jobs: "Job Listings",
  recommendations: "Job Recommendations",
  companies: "Company Profiles & Interview Experiences",
  offers: "Offer Comparison",
  extension: "Browser Extension",
  security: "Security",
  settings: "Profile & Preferences",
  notFound: "Page Not Found",
};

const PAGE_PARENTS = {
  mockInterviews: [{ label: "Interview Preparation", view: "prep" }],
};

const NAV_GROUPS = [
  {
    label: "Overview",
    items: [
      { label: "Dashboard", view: "applications", Icon: LayoutDashboard },
      { label: "Analytics", view: "analytics", Icon: BarChart3 },
    ],
  },
  {
    label: "Application management",
    items: [
      { label: "Kanban board", board: true, Icon: Columns3 },
      { label: "Job listings", view: "jobs", Icon: BriefcaseBusiness },
      { label: "Campus placements", view: "campus", Icon: GraduationCap },
      { label: "Companies & experiences", view: "companies", Icon: Building2 },
      { label: "Offer comparison", view: "offers", Icon: Trophy },
    ],
  },
  {
    label: "AI career tools",
    items: [
      { label: "Resume analyzer", view: "analyzer", Icon: FileSearch },
      { label: "Cover letters", view: "coverLetters", Icon: FileText },
      { label: "Skill gap analysis", view: "skillGap", Icon: BookOpenCheck },
      { label: "Career feedback", view: "careerFeedback", Icon: Sparkles },
      { label: "Recommendations", view: "recommendations", Icon: Sparkles },
    ],
  },
  {
    label: "Preparation",
    items: [
      { label: "Interview preparation", view: "prep", Icon: GraduationCap },
      { label: "Mock interviews", view: "mockInterviews", Icon: Mic },
      { label: "Interview calendar", view: "interviews", Icon: CalendarDays },
    ],
  },
  {
    label: "Productivity",
    items: [
      { label: "Reminders", view: "reminders", Icon: Clock3 },
      { label: "Notifications", view: "notifications", Icon: Bell },
      { label: "Email updates", view: "emailUpdates", Icon: Bell },
      { label: "Documents", view: "documents", Icon: FileText },
      { label: "Application goals", view: "goals", Icon: Trophy },
    ],
  },
  {
    label: "Account",
    items: [
      { label: "Profile & preferences", view: "settings", Icon: UserRound },
      { label: "Security", view: "security", Icon: ShieldCheck },
      { label: "Browser extension", view: "extension", Icon: Puzzle },
    ],
  },
];

function readCollapsedPreference() {
  try {
    return localStorage.getItem("hirevia-sidebar-collapsed") === "true";
  } catch (error) {
    console.warn("Could not read the sidebar preference.", error);
    return false;
  }
}

function useDismissOnOutsideOrEscape(ref, open, onClose) {
  useEffect(() => {
    if (!open) return undefined;
    function dismiss(event) {
      if (event.type === "keydown" && event.key === "Escape") {
        onClose();
      } else if (event.type === "pointerdown" && !ref.current?.contains(event.target)) {
        onClose();
      }
    }
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", dismiss);
    };
  }, [open, onClose, ref]);
}

function NotificationMenu({ state, onNavigate }) {
  const [open, setOpen] = useState(false);
  const menuRef = useRef(null);
  const close = React.useCallback(() => setOpen(false), []);
  useDismissOnOutsideOrEscape(menuRef, open, close);
  const items = (state?.items || []).filter(n => !n.archived);

  function openNotification(item) {
    if (!item.readAt) state.markRead(item.id);
    close();
    state.setPreview(item.id);
    onNavigate("notifications");
  }

  return (
    <div className="notification-menu" ref={menuRef}>
      <button
        type="button"
        className="topbar-icon-button"
        aria-label={state?.unreadCount ? `Notifications, ${state.unreadCount} unread` : "Notifications"}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(value => !value)}
      >
        <Bell size={18} aria-hidden="true" />
        {state?.unreadCount > 0 && <span className="topbar-notification-count">{state.unreadCount > 99 ? "99+" : state.unreadCount}</span>}
      </button>
      {open && (
        <section className="notification-popover" role="dialog" aria-label="Recent notifications">
          <div className="notification-popover-header">
            <strong>Notifications</strong>
            <button type="button" className="topbar-icon-button" aria-label="Close notifications" onClick={close}>
              <X size={16} aria-hidden="true" />
            </button>
          </div>
          {state?.error && <p role="alert">{state.error}</p>}
          {state?.loading && !items.length ? (
            <p role="status" className="muted">Loading notifications...</p>
          ) : !items.length ? (
            <p role="status" className="muted notification-empty">No notifications yet.</p>
          ) : (
            <ul className="notification-preview-list">
              {items.slice(0, 5).map(item => (
                <li key={item.id} className={item.readAt ? "" : "unread"}>
                  <button type="button" className="notification-preview-content" onClick={() => openNotification(item)}>
                    <strong>{item.demo && "Demo / "}{item.title}</strong>
                    <span>{item.body}</span>
                  </button>
                  {!item.readAt && (
                    <button
                      type="button"
                      className="notification-mark-read"
                      aria-label={`Mark "${item.title}" as read`}
                      onClick={() => state.markRead(item.id)}
                    >
                      Mark read
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {state?.unreadCount > 0 && (
            <button type="button" className="notification-mark-all" onClick={state.markAllRead}>
              Mark all read
            </button>
          )}
          <button type="button" className="notification-view-all" onClick={() => { close(); onNavigate("notifications"); }}>
            View all notifications
          </button>
        </section>
      )}
    </div>
  );
}

export function BackToDashboard({ onNavigate, dashboardView = "applications" }) {
  return (
    <button
      type="button"
      className="back-to-dashboard"
      onClick={() => onNavigate(dashboardView)}
    >
      <ArrowLeft size={17} aria-hidden="true" />
      <span>Back to Dashboard</span>
    </button>
  );
}

export function AuthenticatedLayout({
  view,
  onNavigate,
  onBoardView,
  user,
  canOfficer = false,
  canAdmin = false,
  busy = false,
  onLogout,
  notifications,
  children,
  showBack = false,
  dateLabel,
}) {
  const [collapsed, setCollapsed] = useState(readCollapsedPreference);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [profileOpen, setProfileOpen] = useState(false);
  const [theme, setTheme] = useState(() => {
    try {
      return localStorage.getItem("shortlane-theme") || "system";
    } catch (error) {
      console.warn("Could not read the theme preference.", error);
      return "system";
    }
  });
  const [storageNotice, setStorageNotice] = useState("");
  const profileRef = useRef(null);
  const closeProfile = React.useCallback(() => setProfileOpen(false), []);
  useDismissOnOutsideOrEscape(profileRef, profileOpen, closeProfile);
  const currentLabel = PAGE_LABELS[view] || "Dashboard";
  const initials = (user?.email || "H").slice(0, 1).toUpperCase();
  const crumbs = [
    { label: "Dashboard", view: "applications" },
    ...(PAGE_PARENTS[view] || []),
    { label: currentLabel },
  ];

  useEffect(() => {
    function syncTheme(event) {
      if (event.key !== "shortlane-theme" && event.key !== null) return;
      setTheme(event.newValue || "system");
    }
    function syncLocalTheme(event) {
      setTheme(event.detail);
    }
    window.addEventListener("storage", syncTheme);
    window.addEventListener("hirevia-theme-change", syncLocalTheme);
    return () => {
      window.removeEventListener("storage", syncTheme);
      window.removeEventListener("hirevia-theme-change", syncLocalTheme);
    };
  }, []);

  useEffect(() => {
    function closeDrawer(event) {
      if (event.key === "Escape") setMobileOpen(false);
    }
    window.addEventListener("keydown", closeDrawer);
    return () => window.removeEventListener("keydown", closeDrawer);
  }, []);

  function setCollapsedPreference(value) {
    setCollapsed(value);
    try {
      localStorage.setItem("hirevia-sidebar-collapsed", String(value));
    } catch (error) {
      console.error("Could not save the sidebar preference.", error);
      setStorageNotice("Sidebar preference could not be saved in this browser.");
    }
  }

  function toggleSidebar() {
    if (window.matchMedia("(max-width: 800px)").matches) {
      setMobileOpen(value => !value);
      return;
    }
    setCollapsedPreference(!collapsed);
  }

  function toggleTheme() {
    const next = theme === "dark" ? "light" : "dark";
    const notice = saveThemePreference(next);
    setTheme(next);
    setStorageNotice(notice);
  }

  function navigateFromMenu(target) {
    setMobileOpen(false);
    setProfileOpen(false);
    onNavigate(target);
  }

  const appNav = (
    <nav className="app-sidebar-nav" aria-label="Main navigation">
      {NAV_GROUPS.map(group => (
        <section className="app-nav-group" key={group.label}>
          <h2>{group.label}</h2>
          {group.items.map(({ label, view: target, board, Icon }) => {
            const active = board ? view === "applications" && window.location.hash === "#board" : view === target;
            return (
              <button
                type="button"
                key={label}
                className={"app-nav-item" + (active ? " active" : "")}
                aria-current={active ? "page" : undefined}
                title={collapsed ? label : undefined}
                onClick={() => {
                  if (board) {
                    setMobileOpen(false);
                    onBoardView();
                  } else {
                    navigateFromMenu(target);
                  }
                }}
              >
                <Icon size={18} aria-hidden="true" />
                <span className="sidebar-label">{label}</span>
              </button>
            );
          })}
        </section>
      ))}
      {(canOfficer || canAdmin) && (
        <section className="app-nav-group">
          <h2>Placement management</h2>
          {canOfficer && (
            <button type="button" className={"app-nav-item" + (view === "officer" ? " active" : "")}
              aria-current={view === "officer" ? "page" : undefined} title={collapsed ? "Officer dashboard" : undefined}
              onClick={() => navigateFromMenu("officer")}>
              <Building2 size={18} aria-hidden="true" /><span className="sidebar-label">Officer dashboard</span>
            </button>
          )}
          {canAdmin && (
            <button type="button" className={"app-nav-item" + (view === "admin" ? " active" : "")}
              aria-current={view === "admin" ? "page" : undefined} title={collapsed ? "Admin dashboard" : undefined}
              onClick={() => navigateFromMenu("admin")}>
              <Settings size={18} aria-hidden="true" /><span className="sidebar-label">Admin dashboard</span>
            </button>
          )}
        </section>
      )}
    </nav>
  );

  return (
    <div className={"app-shell" + (collapsed ? " is-collapsed" : "") + (mobileOpen ? " mobile-open" : "")}>
      <aside className="app-sidebar" aria-label="Hirevia AI workspace">
        <div className="app-sidebar-brand">
          <button type="button" className="brand-home" aria-label="Hirevia AI dashboard" onClick={() => navigateFromMenu("applications")}>
            <BrandLogo />
          </button>
          <button type="button" className="sidebar-mobile-close" aria-label="Close navigation" onClick={() => setMobileOpen(false)}>
            <X size={19} aria-hidden="true" />
          </button>
        </div>
        {appNav}
        <div className="app-sidebar-footer">
          <span className="app-avatar" aria-hidden="true">{initials}</span>
          <span className="sidebar-label app-sidebar-user">{user?.email || "Signed in"}</span>
          <button type="button" className="sidebar-profile-link" title="Open profile settings" aria-label="Open profile settings"
            onClick={() => navigateFromMenu("settings")}>
            <UserRound size={17} aria-hidden="true" />
          </button>
        </div>
      </aside>
      {mobileOpen && <button type="button" className="app-sidebar-scrim" aria-label="Close navigation" onClick={() => setMobileOpen(false)} />}
      <div className="app-main">
        <header className="app-topbar">
          <div className="app-topbar-inner">
            <button type="button" className="topbar-icon-button sidebar-toggle" aria-label={mobileOpen ? "Close navigation" : collapsed ? "Expand navigation" : "Collapse navigation"}
              aria-expanded={mobileOpen} onClick={toggleSidebar}>
              {mobileOpen ? <X size={19} aria-hidden="true" /> : window.matchMedia("(max-width: 800px)").matches ? <Menu size={19} aria-hidden="true" /> : collapsed ? <PanelLeftOpen size={19} aria-hidden="true" /> : <PanelLeftClose size={19} aria-hidden="true" />}
            </button>
            <div className="topbar-context">
              <strong>{currentLabel}</strong>
              {dateLabel && <span>{dateLabel}</span>}
            </div>
            <div className="topbar-actions">
              <GlobalSearch onNavigate={navigateFromMenu} />
              {notifications?.toast && <div className="inbox-toast" role="status">{notifications.toast}</div>}
              <NotificationMenu state={notifications} onNavigate={navigateFromMenu} />
              <button type="button" className="topbar-icon-button" onClick={toggleTheme}
                aria-label={theme === "dark" ? "Switch to light mode" : "Switch to dark mode"} aria-pressed={theme === "dark"}>
                {theme === "dark" ? <Moon size={18} aria-hidden="true" /> : <Sun size={18} aria-hidden="true" />}
              </button>
              <div className="profile-menu" ref={profileRef}>
                <button type="button" className="profile-trigger" aria-haspopup="menu" aria-expanded={profileOpen}
                  onClick={() => setProfileOpen(value => !value)}>
                  <span className="app-avatar">{initials}</span>
                  <span className="profile-trigger-email">{user?.email}</span>
                </button>
                {profileOpen && (
                  <div className="profile-popover" role="menu" aria-label="Account menu">
                    <p className="profile-menu-email">{user?.email}</p>
                    <button type="button" role="menuitem" onClick={() => navigateFromMenu("settings")}>
                      <UserRound size={16} aria-hidden="true" /> My profile
                    </button>
                    <button type="button" role="menuitem" onClick={() => navigateFromMenu("security")}>
                      <ShieldCheck size={16} aria-hidden="true" /> Security
                    </button>
                    <button type="button" role="menuitem" disabled={busy} onClick={onLogout}>
                      <LogOut size={16} aria-hidden="true" /> {busy ? "Signing out..." : "Sign out"}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </header>
        <div className="app-workspace">
          <div className="wrap app-page-tools">
            {showBack && <BackToDashboard onNavigate={navigateFromMenu} />}
            <nav aria-label="Breadcrumb">
              <ol className="breadcrumbs">
                {crumbs.map((crumb, index) => (
                  <li key={`${crumb.label}-${index}`}>
                    {index < crumbs.length - 1 ? (
                      <button type="button" onClick={() => navigateFromMenu(crumb.view)}>{crumb.label}</button>
                    ) : (
                      <span aria-current="page">{crumb.label}</span>
                    )}
                  </li>
                ))}
              </ol>
            </nav>
          </div>
          {storageNotice && <p className="app-storage-notice" role="status">{storageNotice}</p>}
          <div className="app-content">{children}</div>
        </div>
      </div>
    </div>
  );
}

export function AuthenticatedPage(props) {
  return (
    <AuthenticatedLayout {...props} showBack>
      <div className="app-page">{props.children}</div>
    </AuthenticatedLayout>
  );
}
