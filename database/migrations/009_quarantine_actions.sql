ALTER TABLE quarantine_plans ADD COLUMN joined_at TEXT;
ALTER TABLE quarantine_plans ADD COLUMN policy_revision INTEGER CHECK (policy_revision BETWEEN 1 AND 9007199254740991);

CREATE TABLE quarantine_actions (
    action_id TEXT PRIMARY KEY NOT NULL CHECK (length(action_id) = 36),
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    channel_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    joined_at TEXT NOT NULL CHECK (length(joined_at) = 24),
    policy_revision INTEGER NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
    before_allow TEXT,
    before_deny TEXT,
    planned_allow TEXT NOT NULL,
    planned_deny TEXT NOT NULL,
    applied_by TEXT NOT NULL,
    created_ms INTEGER NOT NULL,
    release_by TEXT,
    release_ms INTEGER,
    updated_by TEXT NOT NULL,
    updated_ms INTEGER NOT NULL CHECK (updated_ms >= created_ms),
    status TEXT NOT NULL CHECK (status IN ('apply_unknown', 'applied', 'release_unknown', 'released', 'failed', 'reconciled')),
    CHECK ((before_allow IS NULL) = (before_deny IS NULL)),
    CHECK ((release_by IS NULL) = (release_ms IS NULL)),
    CHECK (status NOT IN ('release_unknown', 'released') OR release_by IS NOT NULL)
) STRICT;

CREATE UNIQUE INDEX quarantine_actions_active_target
ON quarantine_actions (guild_id, channel_id, member_id)
WHERE status IN ('apply_unknown', 'applied', 'release_unknown');
