import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * Action-level tests for the intake-forms builder CRUD (#125).
 * The public submitFormAction is verified live (no-JS POST round-trip);
 * these tests pin the builder contract: gates, validation, normalization,
 * file cleanup on deletes, and audit emission.
 */

const mocks = vi.hoisted(() => ({
  demoBlock: vi.fn((): string | null => null),
  getSession: vi.fn(async () => ({
    userId: 1,
    username: "admin",
    exp: Date.now() + 60000,
    pv: 1,
    role: "admin",
  })),
  revalidatePath: vi.fn(),
  recordAudit: vi.fn(async () => {}),
  removeSubmissionFiles: vi.fn(async () => {}),
  addSubscriber: vi.fn(async () => {}),
  emitNotification: vi.fn(async () => {}),
  // queries/forms
  createForm: vi.fn(async () => ({ id: 7, pageId: 1, title: "T" })),
  updateForm: vi.fn(async () => {}),
  deleteForm: vi.fn(async () => {}),
  setFormFields: vi.fn(
    async (formId: number, fields: unknown[]) => {
      void formId;
      void fields;
    },
  ),
  getForm: vi.fn(async (): Promise<Record<string, unknown> | null> => ({
    id: 1,
    pageId: 1,
    title: "F",
  })),
  getFormFields: vi.fn(async (): Promise<Array<Record<string, unknown>>> => []),
  getAllSubmissions: vi.fn(
    async (): Promise<Array<{ id: number; data: string }>> => [],
  ),
  getSubmission: vi.fn(
    async (): Promise<{ id: number; formId: number; data: string } | null> =>
      null,
  ),
  deleteSubmission: vi.fn(async () => 1),
  deleteAllSubmissions: vi.fn(async () => 3),
  getSubmissionCount: vi.fn(async () => 0),
  insertSubmission: vi.fn(async () => 1),
  pruneExpiredSubmissions: vi.fn(async () => []),
  // queries
  getPageById: vi.fn(
    async (): Promise<Record<string, unknown> | null> => ({ id: 1, slug: "home", userId: 1 }),
  ),
  getCapabilitiesForUser: vi.fn(async () => ({
    roleText: "admin",
    caps: {
      pagesLimit: null,
      visibility: "manage_all",
      manageAccounts: true,
      manageInstance: true,
    },
  })),
  getDefaultPage: vi.fn(async () => ({ id: 1, slug: "home", userId: 1 })),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("next/headers", () => ({
  headers: vi.fn(async () => new Map()),
  cookies: vi.fn(async () => ({ get: () => undefined })),
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo-guard", () => ({ demoGuard: mocks.demoBlock }));
vi.mock("@/server/audit", () => ({ recordAudit: mocks.recordAudit }));
vi.mock("@/lib/forms/files", () => ({
  removeSubmissionFiles: mocks.removeSubmissionFiles,
  saveSubmissionFiles: vi.fn(),
}));
vi.mock("@/server/queries/forms", () => ({
  createForm: mocks.createForm,
  updateForm: mocks.updateForm,
  deleteForm: mocks.deleteForm,
  setFormFields: mocks.setFormFields,
  getForm: mocks.getForm,
  getFormFields: mocks.getFormFields,
  getAllSubmissions: mocks.getAllSubmissions,
  getSubmission: mocks.getSubmission,
  deleteSubmission: mocks.deleteSubmission,
  deleteAllSubmissions: mocks.deleteAllSubmissions,
  getSubmissionCount: mocks.getSubmissionCount,
  insertSubmission: mocks.insertSubmission,
  pruneExpiredSubmissions: mocks.pruneExpiredSubmissions,
}));
vi.mock("@/server/queries", () => ({
  getPageById: mocks.getPageById,
  getCapabilitiesForUser: mocks.getCapabilitiesForUser,
  getDefaultPage: mocks.getDefaultPage,
  addSubscriber: mocks.addSubscriber,
}));
vi.mock("@/server/notifications/emit", () => ({
  emitNotification: mocks.emitNotification,
}));

import {
  createFormAction,
  deleteFormAction,
  deleteSubmissionsAction,
  setFormFieldsAction,
  submitFormAction,
  updateFormAction,
} from "@/server/actions/forms";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getSession.mockResolvedValue({
    userId: 1,
    username: "admin",
    exp: Date.now() + 60000,
    pv: 1,
    role: "admin",
  });
});

const fd = (entries: Record<string, string>): FormData => {
  const f = new FormData();
  for (const [k, v] of Object.entries(entries)) f.set(k, v);
  return f;
};

describe("createFormAction", () => {
  it("creates a form on the given page and returns its id", async () => {
    const res = await createFormAction(
      fd({ pageId: "1", title: "Contact", submitLabel: "Go" }),
    );
    expect(res.success).toBe(true);
    if (res.success) expect(res.id).toBe(7);
    expect(mocks.createForm).toHaveBeenCalledWith(
      expect.objectContaining({ pageId: 1, title: "Contact", submitLabel: "Go" }),
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      "form.created",
      "form:7",
      expect.anything(),
    );
  });

  it("rejects a missing title", async () => {
    const res = await createFormAction(fd({ pageId: "1", title: "" }));
    expect(res.success).toBe(false);
    expect(mocks.createForm).not.toHaveBeenCalled();
  });

  it("blocks demo mode before touching the session", async () => {
    mocks.demoBlock.mockReturnValueOnce({ success: false, error: "demo" } as never);
    const res = await createFormAction(fd({ pageId: "1", title: "X" }));
    expect(res.success).toBe(false);
    expect(mocks.createForm).not.toHaveBeenCalled();
  });
});

describe("updateFormAction", () => {
  it("persists meta including autoPruneDays clear", async () => {
    const res = await updateFormAction(
      fd({ formId: "1", title: "New", autoPruneDays: "" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updateForm).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ title: "New", autoPruneDays: null }),
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      "form.updated",
      "form:1",
      expect.anything(),
    );
  });

  it("rejects a missing formId", async () => {
    const res = await updateFormAction(fd({ title: "No target" }));
    expect(res.success).toBe(false);
    expect(mocks.updateForm).not.toHaveBeenCalled();
  });
});

describe("setFormFieldsAction", () => {
  it("normalizes and persists the field list", async () => {
    const fields = [
      { type: "text", label: "Name", required: true, maxLength: 100 },
      {
        type: "dropdown",
        label: "Topic",
        options: ["A", "B"],
        placeholder: "pick",
      },
      {
        type: "file",
        label: "Doc",
        fileConfig: { accept: ["pdf"], maxSizeMb: 5 },
      },
    ];
    const res = await setFormFieldsAction(
      fd({ formId: "1", fields: JSON.stringify(fields) }),
    );
    expect(res.success).toBe(true);
    const call = mocks.setFormFields.mock.calls[0]!;
    const [formId, normalized] = call as [number, Array<Record<string, unknown>>];
    expect(formId).toBe(1);
    expect(normalized[0]).toEqual(
      expect.objectContaining({ type: "text", required: true, maxLength: 100, options: null, fileConfig: null }),
    );
    // dropdown keeps options, drops fileConfig; text keeps none of both
    expect(normalized[1]).toEqual(
      expect.objectContaining({ type: "dropdown", options: ["A", "B"], fileConfig: null, placeholder: "pick" }),
    );
    expect(normalized[2]).toEqual(
      expect.objectContaining({
        type: "file",
        fileConfig: { accept: ["pdf"], maxSizeMb: 5 },
        options: null,
        maxLength: null,
      }),
    );
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      "form.fields_updated",
      "form:1",
      { count: 3 },
    );
  });

  it("rejects a file field without a usable file config", async () => {
    const res = await setFormFieldsAction(
      fd({
        formId: "1",
        fields: JSON.stringify([{ type: "file", label: "Doc", fileConfig: { accept: [], maxSizeMb: 0 } }]),
      }),
    );
    expect(res.success).toBe(false);
    expect(mocks.setFormFields).not.toHaveBeenCalled();
  });

  it("rejects malformed JSON payloads", async () => {
    const res = await setFormFieldsAction(
      fd({ formId: "1", fields: "{not json" }),
    );
    expect(res.success).toBe(false);
  });

  it("caps the field list at 30", async () => {
    const fields = Array.from({ length: 31 }, (_, i) => ({
      type: "text",
      label: `F${i}`,
    }));
    const res = await setFormFieldsAction(
      fd({ formId: "1", fields: JSON.stringify(fields) }),
    );
    expect(res.success).toBe(false);
  });
});

describe("deleteFormAction", () => {
  it("cleans submission files, deletes, and audits", async () => {
    mocks.getAllSubmissions.mockResolvedValueOnce([
      { id: 1, data: '{"9":["form-submissions/t/a.png"]}' },
    ]);
    const res = await deleteFormAction(fd({ formId: "1" }));
    expect(res.success).toBe(true);
    expect(mocks.removeSubmissionFiles).toHaveBeenCalledWith(
      '{"9":["form-submissions/t/a.png"]}',
    );
    expect(mocks.deleteForm).toHaveBeenCalledWith(1);
    expect(mocks.recordAudit).toHaveBeenCalledWith("form.deleted", "form:1");
  });
});

describe("deleteSubmissionsAction", () => {
  it("deletes one submission with file cleanup", async () => {
    mocks.getSubmission.mockResolvedValueOnce({
      id: 5,
      formId: 1,
      data: "{}",
    });
    const res = await deleteSubmissionsAction(
      fd({ formId: "1", submissionId: "5" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.removeSubmissionFiles).toHaveBeenCalledWith("{}");
    expect(mocks.deleteSubmission).toHaveBeenCalledWith(5);
    expect(mocks.recordAudit).toHaveBeenCalledWith(
      "form.submission_deleted",
      "form:1",
      { removed: 1 },
    );
  });

  it("rejects a submission that belongs to another form", async () => {
    mocks.getSubmission.mockResolvedValueOnce({
      id: 5,
      formId: 99,
      data: "{}",
    });
    const res = await deleteSubmissionsAction(
      fd({ formId: "1", submissionId: "5" }),
    );
    expect(res.success).toBe(false);
    expect(mocks.deleteSubmission).not.toHaveBeenCalled();
  });

  it("clears all submissions with file cleanup and reports the count", async () => {
    mocks.getAllSubmissions.mockResolvedValueOnce([
      { id: 1, data: "{}" },
      { id: 2, data: "{}" },
      { id: 3, data: "{}" },
    ]);
    const res = await deleteSubmissionsAction(fd({ formId: "1", all: "1" }));
    expect(res.success).toBe(true);
    expect(mocks.removeSubmissionFiles).toHaveBeenCalledTimes(3);
    expect(mocks.deleteAllSubmissions).toHaveBeenCalledWith(1);
    if (res.success) expect(res.removed).toBe(3);
  });
});

// ─── submitFormAction: opt-in subscriber source tagging (email capture V2) ──

const emailFieldRow = (subscribeOptin: number) => ({
  id: 5,
  formId: 1,
  type: "email",
  label: "Email",
  placeholder: null,
  helpText: null,
  required: 1,
  options: null,
  maxLength: 320,
  fileConfig: null,
  subscribeOptin,
  orderIndex: 0,
});

const submitFd = (email: string) => {
  const f = new FormData();
  f.set("formId", "1");
  f.set("ts", String(Date.now() - 5000)); // older than the 2s time-trap
  f.set("website", ""); // honeypot empty
  f.set("5", email);
  return f;
};

describe("submitFormAction opt-in source tagging", () => {
  beforeEach(() => {
    mocks.getPageById.mockResolvedValue({
      id: 1,
      slug: "home",
      userId: 1,
      title: "Home",
    });
  });

  it("tags opt-in signups with the form's title and id, consent line rides as evidence", async () => {
    mocks.getForm.mockResolvedValue({
      id: 1,
      pageId: 1,
      title: "Feedback",
      description: "I agree to receive emails.",
    });
    mocks.getFormFields.mockResolvedValue([emailFieldRow(1)]);
    await submitFormAction(submitFd("me@example.com"));
    expect(mocks.addSubscriber).toHaveBeenCalledWith(
      "me@example.com",
      "I agree to receive emails.",
      "Feedback (#1)",
    );
    expect(mocks.insertSubmission).toHaveBeenCalledTimes(1);
    expect(mocks.emitNotification).toHaveBeenCalledTimes(1);
  });

  it("swallows duplicate-subscriber rejections without losing the submission", async () => {
    mocks.getForm.mockResolvedValue({
      id: 1,
      pageId: 1,
      title: "Subscribe",
      description: null,
    });
    mocks.getFormFields.mockResolvedValue([emailFieldRow(1)]);
    mocks.addSubscriber.mockRejectedValueOnce(new Error("UNIQUE constraint failed"));
    await submitFormAction(submitFd("me@example.com"));
    expect(mocks.addSubscriber).toHaveBeenCalledTimes(1);
    expect(mocks.insertSubmission).toHaveBeenCalledTimes(1);
  });

  it("non-opt-in email fields never touch the subscriber list", async () => {
    mocks.getForm.mockResolvedValue({ id: 1, pageId: 1, title: "Survey", description: null });
    mocks.getFormFields.mockResolvedValue([emailFieldRow(0)]);
    await submitFormAction(submitFd("me@example.com"));
    expect(mocks.addSubscriber).not.toHaveBeenCalled();
    expect(mocks.insertSubmission).toHaveBeenCalledTimes(1);
  });
});

// (appended to the same file; new describe for the v1-parity consent gate)
describe("submitFormAction subscribe-kind consent gate (v1 parity)", () => {
  beforeEach(() => {
    mocks.getPageById.mockResolvedValue({ id: 1, slug: "home", userId: 1, title: "Home" });
  });

  it("adds the subscriber when the consent checkbox is checked", async () => {
    mocks.getForm.mockResolvedValue({
      id: 2, pageId: 1, title: "Subscribe", description: "Join the newsletter.", kind: "subscribe",
    });
    mocks.getFormFields.mockResolvedValue([emailFieldRow(1)]);
    const fd = submitFd("me@example.com");
    fd.set("consent", "on");
    await submitFormAction(fd);
    expect(mocks.addSubscriber).toHaveBeenCalledWith("me@example.com", "Join the newsletter.", "Subscribe (#2)");
  });

  it("records the submission but refuses the subscriber add without consent", async () => {
    mocks.getForm.mockResolvedValue({
      id: 2, pageId: 1, title: "Subscribe", description: "Join the newsletter.", kind: "subscribe",
    });
    mocks.getFormFields.mockResolvedValue([emailFieldRow(1)]);
    await submitFormAction(submitFd("me@example.com"));
    expect(mocks.addSubscriber).not.toHaveBeenCalled();
    expect(mocks.insertSubmission).toHaveBeenCalledTimes(1);
    expect(mocks.emitNotification).toHaveBeenCalledTimes(1);
  });
});
