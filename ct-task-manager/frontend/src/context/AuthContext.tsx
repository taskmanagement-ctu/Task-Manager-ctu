import React, { createContext, useContext, useState, useEffect, ReactNode } from 'react';
import { api, User, tokenStorage } from '../services/api';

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
  const [token, setToken] = useState<string | null>(tokenStorage.getToken());
  const [loading, setLoading] = useState<boolean>(true);

  const clearSession = () => {
    tokenStorage.clearToken();
    setToken(null);
    setCurrentUser(null);
  };

  const refreshUser = async () => {
    try {
      const activeToken = tokenStorage.getToken();
      if (activeToken) {
        const response = await api.getCurrentUser();
        if (response && response.success && response.data?.user) {
          setCurrentUser(response.data.user);
        } else {
          clearSession();
        }
      } else {
        setCurrentUser(null);
      }
    } catch {
      // Session has expired or is invalid; silently clear state
      clearSession();
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    refreshUser();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  const login = async (credentials: any) => {
    const response = await api.login(credentials);
    if (response.success) {
      const newToken = response.data.token;
      tokenStorage.setToken(newToken);
      setToken(newToken);
      setCurrentUser(response.data.user);
      return response.data.user;
    }
  };

  const logout = () => {
    const activeToken = token || tokenStorage.getToken();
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
