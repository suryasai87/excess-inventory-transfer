import { render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MentionText } from "./MentionTextarea";
import { parseBlocks, SafeMarkdown } from "./markdown";
import { PEOPLE } from "./__tests__/fixtures";

describe("SafeMarkdown", () => {
  it("parses headings, lists and paragraphs", () => {
    const b = parseBlocks("# Title\n\nSome *text*\nwrapped\n\n- one\n- two\n  - nested\n\n1. first\n2. second\n\n---");
    expect(b.map((x) => x.kind)).toEqual(["h", "p", "ul", "ol", "hr"]);
    expect(b[1]).toEqual({ kind: "p", text: "Some *text* wrapped" });
    expect(b[2]).toMatchObject({ items: [{ text: "one", depth: 0 }, { text: "two", depth: 0 }, { text: "nested", depth: 1 }] });
  });

  it("renders bold / code / italic as elements and never injects HTML", () => {
    render(<SafeMarkdown text={"## Brief\n**Value** is `sla_due_at` and *soon* <img src=x onerror=alert(1)> snake_case_word"} />);
    const md = screen.getByTestId("markdown");
    expect(within(md).getByRole("heading", { name: "Brief" })).toBeInTheDocument();
    expect(within(md).getByText("Value").tagName).toBe("STRONG");
    expect(within(md).getByText("sla_due_at").tagName).toBe("CODE");
    expect(within(md).getByText("soon").tagName).toBe("EM");
    expect(md.querySelector("img")).toBeNull();
    expect(md.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(md.textContent).toContain("snake_case_word");
  });

  it("handles empty input", () => {
    render(<SafeMarkdown text="" />);
    expect(screen.getByTestId("markdown").childElementCount).toBe(0);
  });
});

describe("MentionText", () => {
  it("renders known handles as chips, keeps trailing punctuation and ignores emails in prose", () => {
    render(<MentionText people={PEOPLE} body="Ping @sofia.marchetti. Also @nobody and mail ops@halcyon-medtech.example" />);
    const chips = screen.getAllByTestId("mention");
    expect(chips).toHaveLength(1);
    expect(chips[0]).toHaveTextContent("@Sofia Marchetti");
    expect(document.body.textContent).toContain("@Sofia Marchetti. Also @nobody and mail ops@halcyon-medtech.example");
  });
});
