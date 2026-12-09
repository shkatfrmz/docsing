import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAuth } from "./auth.jsx";
import { safeNext } from "./api.js";
import Logo from "./components/Logo.jsx";
import Icon from "./components/Icon.jsx";
import SignaturePrompt from "./components/SignaturePrompt.jsx";
import { initialsOf } from "./lib/status.jsx";
import Landing from "./pages/Landing.jsx";
import Login from "./pages/Login.jsx";
import Signup from "./pages/Signup.jsx";
import Dashboard from "./pages/Dashboard.jsx";
import Mail from "./pages/Mail.jsx";
import Account from "./pages/Account.jsx";
import Contacts from "./pages/Contacts.jsx";
import AuthCallback from "./pages/AuthCallback.jsx";

// Pages that need the PDF engine load on demand, keeping the first page light.
const Prepare = lazy(() => import("./pages/Prepare.jsx"));
const Envelope = lazy(() => import("./pages/Envelope.jsx"));
const Sign = lazy(() => import("./pages/Sign.jsx"));
const Preview = lazy(() => import("./pages/Preview.jsx"));
const Admin = lazy(() => import("./pages/Admin.jsx"));

// Pages that show the left menu. Preparing and signing are full-width tasks.
const SHELL_PATHS = ["/app", "/mail", "/contacts", "/account", "/admin", "/envelope/", "/preview/"];

function useShell() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  return !!user && SHELL_PATHS.some((p) => pathname === p || (p.endsWith("/") && pathname.startsWith(p)));
}

function AccountMenu() {
  const nav = useNavigate();
  const { user, logout } = useAuth();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => {
      if (e.type === "keydown" && e.key !== "Escape") return;
      if (e.type === "mousedown" && ref.current && ref.current.contains(e.target)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  return (
    <div className="account-menu" ref={ref}>
      <button
        type="button"
        className="avatar-button"
        aria-label={`Account: ${user.name}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {initialsOf(user.name, user.email)}
      </button>
      {open && (
        <div className="menu" role="menu">
          <div className="menu-head">
            <strong>{user.name}</strong>
            <span>{user.email}</span>
          </div>
          <Link role="menuitem" className="menu-item" to="/account" onClick={() => setOpen(false)}>Account and signature</Link>
          <button
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={async () => {
              setOpen(false);
              await logout();
              nav("/");
            }}
          >
            Sign out
          </button>
        </div>
      )}
    </div>
  );
}

function Topbar() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  if (pathname.startsWith("/sign/")) return null;
  const home = pathname === "/";
  return (
    <header className="topbar">
      <Link to={user ? "/app" : "/"} className="brand">
        <Logo />
      </Link>
      {home && !user && (
        <nav className="nav-center" aria-label="Product">
          <a className="nav-link" href="#product">Why DocySign</a>
          <a className="nav-link" href="#how-it-works">How it works</a>
        </nav>
      )}
      <div className="nav-actions">
        {user ? (
          <AccountMenu />
        ) : (
          <>
            {pathname !== "/login" && <Link to="/login" className="btn btn-on-bar">Sign in</Link>}
          </>
        )}
      </div>
    </header>
  );
}

function SideNav() {
  const { pathname, search } = useLocation();
  const { user } = useAuth();
  const templates = pathname === "/app" && search.includes("view=templates");
  const items = [
    { to: "/app", label: "Home", icon: "home", active: (pathname === "/app" && !templates) || pathname.startsWith("/envelope/") || pathname.startsWith("/preview/") },
    { to: "/app?view=templates", label: "Templates", icon: "template", active: templates },
    { to: "/contacts", label: "Contacts", icon: "contacts", active: pathname === "/contacts" },
    { to: "/mail", label: "Mail", icon: "mail", active: pathname === "/mail" },
  ];
  return (
    <nav className="side-nav" aria-label="Main">
      {items.map((it) => (
        <Link key={it.label} to={it.to} className={`side-link ${it.active ? "active" : ""}`} aria-current={it.active ? "page" : undefined}>
          <Icon name={it.icon} />
          {it.label}
        </Link>
      ))}
      {user.role === "admin" && (
        <>
          <div className="side-sep" />
          <Link to="/admin" className={`side-link ${pathname === "/admin" ? "active" : ""}`} aria-current={pathname === "/admin" ? "page" : undefined}>
            <Icon name="settings" />
            Admin
          </Link>
        </>
      )}
    </nav>
  );
}

function RequireAuth({ children }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="page">Loading…</div>;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  return children;
}

function RequireAdmin({ children }) {
  const { user, ready } = useAuth();
  const loc = useLocation();
  if (!ready) return <div className="page">Loading…</div>;
  if (!user) return <Navigate to="/login" replace state={{ from: loc.pathname }} />;
  if (user.role !== "admin") return <Navigate to="/app" replace />;
  return children;
}

function GuestOnly({ children }) {
  const { user, ready } = useAuth();
  const [params] = useSearchParams();
  const next = params.get("next");
  if (!ready) return <div className="page">Loading…</div>;
  if (user) return <Navigate to={safeNext(next)} replace />;
  return children;
}

export default function App() {
  const shell = useShell();
  return (
    <>
      <Topbar />
      <div className={shell ? "app-shell" : undefined}>
      {shell && <SideNav />}
      <div className={shell ? "app-main" : undefined}>
      <Suspense fallback={<div className="page">Loading…</div>}>
      <Routes>
        <Route path="/" element={<Landing />} />
        <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
        <Route path="/signup" element={<GuestOnly><Signup /></GuestOnly>} />
        <Route path="/auth/callback" element={<AuthCallback />} />
        <Route path="/app" element={<RequireAuth><Dashboard /></RequireAuth>} />
        <Route path="/mail" element={<RequireAuth><Mail /></RequireAuth>} />
        <Route path="/account" element={<RequireAuth><Account /></RequireAuth>} />
        <Route path="/contacts" element={<RequireAuth><Contacts /></RequireAuth>} />
        <Route path="/admin" element={<RequireAdmin><Admin /></RequireAdmin>} />
        <Route path="/settings" element={<RequireAdmin><Navigate to="/admin" replace /></RequireAdmin>} />
        <Route path="/prepare/:id" element={<RequireAuth><Prepare /></RequireAuth>} />
        <Route path="/envelope/:id" element={<RequireAuth><Envelope /></RequireAuth>} />
        <Route path="/preview/:id" element={<RequireAuth><Preview /></RequireAuth>} />
        <Route path="/sign/:token" element={<Sign />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
      </div>
      </div>
      <SignaturePrompt />
    </>
  );
}
