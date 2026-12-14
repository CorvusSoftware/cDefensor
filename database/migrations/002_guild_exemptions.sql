CREATE TABLE guild_exemptions (
    guild_id TEXT NOT NULL REFERENCES guilds(guild_id),
    subject_kind TEXT NOT NULL CHECK (subject_kind IN ('member', 'role', 'channel')),
    subject_id TEXT NOT NULL CHECK (
        length(subject_id) BETWEEN 1 AND 20
        AND instr(subject_id, char(0)) = 0
        AND subject_id NOT GLOB '*[^0-9]*'
        AND substr(subject_id, 1, 1) <> '0'
        AND (length(subject_id) < 20 OR subject_id <= '18446744073709551615')
    ),
    CHECK (subject_kind <> 'role' OR subject_id <> guild_id),
    PRIMARY KEY (guild_id, subject_kind, subject_id)
) STRICT, WITHOUT ROWID;
