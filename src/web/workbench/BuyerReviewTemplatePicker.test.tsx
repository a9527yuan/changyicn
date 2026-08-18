import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BuyerReviewTemplatePicker } from "./BuyerReviewTemplatePicker";

afterEach(cleanup);

describe("BuyerReviewTemplatePicker", () => {
  it("selects one of the four sofa review categories", () => {
    const onChange = vi.fn();
    render(<BuyerReviewTemplatePicker value="general" onChange={onChange} onSaveGeneralTemplate={vi.fn()} />);

    expect(screen.getByRole("radio", { name: "通用" })).toBeChecked();
    fireEvent.click(screen.getByRole("radio", { name: "布艺" }));
    expect(onChange).toHaveBeenCalledWith("fabric");
    expect(screen.getByRole("radio", { name: "功能" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "皮艺" })).toBeInTheDocument();
  });

  it("imports a valid UTF-8 TXT and reports the saved candidate count", async () => {
    const save = vi.fn().mockResolvedValue({ candidateCount: 2, updatedAt: "2026-08-14T00:00:00.000Z" });
    render(<BuyerReviewTemplatePicker value="general" onChange={vi.fn()} onSaveGeneralTemplate={save} />);
    const text = "第一条通用买家秀评价内容完整自然\n\n第二条通用买家秀评价内容真实耐看";
    fireEvent.change(screen.getByLabelText("上传通用评价 TXT"), {
      target: { files: [new File([text], "评价模板.txt", { type: "text/plain" })] },
    });

    await waitFor(() => expect(save).toHaveBeenCalledWith(text));
    expect(await screen.findByText("已保存 2 条通用文案")).toBeInTheDocument();
  });

  it("rejects invalid extensions and oversized files before saving", async () => {
    const save = vi.fn();
    render(<BuyerReviewTemplatePicker value="general" onChange={vi.fn()} onSaveGeneralTemplate={save} />);
    const input = screen.getByLabelText("上传通用评价 TXT");
    fireEvent.change(input, { target: { files: [new File(["足够长的买家秀评价内容"], "模板.doc")] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("仅支持 TXT");
    fireEvent.change(input, { target: { files: [new File([new Uint8Array(262145)], "模板.txt", { type: "text/plain" })] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("256 KiB");
    expect(save).not.toHaveBeenCalled();
  });
});
