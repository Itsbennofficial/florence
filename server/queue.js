"use strict";

const { db, tx } = require("./db");

/**
 * The job queue.
 *
 * Anything that talks to a third party or shells out to Chrome runs here
 * rather than on the request path. A customer pressing Pay should not wait on
 * an SMTP handshake, and a printer's PDF should not fail to exist because a
 * render took nineteen seconds.
 *
 * Three properties make it safe to depend on:
 *
 *   1. `dedupe_key` is unique, so enqueuing the same work twice is one job. A
 *      replayed payment webhook cannot send a second receipt.
 *   2. Claiming a job is a conditional UPDATE, so two runners cannot take the
 *      same row even if one is ever added.
 *   3. A failure is a row, not a log line. It keeps its error, its attempt
 *      count and its next run time, and the admin can see all three.
 */

const handlers = new Map();

/** Register the function that performs `kind`. It receives the parsed payload. */
function register(kind, fn) {
  handlers.set(kind, fn);
}

const insert = db.prepare(`
  INSERT INTO jobs (kind, dedupe_key, payload, run_after, max_attempts)
  VALUES (?, ?, ?, COALESCE(?, datetime('now')), ?)
  ON CONFLICT(dedupe_key) DO NOTHING`);

/**
 * Add work.
 *
 * `key` is optional but almost always wanted: without it, two calls make two
 * jobs. `runAfter` is an ISO-ish 'YYYY-MM-DD HH:MM:SS' string in UTC, which is
 * what SQLite's datetime() produces and compares against.
 */
function enqueue(kind, payload, { key = null, runAfter = null, maxAttempts = 8 } = {}) {
  if (!handlers.has(kind)) throw new Error(`no handler registered for job kind ${kind}`);
  const info = insert.run(kind, key, JSON.stringify(payload ?? {}), runAfter, maxAttempts);
  return { enqueued: info.changes > 0, id: Number(info.lastInsertRowid) || null };
}

const claimable = db.prepare(`
  SELECT id FROM jobs
  WHERE status = 'queued' AND run_after <= datetime('now')
  ORDER BY run_after, id
  LIMIT ?`);

const claim = db.prepare(`
  UPDATE jobs SET status = 'running', attempts = attempts + 1, updated_at = datetime('now')
  WHERE id = ? AND status = 'queued'`);

const byId = db.prepare("SELECT * FROM jobs WHERE id = ?");

/**
 * Back off exponentially, and cap it.
 *
 * A provider that is down stays down for minutes, not milliseconds, so the
 * first few retries are quick and the rest are not: 10s, 20s, 40s … up to an
 * hour. Without the cap, the eighth attempt would land 21 minutes after the
 * seventh and the ninth over an hour later, which is fine — but a tenth would
 * be scheduled beyond the point anyone is still watching.
 */
function backoffSeconds(attempts) {
  return Math.min(3600, 10 * 2 ** Math.max(0, attempts - 1));
}

const markDone = db.prepare(`
  UPDATE jobs SET status = 'done', result = ?, last_error = '',
                  done_at = datetime('now'), updated_at = datetime('now')
  WHERE id = ?`);

const markRetry = db.prepare(`
  UPDATE jobs SET status = 'queued', last_error = ?,
                  run_after = datetime('now', ?), updated_at = datetime('now')
  WHERE id = ?`);

const markFailed = db.prepare(`
  UPDATE jobs SET status = 'failed', last_error = ?, updated_at = datetime('now')
  WHERE id = ?`);

/** Run one job. Returns what happened, so `drain` can report a summary. */
async function runOne(id) {
  if (!claim.run(id).changes) return { id, outcome: "taken" };
  const job = byId.get(id);
  const handler = handlers.get(job.kind);

  if (!handler) {
    // An unregistered kind is a deployment mistake, not a transient fault.
    // Retrying it forever would bury the real errors.
    markFailed.run(`no handler for kind ${job.kind}`, id);
    return { id, kind: job.kind, outcome: "failed", error: "no handler" };
  }

  let payload;
  try {
    payload = JSON.parse(job.payload);
  } catch {
    markFailed.run("payload is not valid JSON", id);
    return { id, kind: job.kind, outcome: "failed", error: "bad payload" };
  }

  try {
    const result = await handler(payload, job);
    markDone.run(JSON.stringify(result ?? null).slice(0, 4000), id);
    return { id, kind: job.kind, outcome: "done", result };
  } catch (err) {
    const message = String(err.stack || err.message).slice(0, 2000);
    if (job.attempts >= job.max_attempts) {
      markFailed.run(message, id);
      return { id, kind: job.kind, outcome: "failed", error: err.message };
    }
    markRetry.run(message, `+${backoffSeconds(job.attempts)} seconds`, id);
    return { id, kind: job.kind, outcome: "retry", error: err.message };
  }
}

/**
 * Run whatever is ready, one at a time.
 *
 * Serial on purpose: the print handler launches Chrome, and several of those
 * at once on a small VPS is how a box runs out of memory mid-render.
 */
async function drain(limit = 25) {
  const out = [];
  for (const row of claimable.all(limit)) {
    out.push(await runOne(row.id));
  }
  return out;
}

/* --- Running in the service ----------------------------------------------- */

let timer = null;

/**
 * Poll from inside the web process.
 *
 * `unref` keeps the timer from holding the process open, so a shutdown is not
 * delayed by up to one interval. Any job in flight finishes because the
 * promise is already running; a job still queued is simply picked up next
 * boot, which is the whole point of it being a row.
 */
function startWorker({ intervalMs = 15_000 } = {}) {
  if (timer) return;
  let running = false;
  timer = setInterval(async () => {
    if (running) return; // never overlap a drain with itself
    running = true;
    try {
      const done = await drain();
      for (const r of done) {
        if (r.outcome === "failed") console.error(`[queue] ${r.kind} #${r.id} failed: ${r.error}`);
        else if (r.outcome === "retry") console.warn(`[queue] ${r.kind} #${r.id} retrying: ${r.error}`);
      }
    } catch (err) {
      console.error(`[queue] drain error: ${err.stack || err.message}`);
    } finally {
      running = false;
    }
  }, intervalMs);
  timer.unref();
}

function stopWorker() {
  if (timer) clearInterval(timer);
  timer = null;
}

/* --- Inspection ----------------------------------------------------------- */

function stats() {
  return db.prepare(`
    SELECT kind, status, COUNT(*) AS n FROM jobs GROUP BY kind, status ORDER BY kind, status`
  ).all();
}

function recent(kind = null, limit = 50) {
  return kind
    ? db.prepare("SELECT * FROM jobs WHERE kind = ? ORDER BY id DESC LIMIT ?").all(kind, limit)
    : db.prepare("SELECT * FROM jobs ORDER BY id DESC LIMIT ?").all(limit);
}

/** Put a failed job back in the queue. Used by the admin's Retry button. */
function retry(id) {
  return db.prepare(`
    UPDATE jobs SET status = 'queued', run_after = datetime('now'), attempts = 0,
                    last_error = '', updated_at = datetime('now')
    WHERE id = ? AND status = 'failed'`).run(id).changes > 0;
}

module.exports = {
  register, enqueue, runOne, drain, startWorker, stopWorker,
  stats, recent, retry, backoffSeconds,
};
