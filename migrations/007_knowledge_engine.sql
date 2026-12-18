CREATE TABLE IF NOT EXISTS knowledge_index (
  workspace_id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  site_id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  digest BINARY(32) NOT NULL,
  url VARCHAR(2048) NOT NULL,
  cluster VARCHAR(60) NOT NULL,
  priority TINYINT NOT NULL,
  modified VARCHAR(50) DEFAULT NULL,
  due_at BIGINT NOT NULL DEFAULT 0,
  checked_at BIGINT DEFAULT NULL,
  last_error VARCHAR(300),
  body MEDIUMTEXT,
  document JSON,
  PRIMARY KEY (workspace_id,site_id,digest),
  KEY pending (workspace_id,site_id,priority,due_at),
  KEY clusters (workspace_id,site_id,cluster,checked_at),
  FULLTEXT KEY terms (body),
  FOREIGN KEY (workspace_id,site_id) REFERENCES websites(workspace_id,id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS knowledge_edges (
  workspace_id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  site_id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  source_hash BINARY(32) NOT NULL,
  target_hash BINARY(32) NOT NULL,
  PRIMARY KEY (workspace_id,site_id,source_hash,target_hash),
  KEY inbound (workspace_id,site_id,target_hash),
  FOREIGN KEY (workspace_id,site_id) REFERENCES websites(workspace_id,id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
