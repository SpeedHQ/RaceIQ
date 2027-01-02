import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, spyOn, test } from "bun:test";
import { authStatus } from "@raceiq/client-platform/test-support/auth-status";
import { LoginScreen } from "../../src/components/security/LoginScreen";
import { useSearch } from "@tanstack/react-router";
import { renderPage } from "../support/app-page";

afterEach(() => { mock.restore(); Reflect.deleteProperty(window, "isTauri"); });

test("a wrong password is refused, and the right one asks for the access state again", async () => {
  const calls = answerRequests({ "POST /api/auth/login": ({ body }) => body!.password === "right one" ? { ok: true } : Response.json({ error: "incorrect_password" }, { status: 401 }) });
  const { user, router } = await renderPage(LoginScreen, { path: "/login", auth: { protected: true, authenticated: false } });
  const invalidate = mock(router.invalidate);
  router.invalidate = invalidate;
  const password = screen.getByLabelText<HTMLInputElement>("Password");
  const signIn = screen.getByRole<HTMLButtonElement>("button", { name: "Sign in" });
  expect(signIn.disabled).toBe(true);
  expect(screen.queryByText("Continue without a password")).toBeNull();
  await user.type(password, "wrong");
  await user.click(signIn);
  expect((await screen.findByRole("alert")).textContent).toBe("The password is incorrect.");
  expect(invalidate).not.toHaveBeenCalled();
  await user.clear(password);
  await user.type(password, "right one");
  await user.click(signIn);
  await waitFor(() => expect(invalidate).toHaveBeenCalledTimes(1));
  expect(password.value).toBe("");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(calls).toHaveLength(2);
});

function LoginRoute() {
  const { discord } = useSearch({ strict: false }) as { discord?: string };
  return <LoginScreen discordComplete={discord === "complete"} returnPath="/sessions" />;
}

test("the desktop app signs in through the browser and waits for it to finish", async () => {
  Reflect.set(window, "isTauri", true);
  const opened = spyOn(window, "open").mockReturnValue(null);
  let browserDone = false;
  const calls = answerRequests({
    "POST /api/auth/discord/start": { authorizationUrl: "https://online.example/sign-in", expiresAt: 0 },
    "POST /api/auth/discord/finish": () => browserDone ? { status: "complete" } : Response.json({ status: "pending" }, { status: 202 }),
    "GET /api/auth/status": authStatus({ method: "discord", protected: true, authenticated: true }),
  });
  const { user, address } = await renderPage(LoginRoute, { path: "/login", auth: { method: "discord", protected: true, authenticated: false } });
  await user.click(screen.getByRole("button", { name: "Sign in" }));
  expect((await screen.findByText("Finish signing in with your browser.")).getAttribute("role")).toBe("status");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Back" }).disabled).toBe(false);
  expect(opened).toHaveBeenCalledWith("https://online.example/sign-in", "_blank");
  expect(calls[0]!.body).toEqual({ desktop: true });
  browserDone = true;
  await waitFor(() => expect(address()).toBe("/sessions"), { timeout: 3000 });
});
