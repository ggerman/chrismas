// Whose window? — game logic for the GitHub Pages version, backed by Firebase
// (Anonymous Auth + Cloud Firestore). The Firebase project is set in firebase-config.js.
import {initializeApp} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js";
import {getAuth, signInAnonymously, onAuthStateChanged} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js";
import {getFirestore, doc, collection, onSnapshot, setDoc, getDoc, getDocs, deleteDoc, serverTimestamp} from "https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js";
import {firebaseConfig} from "./firebase-config.js";

const $ = id => document.getElementById(id);
const esc = s => String(s).replace(/[&<>"']/g, c => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c]));
const PHASES = ["lobby", "play", "reveal", "final"];
const SECS = [20, 30, 45, 60];
const S = {me: null, hostUid: undefined, booted: false, loaded: false, error: "",
  state: null, players: {}, photos: {}, votes: {}, offset: 0};
let db = null;
let pendingImg = null, armedRm = null, armT = 0, closing = "", finalFx = false, optsSig = "";
const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const isHost = () => !!S.me && S.hostUid === S.me;
const store = {
  get: k => { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} }
};

/* ---------- decoration ---------- */
const flake = (cls, color) => {
  const z = cls ? 6 + Math.random() * 6 : 4 + Math.random() * 7;
  return `<i class="${cls}" style="left:${(Math.random() * 100).toFixed(1)}%;width:${z.toFixed(1)}px;height:${(cls ? z * 1.6 : z).toFixed(1)}px;--dx:${(Math.random() * 90 - 45).toFixed(0)}px;--r:${(Math.random() * 720).toFixed(0)}deg;animation-duration:${(cls ? 3 + Math.random() * 3 : 9 + Math.random() * 10).toFixed(1)}s;animation-delay:${(cls ? Math.random() * .6 : -Math.random() * 18).toFixed(1)}s;opacity:${(.55 + Math.random() * .45).toFixed(2)}${color ? ";background:" + color : ""}"></i>`;
};
if (!reduce) {
  let h = "";
  for (let i = 0; i < 30; i++) h += flake("");
  for (let i = 0; i < 18; i++) h += `<b style="left:${(Math.random() * 98).toFixed(1)}%;top:${(Math.random() * 96).toFixed(1)}%;animation-delay:${(-Math.random() * 2.6).toFixed(1)}s;animation-duration:${(1.8 + Math.random() * 2).toFixed(1)}s"></b>`;
  $("fx").innerHTML = h;
}
function burst() {
  if (reduce) return;
  const cols = ["#c8102e", "#f5cf55", "#1f9a52", "#d9dde1", "#e8344f", "#b8860b"];
  const box = document.createElement("div");
  box.innerHTML = Array.from({length: 80}, (_, i) => flake("c", cols[i % cols.length])).join("");
  const parts = [...box.children];
  $("fx").append(...parts);
  setTimeout(() => parts.forEach(p => p.remove()), 7000);
}

/* ---------- helpers ---------- */
function note(t) { const n = $("note"); n.textContent = t || ""; n.hidden = !t; }
function joinMsg(t) { $("joinMsg").textContent = t || ""; }
const okImg = d => d && typeof d.img === "string" && d.img.length < 300000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(d.img) ? d.img : null;
const nameOf = id => { const p = S.players[id]; return p && typeof p.name === "string" && p.name.trim() ? p.name.trim().slice(0, 30) : "Someone"; };
const ready = () => Object.keys(S.players).filter(id => okImg(S.photos[id]));
const all = q => Object.fromEntries(q.docs.map(d => [d.id, d.data()]));
const serverNow = () => Date.now() + S.offset;
let chain = Promise.resolve();
const serial = fn => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
const denied = e => e && (e.code === "permission-denied" || e.code === "unauthenticated");

/* ---------- game state ---------- */
function cleanState(d) {
  if (!d || typeof d !== "object" || !PHASES.includes(d.phase)) return null;
  const order = Array.isArray(d.order) ? d.order.filter(x => typeof x === "string").slice(0, 40) : [];
  const scores = {};
  for (const k of order) scores[k] = d.scores && typeof d.scores === "object" ? Number(d.scores[k]) || 0 : 0;
  let reveal = null;
  const r = d.reveal;
  if (r && typeof r === "object" && typeof r.target === "string") {
    const g = {};
    if (r.guesses && typeof r.guesses === "object") for (const [k, v] of Object.entries(r.guesses)) if (typeof v === "string") g[k] = v;
    reveal = {target: r.target, guesses: g, correct: Array.isArray(r.correct) ? r.correct.filter(x => typeof x === "string") : []};
  }
  const phase = order.length || d.phase === "lobby" ? d.phase : "lobby";
  return {phase, gameId: typeof d.gameId === "string" ? d.gameId : null, order,
    index: Math.max(0, Math.min(order.length - 1, Number(d.index) || 0)),
    seconds: SECS.includes(Number(d.seconds)) ? Number(d.seconds) : 30,
    endsAt: Number(d.endsAt) || 0, rev: Number(d.rev) || 0, scores, reveal};
}
function applyState(raw) {
  const d = cleanState(raw);
  if (!d) return;
  if (S.state && d.rev < S.state.rev) return;
  S.state = d;
  render();
}
const left = () => S.state ? Math.max(0, S.state.endsAt - serverNow()) : 0;
function picksOf(id) {
  const v = S.votes[id];
  return v && S.state && v.gameId === S.state.gameId && v.picks && typeof v.picks === "object" ? v.picks : {};
}
const voters = t => S.state.order.filter(x => x !== t);
function allVoted() {
  const st = S.state, t = st.order[st.index], vs = voters(t);
  return vs.length > 0 && vs.every(v => typeof picksOf(v)[t] === "string");
}
function sortedScores() {
  const st = S.state;
  return st.order.map(id => [id, st.scores[id] || 0]).sort((a, b) => b[1] - a[1] || nameOf(a[0]).localeCompare(nameOf(b[0])));
}
async function writeState(next) {
  next.rev = (S.state ? S.state.rev : 0) + 1;
  await setDoc(doc(db, "game", "state"), next);
  applyState(next);
}
const lobbyState = () => ({phase: "lobby", gameId: null, order: [], index: 0, seconds: S.state ? S.state.seconds : 30, endsAt: 0, scores: {}, reveal: null});

/* ---------- clock: everyone counts down against Firestore's clock ---------- */
async function syncClock() {
  try {
    const ref = doc(db, "clocks", S.me);
    const t0 = Date.now();
    await setDoc(ref, {t: serverTimestamp()});
    const snap = await getDoc(ref);
    const t1 = Date.now();
    const t = snap.exists() && snap.data().t;
    if (t && typeof t.toMillis === "function") S.offset = t.toMillis() - (t0 + t1) / 2;
  } catch (e) {}
}

/* ---------- joining ---------- */
async function processFile(f) {
  $("file").value = "";
  if (!f) return;
  if (!/^image\//.test(f.type)) { joinMsg("That isn't a photo. Try a JPG or PNG."); return; }
  joinMsg("Preparing your photo…");
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let max = 1200, q = .82, out = "";
    for (let i = 0; i < 9; i++) {
      const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement("canvas");
      c.width = Math.max(1, Math.round(img.naturalWidth * r));
      c.height = Math.max(1, Math.round(img.naturalHeight * r));
      const x = c.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c.width, c.height);
      x.drawImage(img, 0, 0, c.width, c.height);
      out = c.toDataURL("image/jpeg", q);
      if (out.length < 220000) break;
      if (q > .6) q -= .1; else max = Math.round(max * .8);
    }
    if (out.length >= 220000) { joinMsg("That photo is too large. Try another one."); return; }
    pendingImg = out;
    $("preview").src = out; $("preview").hidden = false; $("dropTxt").hidden = true;
    joinMsg(S.players[S.me] ? "New photo ready. Save to keep it." : "Looks good.");
  } catch (e) {
    joinMsg("This photo can't be read here. Try a JPG or PNG (iPhone HEIC photos need converting first).");
  } finally { URL.revokeObjectURL(url); }
}
async function join() {
  if (!db || !S.me) { joinMsg("Still connecting. Try again in a moment."); return; }
  const name = $("name").value.trim().replace(/\s+/g, " ").slice(0, 30);
  if (!name) { joinMsg("Add your name first."); $("name").focus(); return; }
  if (!pendingImg && !okImg(S.photos[S.me])) { joinMsg("Add a photo of your window."); return; }
  $("joinBtn").disabled = true;
  joinMsg("Saving…");
  try {
    const img = pendingImg;
    await serial(async () => {
      if (img) await setDoc(doc(db, "photos", S.me), {img, at: Date.now()});
      await setDoc(doc(db, "players", S.me), {name, at: Date.now()});
    });
    store.set("ww-name", name);
    pendingImg = null;
    $("name").dataset.touched = "";
    joinMsg(S.state && S.state.phase !== "lobby" ? "You're in for the next game." : "You're in! Wait for the host to start.");
  } catch (err) {
    joinMsg(denied(err) ? "The game didn't accept that. Reload the page and try again." : "Couldn't save. Try again.");
  } finally { $("joinBtn").disabled = false; }
}

