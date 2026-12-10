import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { Me, RoutingRule } from "../../lib/types";
import { env, renderWithApp, stubFetch, type Fixture } from "../../test/render";
import { CAUSES, COVERAGE, em, HISTORY, INSIGHTS, meOf, PEOPLE, PREVIEW, REFERENCE, REROUTES, RULES, VIEWER } from "./__fixtures__/govern";
import Routing from "./Routing";

const SLOW = { timeout: 5000 };
const UPDATED: RoutingRule = { ...RULES[2], approver_email: em("priya.raman"), approver: { email: em("priya.raman"), display_name: "Priya Raman" },
  backup_email: em("sofia.marchetti"), version: 4, flags: [] };

function routes(over: Record<string, Fixture> = {}, me: Me = meOf()): Record<string, Fixture> {
  return {
    "/api/me": me,
    "/api/reference": env(REFERENCE),
    "/api/people": env(PEOPLE),
    "/api/routing/rules": env({ rules: RULES, coverage: COVERAGE }),
    "/api/routing/rules/RR-FIN-010": UPDATED,
    "/api/routing/rules/RR-FIN-010/history": env(HISTORY),
    "/api/routing/insights": env({ insights: INSIGHTS, reroutes: REROUTES, legacy_causes: CAUSES }),
    "/api/routing/insights/apply": { applied: UPDATED, insight_id: "INS-INACTIVE-RR-FIN-010" },
    "/api/routing/preview": PREVIEW,
    ...over,
  };
}

/** Body of the last call to `method url`. */
function bodyOf(fn: ReturnType<typeof stubFetch>["fn"], method: string, url: string): Record<string, unknown> | undefined {
  const call = [...fn.mock.calls].reverse().find(([u, init]) => String(u) === url && (init?.method ?? "GET") === method);
  return call ? JSON.parse(String(call[1]?.body ?? "{}")) : undefined;
}

const open = (tab = "rules") => renderWithApp(<Routing />, { route: `/routing?tab=${tab}`, path: "/routing" });

