// Catnip – Oberfläche (reines JavaScript, kein Build nötig).
"use strict";
(function () {
  const TZ = "Europe/Berlin";
  const $ = (id) => document.getElementById(id);
  const Cap = window.Capacitor;
  const NATIVE = !!(Cap && Cap.isNativePlatform && Cap.isNativePlatform());
  const Plugins = (Cap && Cap.Plugins) || {};

  const S = {
    token: localStorage.getItem("catnip_token") || "",
    me: null,
    users: {},
    msgs: new Map(),
    since: null,
    reads: {},
    eventsRev: null,
    tab: "cal",
    replyTo: null,
    editId: null,
    moreOlder: true,
    cal: { y: 0, m: 0, sel: null, day: null, mode: "day", events: [], list: [], week: null, wk: null, wkEvents: [], dayEvents: [], upcoming: [] },
    care: null,
    careWorst: 0,
    cats: { list: [], records: [], events: [], sel: null, loaded: false, resetScroll: false, media: [], mediaUsed: 0, mediaCap: 0, allMedia: false, uploading: null },
    statusOn: localStorage.getItem("catnip_status") !== "0",
    push: { fcm: false, webpush: false, vapid: null },
    syncing: false,
    timer: null,
    apk: null,
    nativeInfo: null,
  };

  // ---------- Hilfen ----------
  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }
  function linkify(html) {
    return html.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, (u) => '<a href="' + u + '" target="_blank" rel="noopener">' + u + "</a>");
  }
  let toastTimer = null;
  function toast(t, ms) {
    const el = $("toast");
    el.textContent = t; el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, ms || 2600);
  }
  async function api(path, opts) {
    opts = opts || {};
    const headers = Object.assign({ authorization: "Bearer " + S.token }, opts.headers || {});
    if (opts.body && typeof opts.body === "string" && !headers["content-type"]) headers["content-type"] = "application/json";
    const res = await fetch(path, Object.assign({}, opts, { headers }));
    let data = null;
    try { data = await res.json(); } catch {}
    if (res.status === 401 && path !== "/api/me") { logout(true); throw new Error("Nicht angemeldet"); }
    if (!res.ok) throw new Error((data && data.error) || "Fehler " + res.status);
    return data;
  }
  const fmtTime = new Intl.DateTimeFormat("de-DE", { timeZone: TZ, hour: "2-digit", minute: "2-digit" });
  const fmtDayKey = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
  const fmtLong = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const fmtLongY = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const fmtMonth = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", month: "long", year: "numeric" });
  const dayKey = (d) => fmtDayKey.format(d instanceof Date ? d : new Date(d));
  const todayKey = () => dayKey(new Date());
  function keyToUtcDate(k) { const [y, m, d] = k.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); }
  function addDays(k, n) { const d = keyToUtcDate(k); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function mondayOf(k) { return addDays(k, -((keyToUtcDate(k).getUTCDay() + 6) % 7)); }
  function dayLabel(k) {
    const t = todayKey();
    if (k === t) return "Heute";
    if (k === addDays(t, -1)) return "Gestern";
    if (k === addDays(t, 1)) return "Morgen";
    const sameYear = k.slice(0, 4) === t.slice(0, 4);
    return (sameYear ? fmtLong : fmtLongY).format(keyToUtcDate(k));
  }
  const user = (id) => S.users[id] || { id, name: id, avatar: "🐱", color: "#7c5cbf" };
  const peer = () => Object.values(S.users).find((u) => S.me && u.id !== S.me.id) || null;
  const colorOf = (id) => (S.users[id] && S.users[id].color) || "#7c5cbf";

  // ---------- Anmeldung ----------
  $("login-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const code = $("login-code").value.trim();
    $("login-error").hidden = true;
    try {
      const res = await fetch("/api/me", { headers: { authorization: "Bearer " + code } });
      if (!res.ok) throw new Error(res.status === 401 ? "Dieser Code passt nicht." : "Server nicht erreichbar.");
      S.token = code;
      localStorage.setItem("catnip_token", code);
      await start();
    } catch (err) {
      $("login-error").textContent = err.message;
      $("login-error").hidden = false;
    }
  });

  function logout(silent) {
    localStorage.removeItem("catnip_token");
    S.token = "";
    clearTimeout(S.timer);
    $("app").hidden = true;
    $("login").hidden = false;
    if (!silent) toast("Abgemeldet");
  }
  $("logout").addEventListener("click", () => { if (confirm("Wirklich abmelden?")) logout(); });

  // ---------- Start ----------
  async function start() {
    const info = await api("/api/me");
    applyMe(info);
    $("login").hidden = true;
    $("app").hidden = false;
    const t = todayKey();
    S.cal.y = Number(t.slice(0, 4)); S.cal.m = Number(t.slice(5, 7)); S.cal.sel = t; S.cal.week = mondayOf(t); S.cal.day = t;
    restoreDraft();
    const params = new URLSearchParams(location.search);
    showTab(params.get("tab") || "cal");
    if (params.get("day")) openDay(params.get("day"));
    if (params.has("tab") || params.has("day")) history.replaceState(null, "", "/");
    await syncNow(true);
    if (!S.me.avatar) editProfile(true);
    setupPush().catch(() => {});
    checkUpdate(false).catch(() => {});
    if (!NATIVE && "serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  }

  function applyMe(info) {
    S.me = info.me;
    S.push = { fcm: info.push.fcm, webpush: info.push.webpush, vapid: info.push.vapid_public };
    for (const u of info.users) S.users[u.id] = u;
    renderProfile();
    renderPeer();
  }

  // ---------- Reiter ----------
  function showTab(tab) {
    if (!["chat", "cal", "cats", "more"].includes(tab)) tab = "cal";
    S.tab = tab;
    localStorage.setItem("catnip_tab", tab);
    $("view-chat").hidden = tab !== "chat";
    $("view-cal").hidden = tab !== "cal";
    $("view-cats").hidden = tab !== "cats";
    $("view-more").hidden = tab !== "more";
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "chat") { scrollToBottom(); markRead(); }
    if (tab === "cal") loadCalendar();
    if (tab === "cats") { renderCats(); loadCats(); }
    if (tab === "more") { refreshPushState(); renderVersion(); renderStatusCard(); renderWidgetCard(); }
    $("care-badge").hidden = !(S.careWorst >= 2 && tab !== "cal");
    schedule();
  }
  document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab)));

  // ---------- Abgleich (Polling) ----------
  function schedule() {
    clearTimeout(S.timer);
    if (!S.token || document.visibilityState === "hidden") return;
    S.timer = setTimeout(() => syncNow(false).catch(() => {}).finally(schedule), S.tab === "chat" ? 3500 : 12000);
  }
  async function syncNow(full) {
    if (S.syncing) return;
    S.syncing = true;
    try {
      const q = !full && S.since ? "?since=" + encodeURIComponent(S.since) : "";
      const d = await api("/api/sync" + q);
      for (const u of d.users) S.users[u.id] = u;
      let changed = false;
      for (const m of d.messages) {
        const old = S.msgs.get(m.id);
        if (!old || old.updated_at !== m.updated_at) { S.msgs.set(m.id, m); changed = true; }
        if (!S.since || m.updated_at > S.since) S.since = m.updated_at;
      }
      if (d.full) S.moreOlder = d.messages.length >= 60;
      if (!S.since) S.since = d.now;
      const readsChanged = JSON.stringify(d.reads) !== JSON.stringify(S.reads);
      S.reads = d.reads;
      renderPeer();
      if (changed || readsChanged || full) renderMessages(changed);
      setBadge(d.unread);
      if (S.tab === "chat" && changed) markRead();
      if (S.eventsRev !== null && d.events_rev !== S.eventsRev && S.tab === "cal") loadCalendar();
      if (S.tab === "cats" && $("sheet").hidden && document.visibilityState === "visible") loadCats();
      S.eventsRev = d.events_rev;
    } finally {
      S.syncing = false;
    }
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") { syncNow(false).catch(() => {}); schedule(); if (S.tab === "chat") markRead(); }
    else clearTimeout(S.timer);
  });
  window.addEventListener("focus", () => { if (S.token) syncNow(false).catch(() => {}); });

  function setBadge(n) {
    const b = $("unread-badge");
    b.hidden = !n || S.tab === "chat";
    b.textContent = n > 99 ? "99+" : String(n);
  }

  // ---------- Chat ----------
  function renderPeer() {
    const p = peer();
    if (!p) { $("peer-name").textContent = "Noch niemand da"; return; }
    $("peer-avatar").textContent = p.avatar || "🐱";
    $("peer-avatar").style.borderColor = p.color || "transparent";
    $("peer-name").textContent = p.name;
    const st = $("peer-status");
    const seen = p.last_seen ? Date.parse(p.last_seen) : 0;
    if (seen && Date.now() - seen < 45000) { st.textContent = "online"; st.classList.add("online"); }
    else {
      st.classList.remove("online");
      st.textContent = seen ? "zuletzt da: " + (dayKey(seen) === todayKey() ? "heute" : dayLabel(dayKey(seen))) + " " + fmtTime.format(seen) : "";
    }
  }

  function sortedMsgs() { return [...S.msgs.values()].sort((a, b) => (a.id < b.id ? -1 : 1)); }

  function nearBottom() {
    const el = $("messages");
    return el.scrollHeight - el.scrollTop - el.clientHeight < 120;
  }
  function scrollToBottom() {
    const el = $("messages");
    requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
  }

  function quoteHtml(q) {
    if (!q) return "";
    if (q.missing) return '<div class="quote"><i>Nachricht nicht geladen</i></div>';
    const who = esc(user(q.sender).name);
    const body = q.deleted ? "<i>gelöscht</i>" : q.body ? esc(q.body) : q.image ? "📷 Foto" : "";
    return '<div class="quote"><b>' + who + "</b>" + body + "</div>";
  }

  function renderMessages(changed) {
    const stick = nearBottom();
    const list = sortedMsgs();
    const peerRead = (() => { const p = peer(); return p && S.reads[p.id] ? S.reads[p.id].id || "" : ""; })();
    let html = "", lastDay = "", lastSender = "", lastTime = 0;
    for (const m of list) {
      const t = Date.parse(m.created_at);
      const k = dayKey(t);
      if (k !== lastDay) { html += '<div class="day-sep"><span>' + esc(dayLabel(k)) + "</span></div>"; lastDay = k; lastSender = ""; }
      const mine = S.me && m.sender === S.me.id;
      const cont = m.sender === lastSender && t - lastTime < 5 * 60000;
      lastSender = m.sender; lastTime = t;
      let inner = "";
      if (m.deleted) inner = "Nachricht gelöscht";
      else {
        inner += quoteHtml(m.reply);
        if (m.image_id) inner += '<img class="photo" loading="lazy" alt="Foto" data-img="' + esc(m.image_id) + '" src="/api/images/' + esc(m.image_id) + "/raw?t=" + encodeURIComponent(S.token) + '" />';
        if (m.body) inner += linkify(esc(m.body));
      }
      let meta = (m.edited_at && !m.deleted ? "bearbeitet · " : "") + fmtTime.format(t);
      if (mine && !m.deleted) {
        const read = peerRead && peerRead >= m.id;
        meta += ' <span class="ticks' + (read ? " read" : "") + '">' + (read ? "✓✓" : "✓") + "</span>";
      }
      html += '<div class="msg' + (mine ? " mine" : "") + (cont ? " cont" : " gap") + '" data-id="' + m.id + '">' +
        '<div class="bubble' + (m.deleted ? " deleted" : "") + '"' + (!mine && !m.deleted ? ' style="border-left:3px solid ' + esc(colorOf(m.sender)) + '"' : "") + ">" +
        inner + '<div class="meta">' + meta + "</div></div></div>";
    }
    $("msg-list").innerHTML = html;
    $("empty-chat").hidden = list.length > 0;
    $("older-btn").hidden = !S.moreOlder || list.length === 0;
    if (stick || changed === "mine") scrollToBottom();
  }

  // Bilder: nach dem Laden ggf. nach unten scrollen; Tippen öffnet den Betrachter
  $("msg-list").addEventListener("load", (e) => { if (e.target.tagName === "IMG" && nearBottom()) scrollToBottom(); }, true);
  $("msg-list").addEventListener("click", (e) => {
    const img = e.target.closest("img.photo");
    if (img) { $("viewer-img").src = img.src; $("viewer").hidden = false; return; }
    if (e.target.closest("a")) return;
    const q = e.target.closest(".quote");
    const el = e.target.closest(".msg");
    if (!el) return;
    const m = S.msgs.get(el.dataset.id);
    if (q && m && m.reply_to) { jumpTo(m.reply_to); return; }
    if (m && !m.deleted) messageActions(m);
  });
  $("viewer").addEventListener("click", () => { $("viewer").hidden = true; $("viewer-img").src = ""; });

  function jumpTo(id) {
    const el = document.querySelector('.msg[data-id="' + id + '"]');
    if (!el) { toast("Nachricht ist weiter oben – „Ältere laden“"); return; }
    el.scrollIntoView({ block: "center", behavior: "smooth" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1200);
  }

  $("older-btn").addEventListener("click", async () => {
    const first = sortedMsgs()[0];
    if (!first) return;
    const el = $("messages");
    const h = el.scrollHeight;
    try {
      const d = await api("/api/messages?limit=50&before=" + encodeURIComponent(first.id));
      for (const m of d.messages) S.msgs.set(m.id, m);
      S.moreOlder = d.more;
      renderMessages(false);
      el.scrollTop = el.scrollHeight - h;
    } catch (e) { toast(e.message); }
  });

  let readBusy = false;
  async function markRead() {
    if (!S.me || document.visibilityState === "hidden" || S.tab !== "chat" || readBusy) return;
    const last = sortedMsgs().filter((m) => m.sender !== S.me.id).pop();
    if (!last) return;
    const mine = S.reads[S.me.id] && S.reads[S.me.id].id;
    if (mine && mine >= last.id) return;
    readBusy = true;
    try {
      const d = await api("/api/messages/read", { method: "POST", body: JSON.stringify({ message_id: last.id }) });
      S.reads = d.reads; setBadge(0);
    } catch {} finally { readBusy = false; }
  }

  // Eingabe: Entwurf sichern, Höhe anpassen
  const input = $("msg-input");
  function autosize() { input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight + 2) + "px"; }
  function saveDraft() {
    if (S.editId) return;
    localStorage.setItem("catnip_draft", input.value);
    localStorage.setItem("catnip_reply", S.replyTo || "");
  }
  function restoreDraft() {
    input.value = localStorage.getItem("catnip_draft") || "";
    S.replyTo = localStorage.getItem("catnip_reply") || null;
    autosize();
  }
  input.addEventListener("input", () => { autosize(); saveDraft(); });
  input.addEventListener("keydown", (e) => {
    // Am Computer: Enter sendet, Umschalt+Enter = neue Zeile. Am Handy: Enter = neue Zeile.
    if (e.key === "Enter" && !e.shiftKey && !("ontouchstart" in window)) { e.preventDefault(); send(); }
  });
  $("send-btn").addEventListener("click", send);

  function setReply(m) {
    S.replyTo = m ? m.id : null;
    S.editId = null;
    renderReplyBar();
    saveDraft();
    if (m) input.focus();
  }
  function renderReplyBar() {
    const bar = $("reply-bar");
    if (S.editId) {
      $("reply-bar-title").textContent = "Nachricht bearbeiten";
      $("reply-bar-body").textContent = "";
      bar.hidden = false; return;
    }
    const m = S.replyTo && S.msgs.get(S.replyTo);
    if (!m) { bar.hidden = true; return; }
    $("reply-bar-title").textContent = "Antwort an " + user(m.sender).name;
    $("reply-bar-body").textContent = m.body || (m.image_id ? "📷 Foto" : "");
    bar.hidden = false;
  }
  $("reply-cancel").addEventListener("click", () => {
    if (S.editId) { S.editId = null; restoreDraft(); }
    setReply(null);
  });

  let sending = false;
  async function send() {
    const text = input.value.trim();
    if (!text || sending) return;
    sending = true;
    $("send-btn").disabled = true;
    try {
      if (S.editId) {
        const d = await api("/api/messages/" + S.editId, { method: "PATCH", body: JSON.stringify({ body: text }) });
        S.msgs.set(d.message.id, d.message);
        S.editId = null;
        restoreDraft();
        renderReplyBar();
        renderMessages(false);
        return;
      }
      const d = await api("/api/messages", { method: "POST", body: JSON.stringify({ body: text, reply_to: S.replyTo }) });
      S.msgs.set(d.message.id, d.message);
      input.value = "";
      S.replyTo = null;
      saveDraft(); autosize(); renderReplyBar();
      renderMessages("mine");
    } catch (e) {
      toast("Nicht gesendet: " + e.message);
    } finally {
      sending = false;
      $("send-btn").disabled = false;
    }
  }

  // Bild senden (verkleinert auf max. 1600 px)
  $("file-input").addEventListener("change", async (e) => {
    const f = e.target.files && e.target.files[0];
    e.target.value = "";
    if (!f) return;
    toast("Bild wird gesendet …", 20000);
    try {
      const blob = await shrinkImage(f);
      const res = await fetch("/api/images", { method: "POST", headers: { authorization: "Bearer " + S.token, "content-type": blob.type || "image/jpeg" }, body: blob });
      const up = await res.json();
      if (!res.ok) throw new Error(up.error || "Upload fehlgeschlagen");
      const caption = input.value.trim();
      const d = await api("/api/messages", { method: "POST", body: JSON.stringify({ image_id: up.image_id, body: caption || null, reply_to: S.replyTo }) });
      S.msgs.set(d.message.id, d.message);
      input.value = ""; S.replyTo = null; saveDraft(); autosize(); renderReplyBar();
      renderMessages("mine");
      toast("Bild gesendet ✓");
    } catch (err) { toast("Bild: " + err.message); }
  });

  async function shrinkImage(file) {
    const MAX = 1600;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      const scale = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
      if (scale === 1 && file.size < 1.5e6 && /jpeg|png|webp/.test(file.type)) return file;
      const c = document.createElement("canvas");
      c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
      return await new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("Bild konnte nicht verkleinert werden"))), "image/jpeg", 0.85));
    } catch {
      if (file.size > 10e6) throw new Error("Bild zu groß (max. 10 MB)");
      return file;
    }
  }

  function messageActions(m) {
    const mine = S.me && m.sender === S.me.id;
    const acts = [["reply", "↩️ Antworten"]];
    if (m.body) acts.push(["copy", "📋 Text kopieren"]);
    if (mine && m.body) acts.push(["edit", "✏️ Bearbeiten"]);
    if (mine) acts.push(["delete", "🗑️ Löschen"]);
    openSheet('<div class="actions">' + acts.map(([k, l]) => '<button data-act="' + k + '"' + (k === "delete" ? ' class="danger-text"' : "") + ">" + l + "</button>").join("") + "</div>", (root) => {
      root.querySelectorAll("[data-act]").forEach((b) => b.addEventListener("click", async () => {
        closeSheet();
        const a = b.dataset.act;
        if (a === "reply") setReply(m);
        if (a === "copy") { try { await navigator.clipboard.writeText(m.body); toast("Kopiert"); } catch { toast("Kopieren nicht möglich"); } }
        if (a === "edit") {
          saveDraft();
          S.editId = m.id; S.replyTo = null;
          input.value = m.body; autosize(); renderReplyBar(); input.focus();
        }
        if (a === "delete") {
          if (!confirm("Nachricht für beide löschen?")) return;
          try { await api("/api/messages/" + m.id, { method: "DELETE" }); await syncNow(false); } catch (e) { toast(e.message); }
        }
      }));
    });
  }


  // ---------- Kalender ----------
  function monthRange() {
    const first = Date.UTC(S.cal.y, S.cal.m - 1, 1);
    const wd = (new Date(first).getUTCDay() + 6) % 7; // Mo = 0
    const start = new Date(first - wd * 864e5).toISOString().slice(0, 10);
    return { start, end: addDays(start, 42) };
  }
  async function loadCalendar() {
    renderCalendar();
    try {
      if (S.cal.mode === "day") {
        await loadDay();
      } else if (S.cal.mode === "week") {
        const st = S.cal.week;
        const [wk, ev] = await Promise.all([api("/api/week?start=" + st), api("/api/events?from=" + st + "&to=" + addDays(st, 7))]);
        S.cal.wk = wk; S.cal.wkEvents = ev.events;
      } else if (S.cal.mode === "month") {
        const r = monthRange();
        const d = await api("/api/events?from=" + r.start + "&to=" + r.end);
        S.cal.events = d.events;
      } else {
        const t = todayKey();
        const d = await api("/api/events?from=" + t + "&to=" + addDays(t, 120));
        S.cal.list = d.events;
      }
      renderCalendar();
    } catch (e) { toast("Kalender: " + e.message); }
  }
  function eventsOnDay(list, k) { return list.filter((e) => e.day <= k && e.end_day >= k && !(e.end_day === k && e.day !== k && !e.all_day && e.end_local.slice(11) === "00:00")); }

  function renderCalendar() {
    $("cal-day").hidden = S.cal.mode !== "day";
    $("cal-mode-day").classList.toggle("active", S.cal.mode === "day");
    $("cal-week").hidden = S.cal.mode !== "week";
    $("cal-month").hidden = S.cal.mode !== "month";
    $("cal-list").hidden = S.cal.mode !== "list";
    $("cal-mode-week").classList.toggle("active", S.cal.mode === "week");
    $("cal-mode-month").classList.toggle("active", S.cal.mode === "month");
    $("cal-mode-list").classList.toggle("active", S.cal.mode === "list");
    $("cal-prev").style.visibility = $("cal-next").style.visibility = S.cal.mode === "list" ? "hidden" : "visible";
    if (S.cal.mode === "day") { renderDay(); return; }
    if (S.cal.mode === "week") { renderWeek(); return; }
    if (S.cal.mode === "list") {
      $("cal-title").textContent = "Demnächst";
      renderList();
      return;
    }
    const title = fmtMonth.format(new Date(Date.UTC(S.cal.y, S.cal.m - 1, 1)));
    $("cal-title").textContent = title.charAt(0).toUpperCase() + title.slice(1);
    const r = monthRange(), t = todayKey();
    let html = "";
    for (let i = 0; i < 42; i++) {
      const k = addDays(r.start, i);
      const evs = eventsOnDay(S.cal.events, k);
      const out = Number(k.slice(5, 7)) !== S.cal.m;
      const bday = evs.some((e) => e.kind === "birthday");
      const dots = evs.filter((e) => e.kind !== "birthday").slice(0, 4).map((e) => '<span class="dot" style="background:' + esc(e.for_user ? colorOf(e.for_user) : colorOf(e.created_by)) + '"></span>').join("");
      html += '<button class="cal-day' + (out ? " out" : "") + (k === t ? " today" : "") + (k === S.cal.sel ? " sel" : "") + '" style="--c:var(--d' + (i % 7) + ");--h:var(--d" + (i % 7) + 'h)" data-day="' + k + '">' +
        '<span class="num">' + Number(k.slice(8)) + "</span>" + (bday ? '<span class="bd">🎂</span>' : "") + '<span class="dots">' + dots + "</span></button>";
    }
    $("cal-grid").innerHTML = html;
    const sel = S.cal.sel;
    $("day-title").hidden = true;
    const evs = eventsOnDay(S.cal.events, sel);
    const wi = (keyToUtcDate(sel).getUTCDay() + 6) % 7;
    $("day-list").innerHTML = '<div class="week-day' + (sel === t ? " today" : "") + '" style="--c:var(--d' + wi + ");--h:var(--d" + wi + 'h)"><div class="wd-head"><span class="wd-name">' + WD_NAMES[wi] +
      '</span><span class="wd-date">' + fmtDM(sel) + '</span><button class="wd-open" data-openday="' + sel + '">Tag öffnen ›</button><button class="wd-add" data-addev="' + sel + '" aria-label="Termin hinzufügen">＋</button></div>' +
      '<div class="wd-events">' + (evs.length ? evs.map(wdEv).join("") : '<div class="wd-empty">Keine Termine.</div>') + "</div></div>";
  }

  function renderList() {
    const groups = new Map();
    const t = todayKey();
    for (const e of S.cal.list) {
      const k = e.day < t ? t : e.day;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(e);
    }
    let html = "";
    for (const [k, evs] of groups) html += '<div class="ev-group">' + esc(dayLabel(k)) + "</div>" + evs.map(evHtml).join("");
    $("cal-list").innerHTML = html || '<div class="ev-empty" style="padding:20px">Keine Termine in den nächsten 4 Monaten.</div>';
  }

  const REMIND_LABEL = { 0: "zur Startzeit", 10: "10 Min vorher", 30: "30 Min vorher", 60: "1 Std vorher", 120: "2 Std vorher", 1440: "1 Tag vorher", 2880: "2 Tage vorher", 10080: "1 Woche vorher" };
  const REC_LABEL = { daily: "täglich", weekly: "wöchentlich", biweekly: "alle 2 Wochen", monthly: "monatlich", yearly: "jährlich" };

  function whenText(e) {
    if (e.all_day) {
      if (e.end_day && e.end_day !== e.day) return "ganztägig bis " + fmtLong.format(keyToUtcDate(e.end_day));
      return "ganztägig";
    }
    let s = e.start_local.slice(11);
    if (e.end_local) s += " – " + (e.end_day !== e.day ? fmtLong.format(keyToUtcDate(e.end_day)) + " " : "") + e.end_local.slice(11);
    return s;
  }
  function evHtml(e, showDay) {
    const color = e.for_user ? colorOf(e.for_user) : colorOf(e.created_by);
    const forWho = e.for_user ? "für " + user(e.for_user).name : "für beide";
    const cat = e.cat_id && catById(e.cat_id);
    const extras = cat ? [(cat.emoji || "🐈") + " " + cat.name] : [];
    if (e.kind !== "birthday") extras.push(forWho);
    if (e.recurrence) extras.push("🔁 " + REC_LABEL[e.recurrence]);
    if (e.remind_minutes != null) extras.push("⏰ " + (e.all_day && Number(e.remind_minutes) === 0 ? "am Tag um 9 Uhr" : REMIND_LABEL[e.remind_minutes] || e.remind_minutes + " Min"));
    return '<button class="ev" data-ev="' + esc(e.event_id) + '" data-occ="' + esc(e.id) + '"><span class="bar" style="background:' + esc(color) + '"></span><span>' +
      '<div class="when">' + esc((showDay ? dayLabel(e.day) + " · " : "") + whenText(e)) + '</div><div class="t">' + esc(e.title) + "</div>" +
      '<div class="who">' + esc(extras.join(" · ")) + "</div></span></button>";
  }

  $("day-list").addEventListener("click", (e) => {
    const a = e.target.closest("[data-addev]");
    if (a) { S.cal.formDay = a.dataset.addev; eventForm(null); return; }
    const o = e.target.closest("[data-openday]");
    if (o) openDay(o.dataset.openday);
  });
  $("cal-grid").addEventListener("click", (e) => {
    const b = e.target.closest("[data-day]");
    if (!b) return;
    S.cal.sel = b.dataset.day;
    const m = Number(S.cal.sel.slice(5, 7));
    if (m !== S.cal.m) { S.cal.y = Number(S.cal.sel.slice(0, 4)); S.cal.m = m; loadCalendar(); }
    else renderCalendar();
  });
  function openDay(k) {
    S.cal.mode = "day"; S.cal.day = k; S.cal.sel = k; S.cal.y = Number(k.slice(0, 4)); S.cal.m = Number(k.slice(5, 7));
    if (S.tab === "cal") loadCalendar(); else showTab("cal");
  }
  function shiftMonth(n) {
    let m = S.cal.m + n, y = S.cal.y;
    if (m < 1) { m = 12; y--; } if (m > 12) { m = 1; y++; }
    S.cal.y = y; S.cal.m = m;
    S.cal.sel = y + "-" + String(m).padStart(2, "0") + "-01";
    if (S.cal.sel.slice(0, 7) === todayKey().slice(0, 7)) S.cal.sel = todayKey();
    loadCalendar();
  }
  function shiftWeek(n) { S.cal.week = addDays(S.cal.week, 7 * n); S.cal.wk = null; loadCalendar(); }
  $("cal-prev").addEventListener("click", () => (S.cal.mode === "day" ? shiftDay(-1) : S.cal.mode === "week" ? shiftWeek(-1) : shiftMonth(-1)));
  $("cal-next").addEventListener("click", () => (S.cal.mode === "day" ? shiftDay(1) : S.cal.mode === "week" ? shiftWeek(1) : shiftMonth(1)));
  $("cal-title").addEventListener("click", () => {
    const t = todayKey();
    if (S.cal.mode === "day") { S.cal.day = t; loadCalendar(); return; }
    if (S.cal.mode === "week") { S.cal.week = mondayOf(t); loadCalendar(); return; }
    S.cal.sel = t; S.cal.y = Number(t.slice(0, 4)); S.cal.m = Number(t.slice(5, 7)); loadCalendar();
  });
  function setMode(m) {
    // Beim Wechsel den gerade gezeigten Tag mitnehmen
    const k = S.cal.mode === "day" ? S.cal.day : S.cal.mode === "month" ? S.cal.sel : S.cal.mode === "week" ? (S.cal.week <= todayKey() && todayKey() <= addDays(S.cal.week, 6) ? todayKey() : S.cal.week) : todayKey();
    S.cal.mode = m;
    if (m === "day") S.cal.day = k;
    if (m === "week") S.cal.week = mondayOf(k);
    if (m === "month") { S.cal.sel = k; S.cal.y = Number(k.slice(0, 4)); S.cal.m = Number(k.slice(5, 7)); }
    loadCalendar();
  }
  $("cal-mode-day").addEventListener("click", () => setMode("day"));
  $("cal-mode-week").addEventListener("click", () => setMode("week"));
  $("cal-mode-month").addEventListener("click", () => setMode("month"));
  $("cal-mode-list").addEventListener("click", () => setMode("list"));
  // Wischen im Monat
  (function () {
    let x0 = null, y0 = null;
    const el = $("cal-grid");
    el.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    el.addEventListener("touchend", (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) shiftMonth(dx < 0 ? 1 : -1);
      x0 = null;
    }, { passive: true });
  })();

  function findEvent(eventId) {
    return S.cal.events.concat(S.cal.list, S.cal.wkEvents, S.cal.dayEvents, S.cal.upcoming).find((e) => e.event_id === eventId);
  }
  document.addEventListener("click", (e) => {
    const b = e.target.closest(".ev[data-ev], .wd-ev[data-ev]");
    if (!b) return;
    const ev = findEvent(b.dataset.ev) || S.cats.events.find((x) => x.event_id === b.dataset.ev);
    if (!ev) return;
    if (ev.kind === "birthday" && ev.cat_id) { closeSheet(); return openCat(ev.cat_id); }
    eventForm(ev);
  });
  $("add-event").addEventListener("click", () => eventForm(null));

  function eventForm(ev) {
    const isNew = !ev;
    const day = S.cal.formDay || (S.cal.mode === "month" ? S.cal.sel : S.cal.mode === "day" ? S.cal.day : todayKey());
    S.cal.formDay = null;
    const formCat = ev ? ev.cat_id || "" : S.cal.formCat || "";
    S.cal.formCat = null;
    const cats = allCats();
    const catOpts = '<option value="">–</option>' + cats.map((c) => '<option value="' + esc(c.id) + '">' + esc((c.emoji || "🐈") + " " + c.name) + "</option>").join("") +
      (formCat && !catById(formCat) ? '<option value="' + esc(formCat) + '">(entfernte Katze)</option>' : "");
    const start = ev ? ev.series_start_local : day + "T" + nextHalfHour();
    const end = ev ? ev.series_end_local : null;
    const allDay = ev ? ev.all_day : false;
    const others = Object.values(S.users);
    const forOpts = '<option value="">Beide</option>' + others.map((u) => '<option value="' + esc(u.id) + '">' + esc(u.name) + (S.me && u.id === S.me.id ? " (ich)" : "") + "</option>").join("");
    const remOpts = '<option value="">Keine</option>' + Object.entries(REMIND_LABEL).map(([k, l]) => '<option value="' + k + '">' + l + "</option>").join("");
    const recOpts = '<option value="">Keine</option>' + Object.entries(REC_LABEL).map(([k, l]) => '<option value="' + k + '">' + l[0].toUpperCase() + l.slice(1) + "</option>").join("");
    const by = ev ? '<p class="hint">Angelegt von ' + esc(user(ev.created_by).name) + (ev.recurrence ? " · Änderungen gelten für alle Wiederholungen" : "") + "</p>" : "";
    openSheet(
      '<h3>' + (isNew ? "Neuer Termin" : "Termin") + "</h3>" +
      '<form class="form" id="ev-form">' +
      '<label>Titel<input type="text" name="title" maxlength="200" required placeholder="Was steht an?" /></label>' +
      (isNew ? '<div class="pills" id="ev-quick">' + EV_QUICK.map((q) => '<button type="button" class="pill" data-q="' + esc(q) + '">' + esc(q) + "</button>").join("") + "</div>" : "") +
      '<label class="switch">Ganztägig <input type="checkbox" name="all_day" /></label>' +
      '<div class="row"><label>Datum<input type="date" name="date" required /></label><label class="t-only">Uhrzeit<input type="time" name="time" /></label></div>' +
      '<div class="row"><label>Ende (Datum)<input type="date" name="end_date" /></label><label class="t-only">Ende (Uhrzeit)<input type="time" name="end_time" /></label></div>' +
      (cats.length || formCat ? '<div class="row"><label>Für<select name="for_user">' + forOpts + '</select></label><label>Katze<select name="cat_id">' + catOpts + "</select></label></div>"
        : '<label>Für<select name="for_user">' + forOpts + "</select></label>") +
      '<div class="row"><label>Erinnerung<select name="remind">' + remOpts + '</select></label><label>Wiederholung<select name="recurrence">' + recOpts + "</select></label></div>" +
      '<label>Notiz<textarea name="notes" maxlength="2000" placeholder="Optional"></textarea></label>' + by +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="ev-del">Löschen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Anlegen" : "Speichern") + "</button></div></form>",
      (root) => {
        const f = root.querySelector("#ev-form");
        f.title.value = ev ? ev.title : "";
        f.all_day.checked = allDay;
        f.date.value = start.slice(0, 10);
        f.time.value = allDay ? "" : start.slice(11, 16);
        f.end_date.value = end ? end.slice(0, 10) : "";
        f.end_time.value = end && !allDay ? end.slice(11, 16) : "";
        f.for_user.value = ev ? ev.for_user || "" : "";
        if (f.cat_id) f.cat_id.value = formCat;
        f.remind.value = ev ? (ev.remind_minutes == null ? "" : String(ev.remind_minutes)) : (allDay ? "" : "30");
        f.recurrence.value = ev ? ev.recurrence || "" : "";
        f.notes.value = ev ? ev.notes || "" : "";
        const syncAllDay = () => {
          root.querySelectorAll(".t-only").forEach((l) => { l.style.visibility = f.all_day.checked ? "hidden" : "visible"; });
          f.time.required = !f.all_day.checked;
        };
        f.all_day.addEventListener("change", () => {
          if (f.all_day.checked && f.remind.value && Number(f.remind.value) < 1440) f.remind.value = "0";
          syncAllDay();
        });
        syncAllDay();
        const quick = root.querySelector("#ev-quick");
        if (quick) quick.addEventListener("click", (e) => {
          const b = e.target.closest("[data-q]");
          if (!b) return;
          f.title.value = b.dataset.q;
          // Tierarzt-Termine: Erinnerung einen Tag vorher
          if (!f.remind.value || Number(f.remind.value) < 1440) f.remind.value = "1440";
        });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          const ad = f.all_day.checked;
          let endVal = null;
          if (f.end_date.value || f.end_time.value) {
            const ed = f.end_date.value || f.date.value;
            endVal = ad ? ed : ed + "T" + (f.end_time.value || f.time.value);
          }
          const body = {
            title: f.title.value.trim(), all_day: ad,
            start: ad ? f.date.value : f.date.value + "T" + f.time.value,
            end: endVal, for_user: f.for_user.value || null,
            remind_minutes: f.remind.value === "" ? null : Number(f.remind.value),
            recurrence: f.recurrence.value || null, notes: f.notes.value,
            cat_id: f.cat_id ? f.cat_id.value || null : null,
          };
          try {
            await api(isNew ? "/api/events" : "/api/events/" + ev.event_id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            closeSheet();
            toast(isNew ? "Termin angelegt ✓" : "Gespeichert ✓");
            if (S.tab === "cats") { loadCats(); return; }
            if (S.cal.mode === "month") { S.cal.sel = body.start.slice(0, 10); S.cal.y = Number(S.cal.sel.slice(0, 4)); S.cal.m = Number(S.cal.sel.slice(5, 7)); }
            if (S.cal.mode === "week") S.cal.week = mondayOf(body.start.slice(0, 10));
            if (S.cal.mode === "day" && isNew && body.start.slice(0, 10) < S.cal.day) S.cal.day = body.start.slice(0, 10);
            loadCalendar();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#ev-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm(ev.recurrence ? "Termin mit allen Wiederholungen löschen?" : "Termin löschen?")) return;
          try { await api("/api/events/" + ev.event_id, { method: "DELETE" }); closeSheet(); toast("Gelöscht"); if (S.tab === "cats") loadCats(); else loadCalendar(); }
          catch (err) { toast(err.message); }
        });
      }
    );
  }
  const EV_QUICK = ["💉 Impfung", "🩺 Tierarzt", "💊 Wurmkur", "🐜 Flohschutz", "✂️ Krallen", "🛒 Futter kaufen"];
  function nextHalfHour() {
    const d = new Date(Date.now() + 30 * 60000);
    const p = fmtTime.format(d).split(":").map(Number);
    let h = p[0], m = p[1] < 30 ? 30 : 0;
    if (m === 0) h = (h + 1) % 24;
    return String(h).padStart(2, "0") + ":" + String(m).padStart(2, "0");
  }

  // ---------- Tag (Startseite): Katzen, Pflege, Termine ----------
  const CC = () => window.CatnipCare;
  const LV_CLASS = ["lv0", "lv1", "lv2", "lv3"];
  const LV_WORD = ["alles gut", "bald dran", "überfällig", "dringend"];
  const CAT_STATUS = ["🛋️ im Zimmer", "🚪 im Flur", "😴 schläft", "🍽️ frisst", "🧶 spielt", "🙈 versteckt sich", "🪟 am Fenster", "🏥 beim Tierarzt"];
  const CAT_EMOJI = ["🐈", "🐈‍⬛", "🐱", "😺", "😸", "😼", "🐯", "🦁"];
  const TASK_ICONS = ["🍽️", "🧹", "💧", "👁️", "🍄", "💊", "🪥", "✂️", "🛁", "🧶", "⚖️", "✅"];
  const WD_SHORT = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"];
  const fmtDayHead = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" });

  function dayTitle(k) {
    const t = todayKey();
    const base = fmtDayHead.format(keyToUtcDate(k)) + (k.slice(0, 4) !== t.slice(0, 4) ? " " + k.slice(0, 4) : "");
    if (k === t) return "Heute · " + base;
    if (k === addDays(t, -1)) return "Gestern · " + base;
    if (k === addDays(t, 1)) return "Morgen · " + base;
    return base;
  }
  const nowHM = () => fmtTime.format(new Date());

  async function loadDay() {
    const k = S.cal.day;
    const [care, ev] = await Promise.all([
      api("/api/care?day=" + k),
      api("/api/events?from=" + k + "&to=" + addDays(k, 90)),
    ]);
    if (k !== S.cal.day) return;
    S.care = care;
    S.cal.dayEvents = eventsOnDay(ev.events, k);
    const seen = new Set();
    // Tägliche Termine nicht unter "Demnächst" (die stehen sonst immer da)
    S.cal.upcoming = ev.events.filter((e) => e.day > k && e.recurrence !== "daily" && !seen.has(e.event_id) && seen.add(e.event_id)).slice(0, 8);
    statusSync(care.status);
    setCareBadge(care.status);
  }
  async function refreshDay() {
    try { await loadDay(); } catch (e) { toast("Kalender: " + e.message); }
    if (S.tab === "cal" && S.cal.mode === "day") renderDay();
  }

  function renderDay() {
    const k = S.cal.day, t = todayKey();
    $("cal-title").textContent = dayTitle(k);
    const box = $("cal-day");
    const d = S.care;
    if (!d || d.day !== k || !CC()) { box.innerHTML = '<div class="ev-empty" style="padding:20px">Lädt …</div>'; return; }
    const now = Date.now();
    let html = '<div class="cats-bar">' + d.cats.map(catChip).join("") + '<button class="cat-chip add" data-catadd>＋ Katze</button></div>';
    const shown = d.tasks.filter((x) => x.due || d.logs.some((l) => l.task_id === x.id));
    html += shown.map((x) => careCard(x, d.logs.filter((l) => l.task_id === x.id), k === t, now)).join("");
    const rest = d.tasks.filter((x) => !shown.includes(x));
    if (rest.length) {
      html += '<div class="notdue">' + (k === t ? "Heute" : "An diesem Tag") + " nicht dran: " +
        rest.map((x) => '<button class="linkish" data-tinfo="' + esc(x.id) + '">' + esc((x.icon ? x.icon + " " : "") + x.name) +
          (x.paused ? " ⏸️" : x.recurrence === "on_off" ? " <small>(ab " + esc(shortDay(CC().onOffPhase(x, k).next)) + ")</small>" : "") + "</button>").join(" · ") + "</div>";
    }
    if (k === t) html += stockHtml(d.stock || []);
    html += '<h3 class="sec">Termine</h3>' + (S.cal.dayEvents.length ? S.cal.dayEvents.map((e) => evHtml(e)).join("") : '<div class="ev-empty">Keine Termine.</div>');
    html += '<h3 class="sec">Demnächst</h3>' + (S.cal.upcoming.length ? S.cal.upcoming.map((e) => evHtml(e, true)).join("") : '<div class="ev-empty">Nichts geplant.</div>');
    html += '<div class="btn-row center-row"><button class="ghost small" data-newev>💉 Termin eintragen</button><button class="ghost small" data-managetasks>⚙️ Aufgaben</button></div>';
    // Buntes Kalenderblatt in der Farbe des Wochentags (wie im Papier-Planer)
    const wi = (keyToUtcDate(k).getUTCDay() + 6) % 7;
    html = '<div class="leaf" style="--c:var(--d' + wi + ");--h:var(--d" + wi + 'h)"><div class="leaf-head"><span class="leaf-rings"><i></i><i></i><i></i></span>' +
      '<span class="leaf-num">' + Number(k.slice(8)) + '</span><span class="leaf-side"><span class="leaf-wd">' + WD_NAMES[wi] + "</span>" +
      '<span class="leaf-mon">' + esc(fmtMonth.format(keyToUtcDate(k))) + "</span></span>" + (k === t ? '<span class="leaf-today">Heute</span>' : "") +
      '</div><div class="leaf-body">' + html + "</div></div>";
    const scroll = box.scrollTop;
    box.innerHTML = html;
    box.scrollTop = scroll;
  }

  function catChip(c) {
    return '<button class="cat-chip" data-cat="' + esc(c.id) + '">' + catAv(c, "cat-emo") + '<span class="cat-txt"><b>' + esc(c.name) +
      "</b><small>" + esc(c.status_text || "Status setzen") + "</small></span></button>";
  }

  function careCard(x, logs, isToday, now) {
    const C = CC();
    const la = x.last_at ? Date.parse(x.last_at) : 0;
    const lv = C.timed(x) ? C.level(x, la, now) : null;
    const litter = x.kind === "litter";
    let sub;
    const ago = !la ? "noch nie" : C.since(la, now) === "gerade eben" ? "gerade eben" : "vor " + C.since(la, now);
    if (lv != null) sub = '<span class="lv-dot"></span>' + ago + " · " + (litter ? C.freshness(x, la, now) + " % frisch" : LV_WORD[lv]);
    else sub = la ? "zuletzt " + C.clock(la, now) : "noch nie";
    if (x.recurrence === "on_off" && x.due) { const ph = C.onOffPhase(x, S.cal.day); if (ph.until) sub += " · bis " + esc(shortDay(ph.until)); }
    const label = litter ? "Gereinigt" : "Erledigt";
    let h = '<div class="care-card' + (lv != null ? " " + LV_CLASS[lv] : "") + (litter ? " litter" : "") + '" data-task="' + esc(x.id) + '">' +
      '<div class="cc-head"><button class="cc-name" data-tinfo="' + esc(x.id) + '" aria-label="' + esc(x.name) + ': Details und Verlauf"><span class="cc-ico">' + esc(x.icon || "✅") +
      '</span><span class="cc-txt"><b>' + esc(x.name) + (x.cat_id && catById(x.cat_id) ? ' <span class="cc-cat">· ' + esc(catById(x.cat_id).name) + "</span>" : "") + "</b><small>" + sub + "</small></span></button>" +
      (isToday
        ? '<button class="cc-do" data-do="' + esc(x.id) + '" aria-label="' + esc(x.name) + ": " + label + '"><span>✓</span><small>' + label + "</small></button>"
        : '<button class="cc-do ghosty" data-manual="' + esc(x.id) + '" aria-label="Eintrag hinzufügen"><span>＋</span><small>Eintrag</small></button>') + "</div>";
    if (litter) {
      const f = C.freshness(x, la, now);
      h += '<div class="fresh"><i style="width:' + f + '%"></i></div>';
    }
    const want = Number(x.times_per_day) || 0;
    if (want > 0) {
      let slots = "";
      for (let i = 0; i < Math.max(want, logs.length); i++) slots += '<span class="slot' + (i < logs.length ? " on" : "") + (i >= want ? " extra" : "") + '"></span>';
      h += '<div class="slots">' + slots + '<span class="slot-txt">' + logs.length + " / " + want + (isToday ? " heute" : "") + "</span></div>";
    }
    if (logs.length) h += '<div class="logs">' + logs.map(logRow).join("") + "</div>";
    return h + "</div>";
  }

  function logRow(l) {
    const cats = (S.care.cats || []).map((c) => {
      const on = l.cats.includes(c.id);
      return '<button class="cat-tog' + (on ? " on" : "") + '" data-logcat="' + esc(l.id) + '" data-catid="' + esc(c.id) + '">' + (on ? "✓ " : "+") + esc(c.name) + "</button>";
    }).join("");
    return '<div class="log"><button class="log-main" data-log="' + esc(l.id) + '"><span class="log-time">' + esc(l.at_local.slice(11)) + "</span>" + whoBadge(l.user_id) +
      (l.note ? '<span class="log-note">📝 ' + esc(l.note) + "</span>" : "") + "</button>" + cats + "</div>";
  }

  function findTask(id) { return ((S.care && S.care.tasks) || []).find((x) => x.id === id); }
  // Wer eingetragen hat: kleines Abzeichen (Avatar oder Anfangsbuchstabe in der eigenen Farbe)
  function whoBadge(uid) {
    if (!uid) return "";
    const u = user(uid);
    return '<span class="who" style="--u:' + esc(u.color || "#7c5cbf") + '" title="' + esc(u.name) + '">' + esc(u.avatar || String(u.name || "?").slice(0, 1).toUpperCase()) + "</span>";
  }
  const whoName = (uid) => { if (!uid) return ""; const u = user(uid); return (u.avatar ? u.avatar + " " : "") + u.name; };
  // Katzen, die bei „Erledigt“ automatisch mit abgehakt werden (wie auf dem Server)
  function defaultCatIds(x) {
    if (x && x.cat_id) return [x.cat_id];
    return ((S.care && S.care.cats) || []).filter((c) => c.auto_tick).map((c) => c.id);
  }
  let lastDo = { id: null, t: 0 };
  async function doTask(id) {
    const x = findTask(id);
    if (!x) return;
    // Doppeltipp-Schutz
    if (lastDo.id === id && Date.now() - lastDo.t < 8000) { toast("Schon eingetragen ✓ – zum Ändern auf den Eintrag tippen"); return; }
    lastDo = { id, t: Date.now() };
    if (navigator.vibrate) navigator.vibrate(20);
    const iso = new Date().toISOString();
    S.care.logs.push({ id: "tmp" + Date.now(), task_id: id, at: iso, at_local: todayKey() + "T" + nowHM(), day: todayKey(), note: null, cats: defaultCatIds(x), user_id: S.me && S.me.id });
    x.last_at = iso;
    renderDay();
    try {
      await api("/api/care/logs", { method: "POST", body: JSON.stringify({ task_id: id }) });
      toast((x.icon ? x.icon + " " : "") + x.name + " ✓ " + nowHM());
    } catch (e) { toast(e.message); lastDo = { id: null, t: 0 }; }
    refreshDay();
  }

  async function toggleLogCat(logId, catId) {
    const l = S.care && S.care.logs.find((x) => x.id === logId);
    if (!l || logId.startsWith("tmp")) return;
    const cats = l.cats.includes(catId) ? l.cats.filter((c) => c !== catId) : l.cats.concat(catId);
    l.cats = cats;
    renderDay();
    try { await api("/api/care/logs/" + logId, { method: "PATCH", body: JSON.stringify({ cats }) }); } catch (e) { toast(e.message); }
    refreshDay();
  }

  function logForm(taskId, log) {
    const x = findTask(taskId) || { name: "" };
    const isNew = !log;
    const k = S.cal.day, t = todayKey();
    const dflt = isNew ? (k === t ? t + "T" + nowHM() : k + "T12:00") : log.at_local;
    let sel = isNew ? defaultCatIds(x) : log.cats.slice();
    const cats = S.care.cats || [];
    openSheet("<h3>" + esc((x.icon ? x.icon + " " : "") + x.name) + (isNew ? " – Eintrag" : " – bearbeiten") + "</h3>" +
      (!isNew ? '<p class="hint">' + (log.user_id ? "Eingetragen von <b>" + esc(whoName(log.user_id)) + "</b> · " : "Eingetragen · ") + esc(histWhen(log)) + "</p>" : "") +
      '<form class="form" id="log-form"><div class="row"><label>Datum<input type="date" name="date" required /></label><label>Uhrzeit<input type="time" name="time" required /></label></div>' +
      (cats.length ? '<label>Katzen</label><div class="chips" id="lf-cats">' + cats.map((c) => '<button type="button" class="chip wide" data-c="' + esc(c.id) + '">' + esc((c.emoji || "🐈") + " " + c.name) + "</button>").join("") + "</div>" : "") +
      '<label>Notiz<textarea name="note" maxlength="500" placeholder="z. B. halbe Portion, Tablette gegeben …"></textarea></label>' +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="lf-del">Löschen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Eintragen" : "Speichern") + "</button></div></form>",
      (root) => {
        const f = root.querySelector("#log-form");
        f.date.value = dflt.slice(0, 10);
        f.time.value = dflt.slice(11, 16);
        f.date.max = t;
        f.note.value = isNew ? "" : log.note || "";
        const mark = () => root.querySelectorAll("[data-c]").forEach((b) => b.classList.toggle("sel", sel.includes(b.dataset.c)));
        mark();
        const cb = root.querySelector("#lf-cats");
        if (cb) cb.addEventListener("click", (e) => {
          const b = e.target.closest("[data-c]");
          if (!b) return;
          const id = b.dataset.c;
          sel = sel.includes(id) ? sel.filter((c) => c !== id) : sel.concat(id);
          mark();
        });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          const body = { at: f.date.value + "T" + f.time.value, note: f.note.value, cats: sel };
          try {
            if (isNew) await api("/api/care/logs", { method: "POST", body: JSON.stringify(Object.assign({ task_id: taskId }, body)) });
            else await api("/api/care/logs/" + log.id, { method: "PATCH", body: JSON.stringify(body) });
            closeSheet();
            toast(isNew ? "Eingetragen ✓" : "Gespeichert ✓");
            refreshDay();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#lf-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm("Eintrag löschen?")) return;
          try { await api("/api/care/logs/" + log.id, { method: "DELETE" }); closeSheet(); toast("Gelöscht"); refreshDay(); }
          catch (err) { toast(err.message); }
        });
      });
  }

  // "Di 8.12. · 21:48" bzw. "Heute · 21:48"
  function histDay(k) {
    const t = todayKey();
    if (k === t) return "Heute";
    if (k === addDays(t, -1)) return "Gestern";
    return shortDay(k);
  }
  const histWhen = (l) => histDay(l.at_local.slice(0, 10)) + " · " + l.at_local.slice(11);

  // Aufgabe antippen: Eigenschaften + Verlauf (wer hat wann)
  async function taskInfo(taskId, limit = 40) {
    const x0 = findTask(taskId);
    const head = (x) => "<h3>" + esc((x.icon || "✅") + " " + x.name) + (x.cat_id && catById(x.cat_id) ? ' <span class="cc-cat">· ' + esc(catById(x.cat_id).name) + "</span>" : "") + "</h3>";
    if (x0 && limit === 40) openSheet(head(x0) + '<div class="ev-empty">Lädt …</div>');
    let d;
    try { d = await api("/api/care/tasks/" + taskId + "/history?limit=" + limit); } catch (e) { toast(e.message); return; }
    const x = Object.assign({}, x0 || {}, d.task);
    const cats = (S.care && S.care.cats) || [];
    const auto = defaultCatIds(x).map((id) => catById(id)).filter(Boolean);
    const stock = ((S.care && S.care.stock) || []).filter((st) => st.task_id === x.id);
    const row = (k, v) => "<div><dt>" + k + "</dt><dd>" + v + "</dd></div>";
    const last = d.logs[0];
    let info = row("Regel", esc(ruleText(x)));
    info += row("Für", x.cat_id && catById(x.cat_id) ? esc(catById(x.cat_id).name) : "Alle Katzen");
    if (cats.length) info += row("Abhaken", auto.length ? esc(auto.map((c) => (c.emoji || "🐈") + " " + c.name).join(", ")) : '<span class="muted">keine automatisch</span>');
    info += row("Zuletzt", last ? esc(histWhen(last)) + (last.user_id ? " · " + esc(whoName(last.user_id)) : "") : "noch nie");
    if (stock.length) info += row("Vorrat", esc(stock.map((st) => (st.icon ? st.icon + " " : "") + st.name + (st.days_left != null ? " (~" + st.days_left + " Tage)" : "")).join(", ")));
    info += row("Einträge", String(d.total));
    let hist = "", lastDay = null;
    for (const l of d.logs) {
      const k = l.at_local.slice(0, 10);
      if (k !== lastDay) { hist += '<div class="hist-day">' + esc(histDay(k)) + "</div>"; lastDay = k; }
      const lc = l.cats.map((id) => catById(id)).filter(Boolean);
      hist += '<button class="hist-row" data-hlog="' + esc(l.id) + '"><span class="log-time">' + esc(l.at_local.slice(11)) + "</span>" +
        '<span class="h-who">' + (l.user_id ? whoBadge(l.user_id) + " " + esc(user(l.user_id).name) : '<span class="muted">–</span>') + "</span>" +
        (lc.length ? '<span class="h-cats" title="' + esc(lc.map((c) => c.name).join(", ")) + '">' + esc(lc.map((c) => c.emoji || "🐈").join("")) + "</span>" : "") +
        (l.note ? '<span class="log-note">📝 ' + esc(l.note) + "</span>" : "") + "</button>";
    }
    openSheet(head(x) + '<dl class="tinfo">' + info + "</dl>" +
      '<h4 class="hist-h">Verlauf</h4><div class="hist">' + (hist || '<div class="ev-empty">Noch keine Einträge.</div>') + "</div>" +
      (d.more ? '<div class="btn-row center-row"><button class="ghost small" id="ti-more">Mehr anzeigen</button></div>' : "") +
      '<div class="btn-row center-row wbtn-row"><button type="button" class="ghost small wbtn" id="ti-widget" hidden></button></div>' +
      '<div class="form-buttons"><button type="button" class="ghost" id="ti-edit">⚙️ Bearbeiten</button><button type="button" class="primary" id="ti-add">＋ Eintrag</button></div>',
      (root) => {
        root.querySelector(".hist").addEventListener("click", (e) => {
          const b = e.target.closest("[data-hlog]");
          const l = b && d.logs.find((y) => y.id === b.dataset.hlog);
          if (l) logForm(x.id, l);
        });
        const more = root.querySelector("#ti-more");
        if (more) more.addEventListener("click", () => taskInfo(taskId, limit + 60));
        root.querySelector("#ti-add").addEventListener("click", () => logForm(x.id, null));
        root.querySelector("#ti-edit").addEventListener("click", () => taskForm(x));
        wireWidgetBtn(root.querySelector("#ti-widget"), "t:" + x.id, ["＋ Ins Widget", "✓ Im Widget"]);
      });
  }

  function catSheet(cat) {
    if (!cat) return catProfileForm(null);
    const setStatus = async (text) => {
      try {
        await api("/api/cats/" + cat.id, { method: "PATCH", body: JSON.stringify({ status_text: text }) });
        closeSheet();
        toast(text ? cat.name + ": " + text : "Status entfernt");
        refreshDay();
        if (S.cats.loaded) loadCats();
      } catch (err) { toast(err.message); }
    };
    const opts = catStatusOptions(cat);
    openSheet('<div class="sheet-cat">' + catAv(cat) + "<h3>" + esc(cat.name) + "</h3></div>" +
      '<p class="muted">Was ist gerade los? Ein Tipp genügt.</p><div class="pills">' +
      opts.map((s) => '<button type="button" class="pill' + (cat.status_text === s ? " sel" : "") + '" data-st="' + esc(s) + '">' + esc(s) + "</button>").join("") + "</div>" +
      '<form class="wl-add" id="cat-st"><input type="text" maxlength="60" placeholder="Eigener Status …" /><button class="primary small" type="submit">OK</button></form>' +
      (cat.status_text ? '<p class="hint">Seit ' + esc(CC().clock(Date.parse(cat.status_at), Date.now())) +
        ' · <button type="button" class="linkish" data-stclear>Status entfernen</button></p>' : "") +
      '<div class="btn-row center-row wbtn-row"><button type="button" class="ghost small wbtn" id="cat-widget" hidden></button></div>' +
      '<div class="form-buttons"><button type="button" class="ghost" id="cat-prof">📋 Profil, Gesundheit & Termine ›</button></div>',
      (root) => {
        root.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => setStatus(b.dataset.st)));
        const clr = root.querySelector("[data-stclear]");
        if (clr) clr.addEventListener("click", () => setStatus(""));
        const own = root.querySelector("#cat-st");
        own.addEventListener("submit", (e) => { e.preventDefault(); const v = own.querySelector("input").value.trim(); if (v) setStatus(v); });
        root.querySelector("#cat-prof").addEventListener("click", () => { closeSheet(); openCat(cat.id); });
        wireWidgetBtn(root.querySelector("#cat-widget"), "c:" + cat.id, ["＋ Status ins Widget", "✓ Status im Widget"]);
      });
  }

  function manageCats() { S.cats.sel = null; S.cats.resetScroll = true; showTab("cats"); }

  const shortDay = (k) => WD_SHORT[(keyToUtcDate(k).getUTCDay() + 6) % 7] + " " + fmtDM(k);
  function ruleText(x) {
    const C = CC();
    let r = x.recurrence === "every_n_days" ? "Alle " + (x.interval_n || 1) + " Tage" : C.RULES[x.recurrence] || "Täglich";
    if (x.recurrence === "on_off") {
      const ph = C.onOffPhase(x, todayKey());
      r = (x.interval_n || 1) + " Tage an, " + (x.off_n == null ? x.interval_n || 1 : x.off_n) + " Tage aus · " + (ph.on ? "läuft bis " + shortDay(ph.until) : "wieder ab " + shortDay(ph.next));
    }
    if ((x.recurrence === "weekly" || x.recurrence === "biweekly") && x.weekdays) r += " (" + String(x.weekdays).split(",").map((n) => WD_SHORT[n - 1]).join(", ") + ")";
    if (Number(x.times_per_day)) r += " · " + x.times_per_day + "× am Tag";
    if (C.timed(x)) r += " · Ampel " + [x.warn_h, x.alarm_h, x.critical_h].map((v) => (v == null ? "–" : v)).join(" / ") + " Std.";
    if (x.quiet_start) r += " · Ruhe " + x.quiet_start + "–" + x.quiet_end;
    return (x.paused ? "⏸️ Pausiert · " : "") + r;
  }

  async function manageTasks() {
    let tasks;
    try { tasks = (await api("/api/care/tasks")).tasks; } catch (e) { toast(e.message); return; }
    openSheet("<h3>Pflege-Aufgaben</h3><div class=\"actions\">" + tasks.map((x) => '<button data-edit="' + esc(x.id) + '"><b>' + esc((x.icon || "✅") + " " + x.name) +
      '</b><br /><small class="muted">' + esc(ruleText(x)) + "</small></button>").join("") + "</div>" +
      '<div class="form-buttons"><button class="primary" id="task-new">＋ Neue Aufgabe</button></div>', (root) => {
        root.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => taskForm(tasks.find((x) => x.id === b.dataset.edit))));
        root.querySelector("#task-new").addEventListener("click", () => taskForm(null));
      });
  }

  function taskForm(x, catId) {
    const isNew = !x;
    const cats = allCats();
    const taskCat = x ? x.cat_id || "" : catId || "";
    let icon = x ? x.icon || "✅" : "✅";
    let wds = x && x.weekdays ? String(x.weekdays).split(",").map(Number) : [];
    const recOpts = Object.entries(CC().RULES).map(([k, l]) => '<option value="' + k + '">' + l + "</option>").join("");
    openSheet("<h3>" + (isNew ? "Neue Aufgabe" : "Aufgabe bearbeiten") + "</h3>" +
      '<form class="form" id="tf">' +
      '<label>Name<input type="text" name="name" maxlength="40" required placeholder="z. B. Wasser wechseln" /></label>' +
      '<label class="switch">⏸️ Pausiert – zurzeit nicht nötig <input type="checkbox" name="paused" /></label>' +
      '<label>Symbol</label><div class="chips" id="tf-ico">' + TASK_ICONS.map((a) => '<button type="button" class="chip" data-a="' + a + '">' + a + "</button>").join("") + "</div>" +
      '<div class="row"><label>Art<select name="kind"><option value="task">Aufgabe</option><option value="litter">Katzenklo (Zustand)</option></select></label>' +
      '<label>Wie oft am Tag<input type="number" name="times" min="0" max="24" inputmode="numeric" /></label></div>' +
      '<div class="row"><label>Regel<select name="rec">' + recOpts + "</select></label>" +
      '<label class="n-only">Alle … Tage<input type="number" name="n" min="1" max="365" inputmode="numeric" /></label></div>' +
      '<div class="row onoff-only"><label>Tage an<input type="number" name="on" min="1" max="365" inputmode="numeric" /></label><label>Tage aus<input type="number" name="off" min="0" max="365" inputmode="numeric" /></label></div>' +
      '<p class="hint onoff-only">7 Tage an, 7 Tage aus = jede zweite Woche eine Woche lang. „Ab“ ist der erste Tag einer An-Phase.</p>' +
      '<div class="wd-only"><label>Wochentage</label><div class="chips" id="tf-wd">' + WD_SHORT.map((w, i) => '<button type="button" class="chip wd" data-wd="' + (i + 1) + '">' + w + "</button>").join("") + "</div></div>" +
      (cats.length || taskCat ? '<div class="row"><label>Für Katze<select name="cat"><option value="">Alle / allgemein</option>' +
        cats.map((c) => '<option value="' + esc(c.id) + '">' + esc((c.emoji || "🐈") + " " + c.name) + "</option>").join("") +
        (taskCat && !catById(taskCat) ? '<option value="' + esc(taskCat) + '">(entfernte Katze)</option>' : "") +
        '</select></label><label>Ab<input type="date" name="start" /></label></div>' : "<label>Ab<input type=\"date\" name=\"start\" /></label>") +
      '<label>Ampel: Stunden seit dem letzten Mal (leer = keine Ampel)</label>' +
      '<div class="row3"><label>🟡 Gelb<input type="number" name="warn" min="0" step="0.5" inputmode="decimal" /></label><label>🔴 Rot<input type="number" name="alarm" min="0" step="0.5" inputmode="decimal" /></label>' +
      '<label>⚫ Schwarz<input type="number" name="crit" min="0" step="0.5" inputmode="decimal" /></label></div>' +
      '<label>Ruhezeit: Status darf schlechter werden, meldet aber nichts – auch nicht nachträglich</label>' +
      '<div class="row"><label>von<input type="time" name="qs" /></label><label>bis<input type="time" name="qe" /></label></div>' +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="tf-del">Löschen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Anlegen" : "Speichern") + "</button></div></form>",
      (root) => {
        const f = root.querySelector("#tf");
        const v = (n) => (n == null ? "" : String(n));
        f.name.value = x ? x.name : "";
        f.kind.value = x ? x.kind || "task" : "task";
        f.times.value = x ? v(x.times_per_day) : "1";
        f.rec.value = x ? x.recurrence || "daily" : "daily";
        f.n.value = x ? v(x.interval_n || 1) : "2";
        f.on.value = x && x.recurrence === "on_off" ? v(x.interval_n || 7) : "7";
        f.off.value = x && x.off_n != null ? v(x.off_n) : "7";
        f.paused.checked = !!(x && x.paused);
        f.start.value = x ? x.start_date || todayKey() : todayKey();
        f.warn.value = x ? v(x.warn_h) : "";
        f.alarm.value = x ? v(x.alarm_h) : "";
        f.crit.value = x ? v(x.critical_h) : "";
        f.qs.value = x ? x.quiet_start || "" : "";
        f.qe.value = x ? x.quiet_end || "" : "";
        if (f.cat) f.cat.value = taskCat;
        const sync = () => {
          root.querySelector(".n-only").style.visibility = f.rec.value === "every_n_days" ? "visible" : "hidden";
          root.querySelector(".wd-only").hidden = !(f.rec.value === "weekly" || f.rec.value === "biweekly");
          root.querySelectorAll(".onoff-only").forEach((el) => { el.hidden = f.rec.value !== "on_off"; });
          root.querySelectorAll("[data-a]").forEach((b) => b.classList.toggle("sel", b.dataset.a === icon));
          root.querySelectorAll("[data-wd]").forEach((b) => b.classList.toggle("sel", wds.includes(Number(b.dataset.wd))));
        };
        sync();
        f.rec.addEventListener("change", sync);
        f.kind.addEventListener("change", () => {
          if (f.kind.value === "litter" && isNew) { f.times.value = "0"; f.warn.value = "24"; f.alarm.value = "36"; f.crit.value = "48"; f.qs.value = "22:00"; f.qe.value = "10:00"; icon = "🧹"; sync(); }
        });
        root.querySelector("#tf-ico").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) { icon = b.dataset.a; sync(); } });
        root.querySelector("#tf-wd").addEventListener("click", (e) => {
          const b = e.target.closest("[data-wd]");
          if (!b) return;
          const n = Number(b.dataset.wd);
          wds = wds.includes(n) ? wds.filter((w) => w !== n) : wds.concat(n);
          sync();
        });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          const body = {
            name: f.name.value.trim(), icon, kind: f.kind.value, times_per_day: f.times.value === "" ? 0 : Number(f.times.value),
            recurrence: f.rec.value, interval_n: f.rec.value === "on_off" ? Number(f.on.value) || 1 : Number(f.n.value) || 1,
            off_n: f.rec.value === "on_off" ? Number(f.off.value) || 0 : null, paused: f.paused.checked, weekdays: wds.sort().join(","), start_date: f.start.value || todayKey(),
            warn_h: f.warn.value, alarm_h: f.alarm.value, critical_h: f.crit.value, quiet_start: f.qs.value, quiet_end: f.qe.value,
            cat_id: f.cat ? f.cat.value || null : null,
          };
          try {
            await api(isNew ? "/api/care/tasks" : "/api/care/tasks/" + x.id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            toast(isNew ? "Aufgabe angelegt ✓" : "Gespeichert ✓");
            afterTaskChange();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#tf-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm("„" + x.name + "“ löschen? Alte Einträge bleiben gespeichert.")) return;
          try { await api("/api/care/tasks/" + x.id, { method: "DELETE" }); toast("Gelöscht"); afterTaskChange(); } catch (err) { toast(err.message); }
        });
      });
  }

  async function afterTaskChange() {
    if (S.tab === "cats") { closeSheet(); await refreshDay(); renderCats(); return; }
    manageTasks();
    refreshDay();
  }

  $("cal-day").addEventListener("click", (e) => {
    const g = (sel) => e.target.closest(sel);
    let b;
    if ((b = g("[data-do]"))) return doTask(b.dataset.do);
    if ((b = g("[data-logcat]"))) return toggleLogCat(b.dataset.logcat, b.dataset.catid);
    if ((b = g("[data-log]"))) {
      const l = S.care.logs.find((x) => x.id === b.dataset.log);
      if (l && !l.id.startsWith("tmp")) logForm(l.task_id, l);
      return;
    }
    if ((b = g("[data-tinfo]"))) return taskInfo(b.dataset.tinfo);
    if ((b = g("[data-manual]"))) return logForm(b.dataset.manual, null);
    if ((b = g("[data-cat]"))) return catSheet(S.care.cats.find((c) => c.id === b.dataset.cat));
    if (g("[data-catadd]")) return catProfileForm(null);
    if (g("[data-newev]")) { S.cal.formDay = S.cal.day; return eventForm(null); }
    if (g("[data-managetasks]")) return manageTasks();
    if ((b = g("[data-stock]"))) { const it = ((S.care && S.care.stock) || []).find((x) => x.id === b.dataset.stock); if (it) stockSheet(it); return; }
    if (g("[data-stocknew]")) return stockForm(null);
    if (g("[data-stockmanage]")) return manageStock();
  });
  // Wischen: Tag vor/zurück
  (function () {
    let x0 = null, y0 = null;
    const el = $("cal-day");
    el.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    el.addEventListener("touchend", (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 70 && Math.abs(dx) > Math.abs(dy) * 1.6) shiftDay(dx < 0 ? 1 : -1);
      x0 = null;
    }, { passive: true });
  })();
  function shiftDay(n) { S.cal.day = addDays(S.cal.day, n); loadCalendar(); }
  // "vor 3 Std. 12 Min." aktuell halten
  setInterval(() => {
    if (S.tab === "cal" && S.cal.mode === "day" && document.visibilityState === "visible" && $("sheet").hidden) renderDay();
  }, 60000);

  function setCareBadge(st) {
    S.careWorst = st ? Number(st.worst) || 0 : 0;
    $("care-badge").hidden = !(S.careWorst >= 2 && S.tab !== "cal");
  }

  // ---------- Statusleiste (Android) ----------
  async function statusSync(st) {
    if (!NATIVE || !Plugins.CatnipNative || !st) return;
    const info = await nativeInfo();
    if (!info || !info.status) return; // ältere App-Version ohne Statusleiste
    try { await Plugins.CatnipNative.setStatus(Object.assign({}, st, { enabled: S.statusOn })); } catch {}
  }
  async function renderStatusCard() {
    const info = await nativeInfo();
    $("status-card").hidden = !(info && info.status);
    $("status-toggle").checked = S.statusOn;
  }
  $("status-toggle").addEventListener("change", async (e) => {
    S.statusOn = e.target.checked;
    localStorage.setItem("catnip_status", S.statusOn ? "1" : "0");
    try { await Plugins.CatnipNative.setStatus({ enabled: S.statusOn }); } catch {}
    const tok = localStorage.getItem("catnip_fcm");
    if (tok) api("/api/push/fcm-token", { method: "POST", body: JSON.stringify({ token: tok, platform: "android", status: S.statusOn }) }).catch(() => {});
    if (S.statusOn) { try { statusSync(await api("/api/status")); } catch {} }
    toast(S.statusOn ? "Statusleiste an" : "Statusleiste aus");
  });
  $("manage-tasks").addEventListener("click", () => manageTasks());
  $("manage-cats").addEventListener("click", () => manageCats());
  $("manage-stock").addEventListener("click", () => manageStock());

  // ---------- Widget (Android: Start- und Sperrbildschirm) ----------
  // Die Auswahl liegt auf dem Handy (jede Person stellt ihr eigenes Widget zusammen); die Daten kommen mit dem Status.
  async function widgetAvail() { const info = await nativeInfo(); return !!(info && info.widget && Plugins.CatnipNative); }
  const wKey = (o) => (o.id ? o.k + ":" + o.id : o.k);
  const parseWidget = (st) => { try { return (st && st.widget && JSON.parse(st.widget).items) || []; } catch { return []; } };
  async function widgetItemsNow() {
    let items = parseWidget(S.care && S.care.status);
    if (!items.length) { try { const st = await api("/api/status"); statusSync(st); items = parseWidget(st); } catch {} }
    return items;
  }
  // Standard, solange nichts gewählt ist: Aufgaben mit Ampel + nächster Termin (wie im Widget selbst)
  const wDefault = (items) => items.filter((o) => (o.k === "t" && o.l >= 0 && o.l <= 3) || o.k === "e").map(wKey).concat("e");
  async function widgetSel(items) {
    S.widget = await Plugins.CatnipNative.getWidget();
    return S.widget.custom ? S.widget.items : wDefault(items || parseWidget(S.care && S.care.status));
  }
  async function widgetToggle(key, items) {
    let sel = await widgetSel(items);
    const on = !sel.includes(key);
    sel = sel.filter((k) => k !== key);
    if (on) sel.push(key);
    const r = await Plugins.CatnipNative.setWidget({ items: [...new Set(sel)] });
    S.widget = Object.assign({}, S.widget, { custom: true, items: sel, placed: r && r.placed != null ? r.placed : S.widget.placed });
    return on;
  }
  async function wireWidgetBtn(btn, key, labels) {
    if (!btn || !(await widgetAvail())) return;
    const paint = (on) => { btn.textContent = on ? labels[1] : labels[0]; btn.classList.toggle("on", on); };
    try { paint((await widgetSel()).includes(key)); } catch { return; }
    btn.hidden = false;
    btn.addEventListener("click", async () => {
      try {
        const on = await widgetToggle(key);
        paint(on);
        toast(on ? "Im Widget ✓" + (S.widget && !S.widget.placed ? " – Widget noch unter Mehr → Widget hinzufügen" : "") : "Aus dem Widget genommen");
      } catch (e) { toast(e.message); }
    });
  }
  const W_GROUPS = [["t", "Aufgaben"], ["c", "Katzen-Status"], ["e", "Termin"], ["s", "Vorrat"]];
  async function renderWidgetCard() {
    const ok = await widgetAvail();
    $("widget-card").hidden = !ok;
    if (!ok) return;
    const items = (await widgetItemsNow()).slice();
    if (!items.some((o) => o.k === "e")) items.push({ k: "e", i: "📅", n: "", v: "zurzeit keiner" });
    let sel;
    try { sel = new Set(await widgetSel(items)); } catch (e) { $("widget-state").textContent = e.message; return; }
    let h = "";
    for (const [k, title] of W_GROUPS) {
      const its = items.filter((o) => o.k === k);
      if (!its.length) continue;
      h += '<div class="wsel-h">' + title + "</div>" + its.map((o) => {
        const on = sel.has(wKey(o));
        return '<button type="button" class="wsel-row' + (on ? " on" : "") + '" data-wkey="' + esc(wKey(o)) + '"><span class="wsel-tog">' + (on ? "✓" : "＋") + "</span>" +
          '<span class="wsel-n">' + esc(o.i + " " + (k === "e" ? "Nächster Termin" : o.n)) + "</span><small>" + esc(k === "e" ? (o.n ? o.v + " · " + o.n : o.v) : o.v) + "</small></button>";
      }).join("");
    }
    $("widget-list").innerHTML = h;
    const n = [...sel].filter((k) => items.some((o) => wKey(o) === k)).length;
    $("widget-state").textContent = S.widget.placed ? "Auf deinem Bildschirm ✓ · " + n + " ausgewählt" : n + " ausgewählt · noch nicht auf dem Bildschirm";
    $("widget-pin").hidden = !S.widget.canPin;
  }
  $("widget-list").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-wkey]");
    if (!b) return;
    try { await widgetToggle(b.dataset.wkey, await widgetItemsNow()); } catch (err) { toast(err.message); }
    renderWidgetCard();
  });
  $("widget-pin").addEventListener("click", async () => {
    try { await Plugins.CatnipNative.pinWidget(); toast("Jetzt auf „Hinzufügen“ tippen"); } catch (e) { toast(e.message); }
    setTimeout(renderWidgetCard, 4000);
  });
  $("widget-help").addEventListener("click", () => openSheet("<h3>Widget auf den Sperrbildschirm</h3>" +
    '<p><b>Google Pixel</b> (Android 16 und neuer): Einstellungen → Display → Sperrbildschirm → „Widgets auf dem Sperrbildschirm“ einschalten. ' +
    "Dann auf dem Sperrbildschirm nach links wischen → Bearbeiten → Catnip auswählen.</p>" +
    '<p><b>Samsung</b>: Im Galaxy Store die App „Good Lock“ installieren → Modul „LockStar“ → Sperrbildschirm bearbeiten → Widget hinzufügen → Catnip.</p>' +
    '<p class="muted">Andere Handys: Bei vielen geht es nur auf dem Startbildschirm – dafür hier „Zum Startbildschirm“ oder lange auf den Startbildschirm drücken → Widgets → Catnip.</p>' +
    '<div class="form-buttons"><button type="button" class="primary" id="wh-ok">OK</button></div>', (root) => {
      root.querySelector("#wh-ok").addEventListener("click", closeSheet);
    }));

  // ---------- Miau ----------
  let miauAudio = null;
  function playMiau() {
    try {
      if (!miauAudio) miauAudio = new Audio("/miau.mp3");
      miauAudio.currentTime = 0;
      miauAudio.play().catch(() => {});
    } catch {}
    if (navigator.vibrate) navigator.vibrate([0, 120, 80, 160]);
  }
  async function sendMiau(btn) {
    if (btn) { btn.disabled = true; setTimeout(() => { btn.disabled = false; }, 2500); }
    playMiau();
    const p = peer();
    try {
      const r = await api("/api/push/miau", { method: "POST" });
      const who = p ? p.name : "die andere Person";
      toast(r.ok ? "Miau an " + who + " geschickt 🐱"
        : r.failed ? "Miau konnte nicht zugestellt werden – bitte später nochmal versuchen"
        : "Miau gesendet – aber " + who + " hat noch keine Benachrichtigungen eingerichtet");
    } catch (e) { toast(e.message); }
  }
  $("miau-btn").addEventListener("click", (e) => sendMiau(e.currentTarget));
  $("nudge-btn").addEventListener("click", (e) => sendMiau(e.currentTarget));

  // ---------- Katzen: Liste und Profil ----------
  const REC_KINDS = {
    illness: ["🤒", "Krankheit", "z. B. Katzenschnupfen"],
    medication: ["💊", "Medikament", "z. B. Antibiotikum 2× täglich"],
    allergy: ["🌾", "Allergie", "z. B. Hühnchen"],
    vaccination: ["💉", "Impfung", "z. B. Katzenseuche + Schnupfen"],
    vet: ["🩺", "Tierarzt", "z. B. Kontrolle, Zähne"],
    weight: ["⚖️", "Gewicht", ""],
    note: ["📝", "Notiz", "Alles andere"],
  };
  const ONGOING = ["illness", "medication", "allergy"];
  const CAT_COLORS = ["#e8913a", "#7c5cbf", "#e0679a", "#3fa56f", "#3d8bd9", "#a0703b", "#8a8f98", "#d0443e"];
  const INFO_FIELDS = [["sex", "Geschlecht"], ["neutered", "Kastriert"], ["breed", "Rasse"], ["coat", "Fellfarbe"], ["chip", "Chipnummer"], ["vet", "Tierarzt"], ["food", "Futter"], ["notes", "Notizen"]];
  const fmtD = (k) => (k ? Number(k.slice(8)) + "." + Number(k.slice(5, 7)) + "." + k.slice(0, 4) : "");
  const fmtDM2 = (k) => Number(k.slice(8)) + "." + Number(k.slice(5, 7)) + ".";

  function allCats() { return S.cats.list.length ? S.cats.list : (S.care && S.care.cats) || []; }
  function catById(id) { return allCats().find((c) => c.id === id) || null; }
  const photoUrl = (id) => "/api/images/" + encodeURIComponent(id) + "/raw?t=" + encodeURIComponent(S.token);
  function catAv(c, cls) {
    return c.photo_id ? '<img class="' + (cls || "cat-av") + ' ph" alt="" src="' + esc(photoUrl(c.photo_id)) + '" />'
      : '<span class="' + (cls || "cat-av") + '" style="--cc:' + esc(c.color || "#7c5cbf") + '">' + esc(c.emoji || "🐈") + "</span>";
  }
  function catStatusOptions(c) { return Array.isArray(c.status_options) && c.status_options.length ? c.status_options : CAT_STATUS; }

  function ageText(b) {
    if (!b) return "";
    const t = todayKey();
    let y = Number(t.slice(0, 4)) - Number(b.slice(0, 4)), m = Number(t.slice(5, 7)) - Number(b.slice(5, 7));
    if (t.slice(8) < b.slice(8)) m--;
    if (m < 0) { y--; m += 12; }
    if (y >= 1) return y + (y === 1 ? " Jahr" : " Jahre") + (y < 3 && m ? ", " + m + (m === 1 ? " Monat" : " Monate") : "");
    if (m >= 1) return m + (m === 1 ? " Monat" : " Monate");
    const d = Math.round((keyToUtcDate(t) - keyToUtcDate(b)) / 864e5);
    return d >= 14 ? Math.floor(d / 7) + " Wochen" : d + (d === 1 ? " Tag" : " Tage");
  }
  function birthdayText(b) {
    const t = todayKey();
    let next = t.slice(0, 4) + b.slice(4);
    if (b.slice(5) === "02-29" && !(Number(t.slice(0, 4)) % 4 === 0)) next = t.slice(0, 4) + "-02-28";
    if (next < t) next = (Number(t.slice(0, 4)) + 1) + next.slice(4);
    const days = Math.round((keyToUtcDate(next) - keyToUtcDate(t)) / 864e5);
    const age = Number(next.slice(0, 4)) - Number(b.slice(0, 4));
    return "🎂 " + fmtD(b) + (days === 0 ? " · heute " + age + "! 🎉" : " · wird " + age + " in " + days + (days === 1 ? " Tag" : " Tagen"));
  }
  const isActiveRec = (r) => ONGOING.includes(r.kind) && (!r.end_date || r.end_date >= todayKey());
  const recsOf = (id) => S.cats.records.filter((r) => r.cat_id === id);

  async function loadCats() {
    const t = todayKey();
    try {
      const [d, ev] = await Promise.all([api("/api/cats"), api("/api/events?from=" + t + "&to=" + addDays(t, 366))]);
      S.cats.list = d.cats;
      S.cats.records = d.records;
      S.cats.media = d.media || [];
      S.cats.mediaUsed = d.media_used || 0;
      S.cats.mediaCap = d.media_cap || 0;
      S.cats.events = ev.events;
      S.cats.loaded = true;
      if (S.cats.sel && !catById(S.cats.sel)) S.cats.sel = null;
    } catch (e) { toast("Katzen: " + e.message); }
    if (S.tab === "cats") renderCats();
  }
  function catEvents(id) {
    const seen = new Set();
    return S.cats.events.filter((e) => e.cat_id === id && !seen.has(e.event_id) && seen.add(e.event_id));
  }

  function renderCats() {
    const box = $("cats-view");
    const sel = S.cats.sel && catById(S.cats.sel);
    $("cats-back").hidden = !sel;
    $("cats-title").textContent = sel ? sel.name : "Katzen";
    $("cats-add").hidden = !!sel;
    const scroll = box.scrollTop;
    box.innerHTML = sel ? catDetailHtml(sel) : catListHtml();
    box.scrollTop = S.cats.resetScroll ? 0 : scroll;
    S.cats.resetScroll = false;
  }

  function catListHtml() {
    const cats = S.cats.list;
    if (!S.cats.loaded) return '<div class="ev-empty" style="padding:24px">Lädt …</div>';
    if (!cats.length) return '<div class="ev-empty" style="padding:24px">Noch keine Katzen. Tippe auf „＋ Katze“.</div>';
    return cats.map((c) => {
      const info = c.info || {};
      const bits = [ageText(c.birthday), info.sex === "w" ? "♀" : info.sex === "m" ? "♂" : "", c.status_text || ""].filter(Boolean);
      const act = recsOf(c.id).filter(isActiveRec);
      const nx = catEvents(c.id)[0];
      return '<button class="cat-card" data-open="' + esc(c.id) + '">' + catAv(c) + '<span class="cat-card-txt"><b>' + esc(c.name) + "</b>" +
        (bits.length ? "<small>" + esc(bits.join(" · ")) + "</small>" : "") +
        (act.length ? '<span class="cat-tags">' + act.map((r) => '<span class="tag">' + esc(REC_KINDS[r.kind][0] + " " + r.title) + "</span>").join("") + "</span>" : "") +
        (nx ? '<small class="cat-next">📅 ' + esc(dayLabel(nx.day) + (nx.all_day ? "" : " " + nx.start_local.slice(11)) + " · " + nx.title) + "</small>" : "") +
        '</span><span class="chev">›</span></button>';
    }).join("");
  }

  function recRow(r) {
    const k = REC_KINDS[r.kind] || REC_KINDS.note;
    let when = fmtD(r.start_date);
    if (ONGOING.includes(r.kind)) when = r.end_date ? fmtDM2(r.start_date) + " – " + fmtD(r.end_date) : "seit " + fmtD(r.start_date);
    const val = r.kind === "weight" && r.value != null ? String(r.value).replace(".", ",") + " kg" : "";
    return '<button class="rec" data-rec="' + esc(r.id) + '"><span class="rec-ico">' + k[0] + '</span><span class="rec-txt"><b>' +
      esc(r.kind === "weight" ? val : r.title) + "</b><small>" + esc(k[1] + " · " + when) + "</small>" +
      (r.notes ? '<small class="rec-note">' + esc(r.notes) + "</small>" : "") + "</span></button>";
  }

  function catDetailHtml(c) {
    const info = c.info || {};
    const recs = recsOf(c.id);
    const active = recs.filter(isActiveRec);
    const weights = recs.filter((r) => r.kind === "weight" && r.value != null);
    const sub = [ageText(c.birthday), info.sex === "w" ? "♀ weiblich" : info.sex === "m" ? "♂ männlich" : "", weights[0] ? "⚖️ " + String(weights[0].value).replace(".", ",") + " kg" : ""].filter(Boolean);
    let h = '<div class="cat-hero"><button class="cat-hero-av" data-photo aria-label="Foto ändern">' + catAv(c, "cat-av big") + '<span class="cam">📷</span></button>' +
      '<div class="cat-hero-txt"><h2>' + esc(c.name) + "</h2>" + (sub.length ? "<p>" + esc(sub.join(" · ")) + "</p>" : "") +
      (c.birthday ? '<p class="muted">' + esc(birthdayText(c.birthday)) + "</p>" : "") + "</div></div>";
    // Status
    const opts = catStatusOptions(c);
    h += '<h3 class="sec">Status' + (c.status_text ? ' <span class="sec-sub">seit ' + esc(CC().clock(Date.parse(c.status_at), Date.now())) + "</span>" : "") +
      '<button class="sec-btn" data-stopts>✎ Optionen</button></h3><div class="pills">' +
      opts.map((s) => '<button class="pill' + (c.status_text === s ? " sel" : "") + '" data-setst="' + esc(s) + '">' + esc(s) + "</button>").join("") +
      (c.status_text && !opts.includes(c.status_text) ? '<button class="pill sel" data-setst="' + esc(c.status_text) + '">' + esc(c.status_text) + "</button>" : "") +
      '<button class="pill ghost-pill" data-stcustom>＋ Eigener</button>' + (c.status_text ? '<button class="pill ghost-pill" data-setst="">✕ Kein Status</button>' : "") + "</div>";
    h += mediaSectionHtml(c);
    // Gesundheit
    h += '<h3 class="sec">Gesundheit<button class="sec-btn" data-recnew>＋ Eintrag</button></h3>';
    h += active.length ? '<div class="recs">' + active.map(recRow).join("") + "</div>" : '<div class="ev-empty">Nichts Aktuelles – keine Krankheit, kein Medikament. 💚</div>';
    const rest = recs.filter((r) => !isActiveRec(r));
    if (rest.length) h += '<details class="rec-more"><summary>Verlauf: Impfungen, Tierarzt, Gewicht, Notizen … (' + rest.length + ")</summary><div class=\"recs\">" + rest.map(recRow).join("") + "</div></details>";
    // Termine
    const evs = catEvents(c.id);
    h += '<h3 class="sec">Termine<button class="sec-btn" data-catev>＋ Termin</button></h3>' +
      (evs.length ? evs.slice(0, 10).map((e) => evHtml(e, true)).join("") : '<div class="ev-empty">Keine Termine. Impfung, Tierarzt … hier eintragen – sie stehen dann auch im Kalender.</div>');
    // Pflege
    const tasks = ((S.care && S.care.tasks) || []).filter((x) => x.cat_id === c.id);
    h += '<h3 class="sec">Pflege-Aufgaben<button class="sec-btn" data-cattask>＋ Aufgabe</button></h3>' +
      (tasks.length ? '<div class="recs">' + tasks.map((x) => '<button class="rec" data-task-edit="' + esc(x.id) + '"><span class="rec-ico">' + esc(x.icon || "✅") +
        '</span><span class="rec-txt"><b>' + esc(x.name) + "</b><small>" + esc(ruleText(x)) + "</small></span></button>").join("") + "</div>"
        : '<div class="ev-empty">Keine eigenen Aufgaben (z. B. Augentropfen nur für ' + esc(c.name) + ").</div>");
    // Steckbrief
    const rows = INFO_FIELDS.filter(([k]) => info[k]).map(([k, l]) => {
      let v = info[k];
      if (k === "sex") v = v === "w" ? "weiblich" : v === "m" ? "männlich" : v;
      if (k === "neutered") v = v === "ja" ? "ja" : v === "nein" ? "nein" : v;
      return '<div class="kv"><span>' + esc(l) + "</span><span>" + esc(v) + "</span></div>";
    });
    if (c.birthday) rows.unshift('<div class="kv"><span>Geburtstag</span><span>' + esc(fmtD(c.birthday)) + "</span></div>");
    h += '<h3 class="sec">Steckbrief<button class="sec-btn" data-catedit>✎ Bearbeiten</button></h3><div class="card kv-card">' +
      (rows.length ? rows.join("") : '<span class="muted">Noch leer – Geburtstag, Rasse, Chipnummer, Tierarzt, Futter …</span>') + "</div>";
    return h;
  }

  async function setCatStatus(c, text) {
    try {
      await api("/api/cats/" + c.id, { method: "PATCH", body: JSON.stringify({ status_text: text }) });
      toast(text ? c.name + ": " + text : "Status entfernt");
     
      await Promise.all([loadCats(), S.care ? refreshDay() : null]);
    } catch (e) { toast(e.message); }
  }

  $("cats-view").addEventListener("click", async (e) => {
    const g = (sel) => e.target.closest(sel);
    let b;
    if ((b = g("[data-open]"))) { S.cats.sel = b.dataset.open; S.cats.resetScroll = true; S.cats.allMedia = false; renderCats(); return; }
    const c = S.cats.sel && catById(S.cats.sel);
    if (!c) return;
    if ((b = g("[data-setst]"))) return setCatStatus(c, b.dataset.setst);
    if (g("[data-stcustom]")) {
      const v = prompt("Status für " + c.name + ":", "");
      if (v && v.trim()) setCatStatus(c, v.trim());
      return;
    }
    if (g("[data-stopts]")) return statusOptionsForm(c);
    if (g("[data-medianew]")) return mediaAddSheet(c);
    if ((b = g("[data-media]"))) return openMedia(c, b.dataset.media);
    if (g("[data-mediaall]")) { S.cats.allMedia = true; renderCats(); return; }
    if (g("[data-recnew]")) return recordForm(c, null);
    if ((b = g("[data-rec]"))) return recordForm(c, S.cats.records.find((r) => r.id === b.dataset.rec));
    if (g("[data-catev]")) { S.cal.formCat = c.id; S.cal.formDay = todayKey(); return eventForm(null); }
    if (g("[data-cattask]")) return taskForm(null, c.id);
    if ((b = g("[data-task-edit]"))) { const x = ((S.care && S.care.tasks) || []).find((t) => t.id === b.dataset.taskEdit); if (x) taskForm(x); return; }
    if (g("[data-catedit]")) return catProfileForm(c);
    if (g("[data-photo]")) return pickCatPhoto(c);
  });
  $("cats-back").addEventListener("click", () => { S.cats.sel = null; S.cats.resetScroll = true; renderCats(); });
  $("cats-add").addEventListener("click", () => catProfileForm(null));
  function openCat(id) { S.cats.sel = id; S.cats.resetScroll = true; if (S.tab === "cats") { renderCats(); loadCats(); } else showTab("cats"); }

  function pickCatPhoto(c) {
    openSheet("<h3>Foto von " + esc(c.name) + "</h3><div class=\"actions\">" +
      '<label class="act-label">📷 Foto auswählen<input type="file" accept="image/*" id="cat-photo-in" hidden /></label>' +
      (c.photo_id ? '<button class="danger-text" id="cat-photo-del">🗑️ Foto entfernen (Emoji anzeigen)</button>' : "") + "</div>", (root) => {
        root.querySelector("#cat-photo-in").addEventListener("change", async (e) => {
          const f = e.target.files && e.target.files[0];
          if (!f) return;
          closeSheet(); toast("Foto wird hochgeladen …", 8000);
          try {
            const blob = await shrinkImage(f);
            const res = await fetch("/api/images", { method: "POST", headers: { authorization: "Bearer " + S.token, "content-type": blob.type || "image/jpeg" }, body: blob });
            const up = await res.json();
            if (!res.ok) throw new Error(up.error || "Upload fehlgeschlagen");
            await api("/api/cats/" + c.id, { method: "PATCH", body: JSON.stringify({ photo_id: up.image_id }) });
            toast("Foto gespeichert ✓");
           
            loadCats(); if (S.care) refreshDay();
          } catch (err) { toast("Foto: " + err.message); }
        });
        const del = root.querySelector("#cat-photo-del");
        if (del) del.addEventListener("click", async () => {
          try { await api("/api/cats/" + c.id, { method: "PATCH", body: JSON.stringify({ photo_id: null }) }); closeSheet(); loadCats(); if (S.care) refreshDay(); }
          catch (err) { toast(err.message); }
        });
      });
  }

  function catProfileForm(c) {
    const isNew = !c;
    const info = (c && c.info) || {};
    let emo = c ? c.emoji || "🐈" : "🐈", col = c ? c.color || CAT_COLORS[0] : CAT_COLORS[S.cats.list.length % CAT_COLORS.length];
    openSheet("<h3>" + (isNew ? "Neue Katze" : esc(c.name) + " – Steckbrief") + "</h3>" +
      '<form class="form" id="cpf">' +
      '<label>Name<input type="text" name="name" maxlength="30" required placeholder="z. B. Feline" /></label>' +
      '<label>Symbol</label><div class="chips" id="cpf-emo">' + CAT_EMOJI.map((a) => '<button type="button" class="chip" data-a="' + a + '">' + a + "</button>").join("") + "</div>" +
      '<label>Farbe</label><div class="chips" id="cpf-col">' + CAT_COLORS.map((x) => '<button type="button" class="chip color" data-c="' + x + '" style="background:' + x + '"></button>').join("") + "</div>" +
      '<div class="row"><label>Geburtstag<input type="date" name="birthday" /></label>' +
      '<label>Geschlecht<select name="sex"><option value="">–</option><option value="w">weiblich</option><option value="m">männlich</option></select></label></div>' +
      '<div class="row"><label>Kastriert<select name="neutered"><option value="">–</option><option value="ja">ja</option><option value="nein">nein</option></select></label>' +
      '<label>Rasse<input type="text" name="breed" maxlength="60" placeholder="z. B. EKH" /></label></div>' +
      '<div class="row"><label>Fellfarbe<input type="text" name="coat" maxlength="60" placeholder="z. B. getigert" /></label>' +
      '<label>Chipnummer<input type="text" name="chip" maxlength="40" inputmode="numeric" /></label></div>' +
      '<label class="switch">✓ Bei „Erledigt“ automatisch mit abhaken <input type="checkbox" name="auto" /></label>' +
      '<label>Tierarzt<textarea name="vet" maxlength="200" placeholder="Praxis, Telefon …"></textarea></label>' +
      '<label>Futter<textarea name="food" maxlength="300" placeholder="Sorte, Menge, was sie nicht mag …"></textarea></label>' +
      '<label>Notizen<textarea name="notes" maxlength="2000" placeholder="Alles Wichtige über ' + esc(c ? c.name : "die Katze") + '"></textarea></label>' +
      (isNew ? "" : '<p class="hint">Der Geburtstag steht automatisch jedes Jahr im Kalender.</p>') +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="cpf-del">Entfernen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Anlegen" : "Speichern") + "</button></div></form>",
      (root) => {
        const f = root.querySelector("#cpf");
        f.name.value = c ? c.name : "";
        f.birthday.value = c && c.birthday ? c.birthday : "";
        f.birthday.max = todayKey();
        for (const k of ["sex", "neutered", "breed", "coat", "chip", "vet", "food", "notes"]) f[k].value = info[k] || "";
        f.auto.checked = c ? !!c.auto_tick : true;
        const mark = () => {
          root.querySelectorAll("[data-a]").forEach((b) => b.classList.toggle("sel", b.dataset.a === emo));
          root.querySelectorAll("[data-c]").forEach((b) => b.classList.toggle("sel", b.dataset.c === col));
        };
        mark();
        root.querySelector("#cpf-emo").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) { emo = b.dataset.a; mark(); } });
        root.querySelector("#cpf-col").addEventListener("click", (e) => { const b = e.target.closest("[data-c]"); if (b) { col = b.dataset.c; mark(); } });
        if (isNew) setTimeout(() => f.name.focus(), 150);
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          const body = {
            name: f.name.value.trim(), emoji: emo, color: col, birthday: f.birthday.value || null, auto_tick: f.auto.checked,
            info: { sex: f.sex.value, neutered: f.neutered.value, breed: f.breed.value, coat: f.coat.value, chip: f.chip.value, vet: f.vet.value, food: f.food.value, notes: f.notes.value },
          };
          try {
            const d = await api(isNew ? "/api/cats" : "/api/cats/" + c.id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            closeSheet();
            toast(isNew ? body.name + " angelegt 🐈" : "Gespeichert ✓");
            if (isNew) { S.cats.sel = d.cat.id; S.cats.resetScroll = true; }
            if (S.tab !== "cats") showTab("cats"); else await loadCats();
            if (S.care) refreshDay();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#cpf-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm(c.name + " entfernen? Gesundheits-Einträge bleiben gespeichert, der Geburtstag verschwindet aus dem Kalender.")) return;
          try { await api("/api/cats/" + c.id, { method: "DELETE" }); closeSheet(); toast("Entfernt"); S.cats.sel = null; S.cats.resetScroll = true; loadCats(); if (S.care) refreshDay(); }
          catch (err) { toast(err.message); }
        });
      });
  }

  function statusOptionsForm(c) {
    let opts = catStatusOptions(c).slice();
    const draw = (root) => {
      root.querySelector("#so-list").innerHTML = opts.map((s, i) => '<span class="pill">' + esc(s) + ' <button type="button" class="x-in" data-rm="' + i + '" aria-label="Entfernen">✕</button></span>').join("") || '<span class="muted">Keine Optionen</span>';
    };
    openSheet("<h3>Status-Optionen für " + esc(c.name) + "</h3><p class=\"muted\">Jede Katze hat ihre eigenen Optionen.</p>" +
      '<div class="pills" id="so-list"></div><form class="wl-add" id="so-add"><input type="text" maxlength="60" placeholder="Neue Option, z. B. 🛁 beim Baden" /><button class="primary small" type="submit">＋</button></form>' +
      '<div class="form-buttons"><button type="button" class="ghost" id="so-reset">Standard</button><button type="button" class="primary" id="so-save">Speichern</button></div>', (root) => {
        draw(root);
        root.querySelector("#so-list").addEventListener("click", (e) => { const b = e.target.closest("[data-rm]"); if (b) { opts.splice(Number(b.dataset.rm), 1); draw(root); } });
        root.querySelector("#so-add").addEventListener("submit", (e) => {
          e.preventDefault();
          const inp = e.target.querySelector("input"), v = inp.value.trim();
          if (v && !opts.includes(v)) opts.push(v);
          inp.value = ""; draw(root);
        });
        root.querySelector("#so-reset").addEventListener("click", () => { opts = CAT_STATUS.slice(); draw(root); });
        root.querySelector("#so-save").addEventListener("click", async () => {
          try { await api("/api/cats/" + c.id, { method: "PATCH", body: JSON.stringify({ status_options: opts }) }); closeSheet(); toast("Gespeichert ✓"); loadCats(); if (S.care) refreshDay(); }
          catch (err) { toast(err.message); }
        });
      });
  }

  function recordForm(c, r) {
    const isNew = !r;
    let kind = r ? r.kind : "illness";
    openSheet("<h3>" + (isNew ? "Neuer Eintrag für " + esc(c.name) : "Eintrag bearbeiten") + "</h3>" +
      '<form class="form" id="rf"><div class="pills" id="rf-kind">' + Object.entries(REC_KINDS).map(([k, v]) => '<button type="button" class="pill" data-k="' + k + '">' + v[0] + " " + v[1] + "</button>").join("") + "</div>" +
      '<label class="rf-title">Was?<input type="text" name="title" maxlength="120" /></label>' +
      '<label class="rf-val">Gewicht in kg<input type="text" name="value" inputmode="decimal" placeholder="z. B. 4,2" /></label>' +
      '<div class="row"><label class="rf-start">Datum<input type="date" name="start" /></label><label class="rf-end">bis (leer = läuft noch)<input type="date" name="end" /></label></div>' +
      '<label>Notiz<textarea name="notes" maxlength="2000" placeholder="Dosis, Diagnose, was der Tierarzt gesagt hat …"></textarea></label>' +
      (isNew ? '<div class="rf-next"><label>Folgetermin im Kalender (optional)</label><div class="row"><label>Datum<input type="date" name="next_date" /></label><label>Uhrzeit (optional)<input type="time" name="next_time" /></label></div></div>' : "") +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="rf-del">Löschen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Speichern" : "Speichern") + "</button></div></form>",
      (root) => {
        const f = root.querySelector("#rf");
        f.title.value = r ? r.title : "";
        f.value.value = r && r.value != null ? String(r.value).replace(".", ",") : "";
        f.start.value = r ? r.start_date || "" : todayKey();
        f.end.value = r ? r.end_date || "" : "";
        f.notes.value = r ? r.notes || "" : "";
        const sync = () => {
          root.querySelectorAll("[data-k]").forEach((b) => b.classList.toggle("sel", b.dataset.k === kind));
          const w = kind === "weight";
          root.querySelector(".rf-title").hidden = w;
          root.querySelector(".rf-val").hidden = !w;
          root.querySelector(".rf-end").style.visibility = ONGOING.includes(kind) ? "visible" : "hidden";
          root.querySelector(".rf-start").firstChild.textContent = ONGOING.includes(kind) ? "seit" : "Datum";
          f.title.placeholder = REC_KINDS[kind][2];
          f.title.required = !w;
          const nx = root.querySelector(".rf-next");
          if (nx) nx.querySelector("label").textContent = kind === "vaccination" ? "Nächste Impfung fällig (kommt in den Kalender)" : kind === "vet" ? "Nächster Tierarzt-Termin (kommt in den Kalender)" : "Folgetermin im Kalender (optional)";
        };
        sync();
        root.querySelector("#rf-kind").addEventListener("click", (e) => { const b = e.target.closest("[data-k]"); if (b) { kind = b.dataset.k; sync(); } });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          const body = { kind, title: kind === "weight" ? "Gewicht" : f.title.value.trim(), value: kind === "weight" ? f.value.value : null, start_date: f.start.value || todayKey(), end_date: ONGOING.includes(kind) ? f.end.value || null : null, notes: f.notes.value };
          try {
            await api(isNew ? "/api/cats/" + c.id + "/records" : "/api/cats/records/" + r.id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            if (isNew && f.next_date && f.next_date.value) {
              const icon = REC_KINDS[kind][0];
              const what = kind === "vaccination" ? "Impfung" : kind === "vet" ? "Tierarzt" : body.title;
              const title = icon + " " + what + " " + c.name + (kind === "vaccination" || kind === "vet" ? (body.title ? ": " + body.title : "") : "");
              const t = f.next_time.value;
              await api("/api/events", { method: "POST", body: JSON.stringify({ title: title.slice(0, 200), all_day: !t, start: t ? f.next_date.value + "T" + t : f.next_date.value, cat_id: c.id, remind_minutes: 1440, notes: body.notes || null }) });
              toast("Gespeichert ✓ – Termin steht im Kalender 📅");
            } else toast("Gespeichert ✓");
            closeSheet(); loadCats();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#rf-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm("Eintrag löschen?")) return;
          try { await api("/api/cats/records/" + r.id, { method: "DELETE" }); closeSheet(); toast("Gelöscht"); loadCats(); }
          catch (err) { toast(err.message); }
        });
      });
  }

  // ---------- Vorrat (Futter, Streu …) ----------
  const STOCK_ICONS = ["🥫", "🍖", "🐟", "🥣", "🦴", "🪣", "🧻", "🛍️", "💊", "📦"];
  const nf = (n) => String(Math.round(Number(n) * 10) / 10).replace(".", ",");
  function stockLeft(s) {
    if (s.empty) return "alle!";
    if (s.days_left == null) return "";
    if (s.days_left < 1) return "reicht nur noch heute";
    const d = s.days_left >= 3 ? Math.round(s.days_left) : s.days_left;
    return "reicht ~" + nf(d) + (d < 1.5 ? " Tag" : " Tage");
  }
  function stockHtml(items) {
    if (!items.length) return '<button class="stock-empty" data-stocknew>🛒 Vorrat eintragen (Futter, Streu …) – dann siehst du, wie lange er noch reicht</button>';
    return '<h3 class="sec">Vorrat<button class="sec-btn" data-stockmanage>⚙️ Verwalten</button></h3><div class="stock">' + items.map(stockRow).join("") + "</div>";
  }
  function stockRow(s) {
    const lv = s.empty ? 3 : s.low ? 2 : s.days_left != null && s.days_left < 3 ? 1 : 0;
    const pct = s.days_left != null ? (s.days_left / 14) * 100 : s.low_at ? (s.amount / (s.low_at * 4)) * 100 : 100;
    const left = stockLeft(s);
    return '<button class="stock-row st' + lv + '" data-stock="' + esc(s.id) + '"><span class="st-ico">' + esc(s.icon || "📦") + '</span><span class="st-txt"><b>' + esc(s.name) +
      "</b><small>" + esc(nf(Math.max(0, s.amount)) + (s.unit ? " " + s.unit : "") + (left ? " · " + left : "")) + '</small><span class="st-bar"><i style="width:' +
      Math.max(3, Math.min(100, pct)).toFixed(0) + '%"></i></span></span><span class="st-plus" aria-hidden="true">＋</span></button>';
  }
  function stockSheet(s) {
    const u = s.unit ? " " + s.unit : "";
    const quick = /^(kg|g|l|liter)$/i.test(s.unit || "") ? [1, 2, 5, 10] : [1, 6, 12, 24];
    const how = s.task_name ? "Jeder Eintrag „" + s.task_name + "“ verbraucht " + nf(s.per_use) + u + "." : s.per_day ? "Verbrauch ca. " + nf(s.per_day) + u + " pro Tag." : "";
    const left = stockLeft(s);
    openSheet("<h3>" + esc((s.icon || "📦") + " " + s.name) + '</h3><p class="muted">Stand: <b>' + esc(nf(Math.max(0, s.amount)) + u) + "</b>" + (left ? " · " + esc(left) : "") +
      (how ? "<br />" + esc(how) : "") + '</p><p class="lbl">Nachgekauft</p><div class="pills" id="st-quick">' +
      quick.map((q) => '<button type="button" class="pill" data-q="' + q + '">＋ ' + q + (q === 1 && /n$/.test(u) ? esc(u.replace(/n$/, "")) : esc(u)) + "</button>").join("") + "</div>" +
      '<form class="wl-add" id="st-add"><input type="text" inputmode="decimal" placeholder="Andere Menge, z. B. 3,5" /><button class="primary small" type="submit">＋</button></form>' +
      '<p class="lbl">Neu gezählt</p><form class="wl-add" id="st-set"><input type="text" inputmode="decimal" placeholder="Stand ist jetzt …" /><button class="ghost small" type="submit">Setzen</button></form>' +
      '<div class="form-buttons"><button type="button" class="ghost" id="st-edit">✎ Bearbeiten</button></div>', (root) => {
        const done = async (p, msg) => {
          try { const r = await p; closeSheet(); toast(msg + " · jetzt " + nf(Math.max(0, r.item.amount)) + u); refreshDay(); }
          catch (e) { toast(e.message); }
        };
        const add = (v) => done(api("/api/stock/" + s.id + "/add", { method: "POST", body: JSON.stringify({ delta: v }) }), "Nachgekauft ✓");
        root.querySelector("#st-quick").addEventListener("click", (e) => { const b = e.target.closest("[data-q]"); if (b) add(Number(b.dataset.q)); });
        root.querySelector("#st-add").addEventListener("submit", (e) => { e.preventDefault(); const v = e.target.querySelector("input").value.trim(); if (v) add(v); });
        root.querySelector("#st-set").addEventListener("submit", (e) => {
          e.preventDefault();
          const v = e.target.querySelector("input").value.trim();
          if (v) done(api("/api/stock/" + s.id, { method: "PATCH", body: JSON.stringify({ amount: v }) }), "Gespeichert ✓");
        });
        root.querySelector("#st-edit").addEventListener("click", () => stockForm(s));
      });
  }
  function stockForm(s) {
    const isNew = !s;
    let icon = s ? s.icon || "📦" : "🥫";
    const tasks = ((S.care && S.care.tasks) || []).filter((t) => t.active !== false);
    const taskOpts = tasks.map((t) => '<option value="' + esc(t.id) + '">' + esc((t.icon ? t.icon + " " : "") + t.name) + "</option>").join("");
    openSheet("<h3>" + (isNew ? "Neuer Vorrat" : "Vorrat bearbeiten") + "</h3>" +
      '<form class="form" id="sf"><label>Was?<input type="text" name="name" maxlength="40" required placeholder="z. B. Nassfutter, Trockenfutter, Streu" /></label>' +
      '<label>Symbol</label><div class="chips" id="sf-ico">' + STOCK_ICONS.map((a) => '<button type="button" class="chip" data-a="' + a + '">' + a + "</button>").join("") + "</div>" +
      '<div class="row"><label>Stand jetzt<input type="text" name="amount" inputmode="decimal" placeholder="z. B. 12" /></label>' +
      '<label>Einheit<input type="text" name="unit" maxlength="20" list="sf-units" placeholder="Dosen" /></label></div>' +
      '<datalist id="sf-units"><option value="Dosen"></option><option value="Beutel"></option><option value="Schalen"></option><option value="kg"></option><option value="Säcke"></option><option value="Packungen"></option></datalist>' +
      '<label>Verbrauch<select name="mode"><option value="task">bei jedem Eintrag einer Aufgabe</option><option value="day">geschätzt pro Tag</option></select></label>' +
      '<div class="row m-task"><label>Aufgabe<select name="task_id">' + taskOpts + '</select></label><label>pro Eintrag<input type="text" name="per_use" inputmode="decimal" placeholder="z. B. 0,5" /></label></div>' +
      '<label class="m-day">pro Tag<input type="text" name="per_day" inputmode="decimal" placeholder="z. B. 0,3" /></label>' +
      '<label>Warnen ab (Push „wird knapp“)<input type="text" name="low_at" inputmode="decimal" placeholder="z. B. 4" /></label>' +
      '<p class="hint">Beispiel: Nassfutter, 12 Dosen, pro „Futter“-Eintrag ½ Dose → die App rechnet aus, wie lange es noch reicht.</p>' +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="sf-del">Entfernen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Anlegen" : "Speichern") + "</button></div></form>", (root) => {
        const f = root.querySelector("#sf");
        const amount0 = s ? nf(Math.max(0, s.amount)) : "";
        f.name.value = s ? s.name : "";
        f.amount.value = amount0;
        f.unit.value = s ? s.unit || "" : "Dosen";
        f.mode.value = s ? (s.task_id ? "task" : "day") : "task";
        if (s && s.task_id) f.task_id.value = s.task_id;
        else { const feed = tasks.find((t) => /futter/i.test(t.name)); if (feed) f.task_id.value = feed.id; }
        f.per_use.value = s && s.per_use != null ? nf(s.per_use) : "1";
        f.per_day.value = s && s.per_day != null ? nf(s.per_day) : "";
        f.low_at.value = s && s.low_at != null ? nf(s.low_at) : "";
        const sync = () => {
          root.querySelector(".m-task").hidden = f.mode.value !== "task" || !tasks.length;
          root.querySelector(".m-day").hidden = f.mode.value !== "day";
          root.querySelectorAll("[data-a]").forEach((b) => b.classList.toggle("sel", b.dataset.a === icon));
        };
        if (!tasks.length) f.mode.value = "day";
        sync();
        f.mode.addEventListener("change", sync);
        f.unit.addEventListener("change", () => { if (isNew && /^(kg|g)$/i.test(f.unit.value.trim())) { f.mode.value = "day"; sync(); } });
        root.querySelector("#sf-ico").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) { icon = b.dataset.a; sync(); } });
        if (isNew) setTimeout(() => f.name.focus(), 150);
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          const task = f.mode.value === "task" && tasks.length;
          const body = { name: f.name.value.trim(), icon, unit: f.unit.value.trim(), task_id: task ? f.task_id.value : null,
            per_use: task ? f.per_use.value : null, per_day: task ? null : f.per_day.value, low_at: f.low_at.value };
          if (isNew || f.amount.value.trim() !== amount0) body.amount = f.amount.value.trim() || "0";
          try {
            await api(isNew ? "/api/stock" : "/api/stock/" + s.id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            closeSheet(); toast(isNew ? "Vorrat angelegt ✓" : "Gespeichert ✓"); refreshDay();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#sf-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm("„" + s.name + "“ entfernen?")) return;
          try { await api("/api/stock/" + s.id, { method: "DELETE" }); closeSheet(); toast("Entfernt"); refreshDay(); } catch (err) { toast(err.message); }
        });
      });
  }
  async function manageStock() {
    let items;
    try { items = (await api("/api/stock")).items; } catch (e) { toast(e.message); return; }
    if (!S.care) await loadDay().catch(() => {});
    openSheet("<h3>Vorrat</h3>" + (items.length ? '<div class="stock">' + items.map(stockRow).join("") + "</div>" : '<p class="muted">Noch nichts eingetragen.</p>') +
      '<div class="form-buttons"><button class="primary" id="stock-new">＋ Neuer Vorrat</button></div>', (root) => {
        root.querySelectorAll("[data-stock]").forEach((b) => b.addEventListener("click", () => stockForm(items.find((x) => x.id === b.dataset.stock))));
        root.querySelector("#stock-new").addEventListener("click", () => stockForm(null));
      });
  }

  // ---------- Fotos & Videos pro Katze ----------
  const mb = (b) => (b >= 1e9 ? nf(b / 1073741824) + " GB" : Math.max(1, Math.round(b / 1048576)) + " MB");
  const durText = (d) => (d ? Math.floor(d / 60) + ":" + String(Math.round(d % 60)).padStart(2, "0") : "");
  function mediaOf(id) { return S.cats.media.filter((m) => m.cat_id === id); }
  function mThumb(m) {
    const src = m.kind === "video" ? (m.poster_id ? photoUrl(m.poster_id) : "") : photoUrl(m.image_id);
    return '<button class="mthumb' + (m.kind === "video" ? " vid" : "") + '" data-media="' + esc(m.id) + '">' +
      (src ? '<img loading="lazy" alt="" src="' + esc(src) + '" />' : '<span class="noposter">🎬</span>') +
      (m.kind === "video" ? '<span class="play">▶' + (m.duration ? " " + durText(m.duration) : "") + "</span>" : "") + "</button>";
  }
  function mediaSectionHtml(c) {
    const media = mediaOf(c.id);
    const shown = S.cats.allMedia ? media : media.slice(0, 8);
    const up = S.cats.uploading && S.cats.uploading.cat === c.id ? '<div class="mthumb up"><span>' + esc(S.cats.uploading.short || "…") + "</span></div>" : "";
    return '<h3 class="sec">Fotos & Videos' + (media.length ? ' <span class="sec-sub">' + media.length + "</span>" : "") + '<button class="sec-btn" data-medianew>＋ Hinzufügen</button></h3>' +
      '<div class="mgrid">' + up + shown.map(mThumb).join("") + '<button class="mthumb add" data-medianew aria-label="Foto oder Video hinzufügen"><span>＋</span><small>Foto / Video</small></button></div>' +
      (media.length > shown.length ? '<button class="linkish more-media" data-mediaall>Alle ' + media.length + " anzeigen</button>" : "");
  }
  function mediaAddSheet(c) {
    const used = S.cats.mediaUsed || 0, cap = S.cats.mediaCap || 0;
    openSheet("<h3>Fotos & Videos von " + esc(c.name) + '</h3><div class="actions">' +
      '<label class="act-label">🖼️ Aus der Galerie (Fotos & Videos)<input type="file" accept="image/*,video/*" multiple hidden data-in /></label>' +
      '<label class="act-label">📷 Foto aufnehmen<input type="file" accept="image/*" capture="environment" hidden data-in /></label>' +
      '<label class="act-label">🎥 Video aufnehmen<input type="file" accept="video/*" capture="environment" hidden data-in /></label></div>' +
      '<p class="hint">Videos bis 200 MB – große Videos werden vorher automatisch verkleinert (dabei die App offen lassen).' +
      (cap ? " Speicher: " + mb(used) + " von " + mb(cap) + " belegt." : "") + "</p>", (root) => {
        root.querySelectorAll("[data-in]").forEach((inp) => inp.addEventListener("change", () => {
          const files = Array.from(inp.files || []);
          closeSheet();
          if (files.length) uploadMedia(c, files);
        }));
      });
  }
  function renderUpBar() {
    const u = S.cats.uploading;
    $("upbar").hidden = !u;
    if (u) $("upbar").textContent = "⬆️ " + u.text;
    if (S.tab === "cats" && S.cats.sel) renderCats();
  }
  async function uploadImageBlob(blob) {
    const res = await fetch("/api/images", { method: "POST", headers: { authorization: "Bearer " + S.token, "content-type": blob.type || "image/jpeg" }, body: blob });
    const d = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(d.error || "Upload fehlgeschlagen");
    return d.image_id;
  }
  async function putChunkRetry(path, part) {
    let last;
    for (let i = 0; i < 4; i++) {
      try {
        const res = await fetch(path, { method: "PUT", headers: { authorization: "Bearer " + S.token, "content-type": "application/octet-stream" }, body: part });
        if (res.ok) return;
        const d = await res.json().catch(() => ({}));
        last = new Error(d.error || "Upload fehlgeschlagen (" + res.status + ")");
        if (res.status >= 400 && res.status < 500) throw last;
      } catch (e) { last = e; if (e && /ungültig|unvollständig|nicht gefunden/.test(e.message)) throw e; }
      await new Promise((r) => setTimeout(r, 1500 * (i + 1)));
    }
    throw last || new Error("Upload fehlgeschlagen");
  }
  function videoMime(f) {
    const t = (f.type || "").toLowerCase();
    if (/^video\/(mp4|webm|quicktime|3gpp|x-matroska|x-m4v)$/.test(t)) return t;
    const n = (f.name || "").toLowerCase();
    if (n.endsWith(".webm")) return "video/webm";
    if (n.endsWith(".mov")) return "video/quicktime";
    if (n.endsWith(".3gp")) return "video/3gpp";
    if (n.endsWith(".mkv")) return "video/x-matroska";
    return "video/mp4";
  }
  // Dauer und Vorschaubild (Bild nach ~1 Sekunde) aus der Videodatei
  function videoMeta(file) {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const v = document.createElement("video");
      v.muted = true; v.playsInline = true; v.preload = "auto";
      let done = false;
      const finish = (r) => { if (done) return; done = true; clearTimeout(timer); URL.revokeObjectURL(url); resolve(r); };
      const timer = setTimeout(() => finish({ duration: Number.isFinite(v.duration) ? v.duration : null }), 10000);
      v.onerror = () => finish({});
      v.onloadedmetadata = () => { try { v.currentTime = Math.min(1, (Number.isFinite(v.duration) ? v.duration : 3) / 3); } catch { finish({}); } };
      v.onseeked = () => {
        try {
          if (!v.videoWidth) return finish({ duration: v.duration });
          const sc = Math.min(1, 480 / Math.max(v.videoWidth, v.videoHeight));
          const cv = document.createElement("canvas");
          cv.width = Math.round(v.videoWidth * sc); cv.height = Math.round(v.videoHeight * sc);
          cv.getContext("2d").drawImage(v, 0, 0, cv.width, cv.height);
          cv.toBlob((b) => finish({ duration: v.duration, poster: b }), "image/jpeg", 0.8);
        } catch { finish({ duration: v.duration }); }
      };
      v.src = url;
    });
  }
  // Großes Video verkleinern (720p, ~2,5 Mbit/s, WebM). Läuft in Echtzeit; klappt es nicht, wird das Original genommen.
  async function shrinkVideo(file, onProgress) {
    const type = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm"].find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!type || !HTMLCanvasElement.prototype.captureStream) return null;
    const url = URL.createObjectURL(file);
    const v = document.createElement("video");
    v.playsInline = true; v.preload = "auto"; v.src = url;
    let ac = null;
    try {
      await new Promise((res, rej) => { v.onloadedmetadata = res; v.onerror = () => rej(new Error("Video nicht lesbar")); });
      if (!v.videoWidth || !Number.isFinite(v.duration)) return null;
      const sc = Math.min(1, 720 / Math.min(v.videoWidth, v.videoHeight));
      const w = Math.round((v.videoWidth * sc) / 2) * 2, h = Math.round((v.videoHeight * sc) / 2) * 2;
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const ctx = cv.getContext("2d");
      const out = cv.captureStream(30);
      try {
        ac = new (window.AudioContext || window.webkitAudioContext)();
        const dest = ac.createMediaStreamDestination();
        ac.createMediaElementSource(v).connect(dest); // nur in die Aufnahme, nicht in die Lautsprecher
        dest.stream.getAudioTracks().forEach((t) => out.addTrack(t));
        ac.resume().catch(() => {});
      } catch {}
      const rec = new MediaRecorder(out, { mimeType: type, videoBitsPerSecond: 2500000, audioBitsPerSecond: 96000 });
      const parts = [];
      rec.ondataavailable = (e) => { if (e.data && e.data.size) parts.push(e.data); };
      const stopped = new Promise((res) => { rec.onstop = res; });
      let running = true;
      const draw = () => {
        if (!running) return;
        ctx.drawImage(v, 0, 0, w, h);
        onProgress(Math.min(1, v.currentTime / v.duration));
        if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(draw); else requestAnimationFrame(draw);
      };
      const ended = new Promise((res, rej) => { v.onended = res; v.onerror = () => rej(new Error("Abspielen fehlgeschlagen")); });
      rec.start(1000);
      await v.play();
      draw();
      await ended;
      running = false;
      rec.stop();
      await stopped;
      const blob = new Blob(parts, { type: "video/webm" });
      return blob.size ? new File([blob], "video.webm", { type: "video/webm" }) : null;
    } finally {
      URL.revokeObjectURL(url);
      if (ac) ac.close().catch(() => {});
    }
  }
  async function uploadPhoto(c, f, prog) {
    prog("Foto wird vorbereitet …", "…");
    const blob = await shrinkImage(f);
    prog("Foto wird hochgeladen …", "⬆️");
    const id = await uploadImageBlob(blob);
    await api("/api/cats/" + c.id + "/media", { method: "POST", body: JSON.stringify({ kind: "image", image_id: id, size: blob.size, mime: blob.type || "image/jpeg" }) });
  }
  async function uploadVideo(c, f, prog) {
    prog("Video wird geprüft …", "…");
    const meta = await videoMeta(f);
    let file = f;
    if (file.size > 60 * 1024 * 1024) {
      try {
        const small = await shrinkVideo(f, (p) => prog("Video wird verkleinert … " + Math.round(p * 100) + " %", Math.round(p * 100) + " %"));
        if (small && small.size < file.size) file = small;
      } catch (e) { console.log("Verkleinern:", e); }
    }
    if (file.size > 200 * 1024 * 1024) throw new Error("Video zu groß (max. 200 MB) – bitte kürzer aufnehmen");
    let poster = null;
    if (meta.poster) { try { poster = await uploadImageBlob(meta.poster); } catch {} }
    const r = await api("/api/cats/" + c.id + "/media", { method: "POST", body: JSON.stringify({ kind: "video", mime: videoMime(file), size: file.size, duration: meta.duration || null }) });
    const id = r.media.id, n = r.media.chunks, cs = r.chunk_size;
    for (let i = 0; i < n; i++) {
      const p = Math.round((i / n) * 100);
      prog("Video wird hochgeladen … " + p + " % (" + mb(file.size) + ")", p + " %");
      await putChunkRetry("/api/media/" + id + "/chunks/" + i, file.slice(i * cs, Math.min(file.size, (i + 1) * cs)));
    }
    await api("/api/media/" + id + "/done", { method: "POST", body: JSON.stringify({ poster_id: poster }) });
  }
  async function uploadMedia(c, files) {
    if (S.cats.uploading) { toast("Es läuft schon ein Upload …"); return; }
    let ok = 0;
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const pre = files.length > 1 ? i + 1 + "/" + files.length + " · " : "";
      const prog = (text, short) => { S.cats.uploading = { cat: c.id, text: pre + text, short }; renderUpBar(); };
      try {
        const isVideo = (f.type || "").startsWith("video/") || /\.(mp4|mov|webm|3gp|mkv|m4v)$/i.test(f.name || "");
        if (isVideo) await uploadVideo(c, f, prog); else await uploadPhoto(c, f, prog);
        ok++;
      } catch (e) { toast((files.length > 1 ? (f.name || "Datei") + ": " : "") + e.message, 6000); }
    }
    S.cats.uploading = null;
    await loadCats();
    renderUpBar();
    if (ok) toast(ok === 1 ? "Gespeichert ✓" : ok + " Dateien gespeichert ✓");
  }

  // Ansicht: Foto groß / Video abspielen, wischen, löschen, als Profilbild
  const MV = { list: [], i: 0, cat: null };
  function openMedia(c, id) {
    MV.cat = c; MV.list = mediaOf(c.id); MV.i = Math.max(0, MV.list.findIndex((m) => m.id === id));
    $("mviewer").hidden = false;
    drawMedia();
  }
  function drawMedia() {
    const m = MV.list[MV.i];
    if (!m) { closeMedia(); return; }
    const st = $("mv-stage");
    st.innerHTML = m.kind === "video"
      ? '<video controls autoplay playsinline preload="metadata"' + (m.poster_id ? ' poster="' + esc(photoUrl(m.poster_id)) + '"' : "") + ' src="/api/media/' + esc(m.id) + "/raw?t=" + encodeURIComponent(S.token) + '"></video>'
      : '<img alt="" src="' + esc(photoUrl(m.image_id)) + '" />';
    const d = new Date(m.created_at);
    $("mv-info").textContent = (MV.i + 1) + " / " + MV.list.length + " · " + d.toLocaleDateString("de-DE", { day: "numeric", month: "numeric", year: "numeric" });
    $("mv-cap").textContent = m.caption || "✎ Beschreibung";
    $("mv-cap").classList.toggle("muted", !m.caption);
    $("mv-star").hidden = m.kind !== "image";
    $("mv-prev").style.visibility = MV.i > 0 ? "visible" : "hidden";
    $("mv-next").style.visibility = MV.i < MV.list.length - 1 ? "visible" : "hidden";
  }
  function closeMedia() { $("mviewer").hidden = true; $("mv-stage").innerHTML = ""; }
  function stepMedia(n) { const j = MV.i + n; if (j >= 0 && j < MV.list.length) { MV.i = j; drawMedia(); } }
  $("mv-close").addEventListener("click", closeMedia);
  $("mv-prev").addEventListener("click", () => stepMedia(-1));
  $("mv-next").addEventListener("click", () => stepMedia(1));
  $("mv-star").addEventListener("click", async () => {
    const m = MV.list[MV.i];
    try { await api("/api/cats/" + m.cat_id, { method: "PATCH", body: JSON.stringify({ photo_id: m.image_id }) }); toast("Profilbild gesetzt ⭐"); loadCats(); if (S.care) refreshDay(); }
    catch (e) { toast(e.message); }
  });
  $("mv-del").addEventListener("click", async () => {
    const m = MV.list[MV.i];
    if (!confirm(m.kind === "video" ? "Video löschen?" : "Foto löschen?")) return;
    try {
      await api("/api/media/" + m.id, { method: "DELETE" });
      S.cats.media = S.cats.media.filter((x) => x.id !== m.id);
      MV.list.splice(MV.i, 1);
      if (MV.i >= MV.list.length) MV.i = MV.list.length - 1;
      toast("Gelöscht");
      if (MV.list.length) drawMedia(); else closeMedia();
      loadCats();
    } catch (e) { toast(e.message); }
  });
  $("mv-cap").addEventListener("click", async () => {
    const m = MV.list[MV.i];
    const v = prompt("Beschreibung:", m.caption || "");
    if (v == null) return;
    try { const r = await api("/api/media/" + m.id, { method: "PATCH", body: JSON.stringify({ caption: v }) }); Object.assign(m, r.media); drawMedia(); loadCats(); }
    catch (e) { toast(e.message); }
  });
  (function () {
    let x0 = null, y0 = null;
    const el = $("mv-stage");
    el.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; y0 = e.touches[0].clientY; }, { passive: true });
    el.addEventListener("touchend", (e) => {
      if (x0 == null) return;
      const dx = e.changedTouches[0].clientX - x0, dy = e.changedTouches[0].clientY - y0;
      if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) stepMedia(dx < 0 ? 1 : -1);
      else if (dy > 110 && Math.abs(dy) > Math.abs(dx) * 1.5) closeMedia();
      x0 = null;
    }, { passive: true });
  })();

  // ---------- Wochenplaner ----------
  const WD_NAMES = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
  const WL_KINDS = [["goal", "Wochenziele"], ["task", "Wichtige Aufgaben diese Woche"], ["call", "Anrufe & Mails"]];
  const fmtDM = (k) => Number(k.slice(8)) + "." + Number(k.slice(5, 7)) + ".";

  function tallyHtml(marks) {
    let html = '<span class="tally">';
    for (let g = 0; g < marks.length; g += 5) {
      const grp = marks.slice(g, g + 5);
      const five = grp.length === 5;
      const bars = (five ? grp.slice(0, 4) : grp).map(() => "<i></i>").join("");
      html += '<span class="tally-group' + (five ? " five" : "") + '">' + bars + "</span>";
    }
    return html + "</span>";
  }

  function wdEv(e) {
    const cat = e.cat_id && catById(e.cat_id);
    return '<button class="wd-ev" data-ev="' + esc(e.event_id) + '"><span class="dot" style="background:' + esc(e.for_user ? colorOf(e.for_user) : colorOf(e.created_by)) +
      '"></span><span class="tm">' + (e.all_day ? "" : esc(e.start_local.slice(11))) + "</span><span>" + esc(e.title) +
      (cat && !e.title.includes(cat.name) ? ' <small class="wd-cat">· ' + esc(cat.name) + "</small>" : "") + "</span></button>";
  }
  function renderWeek() {
    const st = S.cal.week, en = addDays(st, 6);
    const sameMonth = st.slice(5, 7) === en.slice(5, 7);
    $("cal-title").textContent = (sameMonth ? Number(st.slice(8)) + "." : fmtDM(st)) + "–" + fmtDM(en) + (st.slice(0, 4) !== todayKey().slice(0, 4) ? st.slice(0, 4) : "");
    const wk = S.cal.wk;
    if (!wk || wk.start !== st) { $("cal-week").innerHTML = '<div class="ev-empty" style="padding:20px">Lädt …</div>'; return; }
    const t = todayKey();
    let html = "";
    for (let i = 0; i < 7; i++) {
      const k = addDays(st, i);
      const evs = eventsOnDay(S.cal.wkEvents, k);
      html += '<div class="week-day' + (k === t ? " today" : "") + '" style="--c:var(--d' + i + ");--h:var(--d" + i + 'h)" data-day="' + k + '">' +
        '<div class="wd-head"><span class="wd-name">' + WD_NAMES[i] + '</span><span class="wd-date">' + fmtDM(k) + "</span>" +
        '<button class="wd-add" data-addev="' + k + '" aria-label="Termin am ' + fmtDM(k) + ' hinzufügen">＋</button></div>';
      if (evs.length) {
        html += '<div class="wd-events">' + evs.map(wdEv).join("") + "</div>";
      }
      html += '<div class="wd-rows">';
      for (const it of wk.items) {
        const marks = wk.marks.filter((m) => m.day === k && m.item_id === it.id);
        html += '<div class="tally-row"><button class="tally-tap" data-mark="' + esc(it.id) + '" data-day="' + k + '" aria-label="' + esc(it.name) + ': Strich hinzufügen">' +
          '<span class="tally-label">' + esc((it.icon ? it.icon + " " : "") + it.name) + ":</span>" + tallyHtml(marks) + "</button>" +
          (marks.length ? '<button class="tally-minus" data-unmark="' + esc(it.id) + '" data-day="' + k + '" aria-label="Strich entfernen">−</button>' : "") + "</div>";
      }
      html += "</div></div>";
    }
    html += '<div class="week-lists">';
    for (const [kind, label] of WL_KINDS) {
      const items = wk.notes.filter((n) => n.kind === kind);
      html += '<div class="wl"><h4>' + label + "</h4>" + items.map((n) =>
        '<label class="wl-item' + (n.done ? " done" : "") + '"><input type="checkbox" data-wl="' + esc(n.id) + '"' + (n.done ? " checked" : "") + " /><span>" + esc(n.text) +
        '</span><button class="x icon-btn" data-wldel="' + esc(n.id) + '" aria-label="Löschen">✕</button></label>').join("") +
        '<form class="wl-add" data-kind="' + kind + '"><input type="text" maxlength="300" placeholder="Hinzufügen …" /><button class="ghost small" type="submit">＋</button></form></div>';
    }
    html += '</div><button class="ghost small week-edit-rows" id="edit-rows">⚙️ Strichlisten = Pflege-Aufgaben bearbeiten</button>';
    // Angefangene Eingaben beim Neuzeichnen (z. B. durch den Abgleich) nicht verlieren
    const box = $("cal-week");
    const keep = {};
    let focusKind = null;
    box.querySelectorAll("form[data-kind] input").forEach((inp) => {
      const k = inp.closest("form").dataset.kind;
      if (inp.value) keep[k] = inp.value;
      if (document.activeElement === inp) focusKind = k;
    });
    const scroll = box.scrollTop;
    box.innerHTML = html;
    box.scrollTop = scroll;
    for (const [k, v] of Object.entries(keep)) { const inp = box.querySelector('form[data-kind="' + k + '"] input'); if (inp) inp.value = v; }
    if (focusKind) { const inp = box.querySelector('form[data-kind="' + focusKind + '"] input'); if (inp) inp.focus(); }
  }

  async function weekAction(fn) {
    try { await fn(); } catch (e) { toast(e.message); }
    try { S.cal.wk = await api("/api/week?start=" + S.cal.week); renderWeek(); } catch {}
  }

  $("cal-week").addEventListener("click", (e) => {
    const add = e.target.closest("[data-addev]");
    if (add) { S.cal.formDay = add.dataset.addev; eventForm(null); return; }
    const mk = e.target.closest("[data-mark]");
    if (mk) {
      const body = JSON.stringify({ item_id: mk.dataset.mark, day: mk.dataset.day });
      // sofort anzeigen, dann speichern
      S.cal.wk.marks.push({ id: "tmp", item_id: mk.dataset.mark, day: mk.dataset.day });
      renderWeek();
      if (navigator.vibrate) navigator.vibrate(15);
      weekAction(() => api("/api/tracker/marks", { method: "POST", body }));
      return;
    }
    const um = e.target.closest("[data-unmark]");
    if (um) { weekAction(() => api("/api/tracker/marks", { method: "DELETE", body: JSON.stringify({ item_id: um.dataset.unmark, day: um.dataset.day }) })); return; }
    const del = e.target.closest("[data-wldel]");
    if (del) { e.preventDefault(); weekAction(() => api("/api/week/items/" + del.dataset.wldel, { method: "DELETE" })); return; }
    if (e.target.closest("#edit-rows")) manageTasks();
  });
  $("cal-week").addEventListener("change", (e) => {
    const cb = e.target.closest("[data-wl]");
    if (cb) weekAction(() => api("/api/week/items/" + cb.dataset.wl, { method: "PATCH", body: JSON.stringify({ done: cb.checked }) }));
  });
  $("cal-week").addEventListener("submit", (e) => {
    const f = e.target.closest("form[data-kind]");
    if (!f) return;
    e.preventDefault();
    const inp = f.querySelector("input");
    const text = inp.value.trim();
    if (!text) return;
    inp.value = "";
    weekAction(() => api("/api/week/items", { method: "POST", body: JSON.stringify({ week: S.cal.week, kind: f.dataset.kind, text }) }));
  });

  // ---------- Blatt ----------
  function openSheet(html, init) {
    const sh = $("sheet");
    sh.innerHTML = '<div class="grip"></div>' + html;
    sh.hidden = false; $("sheet-backdrop").hidden = false;
    if (init) init(sh);
  }
  function closeSheet() { $("sheet").hidden = true; $("sheet-backdrop").hidden = true; $("sheet").innerHTML = ""; }
  $("sheet-backdrop").addEventListener("click", closeSheet);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeSheet(); $("viewer").hidden = true; closeMedia(); } });

  // ---------- Profil ----------
  const AVATARS = ["🐱", "😺", "😸", "🐈", "🐈‍⬛", "🦁", "🐯", "🦊", "🐰", "🐻", "🐼", "🐨", "🦄", "🐶", "🦋", "🌸", "🌿", "🍀", "⭐", "🌙", "🍓", "🧁", "🎀", "🐾"];
  const COLORS = ["#7c5cbf", "#e0679a", "#3fa56f", "#e8913a", "#3d8bd9", "#d0443e", "#2fa8a0", "#a0703b"];
  function renderProfile() {
    if (!S.me) return;
    $("me-avatar").textContent = S.me.avatar || "🐱";
    $("me-avatar").style.borderColor = S.me.color || "transparent";
    $("me-name").textContent = S.me.name;
  }
  $("edit-profile").addEventListener("click", () => editProfile(false));
  function editProfile(first) {
    let av = S.me.avatar || "🐱", col = S.me.color || COLORS[0];
    openSheet(
      "<h3>" + (first ? "Willkommen bei Catnip! 🐾" : "Profil") + "</h3>" +
      (first ? '<p class="muted">Wie sollen wir dich nennen? Das sieht die andere Person.</p>' : "") +
      '<form class="form" id="pf"><label>Name<input type="text" name="name" maxlength="40" required /></label>' +
      '<label>Bild</label><div class="chips" id="pf-av">' + AVATARS.map((a) => '<button type="button" class="chip" data-a="' + a + '">' + a + "</button>").join("") + "</div>" +
      '<label>Farbe</label><div class="chips" id="pf-col">' + COLORS.map((c) => '<button type="button" class="chip color" data-c="' + c + '" style="background:' + c + '"></button>').join("") + "</div>" +
      '<div class="form-buttons"><button type="submit" class="primary">Speichern</button></div></form>',
      (root) => {
        const f = root.querySelector("#pf");
        f.name.value = S.me.name || "";
        const mark = () => {
          root.querySelectorAll("[data-a]").forEach((b) => b.classList.toggle("sel", b.dataset.a === av));
          root.querySelectorAll("[data-c]").forEach((b) => b.classList.toggle("sel", b.dataset.c === col));
        };
        mark();
        root.querySelector("#pf-av").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) { av = b.dataset.a; mark(); } });
        root.querySelector("#pf-col").addEventListener("click", (e) => { const b = e.target.closest("[data-c]"); if (b) { col = b.dataset.c; mark(); } });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          try {
            const d = await api("/api/me", { method: "PATCH", body: JSON.stringify({ name: f.name.value.trim(), avatar: av, color: col }) });
            S.me = d.me; S.users[d.me.id] = Object.assign(S.users[d.me.id] || {}, d.me);
            renderProfile(); renderMessages(false); closeSheet(); toast("Gespeichert ✓");
          } catch (err) { toast(err.message); }
        });
      }
    );
  }

  // ---------- Push ----------
  async function setupPush() {
    if (NATIVE) return setupNativePush(false);
    if (S.push.webpush && "Notification" in window && Notification.permission === "granted") return subscribeWebPush(false);
  }

  let nativeListeners = false;
  async function setupNativePush(interactive) {
    const PN = Plugins.PushNotifications;
    if (!PN) { if (interactive) toast("Push-Plugin fehlt in dieser App-Version"); return false; }
    const info = await nativeInfo();
    if (info && info.firebase === false) {
      if (interactive) toast("Benachrichtigungen sind in dieser App-Version noch nicht eingerichtet. Ein Update folgt.");
      return false;
    }
    let perm = await PN.checkPermissions();
    if (perm.receive !== "granted") {
      if (!interactive && perm.receive === "denied") return false;
      perm = await PN.requestPermissions();
    }
    if (perm.receive !== "granted") { if (interactive) toast("Benachrichtigungen wurden nicht erlaubt (Android-Einstellungen → Apps → Catnip)."); return false; }
    try {
      await PN.createChannel({ id: "messages", name: "Nachrichten", description: "Neue Nachrichten", importance: 5, visibility: 1, vibration: true });
      await PN.createChannel({ id: "events", name: "Termine", description: "Termine und Erinnerungen", importance: 4, visibility: 1, vibration: true });
      // "miau" (mit eigenem Ton) legt die App selbst an – hier nicht, sonst fehlt der Ton dauerhaft
      await PN.createChannel({ id: "care", name: "Pflege-Ampel", description: "Futter/Katzenklo wird gelb, rot oder schwarz", importance: 4, visibility: 1, vibration: true });
    } catch {}
    if (!nativeListeners) {
      nativeListeners = true;
      PN.addListener("registration", async (t) => {
        localStorage.setItem("catnip_fcm", t.value);
        try {
          const r = await api("/api/push/fcm-token", { method: "POST", body: JSON.stringify({ token: t.value, platform: "android", status: S.statusOn }) });
          refreshPushState();
          statusSync(r.status);
        } catch {}
      });
      PN.addListener("registrationError", (e) => { if (interactive) toast("Push-Anmeldung fehlgeschlagen: " + (e && e.error)); });
      PN.addListener("pushNotificationReceived", (n) => {
        const d = (n && n.data) || {};
        if (d.type === "miau") playMiau();
        syncNow(false).catch(() => {});
        if (S.tab === "cal") loadCalendar();
      });
      PN.addListener("pushNotificationActionPerformed", (a) => {
        const d = (a && a.notification && a.notification.data) || {};
        if (d.type === "event" && d.day) openDay(d.day);
        else if (d.type === "message" || d.type === "test") showTab("chat");
        else { S.cal.mode = "day"; S.cal.day = todayKey(); showTab("cal"); }
        syncNow(false).catch(() => {});
      });
    }
    await PN.register();
    return true;
  }

  function b64uToBytes(s) {
    s = s.replace(/-/g, "+").replace(/_/g, "/");
    while (s.length % 4) s += "=";
    return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  }
  async function subscribeWebPush(interactive) {
    if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
      if (interactive) toast(/iPhone|iPad/.test(navigator.userAgent) ? "Auf dem iPhone: erst „Zum Home-Bildschirm“ hinzufügen und Catnip von dort öffnen." : "Dieser Browser kann keine Benachrichtigungen.");
      return false;
    }
    if (!S.push.vapid) { if (interactive) toast("Browser-Benachrichtigungen sind auf dem Server noch nicht eingerichtet."); return false; }
    const perm = Notification.permission === "granted" ? "granted" : await Notification.requestPermission();
    if (perm !== "granted") { if (interactive) toast("Benachrichtigungen wurden nicht erlaubt."); return false; }
    const reg = await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToBytes(S.push.vapid) });
    await api("/api/push/webpush", { method: "POST", body: JSON.stringify({ subscription: sub.toJSON() }) });
    return true;
  }

  async function refreshPushState() {
    try {
      const st = await api("/api/push/status");
      const n = NATIVE ? st.my_android_devices : st.my_browser_devices;
      let txt;
      if (NATIVE && !st.fcm) txt = "Der Server ist für Android-Benachrichtigungen noch nicht eingerichtet.";
      else if (!NATIVE && !st.webpush) txt = "Browser-Benachrichtigungen sind noch nicht eingerichtet.";
      else if (n > 0) txt = "✅ Aktiv – du bekommst Benachrichtigungen auf " + (n === 1 ? "einem Gerät" : n + " Geräten") + ".";
      else txt = "Noch nicht aktiv. Tippe auf „Aktivieren“.";
      $("push-state").textContent = txt;
      $("push-enable").textContent = n > 0 ? "Erneut verbinden" : "Aktivieren";
    } catch { $("push-state").textContent = "Status nicht abrufbar."; }
  }
  $("push-enable").addEventListener("click", async () => {
    try {
      const ok = NATIVE ? await setupNativePush(true) : await subscribeWebPush(true);
      if (ok) { toast("Benachrichtigungen aktiviert ✓"); setTimeout(refreshPushState, 1500); }
    } catch (e) { toast("Fehler: " + e.message); }
  });
  $("push-test").addEventListener("click", async () => {
    try {
      const r = await api("/api/push/test", { method: "POST" });
      toast(r.ok ? "Test gesendet – gleich sollte eine Benachrichtigung kommen." : "Kein Gerät erreicht. Erst „Aktivieren“ tippen.");
    } catch (e) { toast(e.message); }
  });
  // Nachrichten vom Service Worker (Web-Push angekommen / angetippt)
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.addEventListener("message", (e) => {
      const d = e.data || {};
      if (d.type === "push") { syncNow(false).catch(() => {}); if (d.data && d.data.type === "miau") playMiau(); }
      if (d.type === "open") { if (d.tab === "cal" && d.day) openDay(d.day); else showTab(d.tab || "chat"); }
    });
  }

  // ---------- App-Update (Android) ----------
  async function nativeInfo() {
    if (!NATIVE || !Plugins.CatnipNative) return null;
    if (!S.nativeInfo) { try { S.nativeInfo = await Plugins.CatnipNative.info(); } catch { S.nativeInfo = null; } }
    return S.nativeInfo;
  }
  async function checkUpdate(manual) {
    try { S.apk = await (await fetch("/api/app-update", { cache: "no-store" })).json(); } catch { S.apk = null; }
    const info = await nativeInfo();
    const have = info ? Number(info.versionCode) || 0 : 0;
    const avail = !!(NATIVE && info && S.apk && S.apk.build > have);
    $("update-banner").hidden = !avail;
    renderVersion();
    if (manual) toast(avail ? "Update verfügbar ✨" : NATIVE ? "Du hast die neueste Version." : "Im Browser ist Catnip immer aktuell.");
  }
  function renderVersion() {
    const info = S.nativeInfo;
    let t = NATIVE ? "Android-App, Version " + (info ? info.versionName : "?") : "Im Browser – immer aktuell.";
    if (NATIVE && S.apk && S.apk.build) t += " · neueste: 1." + S.apk.build;
    $("version-state").textContent = t;
    $("check-update").hidden = !NATIVE;
  }
  $("check-update").addEventListener("click", () => checkUpdate(true));
  $("update-btn").addEventListener("click", async () => {
    const P = Plugins.CatnipNative;
    if (!P) return;
    const b = $("update-btn");
    b.disabled = true; b.textContent = "Lädt …";
    try {
      await P.installUpdate({ url: location.origin + "/api/app-update/apk", token: S.token });
      b.textContent = "Installieren …";
    } catch (e) {
      const msg = (e && e.message) || String(e);
      toast(e && e.code === "permission" ? "Bitte in den Einstellungen „Apps installieren“ für Catnip erlauben, dann nochmal tippen." : msg, 6000);
      b.textContent = "Jetzt aktualisieren";
    } finally { b.disabled = false; }
  });
  document.addEventListener("resume", () => { if (S.token) { syncNow(false).catch(() => {}); schedule(); } });

  // ---------- Los ----------
  if (S.token) {
    start().catch((e) => {
      if (/Nicht angemeldet|unauthorized/i.test(e.message)) logout(true);
      else { $("login").hidden = true; $("app").hidden = false; toast("Offline? " + e.message, 5000); setTimeout(() => location.reload(), 8000); }
    });
  } else {
    $("login").hidden = false;
  }
})();