/* ---------- voting ---------- */
async function vote(guess) {
  const st = S.state;
  if (!st || st.phase !== "play" || !S.me || left() <= 0) return;
  const t = st.order[st.index];
  if (t === S.me || !st.order.includes(S.me) || !st.order.includes(guess)) return;
  const picks = {...picksOf(S.me), [t]: guess};
  S.votes = {...S.votes, [S.me]: {gameId: st.gameId, picks}};
  render();
  try { await serial(() => setDoc(doc(db, "votes", S.me), {gameId: st.gameId, picks, at: Date.now()})); }
  catch (e) { note("Your vote didn't save. Pick again."); }
}

/* ---------- host ---------- */
async function claimHost() {
  $("claimBtn").disabled = true;
  try { await setDoc(doc(db, "config", "host"), {uid: S.me}); }
  catch (e) { note("Someone else is already the host."); }
  finally { $("claimBtn").disabled = false; }
}
async function startGame() {
  const ids = shuffle(ready());
  if (ids.length < 2) { $("startMsg").textContent = "At least two players with a photo are needed."; return; }
  const secs = Number($("secs").value) || 30;
  $("startBtn").disabled = true;
  try {
    await writeState({phase: "play", gameId: "g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      order: ids, index: 0, seconds: secs, endsAt: serverNow() + secs * 1000,
      scores: Object.fromEntries(ids.map(i => [i, 0])), reveal: null});
  } catch (e) { $("startMsg").textContent = denied(e) ? "Only the host can start the game." : "Couldn't start. Try again."; }
  finally { $("startBtn").disabled = false; }
}
async function reveal() {
  const st = S.state;
  if (!st || st.phase !== "play") return;
  const key = st.gameId + ":" + st.index;
  if (closing === key) return;
  closing = key;
  try { S.votes = all(await getDocs(collection(db, "votes"))); } catch (e) {}
  const cur = S.state;
  if (!cur || cur.phase !== "play" || cur.gameId + ":" + cur.index !== key) return;
  const t = cur.order[cur.index], guesses = {};
  for (const v of voters(t)) { const g = picksOf(v)[t]; if (typeof g === "string" && cur.order.includes(g)) guesses[v] = g; }
  const correct = Object.keys(guesses).filter(v => guesses[v] === t);
  const scores = {...cur.scores};
  for (const v of correct) scores[v] = (scores[v] || 0) + 1;
  try { await writeState({...cur, phase: "reveal", reveal: {target: t, guesses, correct}, scores}); }
  catch (e) { closing = ""; note("Couldn't close this round. Try Close voting now."); }
}
async function next() {
  const st = S.state;
  if (!st || st.phase !== "reveal") return;
  $("nextBtn").disabled = true;
  try {
    if (st.index + 1 < st.order.length) await writeState({...st, phase: "play", index: st.index + 1, endsAt: serverNow() + st.seconds * 1000, reveal: null});
    else await writeState({...st, phase: "final"});
  } catch (e) { note("Couldn't move on. Try again."); }
  finally { $("nextBtn").disabled = false; }
}
async function removePlayer(id) {
  await serial(async () => {
    await deleteDoc(doc(db, "players", id));
    await deleteDoc(doc(db, "photos", id));
    await deleteDoc(doc(db, "votes", id));
  });
}
async function clearAll() {
  const ids = new Set([...Object.keys(S.players), ...Object.keys(S.photos), ...Object.keys(S.votes)]);
  try {
    for (const id of ids) await removePlayer(id);
    await writeState(lobbyState());
  } catch (e) { note("Couldn't remove everyone. Try again."); }
}
let zipLib = null;
function loadZip() {
  if (window.JSZip) return Promise.resolve(window.JSZip);
  if (!zipLib) zipLib = new Promise((ok, fail) => {
    const s = document.createElement("script");
    s.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
    s.onload = () => ok(window.JSZip);
    s.onerror = () => { zipLib = null; fail(new Error("zip")); };
    document.head.append(s);
  });
  return zipLib;
}
async function downloadPhotos(btn) {
  const ids = ready();
  if (!ids.length) { note("There are no photos to download yet."); return; }
  btn.disabled = true;
  try {
    const JSZip = await loadZip();
    const zip = new JSZip(), used = {};
    for (const id of ids) {
      let base = nameOf(id).replace(/[\\/:*?"<>|]+/g, " ").trim() || "Someone";
      used[base] = (used[base] || 0) + 1;
      if (used[base] > 1) base += " " + used[base];
      zip.file(base + " - window.jpg", okImg(S.photos[id]).split(",")[1], {base64: true});
    }
    const blob = await zip.generateAsync({type: "blob"});
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "whose-window-photos.zip";
    document.body.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (e) { note("Couldn't build the download. Try again."); }
  finally { btn.disabled = false; }
}
function twoStep(btn, fn) {
  const label = btn.textContent;
  let armed = 0;
  btn.addEventListener("click", async () => {
    if (!armed) { armed = setTimeout(() => { armed = 0; btn.textContent = label; }, 4000); btn.textContent = "Click again to confirm"; return; }
    clearTimeout(armed); armed = 0; btn.textContent = label;
    btn.disabled = true;
    try { await fn(); } finally { btn.disabled = false; }
  });
}

/* ---------- rendering ---------- */
function render() {
  const st = S.state, ph = st ? st.phase : "lobby";
  $("lobby").hidden = ph !== "lobby";
  $("play").hidden = !(ph === "play" || ph === "reveal");
  $("final").hidden = ph !== "final";
  if (ph !== "final") finalFx = false;
  if (ph === "lobby") renderLobby();
  else if (ph === "final") renderFinal();
  else renderPlay();
}
function renderLobby() {
  const host = isHost();
  const ids = Object.keys(S.players).sort((a, b) => (Number(S.players[a].at) || 0) - (Number(S.players[b].at) || 0));
  $("count").textContent = ids.length ? `(${ids.length})` : "";
  $("playersEmpty").hidden = ids.length > 0;
  $("players").innerHTML = ids.map(id => `<li class="${id === S.me ? "me" : ""}">${esc(nameOf(id))}${id === S.me ? " (you)" : ""}${id === S.hostUid ? " · host" : ""}<span>${okImg(S.photos[id]) ? "photo ready" : "no photo yet"}</span>${host ? `<button type="button" data-rm="${esc(id)}" aria-label="Remove ${esc(nameOf(id))}">${armedRm === id ? "Remove?" : "×"}</button>` : ""}</li>`).join("");
  const joined = !!S.players[S.me];
  $("joinBtn").textContent = joined ? "Save changes" : "Join the game";
  if (joined && !$("name").dataset.touched && document.activeElement !== $("name")) $("name").value = nameOf(S.me);
  const mine = okImg(S.photos[S.me]);
  if (!pendingImg && mine) { if ($("preview").getAttribute("src") !== mine) $("preview").src = mine; $("preview").hidden = false; $("dropTxt").hidden = true; }
  const cannot = !S.booted || !db || !S.me;
  $("joinForm").hidden = cannot;
  $("noWrite").hidden = !cannot;
  $("noWrite").textContent = S.error || "Connecting…";
  $("claimHost").hidden = !(S.loaded && S.me && S.hostUid === null);
  $("hostLobby").hidden = !host;
  if (host) $("startMsg").textContent = `${ready().length} of ${ids.length} players have a photo.`;
}
function renderPlay() {
  const st = S.state, t = st.order[st.index], rev = st.phase === "reveal" && st.reveal;
  $("roundLbl").textContent = `Window ${st.index + 1} of ${st.order.length}`;
  const img = okImg(S.photos[t]), ph = $("photo");
  if (img) { if (ph.getAttribute("src") !== img) ph.src = img; } else ph.removeAttribute("src");
  $("askBox").hidden = !!rev; $("revealBox").hidden = !rev; $("meter").hidden = !!rev; $("ribbon").hidden = !rev;
  if (rev) {
    const tg = st.reveal.target, c = st.reveal.correct.length;
    $("ribbon").textContent = `${nameOf(tg)}'s window`;
    $("revTitle").textContent = c ? (c === 1 ? "One sharp eye!" : `${c} sharp eyes!`) : "Nobody guessed it!";
    $("guesses").innerHTML = voters(tg).map(v => {
      const g = st.reveal.guesses[v], ok = g === tg;
      return `<li><span>${esc(nameOf(v))}${v === S.me ? " (you)" : ""}</span><span class="${g ? (ok ? "ok" : "no") : "muted"}">${g ? (ok ? "Right!" : "Said " + esc(nameOf(g))) : "No vote"}</span></li>`;
    }).join("");
    $("scores").innerHTML = sortedScores().map(([id, s]) => `<li><span>${esc(nameOf(id))}${id === S.me ? " (you)" : ""}</span><b>${s}</b></li>`).join("");
    optsSig = "";
  } else {
    const amIn = st.order.includes(S.me), mine = t === S.me, my = picksOf(S.me)[t];
    $("askTitle").textContent = mine ? "This one is yours!" : "Whose window is this?";
    $("askHint").textContent = mine ? "Keep a straight face while the others guess." : !amIn ? "You're watching this game." : "Pick a name. You can change it until time runs out.";
    const list = !mine && amIn ? st.order.filter(id => id !== S.me) : [];
    const sig = st.gameId + st.index + "|" + list.map(id => id + nameOf(id)).join(",") + "|" + my;
    if (sig !== optsSig) {
      optsSig = sig;
      const f = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.id : null;
      $("opts").innerHTML = list.map(id => `<button type="button" data-id="${esc(id)}" aria-pressed="${my === id}">${esc(nameOf(id))}</button>`).join("");
      if (f) { const b = [...$("opts").children].find(x => x.dataset.id === f); if (b) b.focus(); }
    }
    const vs = voters(t), n = vs.filter(v => typeof picksOf(v)[t] === "string").length;
    $("voted").textContent = `${n} of ${vs.length} have voted`;
  }
  $("hostPlay").hidden = !isHost();
  $("nextBtn").hidden = !rev;
  $("closeBtn").hidden = !!rev;
  $("nextBtn").textContent = st.index + 1 < st.order.length ? "Next window" : "See the winner";
  tick();
}
function renderFinal() {
  const st = S.state, rows = sortedScores(), top = rows.length ? rows[0][1] : 0, max = Math.max(1, st.order.length - 1);
  const winners = top > 0 ? rows.filter(r => r[1] === top).map(r => nameOf(r[0])) : [];
  $("champLbl").textContent = winners.length > 1 ? "It's a tie! The sharpest eyes belong to" : winners.length ? "The sharpest eyes belong to" : "Those windows were too sneaky";
  $("winner").textContent = winners.length ? winners.join(" & ") : "Nobody scored this time!";
  $("podium").innerHTML = rows.map(([id, s]) => `<div class="pr${top > 0 && s === top ? " top" : ""}"><span class="n">${esc(nameOf(id))}${id === S.me ? " (you)" : ""}</span><span class="b"><i style="width:${(s / max * 100).toFixed(1)}%"></i></span><b>${s}</b></div>`).join("");
  $("finalNote").textContent = `One point for every window guessed right, out of ${max} possible.`;
  $("hostFinal").hidden = !isHost();
  if (!finalFx) { finalFx = true; burst(); }
}
function tick() {
  const st = S.state;
  if (!st || st.phase !== "play") return;
  const ms = left();
  $("clock").textContent = Math.ceil(ms / 1000);
  $("bar").style.width = Math.min(100, ms / (st.seconds * 10)).toFixed(1) + "%";
  for (const b of $("opts").children) b.disabled = ms <= 0;
  if (ms <= 0 && st.order[st.index] !== S.me) $("askHint").textContent = "Time's up! Revealing…";
  if (isHost() && (ms <= 0 || allVoted())) reveal();
}

/* ---------- events ---------- */
$("joinForm").addEventListener("submit", e => { e.preventDefault(); join(); });
$("name").addEventListener("input", () => { $("name").dataset.touched = "1"; });
$("drop").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", e => processFile(e.target.files[0]));
for (const ev of ["dragover", "dragenter"]) $("drop").addEventListener(ev, e => { e.preventDefault(); $("drop").classList.add("over"); });
$("drop").addEventListener("dragleave", () => $("drop").classList.remove("over"));
$("drop").addEventListener("drop", e => { e.preventDefault(); $("drop").classList.remove("over"); processFile(e.dataTransfer.files[0]); });
$("opts").addEventListener("click", e => { const b = e.target.closest("button[data-id]"); if (b) vote(b.dataset.id); });
$("players").addEventListener("click", async e => {
  const b = e.target.closest("button[data-rm]");
  if (!b) return;
  const id = b.dataset.rm;
  clearTimeout(armT);
  if (armedRm !== id) { armedRm = id; armT = setTimeout(() => { armedRm = null; render(); }, 4000); render(); return; }
  armedRm = null;
  try { await removePlayer(id); } catch (err) { note("Couldn't remove that player."); }
});
$("claimBtn").addEventListener("click", claimHost);
$("startBtn").addEventListener("click", startGame);
$("closeBtn").addEventListener("click", reveal);
$("nextBtn").addEventListener("click", next);
$("againBtn").addEventListener("click", async () => { try { await writeState(lobbyState()); } catch (e) { note("Couldn't reset. Try again."); } });
for (const b of document.querySelectorAll(".dl")) b.addEventListener("click", () => downloadPhotos(b));
twoStep($("clearBtn"), clearAll);
twoStep($("clear2Btn"), clearAll);
setInterval(tick, 250);
const savedName = store.get("ww-name");
if (savedName) $("name").value = savedName.slice(0, 30);
render();

/* ---------- connect ---------- */
if (!firebaseConfig || !firebaseConfig.projectId) {
  S.booted = true;
  S.error = "This game isn't connected to Firebase yet. Fill in firebase-config.js (see the README).";
  render();
} else {
  note("Connecting…");
  const tm = setTimeout(() => { if (!S.loaded) note("Still connecting. Check your internet connection."); }, 10000);
  const app = initializeApp(firebaseConfig);
  const auth = getAuth(app);
  db = getFirestore(app);
  let started = false;
  onAuthStateChanged(auth, async u => {
    if (!u || started) return;
    started = true;
    S.me = u.uid;
    S.booted = true;
    const fail = e => { clearTimeout(tm); S.error = denied(e) ? "The game's database refused the connection. Check the Firestore rules (see the README)." : "The game lost its connection. Reload the page."; note(S.error); render(); };
    onSnapshot(doc(db, "config", "host"), s => { S.hostUid = s.exists() && typeof s.data().uid === "string" ? s.data().uid : null; render(); }, fail);
    onSnapshot(doc(db, "game", "state"), s => {
      if (!s.metadata.fromCache && !S.loaded) { S.loaded = true; clearTimeout(tm); note(""); }
      if (!s.exists()) { if (!s.metadata.fromCache) { S.state = null; render(); } return; }
      applyState(s.data());
    }, fail);
    onSnapshot(collection(db, "players"), q => { S.players = all(q); render(); }, fail);
    onSnapshot(collection(db, "photos"), q => { S.photos = all(q); render(); }, fail);
    onSnapshot(collection(db, "votes"), q => { S.votes = all(q); render(); }, fail);
    render();
    syncClock();
  });
  signInAnonymously(auth).catch(e => {
    clearTimeout(tm);
    S.booted = true;
    S.error = e && e.code === "auth/operation-not-allowed" ? "Anonymous sign-in is off in Firebase. Turn it on (see the README)." : "Couldn't sign in to the game. Reload the page.";
    note(S.error);
    render();
  });
}
