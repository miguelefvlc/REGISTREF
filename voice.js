/**
 * REGISTRE DIARI EF — Motor d'Ordres per Veu i Transcripció (voice.js)
 * Suporta:
 *  1. IA Multimodal (Gemini 2.5 Flash) via Supabase Edge Function o Clau API local
 *  2. Reconeixement de veu natiu del navegador (Web Speech API) + Parser intel·ligent local (VA/ES)
 *  3. Cua d'àudios offline en IndexedDB (si perds cobertura al pati, es processen en tornar internet)
 *  4. Anonimització RGPD abans d'enviar a la IA (nom de pila + inicial de cognom)
 */
(function (global) {
  'use strict';

  const VOICE_CFG_KEY = 'REGISTRE_EF_VOICE_CFG_V1';
  const IDB_NAME = 'REGISTRE_EF_AUDIO_DB';
  const IDB_STORE = 'audio_queue';

  // Default configuration stored strictly on local device (never synced to GitHub/cloud)
  function loadVoiceConfig() {
    const defaults = {
      provider: 'auto', // 'auto' | 'edge' | 'gemini' | 'local'
      edgeEnabled: false,
      geminiApiKey: '',
      geminiModel: 'gemini-2.5-flash',
      language: 'ca-ES', // 'ca-ES' | 'es-ES'
      autoApply: false,
    };
    try {
      const raw = localStorage.getItem(VOICE_CFG_KEY);
      if (!raw) return defaults;
      return { ...defaults, ...JSON.parse(raw) };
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
  // CROSS-BROWSER AUDIO RECORDER (Android Chrome, iOS Safari/PWA, Desktop)
  // =========================================================================
  function pickSupportedMimeType() {
    if (!global.MediaRecorder || typeof MediaRecorder.isTypeSupported !== 'function') {
      return '';
    }
    const candidates = [
      'audio/webm;codecs=opus',
      'audio/webm',
      'audio/mp4',
      'audio/ogg;codecs=opus',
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

  function createAudioRecorder() {
    let mediaRecorder = null;
    let stream = null;
    let chunks = [];
    let activeMime = '';
    let cancelled = false;

    async function start() {
      if (!isMediaRecorderSupported()) {
        throw new Error('Aquest navegador no permet gravar àudio.');
      }
      cancelled = false;
      chunks = [];
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      activeMime = pickSupportedMimeType();
      mediaRecorder = activeMime
        ? new MediaRecorder(stream, { mimeType: activeMime })
        : new MediaRecorder(stream);

      mediaRecorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      mediaRecorder.start(250);
    }

    function stopTracks() {
      if (stream) {
        stream.getTracks().forEach((t) => {
          try { t.stop(); } catch {}
        });
        stream = null;
      }
    }

    function cancel() {
      cancelled = true;
      if (mediaRecorder && mediaRecorder.state !== 'inactive') {
        try { mediaRecorder.stop(); } catch {}
      }
      stopTracks();
      chunks = [];
    }

    function stop() {
      return new Promise((resolve, reject) => {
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
            if (blob.size < 400) {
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
  // LIVE SPEECH RECOGNITION WRAPPER (Web Speech API)
  // =========================================================================
  function createSpeechSession({ lang = 'ca-ES', continuous = true, onInterim, onFinal, onError, onEnd }) {
    const SR = global.SpeechRecognition || global.webkitSpeechRecognition;
    if (!SR) {
      throw new Error('El dictat natiu del navegador no està suportat en aquest dispositiu.');
    }
    const rec = new SR();
    rec.lang = lang;
    rec.continuous = continuous;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    let finalText = '';
    let latestInterim = '';
    let stoppedManually = false;

    rec.onresult = (event) => {
      let interim = '';
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const res = event.results[i];
        const piece = res[0] ? res[0].transcript : '';
        if (res.isFinal) {
          finalText = (finalText + ' ' + piece).trim();
        } else {
          interim += piece;
        }
      }
      latestInterim = interim.trim();
      if (onInterim) onInterim((finalText + ' ' + latestInterim).trim());
    };

    rec.onerror = (ev) => {
      if (stoppedManually && ev.error === 'aborted') return;
      if (onError) onError(ev.error || 'error');
    };

    rec.onend = () => {
      const full = (finalText + ' ' + latestInterim).trim();
      if (onFinal) onFinal(full);
      if (onEnd) onEnd(full);
    };

    return {
      start() {
        finalText = '';
        latestInterim = '';
        stoppedManually = false;
        rec.start();
      },
      stop() {
        stoppedManually = true;
        try { rec.stop(); } catch {}
      },
      abort() {
        stoppedManually = true;
        try { rec.abort(); } catch {}
      },
      getText() {
        return (finalText + ' ' + latestInterim).trim();
      },
    };
  }

  // =========================================================================
  // GEMINI MULTIMODAL PROMPT BUILDER & DIRECT CLIENT CALL
  // =========================================================================
  function buildGeminiCommandPrompt({ students, categories, practiceItems, language }) {
    const anon = anonymizeStudents(students);
    const rosterText = anon.map((s) => `- ${s.id}: ${s.label}`).join('\n');
    const catsText = (categories || [])
      .map((c) => `- ${c.id} (${c.label} - ${c.groupLabel})`)
      .join('\n');
    const practiceText = (practiceItems && practiceItems.length)
      ? practiceItems.map((p) => `- ${p.id}: ${p.title}`).join('\n')
      : '(Cap ítem de pràctica motriu creat encara)';

    return `Ets l'assistent de veu intel·ligent de l'app "REGISTRE EF" d'un professor d'Educació Física.
Escolta l'àudio (o llig el text) del mestre parlant durant la classe (pot parlar en valencià/català, castellà o mesclant-los; idioma preferent: ${language}) i transforma el que diu en ordres estructurades JSON.

LLISTAT D'ALUMNES DE LA CLASSE ACTUAL (id: nom):
${rosterText || '(Cap alumne)'}

CATEGORIES DE CONDUCTA (id):
${catsText}
Guia ràpida de categories:
- necesser: necesser, tovallola, sabó, higiene
- endrec: ordre, endreç, vestuari, fila, guardar coses personals
- roba: roba esportiva, samarreta, sabatilles, calçat
- hidratacio: aigua, botella, cantimplora, hidratació
- escalfament: escalfament, estiraments, inici de sessió
- normes: normes, regles, xiulet, parlar quan explica el mestre, interrupcions, conducta general
- implicacio: implicació, esforç, participació, desgana, iniciativa, ajudar en classe
- joc_net: joc net, trampes, saber perdre/guanyar, esportivitat
- germanor: companyonia, respecte als companys, riure's d'algú, burlar-se, insultar, empènyer, pegar, ajudar un company
- material: material esportiu, pilotes, cons, matalassos, cuidar o recollir material

ÍTEMS DE PRÀCTICA MOTRIU DEL TRIMESTRE:
${practiceText}

REGLES ESTRICTES:
1. Un mateix àudio pot contenir UNA o MÚLTIPLES accions.
2. Accions possibles en l'array "actions":
   - "mark": marcar conducta negativa ("markType": "neg", punt roig) o positiva ("markType": "pos", punt verd).
     - Incidències / faltes / burlar-se / no portar material -> "markType": "neg".
     - Elogis / ajudar / bona actitud / "punt verd" / "positiu" -> "markType": "pos".
     - "note": motiu breu i natural en l'idioma que ha parlat el mestre (ex: "Es riu de Pau durant el joc").
     - Dedueix la categoria més adequada ("catId") encara que el mestre no l'esmente explícitament.
   - "absence": marcar alumne absent ("absent": true) o present ("absent": false).
   - "unmark": llevar una marca d'una categoria ("catId").
   - "practice": valorar un alumne en Pràctica Motriu amb "level" (1=Inicial, 2=En procés, 3=Avançat, 4=Consolidat), "practiceItemId" i "note" opcional.
3. Si el nom escoltat coincideix amb MÉS D'UN alumne (ex: dos "Marc"), posa el més probable en "studentId" i posa TOTS els ids coincidents en "ambiguousIds".
4. Si no trobes cap alumne coincident, deixa "studentId": "" i posa el nom escoltat en "spokenName".
5. Respon NOMÉS amb JSON vàlid:
{
  "transcript": "transcripció fidel del que s'ha escoltat",
  "actions": [
    {
      "action": "mark" | "absence" | "unmark" | "practice",
      "studentId": "",
      "spokenName": "",
      "ambiguousIds": [],
      "catId": "germanor",
      "markType": "neg",
      "absent": true,
      "practiceItemId": "",
      "level": 4,
      "note": ""
    }
  ]
}`;
  }

  async function callGeminiDirect({ apiKey, model, mode, audioBase64, mimeType, textInput, students, categories, practiceItems, language }) {
    const parts = [];
    if (mode === 'transcribe') {
      parts.push({
        text: `Ets un assistent per a un mestre d'Educació Física. Transcriu fidelment i ben puntuada aquesta observació breu (pot ser en valencià/català o castellà; idioma preferent: ${language}). Respon NOMÉS en JSON: {"transcript": "..."}.`,
      });
    } else {
      parts.push({
        text: buildGeminiCommandPrompt({ students, categories, practiceItems, language }),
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

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
      model || 'gemini-2.5-flash'
    )}:generateContent?key=${encodeURIComponent(apiKey.trim())}`;

    const res = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      let msg = `Error Gemini (${res.status})`;
      try {
        const parsedErr = JSON.parse(errBody);
        if (parsedErr.error && parsedErr.error.message) msg = parsedErr.error.message;
      } catch {}
      throw new Error(msg);
    }

    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.[0]?.text || '{}';
    return JSON.parse(text);
  }

  async function callSupabaseEdge({ supabaseClient, mode, audioBase64, mimeType, textInput, students, categories, practiceItems, language }) {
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
        practiceItems: (practiceItems || []).map((p) => ({ id: p.id, title: p.title })),
        language,
      },
    });
    if (error) {
      throw new Error(error.message || 'No s’ha pogut connectar amb la funció voice-command de Supabase.');
    }
    if (data && data.error) {
      throw new Error(data.error);
    }
    return data;
  }

  // =========================================================================
  // SMART LOCAL NLP PARSER (Works free, zero API key, Valencian + Spanish)
  // =========================================================================
  function stripAccents(str) {
    return String(str || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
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
    { id: 'necesser', words: ['necesser', 'neceser', 'tovallola', 'toalla', 'sabo', 'jabon', 'higiene', 'ducha', 'dutxa', 'desodorant', 'desodorante'] },
    { id: 'endrec', words: ['endrec', 'orden', 'ordre', 'vestuari', 'vestuario', 'fila', 'motxilla', 'mochila', 'deixa tirat', 'deja tirado', 'desorden'] },
    { id: 'roba', words: ['roba', 'ropa', 'samarreta', 'camiseta', 'sabatilles', 'zapatillas', 'calcat', 'calzado', 'xandall', 'chandal', 'pantalon', 'pantalons', 'cordons', 'cordones'] },
    { id: 'hidratacio', words: ['hidratacio', 'hidratacion', 'aigua', 'agua', 'botella', 'ampolla', 'cantimplora', 'beure', 'beber'] },
    { id: 'escalfament', words: ['escalfament', 'calentamiento', 'escalfar', 'calentar', 'estirament', 'estiramientos', 'estirar'] },
    { id: 'germanor', words: ['germanor', 'compañerismo', 'companyonia', 'rie', 'rien', 'riu', 'riuen', 'burla', 'burlas', 'insulta', 'pega', 'pegar', 'empuja', 'empenyer', 'empeny', 'molesta', 'discute', 'discuteix', 'baralla', 'pelea', 'company', 'compañero', 'companys', 'compañeros', 'respecte', 'respeto', 'anima', 'defensa', 'defiende'] },
    { id: 'joc_net', words: ['joc net', 'juego limpio', 'trampa', 'trampas', 'trampes', 'perdre', 'perder', 'guanyar', 'ganar', 'enfada', 'pica', 'picat', 'picado', 'esportivitat', 'deportividad', 'arbitre', 'arbitro'] },
    { id: 'material', words: ['material', 'pilota', 'pelota', 'balon', 'cons', 'conos', 'cono', 'matalas', 'colchoneta', 'xarxa', 'red', 'aro', 'cuerda', 'corda', 'trenca', 'rompe', 'recollir', 'recoger', 'patada al', 'chuta'] },
    { id: 'implicacio', words: ['implicacio', 'implicacion', 'participa', 'participacio', 'esfor', 'esfuerzo', 'esforca', 'esfuerza', 'ganes', 'ganas', 'desgana', 'no fa res', 'no hace nada', 'passa', 'pasa de', 'voluntari', 'voluntario', 'iniciativa', 'ajuda', 'ayuda', 'col·labora', 'colabora'] },
    { id: 'normes', words: ['normes', 'normas', 'regles', 'reglas', 'xiulet', 'silbato', 'parla', 'habla', 'xarra', 'charla', 'interromp', 'interrumpe', 'crida', 'grita', 'escolta', 'escucha', 'atencio', 'atencion', 'comportament', 'comportamiento'] },
  ];

  function inferCategoryFromClause(normClause) {
    let bestCat = 'normes';
    let bestScore = 0;

    for (const entry of CATEGORY_KEYWORDS) {
      let score = 0;
      for (const kw of entry.words) {
        if (normClause.includes(kw)) {
          score += kw.includes(' ') ? 3 : (kw.length >= 6 ? 2 : 1.5);
        }
      }
      if (score > bestScore) {
        bestScore = score;
        bestCat = entry.id;
      }
    }
    return bestCat;
  }

  function findStudentsInClause(rawClause, students) {
    const normClause = stripAccents(rawClause);
    const tokens = [];
    const tokenRegex = /[a-zñç0-9]+/g;
    let m;
    while ((m = tokenRegex.exec(normClause)) !== null) {
      tokens.push({ word: m[0], index: m.index, end: m.index + m[0].length });
    }

    const matches = [];
    const seenStudentIds = new Set();

    // Index students with normalized tokens
    const indexed = (students || []).map((st) => {
      const normName = stripAccents(st.name);
      const parts = normName.split(/\s+/).filter(Boolean);
      return { id: st.id, name: st.name, normName, first: parts[0] || '', parts };
    });

    // 1. Check exact multi-word matches first (e.g. "Marc Garcia")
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

    // 2. Check first-name token matches (exact or fuzzy)
    for (let tIdx = 0; tIdx < tokens.length; tIdx++) {
      const tok = tokens[tIdx];
      if (tok.word.length < 3) continue;

      // Skip if this token position is already covered by an earlier multi-word match
      if (matches.some((mt) => tok.index >= mt.position && tok.index < mt.end)) continue;

      const candidates = [];
      for (const st of indexed) {
        if (!st.first || st.first.length < 2) continue;
        if (st.first === tok.word) {
          candidates.push({ st, dist: 0 });
        } else if (st.first.length >= 4 && tok.word.length >= 4 && levenshtein(st.first, tok.word) <= 1) {
          candidates.push({ st, dist: 1 });
        }
      }

      if (candidates.length === 0) continue;

      // Prefer exact distance 0 over fuzzy distance 1
      const minDist = Math.min(...candidates.map((c) => c.dist));
      const best = candidates.filter((c) => c.dist === minDist);

      // Check if next token disambiguates surname!
      let filtered = best;
      let matchEnd = tok.end;
      if (best.length > 1 && tokens[tIdx + 1]) {
        const nextWord = tokens[tIdx + 1].word;
        const surnameMatch = best.filter((c) =>
          c.st.parts.slice(1).some((p) => p.startsWith(nextWord) || levenshtein(p, nextWord) <= 1)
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
        exact: minDist === 0,
        ambiguousIds: filtered.length > 1 ? filtered.map((c) => c.st.id) : [],
        spokenName: tok.word,
      });
    }

    matches.sort((a, b) => a.position - b.position);
    return matches;
  }

  function parseLocalVoiceCommand(transcript, students, categories, practiceItems) {
    const cleaned = String(transcript || '').trim();
    if (!cleaned) return { transcript: '', actions: [] };

    // Split multi-command speech cleanly on sentence boundaries and explicit connectors
    const rawClauses = cleaned
      .split(/(?:[.!?;]+|\s+(?:i|y)\s+(?=a\s+|posa|pon|marca|falta|falten|faltan|treu|quita))/i)
      .map((c) => c.trim())
      .filter((c) => c.length > 1);

    const actions = [];

    for (const clause of rawClauses) {
      const norm = stripAccents(clause);
      const found = findStudentsInClause(clause, students);

      // Detect intent
      const isAbsence = /\b(falta|falten|faltan|absent|absents|ausente|ausentes|no ha vingut|no ha venido|no han vingut|no han venido|no esta|no estan)\b/.test(norm);
      const isPresent = /\b(si ha vingut|si ha venido|esta present|esta presente|treu la falta|quita la falta|no falta)\b/.test(norm);
      const isUnmark = /\b(treu|lleva|esborra|quita|borra|desmarca)\b/.test(norm) && !isAbsence;
      const practiceMatch = norm.match(/\b(practica|motriu|motriz|nivell|nivel|nota|posa-li un|ponle un|un)\s*([1-4])\b/) ||
        norm.match(/\b(consolidat|consolidado|avancat|avanzado|en proces|en proceso|inicial)\b/);

      // Positive vs Negative
      const hasNegation = /\b(no|sense|sin|mai|nunca|mal|malament|poco|poc|roig|rojo|negatiu|negativo)\b/.test(norm);
      const hasExplicitPos = /\b(verd|verde|positiu|positivo|excel·lent|excelente|genial|molt be|muy bien|felicita|enhorabona|bravo)\b/.test(norm);
      const hasPositiveVerb = /\b(ajuda|ayuda|ajudat|ayudado|anima|animat|respecta|respeta|recollit|recogido|esforcat|esforzado|col·labora|colabora|comparteix|comparte)\b/.test(norm);
      const isPositive = hasExplicitPos || (hasPositiveVerb && !hasNegation);

      // 1. ABSENCE (can target multiple students in one clause: "Faltan Hugo y Lucía")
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
          });
        }
        continue;
      }

      // 2. PRÀCTICA MOTRIU RATING
      if (practiceMatch && practiceItems && practiceItems.length > 0 && /\b(practica|motriu|motriz|nivell|nivel|consolidat|consolidado|avancat|avanzado|en proces|en proceso|inicial)\b/.test(norm)) {
        let level = 3;
        if (practiceMatch[2]) {
          level = Number(practiceMatch[2]);
        } else if (/consolidat|consolidado/.test(norm)) level = 4;
        else if (/avancat|avanzado/.test(norm)) level = 3;
        else if (/proces|proceso/.test(norm)) level = 2;
        else if (/inicial/.test(norm)) level = 1;

        // Match practice item by title words
        let matchedItem = practiceItems[practiceItems.length - 1];
        for (const pi of practiceItems) {
          const piNorm = stripAccents(pi.title);
          if (piNorm && norm.includes(piNorm)) {
            matchedItem = pi;
            break;
          }
        }

        const targets = found.length > 0 ? found : [{ studentId: '', spokenName: '', ambiguousIds: [] }];
        targets.forEach((t) => {
          actions.push({
            action: 'practice',
            studentId: t.studentId,
            spokenName: t.spokenName,
            ambiguousIds: t.ambiguousIds,
            practiceItemId: matchedItem.id,
            level,
            note: clause,
          });
        });
        continue;
      }

      // 3. UNMARK
      if (isUnmark) {
        const catId = inferCategoryFromClause(norm);
        const target = found[0] || { studentId: '', spokenName: '', ambiguousIds: [] };
        actions.push({
          action: 'unmark',
          studentId: target.studentId,
          spokenName: target.spokenName,
          ambiguousIds: target.ambiguousIds,
          catId,
          note: '',
        });
        continue;
      }

      // 4. MARK (Red negative or Green positive)
      const catId = inferCategoryFromClause(norm);
      const markType = isPositive ? 'pos' : 'neg';

      // Distinguish actor vs recipient: e.g. "Marc se ríe de Pau" -> only Marc gets the mark!
      let targetMatches = found;
      if (found.length >= 2) {
        const hasDirectedAction = /\b(rie de|riu de|burla de|pega a|pegar a|empuja a|empeny a|molesta a|insulta a|quita a|lleva a|ayuda a|ajuda a|defiende a|defensa a|contra|amb|con)\b/.test(norm);
        if (hasDirectedAction) {
          targetMatches = [found[0]];
        }
      }

      const niceNote = clause.charAt(0).toUpperCase() + clause.slice(1);
      if (targetMatches.length > 0) {
        targetMatches.forEach((t) => {
          actions.push({
            action: 'mark',
            studentId: t.studentId,
            spokenName: t.spokenName,
            ambiguousIds: t.ambiguousIds,
            catId,
            markType,
            note: niceNote,
          });
        });
      } else {
        actions.push({
          action: 'mark',
          studentId: '',
          spokenName: '',
          ambiguousIds: [],
          catId,
          markType,
          note: niceNote,
        });
      }
    }

    return { transcript: cleaned, actions };
  }

  // =========================================================================
  // UNIFIED EXECUTION ENTRYPOINT
  // =========================================================================
  async function processAudioPayload({ supabaseClient, mode = 'command', audioBase64, mimeType, textInput, students, categories, practiceItems }) {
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
        practiceItems,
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
        practiceItems,
        language: cfg.language,
      });
    }

    // Local mode (textInput already obtained from SpeechRecognition or typed)
    if (mode === 'transcribe') {
      return { transcript: textInput || '' };
    }
    return parseLocalVoiceCommand(textInput || '', students, categories, practiceItems);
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
    anonymizeStudents,
    enqueueOfflineAudio,
    getOfflineAudioQueue,
    removeOfflineAudio,
  };
})(window);
