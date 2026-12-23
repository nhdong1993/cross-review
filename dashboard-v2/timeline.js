// The replay clock, shared by the page and its tests. Reviews take minutes to hours, so the clock on
// screen squeezes the waits between handoffs into a few seconds; `v` is a moment on that clock.
// stateAt is a pure function of it: playing, pausing and scrubbing show the same thing.

export const FLY = 1.8;
const STAGGER = 0.24;
const stagger = n => Math.min(STAGGER, 1.6 / Math.max(1, n));

/**
 * sessions: [{key, events}] → every event in order with its moment `v`, and the clock's end. `batchOf`
 * (event key → number) puts what a live page learned later after what it has already shown.
 */
export function buildTimeline(sessions, batchOf = () => 0) {
  const evs = sessions.flatMap(s => s.events.map((e, i) => ({ ...e, s: s.key, key: `${s.key}#${i}` })));
  evs.sort((a, b) => batchOf(a.key) - batchOf(b.key) || a.t - b.t); // stable: a session's own events stay in order
  const landed = new Map(); // session → when its last slip lands: the next one leaves after that
  let v = 0.4;
  let end = 0;
  evs.forEach((e, i) => {
    if (i) v += Math.min(3.2, Math.max(0.9, (e.t - evs[i - 1].t) / 40));
    v = Math.max(v, landed.get(e.s) || 0);
    e.v = v;
    const n = Object.keys(e.go).length;
    landed.set(e.s, v + FLY + stagger(n) * (n - 1) + 0.1);
    end = Math.max(end, landed.get(e.s));
  });
  return { sessions, evs, end: evs.length ? end + 2 : 0 };
}

/** The real time (epoch seconds) at moment v; the last handoff's time after it. */
export function realAt(tl, v) {
  const i = tl.evs.findLastIndex(e => e.v <= v);
  if (i < 0) return tl.evs.length ? tl.evs[0].t : 0;
  const a = tl.evs[i];
  const b = tl.evs[i + 1];
  return b ? a.t + (b.t - a.t) * (v - a.v) / (b.v - a.v) : a.t;
}

/** Every slip at moment v: held by an agent, or in the air with its progress p (0..1). */
export function stateAt(tl, v) {
  const out = { sessions: {}, flights: [], last: -1 };
  for (const s of tl.sessions) out.sessions[s.key] = { slips: {}, turn: null, round: 0, sentAt: 0, stopped: false, end: null };
  tl.evs.forEach((e, n) => {
    if (e.v > v) return;
    out.last = n;
    const s = out.sessions[e.s];
    if (e.r) { s.round = e.r; s.turn = e.to; s.sentAt = e.t; s.stopped = Boolean(e.stopped); }
    if (e.end) s.end = e.end;
    for (const [id, [tone, word]] of Object.entries(e.settle || {})) {
      const x = s.slips[id];
      Object.assign(x, { tone: tone || x.tone, word, closed: e.v, trail: [...x.trail, word] });
    }
    const ids = Object.keys(e.go);
    ids.forEach((id, i) => {
      const [tone, word] = e.go[id];
      const old = s.slips[id];
      const p = (v - e.v - i * stagger(ids.length)) / FLY;
      const landsAt = e.v + i * stagger(ids.length) + FLY;
      const slip = { tone: tone || old.tone, word, trail: [...(old && id !== "M" ? old.trail : []), word], holder: p >= 1 ? e.to : null, closed: id === "M" || (e.closes && (id === "T" || id === "Q")) ? landsAt : null };
      if (p < 1) {
        Object.assign(slip, { p: Math.max(0, p), from: e.from, to: e.to });
        out.flights.push({ key: `${e.key}-${id}`, s: e.s, id, tone: slip.tone, from: e.from, to: e.to, p: slip.p, wait: p < 0 });
      }
      s.slips[id] = slip;
    });
  });
  return out;
}

/** What became of an issue, and whether the review settled it. A debate that ends "settled" agreed on it: it can still be open. */
export function fateOf({ trail }) {
  const word = trail.findLast(w => w !== "settled");
  return { word, settled: ["verified", "closed", "withdrawn"].includes(word) };
}
