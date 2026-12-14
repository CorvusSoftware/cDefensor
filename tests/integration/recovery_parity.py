"""Differential checks against the canonical schema, using the real Go executable."""
import copy
import hashlib
import json
import subprocess
import unittest

from jsonschema import Draft202012Validator, FormatChecker
from test_member_action_flow import FOUNDATIONS, REGISTRY, ROOT, SCHEMAS

BINARY = ROOT / "tools/recovery/dist/recovery"
SNAPSHOT = FOUNDATIONS["snapshot"]
VALIDATOR = Draft202012Validator(
    SCHEMAS["snapshot"], registry=REGISTRY, format_checker=FormatChecker()
)


class RecoveryParityTests(unittest.TestCase):
    def assert_case(self, value, semantic_rejection=False):
        payload = json.dumps(value, ensure_ascii=True, separators=(",", ":")).encode("ascii")
        expected = VALIDATOR.is_valid(value) and not semantic_rejection
        result = subprocess.run(
            [str(BINARY)], input=payload, capture_output=True, timeout=5, check=False
        )
        self.assertEqual(result.returncode, 0 if expected else 1)
        if expected:
            self.assertEqual(json.loads(result.stdout), {
                "schema_version": 1,
                "guild_id": value["guild_id"],
                "role_count": len(value["roles"]),
                "sha256": hashlib.sha256(payload).hexdigest(),
            })
            self.assertEqual(result.stderr, b"")
        else:
            self.assertEqual(result.stdout, b"")
            self.assertEqual(result.stderr.strip(), b"INVALID_SNAPSHOT")

    def test_document_fields(self):
        self.assert_case(SNAPSHOT)
        for key in SNAPSHOT:
            with self.subTest(missing=key):
                self.assert_case({k: v for k, v in SNAPSHOT.items() if k != key})
        mutations = {
            "schema_version": [None, False, 0, 2, "1"],
            "snapshot_id": [None, "", "invalid", "00000000-0000-1000-8000-000000000005"],
            "guild_id": [None, 42, "0", "0123", "18446744073709551616"],
            "captured_at": [None, "2024-02-29T23:59:59Z", "2024-02-29T23:59:59.999Z",
                            "2025-02-29T00:00:00Z", "2026-01-01T00:00:00+00:00",
                            "2026-01-01T00:00:00Z\n"],
            "roles": [None, {}, []],
        }
        for key, values in mutations.items():
            for value in values:
                with self.subTest(field=key, value=value):
                    self.assert_case({**SNAPSHOT, key: value})
        self.assert_case({**SNAPSHOT, "unexpected": True})

    def test_role_fields(self):
        mutations = {
            "role_id": [None, 42, "0", "01", "1", "9007199254740993",
                        "18446744073709551615", "18446744073709551616", "１２３"],
            "name": [None, "", "é", "🛡", "🛡" * 100, "🛡" * 101, "a" * 100, "a" * 101],
            "permissions": [None, 0, "0", "00", "-1", "1", "9007199254740993",
                            "18446744073709551615", "18446744073709551616", "1\n"],
            "position": [None, False, -1, 0, 1, 1000, 1001, "1"],
            "managed": [None, False, True, 0, "false"],
        }
        for key, values in mutations.items():
            for value in values:
                with self.subTest(field=key, value=value):
                    document = copy.deepcopy(SNAPSHOT)
                    document["roles"][1][key] = value
                    self.assert_case(document)
        for key in SNAPSHOT["roles"][1]:
            with self.subTest(missing=key):
                document = copy.deepcopy(SNAPSHOT)
                del document["roles"][1][key]
                self.assert_case(document)
        document = copy.deepcopy(SNAPSHOT)
        document["roles"][1]["unexpected"] = True
        self.assert_case(document)

    def test_role_collection_and_semantic_constraints(self):
        roles = [SNAPSHOT["roles"][0]]
        for index in range(249):
            roles.append({**SNAPSHOT["roles"][1],
                          "role_id": str(9007199254740994 + index), "position": index + 1})
        self.assert_case({**SNAPSHOT, "roles": roles})
        self.assert_case({**SNAPSHOT, "roles": roles + [
            {**roles[-1], "role_id": "18446744073709551615"}
        ]})
        # These structurally valid cases are intentionally stricter in Recovery.
        for invalid in (
            {**SNAPSHOT, "roles": [SNAPSHOT["roles"][1]]},
            {**SNAPSHOT, "roles": [*SNAPSHOT["roles"], SNAPSHOT["roles"][1]]},
            {**SNAPSHOT, "roles": [{**SNAPSHOT["roles"][0], "managed": True}]},
            {**SNAPSHOT, "roles": [{**SNAPSHOT["roles"][0], "position": 1}]},
            {**SNAPSHOT, "roles": [{**SNAPSHOT["roles"][0], "name": "other"}]},
        ):
            self.assertTrue(VALIDATOR.is_valid(invalid))
            self.assert_case(invalid, semantic_rejection=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
