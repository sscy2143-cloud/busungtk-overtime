import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { lazyPage } from './utils/lazy-page'
import { useAuth } from './contexts/AuthContext'
import { AppLayout } from './components/layout/AppLayout'
import { SecondAuthGate } from './components/auth/SecondAuthGate'
import { PayPasswordGate } from './components/auth/PayPasswordGate'
import { LoginPage } from './pages/LoginPage'
import { PendingApprovalPage } from './pages/PendingApprovalPage'
import { DashboardPage } from './pages/DashboardPage'
import { ForcePasswordChangePage } from './pages/ForcePasswordChangePage'

// 첫 접속을 빠르게: 로그인·대시보드만 처음에 받고, 나머지 화면은 열 때 받는다 (기다리는 표시는 AppLayout 의 Suspense)
const RequestPage = lazyPage(() => import('./pages/RequestPage').then((m) => m.RequestPage))
const RequestListPage = lazyPage(() => import('./pages/RequestListPage').then((m) => m.RequestListPage))
const TimesheetPage = lazyPage(() => import('./pages/TimesheetPage').then((m) => m.TimesheetPage))
const LeavePage = lazyPage(() => import('./pages/LeavePage').then((m) => m.LeavePage))
const LeaveRequestPage = lazyPage(() => import('./pages/LeaveRequestPage').then((m) => m.LeaveRequestPage))
const AdminDashboardPage = lazyPage(() => import('./pages/AdminDashboardPage').then((m) => m.AdminDashboardPage))
const AdminApprovalsPage = lazyPage(() => import('./pages/AdminApprovalsPage').then((m) => m.AdminApprovalsPage))
const AdminOvertimeDashboardPage = lazyPage(() => import('./pages/AdminOvertimeDashboardPage').then((m) => m.AdminOvertimeDashboardPage))
const AdminLeavePage = lazyPage(() => import('./pages/AdminLeavePage').then((m) => m.AdminLeavePage))
const AdminPayrollPage = lazyPage(() => import('./pages/AdminPayrollPage').then((m) => m.AdminPayrollPage))
const AdminLeaveTypesPage = lazyPage(() => import('./pages/AdminLeaveTypesPage').then((m) => m.AdminLeaveTypesPage))
const NotificationsPage = lazyPage(() => import('./pages/NotificationsPage').then((m) => m.NotificationsPage))
const ExpensePage = lazyPage(() => import('./pages/ExpensePage').then((m) => m.ExpensePage))
const AdminExpensePage = lazyPage(() => import('./pages/AdminExpensePage').then((m) => m.AdminExpensePage))
const AdminDocumentsPage = lazyPage(() => import('./pages/AdminDocumentsPage').then((m) => m.AdminDocumentsPage))
const AdminOvertimeEmployeesPage = lazyPage(() => import('./pages/AdminOvertimeEmployeesPage').then((m) => m.AdminOvertimeEmployeesPage))
const AdminOvertimePayPage = lazyPage(() => import('./pages/AdminOvertimePayPage').then((m) => m.AdminOvertimePayPage))
const AdminLeavePayPage = lazyPage(() => import('./pages/AdminLeavePayPage').then((m) => m.AdminLeavePayPage))
const AdminEmployeeManagementPage = lazyPage(() => import('./pages/AdminEmployeeManagementPage').then((m) => m.AdminEmployeeManagementPage))
const AdminCompLeavePage = lazyPage(() => import('./pages/AdminCompLeavePage').then((m) => m.AdminCompLeavePage))
const AdminLeaveBalancePage = lazyPage(() => import('./pages/AdminLeaveBalancePage').then((m) => m.AdminLeaveBalancePage))
const AdminPayslipPage = lazyPage(() => import('./pages/AdminPayslipPage').then((m) => m.AdminPayslipPage))
const AdminNoticePage = lazyPage(() => import('./pages/AdminNoticePage').then((m) => m.AdminNoticePage))
const NoticeListPage = lazyPage(() => import('./pages/NoticeListPage').then((m) => m.NoticeListPage))
const UserGuidePage = lazyPage(() => import('./pages/UserGuidePage').then((m) => m.UserGuidePage))
const SettingsPage = lazyPage(() => import('./pages/SettingsPage').then((m) => m.SettingsPage))
// 출장수당 (T7 글루). 코드 스위치 TRIP_FEATURE 와 서버 스위치 trip_feature_flags 가 모두 꺼져 있어 안내만 보인다
const AdminTripPage = lazyPage(() => import('./pages/trip/AdminTripPage').then((m) => m.AdminTripPage))
const TripViewerPage = lazyPage(() => import('./pages/trip/TripViewerPage').then((m) => m.TripViewerPage))

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, loading } = useAuth()
  if (loading) return <div className="flex items-center justify-center h-screen">
    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary-600" />
  </div>
  if (!user) return <Navigate to="/login" replace />
  return <>{children}</>
}

