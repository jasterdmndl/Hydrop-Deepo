-- Password recovery codes and restricted reset audit (AUTH-002, DEC-116..DEC-120).

CREATE TABLE auth_recovery_codes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES app_users (id),
  code_hash       text NOT NULL,
  status          text NOT NULL CHECK (status IN ('PENDING', 'ACTIVE', 'REPLACED', 'USED', 'REVOKED')),
  created_at      timestamptz NOT NULL,
  confirmed_at    timestamptz,
  retired_at      timestamptz,
  retired_reason  text,
  CHECK (status <> 'ACTIVE' OR confirmed_at IS NOT NULL)
);

CREATE UNIQUE INDEX auth_recovery_codes_user_active_idx
  ON auth_recovery_codes (user_id)
  WHERE status = 'ACTIVE';

CREATE UNIQUE INDEX auth_recovery_codes_user_pending_idx
  ON auth_recovery_codes (user_id)
  WHERE status = 'PENDING';

CREATE INDEX auth_recovery_codes_user_created_idx
  ON auth_recovery_codes (user_id, created_at DESC);

ALTER TABLE auth_recovery_codes ENABLE ROW LEVEL SECURITY;

CREATE TABLE auth_password_reset_audit (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id    uuid NOT NULL REFERENCES app_users (id),
  method            text NOT NULL CHECK (
    method IN ('OWNER_RESET_EMPLOYEE', 'OWNER_RECOVERY_CODE', 'ASSISTED_OWNER_RECOVERY')
  ),
  actor_user_id     uuid REFERENCES app_users (id),
  actor_identifier  text NOT NULL,
  created_at        timestamptz NOT NULL,
  CHECK (
    (method = 'ASSISTED_OWNER_RECOVERY' AND actor_user_id IS NULL)
    OR (method <> 'ASSISTED_OWNER_RECOVERY' AND actor_user_id IS NOT NULL)
  )
);

CREATE INDEX auth_password_reset_audit_target_idx
  ON auth_password_reset_audit (target_user_id, created_at DESC);

ALTER TABLE auth_password_reset_audit ENABLE ROW LEVEL SECURITY;
