/**
 * REGISTRE DIARI EF — Aplicació Web & PWA Offline-First amb Compte Supabase
 * Reprodueix el sistema d'inici de sessió i persistència al núvol d'ARMYMAKER (Supabase Auth + PostgreSQL RLS + Offline LocalStorage).
 */

const STORAGE_KEY = 'REGISTRE_DIARI_EF_STATE_V2';
const SYNC_META_KEY = 'REGISTRE_DIARI_EF_SYNC_META_V2';
const RUNTIME_SB_KEY = 'REGISTRE_DIARI_EF_SUPABASE_CFG_V1';

const DEFAULT_SUPABASE_URL = 'https://cqxvukljturlyqtpowpv.supabase.co';
const DEFAULT_SUPABASE_KEY = 'sb_publishable_AYe5oYzaEd__pyALmWe7DQ_w985V7Je';

const CATEGORIES = [
  // BENESTAR PERSONAL (5)
  { id: 'necesser', label: 'NECESSER', group: 'benestar', groupLabel: 'Benestar Personal' },
  { id: 'endrec', label: 'ENDREÇ', group: 'benestar', groupLabel: 'Benestar Personal' },
  { id: 'roba', label: 'ROBA', group: 'benestar', groupLabel: 'Benestar Personal' },
  { id: 'hidratacio', label: 'HIDRATACIÓ', group: 'benestar', groupLabel: 'Benestar Personal' },
  { id: 'escalfament', label: 'ESCALFAMENT', group: 'benestar', groupLabel: 'Benestar Personal', isLastInGroup: true },
  // ACTITUD I PARTICIPACIÓ (5)
  { id: 'normes', label: 'NORMES', group: 'actitud', groupLabel: 'Actitud i Participació' },
  { id: 'implicacio', label: 'IMPLICACIÓ', group: 'actitud', groupLabel: 'Actitud i Participació' },
  { id: 'joc_net', label: 'JOC NET', group: 'actitud', groupLabel: 'Actitud i Participació' },
  { id: 'germanor', label: 'GERMANOR', group: 'actitud', groupLabel: 'Actitud i Participació' },
  { id: 'material', label: 'MATERIAL', group: 'actitud', groupLabel: 'Actitud i Participació' }
];

// Normalize "Cognoms, Nom" -> "Nom Cognoms" (Nombre y Apellidos)
function formatToNameAndSurnames(rawName) {
  const str = String(rawName || '').trim();
  if (!str) return '';
  if (str.includes(',')) {
    const parts = str.split(',');
    const surnames = parts[0].trim();
    const givenName = parts.slice(1).join(' ').trim();
    if (givenName && surnames) {
      return `${givenName} ${surnames}`;
    }
  }
  return str;
}

// Automatic detection of today's date in YYYY-MM-DD
function getTodayISO() {
  const d = new Date();
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

// Format YYYY-MM-DD to DD/MM/YYYY
function formatDateCA(isoDate) {
  if (!isoDate) return 'Sense data';
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}/${parts[0]}`;
}

// Generate unique ID
function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).substring(2, 7)}`;
}

// Default Initial State (Completely Empty — no invented groups or students)
function createDefaultState() {
  return {
    updatedAt: 0,
    activeGroupId: '',
    activeTrimestre: '1r',
    activeView: 'daily', // 'daily' | 'accum'
    activeSessionNum: 1,
    groups: []
  };
}

// Strip legacy demo groups (grup_5a / grup_6b with demo IDs) if they were previously stored
function stripLegacyDemoGroups(stObj) {
  if (!stObj || !Array.isArray(stObj.groups)) return stObj;
  stObj.groups = stObj.groups.filter(g => {
    if (!g) return false;
    const isDemo5A = g.id === 'grup_5a' && Array.isArray(g.students) && g.students.some(s => s.id === 'al_1' && s.name.includes('Alberich'));
    const isDemo6B = g.id === 'grup_6b' && Array.isArray(g.students) && g.students.some(s => s.id === 'al_601' && s.name.includes('Arnal'));
    return !isDemo5A && !isDemo6B;
  });
  if (stObj.groups.length > 0) {
    if (!stObj.groups.some(g => g.id === stObj.activeGroupId)) {
      stObj.activeGroupId = stObj.groups[0].id;
    }
  } else {
    stObj.activeGroupId = '';
  }
  return stObj;
}

// =========================================================================
// SUPABASE CLIENT & AUTH / CLOUD SYNC STATE (Dedicated Project: registre_ef_state)
// =========================================================================
let supabaseClient = null;
let currentUser = null;
let authMode = 'signin'; // 'signin' | 'signup' | 'reset'
let syncMeta = loadSyncMeta();
let pushDebounceTimer = null;

