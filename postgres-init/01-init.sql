-- SprintForge Database Schema
-- Run on first boot via postgres initdb scripts

-- ── Extensions ─────────────────────────────────────────────
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- ── Tables ─────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS team_members (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        VARCHAR(100) NOT NULL,
  role        VARCHAR(100),
  initials    VARCHAR(5),
  avatar_color VARCHAR(20),
  created_at  TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS sprints (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  name        VARCHAR(100) NOT NULL,
  status      VARCHAR(20) DEFAULT 'planned',  -- planned | active | completed
  start_date  DATE NOT NULL,
  end_date    DATE NOT NULL,
  team_id     UUID,
  created_at  TIMESTAMP DEFAULT NOW(),
  updated_at  TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
  id            UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  sprint_id     UUID REFERENCES sprints(id) ON DELETE CASCADE,
  title         TEXT NOT NULL,
  type          VARCHAR(20) DEFAULT 'feat',   -- feat | bug | ops | chore
  status        VARCHAR(20) DEFAULT 'todo',   -- todo | in_progress | review | done | blocked
  story_points  INT DEFAULT 1,
  assignee_id   UUID REFERENCES team_members(id),
  created_at    TIMESTAMP DEFAULT NOW(),
  updated_at    TIMESTAMP DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS deployments (
  id          UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  service     VARCHAR(100) NOT NULL,
  version     VARCHAR(50),
  environment VARCHAR(20) DEFAULT 'prod',
  status      VARCHAR(20) DEFAULT 'success',  -- success | failed | rollback
  commit_sha  VARCHAR(12),
  commit_msg  TEXT,
  deployed_by VARCHAR(50) DEFAULT 'argocd',
  deployed_at TIMESTAMP DEFAULT NOW()
);

-- ── Indexes ────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_tasks_sprint_id ON tasks(sprint_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status    ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee  ON tasks(assignee_id);
CREATE INDEX IF NOT EXISTS idx_deployments_env ON deployments(environment);

-- ── Seed Data ──────────────────────────────────────────────

INSERT INTO team_members (id, name, role, initials, avatar_color) VALUES
  ('a1000000-0000-0000-0000-000000000001', 'Rania K.',  'DevOps Lead',    'RK', '#00d4ff'),
  ('a1000000-0000-0000-0000-000000000002', 'Hamza M.',  'Platform Eng.',  'HM', '#a78bfa'),
  ('a1000000-0000-0000-0000-000000000003', 'Sara A.',   'Backend Dev',    'SA', '#00ff9d'),
  ('a1000000-0000-0000-0000-000000000004', 'Ali J.',    'SRE',            'AJ', '#ff6b35')
ON CONFLICT DO NOTHING;

INSERT INTO sprints (id, name, status, start_date, end_date) VALUES
  ('b1000000-0000-0000-0000-000000000001', 'Sprint 19', 'completed', '2025-10-06', '2025-10-24'),
  ('b1000000-0000-0000-0000-000000000002', 'Sprint 20', 'completed', '2025-10-27', '2025-11-14'),
  ('b1000000-0000-0000-0000-000000000003', 'Sprint 21', 'completed', '2025-11-17', '2025-12-05'),
  ('b1000000-0000-0000-0000-000000000004', 'Sprint 22', 'completed', '2025-12-08', '2025-12-26'),
  ('b1000000-0000-0000-0000-000000000005', 'Sprint 23', 'completed', '2026-01-06', '2026-01-24'),
  ('b1000000-0000-0000-0000-000000000006', 'Sprint 24', 'active',    '2026-03-03', '2026-03-21')
ON CONFLICT DO NOTHING;

INSERT INTO tasks (sprint_id, title, type, status, story_points, assignee_id) VALUES
  ('b1000000-0000-0000-0000-000000000006', 'Implement GitOps pipeline with ArgoCD auto-sync',   'ops',   'in_progress', 8,  'a1000000-0000-0000-0000-000000000001'),
  ('b1000000-0000-0000-0000-000000000006', 'Terraform EKS cluster provisioning (eu-west-1)',    'ops',   'done',        13, 'a1000000-0000-0000-0000-000000000002'),
  ('b1000000-0000-0000-0000-000000000006', 'Build burndown analytics microservice (Node.js)',   'feat',  'in_progress', 5,  'a1000000-0000-0000-0000-000000000003'),
  ('b1000000-0000-0000-0000-000000000006', 'Redis cache layer for session data',                'feat',  'done',        3,  'a1000000-0000-0000-0000-000000000004'),
  ('b1000000-0000-0000-0000-000000000006', 'Worker service Dockerfile build failing',           'bug',   'blocked',     2,  'a1000000-0000-0000-0000-000000000002'),
  ('b1000000-0000-0000-0000-000000000006', 'PostgreSQL Helm chart values for prod namespace',   'ops',   'todo',        5,  NULL)
ON CONFLICT DO NOTHING;

INSERT INTO deployments (service, version, environment, status, commit_sha, commit_msg, deployed_by) VALUES
  ('frontend',    'v2.14.1', 'prod',    'success',  'a3f7d12', 'feat: dashboard burndown chart',   'argocd'),
  ('worker',      'v1.8.4',  'prod',    'success',  'bc91e45', 'fix: redis connection timeout',    'argocd'),
  ('worker',      'v1.8.3',  'prod',    'rollback', '7fa22c0', 'rollback: crash loop detected',    'argocd'),
  ('backend-api', 'v3.2.0',  'staging', 'success',  '4d8ac11', 'feat: sprint analytics endpoint',  'argocd'),
  ('postgres',    '14.2',    'prod',    'success',  NULL,      'Helm release upgrade replicas 1→2','terraform')
ON CONFLICT DO NOTHING;
