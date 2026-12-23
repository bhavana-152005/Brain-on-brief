const API = '';
const APP_URLS = {
  canva: 'https://www.canva.com/',
  instagram: 'https://www.instagram.com/',
  notion: 'https://www.notion.so/',
  figma: 'https://www.figma.com/',
  'adobe fresco': 'https://www.adobe.com/products/fresco.html'
};
const STORE = { spaces: 'second-brain-spaces-v1', shortcuts: 'second-brain-shortcuts-v1' };
const REMINDER_STORE = { dismissed: 'bob-dismissed-reminders-v1', notified: 'bob-notified-reminders-v1' };
const CONTACT_STORE = 'bob-reminder-contact-v1';
const NOTIFICATION_STORE = 'bob-notification-preferences-v1';
const DEFAULT_NOTIFICATIONS = { push: true, email: false, sms: false, whatsapp: false };
const AUTO_COMPLETE_KEY = 'bob-auto-complete-projects-v1';
const PROFILE_KEY = 'bob-profile-name-v1';
const APPEARANCE_KEY = 'bob-appearance-v1';
const DOMAIN_KEY = 'bob-active-domain-v1';
const APP_NOTICE_KEY = 'bob-app-pricing-notices-v1';
const CHAT_HISTORY_KEY = 'bob-chat-history-v1';
let activeRecognition = null;
let authLockoutInterval = null;
const GUEST_KEY = 'bob-guest-mode';
const SIGNIN_ERRORS = {
  google_unavailable: "Google sign-in isn't available right now. Please use another way to sign in.",
  google_failed: 'Google sign-in could not be completed. Please try again or use another way to sign in.',
  expired: 'That Google sign-in expired. Please try again.'
};
let pendingAppLaunch = null;
let restoringChatHistory = false;
const state = {
  notes: [],
  tasks: [],
  spaces: readStore(STORE.spaces, []),
  shortcuts: readStore(STORE.shortcuts, []),
  appCatalog: {},
  seenAppNotices: readStore(APP_NOTICE_KEY, []),
  activeView: 'home',
  activeSpace: 'All your work',
  activeDomain: localStorage.getItem(DOMAIN_KEY) === 'workspace' ? 'workspace' : 'personal',
  busy: false,
  speakReplies: false,
  autoCompleteParent: localStorage.getItem(AUTO_COMPLETE_KEY) === 'true',
  profileName: loadProfileName(),
  profileEmail: '',
  contactEmail: '',
  contactPhone: '',
  messagingConsent: false,
  notifications: { ...DEFAULT_NOTIFICATIONS },
  hasAccount: false,
  signInMethod: '',
  guest: false,
  authRequired: false,
  appearance: loadAppearance(),
  dismissedReminders: readStore(REMINDER_STORE.dismissed, []),
  notifiedReminders: readStore(REMINDER_STORE.notified, []),
  config: { model_enabled: false, push_ready: false, email_ready: false, sms_ready: false, whatsapp_ready: false, vapid_public_key: '' },
  pendingTaskId: null,
  pendingImplicitApp: null,
  reminderTimer: null
};

function loadAppearance() {
  try {
    const saved = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || '{}');
    return {
      theme: ['violet', 'rose', 'cyan'].includes(saved.theme) ? saved.theme : 'violet',
      background: ['nebula', 'black', 'plum'].includes(saved.background) ? saved.background : 'nebula',
      reduceMotion: saved.reduceMotion === true
    };
  } catch {
    return { theme: 'violet', background: 'nebula', reduceMotion: false };
  }
}

function applyAppearance() {
  const root = document.documentElement;
  root.dataset.theme = state.appearance.theme;
  root.dataset.background = state.appearance.background;
  root.dataset.reduceMotion = String(state.appearance.reduceMotion);
  const theme = document.getElementById('theme-choice');
  const background = document.getElementById('background-choice');
  const motion = document.getElementById('motion-choice');
  if (theme) theme.value = state.appearance.theme;
  if (background) background.value = state.appearance.background;
  if (motion) motion.checked = state.appearance.reduceMotion;
}

function saveAppearance() {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(state.appearance));
    applyAppearance();
  } catch (error) {
    toast(`Couldn't save your appearance settings: ${error.message}`, true);
  }
}

