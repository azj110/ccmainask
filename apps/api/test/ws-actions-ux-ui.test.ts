// Lane am-actions-ux: the workspace screens in a real browser (Playwright chromium) on the dev server's
// /__ws harness, which loads the real ws-*.js files against the seeded memoryDb (invented people and
// aggregates only). Each flow clicks through what a person would: edit inline, a version conflict,
// cancel a branch, delete and restore, evidence with a file, own channel, board filters and bulk,
// and the digest line on an empty My day.
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { chromium, type Browser, type Page } from "@playwright/test";
import { createWsDevApp } from "../../../scripts/action-mcp/ws-dev-server.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
let server: Server;
let browser: Browser;
let base = "";
beforeAll(async () => {
  const app = await createWsDevApp();
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch();
}, 60_000);
afterAll(async () => {
  // closes the browser and the server
  await browser?.close();
  await new Promise<void>((r) => server.close(() => r()));
}, 30_000);
beforeEach(async () => {
  await fetch(base + "/__dev/reset", { method: "POST" });
});

async function call(as: string, method: string, path: string, body?: unknown) {
  const r = await fetch(base + "/uat/api/octa/ws" + path, {
    method,
    headers: { "Content-Type": "application/json", "x-ws-viewer": as },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return (await r.json()) as any;
}
const key = () => "k-" + Math.random().toString(36).slice(2);
async function confirmed(as: string, preview: any) {
  const r = await call(as, "POST", "/confirm", {
    token: preview.preview.token,
    idempotencyKey: key(),
  });
  expect(r.ok).toBe(true);
  return r.result;
}

async function open(as: string, hash: string): Promise<Page> {
  const page = await browser.newPage();
  page.setDefaultTimeout(15_000);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  (page as any).errors = errors;
  await page.goto(`${base}/__ws?as=${as}#${hash}`);
  await page.waitForFunction(() => (window as any).__wsReady === true);
  return page;
}
const dialog = (page: Page) => page.locator("dialog[open]").last();
async function done(page: Page) {
  expect((page as any).errors).toEqual([]);
  await page.close();
}

describe("action page", () => {
  it("edits inline: preview shows before → after, saving keeps the old value under Changes", async () => {
    const page = await open("u-ch", "ws/action/A-1002");
    await page.locator('.ws-action-head [data-ws-op="edit"]').click();
    const title = page.locator("#ws-edit-title");
    await title.fill("Lift CONGO OP to IP at Banjara Hills to 20%");
    await page.getByRole("button", { name: "Preview changes" }).click();
    await expect
      .poll(() => dialog(page).innerText())
      .toMatch(/now[\s\S]*after/i);
    expect(await dialog(page).innerText()).toContain("to 20%");
    await dialog(page).getByRole("button", { name: "Save changes" }).click();
    await page.getByRole("heading", { name: "What done looks like" }).waitFor();
    await expect
      .poll(() => page.locator(".ws-action-head").innerText())
      .toContain("Saved");
    const saved = await call("u-ch", "GET", "/actions/A-1002");
    expect(saved.action).toMatchObject({
      title: "Lift CONGO OP to IP at Banjara Hills to 20%",
      version: 7,
    });
    await page.getByRole("button", { name: "Changes" }).click();
    expect(
      await page.locator(".ws-thread, .ws-card").last().innerText(),
    ).toBeTruthy();
    const thread = await page
      .getByRole("region", { name: /Thread/ })
      .innerText();
    expect(thread).toMatch(/edited|changed/i);
    expect(thread).not.toMatch(/commented in Claude/);
    await done(page);
  }, 60_000);

  it("names a version conflict when someone else saves while the preview is open", async () => {
    const page = await open("u-ch", "ws/action/A-1002?edit=1");
    await page.locator("#ws-edit-title").fill("A title from the website");
    await page.getByRole("button", { name: "Preview changes" }).click();
    await dialog(page).getByRole("button", { name: "Save changes" }).waitFor();
    // Someone else edits the same action first.
    await confirmed(
      "u-ch",
      await call("u-ch", "POST", "/preview/edit/A-1002", {
        title: "A title from WhatsApp",
      }),
    );
    await dialog(page).getByRole("button", { name: "Save changes" }).click();
    await expect
      .poll(() => dialog(page).innerText())
      .toMatch(/changed|reload/i);
    await dialog(page).getByRole("button", { name: "Back to edit" }).click();
    await expect
      .poll(() => page.locator(".ws-edit").innerText())
      .toMatch(/Someone changed this action while you were editing/);
    await done(page);
  }, 60_000);

  it("cancels a parent and its open branch with a reason; the state banner says who and why", async () => {
    const page = await open("u-ch", "ws/action/A-1002");
    await page.getByRole("button", { name: "Cancel action" }).click();
    await dialog(page)
      .getByLabel(/Also cancel the open actions/)
      .waitFor();
    expect(
      await dialog(page)
        .getByLabel(/Also cancel the open actions/)
        .isChecked(),
    ).toBe(true);
    await dialog(page).getByRole("button", { name: "Next: check it" }).click();
    await expect
      .poll(() => dialog(page).innerText())
      .toMatch(/cancelled with it/);
    await dialog(page).getByRole("button", { name: "Cancel action" }).click();
    await page.locator(".ws-banner", { hasText: "Cancelled." }).waitFor();
    expect(await page.locator(".ws-banner").first().innerText()).toMatch(
      /Sunita Varma/,
    );
    expect((await call("u-ch", "GET", "/actions/A-1003")).action.status).toBe(
      "cancelled",
    );
    expect(
      await page.getByRole("button", { name: "Cancel action" }).count(),
    ).toBe(0);
    await done(page);
  }, 60_000);

  it("deletes a proposal raised by mistake; an admin finds it under Deleted on the board and restores it", async () => {
    const raised = await confirmed(
      "u-ch",
      await call("u-ch", "POST", "/preview/raise", {
        title: "Weekly pharmacy review",
        expectedResult: "Pharmacy reviews happen every week.",
        type: "process",
        unitKey: "banjara",
        ownerId: "u-uh-ban",
        target: { kind: "unit", key: "banjara", label: "Banjara" },
        verification: "raiser",
        dueDate: "2026-12-20",
      }),
    );
    const page = await open("u-ch", "ws/action/" + raised.actionId);
    await page.locator('.ws-action-head [data-ws-op="delete"]').click();
    await dialog(page).getByRole("button", { name: "Next: check it" }).click();
    await expect
      .poll(() => dialog(page).innerText())
      .toMatch(/restore it within 30 days/);
    await dialog(page)
      .getByRole("button", { name: "Delete", exact: true })
      .click();
    await page.locator(".ws-banner", { hasText: "Deleted." }).waitFor();
    await done(page);

    const board = await open("u-admin", "ws/board");
    await board.locator(".ws-results-count").waitFor();
    expect(await board.locator(".ws-board-results").innerText()).not.toContain(
      "Weekly pharmacy review",
    );
    await board.getByLabel("Deleted").check();
    await expect
      .poll(() => board.locator(".ws-board-results").innerText())
      .toContain("Weekly pharmacy review");
    await board.getByRole("link", { name: "Weekly pharmacy review" }).click();
    await board.locator('.ws-action-head [data-ws-op="restore"]').click();
    await dialog(board).getByRole("button", { name: "Restore" }).click();
    await expect
      .poll(() => board.locator(".ws-action-head").innerText())
      .toMatch(/Proposed|Waiting/i);
    await done(board);

    const owner = await open("u-uh-ban", "ws/board");
    await owner.locator(".ws-results-count").waitFor();
    expect(await owner.getByLabel("Deleted").count()).toBe(0);
    await done(owner);
  }, 90_000);

  it("adds evidence with a PNG; the Files card links the download", async () => {
    const page = await open("u-uh-ban", "ws/action/A-1002");
    await page.getByRole("button", { name: "Add evidence" }).first().click();
    await dialog(page)
      .getByLabel("What was done")
      .fill("Call list for the week attached.");
    const png = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3,
    ]);
    await dialog(page)
      .getByLabel("File (optional)")
      .setInputFiles({ name: "proof.png", mimeType: "image/png", buffer: png });
    await dialog(page).getByRole("button", { name: "Add evidence" }).click();
    const link = page.locator(".ws-files .ws-file-link");
    await link.waitFor();
    expect(await link.innerText()).toMatch(/Image from Rahul Desai/);
    const href = (await link.getAttribute("href"))!;
    expect(href).toMatch(
      /\/uat\/api\/octa\/ws\/actions\/A-1002\/files\/[0-9a-f-]{36}\.png$/,
    );
    const r = await fetch(base + href, { headers: { "x-ws-viewer": "u-ch" } });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).equals(png)).toBe(true);
    await done(page);
  }, 60_000);
});

