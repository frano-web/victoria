import {createClient} from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import {SUPABASE_URL, SUPABASE_KEY} from './config.js';

const sb = createClient(SUPABASE_URL, SUPABASE_KEY);
const app = document.getElementById('app');
const TYPES = {trening:'Trening', zgrupowanie:'Zgrupowanie', wyscig:'Wyścig'};
const PLUR = {trening:'Treningi', zgrupowanie:'Zgrupowania', wyscig:'Wyścigi'};
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const linkify = t => esc(t).replace(/\b(https?:\/\/|www\.)[^\s<]+/gi, m => {
  const tail = (m.match(/[.,!?:)\]]+$/) || [''])[0], u = tail ? m.slice(0, -tail.length) : m;
  return `<a href="${/^www\./i.test(u) ? 'https://' + u : u}" target="_blank" rel="noopener noreferrer">${u}</a>${tail}`;
});
const dt = iso => new Date(iso).toLocaleString('pl-PL', {day:'numeric', month:'short', hour:'2-digit', minute:'2-digit'});
const toInput = iso => { const d = new Date(iso); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };
const name = id => profiles[id]?.name || 'Ktoś';
const isCoach = () => me?.role === 'trener';

let me, profiles = {}, events = [], rsvps = [], msgs = [], players = [], kits = [], links = [], tasks = [], assignees = [], taskFiles = [], taskMsgs = [], openThread = null, tab = 'events', filter = 'all', channel;

/* ---------- logowanie ---------- */
function authView(mode = 'in') {
  const up = mode === 'up';
  app.innerHTML = `<main class="auth"><h1>Moja drużyna</h1><form id="af">
    ${up ? '<input name="name" placeholder="Imię i nazwisko" required>' : ''}
    <input name="email" type="email" placeholder="E-mail" required>
    <input name="password" type="password" placeholder="Hasło (min. 6 znaków)" minlength="6" required>
    <button class="btn">${up ? 'Załóż konto' : 'Zaloguj się'}</button><p class="err" id="err"></p></form>
    <button class="link" id="sw">${up ? 'Mam już konto' : 'Nie mam konta'}</button></main>`;
  document.getElementById('sw').onclick = () => authView(up ? 'in' : 'up');
  document.getElementById('af').onsubmit = async e => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.target)), err = document.getElementById('err');
    const r = up ? await sb.auth.signUp({email:f.email, password:f.password, options:{data:{name:f.name}}})
                 : await sb.auth.signInWithPassword({email:f.email, password:f.password});
    if (r.error) err.textContent = r.error.message;
    else if (up && !r.data.session) err.textContent = 'Sprawdź skrzynkę e-mail i potwierdź konto.';
  };
}
sb.auth.onAuthStateChange((ev, s) => {
  if (ev === 'SIGNED_OUT' || !s) { channel?.unsubscribe(); authView(); }
  else if (ev === 'SIGNED_IN' || ev === 'INITIAL_SESSION') boot(s.user);
});

/* ---------- dane ---------- */
const loadProfiles = async () => { const {data} = await sb.from('profiles').select('*'); profiles = Object.fromEntries((data || []).map(p => [p.id, p])); };
const loadEvents = async () => { events = (await sb.from('events').select('*').order('start_at')).data || []; };
const loadRsvps = async () => { rsvps = (await sb.from('rsvps').select('*')).data || []; };
const loadPlayers = async () => { players = (await sb.from('event_players').select('*')).data || []; };
const loadKits = async () => { kits = (await sb.from('kits').select('*').order('created_at')).data || []; };
const inc = (e, u) => { const s = players.find(p => p.event_id === e.id && p.user_id === u)?.state; return e.type === 'trening' ? s !== 'out' : s === 'in'; };
const loadTasks = async () => {
  const [t, a, f, m] = await Promise.all([sb.from('tasks').select('*').order('created_at', {ascending: false}), sb.from('task_assignees').select('*'), sb.from('task_files').select('*'), sb.from('task_messages').select('*').order('created_at')]);
  tasks = t.data || []; assignees = a.data || []; taskFiles = f.data || []; taskMsgs = m.data || [];
};
const loadLinks = async () => { links = (await sb.from('links').select('*').order('created_at')).data || []; };
const loadMsgs = async () => { msgs = ((await sb.from('messages').select('*').order('created_at', {ascending:false}).limit(200)).data || []).reverse(); };

async function boot(user) {
  await Promise.all([loadProfiles(), loadEvents(), loadRsvps(), loadMsgs(), loadPlayers(), loadKits(), loadTasks(), loadLinks()]);
  me = profiles[user.id];
  me.chosen || me.role === 'trener' ? shell() : roleView();
  channel?.unsubscribe();
  channel = sb.channel('live')
    .on('postgres_changes', {event:'*', schema:'public', table:'events'}, async p => {
      await loadEvents();
      if (p.eventType === 'INSERT' && p.new.created_by !== me.id && (p.new.type === 'trening' || isCoach())) notify('Nowe: ' + p.new.title, when(p.new));
      refresh();
    })
    .on('postgres_changes', {event:'*', schema:'public', table:'rsvps'}, async () => { await loadRsvps(); refresh(); })
    .on('postgres_changes', {event:'INSERT', schema:'public', table:'messages'}, async p => {
      if (!profiles[p.new.user_id]) await loadProfiles();
      msgs.push(p.new);
      if (p.new.user_id !== me.id) notify(name(p.new.user_id), p.new.body);
      refresh();
    })
    .on('postgres_changes', {event:'*', schema:'public', table:'event_players'}, async p => {
      await Promise.all([loadPlayers(), loadEvents(), loadRsvps()]);
      if (p.eventType === 'INSERT' && p.new.user_id === me.id && p.new.state === 'in') {
        const e = events.find(x => x.id === p.new.event_id); if (e) notify('Dotyczy Cię: ' + e.title, when(e));
      }
      refresh();
    })
    .on('postgres_changes', {event:'*', schema:'public', table:'kits'}, async () => { await loadKits(); refresh(); })
    .on('postgres_changes', {event:'*', schema:'public', table:'tasks'}, async () => { await loadTasks(); refresh(); })
    .on('postgres_changes', {event:'*', schema:'public', table:'links'}, async () => { await loadLinks(); refresh(); })
    .on('postgres_changes', {event:'*', schema:'public', table:'task_files'}, async () => { await loadTasks(); refresh(); })
    .on('postgres_changes', {event:'*', schema:'public', table:'task_assignees'}, async p => {
      await loadTasks();
      if (p.eventType === 'INSERT' && p.new.user_id === me.id) { const t = tasks.find(x => x.id === p.new.task_id); if (t) notify('Nowe zadanie: ' + t.title, t.due ? 'Termin: ' + t.due : ''); }
      refresh();
    })
    .on('postgres_changes', {event:'*', schema:'public', table:'task_messages'}, async p => {
      await loadTasks();
      const m = p.new;
      if (p.eventType === 'INSERT' && m.user_id !== me.id) {
        const t = tasks.find(x => x.id === m.task_id)?.title || 'zadanie';
        if (isCoach() && profiles[m.user_id]?.role !== 'trener') notify('Pytanie: ' + t, name(m.user_id) + ': ' + m.body);
        else if (m.player_id === me.id) notify('Odpowiedź trenera: ' + t, m.body);
      }
      refresh();
    })
    .subscribe();
}

