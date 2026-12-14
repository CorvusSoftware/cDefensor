CREATE TABLE member_policies (
    guild_id TEXT PRIMARY KEY NOT NULL REFERENCES guilds(guild_id),
    policy_revision INTEGER NOT NULL DEFAULT 1 CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
    raid_mode TEXT NOT NULL DEFAULT 'disabled' CHECK (raid_mode IN ('disabled', 'observe')),
    join_threshold INTEGER NOT NULL DEFAULT 10 CHECK (join_threshold BETWEEN 2 AND 10000),
    window_seconds INTEGER NOT NULL DEFAULT 60 CHECK (window_seconds BETWEEN 1 AND 3600)
) STRICT;

INSERT INTO member_policies (guild_id) SELECT guild_id FROM guilds;

CREATE TRIGGER guild_member_policy_default AFTER INSERT ON guilds
BEGIN
    INSERT INTO member_policies (guild_id) VALUES (NEW.guild_id);
END;
