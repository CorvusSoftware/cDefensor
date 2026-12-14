package snapshot

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"time"
	"unicode/utf8"
)

const MaxBytes = 512 * 1024

var (
	ErrInvalid  = errors.New("INVALID_SNAPSHOT")
	ErrTooLarge = errors.New("PAYLOAD_TOO_LARGE")
	uuidV4      = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$`)
)

type Receipt struct {
	SchemaVersion int    `json:"schema_version"`
	GuildID       string `json:"guild_id"`
	RoleCount     int    `json:"role_count"`
	SHA256        string `json:"sha256"`
}

type document struct {
	SchemaVersion int               `json:"schema_version"`
	SnapshotID    string            `json:"snapshot_id"`
	GuildID       string            `json:"guild_id"`
	CapturedAt    string            `json:"captured_at"`
	Roles         []json.RawMessage `json:"roles"`
}

type role struct {
	ID          string `json:"role_id"`
	Name        string `json:"name"`
	Permissions string `json:"permissions"`
	Position    int    `json:"position"`
	Managed     bool   `json:"managed"`
}

// Require exact, non-null, unique keys before decoding into a typed struct.
func decodeObject(raw []byte, target any, fields ...string) error {
	d := json.NewDecoder(bytes.NewReader(raw))
	if token, err := d.Token(); err != nil || token != json.Delim('{') {
		return ErrInvalid
	}
	allowed := make(map[string]bool, len(fields))
	for _, field := range fields {
		allowed[field] = true
	}
	for d.More() {
		token, err := d.Token()
		key, ok := token.(string)
		if err != nil || !ok || !allowed[key] {
			return ErrInvalid
		}
		delete(allowed, key)
		var value json.RawMessage
		if d.Decode(&value) != nil || bytes.Equal(value, []byte("null")) {
			return ErrInvalid
		}
	}
	if token, err := d.Token(); err != nil || token != json.Delim('}') || len(allowed) != 0 {
		return ErrInvalid
	}
	if _, err := d.Token(); err != io.EOF {
		return ErrInvalid
	}
	if json.Unmarshal(raw, target) != nil {
		return ErrInvalid
	}
	return nil
}

func decimal(value string, allowZero bool) bool {
	n, err := strconv.ParseUint(value, 10, 64)
	return err == nil && (allowZero || n != 0) && strconv.FormatUint(n, 10) == value
}

func utcDate(value string) bool {
	layout := "2006-01-02T15:04:05Z"
	if len(value) == 24 {
		layout = "2006-01-02T15:04:05.000Z"
	}
	t, err := time.Parse(layout, value)
	return err == nil && t.Year() > 0 && t.Format(layout) == value
}

// encoding/json replaces unpaired UTF-16 escapes; reject them before decoding.
func validUnicode(raw []byte) bool {
	if !utf8.Valid(raw) {
		return false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] != '\\' {
			continue
		}
		i++
		if i >= len(raw) {
			return false
		}
		if raw[i] != 'u' {
			continue
		}
		if i+4 >= len(raw) {
			return false
		}
		unit, err := strconv.ParseUint(string(raw[i+1:i+5]), 16, 16)
		if err != nil || unit >= 0xdc00 && unit <= 0xdfff {
			return false
		}
		i += 4
		if unit >= 0xd800 && unit <= 0xdbff {
			if i+6 >= len(raw) || raw[i+1] != '\\' || raw[i+2] != 'u' {
				return false
			}
			low, err := strconv.ParseUint(string(raw[i+3:i+7]), 16, 16)
			if err != nil || low < 0xdc00 || low > 0xdfff {
				return false
			}
			i += 6
		}
	}
	return true
}

func Validate(raw []byte) (Receipt, error) {
	if len(raw) > MaxBytes {
		return Receipt{}, ErrTooLarge
	}
	if !validUnicode(raw) {
		return Receipt{}, ErrInvalid
	}
	var doc document
	if decodeObject(raw, &doc, "schema_version", "snapshot_id", "guild_id", "captured_at", "roles") != nil ||
		doc.SchemaVersion != 1 || !uuidV4.MatchString(doc.SnapshotID) || !decimal(doc.GuildID, false) ||
		!utcDate(doc.CapturedAt) || len(doc.Roles) < 1 || len(doc.Roles) > 250 {
		return Receipt{}, ErrInvalid
	}
	seen := make(map[string]struct{}, len(doc.Roles))
	for _, item := range doc.Roles {
		var r role
		if decodeObject(item, &r, "role_id", "name", "permissions", "position", "managed") != nil ||
			!decimal(r.ID, false) || !decimal(r.Permissions, true) || utf8.RuneCountInString(r.Name) < 1 ||
			utf8.RuneCountInString(r.Name) > 100 || r.Position < 0 || r.Position > 1000 {
			return Receipt{}, ErrInvalid
		}
		if _, exists := seen[r.ID]; exists {
			return Receipt{}, ErrInvalid
		}
		seen[r.ID] = struct{}{}
		if r.ID == doc.GuildID && (r.Name != "@everyone" || r.Position != 0 || r.Managed) {
			return Receipt{}, ErrInvalid
		}
	}
	if _, exists := seen[doc.GuildID]; !exists {
		return Receipt{}, ErrInvalid
	}
	return Receipt{1, doc.GuildID, len(doc.Roles), fmt.Sprintf("%x", sha256.Sum256(raw))}, nil
}
