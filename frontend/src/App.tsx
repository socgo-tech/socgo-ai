import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { RealtimeProvider } from '@/context/RealtimeContext';
import { ThemeProvider } from '@/context/ThemeContext';
import { ToastProvider } from '@/context/ToastContext';
import { AppShell } from '@/components/AppShell';
import { InstallAppBanner } from '@/components/InstallAppBanner';
import { LoginPage } from '@/pages/LoginPage';
import { DashboardPage } from '@/pages/DashboardPage';
import { CeoPage } from '@/pages/CeoPage';
import { ProjectsPage } from '@/pages/ProjectsPage';
import { ProjectDetailPage } from '@/pages/ProjectDetailPage';
import { TasksPage } from '@/pages/TasksPage';
import { PeoplePage } from '@/pages/PeoplePage';
import { AgentProfilePage } from '@/pages/AgentProfilePage';
import { ApprovalsPage } from '@/pages/ApprovalsPage';
import { KnowledgePage } from '@/pages/KnowledgePage';
import { ReportsPage } from '@/pages/ReportsPage';
import { SettingsPage } from '@/pages/SettingsPage';
import { ZaloOverviewPage } from '@/pages/zalo/ZaloOverviewPage';
import { ZaloAccountsPage } from '@/pages/zalo/ZaloAccountsPage';
import { ZaloCampaignsPage } from '@/pages/zalo/ZaloCampaignsPage';
import { ZaloCreateCampaignPage } from '@/pages/zalo/ZaloCreateCampaignPage';
import { ZaloCampaignDetailPage } from '@/pages/zalo/ZaloCampaignDetailPage';
import { ZaloInboxPage } from '@/pages/zalo/ZaloInboxPage';
import { ZaloGroupsPage } from '@/pages/zalo/ZaloGroupsPage';
import { EmailOverviewPage } from '@/pages/email/EmailOverviewPage';
import { EmailAccountsPage } from '@/pages/email/EmailAccountsPage';
import { EmailCampaignsPage } from '@/pages/email/EmailCampaignsPage';
import { EmailCreateCampaignPage } from '@/pages/email/EmailCreateCampaignPage';
import { EmailCampaignDetailPage } from '@/pages/email/EmailCampaignDetailPage';
import { EmailInboxPage } from '@/pages/email/EmailInboxPage';
import { EmailContactsPage } from '@/pages/email/EmailContactsPage';
import { SocialOverviewPage } from '@/pages/social/SocialOverviewPage';
import { SocialPlatformPage } from '@/pages/social/SocialPlatformPage';
import { SocialPostsPage } from '@/pages/social/SocialPostsPage';
import { CrmPage } from '@/pages/crm/CrmPage';
import { BusinessDirectoryPage } from '@/pages/business/BusinessDirectoryPage';
import { RecurringTasksPage } from '@/pages/RecurringTasksPage';
import { TemplatesPage } from '@/pages/TemplatesPage';
import { AssetsPage } from '@/pages/AssetsPage';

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
  return <AppShell>{children}</AppShell>;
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
