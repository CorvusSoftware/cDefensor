CREATE TABLE guilds (
    guild_id TEXT PRIMARY KEY NOT NULL CHECK (
        length(guild_id) BETWEEN 1 AND 20
        AND instr(guild_id, char(0)) = 0
        AND guild_id NOT GLOB '*[^0-9]*'
        AND substr(guild_id, 1, 1) <> '0'
        AND (length(guild_id) < 20 OR guild_id <= '18446744073709551615')
    )
) STRICT;
