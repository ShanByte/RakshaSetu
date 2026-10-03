import React from 'react';
import { NavLink, Outlet, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { Shield, UserCheck, Users, FileText, LogOut, Lock } from 'lucide-react';

export const Layout: React.FC = () => {
  const { user, logout } = useAuth();
  const navigate = useNavigate();

  const handleLogout = async () => {
    await logout();
    navigate('/login');
  };

  const navLinks = [
    { to: '/verification-queue', label: 'Verification Queue', icon: UserCheck },
    { to: '/groups', label: 'Group Management', icon: Users },
    { to: '/audit-log', label: 'Audit Log', icon: FileText },
  ];

  return (
    <div className="min-h-screen bg-slate-950 flex flex-col text-slate-100">
      {/* Top Classification Banner */}
      <div className="bg-amber-500/10 border-b border-amber-500/20 px-4 py-1 text-center text-xs font-semibold tracking-wider text-amber-400 uppercase flex items-center justify-center gap-2">
        <Lock className="w-3 h-3" />
        Official Use Only // Raksha Setu Defence Administration Console
      </div>

      {/* Main Top Header */}
      <header className="bg-slate-900 border-b border-slate-800 sticky top-0 z-40">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-8">
            <div className="flex items-center gap-3">
              <div className="p-2 bg-blue-600/20 text-blue-400 border border-blue-500/30 rounded-lg">
                <Shield className="w-6 h-6 text-blue-400" />
              </div>
              <div>
                <span className="font-bold text-lg tracking-tight text-white block">
                  RAKSHA SETU
                </span>
                <span className="text-[10px] tracking-widest text-slate-400 font-semibold uppercase block -mt-1">
                  HQ Operations
                </span>
              </div>
            </div>

            {/* Nav items */}
            <nav className="hidden md:flex items-center gap-1">
              {navLinks.map((link) => {
                const Icon = link.icon;
                return (
                  <NavLink
                    key={link.to}
                    to={link.to}
                    className={({ isActive }) =>
                      `flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors ${
                        isActive
                          ? 'bg-blue-600/20 text-blue-400 border border-blue-500/30'
                          : 'text-slate-400 hover:text-slate-200 hover:bg-slate-800/60'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4" />
                    {link.label}
                  </NavLink>
                );
              })}
            </nav>
          </div>

          {/* User profile & Logout */}
          <div className="flex items-center gap-4">
            <div className="hidden sm:flex flex-col text-right">
              <span className="text-sm font-semibold text-slate-200">{user?.name || 'Administrator'}</span>
              <span className="text-xs text-slate-400 font-mono">{user?.phone || 'HQ Authorized'}</span>
            </div>
            <span className="hidden sm:inline-block px-2 py-0.5 rounded text-xs font-bold bg-blue-900/50 text-blue-300 border border-blue-700/50">
              {user?.role}
            </span>
            <button
              onClick={handleLogout}
              className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:text-white bg-slate-800 hover:bg-red-950/60 hover:text-red-400 border border-slate-700 hover:border-red-800/80 rounded-lg transition-colors"
              title="Sign out of Admin Console"
            >
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Logout</span>
            </button>
          </div>
        </div>

        {/* Mobile Nav Links */}
        <div className="md:hidden flex border-t border-slate-800/80 px-2 py-1.5 gap-1 overflow-x-auto">
          {navLinks.map((link) => {
            const Icon = link.icon;
            return (
              <NavLink
                key={link.to}
                to={link.to}
                className={({ isActive }) =>
                  `flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium whitespace-nowrap ${
                    isActive
                      ? 'bg-blue-600/20 text-blue-400'
                      : 'text-slate-400 hover:bg-slate-800/60'
                  }`
                }
              >
                <Icon className="w-3.5 h-3.5" />
                {link.label}
              </NavLink>
            );
          })}
        </div>
      </header>

      {/* Main Content Area */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
        <Outlet />
      </main>

      {/* Footer */}
      <footer className="border-t border-slate-900 bg-slate-950/80 py-4 text-center text-xs text-slate-500">
        Raksha Setu Encrypted Defence Network &copy; {new Date().getFullYear()} — Zero-Trust System
      </footer>
    </div>
  );
};
