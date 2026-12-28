import { useEffect, useState, useSyncExternalStore } from "react";
import socket from "../utils/socket";

function subscribeToConnection(notify) {
  socket.on("connect", notify);
  socket.on("disconnect", notify);
  return () => {
    socket.off("connect", notify);
    socket.off("disconnect", notify);
  };
}

export function useSocketOnline() {
  return useSyncExternalStore(subscribeToConnection, () => socket.connected);
}

export function usePresence(userId) {
  const connected = useSocketOnline();
  const [presence, setPresence] = useState(null);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    let version = 0;

    const watch = () => {
      const request = ++version;
      socket.timeout(5000).emit("presence:watch", userId, (error, online) => {
        if (active && request === version && socket.connected) {
          setPresence({ userId, online: error ? null : online });
        }
      });
    };
    const change = (update) => {
      if (update.userId === userId) {
        version++;
        setPresence(update);
      }
    };
    const disconnect = () => {
      version++;
      setPresence(null);
    };

    socket.on("connect", watch);
    socket.on("disconnect", disconnect);
    socket.on("presence:changed", change);
    if (socket.connected) watch();
    return () => {
      active = false;
      socket.off("connect", watch);
      socket.off("disconnect", disconnect);
      socket.off("presence:changed", change);
      if (socket.connected) socket.emit("presence:unwatch", userId);
    };
  }, [userId]);

  return connected && presence && presence.userId === userId ? presence.online : null;
}
