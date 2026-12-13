"""uv-gate's db-setup runs this before the tests: `python -m fixture_app.setup`."""

import os

import psycopg

from fixture_app import DATABASE_URL_ENV, ensure_schema


def main() -> None:
    url = os.environ.get(DATABASE_URL_ENV)
    if not url:
        raise SystemExit(f"{DATABASE_URL_ENV} is not set")
    with psycopg.connect(url) as conn:
        ensure_schema(conn)


if __name__ == "__main__":
    main()
