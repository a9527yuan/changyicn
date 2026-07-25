import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SofaStudio, type PipelineApiFactory } from "./SofaStudio";

describe("SofaStudio", () => {
  afterEach(cleanup);

  it("presents the three operational regions in order", () => {
    render(<SofaStudio />);
    const regions = screen.getAllByRole("region").map((region) => region.getAttribute("aria-label"));
    expect(regions).toEqual(["唯一主产品", "场景清单", "任务与结果"]);
  });

  it("keeps confirmation disabled before preflight", () => {
    render(<SofaStudio />);
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });

  it("shows exactly five status-capable process steps", () => {
    render(<SofaStudio />);
    const rail = screen.getByRole("list", { name: "五步处理轨道" });
    expect(within(rail).getAllByRole("listitem")).toHaveLength(5);
    for (const label of ["替换基础图", "正面", "左前45°", "右前45°", "远景"]) {
      expect(within(rail).getByText(label)).toBeInTheDocument();
    }
  });

  it("does not create an API client while scanning local files", () => {
    const apiFactory = vi.fn() as PipelineApiFactory;
    const { container } = render(<SofaStudio apiFactory={apiFactory} />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    fireEvent.change(inputs[0], { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    fireEvent.change(inputs[1], { target: { files: [new File(["s"], "scene-2.png", { type: "image/png" })] } });
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(apiFactory).not.toHaveBeenCalled();
    expect(screen.getByRole("status")).toHaveTextContent("清单已生成");
  });
  it("downloads each successful asset from a result group", () => {
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    render(<SofaStudio resultGroups={[{ sceneName: "客厅.png", steps: [
      { kind: "front", label: "正面", status: "succeeded", downloadUrl: "/result-01.png" },
      { kind: "left45", label: "左前45°", status: "failed", downloadUrl: "/failed-02.png" },
      { kind: "right45", label: "右前45°", status: "succeeded", downloadUrl: "/result-03.png" },
    ] }]} />);

    fireEvent.click(screen.getByRole("button", { name: "整组下载 客厅.png" }));

    expect(click).toHaveBeenCalledTimes(2);
  });
  it("resets file controls so the same product and folder can be selected again", () => {
    const { container } = render(<SofaStudio />);
    const [productInput, sceneInput] = Array.from(container.querySelectorAll<HTMLInputElement>('input[type="file"]'));
    Object.defineProperty(productInput, "value", { configurable: true, writable: true, value: "C:\\fakepath\\product.png" });
    fireEvent.change(productInput, { target: { files: [new File(["p"], "product.png", { type: "image/png" })] } });
    expect(productInput.value).toBe("");
    Object.defineProperty(sceneInput, "value", { configurable: true, writable: true, value: "C:\\fakepath\\folder" });
    fireEvent.change(sceneInput, { target: { files: [new File(["s"], "scene.png", { type: "image/png" })] } });
    expect(sceneInput.value).toBe("");
    productInput.value = "C:\\fakepath\\product.png";
    fireEvent.click(screen.getByRole("button", { name: "清除选择" }));
    expect(productInput.value).toBe("");
  });

  it("keeps nested same-name files distinct and blocks ambiguous preflight", () => {
    const { container } = render(<SofaStudio />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    const product = new File(["p"], "product.png", { type: "image/png" });
    const first = new File(["1"], "room.png", { type: "image/png" });
    const second = new File(["2"], "room.png", { type: "image/png" });
    Object.defineProperty(first, "webkitRelativePath", { value: "floor-1/room.png" });
    Object.defineProperty(second, "webkitRelativePath", { value: "floor-2/room.png" });
    fireEvent.change(inputs[0], { target: { files: [product] } });
    fireEvent.change(inputs[1], { target: { files: [first, second] } });
    expect(screen.getAllByRole("checkbox", { name: "选择 room.png" })).toHaveLength(2);
    expect(screen.getByText("floor-1/room.png")).toBeInTheDocument();
    expect(screen.getByText("floor-2/room.png")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "扫描并预览" }));
    expect(screen.getByRole("status")).toHaveTextContent("存在同名场景文件");
    expect(screen.getByRole("button", { name: "确认执行并上传" })).toBeDisabled();
  });

  it("lazy-loads and asynchronously decodes scene previews", () => {
    const { container } = render(<SofaStudio />);
    const inputs = container.querySelectorAll<HTMLInputElement>('input[type="file"]');
    fireEvent.change(inputs[1], { target: { files: [new File(["s"], "scene.png", { type: "image/png" })] } });
    const image = container.querySelector(".scene-list img");
    expect(image).toHaveAttribute("loading", "lazy");
    expect(image).toHaveAttribute("decoding", "async");
  });
});

