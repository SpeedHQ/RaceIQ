import { answerRequests, screen, waitFor } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { LoginScreen } from "../../src/components/security/LoginScreen";
import { renderPage } from "../support/app-page";

afterEach(() => { mock.restore(); });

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
