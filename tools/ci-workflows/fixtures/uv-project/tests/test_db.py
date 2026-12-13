"""Runs against the Postgres service uv-gate starts; a missing URL fails the run."""

import os

import psycopg
import pytest

from fixture_app import DATABASE_URL_ENV, count, ensure_schema, record


@pytest.fixture
def conn():
    url = os.environ.get(DATABASE_URL_ENV)
    assert url, f"{DATABASE_URL_ENV} is not set; uv-gate's postgres-env sets it"
    with psycopg.connect(url) as connection:
        yield connection
        connection.rollback()


def test_records_and_counts(conn: psycopg.Connection) -> None:
    ensure_schema(conn)
    first = record(conn, "fixture")
    second = record(conn, "fixture")
    assert second > first
    assert count(conn, "fixture") >= 2


def test_settings_survive_the_restart(conn: psycopg.Connection) -> None:
    # uv-gate applies postgres-settings with ALTER SYSTEM and restarts the service.
    row = conn.execute("SHOW max_connections").fetchone()
    assert row is not None and row[0] == "200"
