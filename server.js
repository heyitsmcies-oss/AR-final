// Reticle all-in-one server: serves the game page AND runs authoritative multiplayer rooms.
// Run: npm install && npm start
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");

const srv = http.createServer((req, res) => {
  const u = req.url.split("?")[0];
  if (u === "/" || u === "/index.html") {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(fs.readFileSync(path.join(__dirname, "index.html")));
  } else if (u === "/health") { res.writeHead(200); res.end("ok"); }
  else { res.writeHead(404); res.end("Not found"); }
});

const rooms = new Map();
let n = 0;
const players = r => [...r.pl.values()];

function mkRoom(code) {
  const r = { pl: new Map(), tk: new Map(), rm: 0, q: 0 };
  r.push = () => { if (r.q) return; r.q = setTimeout(() => { r.q = 0;
    const m = JSON.stringify({ t: "s", peers: players(r).map(x => ({ id: x.id, p: x.pr })) });
    r.pl.forEach(x => x.ws && x.ws.readyState === 1 && x.ws.send(m)); }, 33); };
  rooms.set(code, r); return r;
}
// Clients may only set these fields. HP, kills, hits and deaths are decided by the server.
function patch(r, p, o) {
  const pr = p.pr;
  if (typeof o.n === "string") pr.n = o.n.slice(0, 14);
  if (Number.isInteger(o.c) && o.c >= 0 && o.c < 6) pr.c = o.c;
  if ("aim" in o) { if (typeof o.aim === "string" && o.aim.length < 9) pr.aim = o.aim; else delete pr.aim; }
  if (Number.isFinite(o.la) && Math.abs(o.la) <= 90) pr.la = o.la;
  if (Number.isFinite(o.lo) && Math.abs(o.lo) <= 180) pr.lo = o.lo;
  if (o.host === 1 && !players(r).some(x => x !== p && x.pr.host)) pr.host = 1;
  if (o.st === 1 && pr.host) pr.st = 1;
}
function shot(r, p, m, t) {
  const v = r.pl.get(m.to);
  if (!v || v === p || p.pr.hp <= 0 || v.pr.hp <= 0) return;
  if (!players(r).some(x => x.pr.st)) return;            // match not started
  if (t - p.t < 55) return; p.t = t;                      // max ~18 shots per second
  p.bs = Math.min(150, p.bs + (t - p.bt) * .4); p.bt = t; // damage budget: 400 per second
  const d = Math.min(100, Math.max(0, Math.round(+m.d || 0)));
  if (d > p.bs) return; p.bs -= d;
  v.pr.hp = Math.max(0, v.pr.hp - d);
  if (v.pr.hp === 0) { v.pr.dd = { by: p.id, s: ((v.pr.dd && v.pr.dd.s) || 0) + 1 }; p.pr.k = (p.pr.k || 0) + 1; }
}
function heal(p, t) {
  p.hl = Math.min(120, p.hl + (t - p.ht) * .012); p.ht = t;  // healing budget: 12 HP per second
  if (p.pr.hp > 0 && p.pr.hp < 100 && p.hl >= 10) { p.hl -= 10; p.pr.hp = Math.min(100, p.pr.hp + 10); }
}

const wss = new WebSocketServer({ server: srv });
wss.on("connection", (ws, req) => {
  const u = new URL(req.url, "http://x");
  const code = u.searchParams.get("room") || "", tok = u.searchParams.get("tok") || "";
  if (!/^[A-Z0-9]{3,12}$/.test(code) || !/^[a-z0-9]{6,24}$/.test(tok)) return ws.close();
  const r = rooms.get(code) || mkRoom(code), now = Date.now();
  let p = r.tk.get(tok);
  if (p) { try { if (p.ws && p.ws !== ws) p.ws.close(); } catch {} p.ws = ws; p.gone = 0; }   // reconnect keeps HP and place
  else {
    if (r.pl.size >= 12) return ws.close();
    p = { id: "p" + ++n, tok, ws, pr: { hp: 100, k: 0 }, t: 0, bs: 150, bt: now, hl: 120, ht: now, gone: 0, mw: now, mc: 0 };
    r.pl.set(p.id, p); r.tk.set(tok, p);
  }
  ws.send(JSON.stringify({ t: "hi", id: p.id })); r.push();
  ws.on("message", d => { try {
    const t = Date.now();
    if (d.length > 4000) return;
    if (t - p.mw > 1000) { p.mw = t; p.mc = 0; } if (++p.mc > 60) return;   // message rate limit
    const m = JSON.parse(d);
    if (m.t === "p" && m.patch && typeof m.patch === "object") patch(r, p, m.patch);
    else if (m.t === "x") shot(r, p, m, t);
    else if (m.t === "h") heal(p, t);
    else if (m.t === "rm" && p.pr.host) {            // host starts a rematch
      r.rm++; players(r).forEach(x => { x.pr.hp = 100; x.pr.k = 0; delete x.pr.dd; delete x.pr.aim; x.pr.rmn = r.rm; x.bs = 150; x.hl = 120; });
    } else if (m.t === "r") {
      const line = JSON.stringify({ at: new Date().toISOString(), room: code, from: p.id, report: m.o });
      console.log("REPORT", line); fs.appendFile("reports.log", line + "\n", () => {});
    }
    r.push();
  } catch {} });
  ws.on("close", () => {
    if (p.ws !== ws) return;
    p.ws = null; p.gone = Date.now();
    setTimeout(() => {   // 20 s to come back, then the player is removed
      if (p.gone && Date.now() - p.gone >= 19000) { r.pl.delete(p.id); r.tk.delete(p.tok); if (!r.pl.size) rooms.delete(code); else r.push(); }
    }, 20000);
    r.push();
  });
});
srv.listen(process.env.PORT || 8080, () => console.log("Reticle running on port", process.env.PORT || 8080));
