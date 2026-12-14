import json
from pathlib import Path
import unittest

from jsonschema import Draft202012Validator, FormatChecker
from referencing import Registry, Resource

ROOT = Path(__file__).resolve().parents[2]
URI = "https://cdefensor.invalid/contracts/"
PATHS = {
    "event": "events/member-joined.v1.schema.json",
    "decision": "decisions/member-decision.v1.schema.json",
    "intent": "actions/member-action-intent.v1.schema.json",
    "result": "actions/member-action-result.v1.schema.json",
    "policy": "policies/member-policy.v1.schema.json",
    "incident": "incidents/member-incident.v1.schema.json",
    "snapshot": "snapshots/role-snapshot.v1.schema.json",
}


def load(path):
    return json.loads((ROOT / path).read_text(encoding="utf-8"))


SCHEMAS = {key: load("contracts/" + path) for key, path in PATHS.items()}
REGISTRY = Registry().with_resources(
    (URI + PATHS[key], Resource.from_contents(schema))
    for key, schema in SCHEMAS.items()
)
FLOW = load("tests/fixtures/member-action-flow.v1.json")
EVENT = load("tests/fixtures/member-joined.v1.json")
FOUNDATIONS = load("tests/fixtures/member-policy-incident-snapshot.v1.json")
DOCUMENTS = {"event": EVENT, **FLOW, **FOUNDATIONS}


class MemberActionFlowTests(unittest.TestCase):
    def setUp(self):
        self.validators = {
            key: Draft202012Validator(
                schema, registry=REGISTRY, format_checker=FormatChecker()
            )
            for key, schema in SCHEMAS.items()
        }

    def test_schemas_and_correlated_fixture(self):
        for key, schema in SCHEMAS.items():
            Draft202012Validator.check_schema(schema)
            self.validators[key].validate(DOCUMENTS[key])
        decision, intent, result = (FLOW[key] for key in ("decision", "intent", "result"))
        for key in ("event_id", "guild_id", "member_id"):
            self.assertEqual(EVENT[key], decision[key])
        for key in ("event_id", "decision_id", "guild_id", "member_id", "policy_revision"):
            self.assertEqual(decision[key], intent[key])
        self.assertEqual(decision["recommendation"], intent["action"])
        self.assertEqual(intent["action_id"], result["action_id"])
        self.assertEqual(intent["guild_id"], result["guild_id"])

    def test_strict_fields_and_revisions(self):
        for kind, document in {**FLOW, **FOUNDATIONS}.items():
            validator = self.validators[kind]
            for field in document:
                with self.subTest(kind=kind, field=field):
                    self.assertFalse(validator.is_valid(
                        {key: value for key, value in document.items() if key != field}
                    ))
            for patch in (
                {"schema_version": 2}, {"guild_id": 123}, {"guild_id": "0"},
                {"guild_id": "18446744073709551616"}, {"authorized": True},
                {"token": "synthetic"}, {"raw_error": "synthetic"},
            ):
                with self.subTest(kind=kind, patch=patch):
                    self.assertFalse(validator.is_valid({**document, **patch}))
        for kind in ("decision", "intent"):
            for revision in (0, -1, "1", 9007199254740992):
                self.assertFalse(self.validators[kind].is_valid(
                    {**FLOW[kind], "policy_revision": revision}
                ))

    def test_proposal_is_not_authority(self):
        decision = FLOW["decision"]
        validator = self.validators["decision"]
        self.assertTrue(validator.is_valid(
            {**decision, "recommendation": "review", "reason_code": "INSUFFICIENT_EVIDENCE"}
        ))
        self.assertFalse(validator.is_valid(
            {**decision, "reason_code": "INSUFFICIENT_EVIDENCE"}
        ))
        self.assertFalse(validator.is_valid({**decision, "recommendation": "ban_all"}))
        self.assertFalse(self.validators["intent"].is_valid(
            {**FLOW["intent"], "action": "observe"}
        ))

    def test_result_distinguishes_failure_from_unknown_outcome(self):
        validator = self.validators["result"]
        result = FLOW["result"]
        allowed = {
            "succeeded": [None],
            "failed": ["PERMISSION_DENIED", "DISCORD_REJECTED"],
            "unknown": ["DISCORD_UNAVAILABLE", "OUTCOME_UNKNOWN"],
        }
        codes = [None, "PERMISSION_DENIED", "DISCORD_REJECTED",
                 "DISCORD_UNAVAILABLE", "OUTCOME_UNKNOWN", "raw exception"]
        for status, valid_codes in allowed.items():
            for code in codes:
                with self.subTest(status=status, code=code):
                    self.assertEqual(
                        validator.is_valid({**result, "status": status, "error_code": code}),
                        code in valid_codes,
                    )
        self.assertFalse(validator.is_valid({**result, "status": "pending"}))

    def test_policy_and_incident_correlation(self):
        policy, incident = (FOUNDATIONS[key] for key in ("policy", "incident"))
        decision = FLOW["decision"]
        for key in ("guild_id", "policy_revision"):
            self.assertEqual(policy[key], decision[key])
        for key in ("event_id", "decision_id", "guild_id", "member_id",
                    "policy_revision", "reason_code"):
            self.assertEqual(incident[key], decision[key])
        cases = {
            "policy": [
                {"raid_mode": "ban"}, {"join_threshold": 1},
                {"join_threshold": 10001}, {"window_seconds": 0},
                {"window_seconds": 3601}, {"policy_revision": 0},
                {"policy_revision": 9007199254740992},
            ],
            "incident": [
                {"incident_id": "invalid"}, {"reason_code": "UNRECOGNIZED"},
                {"opened_at": "2026-02-30T00:00:00Z"},
                {"policy_revision": "1"}, {"policy_revision": -1},
                {"decision_id": 1},
            ],
        }
        for kind, patches in cases.items():
            for patch in patches:
                with self.subTest(kind=kind, patch=patch):
                    self.assertFalse(self.validators[kind].is_valid(
                        {**FOUNDATIONS[kind], **patch}
                    ))

    def test_role_snapshot_bounds_and_permissions(self):
        snapshot = FOUNDATIONS["snapshot"]
        validator = self.validators["snapshot"]
        role = snapshot["roles"][1]
        for bits in ("0", "9007199254740993", "18446744073709551615"):
            validator.validate({**snapshot, "roles": [{**role, "permissions": bits}]})
        for patch in (
            {"permissions": 0}, {"permissions": "00"}, {"permissions": "-1"},
            {"permissions": "18446744073709551616"}, {"permissions": "１２３"},
            {"role_id": 1}, {"name": ""}, {"name": "a" * 101},
            {"position": -1}, {"position": 1001}, {"managed": "false"},
            {"unexpected": True},
        ):
            with self.subTest(patch=patch):
                self.assertFalse(validator.is_valid(
                    {**snapshot, "roles": [{**role, **patch}]}
                ))
        for roles in ([], [role] * 251):
            self.assertFalse(validator.is_valid({**snapshot, "roles": roles}))


if __name__ == "__main__":
    unittest.main()
