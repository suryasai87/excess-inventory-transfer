import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { env, renderWithApp, stubFetch } from "../../test/render";
import { baseRoutes, bodyOf, callsTo, detail, headerOf, meAs, P, THREADS } from "./__tests__/fixtures";
import { RequestDrawer } from "./RequestDrawer";

const ID = "XFER-10042";

async function setup(routes = baseRoutes(meAs(P["ethan.brooks"]!), { "/api/requests/XFER-10042/comments": { comment_id: 99 }, "/api/comments/": { comment_id: 11 } })) {
  const s = stubFetch(routes);
  renderWithApp(<RequestDrawer requestId={ID} onClose={() => {}} />);
  await screen.findByTestId("composer");
  return s;
}

describe("Conversation", () => {
  it("@ autocomplete inserts the handle and the composer posts body, kind and stage", async () => {
    const { fn } = await setup();
    const user = userEvent.setup();
    const box = screen.getByTestId("composer-textarea") as HTMLTextAreaElement;
    await user.type(box, "Thanks @sof");
    const list = await screen.findByTestId("mention-list");
    const opts = within(list).getAllByRole("option");
    expect(opts[0]).toHaveTextContent("Sofia Marchetti");
    expect(opts.some((o) => o.textContent?.includes("Ethan"))).toBe(false);
    await user.keyboard("{Enter}");
    expect(box.value).toBe("Thanks @sofia.marchetti ");
    expect(screen.queryByTestId("mention-list")).toBeNull();
    await user.type(box, "can you confirm the margin?");
    await user.click(screen.getByRole("radio", { name: "Question" }));
    await user.click(screen.getByTestId("composer-send"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/comments`)).toHaveLength(1));
    const call = callsTo(fn, "POST", `/api/requests/${ID}/comments`)[0]!;
    expect(bodyOf(call)).toEqual({ body: "Thanks @sofia.marchetti can you confirm the margin?", kind: "QUESTION", stage: "FINANCE" });
    expect(headerOf(call, "Idempotency-Key")).toBeTruthy();
    await waitFor(() => expect(box.value).toBe(""));
  });

  it("arrow keys move through suggestions and Esc closes only the list", async () => {
    await setup();
    const user = userEvent.setup();
    const box = screen.getByTestId("composer-textarea") as HTMLTextAreaElement;
    await user.type(box, "@");
    const list = await screen.findByTestId("mention-list");
    expect(within(list).getAllByRole("option").length).toBeGreaterThan(2);
    await user.keyboard("{ArrowDown}");
    expect(within(list).getAllByRole("option")[1]).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Escape}");
    expect(screen.queryByTestId("mention-list")).toBeNull();
    expect(screen.getByTestId("request-drawer")).toBeInTheDocument();
  });

  it("replies inline to a thread with parent_id", async () => {
    const { fn } = await setup();
    const user = userEvent.setup();
    const question = screen.getAllByTestId("thread").find((t) => t.getAttribute("data-kind") === "QUESTION")!;
    await user.click(within(question).getByTestId("reply-button"));
    await user.type(within(question).getByTestId("reply-textarea"), "All lots are above 5 months");
    await user.click(within(question).getByTestId("reply-send"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/comments`)).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", `/api/requests/${ID}/comments`)[0]!)).toEqual({ body: "All lots are above 5 months", parent_id: 11 });
  });

  it("resolves a question thread and edits an own comment via PATCH", async () => {
    const { fn } = await setup();
    const user = userEvent.setup();
    const question = screen.getAllByTestId("thread").find((t) => t.getAttribute("data-kind") === "QUESTION")!;
    await user.click(within(question).getByTestId("resolve-button"));
    await waitFor(() => expect(callsTo(fn, "PATCH", "/api/comments/11")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "PATCH", "/api/comments/11")[0]!)).toEqual({ resolved: true });
    // Ethan's reply is his own → editable; Sofia's root is not
    const comments = within(question).getAllByTestId("comment");
    expect(within(comments[0]!).queryByTestId("edit-button")).toBeNull();
    await user.click(within(comments[1]!).getByTestId("edit-button"));
    const edit = within(question).getByTestId("edit-textarea");
    await user.clear(edit);
    await user.type(edit, "Earliest lot expires in 6 months");
    await user.click(within(question).getByTestId("edit-save"));
    await waitFor(() => expect(callsTo(fn, "PATCH", "/api/comments/12")).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "PATCH", "/api/comments/12")[0]!)).toEqual({ body: "Earliest lot expires in 6 months" });
  });

  it("a resolved thread offers Reopen; the open-questions filter hides it", async () => {
    const resolved = [{ ...THREADS[0]!, root: { ...THREADS[0]!.root, resolved: true } }, THREADS[1]!];
    await setup(baseRoutes(meAs(P["ethan.brooks"]!), { [`/api/requests/${ID}`]: env(detail({ threads: resolved, open_questions: 0 })) }));
    const user = userEvent.setup();
    const question = screen.getAllByTestId("thread").find((t) => t.getAttribute("data-kind") === "QUESTION")!;
    expect(within(question).getByTestId("resolved-chip")).toBeInTheDocument();
    expect(within(question).getByTestId("resolve-button")).toHaveTextContent("Reopen");
    await user.click(screen.getByRole("radio", { name: /Open questions/ }));
    expect(screen.queryAllByTestId("thread")).toHaveLength(0);
    expect(screen.getByText("No open questions")).toBeInTheDocument();
  });

  it("request_info prefills the requester mention and posts the question body", async () => {
    const routes = baseRoutes(undefined, { [`/api/requests/${ID}/actions`]: detail({ version: 8 }) });
    const { fn } = await setup(routes);
    const user = userEvent.setup();
    await user.click(screen.getByTestId("action-request_info"));
    const dialog = await screen.findByTestId("action-dialog");
    const body = within(dialog).getByTestId("action-body") as HTMLTextAreaElement;
    expect(body.value).toBe("@ethan.brooks ");
    await user.type(body, "please share the lot list");
    await user.click(within(dialog).getByTestId("action-confirm"));
    await waitFor(() => expect(callsTo(fn, "POST", `/api/requests/${ID}/actions`)).toHaveLength(1));
    expect(bodyOf(callsTo(fn, "POST", `/api/requests/${ID}/actions`)[0]!)).toEqual({ action: "request_info", expected_version: 7, body: "@ethan.brooks please share the lot list" });
  });
});
