import html
import json
import math
import os
import secrets
import sqlite3
import sys
import threading
import time
from contextlib import closing
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit
from urllib.request import Request, urlopen

from cryptography.fernet import Fernet, InvalidToken


DECEMBER_START = "2026-12-01"
DECEMBER_END = "2027-01-01"
ACTIVITIES_PER_PAGE = 200
RECENT_ACTIVITIES_LIMIT = 20
STATE_TTL_SECONDS = 600
ACTIVITIES_CACHE_SECONDS = 60
TEAM_PROFILES_CACHE_SECONDS = 300
DEFAULT_SITE_URL = "https://zacharydwhitehead.github.io/Strava_December_Challenge/"
TEAMS = (
    {
        "name": "Not Your Average Toes",
        "members": ("Eric Kwiatkowski", "Zach Whitehead"),
    },
    {
        "name": "Ministered Miles",
        "members": ("Luke Calvert", "Mitch Green"),
    },
)
RUNNERS = {
    member.casefold(): {"name": member, "team": team["name"]}
    for team in TEAMS
    for member in team["members"]
}
_activities_cache = None
_activities_cache_expires = 0
_activities_cache_lock = threading.Lock()
_team_profiles_cache = None
_team_profiles_cache_expires = 0
_team_profiles_cache_lock = threading.Lock()


class StravaAPIError(Exception):
    pass


def resolve_runner(name):
    if not isinstance(name, str):
        return None
    return RUNNERS.get(" ".join(name.split()).casefold())


def public_december_run(activity, runner):
    if not isinstance(activity, dict):
        return None
    if activity.get("type") != "Run" or activity.get("private") is not False:
        return None

    start_date_local = activity.get("start_date_local")
    if not isinstance(start_date_local, str):
        return None
    date = start_date_local[:10]
    if not DECEMBER_START <= date < DECEMBER_END:
        return None

    try:
        distance = float(activity["distance"])
        moving_time = int(activity["moving_time"])
    except (KeyError, TypeError, ValueError):
        return None
    if not math.isfinite(distance) or distance < 0 or moving_time < 0:
        return None

    result = {
        "name": str(activity.get("name") or "Run"),
        "type": "Run",
        "distance": distance,
        "moving_time": moving_time,
        "paceSecondsPerMile": (
            moving_time * 1609.344 / distance
            if distance > 0 and moving_time > 0
            else None
        ),
        "start_date_local": start_date_local,
        "athleteName": runner["name"],
        "teamName": runner["team"],
    }
    average_heartrate = activity.get("average_heartrate")
    if (
        isinstance(average_heartrate, (int, float))
        and not isinstance(average_heartrate, bool)
        and math.isfinite(average_heartrate)
        and average_heartrate > 0
    ):
        result["averageHeartrate"] = average_heartrate
    return result


def database_path():
    configured_path = os.environ.get("DATABASE_PATH")
    if configured_path:
        return configured_path
    data_directory = os.environ.get("DATA_DIR", "data")
    return os.path.join(data_directory, "strava_tokens.sqlite3")


def connect_database():
    path = database_path()
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    connection = sqlite3.connect(path, timeout=30)
    connection.row_factory = sqlite3.Row
    return connection


