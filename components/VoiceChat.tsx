import React, { useEffect, useRef, useState, useCallback } from "react";
import { Socket } from "socket.io-client";
import { createSocket } from "@/lib/socket";
import { Device, types as mediasoupTypes } from "mediasoup-client";

interface VoiceChatProps {
  gameCode: string;
  showControls?: boolean;
  onSpeakingChange?: (peerId: string, isSpeaking: boolean) => void;
  onMuteChange?: (isMuted: boolean) => void;
  gameSocket?: Socket | null;
  isNarrator?: boolean;
  isSpectator?: boolean;
}

// Contraintes audio optimisées pour la voix (basse latence, faible bande passante)
const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
  sampleRate: 16000,
  sampleSize: 16,
};

const VoiceChat: React.FC<VoiceChatProps> = ({
  gameCode,
  showControls = true,
  onSpeakingChange,
  onMuteChange,
  gameSocket,
  isNarrator = false,
  isSpectator = false,
}) => {
  const socketRef = useRef<Socket | null>(null);
  const deviceRef = useRef<Device | null>(null);
  const sendTransportRef = useRef<mediasoupTypes.Transport | null>(null);
  const recvTransportRef = useRef<mediasoupTypes.Transport | null>(null);
  const producerRef = useRef<mediasoupTypes.Producer | null>(null);
  const consumersRef = useRef<Map<string, mediasoupTypes.Consumer>>(new Map());

  const [remoteStreams, setRemoteStreams] = useState<Record<string, MediaStream>>({});
  const [isMuted, setIsMuted] = useState(true);
  const [isPTTActive, setIsPTTActive] = useState(false);
  const [isConnected, setIsConnected] = useState(false);
  // État du micro : ok, refusé, non supporté par le navigateur, ou absent (spectateur)
  const [micState, setMicState] = useState<"pending" | "ok" | "denied" | "unsupported" | "none">("pending");
  // État réseau de la voix
  const [netState, setNetState] = useState<"connecting" | "connected" | "reconnecting" | "failed">("connecting");
  // Le navigateur bloque la lecture automatique tant que l'utilisateur n'a pas interagi
  const [audioBlocked, setAudioBlocked] = useState(false);
  const reportRef = useRef<(event: string, detail?: string) => void>(() => {});

  const localStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const localAnalyserRef = useRef<AnalyserNode | null>(null);
  const speakingCheckIntervalRef = useRef<NodeJS.Timeout | null>(null);

  const [voicePermissions, setVoicePermissions] = useState<{
    canSpeak: boolean;
    canHearIds?: string[] | null;
    narratorVoiceId?: string | null;
  } | null>(null);

  const audioElementsRef = useRef<Record<string, HTMLAudioElement>>({});
  const voicePermissionsRef = useRef(voicePermissions);
  const gameSocketRef = useRef<Socket | null>(gameSocket ?? null);

  useEffect(() => {
    voicePermissionsRef.current = voicePermissions;
  }, [voicePermissions]);
  useEffect(() => {
    gameSocketRef.current = gameSocket ?? null;
  }, [gameSocket]);

  const SPEAKING_THRESHOLD = 25;

  // Tracking du dernier état de parole envoyé au serveur (évite le spam)
  const lastSpeakingStateRef = useRef<boolean>(false);

  const checkAudioLevel = useCallback(
    (analyser: AnalyserNode, peerId: string) => {
      const dataArray = new Uint8Array(analyser.frequencyBinCount);
      analyser.getByteFrequencyData(dataArray);
      const average = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
      const isSpeaking = average > SPEAKING_THRESHOLD;
      // L'indicateur "parle" est affiché via le broadcast serveur (player_speaking),
      // indexé par gameSocketId : pas de setState local ici (évitait des re-renders inutiles).

      // Pour le micro local, envoyer l'état au serveur pour broadcast
      if (peerId === "local" && socketRef.current?.connected) {
        if (isSpeaking !== lastSpeakingStateRef.current) {
          lastSpeakingStateRef.current = isSpeaking;
          socketRef.current.emit("speaking_change", {
            roomCode: gameCode,
            isSpeaking,
          });
        }
      }
    },
    [gameCode]
  );

  const setupAudioAnalyser = useCallback(
    (stream: MediaStream): AnalyserNode | undefined => {
      if (!audioContextRef.current) {
        audioContextRef.current = new (window.AudioContext ||
          (window as typeof window & { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      }
      try {
        const analyser = audioContextRef.current.createAnalyser();
        const source = audioContextRef.current.createMediaStreamSource(stream);
        source.connect(analyser);
        analyser.fftSize = 128;
        return analyser;
      } catch (err) {
        console.error("Erreur création analyseur audio:", err);
        return undefined;
      }
    },
    []
  );

  // Lecture d'un flux distant. Si le navigateur bloque la lecture automatique
  // (fréquent après un rechargement de page, surtout sur mobile), on le signale
  // et on affiche un bouton « Activer le son » au lieu d'échouer en silence.
  const tryPlay = useCallback((el: HTMLAudioElement) => {
    if (!el.paused) return;
    el.play().catch((err: Error) => {
      if (err?.name === "NotAllowedError") {
        setAudioBlocked(true);
        reportRef.current("autoplay_blocked");
      }
    });
  }, []);

  const unlockAudio = useCallback(() => {
    if (audioContextRef.current?.state === "suspended") {
      audioContextRef.current.resume().catch(() => {});
    }
    const els = Object.values(audioElementsRef.current);
    Promise.all(els.map((el) => (el.paused ? el.play() : Promise.resolve())))
      .then(() => {
        setAudioBlocked((was) => {
          if (was) reportRef.current("autoplay_unlocked");
          return false;
        });
      })
      .catch(() => {});
  }, []);

  // Tant que le son est bloqué, n'importe quelle interaction (clic, toucher, touche) le débloque
  useEffect(() => {
    if (!audioBlocked) return;
    const opts = { capture: true } as const;
    window.addEventListener("pointerdown", unlockAudio, opts);
    window.addEventListener("touchend", unlockAudio, opts);
    window.addEventListener("keydown", unlockAudio, opts);
    return () => {
      window.removeEventListener("pointerdown", unlockAudio, opts);
      window.removeEventListener("touchend", unlockAudio, opts);
      window.removeEventListener("keydown", unlockAudio, opts);
    };
  }, [audioBlocked, unlockAudio]);

  // Push-to-talk: activer le micro (appui)
  const startPTT = useCallback(() => {
    if (!localStreamRef.current) return;
    if (isNarrator) return;
    const perms = voicePermissionsRef.current;
    if (!perms || !perms.canSpeak) return;

    const audioTrack = localStreamRef.current.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = true;
      setIsMuted(false);
      setIsPTTActive(true);
      onMuteChange?.(false);
    }
  }, [isNarrator, onMuteChange]);

  // Push-to-talk: couper le micro (relâchement)
  const stopPTT = useCallback(() => {
    if (!localStreamRef.current) return;
    if (isNarrator) return;

    const audioTrack = localStreamRef.current.getAudioTracks()[0];
    if (audioTrack) {
      audioTrack.enabled = false;
      setIsMuted(true);
      setIsPTTActive(false);
      onMuteChange?.(true);

      // Envoyer immédiatement speaking_change: false au serveur
      if (lastSpeakingStateRef.current && socketRef.current?.connected) {
        lastSpeakingStateRef.current = false;
        socketRef.current.emit("speaking_change", {
          roomCode: gameCode,
          isSpeaking: false,
        });
      }
      onSpeakingChange?.("local", false);
    }
  }, [isNarrator, onMuteChange, gameCode, onSpeakingChange]);

  // Toggle mute pour le narrateur
  const toggleMute = useCallback(() => {
    if (!isNarrator) return;
    if (localStreamRef.current) {
      const audioTrack = localStreamRef.current.getAudioTracks()[0];
      if (audioTrack) {
        audioTrack.enabled = !audioTrack.enabled;
        const nowMuted = !audioTrack.enabled;
        setIsMuted(nowMuted);
        onMuteChange?.(nowMuted);

        // Si on mute, envoyer immédiatement speaking_change: false
        if (nowMuted && lastSpeakingStateRef.current && socketRef.current?.connected) {
          lastSpeakingStateRef.current = false;
          socketRef.current.emit("speaking_change", {
            roomCode: gameCode,
            isSpeaking: false,
          });
        }
        if (nowMuted) {
          onSpeakingChange?.("local", false);
        }
      }
    }
  }, [isNarrator, onMuteChange, gameCode, onSpeakingChange]);

  // Écouter la touche Espace pour PTT
  useEffect(() => {
    if (isNarrator) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.code === "Space" && !e.repeat && e.target === document.body) {
        e.preventDefault();
        startPTT();
      }
    };
    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") {
        e.preventDefault();
        stopPTT();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    window.addEventListener("keyup", handleKeyUp);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
      window.removeEventListener("keyup", handleKeyUp);
    };
  }, [isNarrator, startPTT, stopPTT]);

  // ── Effet principal : session vocale mediasoup ──
  // Une « session » = join + transports + consumers. Elle est recréée automatiquement
  // après une coupure réseau (nouveau socket voice) ou un échec ICE. Avant : une seule
  // tentative, et la voix restait morte jusqu'au rechargement de la page.
  // Le micro est optionnel : sans micro (refusé, absent, navigateur intégré), on écoute quand même.
  useEffect(() => {
    let cancelled = false;
    let sessionId = 0;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    let consecutiveFailures = 0;
    let firstConnect = true;
    const reported = new Set<string>();

    const socket = createSocket("/voice-chat", {
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 8000,
      timeout: 20000,
      forceNew: true,
    });
    socketRef.current = socket;

    // Diagnostic envoyé au serveur (compté dans le monitoring), une fois par type
    const report = (event: string, detail?: string) => {
      if (event !== "reconnected" && reported.has(event)) return;
      reported.add(event);
      if (socket.connected) socket.emit("voice_report", { event, detail: detail?.slice(0, 80) });
    };
    reportRef.current = report;

    const identify = () => {
      const tryRegister = (attempts = 0) => {
        if (cancelled || !socket.connected) return;
        const gs = gameSocketRef.current;
        if (gs?.id) {
          gs.emit("register_voice_socket", { voiceSocketId: socket.id });
          socket.emit("identify_game_socket", { gameSocketId: gs.id, roomCode: gameCode });
        } else if (attempts < 20) {
          setTimeout(() => tryRegister(attempts + 1), 500);
        }
      };
      tryRegister();
    };

    // Requête-réponse Socket.io avec timeout + écoute voice_error
    const socketRequest = <T,>(emitEvent: string, emitData: unknown, responseEvent: string, timeoutMs = 15000): Promise<T> => {
      return new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.off(responseEvent, handler);
          socket.off("voice_error", errorHandler);
          reject(new Error(`Timeout: ${responseEvent}`));
        }, timeoutMs);
        const handler = (data: T) => {
          clearTimeout(timer);
          socket.off("voice_error", errorHandler);
          resolve(data);
        };
        const errorHandler = (err: { message: string }) => {
          clearTimeout(timer);
          socket.off(responseEvent, handler);
          reject(new Error(`voice_error: ${err.message}`));
        };
        socket.once(responseEvent, handler);
        socket.once("voice_error", errorHandler);
        socket.emit(emitEvent, emitData);
      });
    };

    const SESSION_EVENTS = ["new_consumer", "new_producer", "producer_closed", "consumer_paused", "consumer_resumed", "existing_producers"];

    const teardown = () => {
      sessionId++;
      for (const ev of SESSION_EVENTS) socket.off(ev);
      producerRef.current?.close();
      producerRef.current = null;
      for (const [, consumer] of consumersRef.current) consumer.close();
      consumersRef.current.clear();
      sendTransportRef.current?.close();
      sendTransportRef.current = null;
      recvTransportRef.current?.close();
      recvTransportRef.current = null;
      deviceRef.current = null;
      setRemoteStreams({});
      setIsConnected(false);
    };

    // Nouvelle tentative avec attente croissante (2 s, 4 s, 8 s… max 30 s)
    const scheduleRestart = () => {
      if (cancelled || restartTimer) return;
      consecutiveFailures++;
      setNetState(consecutiveFailures >= 3 ? "failed" : "reconnecting");
      const delay = Math.min(30000, 2000 * 2 ** (consecutiveFailures - 1));
      restartTimer = setTimeout(() => {
        restartTimer = null;
        if (cancelled) return;
        teardown();
        if (socket.connected) startSession();
      }, delay);
    };

    // Micro : demandé une seule fois, réutilisé entre les sessions
    const ensureMic = async (): Promise<MediaStream | null> => {
      if (isSpectator) {
        setMicState("none");
        return null;
      }
      const existing = localStreamRef.current;
      if (existing && existing.getAudioTracks().some((t) => t.readyState === "live")) return existing;
      if (!navigator.mediaDevices?.getUserMedia) {
        setMicState("unsupported");
        report("no_mic_api");
        return null;
      }
      let stream: MediaStream | null = null;
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS, video: false });
      } catch (err1) {
        const name1 = (err1 as Error)?.name;
        if (name1 !== "NotAllowedError" && name1 !== "SecurityError") {
          try {
            stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
          } catch (err2) {
            setMicState("denied");
            report("mic_denied", (err2 as Error)?.name);
            return null;
          }
        } else {
          setMicState("denied");
          report("mic_denied", name1);
          return null;
        }
      }
      if (cancelled) {
        stream.getTracks().forEach((t) => t.stop());
        return null;
      }
      localStreamRef.current = stream;
      // Push-to-talk : micro coupé par défaut pour les joueurs
      if (!isNarrator) {
        const track = stream.getAudioTracks()[0];
        if (track) track.enabled = false;
      }
      localAnalyserRef.current = setupAudioAnalyser(stream) || null;
      setMicState("ok");
      return stream;
    };

    // Chemin réseau réellement utilisé (UDP direct ou repli TCP), pour le monitoring
    const reportPath = async (transport: mediasoupTypes.Transport) => {
      try {
        const stats = await transport.getStats();
        const byId = new Map<string, Record<string, unknown>>();
        let pairId: string | undefined;
        stats.forEach((st: Record<string, unknown>) => {
          byId.set(st.id as string, st);
          if (st.type === "transport" && st.selectedCandidatePairId) pairId = st.selectedCandidatePairId as string;
        });
        const pair = pairId
          ? byId.get(pairId)
          : [...byId.values()].find((st) => st.type === "candidate-pair" && (st.selected || st.nominated) && st.state === "succeeded");
        const local = pair ? byId.get(pair.localCandidateId as string) : undefined;
        report(local?.protocol === "tcp" ? "connected_tcp" : "connected_udp");
      } catch {
        report("connected_udp");
      }
    };

    const watchTransport = (transport: mediasoupTypes.Transport, sid: number) => {
      transport.on("connectionstatechange", (state) => {
        if (sid !== sessionId || cancelled) return;
        if (state === "connected") {
          consecutiveFailures = 0;
          setNetState("connected");
          if (transport.direction === "recv") reportPath(transport);
        } else if (state === "failed") {
          report("ice_failed", transport.direction);
          scheduleRestart();
        } else if (state === "disconnected") {
          // ICE se rétablit souvent seul : on lui laisse 5 s
          setTimeout(() => {
            if (sid === sessionId && transport.connectionState === "disconnected") scheduleRestart();
          }, 5000);
        }
      });
    };

    const startSession = async () => {
      const sid = ++sessionId;
      const stale = () => cancelled || sid !== sessionId;
      try {
        const stream = await ensureMic();
        if (stale()) return;

        const { routerRtpCapabilities } = await socketRequest<{ routerRtpCapabilities: mediasoupTypes.RtpCapabilities }>(
          "join_room", gameCode, "room_joined"
        );
        if (stale()) return;

        const device = new Device();
        await device.load({ routerRtpCapabilities });
        if (stale()) return;
        deviceRef.current = device;
        socket.emit("set_rtp_capabilities", { roomCode: gameCode, rtpCapabilities: device.rtpCapabilities });

        // Envoi (seulement si on a un micro)
        if (stream) {
          const sp = await socketRequest<{
            id: string;
            iceParameters: mediasoupTypes.IceParameters;
            iceCandidates: mediasoupTypes.IceCandidate[];
            dtlsParameters: mediasoupTypes.DtlsParameters;
          }>("create_send_transport", { roomCode: gameCode }, "send_transport_created");
          if (stale()) return;
          const sendTransport = device.createSendTransport(sp);
          sendTransportRef.current = sendTransport;
          watchTransport(sendTransport, sid);
          sendTransport.on("connect", ({ dtlsParameters }, callback, errback) => {
            socketRequest("connect_transport", { roomCode: gameCode, dtlsParameters, direction: "send" }, "send_transport_connected")
              .then(() => callback())
              .catch(errback);
          });
          sendTransport.on("produce", ({ kind, rtpParameters }, callback, errback) => {
            socketRequest<{ producerId: string }>("produce", { roomCode: gameCode, kind, rtpParameters }, "produced")
              .then(({ producerId }) => callback({ id: producerId }))
              .catch(errback);
          });
          const producer = await sendTransport.produce({ track: stream.getAudioTracks()[0] });
          if (stale()) return;
          producerRef.current = producer;
        }

        // Réception
        const rp = await socketRequest<{
          id: string;
          iceParameters: mediasoupTypes.IceParameters;
          iceCandidates: mediasoupTypes.IceCandidate[];
          dtlsParameters: mediasoupTypes.DtlsParameters;
        }>("create_recv_transport", { roomCode: gameCode }, "recv_transport_created");
        if (stale()) return;
        const recvTransport = device.createRecvTransport(rp);
        recvTransportRef.current = recvTransport;
        watchTransport(recvTransport, sid);
        recvTransport.on("connect", ({ dtlsParameters }, callback, errback) => {
          socketRequest("connect_transport", { roomCode: gameCode, dtlsParameters, direction: "recv" }, "recv_transport_connected")
            .then(() => callback())
            .catch(errback);
        });

        const consuming = new Set<string>();
        const consumeProducer = (producerVoiceSocketId: string) => {
          socket.emit("consume", { roomCode: gameCode, producerVoiceSocketId });
        };

        socket.on("new_consumer", async (data: {
          consumerId: string;
          producerId: string;
          producerVoiceSocketId: string;
          kind: mediasoupTypes.MediaKind;
          rtpParameters: mediasoupTypes.RtpParameters;
        }) => {
          if (stale()) return;
          // Le serveur peut annoncer deux fois le même flux (demande du client + recalcul des
          // permissions) : sans ce verrou, deux consume() simultanés faisaient échouer le 2e.
          if (consuming.has(data.producerVoiceSocketId)) return;
          const existing = consumersRef.current.get(data.producerVoiceSocketId);
          if (existing && !existing.closed && existing.id === data.consumerId) return;
          consuming.add(data.producerVoiceSocketId);
          try {
            if (existing && !existing.closed) existing.close();
            const consumer = await recvTransport.consume({
              id: data.consumerId,
              producerId: data.producerId,
              kind: data.kind,
              rtpParameters: data.rtpParameters,
            });
            if (stale()) {
              consumer.close();
              return;
            }
            consumersRef.current.set(data.producerVoiceSocketId, consumer);
            setRemoteStreams((prev) => ({ ...prev, [data.producerVoiceSocketId]: new MediaStream([consumer.track]) }));
            socket.emit("consumer_resume", { roomCode: gameCode, consumerId: data.consumerId });
          } catch (err) {
            console.error(`[VoiceChat] Erreur consumer ${data.producerVoiceSocketId}:`, err);
          } finally {
            consuming.delete(data.producerVoiceSocketId);
          }
        });

        socket.on("new_producer", ({ producerVoiceSocketId }: { producerVoiceSocketId: string }) => {
          consumeProducer(producerVoiceSocketId);
        });

        socket.on("producer_closed", ({ producerVoiceSocketId }: { producerVoiceSocketId: string }) => {
          const consumer = consumersRef.current.get(producerVoiceSocketId);
          if (consumer) {
            consumer.close();
            consumersRef.current.delete(producerVoiceSocketId);
          }
          setRemoteStreams((prev) => {
            const next = { ...prev };
            delete next[producerVoiceSocketId];
            return next;
          });
          onSpeakingChange?.(producerVoiceSocketId, false);
        });

        socket.on("consumer_paused", ({ consumerId }: { consumerId: string }) => {
          for (const [, consumer] of consumersRef.current) {
            if (consumer.id === consumerId) {
              consumer.pause();
              break;
            }
          }
        });

        socket.on("consumer_resumed", ({ consumerId }: { consumerId: string }) => {
          for (const [, consumer] of consumersRef.current) {
            if (consumer.id === consumerId) {
              consumer.resume();
              break;
            }
          }
        });

        socket.on("existing_producers", (producerIds: string[]) => {
          for (const id of producerIds) consumeProducer(id);
        });
        socket.emit("get_producers", { roomCode: gameCode });

        setIsConnected(true);
        if (consecutiveFailures === 0) setNetState("connected");
        identify();
      } catch (err) {
        if (stale()) return;
        console.error("[VoiceChat] Erreur de session vocale:", err);
        report("setup_error", (err as Error)?.message);
        scheduleRestart();
      }
    };

    socket.on("connect", () => {
      if (restartTimer) {
        clearTimeout(restartTimer);
        restartTimer = null;
      }
      identify();
      if (firstConnect) {
        firstConnect = false;
        startSession();
      } else {
        // Nouveau socket voice = nouvelle session côté serveur : on reconstruit tout
        report("reconnected");
        teardown();
        startSession();
      }
    });

    socket.on("disconnect", () => {
      if (cancelled) return;
      setIsConnected(false);
      setNetState("reconnecting");
    });

    socket.on("connect_error", (err) => {
      console.error("[VoiceChat] Connexion voice impossible:", err.message);
    });

    return () => {
      cancelled = true;
      if (restartTimer) clearTimeout(restartTimer);
      teardown();
      socket.disconnect();
      localStreamRef.current?.getTracks().forEach((track) => track.stop());
      localStreamRef.current = null;
      localAnalyserRef.current = null;
      if (audioContextRef.current) {
        audioContextRef.current.close();
        audioContextRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gameCode, isSpectator]);

  // Fallback: quand gameSocket arrive après la connexion voice
  useEffect(() => {
    if (!gameSocket) return;
    const voiceSocket = socketRef.current;
    if (!voiceSocket || !voiceSocket.connected) return;

    gameSocket.emit("register_voice_socket", { voiceSocketId: voiceSocket.id });
    voiceSocket.emit("identify_game_socket", { gameSocketId: gameSocket.id, roomCode: gameCode });

    const handleGameReconnect = () => {
      const vs = socketRef.current;
      if (vs?.connected && gameSocket.id) {
        gameSocket.emit("register_voice_socket", { voiceSocketId: vs.id });
        vs.emit("identify_game_socket", { gameSocketId: gameSocket.id, roomCode: gameCode });
      }
    };
    gameSocket.on("connect", handleGameReconnect);

    return () => {
      gameSocket.off("connect", handleGameReconnect);
    };
  }, [gameSocket, isConnected, gameCode]);

  // Écouter la demande du backend de ré-enregistrer le voice socket
  useEffect(() => {
    if (!gameSocket) return;

    const handleReregister = () => {
      const voiceSocket = socketRef.current;
      if (voiceSocket?.connected && gameSocket.id) {
        gameSocket.emit("register_voice_socket", { voiceSocketId: voiceSocket.id });
        voiceSocket.emit("identify_game_socket", { gameSocketId: gameSocket.id, roomCode: gameCode });
      }
    };

    gameSocket.on("request_voice_reregister", handleReregister);
    return () => {
      gameSocket.off("request_voice_reregister", handleReregister);
    };
  }, [gameSocket, gameCode]);

  // Reprendre l'AudioContext quand le tab redevient visible
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        if (audioContextRef.current?.state === "suspended") {
          audioContextRef.current.resume();
        }
        Object.values(audioElementsRef.current).forEach(tryPlay);
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [tryPlay]);

  // Détection de parole du micro local uniquement (les flux distants ne sont plus analysés :
  // l'état "parle" de chacun arrive déjà par le serveur)
  useEffect(() => {
    speakingCheckIntervalRef.current = setInterval(() => {
      if (localAnalyserRef.current && !isMuted) {
        checkAudioLevel(localAnalyserRef.current, "local");
      }
    }, 300);

    return () => {
      if (speakingCheckIntervalRef.current) {
        clearInterval(speakingCheckIntervalRef.current);
      }
    };
  }, [isMuted, checkAudioLevel]);

  // Écouter les permissions vocales depuis le socket de jeu
  useEffect(() => {
    if (!gameSocket) return;

    const handlePermissions = (perms: {
      canSpeak: boolean;
      canHearIds?: string[] | null;
      narratorVoiceId?: string | null;
    }) => {
      console.log(`[VoiceChat] voice_permissions reçu:`, {
        canSpeak: perms.canSpeak,
        canHearIds: perms.canHearIds === null ? "ALL" : perms.canHearIds,
        narratorVoiceId: perms.narratorVoiceId || "NOT SET",
      });
      setVoicePermissions(perms);

      // Contrôle local du micro (le serveur enforce aussi via producer pause/resume)
      if (localStreamRef.current) {
        const audioTrack = localStreamRef.current.getAudioTracks()[0];
        if (audioTrack) {
          if (isNarrator) {
            audioTrack.enabled = !isMuted;
          } else {
            audioTrack.enabled = perms.canSpeak && isPTTActive;
          }
        }
      }

      // Qui entend qui est décidé uniquement par le serveur (consumers mediasoup en pause).
      // Avant, le client mutait aussi les flux d'après une liste d'identifiants qui pouvait
      // être périmée après une reconnexion : certains joueurs restaient muets pour d'autres.
      if (audioContextRef.current?.state === "suspended") {
        audioContextRef.current.resume().catch(() => {});
      }
      Object.values(audioElementsRef.current).forEach(tryPlay);
    };

    gameSocket.on("voice_permissions", handlePermissions);
    return () => {
      gameSocket.off("voice_permissions", handlePermissions);
    };
  }, [gameSocket, isNarrator, isMuted, isPTTActive, tryPlay]);

  const getStatusText = () => {
    if (netState === "failed") return "Audio bloqué par le réseau, nouvel essai…";
    if (netState === "reconnecting") return "Reconnexion audio…";
    if (!isConnected) return "Connexion audio…";
    if (isSpectator) return "Mode écoute";
    if (micState === "denied") return "Micro refusé : écoute seule";
    if (micState === "unsupported") return "Micro indisponible ici : écoute seule";
    if (isNarrator) {
      return isMuted ? "Micro coupé" : "Micro actif";
    }
    if (!voicePermissions || !voicePermissions.canSpeak) {
      return "Parole désactivée";
    }
    if (isPTTActive) return "Vous parlez...";
    return "Maintenez pour parler";
  };

  const noMic = micState === "denied" || micState === "unsupported";

  return (
    <div className="voice-chat-container">
      {/* Audio elements cachés pour les streams distants */}
      {Object.entries(remoteStreams).map(
        ([producerVoiceSocketId, stream]) =>
          stream && (
            <audio
              key={producerVoiceSocketId}
              ref={(el) => {
                if (el) {
                  audioElementsRef.current[producerVoiceSocketId] = el;
                  if (el.srcObject !== stream) el.srcObject = stream;
                  tryPlay(el);
                } else if (audioElementsRef.current[producerVoiceSocketId]) {
                  delete audioElementsRef.current[producerVoiceSocketId];
                }
              }}
              autoPlay
              playsInline
            />
          )
      )}

      {audioBlocked && (
        <button
          type="button"
          onClick={unlockAudio}
          className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] px-5 py-3 rounded-full bg-amber-500 text-black font-semibold shadow-lg animate-pulse"
        >
          🔊 Touchez ici pour activer le son
        </button>
      )}
      {netState === "failed" && !audioBlocked && (
        <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[100] max-w-[90vw] px-4 py-2 rounded-lg bg-red-900/90 text-red-100 text-sm shadow-lg text-center">
          Connexion audio bloquée par votre réseau. Essayez un autre wifi ou la 4G.
        </div>
      )}

      {/* Contrôles micro */}
      {showControls && (
        <div className="flex items-center gap-2">
          {isSpectator ? (
            <div className="flex items-center gap-2">
              <span className="p-3 rounded-full bg-purple-700">
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072M18.364 5.636a9 9 0 010 12.728M12 12h.01" />
                </svg>
              </span>
            </div>
          ) : isNarrator ? (
            <button
              onClick={toggleMute}
              className={`mic-button p-3 rounded-full transition-all ${
                isMuted
                  ? "bg-red-600 hover:bg-red-700"
                  : "bg-green-600 hover:bg-green-700"
              }`}
              title={isMuted ? "Activer le micro" : "Couper le micro"}
            >
              {isMuted ? (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
                </svg>
              ) : (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                </svg>
              )}
            </button>
          ) : (
            <button
              onMouseDown={startPTT}
              onMouseUp={stopPTT}
              onMouseLeave={stopPTT}
              onTouchStart={startPTT}
              onTouchEnd={stopPTT}
              disabled={noMic || !voicePermissions || !voicePermissions.canSpeak}
              className={`mic-button p-3 rounded-full transition-all select-none ${
                noMic || !voicePermissions || !voicePermissions.canSpeak
                  ? "bg-gray-600 cursor-not-allowed opacity-50"
                  : isPTTActive
                    ? "bg-green-500 shadow-lg shadow-green-500/50 scale-110"
                    : "bg-red-600 hover:bg-red-700"
              }`}
              title="Maintenez pour parler (ou appuyez sur Espace)"
            >
              {isPTTActive ? (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-white animate-pulse" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
                </svg>
              ) : (
                <svg xmlns="http://www.w3.org/2000/svg" className="h-6 w-6 text-white" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
                </svg>
              )}
            </button>
          )}
          <span className="text-sm text-gray-300">{getStatusText()}</span>
        </div>
      )}
    </div>
  );
};

export default VoiceChat;
