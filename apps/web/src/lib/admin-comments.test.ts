import { describe, expect, it } from "vitest";
import {
  applyInsert,
  applyRemove,
  applyStatusChange,
  commentsHref,
  hasActiveFilters,
  matchesTab,
  primaryActions,
  undoTarget,
} from "./admin-comments";

const counts = { all: 10, pending: 3, visible: 4, hidden: 2, deleted: 1 };

describe("applyStatusChange", () => {
  it("moves one unit between statuses and keeps all", () => {
    expect(applyStatusChange(counts, "pending", "visible")).toEqual({ all: 10, pending: 2, visible: 5, hidden: 2, deleted: 1 });
  });
  it("is a no-op for same status and never goes negative", () => {
    expect(applyStatusChange(counts, "hidden", "hidden")).toBe(counts);
    expect(applyStatusChange({ ...counts, deleted: 0 }, "deleted", "visible").deleted).toBe(0);
  });
});

describe("applyInsert / applyRemove", () => {
  it("adjusts all and the status bucket", () => {
    expect(applyInsert(counts, "visible")).toMatchObject({ all: 11, visible: 5 });
    expect(applyRemove(counts, "deleted")).toMatchObject({ all: 9, deleted: 0 });
  });
});

describe("primaryActions", () => {
  const ids = (status: Parameters<typeof primaryActions>[0], source: "web" | "telegram" = "web") =>
    primaryActions(status, source).map((a) => (a.kind === "reply" ? "reply" : a.id));
  it("shows the right buttons per status", () => {
    expect(ids("pending")).toEqual(["approve", "hide", "reply"]);
    expect(ids("visible")).toEqual(["reply", "hide"]);
    expect(ids("hidden")).toEqual(["show", "reply"]);
    expect(ids("deleted")).toEqual(["restore"]);
  });
  it("does not offer approve for pending telegram comments", () => {
    expect(ids("pending", "telegram")).toEqual(["hide", "reply"]);
  });
});

describe("matchesTab / undoTarget", () => {
  it("matches tabs", () => {
    expect(matchesTab("all", "deleted")).toBe(true);
    expect(matchesTab("pending", "visible")).toBe(false);
  });
  it("cannot undo back to pending", () => {
    expect(undoTarget("pending")).toBeNull();
    expect(undoTarget("hidden")).toBe("hidden");
  });
});

describe("commentsHref / hasActiveFilters", () => {
  it("drops empty and all values, resets page via overrides", () => {
    expect(commentsHref({ status: "all", source: "all", q: "salom", page: 3 }, { page: undefined })).toBe("/admin/fikrlar?q=salom");
    expect(commentsHref({ status: "pending", page: "2" }, { postId: "p1" })).toBe("/admin/fikrlar?status=pending&postId=p1&page=2");
    expect(commentsHref({})).toBe("/admin/fikrlar");
  });
  it("detects active filters", () => {
    expect(hasActiveFilters({ status: "pending", source: "all" })).toBe(false);
    expect(hasActiveFilters({ q: "x" })).toBe(true);
  });
});
