import React, { createContext, useContext, useEffect, useState } from 'react';
import { AuthUser } from '../types';
import * as authApi from '../api/auth.api';
import { setAccessToken, setOnUnauthorized } from '../api/client';

interface AuthContextType {
  user: AuthUser | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (phone: string, otp: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  requestOtp: (phone: string) => Promise<authApi.RequestOtpResponse>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

function parseJwt(token: string): any {
  try {
    const base64Url = token.split('.')[1];
    const base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
    const jsonPayload = decodeURIComponent(
      atob(base64)
        .split('')
        .map((c) => '%' + ('00' + c.charCodeAt(0).toString(16)).slice(-2))
        .join('')
    );
    return JSON.parse(jsonPayload);
  } catch {
    return null;
  }
}

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(true);

  // Silent session restore on app mount via httpOnly refresh cookie
  useEffect(() => {
    let mounted = true;

    async function initSession() {
      try {
        const refreshData = await authApi.refreshToken();
        if (!mounted) return;

        setAccessToken(refreshData.accessToken);
        const payload = parseJwt(refreshData.accessToken);
        const cachedUserStr = sessionStorage.getItem('rs_profile');
        const cachedUser = cachedUserStr ? JSON.parse(cachedUserStr) : null;
        const profileUser = refreshData.user || cachedUser;

        if (profileUser) {
          sessionStorage.setItem('rs_profile', JSON.stringify(profileUser));
        }

        if (payload?.userId) {
          setUser({
            id: payload.userId,
            role: payload.role || profileUser?.role || 'ADMIN',
            name: profileUser?.name || 'Authorized Admin',
            phone: profileUser?.phone || '',
          });
        }
      } catch {
        if (!mounted) return;
        setAccessToken(null);
        setUser(null);
        sessionStorage.removeItem('rs_profile');
      } finally {
        if (mounted) setIsLoading(false);
      }
    }

    setOnUnauthorized(() => {
      setAccessToken(null);
      setUser(null);
      sessionStorage.removeItem('rs_profile');
    });

    initSession();

    return () => {
      mounted = false;
    };
  }, []);

  const login = async (phone: string, otp: string): Promise<AuthUser> => {
    const data = await authApi.login(phone, otp);
    setAccessToken(data.accessToken);
    setUser(data.user);
    sessionStorage.setItem('rs_profile', JSON.stringify(data.user));
    return data.user;
  };

  const logout = async () => {
    try {
      await authApi.logout();
    } catch {
      // Even if network error occurs, purge local session state
    } finally {
      setAccessToken(null);
      setUser(null);
      sessionStorage.removeItem('rs_profile');
    }
  };

  const requestOtp = async (phone: string) => {
    return authApi.requestOtp(phone);
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user && user.role === 'ADMIN',
        isLoading,
        login,
        logout,
        requestOtp,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
