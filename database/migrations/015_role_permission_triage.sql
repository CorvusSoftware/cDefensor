ALTER TABLE role_permission_observations ADD COLUMN severity TEXT NOT NULL DEFAULT 'unclassified'
    CHECK (severity IN ('unclassified', 'other', 'elevated', 'critical'));
