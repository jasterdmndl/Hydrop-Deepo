import { type FormEvent, useRef, useState } from "react";
import { api, ApiError } from "../api";
import {
  type ActivityView,
  formatLongDate,
  formatManilaTimestamp,
  formatShortDateTime,
  formatTime12h,
  makeRequestKey,
  undoCompletionDraftSignature,
} from "./calendarView";

interface UndoCompletionFormProps {
  activity: ActivityView;
  operatorUsername: string;
  onCancel: () => void;
  onUndone: (reopened: ActivityView) => void;
  onActivityReloaded: (latest: ActivityView) => void;
}

export function UndoCompletionForm({
  activity,
  operatorUsername,
  onCancel,
  onUndone,
  onActivityReloaded,
}: UndoCompletionFormProps) {
  const completion = activity.completion;
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [staleMessage, setStaleMessage] = useState<string | null>(null);

  const requestKeyRef = useRef<{ signature: string; key: string } | null>(null);

  function getUndoRequestKey(): string {
    const signature = undoCompletionDraftSignature({
      reference: activity.reference,
      expectedVersion: activity.version,
      completionId: completion?.id ?? "",
      reason,
    });
    if (requestKeyRef.current && requestKeyRef.current.signature === signature) {
      return requestKeyRef.current.key;
    }
    const key = makeRequestKey("undo");
    requestKeyRef.current = { signature, key };
    return key;
  }

  async function handleReloadLatest() {
    setReloading(true);
    setError(null);
    setStaleMessage(null);
    try {
      const latest = await api<ActivityView>(`/api/calendar/activities/${encodeURIComponent(activity.reference)}`);
      onActivityReloaded(latest);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not reload the latest activity.");
    } finally {
      setReloading(false);
    }
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault();
    setStaleMessage(null);

    if (!completion || completion.undone) {
      setStaleMessage("This completion record is no longer active. Reload the activity to review its current status.");
      return;
    }
    if (!reason.trim()) {
      setError("Enter a reason for undoing completion.");
      return;
    }
    if (!confirmed) {
      setError("Confirm that you want to undo this completion and reopen this activity.");
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const reopened = await api<ActivityView>(
        `/api/calendar/activities/${encodeURIComponent(activity.reference)}/completion/undo`,
        {
          method: "POST",
          body: {
            requestKey: getUndoRequestKey(),
            expectedVersion: activity.version,
            completionId: completion.id,
            reason: reason.trim(),
            confirmed: true,
          },
        },
      );
      onUndone(reopened);
    } catch (err) {
      if (
        err instanceof ApiError &&
        (err.code === "STALE_ACTIVITY" || err.code === "ACTIVITY_NOT_COMPLETED")
      ) {
        setStaleMessage(err.message);
      } else {
        setError(err instanceof ApiError ? err.message : "Could not undo completion. Please retry.");
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="subview">
      <section className="page-header page-header--split">
        <div>
          <p className="eyebrow">ACTIVITY CALENDAR / UNDO COMPLETION</p>
          <h1>Undo completion</h1>
          <p className="page-subtitle">
            Reopen this occurrence on its existing schedule. The original completion, any corrections, and your undo
            reason stay visible in Completion history.
          </p>
        </div>
        <div className="page-header__actions">
          <button type="button" className="button button--ghost" onClick={onCancel} disabled={submitting}>
            ← Keep completion
          </button>
        </div>
      </section>

      <div className="two-col-layout">
        <form className="card form-card" onSubmit={handleSubmit} noValidate>
          <div className="form-card__title-row">
            <h2>{activity.name}</h2>
            <span className="pill pill--completed">Completed</span>
          </div>

          <div className="callout callout--warning">
            <p className="callout__title">
              Scheduled {formatLongDate(activity.scheduledDate, false)} at {formatTime12h(activity.scheduledTime)}
            </p>
            <p className="callout__body">
              Undoing completion reopens only {activity.reference} ({formatLongDate(activity.scheduledDate, false)}) as
              Scheduled or Overdue and restores its reminder if due within 7 days. Use{" "}
              <strong>Correct completion</strong> instead if the work was actually performed and only the date, time, or
              notes need fixing.
            </p>
          </div>

          {error && (
            <div className="alert alert--error" role="alert">
              {error}
            </div>
          )}

          {staleMessage && (
            <div className="callout callout--warning" role="alert">
              <p className="callout__title">Activity changed before undo finished</p>
              <p className="callout__body">{staleMessage}</p>
              <div className="callout__actions">
                <button
                  type="button"
                  className="button button--primary button--sm"
                  disabled={reloading}
                  onClick={() => void handleReloadLatest()}
                >
                  {reloading ? "Reloading…" : "Reload latest activity"}
                </button>
              </div>
            </div>
          )}

          <label className="field">
            <span>Reason for undoing completion *</span>
            <textarea
              name="reason"
              rows={3}
              maxLength={500}
              placeholder="Explain why this completion was recorded by mistake or why the task needs to reopen."
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setError(null);
              }}
              required
            />
          </label>

          <label className="checkbox-field">
            <input
              name="confirmed"
              type="checkbox"
              checked={confirmed}
              onChange={(e) => {
                setConfirmed(e.target.checked);
                setError(null);
              }}
            />
            <span>
              I confirm {activity.name} ({formatLongDate(activity.scheduledDate, false)}) should reopen on its existing
              schedule.
            </span>
          </label>

          <div className="form-card__footer">
            <span className="muted-sm">* Required fields</span>
            <div className="form-card__buttons">
              <button type="button" className="button button--ghost" onClick={onCancel} disabled={submitting}>
                Keep completion
              </button>
              <button type="submit" className="button button--danger" disabled={submitting}>
                {submitting ? "Undoing…" : "Confirm undo completion"}
              </button>
            </div>
          </div>
        </form>

        <aside className="side-stack">
          <section className="card detail-card">
            <h2>Completion being undone</h2>
            <dl className="detail-list">
              <div className="detail-list__row">
                <dt>Activity reference</dt>
                <dd>{activity.reference}</dd>
              </div>
              <div className="detail-list__row">
                <dt>Scheduled</dt>
                <dd>{formatShortDateTime(activity.scheduledDate, activity.scheduledTime)}</dd>
              </div>
              {completion && (
                <>
                  <div className="detail-list__row">
                    <dt>Recorded completion</dt>
                    <dd>{formatShortDateTime(completion.completedDate, completion.completedTime)}</dd>
                  </div>
                  <div className="detail-list__row">
                    <dt>Recorded by</dt>
                    <dd>
                      {completion.recordedBy} ({formatManilaTimestamp(completion.recordedAt)})
                    </dd>
                  </div>
                </>
              )}
              <div className="detail-list__row">
                <dt>Undoing as</dt>
                <dd>{operatorUsername}</dd>
              </div>
            </dl>
            {completion && (
              <div className="detail-notes">
                <h3>Recorded completion notes</h3>
                <p className="muted-sm">{completion.completionNotes}</p>
              </div>
            )}
          </section>

          <section className="callout callout--info">
            <p className="callout__title">History stays intact</p>
            <p className="callout__body">
              Both Owner and Employee will continue to see this completion, any corrections, and who undid it, when, and
              why. Calendar actions do not change Inventory stock.
            </p>
          </section>
        </aside>
      </div>
    </div>
  );
}
