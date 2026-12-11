-- RelayLens API D1 schema (idempotent)
CREATE TABLE IF NOT EXISTS batches(
  id TEXT PRIMARY KEY,
  site TEXT NOT NULL,
  task TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ok INTEGER NOT NULL,
  summary TEXT
);
CREATE INDEX IF NOT EXISTS idx_batches_site ON batches(site, started_at DESC);

CREATE TABLE IF NOT EXISTS rounds(
  batch_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  model TEXT,
  in_tok INTEGER, cached_tok INTEGER, out_tok INTEGER,
  should_cost REAL, actual_cost REAL, ttft_ms INTEGER,
  PRIMARY KEY(batch_id, seq)
);

-- only SHA-256 of keys stored, plaintext never persisted
CREATE TABLE IF NOT EXISTS keys(
  hash TEXT PRIMARY KEY,
  tier TEXT NOT NULL DEFAULT 'free',
  trial_until TEXT,
  email TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS usage(
  subject TEXT NOT NULL,
  minute TEXT NOT NULL,
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(subject, minute)
);

CREATE TABLE IF NOT EXISTS webhooks(
  id TEXT PRIMARY KEY,
  url TEXT NOT NULL,
  topics TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS meta(
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- ===== 账号 / 评论 / 认领 / 收录队列(2026-10-11) =====
CREATE TABLE IF NOT EXISTS users(
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,          -- 'email' | 'github'
  identity TEXT NOT NULL,          -- 邮箱或 GitHub 用户 id
  display TEXT,                    -- 评论展示昵称(可为空=匿名)
  created_at TEXT NOT NULL,
  UNIQUE(provider, identity)
);

CREATE TABLE IF NOT EXISTS sessions(
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_codes(
  email TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

-- 邮箱+密码注册(2026-11-09 用户拍板):独立凭据表,不改已上线的 users 表结构。
-- 只存 PBKDF2-SHA256 派生值 + 每账号随机盐;明文密码绝不落库、绝不进日志。
CREATE TABLE IF NOT EXISTS credentials(
  email TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_credentials_user ON credentials(user_id);

-- 注册邮箱验证码(2026-11-09 用户要求:注册改两步,先验邮箱所有权再建号)。
-- 与登录验证码 email_codes 分表:同一邮箱的两种用途互不串码,也不改已上线表结构。
CREATE TABLE IF NOT EXISTS register_codes(
  email TEXT PRIMARY KEY,
  code TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0
);

-- ===== 管理后台:站点运营设置覆盖层(2026-11-09) =====
-- 只放人工声明/展示/探针草稿字段;sites.json 的实测字段一律不进这些表,
-- 后台改不到评分/价格/延迟,避免「一个数字一个证据」的链路被人为改写。
CREATE TABLE IF NOT EXISTS site_settings(
  site TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT 'admin'
);
-- 字段级变更日志:每次保存逐字段 diff,谁改了什么、改前改后都能回溯
CREATE TABLE IF NOT EXISTS site_setting_changes(
  id TEXT PRIMARY KEY,
  site TEXT NOT NULL,
  field TEXT NOT NULL,
  old_value TEXT,
  new_value TEXT,
  changed_at TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'admin'
);
CREATE INDEX IF NOT EXISTS idx_site_changes_site ON site_setting_changes(site, changed_at DESC);

-- 审核动作历史:通过/驳回/批量/保存设置均留痕(先审后发与运营变更的审计链)
CREATE TABLE IF NOT EXISTS admin_actions(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL,
  actor TEXT NOT NULL DEFAULT 'admin'
);
CREATE INDEX IF NOT EXISTS idx_admin_actions_time ON admin_actions(created_at DESC);

-- 后台键值配置(驳回理由模板等)
CREATE TABLE IF NOT EXISTS admin_config(
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- 新站自动接入队列(2026-11-10):后台只填「网址 / Base URL / API Key」三字段,
-- 明文 key 绝不落库(AES-256-GCM 密文),由本机 agent 领取后写进 probe/config/secrets/sites.env。
CREATE TABLE IF NOT EXISTS onboard_sites(
  id TEXT PRIMARY KEY,
  website TEXT NOT NULL,
  base_url TEXT NOT NULL,
  key_enc TEXT NOT NULL,
  site_name TEXT,
  parser TEXT,
  status TEXT NOT NULL DEFAULT 'pending',   -- pending | claimed | applied | failed
  created_at TEXT NOT NULL,
  applied_at TEXT,
  last_error TEXT
);
CREATE INDEX IF NOT EXISTS idx_onboard_status ON onboard_sites(status, created_at DESC);

-- 用户评论:先审后发;一人一站一评(可更新,更新后重新进入待审)
CREATE TABLE IF NOT EXISTS reviews(
  id TEXT PRIMARY KEY,
  site TEXT NOT NULL,
  user_id TEXT NOT NULL,
  stars INTEGER NOT NULL,          -- 自由五星 1-5
  text TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | published | rejected
  created_at TEXT NOT NULL,
  reviewed_at TEXT,
  reject_reason TEXT,
  station_reply TEXT,
  replied_at TEXT,
  UNIQUE(site, user_id)
);
CREATE INDEX IF NOT EXISTS idx_reviews_site ON reviews(site, status);

-- 收录申请队列(对接 probe onboard 管线,payload 为 schema v1.0.0)
CREATE TABLE IF NOT EXISTS submissions(
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'onboarding',
  payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  decided_at TEXT,
  decision_reason TEXT
);

-- 站点认领:token 放域名 /.well-known/relaylens-claim.txt 自动验证 + 管理员复核
CREATE TABLE IF NOT EXISTS claims(
  id TEXT PRIMARY KEY,
  site TEXT NOT NULL,
  user_id TEXT NOT NULL,
  domain TEXT NOT NULL,
  token TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',  -- pending | verified | rejected
  created_at TEXT NOT NULL,
  verified_at TEXT
);