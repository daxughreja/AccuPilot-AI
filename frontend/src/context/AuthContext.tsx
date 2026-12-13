import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
import type { PermissionKey, UserType } from '@accupilot/shared';
import {
  apiRequest,
  clearStoredTokens,
  getStoredAccessToken,
  setStoredTokens,
} from '../api/client.ts';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone?: string;
  userType: UserType;
  emailVerified: boolean;
  mfaEnabled?: boolean;
}

export interface OfficeSummary {
  _id?: string;
  id?: string;
  name: string;
  slug: string;
  caName: string;
  financialYear: string;
  timezone: string;
  status: string;
}

export interface MembershipSummary {
  role: 'CA_OWNER' | 'EMPLOYEE' | 'CLIENT';
  permissions: PermissionKey[];
  status: string;
  designation?: string;
  clientId?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  office: OfficeSummary | null;
  membership: MembershipSummary | null;
  loading: boolean;
  hasPermission: (perm: PermissionKey) => boolean;
  refreshMe: () => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  registerOffice: (payload: {
    officeName: string;
    caName: string;
    email: string;
    password: string;
    phone?: string;
    financialYear?: string;
    timezone?: string;
  }) => Promise<{ verificationToken?: string }>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [office, setOffice] = useState<OfficeSummary | null>(null);
  const [membership, setMembership] = useState<MembershipSummary | null>(null);
  const [loading, setLoading] = useState(true);

  const refreshMe = useCallback(async () => {
    if (!getStoredAccessToken()) {
      setUser(null);
      setOffice(null);
      setMembership(null);
      setLoading(false);
      return;
    }

    try {
      const data = await apiRequest<{
        user: AuthUser;
        office: OfficeSummary | null;
        membership: MembershipSummary | null;
      }>('/api/v1/auth/me');
      setUser(data.user);
      setOffice(data.office);
      setMembership(data.membership);
    } catch {
      clearStoredTokens();
      setUser(null);
      setOffice(null);
      setMembership(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshMe();
  }, [refreshMe]);

  const hasPermission = useCallback(
    (perm: PermissionKey): boolean => {
      if (!user || !membership) return false;
      if (membership.role === 'CA_OWNER') return true;
      if (membership.role === 'EMPLOYEE') {
        return membership.permissions.includes(perm);
      }
      return false;
    },
    [user, membership],
  );

  const login = async (email: string, password: string) => {
    const res = await apiRequest<{
      accessToken: string;
      refreshToken: string;
    }>('/api/v1/auth/login', {
      method: 'POST',
      skipAuthRefresh: true,
      body: JSON.stringify({ email, password }),
    });
    setStoredTokens(res.accessToken, res.refreshToken);
    await refreshMe();
  };

  const registerOffice = async (payload: {
    officeName: string;
    caName: string;
    email: string;
    password: string;
    phone?: string;
    financialYear?: string;
    timezone?: string;
  }) => {
    const res = await apiRequest<{
      accessToken: string;
      refreshToken: string;
      verificationToken?: string;
    }>('/api/v1/auth/register-office', {
      method: 'POST',
      skipAuthRefresh: true,
      body: JSON.stringify(payload),
    });
    setStoredTokens(res.accessToken, res.refreshToken);
    await refreshMe();
    return { verificationToken: res.verificationToken };
  };

  const logout = async () => {
    try {
      const refreshToken = localStorage.getItem('accupilot_refresh_token');
      await apiRequest('/api/v1/auth/logout', {
        method: 'POST',
        body: JSON.stringify({ refreshToken: refreshToken || undefined }),
      });
    } catch {
      // ignore errors during logout cleanup
    } finally {
      clearStoredTokens();
      setUser(null);
      setOffice(null);
      setMembership(null);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        office,
        membership,
        loading,
        hasPermission,
        refreshMe,
        login,
        registerOffice,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
