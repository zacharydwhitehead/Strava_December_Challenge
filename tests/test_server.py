import json
import os
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from unittest.mock import patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

from cryptography.fernet import Fernet

from server import (
    StravaAPIError,
    cached_activities,
    cached_team_profiles,
    collect_team_profiles,
    connect_database,
    consume_oauth_state,
    create_oauth_state,
    fetch_recent_runner_activities,
    initialize_database,
    invalidate_activities_cache,
    invalidate_team_profiles_cache,
    has_activity_read_scope,
    public_december_run,
    resolve_runner,
    save_runner_connection,
    strava_client_credentials,
    token_cipher,
    RequestHandler,
)


class RunnerRosterTests(unittest.TestCase):
    def test_runner_lookup_ignores_case_and_extra_whitespace(self):
        runner = resolve_runner("  eRIC   KWIATKOWSKI ")
        self.assertEqual(runner["name"], "Eric Kwiatkowski")
        self.assertEqual(runner["team"], "Not Your Average Toes")

    def test_unknown_runner_is_not_assigned(self):
        self.assertIsNone(resolve_runner("Someone Else"))


class PublicDecemberRunTests(unittest.TestCase):
    def setUp(self):
        self.runner = {
            "name": "Luke Calvert",
            "team": "Ministered Miles",
        }
        self.activity = {
            "type": "Run",
            "private": False,
            "name": "Morning run",
            "distance": 5000,
            "moving_time": 1800,
            "start_date_local": "2026-12-03T08:00:00",
        }

    def test_includes_public_december_runs_with_team_assignment(self):
        result = public_december_run(self.activity, self.runner)
        self.assertEqual(result["athleteName"], "Luke Calvert")
        self.assertEqual(result["teamName"], "Ministered Miles")
        self.assertEqual(result["distance"], 5000)
        self.assertAlmostEqual(result["paceSecondsPerMile"], 579.36384)
        self.assertNotIn("averageHeartrate", result)

    def test_includes_average_heart_rate_when_present(self):
        activity = {**self.activity, "average_heartrate": 148.6}
        result = public_december_run(activity, self.runner)
        self.assertEqual(result["averageHeartrate"], 148.6)

    def test_excludes_non_runs_out_of_month_and_private_activities(self):
        for changes in (
            {"type": "Ride"},
            {"start_date_local": "2027-01-01T08:00:00"},
            {"private": True},
            {"private": None},
        ):
            with self.subTest(changes=changes):
                activity = {**self.activity, **changes}
                self.assertIsNone(public_december_run(activity, self.runner))


