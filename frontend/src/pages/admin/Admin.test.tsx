import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Me } from "../../lib/types";
import { env, renderWithApp, stubFetch, type Fixture } from "../../test/render";
import { ACCESS, AUDIT, em, HEALTH, meOf, PEOPLE, REFERENCE, VIEWER, WORKSPACE_USERS } from "../routing/__fixtures__/govern";
import Admin from "./Admin";

const SLOW = { timeout: 5000 };

function routes(over: Record<string, Fixture> = {}, me: Me = meOf()): Record<string, Fixture> {
  return {
    "/api/me": me,
    "/api/reference": env(REFERENCE),
    "/api/people": env(PEOPLE),
    "/api/access/admins": ACCESS,
    "/api/access/workspace-users": { users: WORKSPACE_USERS, source: "scim", reason: null },
    "/api/access/roles": { ok: true },
    "/api/access/roles/revoke": { ok: true },
    "/api/audit": env(AUDIT),
    "/api/health": HEALTH,
    "/api/admin/reset-demo": { ok: true, counts: { person: 27, routing_rule: 30, transfer_request: 40 } },
    ...over,
  };
}

function bodyOf(fn: ReturnType<typeof stubFetch>["fn"], method: string, url: string): Record<string, unknown> | undefined {
  const call = [...fn.mock.calls].reverse().find(([u, init]) => String(u) === url && (init?.method ?? "GET") === method);
  return call ? JSON.parse(String(call[1]?.body ?? "{}")) : undefined;
}
const count = (calls: string[], prefix: string) => calls.filter((c) => c.startsWith(prefix)).length;
const open = () => renderWithApp(<Admin />, { route: "/admin" });
const row = (email: string) => screen.getAllByTestId("person-row").find((r) => r.dataset.email === email)!;

