/** The staff area, loaded on demand from App. Staff auth state lives only here. */
import { Outlet, Route, Routes } from 'react-router-dom';
import { AdminShell } from '../layouts/AdminShell';
import { AuthProvider } from '../features/auth/AuthContext';
import { DashboardPage } from '../features/dashboard/DashboardPage';
import { FlightEstimatesPage } from '../features/flight-estimates/FlightEstimatesPage';
import { FxPage } from '../features/fx/FxPage';
import { HotelsPage } from '../features/hotels/admin/HotelsPage';
import { LeadPage } from '../features/leads/LeadPage';
import { LeadsPage } from '../features/leads/LeadsPage';
import { LoginPage } from '../features/auth/LoginPage';
import { QuoteBuilderPage } from '../features/quotes/admin/QuoteBuilderPage';
import { RatePackagePage } from '../features/rate-sheets/RatePackagePage';
import { RateSheetsPage } from '../features/rate-sheets/RateSheetsPage';
import { SettingsPage } from '../features/settings/SettingsPage';
import { SuppliersPage } from '../features/suppliers/SuppliersPage';
import { UsersPage } from '../features/users/UsersPage';

function AdminArea() {
  return (
    <AuthProvider>
      {/* The staff area wears the public theme; styles/admin-theme.css maps its colours. */}
      <div className="public-theme admin-theme min-h-screen">
        <Outlet />
      </div>
    </AuthProvider>
  );
}

export default function AdminRoutes() {
  return (
    <Routes>
      <Route element={<AdminArea />}>
        <Route path="login" element={<LoginPage />} />
        <Route element={<AdminShell />}>
          <Route index element={<DashboardPage />} />
          <Route path="users" element={<UsersPage />} />
          <Route path="leads" element={<LeadsPage />} />
          <Route path="leads/:leadId" element={<LeadPage />} />
          <Route path="quotes/:quoteId" element={<QuoteBuilderPage />} />
          <Route path="rate-sheets" element={<RateSheetsPage />} />
          <Route path="rate-sheets/:packageId" element={<RatePackagePage />} />
          <Route path="suppliers" element={<SuppliersPage />} />
          <Route path="hotels" element={<HotelsPage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="fx" element={<FxPage />} />
          <Route path="flight-estimates" element={<FlightEstimatesPage />} />
        </Route>
      </Route>
    </Routes>
  );
}
