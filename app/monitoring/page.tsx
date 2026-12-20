"use client";
import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { getMe, getMetrics, getLiveStats, loginWithRole, MetricsResponse, LiveStats } from "@/lib/api";
import { C, Card, Heatmap, Legend, Lines, StackedBars, StatTile, fmtFull } from "@/components/monitoring/charts";

const RANGES = [
  { key: "1h", label: "1 heure" },
  { key: "24h", label: "24 heures" },
  { key: "7d", label: "7 jours" },
  { key: "30d", label: "30 jours" },
  { key: "90d", label: "90 jours" },
];

const BUCKET_LABEL: Record<string, string> = {
  "1h": "par minute",
  "24h": "par tranche de 15 min",
  "7d": "par heure",
  "30d": "par tranche de 6 h",
  "90d": "par jour",
};

function makeFormatters(range: string) {
  const time = new Intl.DateTimeFormat("fr-FR", { hour: "2-digit", minute: "2-digit" });
  const dayHour = new Intl.DateTimeFormat("fr-FR", { weekday: "short", hour: "2-digit" });
  const day = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" });
  const full = new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const fullDay = new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" });
  const x = (t: string) => {
    const d = new Date(t);
    if (range === "1h" || range === "24h") return time.format(d);
    if (range === "7d") return dayHour.format(d);
    return day.format(d);
  };
  const tip = (t: string) => (range === "90d" ? fullDay.format(new Date(t)) : full.format(new Date(t)));
  return { x, tip, full: (t: string) => full.format(new Date(t)) };
}

