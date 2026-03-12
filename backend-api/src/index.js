require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const morgan = require('morgan');
const { Pool } = require('pg');
const { createClient } = require('redis');

const app = express();
const PORT = process.env.PORT || 3000;

// ── Middleware ────────────────────────────────────────────────
app.use(helmet());
app.use(cors());
app.use(morgan('combined'));
app.use(express.json());

// ── PostgreSQL ────────────────────────────────────────────────
const db = new Pool({
  host: process.env.POSTGRES_HOST || 'postgres',
  port: process.env.POSTGRES_PORT || 5432,
  database: process.env.POSTGRES_DB || 'sprintforge',
  user: process.env.POSTGRES_USER || 'sprintforge',
  password: process.env.POSTGRES_PASSWORD || 'sprintforge',
});

// ── Redis ─────────────────────────────────────────────────────
const redisClient = createClient({
  url: `redis://${process.env.REDIS_HOST || 'redis-cache'}:${process.env.REDIS_PORT || 6379}`,
});

redisClient.on('error', (err) => console.error('Redis error:', err));
redisClient.connect().then(() => console.log('Redis connected'));

// ── Cache Helper ──────────────────────────────────────────────
const CACHE_TTL = 60; // seconds

async function withCache(key, fn) {
  const cached = await redisClient.get(key);
  if (cached) return JSON.parse(cached);
  const data = await fn();
  await redisClient.setEx(key, CACHE_TTL, JSON.stringify(data));
  return data;
}

// ── Health ────────────────────────────────────────────────────
app.get('/health', async (req, res) => {
  try {
    await db.query('SELECT 1');
    await redisClient.ping();
    res.json({ status: 'healthy', db: 'ok', redis: 'ok', version: process.env.APP_VERSION || '1.0.0' });
  } catch (err) {
    res.status(500).json({ status: 'unhealthy', error: err.message });
  }
});

// ── Sprints ───────────────────────────────────────────────────
app.get('/sprints', async (req, res) => {
  try {
    const data = await withCache('sprints:all', async () => {
      const result = await db.query('SELECT * FROM sprints ORDER BY created_at DESC');
      return result.rows;
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.get('/sprints/:id', async (req, res) => {
  try {
    const data = await withCache(`sprint:${req.params.id}`, async () => {
      const result = await db.query('SELECT * FROM sprints WHERE id = $1', [req.params.id]);
      return result.rows[0];
    });
    if (!data) return res.status(404).json({ error: 'Sprint not found' });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/sprints', async (req, res) => {
  const { name, start_date, end_date, team_id } = req.body;
  try {
    const result = await db.query(
      'INSERT INTO sprints (name, start_date, end_date, team_id) VALUES ($1,$2,$3,$4) RETURNING *',
      [name, start_date, end_date, team_id]
    );
    await redisClient.del('sprints:all');
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Tasks ─────────────────────────────────────────────────────
app.get('/sprints/:id/tasks', async (req, res) => {
  try {
    const data = await withCache(`tasks:sprint:${req.params.id}`, async () => {
      const result = await db.query(
        'SELECT * FROM tasks WHERE sprint_id = $1 ORDER BY created_at ASC',
        [req.params.id]
      );
      return result.rows;
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.post('/tasks', async (req, res) => {
  const { sprint_id, title, type, story_points, assignee_id } = req.body;
  try {
    const result = await db.query(
      'INSERT INTO tasks (sprint_id, title, type, story_points, assignee_id, status) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *',
      [sprint_id, title, type, story_points, assignee_id, 'todo']
    );
    await redisClient.del(`tasks:sprint:${sprint_id}`);
    res.status(201).json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.patch('/tasks/:id', async (req, res) => {
  const { status } = req.body;
  try {
    const result = await db.query(
      'UPDATE tasks SET status=$1, updated_at=NOW() WHERE id=$2 RETURNING *',
      [status, req.params.id]
    );
    if (!result.rows[0]) return res.status(404).json({ error: 'Task not found' });
    // Invalidate cache
    await redisClient.del(`tasks:sprint:${result.rows[0].sprint_id}`);
    res.json(result.rows[0]);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Team Members ──────────────────────────────────────────────
app.get('/team', async (req, res) => {
  try {
    const data = await withCache('team:all', async () => {
      const result = await db.query('SELECT * FROM team_members ORDER BY name ASC');
      return result.rows;
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Velocity ──────────────────────────────────────────────────
app.get('/velocity', async (req, res) => {
  try {
    const data = await withCache('velocity:all', async () => {
      const result = await db.query(`
        SELECT
          s.id, s.name,
          COALESCE(SUM(CASE WHEN t.status='done' THEN t.story_points ELSE 0 END), 0) AS completed_points,
          COALESCE(SUM(t.story_points), 0) AS total_points
        FROM sprints s
        LEFT JOIN tasks t ON t.sprint_id = s.id
        GROUP BY s.id, s.name
        ORDER BY s.created_at ASC
      `);
      return result.rows;
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Burndown ──────────────────────────────────────────────────
app.get('/sprints/:id/burndown', async (req, res) => {
  try {
    const data = await withCache(`burndown:${req.params.id}`, async () => {
      const result = await db.query(`
        SELECT
          DATE(updated_at) as day,
          SUM(story_points) FILTER (WHERE status='done') AS completed
        FROM tasks
        WHERE sprint_id = $1
        GROUP BY DATE(updated_at)
        ORDER BY day ASC
      `, [req.params.id]);
      return result.rows;
    });
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ── Start ─────────────────────────────────────────────────────
app.listen(PORT, () => {
  console.log(`SprintForge API running on port ${PORT}`);
});
