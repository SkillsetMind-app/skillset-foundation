import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  createBrowserClient: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: mocks.createBrowserClient,
}));

vi.mock("@/lib/supabase/config", () => ({
  assertSupabaseClientConfig: () => ({
    url: "https://project.example.test",
    anonKey: "publishable-test-key",
  }),
}));

let getSupabaseBrowserClient: typeof import("@/lib/supabase/client").getSupabaseBrowserClient;

describe("Supabase browser Realtime channels", () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // The client is a singleton of the module: a fresh one per case.
    vi.resetModules();
    ({ getSupabaseBrowserClient } = await import("@/lib/supabase/client"));
  });

  function clientWithoutToken() {
    const subscribe = vi.fn();
    const channel = { subscribe, unsubscribe: vi.fn() };
    let loaded: () => void = () => {};
    const realtime = {
      accessTokenValue: null as string | null,
      setAuth: vi.fn(() => new Promise<void>((resolve) => {
        loaded = () => { realtime.accessTokenValue = "signed-in"; resolve(); };
      })),
    };
    mocks.createBrowserClient.mockReturnValue({ channel: () => channel, realtime });
    return { subscribe, realtime, load: async () => { loaded(); await new Promise((resolve) => setTimeout(resolve, 0)); } };
  }

  it("joins only once the sign-in token is loaded", async () => {
    const { subscribe, load } = clientWithoutToken();
    const callback = vi.fn();
    getSupabaseBrowserClient().channel("orders").subscribe(callback);
    expect(subscribe).not.toHaveBeenCalled();

    await load();
    expect(subscribe).toHaveBeenCalledExactlyOnceWith(callback, undefined);
  });

  it("does not join a channel removed while it waited", async () => {
    const { subscribe, load } = clientWithoutToken();
    // removeChannel() closes a channel through its own unsubscribe().
    void getSupabaseBrowserClient().channel("orders").subscribe().unsubscribe();

    await load();
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("joins at once when the token is already there", () => {
    const { subscribe, realtime } = clientWithoutToken();
    realtime.accessTokenValue = "signed-in";
    getSupabaseBrowserClient().channel("orders").subscribe();
    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(realtime.setAuth).not.toHaveBeenCalled();
  });

  it("keeps every channel private while preserving its feature config", () => {
    const realtimeChannel = {};
    const originalChannel = vi.fn(() => realtimeChannel);
    mocks.createBrowserClient.mockReturnValue({ channel: originalChannel });

    const client = getSupabaseBrowserClient();
    expect(client.channel("orders")).toBe(realtimeChannel);
    expect(originalChannel).toHaveBeenNthCalledWith(1, "orders#1", {
      config: { private: true },
    });

    client.channel("community-presence:course", {
      config: { presence: { key: "student-1" } },
    });
    expect(originalChannel).toHaveBeenNthCalledWith(2, "community-presence:course#2", {
      config: {
        presence: { key: "student-1" },
        private: true,
      },
    });
  });
});