class RecentRunnerActivitiesTests(unittest.TestCase):
    def test_returns_latest_twenty_public_activity_summaries(self):
        response = [
            {
                "name": f"Activity {day}",
                "type": "Run" if day != 20 else "Ride",
                "sport_type": "Run" if day != 20 else "Ride",
                "distance": 5000,
                "moving_time": 1800,
                "start_date_local": f"2026-12-{day:02d}T08:00:00",
                "average_heartrate": 150,
            }
            for day in range(1, 22)
        ]
        response.append(
            {
                "name": "Private activity",
                "type": "Run",
                "sport_type": "Run",
                "distance": 5000,
                "moving_time": 1800,
                "start_date_local": "2026-12-22T08:00:00",
                "private": True,
            }
        )
        runner = resolve_runner("Zach Whitehead")
        profile = {
            "id": 123,
            "username": "zach-runner",
            "profile": "https://example.com/zach.jpg",
            "city": "Toronto",
            "shoes": [
                {"primary": False, "name": "Older shoe"},
                {
                    "primary": True,
                    "nickname": "Daily Trainer",
                    "name": "Brand Model",
                },
            ],
        }

        with (
            patch("server.refresh_access_token", return_value="access-token") as refresh,
            patch(
                "server.request_json",
                side_effect=[profile, response],
            ) as request_json,
        ):
            result = fetch_recent_runner_activities(runner, 123)

        self.assertEqual(
            result["runner"],
            {
                "name": "Zach Whitehead",
                "team": "Not Your Average Toes",
                "username": "zach-runner",
                "profilePhoto": "https://example.com/zach.jpg",
                "profileUrl": "https://www.strava.com/athletes/123",
                "currentShoe": "Daily Trainer",
            },
        )
        self.assertNotIn("city", result["runner"])
        self.assertEqual(len(result["activities"]), 20)
        self.assertEqual(
            result["activities"][0]["start_date_local"],
            "2026-12-21T08:00:00",
        )
        self.assertEqual(
            result["activities"][-1]["start_date_local"],
            "2026-12-02T08:00:00",
        )
        self.assertEqual(result["activities"][1]["type"], "Ride")
        self.assertTrue(
            all(
                activity["name"] != "Private activity"
                for activity in result["activities"]
            )
        )
        refresh.assert_called_once_with("Zach Whitehead")
        request_json.assert_any_call(
            "https://www.strava.com/api/v3/athlete",
            headers={"Authorization": "Bearer access-token"},
        )
        request_json.assert_any_call(
            "https://www.strava.com/api/v3/athlete/activities?page=1&per_page=20",
            headers={"Authorization": "Bearer access-token"},
        )
        self.assertEqual(request_json.call_count, 2)

    def test_profile_without_primary_shoe_returns_no_current_shoe(self):
        with (
            patch("server.refresh_access_token", return_value="access-token"),
            patch(
                "server.request_json",
                side_effect=[
                    {"id": 123, "shoes": [{"primary": False, "name": "Older shoe"}]},
                    [],
                ],
            ),
        ):
            result = fetch_recent_runner_activities(
                resolve_runner("Zach Whitehead"),
                123,
            )

        self.assertIsNone(result["runner"]["currentShoe"])


class OAuthStorageTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.environment = patch.dict(
            os.environ,
            {
                "DATABASE_PATH": os.path.join(self.temporary_directory.name, "tokens.db"),
                "TOKEN_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii"),
            },
        )
        self.environment.start()
        initialize_database()
        invalidate_activities_cache()

    def tearDown(self):
        self.environment.stop()
        self.temporary_directory.cleanup()

    def test_oauth_state_can_only_be_used_once(self):
        state = create_oauth_state("Eric Kwiatkowski")
        self.assertEqual(consume_oauth_state(state), "Eric Kwiatkowski")
        self.assertIsNone(consume_oauth_state(state))

    def test_matching_profile_is_stored_with_encrypted_tokens(self):
        save_runner_connection(
            "Luke Calvert",
            {
                "athlete": {
                    "id": 123,
                    "firstname": "Luke",
                    "lastname": "Calvert",
                },
                "scope": "read,activity:read",
                "access_token": "access-token",
                "refresh_token": "refresh-token",
                "expires_at": 2000000000,
            },
            "read activity:read",
        )

        with closing(connect_database()) as connection:
            row = connection.execute(
                "SELECT name, team, access_token, refresh_token FROM runners"
            ).fetchone()

        cipher = token_cipher()
        self.assertEqual(row["name"], "Luke Calvert")
        self.assertEqual(row["team"], "Ministered Miles")
        self.assertEqual(cipher.decrypt(row["access_token"]), b"access-token")
        self.assertEqual(cipher.decrypt(row["refresh_token"]), b"refresh-token")

    def test_profile_mismatch_is_rejected(self):
        token_response = {
            "athlete": {
                "id": 123,
                "firstname": "Luke",
                "lastname": "Calvert",
            },
            "scope": "activity:read",
            "access_token": "access-token",
            "refresh_token": "refresh-token",
            "expires_at": 2000000000,
        }
        with self.assertRaises(StravaAPIError):
            save_runner_connection("Mitch Green", token_response, "activity:read")

    def test_scope_validation_accepts_space_or_comma_separated_scopes(self):
        self.assertTrue(has_activity_read_scope("read activity:read"))
        self.assertTrue(has_activity_read_scope("read,activity:read"))
        self.assertFalse(has_activity_read_scope("read"))

    def test_missing_strava_environment_variables_are_named(self):
        with patch.dict(
            os.environ,
            {"STRAVA_CLIENT_ID": "", "STRAVA_CLIENT_SECRET": ""},
        ):
            with self.assertRaisesRegex(
                RuntimeError,
                "STRAVA_CLIENT_ID, STRAVA_CLIENT_SECRET",
            ):
                strava_client_credentials()


class ActivitiesEndpointTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.environment = patch.dict(
            os.environ,
            {
                "DATABASE_PATH": os.path.join(self.temporary_directory.name, "tokens.db"),
                "ALLOWED_ORIGINS": "https://challenge.example",
            },
        )
        self.environment.start()
        initialize_database()
        invalidate_activities_cache()
        self.http_server = ThreadingHTTPServer(("127.0.0.1", 0), RequestHandler)
        self.server_thread = threading.Thread(target=self.http_server.serve_forever)
        self.server_thread.start()

    def tearDown(self):
        self.http_server.shutdown()
        self.server_thread.join()
        self.http_server.server_close()
        invalidate_activities_cache()
        invalidate_team_profiles_cache()
        self.environment.stop()
        self.temporary_directory.cleanup()

    def test_empty_activities_response_is_cors_enabled_for_site_origin(self):
        request = Request(
            f"http://127.0.0.1:{self.http_server.server_port}/api/activities",
            headers={"Origin": "https://challenge.example"},
        )
        with urlopen(request) as response:
            payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(response.headers["Access-Control-Allow-Origin"], "https://challenge.example")

        self.assertEqual(payload, {"activities": [], "connectedRunners": []})

    def test_teams_endpoint_returns_the_full_roster_and_cors_headers(self):
        request = Request(
            f"http://127.0.0.1:{self.http_server.server_port}/api/teams",
            headers={"Origin": "https://challenge.example"},
        )
        with urlopen(request) as response:
            payload = json.loads(response.read().decode("utf-8"))
            self.assertEqual(response.headers["Access-Control-Allow-Origin"], "https://challenge.example")

        self.assertEqual(
            [member["name"] for team in payload["teams"] for member in team["members"]],
            ["Eric Kwiatkowski", "Zach Whitehead", "Luke Calvert", "Mitch Green"],
        )
        self.assertTrue(all(
            not member["connected"]
            for team in payload["teams"]
            for member in team["members"]
        ))

    def test_teams_endpoint_supports_cors_preflight(self):
        request = Request(
            f"http://127.0.0.1:{self.http_server.server_port}/api/teams",
            headers={"Origin": "https://challenge.example"},
            method="OPTIONS",
        )
        with urlopen(request) as response:
            self.assertEqual(response.status, 204)
            self.assertEqual(response.headers["Access-Control-Allow-Methods"], "GET, OPTIONS")

    def test_runner_activities_endpoint_returns_recent_activity_data(self):
        with closing(connect_database()) as connection:
            connection.execute(
                """
                INSERT INTO runners
                    (athlete_id, name, team, access_token, refresh_token, expires_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (123, "Luke Calvert", "Ministered Miles", b"access", b"refresh", 0),
            )
            connection.commit()

        payload = {
            "runner": {
                "name": "Luke Calvert",
                "team": "Ministered Miles",
                "username": "luke-runner",
                "profilePhoto": "https://example.com/luke.jpg",
                "profileUrl": "https://www.strava.com/athletes/123",
                "currentShoe": "Daily Trainer",
            },
            "activities": [{"name": "Morning run"}],
        }
        with patch("server.fetch_recent_runner_activities", return_value=payload) as fetch:
            request = Request(
                f"http://127.0.0.1:{self.http_server.server_port}"
                "/api/runner-activities?runner=Luke+Calvert",
                headers={"Origin": "https://challenge.example"},
            )
            with urlopen(request) as response:
                returned_payload = json.loads(response.read().decode("utf-8"))
                self.assertEqual(
                    response.headers["Access-Control-Allow-Origin"],
                    "https://challenge.example",
                )

        self.assertEqual(returned_payload, payload)
        fetch.assert_called_once_with(
            {"name": "Luke Calvert", "team": "Ministered Miles"},
            123,
        )

    def test_runner_activities_endpoint_rejects_unknown_or_unconnected_runners(self):
        base_url = f"http://127.0.0.1:{self.http_server.server_port}/api/runner-activities"
        for runner, expected_status, expected_message in (
            ("Unknown Runner", 400, "Select a runner from the challenge roster."),
            ("Luke Calvert", 404, "Luke Calvert has not connected a Strava account."),
        ):
            request = Request(f"{base_url}?runner={runner.replace(' ', '+')}")
            with self.subTest(runner=runner), self.assertRaises(HTTPError) as caught:
                urlopen(request)
            self.assertEqual(caught.exception.code, expected_status)
            payload = json.loads(caught.exception.read().decode("utf-8"))
            self.assertEqual(payload["error"], expected_message)

    def test_health_endpoint_returns_ok(self):
        with urlopen(
            f"http://127.0.0.1:{self.http_server.server_port}/health"
        ) as response:
            self.assertEqual(json.loads(response.read().decode("utf-8")), {"status": "ok"})

    @patch("server.collect_activities")
    def test_activity_payload_is_cached_between_page_requests(self, collect):
        payload = {"activities": [], "connectedRunners": []}
        collect.return_value = payload
        first = cached_activities()
        second = cached_activities()
        self.assertIs(first, payload)
        self.assertIs(second, payload)
        collect.assert_called_once()

    @patch("server.collect_team_profiles")
    def test_team_profile_payload_is_cached_between_page_requests(self, collect):
        payload = {"teams": []}
        collect.return_value = payload
        first = cached_team_profiles()
        second = cached_team_profiles()
        self.assertIs(first, payload)
        self.assertIs(second, payload)
        collect.assert_called_once()


class TeamProfileTests(unittest.TestCase):
    def setUp(self):
        self.temporary_directory = tempfile.TemporaryDirectory()
        self.environment = patch.dict(
            os.environ,
            {
                "DATABASE_PATH": os.path.join(self.temporary_directory.name, "tokens.db"),
                "TOKEN_ENCRYPTION_KEY": Fernet.generate_key().decode("ascii"),
            },
        )
        self.environment.start()
        initialize_database()

    def tearDown(self):
        invalidate_team_profiles_cache()
        self.environment.stop()
        self.temporary_directory.cleanup()

    def test_connected_runner_profile_is_included_with_safe_public_fields(self):
        save_runner_connection(
            "Luke Calvert",
            {
                "athlete": {
                    "id": 123,
                    "firstname": "Luke",
                    "lastname": "Calvert",
                },
                "scope": "activity:read",
                "access_token": "access-token",
                "refresh_token": "refresh-token",
                "expires_at": 2000000000,
            },
            "activity:read",
        )
        with (
            patch("server.refresh_access_token", return_value="access-token"),
            patch(
                "server.request_json",
                return_value={
                    "id": 123,
                    "username": "luke-runner",
                    "profile": "https://example.com/luke.jpg",
                    "city": "Private City",
                },
            ) as request_json,
        ):
            result = collect_team_profiles()

        members = result["teams"][1]["members"]
        self.assertEqual(
            members[0],
            {
                "name": "Luke Calvert",
                "connected": True,
                "username": "luke-runner",
                "profilePhoto": "https://example.com/luke.jpg",
                "profileUrl": "https://www.strava.com/athletes/123",
            },
        )
        self.assertEqual(members[1], {"name": "Mitch Green", "connected": False})
        self.assertNotIn("city", members[0])
        request_json.assert_called_once()


if __name__ == "__main__":
    unittest.main()