describe("Routing Rules — rules tab", () => {
  it("renders the rules grouped by stage with flags, versions and the inactive approver struck through", async () => {
    stubFetch(routes());
    open();
    const fin = await screen.findByTestId("rules-table-FINANCE", {}, SLOW);
    expect(within(fin).getAllByTestId("data-row")).toHaveLength(4);
    // priority 10 sorts first
    expect(within(fin).getAllByTestId("data-row")[0]).toHaveTextContent("RR-FIN-020");
    expect(within(fin).getAllByTestId("data-row")[0]).toHaveTextContent("≥ $400.0k");
    const stale = within(fin).getAllByTestId("data-row").find((r) => r.textContent?.includes("RR-FIN-010"))!;
    expect(within(stale).getByTestId("approver-inactive")).toHaveTextContent("Henrik Olsen");
    expect(within(stale).getByTestId("flag-badge")).toHaveAttribute("data-flag", "INACTIVE_APPROVER");
    expect(within(stale).getByTestId("rule-version-tag")).toHaveTextContent("v3");
    expect(await within(stale).findByText("Priya Raman")).toBeInTheDocument();
    const ibp = screen.getByTestId("rules-table-IBP");
    expect(within(ibp).getAllByTestId("flag-badge").map((b) => b.getAttribute("data-flag"))).toEqual(["AMBIGUOUS_RULES", "AMBIGUOUS_RULES"]);
    expect(screen.getByTestId("rules-table-TRADE")).toHaveTextContent("any → EMEA");
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
    expect(screen.getByRole("button", { name: "Edit RR-FIN-010" })).toBeInTheDocument();
    expect(screen.queryByTestId("read-only-note")).not.toBeInTheDocument();
  });

  it("filters to flagged rules", async () => {
    stubFetch(routes());
    open();
    await screen.findByTestId("rules-table-FINANCE", {}, SLOW);
    await userEvent.click(screen.getByRole("button", { name: /flagged only/i }));
    expect(within(screen.getByTestId("rules-table-FINANCE")).getAllByTestId("data-row")).toHaveLength(2);
    expect(screen.queryByTestId("rules-table-TRADE")).not.toBeInTheDocument();
  });

  it("is read-only for people without an admin or coordinator role", async () => {
    stubFetch(routes({}, VIEWER));
    open();
    await screen.findByTestId("rules-table-FINANCE", {}, SLOW);
    await waitFor(() => expect(screen.getByTestId("read-only-note")).toHaveTextContent("Admins and Demand CoE coordinators make changes"));
    expect(screen.queryByRole("button", { name: "Edit RR-FIN-010" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /add rule/i })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "History of RR-FIN-010" })).toBeInTheDocument();
  });

  it("edit requires a reason and PUTs the change with expected_version", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Edit RR-FIN-010" }, SLOW));
    const form = await screen.findByTestId("rule-form");
    await waitFor(() => expect(within(form).getByTestId("approver-select")).toHaveValue(em("henrik.olsen")));
    await user.selectOptions(within(form).getByTestId("approver-select"), em("priya.raman"));
    await user.selectOptions(within(form).getByTestId("backup-select"), em("sofia.marchetti"));
    expect(within(form).getByTestId("rule-summary")).toHaveTextContent("changing approver, backup");
    await user.click(within(form).getByTestId("rule-save"));
    expect(within(form).getByText("A reason is required.")).toBeInTheDocument();
    expect(bodyOf(fn, "PUT", "/api/routing/rules/RR-FIN-010")).toBeUndefined();

    await user.type(within(form).getByTestId("reason-input"), "Henrik moved to Treasury");
    await user.click(within(form).getByTestId("rule-save"));
    await waitFor(() => expect(screen.getByTestId("rule-saved")).toHaveTextContent("RR-FIN-010 saved as v4."));
    expect(bodyOf(fn, "PUT", "/api/routing/rules/RR-FIN-010")).toMatchObject({
      expected_version: 3, reason: "Henrik moved to Treasury", approver_email: em("priya.raman"), backup_email: em("sofia.marchetti"),
      stage: "FINANCE", franchise: "Cardiovascular", source_region: "EMEA", dest_region: "*", min_value_usd: 0, max_value_usd: null, sla_hours: 48, priority: 100, active: true,
    });
    expect(screen.queryByTestId("rule-form")).not.toBeInTheDocument();
  });

  it("a stale version (409) says so and offers a reload", async () => {
    stubFetch(routes({ "/api/routing/rules/RR-FIN-010": { __status: 409, __body: { detail: "version 3 is stale (current 4)", code: "version_conflict" } } }));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "Edit RR-FIN-010" }, SLOW));
    const form = await screen.findByTestId("rule-form");
    await user.clear(within(form).getByLabelText("SLA (hours)"));
    await user.type(within(form).getByLabelText("SLA (hours)"), "24");
    await user.type(within(form).getByTestId("reason-input"), "Faster SLA");
    await user.click(within(form).getByTestId("rule-save"));
    expect(await within(form).findByTestId("form-error")).toHaveTextContent("This rule changed since you opened it");
    expect(within(form).getByRole("button", { name: /reload rules/i })).toBeInTheDocument();
  });

  it("adds a rule with POST /routing/rules and a suggested id", async () => {
    const { fn } = stubFetch(routes());
    const base = fn.getMockImplementation()!;
    const created: RoutingRule = { ...RULES[0], rule_id: "RR-FIN-021", franchise: "Vision", source_region: "LATAM", approver_email: em("aisha.bello"),
      approver: { email: em("aisha.bello"), display_name: "Aisha Bello" } };
    fn.mockImplementation(async (input, init) => (init?.method === "POST" && String(input) === "/api/routing/rules"
      ? new Response(JSON.stringify(created), { status: 201, headers: { "content-type": "application/json" } }) : base(input, init)));
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: /add rule/i }, SLOW));
    const form = await screen.findByTestId("rule-form");
    expect(within(form).getByLabelText("Rule id")).toHaveValue("RR-FIN-021");
    await user.selectOptions(within(form).getByLabelText("Franchise"), "Vision");
    await user.selectOptions(within(form).getByLabelText("Source region"), "LATAM");
    await user.selectOptions(within(form).getByTestId("approver-select"), em("aisha.bello"));
    await user.type(within(form).getByTestId("reason-input"), "Close the Vision LATAM gap");
    await user.click(within(form).getByTestId("rule-save"));
    await waitFor(() => expect(screen.getByTestId("rule-saved")).toHaveTextContent("RR-FIN-021 added"));
    expect(bodyOf(fn, "POST", "/api/routing/rules")).toMatchObject({ rule_id: "RR-FIN-021", stage: "FINANCE", franchise: "Vision", source_region: "LATAM",
      dest_region: "*", approver_email: em("aisha.bello"), sla_hours: 48, reason: "Close the Vision LATAM gap" });
  });

  it("the history modal lists every version with who, when, why and the changed fields", async () => {
    stubFetch(routes());
    const user = userEvent.setup();
    open();
    await user.click(await screen.findByRole("button", { name: "History of RR-FIN-010" }, SLOW));
    const dlg = await screen.findByTestId("rule-history");
    const versions = await within(dlg).findAllByTestId("rule-version");
    expect(versions).toHaveLength(3);
    expect(versions[0]).toHaveTextContent("v3");
    expect(versions[0]).toHaveTextContent("current");
    expect(versions[0]).toHaveTextContent("Flag the stale owner");
    expect(versions[0]).toHaveTextContent(`signed in as ${em("alex.admin")}`);
    expect(within(versions[0]).getByTestId("rule-change")).toHaveTextContent("Notes");
    expect(within(versions[1]).getByTestId("rule-change")).toHaveTextContent(`Backup—${em("priya.raman")}`);
    expect(versions[2]).toHaveTextContent("First recorded version");
  });
});

