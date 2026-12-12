import { Suspense, lazy } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { AdminLoadBoundary } from '../components/AdminLoadBoundary';
import { AppErrorBoundary } from '../components/AppErrorBoundary';
import { AboutPage } from '../features/site/AboutPage';
import { UmrahPage } from '../features/calculator/UmrahPage';
import { InquiryPage } from '../features/inquiries/InquiryPage';
import { QuotePage } from '../features/quotes/public/QuotePage';
import { HotelsPage } from '../features/hotels/public/HotelsPage';
import { ContactPage } from '../features/site/ContactPage';
import { FaqPage } from '../features/site/FaqPage';
import { FlightsPage } from '../features/site/FlightsPage';
import { HomePage } from '../features/site/HomePage';
import { PolicyPage } from '../features/site/PolicyPage';
import { TransportPage } from '../features/site/TransportPage';
import { VisaPage } from '../features/site/VisaPage';
import { PublicLayout } from '../layouts/PublicLayout';

/**
 * Staff screens load on demand, so customers never download the admin code
 * (it keeps the public pages fast on 4G: docs/01 section 9).
 */
const AdminRoutes = lazy(() => import('./AdminRoutes'));

export function App() {
  return (
    <AppErrorBoundary>
      <Routes>
        <Route element={<PublicLayout />}>
          <Route index element={<HomePage />} />
          <Route path="umrah" element={<UmrahPage />} />
          <Route path="hotels" element={<HotelsPage />} />
          <Route path="flights" element={<FlightsPage />} />
          <Route path="visa" element={<VisaPage />} />
          <Route path="transport" element={<TransportPage />} />
          <Route path="about" element={<AboutPage />} />
          <Route path="faq" element={<FaqPage />} />
          <Route path="contact" element={<ContactPage />} />
          <Route path="policies/:policy" element={<PolicyPage />} />
          <Route path="request-quote" element={<InquiryPage />} />
          <Route path="q/:token" element={<QuotePage />} />
        </Route>
        <Route
          path="/admin/*"
          element={
            <AdminLoadBoundary>
              <Suspense fallback={<p className="p-4">…</p>}>
                <AdminRoutes />
              </Suspense>
            </AdminLoadBoundary>
          }
        />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppErrorBoundary>
  );
}
