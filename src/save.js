// Persistence: the ship's refit state, credits, and the planets already logged.
// Worlds are stored by seed only — the generator rebuilds them exactly.

const KEY = 'exosphere.v1';

export function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const d = JSON.parse(raw);
    return d && d.ship ? d : null;
  } catch { return null; }
}

export function save(state) {
  try {
    localStorage.setItem(KEY, JSON.stringify({
      ship: state.ship,
      catalog: state.catalog,
      stats: state.stats,
      jump: state.jump,
      trained: state.trained,
    }));
  } catch { /* private browsing, quota — the game just runs without a log */ }
}

export function wipe() { try { localStorage.removeItem(KEY); } catch {} }
