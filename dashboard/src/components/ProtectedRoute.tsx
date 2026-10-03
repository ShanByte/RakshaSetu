import React from 'react';
import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Shield } from 'lucide-react';

export const ProtectedRoute: React.FC = () => {
  const { isAuthenticated, isLoading } = useAuth();

  if (isLoading) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center text-slate-400">
        <div className="relative mb-4">
          <Shield className="w-12 h-12 text-blue-500 animate-pulse" />
          <span className="absolute inset-0 rounded-full border-2 border-blue-400/20 animate-ping"></span>
        </div>
        <p className="text-sm font-medium tracking-wide text-slate-300">
          Authenticating Defence Credential Session...
        </p>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  return <Outlet />;
};
