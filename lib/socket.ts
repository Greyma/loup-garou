import { io, Socket, ManagerOptions, SocketOptions } from "socket.io-client";

/**
 * Le polling HTTP n'est utilisé que si on passe par le proxy Vercel (qui ne relaie pas
 * les WebSockets). Sur le VPS (Nginx), on utilise WebSocket : beaucoup moins de requêtes
 * et de latence qu'avec le polling.
 *   - NEXT_PUBLIC_SOCKET_POLLING_ONLY=1 → force le polling
 *   - sinon polling automatique uniquement sur *.vercel.app sans NEXT_PUBLIC_BACKEND_URL
 */
function shouldUsePollingOnly(): boolean {
  if (process.env.NEXT_PUBLIC_SOCKET_POLLING_ONLY === "1") return true;
  if (process.env.NEXT_PUBLIC_BACKEND_URL) return false;
  return typeof window !== "undefined" && window.location.hostname.endsWith(".vercel.app");
}

/**
 * Crée un socket authentifié (JWT lu dans localStorage à chaque (re)connexion).
 * @param namespace "" pour le namespace principal, "/voice-chat" pour la voix
 */
export function createSocket(
  namespace = "",
  options: Partial<ManagerOptions & SocketOptions> = {}
): Socket {
  const backendUrl = process.env.NEXT_PUBLIC_BACKEND_URL || "";
  const pollingOnly = shouldUsePollingOnly();
  const url = `${backendUrl}${namespace}` || "/";

  return io(url, {
    auth: (cb) => cb({ token: typeof window !== "undefined" ? localStorage.getItem("token") : null }),
    transports: pollingOnly ? ["polling"] : ["websocket", "polling"],
    upgrade: !pollingOnly,
    ...options,
  });
}

/** Erreur renvoyée par le serveur quand le token est absent, invalide ou expiré. */
export function isUnauthorizedError(err: Error): boolean {
  return err?.message === "unauthorized";
}
