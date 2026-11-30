import type { StoredNotification } from "../db";

/**
 * Where an alert is delivered. In-app is always on (the notification is
 * stored and shown in the bell). Other channels plug in here; they receive
 * the same stored notification and must never change what it says.
 */
export interface AlertChannel {
  id: string;
  name: string;
  configured: boolean;
  /** Why it is not available, shown in Settings. */
  hint: string;
  send(n: StoredNotification): Promise<void>;
}

export const inAppChannel: AlertChannel = {
  id: "in-app",
  name: "In-app notifications",
  configured: true,
  hint: "",
  async send() {
    // Already stored by the alert service; the web app polls for it.
  },
};

/**
 * Telegram bots are free. Set TELEGRAM_BOT_TOKEN (from @BotFather) and
 * TELEGRAM_CHAT_ID (your chat with the bot) to enable.
 */
export function telegramChannel(token: string | undefined, chatId: string | undefined, doFetch: typeof fetch = fetch): AlertChannel {
  const configured = !!token && !!chatId;
  return {
    id: "telegram",
    name: "Telegram",
    configured,
    hint: configured ? "" : "Free: create a bot with @BotFather, then set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID on the API service.",
    async send(n) {
      if (!configured) return;
      const res = await doFetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: `${n.title}\n\n${n.body}`, disable_web_page_preview: true }),
      });
      if (!res.ok) throw new Error(`Telegram HTTP ${res.status}`);
    },
  };
}

/** Placeholder so Settings can show it; sending email needs an email provider. */
export const emailChannel: AlertChannel = {
  id: "email",
  name: "Email",
  configured: false,
  hint: "Not set up yet. Needs an email-sending service; the channel interface is ready for it.",
  async send() {},
};
