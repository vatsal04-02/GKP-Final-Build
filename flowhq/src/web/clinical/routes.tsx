// The clinical pages and print views, registered in one place so App.tsx stays free of clinic words.
import { lazy, type ReactElement } from 'react';
import type { ModuleKey } from '@core/domain';

const Register = lazy(() => import('./Register'));
const Prescriptions = lazy(() => import('./Prescriptions'));
const Invoices = lazy(() => import('./Invoices'));
const Attendance = lazy(() => import('./Attendance'));
const StaffAttendance = lazy(() => import('./StaffAttendance'));
const SharedDocument = lazy(() => import('./SharedDocument'));
const Expenses = lazy(() => import('./Expenses'));
const DailyPayments = lazy(() => import('./DailyPayments'));
const Schedule = lazy(() => import('./Schedule'));
const PaymentManagement = lazy(() => import('./PaymentManagement'));
const PrintPrescription = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintPrescription })));
const PrintInvoice = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintInvoice })));
const PrintInvoicePair = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintInvoicePair })));
const PrintCollections = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintCollections })));
const PrintExpenses = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintExpenses })));
const PrintDailyPayments = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintDailyPayments })));
const PrintStaffAttendance = lazy(() => import('./PrintPages').then((m) => ({ default: m.PrintStaffAttendance })));

// opened without signing in: the signed link in the address is the only key
export const PUBLIC_PAGES: Array<{ path: string; el: ReactElement }> = [{ path: '/d/:wsId/:token', el: <SharedDocument /> }];

export const CLINICAL_PAGES: Array<{ module: ModuleKey; path: string; el: ReactElement }> = [
  { module: 'patients', path: 'patients/:patientId?', el: <Register /> },
  { module: 'prescriptions', path: 'prescriptions/:rxId?', el: <Prescriptions /> },
  { module: 'invoices', path: 'invoices/:invoiceNo?', el: <Invoices /> },
  { module: 'daily_payments', path: 'daily-payments', el: <DailyPayments /> },
  { module: 'visits', path: 'attendance', el: <Attendance /> },
  { module: 'staff_attendance', path: 'staff-attendance', el: <StaffAttendance /> },
  { module: 'expenses', path: 'expenses', el: <Expenses /> },
  { module: 'schedule', path: 'schedule', el: <Schedule /> },
  { module: 'payments', path: 'payments', el: <PaymentManagement /> },
];
// full-page views without the dashboard around them (opened in a new tab to print)
export const PRINT_PAGES: Array<{ module: ModuleKey; path: string; el: ReactElement }> = [
  { module: 'prescriptions', path: 'print/prescription/:rxId', el: <PrintPrescription /> },
  { module: 'invoices', path: 'print/invoice/:invoiceNo', el: <PrintInvoice /> },
  { module: 'invoices', path: 'print/invoices', el: <PrintInvoicePair /> },
  { module: 'invoices', path: 'print/collections/:month', el: <PrintCollections /> },
  { module: 'expenses', path: 'print/expenses/:month', el: <PrintExpenses /> },
  { module: 'daily_payments', path: 'print/daily-payments/:month', el: <PrintDailyPayments /> },
  { module: 'staff_attendance', path: 'print/staff-attendance/:month', el: <PrintStaffAttendance /> },
];