describe("Admin — access", () => {
  it("lists admins and coordinators with their source, and every other section renders", async () => {
    stubFetch(routes());
    open();
    const card = await screen.findByTestId("access-card");
    await waitFor(() => expect(within(card).getAllByTestId("access-admin")).toHaveLength(2));
    const [deployer, granted] = within(card).getAllByTestId("access-admin");
    expect(deployer).toHaveTextContent("Deployer");
    expect(within(deployer).queryByRole("button", { name: /revoke/i })).not.toBeInTheDocument();
    expect(granted).toHaveTextContent("Granted");
    expect(granted).toHaveTextContent("Runs the CoE routing reviews");
    expect(within(granted).getByRole("button", { name: `Revoke admin from ${em("julia.novak")}` })).toBeInTheDocument();
    expect(within(card).getByTestId("access-coordinator")).toHaveTextContent("Sam Okafor");

    expect(within(screen.getByTestId("people-FINANCE")).getAllByTestId("person-row").length).toBe(7);
    expect(row(em("henrik.olsen"))).toHaveTextContent("INACTIVE");
    expect(row(em("lukas.brenner"))).toHaveTextContent("delegate Sofia Marchetti");
    expect(within(row(em("lukas.brenner"))).getByTestId("ooo")).toHaveTextContent("5 Dec 2026 – 18 Dec 2026");
    expect(await screen.findByTestId("health-lakebase")).toHaveTextContent("4.2 ms");
    expect(screen.getByTestId("health-lakebase")).toHaveAttribute("data-ok", "true");
    expect(screen.getByTestId("health-seed")).toHaveTextContent("routing_rule 30");
    expect(screen.getAllByTestId("health-flag").map((f) => f.textContent)).toEqual(["Writes: on", "Kiosk: off", "Demo personas: on", "AI briefs: on"]);
    expect(await screen.findAllByTestId("audit-row")).toHaveLength(2);
    expect(screen.getAllByTestId("source-pill")[0]).toHaveAttribute("data-source", "lakebase");
  });

  it("grant: the picker debounces (300 ms), strips quotes and backslashes, picks a workspace user and posts {email, role, reason}", async () => {
    const { fn, calls } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    const form = await screen.findByTestId("grant-form", {}, SLOW);
    await user.type(within(form).getByTestId("user-picker"), '"morg\\');
    expect(count(calls, "GET /api/access/workspace-users")).toBe(0); // nothing until the user pauses
    await waitFor(() => expect(count(calls, "GET /api/access/workspace-users")).toBe(1));
    expect(calls).toContain("GET /api/access/workspace-users?q=morg");
    await user.click(await within(form).findByRole("button", { name: /Morgan Lee/ }));
    expect(within(form).getByTestId("user-picker")).toHaveValue(em("morgan.lee"));
    await user.selectOptions(within(form).getByTestId("grant-role"), "admin");
    await user.click(within(form).getByTestId("grant-submit"));
    expect(within(form).getByText("A reason is required.")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/access/roles")).toBeUndefined();
    await user.type(within(form).getByTestId("reason-input"), "Owns the Q1 routing review");
    await user.click(within(form).getByTestId("grant-submit"));
    await waitFor(() => expect(screen.getByTestId("access-result")).toHaveTextContent(`${em("morgan.lee")} is now an admin.`));
    expect(bodyOf(fn, "POST", "/api/access/roles")).toEqual({ email: em("morgan.lee"), role: "admin", reason: "Owns the Q1 routing review" });
  });

  it("any email works: one the directory does not know warns 'not a workspace user yet' and still grants", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    const form = await screen.findByTestId("grant-form", {}, SLOW);
    await user.type(within(form).getByTestId("user-picker"), "New.Lead@Partner.example");
    expect(await within(form).findByTestId("not-workspace-user")).toHaveTextContent("Not a workspace user yet");
    await user.type(within(form).getByTestId("reason-input"), "External CoE lead");
    await user.click(within(form).getByTestId("grant-submit"));
    await waitFor(() => expect(bodyOf(fn, "POST", "/api/access/roles")).toEqual({ email: "new.lead@partner.example", role: "coordinator", reason: "External CoE lead" }));
  });

  it("revoke: confirm + reason posts {email, role, reason}", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: `Revoke admin from ${em("julia.novak")}` }, SLOW));
    const dlg = await screen.findByTestId("revoke-dialog");
    await user.click(within(dlg).getByTestId("revoke-confirm"));
    expect(within(dlg).getByText("A reason is required.")).toBeInTheDocument();
    await user.type(within(dlg).getByTestId("reason-input"), "Moved to another team");
    await user.click(within(dlg).getByTestId("revoke-confirm"));
    await waitFor(() => expect(screen.getByTestId("access-result")).toHaveTextContent(`${em("julia.novak")} is no longer an admin.`));
    expect(bodyOf(fn, "POST", "/api/access/roles/revoke")).toEqual({ email: em("julia.novak"), role: "admin", reason: "Moved to another team" });
  });

  it("revoke: the server's 409 guard (last admin / bootstrap admin) is shown in the dialog", async () => {
    stubFetch(routes({ "/api/access/roles/revoke": { __status: 409, __body: { detail: "The last admin cannot be revoked", code: "last_admin" } } }));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: `Revoke coordinator from ${em("sam.okafor")}` }, SLOW));
    const dlg = await screen.findByTestId("revoke-dialog");
    await user.type(within(dlg).getByTestId("reason-input"), "Cleanup");
    await user.click(within(dlg).getByTestId("revoke-confirm"));
    expect(await within(dlg).findByTestId("form-error")).toHaveTextContent("The last admin cannot be revoked");
  });

  it("non-admins: 403 renders read-only notices and nothing crashes; they may still edit their own out-of-office", async () => {
    stubFetch(routes({ "/api/access/admins": { __status: 403, __body: { detail: "admin only", code: "forbidden" } },
      "/api/audit": { __status: 403, __body: { detail: "admin or coordinator only", code: "forbidden" } } }, VIEWER));
    open();
    expect(await screen.findByTestId("access-read-only", {}, SLOW)).toHaveTextContent(`signed in as ${em("ethan.brooks")}`);
    expect(await screen.findByTestId("audit-read-only")).toBeInTheDocument();
    expect(screen.getByTestId("demo-read-only")).toHaveTextContent("Only app admins can reset the demo");
    expect(screen.queryByTestId("grant-form")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add person/i })).not.toBeInTheDocument();
    expect(screen.getByTestId("people-read-only")).toHaveTextContent("You can still edit your own out-of-office dates and delegate");
    expect(within(row(em("ethan.brooks"))).getByRole("button", { name: "Edit Ethan Brooks" })).toBeInTheDocument();
    expect(within(row(em("dana.whitfield"))).queryByRole("button", { name: /edit/i })).not.toBeInTheDocument();
    expect(await screen.findByTestId("health-lakebase")).toBeInTheDocument();
  });
});

