import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { baseRoutes, detail } from "../../features/requests/__tests__/fixtures";
import { env, renderWithApp, stubFetch } from "../../test/render";
import RequestPage from "./RequestPage";

describe("RequestPage", () => {
  it("renders the full page with the same body as the drawer", async () => {
    stubFetch(baseRoutes());
    renderWithApp(<RequestPage />, { route: "/requests/XFER-10042", path: "/requests/:requestId" });
    expect(await screen.findByRole("heading", { level: 1, name: /Cemented Knee System/ })).toBeInTheDocument();
    expect(screen.getByTestId("approval-stepper")).toBeInTheDocument();
    expect(screen.getByTestId("action-approve")).toBeInTheDocument();
    expect(screen.getByTestId("source-pill")).toHaveAttribute("data-source", "lakebase");
    expect(screen.getByTestId("back-to-board")).toHaveAttribute("href", "/board");
  });

  it("a synthetic read shows the amber pill and the read-only banner", async () => {
    stubFetch(baseRoutes(undefined, { "/api/requests/XFER-10042": env(detail({ allowed_actions: [] }), "synthetic", "Lakebase unreachable") }));
    renderWithApp(<RequestPage />, { route: "/requests/XFER-10042", path: "/requests/:requestId" });
    const pill = await screen.findByTestId("source-pill");
    expect(pill).toHaveAttribute("data-source", "synthetic");
    expect(pill.className).toContain("text-warning");
    expect(screen.getByTestId("readonly-banner")).toHaveTextContent("Read-only");
    expect(screen.getByTestId("no-actions")).toHaveTextContent("disabled while the app is read-only");
  });

  it("unknown ids show a not-found state", async () => {
    stubFetch(baseRoutes(undefined, { "/api/requests/XFER-99999": { __status: 404, __body: { detail: "not found", code: "not_found" } } }));
    renderWithApp(<RequestPage />, { route: "/requests/XFER-99999", path: "/requests/:requestId" });
    expect(await screen.findByText("Request XFER-99999 not found")).toBeInTheDocument();
  });

  it("a network failure shows a retryable error", async () => {
    stubFetch(baseRoutes(undefined, { "/api/requests/XFER-10042": { __reject: true } }));
    renderWithApp(<RequestPage />, { route: "/requests/XFER-10042", path: "/requests/:requestId" });
    expect(await screen.findByText("This request could not load")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
  });
});
