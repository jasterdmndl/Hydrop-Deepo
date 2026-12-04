import { describe, expect, it } from "vitest";
import {
  type ActivityView,
  buildMonthGrid,
  completionDraftSignature,
  createRequestTracker,
  currentManilaDateAndTime,
  describeCompletionOutcome,
  describeUndoOutcome,
  formatLongDate,
  formatManilaTimestamp,
  formatMonthHeading,
  formatShortDateTime,
  formatTime12h,
  MAX_SERIES_OCCURRENCES,
  previewRepeatSchedule,
  resolveCalendarSelectedActivity,
  resolveSelectedActivityForDate,
  scheduleDraftSignature,
  shiftMonth,
  undoCompletionDraftSignature,
} from "./calendarView";

function makeActivity(reference: string, scheduledDate: string): ActivityView {
  return {
    reference,
    version: 1,
    name: `Activity ${reference}`,
    scheduledAt: `${scheduledDate}T14:00:00.000Z`,
    scheduledDate,
    scheduledTime: "14:00",
    scheduleNotes: null,
    originalName: `Activity ${reference}`,
    originalScheduledAt: `${scheduledDate}T14:00:00.000Z`,
    originalScheduledDate: scheduledDate,
    originalScheduledTime: "14:00",
    originalScheduleNotes: null,
    status: "SCHEDULED",
    recurrence: "ONE_TIME",
    seriesReference: null,
    seriesIndex: null,
    seriesEndDate: null,
    cancellation: null,
    scheduleHistory: [],
    createdBy: "owner.demo",
    createdAt: "2026-11-18T00:00:00.000Z",
    actualCompletedAt: null,
    completedDate: null,
    completedTime: null,
    completionNotes: null,
    recordedBy: null,
    recordedAt: null,
    completion: null,
  };
}

