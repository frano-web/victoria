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

let me, profiles = {}, events = [], rsvps = [], msgs = [], players = [], kits = [], tab = 'events', filter = 'all', channel;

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
const loadMsgs = async () => { msgs = ((await sb.from('messages').select('*').order('created_at', {ascending:false}).limit(200)).data || []).reverse(); };

async function boot(user) {
  await Promise.all([loadProfiles(), loadEvents(), loadRsvps(), loadMsgs(), loadPlayers(), loadKits()]);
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
    <nav>${[['events','Wydarzenia'],['cal','Kalendarz'],['kits','Stroje'],['chat','Czat'],['me','Profil']].map(([k,n]) => `<button data-tab="${k}">${n}</button>`).join('')}</nav>
    ${isCoach() ? '<button class="fab" id="add" aria-label="Dodaj wydarzenie">+</button>' : ''}`;
  app.querySelectorAll('[data-tab]').forEach(b => b.onclick = () => { tab = b.dataset.tab; show(true); });
  const add = document.getElementById('add'); if (add) add.onclick = () => eventForm();
  show();
}
function show(scroll) {
  app.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab));
  const add = document.getElementById('add'); if (add) add.style.display = tab === 'events' || tab === 'cal' ? '' : 'none';
  const v = document.getElementById('view');
  if (tab === 'events') { v.innerHTML = eventsHtml(); bindEvents(v); }
  else if (tab === 'cal') calView(v, scroll);
  else if (tab === 'kits') kitsView(v);
  else if (tab === 'chat') chatView(v);
  else profileView(v);
}
function refresh() {
  if (!document.getElementById('view')) return;
  if (tab === 'events') show();
  else if (tab === 'kits' || tab === 'cal') show();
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
const noteHtml = e => e.descr ? `<div class="note"><span>Notatka</span>${linkify(e.descr)}</div>` : '';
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
    ${noteHtml(e)}${mine ? `<div class="ok">Ty: ${mine === 'yes' ? 'będę' : 'nie będzie mnie'}</div>` : ''}</div></div>`;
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
  v.querySelectorAll('[data-id]').forEach(b => b.onclick = ev => { if (!ev.target.closest('a')) eventDetail(b.dataset.id); });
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
    ${isCoach() ? `<h2>Osoby w drużynie</h2>${Object.values(profiles).map(p => `<div class="pl"><span>${esc(p.name)}</span>
      <select data-u="${p.id}" ${p.id === me.id ? 'disabled' : ''}><option value="zawodnik" ${p.role === 'zawodnik' ? 'selected' : ''}>zawodnik</option><option value="rodzic" ${p.role === 'rodzic' ? 'selected' : ''}>rodzic</option><option value="trener" ${p.role === 'trener' ? 'selected' : ''}>trener</option></select></div>`).join('')}` : ''}`;
  document.getElementById('lo').onclick = () => sb.auth.signOut();
  const np = document.getElementById('np'); if (np) np.onclick = async () => { await Notification.requestPermission(); show(); };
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