function roleView() {
  app.innerHTML = `<main class="auth"><h1>Kim jesteś?</h1><p class="m">Wybór jest jednorazowy. Zmienić go może tylko trener.</p>
    <button class="btn" data-r="zawodnik">Jestem zawodnikiem</button><button class="btn g" data-r="rodzic">Jestem rodzicem (tylko podgląd)</button><p class="err" id="err"></p></main>`;
  app.querySelectorAll('[data-r]').forEach(b => b.onclick = async () => {
    const r = await sb.rpc('choose_role', {r: b.dataset.r});
    if (r.error) return document.getElementById('err').textContent = r.error.message;
    await loadProfiles(); me = profiles[me.id]; shell();
  });
}

/* ---------- powiadomienia (działają, gdy aplikacja jest otwarta w tle) ---------- */
function notify(title, body) {
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) new Notification(title, {body});
}

/* ---------- układ ---------- */
function shell() {
  app.innerHTML = `<main id="view"></main>
    <nav>${[['events','Wydarzenia'],['cal','Kalendarz'],['tasks','Posty'],['kits','Stroje'],['chat','Czat'],['links','Linki'],['me','Profil']].map(([k,n]) => `<button data-tab="${k}">${n}${k === 'tasks' ? '<i class="bang" id="bang" hidden>!</i>' : ''}</button>`).join('')}</nav>
    ${isCoach() ? '<button class="fab" id="add" aria-label="Dodaj wydarzenie">+</button>' : ''}`;
  app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; show(true); });
  const add = document.getElementById('add'); if (add) add.onclick = () => tab === 'tasks' ? taskForm() : tab === 'links' ? linkForm() : eventForm();
  show();
}
const unseenCount = () => taskMsgs.filter(m => !m.seen && profiles[m.user_id]?.role !== 'trener').length;
function updateBadge() { const b = document.getElementById('bang'); if (b) b.hidden = !(isCoach() && unseenCount() > 0); }
function show(scroll) {
  updateBadge();
  app.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  app.querySelector('nav .on')?.scrollIntoView({inline: 'center', block: 'nearest'});
  const add = document.getElementById('add'); if (add) add.style.display = tab === 'events' || tab === 'cal' || tab === 'tasks' || tab === 'links' ? '' : 'none';
  const v = document.getElementById('view');
  if (tab === 'events') { v.innerHTML = eventsHtml(); bindEvents(v); fitNotes(v); }
  else if (tab === 'tasks') tasksView(v);
  else if (tab === 'links') linksView(v);
  else if (tab === 'cal') calView(v, scroll);
  else if (tab === 'kits') kitsView(v);
  else if (tab === 'chat') chatView(v);
  else profileView(v);
}
function refresh() {
  if (!document.getElementById('view')) return;
  updateBadge(); openThread?.paint();
  if (tab === 'events') show();
  else if (tab === 'kits' || tab === 'cal' || tab === 'tasks' || tab === 'links') show();
  else if (tab === 'chat') paintMsgs();
}

