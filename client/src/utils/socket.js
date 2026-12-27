import { io } from "socket.io-client";

const API_BASE = import.meta.env.VITE_API_URL || "https://meetsync-7f0a.onrender.com/api";

// Ensure we connect to the root of the server, not the `/api` subpath.
const socketUrl = API_BASE.endsWith("/api")
    ? API_BASE.slice(0, -4)
    : API_BASE;

const socket = io(socketUrl, {
  withCredentials: true,
  transports: ["polling", "websocket"],
  autoConnect: false,
  auth: (callback) => callback({ token: localStorage.getItem("token") }),
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 500,
  reconnectionDelayMax: 3000,
});

export default socket;