function readStore(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return Array.isArray(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function readObjectStore(key, fallback) {
  try {
    const value = JSON.parse(localStorage.getItem(key) || 'null');
    return value && typeof value === 'object' && !Array.isArray(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function loadProfileName() {
  try {
    return (localStorage.getItem(PROFILE_KEY) || '').trim().slice(0, 60);
  } catch {
    return '';
  }
}

function saveStore(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

async function request(path, options) {
  if (state.guest && !options) {
    if (path === '/notes') return { notes: [] };
    if (path === '/tasks') return { tasks: [] };
  }
  const response = await fetch(`${API}/api${path}`, options);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const needsAccount = state.guest && response.status === 401;
    const error = new Error(needsAccount
      ? 'Sign in or create an account to save notes and tasks.'
      : data.error || `Request failed (${response.status})`);
    error.status = response.status;
    error.retryAfter = Number(response.headers.get('Retry-After')) || 300;
    throw error;
  }
  return data;
}

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

function toast(message, isError) {
  const item = document.createElement('div');
  item.className = `toast${isError ? ' error' : ''}`;
  item.textContent = message;
  document.getElementById('toast-region').append(item);
  window.setTimeout(() => item.remove(), 3500);
}

function renderProfile() {
  const name = state.profileName.trim();
  document.getElementById('greeting').innerHTML = `Hey, <em>${escapeHtml(name || 'there')}.</em>`;
  document.getElementById('welcome-message-text').textContent =
    `Hi${name ? ` ${name}` : ''}! I'm BOB — Brain On Brief. We can have a casual chat, explore a curious question, talk through what's on your mind, or organize your next project step.`;
  document.getElementById('workspace-name').textContent = name ? `${name}'s ${state.activeDomain}` : `${state.activeDomain[0].toUpperCase()}${state.activeDomain.slice(1)} space`;
  document.getElementById('workspace-domain-label').textContent = `${state.activeDomain[0].toUpperCase()}${state.activeDomain.slice(1)} domain`;
  document.getElementById('workspace-switcher').setAttribute(
    'aria-label',
    `Switch to ${state.activeDomain === 'personal' ? 'workspace' : 'personal'} domain`
  );
  const avatar = document.getElementById('profile-button');
  avatar.textContent = Array.from(name)[0] || 'B';
  avatar.setAttribute('aria-label', name ? `Profile: ${name}` : 'Set profile name');
}

function renderContactSummary() {
  const contacts = [state.contactEmail, state.contactPhone].filter(Boolean).join(' · ');
  document.getElementById('settings-contact-summary').textContent = contacts || 'Add an email or phone number for task reminders.';
}

function renderChannelReadiness() {
  const channels = [
    ['Phone/browser push', state.config.push_ready],
    ['Email (Resend)', state.config.email_ready],
    ['SMS (Twilio)', state.config.sms_ready],
    ['WhatsApp (Twilio)', state.config.whatsapp_ready]
  ];
  const list = document.getElementById('settings-channel-status');
  list.replaceChildren(...channels.map(([name, ready]) => {
    const item = document.createElement('li');
    item.textContent = `${name}: ${ready ? 'provider configured' : 'not configured'}`;
    return item;
  }));
}

function populateProfileForm() {
  document.getElementById('profile-name').value = state.profileName;
  document.getElementById('profile-notification-email').value = state.contactEmail;
  document.getElementById('profile-phone-number').value = state.contactPhone;
  document.getElementById('messaging-consent').checked = state.messagingConsent;
  for (const channel of Object.keys(DEFAULT_NOTIFICATIONS)) {
    document.getElementById(`notify-${channel}`).checked = Boolean(state.notifications[channel]);
  }
}

function profileSettingsPayload() {
  return {
    display_name: document.getElementById('profile-name').value.trim(),
    notification_email: document.getElementById('profile-notification-email').value.trim(),
    phone_number: document.getElementById('profile-phone-number').value.trim(),
    messaging_consent: document.getElementById('messaging-consent').checked,
    notifications: Object.fromEntries(Object.keys(DEFAULT_NOTIFICATIONS).map(channel => [
      channel, document.getElementById(`notify-${channel}`).checked
    ]))
  };
}

async function persistProfileSettings(profile) {
  if (state.hasAccount) {
    return request('/profile', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(profile)
    });
  }
  if (profile.display_name) localStorage.setItem(PROFILE_KEY, profile.display_name);
  localStorage.setItem(CONTACT_STORE, JSON.stringify({
    email: profile.notification_email,
    phone: profile.phone_number,
    messagingConsent: profile.messaging_consent
  }));
  localStorage.setItem(NOTIFICATION_STORE, JSON.stringify(profile.notifications));
  return {
    display_name: profile.display_name,
    notification_email: profile.notification_email,
    phone_number: profile.phone_number,
    messaging_consent: profile.messaging_consent,
    notifications: profile.notifications
  };
}

function setView(view) {
  state.activeView = view;
  document.querySelectorAll('.nav-item[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  document.querySelector('.content-layout').hidden = view !== 'home';
  document.getElementById('tasks-view').hidden = view !== 'tasks';
  document.getElementById('knowledge-view').hidden = view !== 'knowledge';
  document.getElementById('settings-view').hidden = view !== 'settings';
  document.getElementById('breadcrumb-current').textContent = view === 'home' ? 'Home' : view === 'tasks' ? 'Tasks' : view === 'knowledge' ? 'Knowledge' : 'Settings';
  if (view === 'tasks') renderTasks();
  if (view === 'knowledge') renderKnowledge();
}

function setActiveDomain(domain) {
  state.activeDomain = domain;
  localStorage.setItem(DOMAIN_KEY, domain);
  document.querySelectorAll('[data-domain]').forEach(item => {
    const active = item.dataset.domain === domain;
    item.classList.toggle('selected', active);
    item.setAttribute('aria-pressed', String(active));
  });
  renderProfile();
  renderTasks();
}

function tasksInSpace() {
  const domainTasks = state.tasks.filter(task => (task.domain || 'personal') === state.activeDomain);
  return state.activeSpace === 'All your work' ? domainTasks : domainTasks.filter(task => task.space === state.activeSpace);
}

function dateTimeLabel(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function reminderKey(task) {
  return `${task.id}:${task.remind_at}`;
}

function estimateLabel(minutes) {
  if (!minutes) return '';
  const hours = Math.floor(minutes / 60);
  const remainder = minutes % 60;
  return hours ? `${hours}h${remainder ? ` ${remainder}m` : ''}` : `${remainder}m`;
}

// Suggested tasks stay between these local hours; the rest continue the next day.
const PLAN_DAY_START_HOUR = 8;
const PLAN_DAY_END_HOUR = 22;

function assignTimeSlots(plan, { withinDay = false } = {}) {
  let cursor = new Date();
  cursor.setMinutes(Math.floor(cursor.getMinutes() / 15) * 15 + 15, 0, 0);
  const atHour = (date, hour, addDays = 0) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate() + addDays, hour);
  plan.forEach(item => {
    if (withinDay) {
      const dayStart = atHour(cursor, PLAN_DAY_START_HOUR);
      if (cursor < dayStart) cursor = dayStart;
      const finish = cursor.getTime() + item.duration * 60_000;
      if (cursor > dayStart && finish > atHour(cursor, PLAN_DAY_END_HOUR).getTime()) {
        cursor = atHour(cursor, PLAN_DAY_START_HOUR, 1);
      }
    }
    item.start = new Date(cursor);
    cursor = new Date(cursor.getTime() + item.duration * 60_000);
    item.end = new Date(cursor);
  });
  return plan;
}

function timeSlotLabel(start, end) {
  const time = date => date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const day = date => date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const startDay = start.toDateString() === new Date().toDateString() ? '' : `${day(start)}, `;
  const endDay = end.toDateString() === start.toDateString() ? '' : `${day(end)}, `;
  return `${startDay}${time(start)}–${endDay}${time(end)}`;
}

function taskUrgency(task) {
  const base = { low: 0, normal: 20, high: 40, urgent: 60 }[task.priority] ?? 20;
  if (!task.due_at) return base;
  const remaining = new Date(task.due_at).getTime() - Date.now();
  if (remaining <= 0) return base + 100;
  if (remaining <= 60 * 60 * 1000) return base + 80;
  if (remaining <= 24 * 60 * 60 * 1000) return base + 60;
  if (remaining <= 72 * 60 * 60 * 1000) return base + 40;
  return base + 10;
}

function orderedTasks(tasks) {
  return [...tasks].sort((a, b) => taskUrgency(b) - taskUrgency(a) ||
    (a.due_at ? new Date(a.due_at).getTime() : Infinity) - (b.due_at ? new Date(b.due_at).getTime() : Infinity));
}

function subtaskMarkup(task, subtask) {
  const appName = subtask.app_name || '';
  return `<div class="subtask-row${subtask.done ? ' done' : ''}">
    <button class="task-check${subtask.done ? ' checked' : ''}" data-toggle-subtask="${escapeHtml(subtask.id)}" data-task-id="${escapeHtml(task.id)}" type="button" aria-label="${subtask.done ? 'Reopen' : 'Complete'} subtask">${subtask.done ? '✓' : ''}</button>
    <div class="subtask-content"><div class="subtask-title">${escapeHtml(subtask.title)}</div>
      ${subtask.notes ? `<p>${escapeHtml(subtask.notes)}</p>` : ''}
      ${appName ? `<button class="subtask-app-link" data-subtask-open="${escapeHtml(subtask.id)}" data-task-id="${escapeHtml(task.id)}" type="button">↗ Open ${escapeHtml(appName)}</button>` : ''}
    </div>
  </div>`;
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function taskMarkup(task) {
  const subtasks = Array.isArray(task.subtasks) ? task.subtasks : [];
  const attachments = Array.isArray(task.attachments) ? task.attachments : [];
  const completed = subtasks.filter(subtask => subtask.done).length;
  return `<article class="project-task${task.done ? ' done' : ''}">
    <div class="project-task-heading">
      <button class="task-check main-task-check${task.done ? ' checked' : ''}" data-toggle-task="${escapeHtml(task.id)}" type="button" aria-label="${task.done ? 'Reopen' : 'Complete'} task">${task.done ? '✓' : ''}</button>
      <div class="project-task-title"><h3>${escapeHtml(task.title)}</h3><span>${escapeHtml(task.space || 'Personal')}</span><small class="domain-label">${escapeHtml(task.domain || 'personal')}</small><small class="priority-label priority-${escapeHtml(task.priority || 'normal')}">${escapeHtml(task.priority || 'normal')}</small>${task.estimated_minutes ? `<small class="estimate-label">Est. ${escapeHtml(estimateLabel(task.estimated_minutes))}</small>` : ''}</div>
      ${task.due_at ? `<span class="due-label" title="Task due date and time">Due ${escapeHtml(dateTimeLabel(task.due_at))}</span>` : ''}
      ${task.remind_at ? `<span class="reminder-label" title="Scheduled reminder">◷ ${escapeHtml(dateTimeLabel(task.remind_at))}</span>` : ''}
      <button class="delete-task" data-delete-task="${escapeHtml(task.id)}" type="button" aria-label="Delete task">×</button>
    </div>
    ${task.notes ? `<p class="project-task-notes">${escapeHtml(task.notes)}</p>` : ''}
    <div class="task-attachments"><div class="subtasks-heading"><span>FILES <b>${attachments.length}</b></span><button class="add-subtask-button" data-attach-files="${escapeHtml(task.id)}" type="button">＋ Attach files</button></div>
      ${attachments.map(file => `<div class="task-file-row"><a href="/api/attachments/${encodeURIComponent(file.id)}" download><span class="file-type-icon">▤</span><span class="file-name">${escapeHtml(file.name)}</span><small>${escapeHtml(formatFileSize(file.size))}</small></a><button class="remove-file" data-remove-file="${escapeHtml(file.id)}" type="button" aria-label="Remove ${escapeHtml(file.name)}">×</button></div>`).join('')}
    </div>
    <div class="subtasks-heading"><span>SUBTASKS <b>${completed}/${subtasks.length}</b></span><button class="add-subtask-button" data-add-subtask="${escapeHtml(task.id)}" type="button">＋ Add step</button></div>
    <div class="subtask-list">${subtasks.map(subtask => subtaskMarkup(task, subtask)).join('') || '<p class="no-subtasks">Add app links, requirements, and notes for the steps in this task.</p>'}</div>
  </article>`;
}

function renderTasks() {
  const domainTasks = state.tasks.filter(task => (task.domain || 'personal') === state.activeDomain);
  const openCount = domainTasks.filter(task => !task.done).length;
  document.getElementById('task-count').textContent = String(openCount);
  const scopedTasks = tasksInSpace();
  const doneCount = scopedTasks.filter(task => task.done).length;
  document.getElementById('task-progress-text').textContent = `${doneCount} / ${scopedTasks.length}`;
  document.getElementById('task-progress-bar').style.width = `${scopedTasks.length ? doneCount / scopedTasks.length * 100 : 0}%`;
  const preview = document.getElementById('task-preview');
  const visible = orderedTasks(scopedTasks.filter(task => !task.done)).slice(0, 3);
  preview.innerHTML = visible.length ? visible.map(task => `<div class="preview-task"><button class="task-check" data-toggle-task="${escapeHtml(task.id)}" type="button" aria-label="Complete task"></button><span class="task-name">${escapeHtml(task.title)}</span>${task.due_at ? `<small>${escapeHtml(dateTimeLabel(task.due_at))}</small>` : task.remind_at ? `<small>${escapeHtml(dateTimeLabel(task.remind_at))}</small>` : ''}</div>`).join('') :
    `<div class="preview-task"><span class="task-check" aria-hidden="true"></span><span class="task-name">${scopedTasks.length ? 'All caught up. Nice work.' : 'Your next steps will show up here.'}</span></div>`;
  const allTasks = document.getElementById('all-tasks-list');
  const completedTasks = domainTasks.filter(task => task.done);
  const activeTasks = orderedTasks(domainTasks.filter(task => !task.done));
  allTasks.innerHTML = activeTasks.length ? activeTasks.map(taskMarkup).join('') :
    `<div class="empty-task-list">${completedTasks.length ? 'Every quest complete. You reached your destination!' : 'Your task list is a blank page. Capture a thought, then break it into steps.'}</div>`;
  if (completedTasks.length) {
    allTasks.insertAdjacentHTML('beforeend', `<details class="completed-quests" open><summary>Completed quests <b>${completedTasks.length}</b><span>Look how far you’ve come</span></summary><div class="completed-quest-list">${completedTasks.map(taskMarkup).join('')}</div></details>`);
  }
  document.getElementById('all-task-summary').textContent = domainTasks.length ? `${openCount} open · ${domainTasks.length - openCount} completed · ${state.activeDomain} domain` : `Nothing in your ${state.activeDomain} domain yet.`;
  renderQuestProgress();
  document.getElementById('auto-complete-parent').checked = state.autoCompleteParent;
}

function renderQuestProgress() {
  const domainTasks = state.tasks.filter(task => (task.domain || 'personal') === state.activeDomain);
  const total = domainTasks.length;
  const completed = domainTasks.filter(task => task.done).length;
  const percent = total ? Math.round(completed / total * 100) : 0;
  const subtaskXp = state.tasks.reduce((sum, task) => sum + (task.subtasks || []).filter(step => step.done).length * 10, 0);
  const xp = state.tasks.filter(task => task.done).length * 50 + subtaskXp;
  const level = Math.floor(xp / 100) + 1;
  document.getElementById('quest-progress-text').textContent = `${completed} / ${total} tasks`;
  document.getElementById('quest-progress-bar').style.width = `${percent}%`;
  document.querySelector('.quest-progress-track').setAttribute('aria-valuenow', String(percent));
  document.getElementById('quest-xp').textContent = String(xp);
  document.getElementById('quest-level').textContent = `LEVEL ${level}`;
  document.getElementById('quest-title').textContent = total > 0 && completed === total
    ? 'Destination reached!'
    : total > 0 ? 'One step closer to your destination.' : 'Your next destination is waiting.';
  document.getElementById('quest-message').textContent = total > 0 && completed === total
    ? `All ${total} ${total === 1 ? 'task is' : 'tasks are'} complete. Take a moment to celebrate your progress.`
    : total > 0 ? 'Every checked task moves your journey forward. Small wins count.'
      : 'Capture a task to begin your journey.';
}

function renderKnowledge(query) {
  const normalized = (query || '').trim().toLowerCase();
  const notes = normalized ? state.notes.filter(note => `${note.title} ${note.content} ${note.space}`.toLowerCase().includes(normalized)) : state.notes;
  document.getElementById('knowledge-grid').innerHTML = notes.map(note => `<article class="knowledge-card"><div class="knowledge-card-top"><span class="knowledge-tag">${escapeHtml(note.space || 'Personal')}</span><span class="knowledge-date">${escapeHtml(formatDate(note.created_at))}</span></div><h3>${escapeHtml(note.title)}</h3><p>${escapeHtml(note.content)}</p></article>`).join('');
  document.getElementById('knowledge-empty').classList.toggle('visible', notes.length === 0);
  const emptyTitle = document.querySelector('#knowledge-empty h2');
  const emptyText = document.querySelector('#knowledge-empty p');
  if (state.notes.length === 0) {
    emptyTitle.textContent = 'Your brain is ready for its first note';
    emptyText.textContent = 'Save an idea, upload a file, or add notes from a project. I’ll use them to give you more personal answers.';
  } else if (notes.length === 0) {
    emptyTitle.textContent = 'No notes match that search';
    emptyText.textContent = 'Try a different word or clear your search.';
  }
}

function formatDate(value) {
  if (!value) return 'Just now';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? 'Just now' : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function renderSpaces() {
  const list = document.getElementById('space-list');
  const builtIns = [
    { name: 'All your work', dot: 'dot-violet' },
    { name: 'Instagram', dot: 'dot-coral' },
    { name: 'Product studio', dot: 'dot-blue' },
    { name: 'Life & learning', dot: 'dot-green' }
  ];
  list.innerHTML = builtIns.map(space => `<button class="space-item${state.activeSpace === space.name ? ' selected' : ''}" data-space="${escapeHtml(space.name)}" type="button"><span class="space-dot ${space.dot}"></span> ${escapeHtml(space.name)}</button>`).join('') +
    state.spaces.map((space, index) => `<button class="space-item${state.activeSpace === space ? ' selected' : ''}" data-space="${escapeHtml(space)}" type="button"><span class="space-dot ${['dot-violet', 'dot-coral', 'dot-blue', 'dot-green'][index % 4]}"></span> ${escapeHtml(space)}</button>`).join('');
}

function updateTodayDate() {
  document.getElementById('today-date').textContent = new Date().toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  }).toUpperCase();
}

function scheduleDateRefresh() {
  const now = new Date();
  const nextDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
  window.setTimeout(() => {
    updateTodayDate();
    scheduleDateRefresh();
  }, nextDay.getTime() - now.getTime());
}

updateTodayDate();
scheduleDateRefresh();
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) updateTodayDate();
});

function showModal(id) {
  const modal = document.getElementById(id);
  if (modal.showModal) modal.showModal();
  else modal.setAttribute('open', '');
}

function hideModal(modal) {
  if (modal.close) modal.close();
  else modal.removeAttribute('open');
}

async function saveNote(title, content, space, source) {
  const note = await request('/notes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, content, space, source })
  });
  document.getElementById('voice-input').addEventListener('click', toggleDictation);
  document.getElementById('speak-toggle').addEventListener('click', event => {
    state.speakReplies = !state.speakReplies;
    event.currentTarget.setAttribute('aria-pressed', String(state.speakReplies));
    event.currentTarget.textContent = `◖ Read replies: ${state.speakReplies ? 'on' : 'off'}`;
    if (!state.speakReplies && 'speechSynthesis' in window) window.speechSynthesis.cancel();
  });
  state.notes.unshift(note);
  renderKnowledge(document.getElementById('knowledge-search').value);
  return note;
}

async function createTask(title, space, notes, remindAt, estimatedMinutes, metadata = {}) {
  const task = await request('/tasks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title,
      space,
      notes,
      remind_at: remindAt,
      due_at: metadata.dueAt || null,
      estimated_minutes: estimatedMinutes,
      priority: metadata.priority || 'normal',
      domain: metadata.domain || state.activeDomain
    })
  });
  state.tasks.unshift(task);
  renderTasks();
  return task;
}

