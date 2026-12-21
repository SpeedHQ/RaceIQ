import { expect, test } from "bun:test";
import { normalizeDevOnboardingArgs } from "./onboarding-args";

test("default and explicit legacy arguments are preserved", () => {
  expect(normalizeDevOnboardingArgs([])).toEqual([]);
  expect(normalizeDevOnboardingArgs(["--onboarding", "true"])).toEqual(["--onboarding", "true"]);
});

test("local shortcuts use the existing boolean override", () => {
  expect(normalizeDevOnboardingArgs(["--show-onboarding"])).toEqual(["--onboarding=true"]);
  expect(normalizeDevOnboardingArgs(["--skip-onboarding"])).toEqual(["--onboarding=false"]);
});

test("ambiguous shortcuts fail closed", () => {
  expect(() => normalizeDevOnboardingArgs(["--show-onboarding", "--skip-onboarding"])).toThrow();
  expect(() => normalizeDevOnboardingArgs(["--skip-onboarding", "--onboarding=false"])).toThrow();
});
