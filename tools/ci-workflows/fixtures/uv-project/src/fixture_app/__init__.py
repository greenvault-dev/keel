"""The uv-gate fixture: records events in Postgres."""

import psycopg

DATABASE_URL_ENV = "FIXTURE_DATABASE_URL"


def ensure_schema(conn: psycopg.Connection) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS fixture_events ("
        " id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,"
        " kind text NOT NULL)"
    )


def record(conn: psycopg.Connection, kind: str) -> int:
    row = conn.execute(
        "INSERT INTO fixture_events (kind) VALUES (%s) RETURNING id", (kind,)
    ).fetchone()
    if row is None:
        raise RuntimeError("the insert returned no row")
    return int(row[0])


def count(conn: psycopg.Connection, kind: str) -> int:
    row = conn.execute(
        "SELECT count(*) FROM fixture_events WHERE kind = %s", (kind,)
    ).fetchone()
    return 0 if row is None else int(row[0])
