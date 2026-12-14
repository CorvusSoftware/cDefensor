-- Rebuild the parent and child together inside the existing migration transaction.
ALTER TABLE incident_reviews RENAME TO incident_reviews_v10;
ALTER TABLE member_observations RENAME TO member_observations_v10;

CREATE TABLE member_observations (
    incident_id TEXT PRIMARY KEY NOT NULL CHECK (length(incident_id) = 36),
    decision_id TEXT NOT NULL UNIQUE CHECK (length(decision_id) = 36),
    event_id TEXT NOT NULL UNIQUE REFERENCES member_events(event_id) ON DELETE CASCADE,
    decided_at TEXT NOT NULL CHECK (length(decided_at) = 24),
    recommendation TEXT NOT NULL CHECK (recommendation = 'review'),
    reason_code TEXT NOT NULL CHECK (reason_code IN ('RAID_THRESHOLD_EXCEEDED', 'BOT_ARRIVAL_OBSERVED')),
    observed_members INTEGER NOT NULL CHECK (observed_members BETWEEN 1 AND 10000),
    join_threshold INTEGER NOT NULL CHECK (join_threshold BETWEEN 2 AND 10000),
    window_seconds INTEGER NOT NULL CHECK (window_seconds BETWEEN 1 AND 3600),
    severity TEXT NOT NULL DEFAULT 'unclassified' CHECK (severity IN ('unclassified', 'moderate', 'elevated')),
    CHECK (reason_code <> 'RAID_THRESHOLD_EXCEEDED' OR observed_members = join_threshold),
    CHECK (reason_code <> 'BOT_ARRIVAL_OBSERVED' OR severity = 'unclassified')
) STRICT;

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

INSERT INTO member_observations (incident_id, decision_id, event_id, decided_at, recommendation,
    reason_code, observed_members, join_threshold, window_seconds, severity)
SELECT incident_id, decision_id, event_id, decided_at, recommendation,
    reason_code, observed_members, join_threshold, window_seconds, severity
FROM member_observations_v10;

INSERT INTO incident_reviews (action_id, incident_id, prepared_by, created_at, status, resolved_by, resolved_at)
SELECT action_id, incident_id, prepared_by, created_at, status, resolved_by, resolved_at
FROM incident_reviews_v10;

DROP TABLE incident_reviews_v10;
DROP TABLE member_observations_v10;
