CREATE TABLE role_permission_observations (
    observation_id TEXT PRIMARY KEY NOT NULL CHECK (length(observation_id) = 36),
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    role_id TEXT NOT NULL,
    observed_ms INTEGER NOT NULL CHECK (observed_ms >= 0),
    policy_revision INTEGER NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
    before_mask TEXT NOT NULL,
    after_mask TEXT NOT NULL,
    CHECK (before_mask <> after_mask),
    UNIQUE (guild_id, role_id, observed_ms, before_mask, after_mask)
) STRICT;

CREATE INDEX role_observations_expiry ON role_permission_observations (observed_ms);
CREATE INDEX role_observations_target ON role_permission_observations (guild_id, role_id, observed_ms);