function fmtUptime(s: number) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} j ${h} h` : h ? `${h} h ${m} min` : `${m} min`;
}

export default function MonitoringPage() {
  const router = useRouter();
  const [auth, setAuth] = useState<"checking" | "ok" | "login">("checking");
  const [authError, setAuthError] = useState<string | null>(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  const [range, setRange] = useState("24h");
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [live, setLive] = useState<LiveStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [heatMetric, setHeatMetric] = useState<"reqAvg" | "connAvg">("reqAvg");
  const [lastUpdate, setLastUpdate] = useState<Date | null>(null);

  const tz = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone, []);
  const fmt = useMemo(() => makeFormatters(range), [range]);

  // Accès réservé au compte narrateur
  useEffect(() => {
    if (!localStorage.getItem("token")) return setAuth("login");
    getMe()
      .then((me) => {
        if (me.role === "narrator") setAuth("ok");
        else {
          setAuthError("Le monitoring est réservé au compte narrateur.");
          setAuth("login");
        }
      })
      .catch(() => setAuth("login"));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const { token, role } = await loginWithRole(username, password);
      if (role !== "narrator") return setAuthError("Ce compte n'est pas un compte narrateur.");
      localStorage.setItem("token", token);
      setAuthError(null);
      setAuth("ok");
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Erreur d'authentification");
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getMetrics(range, tz);
      setData(res);
      setLive(res.live);
      setError(null);
      setLastUpdate(new Date());
    } catch (err) {
      setError(err instanceof Error ? err.message : "Impossible de charger les métriques");
    } finally {
      setLoading(false);
    }
  }, [range, tz]);

  // Données de la période : au changement de période, puis chaque minute
  useEffect(() => {
    if (auth !== "ok") return;
    load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [auth, load]);

  // En direct : toutes les 5 secondes
  useEffect(() => {
    if (auth !== "ok") return;
    const id = setInterval(() => {
      getLiveStats().then(setLive).catch(() => {});
    }, 5000);
    return () => clearInterval(id);
  }, [auth]);

  if (auth === "checking") {
    return <div className="min-h-screen flex items-center justify-center" style={{ background: C.page, color: C.ink2 }}>Chargement…</div>;
  }

  if (auth === "login") {
    return (
      <div className="min-h-screen flex items-center justify-center p-4" style={{ background: C.page, color: C.ink }}>
        <form onSubmit={handleLogin} className="w-full max-w-sm space-y-4 rounded-xl p-6" style={{ background: C.surface, border: `1px solid ${C.border}` }}>
          <h1 className="text-xl font-semibold">Monitoring — connexion narrateur</h1>
          <input
            className="w-full rounded-lg bg-black/40 p-2 outline-none ring-1 ring-white/10 focus:ring-blue-500"
            placeholder="Nom d'utilisateur"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            autoComplete="username"
          />
          <input
            className="w-full rounded-lg bg-black/40 p-2 outline-none ring-1 ring-white/10 focus:ring-blue-500"
            placeholder="Mot de passe"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
          />
          {authError && <p className="text-sm text-red-400">{authError}</p>}
          <button type="submit" className="w-full rounded-lg bg-blue-600 p-2 font-semibold hover:bg-blue-500">Se connecter</button>
        </form>
      </div>
    );
  }

  const t = data?.totals;
  const series = data?.series ?? [];
  const reqSeries = [
    { key: "socketEvents", label: "Messages temps réel (jeu, voix, chat)", color: C.s1 },
    { key: "http", label: "Requêtes API (connexion, parties…)", color: C.s2 },
  ];
  const connSeries = [
    { key: "socketsMax", label: "Connectés", color: C.s1 },
    { key: "voiceMax", label: "En vocal", color: C.s2 },
  ];
  const cpuSeries = [
    { key: "cpuPct", label: "Serveur", color: C.s1 },
    { key: "mediaCpuPct", label: "Voix", color: C.s2 },
  ];
  const noData = data && (t?.minutesRecorded || 0) === 0;

  return (
    <div className="min-h-screen p-4 md:p-6" style={{ background: C.page, color: C.ink, fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif' }}>
      <div className="mx-auto max-w-7xl space-y-4">
        {/* En-tête */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-semibold">Monitoring</h1>
            <p className="text-xs" style={{ color: C.ink2 }}>
              loupgarou.devup-umbb.com · fuseau {tz}
              {lastUpdate && ` · mis à jour ${lastUpdate.toLocaleTimeString("fr-FR")}`}
            </p>
          </div>
          <div className="flex gap-2">
            <button onClick={() => router.push("/narrator")} className="rounded-lg px-3 py-1.5 text-sm hover:bg-white/10" style={{ border: `1px solid ${C.border}` }}>
              ← Panneau narrateur
            </button>
            <button onClick={load} className="rounded-lg px-3 py-1.5 text-sm hover:bg-white/10" style={{ border: `1px solid ${C.border}` }}>
              ↻ Actualiser
            </button>
          </div>
        </div>

        {/* Période : une seule ligne, au-dessus de tout ce qu'elle filtre */}
        <div className="flex flex-wrap gap-1" role="radiogroup" aria-label="Période">
          {RANGES.map((r) => (
            <button
              key={r.key}
              role="radio"
              aria-checked={range === r.key}
              onClick={() => setRange(r.key)}
              className="rounded-lg px-3 py-1.5 text-sm transition-colors"
              style={{
                background: range === r.key ? "#2a2a2a" : "transparent",
                border: `1px solid ${range === r.key ? "#5a5a5a" : C.border}`,
                fontWeight: range === r.key ? 600 : 400,
              }}
            >
              {range === r.key && "✓ "}
              {r.label}
            </button>
          ))}
        </div>

        {error && <div className="rounded-lg border border-red-500/40 bg-red-900/30 px-3 py-2 text-sm text-red-200">{error}</div>}

        {/* En direct */}
        <div>
          <h2 className="mb-2 flex items-center gap-2 text-sm font-semibold">
            <span className="inline-block h-2 w-2 animate-pulse rounded-full" style={{ background: "#0aac23" }} />
            En direct <span className="font-normal" style={{ color: C.ink2 }}>(toutes les 5 s)</span>
          </h2>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-8">
            <StatTile label="Connectés maintenant" value={live ? fmtFull(live.sockets) : "–"} />
            <StatTile label="En vocal" value={live ? fmtFull(live.voice) : "–"} />
            <StatTile label="Salons ouverts" value={live ? fmtFull(live.rooms) : "–"} />
            <StatTile label="Parties en cours" value={live ? fmtFull(live.gamesInProgress) : "–"} />
            <StatTile label="Utilisateurs aujourd'hui" value={live ? fmtFull(live.usersToday) : "–"} sub={data?.live.totalUsers !== undefined ? `${fmtFull(data.live.totalUsers)} comptes au total` : undefined} />
            <StatTile label="CPU serveur" value={live ? `${live.cpuPct} %` : "–"} sub="% d'un cœur" />
            <StatTile label="CPU voix" value={live ? `${live.mediaCpuPct} %` : "–"} sub="mediasoup, 2 cœurs = 200 %" />
            <StatTile label="Mémoire" value={live ? `${live.memMb} Mo` : "–"} sub={live ? `en ligne depuis ${fmtUptime(live.uptimeS)}` : undefined} />
          </div>
        </div>

        <div style={{ opacity: loading && data ? 0.6 : 1, transition: "opacity .2s" }} className="space-y-4">
          {noData && (
            <div className="rounded-lg px-3 py-2 text-sm" style={{ background: C.surface, border: `1px solid ${C.border}`, color: C.ink2 }}>
              Pas encore de données sur cette période : la collecte a commencé à la mise en ligne du monitoring. Les graphiques se remplissent minute par minute.
            </div>
          )}

          {/* Chiffres clés de la période */}
          <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
            <StatTile label="Requêtes reçues" value={t ? fmtFull(t.requests) : "–"} sub={t ? `${fmtFull(t.socketEvents)} temps réel · ${fmtFull(t.http)} API` : undefined} />
            <StatTile
              label="Pic de requêtes"
              value={data?.peaks.requestsPerMinute ? `${fmtFull(data.peaks.requestsPerMinute.value)} / min` : "–"}
              sub={data?.peaks.requestsPerMinute ? fmt.full(data.peaks.requestsPerMinute.t) : undefined}
            />
            <StatTile
              label="Pic de connectés simultanés"
              value={data?.peaks.connections ? fmtFull(data.peaks.connections.value) : "–"}
              sub={data?.peaks.connections ? fmt.full(data.peaks.connections.t) : undefined}
            />
            <StatTile
              label="Pic en vocal"
              value={data?.peaks.voice ? fmtFull(data.peaks.voice.value) : "–"}
              sub={data?.peaks.voice ? fmt.full(data.peaks.voice.t) : "limite actuelle ≈ 500"}
            />
            <StatTile label="Utilisateurs uniques" value={t ? fmtFull(t.uniqueUsers) : "–"} sub={t ? `${fmtFull(t.socketConnects)} connexions · ${fmtFull(t.pageViews)} pages vues` : undefined} />
            <StatTile label="Parties" value={t ? `${fmtFull(t.gamesStarted)} lancées` : "–"} sub={t ? `${fmtFull(t.gamesCreated)} créées · ${fmtFull(t.votes)} votes · ${fmtFull(t.chatMessages)} messages chat` : undefined} />
            <StatTile label="Temps de réponse API" value={t ? `${fmtFull(t.httpMsAvg)} ms` : "–"} sub="moyenne sur la période" />
            <StatTile
              label="Erreurs serveur (5xx)"
              value={t ? fmtFull(t.errors) : "–"}
              accent={t && t.errors > 0 ? "#dc3c3d" : undefined}
              sub={t ? `${t.errors > 0 ? "⚠ à surveiller · " : "✓ aucune · "}${fmtFull(t.http4xx)} refus 4xx` : undefined}
            />
          </div>

          {/* Santé du vocal : diagnostics envoyés par les navigateurs des joueurs */}
          <section>
            <h2 className="mb-1 text-sm font-semibold">Santé du vocal</h2>
            <p className="mb-2 text-xs text-[#a3a3a3]">
              Remonté par le navigateur de chaque joueur. Beaucoup d’échecs réseau = réseaux qui bloquent les ports audio (relais TURN à prévoir).
            </p>
            <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
              <StatTile
                label="Connexions audio réussies"
                value={t ? fmtFull(t.voiceOk ?? 0) : "–"}
                sub={t ? `dont ${fmtFull(t.voiceTcp ?? 0)} via TCP (réseau filtré)` : undefined}
              />
              <StatTile
                label="Échecs réseau audio"
                value={t ? fmtFull(t.voiceIceFailed ?? 0) : "–"}
                accent={t && (t.voiceIceFailed ?? 0) > 0 ? "#dc3c3d" : undefined}
                sub={t ? `${fmtFull(t.voiceSetupErrors ?? 0)} erreurs de démarrage · ${fmtFull(t.voiceReconnects ?? 0)} reconnexions auto` : undefined}
              />
              <StatTile
                label="Micro refusé ou absent"
                value={t ? fmtFull((t.voiceMicDenied ?? 0) + (t.voiceNoMicApi ?? 0)) : "–"}
                sub={t ? `${fmtFull(t.voiceNoMicApi ?? 0)} navigateurs sans micro · écoute seule` : undefined}
              />
              <StatTile
                label="Son bloqué par le navigateur"
                value={t ? fmtFull(t.voiceAutoplayBlocked ?? 0) : "–"}
                sub={t ? `${fmtFull(t.voiceAutoplayUnlocked ?? 0)} débloqués d’un toucher` : undefined}
              />
            </div>
          </section>

          <Card title={`Requêtes ${BUCKET_LABEL[range]}`} subtitle="Tout ce que le serveur reçoit : messages temps réel (jeu, vocal, chat) et appels API" right={<Legend series={reqSeries} />}>
            <StackedBars data={series as never} series={reqSeries} height={240} formatX={fmt.x} formatTip={fmt.tip} />
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card title="Personnes connectées en même temps" subtitle={`Maximum atteint ${BUCKET_LABEL[range]}`}>
              <Lines data={series as never} series={connSeries} formatX={fmt.x} formatTip={fmt.tip} />
            </Card>
            <Card title="Charge du serveur (CPU)" subtitle="Maximum par créneau, en % d'un cœur">
              <Lines data={series as never} series={cpuSeries} formatX={fmt.x} formatTip={fmt.tip} unit=" %" />
            </Card>
          </div>

          <div className="grid gap-4 lg:grid-cols-3">
            <div className="lg:col-span-2">
              <Card
                title="Quand viennent les joueurs ?"
                subtitle="Moyenne par jour de la semaine et par heure, sur les 4 dernières semaines"
                right={
                  <div className="flex gap-1 text-xs" role="radiogroup" aria-label="Mesure">
                    {(
                      [
                        ["reqAvg", "Requêtes"],
                        ["connAvg", "Connectés"],
                      ] as const
                    ).map(([k, l]) => (
                      <button
                        key={k}
                        role="radio"
                        aria-checked={heatMetric === k}
                        onClick={() => setHeatMetric(k)}
                        className="rounded px-2 py-1"
                        style={{ background: heatMetric === k ? "#2a2a2a" : "transparent", border: `1px solid ${C.border}` }}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                }
              >
                <Heatmap cells={data?.heatmap ?? []} valueKey={heatMetric} valueLabel={heatMetric === "reqAvg" ? "requêtes/h" : "connectés"} />
              </Card>
            </div>
            <Card title="Utilisateurs uniques par jour">
              <StackedBars
                data={(data?.dailyUsers ?? []).map((d) => ({ t: `${d.day}T12:00:00`, users: d.users }))}
                series={[{ key: "users", label: "utilisateurs", color: C.s1 }]}
                height={200}
                formatX={(v) => new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short" }).format(new Date(v))}
                formatTip={(v) => new Intl.DateTimeFormat("fr-FR", { weekday: "long", day: "numeric", month: "long" }).format(new Date(v))}
              />
            </Card>
          </div>

          <Card title="Les 10 heures les plus chargées" subtitle="Sur la période choisie">
            <div className="overflow-x-auto">
              <table className="w-full text-sm" style={{ fontVariantNumeric: "tabular-nums" }}>
                <thead>
                  <tr className="text-left text-xs" style={{ color: C.ink2 }}>
                    <th className="py-1 pr-4 font-normal">Heure</th>
                    <th className="py-1 pr-4 text-right font-normal">Requêtes</th>
                    <th className="py-1 pr-4 text-right font-normal">Temps réel</th>
                    <th className="py-1 pr-4 text-right font-normal">API</th>
                    <th className="py-1 pr-4 text-right font-normal">Connectés (max)</th>
                    <th className="py-1 text-right font-normal">Vocal (max)</th>
                  </tr>
                </thead>
                <tbody>
                  {(data?.topHours ?? []).map((h) => (
                    <tr key={h.t} style={{ borderTop: `1px solid ${C.grid}` }}>
                      <td className="py-1.5 pr-4">{fmt.full(h.t)}</td>
                      <td className="py-1.5 pr-4 text-right font-semibold">{fmtFull(h.requests)}</td>
                      <td className="py-1.5 pr-4 text-right">{fmtFull(h.socketEvents)}</td>
                      <td className="py-1.5 pr-4 text-right">{fmtFull(h.http)}</td>
                      <td className="py-1.5 pr-4 text-right">{fmtFull(h.connections)}</td>
                      <td className="py-1.5 text-right">{fmtFull(h.voice)}</td>
                    </tr>
                  ))}
                  {(data?.topHours ?? []).length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-3 text-center" style={{ color: C.ink2 }}>
                        Pas encore de données
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {/* Vue tableau (accessibilité / export) */}
          <details className="rounded-xl p-4" style={{ background: C.surface, border: `1px solid ${C.border}` }}>
            <summary className="cursor-pointer text-sm font-semibold">Voir toutes les données de la période en tableau</summary>
            <div className="mt-3 max-h-96 overflow-auto">
              <table className="w-full text-xs" style={{ fontVariantNumeric: "tabular-nums" }}>
                <thead className="sticky top-0" style={{ background: C.surface, color: C.ink2 }}>
                  <tr className="text-left">
                    <th className="py-1 pr-3 font-normal">Créneau</th>
                    <th className="py-1 pr-3 text-right font-normal">Requêtes</th>
                    <th className="py-1 pr-3 text-right font-normal">Temps réel</th>
                    <th className="py-1 pr-3 text-right font-normal">API</th>
                    <th className="py-1 pr-3 text-right font-normal">Erreurs</th>
                    <th className="py-1 pr-3 text-right font-normal">Connectés</th>
                    <th className="py-1 pr-3 text-right font-normal">Vocal</th>
                    <th className="py-1 pr-3 text-right font-normal">API ms (moy.)</th>
                    <th className="py-1 pr-3 text-right font-normal">CPU %</th>
                    <th className="py-1 text-right font-normal">CPU voix %</th>
                  </tr>
                </thead>
                <tbody>
                  {series
                    .filter((b) => b.requests > 0 || b.socketsMax > 0)
                    .slice()
                    .reverse()
                    .map((b) => (
                      <tr key={b.t} style={{ borderTop: `1px solid ${C.grid}` }}>
                        <td className="py-1 pr-3">{fmt.tip(b.t)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.requests)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.socketEvents)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.http)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.errors)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.socketsMax)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.voiceMax)}</td>
                        <td className="py-1 pr-3 text-right">{fmtFull(b.httpMsAvg)}</td>
                        <td className="py-1 pr-3 text-right">{b.cpuPct}</td>
                        <td className="py-1 text-right">{b.mediaCpuPct}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </details>
        </div>
      </div>
    </div>
  );
}
