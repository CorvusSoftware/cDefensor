-- Only newly received, early deliveries are scheduled. Never replay historical events.
CREATE TABLE deferred_member_observations (
    event_id TEXT PRIMARY KEY NOT NULL REFERENCES member_events(event_id) ON DELETE CASCADE,
    due_at TEXT NOT NULL CHECK (length(due_at) = 24)
) STRICT;

CREATE INDEX deferred_member_due ON deferred_member_observations (due_at, event_id);
