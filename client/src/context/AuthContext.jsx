import { createContext, useContext, useState, useEffect, useCallback } from "react";
import api from "../utils/api";
import socket from "../utils/socket";

const AuthContext = createContext();

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(null);
  const [loading, setLoading] = useState(true);
  const [unreadConversations, setUnreadConversations] = useState({});
  const userId = user?.id || user?._id;

  const markConversationRead = useCallback((conversationId) => {
    setUnreadConversations(previous => {
      if (!previous[conversationId]) return previous;
      const next = { ...previous };
      delete next[conversationId];
      return next;
    });
  }, []);

  useEffect(() => {
    if (!userId) return;
    const receiveMessage = (message) => {
      const sender = message.sender_id?._id || message.sender_id?.id || message.sender_id;
      const conversation = message.conversation_id;
      if (String(sender) === String(userId)) return;
      if (document.visibilityState === 'visible' && window.location.pathname === `/chat/${conversation}`) return;
      setUnreadConversations(previous => ({ ...previous, [conversation]: (previous[conversation] || 0) + 1 }));
    };
    socket.on('receiveMessage', receiveMessage);
    return () => socket.off('receiveMessage', receiveMessage);
  }, [userId]);

  useEffect(() => {
    const syncSession = () => {
      const storedToken = localStorage.getItem("token");
      const storedUser = localStorage.getItem("user");
      try {
        const parsedUser = storedToken && storedUser ? JSON.parse(storedUser) : null;
        setToken(parsedUser ? storedToken : null);
        setUser(parsedUser);
      } catch {
        localStorage.removeItem("token");
        localStorage.removeItem("user");
        setToken(null);
        setUser(null);
      }
      setUnreadConversations({});
    };
    const onStorage = (event) => {
      if (event.storageArea === localStorage && (event.key === "token" || event.key === null)) {
        syncSession();
      }
    };
    syncSession();
    setLoading(false);
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (!token) return;
    socket.connect();
    return () => socket.disconnect();
  }, [token]);

  const login = async (email, password) => {
    const res = await api.post("/auth/login", { email, password });

    const { token: newToken, user: newUser } = res.data;

    localStorage.setItem("token", newToken);
    localStorage.setItem("user", JSON.stringify(newUser));

    setToken(newToken);
    setUser(newUser);

    return newUser;
  };

  const logout = () => {
    localStorage.removeItem("token");
    localStorage.removeItem("user");

    setToken(null);
    setUser(null);
    setUnreadConversations({});

    socket.disconnect();
  };

  const updateUser = (updatedFields) => {
    setUser((prev) => {
      const merged = { ...prev, ...updatedFields };
      localStorage.setItem("user", JSON.stringify(merged));
      return merged;
    });
  };

  return (
    <AuthContext.Provider value={{ user, token, loading, login, logout, updateUser, unreadConversations, markConversationRead }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  return useContext(AuthContext);
};