function getEffectiveSupabaseConfig() {
  const winCfg = window.APP_CONFIG || {};
  let saved = null;
  try {
    const raw = localStorage.getItem(RUNTIME_SB_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch {}
  return {
    supabaseUrl: (winCfg.supabaseUrl || (saved && saved.supabaseUrl) || DEFAULT_SUPABASE_URL).trim(),
    supabaseAnonKey: (winCfg.supabaseAnonKey || (saved && saved.supabaseAnonKey) || DEFAULT_SUPABASE_KEY).trim(),
  };
}

try {
  const sbCfg = getEffectiveSupabaseConfig();
  if (sbCfg.supabaseUrl && sbCfg.supabaseAnonKey && window.supabase && window.supabase.createClient) {
    supabaseClient = window.supabase.createClient(sbCfg.supabaseUrl, sbCfg.supabaseAnonKey);
  }
} catch (err) {
  console.error('Error inicialitzant Supabase:', err);
}

function loadSyncMeta() {
  try {
    const raw = localStorage.getItem(SYNC_META_KEY);
    if (!raw) return { pendingSync: false, lastSyncedAt: 0 };
    return JSON.parse(raw);
  } catch {
    return { pendingSync: false, lastSyncedAt: 0 };
  }
}

function saveSyncMeta() {
  try {
    localStorage.setItem(SYNC_META_KEY, JSON.stringify(syncMeta));
  } catch {}
}

// Application Runtime State
let state = loadStateFromLocal();
let isCoursesHomeOpen = true; // Always opens on the Courses Home Screen on fresh launch
let isSyncingCloud = false;
let activeSyncPromise = null;
let activeCellNoteContext = null; // { studentId, catId, markType }
let lastCreatedDailyMark = null; // { key, time } for 0ms single-tap Red + fast double-tap Green
let suppressNextCellClickUntil = 0;
let pendingVoiceActions = [];
let pendingVoiceTranscript = '';
let pendingVoiceEngine = 'local';
let voiceUndoSnapshot = null;
let lastAppliedVoiceBatch = null;
let recentlyHighlightedCells = new Set();
let activeVoiceSession = null;
let activeNoteDictationSession = null;

function normalizeStateNames(stObj) {
  if (!stObj || !Array.isArray(stObj.groups)) return stObj;
  stripLegacyDemoGroups(stObj);
  if (stObj.activeView !== 'accum') {
    stObj.activeView = 'daily';
  }
  stObj.groups.forEach(g => {
    if (!Array.isArray(g.students)) g.students = [];
    g.students.forEach(st => {
      st.name = formatToNameAndSurnames(st.name);
    });
  });
  return stObj;
}

function loadStateFromLocal() {
  try {
    const rawV2 = localStorage.getItem('REGISTRE_DIARI_EF_STATE_V2');
    // Automatic non-destructive safety backup
    if (rawV2 && !localStorage.getItem('REGISTRE_DIARI_EF_BACKUP_PRE_V3')) {
      try {
        localStorage.setItem('REGISTRE_DIARI_EF_BACKUP_PRE_V3', rawV2);
      } catch {}
    }

    const rawV1 = localStorage.getItem('REGISTRE_DIARI_EF_STATE_V1');
    const parsedV2 = rawV2 ? stripLegacyDemoGroups(JSON.parse(rawV2)) : null;
    const parsedV1 = rawV1 ? stripLegacyDemoGroups(JSON.parse(rawV1)) : null;

    const hasV2 = parsedV2 && Array.isArray(parsedV2.groups) && parsedV2.groups.length > 0;
    const hasV1 = parsedV1 && Array.isArray(parsedV1.groups) && parsedV1.groups.length > 0;

    let chosen = null;
    if (hasV2 && hasV1) {
      chosen = (Number(parsedV1.updatedAt || 0) > Number(parsedV2.updatedAt || 0)) ? parsedV1 : parsedV2;
    } else if (hasV2) {
      chosen = parsedV2;
    } else if (hasV1) {
      chosen = parsedV1;
    }

    if (!chosen) return createDefaultState();
    return normalizeStateNames(chosen);
  } catch (e) {
    console.error('Error carregant dades locals:', e);
    return createDefaultState();
  }
}

function saveStateToLocal(skipCloudPush = false) {
  if (!skipCloudPush) {
    state.updatedAt = Date.now();
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.error('Error guardant a localStorage:', e);
  }

  if (!skipCloudPush && currentUser && supabaseClient) {
    syncMeta.pendingSync = true;
    saveSyncMeta();
    if (navigator.onLine === false) {
      updateAccountStatusUI('pending');
    } else {
      scheduleCloudPush();
    }
  }
}

function sessionHasAnyData(sess) {
  if (!sess) return false;
  if (Array.isArray(sess.absences) && sess.absences.length > 0) return true;
  if (sess.marks && typeof sess.marks === 'object') {
    return Object.keys(sess.marks).some(stId => {
      const catMap = sess.marks[stId];
      return catMap && Object.keys(catMap).some(cId => Array.isArray(catMap[cId]) && catMap[cId].length > 0);
    });
  }
  return false;
}

// Merge two states safely so NO course, student, finalized session or draft is ever lost when syncing
function mergeStates(primaryState, secondaryState) {
  if (!secondaryState || !Array.isArray(secondaryState.groups)) return primaryState;
  const merged = JSON.parse(JSON.stringify(primaryState));
  if (!Array.isArray(merged.groups)) merged.groups = [];

  // Merge deletedGroups tombstones
  const deletedGroups = { ...(merged.deletedGroups || {}) };
  if (secondaryState.deletedGroups && typeof secondaryState.deletedGroups === 'object') {
    Object.keys(secondaryState.deletedGroups).forEach(gId => {
      deletedGroups[gId] = Math.max(Number(deletedGroups[gId] || 0), Number(secondaryState.deletedGroups[gId] || 0));
    });
  }
  if (Object.keys(deletedGroups).length > 0) {
    merged.deletedGroups = deletedGroups;
  }

  secondaryState.groups.forEach(secGroup => {
    if (!secGroup || !secGroup.id) return;
    if (deletedGroups[secGroup.id] && Number(deletedGroups[secGroup.id]) > Number(secGroup.createdAt || 0)) {
      return;
    }

    const primGroup = merged.groups.find(g => g.id === secGroup.id);
    if (!primGroup) {
      merged.groups.push(JSON.parse(JSON.stringify(secGroup)));
      return;
    }

    if (!Array.isArray(primGroup.students)) primGroup.students = [];
    if (Array.isArray(secGroup.students)) {
      secGroup.students.forEach(secSt => {
        if (!primGroup.students.some(s => s.id === secSt.id)) {
          primGroup.students.push(JSON.parse(JSON.stringify(secSt)));
        }
      });
    }

    if (secGroup.trimestres) {
      if (!primGroup.trimestres) primGroup.trimestres = {};
      Object.keys(secGroup.trimestres).forEach(tKey => {
        if (!primGroup.trimestres[tKey]) {
          primGroup.trimestres[tKey] = JSON.parse(JSON.stringify(secGroup.trimestres[tKey]));
          return;
        }
        const primT = primGroup.trimestres[tKey];
        const secT = secGroup.trimestres[tKey];

        if (secT.deletedSessions) {
          if (!primT.deletedSessions) primT.deletedSessions = {};
          Object.keys(secT.deletedSessions).forEach(sNum => {
            const delAt = Number(secT.deletedSessions[sNum] || 0);
            primT.deletedSessions[sNum] = Math.max(Number(primT.deletedSessions[sNum] || 0), delAt);
            if (primT.sessions && primT.sessions[sNum] && Number(primT.sessions[sNum].finalizedAt || 0) < delAt) {
              delete primT.sessions[sNum];
            }
          });
        }

        if (secT.sessions) {
          if (!primT.sessions) primT.sessions = {};
          Object.keys(secT.sessions).forEach(sNum => {
            const primSess = primT.sessions[sNum];
            const secSess = secT.sessions[sNum];
            const delAt = Number((primT.deletedSessions && primT.deletedSessions[sNum]) || 0);
            if (Number(secSess.finalizedAt || 0) <= delAt) return;
            if (!primSess || (Number(secSess.finalizedAt || 0) > Number(primSess.finalizedAt || 0))) {
              primT.sessions[sNum] = JSON.parse(JSON.stringify(secSess));
            }
          });
        }

        // Safely merge unfinalized drafts that contain actual marks or absences
        if (secT.drafts) {
          if (!primT.drafts) primT.drafts = {};
          Object.keys(secT.drafts).forEach(sNum => {
            if (primT.sessions && primT.sessions[sNum]) return;
            const primDraft = primT.drafts[sNum];
            const secDraft = secT.drafts[sNum];
            if (!sessionHasAnyData(primDraft) && sessionHasAnyData(secDraft)) {
              primT.drafts[sNum] = JSON.parse(JSON.stringify(secDraft));
            }
          });
        }

        // Passively preserve any existing practice data without displaying it
        if (!primT.practice && secT.practice) {
          primT.practice = JSON.parse(JSON.stringify(secT.practice));
        }
      });
    }
  });

  // Remove any groups explicitly marked deleted in deletedGroups
  if (Object.keys(deletedGroups).length > 0) {
    merged.groups = merged.groups.filter(g => !deletedGroups[g.id] || Number(g.createdAt || 0) > Number(deletedGroups[g.id]));
  }

  merged.updatedAt = Math.max(Number(primaryState.updatedAt || 0), Number(secondaryState.updatedAt || 0));
  return normalizeStateNames(merged);
}

function scheduleCloudPush() {
  if (!currentUser || !supabaseClient) return;
  if (pushDebounceTimer) clearTimeout(pushDebounceTimer);
  pushDebounceTimer = setTimeout(() => {
    pushStateToSupabase(true);
  }, 850);
}

async function fetchRemoteStateFromSupabase() {
  if (!supabaseClient || !currentUser) return null;

  const { data, error } = await supabaseClient
    .from('registre_ef_state')
    .select('data, updated_at')
    .eq('user_id', currentUser.id)
    .maybeSingle();

  if (error) throw error;
  return data ? data.data : null;
}

async function pushStateToSupabase(silent = true) {
  if (!supabaseClient || !currentUser) return;

  if (navigator.onLine === false) {
    syncMeta.pendingSync = true;
    saveSyncMeta();
    updateAccountStatusUI('pending');
    return;
  }

  updateAccountStatusUI('syncing');

  try {
    const { error } = await supabaseClient
      .from('registre_ef_state')
      .upsert({
        user_id: currentUser.id,
        data: state,
        updated_at: new Date().toISOString()
      }, { onConflict: 'user_id' });

    if (error) throw error;

    syncMeta.pendingSync = false;
    syncMeta.lastSyncedAt = Date.now();
    saveSyncMeta();
    updateAccountStatusUI('connected');
    if (!silent) showToast('✓ Dades guardades i sincronitzades al teu compte!', 'success');
  } catch (err) {
    console.error('Error guardant a Supabase:', err);
    syncMeta.pendingSync = true;
    saveSyncMeta();
    updateAccountStatusUI('pending');
    if (!silent) showToast(`Error Supabase: ${err.message || 'Revisa permisos SQL'}`, 'info');
  }
}

async function syncWithSupabaseAccount(silent = true) {
  if (!supabaseClient || !currentUser) {
    isSyncingCloud = false;
    updateAccountStatusUI();
    return;
  }

  if (navigator.onLine === false) {
    isSyncingCloud = false;
    updateAccountStatusUI('pending');
    if (!silent) showToast('Sense internet: treballant amb les dades guardades al dispositiu.');
    return;
  }

  // Serialize concurrent sync calls (e.g. getSession + onAuthStateChange firing together)
  if (activeSyncPromise) {
    return activeSyncPromise;
  }

  activeSyncPromise = (async () => {
    isSyncingCloud = true;
    updateAccountStatusUI('syncing');
    if (isCoursesHomeOpen && state.groups.length === 0) {
      renderCoursesHome();
    }

    try {
      const rawRemoteState = await fetchRemoteStateFromSupabase();
      const remoteGroupCountBefore = (rawRemoteState && Array.isArray(rawRemoteState.groups)) ? rawRemoteState.groups.length : 0;
      const remoteState = rawRemoteState ? normalizeStateNames(JSON.parse(JSON.stringify(rawRemoteState))) : null;
      const remoteHadDemoGroups = remoteState && Array.isArray(remoteState.groups) && (remoteState.groups.length < remoteGroupCountBefore);

      isSyncingCloud = false;

      if (remoteState && Array.isArray(remoteState.groups) && remoteState.groups.length > 0) {
        const localHasGroups = Array.isArray(state.groups) && state.groups.length > 0;
        const localTime = Number(state.updatedAt || 0);
        const remoteTime = Number(remoteState.updatedAt || 0);

        if (localHasGroups) {
          // Always safely merge local + cloud so NO course, student, session or draft is ever lost
          const primary = (syncMeta.pendingSync || localTime > remoteTime) ? state : remoteState;
          const secondary = (primary === state) ? remoteState : state;
          const merged = mergeStates(primary, secondary);
          const changedCount = JSON.stringify(merged.groups) !== JSON.stringify(remoteState.groups);
          state = merged;
          saveStateToLocal(true);
          renderApp();
          if (syncMeta.pendingSync || localTime > remoteTime || remoteHadDemoGroups || changedCount) {
            await pushStateToSupabase(silent);
          } else {
            updateAccountStatusUI('connected');
            if (!silent) showToast('✓ Grups i registres carregats del teu compte!', 'success');
          }
        } else {
          state = remoteState;
          saveStateToLocal(true);
          renderApp();
          if (remoteHadDemoGroups) {
            await pushStateToSupabase(true);
          } else {
            updateAccountStatusUI('connected');
          }
          if (!silent) showToast('✓ Grups i registres carregats del teu compte!', 'success');
        }
      } else if (Array.isArray(state.groups) && state.groups.length > 0) {
        renderApp();
        await pushStateToSupabase(silent);
      } else {
        state = createDefaultState();
        saveStateToLocal(true);
        renderApp();
        if (remoteHadDemoGroups) {
          await pushStateToSupabase(true);
        } else {
          updateAccountStatusUI('connected');
        }
      }
    } catch (err) {
      isSyncingCloud = false;
      console.error('Error sincronitzant amb el compte:', err);
      updateAccountStatusUI('pending');
      renderApp();
      if (!silent) showToast(`Error Supabase: ${err.message || 'Revisa permisos SQL'}`, 'info');
    } finally {
      activeSyncPromise = null;
    }
  })();

  return activeSyncPromise;
}

function updateAccountStatusUI(forcedStatus = null) {
  const cornerDot = document.getElementById('cloudStatusDot');
  const homeCornerDot = document.getElementById('homeCloudStatusDot');
  const modalDot = document.getElementById('accountModalDot');
  const titleEl = document.getElementById('accountSyncTitle');
  const subEl = document.getElementById('accountSyncSubtitle');
  const actionsEl = document.getElementById('accountSyncActions');

  if (!currentUser) {
    if (cornerDot) cornerDot.className = 'corner-cloud-dot';
    if (homeCornerDot) homeCornerDot.className = 'corner-cloud-dot';
    if (modalDot) modalDot.className = 'account-status-dot';
    if (titleEl) titleEl.textContent = 'Sense sessió iniciada (Mode local)';
    if (subEl) subEl.textContent = 'Inicia sessió per guardar els teus grups i registres al teu compte i usar-los a qualsevol dispositiu';
    if (actionsEl) {
      actionsEl.innerHTML = `
        <button type="button" class="btn btn-primary btn-sm" onclick="openAuthModal('signin')">Iniciar sessió</button>
      `;
    }
    return;
  }

  let status = forcedStatus;
  if (!status) {
    status = (navigator.onLine === false || syncMeta.pendingSync) ? 'pending' : 'connected';
  }

  if (cornerDot) cornerDot.className = `corner-cloud-dot ${status}`;
  if (homeCornerDot) homeCornerDot.className = `corner-cloud-dot ${status}`;
  if (modalDot) modalDot.className = `account-status-dot ${status}`;

  if (titleEl) {
    titleEl.textContent = `Compte actiu: ${currentUser.email}`;
  }
  if (subEl) {
    if (status === 'syncing') {
      subEl.textContent = 'Sincronitzant grups i sessions amb el núvol...';
    } else if (status === 'pending') {
      subEl.textContent = 'Guardat al dispositiu · Pendent de sincronitzar quan torni internet';
    } else {
      subEl.textContent = 'Sincronització automàtica activa al núvol i en aquest dispositiu';
    }
  }
  if (actionsEl) {
    actionsEl.innerHTML = `
      <button type="button" class="btn btn-outline btn-sm" onclick="syncWithSupabaseAccount(false)">↻ Sincronitzar</button>
      <button type="button" class="btn btn-danger-ghost btn-sm" onclick="handleSignOut()">Tancar sessió</button>
    `;
  }
}

function resolveRedirectUrl() {
  const currentOrigin =
    window.location.origin && window.location.origin !== 'null' && !window.location.origin.startsWith('file:')
      ? window.location.origin
      : 'https://miguelefvlc.github.io';
  let currentPath =
    window.location.pathname && window.location.pathname.startsWith('/') && !window.location.origin.startsWith('file:')
      ? window.location.pathname
      : '/REGISTREF/';
  if (currentPath.endsWith('index.html')) {
    currentPath = currentPath.slice(0, -'index.html'.length);
  }
  if (!currentPath.endsWith('/')) {
    currentPath += '/';
  }
  return currentOrigin + currentPath;
}

window.openAuthModal = function(mode = 'signin') {
  authMode = mode;
  renderAuthModalState();
  openModal('modalAuth');
  setTimeout(() => {
    const emailEl = document.getElementById('authEmailInput');
    if (emailEl) emailEl.focus();
  }, 60);
};

window.syncWithSupabaseAccount = syncWithSupabaseAccount;

window.handleSignOut = async function() {
  if (supabaseClient) {
    try {
      await supabaseClient.auth.signOut();
    } catch {}
  }
  currentUser = null;
  syncMeta.pendingSync = false;
  saveSyncMeta();
  try {
    localStorage.removeItem('REGISTRE_DIARI_EF_STATE_V2');
    localStorage.removeItem('REGISTRE_DIARI_EF_STATE_V1');
  } catch {}
  state = createDefaultState();
  isCoursesHomeOpen = true;
  updateAccountStatusUI();
  renderGroupsManagementModal();
  renderApp();
  showToast('Sessió tancada.');
};

function renderAuthModalState(msg = null) {
  const titleEl = document.getElementById('authModalTitle');
  const passGroup = document.getElementById('authPasswordGroup');
  const passInput = document.getElementById('authPasswordInput');
  const submitBtn = document.getElementById('btnAuthSubmit');
  const switchBtn = document.getElementById('btnSwitchAuthMode');
  const resetBtn = document.getElementById('btnSwitchResetMode');
  const msgBox = document.getElementById('authMessageBox');

  const titles = {
    signin: 'Iniciar sessió',
    signup: 'Crear compte nou',
    reset: 'Recuperar contrasenya'
  };

  if (titleEl) titleEl.textContent = titles[authMode] || 'Iniciar sessió';
  if (submitBtn) submitBtn.textContent = titles[authMode] || 'Iniciar sessió';

  if (authMode === 'reset') {
    passGroup.style.display = 'none';
    passInput.removeAttribute('required');
  } else {
    passGroup.style.display = 'block';
    passInput.setAttribute('required', 'required');
  }

  if (authMode === 'signin') {
    switchBtn.textContent = 'Crear un compte nou';
    resetBtn.style.display = 'inline-block';
  } else {
    switchBtn.textContent = '← Tornar a iniciar sessió';
    resetBtn.style.display = 'none';
  }

  if (msg) {
    msgBox.style.display = 'block';
    msgBox.className = `auth-message-box ${msg.type}`;
    msgBox.textContent = msg.text;
  } else {
    msgBox.style.display = 'none';
    msgBox.textContent = '';
  }
}

// Helper: Get active group object
function getActiveGroup() {
  let grp = state.groups.find(g => g.id === state.activeGroupId);
  if (!grp && state.groups.length > 0) {
    grp = state.groups[0];
    state.activeGroupId = grp.id;
  }
  return grp;
}

// Helper: Get session storage container for the active group
function getActiveSessionsContainer(group = getActiveGroup()) {
  if (!group) return { sessions: {}, drafts: {} };
  const key = state.activeTrimestre || '1r';
  if (!group.trimestres || typeof group.trimestres !== 'object') {
    group.trimestres = { [key]: { sessions: {}, drafts: {} } };
  }
  if (!group.trimestres[key]) {
    // Fallback if group had sessions under another key
    const existingKeys = Object.keys(group.trimestres);
    if (existingKeys.length > 0 && group.trimestres[existingKeys[0]]) {
      const tData = group.trimestres[existingKeys[0]];
      if (!tData.sessions) tData.sessions = {};
      if (!tData.drafts) tData.drafts = {};
      return tData;
    }
    group.trimestres[key] = { sessions: {}, drafts: {} };
  }
  const tData = group.trimestres[key];
  if (!tData.sessions) tData.sessions = {};
  if (!tData.drafts) tData.drafts = {};
  return tData;
}

// Find the next available uncompleted session number (1..35)
function getNextAvailableSessionNum(tData = getActiveSessionsContainer()) {
  for (let i = 1; i <= 35; i++) {
    if (!tData.sessions[String(i)]) {
      return i;
    }
  }
  return 35;
}

// Get or create the current working session object for Daily View.
function getCurrentDailySessionObj() {
  const tData = getActiveSessionsContainer();
  const sKey = String(state.activeSessionNum);

  if (tData.sessions[sKey]) {
    return {
      isFinalized: true,
      data: tData.sessions[sKey]
    };
  }

  const today = getTodayISO();
  if (!tData.drafts[sKey]) {
    tData.drafts[sKey] = {
      sessionNum: state.activeSessionNum,
      date: today,
      absences: [],
      marks: {}
    };
  } else {
    tData.drafts[sKey].date = today;
  }

  return {
    isFinalized: false,
    data: tData.drafts[sKey]
  };
}

/* ==========================================================================
   ACCUMULATED DATA CALCULATOR
   All legacy marks without `type` default cleanly to 'neg' (red)
   ========================================================================== */
function computeAccumulatedData(group = getActiveGroup(), tData = getActiveSessionsContainer(group)) {
  const result = {
    totalSessionsCount: 0,
    students: {}
  };
  if (!group) return result;

  const sessionKeys = Object.keys(tData.sessions).sort((a, b) => Number(a) - Number(b));
  result.totalSessionsCount = sessionKeys.length;

  (group.students || []).forEach(st => {
    const catMap = {};
    CATEGORIES.forEach(c => {
      catMap[c.id] = []; // Array of { id, date, sessionNum, note, type: 'neg'|'pos' }
    });
    result.students[st.id] = {
      absences: [], // Array of { sessionNum, date }
      categories: catMap,
      totalMarks: 0,
      totalNeg: 0,
      totalPos: 0,
      benestarMarks: 0,
      benestarNeg: 0,
      benestarPos: 0,
      actitudMarks: 0,
      actitudNeg: 0,
      actitudPos: 0
    };
  });

  sessionKeys.forEach(sKey => {
    const sess = tData.sessions[sKey];
    if (!sess) return;

    if (Array.isArray(sess.absences)) {
      sess.absences.forEach(stId => {
        if (result.students[stId]) {
          result.students[stId].absences.push({
            sessionNum: sess.sessionNum,
            date: sess.date
          });
        }
      });
    }

    if (sess.marks && typeof sess.marks === 'object') {
      Object.keys(sess.marks).forEach(stId => {
        const stRec = result.students[stId];
        if (!stRec) return;
        const stMarksByCat = sess.marks[stId];
        if (!stMarksByCat) return;

        CATEGORIES.forEach(cat => {
          const arr = stMarksByCat[cat.id];
          if (Array.isArray(arr) && arr.length > 0) {
            const firstMark = arr[0];
            const markType = firstMark.type === 'pos' ? 'pos' : 'neg';
            stRec.categories[cat.id].push({
              id: firstMark.id || uid('m'),
              date: firstMark.date || sess.date,
              sessionNum: sess.sessionNum,
              note: firstMark.note || '',
              type: markType
            });
            if (markType === 'pos') {
              stRec.totalPos += 1;
              if (cat.group === 'benestar') stRec.benestarPos += 1;
              else stRec.actitudPos += 1;
            } else {
              stRec.totalNeg += 1;
              stRec.totalMarks += 1;
              if (cat.group === 'benestar') {
                stRec.benestarNeg += 1;
                stRec.benestarMarks += 1;
              } else {
                stRec.actitudNeg += 1;
                stRec.actitudMarks += 1;
              }
            }
          }
        });
      });
    }
  });

  return result;
}

/* ==========================================================================
   COURSES HOME SCREEN RENDERER (Shows ALL courses & session counts)
   ========================================================================== */
function renderCoursesHome() {
  const grid = document.getElementById('coursesGrid');
  const subtitle = document.getElementById('coursesHomeSubtitle');
  if (!grid) return;

  if (state.groups.length === 0) {
    if (isSyncingCloud) {
      if (subtitle) subtitle.textContent = 'Carregant els teus cursos i registres del núvol...';
      grid.innerHTML = `
        <div class="courses-empty-card">
          <p>Sincronitzant els teus cursos i sessions...</p>
        </div>
      `;
      return;
    }

    if (subtitle) {
      subtitle.textContent = currentUser
        ? 'Crea el teu primer grup per començar a registrar les sessions.'
        : 'Inicia sessió per sincronitzar i carregar tots els teus cursos i registres.';
    }
    grid.innerHTML = !currentUser
      ? `
        <div class="courses-empty-card">
          <p>Inicia sessió amb el teu compte per carregar tots els teus cursos i registres guardats.</p>
          <div style="display:flex; gap:0.5rem; flex-wrap:wrap; justify-content:center;">
            <button type="button" class="btn btn-primary" onclick="openAuthModal('signin')">Iniciar sessió</button>
            <button type="button" class="btn btn-outline" onclick="openSettingsTab('groups')">+ Crear grup local</button>
          </div>
        </div>
      `
      : `
        <div class="courses-empty-card">
          <p>No hi ha cap curs creat encara al teu compte.</p>
          <button type="button" class="btn btn-primary" onclick="openSettingsTab('groups')">+ Crear el primer curs</button>
        </div>
      `;
    return;
  }

  if (subtitle) {
    subtitle.textContent = `${state.groups.length} ${state.groups.length === 1 ? 'curs actiu' : 'cursos actius'} · Toca un curs per obrir el registre.`;
  }

  const cardsHtml = state.groups.map(grp => {
    const tData = getActiveSessionsContainer(grp);
    const finalizedKeys = Object.keys(tData.sessions || {});
    const doneCount = finalizedKeys.length;
    const pct = Math.min(100, Math.round((doneCount / 35) * 100));

    let lastDate = '';
    if (doneCount > 0) {
      const sorted = finalizedKeys.sort((a, b) => Number(b) - Number(a));
      const lastSess = tData.sessions[sorted[0]];
      if (lastSess && lastSess.date) lastDate = formatDateCA(lastSess.date);
    }

    const nextNum = getNextAvailableSessionNum(tData);
    const activeDraftNums = Object.keys(tData.drafts || {})
      .filter(k => !tData.sessions[k] && sessionHasAnyData(tData.drafts[k]))
      .sort((a, b) => Number(a) - Number(b));
    const draftLabelNum = activeDraftNums.length > 0 ? activeDraftNums[0] : null;
    const studentsCount = Array.isArray(grp.students) ? grp.students.length : 0;

    return `
      <button type="button" class="course-card" data-open-course-id="${grp.id}">
        <div class="course-card-top">
          <span class="course-card-name">${escapeHtml(grp.name)}</span>
          <span class="course-card-students">${studentsCount} al.</span>
        </div>
        <div class="course-card-meta">
          <span>${doneCount} / 35 sessions</span>
          <span>${lastDate || 'Sense registres'}</span>
        </div>
        <div class="course-progress-track">
          <div class="course-progress-fill" style="width:${pct}%;"></div>
        </div>
        ${draftLabelNum ? `<span class="course-card-draft-tag">Sessió #${draftLabelNum} en curs</span>` : ''}
      </button>
    `;
  }).join('');

  grid.innerHTML = cardsHtml + `
    <button type="button" class="course-card course-card-add" id="btnHomeAddGroupCard">
      <span style="font-size:1.3rem; line-height:1;">+</span>
      <span>Gestionar / Nou curs</span>
    </button>
  `;
}

/* ==========================================================================
   UI RENDERING (Courses Home · Registre Diari · Registre Acumulat)
   ========================================================================== */
function renderApp() {
  const homeEl = document.getElementById('coursesHomeView');
  const sheetEl = document.getElementById('workspaceSheetView');

  if (isCoursesHomeOpen) {
    if (homeEl) homeEl.style.display = 'flex';
    if (sheetEl) sheetEl.style.display = 'none';
    renderCoursesHome();
    updateAccountStatusUI();
    return;
  }

  if (homeEl) homeEl.style.display = 'none';
  if (sheetEl) sheetEl.style.display = 'flex';

  const group = getActiveGroup();
  const tData = getActiveSessionsContainer(group);
  const accumData = computeAccumulatedData(group, tData);

  // 1. Render Course Cell Group Selector
  const groupSelect = document.getElementById('groupSelect');
  if (state.groups.length === 0) {
    groupSelect.innerHTML = `<option value="">—</option>`;
  } else {
    groupSelect.innerHTML = state.groups.map(g =>
      `<option value="${g.id}" ${g.id === state.activeGroupId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`
    ).join('');
  }

  // 2. Render Sheet Header & Top-Right View Toggle Button
  const isDaily = state.activeView !== 'accum';
  document.getElementById('sheetMainTitle').textContent = isDaily ? 'REGISTRE DIARI' : 'REGISTRE ACUMULAT';

  const toggleViewBtn = document.getElementById('btnToggleViewMode');
  toggleViewBtn.classList.toggle('active-view-mode', !isDaily);
  toggleViewBtn.setAttribute('title', isDaily ? 'Obrir Registre Acumulat' : 'Tornar al Registre Diari');

  // 3. Render 1..35 Sessions Strip
  renderSessionsStrip(tData);

  // 4. Toggle Bottom Action Buttons
  const dailyFooterActions = document.getElementById('dailyFooterActions');
  const accumFooterActions = document.getElementById('accumFooterActions');

  if (isDaily) {
    if (dailyFooterActions) dailyFooterActions.style.display = 'flex';
    if (accumFooterActions) accumFooterActions.style.display = 'none';

    const { isFinalized, data: sessionObj } = getCurrentDailySessionObj();
    document.getElementById('finalizeBtnEndText').textContent = isFinalized
      ? 'Actualitzar sessió'
      : 'Finalitzar sessió';

    const resetBtn = document.getElementById('btnResetSavedSession');
    if (resetBtn) {
      resetBtn.style.display = isFinalized ? 'inline-flex' : 'none';
    }

    renderDailyTableBody(group, sessionObj);
  } else {
    if (dailyFooterActions) dailyFooterActions.style.display = 'none';
    if (accumFooterActions) accumFooterActions.style.display = 'flex';

    renderAccumulatedTableBody(group, accumData);
  }

  updateAccountStatusUI();
  updateVoiceModeIndicator();
  refreshVoiceOfflineQueueBadge();
}

// Render the 1..35 strip at the top of the sheet
function renderSessionsStrip(tData) {
  const container = document.getElementById('sessionsStripContainer');
  let html = '';
  for (let i = 1; i <= 35; i++) {
    const sKey = String(i);
    const finalizedSess = tData.sessions[sKey];
    const isCurrent = (i === Number(state.activeSessionNum));
    let cls = 'session-num-cell';
    if (finalizedSess) cls += ' completed';
    if (isCurrent) cls += ' active-session';

    const titleText = finalizedSess
      ? `Sessió ${i} (${formatDateCA(finalizedSess.date)})`
      : `Sessió ${i}`;

    html += `<div class="${cls}" data-session-num="${i}" title="${escapeHtml(titleText)}">${i}</div>`;
  }
  container.innerHTML = html;
}

// Render Daily Sheet Table Body (1 tap = Red, quick double-tap / long-press = Green, tap marked = Note)
function renderDailyTableBody(group, sessionObj) {
  const tbody = document.getElementById('registreTableBody');
  if (!group || group.students.length === 0) {
    const emptyMsg = !currentUser
      ? `Inicia sessió des de la roda dentada (<strong>⚙</strong> dalt a l'esquerra) per carregar els teus grups i alumnes.`
      : `Encara no hi ha alumnes en aquest grup. Obre la roda dentada (<strong>⚙</strong> dalt a l'esquerra) per afegir-ne.`;
    tbody.innerHTML = `
      <tr>
        <td colspan="11" style="text-align:center; padding:1.5rem 0.75rem; color:var(--text-secondary); font-size:0.8rem;">
          ${emptyMsg}
        </td>
      </tr>
    `;
    return;
  }

  const absencesSet = new Set(sessionObj.absences || []);

  tbody.innerHTML = group.students.map((student, idx) => {
    const isAbsent = absencesSet.has(student.id);
    const studentMarks = (sessionObj.marks && sessionObj.marks[student.id]) || {};

    const cellsHtml = CATEGORIES.map(cat => {
      const marksArr = studentMarks[cat.id] || [];
      const isMarked = marksArr.length > 0;
      const markObj = isMarked ? marksArr[0] : null;
      const isPos = isMarked && markObj && markObj.type === 'pos';
      const noteText = (markObj && markObj.note) ? markObj.note.trim() : '';
      const hasNote = noteText.length > 0;

      const colClass = [
        'conduct-cell',
        cat.isLastInGroup ? 'benestar-last' : '',
        isMarked ? (isPos ? 'is-marked-pos' : 'is-marked') : '',
        (isMarked && hasNote) ? 'has-note' : '',
        recentlyHighlightedCells.has(`${student.id}::${cat.id}`) ? 'cell-just-updated' : ''
      ].filter(Boolean).join(' ');

      const tooltipAttr = isMarked && hasNote
        ? `data-tooltip="${escapeHtml((isPos ? '🟢 ' : '🔴 ') + noteText)}"`
        : '';

      return `<td class="${colClass}" data-student-id="${student.id}" data-cat-id="${cat.id}" ${tooltipAttr}></td>`;
    }).join('');

    return `
      <tr class="${isAbsent ? 'row-absent' : ''}" data-row-student="${student.id}">
        <td class="student-name-cell" data-toggle-absence="${student.id}">
          <div class="student-cell-inner">
            <div class="student-name-left">
              <span class="student-index">${idx + 1}.</span>
              <span class="student-fullname">${escapeHtml(student.name)}</span>
            </div>
          </div>
        </td>
        ${cellsHtml}
      </tr>
    `;
  }).join('');
}

// Render Accumulated Sheet Table Body (Supports Red negatives + Green positives + Faltes flush right)
function renderAccumulatedTableBody(group, accumData) {
  const tbody = document.getElementById('registreTableBody');
  if (!group || group.students.length === 0) {
    const emptyMsg = !currentUser
      ? `Inicia sessió des de la roda dentada (<strong>⚙</strong> dalt a l'esquerra) per carregar els teus grups i alumnes.`
      : `Encara no hi ha alumnes en aquest grup. Obre la roda dentada (<strong>⚙</strong> dalt a l'esquerra) per afegir-ne.`;
    tbody.innerHTML = `
      <tr>
        <td colspan="11" style="text-align:center; padding:1.5rem 0.75rem; color:var(--text-secondary); font-size:0.8rem;">
          ${emptyMsg}
        </td>
      </tr>
    `;
    return;
  }

  tbody.innerHTML = group.students.map((student, idx) => {
    const stAccum = accumData.students[student.id] || {
      absences: [],
      categories: {},
      totalMarks: 0
    };

    const catCellsHtml = CATEGORIES.map(cat => {
      const marksList = stAccum.categories[cat.id] || [];
      const negCount = marksList.filter(m => m.type !== 'pos').length;
      const posCount = marksList.filter(m => m.type === 'pos').length;
      const totalCount = marksList.length;

      const classes = [
        'conduct-cell',
        cat.isLastInGroup ? 'benestar-last' : '',
        totalCount > 0 ? 'has-accum' : ''
      ].filter(Boolean).join(' ');

      let badgeHtml = `<span class="accum-zero">&middot;</span>`;
      let tooltipAttr = '';

      if (totalCount > 0) {
        const negBadgeClass = cat.group === 'benestar'
          ? (negCount >= 3 ? 'accum-benestar-high' : 'accum-benestar-1')
          : (negCount >= 3 ? 'accum-actitud-high' : 'accum-actitud-1');

        if (negCount > 0 && posCount === 0) {
          badgeHtml = `<span class="accum-num-badge ${negBadgeClass}">${negCount}</span>`;
        } else if (negCount === 0 && posCount > 0) {
          badgeHtml = `<span class="accum-num-badge accum-pos-badge ${posCount >= 3 ? 'high' : ''}">+${posCount}</span>`;
        } else {
          badgeHtml = `
            <div class="accum-split-wrap">
              <span class="accum-split-chip ${negBadgeClass}">${negCount}</span>
              <span class="accum-split-chip pos">+${posCount}</span>
            </div>
          `;
        }

        const datesLines = marksList.map(m =>
          `${m.type === 'pos' ? '🟢' : '🔴'} ${formatDateCA(m.date)} (S${m.sessionNum})${m.note ? ': ' + m.note : ''}`
        ).join('\n');
        const summaryParts = [];
        if (negCount > 0) summaryParts.push(`${negCount} rojos`);
        if (posCount > 0) summaryParts.push(`${posCount} verds`);
        const tooltipText = `${cat.label} (${summaryParts.join(', ')})\n${datesLines}`;
        tooltipAttr = `data-tooltip="${escapeHtml(tooltipText)}"`;
      }

      return `
        <td class="${classes}" data-accum-student="${student.id}" data-accum-cat="${cat.id}" ${tooltipAttr}>
          ${badgeHtml}
        </td>
      `;
    }).join('');

    // Faltes square badge flush right inside the student name cell
    const absencesCount = stAccum.absences.length;
    let faltesTooltip = '';
    if (absencesCount > 0) {
      const fDates = stAccum.absences.map(a => `• ${formatDateCA(a.date)} (S${a.sessionNum})`).join('\n');
      faltesTooltip = `data-tooltip="${escapeHtml(`Faltes: ${absencesCount}\n${fDates}`)}"`;
    }

    return `
      <tr>
        <td class="student-name-cell" data-profile-student="${student.id}" title="Prem el nom per obrir la fitxa completa de l'alumne">
          <div class="student-cell-inner">
            <div class="student-name-left">
              <span class="student-index">${idx + 1}.</span>
              <span class="student-fullname">${escapeHtml(student.name)}</span>
            </div>
            <span class="student-faltes-square ${absencesCount > 0 ? 'has-faltes' : 'zero-faltes'}" data-accum-faltes="${student.id}" ${faltesTooltip}>
              ${absencesCount}
            </span>
          </div>
        </td>
        ${catCellsHtml}
      </tr>
    `;
  }).join('');
}

/* ==========================================================================
   DAILY SHEET INTERACTIONS (Absences, Red/Green Cell Toggle, Notes, Finalize)
   ========================================================================== */

function toggleStudentAbsence(studentId) {
  const { data: sessionObj } = getCurrentDailySessionObj();
  if (!Array.isArray(sessionObj.absences)) sessionObj.absences = [];

  const idx = sessionObj.absences.indexOf(studentId);
  if (idx === -1) {
    sessionObj.absences.push(studentId);
  } else {
    sessionObj.absences.splice(idx, 1);
  }

  saveStateToLocal();
  renderApp();
}

function setDailyCellMark(studentId, catId, markType = 'neg', note = '') {
  const { data: sessionObj } = getCurrentDailySessionObj();
  if (Array.isArray(sessionObj.absences) && sessionObj.absences.includes(studentId)) {
    return false;
  }
  if (!sessionObj.marks) sessionObj.marks = {};
  if (!sessionObj.marks[studentId]) sessionObj.marks[studentId] = {};

  const detectedDate = sessionObj.date || getTodayISO();
  sessionObj.marks[studentId][catId] = [{
    id: uid('m'),
    date: detectedDate,
    sessionNum: state.activeSessionNum,
    type: markType === 'pos' ? 'pos' : 'neg',
    note: note || '',
    createdAt: Date.now()
  }];

  saveStateToLocal();
  renderApp();
  return true;
}

function handleDailyCellTap(studentId, catId) {
  if (Date.now() < suppressNextCellClickUntil) return;
  const { data: sessionObj } = getCurrentDailySessionObj();

  if (Array.isArray(sessionObj.absences) && sessionObj.absences.includes(studentId)) {
    return;
  }

  if (!sessionObj.marks) sessionObj.marks = {};
  if (!sessionObj.marks[studentId]) sessionObj.marks[studentId] = {};

  const currentArr = sessionObj.marks[studentId][catId];
  const isCurrentlyMarked = Array.isArray(currentArr) && currentArr.length > 0;
  const cellKey = `${studentId}::${catId}`;
  const now = Date.now();

  if (isCurrentlyMarked) {
    // Quick double-tap (< 360ms after 1st tap that painted it red) -> converts instantly to GREEN (positive)!
    const markObj = currentArr[0];
    const isFreshRedDoubleTap = (
      lastCreatedDailyMark &&
      lastCreatedDailyMark.key === cellKey &&
      (now - lastCreatedDailyMark.time) <= 360 &&
      (markObj.type !== 'pos') &&
      (!markObj.note || !markObj.note.trim())
    );

    if (isFreshRedDoubleTap) {
      markObj.type = 'pos';
      lastCreatedDailyMark = null;
      if (navigator.vibrate) {
        try { navigator.vibrate(25); } catch {}
      }
      saveStateToLocal();
      renderApp();
      return;
    }

    lastCreatedDailyMark = null;
    // Tap on an already painted cell (red or green) opens the annotation modal (with audio dictation + red/green switcher)
    openCellNoteModal(studentId, catId);
    return;
  }

  // 1st tap on an empty cell paints it red immediately (0ms latency)
  const detectedDate = sessionObj.date || getTodayISO();
  sessionObj.marks[studentId][catId] = [{
    id: uid('m'),
    date: detectedDate,
    sessionNum: state.activeSessionNum,
    type: 'neg',
    note: '',
    createdAt: now
  }];
  lastCreatedDailyMark = { key: cellKey, time: now };

  saveStateToLocal();
  renderApp();
}

function updateNoteModalMarkTypeUI(markType) {
  const negBtn = document.getElementById('btnNoteTypeNeg');
  const posBtn = document.getElementById('btnNoteTypePos');
  const isPos = markType === 'pos';
  if (negBtn) negBtn.classList.toggle('active', !isPos);
  if (posBtn) posBtn.classList.toggle('active', isPos);
}

function stopActiveCellNoteDictation() {
  if (!activeNoteDictationSession) return;
  try {
    if (activeNoteDictationSession.kind === 'speech') {
      activeNoteDictationSession.session.abort();
    } else if (activeNoteDictationSession.kind === 'recorder') {
      activeNoteDictationSession.recorder.cancel();
    }
  } catch {}
  activeNoteDictationSession = null;
  const btn = document.getElementById('btnDictateCellNote');
  const txt = document.getElementById('btnDictateCellNoteText');
  const st = document.getElementById('cellNoteAudioStatus');
  if (btn) btn.classList.remove('is-recording');
  if (txt) txt.textContent = 'Dictar àudio';
  if (st) {
    st.style.display = 'none';
    st.textContent = '';
  }
}

function openCellNoteModal(studentId, catId) {
  const group = getActiveGroup();
  if (!group) return;
  const student = group.students.find(s => s.id === studentId);
  const cat = CATEGORIES.find(c => c.id === catId);
  if (!student || !cat) return;

  const { data: sessionObj } = getCurrentDailySessionObj();
  const marksArr = (sessionObj.marks && sessionObj.marks[studentId] && sessionObj.marks[studentId][catId]) || [];
  if (marksArr.length === 0) return;

  stopActiveCellNoteDictation();
  const curType = marksArr[0].type === 'pos' ? 'pos' : 'neg';
  activeCellNoteContext = { studentId, catId, markType: curType };

  document.getElementById('cellNoteModalTitle').textContent = `Anotació · ${cat.label}`;
  document.getElementById('cellNoteModalSubtitle').textContent =
    `${student.name} · Sessió ${state.activeSessionNum} (${formatDateCA(sessionObj.date || getTodayISO())})`;

  updateNoteModalMarkTypeUI(curType);

  const textarea = document.getElementById('cellNoteTextarea');
  textarea.value = marksArr[0].note || '';

  openModal('modalCellNote');
  setTimeout(() => textarea.focus(), 60);
}

async function toggleCellNoteDictation() {
  if (!window.VoiceAssistant) {
    showToast('Motor de veu no disponible.');
    return;
  }

  const btn = document.getElementById('btnDictateCellNote');
  const txt = document.getElementById('btnDictateCellNoteText');
  const st = document.getElementById('cellNoteAudioStatus');
  const textarea = document.getElementById('cellNoteTextarea');

  // If currently recording -> stop and transcribe
  if (activeNoteDictationSession) {
    const cur = activeNoteDictationSession;
    activeNoteDictationSession = null;
    if (btn) btn.classList.remove('is-recording');
    if (txt) txt.textContent = 'Dictar àudio';

    if (cur.kind === 'speech') {
      cur.session.stop();
      if (st) st.style.display = 'none';
      return;
    }

    if (cur.kind === 'recorder') {
      if (st) {
        st.style.display = 'block';
        st.textContent = 'Transcrivint àudio amb IA...';
      }
      try {
        const audio = await cur.recorder.stop();
        if (audio && audio.base64) {
          const res = await window.VoiceAssistant.processAudioPayload({
            supabaseClient,
            mode: 'transcribe',
            audioBase64: audio.base64,
            mimeType: audio.mimeType
          });
          const transcribed = (res && res.transcript) ? res.transcript.trim() : '';
          if (transcribed) {
            const prev = textarea.value.trim();
            textarea.value = prev ? `${prev} ${transcribed}` : transcribed;
          } else {
            showToast('No s’ha detectat text a l’àudio.');
          }
        }
      } catch (err) {
        showToast(`Error transcripció: ${err.message || err}`);
      } finally {
        if (st) {
          st.style.display = 'none';
          st.textContent = '';
        }
      }
    }
    return;
  }

  const cfg = window.VoiceAssistant.loadVoiceConfig();
  const mode = window.VoiceAssistant.getActiveMode(cfg);
  const autoStop = cfg.autoStopOnSilence !== false;
  const activeGrp = getActiveGroup();

  // Prefer AI multimodal audio transcription when Gemini or Edge is configured & online
  if ((mode === 'gemini' || mode === 'edge') && navigator.onLine !== false && window.VoiceAssistant.isMediaRecorderSupported()) {
    try {
      const recorder = window.VoiceAssistant.createAudioRecorder({
        autoStopOnSilence: autoStop,
        silenceMs: 1450,
        onSilenceDetected: () => {
          if (activeNoteDictationSession && activeNoteDictationSession.kind === 'recorder') {
            toggleCellNoteDictation();
          }
        }
      });
      await recorder.start();
      activeNoteDictationSession = { kind: 'recorder', recorder };
      if (btn) btn.classList.add('is-recording');
      if (txt) txt.textContent = 'Aturar i transcriure';
      if (st) {
        st.style.display = 'block';
        st.textContent = autoStop
          ? '🔴 Gravant amb Gemini IA... Parla i en callar es transcriurà sol.'
          : '🔴 Gravant àudio... Parla i prem "Aturar i transcriure".';
      }
      return;
    } catch (err) {
      showToast(`No s’ha pogut obrir el micròfon: ${err.message || err}`);
      return;
    }
  }

  // Fallback / Local mode: fast single-utterance Web Speech API dictation
  if (!window.VoiceAssistant.isSpeechRecognitionSupported()) {
    showToast('Aquest navegador no suporta dictat natiu. Configura Gemini a ⚙ Assistent de Veu.');
    return;
  }

  const baseText = textarea.value.trim();
  try {
    const speech = window.VoiceAssistant.createSpeechSession({
      lang: cfg.language || 'ca-ES',
      continuous: false,
      students: activeGrp ? activeGrp.students : [],
      onInterim: (live) => {
        if (!live) return;
        textarea.value = baseText ? `${baseText} ${live}` : live;
      },
      onError: (errCode) => {
        stopActiveCellNoteDictation();
        if (errCode !== 'no-speech' && errCode !== 'aborted') {
          showToast(`Error dictat (${errCode}). Revisa permisos de micròfon.`);
        }
      },
      onEnd: () => {
        activeNoteDictationSession = null;
        if (btn) btn.classList.remove('is-recording');
        if (txt) txt.textContent = 'Dictar àudio';
        if (st) st.style.display = 'none';
      }
    });
    activeNoteDictationSession = { kind: 'speech', session: speech };
    speech.start();
    if (btn) btn.classList.add('is-recording');
    if (txt) txt.textContent = 'Aturar dictat';
    if (st) {
      st.style.display = 'block';
      st.textContent = '🔴 Escoltant (Mode Local)... Parla clar i s’aturarà en acabar.';
    }
  } catch (err) {
    showToast(`No s’ha pogut iniciar el dictat: ${err.message || err}`);
  }
}

function saveActiveCellNote() {
  stopActiveCellNoteDictation();
  if (!activeCellNoteContext) return;
  const { studentId, catId, markType } = activeCellNoteContext;
  const { data: sessionObj } = getCurrentDailySessionObj();
  const marksArr = (sessionObj.marks && sessionObj.marks[studentId] && sessionObj.marks[studentId][catId]) || [];
  if (marksArr.length > 0) {
    marksArr[0].note = document.getElementById('cellNoteTextarea').value.trim();
    marksArr[0].type = markType === 'pos' ? 'pos' : 'neg';
    saveStateToLocal();
    renderApp();
  }
  activeCellNoteContext = null;
  closeModal('modalCellNote');
}

function removeMarkFromActiveNoteModal() {
  stopActiveCellNoteDictation();
  if (!activeCellNoteContext) return;
  const { studentId, catId } = activeCellNoteContext;
  const { data: sessionObj } = getCurrentDailySessionObj();
  if (sessionObj.marks && sessionObj.marks[studentId]) {
    delete sessionObj.marks[studentId][catId];
    saveStateToLocal();
    renderApp();
  }
  activeCellNoteContext = null;
  closeModal('modalCellNote');
}

function openFinalizeSessionModal() {
  const group = getActiveGroup();
  if (!group) return;
  const { isFinalized, data: sessionObj } = getCurrentDailySessionObj();

  if (!sessionObj.date) {
    sessionObj.date = getTodayISO();
  }

  const absCount = Array.isArray(sessionObj.absences) ? sessionObj.absences.length : 0;
  let negCount = 0;
  let posCount = 0;
  const studentIncidents = [];

  if (sessionObj.marks) {
    group.students.forEach(st => {
      const stMarks = sessionObj.marks[st.id];
      if (!stMarks) return;
      const items = [];
      CATEGORIES.forEach(cat => {
        const arr = stMarks[cat.id] || [];
        if (arr.length > 0) {
          const isPos = arr[0].type === 'pos';
          if (isPos) posCount += 1;
          else negCount += 1;
          const dot = isPos ? '🟢' : '🔴';
          const noteStr = arr[0].note ? ` <em>(${escapeHtml(arr[0].note)})</em>` : '';
          items.push(`${dot} ${cat.label}${noteStr}`);
        }
      });
      if (items.length > 0) {
        studentIncidents.push(`<li><strong>${escapeHtml(st.name)}:</strong> ${items.join(', ')}</li>`);
      }
    });
  }

  const absentNames = group.students
    .filter(st => (sessionObj.absences || []).includes(st.id))
    .map(st => escapeHtml(st.name));

  document.getElementById('finalizeModalTitle').textContent = isFinalized
    ? `Actualitzar Sessió #${state.activeSessionNum}`
    : `Finalitzar Sessió #${state.activeSessionNum}`;

  document.getElementById('finalizeModalBody').innerHTML = `
    <div style="background:var(--bg-subtle); border:1px solid var(--border-medium); border-radius:var(--radius-md); padding:0.75rem; margin-bottom:0.85rem; display:flex; justify-content:space-between; flex-wrap:wrap; gap:0.5rem; font-size:0.84rem;">
      <span><strong>Grup:</strong> ${escapeHtml(group.name)}</span>
      <span><strong>Data detectada:</strong> ${formatDateCA(sessionObj.date)}</span>
    </div>

    <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:0.55rem; margin-bottom:0.85rem;">
      <div style="background:#f1f5f9; color:#334155; padding:0.6rem; border-radius:var(--radius-md); text-align:center;">
        <div style="font-size:1.25rem; font-weight:800;">${absCount}</div>
        <div style="font-size:0.72rem; font-weight:700;">Absents</div>
      </div>
      <div style="background:#ffe4e6; color:#be123c; padding:0.6rem; border-radius:var(--radius-md); text-align:center;">
        <div style="font-size:1.25rem; font-weight:800;">${negCount}</div>
        <div style="font-size:0.72rem; font-weight:700;">Punts rojos</div>
      </div>
      <div style="background:#d1fae5; color:#047857; padding:0.6rem; border-radius:var(--radius-md); text-align:center;">
        <div style="font-size:1.25rem; font-weight:800;">${posCount}</div>
        <div style="font-size:0.72rem; font-weight:700;">Punts verds</div>
      </div>
    </div>

    ${absentNames.length > 0 ? `
      <div style="margin-bottom:0.75rem; font-size:0.82rem;">
        <strong>Absents (${absentNames.length}):</strong>
        <p style="color:var(--text-secondary); margin-top:0.15rem;">${absentNames.join(', ')}</p>
      </div>
    ` : ''}

    ${studentIncidents.length > 0 ? `
      <div style="font-size:0.82rem;">
        <strong>Registres de la sessió:</strong>
        <ul style="margin-top:0.25rem; padding-left:1.15rem; color:var(--text-secondary); line-height:1.45;">
          ${studentIncidents.join('')}
        </ul>
      </div>
    ` : `<p style="font-size:0.82rem; color:var(--text-secondary);">Cap marca registrada en aquesta sessió.</p>`}
  `;

  openModal('modalFinalizeConfirm');
}

function confirmFinalizeCurrentSession() {
  const tData = getActiveSessionsContainer();
  const sKey = String(state.activeSessionNum);
  const { isFinalized, data: sessionObj } = getCurrentDailySessionObj();

  const sessionDate = sessionObj.date || getTodayISO();
  const normalizedMarks = {};

  if (sessionObj.marks) {
    Object.keys(sessionObj.marks).forEach(stId => {
      const catMap = sessionObj.marks[stId];
      if (!catMap) return;
      Object.keys(catMap).forEach(catId => {
        const arr = catMap[catId];
        if (Array.isArray(arr) && arr.length > 0) {
          if (!normalizedMarks[stId]) normalizedMarks[stId] = {};
          normalizedMarks[stId][catId] = [{
            id: arr[0].id || uid('m'),
            date: sessionDate,
            sessionNum: Number(state.activeSessionNum),
            type: arr[0].type === 'pos' ? 'pos' : 'neg',
            note: arr[0].note || ''
          }];
        }
      });
    });
  }

  tData.sessions[sKey] = {
    sessionNum: Number(state.activeSessionNum),
    date: sessionDate,
    finalizedAt: Date.now(),
    absences: Array.isArray(sessionObj.absences) ? [...sessionObj.absences] : [],
    marks: normalizedMarks
  };

  if (tData.deletedSessions) {
    delete tData.deletedSessions[sKey];
  }
  delete tData.drafts[sKey];

  const savedNum = state.activeSessionNum;

  if (!isFinalized) {
    state.activeSessionNum = getNextAvailableSessionNum(tData);
  }

  state.activeView = 'accum';

  saveStateToLocal();
  closeModal('modalFinalizeConfirm');
  renderApp();
  showToast(`✓ Sessió #${savedNum} guardada a l'Acumulat!`, 'success');
}

function resetCurrentSavedSession() {
  const tData = getActiveSessionsContainer();
  const sKey = String(state.activeSessionNum);
  if (!tData.sessions[sKey]) return;

  if (!confirm(`Vols esborrar la Sessió #${state.activeSessionNum} guardada i deixar-la novament en blanc? (També es descomptarà de l'Acumulat)`)) {
    return;
  }

  delete tData.sessions[sKey];
  delete tData.drafts[sKey];
  if (!tData.deletedSessions) tData.deletedSessions = {};
  tData.deletedSessions[sKey] = Date.now();

  saveStateToLocal();
  renderApp();
  showToast(`✓ Sessió #${state.activeSessionNum} deixada en blanc`, 'success');
}

/* ==========================================================================
   ACCUMULATED VIEW MODALS: Cell Dates + Notes & Student Profile
   ========================================================================== */

function openAccumCellDetailModal(studentId, catId) {
  const group = getActiveGroup();
  if (!group) return;
  const student = group.students.find(s => s.id === studentId);
  const cat = CATEGORIES.find(c => c.id === catId);
  if (!student || !cat) return;

  const tData = getActiveSessionsContainer(group);
  const accumData = computeAccumulatedData(group, tData);
  const stAccum = accumData.students[studentId];
  const marksList = (stAccum && stAccum.categories[catId]) ? stAccum.categories[catId] : [];
  const negCount = marksList.filter(m => m.type !== 'pos').length;
  const posCount = marksList.filter(m => m.type === 'pos').length;

  document.getElementById('cellDetailTitle').textContent = `${student.name} · ${cat.label}`;

  const bodyEl = document.getElementById('cellDetailBody');

  const listHtml = marksList.length > 0
    ? marksList.map((m, i) => {
        const isPos = m.type === 'pos';
        return `
          <div class="rayita-date-item">
            <div class="rayita-item-left">
              <div class="${isPos ? 'green-mark-dot' : 'red-mark-dot'}"></div>
              <div>
                <div style="font-weight:800; font-size:0.86rem; color:var(--text-primary);">
                  #${i + 1} &mdash; ${formatDateCA(m.date)} <span style="font-weight:600; color:var(--text-secondary);">(Sessió ${m.sessionNum} · ${isPos ? 'Positiu' : 'Negatiu'})</span>
                </div>
                ${m.note ? `<div style="font-size:0.78rem; color:${isPos ? '#065f46' : '#92400e'}; background:${isPos ? '#d1fae5' : '#fef3c7'}; padding:0.2rem 0.45rem; border-radius:4px; margin-top:0.2rem; display:inline-block;">✏️ ${escapeHtml(m.note)}</div>` : ''}
              </div>
            </div>
            <button type="button" class="btn btn-danger-ghost btn-sm"
              onclick="deleteMarkFromFinalizedSession('${studentId}', '${catId}', ${m.sessionNum}, '${m.id}')"
              title="Eliminar aquesta marca">
              Eliminar
            </button>
          </div>
        `;
      }).join('')
    : `<p style="font-size:0.84rem; color:var(--text-secondary); text-align:center; padding:0.85rem 0;">
        Cap marca registrada a <strong>${cat.label}</strong> en les sessions finalitzades.
      </p>`;

  bodyEl.innerHTML = `
    <div class="detail-Visual-Tally-Box">
      <div>
        <div style="font-size:0.72rem; font-weight:700; text-transform:uppercase; color:var(--text-secondary);">
          ${cat.groupLabel} &rarr; ${cat.label}
        </div>
        <div style="font-size:1.1rem; font-weight:800; color:var(--text-primary); margin-top:0.1rem;">
          🔴 ${negCount} negatius &nbsp;·&nbsp; 🟢 ${posCount} positius
        </div>
      </div>
    </div>

    <div class="detail-rayitas-list">
      ${listHtml}
    </div>
  `;

  openModal('modalCellDetail');
}

window.deleteMarkFromFinalizedSession = function(studentId, catId, sessionNum) {
  const tData = getActiveSessionsContainer();
  const sess = tData.sessions[String(sessionNum)];
  if (!sess || !sess.marks || !sess.marks[studentId] || !Array.isArray(sess.marks[studentId][catId])) return;

  delete sess.marks[studentId][catId];
  sess.finalizedAt = Date.now();

  saveStateToLocal();
  renderApp();
  openAccumCellDetailModal(studentId, catId);
  showToast('Marca eliminada de l’acumulat');
};

function openAccumFaltesDetailModal(studentId) {
  const group = getActiveGroup();
  if (!group) return;
  const student = group.students.find(s => s.id === studentId);
  if (!student) return;

  const tData = getActiveSessionsContainer(group);
  const accumData = computeAccumulatedData(group, tData);
  const stAccum = accumData.students[studentId];
  const absencesList = (stAccum && stAccum.absences) ? stAccum.absences : [];

  document.getElementById('cellDetailTitle').textContent = `${student.name} · FALTES D'ASSISTÈNCIA`;

  const listHtml = absencesList.length > 0
    ? absencesList.map((a, i) => `
        <div class="rayita-date-item">
          <div class="rayita-item-left">
            <span class="accum-num-badge accum-faltes-badge">#${i + 1}</span>
            <div>
              <div style="font-weight:800; font-size:0.86rem; color:var(--text-primary);">
                Data: ${formatDateCA(a.date)}
              </div>
              <div style="font-size:0.76rem; color:var(--text-secondary);">
                Sessió #${a.sessionNum}
              </div>
            </div>
          </div>
          <button type="button" class="btn btn-outline btn-sm"
            onclick="jumpToSessionFromModal(${a.sessionNum})">
            Obrir Sessió #${a.sessionNum}
          </button>
        </div>
      `).join('')
    : `<p style="font-size:0.84rem; color:var(--text-secondary); text-align:center; padding:0.85rem 0;">
        Cap falta d'assistència registrada.
      </p>`;

  document.getElementById('cellDetailBody').innerHTML = `
    <div class="detail-Visual-Tally-Box">
      <div>
        <div style="font-size:0.72rem; font-weight:700; text-transform:uppercase; color:var(--text-secondary);">
          Control d'Assistència
        </div>
        <div style="font-size:1.2rem; font-weight:800; color:#be123c; margin-top:0.1rem;">
          Total Faltes: ${absencesList.length}
        </div>
      </div>
    </div>
    <div class="detail-rayitas-list">
      ${listHtml}
    </div>
  `;

  openModal('modalCellDetail');
}

window.jumpToSessionFromModal = function(sessionNum) {
  closeModal('modalCellDetail');
  closeModal('modalStudentProfile');
  state.activeSessionNum = Number(sessionNum);
  state.activeView = 'daily';
  saveStateToLocal(true);
  renderApp();
};

function openStudentProfileModal(studentId) {
  const group = getActiveGroup();
  if (!group) return;
  const student = group.students.find(s => s.id === studentId);
  if (!student) return;

  const tData = getActiveSessionsContainer(group);
  const accumData = computeAccumulatedData(group, tData);
  const stAccum = accumData.students[studentId];
  if (!stAccum) return;

  document.getElementById('studentProfileTitle').textContent =
    `Fitxa de l'Alumne: ${student.name} (${group.name})`;

  const catRows = CATEGORIES.map(cat => {
    const marks = stAccum.categories[cat.id] || [];
    if (marks.length === 0) return '';
    const neg = marks.filter(m => m.type !== 'pos').length;
    const pos = marks.filter(m => m.type === 'pos').length;
    const datesBadges = marks.map(m => {
      const isPos = m.type === 'pos';
      return `<div style="display:inline-block; background:${isPos ? '#ecfdf5' : 'var(--bg-subtle)'}; border:1px solid ${isPos ? '#a7f3d0' : 'var(--border-medium)'}; padding:0.2rem 0.5rem; border-radius:6px; font-size:0.75rem; font-weight:600; margin:0.15rem;">
        ${isPos ? '🟢' : '🔴'} ${formatDateCA(m.date)} (S${m.sessionNum})${m.note ? ` · <span style="color:${isPos ? '#047857' : '#b45309'};">✏️ ${escapeHtml(m.note)}</span>` : ''}
      </div>`;
    }).join('');

    return `
      <tr>
        <td style="padding:0.45rem; font-weight:700; font-size:0.8rem;">${cat.label}</td>
        <td style="padding:0.45rem; text-align:center; font-weight:800; white-space:nowrap;">${neg > 0 ? `🔴 ${neg}` : ''}${neg > 0 && pos > 0 ? ' · ' : ''}${pos > 0 ? `🟢 ${pos}` : ''}</td>
        <td style="padding:0.45rem;">${datesBadges}</td>
      </tr>
    `;
  }).filter(Boolean).join('');

  const absencesHtml = stAccum.absences.length > 0
    ? stAccum.absences.map(a =>
        `<span style="display:inline-block; background:#ffe4e6; color:#be123c; padding:0.2rem 0.55rem; border-radius:6px; font-size:0.76rem; font-weight:700; margin:0.15rem;">
          ${formatDateCA(a.date)} (Sessió ${a.sessionNum})
        </span>`
      ).join('')
    : '<span style="color:var(--text-secondary); font-size:0.82rem;">Cap falta d’assistència</span>';

  document.getElementById('studentProfileBody').innerHTML = `
    <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:0.55rem; margin-bottom:0.95rem;">
      <div style="background:#ffe4e6; color:#be123c; padding:0.55rem; border-radius:var(--radius-md); text-align:center;">
        <div style="font-size:1.25rem; font-weight:800;">${stAccum.absences.length}</div>
        <div style="font-size:0.72rem; font-weight:700;">Faltes d'Assistència</div>
      </div>
      <div style="background:#e0f2fe; color:#075985; padding:0.55rem; border-radius:var(--radius-md); text-align:center;">
        <div style="font-size:1.15rem; font-weight:800;">🔴 ${stAccum.benestarNeg} · 🟢 ${stAccum.benestarPos}</div>
        <div style="font-size:0.72rem; font-weight:700;">Benestar Personal</div>
      </div>
      <div style="background:#fef3c7; color:#92400e; padding:0.55rem; border-radius:var(--radius-md); text-align:center;">
        <div style="font-size:1.15rem; font-weight:800;">🔴 ${stAccum.actitudNeg} · 🟢 ${stAccum.actitudPos}</div>
        <div style="font-size:0.72rem; font-weight:700;">Actitud i Participació</div>
      </div>
    </div>

    <div style="margin-bottom:0.95rem;">
      <h4 style="font-size:0.78rem; font-weight:800; text-transform:uppercase; color:var(--text-secondary); margin-bottom:0.35rem;">
        Dates de Faltes d'Assistència:
      </h4>
      <div>${absencesHtml}</div>
    </div>

    <div>
      <h4 style="font-size:0.78rem; font-weight:800; text-transform:uppercase; color:var(--text-secondary); margin-bottom:0.35rem;">
        Desglossament per Conducta:
      </h4>
      ${catRows ? `
        <table style="width:100%; border-collapse:collapse; border:1px solid var(--border-medium); font-size:0.82rem;">
          <thead>
            <tr style="background:var(--bg-subtle); text-align:left;">
              <th style="padding:0.45rem; border:1px solid var(--border-medium);">Conducta</th>
              <th style="padding:0.45rem; border:1px solid var(--border-medium); text-align:center;">Total</th>
              <th style="padding:0.45rem; border:1px solid var(--border-medium);">Dates i Anotacions</th>
            </tr>
          </thead>
          <tbody>${catRows}</tbody>
        </table>
      ` : `<p style="color:var(--text-secondary); font-size:0.82rem; padding:0.65rem; background:var(--bg-subtle); border-radius:var(--radius-md);">
        Aquest alumne no té cap marca registrada.
      </p>`}
    </div>
  `;

  openModal('modalStudentProfile');
}

/* ==========================================================================
   GROUPS & STUDENTS MANAGEMENT MODAL
   ========================================================================== */
function renderGroupsManagementModal() {
  updateAccountStatusUI();

  const select = document.getElementById('manageGroupSelect');
  select.innerHTML = state.groups.map(g =>
    `<option value="${g.id}" ${g.id === state.activeGroupId ? 'selected' : ''}>${escapeHtml(g.name)}</option>`
  ).join('');

  const group = getActiveGroup();
  const countEl = document.getElementById('manageStudentCount');
  const listEl = document.getElementById('manageStudentsList');

  if (!group) {
    countEl.textContent = '0';
    listEl.innerHTML = '';
    return;
  }

  countEl.textContent = String(group.students.length);

  if (group.students.length === 0) {
    listEl.innerHTML = `<div style="padding:0.85rem; text-align:center; color:var(--text-secondary); font-size:0.8rem;">Cap alumne al grup. Afegeix-ne a l'esquerra.</div>`;
    return;
  }

  listEl.innerHTML = group.students.map((st, idx) => `
    <div class="student-manage-item">
      <span><strong>${idx + 1}.</strong> ${escapeHtml(st.name)}</span>
      <div style="display:flex; gap:0.25rem;">
        <button type="button" class="btn btn-outline btn-sm" onclick="renameStudentInActiveGroup('${st.id}')" title="Editar nom">✎</button>
        <button type="button" class="btn btn-danger-ghost btn-sm" onclick="removeStudentFromActiveGroup('${st.id}')" title="Eliminar alumne">&times;</button>
      </div>
    </div>
  `).join('');
}

window.renameStudentInActiveGroup = function(studentId) {
  const group = getActiveGroup();
  if (!group) return;
  const st = group.students.find(s => s.id === studentId);
  if (!st) return;
  const newName = prompt('Editar nom i cognoms de l’alumne/a:', st.name);
  if (newName && newName.trim()) {
    st.name = formatToNameAndSurnames(newName.trim());
    saveStateToLocal();
    renderGroupsManagementModal();
    renderApp();
  }
};

window.removeStudentFromActiveGroup = function(studentId) {
  const group = getActiveGroup();
  if (!group) return;
  const st = group.students.find(s => s.id === studentId);
  if (!st) return;
  if (!confirm(`Segur que vols eliminar l'alumne/a "${st.name}" del grup ${group.name}?`)) return;
  group.students = group.students.filter(s => s.id !== studentId);
  saveStateToLocal();
  renderGroupsManagementModal();
  renderApp();
};

/* ==========================================================================
   VOICE COMMAND ASSISTANT (Audio -> Structured Actions -> Confirm / Undo)
   ========================================================================== */
function setVoiceRecordingBanner(visible, statusTitle = '', liveText = '') {
  const banner = document.getElementById('voiceRecordingBanner');
  const titleEl = document.getElementById('voiceRecStatusTitle');
  const textEl = document.getElementById('voiceRecLiveText');
  const mainBtn = document.getElementById('btnVoiceCommandMain');

  if (banner) banner.style.display = visible ? 'flex' : 'none';
  if (titleEl && statusTitle) titleEl.innerHTML = statusTitle;
  if (textEl && liveText) textEl.textContent = liveText;
  if (mainBtn) mainBtn.classList.toggle('is-recording', visible);
}

function formatRecSeconds(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function cleanupActiveVoiceSession() {
  if (!activeVoiceSession) return;
  if (activeVoiceSession.timerInterval) {
    clearInterval(activeVoiceSession.timerInterval);
  }
  activeVoiceSession = null;
  setVoiceRecordingBanner(false);
}

async function startOrStopVoiceCommand() {
  if (!window.VoiceAssistant) {
    showToast('Motor de veu no disponible.');
    return;
  }
  const group = getActiveGroup();
  if (!group || group.students.length === 0) {
    showToast('Afegeix alumnes al grup abans d’usar les ordres per veu.');
    return;
  }

  // If already recording, send immediately
  if (activeVoiceSession) {
    await sendActiveVoiceCommand();
    return;
  }

  const cfg = window.VoiceAssistant.loadVoiceConfig();
  const activeMode = window.VoiceAssistant.getActiveMode(cfg);
  const autoStop = cfg.autoStopOnSilence !== false;

  // Mode 1 & 2: Gemini AI or Supabase Edge Function (24kbps audio + VAD silence auto-stop + offline queue)
  if ((activeMode === 'gemini' || activeMode === 'edge') && window.VoiceAssistant.isMediaRecorderSupported()) {
    try {
      const recorder = window.VoiceAssistant.createAudioRecorder({
        autoStopOnSilence: autoStop,
        silenceMs: 1450,
        onSpeechState: (isSpeaking, hasHeard) => {
          const prevEl = document.getElementById('voiceRecLiveText');
          if (!prevEl || !activeVoiceSession || activeVoiceSession.kind !== 'recorder') return;
          if (isSpeaking) {
            prevEl.textContent = autoStop ? '🎙️ Escoltant la teva veu... (s’enviarà sol en callar)' : '🎙️ Escoltant la teva veu...';
          } else if (hasHeard && autoStop) {
            prevEl.textContent = 'Silenci detectat · enviant en breu...';
          }
        },
        onSilenceDetected: () => {
          if (activeVoiceSession && activeVoiceSession.kind === 'recorder') {
            sendActiveVoiceCommand();
          }
        }
      });
      await recorder.start();
      const startedAt = Date.now();
      const timerInterval = setInterval(() => {
        const elapsed = Math.floor((Date.now() - startedAt) / 1000);
        const timerEl = document.getElementById('voiceRecTimer');
        if (timerEl) timerEl.textContent = formatRecSeconds(elapsed);
      }, 400);

      activeVoiceSession = { kind: 'recorder', recorder, timerInterval, groupId: group.id, sessionNum: state.activeSessionNum };
      setVoiceRecordingBanner(
        true,
        `⚡ Gravant àudio IA... <span id="voiceRecTimer">0:00</span>`,
        autoStop
          ? 'Parla normalment (valencià/castellà) · s’enviarà automàticament en callar'
          : 'Ex: "Marc es riu de Pau" · "Falten Hugo i Lucía" · "Verd a Sofia"'
      );
      return;
    } catch (err) {
      showToast(`No s’ha pogut obrir el micròfon: ${err.message || err}`);
      return;
    }
  }

  // Mode 3: Improved Free Local Mode (Fast single-utterance Web Speech API + maxAlternatives=3 + Smart Local NLP)
  if (!window.VoiceAssistant.isSpeechRecognitionSupported()) {
    const typed = prompt('Aquest navegador no suporta dictat directe.\nEscriu una ordre (o configura Gemini a ⚙ Assistent de Veu):\nEx: "Marc es riu de Pau"', '');
    if (typed && typed.trim()) {
      await runVoiceTextCommand(typed.trim());
    }
    return;
  }

  try {
    const startedAt = Date.now();
    const timerInterval = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startedAt) / 1000);
      const timerEl = document.getElementById('voiceRecTimer');
      if (timerEl) timerEl.textContent = formatRecSeconds(elapsed);
    }, 400);

    const speech = window.VoiceAssistant.createSpeechSession({
      lang: cfg.language || 'ca-ES',
      continuous: false,
      students: group.students,
      onInterim: (txt) => {
        const prevEl = document.getElementById('voiceRecLiveText');
        if (prevEl && txt) prevEl.textContent = `"${txt}"`;
      },
      onError: (code) => {
        if (code !== 'no-speech' && code !== 'aborted') {
          showToast(`Error reconeixement de veu (${code})`);
        }
        cleanupActiveVoiceSession();
      },
      onFinal: (finalTranscript) => {
        if (!activeVoiceSession || activeVoiceSession.kind !== 'speech' || activeVoiceSession.handled) return;
        activeVoiceSession.handled = true;
        const sessGroup = state.groups.find(g => g.id === activeVoiceSession.groupId) || getActiveGroup();
        cleanupActiveVoiceSession();
        if (finalTranscript && sessGroup) {
          runVoiceTextCommand(finalTranscript, sessGroup);
        } else {
          showToast('No s’ha escoltat cap ordre. Prova una altra vegada.');
        }
      }
    });

    activeVoiceSession = { kind: 'speech', session: speech, timerInterval, groupId: group.id, sessionNum: state.activeSessionNum, handled: false };
    speech.start();
    const langTag = (cfg.language === 'es-ES') ? 'ES' : 'VA/CA';
    setVoiceRecordingBanner(
      true,
      `Escoltant (${langTag} Local)... <span id="voiceRecTimer">0:00</span>`,
      'Parla clar (s’enviarà en acabar la frase) · Consell: activa Gemini IA en ⚙'
    );
  } catch (err) {
    cleanupActiveVoiceSession();
    showToast(`No s’ha pogut iniciar el micròfon: ${err.message || err}`);
  }
}

function cancelActiveVoiceCommand() {
  if (!activeVoiceSession) return;
  activeVoiceSession.handled = true;
  try {
    if (activeVoiceSession.kind === 'recorder') activeVoiceSession.recorder.cancel();
    else if (activeVoiceSession.kind === 'speech') activeVoiceSession.session.abort();
  } catch {}
  cleanupActiveVoiceSession();
  showToast('Ordre de veu cancel·lada');
}

async function sendActiveVoiceCommand() {
  if (!activeVoiceSession) return;
  const session = activeVoiceSession;
  session.handled = true;
  if (session.timerInterval) clearInterval(session.timerInterval);
  activeVoiceSession = null;

  const group = state.groups.find(g => g.id === session.groupId) || getActiveGroup();
  if (!group) {
    setVoiceRecordingBanner(false);
    return;
  }

  if (session.kind === 'speech') {
    setVoiceRecordingBanner(true, 'Tancant frase...', 'Processant ordre...');
    const transcript = await session.session.stopAndFlush(550);
    setVoiceRecordingBanner(false);
    if (!transcript) {
      showToast('No s’ha escoltat cap ordre. Prova una altra vegada.');
      return;
    }
    await runVoiceTextCommand(transcript, group);
    return;
  }

  // Recorded audio clip -> AI Multimodal (with automatic offline queue fallback!)
  setVoiceRecordingBanner(true, 'Analitzant àudio amb IA...', 'Interpretant alumnes, conductes i motius...');
  try {
    const audio = await session.recorder.stop();
    if (!audio || !audio.base64) {
      setVoiceRecordingBanner(false);
      return;
    }

    if (navigator.onLine === false) {
      await window.VoiceAssistant.enqueueOfflineAudio({
        id: uid('aud'),
        base64: audio.base64,
        mimeType: audio.mimeType,
        groupId: group.id,
        groupName: group.name,
        sessionNum: session.sessionNum,
        createdAt: Date.now()
      });
      setVoiceRecordingBanner(false);
      await refreshVoiceOfflineQueueBadge();
      showToast('Sense cobertura: àudio guardat a la cua per processar en tornar internet!', 'info');
      return;
    }

    try {
      const result = await window.VoiceAssistant.processAudioPayload({
        supabaseClient,
        mode: 'command',
        audioBase64: audio.base64,
        mimeType: audio.mimeType,
        students: group.students,
        categories: CATEGORIES
      });
      setVoiceRecordingBanner(false);
      handleVoiceCommandParsed(result, group);
    } catch (netErr) {
      const msg = String(netErr && netErr.message ? netErr.message : netErr);
      if (/fetch|network|offline|timeout/i.test(msg)) {
        await window.VoiceAssistant.enqueueOfflineAudio({
          id: uid('aud'),
          base64: audio.base64,
          mimeType: audio.mimeType,
          groupId: group.id,
          groupName: group.name,
          sessionNum: session.sessionNum,
          createdAt: Date.now()
        });
        setVoiceRecordingBanner(false);
        await refreshVoiceOfflineQueueBadge();
        showToast('Error de connexió: àudio guardat a la cua offline!', 'info');
      } else {
        setVoiceRecordingBanner(false);
        showToast(`Error IA: ${msg}`);
      }
    }
  } catch (err) {
    setVoiceRecordingBanner(false);
    showToast(err.message || 'No s’ha pogut gravar l’àudio.');
  }
}

async function runVoiceTextCommand(text, group = getActiveGroup()) {
  if (!group || !window.VoiceAssistant) return;
  const cfg = window.VoiceAssistant.loadVoiceConfig();
  const mode = window.VoiceAssistant.getActiveMode(cfg);

  try {
    let result;
    if ((mode === 'gemini' || mode === 'edge') && navigator.onLine !== false) {
      showToast('Interpretant ordre amb IA...');
      result = await window.VoiceAssistant.processAudioPayload({
        supabaseClient,
        mode: 'command',
        textInput: text,
        students: group.students,
        categories: CATEGORIES
      });
    } else {
      result = window.VoiceAssistant.parseLocalVoiceCommand(text, group.students, CATEGORIES, []);
    }
    handleVoiceCommandParsed(result, group);
  } catch (err) {
    const fallback = window.VoiceAssistant.parseLocalVoiceCommand(text, group.students, CATEGORIES, []);
    handleVoiceCommandParsed(fallback, group);
  }
}

function handleVoiceCommandParsed(result, group = getActiveGroup()) {
  const transcript = (result && result.transcript) ? String(result.transcript).trim() : '';
  const actions = (result && Array.isArray(result.actions)) ? result.actions : [];
  const engine = (result && result._engine) ? result._engine : 'local';

  if (actions.length === 0) {
    showToast(transcript ? `Escolta: "${transcript}" — Cap acció detectada.` : 'No s’ha detectat cap acció.');
    return;
  }

  const normalizedActions = actions.map(a => ({
    action: (a.action === 'absence' || a.action === 'unmark') ? a.action : 'mark',
    studentId: a.studentId || '',
    spokenName: a.spokenName || '',
    ambiguousIds: Array.isArray(a.ambiguousIds) ? a.ambiguousIds : [],
    catId: CATEGORIES.some(c => c.id === a.catId) ? a.catId : 'normes',
    markType: a.markType === 'pos' ? 'pos' : 'neg',
    absent: a.absent !== false,
    note: a.note || '',
    confidence: (a.confidence === 'high' || a.confidence === 'medium' || a.confidence === 'low') ? a.confidence : 'medium'
  }));

  pendingVoiceTranscript = transcript;
  pendingVoiceEngine = engine;
  pendingVoiceActions = normalizedActions;

  const cfg = window.VoiceAssistant.loadVoiceConfig();
  const allHighConfidence = normalizedActions.every(a =>
    a.studentId &&
    group.students.some(s => s.id === a.studentId) &&
    (!Array.isArray(a.ambiguousIds) || a.ambiguousIds.length <= 1) &&
    a.confidence === 'high'
  );

  // Auto-apply mode (OFF by default so user verifies comfortably; when enabled, ONLY skips modal on 100% high confidence)
  if (cfg.autoApply && allHighConfidence) {
    applyVoiceActionsList(normalizedActions, group, true);
    return;
  }

  openVoiceReviewModal(group);
}

function openVoiceReviewModal(group = getActiveGroup()) {
  const txtEl = document.getElementById('voiceReviewTranscriptText');
  if (txtEl) txtEl.textContent = pendingVoiceTranscript || '(Ordre detectada)';
  const badgeEl = document.getElementById('voiceReviewEngineBadge');
  if (badgeEl) {
    const isAI = pendingVoiceEngine === 'gemini' || pendingVoiceEngine === 'edge';
    badgeEl.textContent = isAI ? '⚡ Gemini IA' : 'Mode Local';
    badgeEl.className = `voice-engine-pill ${isAI ? 'ai' : 'local'}`;
  }
  renderVoiceReviewActions(group);
  openModal('modalVoiceReview');
}

function renderVoiceReviewActions(group = getActiveGroup()) {
  const container = document.getElementById('voiceReviewActionsList');
  const applyBtn = document.getElementById('btnApplyVoiceActions');
  if (!container || !group) return;

  if (pendingVoiceActions.length === 0) {
    container.innerHTML = `<p style="font-size:0.82rem; color:var(--text-secondary); text-align:center; padding:0.75rem;">Cap acció pendent.</p>`;
    if (applyBtn) applyBtn.disabled = true;
    return;
  }
  if (applyBtn) {
    applyBtn.disabled = false;
    applyBtn.textContent = `✓ Aplicar ${pendingVoiceActions.length === 1 ? '1 acció' : `${pendingVoiceActions.length} accions`}`;
  }

  container.innerHTML = pendingVoiceActions.map((act, idx) => {
    const isAmbiguous = Array.isArray(act.ambiguousIds) && act.ambiguousIds.length > 1;
    const isMissingStudent = !act.studentId || !group.students.some(s => s.id === act.studentId);
    const hasWarn = isAmbiguous || isMissingStudent;

    const confLabel = hasWarn || act.confidence === 'low'
      ? { text: 'Revisar', cls: 'low' }
      : (act.confidence === 'high' ? { text: 'Alta confiança', cls: 'high' } : { text: 'Verificar columna', cls: 'medium' });

    const studentOptions = [
      `<option value="">— Selecciona alumne/a —</option>`,
      ...group.students.map(st => {
        const star = isAmbiguous && act.ambiguousIds.includes(st.id) ? '★ ' : '';
        return `<option value="${st.id}" ${st.id === act.studentId ? 'selected' : ''}>${star}${escapeHtml(st.name)}</option>`;
      })
    ].join('');

    const actionTypeOptions = `
      <option value="mark_neg" ${act.action === 'mark' && act.markType !== 'pos' ? 'selected' : ''}>🔴 Punt roig (negatiu)</option>
      <option value="mark_pos" ${act.action === 'mark' && act.markType === 'pos' ? 'selected' : ''}>🟢 Punt verd (positiu)</option>
      <option value="absence_true" ${act.action === 'absence' && act.absent !== false ? 'selected' : ''}>⬜ Marcar absent</option>
      <option value="absence_false" ${act.action === 'absence' && act.absent === false ? 'selected' : ''}>✓ Marcar present</option>
      <option value="unmark" ${act.action === 'unmark' ? 'selected' : ''}>✕ Desmarcar conducta</option>
    `;

    // 1-tap category chip bar so changing a column takes a single tap on mobile!
    const catPillsHtml = (act.action === 'mark' || act.action === 'unmark')
      ? `
        <div>
          <label style="font-size:0.7rem; font-weight:700; color:var(--text-secondary); display:block; margin-bottom:0.25rem;">Columna (toca per canviar ràpid):</label>
          <div class="voice-cat-chips">
            ${CATEGORIES.map(c => `
              <button type="button"
                class="voice-cat-chip ${c.group} ${c.id === act.catId ? 'active' : ''}"
                data-va-idx="${idx}"
                data-va-pick-cat="${c.id}">
                ${c.label}
              </button>
            `).join('')}
          </div>
        </div>
      `
      : '';

    return `
      <div class="voice-action-card ${hasWarn ? 'has-warning' : ''}">
        <div class="voice-action-card-header">
          <div style="display:flex; align-items:center; gap:0.4rem;">
            <span style="font-size:0.72rem; font-weight:800; color:var(--text-secondary);">Acció #${idx + 1}</span>
            <span class="voice-conf-tag ${confLabel.cls}">${confLabel.text}</span>
          </div>
          <button type="button" class="btn btn-danger-ghost btn-sm" data-va-remove="${idx}" title="Eliminar acció">&times;</button>
        </div>
        ${isAmbiguous ? `<div class="voice-action-warning">⚠️ Hi ha més d'un alumne amb aquest nom (marcats amb ★). Confirma quin és:</div>` : ''}
        ${isMissingStudent ? `<div class="voice-action-warning">⚠️ No s'ha identificat l'alumne "${escapeHtml(act.spokenName || '?')}". Selecciona'l manualment:</div>` : ''}

        <div class="voice-action-grid">
          <div>
            <label style="font-size:0.7rem; font-weight:700; color:var(--text-secondary);">Alumne/a:</label>
            <select class="form-select" style="padding:0.32rem 0.5rem; font-size:0.78rem;" data-va-idx="${idx}" data-va-field="studentId">${studentOptions}</select>
          </div>
          <div>
            <label style="font-size:0.7rem; font-weight:700; color:var(--text-secondary);">Acció:</label>
            <select class="form-select" style="padding:0.32rem 0.5rem; font-size:0.78rem;" data-va-idx="${idx}" data-va-field="actionCombo">${actionTypeOptions}</select>
          </div>
        </div>

        ${catPillsHtml}

        ${act.action === 'mark' ? `
          <div>
            <label style="font-size:0.7rem; font-weight:700; color:var(--text-secondary);">Motiu / Observació:</label>
            <input type="text" class="form-input" style="padding:0.32rem 0.5rem; font-size:0.78rem;" value="${escapeHtml(act.note || '')}" data-va-idx="${idx}" data-va-field="note" placeholder="Motiu..." />
          </div>
        ` : ''}
      </div>
    `;
  }).join('');
}

function applyVoiceActionsList(actions, group = getActiveGroup(), withUndoToast = false) {
  if (!group || !Array.isArray(actions) || actions.length === 0) return;

  voiceUndoSnapshot = JSON.stringify(state);
  lastAppliedVoiceBatch = {
    transcript: pendingVoiceTranscript,
    engine: pendingVoiceEngine,
    actions: JSON.parse(JSON.stringify(actions)),
    groupId: group.id
  };

  const { data: sessionObj } = getCurrentDailySessionObj();
  if (!Array.isArray(sessionObj.absences)) sessionObj.absences = [];
  if (!sessionObj.marks) sessionObj.marks = {};
  const detectedDate = sessionObj.date || getTodayISO();

  let appliedCount = 0;
  let lastSummary = '';
  const touchedKeys = [];

  actions.forEach(act => {
    const stObj = group.students.find(s => s.id === act.studentId);
    if (!act.studentId || !stObj) return;
    const firstName = String(stObj.name || '').split(/\s+/)[0] || stObj.name;

    if (act.action === 'absence') {
      const idx = sessionObj.absences.indexOf(act.studentId);
      if (act.absent !== false && idx === -1) {
        sessionObj.absences.push(act.studentId);
        appliedCount += 1;
        lastSummary = `⬜ ${firstName} · Absent`;
      } else if (act.absent === false && idx !== -1) {
        sessionObj.absences.splice(idx, 1);
        appliedCount += 1;
        lastSummary = `✓ ${firstName} · Present`;
      }
      return;
    }

    if (act.action === 'unmark') {
      if (sessionObj.marks[act.studentId] && sessionObj.marks[act.studentId][act.catId]) {
        delete sessionObj.marks[act.studentId][act.catId];
        appliedCount += 1;
        const catObj = CATEGORIES.find(c => c.id === act.catId);
        lastSummary = `✕ ${firstName} · ${catObj ? catObj.label : act.catId}`;
      }
      return;
    }

    const catObj = CATEGORIES.find(c => c.id === act.catId) || CATEGORIES.find(c => c.id === 'normes');
    const catId = catObj.id;
    const absIdx = sessionObj.absences.indexOf(act.studentId);
    if (absIdx !== -1) sessionObj.absences.splice(absIdx, 1);

    if (!sessionObj.marks[act.studentId]) sessionObj.marks[act.studentId] = {};
    const markType = act.markType === 'pos' ? 'pos' : 'neg';
    const noteStr = (act.note || '').trim();
    sessionObj.marks[act.studentId][catId] = [{
      id: uid('m'),
      date: detectedDate,
      sessionNum: state.activeSessionNum,
      type: markType,
      note: noteStr,
      createdAt: Date.now()
    }];
    touchedKeys.push(`${act.studentId}::${catId}`);
    appliedCount += 1;
    const shortNote = noteStr.length > 32 ? noteStr.slice(0, 32) + '…' : noteStr;
    lastSummary = `${markType === 'pos' ? '🟢' : '🔴'} ${firstName} · ${catObj.label}${shortNote ? ` ("${shortNote}")` : ''}`;
  });

  if (appliedCount === 0) {
    showToast('Selecciona almenys un alumne vàlid per aplicar.');
    return;
  }

  // Flash updated cells visibly on the sheet for 2.2 seconds
  touchedKeys.forEach(k => recentlyHighlightedCells.add(k));
  if (touchedKeys.length > 0) {
    setTimeout(() => {
      touchedKeys.forEach(k => recentlyHighlightedCells.delete(k));
      renderApp();
    }, 2200);
  }

  saveStateToLocal();
  closeModal('modalVoiceReview');
  renderApp();

  const msg = (appliedCount === 1 && lastSummary)
    ? lastSummary
    : `✓ ${appliedCount} ordres aplicades per veu!`;
  showToast(msg, 'success', undoLastVoiceBatch, editLastVoiceBatch);
}

function undoLastVoiceBatch() {
  if (!voiceUndoSnapshot) return;
  try {
    state = JSON.parse(voiceUndoSnapshot);
    voiceUndoSnapshot = null;
    saveStateToLocal();
    renderApp();
    showToast('↺ Última ordre de veu desfeta.');
  } catch {}
}

function editLastVoiceBatch() {
  if (!lastAppliedVoiceBatch || !voiceUndoSnapshot) return;
  try {
    state = JSON.parse(voiceUndoSnapshot);
    voiceUndoSnapshot = null;
    saveStateToLocal();
    renderApp();
    pendingVoiceTranscript = lastAppliedVoiceBatch.transcript || '';
    pendingVoiceEngine = lastAppliedVoiceBatch.engine || 'local';
    pendingVoiceActions = JSON.parse(JSON.stringify(lastAppliedVoiceBatch.actions || []));
    const grp = state.groups.find(g => g.id === lastAppliedVoiceBatch.groupId) || getActiveGroup();
    openVoiceReviewModal(grp);
  } catch {}
}

async function refreshVoiceOfflineQueueBadge() {
  const btn = document.getElementById('btnVoiceOfflineQueue');
  const cnt = document.getElementById('voiceQueueCount');
  if (!btn || !cnt || !window.VoiceAssistant) return;
  const items = await window.VoiceAssistant.getOfflineAudioQueue();
  if (items.length > 0) {
    btn.style.display = 'inline-flex';
    cnt.textContent = String(items.length);
  } else {
    btn.style.display = 'none';
  }
}

async function processOfflineVoiceQueue() {
  if (!window.VoiceAssistant || navigator.onLine === false) {
    showToast('Encara no hi ha connexió per processar els àudios pendents.');
    return;
  }
  const items = await window.VoiceAssistant.getOfflineAudioQueue();
  if (items.length === 0) return;

  const first = items[0];
  const group = state.groups.find(g => g.id === first.groupId) || getActiveGroup();
  if (!group) {
    await window.VoiceAssistant.removeOfflineAudio(first.id);
    await refreshVoiceOfflineQueueBadge();
    return;
  }

  state.activeGroupId = group.id;
  state.activeSessionNum = Number(first.sessionNum || state.activeSessionNum);
  isCoursesHomeOpen = false;
  renderApp();

  showToast(`Processant àudio pendent de ${group.name}...`);
  try {
    const res = await window.VoiceAssistant.processAudioPayload({
      supabaseClient,
      mode: 'command',
      audioBase64: first.base64,
      mimeType: first.mimeType,
      students: group.students,
      categories: CATEGORIES
    });
    await window.VoiceAssistant.removeOfflineAudio(first.id);
    await refreshVoiceOfflineQueueBadge();
    handleVoiceCommandParsed(res, group);
  } catch (err) {
    showToast(`No s’ha pogut processar l’àudio pendent: ${err.message || err}`);
  }
}

/* ==========================================================================
   SETTINGS TABS (Groups · Voice AI · Backup)
   ========================================================================== */
window.openSettingsTab = function(tabName = 'groups') {
  renderGroupsManagementModal();
  renderVoiceSettingsForm();

  document.querySelectorAll('[data-settings-tab]').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-settings-tab') === tabName);
  });
  const panels = {
    groups: 'settingsPanelGroups',
    voice: 'settingsPanelVoice',
    backup: 'settingsPanelBackup'
  };
  Object.keys(panels).forEach(k => {
    const el = document.getElementById(panels[k]);
    if (el) el.style.display = (k === tabName) ? 'block' : 'none';
  });

  openModal('modalGroups');
};

function updateVoiceModeIndicator() {
  if (!window.VoiceAssistant) return;
  const cfg = window.VoiceAssistant.loadVoiceConfig();
  const mode = window.VoiceAssistant.getActiveMode(cfg);
  const isAI = mode === 'gemini' || mode === 'edge';

  const chip = document.getElementById('voiceModeChip');
  if (chip) {
    chip.textContent = isAI ? '⚡ IA' : 'Local';
    chip.className = `voice-mode-chip ${isAI ? 'ai' : 'local'}`;
  }

  const banner = document.getElementById('voiceEngineStatusBanner');
  if (banner) {
    if (mode === 'gemini') {
      banner.className = 'voice-engine-banner ai';
      banner.innerHTML = `<strong>⚡ Gemini IA actiu (${escapeHtml(cfg.geminiModel || 'gemini-3.5-flash-lite')})</strong> · Escolta directament l'àudio en valencià/castellà, reconeix els noms del teu grup i dedueix la columna en ~1-1,5s.`;
    } else if (mode === 'edge') {
      banner.className = 'voice-engine-banner ai';
      banner.innerHTML = `<strong>⚡ Supabase Edge Function activa (Gemini IA)</strong> · Processament multimodal al núvol amb el teu compte.`;
    } else {
      banner.className = 'voice-engine-banner local';
      banner.innerHTML = `<strong>ℹ️ Estàs en Mode Local (navegador)</strong> · Per a màxima precisió amb noms d'alumnes, valencià/castellà mesclat i columna exacta, enganxa baix la teva clau gratuïta de <a href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer">Google AI Studio</a>.`;
    }
  }
}

function renderVoiceSettingsForm() {
  if (!window.VoiceAssistant) return;
  const cfg = window.VoiceAssistant.loadVoiceConfig();
  const provEl = document.getElementById('voiceProviderSelect');
  const keyEl = document.getElementById('voiceGeminiKeyInput');
  const modelEl = document.getElementById('voiceGeminiModelSelect');
  const langEl = document.getElementById('voiceLangSelect');
  const autoStopEl = document.getElementById('voiceAutoStopChk');
  const autoEl = document.getElementById('voiceAutoApplyChk');
  const testRes = document.getElementById('voiceKeyTestResult');

  if (provEl) provEl.value = cfg.provider || 'auto';
  if (keyEl) keyEl.value = cfg.geminiApiKey || '';
  if (modelEl) {
    const wanted = cfg.geminiModel || 'gemini-3.5-flash-lite';
    if (!Array.from(modelEl.options).some(o => o.value === wanted)) {
      const opt = document.createElement('option');
      opt.value = wanted;
      opt.textContent = `${wanted} (detectat automàticament)`;
      modelEl.appendChild(opt);
    }
    modelEl.value = wanted;
  }
  if (langEl) langEl.value = cfg.language || 'ca-ES';
  if (autoStopEl) autoStopEl.checked = cfg.autoStopOnSilence !== false;
  if (autoEl) autoEl.checked = Boolean(cfg.autoApply);
  if (testRes) { testRes.style.display = 'none'; testRes.textContent = ''; }
  updateVoiceModeIndicator();
}

function saveVoiceSettingsForm() {
  if (!window.VoiceAssistant) return;
  const provider = document.getElementById('voiceProviderSelect').value;
  const geminiApiKey = document.getElementById('voiceGeminiKeyInput').value.trim();
  const geminiModel = document.getElementById('voiceGeminiModelSelect').value;
  const language = document.getElementById('voiceLangSelect').value;
  const autoStopOnSilence = document.getElementById('voiceAutoStopChk').checked;
  const autoApply = document.getElementById('voiceAutoApplyChk').checked;

  window.VoiceAssistant.saveVoiceConfig({
    provider,
    edgeEnabled: provider === 'edge',
    geminiApiKey,
    geminiModel,
    language,
    autoStopOnSilence,
    autoApply
  });
  updateVoiceModeIndicator();
  showToast('✓ Configuració de veu guardada!', 'success');
}

async function handleTestGeminiKeyClick() {
  if (!window.VoiceAssistant) return;
  const keyInput = document.getElementById('voiceGeminiKeyInput');
  const modelSelect = document.getElementById('voiceGeminiModelSelect');
  const resEl = document.getElementById('voiceKeyTestResult');
  const btn = document.getElementById('btnTestGeminiKey');
  const key = (keyInput ? keyInput.value : '').trim();
  const model = (modelSelect ? modelSelect.value : 'gemini-3.5-flash-lite');

  if (!key) {
    if (resEl) {
      resEl.style.display = 'block';
      resEl.className = 'voice-key-test-result error';
      resEl.textContent = 'Enganxa primer la clau API (comença per AIzaSy...)';
    }
    return;
  }

  if (btn) { btn.disabled = true; btn.textContent = 'Provant...'; }
  if (resEl) {
    resEl.style.display = 'block';
    resEl.className = 'voice-key-test-result';
    resEl.textContent = 'Connectant amb Gemini...';
  }

  try {
    const info = await window.VoiceAssistant.testGeminiConnection(key, model);
    // Sync dropdown to the exact working model before auto-saving!
    if (modelSelect && info.model) {
      if (!Array.from(modelSelect.options).some(o => o.value === info.model)) {
        const opt = document.createElement('option');
        opt.value = info.model;
        opt.textContent = `${info.model} (detectat automàticament)`;
        modelSelect.appendChild(opt);
      }
      modelSelect.value = info.model;
    }
    // Auto-save valid key + working model immediately so user doesn't forget!
    saveVoiceSettingsForm();
    if (resEl) {
      resEl.className = 'voice-key-test-result ok';
      resEl.textContent = `✓ Connexió correcta amb ${info.model} (${info.ms} ms) · Clau guardada!`;
    }
  } catch (err) {
    if (resEl) {
      resEl.className = 'voice-key-test-result error';
      resEl.textContent = `✕ Error: ${err.message || err}`;
    }
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Provar clau'; }
  }
}

function exportBackupJson() {
  try {
    const payload = JSON.stringify(state, null, 2);
    const blob = new Blob([payload], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `REGISTREF_copia_${getTodayISO()}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('✓ Còpia de seguretat descarregada!', 'success');
  } catch (err) {
    showToast(`Error exportant còpia: ${err.message || err}`);
  }
}

function importBackupJsonFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result || '{}'));
      if (!parsed || !Array.isArray(parsed.groups)) {
        alert('Aquest fitxer no és una còpia vàlida de REGISTRE EF.');
        return;
      }
      if (!confirm(`Vols fusionar i restaurar ${parsed.groups.length} grup(s) des d'aquesta còpia? (Els registres existents no s'esborraran)`)) {
        return;
      }
      state = mergeStates(state, parsed);
      saveStateToLocal();
      renderGroupsManagementModal();
      renderApp();
      showToast('✓ Còpia restaurada i fusionada amb seguretat!', 'success');
    } catch (err) {
      alert('No s’ha pogut llegir el fitxer JSON.');
    }
  };
  reader.readAsText(file);
}

/* ==========================================================================
   MODAL & TOAST HELPERS
   ========================================================================== */
function openModal(modalId) {
  const el = document.getElementById(modalId);
  if (el) {
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
  }
}

function closeModal(modalId) {
  if (modalId === 'modalCellNote') {
    stopActiveCellNoteDictation();
  }
  const el = document.getElementById(modalId);
  if (el) {
    el.classList.remove('open');
    el.setAttribute('aria-hidden', 'true');
  }
}

function showToast(message, type = 'info', undoCallback = null, editCallback = null) {
  const container = document.getElementById('toastContainer');
  const toast = document.createElement('div');
  toast.className = `toast-msg ${type}`;

  const span = document.createElement('span');
  span.textContent = message;
  toast.appendChild(span);

  if (typeof editCallback === 'function') {
    const editBtn = document.createElement('button');
    editBtn.type = 'button';
    editBtn.className = 'toast-undo-btn';
    editBtn.textContent = '✎ Editar';
    editBtn.addEventListener('click', () => {
      editCallback();
      toast.remove();
    });
    toast.appendChild(editBtn);
  }

  if (typeof undoCallback === 'function') {
    const undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'toast-undo-btn';
    undoBtn.textContent = '↺ Desfer';
    undoBtn.addEventListener('click', () => {
      undoCallback();
      toast.remove();
    });
    toast.appendChild(undoBtn);
  }

  container.appendChild(toast);
  setTimeout(() => {
    toast.remove();
  }, (undoCallback || editCallback) ? 6500 : 3200);
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/* ==========================================================================
   EVENT LISTENERS INITIALIZATION
   ========================================================================== */
function initEventListeners() {
  // ---- COURSES HOME SCREEN ----
  document.getElementById('coursesGrid').addEventListener('click', (e) => {
    const addCard = e.target.closest('#btnHomeAddGroupCard');
    if (addCard) {
      openSettingsTab('groups');
      return;
    }
    const courseCard = e.target.closest('[data-open-course-id]');
    if (!courseCard) return;
    const grpId = courseCard.getAttribute('data-open-course-id');
    state.activeGroupId = grpId;
    const tData = getActiveSessionsContainer();
    state.activeSessionNum = getNextAvailableSessionNum(tData);
    state.activeView = 'daily';
    isCoursesHomeOpen = false;
    saveStateToLocal(true);
    renderApp();
  });

  document.getElementById('btnHomeOpenSettings').addEventListener('click', () => {
    openSettingsTab('groups');
  });

  document.getElementById('btnHomeQuickSync').addEventListener('click', () => {
    if (!currentUser) {
      openAuthModal('signin');
    } else {
      syncWithSupabaseAccount(false);
    }
  });

  document.getElementById('btnBackToCourses').addEventListener('click', () => {
    isCoursesHomeOpen = true;
    renderApp();
  });

  // ---- WORKSPACE HEADER & NAVIGATION ----
  document.getElementById('groupSelect').addEventListener('change', (e) => {
    state.activeGroupId = e.target.value;
    const tData = getActiveSessionsContainer();
    state.activeSessionNum = getNextAvailableSessionNum(tData);
    saveStateToLocal(true);
    renderApp();
  });

  document.getElementById('btnOpenGroupsModal').addEventListener('click', () => {
    openSettingsTab('groups');
  });

  document.getElementById('sheetTitleTapArea').addEventListener('click', () => {
    if (state.activeView !== 'daily') {
      state.activeView = 'daily';
      saveStateToLocal(true);
      renderApp();
    }
  });

  document.getElementById('btnToggleViewMode').addEventListener('click', () => {
    state.activeView = state.activeView === 'accum' ? 'daily' : 'accum';
    saveStateToLocal(true);
    renderApp();
  });

  // 1..35 Session Strip Click
  document.getElementById('sessionsStripContainer').addEventListener('click', (e) => {
    const cell = e.target.closest('[data-session-num]');
    if (!cell) return;
    const num = Number(cell.getAttribute('data-session-num'));
    state.activeSessionNum = num;
    state.activeView = 'daily';
    saveStateToLocal(true);
    renderApp();
  });

  // ---- DAILY & ACCUMULATED FOOTER ACTIONS ----
  document.getElementById('btnFinalizeSessionEnd').addEventListener('click', openFinalizeSessionModal);
  document.getElementById('btnConfirmFinalizeSession').addEventListener('click', confirmFinalizeCurrentSession);
  document.getElementById('btnResetSavedSession').addEventListener('click', resetCurrentSavedSession);

  document.getElementById('btnExportPDFEnd').addEventListener('click', () => {
    window.print();
  });

  // ---- VOICE COMMAND CONTROLS ----
  document.getElementById('btnVoiceCommandMain').addEventListener('click', startOrStopVoiceCommand);
  document.getElementById('btnVoiceRecCancel').addEventListener('click', cancelActiveVoiceCommand);
  document.getElementById('btnVoiceRecSend').addEventListener('click', sendActiveVoiceCommand);
  document.getElementById('btnVoiceOfflineQueue').addEventListener('click', processOfflineVoiceQueue);

  // Voice Review Modal edits & apply
  document.getElementById('voiceReviewActionsList').addEventListener('input', (e) => {
    const el = e.target.closest('[data-va-idx][data-va-field]');
    if (!el) return;
    const idx = Number(el.getAttribute('data-va-idx'));
    const field = el.getAttribute('data-va-field');
    if (!pendingVoiceActions[idx]) return;
    if (field === 'note') pendingVoiceActions[idx].note = el.value;
  });

  document.getElementById('voiceReviewActionsList').addEventListener('change', (e) => {
    const el = e.target.closest('[data-va-idx][data-va-field]');
    if (!el) return;
    const idx = Number(el.getAttribute('data-va-idx'));
    const field = el.getAttribute('data-va-field');
    const act = pendingVoiceActions[idx];
    if (!act) return;

    if (field === 'studentId') {
      act.studentId = el.value;
      act.ambiguousIds = [];
      renderVoiceReviewActions(getActiveGroup());
    } else if (field === 'actionCombo') {
      const val = el.value;
      if (val === 'mark_neg') { act.action = 'mark'; act.markType = 'neg'; }
      else if (val === 'mark_pos') { act.action = 'mark'; act.markType = 'pos'; }
      else if (val === 'absence_true') { act.action = 'absence'; act.absent = true; }
      else if (val === 'absence_false') { act.action = 'absence'; act.absent = false; }
      else if (val === 'unmark') { act.action = 'unmark'; }
      renderVoiceReviewActions(getActiveGroup());
    } else if (field === 'catId') {
      act.catId = el.value;
    }
  });

  document.getElementById('voiceReviewActionsList').addEventListener('click', (e) => {
    const pickCatBtn = e.target.closest('[data-va-pick-cat][data-va-idx]');
    if (pickCatBtn) {
      const idx = Number(pickCatBtn.getAttribute('data-va-idx'));
      const newCat = pickCatBtn.getAttribute('data-va-pick-cat');
      if (pendingVoiceActions[idx] && newCat) {
        pendingVoiceActions[idx].catId = newCat;
        renderVoiceReviewActions(getActiveGroup());
      }
      return;
    }
    const rmBtn = e.target.closest('[data-va-remove]');
    if (!rmBtn) return;
    const idx = Number(rmBtn.getAttribute('data-va-remove'));
    pendingVoiceActions.splice(idx, 1);
    renderVoiceReviewActions(getActiveGroup());
  });

  document.getElementById('btnApplyVoiceActions').addEventListener('click', () => {
    applyVoiceActionsList(pendingVoiceActions, getActiveGroup(), true);
  });

  // ---- NOTE MODAL ACTIONS (Red/Green toggle + Audio Dictation + Save) ----
  document.getElementById('btnNoteTypeNeg').addEventListener('click', () => {
    if (!activeCellNoteContext) return;
    activeCellNoteContext.markType = 'neg';
    updateNoteModalMarkTypeUI('neg');
  });
  document.getElementById('btnNoteTypePos').addEventListener('click', () => {
    if (!activeCellNoteContext) return;
    activeCellNoteContext.markType = 'pos';
    updateNoteModalMarkTypeUI('pos');
  });
  document.getElementById('btnDictateCellNote').addEventListener('click', toggleCellNoteDictation);
  document.getElementById('btnSaveCellNote').addEventListener('click', saveActiveCellNote);
  document.getElementById('btnRemoveMarkFromNoteModal').addEventListener('click', removeMarkFromActiveNoteModal);
  document.getElementById('cellNoteTextarea').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      saveActiveCellNote();
    }
  });

  // ---- SETTINGS TABS, VOICE CONFIG & BACKUP ----
  document.querySelectorAll('[data-settings-tab]').forEach(btn => {
    btn.addEventListener('click', () => {
      openSettingsTab(btn.getAttribute('data-settings-tab'));
    });
  });

  document.getElementById('btnSaveVoiceSettings').addEventListener('click', saveVoiceSettingsForm);
  document.getElementById('btnTestGeminiKey').addEventListener('click', handleTestGeminiKeyClick);
  document.getElementById('btnTestVoiceCommand').addEventListener('click', async () => {
    const input = document.getElementById('voiceTestTextInput');
    const txt = (input.value || '').trim();
    if (!txt) {
      showToast('Escriu una frase de prova (ex: Marc es riu de Pau).');
      return;
    }
    const group = getActiveGroup();
    if (!group || group.students.length === 0) {
      showToast('Crea un grup amb alumnes abans de provar.');
      return;
    }
    closeModal('modalGroups');
    isCoursesHomeOpen = false;
    state.activeView = 'daily';
    renderApp();
    await runVoiceTextCommand(txt, group);
  });

  document.getElementById('btnExportBackupJson').addEventListener('click', exportBackupJson);
  document.getElementById('inputImportBackupJson').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (file) importBackupJsonFile(file);
    e.target.value = '';
  });

  // ---- AUTH MODAL ----
  document.getElementById('btnSwitchAuthMode').addEventListener('click', () => {
    authMode = authMode === 'signin' ? 'signup' : 'signin';
    renderAuthModalState();
  });

  document.getElementById('btnSwitchResetMode').addEventListener('click', () => {
    authMode = 'reset';
    renderAuthModalState();
  });

  document.getElementById('authForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!supabaseClient) {
      renderAuthModalState({ type: 'error', text: 'El client de Supabase no està disponible. Revisa la connexió.' });
      return;
    }

    const email = document.getElementById('authEmailInput').value.trim();
    const password = document.getElementById('authPasswordInput').value;
    const submitBtn = document.getElementById('btnAuthSubmit');

    submitBtn.disabled = true;
    submitBtn.textContent = 'Processant...';
    renderAuthModalState(null);

    try {
      if (authMode === 'signin') {
        const { data, error } = await supabaseClient.auth.signInWithPassword({ email, password });
        if (error) throw error;
        currentUser = data.user || (data.session && data.session.user) || null;
        closeModal('modalAuth');
        updateAccountStatusUI();
        showToast(`✓ Sessió iniciada (${email})`, 'success');
        await syncWithSupabaseAccount(false);
      } else if (authMode === 'signup') {
        const redirectTo = resolveRedirectUrl();
        const { data, error } = await supabaseClient.auth.signUp({
          email,
          password,
          options: { emailRedirectTo: redirectTo }
        });
        if (error) throw error;
        if (data.session) {
          currentUser = data.user || data.session.user;
          closeModal('modalAuth');
          updateAccountStatusUI();
          showToast('✓ Compte creat i sessió iniciada!', 'success');
          await syncWithSupabaseAccount(false);
        } else {
          authMode = 'signin';
          renderAuthModalState({
            type: 'success',
            text: 'Compte creat! Revisa el teu correu per confirmar-lo i després inicia sessió.'
          });
        }
      } else if (authMode === 'reset') {
        const redirectTo = resolveRedirectUrl();
        const { error } = await supabaseClient.auth.resetPasswordForEmail(email, { redirectTo });
        if (error) throw error;
        renderAuthModalState({
          type: 'success',
          text: 'S’ha enviat un correu per restablir la contrasenya.'
        });
      }
    } catch (err) {
      renderAuthModalState({
        type: 'error',
        text: err.message || String(err)
      });
    } finally {
      submitBtn.disabled = false;
      const titles = { signin: 'Iniciar sessió', signup: 'Crear compte nou', reset: 'Recuperar contrasenya' };
      submitBtn.textContent = titles[authMode] || 'Iniciar sessió';
    }
  });

  // ---- TABLE BODY DELEGATED CLICKS & LONG-PRESS FOR GREEN POINTS ----
  const tableBody = document.getElementById('registreTableBody');
  let dailyLongPressTimer = null;
  let dailyPressStart = null;

  tableBody.addEventListener('pointerdown', (e) => {
    if (state.activeView !== 'daily') return;
    const cell = e.target.closest('[data-student-id][data-cat-id]');
    if (!cell) return;
    dailyPressStart = { x: e.clientX, y: e.clientY };
    const stId = cell.getAttribute('data-student-id');
    const catId = cell.getAttribute('data-cat-id');

    dailyLongPressTimer = setTimeout(() => {
      suppressNextCellClickUntil = Date.now() + 450;
      lastCreatedDailyMark = null;
      if (navigator.vibrate) { try { navigator.vibrate(25); } catch {} }
      setDailyCellMark(stId, catId, 'pos', '');
    }, 420);
  });

  tableBody.addEventListener('pointermove', (e) => {
    if (!dailyLongPressTimer || !dailyPressStart) return;
    if (Math.hypot(e.clientX - dailyPressStart.x, e.clientY - dailyPressStart.y) > 10) {
      clearTimeout(dailyLongPressTimer);
      dailyLongPressTimer = null;
    }
  });

  ['pointerup', 'pointercancel', 'pointerleave'].forEach(ev => {
    tableBody.addEventListener(ev, () => {
      if (dailyLongPressTimer) {
        clearTimeout(dailyLongPressTimer);
        dailyLongPressTimer = null;
      }
    });
  });

  tableBody.addEventListener('click', (e) => {
    // 1. Daily View: Toggle student absence by clicking student name
    const absenceCell = e.target.closest('[data-toggle-absence]');
    if (absenceCell && state.activeView === 'daily') {
      const stId = absenceCell.getAttribute('data-toggle-absence');
      toggleStudentAbsence(stId);
      return;
    }

    // 2. Daily View: Tap a conduct cell (1 tap = red, fast double-tap = green, tap marked = open note window)
    const dailyConductCell = e.target.closest('[data-student-id][data-cat-id]');
    if (dailyConductCell && state.activeView === 'daily') {
      const stId = dailyConductCell.getAttribute('data-student-id');
      const catId = dailyConductCell.getAttribute('data-cat-id');
      handleDailyCellTap(stId, catId);
      return;
    }

    // 3. Accumulated View: Tap the small Faltes square on the right of the student name cell
    const accumFaltesSquare = e.target.closest('[data-accum-faltes]');
    if (accumFaltesSquare && state.activeView === 'accum') {
      e.stopPropagation();
      const stId = accumFaltesSquare.getAttribute('data-accum-faltes');
      openAccumFaltesDetailModal(stId);
      return;
    }

    // 4. Accumulated View: Tap a conduct cell to see dates & notes
    const accumConductCell = e.target.closest('[data-accum-student][data-accum-cat]');
    if (accumConductCell && state.activeView === 'accum') {
      const stId = accumConductCell.getAttribute('data-accum-student');
      const catId = accumConductCell.getAttribute('data-accum-cat');
      openAccumCellDetailModal(stId, catId);
      return;
    }

    // 5. Accumulated View: Tap Student Name to open complete Student Profile
    const profileCell = e.target.closest('[data-profile-student]');
    if (profileCell && state.activeView === 'accum') {
      const stId = profileCell.getAttribute('data-profile-student');
      openStudentProfileModal(stId);
      return;
    }
  });

  // Close Modals
  document.querySelectorAll('[data-close-modal]').forEach(btn => {
    btn.addEventListener('click', () => {
      closeModal(btn.getAttribute('data-close-modal'));
    });
  });

  document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) {
        if (backdrop.id === 'modalCellNote') stopActiveCellNoteDictation();
        backdrop.classList.remove('open');
      }
    });
  });

  document.getElementById('manageGroupSelect').addEventListener('change', (e) => {
    state.activeGroupId = e.target.value;
    saveStateToLocal(true);
    renderGroupsManagementModal();
    renderApp();
  });

  // Create New Group
  document.getElementById('btnCreateGroup').addEventListener('click', () => {
    const input = document.getElementById('newGroupNameInput');
    const name = input.value.trim();
    if (!name) {
      alert('Escriu un nom per al nou grup (ex: 5è B).');
      return;
    }
    const newGrp = {
      id: uid('grup'),
      name,
      createdAt: Date.now(),
      students: [],
      trimestres: {
        '1r': { sessions: {}, drafts: {} }
      }
    };
    state.groups.push(newGrp);
    if (state.deletedGroups && state.deletedGroups[newGrp.id]) {
      delete state.deletedGroups[newGrp.id];
    }
    state.activeGroupId = newGrp.id;
    state.activeSessionNum = 1;
    input.value = '';
    saveStateToLocal();
    renderGroupsManagementModal();
    renderApp();
    showToast(`✓ Grup "${name}" creat!`, 'success');
  });

  // Rename Group
  document.getElementById('btnRenameGroup').addEventListener('click', () => {
    const grp = getActiveGroup();
    if (!grp) return;
    const newName = prompt('Nou nom del grup / curs:', grp.name);
    if (newName && newName.trim()) {
      grp.name = newName.trim();
      saveStateToLocal();
      renderGroupsManagementModal();
      renderApp();
    }
  });

  // Delete Group
  document.getElementById('btnDeleteGroup').addEventListener('click', () => {
    const grp = getActiveGroup();
    if (!grp) return;
    if (!confirm(`Segur que vols eliminar el grup "${grp.name}" i tots els seus registres?`)) return;
    if (!state.deletedGroups) state.deletedGroups = {};
    state.deletedGroups[grp.id] = Date.now();
    state.groups = state.groups.filter(g => g.id !== grp.id);
    state.activeGroupId = state.groups.length > 0 ? state.groups[0].id : '';
    saveStateToLocal();
    renderGroupsManagementModal();
    renderApp();
  });

  // Add Single Student (Formatted as Nombre y Apellidos)
  document.getElementById('btnAddSingleStudent').addEventListener('click', () => {
    const input = document.getElementById('singleStudentInput');
    const name = formatToNameAndSurnames(input.value);
    if (!name) return;
    const grp = getActiveGroup();
    if (!grp) return;
    grp.students.push({ id: uid('al'), name });
    input.value = '';
    saveStateToLocal();
    renderGroupsManagementModal();
    renderApp();
  });

  document.getElementById('singleStudentInput').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      document.getElementById('btnAddSingleStudent').click();
    }
  });

  // Add Bulk Students (Formatted as Nombre y Apellidos)
  document.getElementById('btnAddBulkStudents').addEventListener('click', () => {
    const textarea = document.getElementById('bulkStudentsTextarea');
    const lines = textarea.value.split(/\r?\n/).map(l => formatToNameAndSurnames(l)).filter(Boolean);
    if (lines.length === 0) return;
    const grp = getActiveGroup();
    if (!grp) return;
    lines.forEach(name => {
      grp.students.push({ id: uid('al'), name });
    });
    textarea.value = '';
    saveStateToLocal();
    renderGroupsManagementModal();
    renderApp();
    showToast(`✓ ${lines.length} alumnes afegits al grup ${grp.name}!`, 'success');
  });

  // Sort Students Alphabetically
  document.getElementById('btnSortStudentsAlpha').addEventListener('click', () => {
    const grp = getActiveGroup();
    if (!grp) return;
    grp.students.sort((a, b) => a.name.localeCompare(b.name, 'ca'));
    saveStateToLocal();
    renderGroupsManagementModal();
    renderApp();
    showToast('Alumnes ordenats alfabèticament (A-Z)');
  });
}

// Initialize Supabase Session & Listeners
function initSupabaseAuth() {
  if (!supabaseClient) return;

  supabaseClient.auth.getSession().then(({ data }) => {
    currentUser = (data && data.session && data.session.user) ? data.session.user : null;
    updateAccountStatusUI();
    renderApp();
    if (currentUser && navigator.onLine !== false) {
      syncWithSupabaseAccount(true);
    }
  }).catch(() => {});

  supabaseClient.auth.onAuthStateChange((_event, session) => {
    const prevUserId = currentUser ? currentUser.id : null;
    currentUser = (session && session.user) ? session.user : null;
    updateAccountStatusUI();
    if (currentUser && currentUser.id !== prevUserId && navigator.onLine !== false) {
      renderApp();
      syncWithSupabaseAccount(true);
    }
  });

  window.addEventListener('online', () => {
    updateAccountStatusUI();
    if (currentUser) {
      syncWithSupabaseAccount(false);
    }
    refreshVoiceOfflineQueueBadge();
  });

  window.addEventListener('offline', () => {
    updateAccountStatusUI('pending');
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && currentUser && navigator.onLine !== false) {
      syncWithSupabaseAccount(true);
    }
  });
}

// Boot Application (Fresh launch ALWAYS starts on Courses Home Screen)
document.addEventListener('DOMContentLoaded', () => {
  isCoursesHomeOpen = true;
  initEventListeners();
  renderApp();
  initSupabaseAuth();
  refreshVoiceOfflineQueueBadge();

  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.protocol === 'http:')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }
});