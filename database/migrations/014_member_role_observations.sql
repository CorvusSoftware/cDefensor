CREATE TABLE member_role_observations (
    observation_id TEXT PRIMARY KEY NOT NULL CHECK (length(observation_id) = 36),
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    member_id TEXT NOT NULL,
    role_id TEXT NOT NULL,
    joined_ms INTEGER NOT NULL CHECK (joined_ms >= 0),
    observed_ms INTEGER NOT NULL CHECK (observed_ms >= joined_ms),
    policy_revision INTEGER NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
    direction TEXT NOT NULL CHECK (direction IN ('add', 'remove')),
    CHECK (guild_id <> role_id),
    UNIQUE (guild_id, member_id, role_id, joined_ms, observed_ms, direction)
) STRICT;

CREATE INDEX member_role_observations_expiry ON member_role_observations (observed_ms);
CREATE INDEX member_role_observations_target ON member_role_observations (guild_id, member_id, observed_ms);
