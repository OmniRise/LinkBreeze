import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  demoBlock: vi.fn((): string | null => null),
  getSession: vi.fn(async (): Promise<{ userId: number; username: string; exp: number; pv: number } | null> => ({ userId: 1, username: "admin", exp: Date.now() + 60000, pv: 1 })),
  revalidatePath: vi.fn(),
  updateSetting: vi.fn(async () => undefined),
  runCaptureForwardTest: vi.fn(async (): Promise<{ ok: boolean; detail: string | null }> => ({
    ok: true,
    detail: null,
  })),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/demo", () => ({ demoBlock: mocks.demoBlock }));
vi.mock("@/server/queries", () => ({
  // #124 2B: capability gate (access.ts) resolves the session's role ROW.
  getCapabilitiesForUser: vi.fn(async (): Promise<{ roleText: string; caps: { pagesLimit: number | null; visibility: string; manageAccounts: boolean; manageInstance: boolean } }> => ({
    roleText: "admin",
    caps: { pagesLimit: null, visibility: "manage_all", manageAccounts: true, manageInstance: true },
  })),
  updateSetting: mocks.updateSetting,
}));
// The forwarding server wrapper reads the KV via @/db — mock it wholesale in
// action tests; the wrapper's own behavior is covered by the integration + lib tests.
vi.mock("@/server/capture-forward", () => ({
  runCaptureForwardTest: mocks.runCaptureForwardTest,
  forwardNewSubscriber: vi.fn(async () => undefined),
  readCaptureForwardKv: vi.fn(async () => null),
  setCaptureForwardDeps: vi.fn(),
  CAPTURE_FORWARD_PROVIDER_KEY: "captureForwardProvider",
  CAPTURE_FORWARD_CONFIG_KEY: "captureForwardConfig",
}));

import {
  saveCaptureForwardAction,
  testCaptureForwardAction,
} from "@/server/actions/settings";

function fd(data: Record<string, string>): FormData {
  const f = new FormData();
  for (const [k, v] of Object.entries(data)) f.set(k, v);
  return f;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.demoBlock.mockReturnValue(null);
  mocks.runCaptureForwardTest.mockResolvedValue({ ok: true, detail: null });
});

describe("saveCaptureForwardAction (#12)", () => {
  it("writes provider + normalized config JSON for a webhook", async () => {
    const res = await saveCaptureForwardAction(
      fd({ captureForwardProvider: "webhook", forwardUrl: "https://example.com/hooks/subscribers" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updateSetting).toHaveBeenCalledWith("captureForwardProvider", "webhook");
    expect(mocks.updateSetting).toHaveBeenCalledWith(
      "captureForwardConfig",
      JSON.stringify({ url: "https://example.com/hooks/subscribers" }),
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/settings");
  });

  it("writes provider + normalized config JSON for listmonk (list ids parsed)", async () => {
    const res = await saveCaptureForwardAction(
      fd({
        captureForwardProvider: "listmonk",
        forwardUrl: "https://listmonk.example.com/api/subscribers",
        forwardUsername: "api",
        forwardApiKey: "tok",
        forwardListIds: "2,7",
      }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updateSetting).toHaveBeenCalledWith(
      "captureForwardConfig",
      JSON.stringify({
        url: "https://listmonk.example.com/api/subscribers",
        username: "api",
        apiKey: "tok",
        listIds: [2, 7],
      }),
    );
  });

  it("clears both keys when the provider is empty", async () => {
    const res = await saveCaptureForwardAction(
      fd({ captureForwardProvider: "", forwardUrl: "", forwardApiKey: "", forwardListIds: "" }),
    );
    expect(res.success).toBe(true);
    expect(mocks.updateSetting).toHaveBeenCalledWith("captureForwardProvider", "");
    expect(mocks.updateSetting).toHaveBeenCalledWith("captureForwardConfig", "");
  });

  it("rejects a non-http(s) webhook URL and writes nothing", async () => {
    const res = await saveCaptureForwardAction(
      fd({ captureForwardProvider: "webhook", forwardUrl: "ftp://x/y" }),
    );
    expect(res.success).toBe(false);
    expect(mocks.updateSetting).not.toHaveBeenCalled();
  });

  it("rejects an incomplete listmonk config (missing list ids)", async () => {
    const res = await saveCaptureForwardAction(
      fd({
        captureForwardProvider: "listmonk",
        forwardUrl: "https://listmonk.example.com/api/subscribers",
        forwardUsername: "api",
        forwardApiKey: "tok",
        forwardListIds: "",
      }),
    );
    expect(res.success).toBe(false);
    expect(mocks.updateSetting).not.toHaveBeenCalled();
  });

  it("rejects an invalid provider value", async () => {
    const res = await saveCaptureForwardAction(
      fd({ captureForwardProvider: "discord", forwardUrl: "https://x" }),
    );
    expect(res.success).toBe(false);
  });

  it("blocks in demo mode", async () => {
    mocks.demoBlock.mockReturnValue("demo");
    const res = await saveCaptureForwardAction(
      fd({ captureForwardProvider: "webhook", forwardUrl: "https://x" }),
    );
    expect(res.success).toBe(false);
    expect(mocks.updateSetting).not.toHaveBeenCalled();
  });
});

describe("testCaptureForwardAction (#12)", () => {
  it("returns success with null detail when the test forward is delivered", async () => {
    const res = await testCaptureForwardAction();
    expect(res.success).toBe(true);
    expect((res as { detail: string | null }).detail).toBeNull();
  });

  it("surfaces the failure detail inline like the #13 test-send", async () => {
    mocks.runCaptureForwardTest.mockResolvedValue({ ok: false, detail: "HTTP 500" });
    const res = await testCaptureForwardAction();
    expect(res.success).toBe(true);
    expect((res as { detail: string | null }).detail).toBe("HTTP 500");
  });

  it("blocks in demo mode", async () => {
    mocks.demoBlock.mockReturnValue("demo");
    const res = await testCaptureForwardAction();
    expect(res.success).toBe(false);
    expect(mocks.runCaptureForwardTest).not.toHaveBeenCalled();
  });
});
