import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { RealtimeProvider } from '@/context/RealtimeContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { ToastProvider } from '@/context/ToastContext';
import { AppShell } from '@/components/AppShell';
import { InstallAppBanner } from '@/components/InstallAppBanner';
import { LoginPage } from '@/pages/LoginPage';

const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const CeoPage = lazy(() => import('@/pages/CeoPage').then((m) => ({ default: m.CeoPage })));
const ProjectsPage = lazy(() => import('@/pages/ProjectsPage').then((m) => ({ default: m.ProjectsPage })));
const ProjectDetailPage = lazy(() => import('@/pages/ProjectDetailPage').then((m) => ({ default: m.ProjectDetailPage })));
const TasksPage = lazy(() => import('@/pages/TasksPage').then((m) => ({ default: m.TasksPage })));
const PeoplePage = lazy(() => import('@/pages/PeoplePage').then((m) => ({ default: m.PeoplePage })));
const AgentProfilePage = lazy(() => import('@/pages/AgentProfilePage').then((m) => ({ default: m.AgentProfilePage })));
const ApprovalsPage = lazy(() => import('@/pages/ApprovalsPage').then((m) => ({ default: m.ApprovalsPage })));
const KnowledgePage = lazy(() => import('@/pages/KnowledgePage').then((m) => ({ default: m.KnowledgePage })));
const ReportsPage = lazy(() => import('@/pages/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import('@/pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const ZaloOverviewPage = lazy(() => import('@/pages/zalo/ZaloOverviewPage').then((m) => ({ default: m.ZaloOverviewPage })));
const ZaloAccountsPage = lazy(() => import('@/pages/zalo/ZaloAccountsPage').then((m) => ({ default: m.ZaloAccountsPage })));
const ZaloCampaignsPage = lazy(() => import('@/pages/zalo/ZaloCampaignsPage').then((m) => ({ default: m.ZaloCampaignsPage })));
const ZaloCreateCampaignPage = lazy(() => import('@/pages/zalo/ZaloCreateCampaignPage').then((m) => ({ default: m.ZaloCreateCampaignPage })));
const ZaloCampaignDetailPage = lazy(() => import('@/pages/zalo/ZaloCampaignDetailPage').then((m) => ({ default: m.ZaloCampaignDetailPage })));
const ZaloInboxPage = lazy(() => import('@/pages/zalo/ZaloInboxPage').then((m) => ({ default: m.ZaloInboxPage })));
const ZaloGroupsPage = lazy(() => import('@/pages/zalo/ZaloGroupsPage').then((m) => ({ default: m.ZaloGroupsPage })));
const EmailOverviewPage = lazy(() => import('@/pages/email/EmailOverviewPage').then((m) => ({ default: m.EmailOverviewPage })));
const EmailAccountsPage = lazy(() => import('@/pages/email/EmailAccountsPage').then((m) => ({ default: m.EmailAccountsPage })));
const EmailCampaignsPage = lazy(() => import('@/pages/email/EmailCampaignsPage').then((m) => ({ default: m.EmailCampaignsPage })));
const EmailCreateCampaignPage = lazy(() => import('@/pages/email/EmailCreateCampaignPage').then((m) => ({ default: m.EmailCreateCampaignPage })));
const EmailCampaignDetailPage = lazy(() => import('@/pages/email/EmailCampaignDetailPage').then((m) => ({ default: m.EmailCampaignDetailPage })));
const EmailInboxPage = lazy(() => import('@/pages/email/EmailInboxPage').then((m) => ({ default: m.EmailInboxPage })));
const EmailContactsPage = lazy(() => import('@/pages/email/EmailContactsPage').then((m) => ({ default: m.EmailContactsPage })));
const SocialOverviewPage = lazy(() => import('@/pages/social/SocialOverviewPage').then((m) => ({ default: m.SocialOverviewPage })));
const SocialPlatformPage = lazy(() => import('@/pages/social/SocialPlatformPage').then((m) => ({ default: m.SocialPlatformPage })));
const SocialPostsPage = lazy(() => import('@/pages/social/SocialPostsPage').then((m) => ({ default: m.SocialPostsPage })));
const SocialSchedulePage = lazy(() =>
  import('@/pages/social/SocialSchedulePage').then((m) => ({ default: m.SocialSchedulePage }))
);
const CrmPage = lazy(() => import('@/pages/crm/CrmPage').then((m) => ({ default: m.CrmPage })));
const BusinessDirectoryPage = lazy(() => import('@/pages/business/BusinessDirectoryPage').then((m) => ({ default: m.BusinessDirectoryPage })));
const RecurringTasksPage = lazy(() => import('@/pages/RecurringTasksPage').then((m) => ({ default: m.RecurringTasksPage })));
const TemplatesPage = lazy(() => import('@/pages/TemplatesPage').then((m) => ({ default: m.TemplatesPage })));
const AssetsPage = lazy(() => import('@/pages/AssetsPage').then((m) => ({ default: m.AssetsPage })));

function PageLoader() {
  return (
    <div className="empty" style={{ padding: '48px 16px' }}>
      Đang tải giao diện...
    </div>
  );
}

function ProtectedShell({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth();
  if (loading) {
    return (
      <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }}>
        <div className="card">Đang xác thực phiên làm việc SocGO...</div>
      </div>
    );
  }
  if (!user) {
    return <Navigate to="/login" replace />;
  }
  return (
    <AppShell>
      <Suspense fallback={<PageLoader />}>{children}</Suspense>
    </AppShell>
  );
}

export function App() {
  return (
    <ThemeProvider>
      <ToastProvider>
        <AuthProvider>
        <RealtimeProvider>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route
                path="/"
                element={
                  <ProtectedShell>
                    <DashboardPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/ceo"
                element={
                  <ProtectedShell>
                    <CeoPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/projects"
                element={
                  <ProtectedShell>
                    <ProjectsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/projects/:id"
                element={
                  <ProtectedShell>
                    <ProjectDetailPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/tasks"
                element={
                  <ProtectedShell>
                    <TasksPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/recurring"
                element={
                  <ProtectedShell>
                    <RecurringTasksPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/templates"
                element={
                  <ProtectedShell>
                    <TemplatesPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/library"
                element={
                  <ProtectedShell>
                    <AssetsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/people"
                element={
                  <ProtectedShell>
                    <PeoplePage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/people/:id"
                element={
                  <ProtectedShell>
                    <AgentProfilePage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/approvals"
                element={
                  <ProtectedShell>
                    <ApprovalsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/knowledge"
                element={
                  <ProtectedShell>
                    <KnowledgePage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/reports"
                element={
                  <ProtectedShell>
                    <ReportsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/settings"
                element={
                  <ProtectedShell>
                    <SettingsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo"
                element={
                  <ProtectedShell>
                    <ZaloOverviewPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo/accounts"
                element={
                  <ProtectedShell>
                    <ZaloAccountsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo/campaigns"
                element={
                  <ProtectedShell>
                    <ZaloCampaignsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo/campaigns/new"
                element={
                  <ProtectedShell>
                    <ZaloCreateCampaignPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo/campaigns/:id"
                element={
                  <ProtectedShell>
                    <ZaloCampaignDetailPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo/inbox"
                element={
                  <ProtectedShell>
                    <ZaloInboxPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/zalo/groups"
                element={
                  <ProtectedShell>
                    <ZaloGroupsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email"
                element={
                  <ProtectedShell>
                    <EmailOverviewPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email/accounts"
                element={
                  <ProtectedShell>
                    <EmailAccountsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email/campaigns"
                element={
                  <ProtectedShell>
                    <EmailCampaignsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email/campaigns/new"
                element={
                  <ProtectedShell>
                    <EmailCreateCampaignPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email/campaigns/:id"
                element={
                  <ProtectedShell>
                    <EmailCampaignDetailPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email/inbox"
                element={
                  <ProtectedShell>
                    <EmailInboxPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/email/contacts"
                element={
                  <ProtectedShell>
                    <EmailContactsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/social"
                element={
                  <ProtectedShell>
                    <SocialOverviewPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/social/facebook"
                element={
                  <ProtectedShell>
                    <SocialPlatformPage platform="facebook" />
                  </ProtectedShell>
                }
              />
              <Route
                path="/social/tiktok"
                element={
                  <ProtectedShell>
                    <SocialPlatformPage platform="tiktok" />
                  </ProtectedShell>
                }
              />
              <Route
                path="/social/youtube"
                element={
                  <ProtectedShell>
                    <SocialPlatformPage platform="youtube" />
                  </ProtectedShell>
                }
              />
              <Route
                path="/social/posts"
                element={
                  <ProtectedShell>
                    <SocialPostsPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/social/schedule"
                element={
                  <ProtectedShell>
                    <SocialSchedulePage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/crm"
                element={
                  <ProtectedShell>
                    <CrmPage />
                  </ProtectedShell>
                }
              />
              <Route
                path="/businesses"
                element={
                  <ProtectedShell>
                    <BusinessDirectoryPage />
                  </ProtectedShell>
                }
              />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
            <InstallAppBanner />
          </BrowserRouter>
        </RealtimeProvider>
        </AuthProvider>
      </ToastProvider>
    </ThemeProvider>
  );
}

export default App;
