// ---- API HELPERS ----
let _loginShowing = false;

async function api(method, path, body = null) {
  const opts = { method, headers: {} };
  if (body !== null) {
    opts.headers['Content-Type'] = 'application/json';
    opts.body = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch('/api' + path, opts);
  } catch (e) {
    console.error('Network error', path, e);
    alert('Network error — could not reach the server.');
    return null;
  }
  if (res.status === 401 && path !== '/auth/login' && !_loginShowing) {
    // Session expired or never logged in: show the login screen instead of
    // an error alert. The login handler reloads all data on success.
    showLogin();
    return null;
  }
  if (!res.ok) {
    let msg = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      if (err && err.error) msg = err.error;
    } catch (_) { /* response wasn't JSON */ }
    console.error('API error', path, res.status, msg);
    if (!_loginShowing) alert(msg);
    return null;
  }
  try { return await res.json(); }
  catch (_) { return null; }
}

// ---- AUTH ----

function showLogin(message) {
  _loginShowing = true;
  const overlay = document.getElementById('login-overlay');
  if (overlay) overlay.classList.add('open');
  const errEl = document.getElementById('login-error');
  if (errEl) errEl.textContent = message || '';
  const userEl = document.getElementById('login-username');
  if (userEl) userEl.focus();
}

async function doLogin() {
  const errEl  = document.getElementById('login-error');
  const userEl = document.getElementById('login-username');
  const passEl = document.getElementById('login-password');
  const btn    = document.getElementById('login-submit');
  const username = (userEl.value || '').trim();
  const password = passEl.value || '';
  if (!username || !password) {
    errEl.textContent = 'Enter your username and password.';
    return;
  }
  btn.disabled = true;
  errEl.textContent = '';
  const res = await api('POST', '/auth/login', { username, password });
  btn.disabled = false;
  if (!res) return;  // error message already shown by api()
  _loginShowing = false;
  document.getElementById('login-overlay').classList.remove('open');
  passEl.value = '';
  document.getElementById('account-username').textContent = res.username;
  loadAll();
}

async function doLogout() {
  await api('POST', '/auth/logout');
  sessions = []; moves = []; tricks = []; dashData = {}; settings = {};
  showLogin();
}

async function changePassword() {
  const current = document.getElementById('pw-current').value;
  const newpw  = document.getElementById('pw-new').value;
  const confirm = document.getElementById('pw-confirm').value;
  const msg = document.getElementById('pw-saved-msg');
  msg.style.display = 'none';
  if (newpw.length < 6) { alert('New password must be at least 6 characters.'); return; }
  if (newpw !== confirm) { alert('New passwords do not match.'); return; }
  const res = await api('POST', '/auth/password', { current, new: newpw });
  if (!res) return;
  document.getElementById('pw-current').value = '';
  document.getElementById('pw-new').value = '';
  document.getElementById('pw-confirm').value = '';
  msg.style.display = 'inline';
  setTimeout(() => { msg.style.display = 'none'; }, 3000);
}

// Submit the login form on Enter
document.addEventListener('DOMContentLoaded', () => {
  const overlay = document.getElementById('login-overlay');
  if (overlay) {
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') doLogin();
    });
  }
});

