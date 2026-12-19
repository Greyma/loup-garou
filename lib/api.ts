import axios from "axios";

const API_URL = process.env.NEXT_PUBLIC_BACKEND_URL
  ? `${process.env.NEXT_PUBLIC_BACKEND_URL}/api`
  : "/api"; // En production Vercel, passe par le rewrite proxy

// Interface pour la réponse de création/rejoindre une partie
interface GameResponse {
  code: string;
  narratorCode?: string;
  role?: string;
}

// Interface pour les données d'une partie
interface GameData {
  id: string;
  name: string;
  players: string[];
  spectators: string[];
  status: string;
}

// Interface pour un rôle
export interface Role {
  name: string;
  count?: number;
  description?: string;
}

// Instance axios avec configuration de base et intercepteur pour le token
const api = axios.create({
  baseURL: API_URL,
  headers: { "Content-Type": "application/json" },
});

api.interceptors.request.use((config) => {
  if (typeof window !== "undefined") {
    const token = localStorage.getItem("token");
    if (token) {
      if (config.headers) {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }
  }
  return config;
});

// Inscription d'un utilisateur
export const registerUser = async (username: string, password: string): Promise<string> => {
  const response = await api.post<{ token: string }>("/auth/register", { username, password });
  return response.data.token;
};

// Connexion d'un utilisateur
export const loginUser = async (username: string, password: string): Promise<string> => {
  const response = await api.post<{ token: string }>("/auth/login", { username, password });
  return response.data.token;
};

// Rejoindre une partie existante
export const joinGame = async (gameCode: string): Promise<string> => {
  const response = await api.post<GameResponse>("/game/join", { code: gameCode });
  if (!response.data.code) throw new Error("Code de partie non reçu");
  return response.data.code;
};

// Regarder une partie en tant que spectateur
export const watchGame = async (gameCode: string): Promise<string> => {
  const response = await api.post<GameResponse>("/game/watch", { code: gameCode });
  if (!response.data.code) throw new Error("Code de partie non reçu");
  return response.data.code;
};

// Récupérer les infos d'une partie
export const getGame = async (code: string): Promise<GameData> => {
  const response = await api.get<GameData>(`/game/${code}`);
  return response.data;
};

// Créer une nouvelle partie (retourne le code joueur + le code narrateur)
export const createGame = async (): Promise<{ code: string; narratorCode: string }> => {
  const response = await api.post<GameResponse>("/game/create");
  if (!response.data.code) throw new Error("Code de partie non reçu");
  return { code: response.data.code, narratorCode: response.data.narratorCode || "" };
};

// Résoudre un narratorCode en gameCode
export const resolveNarratorCode = async (narratorCode: string): Promise<{ code: string; narratorCode: string; status: string }> => {
  const response = await api.get<{ code: string; narratorCode: string; status: string }>(`/game/narrator/${narratorCode}`);
  return response.data;
};

// Rejoindre une partie (retourne code + rôle assigné si auto-spectateur)
export const joinGameWithRole = async (gameCode: string): Promise<{ code: string; role: string }> => {
  const response = await api.post<GameResponse>("/game/join", { code: gameCode });
  if (!response.data.code) throw new Error("Code de partie non reçu");
  return { code: response.data.code, role: response.data.role || "player" };
};

// Démarrer une partie
export const startGame = async (gameCode: string, narratorCode: string): Promise<{ message: string; code: string }> => {
  const response = await api.post<{ message: string; code: string }>(`/game/start/${gameCode}`, { narratorCode });
  return response.data;
};

// Ajouter un rôle
export const addRole = async (name: string, description: string): Promise<Role> => {
  const response = await api.post<Role>("/roles", { name, description });
  return response.data;
};

// Récupérer la liste des rôles
export const getRoles = async (): Promise<Role[]> => {
  const response = await api.get<Role[]>("/roles");
  return response.data;
};

// Connexion avec le type de compte (narrateur ou joueur)
export const loginWithRole = async (username: string, password: string): Promise<{ token: string; role: string }> => {
  const response = await api.post<{ token: string; role?: string }>("/auth/login", { username, password });
  return { token: response.data.token, role: response.data.role || "player" };
};

// Profil du compte connecté
export const getMe = async (): Promise<{ username: string; role: string }> => {
  const response = await api.get<{ username: string; role: string }>("/auth/me");
  return response.data;
};

// ── Monitoring (compte narrateur) ──
export interface MetricBucket {
  t: string;
  http: number;
  socketEvents: number;
  requests: number;
  errors: number;
  http4xx: number;
  pageViews: number;
  socketConnects: number;
  socketsMax: number;
  voiceMax: number;
  roomsMax: number;
  httpMsAvg: number;
  httpMsMax: number;
  cpuPct: number;
  mediaCpuPct: number;
  memMb: number;
}

export interface LiveStats {
  sockets: number;
  voice: number;
  rooms: number;
  memMb: number;
  cpuPct: number;
  mediaCpuPct: number;
  uptimeS: number;
  usersToday: number;
  gamesInProgress: number;
  totalUsers?: number;
}

export interface MetricsResponse {
  range: string;
  tz: string;
  bucket: { unit: string; binSize: number; ms: number };
  series: MetricBucket[];
  totals: Record<string, number>;
  peaks: {
    requestsPerMinute: { value: number; t: string } | null;
    connections: { value: number; t: string } | null;
    voice: { value: number; t: string } | null;
  };
  heatmap: { dow: number; hour: number; reqAvg: number; connAvg: number; connMax: number }[];
  topHours: { t: string; requests: number; http: number; socketEvents: number; connections: number; voice: number }[];
  dailyUsers: { day: string; users: number }[];
  live: LiveStats;
}

export const getMetrics = async (range: string, tz: string): Promise<MetricsResponse> => {
  const response = await api.get<MetricsResponse>("/admin/metrics", { params: { range, tz } });
  return response.data;
};

export const getLiveStats = async (): Promise<LiveStats> => {
  const response = await api.get<LiveStats>("/admin/live");
  return response.data;
};

// Gestion des erreurs globales (optionnel)
api.interceptors.response.use(
  (response) => response,
  (error) => {
    const message = error.response?.data?.error || "Erreur inattendue";
    return Promise.reject(new Error(message));
  }
);
