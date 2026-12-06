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
    if (!["chat", "cal", "more"].includes(tab)) tab = "cal";
    S.tab = tab;
    localStorage.setItem("catnip_tab", tab);
    $("view-chat").hidden = tab !== "chat";
    $("view-cal").hidden = tab !== "cal";
    $("view-more").hidden = tab !== "more";
    document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
    if (tab === "chat") { scrollToBottom(); markRead(); }
    if (tab === "cal") loadCalendar();
    if (tab === "more") { refreshPushState(); renderVersion(); renderStatusCard(); loadWho(); }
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
      const dots = evs.slice(0, 4).map((e) => '<span class="dot" style="background:' + esc(e.for_user ? colorOf(e.for_user) : colorOf(e.created_by)) + '"></span>').join("");
      html += '<button class="cal-day' + (out ? " out" : "") + (k === t ? " today" : "") + (k === S.cal.sel ? " sel" : "") + '" data-day="' + k + '">' +
        '<span class="num">' + Number(k.slice(8)) + '</span><span class="dots">' + dots + "</span></button>";
    }
    $("cal-grid").innerHTML = html;
    const sel = S.cal.sel;
    $("day-title").textContent = dayLabel(sel);
    const evs = eventsOnDay(S.cal.events, sel);
    $("day-list").innerHTML = evs.length ? evs.map(evHtml).join("") : '<div class="ev-empty">Keine Termine. Tippe auf ＋, um einen anzulegen.</div>';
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
    const extras = [forWho];
    if (e.recurrence) extras.push("🔁 " + REC_LABEL[e.recurrence]);
    if (e.remind_minutes != null) extras.push("⏰ " + (REMIND_LABEL[e.remind_minutes] || e.remind_minutes + " Min"));
    return '<button class="ev" data-ev="' + esc(e.event_id) + '" data-occ="' + esc(e.id) + '"><span class="bar" style="background:' + esc(color) + '"></span><span>' +
      '<div class="when">' + esc((showDay ? dayLabel(e.day) + " · " : "") + whenText(e)) + '</div><div class="t">' + esc(e.title) + "</div>" +
      '<div class="who">' + esc(extras.join(" · ")) + "</div></span></button>";
  }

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
    const b = e.target.closest(".ev[data-ev]");
    if (!b) return;
    const ev = findEvent(b.dataset.ev);
    if (ev) eventForm(ev);
  });
  $("add-event").addEventListener("click", () => eventForm(null));

  function eventForm(ev) {
    const isNew = !ev;
    const day = S.cal.formDay || (S.cal.mode === "month" ? S.cal.sel : S.cal.mode === "day" ? S.cal.day : todayKey());
    S.cal.formDay = null;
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
      '<label>Für<select name="for_user">' + forOpts + "</select></label>" +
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
          };
          try {
            await api(isNew ? "/api/events" : "/api/events/" + ev.event_id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            closeSheet();
            toast(isNew ? "Termin angelegt ✓" : "Gespeichert ✓");
            if (S.cal.mode === "month") { S.cal.sel = body.start.slice(0, 10); S.cal.y = Number(S.cal.sel.slice(0, 4)); S.cal.m = Number(S.cal.sel.slice(5, 7)); }
            if (S.cal.mode === "week") S.cal.week = mondayOf(body.start.slice(0, 10));
            if (S.cal.mode === "day" && isNew && body.start.slice(0, 10) < S.cal.day) S.cal.day = body.start.slice(0, 10);
            loadCalendar();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#ev-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm(ev.recurrence ? "Termin mit allen Wiederholungen löschen?" : "Termin löschen?")) return;
          try { await api("/api/events/" + ev.event_id, { method: "DELETE" }); closeSheet(); toast("Gelöscht"); loadCalendar(); }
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
        rest.map((x) => '<button class="linkish" data-manual="' + esc(x.id) + '">' + esc((x.icon ? x.icon + " " : "") + x.name) + "</button>").join(" · ") + "</div>";
    }
    html += '<h3 class="sec">Termine</h3>' + (S.cal.dayEvents.length ? S.cal.dayEvents.map((e) => evHtml(e)).join("") : '<div class="ev-empty">Keine Termine.</div>');
    html += '<h3 class="sec">Demnächst</h3>' + (S.cal.upcoming.length ? S.cal.upcoming.map((e) => evHtml(e, true)).join("") : '<div class="ev-empty">Nichts geplant.</div>');
    html += '<div class="btn-row center-row"><button class="ghost small" data-newev>💉 Termin eintragen</button><button class="ghost small" data-managetasks>⚙️ Aufgaben</button></div>';
    const scroll = box.scrollTop;
    box.innerHTML = html;
    box.scrollTop = scroll;
  }

  function catChip(c) {
    return '<button class="cat-chip" data-cat="' + esc(c.id) + '"><span class="cat-emo">' + esc(c.emoji || "🐈") + '</span><span class="cat-txt"><b>' + esc(c.name) +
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
    const label = litter ? "Gereinigt" : "Erledigt";
    let h = '<div class="care-card' + (lv != null ? " " + LV_CLASS[lv] : "") + (litter ? " litter" : "") + '" data-task="' + esc(x.id) + '">' +
      '<div class="cc-head"><button class="cc-name" data-manual="' + esc(x.id) + '" aria-label="' + esc(x.name) + ': Eintrag mit Uhrzeit/Notiz"><span class="cc-ico">' + esc(x.icon || "✅") +
      '</span><span class="cc-txt"><b>' + esc(x.name) + "</b><small>" + sub + "</small></span></button>" +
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
    const u = user(l.user_id);
    const cats = (S.care.cats || []).map((c) => {
      const on = l.cats.includes(c.id);
      return '<button class="cat-tog' + (on ? " on" : "") + '" data-logcat="' + esc(l.id) + '" data-catid="' + esc(c.id) + '">' + (on ? "✓ " : "+") + esc(c.name) + "</button>";
    }).join("");
    return '<div class="log"><button class="log-main" data-log="' + esc(l.id) + '"><span class="log-time">' + esc(l.at_local.slice(11)) + "</span>" +
      '<span class="log-who" style="color:' + esc(u.color || "inherit") + '">' + esc((u.avatar ? u.avatar + " " : "") + u.name) + "</span>" +
      (l.note ? '<span class="log-note">📝 ' + esc(l.note) + "</span>" : "") + "</button>" + cats + "</div>";
  }

  function findTask(id) { return ((S.care && S.care.tasks) || []).find((x) => x.id === id); }
  let lastDo = { id: null, t: 0 };
  async function doTask(id) {
    const x = findTask(id);
    if (!x) return;
    // Doppeltipp-Schutz
    if (lastDo.id === id && Date.now() - lastDo.t < 8000) { toast("Schon eingetragen ✓ – zum Ändern auf den Eintrag tippen"); return; }
    lastDo = { id, t: Date.now() };
    if (navigator.vibrate) navigator.vibrate(20);
    const iso = new Date().toISOString();
    S.care.logs.push({ id: "tmp" + Date.now(), task_id: id, at: iso, at_local: todayKey() + "T" + nowHM(), day: todayKey(), user_id: S.me.id, note: null, cats: [] });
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
    let sel = isNew ? [] : log.cats.slice();
    const cats = S.care.cats || [];
    openSheet("<h3>" + esc((x.icon ? x.icon + " " : "") + x.name) + (isNew ? " – Eintrag" : " – bearbeiten") + "</h3>" +
      '<form class="form" id="log-form"><div class="row"><label>Datum<input type="date" name="date" required /></label><label>Uhrzeit<input type="time" name="time" required /></label></div>' +
      (cats.length ? '<label>Katzen</label><div class="chips" id="lf-cats">' + cats.map((c) => '<button type="button" class="chip wide" data-c="' + esc(c.id) + '">' + esc((c.emoji || "🐈") + " " + c.name) + "</button>").join("") + "</div>" : "") +
      '<label>Notiz<textarea name="note" maxlength="500" placeholder="z. B. halbe Portion, Tablette gegeben …"></textarea></label>' +
      (isNew ? "" : '<p class="hint">Eingetragen von ' + esc(user(log.user_id).name) +
        (log.updated_by && log.updated_by !== log.user_id ? " · zuletzt geändert von " + esc(user(log.updated_by).name) : "") + "</p>") +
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

  function catSheet(cat) {
    const isNew = !cat;
    let emo = cat ? cat.emoji || "🐈" : "🐈";
    const setStatus = async (text) => {
      try {
        await api("/api/cats/" + cat.id, { method: "PATCH", body: JSON.stringify({ status_text: text }) });
        closeSheet();
        toast(text ? cat.name + ": " + text : "Status entfernt");
        refreshDay();
      } catch (err) { toast(err.message); }
    };
    let top = "";
    if (!isNew) {
      top = '<p class="muted">Was ist gerade los? Ein Tipp genügt.</p><div class="pills">' +
        CAT_STATUS.map((s) => '<button type="button" class="pill' + (cat.status_text === s ? " sel" : "") + '" data-st="' + esc(s) + '">' + esc(s) + "</button>").join("") + "</div>" +
        '<form class="wl-add" id="cat-st"><input type="text" maxlength="60" placeholder="Eigener Status …" /><button class="primary small" type="submit">OK</button></form>' +
        (cat.status_text ? '<p class="hint">Gesetzt von ' + esc(user(cat.status_by).name) + ", " + esc(CC().clock(Date.parse(cat.status_at), Date.now())) +
          ' · <button type="button" class="linkish" data-stclear>Status entfernen</button></p>' : "") + '<hr class="sep" />';
    }
    openSheet("<h3>" + (isNew ? "Neue Katze" : esc((cat.emoji || "🐈") + " " + cat.name)) + "</h3>" + top +
      '<form class="form" id="cat-form"><label>Name<input type="text" name="name" maxlength="30" required placeholder="z. B. Feline" /></label>' +
      '<label>Bild</label><div class="chips" id="cat-emo">' + CAT_EMOJI.map((a) => '<button type="button" class="chip" data-a="' + a + '">' + a + "</button>").join("") + "</div>" +
      '<div class="form-buttons">' + (isNew ? "" : '<button type="button" class="danger" id="cat-del">Entfernen</button>') +
      '<button type="submit" class="primary">' + (isNew ? "Anlegen" : "Speichern") + "</button></div></form>",
      (root) => {
        const f = root.querySelector("#cat-form");
        f.name.value = cat ? cat.name : "";
        const mark = () => root.querySelectorAll("[data-a]").forEach((b) => b.classList.toggle("sel", b.dataset.a === emo));
        mark();
        root.querySelector("#cat-emo").addEventListener("click", (e) => { const b = e.target.closest("[data-a]"); if (b) { emo = b.dataset.a; mark(); } });
        root.querySelectorAll("[data-st]").forEach((b) => b.addEventListener("click", () => setStatus(b.dataset.st)));
        const clr = root.querySelector("[data-stclear]");
        if (clr) clr.addEventListener("click", () => setStatus(""));
        const own = root.querySelector("#cat-st");
        if (own) own.addEventListener("submit", (e) => { e.preventDefault(); const v = own.querySelector("input").value.trim(); if (v) setStatus(v); });
        f.addEventListener("submit", async (e) => {
          e.preventDefault();
          try {
            await api(isNew ? "/api/cats" : "/api/cats/" + cat.id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify({ name: f.name.value.trim(), emoji: emo }) });
            closeSheet(); toast("Gespeichert ✓"); refreshDay();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#cat-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm(cat.name + " aus der Liste entfernen?")) return;
          try { await api("/api/cats/" + cat.id, { method: "DELETE" }); closeSheet(); toast("Entfernt"); refreshDay(); } catch (err) { toast(err.message); }
        });
      });
  }

  async function manageCats() {
    if (!S.care) await loadDay().catch(() => {});
    const cats = (S.care && S.care.cats) || [];
    openSheet("<h3>Katzen</h3><div class=\"actions\">" + cats.map((c) => '<button data-c="' + esc(c.id) + '">' + esc((c.emoji || "🐈") + " " + c.name) +
      (c.status_text ? ' <small class="muted">· ' + esc(c.status_text) + "</small>" : "") + "</button>").join("") + "</div>" +
      '<div class="form-buttons"><button class="primary" id="cat-new">＋ Katze hinzufügen</button></div>', (root) => {
        root.querySelectorAll("[data-c]").forEach((b) => b.addEventListener("click", () => catSheet(cats.find((c) => c.id === b.dataset.c))));
        root.querySelector("#cat-new").addEventListener("click", () => catSheet(null));
      });
  }

  function ruleText(x) {
    const C = CC();
    let r = x.recurrence === "every_n_days" ? "Alle " + (x.interval_n || 1) + " Tage" : C.RULES[x.recurrence] || "Täglich";
    if ((x.recurrence === "weekly" || x.recurrence === "biweekly") && x.weekdays) r += " (" + String(x.weekdays).split(",").map((n) => WD_SHORT[n - 1]).join(", ") + ")";
    if (Number(x.times_per_day)) r += " · " + x.times_per_day + "× am Tag";
    if (C.timed(x)) r += " · Ampel " + [x.warn_h, x.alarm_h, x.critical_h].map((v) => (v == null ? "–" : v)).join(" / ") + " Std.";
    if (x.quiet_start) r += " · Ruhe " + x.quiet_start + "–" + x.quiet_end;
    return r;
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

  function taskForm(x) {
    const isNew = !x;
    let icon = x ? x.icon || "✅" : "✅";
    let wds = x && x.weekdays ? String(x.weekdays).split(",").map(Number) : [];
    const recOpts = Object.entries(CC().RULES).map(([k, l]) => '<option value="' + k + '">' + l + "</option>").join("");
    openSheet("<h3>" + (isNew ? "Neue Aufgabe" : "Aufgabe bearbeiten") + "</h3>" +
      '<form class="form" id="tf">' +
      '<label>Name<input type="text" name="name" maxlength="40" required placeholder="z. B. Wasser wechseln" /></label>' +
      '<label>Symbol</label><div class="chips" id="tf-ico">' + TASK_ICONS.map((a) => '<button type="button" class="chip" data-a="' + a + '">' + a + "</button>").join("") + "</div>" +
      '<div class="row"><label>Art<select name="kind"><option value="task">Aufgabe</option><option value="litter">Katzenklo (Zustand)</option></select></label>' +
      '<label>Wie oft am Tag<input type="number" name="times" min="0" max="24" inputmode="numeric" /></label></div>' +
      '<div class="row"><label>Regel<select name="rec">' + recOpts + "</select></label>" +
      '<label class="n-only">Alle … Tage<input type="number" name="n" min="1" max="365" inputmode="numeric" /></label></div>' +
      '<div class="wd-only"><label>Wochentage</label><div class="chips" id="tf-wd">' + WD_SHORT.map((w, i) => '<button type="button" class="chip wd" data-wd="' + (i + 1) + '">' + w + "</button>").join("") + "</div></div>" +
      "<label>Ab<input type=\"date\" name=\"start\" /></label>" +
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
        f.start.value = x ? x.start_date || todayKey() : todayKey();
        f.warn.value = x ? v(x.warn_h) : "";
        f.alarm.value = x ? v(x.alarm_h) : "";
        f.crit.value = x ? v(x.critical_h) : "";
        f.qs.value = x ? x.quiet_start || "" : "";
        f.qe.value = x ? x.quiet_end || "" : "";
        const sync = () => {
          root.querySelector(".n-only").style.visibility = f.rec.value === "every_n_days" ? "visible" : "hidden";
          root.querySelector(".wd-only").hidden = !(f.rec.value === "weekly" || f.rec.value === "biweekly");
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
            recurrence: f.rec.value, interval_n: Number(f.n.value) || 1, weekdays: wds.sort().join(","), start_date: f.start.value || todayKey(),
            warn_h: f.warn.value, alarm_h: f.alarm.value, critical_h: f.crit.value, quiet_start: f.qs.value, quiet_end: f.qe.value,
          };
          try {
            await api(isNew ? "/api/care/tasks" : "/api/care/tasks/" + x.id, { method: isNew ? "POST" : "PATCH", body: JSON.stringify(body) });
            toast(isNew ? "Aufgabe angelegt ✓" : "Gespeichert ✓");
            manageTasks();
            refreshDay();
          } catch (err) { toast(err.message); }
        });
        const del = root.querySelector("#tf-del");
        if (del) del.addEventListener("click", async () => {
          if (!confirm("„" + x.name + "“ löschen? Alte Einträge bleiben gespeichert.")) return;
          try { await api("/api/care/tasks/" + x.id, { method: "DELETE" }); toast("Gelöscht"); manageTasks(); refreshDay(); } catch (err) { toast(err.message); }
        });
      });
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
    if ((b = g("[data-manual]"))) return logForm(b.dataset.manual, null);
    if ((b = g("[data-cat]"))) return catSheet(S.care.cats.find((c) => c.id === b.dataset.cat));
    if (g("[data-catadd]")) return catSheet(null);
    if (g("[data-newev]")) { S.cal.formDay = S.cal.day; return eventForm(null); }
    if (g("[data-managetasks]")) return manageTasks();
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

  // ---------- Wer hat's gemacht? (Übersicht + Verlauf) ----------
  let whoDays = 7;
  async function loadWho() {
    $("who-7").classList.toggle("active", whoDays === 7);
    $("who-30").classList.toggle("active", whoDays === 30);
    try {
      const [st, tk] = await Promise.all([api("/api/care/stats?days=" + whoDays), api("/api/care/tasks")]);
      const users = Object.values(S.users);
      let html = "";
      for (const t of tk.tasks) {
        const rows = st.rows.filter((r) => r.task_id === t.id);
        const total = rows.reduce((a, r) => a + r.n, 0);
        if (!total) continue;
        const parts = users.map((u) => ({ u, n: (rows.find((r) => r.user_id === u.id) || { n: 0 }).n }));
        html += '<div class="who-row"><div class="who-head"><span>' + esc((t.icon ? t.icon + " " : "") + t.name) + "</span><span>" +
          parts.map((p) => '<b style="color:' + esc(p.u.color || "inherit") + '">' + esc((p.u.avatar ? p.u.avatar + " " : "") + p.u.name) + " " + p.n + "</b>").join(" · ") + "</span></div>" +
          '<div class="who-bar">' + parts.filter((p) => p.n).map((p) => '<i style="flex:' + p.n + ";background:" + esc(p.u.color || "#7c5cbf") + '"></i>').join("") + "</div></div>";
      }
      $("who-stats").innerHTML = html || "Noch keine Einträge in diesem Zeitraum.";
    } catch (e) { $("who-stats").textContent = "Nicht abrufbar: " + e.message; }
  }
  $("who-7").addEventListener("click", () => { whoDays = 7; loadWho(); });
  $("who-30").addEventListener("click", () => { whoDays = 30; loadWho(); });

  const fmtAudit = new Intl.DateTimeFormat("de-DE", { timeZone: "UTC", weekday: "short", day: "numeric", month: "numeric" });
  function auditText(a) {
    const d = a.detail || {};
    const task = esc((a.task_icon ? a.task_icon + " " : "") + (a.task_name || (d.name && typeof d.name === "string" ? d.name : "Aufgabe")));
    const catNames = (ids) => String(ids || "").split(",").filter(Boolean).map((id) => { const c = ((S.care && S.care.cats) || []).find((x) => x.id === id); return c ? c.name : "Katze"; }).join(", ");
    const tm = (v) => (v ? String(v).slice(11, 16) : "");
    const other = (id) => (id && id !== a.user_id ? " von " + esc(user(id).name) : "");
    switch (a.action) {
      case "log_add": return task + " eingetragen" + (d.at && d.at.slice(0, 10) !== a.at_local.slice(0, 10) ? " für " + esc(fmtAudit.format(keyToUtcDate(d.at.slice(0, 10)))) + " " + tm(d.at) : d.at && d.at !== a.at_local ? " (" + tm(d.at) + ")" : "") + (d.cats ? " · +" + esc(catNames(d.cats)) : "");
      case "log_edit": {
        const c = d.changed || {}, out = [];
        if (c.at) out.push("Uhrzeit " + tm(c.at[0]) + " → " + tm(c.at[1]));
        if (c.note) out.push("Notiz " + (c.note[1] ? "„" + esc(c.note[1]) + "“" : "entfernt"));
        if (c.cats) out.push("Katzen: " + (esc(catNames(c.cats[1])) || "keine"));
        return task + "-Eintrag" + other(d.by) + " geändert: " + out.join(", ");
      }
      case "log_delete": return task + "-Eintrag" + other(d.by) + " (" + tm(d.at) + ") gelöscht";
      case "cat_status": return "🐈 " + esc(a.cat_name || "Katze") + ": " + (d.status && d.status[1] ? esc(d.status[1]) : "Status entfernt");
      case "cat_add": return "🐈 Katze „" + esc(d.name || "") + "“ hinzugefügt";
      case "cat_edit": return "🐈 Katze geändert: " + esc((d.name || [])[1] || "");
      case "cat_delete": return "🐈 Katze „" + esc(d.name || "") + "“ entfernt";
      case "task_add": return "⚙️ Aufgabe " + task + " angelegt";
      case "task_edit": return "⚙️ Aufgabe " + task + " geändert";
      case "task_delete": return "⚙️ Aufgabe " + task + " gelöscht";
      default: return esc(a.action);
    }
  }
  async function showAudit() {
    let entries = [], more = false;
    const load = async () => {
      const before = entries.length ? "&before=" + encodeURIComponent(entries[entries.length - 1].at) : "";
      const d = await api("/api/care/audit?limit=60" + before);
      entries = entries.concat(d.entries);
      more = d.more;
    };
    const render = () => {
      let html = "<h3>Verlauf</h3>", last = "";
      for (const a of entries) {
        const k = a.at_local.slice(0, 10);
        if (k !== last) { html += '<div class="ev-group">' + esc(dayLabel(k)) + "</div>"; last = k; }
        const u = user(a.user_id);
        html += '<div class="audit"><span class="tm">' + esc(a.at_local.slice(11)) + '</span><span class="who" style="color:' + esc(u.color || "inherit") + '">' +
          esc((u.avatar ? u.avatar + " " : "") + u.name) + "</span><span>" + auditText(a) + "</span></div>";
      }
      if (!entries.length) html += '<p class="muted">Noch nichts passiert.</p>';
      if (more) html += '<div class="form-buttons"><button class="ghost" id="audit-more">Ältere laden</button></div>';
      openSheet(html, (root) => {
        const b = root.querySelector("#audit-more");
        if (b) b.addEventListener("click", async () => { b.disabled = true; try { await load(); render(); } catch (e) { toast(e.message); } });
      });
    };
    try { await load(); render(); } catch (e) { toast(e.message); }
  }
  $("show-audit").addEventListener("click", showAudit);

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
      toast(r.ok ? "Miau an " + (p ? p.name : "die andere Person") + " geschickt 🐱" : "Miau gesendet – aber " + (p ? p.name : "das andere Handy") + " hat noch keine Benachrichtigungen eingerichtet");
    } catch (e) { toast(e.message); }
  }
  $("miau-btn").addEventListener("click", (e) => sendMiau(e.currentTarget));
  $("nudge-btn").addEventListener("click", (e) => sendMiau(e.currentTarget));

  // ---------- Wochenplaner ----------
  const WD_NAMES = ["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"];
  const WL_KINDS = [["goal", "Wochenziele"], ["task", "Wichtige Aufgaben diese Woche"], ["call", "Anrufe & Mails"]];
  const fmtDM = (k) => Number(k.slice(8)) + "." + Number(k.slice(5, 7)) + ".";

  function tallyHtml(marks) {
    let html = '<span class="tally">';
    for (let g = 0; g < marks.length; g += 5) {
      const grp = marks.slice(g, g + 5);
      const five = grp.length === 5;
      const bars = (five ? grp.slice(0, 4) : grp).map((m) => '<i style="background:' + esc(colorOf(m.user_id)) + '"></i>').join("");
      html += '<span class="tally-group' + (five ? " five" : "") + '"' + (five ? ' style="--strike:' + esc(colorOf(grp[4].user_id)) + '"' : "") + ">" + bars + "</span>";
    }
    return html + "</span>";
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
        html += '<div class="wd-events">' + evs.map((e) => '<button class="wd-ev" data-ev="' + esc(e.event_id) + '"><span class="dot" style="background:' +
          esc(e.for_user ? colorOf(e.for_user) : colorOf(e.created_by)) + '"></span><span class="tm">' + (e.all_day ? "" : esc(e.start_local.slice(11))) +
          "</span><span>" + esc(e.title) + "</span></button>").join("") + "</div>";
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
      S.cal.wk.marks.push({ id: "tmp", item_id: mk.dataset.mark, day: mk.dataset.day, user_id: S.me.id });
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
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") { closeSheet(); $("viewer").hidden = true; } });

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