def initialize_database():
    with closing(connect_database()) as connection:
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS oauth_states (
                state TEXT PRIMARY KEY,
                runner_name TEXT NOT NULL,
                created_at INTEGER NOT NULL
            )
            """
        )
        connection.execute(
            """
            CREATE TABLE IF NOT EXISTS runners (
                athlete_id INTEGER PRIMARY KEY,
                name TEXT NOT NULL UNIQUE,
                team TEXT NOT NULL,
                access_token BLOB NOT NULL,
                refresh_token BLOB NOT NULL,
                expires_at INTEGER NOT NULL
            )
            """
        )
        connection.commit()


def token_cipher():
    key = os.environ.get("TOKEN_ENCRYPTION_KEY")
    if not key:
        raise RuntimeError("TOKEN_ENCRYPTION_KEY is not configured.")
    try:
        return Fernet(key.encode("ascii"))
    except (ValueError, UnicodeEncodeError) as error:
        raise RuntimeError("TOKEN_ENCRYPTION_KEY is invalid.") from error


def site_url():
    return os.environ.get("SITE_URL", DEFAULT_SITE_URL).rstrip("/") + "/"


def api_base_url():
    value = os.environ.get("PUBLIC_API_URL") or os.environ.get("RENDER_EXTERNAL_URL")
    if not value:
        raise RuntimeError("The public backend URL is not configured.")
    return value.rstrip("/")


def allowed_origins():
    configured = os.environ.get("ALLOWED_ORIGINS")
    if configured:
        return {origin.strip().rstrip("/") for origin in configured.split(",") if origin.strip()}
    return {"https://zacharydwhitehead.github.io", "http://localhost:8000"}


def strava_client_credentials():
    client_id = os.environ.get("STRAVA_CLIENT_ID")
    client_secret = os.environ.get("STRAVA_CLIENT_SECRET")
    missing = [
        name
        for name, value in (
            ("STRAVA_CLIENT_ID", client_id),
            ("STRAVA_CLIENT_SECRET", client_secret),
        )
        if not value or not value.strip()
    ]
    if missing:
        raise RuntimeError(
            f"Missing Render environment variable(s): {', '.join(missing)}."
        )
    return client_id, client_secret


def request_json(url, data=None, headers=None):
    request = Request(
        url,
        data=data,
        headers=headers or {},
        method="POST" if data is not None else "GET",
    )
    try:
        with urlopen(request, timeout=20) as response:
            return json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        raise StravaAPIError(f"Strava returned HTTP {error.code}.") from error
    except (URLError, TimeoutError) as error:
        raise StravaAPIError("Could not reach Strava.") from error
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise StravaAPIError("Strava returned an invalid response.") from error


def create_oauth_state(runner_name):
    state = secrets.token_urlsafe(32)
    now = int(time.time())
    with closing(connect_database()) as connection:
        connection.execute(
            "DELETE FROM oauth_states WHERE created_at < ?",
            (now - STATE_TTL_SECONDS,),
        )
        connection.execute(
            "INSERT INTO oauth_states (state, runner_name, created_at) VALUES (?, ?, ?)",
            (state, runner_name, now),
        )
        connection.commit()
    return state


def consume_oauth_state(state):
    now = int(time.time())
    with closing(connect_database()) as connection:
        row = connection.execute(
            "SELECT runner_name, created_at FROM oauth_states WHERE state = ?",
            (state,),
        ).fetchone()
        connection.execute("DELETE FROM oauth_states WHERE state = ?", (state,))
        connection.commit()
    if row is None or now - row["created_at"] > STATE_TTL_SECONDS:
        return None
    return row["runner_name"]


def exchange_oauth_code(code):
    client_id, client_secret = strava_client_credentials()
    payload = urlencode(
        {
            "client_id": client_id,
            "client_secret": client_secret,
            "code": code,
            "grant_type": "authorization_code",
        }
    ).encode("ascii")
    return request_json(
        "https://www.strava.com/oauth/token",
        data=payload,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
    )


def has_activity_read_scope(scope):
    if not isinstance(scope, str):
        return False
    scopes = set(scope.replace(",", " ").split())
    return bool({"activity:read", "activity:read_all"}.intersection(scopes))


def save_runner_connection(expected_runner, token_response, granted_scope):
    if not isinstance(token_response, dict):
        raise StravaAPIError("Strava returned invalid account information.")
    athlete = token_response.get("athlete")
    if not isinstance(athlete, dict):
        raise StravaAPIError("Strava did not return an athlete profile.")

    profile_name = " ".join(
        part
        for part in (athlete.get("firstname"), athlete.get("lastname"))
        if isinstance(part, str) and part
    )
    runner = resolve_runner(profile_name)
    if runner is None or runner["name"] != expected_runner:
        raise StravaAPIError(
            "The connected Strava profile does not match the selected runner."
        )

    if not has_activity_read_scope(granted_scope):
        raise StravaAPIError("Approve activity:read access to connect this account.")

    try:
        athlete_id = int(athlete["id"])
        access_token = token_response["access_token"]
        refresh_token = token_response["refresh_token"]
        expires_at = int(token_response["expires_at"])
    except (KeyError, TypeError, ValueError) as error:
        raise StravaAPIError("Strava returned incomplete account information.") from error

    cipher = token_cipher()
    with closing(connect_database()) as connection:
        connection.execute(
            """
            INSERT INTO runners
                (athlete_id, name, team, access_token, refresh_token, expires_at)
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(athlete_id) DO UPDATE SET
                name = excluded.name,
                team = excluded.team,
                access_token = excluded.access_token,
                refresh_token = excluded.refresh_token,
                expires_at = excluded.expires_at
            """,
            (
                athlete_id,
                runner["name"],
                runner["team"],
                cipher.encrypt(access_token.encode("utf-8")),
                cipher.encrypt(refresh_token.encode("utf-8")),
                expires_at,
            ),
        )
        connection.commit()


def refresh_access_token(runner_name):
    connection = connect_database()
    try:
        connection.execute("BEGIN IMMEDIATE")
        row = connection.execute(
            """
            SELECT access_token, refresh_token, expires_at
            FROM runners WHERE name = ?
            """,
            (runner_name,),
        ).fetchone()
        if row is None:
            raise StravaAPIError(f"{runner_name} has not connected a Strava account.")

        cipher = token_cipher()
        if row["expires_at"] > int(time.time()) + 60:
            access_token = cipher.decrypt(row["access_token"]).decode("utf-8")
        else:
            client_id, client_secret = strava_client_credentials()
            refresh_token = cipher.decrypt(row["refresh_token"]).decode("utf-8")
            payload = urlencode(
                {
                    "client_id": client_id,
                    "client_secret": client_secret,
                    "grant_type": "refresh_token",
                    "refresh_token": refresh_token,
                }
            ).encode("ascii")
            response = request_json(
                "https://www.strava.com/oauth/token",
                data=payload,
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
            try:
                access_token = response["access_token"]
                new_refresh_token = response["refresh_token"]
                expires_at = int(response["expires_at"])
            except (KeyError, TypeError, ValueError) as error:
                raise StravaAPIError("Strava returned incomplete refresh information.") from error

            connection.execute(
                """
                UPDATE runners
                SET access_token = ?, refresh_token = ?, expires_at = ?
                WHERE name = ?
                """,
                (
                    cipher.encrypt(access_token.encode("utf-8")),
                    cipher.encrypt(new_refresh_token.encode("utf-8")),
                    expires_at,
                    runner_name,
                ),
            )
        connection.commit()
        return access_token
    except InvalidToken as error:
        raise RuntimeError(
            "Stored Strava tokens cannot be decrypted; check TOKEN_ENCRYPTION_KEY."
        ) from error
    finally:
        if connection.in_transaction:
            connection.rollback()
        connection.close()


def fetch_runner_activities(runner):
    after = int(datetime(2026, 11, 30, tzinfo=timezone.utc).timestamp())
    before = int(datetime(2027, 1, 2, tzinfo=timezone.utc).timestamp())
    access_token = refresh_access_token(runner["name"])
    activities = []

    for page in range(1, 1000):
        query = urlencode(
            {
                "after": after,
                "before": before,
                "page": page,
                "per_page": ACTIVITIES_PER_PAGE,
            }
        )
        response = request_json(
            f"https://www.strava.com/api/v3/athlete/activities?{query}",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        if not isinstance(response, list):
            raise StravaAPIError("Strava returned an invalid activities response.")

        for activity in response:
            public_activity = public_december_run(activity, runner)
            if public_activity is not None:
                activities.append(public_activity)
        if len(response) < ACTIVITIES_PER_PAGE:
            break
    else:
        raise StravaAPIError("Activity pagination exceeded the safety limit.")

    return activities


def public_recent_activity(activity):
    if not isinstance(activity, dict) or activity.get("private") is True:
        return None

    activity_type = activity.get("sport_type") or activity.get("type")
    start_date_local = activity.get("start_date_local")
    if not isinstance(activity_type, str) or not isinstance(start_date_local, str):
        return None

    try:
        distance = float(activity["distance"])
        moving_time = int(activity["moving_time"])
    except (KeyError, TypeError, ValueError):
        return None
    if not math.isfinite(distance) or distance < 0 or moving_time < 0:
        return None

    result = {
        "name": str(activity.get("name") or activity_type),
        "type": activity_type,
        "distance": distance,
        "moving_time": moving_time,
        "start_date_local": start_date_local,
    }
    average_heartrate = activity.get("average_heartrate")
    if (
        isinstance(average_heartrate, (int, float))
        and not isinstance(average_heartrate, bool)
        and math.isfinite(average_heartrate)
        and average_heartrate > 0
    ):
        result["averageHeartrate"] = average_heartrate
    return result


def public_runner_profile(athlete, expected_athlete_id, runner):
    if not isinstance(athlete, dict):
        raise StravaAPIError(f"Strava returned an invalid profile for {runner['name']}.")
    try:
        athlete_id = int(athlete["id"])
    except (KeyError, TypeError, ValueError) as error:
        raise StravaAPIError(
            f"Strava returned an incomplete profile for {runner['name']}."
        ) from error
    if athlete_id != expected_athlete_id:
        raise StravaAPIError(f"Strava returned the wrong profile for {runner['name']}.")

    profile_photo = athlete.get("profile") or athlete.get("profile_medium")
    if (
        not isinstance(profile_photo, str)
        or urlsplit(profile_photo).scheme != "https"
        or not urlsplit(profile_photo).netloc
    ):
        profile_photo = None
    username = athlete.get("username")
    if not isinstance(username, str) or not username.strip():
        username = None
    current_shoe = None
    shoes = athlete.get("shoes")
    if isinstance(shoes, list):
        primary_shoe = next(
            (
                shoe
                for shoe in shoes
                if isinstance(shoe, dict) and shoe.get("primary") is True
            ),
            None,
        )
        if primary_shoe is not None:
            for field in ("nickname", "name"):
                value = primary_shoe.get(field)
                if isinstance(value, str) and value.strip():
                    current_shoe = value.strip()
                    break
            if current_shoe is None:
                brand = primary_shoe.get("brand_name")
                model = primary_shoe.get("model_name")
                shoe_details = [
                    value.strip()
                    for value in (brand, model)
                    if isinstance(value, str) and value.strip()
                ]
                current_shoe = " ".join(shoe_details) or None

    return {
        "name": runner["name"],
        "team": runner["team"],
        "username": username,
        "profilePhoto": profile_photo,
        "profileUrl": f"https://www.strava.com/athletes/{athlete_id}",
        "currentShoe": current_shoe,
    }


def fetch_recent_runner_activities(runner, expected_athlete_id):
    access_token = refresh_access_token(runner["name"])
    athlete = request_json(
        "https://www.strava.com/api/v3/athlete",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    profile = public_runner_profile(athlete, expected_athlete_id, runner)
    query = urlencode({"page": 1, "per_page": RECENT_ACTIVITIES_LIMIT})
    response = request_json(
        f"https://www.strava.com/api/v3/athlete/activities?{query}",
        headers={"Authorization": f"Bearer {access_token}"},
    )
    if not isinstance(response, list):
        raise StravaAPIError("Strava returned an invalid activities response.")

    activities = [
        recent_activity
        for activity in response
        if (recent_activity := public_recent_activity(activity)) is not None
    ]
    activities.sort(key=lambda activity: activity["start_date_local"], reverse=True)
    return {
        "runner": profile,
        "activities": activities[:RECENT_ACTIVITIES_LIMIT],
    }


def collect_activities():
    with closing(connect_database()) as connection:
        rows = connection.execute(
            "SELECT name, team FROM runners ORDER BY name"
        ).fetchall()

    connected_runners = [row["name"] for row in rows]
    activities = []
    for row in rows:
        runner = {"name": row["name"], "team": row["team"]}
        try:
            activities.extend(fetch_runner_activities(runner))
        except StravaAPIError as error:
            raise StravaAPIError(
                f"Could not load {runner['name']}'s activities. Reconnect that account."
            ) from error

    activities.sort(key=lambda activity: activity["start_date_local"], reverse=True)
    return {"activities": activities, "connectedRunners": connected_runners}


def collect_team_profiles():
    with closing(connect_database()) as connection:
        rows = connection.execute(
            "SELECT athlete_id, name, team FROM runners ORDER BY name"
        ).fetchall()

    profiles_by_name = {}
    for row in rows:
        try:
            access_token = refresh_access_token(row["name"])
            athlete = request_json(
                "https://www.strava.com/api/v3/athlete",
                headers={"Authorization": f"Bearer {access_token}"},
            )
        except StravaAPIError as error:
            raise StravaAPIError(
                f"Could not load {row['name']}'s Strava profile. Reconnect that account."
            ) from error

        profile = public_runner_profile(
            athlete,
            row["athlete_id"],
            {"name": row["name"], "team": row["team"]},
        )

        profiles_by_name[row["name"]] = {
            "name": row["name"],
            "connected": True,
            "username": profile["username"],
            "profilePhoto": profile["profilePhoto"],
            "profileUrl": profile["profileUrl"],
        }

    return {
        "teams": [
            {
                "name": team["name"],
                "members": [
                    profiles_by_name.get(
                        member,
                        {"name": member, "connected": False},
                    )
                    for member in team["members"]
                ],
            }
            for team in TEAMS
        ]
    }


def invalidate_activities_cache():
    global _activities_cache, _activities_cache_expires
    with _activities_cache_lock:
        _activities_cache = None
        _activities_cache_expires = 0


def invalidate_team_profiles_cache():
    global _team_profiles_cache, _team_profiles_cache_expires
    with _team_profiles_cache_lock:
        _team_profiles_cache = None
        _team_profiles_cache_expires = 0


def cached_activities():
    global _activities_cache, _activities_cache_expires
    with _activities_cache_lock:
        now = time.monotonic()
        if _activities_cache is not None and now < _activities_cache_expires:
            return _activities_cache
        _activities_cache = collect_activities()
        _activities_cache_expires = now + ACTIVITIES_CACHE_SECONDS
        return _activities_cache


def cached_team_profiles():
    global _team_profiles_cache, _team_profiles_cache_expires
    with _team_profiles_cache_lock:
        now = time.monotonic()
        if _team_profiles_cache is not None and now < _team_profiles_cache_expires:
            return _team_profiles_cache
        _team_profiles_cache = collect_team_profiles()
        _team_profiles_cache_expires = now + TEAM_PROFILES_CACHE_SECONDS
        return _team_profiles_cache


class RequestHandler(BaseHTTPRequestHandler):
    def log_message(self, format_string, *args):
        sys.stderr.write(f"{self.address_string()} - {urlsplit(self.path).path}\n")

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_cors_headers()
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def send_cors_headers(self):
        origin = self.headers.get("Origin")
        if origin and origin.rstrip("/") in allowed_origins():
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")

    def send_html(self, status, message):
        body = (
            "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\">"
            f"<title>Strava connection</title><p>{html.escape(message)}</p>"
            f"<p><a href=\"{html.escape(site_url(), quote=True)}\">Return to the challenge</a></p>"
            "</html>"
        ).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def redirect_to_site(self, result):
        location = urljoin(site_url(), f"strava_connect.html?auth={result}")
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def do_OPTIONS(self):
        if urlsplit(self.path).path not in (
            "/api/activities",
            "/api/teams",
            "/api/runner-activities",
        ):
            self.send_error(404)
            return
        origin = self.headers.get("Origin")
        if origin and origin.rstrip("/") not in allowed_origins():
            self.send_error(403)
            return
        self.send_response(204)
        self.send_cors_headers()
        self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "600")
        self.end_headers()

    def do_GET(self):
        parsed_url = urlsplit(self.path)
        query = parse_qs(parsed_url.query)
        try:
            if parsed_url.path == "/health":
                self.send_json(200, {"status": "ok"})
            elif parsed_url.path == "/auth/start":
                self.start_oauth(query)
            elif parsed_url.path == "/oauth/callback":
                self.finish_oauth(query)
            elif parsed_url.path == "/api/activities":
                self.send_json(200, cached_activities())
            elif parsed_url.path == "/api/teams":
                self.send_json(200, cached_team_profiles())
            elif parsed_url.path == "/api/runner-activities":
                runner = resolve_runner(query.get("runner", [""])[0])
                if runner is None:
                    self.send_json(400, {"error": "Select a runner from the challenge roster."})
                    return

                with closing(connect_database()) as connection:
                    connected = connection.execute(
                        "SELECT athlete_id FROM runners WHERE name = ?",
                        (runner["name"],),
                    ).fetchone()
                if connected is None:
                    self.send_json(
                        404,
                        {"error": f"{runner['name']} has not connected a Strava account."},
                    )
                    return

                self.send_json(
                    200,
                    fetch_recent_runner_activities(runner, connected["athlete_id"]),
                )
            elif parsed_url.path == "/":
                self.send_json(200, cached_activities())
            else:
                self.send_error(404)
        except (RuntimeError, sqlite3.Error, StravaAPIError, ValueError) as error:
            if parsed_url.path in (
                "/api/activities",
                "/api/teams",
                "/api/runner-activities",
            ):
                self.send_json(502, {"error": str(error)})
            else:
                self.send_html(400, str(error))

    def start_oauth(self, query):
        requested_runner = query.get("runner", [""])[0]
        runner = resolve_runner(requested_runner)
        if runner is None:
            self.send_html(400, "Select a runner from the challenge roster.")
            return

        client_id, _ = strava_client_credentials()
        state = create_oauth_state(runner["name"])
        redirect_uri = f"{api_base_url()}/oauth/callback"
        authorize_url = "https://www.strava.com/oauth/authorize?" + urlencode(
            {
                "client_id": client_id,
                "response_type": "code",
                "redirect_uri": redirect_uri,
                "approval_prompt": "auto",
                "scope": "activity:read",
                "state": state,
            }
        )
        self.send_response(302)
        self.send_header("Location", authorize_url)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()

    def finish_oauth(self, query):
        state = query.get("state", [""])[0]
        runner_name = consume_oauth_state(state) if state else None
        if runner_name is None:
            self.send_html(400, "This authorization request expired or is invalid. Start again from the challenge page.")
            return
        if query.get("error"):
            self.redirect_to_site("denied")
            return

        code = query.get("code", [""])[0]
        if not code:
            self.send_html(400, "Strava did not return an authorization code.")
            return

        granted_scope = query.get("scope", [""])[0]
        if not has_activity_read_scope(granted_scope):
            self.send_html(400, "Approve activity:read access to connect this account.")
            return

        token_response = exchange_oauth_code(code)
        save_runner_connection(runner_name, token_response, granted_scope)
        invalidate_activities_cache()
        invalidate_team_profiles_cache()
        self.redirect_to_site("connected")


def main():
    initialize_database()
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer(("0.0.0.0", port), RequestHandler)
    print(f"Strava challenge backend listening on port {port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()