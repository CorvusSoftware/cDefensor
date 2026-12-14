CREATE TABLE quarantine_plans (
    plan_id TEXT PRIMARY KEY NOT NULL CHECK (length(plan_id) = 36),
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    channel_id TEXT NOT NULL,
    member_id TEXT NOT NULL,
    prepared_by TEXT NOT NULL,
    created_ms INTEGER NOT NULL CHECK (created_ms >= 0),
    before_allow TEXT,
    before_deny TEXT,
    planned_allow TEXT NOT NULL,
    planned_deny TEXT NOT NULL,
    CHECK ((before_allow IS NULL) = (before_deny IS NULL)),
    UNIQUE (guild_id, channel_id, member_id)
) STRICT;

CREATE INDEX quarantine_plans_expiry ON quarantine_plans (created_ms);