describe("Admin — demo, people, audit", () => {
  it("reset: the confirm explains the scope, needs a reason, posts {reason} and shows the counts", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByTestId("reset-open", {}, SLOW));
    const dlg = await screen.findByTestId("reset-dialog");
    expect(dlg).toHaveTextContent("relative to today");
    expect(dlg).toHaveTextContent("Never touches app admins, coordinators or the audit trail");
    await user.click(within(dlg).getByTestId("reset-confirm"));
    expect(within(dlg).getByText("A reason is required.")).toBeInTheDocument();
    expect(bodyOf(fn, "POST", "/api/admin/reset-demo")).toBeUndefined();
    await user.type(within(dlg).getByTestId("reason-input"), "Fresh start");
    await user.click(within(dlg).getByTestId("reset-confirm"));
    await waitFor(() => expect(screen.getByTestId("reset-result")).toHaveTextContent("Transfer request 40"));
    expect(bodyOf(fn, "POST", "/api/admin/reset-demo")).toEqual({ reason: "Fresh start" });
    expect(screen.queryByTestId("reset-dialog")).not.toBeInTheDocument();
  });

  it("people: clearing an out-of-office PATCHes with a reason, then reloads the directory and the app's people", async () => {
    const { fn, calls } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    await screen.findByTestId("people-FINANCE", {}, SLOW);
    const before = count(calls, "GET /api/people");
    await user.click(within(row(em("lukas.brenner"))).getByRole("button", { name: "Edit Lukas Brenner" }));
    const dlg = await screen.findByTestId("person-dialog");
    await user.click(within(dlg).getByTestId("clear-ooo"));
    await user.selectOptions(within(dlg).getByTestId("delegate-select"), "");
    await user.type(within(dlg).getByTestId("reason-input"), "Back early");
    await user.click(within(dlg).getByTestId("person-save"));
    await waitFor(() => expect(screen.getByTestId("people-result")).toHaveTextContent("Lukas Brenner updated."));
    expect(bodyOf(fn, "PATCH", `/api/people/${encodeURIComponent(em("lukas.brenner"))}`)).toEqual({ ooo_from: null, ooo_to: null, delegate_email: null, reason: "Back early" });
    await waitFor(() => expect(count(calls, "GET /api/people")).toBeGreaterThanOrEqual(before + 2)); // directory + AppState.reloadPeople
  });

  it("people: deactivate needs a reason and PATCHes {active:false}; add person POSTs the new approver", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    await screen.findByTestId("people-FINANCE", {}, SLOW);
    await user.click(await within(row(em("dana.whitfield"))).findByRole("button", { name: "Deactivate Dana Whitfield" }));
    const dlg = await screen.findByTestId("active-dialog");
    await user.type(within(dlg).getByTestId("reason-input"), "Left the company");
    await user.click(within(dlg).getByTestId("active-confirm"));
    await waitFor(() => expect(bodyOf(fn, "PATCH", `/api/people/${encodeURIComponent(em("dana.whitfield"))}`)).toEqual({ active: false, reason: "Left the company" }));

    await user.click(screen.getByRole("button", { name: /add person/i }));
    const add = await screen.findByTestId("add-person-dialog");
    await user.type(within(add).getByTestId("user-picker"), em("rosa.vidal"));
    await user.type(within(add).getByLabelText("Display name"), "Rosa Vidal");
    await user.type(within(add).getByLabelText("Title"), "Finance Controller — Vision LATAM");
    await user.selectOptions(within(add).getByLabelText("Franchise"), "Vision");
    await user.selectOptions(within(add).getByLabelText("Region"), "LATAM");
    await user.type(within(add).getByTestId("reason-input"), "Closes the Vision LATAM gap");
    await user.click(within(add).getByTestId("add-person-save"));
    await waitFor(() => expect(bodyOf(fn, "POST", "/api/people")).toEqual({ email: em("rosa.vidal"), display_name: "Rosa Vidal",
      title: "Finance Controller — Vision LATAM", function: "FINANCE", franchise: "Vision", region: "LATAM", reason: "Closes the Vision LATAM gap" }));
  });

  it("audit rows expand to their before / after JSON", async () => {
    stubFetch(routes());
    const user = userEvent.setup();
    open();
    const rows = await screen.findAllByTestId("audit-row", {}, SLOW);
    expect(rows[0]).toHaveTextContent("routing_rule RR-FIN-010");
    expect(rows[0]).toHaveTextContent("Henrik moved to Treasury");
    await user.click(within(rows[0]).getByRole("button", { name: /show before and after of audit 41/i }));
    const detail = await screen.findByTestId("audit-detail");
    expect(detail).toHaveTextContent(em("henrik.olsen"));
    expect(detail).toHaveTextContent(em("priya.raman"));
  });
});

describe("Admin — degraded and minimal", () => {
  it("a synthetic directory shows the amber pill and blocks directory edits", async () => {
    stubFetch(routes({ "/api/people": env(PEOPLE, "synthetic", "Lakebase unreachable") }));
    open();
    await screen.findByTestId("people-FINANCE", {}, SLOW);
    expect(screen.getAllByTestId("source-pill")[0]).toHaveAttribute("data-source", "synthetic");
    await waitFor(() => expect(screen.getByTestId("people-read-only")).toHaveTextContent("labelled synthetic view"));
    expect(screen.queryByRole("button", { name: "Edit Lukas Brenner" })).not.toBeInTheDocument();
  });

  it("minimal payloads (no roles, empty directory and audit, store and Lakebase down) render without crashing", async () => {
    stubFetch(routes({
      "/api/access/admins": { admins: [], coordinators: [], store: { ok: false, error: "Lakebase down" } },
      "/api/people": env([]),
      "/api/audit": env([]),
      "/api/health": { ...HEALTH, status: "degraded", lakebase: { ok: false, latency_ms: null, error: "timeout" }, seed: { status: "skipped", counts: {} } },
    }));
    open();
    expect(await screen.findByText(/The role store is unavailable \(Lakebase down\)/, {}, SLOW)).toBeInTheDocument();
    expect(screen.getByText("No admins listed")).toBeInTheDocument();
    expect(screen.queryByTestId("grant-form")).not.toBeInTheDocument();
    expect(await screen.findByText("No people in the directory")).toBeInTheDocument();
    expect(await screen.findByText("No audit rows")).toBeInTheDocument();
    expect(await screen.findByTestId("health-lakebase")).toHaveAttribute("data-ok", "false");
    expect(screen.getByTestId("health-lakebase")).toHaveTextContent("timeout");
    expect(screen.getByTestId("health-card")).toHaveTextContent("degraded");
  });
});
