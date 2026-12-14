CREATE TABLE member_events (
    event_id TEXT PRIMARY KEY NOT NULL CHECK (length(event_id) = 36),
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    member_id TEXT NOT NULL CHECK (
        length(member_id) BETWEEN 1 AND 20
        AND instr(member_id, char(0)) = 0
        AND member_id NOT GLOB '*[^0-9]*'
        AND substr(member_id, 1, 1) <> '0'
        AND (length(member_id) < 20 OR member_id <= '18446744073709551615')
    ),
    occurred_at TEXT NOT NULL CHECK (length(occurred_at) = 24),
    is_bot INTEGER NOT NULL CHECK (is_bot IN (0, 1)),
    policy_revision INTEGER NOT NULL CHECK (policy_revision BETWEEN 1 AND 9007199254740991),
    UNIQUE (guild_id, member_id, occurred_at)
) STRICT;

CREATE INDEX member_events_retention ON member_events (occurred_at);
