CREATE TABLE IF NOT EXISTS editorial_imports (
 workspace_id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 site_id VARCHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 revision VARCHAR(64) NOT NULL,
 previous_settings JSON NOT NULL,
 inventory_gzip MEDIUMBLOB NOT NULL,
 imported_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
 PRIMARY KEY (workspace_id,site_id,revision),
 FOREIGN KEY (workspace_id,site_id) REFERENCES websites(workspace_id,id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
