-- DEC-121 / CAL-001: auditable Undo completion with one active completion per occurrence
-- while preserving all prior completions, corrections, and undo history.

ALTER TABLE calendar_completions
  DROP CONSTRAINT IF EXISTS calendar_completions_occurrence_id_key;

ALTER TABLE calendar_completions
  ADD COLUMN undone_at timestamptz;

ALTER TABLE calendar_completions
  ADD COLUMN undone_by_user_id uuid REFERENCES app_users (id);

ALTER TABLE calendar_completions
  ADD COLUMN undo_reason text;

ALTER TABLE calendar_completions
  ADD COLUMN undo_request_key text;

ALTER TABLE calendar_completions
  ADD CONSTRAINT calendar_completions_undo_fields_check
  CHECK (
    (
      undone_at IS NULL
      AND undone_by_user_id IS NULL
      AND undo_reason IS NULL
      AND undo_request_key IS NULL
    )
    OR (
      undone_at IS NOT NULL
      AND undone_by_user_id IS NOT NULL
      AND undo_reason IS NOT NULL
      AND length(btrim(undo_reason)) > 0
      AND undo_request_key IS NOT NULL
      AND length(btrim(undo_request_key)) > 0
    )
  );

CREATE UNIQUE INDEX calendar_completions_active_occurrence_uidx
  ON calendar_completions (occurrence_id)
  WHERE undone_at IS NULL;

CREATE INDEX calendar_completions_occurrence_recorded_idx
  ON calendar_completions (occurrence_id, recorded_at DESC, id DESC);

ALTER TABLE calendar_completion_corrections
  ADD COLUMN completion_id uuid REFERENCES calendar_completions (id);

UPDATE calendar_completion_corrections cc
   SET completion_id = c.id
  FROM calendar_completions c
 WHERE cc.completion_id IS NULL
   AND c.occurrence_id = cc.occurrence_id;

ALTER TABLE calendar_completion_corrections
  ALTER COLUMN completion_id SET NOT NULL;

CREATE INDEX calendar_completion_corrections_completion_idx
  ON calendar_completion_corrections (completion_id, resulting_version ASC, corrected_at ASC, id ASC);

ALTER TABLE calendar_mutation_requests
  DROP CONSTRAINT IF EXISTS calendar_mutation_requests_operation_check;

ALTER TABLE calendar_mutation_requests
  ADD CONSTRAINT calendar_mutation_requests_operation_check
  CHECK (operation IN ('EDIT', 'CANCEL', 'COMPLETE', 'CORRECT_COMPLETION', 'UNDO_COMPLETION'));