// ---- HTML / URL ESCAPING ----
function escapeHTML(s) {
  if (s === null || s === undefined) return '';
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Returns the URL only if it uses an http(s) scheme; otherwise '#'.
// Stops javascript:/data: URLs from rendering as clickable hrefs.
function safeUrl(u) {
  if (!u) return '';
  const s = String(u).trim();
  if (/^https?:\/\//i.test(s)) return s;
  return '';
}

// ---- LOCAL DATE ----
// Browser-local YYYY-MM-DD (NOT UTC). Using Date.toISOString() produced
// off-by-one dates around midnight in NZDT (UTC+13).
function todayLocal() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

// ---- IN-APP CONFIRM ----
// Returns a Promise<boolean>. Replaces native confirm() so the dark theme is
// preserved and prompts don't pause the JS event loop.
function appConfirm(message, { title = 'Are you sure?', okLabel = 'Confirm', danger = true } = {}) {
  return new Promise((resolve) => {
    const overlay = document.getElementById('modal-confirm');
    document.getElementById('confirm-title').textContent = title;
    document.getElementById('confirm-message').textContent = message;
    const ok = document.getElementById('confirm-ok');
    const cancel = document.getElementById('confirm-cancel');
    ok.textContent = okLabel;
    ok.classList.toggle('btn-danger', danger);
    ok.classList.toggle('btn-primary', !danger);
    function done(result) {
      overlay.classList.remove('open');
      ok.removeEventListener('click', okHandler);
      cancel.removeEventListener('click', cancelHandler);
      resolve(result);
    }
    function okHandler() { done(true); }
    function cancelHandler() { done(false); }
    ok.addEventListener('click', okHandler);
    cancel.addEventListener('click', cancelHandler);
    overlay.classList.add('open');
  });
}

// ---- STATE ----
let sessions = [], moves = [], tricks = [], dashData = {}, settings = {};

async function loadAll() {
  const [s, m, t, d, st] = await Promise.all([
    api('GET', '/sessions'),
    api('GET', '/moves'),
    api('GET', '/tricks'),
    api('GET', '/dashboard'),
    api('GET', '/settings'),
  ]);
  sessions = s || [];
  moves    = m || [];
  tricks   = t || [];
  dashData = d || {};
  settings = st || {};

  // Populate settings input
  const inp = document.getElementById('setting-brushup-days');
  if (inp) inp.value = settings.brush_up_days || 14;

  updateAll();
}

// ---- NAVIGATION ----
function nav(page) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-item').forEach(n => n.classList.remove('active'));
  document.getElementById('page-' + page).classList.add('active');
  document.querySelectorAll('.nav-item').forEach(n => {
    if (n.getAttribute('onclick') === `nav('${page}')`) n.classList.add('active');
  });
  if (page === 'settings') refreshTrash();
  if (page === 'ideas') renderIdeas();
}

// ---- MODAL ----
function openModal(id) {
  if (id === 'modal-session') {
    goToSessionStep1();
  }
  if (id === 'modal-move')  clearMoveForm();
  if (id === 'modal-trick') clearTrickForm();
  document.getElementById(id).classList.add('open');
}

// ---- TWO-STEP SESSION MODAL ----
let sessionCategory = null;

const FOCUS_OPTIONS = {
  moves:  ['Sleight of Hand','Controls & Breaks','False Shuffles / Cuts','Forces','Palming','Cardistry'],
  tricks: ['Specific Tricks','Full Routine Run-through','Performance Practice'],
};

function goToSessionStep1() {
  sessionCategory = null;
  document.getElementById('session-step-1').classList.add('active');
  document.getElementById('session-step-2').classList.remove('active');
  document.getElementById('cat-moves').classList.remove('selected');
  document.getElementById('cat-tricks').classList.remove('selected');
  msReset();
}

function selectSessionCategory(cat) {
  sessionCategory = cat;
  document.getElementById('cat-moves').classList.toggle('selected', cat === 'moves');
  document.getElementById('cat-tricks').classList.toggle('selected', cat === 'tricks');
  // Auto-advance — picking a category IS the choice; no need for a Next click.
  goToSessionStep2();
}

function goToSessionStep2() {
  if (!sessionCategory) return;

  // Populate focus dropdown for this category
  const focusSelect = document.getElementById('s-focus');
  focusSelect.innerHTML = '<option value="">— Select focus —</option>' +
    FOCUS_OPTIONS[sessionCategory].map(o => `<option>${o}</option>`).join('');

  // Show/hide checklists based on category
  const movesSection  = document.getElementById('section-moves');
  const tricksSection = document.getElementById('section-tricks');
  movesSection.style.display  = sessionCategory === 'tricks' ? 'none' : '';
  tricksSection.style.display = sessionCategory === 'moves'  ? 'none' : '';

  // Label + reset
  document.getElementById('step2-category-label').textContent =
    sessionCategory === 'moves' ? 'Sleights' : 'Tricks';
  document.getElementById('s-date').value = todayLocal();
  setRating('s-rating', 0);
  setReps('s-reps', 1);
  onFocusChange('');
  populateSessionChecklists();

  document.getElementById('session-step-1').classList.remove('active');
  document.getElementById('session-step-2').classList.add('active');
}

function populateSessionChecklists() {
  const movesList = document.getElementById('s-moves-list');
  if (!moves.length) {
    movesList.innerHTML = '<div style="color:var(--text3);font-size:12px;padding:10px 12px">No sleights in your library yet — add some in Sleights first.</div>';
  } else {
    movesList.innerHTML = moves.map(m => `
      <div class="check-item" data-id="${m.id}" data-type="move" onclick="toggleCheckItem(this)">
        <span class="check-icon">☐</span>
        <span class="check-name" style="flex:1;font-size:12px">${escapeHTML(m.name)}</span>
        <span class="item-category">${escapeHTML(m.category)}</span>
      </div>`).join('');
  }

  const tricksList = document.getElementById('s-tricks-list');
  if (!tricks.length) {
    tricksList.innerHTML = '<div style="color:var(--text3);font-size:12px;padding:10px 12px">No tricks in your library yet — add some in Tricks first.</div>';
  } else {
    tricksList.innerHTML = tricks.map(t => `
      <div class="check-item" data-id="${t.id}" data-type="trick" onclick="toggleCheckItem(this)">
        <span class="check-icon">☐</span>
        <span class="check-name" style="flex:1;font-size:12px">${escapeHTML(t.name)}</span>
        <span class="level-badge ${statusBadgeClass[t.status] || 'level-learning'}">${escapeHTML(t.status)}</span>
      </div>`).join('');
  }
}

function toggleCheckItem(el) {
  el.classList.toggle('selected');
  el.querySelector('.check-icon').textContent = el.classList.contains('selected') ? '☑' : '☐';
}

function getCheckedIds(listId) {
  return Array.from(document.getElementById(listId).querySelectorAll('.check-item.selected'))
    .map(el => parseInt(el.dataset.id));
}

function onFocusChange(val) {
  const movesSection  = document.getElementById('section-moves');
  const tricksSection = document.getElementById('section-tricks');
  movesSection.classList.remove('active-focus','inactive-focus');
  tricksSection.classList.remove('active-focus','inactive-focus');
  if (val && sessionCategory === 'moves') {
    movesSection.classList.add('active-focus');
  } else if (val && sessionCategory === 'tricks') {
    tricksSection.classList.add('active-focus');
  }
}

function closeModal(id) {
  document.getElementById(id).classList.remove('open');
}

// Outside clicks do not close modals — user must use Cancel or Close button

// ---- STAR RATING ----
function setRating(id, val) {
  const el = document.getElementById(id);
  el.dataset.val = val;
  el.querySelectorAll('.star').forEach(s => s.classList.toggle('active', parseInt(s.dataset.v) <= val));
}

// Reps stepper in the log/edit session modals.
function getReps(id) {
  const n = parseInt(document.getElementById(id).value, 10);
  return Number.isFinite(n) ? Math.min(Math.max(n, 1), 9999) : 1;
}
function setReps(id, n) { document.getElementById(id).value = n; }
function stepReps(id, delta) { setReps(id, Math.min(Math.max(getReps(id) + delta, 1), 9999)); }

function getRating(id) { return parseInt(document.getElementById(id).dataset.val) || 0; }
function renderStars(n) { return '★'.repeat(n) + '☆'.repeat(5 - n); }
function formatDate(d) {
  const dt = new Date(d + 'T12:00:00');
  return dt.toLocaleDateString('en-US', { weekday:'short', year:'numeric', month:'short', day:'numeric' });
}

// ---- SESSIONS ----
async function saveSession() {
  const date = document.getElementById('s-date').value;
  if (!date) { alert('Please select a date.'); return; }
  await api('POST', '/sessions', {
    date,
    duration: parseInt(document.getElementById('s-duration').value) || 0,
    title: document.getElementById('s-title').value.trim() || 'Practice Session',
    focus: document.getElementById('s-focus').value,
    notes: document.getElementById('s-notes').value.trim(),
    rating: getRating('s-rating'),
    reps: getReps('s-reps'),
    move_ids: getCheckedIds('s-moves-list'),
    trick_ids: getCheckedIds('s-tricks-list'),
  });
  closeModal('modal-session');
  resetSessionForm();
  await loadAll();
}

function resetSessionForm() {
  ['s-duration','s-title','s-notes'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('s-focus').value = '';
  onFocusChange('');
  setRating('s-rating', 0);
  setReps('s-reps', 1);
  msReset();
  document.querySelectorAll('#s-moves-list .check-item, #s-tricks-list .check-item').forEach(el => {
    el.classList.remove('selected');
    el.querySelector('.check-icon').textContent = '☐';
  });
  goToSessionStep1();
}

async function deleteSession(id) {
  await api('DELETE', '/sessions/' + id);
  closeModal('modal-view-session');
  await loadAll();
}

// ---- EDIT SESSION ----
function openEditSession(id) {
  const s = sessions.find(x => x.id === id);
  if (!s) return;
  document.getElementById('es-id').value       = s.id;
  document.getElementById('es-date').value     = s.date;
  document.getElementById('es-duration').value = s.duration_mins || 0;
  document.getElementById('es-title').value    = s.title || '';
  document.getElementById('es-focus').value    = s.focus || '';
  document.getElementById('es-notes').value    = s.notes || '';
  setRating('es-rating', s.rating || 0);
  setReps('es-reps', s.reps || 1);
  closeModal('modal-view-session');
  document.getElementById('modal-edit-session').classList.add('open');
}

async function saveSessionEdit() {
  const id = parseInt(document.getElementById('es-id').value);
  const body = {
    date:     document.getElementById('es-date').value,
    duration: parseInt(document.getElementById('es-duration').value) || 0,
    title:    document.getElementById('es-title').value.trim() || 'Practice Session',
    focus:    document.getElementById('es-focus').value.trim(),
    notes:    document.getElementById('es-notes').value.trim(),
    rating:   getRating('es-rating'),
    reps:     getReps('es-reps'),
  };
  if (!body.date) { alert('Please select a date.'); return; }
  const res = await api('PUT', '/sessions/' + id, body);
  if (!res) return;  // api() already alerted
  closeModal('modal-edit-session');
  await loadAll();
}

function viewSession(id) {
  const s = sessions.find(x => x.id === id);
  if (!s) return;
  document.getElementById('vs-title').textContent = s.title;
  const linkedMoves  = (s.linked_moves  || []).map(m => `<span class="tag tag-practiced">${escapeHTML(m.name)}</span>`).join('');
  const linkedTricks = (s.linked_tricks || []).map(t => `<span class="tag tag-practiced">${escapeHTML(t.name)}</span>`).join('');
  document.getElementById('vs-body').innerHTML = `
    <div class="grid-2" style="margin-bottom:12px">
      <div><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Date</span><br><span>${escapeHTML(formatDate(s.date))}</span></div>
      <div><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Duration</span><br><span>${s.duration_mins ? escapeHTML(s.duration_mins + ' min') : '—'}</span></div>
    </div>
    <div class="form-group"><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Reps</span><br><span>${Number(s.reps) || 1}</span></div>
    ${s.focus ? `<div class="form-group"><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Focus</span><br><span class="tag">${escapeHTML(s.focus)}</span></div>` : ''}
    ${linkedMoves  ? `<div class="form-group"><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Moves Practiced</span><br><div style="margin-top:4px">${linkedMoves}</div></div>` : ''}
    ${linkedTricks ? `<div class="form-group"><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Tricks Practiced</span><br><div style="margin-top:4px">${linkedTricks}</div></div>` : ''}
    ${s.notes ? `<div class="form-group"><span style="color:var(--text3);font-size:10px;text-transform:uppercase;letter-spacing:.1em">Notes</span><br><p style="color:var(--text2);font-size:12px;font-style:italic;margin-top:4px">${escapeHTML(s.notes)}</p></div>` : ''}
    <div><span style="color:var(--accent)">${renderStars(s.rating)}</span></div>
  `;
  document.getElementById('vs-delete-btn').onclick = async () => {
    if (await appConfirm('Delete this session? It will be moved to Recently Deleted in Settings.')) deleteSession(id);
  };
  document.getElementById('vs-edit-btn').onclick = () => openEditSession(id);
  document.getElementById('modal-view-session').classList.add('open');
}

function renderSessions(list, containerId, limit) {
  const target = document.getElementById(containerId);
  if (!target) return;
  const data = limit ? list.slice(0, limit) : list;
  if (!data.length) { target.innerHTML = ''; return; }
  target.innerHTML = data.map(s => {
    const d = new Date(s.date + 'T12:00:00');
    const notesPreview = s.notes ? escapeHTML(s.notes.slice(0,80)) + (s.notes.length>80?'…':'') : '';
    const practiced = [
      ...(s.linked_tricks || []).map(t => t.name),
      ...(s.linked_moves  || []).map(m => m.name),
    ];
    const practicedTags = practiced.length
      ? `<div class="session-practiced">${practiced.map(n => `<span class="tag tag-practiced">${escapeHTML(n)}</span>`).join('')}</div>`
      : '';
    return `<div class="session-item" onclick="viewSession(${s.id})">
      <div class="session-date"><div class="day">${d.getDate()}</div><div class="month">${d.toLocaleString('default',{month:'short'})}</div></div>
      <div class="session-info">
        <div class="title">${escapeHTML(s.title)}</div>
        <div class="meta">
          ${s.duration_mins ? `<span>◷ ${escapeHTML(s.duration_mins + ' min')}</span>` : ''}
          ${s.focus ? `<span class="tag">${escapeHTML(s.focus)}</span>` : ''}
        </div>
        ${practicedTags}
        ${notesPreview ? `<div class="notes">${notesPreview}</div>` : ''}
      </div>
      <div class="session-rating">${renderStars(s.rating)}</div>
    </div>`;
  }).join('');
}

// ---- MOVES ----
const DIFF_LETTER = { easy: 'E', medium: 'M', difficult: 'D' };
const DIFF_NAME   = { easy: 'Easy', medium: 'Medium', difficult: 'Difficult' };

function clearMoveForm() {
  ['m-id','m-name','m-source','m-notes'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('m-category').value   = 'Control';
  document.getElementById('m-level').value      = 'beginner';
  document.getElementById('m-difficulty').value = '';
  setRating('m-rating', 0);
}

async function saveMove() {
  const name = document.getElementById('m-name').value.trim();
  if (!name) { alert('Please enter a sleight name.'); return; }
  await api('POST', '/moves', {
    id: document.getElementById('m-id').value ? parseInt(document.getElementById('m-id').value) : null,
    name,
    category:   document.getElementById('m-category').value,
    level:      document.getElementById('m-level').value,
    difficulty: document.getElementById('m-difficulty').value,
    source:     document.getElementById('m-source').value.trim(),
    notes:      document.getElementById('m-notes').value.trim(),
    rating:     getRating('m-rating'),
  });
  closeModal('modal-move');
  await loadAll();
}

function editMove(id) {
  const m = moves.find(x => x.id === id);
  if (!m) return;
  document.getElementById('m-id').value         = m.id;
  document.getElementById('m-name').value       = m.name;
  document.getElementById('m-category').value   = m.category;
  document.getElementById('m-level').value      = m.level;
  document.getElementById('m-difficulty').value = m.difficulty || '';
  document.getElementById('m-source').value     = m.source || '';
  document.getElementById('m-notes').value      = m.notes  || '';
  setRating('m-rating', m.rating);
  document.getElementById('modal-move').classList.add('open');
}

async function deleteMove(id) {
  if (!await appConfirm('Delete this sleight? You can restore it from Settings → Recently Deleted.')) return;
  await api('DELETE', '/moves/' + id);
  await loadAll();
}

const VALID_MOVE_LEVELS = new Set(['beginner','developing','proficient','performance']);
function moveCardHTML(m, showActions) {
  const safeLevel = VALID_MOVE_LEVELS.has(m.level) ? m.level : 'beginner';
  const count = Number(m.practice_count) || 0;
  const reps = Number(m.rep_count) || 0;
  const repTally = `<span class="rep-tally" title="Total reps across all sessions"><span class="rep-tally-num">${reps}</span> rep${reps === 1 ? '' : 's'}</span>`;
  const lastPracticed = m.last_practiced
    ? `<span class="item-practiced">Last practiced: ${escapeHTML(m.last_practiced)}</span>`
    : '<span class="item-practiced">Never practiced</span>';
  const cardClass = 'item-card is-clickable';
  const cardClick = `onclick="openMoveDetail(${m.id})"`;
  const stop = 'onclick="event.stopPropagation();';
  const diffLetter = DIFF_LETTER[m.difficulty] || '';
  const diffName   = DIFF_NAME[m.difficulty]   || '';
  const diffBadge  = diffLetter
    ? `<span class="diff-badge diff-${m.difficulty}" title="${escapeHTML(diffName)}">${diffLetter}</span>`
    : '';
  const dashInclude = m.dashboard_include !== 0;
  const borderClass = showActions ? (dashInclude ? ' dash-in' : ' dash-out') : '';
  return `<div class="${cardClass}${borderClass}" data-move-id="${m.id}" ${cardClick}>
    <div class="item-header">
      ${diffBadge}
      <div class="item-name">${escapeHTML(m.name)}</div>
      <div class="item-category">${escapeHTML(m.category)}</div>
      <span class="level-badge level-${safeLevel}">${escapeHTML(m.level)}</span>
    </div>
    <div class="item-meta">
      <span>Confidence: <span style="color:var(--accent)">${renderStars(m.rating)}</span></span>
      ${m.source ? `<span>📖 ${escapeHTML(m.source)}</span>` : ''}
      ${lastPracticed}
      <span class="practice-count" title="Total times practised">${count}× practised</span>
    </div>
    ${showActions ? `<div class="item-actions">
      <button class="btn btn-sm" ${stop}showMoveHistory(${m.id})">History</button>
      <button class="btn btn-sm" ${stop}editMove(${m.id})">Edit</button>
      <button class="btn btn-sm btn-danger" ${stop}deleteMove(${m.id})">Delete</button>
    </div>
    <div class="item-dash-include">
      ${repTally}
      <label onclick="event.stopPropagation()">
        <input type="checkbox" ${dashInclude ? 'checked' : ''} onchange="setMoveDashboard(${m.id}, this.checked)">
        Include in dashboard
      </label>
    </div>` : ''}
  </div>`;
}

function buildAlphaIndexFor(activeLetters, indexId, letterPrefix) {
  const idx = document.getElementById(indexId);
  if (!idx) return;
  const all = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('');
  idx.innerHTML = all.map(l => {
    const has = activeLetters.includes(l);
    return `<a href="#${letterPrefix}-${l}" class="${has ? 'alpha-active' : 'alpha-empty'}"
      onclick="${has ? `event.preventDefault();document.getElementById('${letterPrefix}-${l}').scrollIntoView({behavior:'smooth',block:'start'})` : 'event.preventDefault()'}">
      ${l}</a>`;
  }).join('');
}

function renderMoves(containerId, list) {
  const target = document.getElementById(containerId);
  if (!target) return;
  if (!list.length) {
    target.innerHTML = '<div style="color:var(--text3);font-size:12px;padding:10px 0">No sleights tracked yet.</div>';
    if (containerId === 'moves-list') buildAlphaIndexFor([], 'moves-alpha-index', 'moves-letter');
    return;
  }
  const showActions = containerId === 'moves-list';
  if (!showActions) {
    target.innerHTML = list.map(m => moveCardHTML(m, false)).join('');
    return;
  }
  renderLibraryGroups(LIB.moves, target, list, document.getElementById('moves-sort').value);
}

function filterMoves() { applyLibrary('moves'); }

// ---- TRICKS ----
const METHOD_LETTER = { self_working: 'S', mnemonics: 'M', fluffy: 'F', knucklebusters: 'K' };
const METHOD_NAME   = { self_working: 'Self-working', mnemonics: 'Mnemonics', fluffy: 'Fluffy', knucklebusters: 'Knucklebusters' };

function clearTrickForm() {
  ['t-id','t-name','t-moves','t-source','t-notes','t-link'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  document.getElementById('t-type').value       = 'Trick';
  document.getElementById('t-status').value     = 'learning';
  document.getElementById('t-method').value     = '';
  document.getElementById('t-difficulty').value = '';
  setRating('t-rating', 0);
}

async function saveTrick() {
  const name = document.getElementById('t-name').value.trim();
  if (!name) { alert('Please enter a trick name.'); return; }
  await api('POST', '/tricks', {
    id: document.getElementById('t-id').value ? parseInt(document.getElementById('t-id').value) : null,
    name,
    type:       document.getElementById('t-type').value,
    status:     document.getElementById('t-status').value,
    method:     document.getElementById('t-method').value,
    difficulty: document.getElementById('t-difficulty').value,
    link:       document.getElementById('t-link').value.trim(),
    moves_used: document.getElementById('t-moves').value.trim(),
    source:     document.getElementById('t-source').value.trim(),
    notes:      document.getElementById('t-notes').value.trim(),
    rating:     getRating('t-rating'),
  });
  closeModal('modal-trick');
  await loadAll();
}

function editTrick(id) {
  const t = tricks.find(x => x.id === id);
  if (!t) return;
  document.getElementById('t-id').value         = t.id;
  document.getElementById('t-name').value       = t.name;
  document.getElementById('t-type').value       = t.type;
  document.getElementById('t-status').value     = t.status;
  document.getElementById('t-method').value     = t.method || '';
  document.getElementById('t-difficulty').value = t.difficulty || '';
  document.getElementById('t-link').value       = t.link   || '';
  document.getElementById('t-moves').value  = t.moves_used || '';
  document.getElementById('t-source').value = t.source || '';
  document.getElementById('t-notes').value  = t.notes  || '';
  setRating('t-rating', t.rating);
  document.getElementById('modal-trick').classList.add('open');
}

// ---- TRICK DETAIL PAGE ----
let currentTrickId = null;
let trickDetailDirty = false;
let trickNotesTimer = null;

function openTrickDetail(id) {
  const t = tricks.find(x => x.id === id);
  if (!t) return;
  currentTrickId = id;
  trickDetailDirty = false;

  document.getElementById('td-name').textContent = t.name;
  const badge = document.getElementById('td-status-badge');
  badge.className = 'level-badge ' + (statusBadgeClass[t.status] || 'level-learning');
  badge.textContent = t.status;
  const mBadge = document.getElementById('td-method-badge');
  if (t.method && METHOD_LETTER[t.method]) {
    mBadge.style.display = '';
    mBadge.className = 'method-badge method-' + t.method;
    mBadge.textContent = METHOD_LETTER[t.method];
    mBadge.title = METHOD_NAME[t.method];
  } else {
    mBadge.style.display = 'none';
  }
  const dBadge = document.getElementById('td-difficulty-badge');
  if (t.difficulty && DIFF_LETTER[t.difficulty]) {
    dBadge.style.display = '';
    dBadge.className = 'diff-badge diff-' + t.difficulty;
    dBadge.textContent = DIFF_LETTER[t.difficulty];
    dBadge.title = DIFF_NAME[t.difficulty];
  } else {
    dBadge.style.display = 'none';
  }

  document.getElementById('td-type').value       = t.type   || 'Trick';
  document.getElementById('td-status').value     = t.status || 'learning';
  document.getElementById('td-method').value     = t.method || '';
  document.getElementById('td-difficulty').value = t.difficulty || '';
  document.getElementById('td-source').value     = t.source || '';
  document.getElementById('td-link').value       = t.link   || '';
  document.getElementById('td-moves').value      = t.moves_used || '';
  document.getElementById('td-notes').value      = t.notes  || '';
  setRating('td-rating', t.rating || 0);
  document.getElementById('td-last').textContent  = t.last_practiced || 'Never practiced';
  document.getElementById('td-count').textContent = (Number(t.practice_count) || 0) + '×';
  document.getElementById('td-reps').textContent  = Number(t.rep_count) || 0;

  const tutBtn = document.getElementById('td-tutorial-btn');
  const safeLink = safeUrl(t.link);
  if (safeLink) {
    tutBtn.style.display = '';
    tutBtn.onclick = () => window.open(safeLink, '_blank', 'noopener,noreferrer');
  } else {
    tutBtn.style.display = 'none';
  }
  document.getElementById('td-history-btn').onclick = () => showTrickHistory(id);
  document.getElementById('td-delete-btn').onclick  = async () => {
    if (await appConfirm('Delete this trick? You can restore it from Settings → Recently Deleted.')) {
      await api('DELETE', '/tricks/' + id);
      currentTrickId = null;
      nav('tricks');
      await loadAll();
    }
  };

  clearTimeout(trickNotesTimer);
  // Track edits so we can warn before navigating away with unsaved changes.
  ['td-type','td-status','td-method','td-difficulty','td-source','td-link','td-moves','td-notes'].forEach(fid => {
    const el = document.getElementById(fid);
    el.oninput = el.onchange = () => { trickDetailDirty = true; };
  });
  // Auto-save notes 1.5 s after the user stops typing.
  const tdNotesEl = document.getElementById('td-notes');
  tdNotesEl.oninput = () => {
    trickDetailDirty = true;
    clearTimeout(trickNotesTimer);
    trickNotesTimer = setTimeout(saveTrickDetail, 1500);
  };

  nav('trick-detail');
}

async function saveTrickDetail() {
  if (currentTrickId === null) return;
  clearTimeout(trickNotesTimer);
  const body = {
    id:         currentTrickId,
    name:       document.getElementById('td-name').textContent,
    type:       document.getElementById('td-type').value,
    status:     document.getElementById('td-status').value,
    method:     document.getElementById('td-method').value,
    difficulty: document.getElementById('td-difficulty').value,
    source:     document.getElementById('td-source').value.trim(),
    link:       document.getElementById('td-link').value.trim(),
    moves_used: document.getElementById('td-moves').value.trim(),
    notes:      document.getElementById('td-notes').value,
    rating:     getRating('td-rating'),
  };
  const res = await api('POST', '/tricks', body);
  if (!res) return;
  trickDetailDirty = false;
  const msg = document.getElementById('td-saved-msg');
  msg.style.display = 'inline';
  setTimeout(() => { msg.style.display = 'none'; }, 1800);
  await loadAll();
}

function resetTrickDetail() {
  if (currentTrickId !== null) openTrickDetail(currentTrickId);
}

// ---- MOVE DETAIL PAGE ----
let currentMoveId = null;
let moveDetailDirty = false;
let moveNotesTimer = null;

function openMoveDetail(id) {
  const m = moves.find(x => x.id === id);
  if (!m) return;
  currentMoveId = id;
  moveDetailDirty = false;

  const safeLevel = VALID_MOVE_LEVELS.has(m.level) ? m.level : 'beginner';
  document.getElementById('md-name').textContent = m.name;
  const badge = document.getElementById('md-level-badge');
  badge.className = 'level-badge level-' + safeLevel;
  badge.textContent = m.level;
  const dBadge = document.getElementById('md-difficulty-badge');
  if (m.difficulty && DIFF_LETTER[m.difficulty]) {
    dBadge.style.display = '';
    dBadge.className = 'diff-badge diff-' + m.difficulty;
    dBadge.textContent = DIFF_LETTER[m.difficulty];
    dBadge.title = DIFF_NAME[m.difficulty];
  } else {
    dBadge.style.display = 'none';
  }

  document.getElementById('md-category').value   = m.category || 'Other';
  document.getElementById('md-level').value      = safeLevel;
  document.getElementById('md-difficulty').value = m.difficulty || '';
  document.getElementById('md-source').value     = m.source   || '';
  document.getElementById('md-notes').value      = m.notes    || '';
  setRating('md-rating', m.rating || 0);
  document.getElementById('md-last').textContent  = m.last_practiced || 'Never practiced';
  document.getElementById('md-count').textContent = (Number(m.practice_count) || 0) + '×';
  document.getElementById('md-reps').textContent  = Number(m.rep_count) || 0;

  document.getElementById('md-history-btn').onclick = () => showMoveHistory(id);
  document.getElementById('md-delete-btn').onclick  = async () => {
    if (await appConfirm('Delete this sleight? You can restore it from Settings → Recently Deleted.')) {
      await api('DELETE', '/moves/' + id);
      currentMoveId = null;
      nav('moves');
      await loadAll();
    }
  };

  clearTimeout(moveNotesTimer);
  ['md-category','md-level','md-difficulty','md-source','md-notes'].forEach(fid => {
    const el = document.getElementById(fid);
    el.oninput = el.onchange = () => { moveDetailDirty = true; };
  });
  // Auto-save notes 1.5 s after the user stops typing.
  const mdNotesEl = document.getElementById('md-notes');
  mdNotesEl.oninput = () => {
    moveDetailDirty = true;
    clearTimeout(moveNotesTimer);
    moveNotesTimer = setTimeout(saveMoveDetail, 1500);
  };

  nav('move-detail');
}

async function saveMoveDetail() {
  if (currentMoveId === null) return;
  clearTimeout(moveNotesTimer);
  const body = {
    id:         currentMoveId,
    name:       document.getElementById('md-name').textContent,
    category:   document.getElementById('md-category').value,
    level:      document.getElementById('md-level').value,
    difficulty: document.getElementById('md-difficulty').value,
    source:     document.getElementById('md-source').value.trim(),
    notes:      document.getElementById('md-notes').value,
    rating:     getRating('md-rating'),
  };
  const res = await api('POST', '/moves', body);
  if (!res) return;
  moveDetailDirty = false;
  const msg = document.getElementById('md-saved-msg');
  msg.style.display = 'inline';
  setTimeout(() => { msg.style.display = 'none'; }, 1800);
  await loadAll();
}

function resetMoveDetail() {
  if (currentMoveId !== null) openMoveDetail(currentMoveId);
}

async function markPracticed(id) {
  const t = tricks.find(x => x.id === id);
  if (t && t.last_practiced !== todayLocal()) {
    // Optimistic: bump locally so the card updates instantly. The server
    // dedupes silently if today already has a synthetic session.
    t.practice_count = (t.practice_count || 0) + 1;
    t.last_practiced = todayLocal();
    updateAll();
  }
  await api('POST', '/tricks/' + id + '/practiced');
  await loadAll();
}

async function setTrickDashboard(id, include) {
  const r = await api('PATCH', '/tricks/' + id + '/dashboard', { include });
  if (!r) return;
  const t = tricks.find(x => x.id === id);
  if (t) t.dashboard_include = include ? 1 : 0;
  const card = document.querySelector(`#tricks-list [data-trick-id="${id}"]`);
  if (card) {
    card.classList.toggle('dash-in', include);
    card.classList.toggle('dash-out', !include);
  }
}

async function setMoveDashboard(id, include) {
  const r = await api('PATCH', '/moves/' + id + '/dashboard', { include });
  if (!r) return;
  const m = moves.find(x => x.id === id);
  if (m) m.dashboard_include = include ? 1 : 0;
  const card = document.querySelector(`#moves-list [data-move-id="${id}"]`);
  if (card) {
    card.classList.toggle('dash-in', include);
    card.classList.toggle('dash-out', !include);
  }
}

async function deleteTrick(id) {
  if (!await appConfirm('Delete this trick? You can restore it from Settings → Recently Deleted.')) return;
  await api('DELETE', '/tricks/' + id);
  await loadAll();
}

const statusBadgeClass = {
  learning: 'level-learning', drilling: 'level-drilling',
  performance: 'level-performance', retired: 'level-retired'
};

function trickCardHTML(t, showActions) {
  const badgeClass = statusBadgeClass[t.status] || 'level-learning';
  const safeLink = safeUrl(t.link);
  const movesTags = t.moves_used
    ? t.moves_used.split(',').map(m => `<span class="tag">${escapeHTML(m.trim())}</span>`).join('')
    : '';
  const practicedMeta = t.last_practiced
    ? `<span class="item-practiced">Last practiced: ${escapeHTML(t.last_practiced)}</span>`
    : '<span class="item-practiced">Never practiced</span>';
  const count = Number(t.practice_count) || 0;
  const reps = Number(t.rep_count) || 0;
  const repTally = `<span class="rep-tally" title="Total reps across all sessions"><span class="rep-tally-num">${reps}</span> rep${reps === 1 ? '' : 's'}</span>`;
  // On the main library, the card body itself navigates to the detail page.
  // Action buttons stop propagation so they don't double-fire.
  const cardClass = 'item-card is-clickable';
  const cardClick = `onclick="openTrickDetail(${t.id})"`;
  const stop = 'onclick="event.stopPropagation();';
  const methodLetter = METHOD_LETTER[t.method] || '';
  const methodName   = METHOD_NAME[t.method]   || '';
  const methodBadge  = methodLetter
    ? `<span class="method-badge method-${t.method}" title="${escapeHTML(methodName)}">${methodLetter}</span>`
    : '';
  const diffLetter = DIFF_LETTER[t.difficulty] || '';
  const diffName   = DIFF_NAME[t.difficulty]   || '';
  const diffBadge  = diffLetter
    ? `<span class="diff-badge diff-${t.difficulty}" title="${escapeHTML(diffName)}">${diffLetter}</span>`
    : '';
  const dashInclude = t.dashboard_include !== 0;
  const borderClass = showActions ? (dashInclude ? ' dash-in' : ' dash-out') : '';
  return `<div class="${cardClass}${borderClass}" data-trick-id="${t.id}" ${cardClick}>
    <div class="item-header">
      ${diffBadge}
      <div class="item-name-wrap">
        <span class="item-name">${escapeHTML(t.name)}</span>
        ${methodBadge}
      </div>
      <div class="item-category">${escapeHTML(t.type)}</div>
      <span class="level-badge ${badgeClass}">${escapeHTML(t.status)}</span>
    </div>
    <div class="item-meta">
      <span>Rating: <span style="color:var(--accent)">${renderStars(t.rating)}</span></span>
      ${t.source ? `<span>✍ ${escapeHTML(t.source)}</span>` : ''}
      ${practicedMeta}
      <span class="practice-count" title="Total times practised">${count}× practised</span>
    </div>
    ${movesTags ? `<div style="margin-top:6px">${movesTags}</div>` : ''}
    ${showActions ? `<div class="item-actions">
      ${safeLink ? `<a href="${escapeHTML(safeLink)}" target="_blank" rel="noopener noreferrer" class="item-link btn btn-sm" onclick="event.stopPropagation()">▶ Tutorial</a>` : ''}
      <button class="btn btn-sm" ${stop}showTrickHistory(${t.id})">History</button>
      <button class="btn btn-sm" ${stop}editTrick(${t.id})">Edit</button>
      <button class="btn btn-sm btn-danger" ${stop}deleteTrick(${t.id})">Delete</button>
    </div>
    <div class="item-dash-include">
      ${repTally}
      <label onclick="event.stopPropagation()">
        <input type="checkbox" ${dashInclude ? 'checked' : ''} onchange="setTrickDashboard(${t.id}, this.checked)">
        Include in dashboard
      </label>
    </div>` : ''}
  </div>`;
}

function renderTricks(containerId, list) {
  const target = document.getElementById(containerId);
  if (!target) return;
  if (!list.length) {
    target.innerHTML = '<div style="color:var(--text3);font-size:12px;padding:10px 0">No tricks tracked yet.</div>';
    if (containerId === 'tricks-list') buildAlphaIndex([]);
    return;
  }
  const showActions = containerId === 'tricks-list';
  if (!showActions) {
    target.innerHTML = list.map(t => trickCardHTML(t, false)).join('');
    return;
  }
  renderLibraryGroups(LIB.tricks, target, list, document.getElementById('tricks-sort').value);
}

function buildAlphaIndex(activeLetters) {
  buildAlphaIndexFor(activeLetters, 'tricks-alpha-index', 'tricks-letter');
}

function filterTricks() { applyLibrary('tricks'); }

// ---- DASHBOARD RENDER ----
function buildChart(data) {
  const chart = document.getElementById('dash-chart');
  const dateRow = document.getElementById('freq-date-row');
  const practicedRow = document.getElementById('freq-practiced-row');
  if (!chart || !data) return;
  const max = Math.max(...data.map(d => d.count), 1);
  chart.innerHTML = data.map((d, i) => {
    const h = d.count ? Math.max(8, Math.round((d.count / max) * 56)) : 4;
    const isToday = i === data.length - 1;
    const total = (d.tricks || 0) + (d.moves || 0);
    return `<div class="chart-bar ${d.count>0?'has-data':''} ${isToday?'today':''}" style="height:${h}px" title="${escapeHTML(d.date + ': ' + d.count + ' session(s), ' + total + ' item(s) practiced')}"></div>`;
  }).join('');
  if (dateRow) {
    dateRow.innerHTML = data.map((d, i) => {
      const dt = new Date(d.date + 'T12:00:00');
      const isToday = i === data.length - 1;
      const label = isToday ? 'Today' : dt.toLocaleDateString('default', { month: 'short', day: 'numeric' });
      return `<span class="freq-date-cell${isToday ? ' today' : ''}">${label}</span>`;
    }).join('');
  }
  if (practicedRow) {
    practicedRow.innerHTML = data.map(d => {
      const total = (d.tricks || 0) + (d.moves || 0);
      return `<span class="freq-practiced-cell${total > 0 ? ' has-data' : ''}">${total > 0 ? total : ''}</span>`;
    }).join('');
  }
}

// ---- HISTORY MODAL ----
async function showMoveHistory(id) {
  const data = await api('GET', `/moves/${id}/history`);
  if (!data) return;
  _renderHistory(data, 'Sleight');
}

async function showTrickHistory(id) {
  const data = await api('GET', `/tricks/${id}/history`);
  if (!data) return;
  _renderHistory(data, 'Trick');
}

function _renderHistory(data, kind) {
  const item = data.item;
  const title = `${escapeHTML(item.name)} — ${kind} history`;
  document.getElementById('hist-title').innerHTML = title;
  const sessions = data.sessions || [];
  const totalMins = sessions.reduce((acc, s) => acc + (s.duration_mins || 0), 0);
  const totalReps = sessions.reduce((acc, s) => acc + (Number(s.reps) || 1), 0);
  const summary = `
    <div style="display:flex;gap:18px;margin-bottom:14px;font-size:12px;color:var(--text2)">
      <span><strong style="color:var(--text)">${sessions.length}</strong> session${sessions.length===1?'':'s'}</span>
      <span><strong style="color:var(--text)">${totalMins}</strong> min total</span>
      <span><strong style="color:var(--text)">${totalReps}</strong> rep${totalReps===1?'':'s'}</span>
      ${item.last_practiced ? `<span>Last: <strong style="color:var(--text)">${escapeHTML(item.last_practiced)}</strong></span>` : ''}
    </div>`;
  const sparkline = _historySparkline(sessions);
  const list = sessions.length
    ? sessions.map(s => `
        <div class="session-item" onclick="closeModal('modal-history');viewSession(${s.id})">
          <div class="session-date">
            <div class="day">${new Date(s.date+'T12:00:00').getDate()}</div>
            <div class="month">${new Date(s.date+'T12:00:00').toLocaleString('default',{month:'short'})}</div>
          </div>
          <div class="session-info">
            <div class="title">${escapeHTML(s.title)}</div>
            <div class="meta">${s.duration_mins ? `<span>◷ ${s.duration_mins} min</span>` : ''}<span>${Number(s.reps) || 1} rep${(Number(s.reps) || 1) === 1 ? '' : 's'}</span></div>
          </div>
          <div class="session-rating">${renderStars(s.rating)}</div>
        </div>`).join('')
    : '<div style="color:var(--text3);font-size:12px;padding:12px 0">No sessions logged for this item yet.</div>';
  document.getElementById('hist-body').innerHTML = summary + sparkline + list;
  document.getElementById('modal-history').classList.add('open');
}

function _historySparkline(sessions) {
  // 12 weekly bars, most recent on the right.
  if (!sessions.length) return '';
  const today = new Date();
  const weeks = Array.from({length: 12}, (_, i) => {
    const end = new Date(today);
    end.setDate(today.getDate() - i*7);
    const start = new Date(end);
    start.setDate(end.getDate() - 6);
    return { start, end, count: 0 };
  });
  sessions.forEach(s => {
    const d = new Date(s.date + 'T12:00:00');
    const w = weeks.find(w => d >= w.start && d <= w.end);
    if (w) w.count++;
  });
  weeks.reverse();
  const max = Math.max(...weeks.map(w => w.count), 1);
  const bars = weeks.map(w => {
    const h = w.count ? Math.max(6, Math.round((w.count/max)*40)) : 3;
    return `<div class="chart-bar ${w.count>0?'has-data':''}" style="height:${h}px" title="${w.start.toISOString().slice(0,10)} – ${w.end.toISOString().slice(0,10)}: ${w.count}"></div>`;
  }).join('');
  return `<div style="font-size:10px;letter-spacing:.08em;text-transform:uppercase;color:var(--text3);margin-bottom:6px">Weekly practice (last 12 weeks)</div>
          <div class="chart" style="margin-bottom:14px">${bars}</div>`;
}

// ---- TRASH ----
async function refreshTrash() {
  const target = document.getElementById('trash-list');
  if (!target) return;
  const data = await api('GET', '/trash');
  if (!data) return;
  const items = [];
  data.sessions.forEach(s => items.push({ kind: 'session', label: `${s.date} — ${s.title}`, id: s.id }));
  data.moves.forEach(m   => items.push({ kind: 'move',    label: `${m.name} (${m.category})`, id: m.id }));
  data.tricks.forEach(t  => items.push({ kind: 'trick',   label: `${t.name} (${t.type})`, id: t.id }));
  if (!items.length) {
    target.innerHTML = '<div style="color:var(--text3);font-size:12px;padding:8px 0">Nothing in the trash. Deleted items appear here.</div>';
    return;
  }
  target.innerHTML = items.map(it => `
    <div class="trash-row" style="display:flex;align-items:center;gap:10px;padding:8px 12px;border:1px solid var(--border);border-radius:6px">
      <span style="flex:1;font-size:12px"><span style="color:var(--text3);text-transform:uppercase;font-size:10px;letter-spacing:.08em;margin-right:8px">${it.kind}</span>${escapeHTML(it.label)}</span>
      <button class="btn btn-sm" onclick="restoreTrashed('${it.kind}', ${it.id})">Restore</button>
      <button class="btn btn-sm btn-danger" onclick="purgeTrashed('${it.kind}', ${it.id})">Remove forever</button>
    </div>`).join('');
}

const TRASH_PATHS = {
  session: { restore: id => `/sessions/${id}/restore`, purge: null },
  move:    { restore: id => `/moves/${id}/restore`,    purge: id => `/moves/${id}/purge` },
  trick:   { restore: id => `/tricks/${id}/restore`,   purge: id => `/tricks/${id}/purge` },
};

async function restoreTrashed(kind, id) {
  const path = TRASH_PATHS[kind].restore(id);
  await api('POST', path);
  await refreshTrash();
  await loadAll();
}

async function purgeTrashed(kind, id) {
  if (kind === 'session') {
    alert('Sessions in the trash are kept indefinitely so practice history stays intact. To clear them, delete the underlying database manually.');
    return;
  }
  if (!await appConfirm('Permanently remove this from the database? This cannot be undone.', { okLabel: 'Remove forever' })) return;
  const path = TRASH_PATHS[kind].purge(id);
  await api('DELETE', path);
  await refreshTrash();
  await loadAll();
}

// ---- SETTINGS ----
async function saveBrushUpDays() {
  const val = parseInt(document.getElementById('setting-brushup-days').value);
  if (!val || val < 1) return;
  await api('POST', '/settings', { key: 'brush_up_days', value: val });
  const msg = document.getElementById('setting-saved-msg');
  msg.style.display = 'inline';
  setTimeout(() => { msg.style.display = 'none'; }, 2000);
  // Only the dashboard cutoff and brush-up list are affected — skip the full
  // sessions/moves/tricks reload.
  const [d, st] = await Promise.all([api('GET', '/dashboard'), api('GET', '/settings')]);
  dashData = d || {};
  settings = st || {};
  updateAll();
}

// ---- UPDATE ALL ----
function updateAll() {
  const d = dashData;

  // Header pills
  document.getElementById('hdr-sessions').textContent = sessions.length;
  document.getElementById('hdr-moves').textContent    = moves.length;
  document.getElementById('hdr-tricks').textContent   = tricks.length;
  document.getElementById('hdr-hours').textContent    = (d.total_hours || 0) + 'h';

  // Nav badges
  document.getElementById('nav-sessions-count').textContent = sessions.length;
  document.getElementById('nav-moves-count').textContent    = moves.length;
  document.getElementById('nav-tricks-count').textContent   = tricks.length;

  // Dashboard stat cards
  document.getElementById('dash-sessions').textContent   = d.total_sessions || 0;
  document.getElementById('dash-hours').textContent      = d.total_hours    || 0;
  document.getElementById('dash-moves').textContent      = d.total_moves    || 0;
  document.getElementById('dash-tricks').textContent     = d.total_tricks   || 0;
  document.getElementById('dash-last-session').textContent = d.last_session_date ? 'Last: ' + formatDate(d.last_session_date) : 'No sessions yet';
  document.getElementById('dash-avg-session').textContent  = d.avg_mins ? d.avg_mins + ' min avg per session' : '— avg per session';
  document.getElementById('dash-moves-perf').textContent   = (d.perf_moves || 0) + ' performance ready';
  document.getElementById('dash-tricks-perf').textContent  = (d.perf_tricks || 0) + ' performance ready';

  // Page labels
  document.getElementById('sessions-count-label').textContent = sessions.length + ' session' + (sessions.length!==1?'s':'');
  document.getElementById('moves-count-label').textContent    = moves.length + ' sleight' + (moves.length!==1?'s':'');
  document.getElementById('tricks-count-label').textContent   = tricks.length + ' trick' + (tricks.length!==1?'s':'');

  // Render lists
  renderSessions(sessions, 'dash-recent-sessions', 25);
  renderSessions(sessions, 'sessions-list', 0);
  renderMoves('dash-moves-list', d.moves_needing_work || []);
  refreshLibrary('moves');
  renderTricks('dash-tricks-list', d.tricks_in_progress || []);
  refreshLibrary('tricks');
  buildChart(d.thirty_days);
  updateFreqStats(d.thirty_days);
}

// ---- HEADER CLOCK ----
function tickClock() {
  const now = new Date();
  const t = document.getElementById('hdr-time');
  const dEl = document.getElementById('hdr-date');
  if (!t || !dEl) return;
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  t.textContent = `${hh}:${mm}`;
  dEl.textContent = now.toLocaleDateString('en-US', { weekday: 'short', day: 'numeric', month: 'short' });
}

// ---- PRACTICE FREQUENCY STATS ----
function updateFreqStats(thirtyDays) {
  const el = id => document.getElementById(id);
  if (!el('freq-week')) return;
  const data = Array.isArray(thirtyDays) ? thirtyDays : [];
  const ids = ['freq-week','freq-month','freq-streak','freq-min-day','freq-min-month','freq-best'];
  if (!data.length) {
    ids.forEach(i => { el(i).textContent = '0'; });
    return;
  }
  const total    = data.reduce((acc, d) => acc + (d.count   || 0), 0);
  const totalMin = data.reduce((acc, d) => acc + (d.minutes || 0), 0);
  const weekAvg  = (total    / (data.length / 7)).toFixed(1).replace(/\.0$/, '');
  const minDay   = (totalMin / data.length     ).toFixed(1).replace(/\.0$/, '');
  // Streak: count back from today through consecutive days with at least 1 session.
  let streak = 0;
  for (let i = data.length - 1; i >= 0; i--) {
    if ((data[i].count || 0) > 0) streak++;
    else break;
  }
  const best = data.reduce((m, d) => Math.max(m, d.count || 0), 0);
  el('freq-week').textContent      = weekAvg;
  el('freq-month').textContent     = total;
  el('freq-streak').textContent    = streak;
  el('freq-min-day').textContent   = minDay;
  el('freq-min-month').textContent = totalMin;
  el('freq-best').textContent      = best;
}

// ---- MODAL SESSION TIMER ----
let msInterval = null, msSecs = 0, msState = 'idle';

function msFmt(s) { const p = n => String(n).padStart(2,'0'); return `${p(Math.floor(s/3600))}:${p(Math.floor((s%3600)/60))}:${p(s%60)}`; }

function msSetUI(state) {
  msState = state;
  const d = document.getElementById('modal-timer-display');
  const st = document.getElementById('modal-timer-status');
  if (!d) return;
  document.getElementById('ms-start-btn').style.display  = state==='idle'    ? '' : 'none';
  document.getElementById('ms-pause-btn').style.display  = state==='running' ? '' : 'none';
  document.getElementById('ms-resume-btn').style.display = state==='paused'  ? '' : 'none';
  document.getElementById('ms-stop-btn').style.display   = (state==='running'||state==='paused') ? '' : 'none';
  const labels = { idle:'Ready', running:'Practicing…', paused:'Paused', stopped:'Done — duration filled in' };
  const colors = { idle:'var(--text3)', running:'var(--green)', paused:'var(--accent)', stopped:'var(--green)' };
  st.textContent = labels[state] || '';
  st.style.color = colors[state] || 'var(--text3)';
  d.style.color = state==='paused' ? 'var(--text2)' : 'var(--accent)';
}

function msReset() { clearInterval(msInterval); msSecs=0; msState='idle'; const d=document.getElementById('modal-timer-display'); if(d) d.textContent='00:00:00'; msSetUI('idle'); }
function msStart()  { if(msState!=='idle') return; msInterval=setInterval(()=>{ msSecs++; const d=document.getElementById('modal-timer-display'); if(d) d.textContent=msFmt(msSecs); },1000); msSetUI('running'); }
function msPause()  { if(msState!=='running') return; clearInterval(msInterval); msSetUI('paused'); }
function msResume() { if(msState!=='paused') return; msInterval=setInterval(()=>{ msSecs++; const d=document.getElementById('modal-timer-display'); if(d) d.textContent=msFmt(msSecs); },1000); msSetUI('running'); }
function msStop()   { if(msState!=='running'&&msState!=='paused') return; clearInterval(msInterval); document.getElementById('s-duration').value=Math.max(1,Math.round(msSecs/60)); msSetUI('stopped'); }

// ---- STANDALONE TIMER ----
let timerInterval = null, timerSeconds = 0, timerState = 'idle';

function timerFmt(s) { const p=n=>String(n).padStart(2,'0'); return `${p(Math.floor(s/3600))}:${p(Math.floor((s%3600)/60))}:${p(s%60)}`; }

function timerSetUI(state) {
  timerState = state;
  document.getElementById('timer-start-btn').style.display  = state==='idle'    ? '' : 'none';
  document.getElementById('timer-pause-btn').style.display  = state==='running' ? '' : 'none';
  document.getElementById('timer-resume-btn').style.display = state==='paused'  ? '' : 'none';
  document.getElementById('timer-stop-btn').style.display   = (state==='running'||state==='paused') ? '' : 'none';
  document.getElementById('timer-log-area').style.display   = state==='stopped' ? '' : 'none';
  const labels = { idle:'Ready', running:'Practicing…', paused:'Paused', stopped:'Session complete' };
  const colors = { idle:'var(--text3)', running:'var(--green)', paused:'var(--accent)', stopped:'var(--red)' };
  const lbl = document.getElementById('timer-status-label');
  lbl.textContent = labels[state] || '';
  lbl.style.color = colors[state] || 'var(--text3)';
  document.getElementById('timer-display').style.color = state==='paused' ? 'var(--text2)' : 'var(--accent)';
}

function timerStart()  { if(timerState!=='idle') return; timerInterval=setInterval(()=>{ timerSeconds++; document.getElementById('timer-display').textContent=timerFmt(timerSeconds); },1000); timerSetUI('running'); }
function timerPause()  { if(timerState!=='running') return; clearInterval(timerInterval); timerSetUI('paused'); }
function timerResume() { if(timerState!=='paused') return; timerInterval=setInterval(()=>{ timerSeconds++; document.getElementById('timer-display').textContent=timerFmt(timerSeconds); },1000); timerSetUI('running'); }
function timerStop()   { if(timerState!=='running'&&timerState!=='paused') return; clearInterval(timerInterval); const mins=Math.max(1,Math.round(timerSeconds/60)); document.getElementById('timer-stopped-msg').textContent=`Recorded: ${timerFmt(timerSeconds)} (${mins} min). Add a name and log it.`; timerSetUI('stopped'); }
function timerReset()  { clearInterval(timerInterval); timerSeconds=0; document.getElementById('timer-display').textContent='00:00:00'; timerSetUI('idle'); }

async function logTimerSession() {
  const name = document.getElementById('timer-session-name').value.trim() || 'Practice Session';
  const dur  = Math.max(1, Math.round(timerSeconds / 60));
  await api('POST', '/sessions', { date: todayLocal(), duration: dur, title: name, notes: 'Logged via timer.' });
  document.getElementById('timer-session-name').value = '';
  timerReset();
  await loadAll();
  alert(`Session logged: "${name}" — ${dur} minutes`);
}

// ---- LIBRARY SORT & SOURCE FILTER (Tricks and Sleights pages) ----
const LIB = {
  moves: {
    listId: 'moves-list', searchId: 'moves-search', sortId: 'moves-sort', sourceId: 'moves-source',
    countId: 'moves-lib-count', indexId: 'moves-alpha-index', prefix: 'moves-letter', noun: 'sleights',
    items: () => moves, card: m => moveCardHTML(m, true),
    searchText: m => [m.name, m.category, m.notes, m.source],
  },
  tricks: {
    listId: 'tricks-list', searchId: 'tricks-search', sortId: 'tricks-sort', sourceId: 'tricks-source',
    countId: 'tricks-lib-count', indexId: 'tricks-alpha-index', prefix: 'tricks-letter', noun: 'tricks',
    items: () => tricks, card: t => trickCardHTML(t, true),
    searchText: t => [t.name, t.type, t.notes, t.source],
  },
};
const LIB_ALL = '__all__';
const LIB_NONE = '__none__';

// Sources are free text, so "Daniel Roy", "daniel roy " and "Daniel Roy."
// count as one source.
function sourceLabel(src) { return (src || '').trim().replace(/\s+/g, ' ').replace(/[\s.]+$/, ''); }
function sourceKey(src)   { return sourceLabel(src).toLowerCase(); }

function getLibPrefs(kind) {
  try { return JSON.parse(localStorage.getItem(`lib_${kind}_prefs`) || '{}'); } catch { return {}; }
}
function saveLibPrefs(kind, prefs) {
  try { localStorage.setItem(`lib_${kind}_prefs`, JSON.stringify(prefs)); } catch { /* private mode */ }
}

// Rebuild the source dropdown from the current items, keeping the selection
// when that source still exists.
function populateSourceFilter(kind) {
  const cfg = LIB[kind];
  const select = document.getElementById(cfg.sourceId);
  if (!select) return;
  const wanted = select.dataset.ready ? select.value : (getLibPrefs(kind).source || LIB_ALL);
  const sources = new Map();
  let none = 0;
  cfg.items().forEach(it => {
    const key = sourceKey(it.source);
    if (!key) { none++; return; }
    if (!sources.has(key)) sources.set(key, { label: sourceLabel(it.source), count: 0 });
    sources.get(key).count++;
  });
  const opts = [...sources.entries()].sort((a, b) => a[1].label.localeCompare(b[1].label));
  select.innerHTML =
    `<option value="${LIB_ALL}">All sources (${cfg.items().length})</option>` +
    opts.map(([key, s]) => `<option value="${escapeHTML(key)}">${escapeHTML(s.label)} (${s.count})</option>`).join('') +
    (none ? `<option value="${LIB_NONE}">No source (${none})</option>` : '');
  select.value = [...select.options].some(o => o.value === wanted) ? wanted : LIB_ALL;

  const sort = document.getElementById(cfg.sortId);
  if (!select.dataset.ready && sort) {
    const s = getLibPrefs(kind).sort;
    if ([...sort.options].some(o => o.value === s)) sort.value = s;
  }
  select.dataset.ready = '1';
}

function refreshLibrary(kind) {
  populateSourceFilter(kind);
  applyLibrary(kind);
}

function applyLibrary(kind) {
  const cfg = LIB[kind];
  const target = document.getElementById(cfg.listId);
  if (!target) return;
  const q = document.getElementById(cfg.searchId).value.trim().toLowerCase();
  const sort = document.getElementById(cfg.sortId).value;
  const source = document.getElementById(cfg.sourceId).value;
  saveLibPrefs(kind, { sort, source });

  const all = cfg.items();
  let list = all;
  if (source === LIB_NONE) list = list.filter(it => !sourceKey(it.source));
  else if (source !== LIB_ALL) list = list.filter(it => sourceKey(it.source) === source);
  if (q) list = list.filter(it => cfg.searchText(it).some(v => (v || '').toLowerCase().includes(q)));

  const countEl = document.getElementById(cfg.countId);
  if (countEl) countEl.textContent = list.length === all.length ? '' : `Showing ${list.length} of ${all.length}`;

  if (!all.length) {
    // Nothing in the library at all: the renderer shows its empty state.
    (kind === 'moves' ? renderMoves : renderTricks)(cfg.listId, all);
    return;
  }
  if (!list.length) {
    const why = q ? `match "<strong>${escapeHTML(q)}</strong>"` : 'from this source';
    target.innerHTML = `<div class="tricks-no-results">No ${cfg.noun} ${why}${q && source !== LIB_ALL ? ' from this source' : ''}</div>`;
    buildAlphaIndexFor([], cfg.indexId, cfg.prefix);
    return;
  }
  renderLibraryGroups(cfg, target, list, sort);
}

function renderLibraryGroups(cfg, target, list, sort) {
  const byName = (a, b) => a.name.localeCompare(b.name);
  const added = (a, b) => (a.created_at || '').localeCompare(b.created_at || '') || a.id - b.id;
  let sorted, groupOf;
  if (sort === 'newest' || sort === 'oldest') {
    sorted = [...list].sort(sort === 'newest' ? (a, b) => added(b, a) : added);
    groupOf = it => {
      if (!it.created_at) return { key: '', label: 'Date unknown' };
      const d = new Date(it.created_at.slice(0, 10) + 'T12:00:00');
      return { key: it.created_at.slice(0, 7), label: d.toLocaleString('default', { month: 'long', year: 'numeric' }) };
    };
  } else if (sort === 'most' || sort === 'least') {
    const times = it => Number(it.practice_count) || 0;
    const reps = it => Number(it.rep_count) || 0;
    const dir = sort === 'most' ? -1 : 1;
    sorted = [...list].sort((a, b) => dir * (times(a) - times(b)) || dir * (reps(a) - reps(b)) || byName(a, b));
    groupOf = it => ({ key: String(times(it)), label: `${times(it)}× practised` });
  } else if (sort === 'source') {
    // Named sources A–Z, then items without a source.
    sorted = [...list].sort((a, b) => {
      const ka = sourceKey(a.source), kb = sourceKey(b.source);
      if (!ka !== !kb) return ka ? -1 : 1;
      return sourceLabel(a.source).localeCompare(sourceLabel(b.source)) || byName(a, b);
    });
    groupOf = it => sourceKey(it.source)
      ? { key: sourceKey(it.source), label: sourceLabel(it.source) }
      : { key: LIB_NONE, label: 'No source' };
  } else {
    sorted = [...list].sort(byName);
    groupOf = it => { const l = it.name[0].toUpperCase(); return { key: l, label: l }; };
  }

  const groups = [];
  sorted.forEach(it => {
    const g = groupOf(it);
    const last = groups[groups.length - 1];
    if (last && last.key === g.key) last.items.push(it);
    else groups.push({ ...g, items: [it] });
  });

  // The A–Z rail jumps to the first group starting with each letter (name
  // or source sorts only; it has nothing to point at for dates).
  const letters = [];
  const indexable = sort === 'name' || sort === 'source';
  target.innerHTML = groups.map(g => {
    const letter = (g.label[0] || '').toUpperCase();
    let id = '';
    if (indexable && g.key !== LIB_NONE && /^[A-Z]$/.test(letter) && !letters.includes(letter)) {
      letters.push(letter);
      id = ` id="${cfg.prefix}-${letter}"`;
    }
    const count = sort === 'name' ? '' : `<span class="lib-group-count">${g.items.length}</span>`;
    return `<div class="tricks-letter-heading"${id}>${escapeHTML(g.label)}${count}</div>` +
      g.items.map(cfg.card).join('');
  }).join('');
  buildAlphaIndexFor(letters, cfg.indexId, cfg.prefix);
}

// ---- IDEAS PAGE ----
const IDEAS_QUOTES = [
  { quote: "Magic is the only honest profession. A magician promises to deceive you — and he does.", author: "Karl Germain" },
  { quote: "The secret to a great trick is to practice it until you forget you're doing it.", author: "Dai Vernon" },
  { quote: "Don't perform a trick unless you can do it in your sleep.", author: "Dai Vernon" },
  { quote: "A magician who gives away the secret of an illusion is like an actor who tells the audience how the play ends.", author: "David Copperfield" },
  { quote: "Magic is not about having a trick to show, but about creating a moment people will remember.", author: "Anonymous" },
  { quote: "The hand is quicker than the eye only when the mind controls both.", author: "Tommy Wonder" },
  { quote: "Master one effect completely before you move on to the next.", author: "Slydini" },
  { quote: "Practice in front of a mirror — your toughest audience is yourself.", author: "Anonymous" },
  { quote: "Every master was once a disaster.", author: "Anonymous" },
  { quote: "Technique is the slave of expression, not the master.", author: "Tommy Wonder" },
  { quote: "The best trick is the one you feel most comfortable performing.", author: "Anonymous" },
  { quote: "Magic lives in the space between what the eye sees and what the mind believes.", author: "Anonymous" },
  { quote: "A card trick is a short story. Every false shuffle is a chapter, every revelation is the ending.", author: "Anonymous" },
  { quote: "You must unlearn what you have learned — then practise it ten thousand times.", author: "Anonymous" },
  { quote: "The audience does not applaud the sleight. They applaud the moment of wonder it creates.", author: "Juan Tamariz" },
  { quote: "If people knew how hard I had to work to gain my mastery, it would not seem so wonderful at all.", author: "Michelangelo" },
  { quote: "Do not try to create and analyse at the same time. They are different processes.", author: "John Cage" },
  { quote: "An amateur practises until he can do it right. A professional practises until he cannot do it wrong.", author: "Percy C. Buck" },
  { quote: "The magician and the pickpocket are the same artist with different intentions.", author: "Anonymous" },
  { quote: "Astonishment is not a feeling — it is a gap in reality that you put there on purpose.", author: "Anonymous" },
  { quote: "Never let them see the work. That is the whole secret of magic.", author: "Ricky Jay" },
  { quote: "The eye sees only what the mind is prepared to comprehend.", author: "Henri Bergson" },
  { quote: "Confidence is the best palming technique there is.", author: "Anonymous" },
  { quote: "The real secret of magic is that the world is still enchanted.", author: "Harris Stone" },
];

const IDEAS_TIPS = [
  { tip: "Record yourself", detail: "Film a run-through and watch it back. You'll spot leaks you never notice in a mirror." },
  { tip: "Perform for real people", detail: "Even one spectator changes everything. Test new material on friends before strangers." },
  { tip: "Slow it down", detail: "If a move feels shaky at performance speed, practise it at half speed until it's smooth." },
  { tip: "Build a set list", detail: "String three solid effects into a routine. Each one should set up the mood for the next." },
  { tip: "Study the classics", detail: "Read Royal Road, Expert at the Card Table, or Card College. The fundamentals never age." },
  { tip: "Rest your hands", detail: "Muscle memory consolidates during sleep. Short daily sessions beat marathon cramming." },
  { tip: "One at a time", detail: "Fully own one trick before adding another. Depth beats breadth in performance magic." },
  { tip: "Know your angles", detail: "Stand up and check your move from a low angle — audiences are often seated." },
  { tip: "Vary your practice", detail: "Don't always run effects in the same order. Shuffle your practice routine so every move stays fresh in isolation." },
  { tip: "Borrow a deck", detail: "Practise with unfamiliar cards regularly. Yours are worn in to your hands — a borrowed borrowed deck is a surprise every time." },
  { tip: "Script your patter", detail: "Write down exactly what you say during a trick, word for word. Then rehearse speech and sleights together." },
  { tip: "Watch the spectator, not the cards", detail: "Train yourself to look at their face during the key moment. You will learn more about your misdirection than any mirror can tell you." },
  { tip: "Time your reset", detail: "Know exactly how long it takes to reset each trick. A smooth reset mid-conversation is half the battle in close-up work." },
  { tip: "Learn the out", detail: "For every trick, know what you'll do if it goes wrong. A confident recovery looks like the plan all along." },
  { tip: "Practise standing up", detail: "Most sleights are rehearsed seated at a table. Stand up occasionally — your body mechanics change completely." },
  { tip: "Teach someone else", detail: "Explaining a sleight to a trusted friend forces you to understand it at a deeper level than solo drilling ever will." },
  { tip: "Name the feeling first", detail: "Before you pick the trick, decide what feeling you want to leave the spectator with. Wonder, unease, delight? Let that choice drive everything else." },
  { tip: "Cut your losses early", detail: "If an effect hasn't clicked after weeks of work, shelve it. Return with fresh eyes in three months — it will often make sense immediately." },
  { tip: "Study non-magic performance", detail: "Watch comedians for timing, actors for naturalness, and musicians for how they handle mistakes. The skills transfer directly." },
  { tip: "Keep a magic journal", detail: "Write a sentence after every practice session — what clicked, what didn't, what you noticed. Patterns emerge that you'd otherwise miss." },
];

const CARD_SYMBOLS = ['♠', '♥', '♦', '♣'];

// Stable symbol from an id string so it doesn't change on re-render.
function _ideaSymbol(id) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) & 0xff;
  return CARD_SYMBOLS[h % 4];
}

// ---- IDEAS: localStorage helpers ----
function getIdeasFavs() {
  try { return new Set(JSON.parse(localStorage.getItem('ideas_favs') || '[]')); }
  catch { return new Set(); }
}
function saveIdeasFavs(set) {
  localStorage.setItem('ideas_favs', JSON.stringify([...set]));
}
function getIdeasCustom() {
  try { return JSON.parse(localStorage.getItem('ideas_custom') || '[]'); }
  catch { return []; }
}
function saveIdeasCustom(arr) {
  localStorage.setItem('ideas_custom', JSON.stringify(arr));
}
// Edits to built-in items, keyed by id, and ids of built-ins the user deleted.
function getIdeasOverrides() {
  try { return JSON.parse(localStorage.getItem('ideas_overrides') || '{}'); }
  catch { return {}; }
}
function saveIdeasOverrides(obj) {
  localStorage.setItem('ideas_overrides', JSON.stringify(obj));
}
function getIdeasHidden() {
  try { return new Set(JSON.parse(localStorage.getItem('ideas_hidden') || '[]')); }
  catch { return new Set(); }
}
function saveIdeasHidden(set) {
  localStorage.setItem('ideas_hidden', JSON.stringify([...set]));
}

// Built-in items with the user's edits applied and deleted ones removed.
function ideasBuiltInsResolved(builtIns) {
  const overrides = getIdeasOverrides();
  const hidden = getIdeasHidden();
  return builtIns.filter(it => !hidden.has(it.id)).map(it => ({ ...it, ...(overrides[it.id] || {}) }));
}

function findIdeaItem(id) {
  const custom = getIdeasCustom().find(c => c.id === id);
  if (custom) return custom;
  return ideasBuiltInsResolved(_ideasBuiltIns || []).find(it => it.id === id);
}

// Built-in items shuffled once per session and reused on re-renders.
let _ideasBuiltIns = null;

function ideaCardHTML(item, isFav) {
  const id = item.id;
  const favCls = isFav ? ' active' : '';
  const favTitle = isFav ? 'Remove from favourites' : 'Add to favourites';
  const favIcon = isFav ? '★' : '☆';
  const favBtn = `<div class="idea-actions">
      <button class="idea-action-btn idea-edit-btn" onclick="event.stopPropagation();editIdea('${id}')" title="Edit">✎</button>
      <button class="idea-action-btn idea-delete-btn" onclick="event.stopPropagation();deleteIdea('${id}')" title="Delete">✕</button>
      <button class="idea-fav-btn${favCls}" data-fav-id="${id}" onclick="event.stopPropagation();toggleIdeasFav('${id}')" title="${favTitle}">${favIcon}</button>
    </div>`;

  if (item.type === 'tip') {
    return `<div class="idea-card idea-tip" data-idea-id="${id}">
      ${favBtn}
      <div class="idea-tip-label">Tip</div>
      <div class="idea-tip-title">${escapeHTML(item.tip)}</div>
      <div class="idea-tip-detail">${escapeHTML(item.detail)}</div>
    </div>`;
  }
  return `<div class="idea-card idea-quote" data-idea-id="${id}">
    ${favBtn}
    <div class="idea-symbol">${_ideaSymbol(id)}</div>
    <blockquote class="idea-text">"${escapeHTML(item.quote)}"</blockquote>
    <div class="idea-author">— ${escapeHTML(item.author || 'Anonymous')}</div>
  </div>`;
}

function renderIdeas() {
  const grid = document.getElementById('ideas-grid');
  if (!grid) return;
  if (!_ideasBuiltIns) {
    _ideasBuiltIns = [
      ...IDEAS_QUOTES.map((q, i) => ({ ...q, id: `q${i}`, type: 'quote' })),
      ...IDEAS_TIPS.map((t, i)   => ({ ...t, id: `t${i}`, type: 'tip'   })),
    ].sort(() => Math.random() - 0.5);
  }
  const favs   = getIdeasFavs();
  const custom = getIdeasCustom();
  const all    = [...custom, ...ideasBuiltInsResolved(_ideasBuiltIns)];
  grid.innerHTML = all.map(item => ideaCardHTML(item, favs.has(item.id))).join('');
}

function toggleIdeasFav(id) {
  const favs = getIdeasFavs();
  if (favs.has(id)) favs.delete(id); else favs.add(id);
  saveIdeasFavs(favs);
  const isFav = favs.has(id);
  const btn = document.querySelector(`.idea-fav-btn[data-fav-id="${id}"]`);
  if (btn) {
    btn.classList.toggle('active', isFav);
    btn.title = isFav ? 'Remove from favourites' : 'Add to favourites';
    btn.textContent = isFav ? '★' : '☆';
  }
  renderIdeasNav();
}

function addIdeaQuote() {
  const quoteEl  = document.getElementById('ideas-new-quote');
  const authorEl = document.getElementById('ideas-new-author');
  const quote = quoteEl.value.trim();
  if (!quote) return;
  const id   = `c${Date.now()}`;
  const item = { id, type: 'quote', quote, author: authorEl.value.trim() || 'You' };
  const custom = getIdeasCustom();
  custom.unshift(item);
  saveIdeasCustom(custom);
  quoteEl.value  = '';
  authorEl.value = '';
  renderIdeas();
}

function editIdea(id) {
  const card = document.querySelector(`.idea-card[data-idea-id="${id}"]`);
  const item = findIdeaItem(id);
  if (!card || !item) return;
  const isTip = item.type === 'tip';
  card.classList.add('editing');
  card.innerHTML = `
    <div class="idea-tip-label" style="color:var(--text3)">Editing ${isTip ? 'tip' : 'quote'}</div>
    <textarea class="idea-edit-main" rows="${isTip ? 2 : 3}" placeholder="${isTip ? 'Tip' : 'Quote'}">${escapeHTML(isTip ? item.tip : item.quote)}</textarea>
    ${isTip
      ? `<textarea class="idea-edit-sub" rows="3" placeholder="Detail">${escapeHTML(item.detail || '')}</textarea>`
      : `<input type="text" class="idea-edit-sub" placeholder="Who said it?" value="${escapeHTML(item.author || '')}">`}
    <div class="idea-edit-buttons">
      <button class="btn btn-sm" onclick="cancelIdeaEdit('${id}')">Cancel</button>
      <button class="btn btn-primary btn-sm" onclick="saveIdeaEdit('${id}')">Save</button>
    </div>`;
  card.onkeydown = (e) => {
    if (e.key === 'Escape') cancelIdeaEdit(id);
    else if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) saveIdeaEdit(id);
  };
  const main = card.querySelector('.idea-edit-main');
  main.focus();
  main.setSelectionRange(main.value.length, main.value.length);
}

function replaceIdeaCard(id) {
  const card = document.querySelector(`.idea-card[data-idea-id="${id}"]`);
  const item = findIdeaItem(id);
  if (!card) return;
  if (!item) { card.remove(); return; }
  card.outerHTML = ideaCardHTML(item, getIdeasFavs().has(id));
}

function cancelIdeaEdit(id) {
  replaceIdeaCard(id);
}

function saveIdeaEdit(id) {
  const card = document.querySelector(`.idea-card[data-idea-id="${id}"]`);
  const item = findIdeaItem(id);
  if (!card || !item) return;
  const main = card.querySelector('.idea-edit-main').value.trim();
  const sub  = card.querySelector('.idea-edit-sub').value.trim();
  if (!main) { card.querySelector('.idea-edit-main').focus(); return; }
  const changes = item.type === 'tip' ? { tip: main, detail: sub } : { quote: main, author: sub || 'Anonymous' };

  const custom = getIdeasCustom();
  const idx = custom.findIndex(c => c.id === id);
  if (idx >= 0) {
    custom[idx] = { ...custom[idx], ...changes };
    saveIdeasCustom(custom);
  } else {
    const overrides = getIdeasOverrides();
    overrides[id] = changes;
    saveIdeasOverrides(overrides);
  }
  replaceIdeaCard(id);
  renderIdeasNav();
}

async function deleteIdea(id) {
  const item = findIdeaItem(id);
  if (!item) return;
  const label = item.type === 'tip' ? 'tip' : 'quote';
  const ok = await appConfirm(`This ${label} will be removed from your Ideas.`, { title: `Delete ${label}?`, okLabel: 'Delete' });
  if (!ok) return;

  const custom = getIdeasCustom();
  if (custom.some(c => c.id === id)) {
    saveIdeasCustom(custom.filter(c => c.id !== id));
  } else {
    const hidden = getIdeasHidden();
    hidden.add(id);
    saveIdeasHidden(hidden);
  }
  const favs = getIdeasFavs();
  if (favs.delete(id)) saveIdeasFavs(favs);

  const card = document.querySelector(`.idea-card[data-idea-id="${id}"]`);
  if (card) card.remove();
  renderIdeasNav();
}

function toggleIdeasForm() {
  const f = document.getElementById('ideas-add-form');
  if (f) f.style.display = f.style.display === 'none' ? '' : 'none';
}

function renderIdeasNav() {
  const container = document.getElementById('ideas-nav-favs');
  if (!container) return;
  const favs = getIdeasFavs();
  if (!favs.size) { container.innerHTML = ''; return; }
  // Build lookup across all sources
  const lookup = new Map();
  const builtIns = ideasBuiltInsResolved([
    ...IDEAS_QUOTES.map((q, i) => ({ ...q, id: `q${i}`, type: 'quote' })),
    ...IDEAS_TIPS.map((t, i)   => ({ ...t, id: `t${i}`, type: 'tip'   })),
  ]);
  builtIns.forEach(it => lookup.set(it.id, it.type === 'tip'
    ? { text: it.tip,   author: it.detail, type: 'tip'   }
    : { text: it.quote, author: it.author, type: 'quote' }));
  getIdeasCustom().forEach(c  => lookup.set(c.id,    { text: c.quote,  author: c.author,  type: 'quote' }));
  container.innerHTML = [...favs].map(id => {
    const item = lookup.get(id);
    if (!item || !item.text) return '';
    const isTip = item.type === 'tip';
    const body = isTip
      ? `<div class="fav-widget-tip-title">${escapeHTML(item.text)}</div>
         <div class="fav-widget-tip-detail">${escapeHTML(item.author || '')}</div>`
      : `<div class="fav-widget-quote">"${escapeHTML(item.text)}"</div>
         <div class="fav-widget-author">— ${escapeHTML(item.author || 'Anonymous')}</div>`;
    return `<div class="fav-widget${isTip ? ' fav-widget-tip' : ''}" onclick="nav('ideas')">${body}</div>`;
  }).filter(Boolean).join('');
}

// ---- THEMES ----
const THEMES = ['default', 'miami', 'matrix', 'future'];

function setTheme(name) {
  if (!THEMES.includes(name)) name = 'default';
  if (name === 'default') {
    document.documentElement.removeAttribute('data-theme');
  } else {
    document.documentElement.setAttribute('data-theme', name);
  }
  localStorage.setItem('theme', name);
  document.querySelectorAll('.theme-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.theme === name);
  });
}

// ---- INIT ----
tickClock();
setInterval(tickClock, 30 * 1000);
loadAll();
api('GET', '/auth/me').then(u => {
  if (u) document.getElementById('account-username').textContent = u.username;
});
renderIdeasNav();
setTheme(localStorage.getItem('theme') || 'default');