async function updateTask(taskId, changes) {
  const updated = await request(`/tasks/${encodeURIComponent(taskId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes)
  });
  state.tasks = state.tasks.map(task => task.id === taskId ? updated : task);
  renderTasks();
}

async function deleteTask(taskId) {
  await request(`/tasks/${encodeURIComponent(taskId)}`, { method: 'DELETE' });
  state.tasks = state.tasks.filter(task => task.id !== taskId);
  renderTasks();
}

function showStickyReminder(task) {
  const key = reminderKey(task);
  const region = document.getElementById('sticky-reminders');
  if (Array.from(region.querySelectorAll('[data-reminder-key]')).some(card => card.dataset.reminderKey === key)) return;
  const card = document.createElement('section');
  card.className = 'sticky-reminder';
  card.dataset.reminderKey = key;
  card.dataset.reminderTask = task.id;
  const eyebrow = document.createElement('span');
  eyebrow.className = 'sticky-kicker';
  eyebrow.textContent = 'BOB · SCHEDULED NOW';
  const title = document.createElement('h2');
  title.textContent = task.title;
  const detail = document.createElement('p');
  detail.textContent = `${task.estimated_minutes ? `Planned ${estimateLabel(task.estimated_minutes)} · ` : ''}${task.notes || 'A task you asked BOB to remind you about.'}`;
  const actions = document.createElement('div');
  actions.className = 'sticky-actions';
  actions.innerHTML = `<button type="button" data-reminder-snooze="${escapeHtml(task.id)}">Snooze 10m</button><button type="button" data-reminder-done="${escapeHtml(task.id)}">Done</button><button type="button" data-reminder-dismiss="${escapeHtml(key)}" aria-label="Dismiss reminder">×</button>`;
  card.append(eyebrow, title, detail, actions);
  region.append(card);
}

function removeStickyReminder(taskId) {
  document.querySelectorAll('[data-reminder-task]').forEach(card => {
    if (card.dataset.reminderTask === taskId) card.remove();
  });
}

async function checkReminders() {
  try {
    const data = await request('/tasks');
    state.tasks = data.tasks;
    renderTasks();
    const now = Date.now();
    const due = state.tasks.filter(task => !task.done && task.remind_at && new Date(task.remind_at).getTime() <= now);
    const activeKeys = new Set(due.map(reminderKey));
    document.querySelectorAll('[data-reminder-task]').forEach(card => {
      if (!activeKeys.has(card.dataset.reminderKey)) card.remove();
    });
    for (const task of due) {
      const key = reminderKey(task);
      if (!state.dismissedReminders.includes(key)) showStickyReminder(task);
      if (state.notifications.push && !state.notifiedReminders.includes(key) && 'Notification' in window && Notification.permission === 'granted') {
        new Notification(`BOB · ${task.title}`, {
          body: `${task.estimated_minutes ? `Planned ${estimateLabel(task.estimated_minutes)}. ` : ''}${task.notes || 'Your scheduled task is due.'}`,
          icon: '/assets/brain-mascot.png',
          tag: key
        });
        state.notifiedReminders.push(key);
        saveStore(REMINDER_STORE.notified, state.notifiedReminders);
      }
    }
  } catch (error) {
    toast(`Couldn't check scheduled reminders: ${error.message}`, true);
  }
}

async function uploadAttachments(files) {
  const task = state.tasks.find(item => item.id === state.pendingTaskId);
  if (!task) return toast('This task is no longer available. Refresh and try again.', true);
  for (const file of Array.from(files)) {
    if (file.size < 1 || file.size > 5_000_000) {
      toast(`${file.name}: files must be between 1 byte and 5 MB.`, true);
      continue;
    }
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      let binary = '';
      for (let offset = 0; offset < bytes.length; offset += 32_768) {
        binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 32_768, bytes.length)));
      }
      const attachment = await request(`/tasks/${encodeURIComponent(task.id)}/attachments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: file.name, content_type: file.type || 'application/octet-stream', content_base64: btoa(binary) })
      });
      task.attachments = [...(task.attachments || []), attachment];
      renderTasks();
      toast(`Attached ${file.name} to ${task.title}.`);
    } catch (error) {
      toast(`Couldn't attach ${file.name}: ${error.message}`, true);
    }
  }
}

function openUrl(url, appName) {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('Unsupported app URL.');
    const appKey = String(appName || '').trim().toLowerCase();
    let appInfo = state.appCatalog[appKey];
    if (appInfo) {
      const officialHost = new URL(appInfo.open_url).hostname;
      if (parsed.hostname !== officialHost && !parsed.hostname.endsWith(`.${officialHost}`)) appInfo = null;
    }
    const noticeKey = appInfo ? appKey : `custom:${parsed.origin}`;
    if (!state.seenAppNotices.includes(noticeKey)) {
      pendingAppLaunch = { url: parsed.href, name: appInfo?.name || appName || parsed.hostname, key: noticeKey, info: appInfo };
      document.getElementById('app-launch-title').textContent = `Open ${pendingAppLaunch.name}?`;
      document.getElementById('app-launch-pricing').textContent = appInfo
        ? appInfo.pricing_summary
        : 'BOB could not verify this app’s pricing. Check its official site or app-store listing before entering payment details.';
      const pricingLink = document.getElementById('app-pricing-link');
      pricingLink.href = appInfo ? appInfo.pricing_url : parsed.href;
      pricingLink.textContent = appInfo ? 'View official plan details ↗' : 'Review the app website ↗';
      showModal('app-launch-modal');
      return;
    }
    openValidatedUrl(parsed.href, appName);
  } catch (error) {
    toast(error.message || `Couldn't open ${appName || 'that link'}.`, true);
  }
}

function openValidatedUrl(url, appName) {
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('Unsupported app URL.');
    const opened = window.open(parsed.href, '_blank');
    if (!opened) toast('Your browser blocked the new tab. Allow pop-ups to open this shortcut.', true);
    else opened.opener = null;
  } catch (error) {
    toast(error.message || `Couldn't open ${appName || 'that link'}.`, true);
  }
}

function openApp(appName) {
  const key = appName.toLowerCase();
  const url = APP_URLS[key] || state.shortcuts.find(item => item.name.toLowerCase() === key)?.url;
  if (!url) return toast(`No saved shortcut for ${appName}. Add it from Jump back in.`, true);
  openUrl(url, appName);
}

function addChatMessage(text, role, threadId = 'chat-thread') {
  const thread = document.getElementById(threadId);
  if (role === 'user') {
    const wrapper = document.createElement('div');
    wrapper.className = 'user-message';
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    wrapper.append(paragraph);
    thread.append(wrapper);
  } else {
    const wrapper = document.createElement('div');
    wrapper.className = 'assistant-message reply-message';
    wrapper.innerHTML = '<div class="message-avatar">✳</div><div class="message-body"><p class="thinking">Looking through your brain</p></div>';
    thread.append(wrapper);
  }
  thread.scrollTop = thread.scrollHeight;
  if (role === 'user') persistChatThread(threadId);
  return thread.lastElementChild;
}

function getChatHistory(threadId) {
  const thread = document.getElementById(threadId);
  return Array.from(thread.querySelectorAll('.user-message p, .reply-message .message-body > p'))
    .map(element => ({
      role: element.closest('.user-message') ? 'user' : 'assistant',
      content: element.textContent.trim().slice(0, 2000)
    }))
    .filter(message => message.content)
    .slice(-8);
}

function chatHistoryStorageKey(threadId) {
  const account = state.hasAccount
    ? `${state.signInMethod || 'google'}:${state.profileEmail.toLowerCase()}`
    : state.guest ? 'guest' : state.authRequired ? 'workspace' : 'local';
  return `${CHAT_HISTORY_KEY}:${account}:${threadId}`;
}

function persistChatThread(threadId) {
  if (!threadId || restoringChatHistory) return;
  const thread = document.getElementById(threadId);
  if (!thread) return;
  try {
    const messages = Array.from(thread.children).flatMap(element => {
      const isUser = element.classList.contains('user-message');
      const isAssistant = element.classList.contains('reply-message');
      if (!isUser && !isAssistant) return [];
      const paragraph = isUser
        ? element.querySelector('p')
        : element.querySelector('.message-body > p');
      const content = paragraph?.textContent.trim();
      if (!content || paragraph.classList.contains('thinking')) return [];
      let sources = [];
      try {
        sources = JSON.parse(element.dataset.chatSources || '[]');
      } catch {
        sources = [];
      }
      let taskOffer = null;
      try {
        taskOffer = JSON.parse(element.dataset.chatTaskOffer || 'null');
      } catch {
        taskOffer = null;
      }
      return [{
        role: isUser ? 'user' : 'assistant',
        content: content.slice(0, 2000),
        sources,
        mode: element.dataset.chatMode || '',
        taskOffer
      }];
    }).slice(-60);
    localStorage.setItem(chatHistoryStorageKey(threadId), JSON.stringify(messages));
  } catch (error) {
    toast(`Couldn't save chat history: ${error.message}`, true);
  }
}

function restoreChatThread(threadId) {
  const thread = document.getElementById(threadId);
  if (!thread) return;
  thread.querySelectorAll('.user-message, .reply-message').forEach(message => message.remove());
  const entries = readStore(chatHistoryStorageKey(threadId), []).filter(entry =>
    entry && ['user', 'assistant'].includes(entry.role)
    && typeof entry.content === 'string'
    && entry.content.trim()
  ).slice(-60);
  restoringChatHistory = true;
  try {
    entries.forEach(entry => {
      if (entry.role === 'user') {
        addChatMessage(entry.content, 'user', threadId);
      } else {
        const message = addChatMessage('', 'assistant', threadId);
        appendAnswer(
          message,
          entry.content,
          Array.isArray(entry.sources) ? entry.sources.filter(source =>
            source && typeof source.title === 'string'
            && (source.url === undefined || typeof source.url === 'string')
          ) : [],
          typeof entry.mode === 'string' ? entry.mode : ''
        );
        const candidate = entry.taskOffer;
        if (candidate && typeof candidate.title === 'string' && typeof candidate.notes === 'string') {
          const app = candidate.app && typeof candidate.app.name === 'string'
            ? findApp(candidate.app.name)
            : null;
          if (!candidate.app || app) {
            addImplicitTaskOffer(message, {
              title: candidate.title.slice(0, 180),
              notes: candidate.notes.slice(0, 20000),
              app
            });
          }
        }
      }
    });
  } finally {
    restoringChatHistory = false;
  }
  persistChatThread(threadId);
  thread.scrollTop = thread.scrollHeight;
}

