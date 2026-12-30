import { answerRequests, screen, waitFor, within } from "@raceiq/test-dom";
import { afterEach, expect, mock, test } from "bun:test";
import { AccessSection } from "../../ui/security/AccessSection";
import { OnboardingModal } from "../../ui/onboarding/OnboardingModal";
import { renderAccessPage } from "../support/access-page";

afterEach(() => { mock.restore(); });

const button = (name: string) => screen.getByRole<HTMLButtonElement>("button", { name });
const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);
const protection = () => within(screen.getByRole("group", { name: "Password protection" }));

function serveAccess(isProtected: boolean) {
  let current = isProtected;
  const calls = answerRequests({ "PUT /api/auth/password": ({ body }) => { current = body!.password !== null; return { ok: true }; } });
  return { calls, auth: () => ({ protected: current }) };
}

test("a password must be long enough and typed twice, and can be shown", async () => {
  const { calls, auth } = serveAccess(false);
  const { user, container } = await renderAccessPage(AccessSection, auth);
  const submit = () => container.querySelector<HTMLButtonElement>("form [type=submit]")!;
  await user.type(field("Password"), "abcdefg");
  await user.type(field("Confirm password"), "abcdefg");
  expect(submit().disabled).toBe(true);
  await user.type(field("Password"), "h");
  expect(screen.getByText("Passwords do not match.")).toBeDefined();
  expect(submit().disabled).toBe(true);
  await user.type(field("Confirm password"), "h");
  expect(screen.queryByText("Passwords do not match.")).toBeNull();
  await user.click(screen.getAllByRole("button", { name: "Show password" })[0]!);
  expect(field("Password").type).toBe("text");
  expect(field("Confirm password").type).toBe("password");
  await user.click(submit());
  expect(await screen.findByText("Password protection is enabled on every dashboard address.")).toBeDefined();
  expect(calls.find(({ method }) => method === "PUT")?.body).toMatchObject({ password: "abcdefgh", exposureConfirmed: false });
  expect(protection().getByRole("button", { name: "Change password" }).getAttribute("aria-pressed")).toBe("true");
  expect([field("New password").value, field("Current password").value]).toEqual(["", ""]);
  expect(button("Save password settings").disabled).toBe(true);
});

test("disabling the password needs the current one and says that access is open", async () => {
  const { calls, auth } = serveAccess(true);
  const { user } = await renderAccessPage(AccessSection, auth);
  await user.click(protection().getByRole("button", { name: "Disable password protection" }));
  expect(screen.queryByLabelText("New password")).toBeNull();
  expect(screen.getAllByText("Unprotected access")[0]).toBeDefined();
  expect(button("Confirm settings").disabled).toBe(true);
  await user.type(field("Current password"), "abcdefgh");
  await user.click(button("Confirm settings"));
  expect(await screen.findByText("Password protection is disabled.")).toBeDefined();
  expect(calls.find(({ method }) => method === "PUT")?.body).toMatchObject({ password: null, exposureConfirmed: true, currentPassword: "abcdefgh" });
  expect(field("Password").value).toBe("");
});

test("setup asks for a password or an explicit choice to go without", async () => {
  let pending = true;
  const calls = answerRequests({ "POST /api/auth/setup": () => { pending = false; return { ok: true }; } });
  const { user } = await renderAccessPage(() => <OnboardingModal initialStep={1} />, () => ({ pending }));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Next" })).disabled).toBe(true);
  await user.click(screen.getByRole("button", { name: /^Stay offline/ }));
  expect(button("Next").disabled).toBe(true);
  await user.type(field("Password"), "abcdefgh");
  await user.type(field("Confirm password"), "abcdefgh");
  expect(button("Next").disabled).toBe(false);
  const preview = within(screen.getByRole("group", { name: "Preview" }));
  expect(preview.getByText("Sign in to RaceIQ")).toBeDefined();
  await user.click(protection().getByRole("button", { name: "Continue without a password" }));
  expect(screen.getByText("Unprotected access")).toBeDefined();
  expect(preview.getByText("Opens straight away")).toBeDefined();
  expect(button("Next").disabled).toBe(false);
  await user.click(button("Next"));
  expect(await screen.findByRole("heading", { name: "What's your name?" })).toBeDefined();
  expect(calls.find(({ path }) => path === "/api/auth/setup")?.body).toMatchObject({ password: null, exposureConfirmed: true });
  await waitFor(() => expect(button("Back").disabled).toBe(false));
});
