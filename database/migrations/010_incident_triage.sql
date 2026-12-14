ALTER TABLE member_observations ADD COLUMN severity TEXT NOT NULL DEFAULT 'unclassified'
    CHECK (severity IN ('unclassified', 'moderate', 'elevated'));
