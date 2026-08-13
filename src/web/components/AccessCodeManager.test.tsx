import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessCodeManager } from "./AccessCodeManager";

const api = () => ({
  listAccessCodes: vi.fn().mockResolvedValue([]),
  listStaff: vi.fn().mockResolvedValue([]),
  createAccessCode: vi.fn().mockResolvedValueOnce({ id: "c1", code: "ABCD2345" }).mockResolvedValueOnce({ id: "c2", code: "EFGH6789" }),
  createStaff: vi.fn().mockResolvedValue({ id: "s1", code: "STAFF234" }),
  accessCodeAction: vi.fn(),
  staffAction: vi.fn(),
});

describe("AccessCodeManager", () => {
  afterEach(cleanup);

  it("keeps every newly created temporary code visible in the current page", async () => {
    const client = api();
    render(<AccessCodeManager api={client as never} />);
    const createButton = screen.getByRole("button", { name: "创建临时访问码" });
    fireEvent.click(createButton);
    fireEvent.click(createButton);
    expect(await screen.findByText("ABCD2345")).toBeInTheDocument();
    expect(await screen.findByText("EFGH6789")).toBeInTheDocument();
    expect(client.listAccessCodes).toHaveBeenCalledTimes(3);
  });

  it("creates a permanent code for an individual employee", async () => {
    const client = api();
    render(<AccessCodeManager api={client as never} />);
    fireEvent.change(screen.getByLabelText("员工姓名"), { target: { value: "员工甲" } });
    fireEvent.click(screen.getByRole("button", { name: "创建员工固定码" }));
    await waitFor(() => expect(client.createStaff).toHaveBeenCalledWith("员工甲"));
    expect(await screen.findByText("STAFF234")).toBeInTheDocument();
  });
});