describe("board, raise, preferences, My day", () => {
  it("filters by whose and sort, and bulk-extends the due date of the selected actions after a preview", async () => {
    const page = await open("u-ch", "ws/board");
    await page.locator(".ws-results-count").waitFor();
    await page.getByLabel("Whose").selectOption("raised");
    await expect.poll(() => page.url()).toMatch(/who=raised/);
    await page.getByLabel("Sort").selectOption("updated");
    await expect.poll(() => page.url()).toMatch(/sort=updated/);
    const boxes = page.locator(".ws-board-results .ws-check");
    await expect.poll(() => boxes.count()).toBeGreaterThan(1);
    await boxes.nth(0).check();
    await boxes.nth(1).check();
    await page.getByText("2 selected").waitFor();
    await page.getByRole("button", { name: "Extend due…" }).click();
    await dialog(page).getByLabel("New due date").fill("2027-01-15");
    await dialog(page).getByRole("button", { name: "Preview" }).click();
    await expect
      .poll(() => dialog(page).innerText())
      .toMatch(/→ (Fri )?15 Jan/);
    await dialog(page).getByRole("button", { name: "Save all" }).click();
    await expect
      .poll(() => page.locator(".ws-toast").last().innerText())
      .toMatch(/saved/);
    const list = await call("u-ch", "GET", "/actions?who=raised&sort=updated");
    expect(
      list.actions.filter((a: any) => a.dueDate === "2027-01-15").length,
    ).toBeGreaterThanOrEqual(1);
    await done(page);
  }, 90_000);

  it("raise keeps a draft in this browser and prefills from the address", async () => {
    const page = await open("u-ch", "ws/raise?unit=banjara&type=process");
    await page.getByLabel("Title").fill("Daily huddle on discharge delays");
    await page
      .locator(".ws-draft-note")
      .getByText("Draft kept in this browser.")
      .waitFor();
    expect(await page.getByLabel("Type").inputValue()).toBe("process");
    await page.reload();
    await page.waitForFunction(() => (window as any).__wsReady === true);
    await expect
      .poll(() => page.getByLabel("Title").inputValue())
      .toBe("Daily huddle on discharge delays");
    await page.getByRole("button", { name: "Discard draft" }).click();
    expect(await page.getByLabel("Title").inputValue()).toBe("");
    await done(page);
  }, 60_000);

  it("a person changes their own channel; WhatsApp is refused without a phone", async () => {
    const page = await open("u-uh-ban", "ws/prefs");
    await page.getByRole("button", { name: "Save channel" }).waitFor();
    await page.getByLabel(/^Both\./).check();
    await page.getByRole("button", { name: "Save channel" }).click();
    await expect
      .poll(() => page.locator(".ws-toast").last().innerText())
      .toMatch(/Notices go on WhatsApp and by email/);
    expect((await call("u-uh-ban", "GET", "/preferences")).channel).toBe(
      "both",
    );
    await done(page);

    const slm = await open("u-slm-dr", "ws/prefs");
    await slm.getByRole("button", { name: "Save channel" }).waitFor();
    expect(await slm.getByLabel(/^WhatsApp\./).isDisabled()).toBe(true);
    expect(await slm.locator("main").innerText()).toMatch(
      /WhatsApp needs your mobile number/,
    );
    await done(slm);
  }, 60_000);

  it("My day's empty state names the digest channel that is really on, and says nothing when none is", async () => {
    const page = await open("u-mkt", "ws/day");
    const empty = page.locator(".ws-empty");
    await empty.waitFor();
    expect(await empty.innerText()).toMatch(
      /You'll get the digest on WhatsApp\./,
    );
    expect(await empty.innerText()).not.toMatch(/by email/);
    await done(page);
    const off = await call("u-admin", "POST", "/preview/setting", {
      key: "staff_wa.enabled",
      unitKey: null,
      value: "off",
      startsOn: "2026-12-07",
    });
    await confirmed("u-admin", off);
    const again = await open("u-mkt", "ws/day");
    await again.locator(".ws-empty").waitFor();
    expect(await again.locator(".ws-empty").innerText()).not.toMatch(/digest/);
    await done(again);
  }, 60_000);
});
