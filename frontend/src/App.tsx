import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppLayout } from './components/AppLayout.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';
import { ThemeProvider } from './context/ThemeContext.tsx';
import {
  AcceptInvitePage,
  ForgotPasswordPage,
  LoginPage,
  RegisterOfficePage,
  ResetPasswordPage,
} from './pages/AuthPages.tsx';
import { AiAssistantPage } from './pages/AiAssistantPage.tsx';
import { AuditEnginePage } from './pages/AuditEnginePage.tsx';
import { BankReconciliationPage } from './pages/BankReconciliationPage.tsx';
import { ClientPortalPage } from './pages/ClientPortalPage.tsx';
import { ClientsPage } from './pages/ClientsPage.tsx';
import { ComplianceCalendarPage } from './pages/ComplianceCalendarPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { DocumentsPage } from './pages/DocumentsPage.tsx';
import { EmployeesPage } from './pages/EmployeesPage.tsx';
import { ExtractionsPage } from './pages/ExtractionsPage.tsx';
import { GstAssistantPage } from './pages/GstAssistantPage.tsx';
import { ItrAssistantPage } from './pages/ItrAssistantPage.tsx';
import { OfficeSettingsPage } from './pages/OfficeSettingsPage.tsx';
import { RemindersPage } from './pages/RemindersPage.tsx';
import { ReportsPage } from './pages/ReportsPage.tsx';
import { SuperAdminPage } from './pages/SuperAdminPage.tsx';
import { SupportRequestsPage } from './pages/SupportRequestsPage.tsx';
import { TasksPage } from './pages/TasksPage.tsx';

function RoleHomeRedirect() {
  const { user, membership, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.userType === 'SUPER_ADMIN') return <Navigate to="/super-admin" replace />;
  if (membership?.role === 'CLIENT') return <Navigate to="/portal" replace />;
  return <DashboardPage />;
}

function SuperAdminOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.userType !== 'SUPER_ADMIN') return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

function OfficeStaffOnlyRoute({ children }: { children: React.ReactNode }) {
  const { user, membership, loading } = useAuth();
  if (loading) return null;
  if (!user) return <Navigate to="/login" replace />;
  if (user.userType === 'SUPER_ADMIN') return <Navigate to="/super-admin" replace />;
  if (membership?.role === 'CLIENT') return <Navigate to="/portal" replace />;
  return <>{children}</>;
}

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center text-sm text-slate-500">
        Verifying session...
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

export function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/register" element={<RegisterOfficePage />} />
            <Route path="/forgot-password" element={<ForgotPasswordPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/accept-invite" element={<AcceptInvitePage />} />

            <Route
              element={
                <ProtectedRoute>
                  <AppLayout />
                </ProtectedRoute>
              }
            >
              <Route path="/dashboard" element={<RoleHomeRedirect />} />
              <Route path="/clients" element={<OfficeStaffOnlyRoute><ClientsPage /></OfficeStaffOnlyRoute>} />
              <Route path="/documents" element={<OfficeStaffOnlyRoute><DocumentsPage /></OfficeStaffOnlyRoute>} />
              <Route path="/extractions" element={<OfficeStaffOnlyRoute><ExtractionsPage /></OfficeStaffOnlyRoute>} />
              <Route path="/audit" element={<OfficeStaffOnlyRoute><AuditEnginePage /></OfficeStaffOnlyRoute>} />
              <Route path="/gst" element={<OfficeStaffOnlyRoute><GstAssistantPage /></OfficeStaffOnlyRoute>} />
              <Route path="/itr" element={<OfficeStaffOnlyRoute><ItrAssistantPage /></OfficeStaffOnlyRoute>} />
              <Route path="/bank-reconciliation" element={<OfficeStaffOnlyRoute><BankReconciliationPage /></OfficeStaffOnlyRoute>} />
              <Route path="/reports" element={<OfficeStaffOnlyRoute><ReportsPage /></OfficeStaffOnlyRoute>} />
              <Route path="/calendar" element={<ComplianceCalendarPage />} />
              <Route path="/ai-assistant" element={<OfficeStaffOnlyRoute><AiAssistantPage /></OfficeStaffOnlyRoute>} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/reminders" element={<RemindersPage />} />
              <Route path="/employees" element={<OfficeStaffOnlyRoute><EmployeesPage /></OfficeStaffOnlyRoute>} />
              <Route path="/settings" element={<OfficeStaffOnlyRoute><OfficeSettingsPage /></OfficeStaffOnlyRoute>} />
              <Route path="/support" element={<OfficeStaffOnlyRoute><SupportRequestsPage /></OfficeStaffOnlyRoute>} />
              <Route
                path="/super-admin"
                element={
                  <SuperAdminOnlyRoute>
                    <SuperAdminPage />
                  </SuperAdminOnlyRoute>
                }
              />
              <Route path="/portal" element={<ClientPortalPage />} />
              <Route path="/portal/documents" element={<ClientPortalPage />} />
            </Route>

            <Route path="*" element={<RoleHomeRedirect />} />
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
