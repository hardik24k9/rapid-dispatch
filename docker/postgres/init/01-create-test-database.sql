-- Runs once, when the PostgreSQL data volume is first initialised
-- (files in /docker-entrypoint-initdb.d are executed by psql).
-- Creates the integration-test database next to the development database.
--
-- The name is fixed: the integration tests only accept "rapid_dispatch_test".
-- format('%I') produces a safely quoted identifier, and \gexec runs the generated
-- statement only when the database does not exist yet, so re-running is harmless.
-- No environment variables are interpolated into SQL.

SELECT format('CREATE DATABASE %I', 'rapid_dispatch_test')
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'rapid_dispatch_test')
\gexec
