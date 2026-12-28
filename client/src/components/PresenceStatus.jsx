import { useSocketOnline } from "../hooks/usePresence";

const labelFor = (online) => online === true ? "Online" : online === false ? "Offline" : "Status unavailable";

export function PresenceDot({ online, className = "h-1.5 w-1.5", decorative = false }) {
  return <span
    className={`inline-block shrink-0 rounded-full ${className}`}
    style={{
      backgroundColor: online === true ? "#34d399" : "#8c8c99",
      boxShadow: online === true ? "0 0 6px rgba(52,211,153,0.55)" : "none",
    }}
    aria-hidden={decorative || undefined}
    role={decorative ? undefined : "img"}
    aria-label={decorative ? undefined : labelFor(online)}
    title={labelFor(online)}
  />;
}

export function PresenceStatus({ online, className = "" }) {
  return <span className={`inline-flex items-center gap-1.5 text-[11px] text-white/50 ${className}`}>
    <PresenceDot online={online} decorative />{labelFor(online)}
  </span>;
}

export default function CurrentUserStatus() {
  const online = useSocketOnline();
  return <PresenceStatus online={online} className="mt-0.5" />;
}