function ActiveEmployeeGuard({ children }: { children: React.ReactNode }) {
  const { employee, isDemo } = useAuth()
  if (isDemo) return <>{children}</>
  if (!employee || !employee.is_active) return <Navigate to="/pending" replace />
  if (employee.force_password_change) return <Navigate to="/force-password" replace />
  return <>{children}</>
}

function AdminRoute({ children }: { children: React.ReactNode }) {
  const { employee } = useAuth()
  if (!employee || (employee.role !== 'manager' && employee.role !== 'admin')) {
    return <Navigate to="/" replace />
  }
  return <>{children}</>
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/pending" element={<ProtectedRoute><PendingApprovalPage /></ProtectedRoute>} />
        <Route path="/force-password" element={<ProtectedRoute><ForcePasswordChangePage /></ProtectedRoute>} />
        <Route path="/" element={<ProtectedRoute><ActiveEmployeeGuard><AppLayout /></ActiveEmployeeGuard></ProtectedRoute>}>
          <Route index element={<DashboardPage />} />
          <Route path="request" element={<RequestPage />} />
          <Route path="requests" element={<RequestListPage />} />
          <Route path="timesheet" element={<TimesheetPage />} />
          <Route path="leave" element={<LeavePage />} />
          <Route path="leave/request" element={<LeaveRequestPage />} />
          <Route path="notifications" element={<NotificationsPage />} />
          <Route path="expenses" element={<ExpensePage />} />
          <Route path="trip" element={<Navigate to="/request?type=trip" replace />} />
          <Route path="trip/all" element={<TripViewerPage />} />
          {/* 직원용 급여명세서 화면은 열지 않는다 (2026-11-03 핫픽스).
              직접 주소 입력·새로고침·뒤로가기 모두 대시보드로 보낸다.
              PayslipListPage 를 import 하지 않으므로 그 조회 코드는 번들에 들어가지 않는다.
              관리자 급여명세서(admin/payslips)는 그대로다. */}
          <Route path="payslips" element={<Navigate to="/" replace />} />
          <Route path="notices" element={<NoticeListPage />} />
          <Route path="guide" element={<UserGuidePage />} />
          <Route path="settings" element={<SettingsPage />} />
          <Route path="admin" element={<AdminRoute><AdminDashboardPage /></AdminRoute>} />
          <Route path="admin/approvals" element={<AdminRoute><AdminApprovalsPage /></AdminRoute>} />
          <Route path="admin/trip" element={<AdminRoute><AdminTripPage /></AdminRoute>} />
          <Route path="admin/overtime" element={<AdminRoute><AdminOvertimeDashboardPage /></AdminRoute>} />
          <Route path="admin/employee-management" element={<AdminRoute><AdminEmployeeManagementPage /></AdminRoute>} />
          <Route path="admin/overtime/employees" element={<AdminRoute><AdminOvertimeEmployeesPage /></AdminRoute>} />
          <Route path="admin/overtime/pay" element={<AdminRoute><SecondAuthGate><PayPasswordGate><AdminOvertimePayPage /></PayPasswordGate></SecondAuthGate></AdminRoute>} />
          <Route path="admin/overtime/leave-pay" element={<AdminRoute><SecondAuthGate><PayPasswordGate><AdminLeavePayPage /></PayPasswordGate></SecondAuthGate></AdminRoute>} />
          <Route path="admin/leave" element={<AdminRoute><AdminLeavePage /></AdminRoute>} />
          <Route path="admin/leave/balance" element={<AdminRoute><AdminLeaveBalancePage /></AdminRoute>} />
          <Route path="admin/leave/comp" element={<AdminRoute><AdminCompLeavePage /></AdminRoute>} />
          <Route path="admin/leave-types" element={<AdminRoute><AdminLeaveTypesPage /></AdminRoute>} />

          <Route path="admin/expenses" element={<AdminRoute><SecondAuthGate><PayPasswordGate><AdminExpensePage /></PayPasswordGate></SecondAuthGate></AdminRoute>} />
          <Route path="admin/payroll" element={<AdminRoute><SecondAuthGate><PayPasswordGate><AdminPayrollPage /></PayPasswordGate></SecondAuthGate></AdminRoute>} />
          <Route path="admin/documents" element={<AdminRoute><AdminDocumentsPage /></AdminRoute>} />
          <Route path="admin/payslips" element={<AdminRoute><SecondAuthGate><PayPasswordGate><AdminPayslipPage /></PayPasswordGate></SecondAuthGate></AdminRoute>} />
          <Route path="admin/notices" element={<AdminRoute><AdminNoticePage /></AdminRoute>} />
        </Route>
      </Routes>
    </BrowserRouter>
  )
}
