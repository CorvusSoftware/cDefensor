CREATE TABLE incident_reviews (
    action_id TEXT PRIMARY KEY NOT NULL CHECK (length(action_id) = 36),
    incident_id TEXT NOT NULL UNIQUE REFERENCES member_observations(incident_id) ON DELETE CASCADE,
    prepared_by TEXT NOT NULL,
    created_at TEXT NOT NULL CHECK (length(created_at) = 24),
    status TEXT NOT NULL CHECK (status IN ('pending', 'succeeded', 'cancelled')),
    resolved_by TEXT,
    resolved_at TEXT,
    CHECK (
        (status = 'pending' AND resolved_by IS NULL AND resolved_at IS NULL)
        OR (status IN ('succeeded', 'cancelled') AND resolved_by IS NOT NULL
            AND resolved_at IS NOT NULL AND length(resolved_at) = 24 AND resolved_at >= created_at)
    )
) STRICT;
