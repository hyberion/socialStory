import { mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { Hono } from "hono";
import { DATA_DIR } from "./paths.js";

/**
 * The home page's contact form (fabulmea.com). Messages are saved as one
 * JSON file each in .data/contact/, to read on the server:
 *   ls ~/socialStory/data/contact   and   cat <file>
 * and, when email is set up (RESEND_API_KEY and CONTACT_TO), emailed on
 * with the subject "Fabulmea inquiry" and the sender as reply-to. If the
 * email fails, the message is still saved.
 *
 * Open to anyone, so: a hidden "website" field that only robots fill in
 * (they get a polite yes and nothing is saved), a few messages per address
 * per hour, and short length limits. The form asks people not to include
 * children's details; nothing here is shared or sent anywhere.
 */

export interface ContactMessage {
  name: string;
  email: string;
  role: string;
  message: string;
  receivedAt: string;
}

const LIMITS = { name: 120, email: 200, role: 40, message: 4000 } as const;
const PER_HOUR = 5;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Sends one message on by email. Throws if it couldn't. */
export type DeliverMessage = (msg: ContactMessage) => Promise<void>;

/** Resend (https://resend.com): one HTTPS call per message. */
export function resendDelivery(apiKey: string, to: string, from: string): DeliverMessage {
  return async (msg) => {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from,
        to: [to],
        reply_to: msg.email,
        subject: "Fabulmea inquiry",
        text: `From: ${msg.name} <${msg.email}>\nI'm a: ${msg.role}\nSent: ${msg.receivedAt}\n\n${msg.message}\n`,
      }),
    });
    if (!res.ok) throw new Error(`Resend said ${res.status}`);
  };
}

export function contactRoutes(options: { dataDir?: string; now?: () => Date; deliver?: DeliverMessage } = {}) {
  const dataDir = options.dataDir ?? DATA_DIR;
  const now = options.now ?? (() => new Date());
  const recent = new Map<string, number[]>();
  const routes = new Hono();

  routes.post("/", async (c) => {
    // A plain form post (no JavaScript) goes back to the page; the page's script sends JSON.
    const isForm = (c.req.header("content-type") ?? "").includes("application/x-www-form-urlencoded");
    const reply = (ok: boolean, error?: string, status: 200 | 400 | 429 = 200) =>
      isForm
        ? c.redirect(ok ? "/?sent=1#contact" : "/#contact", 303)
        : ok
          ? c.json({ ok: true })
          : c.json({ ok: false, error }, status);

    let body: Record<string, unknown>;
    try {
      body = isForm ? Object.fromEntries((await c.req.formData()).entries()) : await c.req.json();
    } catch {
      return reply(false, "That didn't send. Please try again.", 400);
    }
    const text = (key: keyof typeof LIMITS | "website") => (typeof body[key] === "string" ? (body[key] as string).trim() : "");

    if (text("website")) return reply(true); // a robot

    const msg: ContactMessage = {
      name: text("name"),
      email: text("email"),
      role: text("role") || "Not said",
      message: text("message"),
      receivedAt: now().toISOString(),
    };
    if (!msg.name || !msg.message) return reply(false, "Please add your name and a message.", 400);
    if (!EMAIL.test(msg.email)) return reply(false, "Please check your email address.", 400);
    for (const [key, max] of Object.entries(LIMITS)) {
      if (msg[key as keyof typeof LIMITS].length > max) return reply(false, "That message is too long. Please shorten it a little.", 400);
    }

    const who = c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "local";
    const hourAgo = now().getTime() - 60 * 60 * 1000;
    const times = (recent.get(who) ?? []).filter((t) => t > hourAgo);
    if (times.length >= PER_HOUR) return reply(false, "Thanks, we've had a few messages from you already. Please try again later.", 429);
    recent.set(who, [...times, now().getTime()]);

    const dir = resolve(dataDir, "contact");
    mkdirSync(dir, { recursive: true });
    const file = `${msg.receivedAt.replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}.json`;
    writeFileSync(resolve(dir, file), JSON.stringify(msg, null, 2));
    if (options.deliver) {
      try {
        await options.deliver(msg);
      } catch (err) {
        // Saved either way; the log says which file, never what it says.
        console.error(`Contact message ${file} saved but not emailed: ${(err as Error).message}`);
      }
    }
    return reply(true);
  });

  return routes;
}
