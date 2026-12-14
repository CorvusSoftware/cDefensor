import json
from pathlib import Path
import unittest

from jsonschema import Draft202012Validator, FormatChecker

ROOT = Path(__file__).resolve().parents[2]
SCHEMA = json.loads((ROOT / "contracts/events/member-joined.v1.schema.json").read_text(encoding="utf-8"))
EVENT = json.loads((ROOT / "tests/fixtures/member-joined.v1.json").read_text(encoding="utf-8"))


class MemberJoinedContractTests(unittest.TestCase):
    def setUp(self):
        self.validator = Draft202012Validator(SCHEMA, format_checker=FormatChecker())

    def test_schema_and_round_trip(self):
        Draft202012Validator.check_schema(SCHEMA)
        event = json.loads(json.dumps(EVENT))
        self.validator.validate(event)
        self.assertEqual(event["member_id"], "9007199254740993")
        self.assertGreater(int(event["member_id"]), 2**53)
        self.validator.validate({**event, "member_id": "18446744073709551615"})

    def test_invalid_fields(self):
        cases = {
            "schema_version": [2, "1"],
            "event_id": ["invalid", "00000000-0000-1000-8000-000000000001"],
            "kind": ["message_created"],
            "guild_id": [123, "0", "0123", "123\n", "１２３", "1" * 21, "18446744073709551616", "99999999999999999999"],
            "member_id": [9007199254740993, "-1"],
            "occurred_at": ["2026-02-30T00:00:00Z", "2026-01-01T00:00:00+00:00", "2026-01-01T00:00:00Z\n"],
            "is_bot": ["false", 0],
        }
        for field, values in cases.items():
            for value in values:
                with self.subTest(field=field, value=value):
                    self.assertFalse(self.validator.is_valid({**EVENT, field: value}))

    def test_missing_and_unknown_fields(self):
        for field in EVENT:
            with self.subTest(field=field):
                self.assertFalse(self.validator.is_valid({key: value for key, value in EVENT.items() if key != field}))
        self.assertFalse(self.validator.is_valid({**EVENT, "token": "unexpected"}))


if __name__ == "__main__":
    unittest.main()