function appendAnswer(element, answer, sources, mode) {
  const body = element.querySelector('.message-body');
  body.innerHTML = `<p>${escapeHtml(answer).replace(/\n/g, '<br>')}</p>${sources.length ? `<div class="source-list">${sources.map(source => /^https:\/\//i.test(source.url || '') ? `<a class="source-chip" href="${escapeHtml(source.url)}" target="_blank" rel="noopener noreferrer">↗ ${escapeHtml(source.title)}</a>` : `<span class="source-chip">▤ ${escapeHtml(source.title)}</span>`).join('')}</div>` : ''}${mode ? `<div class="source-list"><span class="source-chip">${escapeHtml(mode)}</span></div>` : ''}`;
  element.dataset.chatSources = JSON.stringify(sources);
  element.dataset.chatMode = mode || '';
  if ('speechSynthesis' in window && 'SpeechSynthesisUtterance' in window) {
    const listenButton = document.createElement('button');
    listenButton.className = 'listen-button';
    listenButton.type = 'button';
    listenButton.textContent = '◖ Listen';
    listenButton.setAttribute('aria-label', 'Read this reply aloud with a youthful feminine voice');
    listenButton.addEventListener('click', () => speakReply(answer));
    body.append(listenButton);
  }
  if (state.speakReplies) speakReply(answer);
  persistChatThread(element.closest('.chat-thread, .knowledge-assistant-thread')?.id);
}

function addImplicitTaskOffer(element, candidate) {
  element.dataset.chatTaskOffer = JSON.stringify(candidate);
  const controls = document.createElement('div');
  controls.className = 'schedule-controls implicit-task-offer';
  const copy = document.createElement('p');
  copy.textContent = candidate.app
    ? `This sounds like a task for ${candidate.app.name}. I can set up its priority and timing, then link the app after you save.`
    : 'This sounds like a task worth capturing. I can set up its priority and timing; nothing is saved until you confirm.';
  const button = document.createElement('button');
  button.className = 'schedule-accept';
  button.type = 'button';
  button.textContent = 'Organize this task';
  button.addEventListener('click', () => openTaskCaptureFromChat(candidate));
  controls.append(copy, button);
  element.querySelector('.message-body').append(controls);
  persistChatThread(element.closest('.chat-thread, .knowledge-assistant-thread')?.id);
}

function openTaskCaptureFromChat(candidate) {
  const form = document.getElementById('task-form');
  form.reset();
  document.getElementById('task-title').value = candidate.title;
  document.getElementById('task-notes').value = candidate.notes;
  document.getElementById('task-domain').value = state.activeDomain;
  const taskSpace = candidate.app?.name === 'Instagram'
    ? 'Instagram'
    : candidate.app ? 'Product studio' : (state.activeSpace === 'All your work' ? 'Personal' : state.activeSpace);
  document.getElementById('task-space').value = taskSpace;
  state.pendingImplicitApp = candidate.app;
  document.getElementById('task-modal-hint').textContent = candidate.app
    ? `${candidate.app.name} will be linked after saving. Choose priority, time, and reminder first.`
    : 'Choose priority, timing, and any reminder before saving.';
  showModal('task-modal');
}

function addScheduleControls(element, plan) {
  const controls = document.createElement('div');
  controls.className = 'schedule-controls';
  const accept = document.createElement('button');
  accept.className = 'schedule-accept';
  accept.type = 'button';
  accept.textContent = 'Use suggested times';
  const leave = document.createElement('button');
  leave.className = 'schedule-leave';
  leave.type = 'button';
  leave.textContent = 'Keep as suggestions';
  const status = document.createElement('span');
  status.className = 'schedule-status';
  status.setAttribute('role', 'status');
  accept.addEventListener('click', async () => {
    accept.disabled = true;
    leave.disabled = true;
    let scheduled = 0;
    try {
      for (const item of plan) {
        await updateTask(item.task.id, { remind_at: item.start.toISOString() });
        scheduled += 1;
      }
      controls.removeChild(accept);
      controls.removeChild(leave);
      status.textContent = `Scheduled reminders for ${scheduled} ${scheduled === 1 ? 'task' : 'tasks'}. Due dates were not changed.`;
      toast(`Scheduled reminders for ${scheduled} ${scheduled === 1 ? 'task' : 'tasks'}.`);
    } catch (error) {
      accept.disabled = false;
      leave.disabled = false;
      status.textContent = `Scheduled ${scheduled} of ${plan.length}. Retry to finish; due dates were not changed.`;
      toast(`Couldn't finish scheduling suggestions: ${error.message}`, true);
    }
  });
  leave.addEventListener('click', () => {
    controls.removeChild(accept);
    controls.removeChild(leave);
    status.textContent = 'Kept as suggestions. No reminders were scheduled.';
  });
  controls.append(accept, leave, status);
  element.querySelector('.message-body').append(controls);
}

// Real child voices come first; lighter adult voices are pitched up to sound younger.
const CHILD_VOICES = /\b(microsoft ana|microsoft maisie)\b/i;
const FEMALE_VOICES = [
  /\b(jenny|aria|ava|samantha)\b/i,
  /\b(zira|karen|tessa|moira|fiona|serena|susan|victoria|jane|nova|shimmer|alloy)\b/i,
  /\b(female|woman|heera)\b/i
];

function chooseSweetVoice(voices) {
  const english = voices.filter(voice => /^en\b/i.test(voice.lang.replace('_', '-')));
  const pool = english.concat(voices.filter(voice => !english.includes(voice)));
  const find = names => pool.find(voice => names.test(`${voice.name} ${voice.voiceURI}`));
  const child = find(CHILD_VOICES);
  if (child) return { voice: child, pitch: 1.1, rate: 0.95, volume: 0.9 };
  for (const names of FEMALE_VOICES) {
    const voice = find(names);
    if (voice) return { voice, pitch: 1.75, rate: 1, volume: 0.8 };
  }
  return null;
}

async function speakReply(text) {
  if (!('speechSynthesis' in window) || !('SpeechSynthesisUtterance' in window)) {
    toast('Spoken replies are not supported in this browser.', true);
    return;
  }
  let voices = window.speechSynthesis.getVoices();
  if (!voices.length) {
    voices = await new Promise(resolve => {
      const timer = window.setTimeout(() => resolve(window.speechSynthesis.getVoices()), 1500);
      window.speechSynthesis.addEventListener('voiceschanged', () => {
        window.clearTimeout(timer);
        resolve(window.speechSynthesis.getVoices());
      }, { once: true });
    });
  }
  const choice = chooseSweetVoice(voices);
  if (!choice) {
    toast('No feminine-sounding voice is available on this device. Add one in your system voice settings; BOB will not use a different voice.', true);
    return;
  }
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = choice.voice;
  utterance.lang = choice.voice.lang || navigator.language;
  utterance.pitch = choice.pitch;
  utterance.rate = choice.rate;
  utterance.volume = choice.volume;
  utterance.onerror = event => {
    if (event.error === 'interrupted' || event.error === 'canceled') return;
    toast(`Audio playback stopped: ${event.error}.`, true);
  };
  window.speechSynthesis.speak(utterance);
}

function toggleDictation() {
  if (activeRecognition) {
    activeRecognition.stop();
    return;
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    toast('Dictation is not supported by this browser. You can still type your message.', true);
    return;
  }
  const button = document.getElementById('voice-input');
  const status = document.getElementById('voice-status');
  const recognition = new Recognition();
  activeRecognition = recognition;
  recognition.lang = navigator.language || 'en-US';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  recognition.onstart = () => {
    button.textContent = '■ Stop dictation';
    button.setAttribute('aria-label', 'Stop dictation');
    status.textContent = 'Listening. Speech is handled by your browser speech service.';
  };
  recognition.onresult = event => {
    const transcript = Array.from(event.results)
      .slice(event.resultIndex)
      .map(result => result[0].transcript)
      .join(' ')
      .trim();
    if (!transcript) return;
    const input = document.getElementById('chat-input');
    input.value = `${input.value.trim()}${input.value.trim() ? ' ' : ''}${transcript}`;
    input.focus();
    status.textContent = 'Dictation added to your message. Review it, then send.';
  };
  recognition.onerror = event => {
    if (event.error !== 'no-speech' && event.error !== 'aborted') {
      toast(`Dictation stopped: ${event.error}.`, true);
    }
    status.textContent = 'Dictation stopped.';
  };
  recognition.onend = () => {
    activeRecognition = null;
    button.textContent = '🎙 Dictate';
    button.setAttribute('aria-label', 'Dictate a message');
  };
  try {
    recognition.start();
  } catch (error) {
    activeRecognition = null;
    button.textContent = '🎙 Dictate';
    button.setAttribute('aria-label', 'Dictate a message');
    toast(`Couldn't start dictation: ${error.message}`, true);
  }
}

function detectChatAction(text) {
  const durations = [...text.matchAll(/(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)\b/gi)];
  if (durations.length && /\b(?:time|left|available|free|have|spare|within)\b/i.test(text)) {
    const totalMinutes = durations.reduce((total, match) => {
      const amount = Number(match[1]);
      return total + amount * (/^(?:h|hours?|hrs?)$/i.test(match[2]) ? 60 : 1);
    }, 0);
    const minutes = Math.min(1440, Math.round(totalMinutes));
    if (minutes > 0) return { type: 'plan-time', minutes };
  }

  const taskPriorityIntent = /\b(?:what should i (?:focus on|do|work on|prioriti[sz]e)|which tasks? should i do first|what(?:'s| is) next|priority order|prioriti[sz]e (?:my )?tasks)\b/i;
  const taskCreationIntent = /^(?:please\s+)?(?:add|create|capture|make|plan)\s+(?:a\s+)?task\b/i;
  const todoListIntent = /\b(?:(?:suggest|give|show|make|create|plan|organi[sz]e|what(?:'s| is))\b.{0,24}\bto[\s-]?do(?:\s+list|s)?|(?:plan|schedule|organi[sz]e) my (?:day|tasks))(?:\s+(?:for\s+)?(?:today|now|the day|me))?\s*[.!?]*$/i;
  if (!taskCreationIntent.test(text) && (taskPriorityIntent.test(text) || todoListIntent.test(text))) {
    return { type: 'prioritize' };
  }

  const task = text.match(/^(?:please\s+)?(?:add|create|capture|make|plan)\s+(?:a\s+)?task(?:\s+(?:called|to|for))?\s*[:\-]?\s*(.+)$/i) ||
    text.match(/^(?:please\s+)?(?:remind me to|remember to)\s+(.+)$/i);
  if (task) {
    let title = task[1].trim().replace(/[.!?]+$/, '');
    const app = appSuffix(title);
    if (app) title = title.slice(0, app.offset).trim();
    if (title) return { type: 'task', title, app };
  }

  const step = text.match(/^(?:please\s+)?(?:add|create)\s+(?:a\s+)?(?:step|subtask)\s+(.+?)\s+to\s+(.+)$/i);
  if (step) {
    let parentTitle = step[2].trim().replace(/[.!?]+$/, '');
    const app = appSuffix(parentTitle);
    if (app) parentTitle = parentTitle.slice(0, app.offset).trim();
    const parent = findUniqueTask(parentTitle);
    if (parent) return { type: 'step', title: step[1].trim(), parent, app };
  }

  const complete = text.match(/^(?:please\s+)?(?:complete|finish)\s+(?:the\s+)?task\s+(.+?)[.!?]*$/i) ||
    text.match(/^(?:please\s+)?mark\s+(?:the\s+)?task\s+(.+?)\s+(?:as\s+)?(?:done|complete)[.!?]*$/i);
  if (complete) {
    const taskToComplete = findUniqueTask(complete[1].trim());
    if (taskToComplete) return { type: 'complete-task', task: taskToComplete };
  }

  const update = text.match(/^(?:please\s+)?update\s+task\s+(.+?)\s+notes?(?:\s+to|:)\s*(.+)$/i);
  if (update) {
    const taskToUpdate = findUniqueTask(update[1].trim());
    if (taskToUpdate) return { type: 'task-notes', task: taskToUpdate, notes: update[2].trim() };
  }

  const note = text.match(/^(?:please\s+)?(?:remember that|save (?:this )?(?:note|idea)|capture (?:this )?(?:note|idea)|add (?:this )?(?:note|idea))\s*[:,-]?\s*(.+)$/i);
  if (note) return { type: 'note', content: note[1].trim() };

  return null;
}

function detectImplicitTask(text) {
  const reflectiveIntent = text.match(/^\s*i(?:'m| am)\s+(?:thinking|considering)\s+(?:about|of)\s+(.+?)[.!?]*$/i)
    || text.match(/^\s*i\s+keep\s+thinking\s+about\s+(.+?)[.!?]*$/i);
  if (reflectiveIntent) {
    const candidate = detectImplicitTask(`I want to ${reflectiveIntent[1]}`);
    if (candidate) candidate.notes = text.trim().slice(0, 20000);
    return candidate;
  }
  const ideaMatch = text.match(/^\s*i\s+have\s+an\s+idea\s+for\s+(.+?)[.!?]*$/i);
  if (ideaMatch) {
    const idea = ideaMatch[1].trim().replace(/[.!?]+$/, '');
    const app = appSuffix(idea);
    return {
      title: `Explore ${app ? idea.slice(0, app.offset).trim() : idea}`.slice(0, 180),
      notes: text.trim().slice(0, 20000),
      app: app ? { name: app.name, url: app.url } : null
    };
  }
  const match = text.match(/^\s*(?:i\s+need\s+help\s+(?:with|to)|i\s+could\s+use\s+help\s+(?:with|to)|i\s+(?:need|have|want|must|plan)\s+to|i\s+should(?:\s+probably)?|i\s+think\s+i\s+should(?:\s+probably)?|maybe\s+i\s+(?:could|can|should(?:\s+probably)?)|i\s+(?:could|can|might)\s+(?:to\s+)?|i(?:'m| am)\s+trying\s+to|i(?:'ve| have)\s+been\s+meaning\s+to|i\s+keep\s+forgetting\s+to|i(?:'d| would)\s+(?:like|love)\s+to|one\s+day\s+i\s+(?:want|hope|plan)\s+to|we\s+(?:need|have|want|plan)\s+to|we\s+should|remember\s+to|don't\s+forget\s+to)\s+(.+?)[.!?]*$/i);
  if (!match) return null;
  const idea = match[1].trim().replace(/^to\s+/i, '').replace(/[.!?]+$/, '');
  if (!/\b(?:build(?:ing)?|creat(?:e|ing)|design(?:ing)?|draft(?:ing)?|writ(?:e|ing)|plan(?:ning)?|finish(?:ing)?|complet(?:e|ing)|organi[sz](?:e|ing)|prepar(?:e|ing)|schedul(?:e|ing)|updat(?:e|ing)|send(?:ing)?|call(?:ing)?|research(?:ing)?|book(?:ing)?|appl(?:y|ying)|launch(?:ing)?|start(?:ing)?|test(?:ing)?|study(?:ing)?|clean(?:ing)?|buy(?:ing)?|submit(?:ting)?|edit(?:ing)?|publish(?:ing)?|sketch(?:ing)?|draw(?:ing)?|review(?:ing)?|learn(?:ing)?|record(?:ing)?|mak(?:e|ing)|fix(?:ing)?|develop(?:ing)?|work on|set up|implement(?:ing)?|arrang(?:e|ing))\b/i.test(idea)) {
    return null;
  }
  const app = appSuffix(idea);
  const title = (app ? idea.slice(0, app.offset) : idea)
    .split(/\s+(?:because|but|so|when|before|after)\b/i)[0]
    .trim()
    .replace(/[,.!?;:]+$/, '');
  if (title.length < 4) return null;
  return {
    title: `${title[0].toLocaleUpperCase()}${title.slice(1)}`.slice(0, 180),
    notes: text.trim().slice(0, 20000),
    app: app ? { name: app.name, url: app.url } : null
  };
}

function findUniqueTask(title) {
  const matches = state.tasks.filter(item => item.title.trim().toLowerCase() === title.trim().toLowerCase());
  return matches.length === 1 ? matches[0] : null;
}

function findApp(name) {
  const key = name.trim().toLowerCase();
  const builtIn = Object.keys(APP_URLS).find(app => app === key);
  if (builtIn) {
    const displayName = builtIn === 'adobe fresco' ? 'Adobe Fresco' : builtIn.replace(/\b\w/g, character => character.toUpperCase());
    return { name: displayName, url: APP_URLS[builtIn] };
  }
  const shortcut = state.shortcuts.find(item => item.name.trim().toLowerCase() === key);
  return shortcut ? { name: shortcut.name, url: shortcut.url } : null;
}

function appSuffix(text) {
  const choices = [
    ...Object.keys(APP_URLS).map(name => ({ name, value: findApp(name) })),
    ...state.shortcuts.map(item => ({ name: item.name, value: findApp(item.name) }))
  ].filter(item => item.value).sort((a, b) => b.name.length - a.name.length);
  for (const app of choices) {
    const expression = new RegExp(`\\b(?:in|using|with)\\s+${app.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`, 'i');
    const match = expression.exec(text);
    if (match) return { ...app.value, offset: match.index };
  }
  return null;
}

async function handleChatAction(prompt, action, threadId = 'chat-thread') {
  addChatMessage(prompt, 'user', threadId);
  const message = addChatMessage('', 'assistant', threadId);
  try {
    if (action.type === 'task' && action.title) {
      const task = await createTask(action.title, state.activeSpace === 'All your work' ? 'Personal' : state.activeSpace, '', null, null);
      if (action.app) {
        const subtask = { id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, title: `Work in ${action.app.name}`, notes: '', app_name: action.app.name, app_url: action.app.url, done: false };
        await updateTask(task.id, { subtasks: [subtask] });
        appendAnswer(message, `Created “${action.title}” and added an app-linked step for ${action.app.name}. Use its Open button when you're ready; BOB opens the app but cannot operate its private workspace for you.`, [], 'Task and app step saved');
      } else {
        appendAnswer(message, `Done. I captured “${action.title}” as a task. Add notes, steps, apps, or a reminder whenever you're ready.`, [], 'Task saved');
      }
      return;
    }
    if (action.type === 'step' && action.title) {
      const subtask = { id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`, title: action.title, notes: '', app_name: action.app ? action.app.name : '', app_url: action.app ? action.app.url : '', done: false };
      await updateTask(action.parent.id, { subtasks: [...(action.parent.subtasks || []), subtask] });
      appendAnswer(message, `Added “${action.title}” as a step under “${action.parent.title}”${action.app ? `, linked to ${action.app.name}` : ''}.`, [], 'Subtask saved');
      return;
    }
    if (action.type === 'complete-task') {
      await updateTask(action.task.id, { done: true });
      appendAnswer(message, `Marked “${action.task.title}” complete.`, [], 'Task updated');
      return;
    }
    if (action.type === 'task-notes') {
      await updateTask(action.task.id, { notes: action.notes });
      appendAnswer(message, `Updated the notes for “${action.task.title}”.`, [], 'Task updated');
      return;
    }
    if (action.type === 'prioritize') {
      const candidates = orderedTasks(tasksInSpace().filter(task => !task.done));
      if (!candidates.length) {
        appendAnswer(message, `There are no open tasks in your ${state.activeDomain} domain to prioritize yet.`, [], 'Task priorities');
        return;
      }
      const plan = assignTimeSlots(
        candidates.map(task => ({ task, duration: task.estimated_minutes || 25 })),
        { withinDay: true }
      );
      const lines = plan.map(({ task, duration, start, end }, index) => {
        const due = task.due_at ? ` · due ${dateTimeLabel(task.due_at)}` : '';
        const late = task.due_at && end > new Date(task.due_at)
          ? (new Date(task.due_at) < new Date() ? ' · overdue' : ' · ends after its due time') : '';
        return `${index + 1}. ${timeSlotLabel(start, end)}: ${task.title} (${task.priority || 'normal'} priority · ${estimateLabel(duration)}${due}${late})`;
      });
      const defaultNote = candidates.some(task => !task.estimated_minutes) ? ' Tasks without an estimate get 25 minutes.' : '';
      const replaceNote = candidates.some(task => task.remind_at) ? ' Using these times replaces existing reminders for the listed tasks.' : '';
      appendAnswer(message, `Here is your suggested to-do list with times, using task priority and due-time urgency:\n\n${lines.join('\n')}\n\nNothing has been changed yet.${defaultNote}${replaceNote}`, [], 'Task priorities · suggested times');
      addScheduleControls(message, plan);
      return;
    }
    if (action.type === 'plan-time') {
      const candidates = orderedTasks(tasksInSpace().filter(task => !task.done));
      let remaining = action.minutes;
      const plan = [];
      for (const task of candidates) {
        const duration = task.estimated_minutes || 25;
        if (duration > remaining) continue;
        plan.push({ task, duration });
        remaining -= duration;
      }
      if (!plan.length && candidates.length) {
        const duration = Math.min(candidates[0].estimated_minutes || 25, action.minutes);
        plan.push({ task: candidates[0], duration });
        remaining = Math.max(0, action.minutes - duration);
      }
      if (!plan.length) {
        appendAnswer(message, `You have about ${estimateLabel(action.minutes)}. There are no open tasks in your ${state.activeDomain} domain to prioritize yet.`, [], 'Time plan');
        return;
      }
      assignTimeSlots(plan);
      const lines = plan.map(({ task, duration, start, end }, index) => {
        const due = task.due_at ? ` · due ${dateTimeLabel(task.due_at)}` : '';
        return `${index + 1}. ${task.priority || 'normal'} priority · ${timeSlotLabel(start, end)}: ${task.title} (${estimateLabel(duration)}${due})`;
      });
      const reminderNote = plan.some(item => item.task.remind_at)
        ? 'Accepting will replace existing reminders for the listed tasks.'
        : 'Accepting will set reminders at these suggested start times.';
      appendAnswer(message, `You have about ${estimateLabel(action.minutes)}. Based on priority and due times, here's a suggested order:\n\n${lines.join('\n')}${remaining > 0 ? `\n\nThat leaves about ${estimateLabel(remaining)} for breaks or follow-up.` : ''}\n\nThis is a suggested plan; it doesn't change your task deadlines. ${reminderNote}`, [], 'Time plan · sorted by urgency');
      addScheduleControls(message, plan);
      return;
    }
    if (action.type === 'note' && action.content) {
      const title = action.content.split(/\s+/).slice(0, 7).join(' ');
      await saveNote(title, action.content, state.activeSpace === 'All your work' ? 'Personal' : state.activeSpace, 'chat');
      appendAnswer(message, `Saved that thought as “${title}” in your knowledge.`, [], 'Note saved');
      return;
    }
    message.remove();
    await submitChat(prompt, threadId);
  } catch (error) {
    message.remove();
    toast(`Couldn't save that: ${error.message}`, true);
  }
}

async function submitChat(prompt, threadId = 'chat-thread') {
  const cleaned = prompt.trim();
  if (!cleaned || state.busy) return;
  const openStepIntent = cleaned.match(/^(?:please\s+)?(?:open|launch)\s+(?:the\s+)?(?:app|tool)\s+for\s+(.+?)[.!?]*$/i);
  if (openStepIntent) {
    const stepTitle = openStepIntent[1].trim().toLowerCase();
    const matches = state.tasks.flatMap(task => (task.subtasks || []).filter(step => step.title.trim().toLowerCase() === stepTitle).map(step => ({ task, step })));
    if (matches.length === 1 && matches[0].step.app_url) {
      addChatMessage(cleaned, 'user', threadId);
      const message = addChatMessage('', 'assistant', threadId);
      appendAnswer(message, `Opening ${matches[0].step.app_name} for “${matches[0].step.title}”.`, [], 'App opened by your request');
      openUrl(matches[0].step.app_url, matches[0].step.app_name);
      return;
    }
  }
  const openIntent = cleaned.match(/^(?:please\s+)?(?:open|launch|go to|take me to)\s+(.+?)[.!?]*$/i);
  if (openIntent) {
    const requested = openIntent[1].trim();
    const match = Object.keys(APP_URLS).find(app => requested.toLowerCase().includes(app));
    if (match || state.shortcuts.some(item => requested.toLowerCase().includes(item.name.toLowerCase()))) {
      addChatMessage(cleaned, 'user', threadId);
      const message = addChatMessage('', 'assistant', threadId);
      appendAnswer(message, `Opening ${match || requested} in a new tab.`, [], 'Shortcut opened by your request');
      openApp(match || requested);
      return;
    }
  }
  const history = getChatHistory(threadId);
  const action = detectChatAction(cleaned);
  if (action) {
    await handleChatAction(cleaned, action, threadId);
    return;
  }
  addChatMessage(cleaned, 'user', threadId);
  const message = addChatMessage('', 'assistant', threadId);
  state.busy = true;
  const send = document.getElementById(threadId === 'knowledge-chat-thread' ? 'knowledge-chat-send' : 'send-button');
  send.disabled = true;
  try {
    const result = await request('/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query: cleaned,
        space: state.activeSpace === 'All your work' ? null : state.activeSpace,
        history
      })
    });
    appendAnswer(message, result.answer, result.sources || [], result.mode);
    const implicitTask = detectImplicitTask(cleaned);
    if (implicitTask) addImplicitTaskOffer(message, implicitTask);
  } catch (error) {
    message.remove();
    toast(error.message, true);
    return;
  } finally {
    state.busy = false;
    send.disabled = false;
    document.getElementById(threadId === 'knowledge-chat-thread' ? 'knowledge-chat-input' : 'chat-input').focus();
  }
  const thread = document.getElementById(threadId);
  thread.scrollTop = thread.scrollHeight;
}

async function importFiles(files) {
  const textFiles = Array.from(files).filter(file => /\.(txt|md|csv|json|html|log)$/i.test(file.name));
  if (!textFiles.length) return toast('Choose a text, markdown, CSV, JSON, HTML, or log file.', true);
  for (const file of textFiles) {
    if (file.size > 500000) {
      toast(`${file.name} is too large (500 KB maximum).`, true);
      continue;
    }
    try {
      const content = await file.text();
      await saveNote(file.name.replace(/\.[^.]+$/, ''), content, state.activeSpace === 'All your work' ? 'Personal' : state.activeSpace, file.name);
    } catch (error) {
      toast(`Couldn't import ${file.name}: ${error.message}`, true);
    }
  }
  toast(`Imported ${textFiles.length} file${textFiles.length === 1 ? '' : 's'} into your brain.`);
}

function renderShortcuts() {
  const container = document.querySelector('.app-links');
  state.shortcuts.forEach(item => {
    const row = document.createElement('button');
    row.className = 'app-link';
    row.dataset.customUrl = item.url;
    row.innerHTML = `<span class="app-logo notion-logo">${escapeHtml(item.name.slice(0, 1).toUpperCase())}</span><span><strong>${escapeHtml(item.name)}</strong><small>Saved shortcut</small></span><span class="external-arrow">↗</span>`;
    container.append(row);
  });
}

async function loadNotes() {
  const data = await request('/notes');
  state.notes = data.notes;
  renderKnowledge();
}

async function loadTasks() {
  const data = await request('/tasks');
  state.tasks = data.tasks;
  renderTasks();
}

function urlBase64ToUint8Array(value) {
  const padding = '='.repeat((4 - value.length % 4) % 4);
  const base64 = (value + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  return Uint8Array.from(rawData, character => character.charCodeAt(0));
}

function setPushStatus(title, detail, buttonText, disabled) {
  document.getElementById('push-status').textContent = title;
  document.getElementById('push-detail').textContent = detail;
  const button = document.getElementById('enable-push');
  button.textContent = buttonText;
  button.disabled = disabled;
}

async function enablePush() {
  const button = document.getElementById('enable-push');
  button.disabled = true;
  try {
    if (!('Notification' in window)) throw new Error('This browser does not support desktop notifications. BOB will keep reminders visible while open.');
    if (Notification.permission === 'denied') throw new Error('Notifications are blocked in browser settings. Allow them for this site and try again.');
    const permission = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
    if (permission !== 'granted') throw new Error('Allow desktop notifications in your browser settings.');
    if (state.config.push_ready) {
      if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
        throw new Error('This browser does not support background push reminders.');
      }
      const registration = await navigator.serviceWorker.register('/service-worker.js');
      let subscription = await registration.pushManager.getSubscription();
      if (!subscription) {
        const key = state.config.vapid_public_key.replace(/-/g, '+').replace(/_/g, '/');
        const paddedKey = key + '='.repeat((4 - key.length % 4) % 4);
        const applicationServerKey = Uint8Array.from(atob(paddedKey), character => character.charCodeAt(0));
        subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      }
      await request('/push/subscribe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(subscription)
      });
    }
    state.notifications.push = true;
    await persistProfileSettings({
      display_name: state.profileName,
      notification_email: state.contactEmail,
      phone_number: state.contactPhone,
      messaging_consent: state.messagingConsent,
      notifications: state.notifications
    });
    setPushStatus(state.config.push_ready ? 'Phone push enabled' : 'Browser alerts enabled',
      state.config.push_ready ? 'Push reminders can arrive while BOB is closed' : 'Sticky alerts work while BOB is open',
      'Enabled', true);
    toast(state.config.push_ready ? 'Phone push reminders are enabled.' : 'Browser reminders are enabled while BOB is open.');
  } catch (error) {
    toast(error.message, true);
    button.disabled = false;
  }
}

async function loadConfig() {
  state.config = await request('/config');
  if (state.config.model_enabled) {
    document.getElementById('sync-label').textContent = 'AI connected';
    document.getElementById('sync-detail').textContent = 'Relevant notes and tasks go to provider';
  }
  renderChannelReadiness();
  const readyChannels = [
    state.config.push_ready && 'phone push',
    state.config.email_ready && 'email',
    state.config.sms_ready && 'SMS',
    state.config.whatsapp_ready && 'WhatsApp'
  ].filter(Boolean);
  document.getElementById('notification-channel-note').textContent = readyChannels.length
    ? `Provider setup ready for: ${readyChannels.join(', ')}. Choose channels in Settings.`
    : 'Phone push, email, SMS, and WhatsApp require provider setup. Choose reminder preferences in Settings.';
  if ('Notification' in window && Notification.permission === 'granted' && state.config.push_ready &&
      'serviceWorker' in navigator && 'PushManager' in window) {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    setPushStatus(subscription ? 'Phone push enabled' : 'Browser alerts enabled',
      subscription ? 'Background push reminders are subscribed' : 'Subscribe to receive reminders while BOB is closed',
      subscription ? 'Enabled' : 'Enable phone push', Boolean(subscription));
  } else if ('Notification' in window && Notification.permission === 'granted') {
    setPushStatus('Browser alerts enabled', 'Sticky reminders and browser notifications', 'Enabled', true);
  } else {
    setPushStatus('Desktop reminders', 'Sticky alerts while BOB is open', 'Enable alerts', false);
  }
}

function showAuthFeedback(message) {
  const feedback = document.getElementById('auth-feedback');
  feedback.textContent = message;
  feedback.hidden = !message;
}

function startAuthLockout(seconds) {
  const duration = Math.max(1, Math.min(300, seconds));
  const unlockAt = Date.now() + duration * 1000;
  const screen = document.getElementById('auth-screen');
  const form = document.getElementById('access-code-login');
  const input = document.getElementById('access-code');
  const button = form.querySelector('button[type="submit"]');
  const panel = document.getElementById('auth-lockout');
  const timer = document.getElementById('auth-lockout-countdown');
  const progress = document.getElementById('auth-lockout-progress');
  const meter = progress.parentElement;

  if (authLockoutInterval) window.clearInterval(authLockoutInterval);
  screen.classList.add('is-locked');
  document.getElementById('auth-title').textContent = 'Workspace locked.';
  form.hidden = true;
  panel.hidden = false;
  showAuthFeedback('');
  input.disabled = true;
  button.disabled = true;
  meter.setAttribute('aria-valuemax', String(duration));

  const updateLockout = () => {
    const remaining = Math.max(0, Math.ceil((unlockAt - Date.now()) / 1000));
    const minutes = String(Math.floor(remaining / 60)).padStart(2, '0');
    const secondsLeft = String(remaining % 60).padStart(2, '0');
    timer.textContent = `${minutes}:${secondsLeft}`;
    meter.setAttribute('aria-valuenow', String(remaining));
    progress.style.width = `${(remaining / duration) * 100}%`;
    if (remaining > 0) return;

    window.clearInterval(authLockoutInterval);
    authLockoutInterval = null;
    screen.classList.remove('is-locked');
    document.getElementById('auth-title').textContent = 'Sign in to BOB.';
    panel.hidden = true;
    form.hidden = false;
    input.disabled = false;
    button.disabled = false;
    showAuthFeedback('You can try signing in again now.');
    input.focus();
  };
  updateLockout();
  authLockoutInterval = window.setInterval(updateLockout, 1000);
}

async function initialize() {
  try {
    const auth = await request('/auth/status');
    state.authRequired = auth.required;
    document.querySelector('[data-account-menu="logout"]').hidden = !auth.required;
    if (auth.authenticated) sessionStorage.removeItem(GUEST_KEY);
    if (auth.required && !auth.authenticated) {
      const signinError = new URLSearchParams(window.location.search).get('signin_error');
      if (signinError) window.history.replaceState(null, '', window.location.pathname);
      if (auth.guest_chat && !signinError && sessionStorage.getItem(GUEST_KEY) === '1') {
        await startGuestChat();
        return;
      }
      showAuthFeedback(SIGNIN_ERRORS[signinError] || '');
      document.getElementById('password-login').hidden = !auth.password;
      document.getElementById('google-login').hidden = !auth.google;
      document.getElementById('google-login').classList.toggle('is-secondary', Boolean(auth.password));
      document.getElementById('guest-chat-button').hidden = !auth.guest_chat;
      document.getElementById('access-code-login').hidden = auth.provider !== 'access_code';
      document.getElementById('auth-screen').hidden = false;
      return;
    }
    state.hasAccount = auth.provider === 'account';
    document.getElementById('app-shell').hidden = false;
    await loadAppData();
  } catch (error) {
    document.getElementById('app-shell').hidden = false;
    toast(`Can't reach the Second Brain server: ${error.message}. Start it with python server.py.`, true);
  }
}

async function startGuestChat() {
  state.guest = true;
  sessionStorage.setItem(GUEST_KEY, '1');
  document.getElementById('auth-screen').hidden = true;
  document.getElementById('app-shell').hidden = false;
  document.getElementById('guest-banner').hidden = false;
  document.querySelector('[data-account-menu="logout"]').textContent = 'Sign in';
  document.getElementById('sync-label').textContent = 'Guest chat';
  document.getElementById('sync-detail').textContent = 'Notes and tasks need an account';
  await loadAppData();
}

function leaveGuestChat() {
  sessionStorage.removeItem(GUEST_KEY);
  window.location.reload();
}

function setSignupMode(signup) {
  const form = document.getElementById('password-login');
  form.dataset.mode = signup ? 'signup' : 'signin';
  document.getElementById('auth-title').textContent = signup ? 'Create your account.' : 'Sign in to BOB.';
  document.getElementById('signup-name-field').hidden = !signup;
  document.getElementById('password-hint').hidden = !signup;
  document.getElementById('login-password').autocomplete = signup ? 'new-password' : 'current-password';
  document.getElementById('password-submit-label').textContent = signup ? 'Create account' : 'Sign in';
  document.getElementById('auth-mode-switch').textContent = signup ? 'Already have an account? Sign in' : 'New to BOB? Create an account';
  showAuthFeedback('');
}

async function loadAppCatalog() {
  const result = await request('/apps');
  state.appCatalog = result.apps || {};
}

async function loadAppData() {
  try {
    await Promise.all([loadNotes(), loadTasks(), loadConfig(), loadAccountProfile(), loadAppCatalog()]);
    restoreChatThread('chat-thread');
    restoreChatThread('knowledge-chat-thread');
    applyAppearance();
    await checkReminders();
    if (!state.reminderTimer) state.reminderTimer = window.setInterval(checkReminders, 30_000);
  } catch (error) {
    toast(`Couldn't load your workspace: ${error.message}`, true);
  }
}

async function loadAccountProfile() {
  document.getElementById('logout-button').hidden = !state.authRequired || state.guest;
  if (!state.hasAccount) {
    const contact = readObjectStore(CONTACT_STORE, {});
    state.contactEmail = contact.email || '';
    state.contactPhone = contact.phone || '';
    state.messagingConsent = contact.messagingConsent === true;
    state.notifications = { ...DEFAULT_NOTIFICATIONS, ...readObjectStore(NOTIFICATION_STORE, {}) };
    document.getElementById('profile-email').textContent = state.guest ? 'Guest · saved in this browser only' : 'Local profile';
    document.getElementById('profile-description').textContent = 'Set your display name and reminder contacts. Local profile details are saved in this browser.';
    document.getElementById('settings-account').textContent = 'Your profile is saved in this browser.';
    renderContactSummary();
    return;
  }
  const profile = await request('/profile');
  state.profileName = (profile.display_name || '').trim().slice(0, 60);
  state.profileEmail = profile.email || '';
  state.signInMethod = profile.sign_in_method || 'google';
  state.contactEmail = profile.notification_email || '';
  state.contactPhone = profile.phone_number || '';
  state.messagingConsent = profile.messaging_consent === true;
  state.notifications = { ...DEFAULT_NOTIFICATIONS, ...(profile.notifications || {}) };
  renderProfile();
  document.getElementById('profile-description').textContent = 'Reminder contacts are separate from your sign-in email.';
  document.getElementById('profile-email').textContent = `Signed in as ${state.profileEmail}`;
  document.getElementById('settings-account').textContent = state.profileEmail
    ? `Signed in as ${state.profileEmail}. Your workspace stays attached to this account.`
    : 'Your signed-in account has a private workspace.';
  renderContactSummary();
}

async function signOut() {
  if (state.guest) {
    leaveGuestChat();
    return;
  }
  try {
    await request('/auth/logout', { method: 'POST' });
    window.location.reload();
  } catch (error) {
    toast(`Couldn't sign out: ${error.message}`, true);
  }
}

document.querySelectorAll('.nav-item[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
document.querySelectorAll('[data-domain]').forEach(button => button.addEventListener('click', () => setActiveDomain(button.dataset.domain)));
document.getElementById('workspace-switcher').addEventListener('click', () => {
  const nextDomain = state.activeDomain === 'personal' ? 'workspace' : 'personal';
  setActiveDomain(nextDomain);
  toast(`Switched to the ${nextDomain} domain.`);
});
document.getElementById('chat-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = document.getElementById('chat-input');
  const prompt = input.value;
  input.value = '';
  submitChat(prompt);
});
document.getElementById('knowledge-chat-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = document.getElementById('knowledge-chat-input');
  const prompt = input.value;
  input.value = '';
  submitChat(prompt, 'knowledge-chat-thread');
});
document.getElementById('knowledge-chat-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    document.getElementById('knowledge-chat-form').requestSubmit();
  }
});
document.getElementById('chat-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey) {
    event.preventDefault();
    document.getElementById('chat-form').requestSubmit();
  }
});
document.querySelectorAll('.suggestion').forEach(button => button.addEventListener('click', () => submitChat(button.dataset.prompt)));
document.getElementById('attach-button').addEventListener('click', () => document.getElementById('file-input').click());
document.getElementById('file-input').addEventListener('change', event => {
  importFiles(event.target.files);
  event.target.value = '';
});
['add-note-top', 'add-notes-action', 'brain-card-add', 'add-note-page', 'empty-add-note'].forEach(id => document.getElementById(id).addEventListener('click', () => showModal('note-modal')));
['create-task-action', 'add-task-inline', 'add-task-page'].forEach(id => document.getElementById(id).addEventListener('click', () => {
  state.pendingImplicitApp = null;
  document.getElementById('task-modal-hint').textContent = 'Add app-linked subtasks after creating it';
  document.getElementById('task-domain').value = state.activeDomain;
  showModal('task-modal');
}));
document.getElementById('see-all-tasks').addEventListener('click', () => setView('tasks'));
document.getElementById('open-instagram-action').addEventListener('click', () => openApp('instagram'));
document.getElementById('add-space').addEventListener('click', () => showModal('space-modal'));
document.getElementById('add-app-button').addEventListener('click', () => showModal('shortcut-modal'));
document.getElementById('manage-apps-button').addEventListener('click', () => showModal('shortcut-modal'));
document.getElementById('help-button').addEventListener('click', () => showModal('help-modal'));
document.getElementById('profile-button').addEventListener('click', () => {
  populateProfileForm();
  showModal('profile-modal');
});
document.getElementById('edit-profile-settings').addEventListener('click', () => {
  populateProfileForm();
  showModal('profile-modal');
});
const accountMenu = document.getElementById('account-menu');
const accountMenuTrigger = document.getElementById('account-menu-trigger');
accountMenuTrigger.addEventListener('click', () => {
  const isOpen = !accountMenu.hidden;
  accountMenu.hidden = isOpen;
  accountMenuTrigger.setAttribute('aria-expanded', String(!isOpen));
});
accountMenu.addEventListener('click', event => {
  const action = event.target.closest('[data-account-menu]');
  if (!action) return;
  accountMenu.hidden = true;
  accountMenuTrigger.setAttribute('aria-expanded', 'false');
  if (action.dataset.accountMenu === 'profile') {
    populateProfileForm();
    showModal('profile-modal');
  } else if (action.dataset.accountMenu === 'settings') {
    setView('settings');
  } else if (action.dataset.accountMenu === 'logout') {
    signOut();
  }
});
document.addEventListener('click', event => {
  if (!event.target.closest('.account-menu-wrap') && !accountMenu.hidden) {
    accountMenu.hidden = true;
    accountMenuTrigger.setAttribute('aria-expanded', 'false');
  }
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !accountMenu.hidden) {
    accountMenu.hidden = true;
    accountMenuTrigger.setAttribute('aria-expanded', 'false');
    accountMenuTrigger.focus();
  }
});
document.getElementById('theme-choice').addEventListener('change', event => {
  state.appearance.theme = event.target.value;
  saveAppearance();
});
document.getElementById('background-choice').addEventListener('change', event => {
  state.appearance.background = event.target.value;
  saveAppearance();
});
document.getElementById('motion-choice').addEventListener('change', event => {
  state.appearance.reduceMotion = event.target.checked;
  saveAppearance();
});
document.getElementById('logout-button').addEventListener('click', signOut);
document.getElementById('enable-push').addEventListener('click', enablePush);
document.getElementById('auto-complete-parent').addEventListener('change', event => {
  state.autoCompleteParent = event.currentTarget.checked;
  localStorage.setItem(AUTO_COMPLETE_KEY, String(state.autoCompleteParent));
  toast(state.autoCompleteParent ? 'Projects will finish when all their steps are checked.' : 'You’ll mark each project complete yourself.');
});
document.getElementById('file-consent-check').addEventListener('change', event => {
  document.getElementById('confirm-file-selection').disabled = !event.target.checked;
});
document.getElementById('confirm-file-selection').addEventListener('click', () => {
  hideModal(document.getElementById('file-consent-modal'));
  document.getElementById('task-file-input').click();
});
document.getElementById('task-file-input').addEventListener('change', event => {
  uploadAttachments(event.target.files);
  event.target.value = '';
});
document.querySelectorAll('[data-close-modal]').forEach(button => button.addEventListener('click', () => hideModal(button.closest('dialog'))));
document.querySelectorAll('dialog').forEach(modal => modal.addEventListener('click', event => {
  if (event.target === modal) hideModal(modal);
}));

document.getElementById('note-form').addEventListener('submit', async event => {
  event.preventDefault();
  const title = document.getElementById('note-title').value.trim();
  const content = document.getElementById('note-content').value.trim();
  if (!title || !content) return toast('Add a title and some note content first.', true);
  const button = document.getElementById('save-note-button');
  button.disabled = true;
  try {
    await saveNote(title, content, document.getElementById('note-space').value, 'manual');
    event.target.reset();
    hideModal(document.getElementById('note-modal'));
    toast('Saved to your second brain.');
  } catch (error) {
    toast(`Couldn't save that note: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('profile-form').addEventListener('submit', async event => {
  event.preventDefault();
  const profile = profileSettingsPayload();
  if (!profile.display_name) return toast('Enter the name you want BOB to use.', true);
  if (profile.notification_email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(profile.notification_email)) {
    return toast('Enter a valid reminder email address.', true);
  }
  if (profile.phone_number && !/^\+[1-9]\d{7,14}$/.test(profile.phone_number)) {
    return toast('Enter a phone number in international format, such as +14155550123.', true);
  }
  if (profile.notifications.email && !profile.notification_email) return toast('Add a reminder email before enabling email reminders.', true);
  if ((profile.notifications.sms || profile.notifications.whatsapp) && !profile.phone_number) {
    return toast('Add a phone number before enabling SMS or WhatsApp reminders.', true);
  }
  if ((profile.notifications.sms || profile.notifications.whatsapp) && !profile.messaging_consent) {
    return toast('Confirm consent before enabling SMS or WhatsApp reminders.', true);
  }
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const saved = await persistProfileSettings(profile);
    state.profileName = saved.display_name;
    state.contactEmail = saved.notification_email;
    state.contactPhone = saved.phone_number;
    state.messagingConsent = saved.messaging_consent;
    state.notifications = { ...DEFAULT_NOTIFICATIONS, ...saved.notifications };
  } catch (error) {
    toast(`Couldn't save your profile settings: ${error.message}`, true);
    return;
  } finally {
    button.disabled = false;
  }
  renderProfile();
  renderContactSummary();
  hideModal(document.getElementById('profile-modal'));
  toast(`Profile and reminder preferences saved for ${state.profileName}.`);
});

document.getElementById('task-form').addEventListener('submit', async event => {
  event.preventDefault();
  const title = document.getElementById('task-title').value.trim();
  if (!title) return;
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const reminderValue = document.getElementById('task-reminder').value;
    const dueValue = document.getElementById('task-due').value;
    const estimateValue = document.getElementById('task-estimate').value;
    const task = await createTask(
      title,
      document.getElementById('task-space').value,
      document.getElementById('task-notes').value.trim(),
      reminderValue ? new Date(reminderValue).toISOString() : null,
      estimateValue ? Number(estimateValue) : null,
      {
        domain: document.getElementById('task-domain').value,
        dueAt: dueValue ? new Date(dueValue).toISOString() : null,
        priority: document.getElementById('task-priority').value
      }
    );
    const app = state.pendingImplicitApp;
    state.pendingImplicitApp = null;
    let appLinkError = '';
    if (app) {
      try {
        await updateTask(task.id, {
          subtasks: [{
            id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
            title: `Work on ${title} in ${app.name}`.slice(0, 180),
            notes: document.getElementById('task-notes').value.trim(),
            app_name: app.name,
            app_url: app.url,
            done: false
          }]
        });
      } catch (error) {
        appLinkError = error.message;
      }
    }
    event.target.reset();
    document.getElementById('task-domain').value = state.activeDomain;
    document.getElementById('task-modal-hint').textContent = 'Add app-linked subtasks after creating it';
    hideModal(document.getElementById('task-modal'));
    if (appLinkError) {
      toast(`Task saved, but couldn't attach the ${app.name} step: ${appLinkError}`, true);
    } else {
      toast(app
        ? `Task saved with an app-linked step for ${app.name}.`
        : 'Task added and prioritized by urgency.');
    }
  } catch (error) {
    toast(`Couldn't create task: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('subtask-form').addEventListener('submit', async event => {
  event.preventDefault();
  const task = state.tasks.find(item => item.id === state.pendingTaskId);
  if (!task) return toast('This task is no longer available. Refresh and try again.', true);
  const title = document.getElementById('subtask-title').value.trim();
  const appName = document.getElementById('subtask-app').value;
  let appUrl = document.getElementById('subtask-url').value.trim();
  if (!appUrl && appName && appName !== 'Custom link') appUrl = APP_URLS[appName.toLowerCase()] || '';
  if (appName === 'Custom link' && !appUrl) return toast('Add the URL for your custom app link.', true);
  if (appUrl) {
    try {
      if (!['https:', 'http:'].includes(new URL(appUrl).protocol)) throw new Error();
    } catch {
      return toast('Enter a valid http or https app URL.', true);
    }
  }
  const subtask = {
    id: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
    title,
    notes: document.getElementById('subtask-notes').value.trim(),
    app_name: appName === 'Custom link' ? (appUrl ? new URL(appUrl).hostname : '') : appName,
    app_url: appUrl,
    done: false
  };
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await updateTask(task.id, { subtasks: [...(task.subtasks || []), subtask] });
    event.target.reset();
    hideModal(document.getElementById('subtask-modal'));
    toast('Subtask added.');
  } catch (error) {
    toast(`Couldn't add subtask: ${error.message}`, true);
  } finally {
    button.disabled = false;
  }
});

document.getElementById('space-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = document.getElementById('space-title').value.trim();
  if (!name) return;
  if (state.spaces.includes(name) || ['All your work', 'Instagram', 'Product studio', 'Life & learning'].includes(name)) return toast('A space with that name already exists.', true);
  state.spaces.push(name);
  saveStore(STORE.spaces, state.spaces);
  state.activeSpace = name;
  renderSpaces();
  renderTasks();
  event.target.reset();
  hideModal(document.getElementById('space-modal'));
  toast(`Created the ${name} space.`);
});

document.getElementById('shortcut-form').addEventListener('submit', event => {
  event.preventDefault();
  const name = document.getElementById('shortcut-name').value.trim();
  const url = document.getElementById('shortcut-url').value.trim();
  try {
    const parsed = new URL(url);
    if (!['https:', 'http:'].includes(parsed.protocol)) throw new Error('URL must use http or https');
  } catch {
    return toast('Enter a valid http or https website URL.', true);
  }
  if (APP_URLS[name.toLowerCase()] || state.shortcuts.some(item => item.name.toLowerCase() === name.toLowerCase())) return toast('A shortcut with that name already exists.', true);
  state.shortcuts.push({ name, url });
  saveStore(STORE.shortcuts, state.shortcuts);
  renderShortcuts();
  event.target.reset();
  hideModal(document.getElementById('shortcut-modal'));
  toast(`Added ${name} to your toolkit.`);
});

document.getElementById('app-launch-confirm').addEventListener('click', () => {
  if (!pendingAppLaunch) return hideModal(document.getElementById('app-launch-modal'));
  const launch = pendingAppLaunch;
  pendingAppLaunch = null;
  state.seenAppNotices = [...new Set([...state.seenAppNotices, launch.key])];
  saveStore(APP_NOTICE_KEY, state.seenAppNotices);
  hideModal(document.getElementById('app-launch-modal'));
  openValidatedUrl(launch.url, launch.name);
});

document.getElementById('access-code-login').addEventListener('submit', async event => {
  event.preventDefault();
  const input = document.getElementById('access-code');
  const button = event.target.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await request('/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ access_token: input.value })
    });
    input.value = '';
    input.removeAttribute('aria-invalid');
    showAuthFeedback('');
    document.getElementById('auth-screen').hidden = true;
    document.getElementById('app-shell').hidden = false;
    state.authRequired = true;
    document.querySelector('[data-account-menu="logout"]').hidden = false;
    await loadAppData();
  } catch (error) {
    if (error.status === 429) {
      startAuthLockout(error.retryAfter);
    } else {
      input.setAttribute('aria-invalid', 'true');
      showAuthFeedback(error.message);
    }
  } finally {
    button.disabled = Boolean(authLockoutInterval);
  }
});
document.getElementById('password-login').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const signup = form.dataset.mode === 'signup';
  const credentials = {
    email: document.getElementById('login-email').value,
    password: document.getElementById('login-password').value
  };
  if (signup) credentials.display_name = document.getElementById('signup-name').value;
  button.disabled = true;
  showAuthFeedback('');
  try {
    await request(signup ? '/auth/signup' : '/auth/signin', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(credentials)
    });
    sessionStorage.removeItem(GUEST_KEY);
    window.location.reload();
  } catch (error) {
    showAuthFeedback(error.message);
    button.disabled = false;
  }
});
document.getElementById('auth-mode-switch').addEventListener('click', () => {
  setSignupMode(document.getElementById('password-login').dataset.mode !== 'signup');
});
document.getElementById('guest-chat-button').addEventListener('click', startGuestChat);
document.getElementById('guest-sign-in').addEventListener('click', leaveGuestChat);
document.getElementById('access-code').addEventListener('input', event => {
  event.target.removeAttribute('aria-invalid');
  showAuthFeedback('');
});