describe("Routing Rules — coverage, insights, tester", () => {
  it("coverage cells show gaps, ambiguity and absent approvers; a click opens the tester prefilled and runs it", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open("coverage");
    const fin = await screen.findByTestId("coverage-FINANCE", {}, SLOW);
    const tints = Object.fromEntries(within(fin).getAllByTestId("coverage-cell").map((c) => [`${c.dataset.franchise}|${c.dataset.region}`, c.dataset.tint]));
    expect(tints).toEqual({ "Orthopaedics|NA": "ok", "Orthopaedics|EMEA": "info", "Cardiovascular|EMEA": "info", "Vision|LATAM": "gap" });
    const ibp = within(screen.getByTestId("coverage-IBP")).getAllByTestId("coverage-cell");
    expect(ibp.map((c) => `${c.dataset.region}:${c.dataset.tint}`)).toEqual(["NA:ok", "EMEA:ambiguous"]); // columns follow the reference region order
    expect(screen.getByTestId("coverage-counts-FINANCE")).toHaveTextContent("1 gaps");
    expect(screen.getByTestId("coverage-legend")).toHaveTextContent("Routing gap");
    expect(screen.getByTestId("coverage-TRADE")).toHaveTextContent("Any franchise");

    await user.click(within(fin).getByRole("button", { name: /Vision · LATAM: Sam Okafor via the CoE fallback queue/ }));
    expect(await screen.findByTestId("route-tester")).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByTestId("decision-card")).toHaveLength(3));
    expect(bodyOf(fn, "POST", "/api/routing/preview")).toEqual({ franchise: "Vision", source_region: "LATAM", dest_region: "NA", value_usd: 100000 });
    expect(screen.getByTestId("tab-tester")).toHaveAttribute("aria-selected", "true");
  });

  it("the tester posts the request and renders the three decisions with reasons and ranked candidates", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open("tester");
    const tester = await screen.findByTestId("route-tester");
    // the reference lists arrive with the page; wait for them, then describe the transfer
    await within(tester).findByRole("option", { name: "Neurovascular" }, SLOW);
    await user.selectOptions(within(tester).getByLabelText("Franchise"), "Orthopaedics");
    await user.selectOptions(within(tester).getByLabelText("Ships from (region)"), "EMEA");
    await user.selectOptions(within(tester).getByLabelText("Ships to (region)"), "NA");
    await user.clear(within(tester).getByLabelText("Goods value (USD)"));
    await user.type(within(tester).getByLabelText("Goods value (USD)"), "250000");
    await user.click(within(tester).getByTestId("tester-run"));
    const cards = await screen.findAllByTestId("decision-card");
    expect(cards.map((c) => c.dataset.stage)).toEqual(["FINANCE", "TRADE", "IBP"]);
    expect(bodyOf(fn, "POST", "/api/routing/preview")).toEqual({ franchise: "Orthopaedics", source_region: "EMEA", dest_region: "NA", value_usd: 250000 });
    expect(cards[0]).toHaveTextContent("Sofia Marchetti");
    expect(cards[0]).toHaveTextContent("Delegate · out of office");
    expect(within(cards[0]).getByTestId("decision-explanation")).toHaveTextContent("out of office until 18 Dec → delegate Sofia Marchetti");
    expect(within(cards[0]).getByTestId("flag-badge")).toHaveAttribute("data-flag", "OUT_OF_OFFICE");
    expect(cards[1]).toHaveTextContent("By rule");
    const cands = within(cards[2]).getAllByTestId("candidate-row");
    expect(cands).toHaveLength(2);
    expect(cands[0]).toHaveAttribute("data-winner", "true");
    expect(cands[0]).toHaveTextContent("RR-IBP-002");
    // "Try" chips come from the coverage warnings and the value-band rule
    expect(screen.getByTestId("tester-tries")).toHaveTextContent("Routing gap: Vision · LATAM → NA");
    expect(screen.getByTestId("tester-tries")).toHaveTextContent("Value band: ≥ $400.0k");
  });

  it("insights: Apply fix needs a reason and posts {insight_id, reason}; a 409 reads as already resolved", async () => {
    const { fn } = stubFetch(routes());
    const user = userEvent.setup();
    open("insights");
    const cards = await screen.findAllByTestId("insight-card", {}, SLOW);
    expect(cards[0]).toHaveTextContent("RR-FIN-010 points at an inactive approver");
    expect(cards[0]).toHaveTextContent("high");
    expect(within(cards[0]).getByRole("link", { name: "XFER-10012" })).toHaveAttribute("href", "/requests/XFER-10012");
    expect(within(cards[0]).getByTestId("insight-suggestion")).toHaveTextContent("Make Priya Raman the approver of RR-FIN-010");
    const ooo = cards.find((c) => c.textContent?.includes("out of office until"))!;
    expect(within(ooo).queryByTestId("apply-fix")).not.toBeInTheDocument();
    expect(screen.getByTestId("legacy-causes")).toHaveTextContent("the baseline this engine removes");
    expect(screen.getAllByTestId("cause-row")[0]).toHaveTextContent("Wrong franchise owner");
    expect(screen.getByTestId("legacy-summary")).toHaveTextContent("300 misroutes · 7.4 d lost each");
    expect(screen.getAllByTestId("reroute-row").map((r) => r.dataset.auto)).toEqual(["true", "false"]);

    await user.click(within(cards[0]).getByTestId("apply-fix"));
    const dlg = await screen.findByTestId("apply-dialog");
    await user.click(within(dlg).getByTestId("apply-confirm"));
    expect(within(dlg).getByText("A reason is required.")).toBeInTheDocument();
    await user.type(within(dlg).getByTestId("reason-input"), "Confirmed with Cardiovascular finance");
    await user.click(within(dlg).getByTestId("apply-confirm"));
    await waitFor(() => expect(screen.getByTestId("apply-result")).toHaveTextContent("Applied: RR-FIN-010 is now v4."));
    expect(bodyOf(fn, "POST", "/api/routing/insights/apply")).toEqual({ insight_id: "INS-INACTIVE-RR-FIN-010", reason: "Confirmed with Cardiovascular finance" });
  });

  it("insights: applying an insight someone already fixed (409) says it is resolved", async () => {
    stubFetch(routes({ "/api/routing/insights/apply": { __status: 409, __body: { detail: "insight no longer valid", code: "invalid_transition" } } }));
    const user = userEvent.setup();
    open("insights");
    const cards = await screen.findAllByTestId("insight-card", {}, SLOW);
    await user.click(within(cards[0]).getByTestId("apply-fix"));
    const dlg = await screen.findByTestId("apply-dialog");
    await user.type(within(dlg).getByTestId("reason-input"), "Fix it");
    await user.click(within(dlg).getByTestId("apply-confirm"));
    await waitFor(() => expect(screen.getByTestId("apply-result")).toHaveTextContent("Already resolved"));
    expect(screen.queryByTestId("apply-dialog")).not.toBeInTheDocument();
  });
});

