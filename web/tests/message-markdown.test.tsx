// @vitest-environment jsdom

import {
    cleanup,
    fireEvent,
    render,
    screen,
    waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MessageMarkdown } from "@/app/dashboard/message-markdown";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

test("completed SQL gains themed tokens without changing the copied source", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const sql = "SELECT 1\nFROM users;\n";
    const text = ["```sql", sql + "```"].join("\n");
    const view = render(<MessageMarkdown text={text} streaming />);
    const region = () => screen.getByRole("region", { name: "SQL" });
    expect(region().textContent).toBe(sql);
    view.rerender(<MessageMarkdown text={text} />);
    await waitFor(
        () =>
            expect(
                region().querySelector("span[style*='--shiki-dark']")
            ).toBeTruthy(),
        { timeout: 5000 }
    );
    expect(region().textContent).toBe(sql);
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    await screen.findByText("Copied");
    expect(writeText).toHaveBeenCalledWith(sql);
}, 10000);

test("unrecognized fences stay literal and transcript images stay blocked", () => {
    const { container } = render(
        <MessageMarkdown
            text={
                '```unknownlang\n<img src="example">\n```\n\n![alt](https://example.com/image.png)'
            }
        />
    );
    expect(screen.getByRole("region").textContent).toContain(
        '<img src="example">'
    );
    expect(container.querySelector("img")).toBeNull();
});