document.getElementById('knowledge-search').addEventListener('input', event => renderKnowledge(event.target.value));
document.addEventListener('click', async event => {
  const dismissReminder = event.target.closest('[data-reminder-dismiss]');
  if (dismissReminder) {
    const key = dismissReminder.dataset.reminderDismiss;
    state.dismissedReminders = [...new Set([...state.dismissedReminders, key])];
    saveStore(REMINDER_STORE.dismissed, state.dismissedReminders);
    document.querySelectorAll('[data-reminder-key]').forEach(card => {
      if (card.dataset.reminderKey === key) card.remove();
    });
    return;
  }
  const snoozeReminder = event.target.closest('[data-reminder-snooze]');
  if (snoozeReminder) {
    const task = state.tasks.find(item => item.id === snoozeReminder.dataset.reminderSnooze);
    if (!task) return;
    const oldKey = reminderKey(task);
    try {
      await updateTask(task.id, { remind_at: new Date(Date.now() + 10 * 60 * 1000).toISOString() });
      removeStickyReminder(task.id);
      state.dismissedReminders = state.dismissedReminders.filter(key => key !== oldKey);
      state.notifiedReminders = state.notifiedReminders.filter(key => key !== oldKey);
      saveStore(REMINDER_STORE.dismissed, state.dismissedReminders);
      saveStore(REMINDER_STORE.notified, state.notifiedReminders);
      toast('Reminder snoozed for 10 minutes.');
    } catch (error) {
      toast(`Couldn't snooze reminder: ${error.message}`, true);
    }
    return;
  }
  const doneReminder = event.target.closest('[data-reminder-done]');
  if (doneReminder) {
    try {
      await updateTask(doneReminder.dataset.reminderDone, { done: true });
      removeStickyReminder(doneReminder.dataset.reminderDone);
      toast('Task completed. Nice work.');
    } catch (error) {
      toast(`Couldn't complete task: ${error.message}`, true);
    }
    return;
  }
  const spaceButton = event.target.closest('[data-space]');
  if (spaceButton) {
    state.activeSpace = spaceButton.dataset.space;
    renderSpaces();
    renderTasks();
    document.getElementById('breadcrumb-current').textContent = state.activeSpace === 'All your work' ? 'Home' : state.activeSpace;
    return;
  }
  const addSubtaskButton = event.target.closest('[data-add-subtask]');
  if (addSubtaskButton) {
    state.pendingTaskId = addSubtaskButton.dataset.addSubtask;
    document.getElementById('subtask-form').reset();
    showModal('subtask-modal');
    return;
  }
  const attachFilesButton = event.target.closest('[data-attach-files]');
  if (attachFilesButton) {
    state.pendingTaskId = attachFilesButton.dataset.attachFiles;
    document.getElementById('file-consent-check').checked = false;
    document.getElementById('confirm-file-selection').disabled = true;
    showModal('file-consent-modal');
    return;
  }
  const toggleSubtask = event.target.closest('[data-toggle-subtask]');
  if (toggleSubtask) {
    const task = state.tasks.find(item => item.id === toggleSubtask.dataset.taskId);
    const subtask = task && task.subtasks.find(item => item.id === toggleSubtask.dataset.toggleSubtask);
    if (!task || !subtask) return;
    try {
      const subtasks = task.subtasks.map(item => item.id === subtask.id ? { ...item, done: !item.done } : item);
      const changes = { subtasks };
      if (state.autoCompleteParent && subtasks.length) changes.done = subtasks.every(item => item.done);
      await updateTask(task.id, changes);
    } catch (error) {
      toast(`Couldn't update subtask: ${error.message}`, true);
    }
    return;
  }
  const openSubtask = event.target.closest('[data-subtask-open]');
  if (openSubtask) {
    const task = state.tasks.find(item => item.id === openSubtask.dataset.taskId);
    const subtask = task && task.subtasks.find(item => item.id === openSubtask.dataset.subtaskOpen);
    if (subtask) openUrl(subtask.app_url, subtask.app_name);
    return;
  }
  const toggleButton = event.target.closest('[data-toggle-task]');
  if (toggleButton) {
    const task = state.tasks.find(item => item.id === toggleButton.dataset.toggleTask);
    if (!task) return;
    try {
      await updateTask(task.id, { done: !task.done });
    } catch (error) {
      toast(`Couldn't update task: ${error.message}`, true);
    }
    return;
  }
  const deleteButton = event.target.closest('[data-delete-task]');
  if (deleteButton) {
    try {
      await deleteTask(deleteButton.dataset.deleteTask);
    } catch (error) {
      toast(`Couldn't delete task: ${error.message}`, true);
    }
    return;
  }
  const removeFileButton = event.target.closest('[data-remove-file]');
  if (removeFileButton) {
    try {
      await request(`/attachments/${encodeURIComponent(removeFileButton.dataset.removeFile)}`, { method: 'DELETE' });
      state.tasks = state.tasks.map(task => ({
        ...task,
        attachments: (task.attachments || []).filter(file => file.id !== removeFileButton.dataset.removeFile)
      }));
      renderTasks();
      toast('Removed the task attachment.');
    } catch (error) {
      toast(`Couldn't remove attachment: ${error.message}`, true);
    }
    return;
  }
  const appButton = event.target.closest('.app-link');
  if (appButton) {
    if (appButton.dataset.customUrl) openUrl(appButton.dataset.customUrl);
    else openApp(appButton.dataset.app);
  }
});

document.getElementById('subtask-app').addEventListener('change', event => {
  const url = document.getElementById('subtask-url');
  const app = event.target.value;
  url.placeholder = app === 'Custom link' ? 'https://...' : app ? (APP_URLS[app.toLowerCase()] || 'https://...') : 'https://...';
});

renderSpaces();
renderShortcuts();
renderProfile();
applyAppearance();
initialize();

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('/service-worker.js').catch(error => console.error('Service worker registration failed:', error));
}
