require('dotenv').config();
const { createClient } = require('redis');
const { Pool } = require('pg');

const QUEUE_KEY = 'sprintforge:jobs';
const POLL_INTERVAL_MS = 2000;

// ── Connections ───────────────────────────────────────────────
const db = new Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: process.env.POSTGRES_PORT || 5432,
  database: process.env.POSTGRES_DB || 'sprintforge',
  user: process.env.POSTGRES_USER || 'sprintforge',
  password: process.env.POSTGRES_PASSWORD || 'sprintforge',
});

const redis = createClient({
  url: `redis://${process.env.REDIS_HOST || 'redis-cache'}:${process.env.REDIS_PORT || 6379}`,
});

redis.on('error', (err) => console.error('[Worker] Redis error:', err));

// ── Job Handlers ──────────────────────────────────────────────
const handlers = {

  // Recalculate sprint velocity and cache result
  recalculate_velocity: async (payload) => {
    console.log(`[Worker] Recalculating velocity for sprint ${payload.sprint_id}`);
    const result = await db.query(`
      SELECT
        COALESCE(SUM(CASE WHEN status='done' THEN story_points ELSE 0 END), 0) AS completed,
        COALESCE(SUM(story_points), 0) AS total
      FROM tasks WHERE sprint_id = $1
    `, [payload.sprint_id]);
    const { completed, total } = result.rows[0];
    await redis.setEx(`velocity:sprint:${payload.sprint_id}`, 300, JSON.stringify({ completed, total }));
    console.log(`[Worker] Velocity cached — completed: ${completed} / total: ${total}`);
  },

  // Send notification (stub — wire to email/Slack in production)
  send_notification: async (payload) => {
    console.log(`[Worker] Notification: [${payload.type}] ${payload.message} → ${payload.recipient}`);
    // TODO: integrate AWS SES / Slack webhook here
  },

  // Update sprint status based on dates
  update_sprint_status: async (payload) => {
    console.log(`[Worker] Updating sprint status for sprint ${payload.sprint_id}`);
    await db.query(`
      UPDATE sprints SET
        status = CASE
          WHEN NOW() < start_date THEN 'planned'
          WHEN NOW() BETWEEN start_date AND end_date THEN 'active'
          ELSE 'completed'
        END,
        updated_at = NOW()
      WHERE id = $1
    `, [payload.sprint_id]);
    await redis.del(`sprint:${payload.sprint_id}`);
    console.log(`[Worker] Sprint status updated`);
  },

  // Compute burndown data points and store
  compute_burndown: async (payload) => {
    console.log(`[Worker] Computing burndown for sprint ${payload.sprint_id}`);
    const result = await db.query(`
      SELECT DATE(updated_at) as day, SUM(story_points) as points
      FROM tasks
      WHERE sprint_id = $1 AND status = 'done'
      GROUP BY DATE(updated_at)
      ORDER BY day ASC
    `, [payload.sprint_id]);
    await redis.setEx(
      `burndown:${payload.sprint_id}`,
      300,
      JSON.stringify(result.rows)
    );
    console.log(`[Worker] Burndown computed — ${result.rows.length} data points`);
  },
};

// ── Main Poll Loop ────────────────────────────────────────────
async function processJobs() {
  while (true) {
    try {
      // BLPOP blocks for up to 2 seconds, then returns null
      const job = await redis.blPop(QUEUE_KEY, 2);
      if (!job) continue;

      const { type, payload } = JSON.parse(job.element);
      console.log(`[Worker] Processing job: ${type}`);

      const handler = handlers[type];
      if (!handler) {
        console.warn(`[Worker] Unknown job type: ${type}`);
        continue;
      }

      await handler(payload);
      console.log(`[Worker] Job done: ${type}`);

    } catch (err) {
      console.error('[Worker] Job error:', err.message);
      await sleep(POLL_INTERVAL_MS);
    }
  }
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

// ── Boot ──────────────────────────────────────────────────────
(async () => {
  console.log('[Worker] Connecting to Redis...');
  await redis.connect();
  console.log('[Worker] Redis connected');
  console.log('[Worker] Starting job loop...');
  await processJobs();
})();
