-- ProofChain AI Automation tables.
-- Run on Railway MySQL BEFORE deploying (production has DB_SYNCHRONIZE=false). Safe to run more than once.
-- Mirrors src/modules/ai/models/ai.entities.ts and ai-usage-log.entity.ts.
-- Audit history uses the existing audit_logs table (actions prefixed "ai.").

CREATE TABLE IF NOT EXISTS ai_usage_logs (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  user_id INT NULL,
  feature VARCHAR(30) NOT NULL,
  provider VARCHAR(20) NOT NULL,
  model VARCHAR(60) NOT NULL,
  prompt_tokens INT NOT NULL DEFAULT 0,
  completion_tokens INT NOT NULL DEFAULT 0,
  total_tokens INT NOT NULL DEFAULT 0,
  latency_ms INT NOT NULL DEFAULT 0,
  status VARCHAR(10) NOT NULL,
  error_message VARCHAR(500) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_usage_company_created (company_id, created_at),
  INDEX IDX_ai_usage_user_created (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_conversations (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  user_id INT NOT NULL,
  title VARCHAR(150) NOT NULL DEFAULT 'New conversation',
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_conv_user_updated (user_id, updated_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_messages (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  conversation_id INT NOT NULL,
  role VARCHAR(10) NOT NULL,
  content TEXT NULL,
  tool_calls TEXT NULL,
  total_tokens INT NOT NULL DEFAULT 0,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_msg_conv (conversation_id, id),
  CONSTRAINT FK_ai_msg_conv FOREIGN KEY (conversation_id) REFERENCES ai_conversations(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_tasks (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  user_id INT NULL,
  type VARCHAR(30) NOT NULL,
  status VARCHAR(15) NOT NULL DEFAULT 'queued',
  input TEXT NULL,
  result TEXT NULL,
  error VARCHAR(1000) NULL,
  attempts INT NOT NULL DEFAULT 0,
  started_at DATETIME NULL,
  finished_at DATETIME NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_task_company_created (company_id, created_at),
  INDEX IDX_ai_task_status_created (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_workflows (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  name VARCHAR(120) NOT NULL,
  event VARCHAR(40) NOT NULL,
  is_active TINYINT NOT NULL DEFAULT 1,
  created_by INT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_wf_company_event (company_id, event, is_active)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_workflow_steps (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workflow_id INT NOT NULL,
  step_order INT NOT NULL,
  action VARCHAR(30) NOT NULL,
  config TEXT NULL,
  INDEX IDX_ai_step_wf (workflow_id, step_order),
  CONSTRAINT FK_ai_step_wf FOREIGN KEY (workflow_id) REFERENCES ai_workflows(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_workflow_logs (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  workflow_id INT NOT NULL,
  company_id INT NULL,
  task_id INT NULL,
  event VARCHAR(40) NOT NULL,
  event_payload TEXT NULL,
  status VARCHAR(15) NOT NULL,
  step_results TEXT NULL,
  error VARCHAR(1000) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at DATETIME NULL,
  INDEX IDX_ai_wflog_wf_created (workflow_id, created_at),
  INDEX IDX_ai_wflog_company_created (company_id, created_at),
  CONSTRAINT FK_ai_wflog_wf FOREIGN KEY (workflow_id) REFERENCES ai_workflows(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_approvals (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  workflow_log_id INT NULL,
  action VARCHAR(40) NOT NULL,
  title VARCHAR(200) NOT NULL,
  payload TEXT NULL,
  status VARCHAR(15) NOT NULL DEFAULT 'pending',
  decided_by INT NULL,
  decided_at DATETIME NULL,
  note VARCHAR(500) NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_appr_company_status (company_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_documents (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  uploaded_by INT NOT NULL,
  document_key VARCHAR(64) NOT NULL,
  version INT NOT NULL DEFAULT 1,
  title VARCHAR(200) NOT NULL,
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  size_bytes INT NOT NULL,
  sha256 VARCHAR(64) NOT NULL,
  storage_path VARCHAR(300) NOT NULL,
  delivery_id INT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE INDEX UQ_ai_doc_key_version (company_id, document_key, version)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_document_analysis (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NOT NULL,
  document_id INT NOT NULL,
  compared_document_id INT NULL,
  kind VARCHAR(15) NOT NULL,
  summary TEXT NULL,
  findings TEXT NULL,
  integrity TEXT NULL,
  risk_level VARCHAR(10) NULL,
  task_id INT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_da_doc (document_id),
  INDEX IDX_ai_da_company_created (company_id, created_at),
  CONSTRAINT FK_ai_da_doc FOREIGN KEY (document_id) REFERENCES ai_documents(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_insights (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  created_by INT NULL,
  kind VARCHAR(40) NOT NULL,
  title VARCHAR(200) NOT NULL,
  metrics TEXT NULL,
  narrative TEXT NULL,
  recommendations TEXT NULL,
  period_start DATETIME NULL,
  period_end DATETIME NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_ins_company_kind (company_id, kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_predictions (
  id INT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  company_id INT NULL,
  kind VARCHAR(40) NOT NULL,
  subject_type VARCHAR(30) NULL,
  subject_id INT NULL,
  score INT NOT NULL,
  level VARCHAR(10) NOT NULL,
  evidence TEXT NULL,
  explanation TEXT NULL,
  created_at DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX IDX_ai_pred_company_kind (company_id, kind, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
