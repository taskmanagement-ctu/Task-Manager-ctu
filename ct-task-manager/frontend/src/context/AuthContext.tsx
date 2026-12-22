import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { api, User, tokenStorage } from '../services/api';
import { sessionTracker } from '../utils/sessionTracker';

interface AuthContextType {
  currentUser: User | null;
  token: string | null;
  isAuthenticated: boolean;
  loading: boolean;
  login: (credentials: any) => Promise<User | undefined>;
  logout: () => void;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  const clearSession = () => {
    tokenStorage.clearToken();
    setToken(null);
    setCurrentUser(null);
  };

  const refreshUser = async () => {
    try {
      const activeToken = tokenStorage.getToken();
      if (!activeToken) {
        clearSession();
        return;
      }

      const response = await api.getCurrentUser();
      if (response && response.success && response.data?.user) {
        sessionTracker.markAuthenticated();
        setToken(activeToken);
        setCurrentUser(response.data.user);
      } else {
        sessionTracker.broadcastLogout();
        clearSession();
      }
    } catch {
      // Session has expired or is invalid; silently clear state
      clearSession();
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    const unsubscribe = sessionTracker.onRemoteLogout(() => {
      tokenStorage.clearToken();
      setToken(null);
      setCurrentUser(null);
      setLoading(false);
    });

    const bootstrapSession = async () => {
      const storedToken = tokenStorage.getToken();
      if (!storedToken) {
        if (!cancelled) setLoading(false);
        return;
      }

      const isAlive = await sessionTracker.verifySessionAlive();
      if (cancelled) return;
      if (!isAlive) {
        // Browser / last tab was closed previously — revoke stale JWT and force fresh login
        api.logout(storedToken);
        clearSession();
        setLoading(false);
        return;
      }

      await refreshUser();
    };

    bootstrapSession();

    return () => {
      cancelled = true;
      unsubscribe();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const login = async (credentials: any) => {
    const response = await api.login(credentials);
    if (response.success) {
      const newToken = response.data.token;
      tokenStorage.setToken(newToken);
      sessionTracker.markAuthenticated();
      setToken(newToken);
      setCurrentUser(response.data.user);
      return response.data.user;
    }
  };

  const logout = () => {
    const activeToken = token || tokenStorage.getToken();
    sessionTracker.broadcastLogout();
    if (activeToken) {
      api.logout(activeToken);
    }
    clearSession();
  };

  return (
    <AuthContext.Provider
      value={{
        currentUser,
        token,
        isAuthenticated: !!currentUser,
        loading,
        login,
        logout,
        refreshUser,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
