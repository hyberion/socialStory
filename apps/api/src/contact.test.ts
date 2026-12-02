import { mkdtempSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { contactRoutes } from "./contact.js";

const good = { name: "Pat", email: "pat@example.com", role: "Teacher", message: "Could I try this with my class?" };

function setup() {
  const dataDir = mkdtempSync(join(tmpdir(), "contact-"));
  const app = contactRoutes({ dataDir });
  const send = (body: unknown, ip = "1.2.3.4") =>
    app.request("/", { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json", "x-forwarded-for": ip } });
  const saved = () => (existsSync(join(dataDir, "contact")) ? readdirSync(join(dataDir, "contact")) : []);
  return { dataDir, app, send, saved };
}

describe("contact form", () => {
  it("saves a message", async () => {
    const { send, saved, dataDir } = setup();
    const res = await send(good);
    expect(res.status).toBe(200);
    expect(saved()).toHaveLength(1);
    const msg = JSON.parse(readFileSync(join(dataDir, "contact", saved()[0]!), "utf8"));
    expect(msg).toMatchObject(good);
    expect(msg.receivedAt).toBeTruthy();
  });

  it("asks for what's missing", async () => {
    const { send, saved } = setup();
    expect((await send({ ...good, message: " " })).status).toBe(400);
    expect((await send({ ...good, email: "not an email" })).status).toBe(400);
    expect((await send({ ...good, message: "x".repeat(4001) })).status).toBe(400);
    expect(saved()).toHaveLength(0);
  });

  it("tells robots yes and saves nothing", async () => {
    const { send, saved } = setup();
    expect((await send({ ...good, website: "http://spam.example" })).status).toBe(200);
    expect(saved()).toHaveLength(0);
  });

  it("takes a few messages per address per hour", async () => {
    const { send, saved } = setup();
    for (let i = 0; i < 5; i++) expect((await send(good)).status).toBe(200);
    expect((await send(good)).status).toBe(429);
    expect((await send(good, "5.6.7.8")).status).toBe(200);
    expect(saved()).toHaveLength(6);
  });

  it("emails each message on, and still saves it if the email fails", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "contact-"));
    const sent: string[] = [];
    let fail = false;
    const app = contactRoutes({
      dataDir,
      deliver: async (msg) => {
        if (fail) throw new Error("Resend said 500");
        sent.push(msg.email);
      },
    });
    const send = () =>
      app.request("/", { method: "POST", body: JSON.stringify(good), headers: { "Content-Type": "application/json" } });
    expect((await send()).status).toBe(200);
    expect(sent).toEqual(["pat@example.com"]);
    fail = true;
    expect((await send()).status).toBe(200);
    expect(readdirSync(join(dataDir, "contact"))).toHaveLength(2);
  });

  it("works without JavaScript, going back to the page", async () => {
    const { app, saved } = setup();
    const res = await app.request("/", {
      method: "POST",
      body: new URLSearchParams(good).toString(),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/?sent=1#contact");
    expect(saved()).toHaveLength(1);
  });
});
