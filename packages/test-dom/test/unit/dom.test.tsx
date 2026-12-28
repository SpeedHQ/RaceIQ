import { fireEvent, renderWithQueries, screen, testQueryClient, userEvent, render } from "@raceiq/test-dom";
import { expect, test } from "bun:test";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

function Search() {
  const [text, setText] = useState("");
  const [open, setOpen] = useState(false);
  return <>
    <input aria-label="Search" value={text} onChange={(event) => setText(event.target.value)} />
    <button type="button" onClick={() => setOpen(true)}>Open</button>
    {open && <p role="status">{text}</p>}
  </>;
}

test("typing and clicking reach React state", async () => {
  render(<Search />);
  const user = userEvent.setup();
  const search = screen.getByRole("textbox", { name: "Search" });
  fireEvent.change(search, { target: { value: "Spa" } });
  await user.clear(search);
  await user.type(search, "Monza");
  await user.click(screen.getByRole("button", { name: "Open" }));
  expect(screen.getByRole("status").textContent).toBe("Monza");
});

test("each test starts with an empty page", () => {
  expect(document.body.textContent).toBe("");
});

function Laps() {
  return <p>{useQuery<number>({ queryKey: ["laps"] }).data} laps</p>;
}

test("seeded server state renders without a request", () => {
  const queryClient = testQueryClient();
  queryClient.setQueryData(["laps"], 12);
  renderWithQueries(<Laps />, queryClient);
  expect(screen.getByText("12 laps")).toBeDefined();
});
