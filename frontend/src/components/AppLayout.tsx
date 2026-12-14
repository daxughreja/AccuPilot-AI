import React, { useState } from 'react';
import { Link, NavLink, Outlet, useNavigate } from 'react-router-dom';
import {
  BarChart3,
  Bell,
  Bot,
  Building2,
  Calculator,
  CalendarDays,
  CheckSquare,
  Cpu,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  GitCompare,
  LayoutDashboard,
  LifeBuoy,
  LogOut,
  Menu,
  Moon,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext.tsx';
import { useTheme } from '../context/ThemeContext.tsx';

export function AppLayout() {
  const { user, office, membership, hasPermission, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const navigate = useNavigate();
  const [mobileOpen, setMobileOpen] = useState(false);

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const isSuperAdmin = user?.userType === 'SUPER_ADMIN';

  const navItems = isSuperAdmin
    ? [
        {
          to: '/super-admin',
          label: 'Platform Admin',
          icon: ShieldAlert,
          visible: true,
        },
      ]
    : [
    {
      to: membership?.role === 'CLIENT' ? '/portal' : '/dashboard',
      label: membership?.role === 'CLIENT' ? 'Client Portal' : 'Office Overview',
      icon: LayoutDashboard,
      visible: true,
    },
    {
      to: '/clients',
      label: 'Clients',
      icon: Building2,
      visible: membership?.role !== 'CLIENT' && hasPermission('clients.view'),
    },
    {
      to: '/documents',
      label: 'Documents & Requests',
      icon: FolderOpen,
      visible: membership?.role !== 'CLIENT' && hasPermission('documents.view'),
    },
    {
      to: '/extractions',
      label: 'AI Extractions',
      icon: Cpu,
      visible:
        membership?.role !== 'CLIENT' &&
        (hasPermission('documents.view') || hasPermission('audit.view')),
    },
    {
      to: '/audit',
      label: 'AI Audit Engine',
      icon: Sparkles,
      visible: membership?.role !== 'CLIENT' && hasPermission('audit.view'),
    },
    {
      to: '/gst',
      label: 'GST Assistant',
      icon: FileSpreadsheet,
      visible:
        membership?.role !== 'CLIENT' &&
        (hasPermission('audit.view') || hasPermission('reports.view')),
    },
    {
      to: '/itr',
      label: 'ITR Assistant',
      icon: Calculator,
      visible:
        membership?.role !== 'CLIENT' &&
        (hasPermission('audit.view') || hasPermission('reports.view') || hasPermission('clients.view')),
    },
    {
      to: '/bank-reconciliation',
      label: 'Bank Reconciliation',
      icon: GitCompare,
      visible:
        membership?.role !== 'CLIENT' &&
        (hasPermission('audit.view') || hasPermission('reports.view')),
    },
    {
      to: '/reports',
      label: 'Reports & Exports',
      icon: BarChart3,
      visible: membership?.role !== 'CLIENT' && hasPermission('reports.view'),
    },
    {
      to: '/calendar',
      label: 'Compliance Calendar',
      icon: CalendarDays,
      visible:
        membership?.role === 'CLIENT' ||
        hasPermission('reminders.view') ||
        hasPermission('tasks.view'),
    },
    {
      to: '/ai-assistant',
      label: 'AI Assistant',
      icon: Bot,
      visible: membership?.role !== 'CLIENT',
    },
    {
      to: '/tasks',
      label: 'Tasks',
      icon: CheckSquare,
      visible: membership?.role === 'CLIENT' || hasPermission('tasks.view'),
    },
    {
      to: '/reminders',
      label: 'Reminders & Alerts',
      icon: Bell,
      visible: true,
    },
    {
      to: '/portal/documents',
      label: 'My Documents',
      icon: FileText,
      visible: membership?.role === 'CLIENT',
    },
    {
      to: '/employees',
      label: 'Employees & Access',
      icon: Users,
      visible: hasPermission('employees.view') || membership?.role === 'CA_OWNER',
    },
    {
      to: '/settings',
      label: 'Office Settings',
      icon: Settings,
      visible: membership?.role === 'CA_OWNER' || hasPermission('settings.manage'),
    },
    {
      to: '/support',
      label: 'Support & Access',
      icon: LifeBuoy,
      visible: membership?.role === 'CA_OWNER',
    },
  ].filter((item) => item.visible);

  const SidebarContent = (
    <div className="flex h-full flex-col justify-between">
      <div>
        <Link
          to={isSuperAdmin ? '/super-admin' : membership?.role === 'CLIENT' ? '/portal' : '/dashboard'}
          className="flex items-center gap-2.5 border-b border-slate-200 px-5 py-4 dark:border-slate-800"
        >
          <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-sm">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div>
            <div className="text-sm font-bold tracking-tight text-slate-900 dark:text-white">
              AccuPilot AI
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">
              CA Office Platform
            </div>
          </div>
        </Link>

        {office && (
          <div className="mx-3 mt-4 rounded-lg border border-slate-200 bg-slate-50 p-3 dark:border-slate-800 dark:bg-slate-800/50">
            <div className="text-xs font-semibold uppercase tracking-wider text-slate-400">
              Private Office
            </div>
            <div className="mt-1 truncate text-sm font-semibold text-slate-900 dark:text-white">
              {office.name}
            </div>
            <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              FY {office.financialYear} · {office.timezone}
            </div>
          </div>
        )}

        <nav className="mt-4 space-y-1 px-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                onClick={() => setMobileOpen(false)}
                className={({ isActive }) =>
                  `flex items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors ${
                    isActive
                      ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300'
                      : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white'
                  }`
                }
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </NavLink>
            );
          })}
        </nav>
      </div>

      <div className="border-t border-slate-200 p-4 dark:border-slate-800">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-200">
            {user?.fullName?.slice(0, 2).toUpperCase() || 'CA'}
          </div>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium text-slate-900 dark:text-white">
              {user?.fullName}
            </div>
            <div className="flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
              <UserCheck className="h-3 w-3" />
              <span>{membership?.role || user?.userType}</span>
            </div>
          </div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          className="mt-3 flex w-full items-center justify-center gap-2 rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
        >
          <LogOut className="h-3.5 w-3.5" />
          Sign out
        </button>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 dark:bg-slate-950">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900 lg:block">
        {SidebarContent}
      </aside>

      {/* Mobile sidebar drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/60"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 w-64 bg-white dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-4 rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              aria-label="Close navigation"
            >
              <X className="h-5 w-5" />
            </button>
            {SidebarContent}
          </aside>
        </div>
      )}

      {/* Main area */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-slate-200 bg-white px-4 dark:border-slate-800 dark:bg-slate-900 lg:px-6">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 lg:hidden"
              aria-label="Open navigation"
            >
              <Menu className="h-5 w-5" />
            </button>
            <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
              One Platform. Every CA&apos;s Own Office.
            </span>
          </div>

          <button
            type="button"
            onClick={toggleTheme}
            className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            aria-label="Toggle color theme"
          >
            {theme === 'dark' ? (
              <>
                <Sun className="h-3.5 w-3.5 text-amber-400" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon className="h-3.5 w-3.5 text-indigo-600" />
                <span>Dark</span>
              </>
            )}
          </button>
        </header>

        <main className="flex-1 p-4 lg:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
