// The pinned Postgres test image and the environment variable that names a server instead.

/**
 * The official postgres image, PostgreSQL 17.12, pinned by its index digest: a tag alone floats with every
 * rebuild. PostgreSQL 17 is the major version keel's database packages are built and tested against. CI's
 * service container and every pinnedImages entry use this one value.
 */
export const POSTGRES_TEST_IMAGE =
  "postgres:17@sha256:97fb53376be3e4fb1a8a61421daa69dcc3bf2fa39bda3259f5245f9a455af1a9";

/**
 * The environment variable a setup file reads for an admin URL of a local Postgres to use instead of a
 * container (CI's service container, or a server a developer runs). The library never reads it itself.
 */
export const PG_TEST_URL_ENV = "KEEL_PG_TEST_URL";
