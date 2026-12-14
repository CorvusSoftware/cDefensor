CREATE TABLE manual_timeouts (
    action_id TEXT PRIMARY KEY NOT NULL,
    incident_id TEXT NOT NULL UNIQUE,
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    member_id TEXT NOT NULL,
    joined_at TEXT NOT NULL,
    policy_revision INTEGER NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
    prepared_by TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    previous_until TEXT,
    requested_until TEXT,
    status TEXT NOT NULL CHECK (status IN ('pending', 'failed', 'unknown', 'succeeded', 'reconciled')),
    resolved_by TEXT,
    resolved_ms INTEGER,
    outcome TEXT CHECK (outcome IN ('EXPIRED', 'REJECTED', 'MATCHED', 'UNCONFIRMED')),
    CHECK ((status = 'pending' AND requested_until IS NULL AND outcome IS NULL AND resolved_by IS NULL AND resolved_ms IS NULL)
        OR (status = 'unknown' AND requested_until IS NOT NULL AND outcome IS NULL AND resolved_by IS NULL AND resolved_ms IS NULL)
        OR (status = 'failed' AND outcome IS NOT NULL AND outcome = 'EXPIRED' AND requested_until IS NULL
            AND resolved_by IS NULL AND resolved_ms IS NOT NULL AND resolved_ms >= created_ms)
        OR (status IN ('succeeded', 'failed', 'reconciled') AND requested_until IS NOT NULL
            AND resolved_by IS NOT NULL AND resolved_ms IS NOT NULL AND resolved_ms >= created_ms AND outcome IS NOT NULL
            AND ((status = 'succeeded' AND outcome = 'MATCHED') OR (status = 'failed' AND outcome = 'REJECTED')
                OR (status = 'reconciled' AND outcome IN ('MATCHED', 'UNCONFIRMED')))))
) STRICT;

CREATE UNIQUE INDEX manual_timeout_unresolved_member
ON manual_timeouts (guild_id, member_id) WHERE status IN ('pending', 'unknown');
