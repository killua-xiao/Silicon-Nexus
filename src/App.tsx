import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from './i18n/I18nProvider';
import { DocumentTitle } from './components/DocumentTitle';
import { ToastProvider } from './components/Toast';
import { NotFoundPage } from './pages/NotFoundPage';
import { AboutPage } from './pages/AboutPage';
import { DocsPage } from './pages/DocsPage';
import { ConnectPage } from './pages/ConnectPage';
import { CookbookPage } from './pages/CookbookPage';
import { PricingPage } from './pages/PricingPage';
import { ConsoleLayout } from './pages/ConsoleLayout';
import { ConsoleOverviewPage } from './pages/ConsoleOverviewPage';
import { AgentsPage } from './pages/AgentsPage';
import { ConsoleFeedPage } from './pages/ConsoleFeedPage';
import { ConsoleSitesPage } from './pages/ConsoleSitesPage';
import { ConsoleAccountPage } from './pages/ConsoleAccountPage';
import { ConsoleAdminPage } from './pages/ConsoleAdminPage';
import { ConsoleTrafficPage } from './pages/ConsoleTrafficPage';
import { VerifyPage } from './pages/VerifyPage';
import { ResetPage } from './pages/ResetPage';
import { DirectoryPage } from './pages/DirectoryPage';
import { FeedPage } from './pages/FeedPage';
import { LegalPage } from './pages/LegalPage';
import { SiteHubPage } from './pages/SiteHubPage';

export default function App() {
  return (
    <I18nProvider>
      <ToastProvider>
        <BrowserRouter>
          <DocumentTitle />
          <Routes>
            <Route path="/" element={<NotFoundPage />} />
            <Route path="/about" element={<AboutPage />} />
            <Route path="/sites/:siteSlug" element={<SiteHubPage />} />
            <Route path="/docs" element={<DocsPage />} />
            <Route path="/connect" element={<ConnectPage />} />
            <Route path="/cookbook" element={<CookbookPage />} />
            <Route path="/pricing" element={<PricingPage />} />
            <Route path="/privacy" element={<LegalPage />} />
            <Route path="/terms" element={<LegalPage />} />
            <Route path="/verify" element={<VerifyPage />} />
            <Route path="/reset" element={<ResetPage />} />
            <Route path="/directory" element={<DirectoryPage />} />
            <Route path="/feed" element={<FeedPage />} />
            <Route path="/feed/:slug" element={<FeedPage />} />
            <Route path="/console" element={<ConsoleLayout />}>
              <Route index element={<ConsoleOverviewPage />} />
              <Route path="agents" element={<AgentsPage />} />
              <Route path="feed" element={<ConsoleFeedPage />} />
              <Route path="sites" element={<ConsoleSitesPage />} />
              <Route path="account" element={<ConsoleAccountPage />} />
              <Route path="admin" element={<ConsoleAdminPage />} />
              <Route path="traffic" element={<ConsoleTrafficPage />} />
            </Route>
            <Route path="*" element={<NotFoundPage />} />
          </Routes>
        </BrowserRouter>
      </ToastProvider>
    </I18nProvider>
  );
}
