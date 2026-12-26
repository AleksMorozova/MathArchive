import { lazy, Suspense } from 'react';
import { Navigate, RouterProvider, createBrowserRouter } from 'react-router-dom';
import { PublicLayout } from './layouts/PublicLayout';
import { ProtectedRoute } from './routes/ProtectedRoute';
import { AboutPage } from './pages/AboutPage';
import { DocumentDetailsPage } from './pages/DocumentDetailsPage';
import { HomePage } from './pages/HomePage';
import { MaterialsPage } from './pages/MaterialsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { LoadingState } from './components/StateView';

const StudentGoogleProfilePage = lazy(() => import("./pages/testing/StudentProfile").then(m => ({ default: m.StudentGoogleProfilePage })));
const StudentProfilePage = lazy(() => import("./pages/testing/StudentProfile").then(m => ({ default: m.StudentProfilePage })));
const StudentLoginPage = lazy(() => import("./pages/testing/StudentAccount").then(m => ({ default: m.StudentLoginPage })));
const StudentDashboardPage = lazy(() => import("./pages/testing/StudentAccount").then(m => ({ default: m.StudentDashboardPage })));
const StudentHistoricalAttemptPage = lazy(() => import("./pages/testing/StudentAccount").then(m => ({ default: m.StudentHistoricalAttemptPage })));
const AdminStudentsPage = lazy(() => import("./pages/testing/AdminStudents").then(m => ({ default: m.AdminStudentsPage })));
const AdminStudentPage = lazy(() => import("./pages/testing/AdminStudents").then(m => ({ default: m.AdminStudentPage })));

const TestCatalogPage = lazy(() => import('./pages/testing/StudentTests').then(m => ({ default: m.TestCatalogPage })));
const StudentTestPage = lazy(() => import('./pages/testing/StudentTests').then(m => ({ default: m.StudentTestPage })));
const AdminTestsPage = lazy(() => import('./pages/testing/AdminTests').then(m => ({ default: m.AdminTestsPage })));
const TestEditorPage = lazy(() => import('./pages/testing/AdminTests').then(m => ({ default: m.TestEditorPage })));
const TestStatisticsPage = lazy(() => import('./pages/testing/TestStatistics').then(m => ({ default: m.TestStatisticsPage })));
const AdminAttemptPage = lazy(() => import('./pages/testing/TestStatistics').then(m => ({ default: m.AdminAttemptPage })));
const AdminLayout = lazy(() => import('./layouts/AdminLayout').then((module) => ({ default: module.AdminLayout })));
const AdminNoraPage = lazy(() => import('./pages/admin/AdminNoraPage').then((module) => ({ default: module.AdminNoraPage })));
const AdminDocumentsPage = lazy(() => import('./pages/admin/AdminDocumentsPage').then((module) => ({ default: module.AdminDocumentsPage })));
const AdminDocumentOrderPage = lazy(() => import('./pages/admin/AdminDocumentOrderPage').then((module) => ({ default: module.AdminDocumentOrderPage })));
const DocumentFormPage = lazy(() => import('./pages/admin/DocumentFormPage').then((module) => ({ default: module.DocumentFormPage })));
const LoginPage = lazy(() => import('./pages/admin/LoginPage').then((module) => ({ default: module.LoginPage })));
const AdminStoragePage = lazy(() => import('./pages/admin/AdminStoragePage').then((module) => ({ default: module.AdminStoragePage })));
const AnalyticsPage = lazy(() => import('./pages/admin/AnalyticsPage').then((module) => ({ default: module.AnalyticsPage })));
const AiMaterialFormPage = lazy(() => import('./pages/admin/AiMaterialFormPage').then((module) => ({ default: module.AiMaterialFormPage })));
const AiUsagePage = lazy(() => import('./pages/admin/AiUsagePage').then((module) => ({ default: module.AiUsagePage })));
const AiReconciliationPage = lazy(() => import('./pages/admin/AiReconciliationPage').then((module) => ({ default: module.AiReconciliationPage })));
const ImagePosterPage = lazy(() => import('./pages/admin/ImagePosterPage').then((module) => ({ default: module.ImagePosterPage })));

const AssistantPage = lazy(() => import('./pages/AssistantPage').then(m => ({ default: m.AssistantPage })));
const AssistantAdminPage = lazy(() => import('./pages/admin/AssistantAdminPage').then(m => ({ default: m.AssistantAdminPage })));

const AssistantStatisticsPage = lazy(() => import('./pages/admin/AssistantStatisticsPage').then(m => ({ default: m.AssistantStatisticsPage })));

const router = createBrowserRouter([
  {
    element: <PublicLayout />,
    children: [
      { path: '/', element: <HomePage /> },
      { path: '/materials', element: <MaterialsPage /> },
      { path: '/materials/:id', element: <DocumentDetailsPage /> },
      { path: '/tests', element: <TestCatalogPage /> },

      { path: '/about', element: <AboutPage /> },
      { path: '/assistant', element: <AssistantPage /> },
      { path: '*', element: <NotFoundPage /> }
    ]
  },
  { path: '/student/google/profile', element: <StudentGoogleProfilePage /> },
  { path: '/student/profile', element: <StudentProfilePage /> },
  { path: '/student/login', element: <StudentLoginPage /> },
  { path: '/student', element: <StudentDashboardPage /> },
  { path: '/student/history', element: <Navigate to="/student?tab=history" replace /> },
  { path: '/student/attempts/:attemptId', element: <StudentHistoricalAttemptPage /> },
  { path: '/tests/:id', element: <StudentTestPage /> },
  { path: '/admin/login', element: <LoginPage /> },
  {
    path: '/admin',
    element: (
      <ProtectedRoute>
        <AdminLayout />
      </ProtectedRoute>
    ),
    children: [
      { index: true, element: <Navigate to="/admin/documents" replace /> },
      { path: 'documents', element: <AdminDocumentsPage /> },
      { path: 'materials/order', element: <AdminDocumentOrderPage /> },
      { path: 'documents/new', element: <DocumentFormPage mode="create" /> },
      { path: 'documents/ai', element: <AiMaterialFormPage /> },
      { path: 'image-transform', element: <ImagePosterPage /> },
      { path: 'documents/:id', element: <DocumentDetailsPage admin /> },
      { path: 'documents/:id/edit', element: <DocumentFormPage mode="edit" /> },
      { path: 'students', element: <AdminStudentsPage /> },
      { path: 'students/:studentId', element: <AdminStudentPage /> },
      { path: 'tests', element: <AdminTestsPage /> },
      { path: 'tests/new', element: <TestEditorPage /> },
      { path: 'tests/:id/edit', element: <TestEditorPage /> },
      { path: 'tests/statistics', element: <TestStatisticsPage /> },
      { path: 'tests/attempts/:id', element: <AdminAttemptPage /> },
      { path: 'storage', element: <AdminStoragePage /> },
      { path: 'nora', element: <AdminNoraPage /> },
      { path: 'analytics', element: <AnalyticsPage /> },
      { path: 'ai-usage', element: <AiUsagePage /> },
      { path: 'ai-usage/reconciliation', element: <AiReconciliationPage /> },
      { path: 'assistant', element: <AssistantAdminPage protectNavigation /> },
      { path: 'assistant/statistics', element: <AssistantStatisticsPage /> }
    ]
  }
]);

export function App() {
  return (
    <Suspense fallback={<LoadingState text="Завантажуємо сторінку…" />}>
      <RouterProvider router={router} />
    </Suspense>
  );
}