/* ---------- wydarzenia ---------- */
const endOfDay = iso => { const d = new Date(iso); d.setHours(23, 59, 59, 999); return d; };
const hm = iso => new Date(iso).toLocaleTimeString('pl-PL', {hour: '2-digit', minute: '2-digit'});
const wd = iso => new Date(iso).toLocaleDateString('pl-PL', {weekday: 'long', day: 'numeric', month: 'long'});
const shortD = iso => new Date(iso).toLocaleDateString('pl-PL', {day: 'numeric', month: 'short'});
const cap = t => t.charAt(0).toUpperCase() + t.slice(1);
const multi = e => dkey(new Date(e.start_at)) !== dkey(new Date(e.end_at));
const timed = e => e.has_time !== false;
const when = e => (multi(e) ? `${shortD(e.start_at)} – ${shortD(e.end_at)}` : wd(e.start_at)) + (timed(e) ? `, godz. ${hm(e.start_at)}` : '');
const tm = e => multi(e) ? `${shortD(e.start_at)} – ${shortD(e.end_at)}` + (timed(e) ? ` · ${hm(e.start_at)}` : '') : timed(e) ? hm(e.start_at) : 'Cały dzień';
const badge = e => me.role !== 'zawodnik' ? '' : inc(e, me.id) ? '<span class="tag dot">Dotyczy</span>' : '<span class="tag no">Nie dotyczy</span>';
const rs = e => rsvps.filter(r => r.event_id === e.id);
const openNotes = new Set();
const noteHtml = (e, clamp) => e.descr ? `<div class="note"><span>Notatka</span><div class="nt${clamp && !openNotes.has(e.id) ? ' cl' : ''}"${clamp ? ` data-n="${e.id}"` : ''}>${linkify(e.descr)}</div></div>` : '';
function fitNotes(root) {
  root.querySelectorAll('.nt[data-n]').forEach(n => {
    const id = n.dataset.n, ex = openNotes.has(id);
    if (!ex && n.scrollHeight <= n.clientHeight + 1) return;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'more'; b.textContent = ex ? 'Zwiń' : 'Rozwiń';
    b.onclick = ev => { ev.stopPropagation(); const collapsed = n.classList.toggle('cl'); collapsed ? openNotes.delete(id) : openNotes.add(id); b.textContent = collapsed ? 'Rozwiń' : 'Zwiń'; };
    n.after(b);
  });
}
const dayHead = k => {
  const t = new Date(); t.setDate(t.getDate() + 1);
  const pre = k === dkey(new Date()) ? 'Dziś · ' : k === dkey(t) ? 'Jutro · ' : '';
  return pre + cap(wd(k + 'T12:00:00'));
};
function card(e) {
  const mine = rs(e).find(r => r.user_id === me.id)?.status, na = me.role === 'zawodnik' && !inc(e, me.id);
  return `<div class="ev ${e.type}${na ? ' na' : ''}" data-id="${e.id}" role="button" tabindex="0"><div class="evb">
    <div class="evh"><b>${esc(e.title)}</b><span class="tag">${TYPES[e.type]}</span>${badge(e)}</div>
    <div class="evt">${tm(e)}</div>
    ${e.place || e.extra ? `<div class="evp">${e.place ? '📍 ' + esc(e.place) : ''}${e.place && e.extra ? ' · ' : ''}${esc(e.extra)}</div>` : ''}
    ${noteHtml(e, true)}${mine ? `<div class="ok">Ty: ${mine === 'yes' ? 'będę' : 'nie będzie mnie'}</div>` : ''}</div></div>`;
}
function eventsHtml() {
  const l = events.filter(e => filter === 'all' || e.type === filter), now = new Date(), tk = dkey(now);
  const dk = e => { const k = dkey(new Date(e.start_at)); return k < tk ? tk : k; };
  const up = l.filter(e => endOfDay(e.end_at) >= now).sort((x, y) => dk(x).localeCompare(dk(y)) || x.start_at.localeCompare(y.start_at));
  let h = `<h1>Wydarzenia</h1><div class="chips">${[['all', 'Wszystko'], ...Object.entries(PLUR)].map(([k, n]) => `<button class="chip ${filter === k ? 'on' : ''}" data-f="${k}">${n}</button>`).join('')}</div>`, last = '';
  up.forEach(e => {
    const k = dk(e);
    if (k !== last) { last = k; h += `<div class="dh">${dayHead(k)}</div>`; }
    h += card(e);
  });
  return h + (up.length ? '' : '<div class="empty">Brak nadchodzących wydarzeń.</div>');
}
function bindEvents(v) {
  v.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; show(); });
  v.querySelectorAll('[data-id]').forEach(b => b.onclick = ev => { if (!ev.target.closest('a, .more')) eventDetail(b.dataset.id); });
}
function dlg(html) {
  const d = document.createElement('dialog'); d.innerHTML = '<button type="button" class="x" aria-label="Zamknij">✕</button>' + html; document.body.append(d); d.showModal();
  d.querySelector('.x').onclick = () => d.close();
  d.onclose = () => d.remove(); d.onclick = e => { if (e.target === d) d.close(); }; return d;
}
const roster = e => `<h2>Kogo dotyczy</h2><div class="list">${Object.values(profiles).filter(p => p.role === 'zawodnik').map(p => `<label class="chk"><input type="checkbox" data-pl="${p.id}" ${inc(e, p.id) ? 'checked' : ''} ${isCoach() ? '' : 'disabled'}> ${esc(p.name)}</label>`).join('') || '<div class="m">Brak zawodników</div>'}</div>`;
function eventDetail(id) {
  const e = events.find(x => x.id === id); if (!e) return;
  const st = u => rs(e).find(r => r.user_id === u)?.status;
  const d = dlg(`<div class="${e.type}"><h1 style="padding:0">${esc(e.title)}</h1><span class="tag" style="margin:0">${TYPES[e.type]}</span>${badge(e)}</div>
    <p class="big">${cap(when(e))}</p>
    ${e.place ? `<p class="big2">📍 ${esc(e.place)}</p>` : ''}${e.extra ? `<p class="big2">${esc(e.extra)}</p>` : ''}
    ${noteHtml(e)}
    ${e.created_by ? `<p class="m" style="margin-top:10px">Dodał: ${esc(name(e.created_by))}</p>` : ''}
    ${me.role === 'rodzic' ? '' : me.role === 'zawodnik' && !inc(e, me.id) ? '<div class="hint">To wydarzenie Cię nie dotyczy.</div>' : `<div class="acts">${['yes', 'no'].map(s => `<button class="btn g ${s} ${st(me.id) === s ? 'on' : ''}" data-s="${s}">${s === 'yes' ? 'Będę' : 'Nie będzie mnie'}</button>`).join('')}</div>`}
    ${isCoach() || me.role === 'rodzic' ? roster(e) : ''}
    ${isCoach() ? '<div class="acts"><button class="btn g" id="ed">Edytuj</button><button class="btn d" id="rm">Usuń</button></div>' : ''}`);
  d.querySelectorAll('[data-s]').forEach(b => b.onclick = async () => {
    const s = b.dataset.s;
    const r = st(me.id) === s ? await sb.from('rsvps').delete().match({event_id: id, user_id: me.id})
                              : await sb.from('rsvps').upsert({event_id: id, user_id: me.id, status: s});
    if (r.error) return alert(r.error.message);
    await loadRsvps(); d.close(); show(); eventDetail(id);
  });
  d.querySelectorAll('[data-pl]').forEach(c => c.onchange = async () => {
    const row = {event_id: id, user_id: c.dataset.pl}, mark = e.type === 'trening' ? !c.checked : c.checked;
    const r = mark ? await sb.from('event_players').upsert({...row, state: e.type === 'trening' ? 'out' : 'in'}) : await sb.from('event_players').delete().match(row);
    if (r.error) { c.checked = !c.checked; return alert(r.error.message); }
    await loadPlayers();
  });
  if (isCoach()) {
    d.querySelector('#ed').onclick = () => { d.close(); eventForm(e); };
    d.querySelector('#rm').onclick = async () => { if (!confirm('Usunąć to wydarzenie?')) return; const r = await sb.from('events').delete().eq('id', id); if (r.error) return alert(r.error.message); d.close(); await loadEvents(); show(); };
  }
}
function eventForm(e) {
  const v = e || {type: 'trening', title: '', place: '', extra: '', descr: ''}, kd = iso => dkey(new Date(iso));
  const d0 = e ? kd(e.start_at) : dkey(new Date()), d1 = e ? kd(e.end_at) : d0;
  const ht = e ? timed(e) : true, t0 = e && ht ? new Date(e.start_at).toTimeString().slice(0, 5) : '17:00';
  const d = dlg(`<h1 style="padding:0">${e ? 'Edytuj wydarzenie' : 'Nowe wydarzenie'}</h1><form id="ef">
    <label>Rodzaj</label><select name="type">${Object.entries(TYPES).map(([k2, n]) => `<option value="${k2}" ${v.type === k2 ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <label>Nazwa</label><input name="title" required value="${esc(v.title)}" placeholder="np. Rolka">
    <div class="row"><div><label id="l0">Data</label><input type="date" name="d0" required value="${d0}"></div><div id="w1"><label>Data końca</label><input type="date" name="d1" value="${d1}"></div></div>
    <label class="chk"><input type="checkbox" name="has_time" ${ht ? 'checked' : ''}> Dodaj godzinę</label>
    <input type="time" name="t0" value="${t0}">
    <label>Miejsce</label><input name="place" value="${esc(v.place)}">
    <label id="xl">Kategoria / dystans</label><input name="extra" value="${esc(v.extra)}" placeholder="np. Elita 40 km">
    <label>Notatka (widzą ją wszyscy)</label><textarea name="descr" rows="6" placeholder="np.&#10;10 min rozgrzewka&#10;4 min 100% FTP&#10;20 min rozjazd">${esc(v.descr)}</textarea>
    <label>Uczestnicy</label><div class="hint" style="margin:0 0 6px">Zaznaczeni zobaczą „Dotyczy”, pozostali „Nie dotyczy”. Trening: domyślnie wszyscy. Zgrupowanie i wyścig: domyślnie nikt.</div>
    <div class="row"><button type="button" class="btn g s" id="all">Zaznacz wszystkich</button><button type="button" class="btn g s" id="none">Odznacz wszystkich</button></div>
    <div class="list">${Object.values(profiles).filter(p => p.role === 'zawodnik').map(p => `<label class="chk"><input type="checkbox" data-fp="${p.id}" ${(e ? inc(e, p.id) : v.type === 'trening') ? 'checked' : ''}> ${esc(p.name)}</label>`).join('') || '<div class="m">Brak zawodników</div>'}</div>
    <div class="acts"><button type="button" class="btn g" id="cx">Anuluj</button><button class="btn">Zapisz</button></div></form>`);
  const f = d.querySelector('#ef'), sync = () => {
    const t = f.type.value;
    d.querySelector('#w1').hidden = t === 'trening';
    d.querySelector('#l0').textContent = t === 'trening' ? 'Data' : 'Od';
    d.querySelector('#xl').hidden = f.extra.hidden = t !== 'wyscig';
    f.t0.hidden = !f.has_time.checked;
  };
  const boxes = () => [...d.querySelectorAll('[data-fp]')], setAll = on => boxes().forEach(b => b.checked = on);
  f.type.onchange = () => { sync(); if (!e) setAll(f.type.value === 'trening'); };
  f.has_time.onchange = sync; sync();
  d.querySelector('#all').onclick = () => setAll(true); d.querySelector('#none').onclick = () => setAll(false);
  d.querySelector('#cx').onclick = () => d.close();
  f.onsubmit = async ev => {
    ev.preventDefault();
    const fd = Object.fromEntries(new FormData(f)), tr = fd.type === 'trening', has = f.has_time.checked;
    const k0 = fd.d0, k1 = tr || !fd.d1 ? k0 : fd.d1;
    if (k1 < k0) return alert('Data końca nie może być przed początkiem.');
    const start = new Date(`${k0}T${has ? fd.t0 || '00:00' : '00:00'}`);
    const o = {type: fd.type, title: fd.title.trim(), place: fd.place.trim(), extra: fd.type === 'wyscig' ? fd.extra.trim() : '', descr: fd.descr.trim(), has_time: has,
      start_at: start.toISOString(), end_at: (k1 !== k0 ? new Date(`${k1}T23:59`) : start).toISOString()};
    const r = e ? await sb.from('events').update(o).eq('id', e.id) : await sb.from('events').insert(o).select().single();
    if (r.error) return alert(r.error.message);
    const id = e ? e.id : r.data.id;
    const rows = boxes().filter(b => b.checked === !tr).map(b => ({event_id: id, user_id: b.dataset.fp, state: tr ? 'out' : 'in'}));
    const w = await sb.from('event_players').delete().eq('event_id', id);
    const w2 = rows.length ? await sb.from('event_players').insert(rows) : {};
    if (w.error || w2.error) return alert((w.error || w2.error).message);
    d.close(); await Promise.all([loadEvents(), loadPlayers()]); show();
  };
}

/* ---------- czat ---------- */
function chatView(v) {
  v.innerHTML = `<h1>Czat drużyny</h1><div class="chat"><div id="msgs"></div>
    <form class="send" id="sf"><input name="body" placeholder="Napisz wiadomość…" autocomplete="off" maxlength="2000" required><button class="btn">Wyślij</button></form></div>`;
  paintMsgs(true);
  if (me.role === 'rodzic') { document.getElementById('sf').innerHTML = '<p class="m">Czat tylko do odczytu.</p>'; return; }
  document.getElementById('sf').onsubmit = async e => {
    e.preventDefault(); const i = e.target.body, body = i.value.trim(); if (!body) return;
    i.value = ''; const r = await sb.from('messages').insert({body}); if (r.error) { i.value = body; alert(r.error.message); }
  };
}
function paintMsgs(force) {
  const el = document.getElementById('msgs'); if (!el) return;
  const bottom = force || el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  el.innerHTML = msgs.map(m => `<div class="b ${m.user_id === me.id ? 'me' : ''}"><small>${esc(name(m.user_id))} · ${dt(m.created_at)}</small><p>${linkify(m.body)}</p></div>`).join('') || '<div class="empty">Napisz pierwszą wiadomość.</div>';
  if (bottom) el.scrollTop = el.scrollHeight;
}

/* ---------- profil ---------- */
function profileView(v) {
  const perm = 'Notification' in window ? Notification.permission : 'denied';
  v.innerHTML = `<h1>Profil</h1><div class="pl"><div><b>${esc(me.name)}</b><div class="m">${me.role}</div></div><button class="btn g" id="lo">Wyloguj</button></div>
    ${perm !== 'granted' && perm !== 'denied' ? '<button class="btn" id="np" style="width:100%">Włącz powiadomienia</button>' : `<p class="m">Powiadomienia: ${perm === 'granted' ? 'włączone' : 'zablokowane w ustawieniach przeglądarki'}</p>`}
    ${isCoach() ? `<h2>Osoby w drużynie</h2>${Object.values(profiles).map(p => `<div class="pl"><span>${esc(p.name)}</span><div style="display:flex;gap:6px;align-items:center"><select data-u="${p.id}" ${p.id === me.id ? 'disabled' : ''}><option value="zawodnik" ${p.role === 'zawodnik' ? 'selected' : ''}>zawodnik</option><option value="rodzic" ${p.role === 'rodzic' ? 'selected' : ''}>rodzic</option><option value="trener" ${p.role === 'trener' ? 'selected' : ''}>trener</option></select>${p.id !== me.id && p.role !== 'trener' ? `<button class="btn d s" data-del="${p.id}">Usuń</button>` : ''}</div></div>`).join('')}` : ''}`;
  document.getElementById('lo').onclick = () => sb.auth.signOut();
  const np = document.getElementById('np'); if (np) np.onclick = async () => { await Notification.requestPermission(); show(); };
  v.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
    const p = profiles[b.dataset.del];
    if (!confirm(`Usunąć konto: ${p.name}? Zniknie też jego zapisy, wiadomości i stroje. Nie można tego cofnąć.`)) return;
    const r = await sb.rpc('delete_user', {uid: p.id}); if (r.error) return alert(r.error.message);
    await Promise.all([loadProfiles(), loadRsvps(), loadPlayers(), loadKits(), loadTasks(), loadMsgs()]); show();
  });
  v.querySelectorAll('[data-u]').forEach(s => s.onchange = async () => {
    const r = await sb.rpc('set_role', {uid:s.dataset.u, r:s.value}); if (r.error) alert(r.error.message);
    await loadProfiles(); show();
  });
}

/* ---------- kalendarz ---------- */
const DOW = ['Pn', 'Wt', 'Śr', 'Cz', 'Pt', 'Sb', 'Nd'], MONS = ['sty', 'lut', 'mar', 'kwi', 'maj', 'cze', 'lip', 'sie', 'wrz', 'paź', 'lis', 'gru'];
const dkey = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const monday = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - (x.getDay() + 6) % 7); return x; };
function calView(v, scroll) {
  const tk = dkey(new Date());
  let a = monday(new Date()), z = monday(new Date());
  a.setDate(a.getDate() - 56); z.setDate(z.getDate() + 26 * 7);
  events.forEach(e => { const s = monday(e.start_at), t = monday(e.end_at); if (s < a) a = s; if (t > z) z = t; });
  const byDay = {};
  events.filter(e => filter === 'all' || e.type === filter).forEach(e => {
    const d = new Date(e.start_at), end = new Date(e.end_at); d.setHours(0, 0, 0, 0); end.setHours(0, 0, 0, 0);
    for (let i = 0; d <= end && i < 60; i++, d.setDate(d.getDate() + 1)) (byDay[dkey(d)] ||= []).push(e);
  });
  let h = `<h1>Kalendarz</h1><div class="chips">${[['all', 'Wszystko'], ...Object.entries(PLUR)].map(([k, n]) => `<button class="chip ${filter === k ? 'on' : ''}" data-f="${k}">${n}</button>`).join('')}</div>`, lastM = '';
  for (const w = new Date(a); w <= z; w.setDate(w.getDate() + 7)) {
    const days = [...Array(7)].map((_, i) => { const d = new Date(w); d.setDate(w.getDate() + i); return d; });
    const m = days[3].toLocaleDateString('pl-PL', {month: 'long', year: 'numeric'});
    if (m !== lastM) { h += `<h2>${m}</h2>`; lastM = m; }
    h += `<div class="wk ${days.some(d => dkey(d) === tk) ? 'cur' : ''}">${days.map((d, i) => {
      const k = dkey(d);
      return `<div class="cd ${k === tk ? 'today' : ''} ${k < tk ? 'past' : ''}"><div class="cn"><small>${DOW[i]}</small><b>${d.getDate()}</b><small>${k === tk ? 'dziś' : MONS[d.getMonth()]}</small></div>
        ${(byDay[k] || []).map(e => `<button class="ce ${e.type}${me.role === 'zawodnik' && !inc(e, me.id) ? ' na' : ''}" data-id="${e.id}">${esc(e.title)}</button>`).join('')}</div>`;
    }).join('')}</div>`;
  }
  v.innerHTML = h;
  v.querySelectorAll('[data-f]').forEach(b => b.onclick = () => { filter = b.dataset.f; show(); });
  v.querySelectorAll('[data-id]').forEach(b => b.onclick = () => eventDetail(b.dataset.id));
  if (scroll) v.querySelector('.wk.cur')?.scrollIntoView({block: 'center'});
}

/* ---------- posty / story ---------- */
const KINDS = {post: 'Post', story: 'Instastory'};
const dueTxt = t => new Date(t.due + 'T12:00:00').toLocaleDateString('pl-PL', {weekday: 'short', day: 'numeric', month: 'short'});
const overdue = (t, a) => t.due && !a.done && t.due < dkey(new Date());
const unseenIn = (tid, pid) => taskMsgs.filter(m => m.task_id === tid && m.player_id === pid && !m.seen && profiles[m.user_id]?.role !== 'trener').length;
const byDue = (x, y) => (x[0].due || '9').localeCompare(y[0].due || '9') || (x[0].created_at || '').localeCompare(y[0].created_at || '');
const taskOf = a => [tasks.find(t => t.id === a.task_id), a];
function taskRow(t, a) {
  const q = isCoach() ? unseenIn(t.id, a.user_id) : 0, late = overdue(t, a);
  return `<div class="kr c" data-t="${t.id}">${isCoach() ? `<button type="button" class="k kb ${a.done ? 'on' : ''}" data-dn="${t.id}|${a.user_id}" aria-label="Zmień status">${a.done ? '✓' : '○'}</button>` : `<span class="k ${a.done ? 'on' : ''}">${a.done ? '✓' : '○'}</span>`}<span class="tr"><b>${esc(t.title)}</b><span class="tag" style="--c:#8b95b8">${KINDS[t.kind]}</span>${q ? '<span class="bang in">!</span>' : ''}
    ${t.due ? `<div class="${late ? 'late' : 'm'}">Termin: ${dueTxt(t)}${late ? ' · po terminie' : ''}</div>` : ''}${t.descr ? `<div class="m clip">${esc(t.descr)}</div>` : ''}</span></div>`;
}
function tasksView(v) {
  let h = '<h1>Posty i story</h1>';
  if (isCoach() || me.role === 'rodzic') {
    const ppl = Object.values(profiles).filter(p => p.role === 'zawodnik').sort((a, b) => a.name.localeCompare(b.name, 'pl'));
    h += ppl.map(p => {
      const rows = assignees.filter(a => a.user_id === p.id).map(taskOf).filter(x => x[0]).sort(byDue);
      return rows.length ? `<div class="kit"><b>${esc(p.name)}</b>${rows.map(x => taskRow(...x)).join('')}</div>` : '';
    }).join('');
    const free = tasks.filter(t => !assignees.some(a => a.task_id === t.id));
    if (free.length) h += `<div class="kit"><b>Bez przypisanych zawodników</b>${free.map(t => `<div class="kr c" data-t="${t.id}"><span class="k">○</span><span class="tr"><b>${esc(t.title)}</b></span></div>`).join('')}</div>`;
    if (!tasks.length) h += `<div class="empty">Brak zadań.${isCoach() ? ' Dodaj pierwsze przyciskiem +.' : ''}</div>`;
  } else {
    const mine = assignees.filter(a => a.user_id === me.id).map(taskOf).filter(x => x[0]);
    const todo = mine.filter(x => !x[1].done).sort(byDue), done = mine.filter(x => x[1].done).sort(byDue);
    h += `<h2>Do zrobienia (${todo.length})</h2>` + (todo.map(x => `<div class="kit">${taskRow(...x)}</div>`).join('') || '<div class="empty">Brak zadań do zrobienia.</div>');
    if (done.length) h += '<h2>Wykonane</h2>' + done.map(x => `<div class="kit">${taskRow(...x)}</div>`).join('');
  }
  v.innerHTML = h;
  v.querySelectorAll('[data-dn]').forEach(b => b.onclick = ev => { ev.stopPropagation(); const [tid, uid] = b.dataset.dn.split('|'); toggleDone(tid, uid); });
  v.querySelectorAll('[data-t]').forEach(b => b.onclick = () => taskDetail(b.dataset.t));
}
async function toggleDone(tid, uid) {
  const a = assignees.find(x => x.task_id === tid && x.user_id === uid); if (!a) return;
  const r = await sb.from('task_assignees').update({done: !a.done, done_at: a.done ? null : new Date().toISOString()}).match({task_id: tid, user_id: uid});
  if (r.error) return alert(r.error.message);
  await loadTasks(); show();
}
async function taskDetail(id) {
  const t = tasks.find(x => x.id === id); if (!t) return;
  const as = assignees.filter(a => a.task_id === id), mine = as.find(a => a.user_id === me.id), files = taskFiles.filter(f => f.task_id === id);
  const urls = await Promise.all(files.map(f => sb.storage.from('materials').createSignedUrl(f.path, 3600, {download: f.name}).then(r => r.data?.signedUrl)));
  const wide = isCoach() || me.role === 'rodzic';
  const d = dlg(`<h1 style="padding:0">${esc(t.title)}</h1><span class="tag" style="margin:0;--c:#8b95b8">${KINDS[t.kind]}</span>
    ${t.due ? `<p class="big">Termin: ${cap(wd(t.due + 'T12:00:00'))}</p>` : ''}
    ${t.descr ? `<div class="note"><span>Opis zadania</span>${linkify(t.descr)}</div>` : ''}
    ${files.length ? `<h2>Materiały do pobrania</h2><div class="mats">${files.map((f, i) => urls[i] ? `<a href="${urls[i]}" download="${esc(f.name)}"><img src="${urls[i]}" alt=""><span>${esc(f.name)}</span></a>` : '').join('')}</div>` : ''}
    ${mine ? `<p class="big2">${mine.done ? '✓ Zadanie wykonane' : 'Do wykonania'}</p><div class="acts"><button class="btn g" data-th="${me.id}">Zapytaj trenera</button></div>` : ''}
    ${wide ? `<h2>Zawodnicy</h2>${as.map(a => `<div class="pl"><div>${esc(name(a.user_id))}<br><small>${a.done ? '✓ wykonane' : 'do zrobienia'}</small></div><div style="display:flex;gap:6px">${isCoach() ? `<button class="btn g s" data-tg="${a.user_id}">${a.done ? 'Cofnij' : 'Odhacz'}</button>` : ''}<button class="btn g s" data-th="${a.user_id}">Rozmowa${unseenIn(id, a.user_id) ? ' <span class="bang in">!</span>' : ''}</button></div></div>`).join('') || '<div class="m">Nikt nie jest przypisany</div>'}` : ''}
    ${isCoach() ? '<div class="acts"><button class="btn g" id="te">Edytuj</button><button class="btn d" id="tr">Usuń</button></div>' : ''}`);
  d.querySelectorAll('[data-th]').forEach(b => b.onclick = () => thread(id, b.dataset.th));
  d.querySelectorAll('[data-tg]').forEach(b => b.onclick = async () => { await toggleDone(id, b.dataset.tg); d.close(); taskDetail(id); });
  if (isCoach()) {
    d.querySelector('#te').onclick = () => { d.close(); taskForm(t); };
    d.querySelector('#tr').onclick = async () => {
      if (!confirm('Usunąć to zadanie?')) return;
      if (files.length) await sb.storage.from('materials').remove(files.map(f => f.path));
      const r = await sb.from('tasks').delete().eq('id', id); if (r.error) return alert(r.error.message);
      d.close(); await loadTasks(); show();
    };
  }
}
function thread(tid, pid) {
  const can = me.role !== 'rodzic';
  const d = dlg(`<h1 style="padding:0">Pytania do zadania</h1><p class="m">${esc(tasks.find(x => x.id === tid)?.title)} · ${esc(name(pid))}</p><div id="tmsgs" class="tm"></div>
    ${can ? '<form class="send" id="tf"><input name="body" placeholder="Napisz wiadomość…" autocomplete="off" maxlength="2000" required><button class="btn">Wyślij</button></form>' : '<p class="m">Tylko podgląd.</p>'}`);
  const box = d.querySelector('#tmsgs');
  const paint = () => {
    const l = taskMsgs.filter(m => m.task_id === tid && m.player_id === pid);
    box.innerHTML = l.map(m => `<div class="b ${m.user_id === me.id ? 'me' : ''}"><small>${esc(name(m.user_id))} · ${dt(m.created_at)}</small><p>${linkify(m.body)}</p></div>`).join('') || '<div class="empty">Brak wiadomości.</div>';
    box.scrollTop = box.scrollHeight;
    if (isCoach() && l.some(m => !m.seen && profiles[m.user_id]?.role !== 'trener')) sb.from('task_messages').update({seen: true}).match({task_id: tid, player_id: pid, seen: false});
  };
  openThread = {paint}; d.addEventListener('close', () => { openThread = null; });
  paint();
  const f = d.querySelector('#tf');
  if (f) f.onsubmit = async e => {
    e.preventDefault(); const body = f.body.value.trim(); if (!body) return; f.body.value = '';
    const r = await sb.from('task_messages').insert({task_id: tid, player_id: pid, body, seen: isCoach()});
    if (r.error) { f.body.value = body; return alert(r.error.message); }
    await loadTasks(); paint();
  };
}
function taskForm(t) {
  const v = t || {kind: 'post', title: '', descr: '', due: ''}, as = t ? assignees.filter(a => a.task_id === t.id).map(a => a.user_id) : [], files = t ? taskFiles.filter(f => f.task_id === t.id) : [];
  const d = dlg(`<h1 style="padding:0">${t ? 'Edytuj zadanie' : 'Nowe zadanie'}</h1><form id="tf">
    <label>Rodzaj</label><select name="kind">${Object.entries(KINDS).map(([k, n]) => `<option value="${k}" ${v.kind === k ? 'selected' : ''}>${n}</option>`).join('')}</select>
    <label>Zadanie</label><input name="title" required value="${esc(v.title)}" placeholder="np. Post Penco">
    <label>Termin wykonania (opcjonalnie)</label><input type="date" name="due" value="${v.due || ''}">
    <label>Opis / notatka</label><textarea name="descr" rows="6">${esc(v.descr)}</textarea>
    <label>Materiały do pobrania (zdjęcia)</label><input type="file" name="files" accept="image/*" multiple>
    ${files.map(f => `<label class="chk"><input type="checkbox" data-rf="${f.id}"> Usuń: ${esc(f.name)}</label>`).join('')}
    <label>Zawodnicy</label><div class="row"><button type="button" class="btn g s" id="all">Zaznacz wszystkich</button><button type="button" class="btn g s" id="none">Odznacz wszystkich</button></div>
    <div class="list">${Object.values(profiles).filter(p => p.role === 'zawodnik').map(p => `<label class="chk"><input type="checkbox" data-ap="${p.id}" ${as.includes(p.id) ? 'checked' : ''}> ${esc(p.name)}</label>`).join('') || '<div class="m">Brak zawodników</div>'}</div>
    <div class="acts"><button type="button" class="btn g" id="cx">Anuluj</button><button class="btn" id="sv">Zapisz</button></div></form>`);
  const f = d.querySelector('#tf'), boxes = () => [...d.querySelectorAll('[data-ap]')];
  d.querySelector('#all').onclick = () => boxes().forEach(b => b.checked = true);
  d.querySelector('#none').onclick = () => boxes().forEach(b => b.checked = false);
  d.querySelector('#cx').onclick = () => d.close();
  f.onsubmit = async ev => {
    ev.preventDefault();
    const sv = d.querySelector('#sv'); sv.disabled = true; sv.textContent = 'Zapisywanie…';
    const fail = m => { alert(m); sv.disabled = false; sv.textContent = 'Zapisz'; };
    const fd = new FormData(f), o = {kind: fd.get('kind'), title: fd.get('title').trim(), descr: fd.get('descr').trim(), due: fd.get('due') || null};
    const r = t ? await sb.from('tasks').update(o).eq('id', t.id) : await sb.from('tasks').insert(o).select().single();
    if (r.error) return fail(r.error.message);
    const id = t ? t.id : r.data.id, want = boxes().filter(b => b.checked).map(b => b.dataset.ap);
    const rm = as.filter(u => !want.includes(u)), add = want.filter(u => !as.includes(u));
    if (rm.length) { const x = await sb.from('task_assignees').delete().eq('task_id', id).in('user_id', rm); if (x.error) return fail(x.error.message); }
    if (add.length) { const x = await sb.from('task_assignees').insert(add.map(u => ({task_id: id, user_id: u}))); if (x.error) return fail(x.error.message); }
    const del = [...d.querySelectorAll('[data-rf]:checked')].map(c => files.find(x => x.id === c.dataset.rf));
    if (del.length) { await sb.storage.from('materials').remove(del.map(x => x.path)); await sb.from('task_files').delete().in('id', del.map(x => x.id)); }
    for (const file of fd.getAll('files')) {
      if (!file.size) continue;
      const path = `${id}/${crypto.randomUUID().slice(0, 8)}-${file.name.replace(/[^\w.\-]+/g, '_')}`;
      const up = await sb.storage.from('materials').upload(path, file);
      if (up.error) return fail('Nie udało się wysłać pliku: ' + up.error.message);
      await sb.from('task_files').insert({task_id: id, path, name: file.name});
    }
    d.close(); await loadTasks(); show();
  };
}

/* ---------- linki ---------- */
const hostOf = u => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return u; } };
const fixUrl = u => { u = u.trim(); if (!/^https?:\/\//i.test(u)) u = 'https://' + u; try { return /^https?:$/.test(new URL(u).protocol) ? u : null; } catch { return null; } };
function linksView(v) {
  v.innerHTML = '<h1>Pomocnicze linki</h1>' + (links.map(l => `<div class="lkw"><a class="lk" href="${esc(l.url)}" target="_blank" rel="noopener noreferrer"><b>${esc(l.title)}</b>${l.descr ? `<div class="m">${esc(l.descr)}</div>` : ''}<div class="host">${esc(hostOf(l.url))}</div></a>${isCoach() ? `<button class="btn g s" data-el="${l.id}">Edytuj</button>` : ''}</div>`).join('')
    || `<div class="empty">Brak linków.${isCoach() ? ' Dodaj pierwszy przyciskiem +.' : ''}</div>`);
  v.querySelectorAll('[data-el]').forEach(b => b.onclick = () => linkForm(links.find(x => x.id === b.dataset.el)));
}
function linkForm(l) {
  const d = dlg(`<h1 style="padding:0">${l ? 'Edytuj link' : 'Nowy link'}</h1><form id="lf">
    <label>Nazwa</label><input name="title" required value="${esc(l?.title)}" placeholder="np. Trasa treningowa">
    <label>Adres (URL)</label><input name="url" required value="${esc(l?.url)}" placeholder="https://…">
    <label>Opis (opcjonalnie)</label><input name="descr" value="${esc(l?.descr)}">
    <div class="acts"><button type="button" class="btn g" id="cx">Anuluj</button>${l ? '<button type="button" class="btn d" id="rm">Usuń</button>' : ''}<button class="btn">Zapisz</button></div></form>`);
  const done = async r => { if (r.error) return alert(r.error.message); d.close(); await loadLinks(); show(); };
  d.querySelector('#cx').onclick = () => d.close();
  if (l) d.querySelector('#rm').onclick = async () => { if (confirm('Usunąć ten link?')) done(await sb.from('links').delete().eq('id', l.id)); };
  d.querySelector('#lf').onsubmit = async ev => {
    ev.preventDefault(); const f = new FormData(ev.target), url = fixUrl(f.get('url'));
    if (!url) return alert('Nieprawidłowy adres. Podaj link zaczynający się od http:// lub https://');
    const o = {title: f.get('title').trim(), url, descr: f.get('descr').trim()};
    done(l ? await sb.from('links').update(o).eq('id', l.id) : await sb.from('links').insert(o));
  };
}

/* ---------- stroje ---------- */
const ITEMS = ['Kombinezon krótki', 'Kombinezon długi', 'Spodenki', 'Koszulka', 'Bluza', 'Kurtka'];
function kitsView(v) {
  const ppl = Object.values(profiles).filter(p => p.role === 'zawodnik').sort((a, b) => a.name.localeCompare(b.name, 'pl')), c = isCoach();
  v.innerHTML = `<h1>Stroje</h1>${c ? '' : '<p class="m" style="margin-bottom:10px">Tylko do wglądu.</p>'}` + (ppl.map(p => {
    const k = kits.filter(x => x.user_id === p.id);
    return `<div class="kit"><b>${esc(p.name)}</b>${k.map(x => `<div class="kr ${c ? 'c' : ''}" data-k="${x.id}"><span class="k ${x.given ? 'on' : ''}">${x.given ? '✓' : '○'}</span>
      <span>${esc(x.item)}${x.size ? ' · <b>' + esc(x.size) + '</b>' : ''}${x.note ? `<div class="m">${esc(x.note)}</div>` : ''}</span></div>`).join('') || '<div class="m">Brak przypisanych strojów</div>'}
      ${c ? `<button class="link" data-addk="${p.id}">+ Dodaj strój</button>` : ''}</div>`;
  }).join('') || '<div class="empty">Brak zawodników.</div>');
  if (!c) return;
  v.querySelectorAll('[data-k]').forEach(b => b.onclick = () => kitForm(null, kits.find(x => x.id === b.dataset.k)));
  v.querySelectorAll('[data-addk]').forEach(b => b.onclick = () => kitForm(b.dataset.addk));
}
function kitForm(uid, k) {
  const v = k || {item:'', size:'', note:'', given:true};
  const d = dlg(`<h1 style="padding:0">${k ? 'Edytuj strój' : 'Nowy strój'}</h1><p class="m">${esc(name(k ? k.user_id : uid))}</p><form id="kf">
    <label>Strój</label><input name="item" list="items" required value="${esc(v.item)}"><datalist id="items">${ITEMS.map(i => `<option value="${i}">`).join('')}</datalist>
    <label>Rozmiar</label><input name="size" value="${esc(v.size)}" placeholder="np. M / 164">
    <label>Notatka</label><input name="note" value="${esc(v.note)}" placeholder="np. do wymiany, zwrot po sezonie">
    <label class="chk"><input type="checkbox" name="given" ${v.given ? 'checked' : ''}> Wydany zawodnikowi</label>
    <div class="acts"><button type="button" class="btn g" id="cx">Anuluj</button>${k ? '<button type="button" class="btn d" id="rm">Usuń</button>' : ''}<button class="btn">Zapisz</button></div></form>`);
  const done = async r => { if (r.error) return alert(r.error.message); d.close(); await loadKits(); show(); };
  d.querySelector('#cx').onclick = () => d.close();
  if (k) d.querySelector('#rm').onclick = async () => { if (confirm('Usunąć ten wiersz?')) done(await sb.from('kits').delete().eq('id', k.id)); };
  d.querySelector('#kf').onsubmit = async ev => {
    ev.preventDefault(); const f = new FormData(ev.target);
    const o = {item:f.get('item').trim(), size:f.get('size').trim(), note:f.get('note').trim(), given:f.has('given')};
    done(k ? await sb.from('kits').update(o).eq('id', k.id) : await sb.from('kits').insert({user_id:uid, ...o}));
  };
}
