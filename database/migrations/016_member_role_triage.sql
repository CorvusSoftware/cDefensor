ALTER TABLE member_role_observations ADD COLUMN role_mask TEXT
    CHECK (role_mask IS NULL OR (direction = 'add' AND length(role_mask) BETWEEN 1 AND 20
        AND instr(role_mask, char(0)) = 0 AND role_mask NOT GLOB '*[^0-9]*'
        AND (role_mask = '0' OR substr(role_mask, 1, 1) <> '0')
        AND (length(role_mask) < 20 OR role_mask <= '18446744073709551615')));

ALTER TABLE member_role_observations ADD COLUMN severity TEXT NOT NULL DEFAULT 'unclassified'
    CHECK ((role_mask IS NULL AND severity = 'unclassified')
        OR (role_mask IS NOT NULL AND severity IN ('other', 'elevated', 'critical')
            AND (role_mask <> '0' OR severity = 'other')));
