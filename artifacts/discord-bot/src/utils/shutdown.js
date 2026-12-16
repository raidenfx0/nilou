/**
 * One place for "do this before the bot exits". Render stops the bot with SIGTERM on every deploy;
 * each feature that holds state in memory (battle escrow, buffered counters...) registers a hook
 * here, and they all run together (with a time limit) before the process exits.
 */
const hooks = [];
let installed = false;

export function onShutdown(fn, name = "hook") {
  hooks.push({ fn, name });
  if (installed) return;
  installed = true;
  for (const signal of ["SIGTERM", "SIGINT"]) {
    process.once(signal, async () => {
      const timeout = new Promise((resolve) => setTimeout(resolve, 8000));
      await Promise.race([
        Promise.allSettled(hooks.map(async (h) => { try { await h.fn(); } catch (err) { console.error(`❌ Shutdown hook "${h.name}" failed:`, err?.message || err); } })),
        timeout,
      ]);
      process.exit(0);
    });
  }
}