describe("Routing Rules — degraded and minimal", () => {
  it("a synthetic source shows the amber pill and disables edits", async () => {
    stubFetch(routes({ "/api/routing/rules": env({ rules: RULES, coverage: COVERAGE }, "synthetic", "Lakebase unreachable") }));
    open();
    await screen.findByTestId("rules-table-FINANCE", {}, SLOW);
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "synthetic");
    await waitFor(() => expect(screen.getByTestId("read-only-note")).toHaveTextContent("labelled synthetic view"));
    expect(screen.queryByRole("button", { name: "Edit RR-FIN-010" })).not.toBeInTheDocument();
  });

  it("minimal payloads render empty states instead of crashing", async () => {
    stubFetch(routes({
      "/api/routing/rules": env({ rules: [] }),
      "/api/routing/insights": env({ insights: [], reroutes: [], legacy_causes: [] }),
      "/api/reference": { __status: 404 },
      "/api/people": env([]),
    }));
    const user = userEvent.setup();
    open();
    expect(await screen.findByText("No rules match", {}, SLOW)).toBeInTheDocument();
    await user.click(screen.getByTestId("tab-coverage"));
    expect(await screen.findByText("No coverage computed")).toBeInTheDocument();
    await user.click(screen.getByTestId("tab-insights"));
    expect(await screen.findByText("No routing issues found")).toBeInTheDocument();
    expect(screen.getByText("No legacy baseline")).toBeInTheDocument();
    expect(screen.getByText("No reroutes")).toBeInTheDocument();
    await user.click(screen.getByTestId("tab-tester"));
    expect(await screen.findByTestId("route-tester")).toBeInTheDocument();
    expect(screen.getByTestId("tester-run")).toBeDisabled();
  });

  it("an unreachable backend shows an error with retry", async () => {
    stubFetch(routes({ "/api/routing/rules": { __reject: true } }));
    open();
    expect(await screen.findByText("Routing rules could not load", {}, SLOW)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /retry/i })).toBeInTheDocument();
  });
});
