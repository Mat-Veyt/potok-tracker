// Поток — трекер задач с правилами workflow. Данные хранятся в localStorage.
(function () {
  'use strict';

  const KEY = 'potok_v1';
  const SESSION = 'potok_session';

  const STATUSES = [
    { id: 'backlog', name: 'Бэклог' },
    { id: 'ready', name: 'К выполнению' },
    { id: 'progress', name: 'В работе' },
    { id: 'review', name: 'На проверке' },
    { id: 'done', name: 'Готово' }
  ];
  const DEPTS = ['Приём заказов', 'Производство', 'Монтаж', 'Логистика'];
  const ROLES = { admin: 'Администратор', manager: 'Руководитель', employee: 'Сотрудник' };
  const PRIORITIES = { low: 'Низкий', mid: 'Средний', high: 'Высокий' };

  function seed() {
    const users = [
      { id: 1, name: 'Виктория Гусева', role: 'admin', dept: 'Приём заказов' },
      { id: 2, name: 'Роман Исаев', role: 'manager', dept: 'Производство' },
      { id: 3, name: 'Олег Карпов', role: 'employee', dept: 'Приём заказов' },
      { id: 4, name: 'Дарья Ершова', role: 'employee', dept: 'Производство' },
      { id: 5, name: 'Игорь Соловьёв', role: 'employee', dept: 'Производство' },
      { id: 6, name: 'Тимур Назаров', role: 'employee', dept: 'Монтаж' },
      { id: 7, name: 'Светлана Ким', role: 'employee', dept: 'Логистика' }
    ];
    const sprints = [
      { id: 1, name: 'Спринт 1 · 1–14 декабря' },
      { id: 2, name: 'Спринт 2 · 15–28 декабря' }
    ];
    const t = (id, title, dept, status, assigneeId, due, priority, sprint, blockedBy) =>
      ({ id, title, dept, status, assigneeId, due, priority, sprint, blockedBy: blockedBy || [], desc: '', comments: [] });
    const tasks = [
      t(1, 'Заказ №214: выезд на замер', 'Приём заказов', 'done', 3, '2026-12-08', 'high', 1),
      t(2, 'Заказ №214: чертёж и расчёт', 'Производство', 'done', 4, '2026-12-11', 'high', 1, [1]),
      t(3, 'Заказ №214: изготовление корпуса', 'Производство', 'progress', 5, '2026-12-16', 'high', 2, [2]),
      t(4, 'Заказ №214: монтаж на объекте', 'Монтаж', 'ready', null, '2026-12-20', 'high', 2, [3]),
      t(5, 'Заказ №214: доставка', 'Логистика', 'backlog', null, '2026-12-19', 'mid', 2, [3]),
      t(6, 'Заказ №218: выезд на замер', 'Приём заказов', 'done', 3, '2026-12-10', 'high', 1),
      t(7, 'Заказ №218: чертёж и расчёт', 'Производство', 'review', 4, '2026-12-15', 'high', 2, [6]),
      t(8, 'Заказ №218: изготовление корпуса', 'Производство', 'backlog', null, '2026-12-22', 'mid', 2, [7]),
      t(9, 'Заказ №221: выезд на замер', 'Приём заказов', 'progress', 3, '2026-12-14', 'high', 2),
      t(10, 'Заказ №221: чертёж и расчёт', 'Производство', 'backlog', null, '', 'mid', 0, [9]),
      t(11, 'Инвентаризация фурнитуры на складе', 'Логистика', 'ready', 7, '2026-12-18', 'low', 2),
      t(12, 'Обновить прайс на встроенные шкафы', 'Приём заказов', 'backlog', null, '2026-12-27', 'low', 0),
      t(13, 'Собрать акты по ноябрьским заказам', 'Приём заказов', 'done', 1, '2026-12-05', 'mid', 1)
    ];
    return { users, sprints, tasks, log: [], seq: 14 };
  }

  let db = load();
  let session = Number(localStorage.getItem(SESSION)) || null;
  let filters = { sprint: '', dept: '' };

  function load() {
    try {
      const raw = localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : seed();
    } catch (e) {
      return seed();
    }
  }
  function save() { localStorage.setItem(KEY, JSON.stringify(db)); }

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const user = () => db.users.find((u) => u.id === session) || null;
  const byId = (list, id) => list.find((x) => x.id === Number(id));
  const initials = (name) => name.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  const fmtDate = (iso) => {
    if (!iso) return 'без срока';
    const [y, m, d] = iso.split('-');
    return `${d}.${m}.${y}`;
  };
  const today = () => new Date().toISOString().slice(0, 10);
  const isOverdue = (task) => task.due && task.status !== 'done' && task.due < today();
  const openBlockers = (task) => (task.blockedBy || []).map((id) => byId(db.tasks, id)).filter((b) => b && b.status !== 'done');

  // ---------- Права ----------
  function can(action, task) {
    const u = user();
    if (!u) return false;
    const own = task && task.assigneeId === u.id;
    switch (action) {
      case 'editTask': return u.role !== 'employee';
      case 'manageUsers': return u.role === 'admin';
      case 'moveTask': return u.role !== 'employee' || own;
      case 'bypassRules': return u.role === 'admin';
      default: return false;
    }
  }

  // ---------- Правила workflow ----------
  // Возвращает текст запрета или null, если переход разрешён.
  function ruleViolation(task, status) {
    if (can('bypassRules')) return null;
    if (status === 'progress') {
      const blockers = openBlockers(task);
      if (blockers.length) return `Задача заблокирована: сначала закройте «${blockers.map((b) => b.title).join('», «')}»`;
    }
    if (status === 'done') {
      const missing = [];
      if (!task.assigneeId) missing.push('исполнителя');
      if (!task.due) missing.push('срока');
      if (missing.length) return `Нельзя закрыть задачу без ${missing.join(' и ')}`;
    }
    return null;
  }

  function setStatus(task, status) {
    if (!can('moveTask', task)) return notice('Недостаточно прав: это не ваша задача');
    const violation = ruleViolation(task, status);
    if (violation) {
      writeLog(task, `Запрет перехода «${task.title}» в «${statusName(status)}»: ${violation}`);
      return notice(violation);
    }
    task.status = status;
    if ((status === 'ready' || status === 'progress') && !task.assigneeId) autoAssign(task);
    if (status === 'done') releaseDependents(task);
    save();
    render();
  }

  function statusName(id) { return STATUSES.find((s) => s.id === id).name; }

  function autoAssign(task) {
    const candidates = db.users.filter((u) => u.dept === task.dept && u.role === 'employee');
    if (!candidates.length) return writeLog(task, `Автоназначение: в отделе «${task.dept}» нет исполнителей`);
    const load = (u) => db.tasks.filter((t) => t.assigneeId === u.id && t.status !== 'done').length;
    const best = candidates.reduce((a, b) => (load(b) < load(a) ? b : a));
    task.assigneeId = best.id;
    writeLog(task, `Автоназначение: «${task.title}» → ${best.name} (${load(best)} открытых задач до назначения)`);
  }

  function releaseDependents(task) {
    db.tasks.forEach((t) => {
      if ((t.blockedBy || []).includes(task.id) && !openBlockers(t).length) {
        writeLog(t, `Зависимость снята: «${t.title}» больше не заблокирована задачей «${task.title}»`);
      }
    });
  }

  function writeLog(task, text) {
    const u = user();
    db.log.unshift({ date: new Date().toLocaleString('ru-RU'), author: u ? u.name : '—', task: task.title, text });
    db.log = db.log.slice(0, 30);
    save();
  }

  function notice(text) {
    const el = $('#notice');
    el.textContent = text;
    el.classList.remove('hidden');
    clearTimeout(notice.timer);
    notice.timer = setTimeout(() => el.classList.add('hidden'), 5000);
  }

  // ---------- Вход ----------
  function renderLogin() {
    const list = $('#userList');
    list.innerHTML = '';
    db.users.forEach((u) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'user-pick';
      b.innerHTML = `<span class="avatar">${esc(initials(u.name))}</span><span><strong>${esc(u.name)}</strong><br><span class="role-tag">${ROLES[u.role]} · ${esc(u.dept)}</span></span>`;
      b.onclick = () => {
        session = u.id;
        localStorage.setItem(SESSION, String(u.id));
        showApp();
      };
      list.appendChild(b);
    });
  }

  function showApp() {
    $('#login').classList.toggle('hidden', !!user());
    $('#app').classList.toggle('hidden', !user());
    if (!user()) { renderLogin(); return; }
    const u = user();
    $('#userChip').innerHTML = `<span class="avatar">${esc(initials(u.name))}</span> ${esc(u.name)} <span class="role-tag">${ROLES[u.role]}</span>`;
    $('#btnNewTask').classList.toggle('hidden', !can('editTask'));
    $('#btnTeam').classList.toggle('hidden', !can('manageUsers'));
    renderFilters();
    render();
  }

  // ---------- Фильтры ----------
  function fillSelect(sel, items, label) {
    sel.innerHTML = `<option value="">${label}</option>` + items.map((i) => `<option value="${esc(i.id)}">${esc(i.name)}</option>`).join('');
  }

  function renderFilters() {
    fillSelect($('#fSprint'), db.sprints, 'Все спринты');
    $('#fSprint').innerHTML += '<option value="none">Без спринта</option>';
    fillSelect($('#fDept'), DEPTS.map((d) => ({ id: d, name: d })), 'Все отделы');
    $('#fSprint').value = filters.sprint;
    $('#fDept').value = filters.dept;
  }

  function visibleTasks() {
    return db.tasks.filter((t) =>
      (!filters.sprint || (filters.sprint === 'none' ? !t.sprint : t.sprint === Number(filters.sprint))) &&
      (!filters.dept || t.dept === filters.dept));
  }

  // ---------- Доска ----------
  function render() {
    const tasks = visibleTasks();
    $('#boardInfo').textContent = `Показано ${tasks.length} из ${db.tasks.length} задач · заблокированных: ${tasks.filter((t) => openBlockers(t).length).length}`;
    $('#board').innerHTML = STATUSES.map((s) => {
      const list = tasks.filter((t) => t.status === s.id);
      return `<section class="column" data-status="${s.id}">
        <div class="column-head"><h2>${s.name}</h2><span class="count">${list.length}</span></div>
        <div class="column-body">${list.map(cardHtml).join('') || '<div class="empty-col">Нет задач</div>'}</div>
      </section>`;
    }).join('');
    bindCards();
    $('#logCount').textContent = db.log.length ? `(${db.log.length})` : '';
    $('#logList').innerHTML = db.log.map((l) => `<li><strong>${esc(l.date)}</strong> · ${esc(l.author)} · ${esc(l.text)}</li>`).join('') || '<li class="muted">Правила ещё не срабатывали</li>';
  }

  function cardHtml(t) {
    const asg = byId(db.users, t.assigneeId);
    const blockers = openBlockers(t);
    const sprint = byId(db.sprints, t.sprint);
    return `<div class="card ${blockers.length ? 'is-blocked' : ''} ${can('moveTask', t) ? '' : 'locked'}" draggable="${can('moveTask', t)}" data-id="${t.id}">
      <div class="card-title">${esc(t.title)}</div>
      <div class="card-meta">
        <span class="tag">${esc(t.dept)}</span>
        <span class="tag prio-${t.priority}">${PRIORITIES[t.priority]}</span>
        ${sprint ? `<span class="tag">${esc(sprint.name.split(' · ')[0])}</span>` : ''}
      </div>
      ${blockers.length ? `<div class="blocked">⛔ ${blockers.length === 1 ? 'заблокирована: ' + esc(blockers[0].title) : 'заблокирована: ' + blockers.length + ' задачи'}</div>` : ''}
      <div class="card-foot">
        <span class="tag ${isOverdue(t) ? 'overdue' : ''}">${fmtDate(t.due)}</span>
        <span class="avatar" title="${asg ? esc(asg.name) : 'Не назначен — автоназначение при переносе в «К выполнению»'}">${asg ? esc(initials(asg.name)) : '—'}</span>
      </div>
    </div>`;
  }

  function bindCards() {
    $('#board').querySelectorAll('.card').forEach((el) => {
      const t = byId(db.tasks, Number(el.dataset.id));
      el.onclick = () => openTask(t);
      el.ondragstart = (e) => {
        e.dataTransfer.setData('text/plain', String(t.id));
        el.classList.add('dragging');
      };
      el.ondragend = () => el.classList.remove('dragging');
    });
    $('#board').querySelectorAll('.column').forEach((col) => {
      col.ondragover = (e) => { e.preventDefault(); col.classList.add('over'); };
      col.ondragleave = () => col.classList.remove('over');
      col.ondrop = (e) => {
        e.preventDefault();
        col.classList.remove('over');
        const t = byId(db.tasks, Number(e.dataTransfer.getData('text/plain')));
        if (t) setStatus(t, col.dataset.status);
      };
    });
  }

  // ---------- Задача ----------
  let openedId = null;

  function openTask(t) {
    openedId = t.id;
    const editable = can('editTask', t);
    const f = $('#taskForm');
    f.dept.innerHTML = DEPTS.map((d) => `<option>${esc(d)}</option>`).join('');
    f.assigneeId.innerHTML = '<option value="">Не назначен</option>' + db.users.filter((u) => u.dept === t.dept).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
    f.sprint.innerHTML = '<option value="">Без спринта</option>' + db.sprints.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join('');
    f.status.innerHTML = STATUSES.map((s) => `<option value="${s.id}">${s.name}</option>`).join('');
    f.blockedBy.innerHTML = db.tasks.filter((x) => x.id !== t.id).map((x) => `<option value="${x.id}" ${t.blockedBy.includes(x.id) ? 'selected' : ''}>#${x.id} ${esc(x.title)}${x.status !== 'done' ? '' : ' (готово)'}</option>`).join('');
    f.id.value = t.id;
    f.title.value = t.title;
    f.desc.value = t.desc;
    f.dept.value = t.dept;
    f.assigneeId.value = t.assigneeId || '';
    f.due.value = t.due || '';
    f.priority.value = t.priority;
    f.sprint.value = t.sprint || '';
    f.status.value = t.status;
    ['title', 'desc', 'dept', 'assigneeId', 'due', 'priority', 'sprint', 'status', 'blockedBy'].forEach((n) => { f[n].disabled = !editable; });
    $('#taskSave').classList.toggle('hidden', !editable);
    $('#btnAutoAssign').classList.toggle('hidden', !editable);
    renderBlockedInfo(t);
    renderComments(t);
    $('#taskModal').classList.remove('hidden');
  }

  function renderBlockedInfo(t) {
    const blockers = openBlockers(t);
    $('#blockedInfo').textContent = blockers.length
      ? `Заблокирована задачами: ${blockers.map((b) => `«${b.title}»`).join(', ')}. В работу взять нельзя.`
      : 'Открытых блокеров нет — задачу можно брать в работу.';
  }

  function closeModal(m) { m.classList.add('hidden'); }

  function saveTask(data) {
    const id = Number(data.id);
    const t = id ? byId(db.tasks, id) : { id: db.seq++, desc: '', comments: [] };
    if (id && !can('editTask', t)) return notice('Недостаточно прав');
    t.title = data.title.trim();
    t.desc = data.desc.trim();
    t.dept = data.dept;
    t.assigneeId = data.assigneeId ? Number(data.assigneeId) : null;
    t.due = data.due;
    t.priority = data.priority;
    t.sprint = data.sprint ? Number(data.sprint) : null;
    t.blockedBy = [...fBlocked(data.blockedBy)];
    // Смена отдела через окно задачи: исполнитель прежнего отдела не подходит
    if (t.assigneeId && byId(db.users, t.assigneeId).dept !== t.dept) t.assigneeId = null;
    const violation = ruleViolation(t, data.status);
    if (violation) { writeLog(t, `Запрет перехода «${t.title}» в «${statusName(data.status)}» через карточку: ${violation}`); return notice(violation); }
    const autoNeeded = !id || ((data.status === 'ready' || data.status === 'progress') && !t.assigneeId);
    t.status = data.status;
    if (!id) db.tasks.push(t);
    if (autoNeeded && !t.assigneeId) autoAssign(t);
    save();
    closeModal($('#taskModal'));
    render();
  }

  // Multi-select: FormData отдаёт только выбранные значения
  function fBlocked() { return [...$('#taskForm [name="blockedBy"]').selectedOptions].map((o) => Number(o.value)); }

  function renderComments(t) {
    $('#commentList').innerHTML = t.comments.map((c) => {
      const a = byId(db.users, c.authorId);
      return `<div class="comment"><span class="comment-author">${a ? esc(a.name) : '—'}</span><span class="comment-date">${esc(c.date)}</span><p>${esc(c.text)}</p></div>`;
    }).join('') || '<p class="muted">Комментариев пока нет</p>';
  }

  // ---------- Команда ----------
  function renderTeam() {
    $('#teamTable').innerHTML = '<tr><th>Сотрудник</th><th>Роль</th><th>Отдел</th><th>Открытых задач</th></tr>' +
      db.users.map((u) => `<tr><td>${esc(u.name)}</td><td>${ROLES[u.role]}</td><td>${esc(u.dept)}</td><td>${db.tasks.filter((t) => t.assigneeId === u.id && t.status !== 'done').length}</td></tr>`).join('');
  }

  // ---------- События ----------
  function bind() {
    $('#fSprint').onchange = (e) => { filters.sprint = e.target.value; render(); };
    $('#fDept').onchange = (e) => { filters.dept = e.target.value; render(); };
    $('#btnNewTask').onclick = () => openTask({ id: 0, title: '', desc: '', dept: DEPTS[0], assigneeId: null, due: '', priority: 'mid', sprint: db.sprints[0].id, status: 'backlog', blockedBy: [], comments: [] });
    $('#btnTeam').onclick = () => { renderTeam(); $('#teamModal').classList.remove('hidden'); };
    $('#btnLogout').onclick = () => { session = null; localStorage.removeItem(SESSION); showApp(); };
    $('#btnSeed').onclick = (e) => {
      e.preventDefault();
      db = seed();
      save();
      showApp();
      notice('Демо-данные восстановлены');
    };
    document.querySelectorAll('[data-close]').forEach((b) => { b.onclick = () => closeModal(b.closest('.modal')); });
    document.querySelectorAll('.modal').forEach((m) => { m.onclick = (e) => { if (e.target === m) closeModal(m); }; });
    $('#taskForm').onsubmit = (e) => { e.preventDefault(); saveTask(Object.fromEntries(new FormData(e.target))); };
    $('#taskForm [name="dept"]').onchange = (e) => {
      const sel = $('#taskForm [name="assigneeId"]');
      sel.innerHTML = '<option value="">Не назначен</option>' + db.users.filter((u) => u.dept === e.target.value).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
    };
    $('#btnAutoAssign').onclick = () => {
      const draft = Object.assign({}, byId(db.tasks, openedId), { title: $('#taskForm [name="title"]').value, dept: $('#taskForm [name="dept"]').value });
      draft.assigneeId = null;
      autoAssign(draft);
      if (draft.assigneeId) $('#taskForm [name="assigneeId"]').value = draft.assigneeId;
      $('#taskModal [data-close]').first().click();
      openTask(draft);
      notice('Исполнитель подобран автоматически — сохраните задачу');
    };
    $('#commentForm').onsubmit = (e) => {
      e.preventDefault();
      const input = e.target.text;
      const t = byId(db.tasks, openedId);
      if (t && input.value.trim()) {
        t.comments.push({ authorId: session, text: input.value.trim(), date: new Date().toLocaleString('ru-RU') });
        save();
        renderComments(t);
        input.value = '';
      }
    };
    $('#userForm').dept.innerHTML = DEPTS.map((d) => `<option>${esc(d)}</option>`).join('');
    $('#userForm').onsubmit = (e) => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(e.target));
      db.users.push({ id: Math.max(0, ...db.users.map((u) => u.id)) + 1, name: data.name.trim(), role: data.role, dept: data.dept });
      save();
      renderTeam();
      e.target.reset();
    };
  }

  if (!localStorage.getItem(KEY)) save();
  bind();
  showApp();
})();
