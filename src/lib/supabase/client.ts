"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

import { assertSupabaseClientConfig } from "@/lib/supabase/config";
import type { Database } from "@/lib/supabase/database.types";

// Browser Supabase client, as a lazy singleton. createBrowserClient stores the
// session in cookies (not localStorage) so the server (middleware + RSC) can
// read the same session — this is what makes SSR sign-in work.
let browserClient: SupabaseClient<Database> | null = null;

export function getSupabaseBrowserClient(): SupabaseClient<Database> {
  if (browserClient) {
    return browserClient;
  }

  const { url, anonKey } = assertSupabaseClientConfig();
  const client = createBrowserClient<Database>(url, anonKey);
  browserClient = client;

  // Unique channel per subscription: supabase-js returns the EXISTING channel
  // object when .channel() is called with a topic that's already live, and
  // calling .on() on an already-subscribed channel throws ("cannot add
  // postgres_changes callbacks after subscribe()"). Two components watching
  // the same row (AccountMenu + StatusBanner on users:<uid>, dashboard +
  // learning paths on enrollments:user:<uid>, ...) would crash every
  // authenticated page. Suffixing every topic keeps channels independent;
  // unsubscribe still works because callers hold the channel instance.
  const originalChannel = client.channel.bind(client);
  let channelSeq = 0;
  // Pages arrive from the server already signed in, so components subscribe
  // before this client has read the session cookie. A join sent then carries no
  // sign-in token and the server refuses it (channels are private); the retry
  // comes a second later and whatever changed in between is never shown. So the
  // first joins wait for the token.
  let tokenReady: Promise<unknown> | null = null;
  client.channel = (name, opts) => {
    channelSeq += 1;
    const channel = originalChannel(`${name}#${channelSeq}`, {
      ...opts,
      config: { ...opts?.config, private: true },
    });
    const { subscribe, unsubscribe } = channel;
    let closed = false;
    channel.unsubscribe = (timeout) => {
      closed = true;
      return unsubscribe.call(channel, timeout);
    };
    channel.subscribe = (callback, timeout) => {
      if (client.realtime.accessTokenValue) return subscribe.call(channel, callback, timeout);
      tokenReady ??= client.realtime.setAuth().catch(() => undefined);
      void tokenReady.then(() => {
        // The component may be gone by now: joining would leave a channel nobody closes.
        if (!closed) subscribe.call(channel, callback, timeout);
      });
      return channel;
    };
    return channel;
  };

  return client;
}