describe("calendar view helpers", () => {
  it("builds Sunday-first month grids with leading and trailing days", () => {
    const nov2026 = buildMonthGrid("2026-11");
    expect(nov2026).toHaveLength(35);
    expect(nov2026[0]).toEqual({ date: "2026-11-01", dayNumber: 1, inCurrentMonth: true });
    expect(nov2026[29]).toEqual({ date: "2026-11-30", dayNumber: 30, inCurrentMonth: true });
    expect(nov2026[30]).toEqual({ date: "2026-12-01", dayNumber: 1, inCurrentMonth: false });

    const aug2026 = buildMonthGrid("2026-08");
    expect(aug2026).toHaveLength(42);
    expect(aug2026[0]).toEqual({ date: "2026-07-26", dayNumber: 26, inCurrentMonth: false });
  });

  it("shifts and formats months and Manila times", () => {
    expect(shiftMonth("2026-11", -1)).toBe("2026-10");
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2026-01", -1)).toBe("2025-12");
    expect(formatMonthHeading("2026-11")).toBe("November 2026");
    expect(formatTime12h("00:05")).toBe("12:05 AM");
    expect(formatTime12h("14:00")).toBe("2:00 PM");
    expect(formatLongDate("2026-11-12")).toBe("Thursday, November 12, 2026");
    expect(formatLongDate("2026-11-12", false)).toBe("November 12, 2026");
    expect(formatShortDateTime("2026-11-08", "16:00")).toBe("Nov 8 · 4:00 PM");
    expect(formatManilaTimestamp("2026-10-31T16:30:00.000Z")).toBe("Nov 1, 2026 · 12:30 AM");
  });

  it("derives Asia/Manila date/time across UTC midnight", () => {
    const utcLate = new Date("2026-11-18T16:30:00.000Z"); // 2026-11-19 00:30+08:00
    expect(currentManilaDateAndTime(utcLate)).toEqual({
      date: "2026-11-19",
      time: "00:30",
      month: "2026-11",
    });
  });

  it("previews repeating schedules including monthly clamping and the 1,096-occurrence limit", () => {
    expect(
      previewRepeatSchedule({ scheduledDate: "2026-11-10", recurrence: "DAILY", endDate: "2026-11-12" }),
    ).toEqual({ ok: true, dates: ["2026-11-10", "2026-11-11", "2026-11-12"] });

    expect(
      previewRepeatSchedule({ scheduledDate: "2026-11-09", recurrence: "WEEKLY", endDate: "2026-11-25" }),
    ).toEqual({ ok: true, dates: ["2026-11-09", "2026-11-16", "2026-11-23"] });

    expect(
      previewRepeatSchedule({ scheduledDate: "2028-01-31", recurrence: "MONTHLY", endDate: "2028-03-31" }),
    ).toEqual({ ok: true, dates: ["2028-01-31", "2028-02-29", "2028-03-31"] });

    expect(
      previewRepeatSchedule({ scheduledDate: "2027-01-31", recurrence: "MONTHLY", endDate: "2027-04-30" }),
    ).toEqual({ ok: true, dates: ["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"] });

    const atLimit = previewRepeatSchedule({
      scheduledDate: "2026-11-09",
      recurrence: "DAILY",
      endDate: "2029-11-08",
    });
    expect(atLimit.ok).toBe(true);
    if (atLimit.ok) {
      expect(atLimit.dates).toHaveLength(MAX_SERIES_OCCURRENCES);
    }

    const overLimit = previewRepeatSchedule({
      scheduledDate: "2026-11-09",
      recurrence: "DAILY",
      endDate: "2029-11-09",
    });
    expect(overLimit).toEqual({
      ok: false,
      message: "Repeating schedules can include at most 1,096 occurrences at once. Choose an earlier end date.",
    });
  });

  it("keeps the same draft signature for retries and rotates when fields or recurrence change", () => {
    const a = scheduleDraftSignature({
      name: "Filter replacement",
      scheduledDate: "2026-11-12",
      scheduledTime: "14:00",
      scheduleNotes: "Replace 1-micron cartridge.",
    });
    const retry = scheduleDraftSignature({
      name: "  Filter replacement  ",
      scheduledDate: "2026-11-12",
      scheduledTime: "14:00",
      scheduleNotes: "Replace 1-micron cartridge.",
      recurrence: "ONE_TIME",
    });
    const edited = scheduleDraftSignature({
      name: "Filter replacement",
      scheduledDate: "2026-11-12",
      scheduledTime: "14:30",
      scheduleNotes: "Replace 1-micron cartridge.",
    });
    const repeating = scheduleDraftSignature({
      name: "Filter replacement",
      scheduledDate: "2026-11-12",
      scheduledTime: "14:00",
      scheduleNotes: "Replace 1-micron cartridge.",
      recurrence: "WEEKLY",
      endDate: "2026-12-03",
    });
    expect(a).toBe(retry);
    expect(a).not.toBe(edited);
    expect(a).not.toBe(repeating);
  });

  it("ignores stale out-of-order month navigation responses in favor of the latest selected month", async () => {
    const tracker = createRequestTracker();
    const appliedMonths: string[] = [];

    let resolveDec!: (month: string) => void;
    const decPromise = new Promise<string>((resolve) => {
      resolveDec = resolve;
    });
    let resolveJan!: (month: string) => void;
    const janPromise = new Promise<string>((resolve) => {
      resolveJan = resolve;
    });

    async function loadMonth(promise: Promise<string>) {
      const requestId = tracker.next();
      const result = await promise;
      if (!tracker.isCurrent(requestId)) return;
      appliedMonths.push(result);
    }

    const req1 = loadMonth(decPromise);
    const req2 = loadMonth(janPromise);

    resolveJan("2027-01");
    await req2;
    resolveDec("2026-12");
    await req1;

    expect(appliedMonths).toEqual(["2027-01"]);
  });

  it("clears stale activity details when selecting an empty or different date", () => {
    const nov19 = makeActivity("ACT-001", "2026-11-19");
    const nov21a = makeActivity("ACT-002", "2026-11-21");
    const nov21b = makeActivity("ACT-003", "2026-11-21");

    expect(resolveSelectedActivityForDate(nov19, "2026-11-20", [])).toBeNull();
    expect(resolveSelectedActivityForDate(nov19, "2026-11-19", [])).toBeNull();
    expect(resolveSelectedActivityForDate(null, "2026-11-19", [nov19])).toEqual(nov19);
    expect(resolveSelectedActivityForDate(nov19, "2026-11-21", [nov21a, nov21b])).toBeNull();
    expect(resolveSelectedActivityForDate(nov21b, "2026-11-21", [nov21a, nov21b])).toEqual(nov21b);
  });

  it("keeps the same undo completion signature across retries and rotates on reason or completion change", () => {
    const a = undoCompletionDraftSignature({
      reference: "ACT-1113-01",
      expectedVersion: 2,
      completionId: "comp-1",
      reason: "Logged on wrong date",
    });
    const retry = undoCompletionDraftSignature({
      reference: "ACT-1113-01",
      expectedVersion: 2,
      completionId: "comp-1",
      reason: "  Logged on wrong date ",
    });
    const changedReason = undoCompletionDraftSignature({
      reference: "ACT-1113-01",
      expectedVersion: 2,
      completionId: "comp-1",
      reason: "Work not yet done",
    });
    const changedCompletion = undoCompletionDraftSignature({
      reference: "ACT-1113-01",
      expectedVersion: 4,
      completionId: "comp-2",
      reason: "Logged on wrong date",
    });
    expect(a).toBe(retry);
    expect(a).not.toBe(changedReason);
    expect(a).not.toBe(changedCompletion);

    const compSig1 = completionDraftSignature({
      reference: "ACT-1113-01",
      expectedVersion: 1,
      completedDate: "2026-11-13",
      completedTime: "10:00",
      completionNotes: "Done",
    });
    const compSig2 = completionDraftSignature({
      reference: "ACT-1113-01",
      expectedVersion: 3,
      completedDate: "2026-11-13",
      completedTime: "10:00",
      completionNotes: "Done",
    });
    expect(compSig1).not.toBe(compSig2);
  });

  it("Finding 4: resolves an undone history row to the occurrence's current active completion when switching to Calendar", () => {
    const activeCompletion = {
      id: "comp-2",
      status: "ACTIVE" as const,
      actualCompletedAt: "2026-11-19T09:00:00+08:00",
      completedDate: "2026-11-19",
      completedTime: "09:00",
      notes: "Current active notes",
      completionNotes: "Current active notes",
      recordedBy: "owner1",
      recordedAt: "2026-11-19T09:05:00+08:00",
      originalActualCompletedAt: "2026-11-19T09:00:00+08:00",
      originalCompletedDate: "2026-11-19",
      originalCompletedTime: "09:00",
      originalCompletionNotes: "Current active notes",
      corrections: [],
      undone: null,
    };
    const undoneCompletion = {
      id: "comp-1",
      status: "UNDONE" as const,
      actualCompletedAt: "2026-11-18T09:00:00+08:00",
      completedDate: "2026-11-18",
      completedTime: "09:00",
      notes: "Old undone notes",
      completionNotes: "Old undone notes",
      recordedBy: "owner1",
      recordedAt: "2026-11-18T09:05:00+08:00",
      originalActualCompletedAt: "2026-11-18T09:00:00+08:00",
      originalCompletedDate: "2026-11-18",
      originalCompletedTime: "09:00",
      originalCompletionNotes: "Old undone notes",
      corrections: [],
      undone: { reason: "Mistake", undoneBy: "owner1", undoneAt: "2026-11-18T10:00:00+08:00" },
    };

    const currentScheduled: ActivityView = {
      ...makeActivity("ACT-001", "2026-11-19"),
      version: 4,
      status: "COMPLETED",
      completion: activeCompletion,
      completionNotes: activeCompletion.completionNotes,
      completionHistory: [undoneCompletion, activeCompletion],
    };

    const oldHistoryEntry: ActivityView = {
      ...currentScheduled,
      completion: undoneCompletion,
      completionNotes: undoneCompletion.completionNotes,
    };

    const resolvedFromMonth = resolveCalendarSelectedActivity(oldHistoryEntry, [currentScheduled]);
    expect(resolvedFromMonth?.completion?.id).toBe("comp-2");
    expect(resolvedFromMonth?.completionNotes).toBe("Current active notes");

    // Also resolves safely when scheduledActivities doesn't include that month (falls back to completionHistory)
    const resolvedFromFallback = resolveCalendarSelectedActivity(oldHistoryEntry, []);
    expect(resolvedFromFallback?.completion?.id).toBe("comp-2");
    expect(resolvedFromFallback?.completionNotes).toBe("Current active notes");

    // And when the occurrence is currently reopened (no active completion), completion becomes null
    const reopenedEntry: ActivityView = {
      ...makeActivity("ACT-002", "2026-11-20"),
      version: 3,
      status: "SCHEDULED",
      completion: undoneCompletion,
      completionNotes: undoneCompletion.completionNotes,
      completionHistory: [undoneCompletion],
    };
    const resolvedReopened = resolveCalendarSelectedActivity(reopenedEntry, []);
    expect(resolvedReopened?.completion).toBeNull();
    expect(resolvedReopened?.completionNotes).toBeNull();
  });

  it("Findings 1 & 5: describes replayed completion and undo outcomes accurately based on server status", () => {
    const reopenedReplay: ActivityView = {
      ...makeActivity("ACT-001", "2026-11-19"),
      status: "SCHEDULED",
      completion: null,
    };
    expect(describeCompletionOutcome(reopenedReplay, false)).toEqual({
      kind: "reopened",
      title: "Activity ACT-001 is still Scheduled",
      body: expect.stringContaining("reopened"),
    });

    const completedAfterUndoReplay: ActivityView = {
      ...makeActivity("ACT-001", "2026-11-19"),
      status: "COMPLETED",
    };
    expect(describeUndoOutcome(completedAfterUndoReplay)).toEqual({
      kind: "completed",
      title: "Activity ACT-001 is Completed",
      body: expect.stringContaining("new completion remains active"),
    });

    expect(describeUndoOutcome(reopenedReplay)).toEqual({
      kind: "undone",
      title: "Activity ACT-001 reopened",
      body: expect.stringContaining("Completion undone"),
    });
  });

  it("Finding 6: describes replayed completion and undo outcomes on a Cancelled activity accurately", () => {
    const cancelledReplay: ActivityView = {
      ...makeActivity("ACT-009", "2026-11-19"),
      status: "CANCELLED",
      cancellation: {
        reason: "Tank offline",
        cancelledBy: "owner1",
        cancelledAt: "2026-11-19T10:00:00+08:00",
      },
      completion: null,
    };

    expect(describeCompletionOutcome(cancelledReplay, false)).toEqual({
      kind: "cancelled",
      title: "Activity ACT-009 is already Cancelled",
      body: expect.stringContaining("was cancelled"),
    });

    expect(describeUndoOutcome(cancelledReplay)).toEqual({
      kind: "cancelled",
      title: "Activity ACT-009 is already Cancelled",
      body: expect.stringContaining("was cancelled"),
    });
  });
});
