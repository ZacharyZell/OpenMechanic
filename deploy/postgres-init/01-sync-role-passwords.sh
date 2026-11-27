#!/bin/sh
set -eu

# Provision/sync least-privilege runtime database roles from Compose environment
# so `om_app` and `om_portal` authenticate with OM_APP_PASSWORD / OM_PORTAL_PASSWORD
# on initial container boot (before migrations run).
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v om_app_pw="${OM_APP_PASSWORD:-om_app_local_dev}" \
  -v om_portal_pw="${OM_PORTAL_PASSWORD:-om_portal_local_dev}" <<'EOSQL'
SELECT set_config('om.init_app_pw', :'om_app_pw', false);
SELECT set_config('om.init_portal_pw', :'om_portal_pw', false);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_app') THEN
    EXECUTE format(
      'CREATE ROLE om_app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
      current_setting('om.init_app_pw')
    );
  ELSE
    EXECUTE format(
      'ALTER ROLE om_app WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
      current_setting('om.init_app_pw')
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'om_portal') THEN
    EXECUTE format(
      'CREATE ROLE om_portal WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
      current_setting('om.init_portal_pw')
    );
  ELSE
    EXECUTE format(
      'ALTER ROLE om_portal WITH LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
      current_setting('om.init_portal_pw')
    );
  END IF;
END
$$;
EOSQL
