ALTER TABLE member_policies ADD COLUMN bot_allowlist_enabled INTEGER NOT NULL DEFAULT 0
    CHECK (bot_allowlist_enabled IN (0, 1));

CREATE TABLE guild_allowed_bots (
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    bot_id TEXT NOT NULL CHECK (
        length(bot_id) BETWEEN 1 AND 20
        AND instr(bot_id, char(0)) = 0
        AND bot_id NOT GLOB '*[^0-9]*'
        AND substr(bot_id, 1, 1) <> '0'
        AND (length(bot_id) < 20 OR bot_id <= '18446744073709551615')
    ),
    PRIMARY KEY (guild_id, bot_id)
) STRICT, WITHOUT ROWID;

ALTER TABLE member_observations ADD COLUMN bot_policy_status TEXT NOT NULL DEFAULT 'not_evaluated'
    CHECK (bot_policy_status IN ('not_evaluated', 'listed', 'unlisted'));
