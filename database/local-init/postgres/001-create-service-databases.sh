#!/bin/sh
set -eu

psql \
  --username "$POSTGRES_USER" \
  --dbname "$POSTGRES_DB" \
  --set=bootstrap_db="$POSTGRES_DB" \
  --set=identity_db="$IDENTITY_DB_NAME" \
  --set=identity_user="$IDENTITY_DB_USER" \
  --set=identity_password="$IDENTITY_DB_PASSWORD" \
  --set=project_db="$PROJECT_DB_NAME" \
  --set=project_user="$PROJECT_DB_USER" \
  --set=project_password="$PROJECT_DB_PASSWORD" \
  --set=compile_db="$COMPILE_DB_NAME" \
  --set=compile_user="$COMPILE_DB_USER" \
  --set=compile_password="$COMPILE_DB_PASSWORD" \
  --set=notification_db="$NOTIFICATION_DB_NAME" \
  --set=notification_user="$NOTIFICATION_DB_USER" \
  --set=notification_password="$NOTIFICATION_DB_PASSWORD" \
  --set=research_db="$RESEARCH_DB_NAME" \
  --set=research_user="$RESEARCH_DB_USER" \
  --set=research_password="$RESEARCH_DB_PASSWORD" <<'SQL'
\set ON_ERROR_STOP on

CREATE ROLE :"identity_user" LOGIN PASSWORD :'identity_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE :"project_user" LOGIN PASSWORD :'project_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE :"compile_user" LOGIN PASSWORD :'compile_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE :"notification_user" LOGIN PASSWORD :'notification_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;
CREATE ROLE :"research_user" LOGIN PASSWORD :'research_password' NOSUPERUSER NOCREATEDB NOCREATEROLE;

CREATE DATABASE :"identity_db" OWNER :"identity_user";
CREATE DATABASE :"project_db" OWNER :"project_user";
CREATE DATABASE :"compile_db" OWNER :"compile_user";
CREATE DATABASE :"notification_db" OWNER :"notification_user";
CREATE DATABASE :"research_db" OWNER :"research_user";

REVOKE CONNECT ON DATABASE :"bootstrap_db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE template1 FROM PUBLIC;
REVOKE CONNECT ON DATABASE :"identity_db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE :"project_db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE :"compile_db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE :"notification_db" FROM PUBLIC;
REVOKE CONNECT ON DATABASE :"research_db" FROM PUBLIC;

GRANT CONNECT ON DATABASE :"identity_db" TO :"identity_user";
GRANT CONNECT ON DATABASE :"project_db" TO :"project_user";
GRANT CONNECT ON DATABASE :"compile_db" TO :"compile_user";
GRANT CONNECT ON DATABASE :"notification_db" TO :"notification_user";
GRANT CONNECT ON DATABASE :"research_db" TO :"research_user";
SQL
