CREATE INDEX member_events_policy_window ON member_events (guild_id, policy_revision, occurred_at, member_id);

-- A review proposal and its incident share one row and inherit the event context.
CREATE TABLE member_observations (
    incident_id TEXT PRIMARY KEY NOT NULL CHECK (length(incident_id) = 36),
    decision_id TEXT NOT NULL UNIQUE CHECK (length(decision_id) = 36),
    event_id TEXT NOT NULL UNIQUE REFERENCES member_events(event_id) ON DELETE CASCADE,
    decided_at TEXT NOT NULL CHECK (length(decided_at) = 24),
    recommendation TEXT NOT NULL CHECK (recommendation = 'review'),
    reason_code TEXT NOT NULL CHECK (reason_code = 'RAID_THRESHOLD_EXCEEDED'),
    observed_members INTEGER NOT NULL CHECK (observed_members BETWEEN 2 AND 10000),
    join_threshold INTEGER NOT NULL CHECK (join_threshold BETWEEN 2 AND 10000),
    window_seconds INTEGER NOT NULL CHECK (window_seconds BETWEEN 1 AND 3600),
    CHECK (observed_members = join_threshold)
) STRICT;
