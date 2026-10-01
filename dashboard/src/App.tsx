import React from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ProtectedRoute } from './components/ProtectedRoute';
import { Layout } from './components/Layout';
import { LoginPage } from './pages/LoginPage';
import { VerificationQueuePage } from './pages/VerificationQueuePage';
import { GroupsPage } from './pages/GroupsPage';
import { AuditLogPage } from './pages/AuditLogPage';

export const App: React.FC = () => {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Routes>
          {/* Public Login Route */}
          <Route path="/login" element={<LoginPage />} />

          {/* Protected Admin Routes */}
          <Route element={<ProtectedRoute />}>
            <Route element={<Layout />}>
              <Route path="/" element={<Navigate to="/verification-queue" replace />} />
              <Route path="/verification-queue" element={<VerificationQueuePage />} />
              <Route path="/groups" element={<GroupsPage />} />
              <Route path="/audit-log" element={<AuditLogPage />} />
            </Route>
          </Route>

          {/* Fallback */}
          <Route path="*" element={<Navigate to="/verification-queue" replace />} />
        </Routes>
      </AuthProvider>
    </BrowserRouter>
  );
};
