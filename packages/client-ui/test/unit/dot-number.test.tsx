import { render, screen } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { DotNumber } from "../../src/dot-number";

const drawnDots = (container: HTMLElement) => [...container.querySelectorAll("path")].map((path) => path.getAttribute("d")!.split("M").length - 1);

test("a lap time is drawn as dots and still reads as one plain value", () => {
  const { container } = render(<DotNumber value="1:19.328" />);
  expect(screen.getByText("1:19.328")).toBeTruthy();
  expect(container.textContent).toBe("1:19.328");
  expect(drawnDots(container)).toHaveLength(1);
});

test("other signs and units stay text beside the drawn digits, without being read twice", () => {
  const { container } = render(<DotNumber value="±0.69 s" />);
  expect(container.textContent).toBe("±0.69 s");
  expect([...container.querySelectorAll("[data-text]")].map((part) => part.getAttribute("data-text"))).toEqual(["±", "s"]);
  expect(drawnDots(container)).toHaveLength(1);
});

test("a plus or minus is drawn with its number, a range keeps its dash as text", () => {
  const texts = (value: string) => {
    const { container } = render(<DotNumber value={value} />);
    expect(container.textContent).toBe(value);
    return { dots: drawnDots(container), text: [...container.querySelectorAll("[data-text]")].map((part) => part.getAttribute("data-text")) };
  };
  const [plain] = texts("1").dots;
  expect(texts("+1")).toEqual({ dots: [plain! + 5], text: [] });
  expect(texts("−1")).toEqual({ dots: [plain! + 3], text: [] });
  expect(texts("1-1")).toEqual({ dots: [plain, plain], text: ["-"] });
});

test("a value with two numbers draws both", () => {
  const { container } = render(<DotNumber value="4 h 37 min" />);
  expect(container.textContent).toBe("4 h 37 min");
  expect(drawnDots(container)).toHaveLength(2);
});

test("different digits draw different dots", () => {
  const one = render(<DotNumber value="1" />);
  const eight = render(<DotNumber value="8" />);
  expect(drawnDots(one.container)).toEqual([10]);
  expect(drawnDots(eight.container)).toEqual([17]);
});

test("a missing value shows the dash as text", () => {
  const { container } = render(<DotNumber value="—" />);
  expect(container.textContent).toBe("—");
  expect(container.querySelector("svg")).toBeNull();
});
