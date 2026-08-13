import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AccessCodeManager } from "./AccessCodeManager";


afterEach(cleanup);


describe("AccessCodeManager no-quota policy", () => {
  it("creates a 24-hour device-bound code without any quota input or display", async () => {
    const client = {
      listAccessCodes: vi.fn().mockResolvedValue([]),
      listStaff: vi.fn().mockResolvedValue([]),
      createAccessCode: vi.fn().mockResolvedValue({ id: "c1", code: "ABCD2345" }),
      createStaff: vi.fn(), accessCodeAction: vi.fn(), staffAction: vi.fn(),
    };
    render(<AccessCodeManager api={client as never} />);
    expect(screen.queryByLabelText("固定额度")).not.toBeInTheDocument();
    expect(screen.queryByText("额度")).not.toBeInTheDocument();
    expect(screen.getByText(/激活24小时/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("客户备注"), { target: { value: "测试客户" } });
    fireEvent.click(screen.getByRole("button", { name: "创建临时访问码" }));
    await waitFor(() => expect(client.createAccessCode).toHaveBeenCalledWith("测试客户"));
  });
});
