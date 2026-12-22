/**
 * REGISTRE DIARI EF — Motor d'Ordres per Veu i Transcripció (voice.js)
 * Optimitzat per a baixa latència (~1-1,5s) i alta precisió en Valencià / Català / Castellà:
 *  1. IA Multimodal (Gemini 2.5 Flash / Flash-Lite amb thinkingBudget: 0 i àudio comprimit 24kbps)
 *  2. Detecció automàtica de silenci (VAD) per no haver de prémer "Enviar"
 *  3. Mode Local millorat (frase única sense lag mòbil, maxAlternatives=3 + fonètica VA/ES + diccionari EF ampliat)
 *  4. Cua d'àudios offline en IndexedDB (si perds cobertura al pati, es processen en tornar internet)
 *  5. Anonimització RGPD abans d'enviar a la IA (nom de pila + inicial de cognom)
 */
(function (global) {
  'use strict';

  const VOICE_CFG_KEY = 'REGISTRE_EF_VOICE_CFG_V1';
  const IDB_NAME = 'REGISTRE_EF_AUDIO_DB';
  const IDB_STORE = 'audio_queue';

  const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
  const GEMINI_FALLBACK_MODELS = [
    'gemini-3.5-flash-lite',
    'gemini-3.5-flash',
    'gemini-3-flash',
    'gemini-3-flash-preview',
    'gemini-2.5-flash-lite',
    'gemini-2.5-flash',
  ];

  // Default configuration stored strictly on local device (never synced to GitHub/cloud)
  function loadVoiceConfig() {
    const defaults = {
      provider: 'auto', // 'auto' | 'edge' | 'gemini' | 'local'
      edgeEnabled: false,
      geminiApiKey: '',
      geminiModel: DEFAULT_GEMINI_MODEL,
      language: 'ca-ES', // 'ca-ES' | 'es-ES'
      autoStopOnSilence: true,
      autoApply: false, // Manté la finestra de confirmació activa per defecte fins que el mestre vulga desactivar-la
    };
    try {
      const raw = localStorage.getItem(VOICE_CFG_KEY);
      if (!raw) return defaults;
      const parsed = { ...defaults, ...JSON.parse(raw) };
      // Auto-migrate deprecated 2.5 models for new Google AI Studio keys
      if (!parsed.geminiModel || /^gemini-2\.[05]-flash/i.test(parsed.geminiModel)) {
        parsed.geminiModel = DEFAULT_GEMINI_MODEL;
      }
      return parsed;
    } catch {
      return defaults;
    }
  }

  function saveVoiceConfig(patch) {
    const current = loadVoiceConfig();
    const next = { ...current, ...patch };
    try {
      localStorage.setItem(VOICE_CFG_KEY, JSON.stringify(next));
    } catch {}
    return next;
  }

  function getActiveMode(cfg = loadVoiceConfig()) {
    if (cfg.provider === 'edge') return 'edge';
    if (cfg.provider === 'gemini' && cfg.geminiApiKey.trim()) return 'gemini';
    if (cfg.provider === 'local') return 'local';
    // Auto resolution
    if (cfg.edgeEnabled) return 'edge';
    if (cfg.geminiApiKey && cfg.geminiApiKey.trim()) return 'gemini';
    return 'local';
  }

  function isSpeechRecognitionSupported() {
    return Boolean(global.SpeechRecognition || global.webkitSpeechRecognition);
  }

  function isMediaRecorderSupported() {
    return Boolean(navigator.mediaDevices && navigator.mediaDevices.getUserMedia && global.MediaRecorder);
  }

  // =========================================================================
  // PRIVACY-FIRST ROSTER ANONYMIZATION (RGPD)
  // Sends only first name + surname initial(s) + opaque internal ID
  // =========================================================================
  function anonymizeStudents(students) {
    if (!Array.isArray(students)) return [];
    const baseLabels = students.map((st) => {
      const parts = String(st.name || '').trim().split(/\s+/).filter(Boolean);
      const first = parts[0] || 'Alumne';
      const secondInit = parts[1] ? `${parts[1].charAt(0).toUpperCase()}.` : '';
      return { id: st.id, first, parts, label: secondInit ? `${first} ${secondInit}` : first };
    });

    // Disambiguate collisions like two "Marc G." using 2 letters of surname
    const countMap = {};
    baseLabels.forEach((b) => {
      const k = b.label.toLowerCase();
      countMap[k] = (countMap[k] || 0) + 1;
    });

    return baseLabels.map((b) => {
      if (countMap[b.label.toLowerCase()] > 1 && b.parts[1]) {
        const prefix = b.parts[1].slice(0, 2);
        const thirdInit = b.parts[2] ? ` ${b.parts[2].charAt(0).toUpperCase()}.` : '';
        return { id: b.id, label: `${b.first} ${prefix}.${thirdInit}` };
      }
      return { id: b.id, label: b.label };
    });
  }

  // =========================================================================
  // INDEXEDDB OFFLINE AUDIO QUEUE
  // =========================================================================
  function openAudioDB() {
    return new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB no disponible'));
        return;
      }
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function enqueueOfflineAudio(entry) {
    const db = await openAudioDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).put(entry);
      tx.oncomplete = () => resolve(entry);
      tx.onerror = () => reject(tx.error);
    });
  }

  async function getOfflineAudioQueue() {
    try {
      const db = await openAudioDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });
    } catch {
      return [];
    }
  }

  async function removeOfflineAudio(id) {
    try {
      const db = await openAudioDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).delete(id);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch {}
  }

  // =========================================================================
  // CROSS-BROWSER LOW-BITRATE AUDIO RECORDER + SILENCE AUTO-STOP (VAD)
  // 24 kbps mono Opus/AAC -> ~12-18 KB for 4s voice (ultra-fast mobile upload)
  // =========================================================================
  function pickSupportedMimeType() {
    if (!global.MediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/ogg;codecs=opus',
      'audio/mp4',
      'audio/webm',
      'audio/aac',
    ];
    for (const mime of candidates) {
      if (MediaRecorder.isTypeSupported(mime)) return mime;
    }
    return '';
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const result = String(reader.result || '');
        const comma = result.indexOf(',');
        resolve(comma >= 0 ? result.slice(comma + 1) : result);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  function createAudioRecorder(options = {}) {
    const autoStopOnSilence = options.autoStopOnSilence !== false;
    const silenceMs = Number(options.silenceMs || 1450);
    const maxDurationMs = Number(options.maxDurationMs || 28000);
    const onSilenceDetected = typeof options.onSilenceDetected === 'function' ? options.onSilenceDetected : null;
    const onSpeechState = typeof options.onSpeechState === 'function' ? options.onSpeechState : null;

    let mediaRecorder = null;
    let stream = null;
    let chunks = [];
    let activeMime = '';
    let cancelled = false;
    let audioCtx = null;
    let vadRafId = null;
    let maxTimerId = null;
    let silenceFired = false;

    function stopVad() {
      if (vadRafId) {
        cancelAnimationFrame(vadRafId);
        vadRafId = null;
      }
      if (maxTimerId) {
        clearTimeout(maxTimerId);
        maxTimerId = null;
      }
      if (audioCtx) {
        try { audioCtx.close(); } catch {}
        audioCtx = null;
      }
    }

    function startVadMonitor(mediaStream) {
      if (!autoStopOnSilence || !onSilenceDetected) return;
      const AudioCtx = global.AudioContext || global.webkitAudioContext;
      if (!AudioCtx) return;

      try {
        audioCtx = new AudioCtx();
        const source = audioCtx.createMediaStreamSource(mediaStream);
        const analyser = audioCtx.createAnalyser();
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.25;
        source.connect(analyser);

        const buf = new Float32Array(analyser.fftSize);
        const startedAt = Date.now();
        let noiseFloor = 0.012;
        let speechHeard = false;
        let speechFrames = 0;
        let lastVoiceAt = startedAt;
        let lastSpeakingFlag = false;

        const tick = () => {
          if (!mediaRecorder || mediaRecorder.state !== 'recording' || silenceFired) return;
          analyser.getFloatTimeDomainData(buf);
          let sumSq = 0;
          for (let i = 0; i < buf.length; i++) sumSq += buf[i] * buf[i];
          const rms = Math.sqrt(sumSq / buf.length);
          const now = Date.now();
          const elapsed = now - startedAt;

          // Calibrate ambient playground noise during the first 350ms
          if (elapsed < 350) {
            noiseFloor = Math.max(0.008, Math.min(0.06, noiseFloor * 0.75 + rms * 0.25));
          }

          const speechThreshold = Math.max(0.018, noiseFloor * 2.15);
          const isSpeakingNow = rms > speechThreshold;

          if (isSpeakingNow) {
            speechFrames += 1;
            lastVoiceAt = now;
            if (speechFrames >= 4) {
              speechHeard = true;
            }
          } else {
            speechFrames = Math.max(0, speechFrames - 1);
            // Gently adapt noise floor while quiet before speech starts
            if (!speechHeard && elapsed >= 350) {
              noiseFloor = Math.max(0.008, Math.min(0.06, noiseFloor * 0.96 + rms * 0.04));
            }
          }

          if (onSpeechState && isSpeakingNow !== lastSpeakingFlag) {
            lastSpeakingFlag = isSpeakingNow;
            onSpeechState(isSpeakingNow, speechHeard);
          }

          // Once the user spoke and stayed silent for silenceMs -> auto-send!
          if (speechHeard && elapsed > 900 && (now - lastVoiceAt) >= silenceMs) {
            silenceFired = true;
            stopVad();
            onSilenceDetected();
            return;
          }

          vadRafId = requestAnimationFrame(tick);
        };

        vadRafId = requestAnimationFrame(tick);
      } catch {
        stopVad();
      }
    }

    async function start() {
      if (!isMediaRecorderSupported()) {
        throw new Error('Aquest navegador no permet gravar àudio.');
      }
      cancelled = false;
      silenceFired = false;
      chunks = [];
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      activeMime = pickSupportedMimeType();
      const recOpts = {};
      if (activeMime) recOpts.mimeType = activeMime;
      recOpts.audioBitsPerSecond = 24000;

      try {
        mediaRecorder = new MediaRecorder(stream, recOpts);
      } catch {
        mediaRecorder = activeMime
          ? new MediaRecorder(stream, { mimeType: activeMime })
          : new MediaRecorder(stream);
      }

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      mediaRecorder.start(200);

      startVadMonitor(stream);

      if (onSilenceDetected && maxDurationMs > 0) {
        maxTimerId = setTimeout(() => {
          if (mediaRecorder && mediaRecorder.state === 'recording' && !silenceFired) {
            silenceFired = true;
            stopVad();
            onSilenceDetected();
          }
        }, maxDurationMs);
      }
    }

    function stopTracks() {
      stopVad();
      if (stream) {
        stream.getTracks().forEach((t) => {
          try { t.stop(); } catch {}
        });
        stream = null;
      }
    }

    function cancel() {
      cancelled = true;
      silenceFired = true;
      stopVad();
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch {}
      }
      stopTracks();
      chunks = [];
    }

    function stop() {
      return new Promise((resolve, reject) => {
        stopVad();
        if (!mediaRecorder || mediaRecorder.state === 'inactive') {
          stopTracks();
          reject(new Error('Cap gravació activa.'));
          return;
        }
        mediaRecorder.onstop = async () => {
          stopTracks();
          if (cancelled) {
            resolve(null);
            return;
          }
          try {
            const finalMime = (mediaRecorder.mimeType || activeMime || 'audio/webm').split(';')[0];
            const blob = new Blob(chunks, { type: finalMime });
            chunks = [];
            if (blob.size < 350) {
              reject(new Error('Àudio massa curt. Prova a parlar un segon més.'));
              return;
            }
            const base64 = await blobToBase64(blob);
            resolve({ base64, mimeType: finalMime, size: blob.size });
          } catch (err) {
            reject(err);
          }
        };
        mediaRecorder.onerror = (ev) => {
          stopTracks();
          reject(ev.error || new Error('Error gravant àudio.'));
        };
        mediaRecorder.stop();
      });
    }

    return { start, stop, cancel };
  }

  // =========================================================================
  // LIVE SPEECH RECOGNITION WRAPPER (Web Speech API — Fast Mobile Single-Utterance)
  // Uses maxAlternatives=3 + roster scoring so proper names match far better!
  // =========================================================================
  function scoreAlternativeAgainstStudents(text, students) {
    if (!text) return -1;
    if (!Array.isArray(students) || students.length === 0) return 0;
    const found = findStudentsInClause(text, students);
    let score = 0;
    found.forEach((f) => {
      score += f.exact ? 4 : 2;
    });
    return score;
  }

  function createSpeechSession({ lang = 'ca-ES', continuous = false, students = [], onInterim, onFinal, onError, onEnd }) {
    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      throw new Error('El dictat natiu del navegador no està suportat en aquest dispositiu.');
    }
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = Boolean(continuous);
    rec.interimResults = true;
    rec.maxAlternatives = 3;

    let finalSegments = [];
    let latestInterim = '';
    let stoppedManually = false;
    let ended = false;
    let endResolvers = [];

    function buildFullText() {
      const joined = finalSegments.join(' ').trim();
      if (!latestInterim) return joined;
      // Avoid Android Chrome overlap when interim repeats the tail of finalText
      if (joined && joined.toLowerCase().endsWith(latestInterim.toLowerCase())) {
        return joined;
      }
      return (joined + ' ' + latestInterim).trim();
    }

    function pickBestAlternative(res) {
      if (!res || res.length === 0) return '';
      if (!students || students.length === 0 || res.length === 1) {
        return res[0] ? String(res[0].transcript || '').trim() : '';
      }
      let bestText = String(res[0].transcript || '').trim();
      let bestScore = scoreAlternativeAgainstStudents(bestText, students) + 0.25; // Slight bias for top speech hypothesis
      for (let k = 1; k < res.length; k++) {
        const cand = String(res[k].transcript || '').trim();
        const sc = scoreAlternativeAgainstStudents(cand, students);
        if (sc > bestScore) {
          bestScore = sc;
          bestText = cand;
        }
      }
      return bestText;
    }

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = pickBestAlternative(res);
        if (res.isFinal) {
          if (piece) {
            const prev = finalSegments[finalSegments.length - 1] || '';
            if (prev.toLowerCase() !== piece.toLowerCase()) {
              finalSegments.push(piece);
            }
          }
        } else {
          interim = (interim + ' ' + piece).trim();
        }
      }
      latestInterim = interim.trim();
      if (onInterim) onInterim(buildFullText());
    };

    rec.onerror = (ev) => {
      if (stoppedManually && ev.error === 'aborted') return;
      if (onError) onError(ev.error || 'error');
    };

    rec.onend = () => {
      ended = true;
      const full = buildFullText();
      const waiters = endResolvers.slice();
      endResolvers = [];
      waiters.forEach((fn) => fn(full));
      if (onFinal) onFinal(full);
      if (onEnd) onEnd(full);
    };

    return {
      start() {
        finalSegments = [];
        latestInterim = '';
        stoppedManually = false;
        ended = false;
        rec.start();
      },
      stop() {
        stoppedManually = true;
        try { rec.stop(); } catch {}
      },
      // Wait cleanly for Web Speech API to flush final words (prevents cutting off end of sentence!)
      stopAndFlush(timeoutMs = 550) {
        if (ended) return Promise.resolve(buildFullText());
        return new Promise((resolve) => {
          let done = false;
          const finish = (txt) => {
            if (done) return;
            done = true;
            resolve(txt || buildFullText());
          };
          endResolvers.push(finish);
          stoppedManually = true;
          try { rec.stop(); } catch { finish(buildFullText()); }
          setTimeout(() => finish(buildFullText()), timeoutMs);
        });
      },
      abort() {
        stoppedManually = true;
        ended = true;
        try { rec.abort(); } catch {}
      },
      getText() {
        return buildFullText();
      },
    };
  }

  // =========================================================================
  // GEMINI MULTIMODAL PROMPT BUILDER & LOW-LATENCY CLIENT CALL (thinkingBudget: 0)
  // =========================================================================
  function buildGeminiCommandPrompt({ students, categories, language }) {
    const anon = anonymizeStudents(students);
    const rosterText = anon.map((s) => `- ${s.id}: ${s.label}`).join('\n');
    const catsText = (categories || [])
      .map((c) => `- ${c.id} (${c.label} · ${c.groupLabel})`)
      .join('\n');

    return `Ets l'assistent de veu ultra-precís de "REGISTRE EF" per a un mestre d'Educació Física a la Comunitat Valenciana.
Escolta l'àudio (o llig el text). El mestre pot parlar en VALENCIÀ, CATALÀ, CASTELLÀ o mesclant-los, sovint al pati/gimnàs amb soroll de fons (idioma preferent de sortida per a les notes: ${language === 'es-ES' ? 'castellà' : 'valencià/català, respectant l\'idioma que ha parlat el mestre'}).

ALUMNES DE LA CLASSE ACTUAL (id: nom anonimitzat):
${rosterText || '(Cap alumne)'}

10 CATEGORIES EXACTES (tria SEMPRE el "catId" més exacte segons el significat real):
${catsText}

GUIA ESTRICTA PER A ENCERTAR LA COLUMNA:
- necesser: necesser, tovallola, sabó, higiene personal, dutxa, desodorant, canviar-se la samarreta al acabar.
- endrec: ordre personal, vestuari, motxilla, deixar roba/coses tirades, ordre a la fila d'entrada/eixida.
- roba: roba esportiva, xandall, samarreta, pantaló, sabatilles esportives, calçat adequat, cordons deslligats, vindre amb sabates de carrer o jeans.
- hidratacio: aigua, botella, ampolla, cantimplora, no portar aigua, hidratar-se.
- escalfament: escalfament, mobilitat, estiraments, inici de la sessió, no escalfar o fer el tonto escalfant.
- normes: disciplina i normes generals de classe: parlar/xarrar mentre el mestre explica, interrompre, no fer cas al xiulet, cridar, no escoltar, no seguir consignes, marxar sense permís.
- implicacio: participació, esforç i actitud en la tasca: desgana, no voler jugar/participar, tirar-se a terra, passar de l'activitat, o en positiu: esforçar-se molt, bona iniciativa, ajudar en classe.
- joc_net: esportivitat dins el joc/partit: fer trampes, picar-se o enfadar-se en perdre, protestar a l'àrbitre, no saber perdre/guanyar, o en positiu: reconèixer falta, felicitar el rival.
- germanor: relació i respecte cap als companys: riure's o burlar-se d'algú, insultar, empènyer, pegar, excloure un company, barallar-se, o en positiu: animar, defendre, integrar o ajudar un company.
- material: cura i ús del material esportiu (pilotes, cons, matalassos, xarxes, aros, cordes, raquetes): xutar la pilota quan no toca, maltractar o trencar material, no recollir, o en positiu: recollir o muntar material.

REGLES CRÍTIQUES:
1. Si el mestre anomena explícitament una columna (ex: "Marc, material, ..."), usa SEMPRE eixa columna.
2. ACTOR vs VÍCTIMA: En "Marc es riu de Pau" o "Hugo empeny a Lucía", NOMÉS l'autor (Marc / Hugo) rep la marca; l'altre alumne apareix al motiu ("Es riu de Pau") però NO rep marca.
3. Un àudio pot tenir UNA o MÚLTIPLES accions (ex: dues faltes + un punt roig + un punt verd).
4. Accions possibles:
   - "mark": "markType": "neg" (punt roig: incidència/falta) o "pos" (punt verd: elogi/ajuda/"verd"/"positiu").
     - "note": motiu breu, net i ben escrit (sense crosses com "eh", "posa-li a..."). Ex: "Es riu de Pau durant el joc".
   - "absence": "absent": true (falta/absent/no ha vingut) o false (present/llevar falta).
   - "unmark": llevar una marca d'una categoria ("catId").
5. Noms d'alumnes: compara fonèticament el que escoltes amb el LLISTAT D'ALUMNES. Si coincideix amb MÉS D'UN alumne (ex: dos "Marc"), posa el més probable en "studentId", posa TOTS els ids en "ambiguousIds" i marca "confidence": "low". Si no trobes cap alumne, deixa "studentId": "", posa el nom escoltat en "spokenName" i "confidence": "low".
6. "confidence": "high" (alumne únic i clar + columna clara), "medium" (petit dubte de columna o paraula) o "low" (nom ambigu o dubtós).
7. Respon NOMÉS JSON vàlid:
{
  "transcript": "transcripció fidel del que ha dit el mestre",
  "actions": [
    {
      "action": "mark" | "absence" | "unmark",
      "studentId": "",
      "spokenName": "",
      "ambiguousIds": [],
      "catId": "germanor",
      "markType": "neg",
      "absent": true,
      "note": "",
      "confidence": "high" | "medium" | "low"
    }
  ]
}`;
  }

  async function requestGeminiEndpoint({ apiKey, model, parts, skipThinkingConfig = false }) {
    const cleanModel = (model || DEFAULT_GEMINI_MODEL).trim().replace(/^models\//i, '');
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      cleanModel
    )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

    const generationConfig = {
      temperature: 0.1,
      responseMimeType: 'application/json',
    };
    if (!skipThinkingConfig) {
      if (/gemini-2\.5-flash/i.test(cleanModel)) {
        generationConfig.thinkingConfig = { thinkingBudget: 0 };
      } else if (/gemini-3(\.\d+)?-flash/i.test(cleanModel)) {
        generationConfig.thinkingConfig = { thinkingLevel: 'low' };
      }
    }

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig,
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      let msg = `Error Gemini (${res.status})`;
      try {
        const parsedErr = JSON.parse(errBody);
        if (parsedErr.error && parsedErr.error.message) msg = parsedErr.error.message;
      } catch {}
      // If thinkingConfig isn't supported on a specific model variant, retry once cleanly without it
      if (!skipThinkingConfig && res.status === 400 && /thinking/i.test(msg)) {
        return requestGeminiEndpoint({ apiKey, model: cleanModel, parts, skipThinkingConfig: true });
      }
      const err = new Error(msg);
      err.status = res.status;
      throw err;
    }

    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    return JSON.parse(text);
  }

  function isModelUnavailableError(err) {
    if (!err) return false;
    const msg = String(err.message || '');
    return (
      err.status === 404 ||
      err.status === 429 ||
      err.status === 503 ||
      /no longer available|not found|not supported|deprecated|invalid model/i.test(msg)
    );
  }

  async function discoverAvailableFlashModels(apiKey) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`
      );
      if (!res.ok) return [];
      const json = await res.json();
      const models = Array.isArray(json.models) ? json.models : [];
      return models
        .filter((m) =>
          m &&
          typeof m.name === 'string' &&
          /flash/i.test(m.name) &&
          !/embedding|tts|image|live|veo|robotics/i.test(m.name) &&
          Array.isArray(m.supportedGenerationMethods) &&
          m.supportedGenerationMethods.includes('generateContent')
        )
        .map((m) => m.name.replace(/^models\//i, ''))
        .sort((a, b) => b.localeCompare(a));
    } catch {
      return [];
    }
  }

  async function callGeminiWithSmartFallback({ apiKey, preferredModel, parts }) {
    const startModel = (preferredModel || DEFAULT_GEMINI_MODEL).trim().replace(/^models\//i, '');
    const tried = new Set();
    const queue = [startModel, ...GEMINI_FALLBACK_MODELS.filter((m) => m !== startModel)];
    let lastErr = null;

    for (const candidate of queue) {
      if (!candidate || tried.has(candidate)) continue;
      tried.add(candidate);
      try {
        const data = await requestGeminiEndpoint({ apiKey, model: candidate, parts });
        return { data, model: candidate };
      } catch (err) {
        lastErr = err;
        // Stop immediately on invalid API key (401/403 or API_KEY_INVALID)
        if (err.status === 401 || err.status === 403 || /api key not valid|invalid api key/i.test(String(err.message || ''))) {
          throw err;
        }
        if (!isModelUnavailableError(err)) {
          throw err;
        }
      }
    }

    // Dynamic model discovery if Google rotates model names in the future
    const discovered = await discoverAvailableFlashModels(apiKey);
    for (const candidate of discovered) {
      if (tried.has(candidate)) continue;
      tried.add(candidate);
      try {
        const data = await requestGeminiEndpoint({ apiKey, model: candidate, parts });
        return { data, model: candidate };
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('No s’ha trobat cap model Gemini Flash disponible per a aquesta clau.');
  }

  async function callGeminiDirect({ apiKey, model, mode, audioBase64, mimeType, textInput, students, categories, language }) {
    const parts = [];
    if (mode === 'transcribe') {
      parts.push({
        text: `Ets un assistent per a un mestre d'Educació Física a València. Transcriu de forma neta, clara i ben puntuada aquesta observació breu (pot estar en valencià, català, castellà o mesclats; respecta l'idioma que parla el mestre i elimina crosses com "eh", "mmm"). Respon NOMÉS en JSON: {"transcript": "..."}.`,
      });
    } else {
      parts.push({
        text: buildGeminiCommandPrompt({ students, categories, language }),
      });
    }

    if (audioBase64) {
      parts.push({
        inlineData: {
          mimeType: (mimeType || 'audio/webm').split(';')[0],
          data: audioBase64,
        },
      });
    }
    if (textInput) {
      parts.push({ text: `Ordre del mestre: "${textInput}"` });
    }

    const { data, model: usedModel } = await callGeminiWithSmartFallback({
      apiKey,
      preferredModel: model || DEFAULT_GEMINI_MODEL,
      parts,
    });
    if (usedModel && usedModel !== model) {
      saveVoiceConfig({ geminiModel: usedModel });
    }
    return { ...data, _engine: 'gemini', _model: usedModel };
  }

  async function testGeminiConnection(apiKey, model = DEFAULT_GEMINI_MODEL) {
    const key = String(apiKey || '').trim();
    if (!key) throw new Error('Introdueix primer la clau API de Google AI Studio.');
    const t0 = Date.now();
    const { data, model: usedModel } = await callGeminiWithSmartFallback({
      apiKey: key,
      preferredModel: model || DEFAULT_GEMINI_MODEL,
      parts: [{ text: 'Respon NOMÉS aquest JSON exacte: {"ok": true}' }],
    });
    const ms = Date.now() - t0;
    return { ok: Boolean(data), ms, model: usedModel };
  }

  async function callSupabaseEdge({ supabaseClient, mode, audioBase64, mimeType, textInput, students, categories, language }) {
    if (!supabaseClient) {
      throw new Error('Supabase no està inicialitzat.');
    }
    const { data, error } = await supabaseClient.functions.invoke('voice-command', {
      body: {
        mode,
        audioBase64,
        mimeType,
        textInput,
        students: anonymizeStudents(students),
        categories: (categories || []).map((c) => ({ id: c.id, label: c.label, groupLabel: c.groupLabel })),
        language,
      },
    });
    if (error) {
      throw new Error(error.message || 'No s’ha pogut connectar amb la funció voice-command de Supabase.');
    }
    if (data && data.error) {
      throw new Error(data.error);
    }
    return { ...data, _engine: 'edge' };
  }

  // =========================================================================
  // SMART LOCAL NLP PARSER (Enhanced Fallback: Valencian + Spanish + Phonetics)
  // =========================================================================
  function stripAccents(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  // Phonetic skeleton tailored for Valencian / Catalan / Spanish proper names
  function phoneticKey(word) {
    let w = stripAccents(word).replace(/[^a-zñç]/g, '');
    if (!w) return '';
    w = w
      .replace(/^h+/, '')
      .replace(/h/g, '')
      .replace(/ny/g, 'ñ')
      .replace(/tx/g, 'ch')
      .replace(/ll/g, 'y')
      .replace(/v/g, 'b')
      .replace(/qu/g, 'k')
      .replace(/c(?=[ei])/g, 's')
      .replace(/c/g, 'k')
      .replace(/q/g, 'k')
      .replace(/ç/g, 's')
      .replace(/z/g, 's')
      .replace(/g(?=[ei])/g, 'j')
      .replace(/ss/g, 's')
      .replace(/rr/g, 'r');
    return w;
  }

  function levenshtein(a, b) {
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
    }
    return dp[m][n];
  }

  const CATEGORY_KEYWORDS = [
    {
      id: 'necesser',
      explicit: ['necesser', 'neceser'],
      words: ['tovallola', 'toalla', 'sabo', 'jabon', 'higiene', 'ducha', 'dutxa', 'desodorant', 'desodorante', 'colonia', 'lavar', 'llavar', 'aseo', 'neteja', 'canviar de samarreta', 'cambiar de camiseta'],
    },
    {
      id: 'endrec',
      explicit: ['endrec', 'endreç'],
      words: ['orden', 'ordre', 'desorden', 'desordre', 'vestuari', 'vestuario', 'fila', 'motxilla', 'mochila', 'deixa tirat', 'deja tirado', 'tirat', 'tirado', 'guardar les coses', 'guardar sus cosas', 'bossa', 'bolsa'],
    },
    {
      id: 'roba',
      explicit: ['roba', 'ropa'],
      words: ['samarreta', 'camiseta', 'sabatilles', 'zapatillas', 'sabates', 'zapatos', 'calcat', 'calzado', 'xandall', 'chandal', 'pantalon', 'pantalons', 'cordons', 'cordones', 'deslligat', 'desatado', 'chancles', 'xancletes', 'vaquers', 'vaqueros', 'jeans', 'indumentaria', 'equipacio', 'equipacion'],
    },
    {
      id: 'hidratacio',
      explicit: ['hidratacio', 'hidratacion'],
      words: ['aigua', 'agua', 'botella', 'ampolla', 'cantimplora', 'beure', 'beber', 'sed', 'set', 'hidratar', 'hidratat'],
    },
    {
      id: 'escalfament',
      explicit: ['escalfament', 'calentamiento'],
      words: ['escalfar', 'calentar', 'escalfa', 'calienta', 'estirament', 'estiramientos', 'estirar', 'estira', 'mobilitat', 'movilidad', 'inici de sessio', 'inicio de sesion'],
    },
    {
      id: 'germanor',
      explicit: ['germanor', 'compañerismo', 'companyonia'],
      words: ['rie', 'rien', 'riu', 'riuen', 'rigut', 'reido', 'burla', 'burlas', 'burlant', 'burlando', 'mofa', 'insulta', 'insultat', 'pega', 'pegar', 'pegat', 'empuja', 'empenyer', 'empeny', 'empenyat', 'empenta', 'empujon', 'molesta', 'molestat', 'discute', 'discuteix', 'baralla', 'pelea', 'company', 'compañero', 'companys', 'compañeros', 'respecte', 'respeto', 'falta de respecte', 'falta de respeto', 'anima', 'animat', 'defensa', 'defiende', 'exclou', 'excluye', 'deixa de costat', 'deja de lado', 'integra', 'ajuda a un company', 'ayuda a un compañero', 'escanya', 'pateja', 'patada a'],
    },
    {
      id: 'joc_net',
      explicit: ['joc net', 'juego limpio'],
      words: ['trampa', 'trampas', 'trampes', 'trampós', 'tramposo', 'perdre', 'perder', 'guanyar', 'ganar', 'enfada', 'enfadat', 'enfadado', 'pica', 'picat', 'picado', 'esportivitat', 'deportividad', 'arbitre', 'arbitro', 'protesta', 'protestar', 'queixa', 'queja', 'reconeix', 'reconoce', 'felicita al rival', 'rival'],
    },
    {
      id: 'material',
      explicit: ['material'],
      words: ['pilota', 'pelota', 'balon', 'balons', 'cons', 'conos', 'cono', 'matalas', 'matalassos', 'colchoneta', 'colchonetas', 'xarxa', 'red', 'aro', 'aros', 'cuerda', 'corda', 'cordes', 'raqueta', 'pica', 'piques', 'banquet', 'banco', 'trenca', 'trencat', 'rompe', 'roto', 'maltracta', 'maltrata', 'recollir', 'recollit', 'recoger', 'recogido', 'muntar', 'montar', 'xuta', 'chuta', 'patada al', 'patada a la pilota', 'lanca la pilota', 'lanza la pelota', 'tira el material'],
    },
    {
      id: 'implicacio',
      explicit: ['implicacio', 'implicacion'],
      words: ['participa', 'participacio', 'participacion', 'esfor', 'esfuerzo', 'esforca', 'esforcat', 'esfuerza', 'esforzado', 'ganes', 'ganas', 'desgana', 'no fa res', 'no hace nada', 'no vol jugar', 'no quiere jugar', 'no vol participar', 'no quiere participar', 'passa de', 'pasa de', 'voluntari', 'voluntario', 'iniciativa', 'ajuda', 'ajudat', 'ayuda', 'ayudado', 'col·labora', 'colabora', 'actitud', 'apatic', 'apatico', 'tira a terra', 'tira al suelo', 'assegut', 'sentado', 's\'esforca'],
    },
    {
      id: 'normes',
      explicit: ['normes', 'normas'],
      words: ['regles', 'reglas', 'xiulet', 'silbato', 'parla', 'parlant', 'habla', 'hablando', 'xarra', 'xarrant', 'charla', 'charlando', 'interromp', 'interromput', 'interrumpe', 'interrumpido', 'crida', 'cridant', 'grita', 'gritando', 'escolta', 'escucha', 'no fa cas', 'no hace caso', 'atencio', 'atencion', 'comportament', 'comportamiento', 'disciplina', 'torns', 'turnos', 'permis', 'permiso', 'explicacio', 'explicacion', 'explique', 'explico'],
    },
  ];

  function inferCategoryFromClause(normClause) {
    let bestCat = 'normes';
    let bestScore = 0;

    for (const entry of CATEGORY_KEYWORDS) {
      let score = 0;
      for (const exp of entry.explicit || []) {
        if (normClause.includes(stripAccents(exp))) {
          score += 8;
        }
      }
      for (const kw of entry.words) {
        const cleanKw = stripAccents(kw);
        if (normClause.includes(cleanKw)) {
          score += cleanKw.includes(' ') ? 3.5 : (cleanKw.length >= 6 ? 2.2 : 1.5);
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestCat = entry.id;
      }
    }
    return { catId: bestCat, matched: bestScore > 0, score: bestScore };
  }

  function findStudentsInClause(rawClause, students) {
    const normClause = stripAccents(rawClause);
    const tokens = [];
    const tokenRegex = /[a-zñç0-9]+/g;
    let m;
    while ((m = tokenRegex.exec(normClause)) !== null) {
      tokens.push({ word: m[0], phon: phoneticKey(m[0]), index: m.index, end: m.index + m[0].length });
    }

    const matches = [];
    const seenStudentIds = new Set();

    const indexed = (students || []).map((st) => {
      const normName = stripAccents(st.name);
      const parts = normName.split(/\s+/).filter(Boolean);
      const first = parts[0] || '';
      return {
        id: st.id,
        name: st.name,
        normName,
        first,
        firstPhon: phoneticKey(first),
        parts,
      };
    });

    // 1. Exact multi-word matches first (e.g. "Marc Garcia")
    for (const st of indexed) {
      if (st.parts.length >= 2) {
        const twoWords = `${st.parts[0]} ${st.parts[1]}`;
        const idx = normClause.indexOf(twoWords);
        if (idx !== -1) {
          matches.push({ studentId: st.id, position: idx, end: idx + twoWords.length, exact: true, ambiguousIds: [], spokenName: st.name });
          seenStudentIds.add(st.id);
        }
      }
    }

    // 2. First-name token matches (exact -> phonetic exact -> Levenshtein <= 1)
    const STOP_WORDS = new Set(['que', 'con', 'amb', 'per', 'por', 'una', 'uns', 'les', 'els', 'del', 'las', 'los', 'mal', 'molt', 'muy', 'poc', 'sin', 'mes', 'mas', 'tot', 'res', 'fer', 'han', 'son', 'seu', 'sua', 'sus', 'dos', 'uno', 'una', 'hoy', 'hui', 'avui', 'punt', 'roig', 'rojo', 'verd', 'verde', 'nota']);

    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const tok = tokens[tIdx];
      if (tok.word.length < 3 || STOP_WORDS.has(tok.word)) continue;
      if (matches.some((mt) => tok.index >= mt.position && tok.index < mt.end)) continue;

      const candidates = [];
      for (const st of indexed) {
        if (!st.first || st.first.length < 2) continue;
        if (st.first === tok.word) {
          candidates.push({ st, dist: 0 });
        } else if (st.firstPhon && tok.phon && st.firstPhon === tok.phon && st.first.length >= 3) {
          candidates.push({ st, dist: 0.4 });
        } else if (st.first.length >= 4 && tok.word.length >= 4 && levenshtein(st.first, tok.word) <= 1) {
          candidates.push({ st, dist: 1 });
        } else if (st.firstPhon.length >= 4 && tok.phon.length >= 4 && levenshtein(st.firstPhon, tok.phon) <= 1) {
          candidates.push({ st, dist: 1.2 });
        }
      }

      if (candidates.length === 0) continue;

      const minDist = Math.min(...candidates.map((c) => c.dist));
      const best = candidates.filter((c) => c.dist <= minDist + 0.1);

      let filtered = best;
      let matchEnd = tok.end;
      if (best.length > 1 && tokens[tIdx + 1]) {
        const nextWord = tokens[tIdx + 1].word;
        const nextPhon = tokens[tIdx + 1].phon;
        const surnameMatch = best.filter((c) =>
          c.st.parts.slice(1).some((p) =>
            p.startsWith(nextWord) ||
            phoneticKey(p) === nextPhon ||
            levenshtein(p, nextWord) <= 1
          )
        );
        if (surnameMatch.length > 0) {
          filtered = surnameMatch;
          matchEnd = tokens[tIdx + 1].end;
        }
      }

      const primary = filtered[0].st;
      if (seenStudentIds.has(primary.id)) continue;
      seenStudentIds.add(primary.id);

      matches.push({
        studentId: primary.id,
        position: tok.index,
        end: matchEnd,
        exact: minDist <= 0.4,
        ambiguousIds: filtered.length > 1 ? filtered.map((c) => c.st.id) : [],
        spokenName: tok.word,
      });
    }

    matches.sort((a, b) => a.position - b.position);
    return matches;
  }

  function cleanLocalNoteText(clause) {
    let txt = String(clause || '').trim();
    // Strip leading voice command boilerplate like "a Marc posa-li un punt roig perquè..."
    txt = txt
      .replace(/^(?:eh+|mmm+|a\s+veure|mira)\s*,?\s*/i, '')
      .replace(/^(?:posa(?:-li)?|pon(?:le)?|marca(?:-li)?|marca)\s+(?:un\s+)?(?:punt\s+)?(?:roig|rojo|verd|verde|positiu|positivo|negatiu|negativo)\s+(?:a\s+)?/i, '')
      .trim();
    if (!txt) txt = String(clause || '').trim();
    return txt.charAt(0).toUpperCase() + txt.slice(1);
  }

  function parseLocalVoiceCommand(transcript, students, categories) {
    const cleaned = String(transcript || '').trim();
    if (!cleaned) return { transcript: '', actions: [], _engine: 'local' };

    const rawClauses = cleaned
      .split(/(?:[.!?;]+|\s+(?:i|y)\s+(?=a\s+|posa|pon|marca|falta|falten|faltan|treu|quita|lleva))/i)
      .map((c) => c.trim())
      .filter((c) => c.length > 1);

    const actions = [];

    for (const clause of rawClauses) {
      const norm = stripAccents(clause);
      const found = findStudentsInClause(clause, students);

      const isAbsence = /\b(falta|falten|faltan|absent|absents|ausente|ausentes|no ha vingut|no ha venido|no han vingut|no han venido|no esta|no estan)\b/.test(norm);
      const isPresent = /\b(si ha vingut|si ha venido|esta present|esta presente|treu la falta|lleva la falta|quita la falta|no falta)\b/.test(norm);
      const isUnmark = /\b(treu|lleva|esborra|quita|borra|desmarca)\b/.test(norm) && !isAbsence;

      const hasNegation = /\b(no|sense|sin|mai|nunca|mal|malament|poco|poc|roig|rojo|negatiu|negativo)\b/.test(norm);
      const hasExplicitPos = /\b(verd|verde|positiu|positivo|excel·lent|excelente|genial|molt be|muy bien|felicita|enhorabona|bravo)\b/.test(norm);
      const hasPositiveVerb = /\b(ajuda|ayuda|ajudat|ayudado|anima|animat|respecta|respeta|recollit|recogido|esforcat|esforzado|col·labora|colabora|comparteix|comparte|integra)\b/.test(norm);
      const isPositive = hasExplicitPos || (hasPositiveVerb && !hasNegation);

      if (isAbsence || isPresent) {
        if (found.length > 0) {
          found.forEach((f) => {
            actions.push({
              action: 'absence',
              studentId: f.studentId,
              spokenName: f.spokenName,
              ambiguousIds: f.ambiguousIds,
              absent: !isPresent,
              note: '',
              confidence: f.ambiguousIds.length === 0 && f.exact ? 'high' : 'low',
            });
          });
        } else {
          actions.push({
            action: 'absence',
            studentId: '',
            spokenName: clause,
            ambiguousIds: [],
            absent: !isPresent,
            note: '',
            confidence: 'low',
          });
        }
        continue;
      }

      if (isUnmark) {
        const catRes = inferCategoryFromClause(norm);
        const target = found[0] || { studentId: '', spokenName: '', ambiguousIds: [], exact: false };
        actions.push({
          action: 'unmark',
          studentId: target.studentId,
          spokenName: target.spokenName,
          ambiguousIds: target.ambiguousIds,
          catId: catRes.catId,
          note: '',
          confidence: target.studentId && target.ambiguousIds.length === 0 && catRes.matched ? 'high' : 'low',
        });
        continue;
      }

      const catRes = inferCategoryFromClause(norm);
      const markType = isPositive ? 'pos' : 'neg';

      // Distinguish actor vs recipient: e.g. "Marc se ríe de Pau" -> only Marc gets the mark!
      let targetMatches = found;
      if (found.length >= 2) {
        const hasDirectedAction = /\b(rie de|riu de|rigut de|reido de|burla de|burlat de|pega a|pegat a|pegar a|empuja a|empeny a|empenyat a|molesta a|molestat a|insulta a|insultat a|quita a|lleva a|ayuda a|ajuda a|ajudat a|defiende a|defensa a|contra|amb|con)\b/.test(norm);
        if (hasDirectedAction) {
          targetMatches = [found[0]];
        }
      }

      const niceNote = cleanLocalNoteText(clause);
      if (targetMatches.length > 0) {
        targetMatches.forEach((t) => {
          const conf = (t.ambiguousIds.length > 0 || !t.exact)
            ? 'low'
            : (catRes.matched ? 'high' : 'medium');
          actions.push({
            action: 'mark',
            studentId: t.studentId,
            spokenName: t.spokenName,
            ambiguousIds: t.ambiguousIds,
            catId: catRes.catId,
            markType,
            note: niceNote,
            confidence: conf,
          });
        });
      } else {
        actions.push({
          action: 'mark',
          studentId: '',
          spokenName: '',
          ambiguousIds: [],
          catId: catRes.catId,
          markType,
          note: niceNote,
          confidence: 'low',
        });
      }
    }

    return { transcript: cleaned, actions, _engine: 'local' };
  }

  // =========================================================================
  // UNIFIED EXECUTION ENTRYPOINT
  // =========================================================================
  async function processAudioPayload({ supabaseClient, mode = 'command', audioBase64, mimeType, textInput, students, categories }) {
    const cfg = loadVoiceConfig();
    const activeMode = getActiveMode(cfg);

    if (activeMode === 'edge') {
      return await callSupabaseEdge({
        supabaseClient,
        mode,
        audioBase64,
        mimeType,
        textInput,
        students,
        categories,
        language: cfg.language,
      });
    }

    if (activeMode === 'gemini' && cfg.geminiApiKey.trim()) {
      return await callGeminiDirect({
        apiKey: cfg.geminiApiKey,
        model: cfg.geminiModel,
        mode,
        audioBase64,
        mimeType,
        textInput,
        students,
        categories,
        language: cfg.language,
      });
    }

    if (mode === 'transcribe') {
      return { transcript: textInput || '', _engine: 'local' };
    }
    return parseLocalVoiceCommand(textInput || '', students, categories);
  }

  global.VoiceAssistant = {
    loadVoiceConfig,
    saveVoiceConfig,
    getActiveMode,
    isSpeechRecognitionSupported,
    isMediaRecorderSupported,
    createAudioRecorder,
    createSpeechSession,
    processAudioPayload,
    parseLocalVoiceCommand,
    testGeminiConnection,
    anonymizeStudents,
    enqueueOfflineAudio,
    getOfflineAudioQueue,
    removeOfflineAudio,
  };
})(window);
